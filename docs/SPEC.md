# 系统开发规格：非遗多模态教学资源平台

| 项 | 内容 |
| --- | --- |
| 文档版本 | 1.0 |
| 日期 | 2026-12-19 |
| 对应 PRD | [PRD.md](./PRD.md) |
| 读者 | 负责实现、测试和部署的开发人员 |

本规格定义一期系统的架构、数据、状态、接口、生成与审核规则、安全和测试。产品范围、角色和验收指标以 PRD 为准。

## 1. 系统上下文

```text
教师 / 审核员 / 管理员 / 学习者
              |
              v
        Web 前端（浏览器）
              |
              v
        应用 API 服务
         |     |      |
         v     v      v
     PostgreSQL  对象存储  任务队列
                        |
                        v
                   生成工作进程
                    |    |    |
                    v    v    v
                 文本模型 图像模型 语音模型
                    |
                    v
              内容安全检查服务
```

外部依赖：

| 依赖 | 用途 | 失败时的系统行为 |
| --- | --- | --- |
| 文本模型 | 讲解稿、任务单、讲述稿、概念解释 | 对应素材失败，任务可部分重试 |
| 图像模型 | 工序示意图、导学配图、分镜关键帧 | 对应素材失败，文本素材保留 |
| 语音模型 | 讲解音频、国际中文示范朗读 | 保留文本稿，音频素材标记失败 |
| 内容安全检查 | 文本和图片的违规内容识别 | 检查失败则资源包不能提交审核 |
| 对象存储 | 图片、音频、学习者提交文件 | 上传失败时接口返回明确错误，不写成功记录 |

视频生成服务为可选依赖。未配置时，技艺演示使用脚本、关键帧和音频。

## 2. 推荐技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 前端 | TypeScript、React、Vite | 教师端、审核端、学习端同一应用，按角色渲染路由 |
| API | TypeScript、Node.js 22、Fastify | REST + JSON；生成进度用轮询 |
| 数据库 | PostgreSQL 16 | 业务数据、版本、审核和审计 |
| 队列 | Redis 7 + 工作进程 | 生成任务、音频合成、导出任务 |
| 对象存储 | S3 兼容存储 | 媒体文件与导出文件 |
| 鉴权 | 服务端会话 Cookie，HttpOnly，Secure，SameSite=Lax | 密码使用 Argon2id |
| 部署 | 容器化，反向代理终止 TLS | 开发、测试、生产三套配置 |

若目标环境已有统一框架，可以替换上述选型。替换后仍须满足本规格的数据字段、状态机、门禁和审计。

## 3. 架构与模块

系统按职责拆成以下模块。模块之间通过服务接口调用，不直接改写其他模块的表。

| 模块 | 职责 | 主要依赖 |
| --- | --- | --- |
| `identity` | 登录、会话、角色、组织、锁定 | PostgreSQL |
| `heritage` | 项目知识卡、来源、参考资料、启停 | PostgreSQL、对象存储 |
| `package` | 资源包、版本、素材、提交审核 | heritage、generation |
| `generation` | 组装约束、调用模型、保存生成记录 | 队列、模型适配器、heritage |
| `review` | 自动检查、人工审核、发布、下架 | package、heritage |
| `classroom` | 课程、班级、学习进度、任务提交、测验 | package、identity |
| `evaluation` | 前后测汇总、满意度、评估报告导出 | classroom、review |
| `admin` | 模型配置、审计查询 | identity、generation |
| `audit` | 只追加审计日志 | 各业务模块 |

前端路由：

| 路由 | 角色 | 页面 |
| --- | --- | --- |
| `/login` | 未登录 | 登录 |
| `/studio/projects` | 开发教师、管理员 | 项目库 |
| `/studio/projects/:id` | 开发教师、审核员只读、管理员 | 知识卡 |
| `/studio/packages` | 开发教师 | 资源包列表 |
| `/studio/packages/new` | 开发教师 | 创建向导 |
| `/studio/packages/:id` | 开发教师 | 生成与修订 |
| `/review` | 审核员 | 待审队列 |
| `/review/:submissionId` | 审核员 | 审核详情 |
| `/teach/courses` | 授课教师 | 课程列表 |
| `/teach/courses/:id` | 授课教师 | 课程管理与结果 |
| `/learn/courses` | 学习者 | 我的课程 |
| `/learn/courses/:id` | 学习者 | 学习与任务 |
| `/admin` | 管理员 | 账号、模型、审计 |

