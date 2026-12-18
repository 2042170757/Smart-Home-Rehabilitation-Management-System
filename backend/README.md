# Rehab Python 数据后端（:8000）

小柱 / 智能居家康复管理系统的**唯一数据源**：FastAPI + SQLite（标准库 `sqlite3`），
为 Vite 代理的 `/api/integration/*` 以及 Node 聊天服务的评估检索提供数据。
Node 服务（`:8002`）只保留 LLM 流式对话与 chatbot 辅助路由。

```
家长端 React (:5175) --/api/integration/*-->  Rehab Python (:8000)  -->  backend/data/rehab.db
                     --/api/chatbot/*------->  Node LLM (:8002)      -->  GET /api/integration/assessment/search
```

## 文件

| 文件 | 说明 |
|---|---|
| `main.py` | FastAPI 应用、全部路由、CORS、请求校验与序列化 |
| `db.py` | SQLite 连接、建表 SQL、`init_db()`（空库自动种子 + `meta.seeded` 幂等标记） |
| `seed.py` | 演示种子数据（相对首次启动日期动态生成） |
| `common.py` | 时间 / ID / 家庭码 SHA-256 等小工具 |
| `smoke_test.py` | 端到端冒烟测试（仅标准库 `urllib`，自动启停临时 uvicorn + 临时数据库） |
| `requirements.txt` | 唯一需要的第三方包：FastAPI / Uvicorn / Pydantic |
| `data/rehab.db` | 运行时自动创建的 SQLite 数据库（已由根 `.gitignore` 忽略） |

## 安装与启动

要求 Python ≥ 3.10，本机已安装 fastapi / uvicorn / pydantic，无需额外 pip 包：

```bash
python -m pip install -r backend/requirements.txt   # 仅首次或换机器时需要
```

三种等价启动方式（任选其一）：

```bash
# 1) 在 backend/ 目录（README 约定命令）
cd backend
python -m uvicorn main:app --port 8000

# 2) 在 backend/ 目录，直接运行脚本（等价于 python main.py）
python main.py

# 3) 在仓库根目录（package.json 的 npm run backend / npm run dev:all 即此方式）
python -m uvicorn main:app --app-dir backend --host 127.0.0.1 --port 8000
```

也可在仓库根目录执行 `npm run backend`（只启动本服务）或 `npm run dev:all`
（同时启动 :8000 / :8002 / :5175）。启动成功后：

- `GET http://localhost:8000/health`（或 `/api/integration/health`）→ `200 {"status":"ok",...}`
- Swagger 文档：<http://localhost:8000/docs>

## 数据与种子

- 数据文件：`backend/data/rehab.db`（目录/文件不存在时自动创建；`REHAB_DB_PATH`
  环境变量可覆盖，供测试或演示使用；相对路径相对 `backend/` 解析）。
- **空库首启自动种子**；`meta.seeded` 标记 + 确定性种子 ID 保证重启/并发启动不会重复种子。
  对已有数据的数据库不会注入种子。
- **旧版库自动升级（`schema_version` 1 → 2）**：v1 库的 7 条种子打卡原本没有支具/睡眠字段；
  新代码启动时会在同一事务里只给这些种子行（`seed_trk_P00001_*`）回填
  `brace_worn / brace_hours / brace_skin_issue / sleep`，原有四个 `symptoms` 字段与所有用户提交记录
  保持不变，幂等且只执行一次（升级后 `meta.schema_version=2`）。**无需删库，重启后端即可生效。**
- 重置演示数据：停止服务后删除 `backend/data/rehab.db*`，下次启动重新按当天日期生成。
- 日期均相对**首次启动当天**动态生成：评估（约 90 天前、3 天前）、训练处方（2 天前）、
  打卡（今天及之前连续 6 天，共 7 条，昨天为未完成训练打卡示例）、待填量表（1 天前）。
  7 条打卡的 `symptoms` 带支具/睡眠字段：7 天均 `brace_worn=true`、其余 6 天 `brace_hours` 为 14–17 小时
  （漏训练日为 10 小时）、`brace_skin_issue` 含 1 天“轻微发红”示例、`sleep` 为 3–5，
  保证支具趋势、支具依从率、睡眠展示非 0/非默认值。

