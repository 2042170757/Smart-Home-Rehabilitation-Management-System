#!/usr/bin/env node
/**
 * 非流式 /api/chatbot/chat 与 /api/chatbot/session-summary 稳定性真实验证。
 *
 * 复现 E2E 场景：
 *   1) 首页「小柱建议」：POST /chat，带首页实际结构的 systemPrompt + patientContext
 *      （buildDailyAdviceSystemPrompt 的格式），连续多轮；
 *   2) 加大版 prompt：把历史评估摘要（真实种子数据长度）也放进 systemPrompt，逼推理模型多思考；
 *   3) 对话后要点提取：POST /chat，system 为 EXTRACTION_SYSTEM_PROMPT，user 为上下文+本轮对话；
 *   4) 会话总结：POST /session-summary，带较长多轮对话。
 *
 * 用法：
 *   先启动带真实 server/.env 的服务（避免占用 lead 的 8002 时可用 PORT=8012）：
 *     PowerShell: $env:PORT='8012'; npm run server
 *     node server/scripts/verify-nonstream-stability.mjs --base=http://127.0.0.1:8012
 *   也可用环境变量 SMOKE_BASE_URL 指定 base（默认 http://127.0.0.1:8002）。
 *
 * 断言：所有请求 HTTP 200 且 content/summary 非空；任何 502/空内容都会使脚本以非 0 退出。
 * 不读取/不打印任何 API key。
 */

