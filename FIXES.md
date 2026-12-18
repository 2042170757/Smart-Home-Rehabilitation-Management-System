# 启动修复记录与验证报告

> 结论：项目现在可以按 [README.md](README.md) 的流程启动；`npm run dev:all` 已在本机同时拉起前端 :5175、Node LLM :8002、Python 数据后端 :8000。以下问题均由实际运行、构建、测试或浏览器端到端操作复现，并在修复后复验。

## 一、最初为什么“按 README 起不来”

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| 1 | **Python 数据后端完全缺失** | README 要求先运行 `Rehab-main/backend`，但仓库（包括原上游分支）只有前端与 Node LLM 服务；所有 `/api/integration/*` 数据接口没有实现，登录、评估、处方、打卡、量表全部无数据源 | 新增完整的 `backend/`：FastAPI + SQLite、16 组接口、CORS、幂等种子、SRS-22 等量表流程、旧版 Node 契约兼容；详见 [backend/README.md](backend/README.md) |
| 2 | **API 填了却提示未配置** | `server/index.ts` 使用 `import 'dotenv/config'`，只会从启动 cwd（仓库根）寻找 `.env`；README 要求配置在 `server/.env`，因此 `health={"llm":false}` | 新增 `server/env.ts`：按模块位置解析 `server/.env`，根 `.env` 只作 fallback，进程环境变量优先；日志只输出路径和变量数量，不泄露 Key。实测 `health={"llm":true}` |
| 3 | **README 的运行环境写错** | README 写 Node.js ≥ 18，但 Vite 8 实际要求 `^20.19 || >=22.12`；React Router 7 也要求 Node 20+ | `package.json` 增加 `engines`；README 改为 Node ≥ 20.19，并说明 Python ≥ 3.10 |
| 4 | **三个终端启动容易遗漏/互相拖垮** | 没有统一启动方式；后端无进程崩溃时前端仍运行，登录才报“网络异常” | 新增 `scripts/dev-all.mjs`：一条 `npm run dev:all` 启动三服务，预检 5175/8000/8002 端口，任一服务退出时停止其余服务，`Ctrl+C` 统一清理；另保留 `npm run backend` 等独立命令 |
| 5 | **README 与结构过时** | README 写根目录 `chatbotagent`、引用并不存在的 `Rehab-main/backend`，未写 Python 依赖安装/种子/重置/排查方式 | 重写根 README，补充环境、配置、启动、测试、健康检查、排查、数据重置；新增 `server/env.example` |

## 二、构建与代码质量阻塞

| # | 问题 | 修复 |
|---|---|---|
| 6 | **`npm run build` 失败（7 个 TypeScript 错误）**：`scaleCalculations.ts` 可选 `score` 未处理；`ScaleInteractionCard` 维度 `Record<string,number>` 不能赋给具体维度；`ScaleQuestionView` 漏解构 `selectedScore`；`agentCoreSlice` 缺 `Answers` 导入；`agentLLMSlice` 两处缺 `useChildContextStore` 导入 | 为量表计分补 `ScaleDimensions` 类型并做空值/除零保护；对齐量表答案/计分类型；补齐导入和 props。`npm run build` 通过 |
| 7 | **2 个既有单元测试失败**：人设提示词不含测试要求的“儿童脊柱健康”；`screening` 阶段未加载已存在的 Adams 知识模块 | 调整 `corePersona.ts` 人设描述、在 `clinicalCore.ts` 的 `screening` 阶段加载 `adams` 模块（不增加提示词膨胀/不改安全红线）；测试全绿 |
| 8 | **`npm run lint` 报告 60 errors / 5 warnings**，其中包含真实运行风险：`ScaleForm` 条件调用 `useMemo`、渲染期间 `Date.now()`、effect 内同步 setState 导致级联渲染等 | 修复 Hooks 顺序、纯度、effect 触发方式和各类废弃变量/类型问题；当前 **0 errors / 0 warnings** |
| 9 | **Node 24/Windows 下量表集成测试退出码异常**：脚本显式调用 `process.exit()` 触发 libuv `Assertion failed async.c:76` | 改为 `process.exitCode = passed ? 0 : 1`，测试脚本可正常退出 |

## 三、LLM 链路