### 种子账号

| 家庭码 | 患者 | 说明 |
|---|---|---|
| `ABC123` | P00001 小明（男，9 岁，135cm） | 风险评估 `medium`：2 条评估历史（low → medium，最新为 `seed_asm_P00001_002`）、训练处方、7 天打卡（含支具 10–17h/皮肤/睡眠 3–5 字段）、1 个 pending `SRS-22`、1 条 `active` 康复处方 |
| `XYZ789` | P00002 小红（女，12 岁，152cm） | 风险评估 `low`：1 条评估、1 条训练处方、1 条 `active` 康复处方 |

家庭码只以 **SHA-256** 摘要在库中保存：`sha256(trim(code).upper())` 的 64 位十六进制，
`family_links` 表没有明文字段；登录时同一规则归一化后比对，因此大小写不敏感、
首尾空格可忽略。明文测试码只出现在 `seed.py` 的种子常量与 README 中，不写入 SQLite。

种子 ID 稳定（`seed_asm_*` / `seed_plan_*` / `seed_trk_*` / `seed_task_*` / `seed_rx_*`），
方便联调与断言。除上述内容外，种子还带有 Phase 6 的 `translated_summary_text`
与 `translated_plan_content`（家长友好版 JSON），以及处方页所需的纯文本 `content`。

## 端点一览

前缀均为 `/api/integration`。所有响应 `Content-Type: application/json; charset=utf-8`。
所有路径（含错误响应）都带 `Access-Control-Allow-Origin: *`；
任意 `OPTIONS` 预检返回 `204`，并按请求回显 `Access-Control-Request-Headers`
（`Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS`）。

| # | 方法 & 路径 | 行为 |
|---|---|---|
| 16 | `GET /health`、`GET /api/integration/health` | `200 {status:"ok", database:"ok", seeded:true, ...}` |
| 1 | `POST /family/login` `{family_code}` | 200 `{patient_id, display_name, sex, age, height_cm, session_id}`；无效 404；空 400；`session_id = session_{patient_id}_{毫秒时间戳}` |
| 2 | `GET /assessment/summary/{patientId}` | 最新评估（`created_at` 倒序）；无则 **404，响应体为 JSON `null`** |
| 3 | `GET /assessment/history/{patientId}` | 全部评估，`created_at` 倒序；无则 `[]` |
| 4 | `GET /assessment/search?name=xxx` | 按患者姓名返回评估数组（见下）；无则 `[]` |
| 5 | `POST /assessment/push` | 201 完整新记录；缺 `patient_id` 400；自动生成 `summary_id`/`created_at`/`session_id`，`risk_label` 缺省按 `risk_level` 推导，`concerns`/`recommendations` 归一为数组 |
| 6 | `GET /plan/pending/{patientId}` | 该患者**全部**训练处方，`created_at` 倒序；无则 `[]` |
| 7 | `POST /plan/push` | 201 完整新处方（`status` 缺省 `pending`，`updated_at=null`）；缺 `patient_id`/`plan_content` 400。`PATCH /plan/{planId}/status {status}` → 200 更新后记录（写入 `updated_at`）；不存在 404；缺 `status` 400 |
| 8 | `POST /tracking/submit` | 同 `patient_id + tracking_date` **upsert**（保留原记录 `id`）；201 `{status:"ok", id}`；缺关键字段 400。`symptoms` 除原有 `pain_level/pain_location/abnormal_symptoms/mood` 外，向后兼容地保留可选 `brace_worn: bool`、`brace_hours: 0..24`、`brace_skin_issue: str`、`sleep: 1..5`（见下）。`GET /tracking/{patientId}?from=&to=` 按 `tracking_date` 倒序，`from`/`to` 为闭区间，可只传其一；无则 `[]` |
| 9 | `GET /scale/pending/{patientId}` | 仅 `pending`，`created_at` 倒序（最新在前），字段严格为 `task_id, patient_id, patient_name, session_id, scale_id, status, created_at`，**不含 `scale_data`** |
| 10 | `POST /scale/push` | 201 `{task_id, status:"pending", scale_id}`；缺 `patient_id`/`scale_id` 400；**接受额外 `therapist_name`/`patient_name` 等字段（不会 422）**；`session_id` 缺省 `scale_session_*` |
| 11 | `POST /scale/submit` `{task_id, session_id?, patient_id?, scale_data}` | 缺 `task_id`/`scale_data` 400；任务不存在 404；已完成 409；成功 200 `{status:"completed", task_id}`，持久化 `scale_data` 与 `submitted_at`，任务从 pending 消失（条件 UPDATE 原子防并发重复提交） |
| 12 | `GET /scale/results/{sessionId}` | 该 session 全部任务（pending + completed），字段 `task_id, patient_id, session_id, scale_id, status, scale_data, created_at, submitted_at`；无则 `[]` |
| 13 | `GET /scale/results/by-patient/{patientId}` | 该患者**仅已完成**结果，`submitted_at/created_at` 倒序；无则 `[]`；路由先于 `{sessionId}` 注册，不冲突 |
| 14 | `GET /patient/{patientId}/prescriptions` | `{patient_id, prescriptions:[{id, patient_id, session_id?, title?, content, status, created_by?, created_at, updated_at}], total}`；时间戳为 **epoch 秒整数**；按 `created_at` 倒序；无则 `prescriptions: [], total: 0` |
| 15 | `POST /patient/prescriptions/feedback` `{prescription_id, patient_id, feedback_type: ack\|progress\|completed\|question, content?, rating?}` | 200 `{id}` 并持久化；处方不存在 404；缺字段/非法类型 400。`feedback_type=completed` 时同步把处方 `status` 置为 `completed` 并更新 `updated_at`；其余类型不改变处方状态 |

