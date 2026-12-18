#!/usr/bin/env node
/**
 * 错误路径冒烟：验证缺 key / 无效 key 时 HTTP 与 WebSocket 的"明确错误"行为。
 *
 * 用法（先按需覆盖进程环境变量启动服务，无需也不应修改 server/.env）：
 *   # 场景 A：模拟未配置 key（server/.env 仍存在，但进程环境变量为空白 → 视为未配置）
 *   PowerShell:  $env:DEEPSEEK_API_KEY=' '; npm run server
 *   bash:        DEEPSEEK_API_KEY=' ' npm run server
 *   node server/scripts/error-paths.mjs --expect=unconfigured
 *
 *   # 场景 B：模拟无效 key（接口应返回 502 + HTTP 401 细节，而非 500/挂死）
 *   PowerShell:  $env:DEEPSEEK_API_KEY='sk-invalid-smoke-test'; npm run server
 *   node server/scripts/error-paths.mjs --expect=bad-key
 *
 * 注意：脚本不读取/不打印任何真实 key；bad-key 场景使用的 key 由调用方通过环境变量提供，
 * 脚本只校验响应中不出现 "sk-" 形态的明文密钥。
 */

import WebSocket from 'ws';

const BASE = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8002').replace(/\/+$/, '');
const WS_URL = `${BASE.replace(/^http/, 'ws')}/api/chatbot/ws/chat`;
const expectMode = (process.argv.find((a) => a.startsWith('--expect=')) || '--expect=unconfigured').split('=')[1];
if (!['unconfigured', 'bad-key'].includes(expectMode)) {
  console.error(`Unknown --expect mode: ${expectMode}`);
  process.exit(2);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function post(path, body) {
  const resp = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: resp.status, json, text };
}

function wsErrorProbe(payload) {
  return new Promise((resolve) => {
    const events = [];
    let errorEvent = null;
    let closeCode = null;
    let finished = false;
    const ws = new WebSocket(WS_URL);
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        // 已经处于 CLOSING/CLOSED 时不要重复 close，避免 Windows 下 libuv 句柄竞态。
        if (ws.readyState === WebSocket.OPEN) ws.close();
        else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
      } catch {
        /* ignore */
      }
      resolve({ events, errorEvent, closeCode });
    };
    const timer = setTimeout(() => {
      if (!finished) {
        events.push('timeout');
        finish();
      }
    }, 30_000);

    ws.on('open', () => ws.send(JSON.stringify(payload)));
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      events.push(msg.type);
      if (msg.type === 'error') {
        errorEvent = msg;
        // 未配置场景服务端会主动 close；上游错误场景连接保持可重试，稍等后由客户端关闭
        setTimeout(finish, 600);
      }
    });
    ws.on('close', (code) => {
      closeCode = code;
      events.push('close');
      finish();
    });
    ws.on('error', (err) => {
      events.push(`ws_error:${err.message}`);
      finish();
    });
  });
}

const chatPayload = { messages: [{ role: 'user', content: '你好，请回复：小柱在线' }] };
const summaryPayload = {
  patientName: '小明',
  messages: [
    { role: 'user', content: '孩子最近写作业总驼背，我有点担心。' },
    { role: 'assistant', content: '别担心，先观察一下坐姿，平时多提醒孩子站直哦😊' },
  ],
};

const healthResp = await fetch(`${BASE}/api/chatbot/health`, { signal: AbortSignal.timeout(10_000) });
const health = { status: healthResp.status, json: await healthResp.json().catch(() => null) };