## 4. 领域模型

主键使用 UUID。时间字段使用 UTC 存储，界面按用户所在时区显示。下列为逻辑字段，实现时可增加审计用的 `created_at`、`updated_at`。

### 4.1 组织与账号

**organizations**

- `id`
- `name`
- `type`：`school` | `university` | `program`

**users**

- `id`
- `organization_id`
- `login_name`：组织内唯一
- `display_name`
- `password_hash`
- `status`：`active` | `locked` | `disabled`
- `failed_login_count`
- `locked_until`

**user_roles**

- `user_id`
- `role`：`developer` | `teacher` | `reviewer` | `learner` | `admin`

**sessions**

- `id`
- `user_id`
- `expires_at`
- `revoked_at`

### 4.2 知识卡

**heritage_projects**

- `id`
- `name`
- `category`：`craft` | `fine_art`
- `level`：一期固定 `national`
- `region`
- `status`：`draft` | `active` | `disabled`
- `current_version_id`

**heritage_project_versions**

- `id`
- `project_id`
- `version_no`：从 1 递增
- `summary`
- `cultural_meaning`
- `contemporary_value`
- `applicable_scenes`：场景代码数组
- `pinyin_title`：可空
- `created_by`

**heritage_steps**

- `id`
- `project_version_id`
- `seq`：从 1 递增
- `action`
- `tools_or_materials`
- `caution`

**heritage_motifs**

- `id`
- `project_version_id`
- `name`
- `meaning`
- `visual_constraints`：生成时必须遵守的造型约束

**heritage_constraints**

- `id`
- `project_version_id`
- `rule_text`：禁改项
- `must_keep_terms`：必保事实词，数组，至少 1 个

**heritage_sources**

- `id`
- `project_version_id`
- `title`
- `origin`
- `collected_on`
- `rights_note`

**heritage_assets**

- `id`
- `project_version_id`
- `kind`：`image` | `text_excerpt`
- `storage_key` 或 `text_body`
- `allow_generation_reference`：布尔

启用知识卡的条件：名称、类别、地域、概述、文化内涵、当代价值、至少 3 条工序、至少 3 条禁改项、至少 1 条来源、至少 1 个适用场景均已填写。传统美术还必须至少有 1 条纹样或造型。

### 4.3 资源包

**resource_packages**

- `id`
- `project_id`
- `owner_id`
- `scene`：`k12_arts` | `univ_general` | `intl_chinese`
- `learner_level`：见下表
- `lesson_minutes`：整数，范围 15–90
- `is_demo`：布尔。示范资源包为 `true`
- `status`：见第 5.1 节
- `published_version_id`：可空
- `current_version_id`

学习者水平取值：

| 场景 | `learner_level` |
| --- | --- |
| `k12_arts` | `primary` \| `junior` \| `senior` |
| `univ_general` | `undergraduate` |
| `intl_chinese` | `beginner` \| `intermediate` \| `advanced` |

**package_versions**

- `id`
- `package_id`
- `version_no`
- `project_version_id`：生成或提交时锁定的知识卡版本
- `created_by`
- `change_note`

**package_assets**

- `id`
- `package_version_id`
- `resource_type`：`cognition` | `demonstration` | `practice` | `showcase`
- `asset_kind`：`text` | `image` | `audio` | `storyboard`
- `title`
- `body_text`：文本或脚本
- `storage_key`：图片或音频
- `origin`：`generated` | `edited` | `uploaded`
- `generation_run_id`：可空
- `ai_assisted`：布尔
- `is_creative_derivative`：布尔
- `sort_order`