### 兼容性约定（与旧 Node 后端 / 当前前端的差异处理）

- **错误体**：`{error, status:"error", detail}`（兼容旧 Node 的 `error/status` 与 FastAPI 的 `detail`）。
  唯一例外是 `assessment/summary` 的 404 按要求返回裸 `null`。
- **请求体校验**：手写校验，缺必填字段统一 `400`（不会出现 422）；请求体不是合法 JSON 对象也是 400。
  多余字段一律忽略而不会报错（量表 push 的 `therapist_name` / `patient_name` 即属此类）。
- **`assessment/search`**：按 `family_links.display_name`（优先）或评估记录里保存的 `patient_name`
  做大小写不敏感匹配（`casefold`）；先精确匹配，无精确结果时退化为子串匹配。
  姓名取自链路时两侧均支持 URL 解码，并额外容忍双重编码；返回完整评估对象（含
  `concerns`/`recommendations`/`translated_summary_text`），`created_at` 倒序。空/缺失 `name` 返回 `[]`。
  已注册患者的 `patient_name` 始终解析为 `display_name`（推送时即使带了别名也不会覆盖展示名）。
- **`assessment/push`**：允许为未注册患者推送（理疗师端新患者场景）；`patient_name` 未传时回退到
  `display_name`；`risk_level` 规范化小写；`translated_summary_text` 若传对象/数组会自动
  `json.dumps` 成字符串（与前端 `JSON.parse` 约定一致）。
- **`plan/pending`** 尽管叫 pending，与旧接口一致返回该患者**所有状态**的处方（前端状态徽标会显示
  `pending/acknowledged/in_progress/completed`），按 `created_at` 倒序。
