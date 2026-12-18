# 家康后端（FastAPI + SQLite）

P0 切片 1–7：账号注册审核、三类角色与对象级权限、患者档案、提醒偏好版本化、审计；临床评估、参考方案（只追加/更正）与资料完整性检查；内部结构化 LLM 网关调用与 `llm_invocations` 审计；人工/AI 计划草案、提交冻结、审核生效、唯一 active、任务实例与版本差异；任务三态反馈、患者 24h 更正、医护更正/补录、修订历史、身体不适 T-01 高优跟进与执行记录回放；T-02～T-06 规则跟进、去重冷却、随访状态机与时间线、同意范围内提醒调整、站内消息、无反馈巡检与管理员配置版本；阶段快照、充分性、LLM 阶段分析与调整草案审核生效血缘。P1 为统计报告、关怀建议、预约/上门、WebRTC 视频与 CV 受控试点等。

## 启动

```bash
# 在仓库根目录
npm run backend            # :8000，等价于 python -m uvicorn backend.main:app --app-dir . --host 127.0.0.1 --port 8000
# 或
npm run dev:all            # 后端 :8000 + Node LLM 网关 :8002 + Vite :5175
```

- 健康检查：`GET /api/health`；Swagger：`GET /api/docs`。
- 首次启动会在 `backend/data/rehab.db` 建库并写入内置管理员（`ADMIN_USERNAME` / `ADMIN_INITIAL_PASSWORD`，默认 `admin` / `Admin@123456`）。默认 `REHAB_AUTO_SEED=1` 时还会写入合成演示账号；设 `REHAB_AUTO_SEED=0` 可关闭。
- 旧「小柱/儿童脊柱」数据库若存在，会在 `prepare_database()` 时整体移动到 `backend/data/legacy/rehab-v2-legacy-*.db`，然后新建 v3 数据库，不做旧数据迁移。
- 演示账号（合成）：`medical_zhang` / `medical_wang`（已通过，`Medical@123`）、`medical_li`（待审核）；`patient_chen` / `patient_lin` / `patient_zhou`（已通过，`Patient@123`）、`patient_wu`（待审核）。管理员密码优先取 `ADMIN_INITIAL_PASSWORD`。
- 重置演示库：`python backend/seed.py --reset`（等价 `npm run seed:reset`）。种子日期/内容为合成数据；不要写入真实个人信息。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `REHAB_DB_PATH` | `backend/data/rehab.db` | SQLite 文件路径；测试使用临时路径 |
| `REHAB_PORT` | `8000` | `npm run backend` 的监听端口 |
| `ADMIN_USERNAME` | `admin` | 内置管理员用户名（不开放注册） |
| `ADMIN_INITIAL_PASSWORD` | `Admin@123456` | 首次初始化管理员密码；已有管理员不会被覆盖 |
| `REHAB_AUTO_SEED` | `1` | 1=库中仅有管理员时写入演示账号；0=不写 |
| `SESSION_IDLE_MINUTES` | `30` | 会话空闲过期（滑动） |
| `SESSION_ABSOLUTE_HOURS` | `12` | 会话绝对最长有效期 |
| `COOKIE_SECURE` | `0` | 部署 HTTPS 时设 1 |
| `SESSION_COOKIE_NAME` | `jiakang_session` | HttpOnly 会话 Cookie 名 |
| `LLM_GATEWAY_URL` | `http://127.0.0.1:8002` | 内部 LLM 网关地址（仅后端调用；浏览器不直接访问） |
| `LLM_INTERNAL_TOKEN` | `jiakang-local-internal-token` | 后端与网关共享的内部令牌，生产必须覆盖 |
| `LLM_TIMEOUT_SECONDS` | `120` | 后端等待网关的超时（覆盖网关到 DeepSeek 的多次尝试） |
| `LLM_HEALTH_TIMEOUT_SECONDS` | `3` | `/api/health/llm` 探测超时 |

真实 DeepSeek 密钥、内部 LLM token 等只放在 `server/.env` / 环境变量中，不写入仓库。