每套可提交审核的资源包，四类资源都至少包含 1 条文本。技艺演示还必须包含分步说明。传播展示必须包含讲述稿和至少 2 个讨论问题。国际中文场景的传播展示必须包含关键概念解释。

**generation_runs**

- `id`
- `package_version_id`
- `requested_by`
- `status`：`queued` | `running` | `succeeded` | `failed` | `needs_human`
- `template_version`
- `prompt_snapshot`：注入后的约束摘要，不含密钥
- `error_code`
- `error_message`
- `started_at`
- `finished_at`

**generation_items**

- `id`
- `generation_run_id`
- `package_asset_id`
- `provider`
- `model_name`
- `status`：`queued` | `running` | `succeeded` | `failed`
- `attempt_count`

### 4.4 审核

**review_submissions**

- `id`
- `package_version_id`
- `submitted_by`
- `round_no`
- `auto_check_status`：`passed` | `failed`
- `status`：`pending` | `returned` | `approved`
- `reviewer_id`：可空
- `decided_at`：可空

**review_checks**

- `id`
- `submission_id`
- `criterion`：`CA-01` 至 `CA-08`
- `result`：`pass` | `fail`
- `comment`

**auto_check_results**

- `id`
- `submission_id`
- `check_code`
- `result`：`pass` | `fail`
- `detail`

### 4.5 教学与评估

**classrooms**

- `id`
- `organization_id`
- `name`
- `teacher_id`

**classroom_members**

- `classroom_id`
- `learner_id`

**courses**

- `id`
- `classroom_id`
- `package_id`
- `package_version_id`：开课时锁定的已发布版本
- `status`：`draft` | `open` | `closed`
- `opened_sections`：已开放的资源类型数组

**learning_progress**

- `course_id`
- `learner_id`
- `resource_type`
- `status`：`not_started` | `in_progress` | `completed`
- `completed_at`

**task_submissions**

- `id`
- `course_id`
- `learner_id`
- `task_type`：`practice` | `storytelling`
- `text_body`
- `storage_key`：可空，音频提交
- `submitted_at`

**quizzes**

- `id`
- `project_id`
- `kind`：`pre` | `post`
- `title`

**quiz_items**

- `id`
- `quiz_id`
- `prompt`
- `choices`：JSON 数组
- `answer_index`
- `fact_ref`：对应知识卡事实

**quiz_attempts**

- `id`
- `course_id`
- `quiz_id`
- `learner_id`
- `score`
- `submitted_at`

**satisfaction_responses**

- `id`
- `course_id`
- `teacher_id`
- `q1` 至 `q5`：整数 1–5
- `comment`

满意度五题固定为：

1. 资源内容与本课教学目标匹配。
2. 技艺流程和文化说明可以支撑我的讲解。
3. 学习任务适合本班学习者完成。
4. 我愿意在下一节课继续使用这套资源。
5. 审核后的内容可以放心用于课堂。

**audit_logs**

- `id`
- `actor_id`
- `action`
- `object_type`
- `object_id`
- `detail`
- `created_at`

## 5. 状态机

### 5.1 资源包状态

```text
draft -> generating -> draft
generating -> needs_human
needs_human -> draft
draft -> in_review -> returned
returned -> draft
in_review -> published
published -> unpublished
unpublished -> draft
```

| 状态 | 含义 | 允许的动作 |
| --- | --- | --- |
| `draft` | 可编辑 | 生成、修订、提交审核 |
| `generating` | 有进行中的生成任务 | 查看进度；禁止提交审核 |
| `needs_human` | 必保事实检查未通过 | 修订、单条重生成 |
| `in_review` | 已提交 | 审核员审核；提交人只读 |
| `returned` | 审核退回 | 所有者首次保存修订时，系统复制出新的草稿版本 |
| `published` | 已发布 | 授课选用、下架；禁止直接改已发布版本 |
| `unpublished` | 已下架 | 原开发教师或管理员创建新草稿版本后回到 `draft` |

