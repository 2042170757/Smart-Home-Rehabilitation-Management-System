/** Transport layer — WebSocket streaming + REST API calls + failure tracking. */

import { safeOrNull, safeAsync } from './safeAsync';
import type {
  ChatMessage, ChatRequest, ChatResponse, AssessmentSession,
  ToolStartResponse, ScaleAnswer, ToolSubmitResponse, TrendData, SessionSummary,
  StreamCallbacks,
} from './agentChatService.types';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';
const WS_BASE = (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host;
const API_TIMEOUT = 30000;
const HEALTH_TIMEOUT = 5000;
/** 连接建立后若长时间没有收到任何帧（token/done/error），视为流卡死并走降级 */
const STREAM_IDLE_TIMEOUT = 30000;

// ── Failure tracking ──

let consecutiveFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 3;

export function resetFailureCount(): void { consecutiveFailures = 0; }
export function shouldFallback(): boolean { return consecutiveFailures >= MAX_CONSECUTIVE_FAILURES; }

// ── Health check ──

export async function checkLLMAvailable(): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HEALTH_TIMEOUT);
  try {
    const response = await fetch(`${API_BASE}/api/chatbot/health`, { method: 'GET', signal: controller.signal });
    if (!response.ok) return false;
    const data = await response.json();
    return data.llm === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ── Helper ──

function fetchWithTimeout(url: string, init?: RequestInit, timeout = API_TIMEOUT): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timeoutId));
}

// ── WebSocket streaming ──

export function sendChatMessageStream(req: ChatRequest, callbacks: StreamCallbacks): { close: () => void } {
  let ws: WebSocket | null = null;
  /** finished=true 表示 onDone/onError 已经回调过（或调用方主动取消），后续任何事件都不再回调 */
  let finished = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  /** 安全关闭底层连接（不触发回调） */
  const closeSocket = () => {
    clearTimer();
    const socket = ws;
    ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // ignore close failures
      }
    }
  };

  /** 主动取消：不回调 onError，并保证后续事件被忽略 */
  const close = () => {
    if (finished) return;
    finished = true;
    closeSocket();
  };

  /** 失败：保证 onError 恰好回调一次，并关闭连接 */
  const fail = (message: string, countFailure = true) => {
    if (finished) return;
    finished = true;
    if (countFailure) consecutiveFailures++;
    closeSocket();
    try {
      callbacks.onError(message);
    } catch (err) {
      console.error('[AgentChat] onError callback threw:', err);
    }
  };

  /** 成功：保证 onDone 恰好回调一次，并关闭连接 */
  const succeed = (result: ChatResponse) => {
    if (finished) return;
    finished = true;
    resetFailureCount();
    closeSocket();
    try {
      callbacks.onDone(result);
    } catch (err) {
      console.error('[AgentChat] onDone callback threw:', err);
    }
  };

  /** 刷新空闲计时器：无论是等待首 token 还是流式中途，长时间无数据都判定为卡死 */
  const armTimer = (delay: number, message: string) => {
    clearTimer();
    timeoutId = setTimeout(() => {
      if (!finished) fail(message);
    }, delay);
  };

  try {
    ws = new WebSocket(`${WS_BASE}/api/chatbot/ws/chat`);
  } catch {
    fail('无法建立对话连接，请稍后重试');
    return { close };
  }

  armTimer(10000, '连接超时，请检查网络或稍后重试');

  ws.onopen = () => {
    if (finished || !ws) return;
    // 连接已建立：开始等待模型输出；每收到一帧都会重置该空闲计时器
    armTimer(STREAM_IDLE_TIMEOUT, '小柱思考超时，请稍后重试');
    try {
      ws.send(JSON.stringify({
        messages: req.messages, patientContext: req.patientContext,
        availableTools: req.availableTools || [], systemPrompt: req.systemPrompt,
      }));
    } catch {
      fail('消息发送失败，请稍后重试');
    }
  };

  ws.onmessage = (event) => {
    if (finished || !ws) return;
    let data: { type?: string; content?: string; result?: ChatResponse };
    try {
      data = JSON.parse(event.data);
    } catch {
      fail('对话响应解析失败，请稍后重试');
      return;
    }
    if (!data || typeof data !== 'object') return;

    // 收到任何合法帧都说明连接仍然活跃
    if (data.type === 'token') {
      armTimer(STREAM_IDLE_TIMEOUT, '小柱思考超时，请稍后重试');
      try {
        callbacks.onToken(data.content ?? '');
      } catch (err) {
        console.error('[AgentChat] onToken callback threw:', err);
      }
      return;
    }
    if (data.type === 'done') {
      if (!data.result || typeof data.result.content !== 'string') {
        fail('对话响应格式异常，请稍后重试');
        return;
      }
      succeed(data.result);
      return;
    }
    if (data.type === 'error') {
      fail(data.content || 'AI 服务暂时不可用');
    }
  };

  ws.onerror = () => {
    fail('WebSocket connection failed');
  };

  ws.onclose = () => {
    // 服务端/网络异常断开但未收到 done/error → 必须结束等待态，否则 llmProcessing 会永久卡住
    fail('连接已断开，请稍后重试');
  };

  return { close };
}