## 账号与权限（已实现）

- 三类账号：`patient`（患者/家属共享，一人一档）、`medical`（同一角色、多账号同权限、可见全部患者）、`admin`（系统内置，不开放注册）。
- 患者/家属与医护自助注册 → `pending`；管理员通过 → `active`；可拒绝（必填原因）、停用/启用、重置为一次性临时密码；管理员账号不可被停用/重置。
- 登录：用户名 + 密码；待审核/拒绝/停用有明确提示；5 次失败/10 分钟限流；密码 PBKDF2-HMAC-SHA256（24 万次、随机盐）；会话 HttpOnly Cookie，空闲 30 分钟过期；停用/改密/重置撤销会话；`/api/auth/logout` 撤销当前会话。
- 权限守卫：患者/家属仅 `/api/patient/*` 且只访问本人；医护仅 `/api/medical/*` 可访问全部患者；管理员仅 `/api/admin/*` 账号与账号/配置审计（不含临床正文）。未登录 401、越权 403。
- 患者档案：账号与档案一对一，注册后引导补全；本人与医护可改，管理员不可；修改前后值写审计；完整度=姓名、性别、出生日期、联系方式、健康概况、康复注意事项。
- 提醒偏好与 AI 使用同意：默认提醒开、08:00–21:00、每日 3 条、最小间隔 60 分钟、免打扰 22:00–07:00、允许 AI；每次保存新增版本（旧版本保留）；非法时段/上限/间隔被拒。
- 审计：`audit_logs` 只追加（SQLite 触发器禁 UPDATE/DELETE）；记录操作者、角色、动作、对象、前后摘要、原因、请求 ID、IP、时间。`/api/admin/audit` 仅返回账号/认证类记录。
- 统一错误：`{ "error": { "code", "message", "details"? } }`；响应头 `X-Request-ID`。

## 主要接口（切片 1）