已发布版本和已退回的提交版本都不可原地修改。再次编辑时创建新的 `package_versions`。已开课程继续使用开课时锁定的发布版本，直到课程结束。

### 5.2 生成任务状态

```text
queued -> running -> succeeded
                  -> failed
                  -> needs_human
failed -> queued
needs_human -> queued
```

`needs_human` 表示模型调用完成，但必保事实检查未通过。该状态允许教师修订文本，不自动重试。教师保存修订后，系统重新执行第 6.3 节检查；全部通过则资源包回到 `draft`，否则保持 `needs_human`。

### 5.3 审核提交状态

```text
auto check failed -> 不创建 pending 提交；事实检查失败则进入 needs_human，否则回到 draft
auto check passed -> pending -> returned
                             -> approved
```

`approved` 与资源包 `published` 在同一事务中写入。

### 5.4 课程状态

```text
draft -> open -> closed
```

只有 `published` 资源包可以关联到课程。课程 `open` 后，学习者可见已开放章节。课程锁定开课时的 `package_version_id`，之后资源包发布新版本不影响已开课程。

## 6. 生成管线

### 6.1 提示词模板版本

一期模板版本号为 `tpl-2026-12-19`。模板变更必须升版本号，并写入 `generation_runs.template_version`。

模板固定包含四段，按顺序拼接：

1. **角色与任务。** 说明输出的资源类型、场景、学习者水平和时长。
2. **知识事实。** 写入项目名称、类别、地域、概述、工序、纹样、文化内涵、当代价值和来源标题。
3. **禁改项。** 逐条写入 `heritage_constraints.rule_text`，并声明不得新增传承人、不得改换工序顺序、不得把其他项目的纹样写入本项目。
4. **输出格式。** 要求按资源类型输出结构化 JSON，字段与 `package_assets` 对应。

场景改写规则：

| 场景 | 文本规则 |
| --- | --- |
| `k12_arts` + `primary` | 句子短，单条讲解不超过 180 字，活动以观察和简单制作为主 |
| `k12_arts` + `junior` 或 `senior` | 保留工序名称，增加“为什么这样做”的说明 |
| `univ_general` | 增加历史语境、当代价值和 2 道讨论题 |
| `intl_chinese` + `beginner` | 使用常用词，关键概念给出解释，默认生成拼音稿 |
| `intl_chinese` + `intermediate` | 控制长句，讲述稿提供四段支架 |
| `intl_chinese` + `advanced` | 允许更完整的文化说明，仍须保留概念解释 |

### 6.2 任务拆分

一次生成任务按教师勾选的资源类型创建 `generation_items`：

| 资源类型 | 文本 | 图像 | 音频 | 分镜 |
| --- | --- | --- | --- | --- |
| 基础认知 | 简介、概念卡、导学 | 1 张导学配图 | 讲解音频 | 无 |
| 技艺演示 | 分步说明、易错点 | 每条关键工序 1 张示意图，最多 6 张 | 分步讲解音频 | 6 个以内关键帧说明 |
| 创意实践 | 任务单、步骤、评价要点 | 1 张创意示例，标记衍生 | 无 | 无 |
| 传播展示 | 讲述稿、讨论问题、概念解释 | 1 张展示配图 | 可选示范朗读 | 无 |

图像提示词必须包含项目名称、对应工序或纹样约束，以及“教学示意图，不冒充文物原作或传承人作品”。

### 6.3 必保事实检查

生成结束后，系统对全部文本执行检查：

1. 项目名称必须出现。
2. 每条工序的 `action` 必须出现在技艺演示文本中。示范包和单独生成技艺演示时都执行此检查。
3. 每条禁改项的 `must_keep_terms` 至少命中 1 个词。
4. 文本不得出现知识卡未提供的传承人姓名模式。实现上维护“传承人：”“代表性传承人”等触发词；若触发词后的人名不在知识卡来源摘录中，判定失败。
5. 创意示例图和创意任务单必须带 `is_creative_derivative = true`。

