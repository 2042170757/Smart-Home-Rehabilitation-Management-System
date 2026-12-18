/**
 * 小柱 后端服务 (XiaoZhu Backend Server)
 *
 * 提供：
 *   LLM Proxy:  WS   /api/chatbot/ws/chat         (流式对话，前端唯一对话通道)
 *   LLM REST:   POST /api/chatbot/chat            (非流式对话)
 *               POST /api/chatbot/session-summary (会话总结)
 *               GET  /api/chatbot/health          (LLM 配置健康检查)
 *   Integration APIs — 康复师↔家长数据通道:
 *     Family:    POST /api/integration/family/login
 *     Assessment:GET  /api/integration/assessment/summary/:patientId
 *                POST /api/integration/assessment/push
 *                GET  /api/integration/assessment/history/:patientId
 *     Plan:      GET  /api/integration/plan/pending/:patientId
 *                POST /api/integration/plan/push
 *                PATCH /api/integration/plan/:planId/status
 *     Tracking:  POST /api/integration/tracking/submit
 *                GET  /api/integration/tracking/:patientId
 *     Scale:     GET  /api/integration/scale/pending/:patientId
 *                POST /api/integration/scale/push
 *                POST /api/integration/scale/submit
 *                GET  /api/integration/scale/results/:sessionId
 *   Chatbot Support APIs — 前端 Agent 辅助端点:
 *     History:   GET  /api/chatbot/assessment-history/:name
 *     Trend:     GET  /api/chatbot/assessment-trend/:name/:tool
 *     Tool:      POST /api/chatbot/tool/start
 *                POST /api/chatbot/tool/submit
 *     Summary:   POST /api/chatbot/session-summary
 *
 * Start:  npx tsx server/index.ts   (or from repo root: npm run server)
 * Port:   8002 (matches Vite proxy in vite.config.ts)
 * Env:    server/.env (loaded by ./env.ts regardless of cwd; root .env as fallback)
 */

import './env';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  streamChatCompletion,
  isConfigured,
  getConfigSummary,
  toLLMError,
  LLMError,
  type LLMMessage,
} from './llmClient';
import { normalizeLLMMessages, prependSystemPromptIfMissing } from './chatMessages';
import { getRehabApiBase } from './env';
import { initDB } from './db';
import {
  sendJSON,
  sendError,
  handleCORS,
} from './routes/utils';
// Phase 5: 所有 CRUD 数据路由已迁移到 Rehab Python (:8000)
// Node 仅保留 chatbot 支持路由 + WebSocket LLM 流式对话
import { handleChatbotRoutes } from './routes/chatbot';

const PORT = parseInt(process.env.PORT || '8002', 10);

// ── Tool detection regex ──

const TOOL_CALL_RE = /\[TOOL:\s*(\w+)\]\s*(.+)?/i;

function detectToolCall(text: string): { toolId: string; reason: string } | null {
  const match = text.match(TOOL_CALL_RE);
  if (!match) return null;
  return { toolId: match[1], reason: (match[2] || '').trim() };
}

// ── Default system prompt ──

const DEFAULT_SYSTEM_PROMPT = `你叫"小柱"，是儿童脊柱康复小助手，用温暖简单的话和家长聊天。

沟通规范：
- 永远不用医学术语，用"像小猫伸懒腰""像大树一样站直"这种比喻
- 每次回答不超过3句话，用emoji让语气更亲切😊
- 禁用称呼："患者"、"病人"、"畸形"、"残疾"、"ATR角"、"Cobb角"、"功能障碍率"
- 推荐称呼孩子："孩子"、"小朋友"、"宝贝"
- 重点内容用口语化表达，像在跟朋友聊天

行为约束：
1. 不做医学诊断，只用"筛查风险"等前置词汇
2. 如果家长说孩子有背痛，第一步永远建议去看医生（MRI检查），禁止推荐拉伸/按摩
3. 多用"早发现早干预"等正向语言
4. 没有数据时如实说明`;

/** 构造"LLM 未配置"错误（与 llmClient 中保持一致的文案/错误码）。 */
function notConfiguredError(): LLMError {
  return new LLMError(
    'LLM_NOT_CONFIGURED',
    'LLM 未配置：缺少 DEEPSEEK_API_KEY，请在 server/.env 中配置后重启服务',
  );
}

// ── HTTP Server ──

const server = http.createServer(async (req, res) => {
  // CORS preflight
  if (handleCORS(req, res)) return;

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = url.pathname;

  try {
    // ── Health check ──
    // `llm` 仅表示是否已配置 API Key（不发起外部请求，前端用它决定是否启用 LLM 功能）。
    if (req.method === 'GET' && pathname === '/api/chatbot/health') {
      sendJSON(res, 200, { llm: isConfigured() });
      return;
    }

    // ── Chatbot support routes (assessment history, trends, tool sessions, summaries) ──
    // Phase 5: 所有 /api/integration/* CRUD 路由已迁移到 Rehab Python (:8000)
    // chatbot 路由内部通过 HTTP 调用 Python 获取数据

    if (await handleChatbotRoutes(req, res)) return;

    // ── 404 ──
    sendError(res, 404, `Not found: ${req.method} ${pathname}`);
  } catch (err) {
    const e = toLLMError(err);
    console.error(`[http] Error: [${e.code}] ${e.message}`);
    sendError(res, 500, 'Internal server error');
  }
});

// ── WebSocket Server ──

const wss = new WebSocketServer({ server, path: '/api/chatbot/ws/chat' });