| 方法 / 路径 | 说明 |
|---|---|
| `POST /api/auth/register` | 角色 `patient`/`medical` + 用户名 + 密码 + 姓名；患者需 `patient_name`；进入待审核 |
| `POST /api/auth/login` | 用户名+密码；成功设置 HttpOnly 会话 Cookie，返回 account/patient/redirect |
| `POST /api/auth/logout` | 撤销会话并清 Cookie |
| `GET /api/auth/me` | 当前账号、患者档案摘要、建议跳转 |
| `POST /api/auth/change-password` | 校验旧密码；撤销其他会话并签发新会话 |
| `GET /api/admin/overview` / `GET /api/admin/accounts?role=&status=&q=` | 管理员概览与账号列表（含患者档案完整度） |
| `POST /api/admin/accounts/{id}/approve|reject|disable|enable|reset-password` | 审核/启停/重置临时密码 |
| `GET /api/admin/audit?limit=` | 账号/认证审计（只读） |
| `GET/PUT /api/patient/profile` | 本人档案读取/保存 |
| `GET/PUT /api/patient/preferences` | 当前/历史偏好；保存生成新版本 |
| `GET /api/patient/home` | 患者首页摘要（当前为账号与档案底座阶段） |
| `GET /api/medical/home` | 医护工作台摘要与患者总数 |
| `GET /api/medical/patients?q=` | 全部已审核患者列表 |
| `GET /api/medical/patients/{id}` / `PUT .../profile` | 患者详情与档案编辑（医护可协助修改） |
| `GET /api/medical/patients/{id}/clinical` | 评估/参考方案列表 + 资料完整性（一次拉取） |
| `GET /api/medical/patients/{id}/readiness` | 资料完整性四项：档案完整、有效评估、参考方案、禁忌/注意事项确认；返回 `ai_allowed` |
| `POST /api/medical/patients/{id}/assessments` / `POST /api/medical/assessments/{id}/correct` | 新增/更正评估；更正必须填原因，旧版保留 |
| `POST /api/medical/patients/{id}/reference-plans` / `POST /api/medical/reference-plans/{id}/correct` | 新增/更正参考方案；旧版保留 |
| `GET /api/patient/clinical` | 患者只读本人当前有效评估与参考方案（不返回历史版本） |
| `GET /api/health/llm` | 内部 LLM 网关健康摘要（reachable/mode/llm/model/prompt_versions；不含令牌）；不可达时 200 + `reachable:false` |
| `GET /api/medical/patients/{id}/plans` | 计划版本列表 + 资料完整性 + 当前生效/最新版本 ID |
| `POST /api/medical/patients/{id}/plans` | 人工新建首版/下一版草稿（草稿可缺证据，依据可留空） |
| `POST /api/medical/patients/{id}/plans/ai-draft` | 资料完整且患者允许 AI 时生成 AI 草案（调用 plan-draft，失败留审计、不生成计划） |
| `GET /api/medical/plans/{plan_id}` | 计划详情：任务、冻结信息、与上一版本差异、实例计数、操作边界（can_edit/can_review/is_self_review） |
| `PUT /api/medical/plans/{plan_id}` | 仅草稿可编辑（整版替换任务）；提交后 409 |
| `POST /api/medical/plans/{plan_id}/submit` | 提交并冻结：写 content_hash/frozen_json；进入 pending_review |
| `POST /api/medical/plans/{plan_id}/approve` / `reject` | 审核；同账号须 `confirm_self_review:true`；驳回必须 comment；通过时旧 active → superseded、生成任务实例 |
| `GET /api/patient/plan` | 患者当前生效计划、今日任务实例、历史被取代版本 |
| `POST /api/patient/task-instances/{id}/feedback` | 患者提交三态反馈（state/tags/note/reporter=self|family）；同 payload 幂等重放；已有反馈不同内容 409 |
| `PUT /api/patient/feedback/{id}` | 患者 24 小时内更正（必须 reason）；仅可更正自己且来源为患者端提交的反馈 |
| `GET /api/patient/history?days=14` | 患者执行记录回放：任务、反馈、修订历史；未反馈不判未完成 |
| `GET /api/medical/patients/{id}/feedback-history?days=14` | 医护查看患者执行反馈与修订（含 can_feedback/can_correct） |
| `POST /api/medical/task-instances/{id}/feedback` | 医护补录（必须 reason；报告人记为医护补录；已有反馈 409） |
| `PUT /api/medical/feedback/{id}` | 医护更正（不受 24h 限制；必须 reason；保留原 reporter/source 与修订历史） |
| `GET /api/medical/followups?status=&priority=&patient_id=` | 共享跟进待办列表 + open/high 计数（当前含 T-01 高优不适） |
| `GET /api/medical/followups/{id}` | 跟进详情：证据、事件时间线、提醒调整记录、消息、allowed_actions |
| `POST /api/medical/followups/{id}/start|pending-confirmation|resolve|cancel|reopen` | 状态机：开始/转人工确认(原因)/解决(说明+人工确认)/取消(原因)/重开(原因) |
| `POST /api/medical/patrol` | 手动执行无反馈巡检（内置线程也按间隔执行 T-05；`PATROL_ENABLED=0` 可关闭） |
| `GET/POST /api/medical/messages*`、`GET/POST /api/patient/messages*` | 医护/患者站内消息列表、未读、标记已读/全部已读 |
| `GET/PUT /api/admin/config` | 管理员读取/更新配置版本（规则阈值、冷却、提醒前移、自动调整开关、消息模板）；每次更新新建版本 |
| `GET /api/medical/patients/{id}/snapshots` | 阶段快照列表 + 生效计划 + 观察窗/最小反馈配置 |
| `POST /api/medical/patients/{id}/snapshots` | 生成阶段快照（可传 period_start/period_end/refresh/correction_reason）；确定性聚合、幂等、不可变 |
| `GET /api/medical/snapshots/{id}` | 快照详情：聚合、证据事实、证据索引、充分性、历史分析、派生调整草案、血缘 |
| `POST /api/medical/snapshots/{id}/analyze` | 阶段分析：充分性不足→need_more_info 不调用模型；否则调用 stage-analysis 并做证据/日期二次校验，失败降级 rule_fallback |
| `POST /api/medical/analyses/{id}/adjustment-draft` | 仅 adjust_draft 可生成；调用 adjustment-draft，双端校验证据，生成草案 vN+1（不改原生效计划） |