- **`tracking` / `symptoms`（v2 支具·睡眠增强，SQLite 列不变，仍存 `symptoms` JSON）**：
  - 原有四字段 `pain_level / pain_location / abnormal_symptoms / mood` 始终存在；缺失时默认
    `0 / "" / [] / 0`；`total_duration_min` 负数归零；upsert 保留原 `id` 并刷新 `submitted_at`。
  - 可选字段 `brace_worn: bool`、`brace_hours: number(0-24)`、`brace_skin_issue: str`、`sleep: number(1-5)`
    在请求提供时规范化并**原样回传**：`brace_worn` 接受 bool / 0/1 / `"true"|"false"` 等；`brace_hours`
    clamp 到 `0..24`（如 30→24）；`sleep` clamp 到 `1..5`（如 9→5）；`brace_skin_issue` 去首尾空格、
    空值归 `"无"`。显式 `false` / `0` 会保留（不会因 falsy 被丢弃）。
  - **向后兼容**：旧客户端只传四字段时，响应 `symptoms` 仍只含原四字段（不虚构可选值）；
    新前端（同时传四字段与上述可选字段）提交后刷新/重新登录，通过 `GET /tracking/{patientId}`
    可回读到支具佩戴、时长、皮肤与睡眠值。可选键为 `null`/缺省时视为未提供。
  - 读回/映射：`brace_worn` → 支具 `worn`、`brace_hours` → `hours`、`brace_skin_issue` → `skinIssue`、
    `sleep` → `sleep`；未提供可选字段的历史记录由前端回退默认值（未佩戴 0h / 皮肤“无” / 睡眠 3）。
- **量表**：`results/{sessionId}` 中 pending 记录的 `scale_data`/`submitted_at` 为 `null`；
  `by-patient` 只含 `completed`。`scale/submit` 不强制请求体的 `session_id` 与任务一致（与旧接口一致，
  以 `task_id` 为准），`scale_data` 接受任意非 null JSON。
- **处方反馈**：以 `prescription_id` 为准校验处方存在；`patient_id` 按请求记录。
  完成态联动仅发生在 `feedback_type=completed`（`progress/ack/question` 不会把处方改成未知状态，
  避免 `PrescriptionsPage` 的 `STATUS_LABELS` 出现无法显示的状态）。
- **CORS**：自带轻量中间件（非 Starlette 默认），确保预检是 `204` 而非 `200`，且错误/404 响应也带 CORS 头。

## 冒烟测试

`smoke_test.py` 仅用标准库 `urllib`，默认**自行**在 `127.0.0.1:8000` 启动 uvicorn，
数据库指向临时目录（通过 `REHAB_DB_PATH`），**不会读写默认的 `backend/data/rehab.db`**；
测试结束后停止进程、删除临时库。若 8000 已被占用，会提示改用 `--port`。

```bash
# 在仓库根目录或 backend/ 均可
python backend/smoke_test.py

# 8000 被占用时换端口（使用临时库，不影响已运行的服务）
python backend/smoke_test.py --port 8010

# 保留临时数据库与服务器日志以便排查
python backend/smoke_test.py --keep-db
```

最近一次运行结果（2026-12-18，Python 3.12.6 / FastAPI 0.141.1 / Uvicorn 0.52.3）：

```
======================================================================
SMOKE TEST PASSED — 273 checks, all green (6.0s)
======================================================================
覆盖: 健康/CORS · 两家庭码登录+大小写+空/无效 · 评估 summary/history/search/push/404 null
      · 训练处方 pending/push/PATCH · 打卡 7 天动态种子/支具·睡眠字段/from-to/upsert · 量表
      push->pending->submit->清空->results(session/by-patient)->409 · 处方查询/反馈/状态联动
      · 家庭码 SHA-256 落库（无明文）· SQLite 行数/种子幂等 · 重启持久化
      · 旧版库 schema_version 1->2 自动回填支具/睡眠字段（幂等，不重复迁移）
```

测试覆盖要点：

1. 健康检查、`OPTIONS` 预检（204 + `Allow-Origin: *` + methods/headers）、普通跨域响应与 404 CORS 头。
2. 两个种子家庭码登录（字段严格 6 个）、大小写不敏感、首尾空格、无效 404、空/缺失 400。
3. 种子评估 summary/history；404 JSON `null`；`assessment/search` URL 编码/大小写/未找到；
   `assessment/push` 201、缺 `patient_id` 400、最新/历史排序、别名不覆盖 `display_name`。