// ── REST API ──

const LABEL = 'AgentChat';

export async function getPatientHistory(patientName: string): Promise<AssessmentSession[]> {
  return safeAsync(async () => {
    const response = await fetchWithTimeout(`${API_BASE}/api/chatbot/assessment-history/${encodeURIComponent(patientName)}`);
    if (!response.ok) return [];
    const data = await response.json();
    return (data.assessments || []).map((a: Record<string, unknown>) => ({
      id: a.id || a.sessionId, toolId: a.toolId || a.tool_id, status: a.status,
      startedAt: a.startedAt || a.started_at, completedAt: a.completedAt || a.completed_at || null,
      summary: a.summary || null, patientName: a.patientName || a.patient_name, patientAge: a.patientAge || a.patient_age,
    }));
  }, [], `${LABEL}.getPatientHistory`);
}

export async function getAssessmentTrend(patientName: string, toolId: string): Promise<TrendData | null> {
  return safeOrNull(async () => {
    const resp = await fetchWithTimeout(`${API_BASE}/api/chatbot/assessment-trend/${encodeURIComponent(patientName)}/${encodeURIComponent(toolId)}`);
    return resp.ok ? resp.json() : null;
  }, `${LABEL}.getAssessmentTrend`);
}

export async function startToolSession(toolId: string, patientName: string, patientAge?: number | null): Promise<ToolStartResponse | null> {
  return safeOrNull(async () => {
    const resp = await fetchWithTimeout(`${API_BASE}/api/chatbot/tool/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId, patientName, patientAge: patientAge ?? null }),
    });
    if (!resp.ok) return null;
    const d = await resp.json();
    return { sessionId: d.sessionId || d.session_id, toolId: d.toolId || d.tool_id, patientName: d.patientName || d.patient_name, startedAt: d.startedAt || d.started_at, config: d.config || {} };
  }, `${LABEL}.startToolSession`);
}

export async function submitToolResults(
  sessionId: string, toolId: string, patientName: string,
  results?: Record<string, unknown>, answers?: ScaleAnswer[],
): Promise<ToolSubmitResponse | null> {
  return safeOrNull(async () => {
    const resp = await fetchWithTimeout(`${API_BASE}/api/chatbot/tool/submit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, toolId, patientName, results: results || {}, answers: answers || [] }),
    });
    return resp.ok ? resp.json() : null;
  }, `${LABEL}.submitToolResults`);
}

export async function getSessionSummary(messages: ChatMessage[], patientName: string): Promise<SessionSummary | null> {
  return safeOrNull(async () => {
    const resp = await fetchWithTimeout(`${API_BASE}/api/chatbot/session-summary`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, patientName }),
    });
    return resp.ok ? resp.json() : null;
  }, `${LABEL}.getSessionSummary`);
}