> 注册/登录/当前用户等返回结构见 `src/types/auth.ts` 与 `backend/schemas.py`；未列出的旧 `/api/integration/*`、家庭码与量表/打卡/处方接口已全部移除。

## 内部结构化 LLM 调用（切片 3）

- 服务实现：`backend/services/llm_gateway.py` 的 `call_llm(conn, purpose, payload, patient_id=..., related_type=..., related_id=..., created_by_account_id=...)`。
- 用途（当前仅网关层，业务编排在后续切片）：`plan-draft`、`stage-analysis`、`adjustment-draft`；调用 `POST {LLM_GATEWAY_URL}/internal/llm/{purpose}`，带 `x-internal-token`。
- 每次调用先写 `llm_invocations` (`pending`)，再更新为 `success` / `invalid_output` / `timeout` / `error`；记录提示版本、模型、输出、错误码、耗时、自动重试次数、关联对象、调用账号、输入哈希与结构摘要（摘要不含完整患者文本）。成功输出保存在 `output_json`；失败不产生业务计划/分析。
- 错误映射：`LLM_TIMEOUT` → 504；`LLM_NOT_CONFIGURED`/`LLM_UNAVAILABLE`/`LLM_GATEWAY_UNAUTHORIZED` → 503；`LLM_INVALID_OUTPUT` → 422；其他上游失败 → 502 `LLM_UPSTREAM_ERROR`；错误消息明确告知“未生成任何计划”，前端/流程可转人工编写。
- 输入输出契约、提示版本与校验在 `server/llm/`（见 [server/README.md](../server/README.md)）；`LLM_MOCK=1` 仅用于测试/离线演示。

## 计划版本、冻结与审核（切片 4）

- 表：`plan_versions`（版本/状态/来源/内容/提交/审核/哈希/冻结快照/AI 调用/版本血缘）、`plan_tasks`、`task_instances`（迁移 v6）。
- 状态：`draft → pending_review → active | rejected`；新版本生效时旧 active → `superseded`，且旧版本仍为 pending 的实例改为 `cancelled`；部分唯一索引保证每患者最多一个 active。
- 冻结：提交时计算规范化内容哈希并保存 `frozen_json`；触发器禁止 pending/active/rejected/superseded 版本内容更新、禁止非草稿任务增改删、禁止删除计划版本；审核时再次校验哈希与当前任务一致。草稿可整版编辑。
- 审核：只有医护可审核，共享患者池，不因非提交人而拒绝；同账号（`submitted_by_account_id == 当前账号`）必须显式 `confirm_self_review=true`（通过/驳回都要求），并写审计；驳回必须 comment；审核意见上限 500。
- 任务实例：审核通过时按 `[max(start_date, 今天上海日期), end_date]` 的每日、每个 `schedule_times` 生成；`scheduled_at` 为 Asia/Shanghai 对应的 UTC ISO；同一 `(plan_task_id, scheduled_date, scheduled_time)` 唯一。计划周期上限 56 天；结束日期早于今天拒绝提交/生效。
- 差异：详情返回与上一个版本（version_no 较小者）的 `diff_from_previous`（计划信息字段 + 任务 added/removed/changed）；不依赖模型。
- AI 草案：要求资料完整性 ready 且 `allow_ai`；先调 plan-draft（当前评估 + 有效参考方案 + 偏好 + 日期约束），Node 校验通过后 Python 再校验；若 Python 二次校验失败，把调用改记 `invalid_output` 并返回 `LLM_INVALID_OUTPUT`，不创建计划；成功后创建草稿并关联 `llm_invocations.related_type='plan_version'`。
- 审计动作：`plan.draft_created`、`plan.ai_draft_generated`、`plan.draft_updated`、`plan.submitted`、`plan.approved`、`plan.rejected`；审核记录包含 `self_review_confirmed` 与 `instance_count`。
- 边界：AI 草案不自动提交/不自动生效；所有计划（AI 或人工）必须经审核；未审核不生成任务实例；管理员不访问计划接口；患者只读当前生效计划与今日任务（无历史草案/驳回内容）。