任一检查失败，生成任务进入 `needs_human`，资源包进入 `needs_human`。

### 6.4 重试

- 单个 `generation_items` 最多自动重试 2 次，间隔 5 秒和 20 秒。
- 仍失败则该项标记 `failed`，同任务其他成功项保留。
- 教师发起的重试只针对失败项或指定单条素材。
- 单条重生成创建新的 `generation_runs`，成功后替换当前草稿版本中的对应素材，并保留旧素材到上一版本。

### 6.5 模型适配器

每类模型实现同一接口：

```text
generateText(input) -> { text, provider, model }
generateImage(input) -> { storageKey, provider, model }
generateSpeech(input) -> { storageKey, durationMs, provider, model }
```

适配器超时：文本 60 秒，图像 90 秒，语音 60 秒。超时记为该项失败。请求日志保存供应商、模型名、耗时和结果状态，不保存学习者身份。

## 7. 审核引擎

### 7.1 自动检查

提交审核时执行全部检查，并汇总失败项。存在失败项时不创建审核单。`AUTO-FACT` 失败时资源包进入 `needs_human`，其他失败时资源包回到 `draft`。

| 检查代码 | 对应标准 | 规则 |
| --- | --- | --- |
| `AUTO-IDENTITY` | CA-01 | 资源包文本中的项目名称、类别、地域与锁定的知识卡版本一致 |
| `AUTO-FACT` | CA-02 | 复用第 6.3 节必保事实检查 |
| `AUTO-LABEL` | CA-07 | 所有 `ai_assisted = true` 的素材在展示数据中带生成标识；创意衍生素材带非原作标识 |
| `AUTO-STRUCTURE` | 发布完整性 | 四类资源齐全，且每类满足第 4.3 节的必备内容 |
| `AUTO-SAFETY` | 提交门禁，供 CA-08 参考 | 文本和图片通过内容安全检查 |
| `AUTO-RIGHTS` | 来源 | 锁定知识卡版本至少有 1 条来源 |

自动检查通过后创建 `review_submissions`，状态为 `pending`，资源包进入 `in_review`。`is_demo` 只用于评估报告筛选，不改变上述完整性要求。

### 7.2 人工审核

审核详情页三栏：

1. 锁定知识卡版本的事实、工序、纹样、禁改项和来源。
2. 当前提交版本的四类资源。
3. 相对上一提交版本的文本差异。首次提交时第三栏显示“首次提交”。

审核员必须为 CA-01 至 CA-08 全部给出 `pass` 或 `fail`。`fail` 必须填写不少于 8 个字的意见。存在任一 `fail` 时，提交状态变为 `returned`，资源包变为 `returned`。全部 `pass` 时，审核员可以执行发布。

发布事务：

1. 校验提交仍为 `pending`，且 8 条均为 `pass`。
2. 写入 `reviewer_id`、`decided_at`，提交状态改为 `approved`。
3. 资源包状态改为 `published`，`published_version_id` 指向该版本。
4. 写入审计日志 `package.publish`。

### 7.3 下架

管理员或做出该次发布决定的审核员可以下架。下架后：

- `resource_packages.status = unpublished`
- 新课程创建接口拒绝该资源包
- 已打开课程继续读取开课时锁定的版本，页面显示“资源已停止更新”
- 写入审计日志 `package.unpublish`

## 8. API

所有业务接口前缀为 `/api/v1`。除登录外均需有效会话。响应错误统一为：

```json
{
  "error": {
    "code": "PACKAGE_NOT_PUBLISHED",
    "message": "资源包尚未发布，不能用于课程"
  }
}
```