| # | 问题 | 修复 |
|---|---|---|
| 10 | **模型/地址配置脆弱**：README 原默认 `deepseek-v4-flash` 与用户实际配置不同；`DEEPSEEK_BASE_URL` 带尾斜杠或已含 `/v1` 时会拼出 `//` 或 `/v1/v1` | 默认模型改为 `deepseek-chat`；统一 URL 构造并归一化斜杠、`/v1`、完整端点；实测当前配置模型 `deepseek-flash` 可用，`deepseek-chat`/`deepseek-v4-flash`/`deepseek-v4-pro` 也可用；配置模型不存在时自动回退一次 `deepseek-chat`（可配置） |
| 11 | **首页“小柱建议”/对话要点提取反复 502**：用户使用的是推理模型，`reasoning_content` 也占用输出预算；旧 `/chat` 的 `max_tokens=512`、`summary` 的 200 被推理耗尽后 `content` 为空且 `finish_reason=length`，旧逻辑直接判 `LLM_INVALID_RESPONSE` | 新增 token 预算阶梯自动扩容重试：初始预算 → `max(2048, 请求×4)` → `max(8192, 请求×16)`，上限 `DEEPSEEK_MAX_TOKENS_CAP`（默认 8192）；不把 `reasoning_content` 当答案；`/chat` 初始预算提高到 2048、`session-summary` 提高到 1024；流式同理加固。真实 API 复现并验证恢复 |
| 12 | **HTTP/WS 错误与超时行为不清晰**：上游 401/空内容只笼统返回“LLM stream failed”；客户端断开不中止上游；响应 error/aborted 可能悬挂；缺 Key 时 `/chat` 返回 500 | `LLMError` 分类、脱敏后的明确中文错误与 HTTP 映射（未配置 503、上游 502、超时 504）；WS `error` 事件带 `code`/`upstreamStatus`；未配置 WS close 1013；连接/空闲/总时长超时；客户端断开 abort 上游；同一连接串行 |
| 13 | **SSE 解析不健壮**：只认 `data: ` 单空格、`\n` 换行，末尾无换行/无空行可能漏 token | 新增 `server/sse.ts` 处理 `\r\n`/`\r`/`\n`、chunk 边界、有无空格、多行 data、注释、`[DONE]`、末尾残缺与 1MiB 缓冲上限 |
| 14 | **重复 system prompt**：前端通过 WS/HTTP 已附带构造好的 system 消息时，服务端再次前置默认 system prompt | 新增 `server/chatMessages.ts` 校验与去重；仅在 messages 中确实没有 system 时才补默认提示词 |
| 15 | **代理/TLS 支持有限**：旧 `https-proxy-agent` 通过 `createRequire` 动态加载，仅识别大写代理变量；无 TLS 错误提示 | 改为静态 ESM 导入，支持大小写 `HTTPS_PROXY/HTTP_PROXY/ALL_PROXY/NO_PROXY`；TLS 错误给出 `NODE_EXTRA_CA_CERTS`/`--use-system-ca` 提示而不关闭证书校验 |