## 任务反馈、更正与不适高优跟进（切片 5）

- 表：`task_feedback`（任务实例唯一）、`task_feedback_revisions`（只追加触发保护）、`followups`（去重键唯一；含 adjust_count/last_adjusted_at 供切片 6 提醒调整）。
- 三态：`completed` / `partial` / `not_completed`；标签：`forgot` / `unclear` / `time_unsuitable` / `discomfort` / `other`。患者 reporter 仅 `self` / `family`；医护补录 reporter=`medical`、source=`medical_backfill`。
- 可反馈条件：任务实例属于当前患者、未取消、执行日期 ≤ 今天（Asia/Shanghai）；未来任务 422 `TASK_NOT_YET_DUE`；取消实例 409 `TASK_CANCELLED`。提交反馈后同步 `task_instances.status`。
- 幂等：同一实例不存在反馈时创建；已存在且 state/tags/note/reporter 完全一致 → 返回已有反馈与 `idempotent_replay:true`（不新增修订/审计）；不一致 → 409 `FEEDBACK_ALREADY_EXISTS` 并引导更正。
- 24h 更正：患者端仅可更正 `source=patient` 且 `created_at` 24h 内的反馈（`FEEDBACK_CORRECTION_WINDOW_CLOSED` 403）；医护补录的不可由患者改；医护更正无时间窗。更正/补录必须 `reason`；无实际变化 422 `FEEDBACK_NO_CHANGES`。
- 不适：标签含 `discomfort` 时必须填写 note（`DISCOMFORT_NOTE_REQUIRED`）；每次创建/更正/补录在同一事务内确保 `T-01` 高优跟进（`dedupe_key=T-01:feedback:<feedback_id>`，同一反馈只建一条，不受冷却抑制）；后续更正去掉不适标签也不自动关闭/删除；不自动修改计划、任务或给出诊断。审计写 `feedback.created` / `feedback.corrected` / `feedback.backfilled` 与 `followup.created`。
- 历史：`feedback_history` 返回最近 N 天（1–60）非取消任务或含反馈的旧版本任务；每项含反馈及其修订；没有反馈的项保持 `pending`，并明示“不会被判定为未完成”。
- 权限：患者仅本人历史/本人反馈；医护可查看全部患者并补录/更正；管理员不可访问以上接口。

## 规则跟进、提醒调整、站内消息与配置（切片 6）

