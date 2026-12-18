# 小柱 (XiaoZhu) — 儿童脊柱健康 AI 陪伴助手

> 康复师做判断，家长做执行。小柱是康复师指令的承接层，连接诊室内外。

## 架构

```
家长端 (Vite :5175)              小柱 Node (:8002)            Rehab Python (:8000)
+------------------+           +---------------------+      +----------------------+
|  React SPA       |--HTTP/WS--| LLM 流式对话         |--HTTP-| 数据 CRUD (SQLite)   |
|  (Zustand + Vite)|           | WebSocket 代理       |      | 演示数据种子          |
|                  |           | chatbot 辅助路由      |      | 家庭码管理 (SHA-256) |
+------------------+           +---------------------+      +----------------------+
        |                                                             |
        +-------- HTTP (Vite 代理) ----------------------------------+
                 /api/integration/* -> :8000
                 /api/chatbot/*     -> :8002
```

**Python 为唯一数据源**（SQLite），Node 负责 LLM 流式对话与 chatbot 辅助接口，并代理少量评估查询到 Python。

## 技术栈

| 层 | 技术 |
|---|------|
| 前端 | React 19 + TypeScript 6 + Vite 8 + Tailwind CSS 4 |
| 状态管理 | Zustand 5 |
| 路由 | React Router 7 |
| LLM | DeepSeek 兼容 API（HTTP 非流式 + WebSocket SSE 代理） |
| 后端运行时 | Node.js + tsx（:8002）；Python FastAPI + Uvicorn（:8000） |
| 数据后端 | SQLite（Python 标准库 `sqlite3`，文件 `backend/data/rehab.db`） |

## 前置条件

- **Node.js ≥ 20.19**（Vite 8 要求；推荐 Node 22/24）
- **Python ≥ 3.10**（数据后端）
- 可访问 DeepSeek API 的 API Key
- 无需单独 clone 其他仓库：本项目已内置兼容原 `Rehab-main` 数据契约的 Python 后端

## 快速开始

以下命令均在仓库根目录执行（PowerShell / bash 均可）。

### 1. 安装依赖

```bash
npm install
python -m pip install -r backend/requirements.txt
```

> 如果系统命令是 `python3` 而不是 `python`，把上面的 `python` 换成 `python3`；也可以设置 `PYTHON` 环境变量指向解释器。

### 2. 配置 API

复制配置模板并填入你自己的 Key：

```bash
# PowerShell
Copy-Item server/env.example server/.env

# bash / zsh
cp server/env.example server/.env
```

编辑 `server/.env`（该文件已被 `.gitignore` 忽略，不要提交）：

```env
DEEPSEEK_API_KEY=sk-your-key-here
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-chat
```

说明：

- `server/.env` 现在会被**自动加载**（按文件位置解析，不依赖启动时的 cwd）；根目录 `.env` 仅作为 fallback；进程环境变量优先级最高。
- `DEEPSEEK_MODEL` 默认 `deepseek-chat`。本项目已实测 `deepseek-chat`、`deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4-pro` 均可用；若配置的模型不存在，会自动回退一次 `deepseek-chat`（可用 `DEEPSEEK_FALLBACK_MODEL` 覆盖）并记录告警。
- `DEEPSEEK_BASE_URL` 末尾带 `/` 或已含 `/v1` 都可以，服务端会归一化，不会拼出 `/v1/v1`。
- 可选：`DEEPSEEK_MAX_TOKENS_CAP`（默认 8192；推理模型输出预算耗尽时，自动放大 `max_tokens` 重试，最多 2 次）、`DEEPSEEK_TIMEOUT_MS`（默认 60000）、`DEEPSEEK_STREAM_IDLE_TIMEOUT_MS`（30000）、`DEEPSEEK_STREAM_TIMEOUT_MS`（120000）、`REHAB_API_BASE`（默认 `http://127.0.0.1:8000`）。
- 走代理时设置常见环境变量 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` 即可；TLS 私有证书问题请用 `NODE_EXTRA_CA_CERTS`（或 Node ≥ 22.15 的 `NODE_OPTIONS=--use-system-ca`），不要关闭证书校验。

### 3. 启动

**推荐：一条命令同时启动三个服务**

```bash
npm run dev:all
```

启动后会分别输出 `[backend]`、`[llm]`、`[web]` 日志；按 `Ctrl+C` 会同时停止它们。随后浏览器打开：

**http://localhost:5175**

如果更喜欢分开看日志，也可以开三个终端：

```bash
# 终端 1 — Python 数据后端 (:8000，首次启动自动建库并写入演示数据)
npm run backend

# 终端 2 — Node LLM 服务 (:8002)
npm run server

# 终端 3 — 前端 Vite (:5175)
npm run dev
```

健康检查：

- 数据后端：`http://localhost:8000/api/integration/health`
- LLM 服务：`http://localhost:8002/api/chatbot/health` → `{"llm":true}`
- 经 Vite 代理：`http://localhost:5175/api/integration/health`、`http://localhost:5175/api/chatbot/health`

后端首次启动会在 `backend/data/rehab.db` 创建 SQLite 数据库并自动种子（无需手工导入）。如需重置演示数据：停止服务后删除 `backend/data/rehab.db*`，再启动即可按当天日期重新生成。

### 测试账号

| 家庭码 | 患者 | 说明 |
|--------|------|------|
| `ABC123` | 小明（P00001，男，9 岁） | 中度脊柱侧弯风险；含 2 条评估历史、训练处方、7 天打卡、1 份待填 SRS-22、1 条康复处方 |
| `XYZ789` | 小红（P00002，女，12 岁） | 轻度姿态异常；含评估、训练处方、康复处方 |