## 四、登录后核心功能缺陷

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| 16 | **每日打卡永远提交不了** | `useTrackingStore.patientId` 从未被设置；`submitDaily` 首行 `if (!state.patientId) return` 直接静默返回 | 登录、刷新恢复、切换患者时统一绑定 tracking/scale/agent/ChildContext；新增测试覆盖登录绑定、快速切换旧请求不串号、退出清理 |
| 17 | **正确登录后看不到历史打卡/本周打卡** | 前端只写 localStorage，从不读取后端种子/历史；刷新后“今日已打卡”丢失 | 增加 `getHistory` 与 `loadHistory`；服务端记录映射为本地打卡；同一天本地优先、去重、旧患者响应丢弃；登录/刷新后回读 7 天种子。`ABC123` 首页正确显示“已完成 5/7 天” |
| 18 | **打卡页/仪表盘不保存支具与睡眠** | 表单收集 `brace`/`sleep`，但 `TrackingSubmitPayload` 没有这两个字段；后端 `symptoms` 只保留 4 个字段；刷新后支具永远“未佩戴”、睡眠固定 3 | 扩展可选契约 `symptoms.{brace_worn, brace_hours, brace_skin_issue, sleep}`（旧 payload 兼容）；后端保留/回传并持久化；7 天种子补支具/睡眠；`schema_version 1→2` 只给旧种子行幂等回填，不改用户数据；前端发送并映射。真实提交 `16h/5` 刷新后仍显示 `16h/5/5` |
| 19 | **“趋势总览”直接崩溃** | `useTrackingStore((s) => s.getSummary(7))`、`s.getAlerts(true)` 每次 selector 返回新对象/新数组；Zustand v5/useSyncExternalStore 要求快照稳定，触发 `Maximum update depth exceeded` | 改为订阅原始 `dailyRecords/alerts`，纯函数在 `useMemo` 中计算；全仓审计其他派生 selector 并替换 |
| 20 | **趋势图只有日期没有柱子** | 柱子的 `height: X%` 所在父级没有确定高度，百分比高度塌陷为 0 | 重构图表列布局：列/绘图区有明确高度，柱子按真实比例显示，0 值保留底槽；实测 14 根柱均有可见高度 |
| 21 | **量表提交/完成列表问题**：`ScaleForm` 在条件 return 后调用 `useMemo`；MBI/Berg/MMT/MAS 的 `choice` 题无渲染；非 SRS-22 标准量表计分恒为 0；提交后仅本地更新，刷新/换患者丢失或串数据；`completedScales` 持久化跨患者残留 | `useMemo` 移到条件前；补 `choice` 题型；新增通用 `calculateDefinitionScore`；量表 store 取消跨患者持久化，改为 `by-patient` 服务端回读、乐观更新+服务端刷新按 task_id 去重，切患者清空并丢弃在途响应；提交错误可见且不误报完成 |
| 22 | **报告页分数显示错误** | `ScaleResultCard` 把 `percentageScore` 当分子、`maxScore` 当分母，SRS-22 实际 36/60 显示为 `60/60`；量表中心显示“60分” | 新增 `formatScaleScore`：有总分时显示 `36/60`（进度条仍按 60%），仅百分比时显示 `75%`；报告页与量表中心统一，不再出现 `60/60` |
| 23 | **AI 对话可能卡住/重复消息/旧患者串号** | WS `onclose` 异常断连不触发失败回调；无空闲超时；连续失败后降级状态未在健康检查成功时重置；降级时重复回显用户消息；患者切换后旧流仍写回；建议请求无取消/依赖过多导致重复请求 | 重写 WS 状态机保证 `onDone`/`onError` 恰好一次；建连 10s + 空闲 30s 超时；主动关闭不报错；失败计数在成功后重置；旧请求/旧流按患者身份丢弃；降级跳过重复用户消息；每日建议改为可取消且仅在有效依赖下触发 |
| 24 | **登录/刷新/退出流程的串号与旧数据** | 登录页只清 chatbot/agent，不清 tracking/scale/ChildContext；App 恢复逻辑用旧闭包可能把刚退出的患者恢复；`ScaleInteractionCard` 在 StrictMode 下自动跳题失效/重复跳题 | 登录页统一 reset 四类 store；App 用最新 store 协调并补 LLM 健康检查、历史回读；`ScaleInteractionCard` 清理自动跳题计时器并修复 StrictMode 挂载标记；各 hook 可取消/可重试/丢弃过期响应 |
| 25 | **空值/失败状态健壮性** | 无评估/空处方/非法翻译 JSON 时可能出现 `.length`、`.map` 异常 | 报告、处方、打卡、量表页补 null/JSON 容错、错误态与重试；核心接口异常不再白屏 |

## 五、修复后验证证据（2026-12-18，本机实测）

### 自动化检查

| 检查 | 结果 |
|---|---|
| `npm run build` | **exit 0**，`tsc -b && vite build` 成功（仅 Vite 既有的 >500KB chunk 体积提示，非错误） |
| `npm test` (`vitest run`) | **9 个测试文件 / 141 个测试全部通过** |
| `npm run lint` | **exit 0，0 error / 0 warning** |
| `npm run test:ui` | **UI SMOKE PASSED — 6/6**（只读：登录、首页、报告处方、趋势总览 14 根柱、真实 WebSocket 对话、控制台/API 无错误） |
| `python backend/smoke_test.py --port 8010` | **SMOKE TEST PASSED — 273 checks, all green**（6.0s；覆盖 16 组接口、CORS、种子幂等、重启持久化、旧库 v1→v2 升级、支具/睡眠往返、SHA-256 落库无明文等） |
| `node server/scripts/smoke-llm.mjs` | **4/4 通过**：health、真实非流式 `/chat`、真实 WebSocket 流式、真实 `session-summary` |
| `node server/scripts/verify-nonstream-stability.mjs --base=http://127.0.0.1:8002` | **12/12 通过**：首页建议×5、大 prompt×2、要点提取×3（合法 JSON）、会话总结×2；全部 HTTP 200、无 502 |
| `npx tsx server/scripts/verify-budget-retry.ts --check-cap` | 真实复现“reasoning 耗尽 → content 为空”，自动扩容重试成功；并验证真实 API 接受 8192 上限 |