- 迁移 v8：重建 `followups`（状态 `open/in_progress/pending_confirmation/resolved/cancelled`；新增 `problem_key`、`config_version`、`handled_by_account_id`、`reopens_followup_id`；活动跟进按 `problem_key` 部分唯一），新增 `followup_events`（只追加）、`trigger_logs`、`reminder_adjustments`、`config_versions`、`messages`、`task_instances.reminder_at`。
- 配置：`config_versions` 默认 v1（演示阈值，非临床标准）；`GET/PUT /api/admin/config` 仅管理员；每次保存生成 `version_no+1`，后端严格校验范围（阈值 1–10、窗 1–30 天、宽限 1–168h、冷却 0–168h、前移 5–120min）；审计 `admin.config.updated`；历史触发/跟进保留其 `config_version`。
- 规则（反馈/更正/补录后评估；T-01 在反馈事务内即时处理）：T-02 近 N 天 `forgot` ≥阈值 → 同意范围内调整提醒或 `pending_confirmation`；T-03 `unclear` ≥阈值 → 讲解/示范跟进；T-04 `time_unsuitable` ≥阈值 → 协商/先调提醒；T-06 `partial/not_completed` 且无明确原因（无标签或仅 other）≥阈值 → 人工复核；T-05 巡检：活动计划任务到期+宽限仍无反馈 → 核实跟进（绝不写 `not_completed`，每任务只核实一次）。
- 去重/冷却/并发：`BEGIN IMMEDIATE` 事务内先查活动 `problem_key`，存在则追加证据/事件并记 `reused`；无活动时查最近已解决/取消，冷却期内只记 `suppressed_cooldown`，冷却后新建并填 `reopens_followup_id`（仅 resolved）；T-01 永不受冷却/活动唯一抑制（`problem_key=T-01:feedback:<id>`）；数据库部分唯一索引与 IntegrityError 兜底保证并发只建一个；`trigger_logs` 记录 created/reused/suppressed_cooldown/pending_confirmation/skipped_verify_once。
- 提醒调整：仅当患者当前偏好 `allow_reminders=true`、候选时间落在 allowed 时段、不在免打扰、候选日自动消息数+1 ≤ `daily_limit`、与其他待执行提醒间隔 ≥ `min_interval_minutes`、`reminder_at` 前移后仍晚于当前+5 分钟、存在该任务的未来 pending 实例时执行；只改 `task_instances.reminder_at`（不改 `scheduled_at`/`scheduled_time`）；同一跟进最多 1 次（`adjust_count` + `reminder_adjustments.followup_id` 唯一）；失败转 `pending_confirmation`；成功置 `in_progress`；写事件/审计/患者交易性调整通知；并发唯一冲突兜底。
- 状态机：`open → in_progress`（开始处理）、`open/in_progress → pending_confirmation`（必须原因）、`open/in_progress/pending_confirmation → resolved`（处理说明 + `manual_confirmed=true` 人工确认；写 resolved_by/at）、活动 → `cancelled`（必须原因）、`resolved → in_progress`（重开必须原因；唯一冲突 409）；非法跳转 409；每次状态变化/证据/调整/消息写 `followup_events`（只追加）。
- 站内消息：`messages`；模板与 `dedupe_key` 唯一；自动提醒（`verification`）严格按患者提醒偏好（关闭/允许时段/免打扰/每日上限/最小间隔）不满足则不发，仍保留跟进并记录 `message_suppressed`；T-01 高优通知所有正常医护账号（内部待办不受患者偏好限制）并发患者不适回执；调整通知为交易性不占自动配额。患者/医护可列表与标记已读，越权 403/404。
- 巡检：`run_patrol` 供 `POST /api/medical/patrol` 与内置守护线程（`PATROL_ENABLED` 默认 1、`PATROL_INTERVAL_SECONDS` 默认 120；测试/E2E 设 0）；仅处理 active 计划中 `scheduled_at + grace_hours < now` 且无反馈的 pending 实例；补录后不改任务状态/不自动关跟进。

## 阶段快照、AI 分析与调整草案（切片 7）