### 8.1 认证

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/auth/login` | 请求体 `loginName`、`password`。成功设置会话 Cookie |
| POST | `/auth/logout` | 撤销当前会话 |
| GET | `/auth/me` | 返回当前用户、角色、组织 |

登录失败返回 `AUTH_INVALID`。同一账号连续 5 次失败后锁定 15 分钟，锁定中返回 `AUTH_LOCKED`。锁定到期或管理员解锁后，失败计数清零。

### 8.2 知识卡

| 方法 | 路径 | 角色 | 说明 |
| --- | --- | --- | --- |
| GET | `/heritage-projects` | 开发教师、审核员、管理员 | 支持 `category`、`region`、`status` |
| POST | `/heritage-projects` | 开发教师、管理员 | 创建草稿项目和版本 1 |
| GET | `/heritage-projects/:id` | 开发教师、审核员、管理员 | 返回当前版本全文 |
| PUT | `/heritage-projects/:id` | 开发教师、管理员 | 仅 `draft` 或新版本草稿可改 |
| POST | `/heritage-projects/:id/activate` | 管理员 | 校验必填项后启用 |
| POST | `/heritage-projects/:id/disable` | 管理员 | 停用 |
| POST | `/heritage-projects/:id/assets` | 开发教师、管理员 | 上传参考资料 |

启用失败返回 `HERITAGE_INCOMPLETE`，并列出缺失字段。

### 8.3 资源包与生成

| 方法 | 路径 | 角色 | 说明 |
| --- | --- | --- | --- |
| POST | `/packages` | 开发教师 | 创建资源包。请求体含 `projectId`、`scene`、`learnerLevel`、`lessonMinutes`、`isDemo` |
| GET | `/packages/:id` | 所有者、审核员、管理员 | 返回当前版本和素材 |
| POST | `/packages/:id/generations` | 所有者 | 请求体含 `resourceTypes`、`confirmConstraints: true` |
| GET | `/generations/:id` | 所有者 | 返回任务和分项状态 |
| POST | `/generations/:id/retry` | 所有者 | 重试失败项 |
| POST | `/packages/:id/assets/:assetId/regenerate` | 所有者 | 单条重生成 |
| PATCH | `/packages/:id/assets/:assetId` | 所有者 | 保存人工修订。`returned` 时先创建新草稿版本再保存。允许状态为 `draft`、`returned`、`needs_human` |
| POST | `/packages/:id/submit-review` | 所有者 | 仅 `draft` 可提交。触发自动检查并提交 |

未确认约束时返回 `CONSTRAINTS_NOT_CONFIRMED`。知识卡未启用时返回 `HERITAGE_NOT_ACTIVE`。

生成任务创建成功返回 `202` 和 `generationId`。

### 8.4 审核与发布

| 方法 | 路径 | 角色 | 说明 |
| --- | --- | --- | --- |
| GET | `/review-submissions` | 审核员 | 待审队列 |
| GET | `/review-submissions/:id` | 审核员 | 审核详情 |
| POST | `/review-submissions/:id/decision` | 审核员 | 提交 8 条判定；可同时 `publish: true` |
| POST | `/packages/:id/unpublish` | 管理员、原发布审核员 | 下架 |

审核员与提交人相同时返回 `REVIEWER_CONFLICT`。判定不完整时返回 `REVIEW_INCOMPLETE`。

### 8.5 教学

| 方法 | 路径 | 角色 | 说明 |
| --- | --- | --- | --- |
| POST | `/classrooms` | 授课教师、管理员 | 创建班级 |
| POST | `/classrooms/:id/members` | 授课教师、管理员 | 加入学习者 |
| POST | `/courses` | 授课教师 | 关联已发布资源包 |
| POST | `/courses/:id/open` | 授课教师 | 开课并锁定发布版本 |
| POST | `/courses/:id/sections` | 授课教师 | 开放指定资源类型 |
| GET | `/learn/courses/:id` | 本班学习者 | 返回已开放资源和任务 |
| POST | `/learn/courses/:id/progress` | 本班学习者 | 更新学习进度 |
| POST | `/learn/courses/:id/submissions` | 本班学习者 | 提交实践或讲述 |
| POST | `/learn/courses/:id/quizzes/:quizId/attempts` | 本班学习者 | 提交测验 |
| GET | `/courses/:id/results` | 授课教师 | 完成率、提交、测验分 |
| GET | `/courses/:id/results.csv` | 授课教师 | 导出 CSV |
| POST | `/courses/:id/satisfaction` | 授课教师 | 提交满意度 |
| GET | `/packages/:id/evaluation-report` | 开发教师、管理员 | 评估报告 |

学习者访问其他班级课程返回 `FORBIDDEN`。

### 8.6 管理

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST | `/admin/users` | 查询和创建用户 |
| PATCH | `/admin/users/:id` | 调整角色、停用、解锁 |
| GET/PUT | `/admin/model-settings` | 模型启用状态与超时 |
| GET | `/admin/audit-logs` | 按时间、动作、对象筛选 |

## 9. 前端行为

- 创建向导在最后一步调用知识卡详情，展示禁改项和必保事实，确认框未勾选时禁用“开始生成”。
- 生成页每 2 秒轮询任务状态，直到 `succeeded`、`failed` 或 `needs_human`。
- 修订文本后，素材 `origin` 变为 `edited`，`ai_assisted` 保持 `true`。
- 学习页对 `ai_assisted` 素材显示“本内容由 AIGC 辅助生成，已经教学审核”。
- 创意实践页对衍生图显示“教学创意，非传统原作”。
- 国际中文学习页按课程设置显示或隐藏拼音。
- 审核页在 8 条标准未全部判定前，禁用“提交结论”。
- 手机宽度下，学习页改为单栏，音频控件和文本稿同时可见。

## 10. 安全与合规实现

| 要求 | 实现 |
| --- | --- |
| 传输 | 生产环境只接受 HTTPS |
| 密码 | Argon2id，参数不低于内存 19 MiB、迭代 2、并行 1 |
| 会话 | 空闲 8 小时过期；退出即撤销 |
| 鉴权 | 每个写接口校验角色和对象归属 |
| 上传 | 图片仅允许 JPEG、PNG、WebP，单文件不超过 8 MB；音频仅允许 MP3、WAV、WebM，单文件不超过 20 MB |
| 生成隔离 | 模型请求只包含知识卡事实、教学参数和教师补充的教学说明 |
| 内容安全 | 提交审核前调用内容安全检查；服务不可用时拒绝提交 |
| 审计 | 第 4.5 节所列动作全部落库，应用账号对 `audit_logs` 只有插入和查询权限 |
| 未成年人 | 关闭公开注册；学习者不能上传公开可见内容 |
| 保存期限 | 学习音频默认在课程关闭 180 天后删除文件，保留成绩字段 |

教师补充说明进入生成请求前，服务端去掉其中的手机号、邮箱和学号样式字符串。

## 11. 配置

| 变量 | 含义 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接 |
| `REDIS_URL` | 队列连接 |
| `S3_ENDPOINT`、`S3_BUCKET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY` | 对象存储 |
| `SESSION_SECRET` | 会话签名 |
| `TEXT_MODEL_BASE_URL`、`TEXT_MODEL_API_KEY`、`TEXT_MODEL_NAME` | 文本模型 |
| `IMAGE_MODEL_BASE_URL`、`IMAGE_MODEL_API_KEY`、`IMAGE_MODEL_NAME` | 图像模型 |
| `SPEECH_MODEL_BASE_URL`、`SPEECH_MODEL_API_KEY`、`SPEECH_MODEL_NAME` | 语音模型 |
| `SAFETY_CHECK_BASE_URL`、`SAFETY_CHECK_API_KEY` | 内容安全检查 |
| `VIDEO_MODEL_BASE_URL` | 可选。为空则关闭视频生成 |

密钥只放在部署环境，不写入仓库和生成快照。

## 12. 可观测性

- API 记录请求 ID、路由、状态码和耗时。
- 生成工作进程记录任务 ID、分项 ID、供应商、模型、耗时和结果。
- 当 15 分钟内生成失败率超过 20% 时，管理员审计页显示告警。
- 健康检查：`GET /healthz` 检查进程，`GET /readyz` 检查数据库、Redis 和对象存储。

## 13. 测试规格

### 13.1 单元测试

- 知识卡启用校验：缺工序、缺来源、传统美术缺纹样时不能启用。
- 必保事实检查：缺项目名称、缺工序动作、缺必保词、出现未知传承人时失败。
- 场景水平组合：非法 `learner_level` 被拒绝。
- 审核结论：缺一条判定、失败无意见、审核员与提交人相同，均被拒绝。

### 13.2 接口测试

至少覆盖：

1. 学习者登录后访问 `/review` 对应接口，返回 `FORBIDDEN`。
2. 未启用知识卡创建生成任务，返回 `HERITAGE_NOT_ACTIVE`。
3. 生成失败后重试，只重新排队失败项。
4. 自动检查失败时，不产生 `pending` 审核单。
5. 审核退回后，旧提交保留，再次提交 `round_no` 加 1。
6. 未发布资源包创建课程，返回 `PACKAGE_NOT_PUBLISHED`。
7. 下架后新课程创建失败，已开课程仍能读取锁定版本。
8. 课程结果 CSV 只包含本班学习者。

### 13.3 端到端测试

用固定的剪纸知识卡夹具跑通：

1. 管理员启用知识卡。
2. 开发教师创建中小学美育资源包并生成四类资源。
3. 教师修订一条文本并提交审核。
4. 审核员全部通过并发布。
5. 授课教师开课，学习者完成前测、四类学习和后测。
6. 教师导出结果，系统生成评估报告。

另备一条退回用例：审核员将 CA-03 判为失败后，学习端仍看不到该资源包。

### 13.4 生成夹具

测试环境使用可替换的假模型适配器，返回包含项目名称和工序的固定文本、占位图和短音频。假适配器可按用例注入“缺少工序”和“超时”两种失败。

## 14. 示范数据

系统初始化写入 4 个候选项目的草稿知识卡，状态为 `draft`，不自动启用。每张草稿卡包含候选名称、类别和待核对标记。管理员核对名录并补全第 9.1 节字段后才能启用。

每个启用后的示范项目预置：

- 前测 5 题、后测 5 题，题目只考知识卡中的事实、工序和文化含义。
- 三个场景中，该项目 `applicable_scenes` 所允许的创建选项。

## 15. 需求追踪

| PRD 需求 | 规格落点 |
| --- | --- |
| FR-AUTH-01 至 FR-AUTH-04 | 第 4.1 节、第 8.1 节、第 8.6 节、第 7.2 节 |
| FR-KB-01 至 FR-KB-06 | 第 4.2 节、第 8.2 节 |
| FR-GEN-01 至 FR-GEN-09 | 第 6 节、第 8.3 节、第 9 节 |
| FR-REV-01 至 FR-REV-06 | 第 7 节、第 8.4 节 |
| FR-TEACH-01 至 FR-TEACH-06 | 第 4.5 节、第 5.4 节、第 8.5 节 |
| FR-EVAL-01 至 FR-EVAL-04 | 第 4.5 节、第 8.5 节、第 14 节 |
| FR-ADM-01 至 FR-ADM-03 | 第 8.6 节、第 11 节、第 10 节 |
| NFR-01 至 NFR-10 | 第 9 节、第 10 节、第 12 节、第 13 节 |
| CA-01 至 CA-08 | 第 7.1 节、第 7.2 节 |
| M1 至 M7 | 第 13.3 节、第 14 节、评估报告接口 |

## 16. 实现顺序

1. 建立仓库结构、数据库迁移、会话登录和角色鉴权。
2. 实现知识卡草稿、版本、启用校验和参考资料上传。
3. 实现资源包、假模型生成、必保事实检查和人工修订。
4. 接入真实模型适配器和内容安全检查。
5. 实现自动检查、人工审核、发布和下架。
6. 实现班级、课程、学习进度、任务、测验和导出。
7. 写入示范草稿数据，完成端到端用例和评估报告。

每一步都以对应接口测试通过为完成条件。真实模型接入前，主流程必须能用假适配器跑通。