### 浏览器端到端（Playwright + 本机 Chrome headless，真实前端/Node/Python/DeepSeek）

在清空演示库、重新种子后的干净状态执行，覆盖：

- **ABC123 登录**：输入家庭码 → 显示小明档案 → 确认绑定 → 首页正常，无 pageerror / console error / HTTP ≥ 400。
- **首页**：真实 LLM 建议加载成功（非骨架屏）；今日训练处方、1 份待填量表、本周打卡 5/7 天、评估摘要均显示。
- **AI 对话**：输入“孩子最近总说背疼，应该怎么办？”→ WS 流式回复明确建议先看医生；刷新后会话仍在（“继续上次对话（5 条消息）”），建议再次加载无 502。
- **评估报告**：最新评估（中风险）、评估摘要、家长友好版、康复师建议、康复师处方均显示；完整训练计划可展开。
- **康复处方**：`/prescriptions` 显示“执行中”的康复方案；点击“收到”→ HTTP 200 与“已提交反馈”提示。
- **训练打卡**：训练处方 7 个动作/注意事项展示；每日打卡识别种子今日记录（“今天的打卡完成啦”、连续 7 天）；趋势总览 7 天趋势、14 根非零高度柱、2 条预警、支具 16h、情绪/睡眠 4/4、支具依从率 100%。
- **量表**：SRS-22 12 题分 5 个维度作答 → 提交 HTTP 200 → 待填清空 → 已完成显示 **36/60** → 刷新后仍在；报告页展开“最近量表结果”显示 **36/60**（不再 60/60）。
- **XYZ789 打卡写入与回读**：完整填写无疼痛 / 猫式伸展 30 分钟 / 支具 16h / 情绪 5 / 睡眠 5 → 提交 HTTP 201，庆祝页“已连续打卡 1 天”；刷新后“今日已汇报”且打卡内容仍在；趋势总览显示支具 16h、情绪/睡眠 5/5、支具柱；服务端实际记录 `brace_worn:true, brace_hours:16, brace_skin_issue:"无", sleep:5`。
- **无效家庭码**：显示“绑定失败 / 未找到该家庭码对应的档案，请核对后重试”。
- 上述 A/B 两个登录会话的 **console error、pageerror、HTTP ≥ 400 均为 0**。

代表性截图（测试后保留，服务已恢复为干净种子状态）：

| 页面 | 截图 |
|---|---|
| 首页（真实 LLM 建议、训练处方、本周打卡） | [home.png](docs/screenshots/home.png) |
| AI 对话（真实流式回复） | [chat.png](docs/screenshots/chat.png) |
| 趋势总览（7 天柱图、预警、支具/睡眠） | [tracking-dashboard.png](docs/screenshots/tracking-dashboard.png) |
| 报告处方（评估 + SRS-22 36/60） | [report-scale.png](docs/screenshots/report-scale.png) |

### 当前本机状态

- `npm run dev:all` 已启动并在运行：**http://localhost:5175**（数据后端 :8000、LLM :8002 均健康）。
- 演示库已重置为干净种子：`ABC123` 有 7 天打卡、1 份待填 SRS-22、0 条已完成量表；`XYZ789` 无打卡、0 份待填量表。
- `server/.env` **未被打印或修改**；所有验证均通过运行结果确认，未输出 Key。

## 六、仍存在但不阻塞使用的说明

1. `npm run build` 仍有 Vite 的 chunk 大小警告（约 518KB > 500KB 提示），不影响构建/运行；未为消警告引入额外拆包改动。
2. 打卡的支具/睡眠存入 `symptoms` JSON（无独立列），旧数据库升级时只回填种子行；旧客户端写入的旧记录没有支具/睡眠数据属于历史数据限制，重新提交即写全。
3. `/dashboard`、`/assessment`、`/reports`、`/data-center` 仍是原仓库的康复师端演示/原型页面（使用本地 mock），不属于 README 所述家长端已接通的数据链路；未删除或重做。
4. 代理仅支持环境变量（`HTTPS_PROXY` 等）自动识别，不读取 Windows 系统代理设置；本机直连 DeepSeek 正常，TLS 错误信息中已给出安全处理方式。
5. `useChatbotStore.resetFlow` 当前没有调用方；不影响登录/退出/切换患者流程。
