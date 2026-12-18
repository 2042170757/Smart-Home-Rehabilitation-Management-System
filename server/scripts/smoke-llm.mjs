#!/usr/bin/env node
/**
 * 真实链路冒烟测试（health → 非流式 chat → WebSocket 流式 chat → session-summary）。
 *
 * 用法：
 *   终端 1：npm run server            # 或 cd server && npx tsx index.ts
 *   终端 2：node server/scripts/smoke-llm.mjs
 *
 * 可选环境变量：
 *   SMOKE_BASE_URL 默认 http://127.0.0.1:8002
 *   SMOKE_PROMPT   默认 "你好，请回复：小柱在线"
 *
 * 说明：
 *   - 只与本地 Node 服务对话；不在脚本内读取/打印任何 DEEPSEEK_API_KEY。
 *   - 只输出 HTTP 状态、事件类型、模型名与模型回复文本。
 *   - 任一检查失败时以非 0 退出码结束，便于 CI/lead 复验。
 */

import WebSocket from 'ws';

const BASE = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8002').replace(/\/+$/, '');
const WS_URL = `${BASE.replace(/^http/, 'ws')}/api/chatbot/ws/chat`;
const PROMPT = process.env.SMOKE_PROMPT || '你好，请回复：小柱在线';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function readJson(resp) {
  const text = await resp.text();
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    return { text, json: null };
  }
}

// ── 1) health ──
async function testHealth() {
  const resp = await fetch(`${BASE}/api/chatbot/health`, { signal: AbortSignal.timeout(10_000) });
  const { text, json } = await readJson(resp);
  check('GET /api/chatbot/health', resp.status === 200 && json?.llm === true, `HTTP ${resp.status} body=${text.slice(0, 200)}`);
  return json?.llm === true;
}

// ── 2) non-streaming chat ──
async function testChat() {
  const resp = await fetch(`${BASE}/api/chatbot/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: PROMPT }] }),
    signal: AbortSignal.timeout(90_000),
  });
  const { text, json } = await readJson(resp);
  const ok = resp.status === 200 && typeof json?.content === 'string' && json.content.trim().length > 0;
  check(
    'POST /api/chatbot/chat',
    ok,
    `HTTP ${resp.status} model=${json?.model ?? '(none)'} content=${JSON.stringify(json?.content ?? json?.error ?? text.slice(0, 300))}`,
  );
}

// ── 3) WebSocket streaming chat ──
function testWs() {
  return new Promise((resolve) => {
    const events = [];
    const tokens = [];
    let settled = false;
    let doneContent = '';

    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => finish(false, 'timeout after 90s', null), 90_000);

    function finish(ok, detail, error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      check('WS /api/chatbot/ws/chat', ok, detail);
      if (error) console.error('   WS error detail:', error);
      resolve();
    }

    ws.on('open', () => {
      // 与前端一致的负载：messages 中已带 system 消息，同时带 systemPrompt 字段
      ws.send(
        JSON.stringify({
          messages: [
            { role: 'system', content: '你是小柱，请用一句话温暖地回答。' },
            { role: 'user', content: PROMPT },
          ],
          systemPrompt: '你是小柱，请用一句话温暖地回答。',
        }),
      );
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      events.push(msg.type);
      if (msg.type === 'token' && typeof msg.content === 'string') tokens.push(msg.content);
      if (msg.type === 'done') {
        doneContent = msg.result?.content || tokens.join('');
        finish(
          doneContent.trim().length > 0 && tokens.length > 0,
          `events=[${events.join(',')}] tokens=${tokens.length} content=${JSON.stringify(doneContent)}`,
          null,
        );
      }
      if (msg.type === 'error') {
        finish(false, `error event: ${msg.content}`, { code: msg.code, upstreamStatus: msg.upstreamStatus });
      }
    });

    ws.on('error', (err) => finish(false, `ws error: ${err.message}`, null));
    ws.on('close', (code) => {
      if (!settled) finish(false, `closed before done (code=${code}) events=[${events.join(',')}]`, null);
    });
  });
}

// ── 4) session-summary ──
async function testSummary() {
  const resp = await fetch(`${BASE}/api/chatbot/session-summary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      patientName: '小明',
      messages: [
        { role: 'user', content: '孩子最近写作业总驼背，我有点担心。' },
        { role: 'assistant', content: '别担心，先观察一下坐姿，平时多提醒孩子像大树一样站直哦😊' },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const { text, json } = await readJson(resp);
  const ok = resp.status === 200 && typeof json?.summary === 'string' && json.summary.trim().length > 0;
  check(
    'POST /api/chatbot/session-summary',
    ok,
    `HTTP ${resp.status} source=${json?.source ?? '(none)'} summary=${JSON.stringify(json?.summary ?? json?.error ?? text.slice(0, 300))}`,
  );
}

// ── Run ──
console.log(`Smoke target: ${BASE}`);
let healthy = false;
try {
  healthy = await testHealth();
  if (healthy) {
    await testChat();
    await testWs();
    await testSummary();
  } else {
    console.log('⚠️ health.llm=false：跳过 chat / ws / summary（服务未配置 DEEPSEEK_API_KEY）');
  }
} catch (err) {
  check('smoke run', false, err instanceof Error ? err.message : String(err));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? 'ALL PASSED' : `${failed.length} FAILED`} (${results.length - failed.length}/${results.length})`);
process.exit(failed.length === 0 && healthy ? 0 : 1);