家庭码以 SHA-256 摘要存储，不保存明文；登录时不区分大小写。

## 常用命令

| 命令 | 作用 |
|------|------|
| `npm run dev:all` | 同时启动 Python 数据后端、Node LLM 服务、Vite 前端 |
| `npm run backend` | 只启动 Python 数据后端（:8000） |
| `npm run server` | 只启动 Node LLM 服务（:8002） |
| `npm run dev` | 只启动 Vite（:5175） |
| `npm run build` | TypeScript 检查 + 生产构建到 `dist/` |
| `npm test` | 运行 Vitest 单元测试 |
| `npm run lint` | ESLint 检查 |
| `npm run test:ui` | 只读浏览器端到端冒烟（需先启动服务；使用本机 Chrome/Edge，不写数据库） |
| `python backend/smoke_test.py --port 8010` | Python 后端端到端冒烟（自动启停临时端口/临时库，不污染默认数据；不占用正在运行的 8000） |
| `node server/scripts/smoke-llm.mjs` | 需先启动 :8002；真实 LLM 链路检查：health / chat / WebSocket / session-summary（会发起真实 API 调用） |
| `node server/scripts/error-paths.mjs --expect=unconfigured` | 按脚本头部说明以空/无效 Key 覆盖启动服务后，检查未配置/错误 Key 的响应（不读取或打印真实 Key） |

> 后端冒烟测试如果 8000 端口已被占用，可以指定临时端口：`python backend/smoke_test.py --port 8010`。

## 功能

- **家庭码登录** — 康复师发放，SHA-256 摘要校验
- **小柱对话** — DeepSeek 流式 AI 对话（WebSocket 经 Vite 代理），失败时降级到规则回复
- **评估报告** — 康复师推送的脊柱评估结果与家长友好版解读
- **训练处方** — Schroth 个人化康复训练方案、动作卡片与康复师处方反馈
- **每日打卡** — 疼痛 / 训练 / 支具 / 情绪睡眠记录，历史回读与 7 天趋势、预警
- **量表填写** — SRS-22 等标准化量表；提交后进入「已完成」，报告页可查看得分
- **上下文引擎** — 患儿状态感知、多模型协作与对话要点提取

## 项目结构

```
.
├── src/                      # React 家长端
│   ├── pages/                # 登录、首页、报告、处方、训练、量表
│   ├── chatbot/              # 小柱 store / 组件 / 提示词 / WebSocket 传输
│   ├── tracking/             # 打卡数据、趋势与预警
│   ├── context/              # ChildContext 上下文工程
│   ├── services/             # 统一 API 封装（/api/integration）
│   └── api/                  # 量表定义/计分与旧版处方接口
├── backend/                  # Python FastAPI 数据后端 (:8000)
│   ├── main.py               # 路由 + CORS + 校验
│   ├── db.py / seed.py       # SQLite 建表、幂等种子
│   ├── smoke_test.py         # 后端冒烟测试
│   ├── requirements.txt
│   └── README.md             # 端点契约、种子数据、兼容性说明
├── server/                   # Node LLM / chatbot 服务 (:8002)
│   ├── index.ts              # HTTP + WebSocket 入口
│   ├── env.ts                # server/.env 加载与配置归一
│   ├── llmClient.ts          # DeepSeek 调用、模型回退、超时、错误分类
│   ├── llmTransport.ts       # HTTP/HTTPS + 代理传输
│   ├── sse.ts / chatMessages.ts
│   ├── routes/               # chatbot 辅助接口
│   └── env.example           # 环境变量模板
├── scripts/                  # 跨平台启动脚本（dev-all / run-backend）
└── FIXES.md                  # 本次启动修复的问题清单与验证记录
```

## 排查

- **登录一直提示“网络异常”**：确认 `8000` 端口的 Python 后端已启动；`GET /api/integration/health` 应返回 200。若缺少依赖，执行 `python -m pip install -r backend/requirements.txt`。
- **首页“小柱建议”显示占位/加载较慢**：建议接口依赖 DeepSeek；检查 `http://localhost:8002/api/chatbot/health` 返回 `{"llm":true}`，并查看 `[llm]` 日志。网络不可用时建议会回退为本地文案，对话会回退到规则引擎。
- **API 填了但仍提示 LLM not configured**：确认文件在 `server/.env`、字段名为 `DEEPSEEK_API_KEY`，修改后重启 `npm run server`。启动日志会打印 `[env] server/.env loaded`（不输出 Key）。
- **小柱建议/会话总结偶发 502、日志提示 `finish_reason=length，仅返回了 reasoning_content`**：推理模型把输出预算花在思考上；服务已自动放大 `max_tokens` 重试，必要时可调大 `DEEPSEEK_MAX_TOKENS_CAP` 或换用非推理模型（如 `deepseek-chat`）。
- **端口被占用**：`dev:all` 会在启动前检查 5175 / 8000 / 8002；先停止旧进程，或分别启动只需要的服务。
- **Node 版本过低**：Vite 8 需要 Node ≥ 20.19；请升级 Node 后重跑 `npm install`。
- **重置演示数据**：停止服务 → 删除 `backend/data/rehab.db*` → 重新启动；不要删除其他业务数据目录。
- **打卡页显示“已汇报”**：`ABC123` 的种子数据包含“今天”的打卡；若要测试提交，请用 `XYZ789`，或先重置演示数据。

## 构建与验证

```bash
npm run build
npm test
npm run lint
npm run test:ui
python backend/smoke_test.py --port 8010
```

端到端验证记录见 [FIXES.md](FIXES.md)。

## 相关项目

- [RehabGPT-](https://github.com/Drehabwen/RehabGPT-) — 原康复师端/项目来源

## License

Private - Drehab 项目内部使用。