- 迁移 v9：`plan_versions` 增 `change_type`（initial/adjustment）、`source_snapshot_id`、`source_analysis_id`；新增 `stage_snapshots`、`stage_analyses`（均带禁止 UPDATE/DELETE 的只追加触发保护）。
- 快照：`POST /patients/{id}/snapshots`，默认最近 `stage.period_days`（14）天、结束不晚于今天、最长 90 天；必须存在 active 计划且观察窗内 ≥1 条当前反馈；聚合 `expected_occurrences / feedback_count / completed / partial / not_completed / no_feedback_count / completion_rate / feedback_coverage / barrier_distribution / followup_count / followup_open / followup_resolved / auto_adjust_count / reconciliation`，并生成 `facts`（feedback:<id>、occurrence:<id> 仅到期无反馈、followup:<id>）与 `evidence_index`、`content_hash`；同患者+计划+观察窗+版本唯一；同窗口重复请求幂等返回既有；`refresh=true` 时内容未变返回既有，内容变化需 `correction_reason` 并生成 `version_no+1`、`supersedes_id` 指向旧快照；旧快照只读不可变。
- 充分性：`stage.min_feedback` 默认 3；不足时 `analyze` 直接记录 `source=sufficiency_rule`、`conclusion=need_more_info`，**不调用模型、不产生 llm_invocations、不可生成草案**。
- 阶段分析：调用网关 `stage-analysis`（仅发送快照事实/聚合、当前计划任务、患者编号/年龄、下次复评日期）；Python 二次校验结论枚举、理由非空、每条证据 ID 属于该快照 facts、`next_review_date` 与约束一致；失败/证据非法/超时/未配置等 → `stage.analysis_fallback`，写入 `source=rule_fallback, degraded=1, conclusion=need_more_info`，不生成草案；后端保留调用失败审计；成功写 `stage.analysis_created`，分析记录不可修改删除。
- 调整草案：仅最新/指定分析 `adjust_draft` 可生成；按 base 生效计划 + 分析 + 快照 facts 调 `adjustment-draft`；Python 再校验变更/任务证据属于快照或保留任务的旧证据、日期约束、结构；通过 `plans._normalize_content(..., source=manual, extra_allowed_refs=snapshot facts)` 校验后以 `change_type=adjustment`、`based_on_version_id=生效版`、快照/分析/AI 调用 ID 保存为 draft；幂等返回既有草案；**不改原生效计划**；走既有草稿编辑→提交冻结→审核（同账号显式确认）→生效，旧版归档与未执行实例取消；新版本 `diff_from_previous` 优先对比 `based_on_version_id`；旧快照/反馈不改写。
- 审计动作：`stage.snapshot_created`、`stage.analysis_created`、`stage.analysis_fallback`、`stage.analysis_sufficiency`、`plan.adjustment_draft_generated`；血缘可从 plan_version → source_analysis → source_snapshot → facts/feedback/followup 追溯。
- 权限：快照/分析/调整草案仅医护；管理员与患者不可访问；待审核/拒绝患者不可见（404）。

## 测试

```bash
python -m pytest backend/tests -q       # 36 项：账号审核/会话限流/对象级越权/档案与偏好/临床/计划冻结审核/LLM 调用审计/旧库备份
node scripts/e2e.mjs                     # 隔离后端+Vite+浏览器真实点击（详见根 README）
```

- 测试使用临时 SQLite，不污染 `backend/data/rehab.db`；`REHAB_AUTO_SEED=0`、`PATROL_ENABLED=0`；P0 最终共 52 项 pytest（含种子计划/反馈幂等验收）。
- 并发/去重/快照不可变/证据校验等约束随对应切片补充；已有权限与审计约束为后续基础。

## 目录

```
backend/
  app.py / main.py        # 应用工厂与 uvicorn 入口
  config.py / db.py / migrations.py
  security.py / deps.py / errors.py / audit.py / schemas.py / timeutil.py
  services/accounts.py    # 注册审核、会话、管理员账号管理、限流
  services/patients.py    # 患者档案、提醒偏好、医护患者列表
  services/clinical.py    # 评估/参考方案（只追加/更正）、资料完整性、患者只读
  services/llm_gateway.py # 内部 LLM 网关调用、llm_invocations 审计、错误映射、健康检查
  services/plans.py      # 计划草案/编辑/冻结/审核/任务实例/差异/患者当前计划
  services/feedback.py   # 三态反馈/24h 更正/医护补录/修订历史/T-01 高优跟进/反馈历史
  services/rules.py      # T-02～T-06 规则、去重冷却、提醒调整、巡检、跟进状态机与时间线
  services/rules_config.py # 配置版本、默认阈值/模板、校验与更新
  services/messages.py   # 站内消息、模板替换、去重、偏好约束、未读/已读
  services/stage.py      # 阶段快照聚合/幂等/不可变、充分性、阶段分析与证据校验、调整草案生成
  routers/auth.py|admin.py|patient.py|medical.py
  routers/plans.py       # /api/medical/plans/* 与 /api/patient/plan
  routers/feedback.py    # /api/patient/task-instances|feedback|history 与 /api/medical/followups|feedback-history|feedback
  routers/followups.py   # 跟进详情/状态机/巡检/消息与 /api/admin/config
  routers/stage.py       # 阶段快照、阶段分析、调整草案接口
  seed.py                 # 合成演示种子 / --reset / --force
  tests/                  # pytest
```
