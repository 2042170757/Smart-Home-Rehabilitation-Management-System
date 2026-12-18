/**
 * chatbotLLM — LLM-powered chatbot endpoints.
 *
 * session-summary: Generates a concise conversation summary for frontend cross-day
 * consolidation (called by agentLLMSlice).
 *
 * chat: Non-streaming LLM dialogue endpoint used for Xiaozhu guidance,
 * health advice, and other non-real-time LLM features.
 *
 * Error behaviour (both endpoints):
 *   - missing DEEPSEEK_API_KEY          → 503 { error, code: 'LLM_NOT_CONFIGURED', status: 'error' }
 *   - invalid request body / messages   → 400 { error, code: 'LLM_BAD_REQUEST', status: 'error' }
 *   - upstream 4xx/5xx                  → 502 (429 → 503) with sanitized upstream detail
 *   - upstream timeout                  → 504 { error, code: 'LLM_TIMEOUT' }
 *   - network/TLS failure               → 502 { error, code: 'LLM_NETWORK_ERROR' | 'LLM_TLS_ERROR' }
 * Never includes the API key or Authorization header in any response or log.
 * session-summary keeps `summary: null` + `source` in error bodies for shape compatibility.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseBody, sendJSON } from './utils';
import {
  chatCompletion,
  isConfigured,
  LLMError,
  summarizeSession,
  toLLMError,
  type LLMMessage,
} from '../llmClient';
import { normalizeLLMMessages, prependSystemPromptIfMissing } from '../chatMessages';

// ── Helpers ──

function errorPayload(e: LLMError): {
  error: string;
  code: string;
  status: 'error';
  upstreamStatus?: number;
} {
  return {
    error: e.message,
    code: e.code,
    status: 'error',
    ...(e.upstreamStatus !== undefined ? { upstreamStatus: e.upstreamStatus } : {}),
  };
}

function logLLMError(prefix: string, e: LLMError): void {
  console.error(
    `${prefix}: [${e.code}]${e.upstreamStatus !== undefined ? ` upstream=${e.upstreamStatus}` : ''} ${e.message}`,
  );
}

// ── Route handlers ──

/** POST /api/chatbot/session-summary */
async function handleSessionSummary(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  try {
    const body = await parseBody<{
      messages?: unknown;
      patientName?: unknown;
    }>(req);

    const rawMessages = body?.messages;
    // 非法类型（非数组/角色不支持/内容非字符串）会抛 LLM_BAD_REQUEST，由下方 catch 统一返回 400。
    const dialog = normalizeLLMMessages(rawMessages ?? [], 'messages').filter(
      (m) => m.role !== 'system',
    );

    if (dialog.length === 0) {
      sendJSON(res, 200, { summary: null, source: 'empty' });
      return true;
    }

    if (!isConfigured()) {
      // 明确返回 503，而不是发出无意义的上游请求后返回 500 / 超时。
      const e = new LLMError(
        'LLM_NOT_CONFIGURED',
        'LLM 未配置：缺少 DEEPSEEK_API_KEY，请在 server/.env 中配置后重启服务',
      );
      logLLMError('[LLM] session-summary error', e);
      sendJSON(res, 503, { summary: null, source: 'not_configured', ...errorPayload(e) });
      return true;
    }

    const patientName =
      typeof body.patientName === 'string' && body.patientName.trim().length > 0
        ? body.patientName.trim()
        : '孩子';

    const result = await summarizeSession(dialog as LLMMessage[], patientName);
    sendJSON(res, 200, { summary: result.summary, source: 'llm', model: result.model });
    return true;
  } catch (err) {
    const e = toLLMError(err);
    logLLMError('[LLM] session-summary error', e);
    sendJSON(res, e.httpStatus, {
      summary: null,
      source: e.code === 'LLM_NOT_CONFIGURED' ? 'not_configured' : 'error',
      ...errorPayload(e),
    });
    return true;
  }
}

/** POST /api/chatbot/chat — non-streaming LLM dialogue */
async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  try {
    const body = await parseBody<{
      messages?: unknown;
      patientContext?: Record<string, unknown>;
      systemPrompt?: unknown;
    }>(req);

    const clientMessages = normalizeLLMMessages(body?.messages, 'messages');
    const systemPrompt =
      typeof body?.systemPrompt === 'string' && body.systemPrompt.trim().length > 0
        ? body.systemPrompt
        : undefined;
    const messages = prependSystemPromptIfMissing(clientMessages, systemPrompt);

    if (messages.length === 0) {
      sendJSON(res, 200, { content: '' });
      return true;
    }

    if (!isConfigured()) {
      const e = new LLMError(
        'LLM_NOT_CONFIGURED',
        'LLM 未配置：缺少 DEEPSEEK_API_KEY，请在 server/.env 中配置后重启服务',
      );
      logLLMError('[LLM] /chat error', e);
      sendJSON(res, 503, errorPayload(e));
      return true;
    }

    // 推理模型（如 deepseek-flash）会先输出 reasoning_content 并占用输出预算：
    // 512 容易被推理耗尽导致 content 为空 + finish_reason=length（502）。
    // 这里提高初始预算；若仍被耗尽，chatCompletion 会自动扩容重试（2048 → 8192）。
    const result = await chatCompletion(messages, { temperature: 0.7, maxTokens: 2048 });
    sendJSON(res, 200, {
      content: result.content,
      model: result.model,
      finishReason: result.finishReason,
    });
    return true;
  } catch (err) {
    const e = toLLMError(err);
    logLLMError('[LLM] /chat error', e);
    sendJSON(res, e.httpStatus, errorPayload(e));
    return true;
  }
}

// ── Dispatcher ──

/**
 * Route session-summary and chat. Returns true if the request was handled.
 */
export async function handleLLMRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === '/api/chatbot/session-summary' && req.method === 'POST') {
    return handleSessionSummary(req, res);
  }
  if (pathname === '/api/chatbot/chat' && req.method === 'POST') {
    return handleChat(req, res);
  }
  return false;
}
