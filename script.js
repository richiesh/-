/* script.js
  - Loads data.json
  - Renders Leaflet map with markers for each event
  - Provides play/pause/slider controls to animate through events
  - Clicking a marker opens a popup with Time / Event / Emotion
*/

const map = L.map('map').setView([33.0, 104.0], 5);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '© OpenStreetMap contributors'
}).addTo(map);

let events = [];
let markers = [];
let currentIndex = 0;
let timer = null;

const colorMap = {
  '喜': '#2ca02c',
  '怒': '#d62728',
  '哀': '#9467bd',
  '乐': '#1f77b4',
  '惧': '#ff7f0e',
  '敬': '#8c564b',
  '疲': '#7f7f7f'
};

const emojiMap = {
  '喜': '🙂',
  '怒': '😠',
  '哀': '😢',
  '乐': '😄',
  '惧': '😨',
  '敬': '🙏',
  '疲': '😓'
};

function loadData() {
  fetch('data.json')
    .then(r => r.json())
    .then(d => {
      events = d.sort((a,b) => a.year - b.year || a.id - b.id);
      setupControls();
      renderMarkers();
    })
    .catch(err => {
      console.error('加载 data.json 失败:', err);
      alert('无法加载数据，请确保在本地服务器环境打开页面（例如 python -m http.server）');
    });
}

function renderMarkers() {
  const group = L.layerGroup().addTo(map);
  markers = events.map((ev, idx) => {
    const col = colorMap[ev.emotion] || '#3388ff';
    const marker = L.circleMarker([ev.lat, ev.lon], {
      radius: 8,
      fillColor: col,
      color: '#222',
      weight: 1,
      opacity: 1,
      fillOpacity: 0.9
    }).addTo(group);

    const html = `<div class="popup">
      <div><strong>${ev.year} — ${ev.place}</strong></div>
      <div style="margin-top:6px">${ev.event}</div>
      <div style="margin-top:8px">情感: <span class="emotion">${emojiMap[ev.emotion]||''} ${ev.emotion}</span></div>
      <div style="margin-top:6px;color:#666;font-size:13px">${ev.emotion_note || ''}</div>
    </div>`;

    marker.bindPopup(html);
    marker.on('click', () => {
      // update slider to this index
      currentIndex = idx;
      updateUI();
    });
    return marker;
  });

  // Fit bounds to all markers if there are many
  if (markers.length) {
    const latlngs = events.map(e => [e.lat, e.lon]);
    try { map.fitBounds(latlngs, {padding: [50,50]}); } catch(e) {}
  }
}

function setupControls() {
  const playBtn = document.getElementById('play');
  const pauseBtn = document.getElementById('pause');
  const prevBtn = document.getElementById('prev');
  const nextBtn = document.getElementById('next');
  const slider = document.getElementById('slider');

  slider.max = Math.max(0, events.length - 1);
  slider.value = 0;

  playBtn.addEventListener('click', () => startPlay());
  pauseBtn.addEventListener('click', () => stopPlay());
  prevBtn.addEventListener('click', () => { step(-1); });
  nextBtn.addEventListener('click', () => { step(1); });

  slider.addEventListener('input', (e) => {
    currentIndex = Number(e.target.value);
    goToIndex(currentIndex);
  });

  updateUI();
}

function startPlay() {
  if (timer) return;
  timer = setInterval(() => {
    step(1);
  }, 1800);
}

function stopPlay() {
  if (timer) { clearInterval(timer); timer = null; }
}

function step(dir) {
  currentIndex += dir;
  if (currentIndex < 0) currentIndex = 0;
  if (currentIndex >= events.length) { currentIndex = events.length - 1; stopPlay(); }
  goToIndex(currentIndex);
}

function goToIndex(i) {
  const ev = events[i];
  if (!ev) return;
  // fly to location
  map.flyTo([ev.lat, ev.lon], 8, {duration: 1.2});
  // open popup after move
  setTimeout(() => {
    markers[i].openPopup();
  }, 1300);
  updateUI();
}

function updateUI() {
  const yearEl = document.getElementById('year');
  const placeEl = document.getElementById('place');
  const slider = document.getElementById('slider');

  const ev = events[currentIndex] || {};
  yearEl.textContent = ev.year ? `${ev.year}` : '—';
  placeEl.textContent = ev.place || '—';
  slider.value = currentIndex;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPlay();
});

loadData();