wss.on('connection', (ws: WebSocket) => {
  console.log('[ws] Client connected');

  // 每个连接同一时刻只处理一条流，避免两条回复的 token 交错。
  let busy = false;
  let clientClosed = false;
  let activeAbort: AbortController | null = null;

  /** 仅在连接仍打开时发送，避免客户端提前断开造成二次异常。 */
  const safeSend = (payload: unknown): void => {
    if (clientClosed || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (err) {
      console.error('[ws] Failed to send frame:', (err as Error).message);
    }
  };

  /** 发送结构化错误事件：content 为可直接展示给用户的中文说明（绝不含密钥）。 */
  const sendWsError = (e: LLMError): void => {
    safeSend({
      type: 'error',
      code: e.code,
      content: e.message,
      ...(e.upstreamStatus !== undefined ? { upstreamStatus: e.upstreamStatus } : {}),
    });
  };

  const sendWsBadRequest = (message: string): void => {
    safeSend({ type: 'error', code: 'LLM_BAD_REQUEST', content: message });
  };

  ws.on('message', async (raw) => {
    if (busy) {
      sendWsError(
        new LLMError('LLM_BAD_REQUEST', '上一条消息仍在生成中，请收到回复后再发送下一条'),
      );
      return;
    }

    // 1) 解析并校验请求体
    let body: {
      messages?: unknown;
      patientContext?: Record<string, unknown>;
      availableTools?: string[];
      systemPrompt?: unknown;
    };
    try {
      const parsed: unknown = JSON.parse(raw.toString());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('body is not an object');
      }
      body = parsed as typeof body;
    } catch {
      sendWsBadRequest('请求格式错误：消息必须是合法 JSON 对象');
      return;
    }

    // 2) 未配置 key：明确告知并关闭连接（不尝试上游请求）
    if (!isConfigured()) {
      const e = notConfiguredError();
      console.error(`[ws] error: [${e.code}] ${e.message}`);
      sendWsError(e);
      ws.close(1013, 'LLM not configured');
      return;
    }

    let messages: LLMMessage[];
    try {
      const clientMessages = normalizeLLMMessages(body.messages, 'messages');
      const systemPrompt =
        typeof body.systemPrompt === 'string' && body.systemPrompt.trim().length > 0
          ? body.systemPrompt
          : DEFAULT_SYSTEM_PROMPT;
      // 前端 messages[0] 通常已经是 system prompt；此时不再重复 prepend（旧实现会发两份 system）。
      messages = prependSystemPromptIfMissing(clientMessages, systemPrompt);
      if (messages.length === 0) {
        sendWsBadRequest('messages 不能为空：至少发送一条用户消息');
        return;
      }
    } catch (err) {
      const e = toLLMError(err);
      console.error(`[ws] invalid request: [${e.code}] ${e.message}`);
      sendWsError(e);
      return;
    }

    // 3) 流式调用 LLM
    busy = true;
    const abort = new AbortController();
    activeAbort = abort;
    let fullContent = '';

    try {
      for await (const token of streamChatCompletion(messages, { signal: abort.signal })) {
        fullContent += token;
        safeSend({ type: 'token', content: token });
      }

      if (clientClosed) return;

      const toolCall = detectToolCall(fullContent);
      safeSend({
        type: 'done',
        result: {
          type: toolCall ? 'tool_call' : 'text',
          content: fullContent,
          toolCall,
        },
      });
    } catch (err) {
      const e = toLLMError(err);
      if (e.code === 'LLM_ABORTED' && clientClosed) {
        console.log('[ws] Stream aborted: client disconnected');
      } else {
        console.error(
          `[ws] Stream error: [${e.code}]${e.upstreamStatus !== undefined ? ` upstream=${e.upstreamStatus}` : ''} ${e.message}`,
        );
        // 给前端明确原因（如上游 401/模型错误/超时），而不是笼统的 "LLM stream failed"。
        sendWsError(e);
      }
    } finally {
      if (activeAbort === abort) activeAbort = null;
      busy = false;
    }
  });

  ws.on('close', () => {
    clientClosed = true;
    // 客户端断开后中止仍在进行的上游请求，避免继续消耗 token。
    activeAbort?.abort(new Error('WebSocket client disconnected'));
    console.log('[ws] Client disconnected');
  });

  ws.on('error', (err) => {
    console.error('[ws] Error:', (err as Error).message);
  });
});

// ── Start ──

// Initialize data directory
initDB();

server.listen(PORT, () => {
  const cfg = getConfigSummary();
  console.log(`\n🦕 小柱 Backend Server (LLM + Chatbot Support)`);
  console.log(`   HTTP:       http://localhost:${PORT}`);
  console.log(`   WebSocket:  ws://localhost:${PORT}/api/chatbot/ws/chat`);
  console.log(`   LLM:        ${cfg.configured ? '✅ Configured' : '❌ Not configured (set DEEPSEEK_API_KEY in server/.env)'}`);
  if (cfg.configured) {
    console.log(`   Model:      ${cfg.model}${cfg.fallbackModel !== cfg.model ? ` (fallback: ${cfg.fallbackModel})` : ''}`);
    console.log(`   Endpoint:   ${cfg.endpoint ?? `⚠️ invalid DEEPSEEK_BASE_URL: ${cfg.configError ?? 'unknown error'}`}`);
    if (cfg.proxyConfigured) console.log('   Proxy:      HTTPS_PROXY/HTTP_PROXY detected (applied to external LLM requests)');
  }
  console.log(`   Rehab API:  ${getRehabApiBase()}`);
  console.log(`   APIs:       6 chatbot support endpoints (CRUD migrated to Python :8000)\n`);
});
