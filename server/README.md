# 家康内部 LLM 网关（Node + TypeScript）

P0 切片 3 已完成：旧聊天/WS 路由已移除；本服务只接受 Python 后端的结构化调用，**浏览器不直接访问**。

## 启动

```bash
# 开发：真实 DeepSeek（需要 server/.env 中 DEEPSEEK_API_KEY）
npm run server
# 或随 npm run dev:all 启动（:8002）

# 离线 mock（确定性输出，仅用于测试/演示；不代表真实模型能力）
# PowerShell:
$env:LLM_MOCK='1'; npm run server
# bash:
LLM_MOCK=1 npm run server
```

环境变量（详见 `server/env.example`）：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`DEEPSEEK_FALLBACK_MODEL`、`LLM_GATEWAY_PORT`（默认 8002）、`LLM_INTERNAL_TOKEN`（默认与 Python 配置一致，生产务必覆盖）、`LLM_MOCK=1`、超时/代理等。

## 内部接口

除 `GET /health` 外，均要求请求头 `x-internal-token` 与 `LLM_INTERNAL_TOKEN` 一致。

| 方法 / 路径 | 用途 | 提示版本 |
|---|---|---|
| `GET /health` | 非敏感健康摘要：模式、模型、是否配置、提示版本（无需 token） | — |
| `POST /internal/llm/plan-draft` | 首版康复计划草案（依据当前评估 + 有效参考方案） | `plan_draft_v1` |
| `POST /internal/llm/stage-analysis` | 阶段分析（continue / need_more_info / adjust_draft） | `stage_analysis_v1` |
| `POST /internal/llm/adjustment-draft` | 调整草案（完整新版本任务 + 变更清单） | `adjustment_draft_v1` |

成功响应：`{ "data": 结构化输出, "meta": { "purpose", "prompt_version", "model", "attempts", "mode" } }`。

错误响应：`{ "error": { "code", "message", "details"? } }`。可能的 code：

- `UNAUTHORIZED` (401)：内部 token 错误；`INVALID_REQUEST` (400)；`PAYLOAD_TOO_LARGE` (413)；
- `LLM_INVALID_OUTPUT` (422)：模型输出两次（首次 + 自动纠正 1 次）均未通过结构/证据校验，`details.errors` 给出具体原因；
- `LLM_NOT_CONFIGURED` (503)：未配置 API key；`LLM_TIMEOUT` (504)；`LLM_NETWORK_ERROR`/`LLM_TLS_ERROR` (503)；其余上游错误 (502)。

## 校验与安全边界

- **输出契约**（`server/llm/contracts.ts`）：任务 1–8 项；`frequency_per_day` 1–3 且 `schedule_times` 数量一致；时长/强度/文本长度限制；日期必须等于输入 `constraints`；`task_code` 形如 `T01` 且唯一。
- **证据引用**：`plan-draft` 只能引用 `assessment:<id>`、`reference_plan:<id>`（来自输入）；`stage-analysis` / `adjustment-draft` 只能引用输入 `snapshot.facts[].id`。编造、跨患者或非法引用 → 校验失败 → 纠正重试/失败返回。调整草案中**被修改/新增**的任务只能引用快照证据；未修改的保留任务可沿用 `base_plan` 的旧证据；`changes` 必须只引用快照证据，并与 `tasks`/`base_plan` 的增删改一致。
- **提示边界**（`server/llm/prompts.ts`）：不诊断、不处方、不调整药物/剂量、不承诺治愈；不适/异常只建议停止活动、按注意事项处理并联系医护；证据不足时输出 `need_more_info` 或 `needs_professional_supplement=true`；模型输出只是待医护审核的草案/分析，不自动生效。
- **调用**：复用 `server/llmClient.ts`（DeepSeek OpenAI 兼容协议、超时、重试、模型回退、推理模型预算扩容）；瞬时传输错误由客户端重试，输出校验失败由网关带错误信息重试 1 次。
- **提示版本**：任何提示词修改必须递增 `PROMPT_VERSIONS` 对应版本，旧调用记录保留版本号。`LLM_MOCK=1` 时输出 `mock-deepseek`，不可用于真实临床/评审结论。
- **隐私**：只发送为生成所必需的最小字段；不发送账号密码、内部 token、无关个人信息；密钥只在服务端环境变量。

## 测试

```bash
npx vitest run server/__tests__/gateway.test.ts   # 8 项：鉴权、健康、三类输出、证据/变更校验、纠正重试、错误映射、mock 全链路
npx vitest run server/__tests__                   # 含原有 llmClient 基线（共 25 项）
```

Python 侧的 `call_llm` 调用审计与错误映射见 `backend/services/llm_gateway.py`、`backend/tests/test_llm_gateway.py`。

## 目录

```
server/
  index.ts                 # 网关入口（:8002）
  llmClient.ts / llmTransport.ts / env.ts / sse.ts   # DeepSeek 客户端与传输（切片 3 复用）
  llm/prompts.ts           # 提示词、版本号、用途
  llm/contracts.ts         # 输入上下文提取、输出 Schema/证据/变更校验
  llm/gateway.ts           # 内部 HTTP 路由、鉴权、纠错重试、错误映射
  llm/mock.ts              # LLM_MOCK=1 确定性输出（测试/演示）
  __tests__/               # Vitest（llmClient 基线 + gateway）
  scripts/verify-budget-retry.ts                     # 真实 LLM 预算/推理兼容验证脚本（可选，需 key）
```