const argBase = process.argv.find((a) => a.startsWith('--base='));
const BASE = (argBase ? argBase.split('=').slice(1).join('=') : process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8002').replace(/\/+$/, '');
const HOMEPAGE_ROUNDS = Number(process.env.HOMEPAGE_ROUNDS || 5);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function post(path, payload, timeoutMs = 120_000) {
  const startedAt = Date.now();
  let resp;
  try {
    resp = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { status: 0, json: null, text: err instanceof Error ? err.message : String(err), elapsedMs: Date.now() - startedAt };
  }
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  return { status: resp.status, json, text, elapsedMs: Date.now() - startedAt };
}

function snippet(value, max = 70) {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ') : '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// ── 首页实际结构（src/context/engine/contextAssembler.ts → buildDailyAdviceSystemPrompt） ──

const SEED_ASSESSMENT_SUMMARY =
  '经专业评估，孩子目前存在轻中度胸段脊柱侧弯（Cobb 角约 18°），伴轻度体态倾斜。建议立即开始支具干预和特定运动康复训练，每 3 个月复查脊柱全长 X 光片。当前正值生长发育高峰期，需密切关注侧弯进展速度。';

const HOMEPAGE_SYSTEM_PROMPT = [
  '你是小柱，一位温暖专业的儿童脊柱健康陪伴教练。你的语气亲切、鼓励、像家人。',
  '孩子信息：小明，9岁，男',
  '最近筛查：中度风险',
  '关注点：写作业时习惯性歪头、双肩轻度不等高、核心力量偏弱',
  '康复师建议：每天完成猫牛式伸展 3 组；写作业每 30 分钟起身活动；3 个月后复查',
  '当前训练处方：脊柱侧弯家庭康复训练计划',
  '今日可提醒的处方动作：猫牛式伸展、靠墙站立、平板支撑',
  '近期追踪数据：',
  '训练完成率 85%',
  '连续打卡 12 天',
  '平均疼痛 2/10，趋势 下降',
  '预警：本周有 1 天未完成打卡；写作业时仍偶尔歪头',
  '【当前结构化任务】',
  '待完成量表：SRS-22（任务 task-scale-001）',
  '康复师训练处方待家长查看，请优先提醒查看并按处方执行。',
  '请根据以上信息，生成今天的个性化建议。用以下格式回复（严格遵循）：',
  '【建议】',
  '用1-2句话给出温暖、具体的今日行动建议',
  '【小贴士】',
  '- 小贴士1（具体可执行）',
  '- 小贴士2（具体可执行）',
  '- 小贴士3（具体可执行）',
  '要求：建议要针对孩子的具体情况，不要泛泛而谈。每条小贴士不超过20字。不修改康复师处方。',
].join('\n');

const HOMEPAGE_PATIENT_CONTEXT = {
  name: '小明',
  age: 9,
  hasHistory: true,
  hasDueReminder: true,
  riskLevel: 'medium',
  lastAssessmentSummary: SEED_ASSESSMENT_SUMMARY,
};

// 加大版：把历史评估摘要也塞进 systemPrompt（比首页标准 prompt 更长、更考推理预算）
const BIG_SYSTEM_PROMPT = `${HOMEPAGE_SYSTEM_PROMPT}\n\n【历史评估摘要】\n${SEED_ASSESSMENT_SUMMARY}\n${SEED_ASSESSMENT_SUMMARY}`;

// ── 要点提取（src/context/memory/extractionService.ts 的 EXTRACTION_SYSTEM_PROMPT 原文） ──

const EXTRACTION_SYSTEM_PROMPT = `你是一个信息提取器。你的任务是从家长和AI助手的对话中提取结构化信息。

请严格按以下 JSON 格式输出，不要输出任何其他内容，不要使用 markdown 代码块：
{
  "newTopics": ["话题1", "话题2"],
  "answeredPending": [],
  "newPending": [],
  "parentSentiment": "neutral",
  "painMentioned": false,
  "painDetails": null,
  "exerciseMentioned": false,
  "exerciseDetails": null,
  "shouldFlagTherapist": false,
  "flagReason": null
}

字段说明：
- newTopics：本轮涉及的新话题（1-3个，简短短语，不超过10字），如"书包重量"、"坐姿矫正"。无关话题不填。
- answeredPending：从待解答列表中看，哪些问题本轮被明确解答了
- newPending：家长问了但AI没有完全解答清楚的新问题
- parentSentiment：家长情绪。可选值：neutral / concerned / positive / anxious
- painMentioned：家长是否明确说孩子有疼痛
- painDetails：如有疼痛，格式：{"location":"疼痛部位","level":疼痛分值0-10,"isNew":是否新出现}
- exerciseMentioned：家长是否提及训练执行情况
- exerciseDetails：如有训练提及，格式：{"completed":是否完成,"difficulty":"easy/normal/hard或null","skippedReason":"跳过原因或null"}
- shouldFlagTherapist：仅当以下情况时填true：1)疼痛程度>=6且是新出现的 2)孩子严重抗拒训练 3)出现红旗症状
- flagReason：标记原因（shouldFlagTherapist为true时必填）`;

function buildExtractionUserPrompt(userMessage, assistantReply) {
  return `现有上下文：
- 孩子：小明，9岁
- 评估结论：中度风险
- 训练处方：脊柱侧弯家庭康复训练计划
- 待解答问题：写作业时总驼背怎么办；猫牛式一天做几次

本轮对话：
家长：${userMessage}
助手：${assistantReply.slice(0, 500)}

请提取结构化信息：`;
}

// ── 1) 首页「小柱建议」：连续 N 轮 ──
console.log(`=== 1) 首页小柱建议 × ${HOMEPAGE_ROUNDS}（实际结构 systemPrompt + patientContext） ===`);
for (let i = 1; i <= HOMEPAGE_ROUNDS; i++) {
  const resp = await post('/api/chatbot/chat', {
    messages: [{ role: 'user', content: '请给我今天的个性化建议' }],
    patientContext: HOMEPAGE_PATIENT_CONTEXT,
    systemPrompt: HOMEPAGE_SYSTEM_PROMPT,
  });
  const ok = resp.status === 200 && typeof resp.json?.content === 'string' && resp.json.content.trim().length > 0;
  check(
    `homepage advice #${i}`,
    ok,
    `HTTP ${resp.status} ${resp.elapsedMs}ms model=${resp.json?.model ?? '-'} finish=${resp.json?.finishReason ?? '-'} content=${JSON.stringify(snippet(resp.json?.content ?? resp.json?.error ?? resp.text, 80))}`,
  );
}

// ── 2) 加大版 prompt（历史摘要入 systemPrompt） ──
console.log('\n=== 2) 加大版首页 prompt（含历史评估摘要） ===');
for (let i = 1; i <= 2; i++) {
  const resp = await post('/api/chatbot/chat', {
    messages: [{ role: 'user', content: '请结合历史评估，给我今天的个性化建议' }],
    patientContext: HOMEPAGE_PATIENT_CONTEXT,
    systemPrompt: BIG_SYSTEM_PROMPT,
  });
  const ok = resp.status === 200 && typeof resp.json?.content === 'string' && resp.json.content.trim().length > 0;
  check(
    `big-prompt advice #${i}`,
    ok,
    `HTTP ${resp.status} ${resp.elapsedMs}ms model=${resp.json?.model ?? '-'} finish=${resp.json?.finishReason ?? '-'} content=${JSON.stringify(snippet(resp.json?.content ?? resp.json?.error ?? resp.text, 80))}`,
  );
}

// ── 3) 对话后要点提取（system + user，另带同名 systemPrompt，与前端一致） ──
console.log('\n=== 3) 对话后要点提取（extractionService 结构） ===');
const extractionDialogs = [
  {
    user: '孩子最近写作业总驼背，我提醒他坐直一会儿又弯回去了，怎么办？另外他说肩膀有点酸，不算疼。',
    assistant:
      '可以试试每写 20 分钟就起来做一组猫牛式伸展，像小猫伸懒腰一样，再靠墙站 1 分钟找找"大树站直"的感觉。写作业时把书本垫高一点，提醒他下巴微收。肩膀酸先观察，如果持续或加重，建议带孩子去看医生评估一下哦😊',
  },
  {
    user: '猫牛式一天做几次合适？孩子昨天做了两次，说有点累，但今天还是愿意做。',
    assistant:
      '猫牛式一天 2-3 组就可以，每组 8-10 次，动作慢一点、配合呼吸。孩子愿意坚持很棒，做完记得夸夸他！如果觉得累，可以减少次数，但尽量每天坚持一点点。',
  },
  {
    user: '他今天说背有点疼，大概 7 分，是新出现的，我要不要先停掉训练？',
    assistant:
      '新出现的明显背痛（尤其是 7 分这种程度）建议先暂停训练，尽快带孩子去看医生做检查（如 MRI），不要自行拉伸或按摩。早发现早干预，不用太担心，我先帮您记录这个情况。',
  },
];
for (let i = 0; i < extractionDialogs.length; i++) {
  const dialog = extractionDialogs[i];
  const resp = await post('/api/chatbot/chat', {
    messages: [
      { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
      { role: 'user', content: buildExtractionUserPrompt(dialog.user, dialog.assistant) },
    ],
    systemPrompt: EXTRACTION_SYSTEM_PROMPT,
  });
  const content = resp.json?.content;
  let jsonOk = false;
  try {
    jsonOk = Boolean(content) && typeof JSON.parse(content) === 'object';
  } catch {
    jsonOk = false;
  }
  const ok = resp.status === 200 && typeof content === 'string' && content.trim().length > 0;
  check(
    `extraction #${i + 1}`,
    ok,
    `HTTP ${resp.status} ${resp.elapsedMs}ms model=${resp.json?.model ?? '-'} finish=${resp.json?.finishReason ?? '-'} validJson=${jsonOk} content=${JSON.stringify(snippet(content ?? resp.json?.error ?? resp.text, 90))}`,
  );
}

// ── 4) 会话总结（长对话） ──
console.log('\n=== 4) session-summary（多轮较长对话） ===');
const longConversation = [];
for (let i = 0; i < 4; i++) {
  for (const d of extractionDialogs) {
    longConversation.push({ role: 'user', content: d.user });
    longConversation.push({ role: 'assistant', content: d.assistant });
  }
}
for (let i = 1; i <= 2; i++) {
  const resp = await post('/api/chatbot/session-summary', {
    patientName: '小明',
    messages: longConversation,
  });
  const ok = resp.status === 200 && typeof resp.json?.summary === 'string' && resp.json.summary.trim().length > 0;
  check(
    `session-summary #${i}`,
    ok,
    `HTTP ${resp.status} ${resp.elapsedMs}ms source=${resp.json?.source ?? '-'} model=${resp.json?.model ?? '-'} summary=${JSON.stringify(snippet(resp.json?.summary ?? resp.json?.error ?? resp.text, 90))}`,
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? 'ALL PASSED' : `${failed.length} FAILED`} (${results.length - failed.length}/${results.length}) base=${BASE}`);
process.exitCode = failed.length === 0 ? 0 : 1;
setTimeout(() => process.exit(failed.length === 0 ? 0 : 1), 1500).unref();