if (expectMode === 'unconfigured') {
  check('health → llm:false', health.status === 200 && health.json?.llm === false, JSON.stringify(health.json));

  const chat = await post('/api/chatbot/chat', chatPayload);
  check(
    'chat → 503 + LLM_NOT_CONFIGURED（明确错误，不是 500）',
    chat.status === 503 && chat.json?.code === 'LLM_NOT_CONFIGURED' && typeof chat.json?.error === 'string' && chat.json.error.length > 0,
    `HTTP ${chat.status} code=${chat.json?.code} error=${JSON.stringify(chat.json?.error)}`,
  );

  const summary = await post('/api/chatbot/session-summary', summaryPayload);
  check(
    'session-summary（有消息）→ 503 + 降级字段 summary:null/source:not_configured',
    summary.status === 503 &&
      summary.json?.summary === null &&
      summary.json?.source === 'not_configured' &&
      summary.json?.code === 'LLM_NOT_CONFIGURED',
    `HTTP ${summary.status} body=${summary.text.slice(0, 220)}`,
  );

  const summaryEmpty = await post('/api/chatbot/session-summary', { messages: [], patientName: '小明' });
  check(
    'session-summary（空消息）→ 200 {summary:null, source:"empty"}，无需 LLM',
    summaryEmpty.status === 200 && summaryEmpty.json?.summary === null && summaryEmpty.json?.source === 'empty',
    `HTTP ${summaryEmpty.status} body=${summaryEmpty.text.slice(0, 160)}`,
  );

  const badReq = await post('/api/chatbot/chat', { messages: 'not-an-array' });
  check(
    'chat（非法 messages）→ 400 + LLM_BAD_REQUEST',
    badReq.status === 400 && badReq.json?.code === 'LLM_BAD_REQUEST',
    `HTTP ${badReq.status} body=${badReq.text.slice(0, 160)}`,
  );

  const wsProbe = await wsErrorProbe(chatPayload);
  check(
    'WS → error 事件带明确中文原因（code=LLM_NOT_CONFIGURED）且随后关闭连接',
    wsProbe.errorEvent?.code === 'LLM_NOT_CONFIGURED' &&
      typeof wsProbe.errorEvent?.content === 'string' &&
      wsProbe.errorEvent.content.includes('DEEPSEEK_API_KEY') &&
      wsProbe.events.includes('close'),
    `events=[${wsProbe.events.join(',')}] code=${wsProbe.errorEvent?.code} content=${JSON.stringify(wsProbe.errorEvent?.content)} closeCode=${wsProbe.closeCode}`,
  );
} else {
  check('health → llm:true（已配置 key）', health.status === 200 && health.json?.llm === true, JSON.stringify(health.json));

  const chat = await post('/api/chatbot/chat', chatPayload);
  check(
    'chat → 502 + LLM_UPSTREAM_ERROR + upstreamStatus 401 + 可读上游错误（不含密钥）',
    chat.status === 502 &&
      chat.json?.code === 'LLM_UPSTREAM_ERROR' &&
      chat.json?.upstreamStatus === 401 &&
      /HTTP 401/.test(chat.json?.error || '') &&
      !/sk-[A-Za-z0-9_-]{6,}/.test(chat.text),
    `HTTP ${chat.status} body=${chat.text.slice(0, 280)}`,
  );

  const summary = await post('/api/chatbot/session-summary', summaryPayload);
  check(
    'session-summary → 502 + summary:null/source:error + 上游 401 细节',
    summary.status === 502 &&
      summary.json?.summary === null &&
      summary.json?.source === 'error' &&
      summary.json?.code === 'LLM_UPSTREAM_ERROR' &&
      summary.json?.upstreamStatus === 401,
    `HTTP ${summary.status} body=${summary.text.slice(0, 260)}`,
  );

  const wsProbe = await wsErrorProbe(chatPayload);
  const content = wsProbe.errorEvent?.content || '';
  check(
    'WS → error 事件为明确上游错误（code=LLM_UPSTREAM_ERROR、HTTP 401、非笼统 "LLM stream failed"、不含密钥）',
    wsProbe.errorEvent?.code === 'LLM_UPSTREAM_ERROR' &&
      wsProbe.errorEvent?.upstreamStatus === 401 &&
      /HTTP 401/.test(content) &&
      content !== 'LLM stream failed' &&
      !/sk-[A-Za-z0-9_-]{6,}/.test(content),
    `events=[${wsProbe.events.join(',')}] content=${JSON.stringify(content)}`,
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? 'ALL PASSED' : `${failed.length} FAILED`} (${results.length - failed.length}/${results.length}) mode=${expectMode}`);
const exitCode = failed.length === 0 ? 0 : 1;
process.exitCode = exitCode;
// 正常情况事件循环自然清空；若仍有底层句柄未释放，1.5s 后兜底退出，避免挂起。
setTimeout(() => process.exit(exitCode), 1500).unref();