4. 训练处方查询（含 Phase 6 翻译 JSON 结构校验）、push 201、倒序、PATCH 状态/404/400。
5. 打卡 7 条动态日期（连续、覆盖本周）、`from/to` 闭区间、submit 201、同日 upsert 不增行、字段回读一致。
   **v2 支具/睡眠**：种子 7 条均含 `brace_worn=true`、`brace_hours` 10–17、`brace_skin_issue`（含“轻微发红”）、
   `sleep` 3–5；旧版 payload（仅 4 字段）兼容且不虚构可选键；显式 `false/0` 保留；越界值 30→24、9→5
   被规范化；完整新 payload 提交后 GET 回读支具/睡眠值一致；SQLite 中亦按最终值持久化。
6. 量表：种子 pending 结构与 `scale_data` 排除；带 `therapist_name/patient_name` 额外字段 push 201；
   多任务/多会话；`results/{session}` 含 pending+completed；提交后 pending 消失；`by-patient` 仅 completed
   且按 `submitted_at` 倒序；重复提交 409 且不覆盖数据；未知任务 404；缺字段 400；种子 pending 保留。
7. 处方：epoch 秒校验、`active` 种子、未知患者空结构、反馈 400/404、4 种反馈、`completed` 联动状态、
   其他类型不改状态；直接查 SQLite 验证反馈逐条持久化（内容/评分/关联）。
8. 直接检查 SQLite：`family_links` 无明文列、SHA-256 摘要与 `abc123`/`XYZ789` 匹配、
   数据库文件字节不含明文、各表行数与预期一致、种子 ID 各出现一次、`meta.seeded=1`。
9. 停止并**重启** uvicorn（同一数据库）：登录/全部 API 快照与重启前完全一致、行数不变（不重复种子）、
   两次启动日志均无 Traceback/ERROR。
10. 旧版数据库升级：把已完成测试的库复制成 v1（移除种子行的支具/睡眠并置 `schema_version=1`），
    仅重启服务即可自动回填 7 条种子行；旧四字段值不变、用户提交记录不变、行数不变、只迁移一次。

额外兼容验证：仓库既有 `src/tracking/__tests__/scaleIntegrationTest.mjs` 的完整流程断言
（下发 → 待填 → 提交 → 待填清空 → 查看结果 → 总分 36 一致）已用本后端实际跑通，
输出 `🎉 量表系统集成测试全部通过！`。

> 备注：Node v24.14.1 / Windows 下该脚本通过后会在显式 `process.exit()` 时触发
> libuv `Assertion failed ... async.c line 76`（退出码非 0），与本后端无关；
> 将其改为 `process.exitCode = passed ? 0 : 1` 后退出码为 0。该测试文件属 `src/**`，
> 本次未改动，供前端/联调同学参考。

## 数据库结构（简述）

| 表 | 关键列 |
|---|---|
| `meta` | `key/value`（`seeded=1`、`schema_version`） |
| `family_links` | `patient_id PK`、`family_code_hash UNIQUE`、`display_name/sex/age/height_cm/weight_kg/created_at` |
| `assessments` | `summary_id PK`、`patient_id`、`session_id`、`risk_level/risk_label/summary_text`、`concerns`/`recommendations`（JSON）、`translated_summary_text`、`created_at` |
| `plans` | `plan_id PK`、`patient_id`、`therapist_name`、`plan_content`、`status`、`translated_plan_content`、`created_at/updated_at` |
| `tracking` | `id PK`、`patient_id + tracking_date UNIQUE`、`exercises_completed/symptoms`（JSON）、`total_duration_min`、`notes`、`submitted_at` |
| `scale_tasks` | `task_id PK`、`patient_id`、`session_id`、`scale_id`、`status`、`scale_data`（JSON，可空）、`created_at/submitted_at` |
| `prescriptions` | `id PK`、`patient_id`、`session_id/title/content/status/created_by`、`created_at/updated_at`（INTEGER epoch 秒） |
| `prescription_feedback` | `id PK`、`prescription_id`、`patient_id`、`feedback_type`、`content`、`rating`、`created_at` |

时间约定：除处方时间戳为 epoch 秒整数外，其余 `created_at/submitted_at/updated_at` 均为
UTC ISO-8601 毫秒字符串（`...Z`，可被 `new Date()` 直接解析）；`tracking_date` 为本地日期
`YYYY-MM-DD`。排序对同毫秒记录用 `rowid DESC` 兜底，保证稳定倒序。
