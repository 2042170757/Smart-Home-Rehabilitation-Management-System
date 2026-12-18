/**
 * LLM Client — DeepSeek-compatible API (OpenAI SDK format).
 *
 * Public API:
 *   chatCompletion()        — non-streaming
 *   streamChatCompletion()  — SSE streaming (async generator)
 *   summarizeSession()      — conversation summarization (throws LLMError)
 *   generateSessionSummary()— legacy wrapper returning null on failure
 *   isConfigured()          — check if API key is set
 *   getConfigSummary()      — non-secret config summary for startup logs
 *   toLLMError()            — normalize unknown errors for clear API/WS responses
 *
 * Transport is handled by llmTransport.ts (raw http/https + optional proxy).
 * SSE parsing is handled by sse.ts.
 *
 * Config is read lazily from process.env on every call (env.ts loads server/.env
 * before this module's body runs), so ESM import-hoisting can never observe an
 * unloaded environment and tests can override variables at runtime.
 */

import './env';
import type { IncomingMessage } from 'node:http';
import { readEnv } from './env';
import {
  createProxyAgent,
  httpsRequest,
  httpsStreamRequest,
  HttpAbortError,
  HttpTimeoutError,
  resolveProxyUrl,
} from './llmTransport';
import { parseSSEEvents } from './sse';

// ── Constants ──

export const DEFAULT_BASE_URL = 'https://api.deepseek.com';
/** 当前 DeepSeek 官方通用模型（默认），可用 DEEPSEEK_MODEL 覆盖。 */
export const DEFAULT_MODEL = 'deepseek-chat';
/** 配置的模型不存在（400/404）时自动回退一次；可用 DEEPSEEK_FALLBACK_MODEL 覆盖。 */
export const DEFAULT_FALLBACK_MODEL = 'deepseek-chat';

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;
/** 未显式传入 max_tokens 时的初始输出预算（reasoning 模型会同时消耗 reasoning_content）。 */
const DEFAULT_MAX_TOKENS = 1024;
/** 空内容（finish_reason=length）自动扩容的 max_tokens 上限；可用 DEEPSEEK_MAX_TOKENS_CAP 覆盖。 */
const DEFAULT_MAX_TOKENS_CAP = 8192;

// ── Types ──

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMResponse {
  content: string;
  finishReason: string;
  /** 实际应答的模型（可能因回退而不同于配置值） */
  model: string;
}

export interface CompletionOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type LLMErrorCode =
  | 'LLM_NOT_CONFIGURED'
  | 'LLM_INVALID_CONFIG'
  | 'LLM_BAD_REQUEST'
  | 'LLM_UPSTREAM_ERROR'
  | 'LLM_TIMEOUT'
  | 'LLM_NETWORK_ERROR'
  | 'LLM_TLS_ERROR'
  | 'LLM_INVALID_RESPONSE'
  | 'LLM_ABORTED';

export interface LLMErrorOptions {
  upstreamStatus?: number;
  /** 上游/网络错误的可读细节（已脱敏、已截断），用于诊断与日志 */
  detail?: string;
  /** 上游返回的 finish_reason（如 length），用于识别"推理耗尽预算"的空内容并触发扩容重试 */
  finishReason?: string;
  /** 是否仅返回了 reasoning_content（正文为空） */
  reasoningOnly?: boolean;
  retryable?: boolean;
  cause?: unknown;
}

/** 统一的 LLM 错误类型：带 code / upstreamStatus，便于路由映射为明确 HTTP/WS 错误。 */
export class LLMError extends Error {
  readonly code: LLMErrorCode;
  readonly upstreamStatus?: number;
  readonly detail?: string;
  readonly finishReason?: string;
  readonly reasoningOnly?: boolean;
  readonly retryable: boolean;

  constructor(code: LLMErrorCode, message: string, opts: LLMErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'LLMError';
    this.code = code;
    this.upstreamStatus = opts.upstreamStatus;
    this.detail = opts.detail;
    this.finishReason = opts.finishReason;
    this.reasoningOnly = opts.reasoningOnly;
    this.retryable =
      opts.retryable ?? (code === 'LLM_TIMEOUT' || code === 'LLM_NETWORK_ERROR');
  }

  /** 本服务对外的 HTTP 状态码映射（chat / session-summary 等路由使用）。 */
  get httpStatus(): number {
    switch (this.code) {
      case 'LLM_NOT_CONFIGURED':
        return 503;
      case 'LLM_INVALID_CONFIG':
        return 500;
      case 'LLM_BAD_REQUEST':
        return 400;
      case 'LLM_TIMEOUT':
        return 504;
      case 'LLM_ABORTED':
        return 499;
      case 'LLM_UPSTREAM_ERROR':
        return this.upstreamStatus === 429 ? 503 : 502;
      default:
        return 502;
    }
  }
}

export interface LLMConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModel: string;
  timeoutMs: number;
  streamIdleTimeoutMs: number;
  streamTimeoutMs: number;
  /** 空内容自动扩容时允许的最大 max_tokens（默认 8192） */
  maxTokensCap: number;
}

export interface LLMConfigSummary {
  configured: boolean;
  model: string;
  fallbackModel: string;
  /** 归一化后的 chat/completions 端点（仅 origin + pathname，不含查询串/凭据） */
  endpoint?: string;
  configError?: string;
  proxyConfigured: boolean;
}

// ── Config (lazy) ──

function readPositiveInt(name: string, fallback: number): number {
  const raw = readEnv(name);
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** 读取当前配置（每次调用读取，便于测试覆盖与热更新；不缓存 key）。 */
export function getConfig(): LLMConfig {
  const baseUrl = readEnv('DEEPSEEK_BASE_URL') || DEFAULT_BASE_URL;
  const fallbackModel = readEnv('DEEPSEEK_FALLBACK_MODEL') || DEFAULT_FALLBACK_MODEL;
  return {
    apiKey: readEnv('DEEPSEEK_API_KEY') || '',
    baseUrl,
    model: readEnv('DEEPSEEK_MODEL') || DEFAULT_MODEL,
    fallbackModel,
    timeoutMs: readPositiveInt('DEEPSEEK_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    streamIdleTimeoutMs: readPositiveInt('DEEPSEEK_STREAM_IDLE_TIMEOUT_MS', DEFAULT_STREAM_IDLE_TIMEOUT_MS),
    streamTimeoutMs: readPositiveInt('DEEPSEEK_STREAM_TIMEOUT_MS', DEFAULT_STREAM_TIMEOUT_MS),
    maxTokensCap: readPositiveInt('DEEPSEEK_MAX_TOKENS_CAP', DEFAULT_MAX_TOKENS_CAP),
  };
}

/** Check if the LLM API is configured (an API key is present). */
export function isConfigured(): boolean {
  return getConfig().apiKey.length > 0;
}

/** 启动日志用：只包含模型/端点/是否存在 key 等非敏感信息。 */
export function getConfigSummary(): LLMConfigSummary {
  const cfg = getConfig();
  const summary: LLMConfigSummary = {
    configured: cfg.apiKey.length > 0,
    model: cfg.model,
    fallbackModel: cfg.fallbackModel,
    proxyConfigured: Boolean(resolveProxyUrl('https:')),
  };
  try {
    const url = new URL(buildChatCompletionsUrl(cfg.baseUrl));
    // origin 不包含 userinfo；pathname 不含查询串，避免意外把 ?key= 写进日志。
    summary.endpoint = `${url.origin}${url.pathname}`;
  } catch (err) {
    summary.configError = (err as Error).message;
  }
  return summary;
}

// ── URL construction ──

/**
 * 统一构造 chat/completions 端点，兼容用户各种 base URL 写法：
 *   https://api.deepseek.com                           → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/                          → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1                        → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1/                        → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1/chat/completions       → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1/v1/                    → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/beta                      → https://api.deepseek.com/beta/chat/completions
 *   https://gateway.example.com/openai/v1             → https://gateway.example.com/openai/v1/chat/completions
 *
 * 即：不会拼出 `//`，也不会拼出 `/v1/v1/chat/completions`。
 */
export function buildChatCompletionsUrl(baseUrl: string | undefined): string {
  let raw = (baseUrl ?? '').trim();
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  const candidate = raw || DEFAULT_BASE_URL;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new LLMError(
      'LLM_INVALID_CONFIG',
      'DEEPSEEK_BASE_URL 不是合法的 URL（应形如 https://api.deepseek.com 或 https://api.deepseek.com/v1）',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new LLMError('LLM_INVALID_CONFIG', 'DEEPSEEK_BASE_URL 仅支持 http/https 协议');
  }

  let pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  // 用户若直接粘贴了完整端点，先去掉 /chat/completions，避免重复追加。
  pathname = pathname.replace(/\/chat\/completions$/i, '');
  // 折叠末尾重复的 /v1（如 /v1/v1）。
  pathname = pathname.replace(/(?:\/v1)+$/i, '/v1');

  if (pathname === '') {
    pathname = '/v1';
  } else if (!/\/v1$/i.test(pathname) && !/\/beta$/i.test(pathname)) {
    pathname += '/v1';
  }

  url.pathname = `${pathname}/chat/completions`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

// ── Error helpers ──

/** 从上游错误响应中提取可读信息（优先 OpenAI 风格的 error.message）。 */
function extractUpstreamDetail(body: string): string {
  const text = (body || '').trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: unknown } | unknown;
      message?: unknown;
      detail?: unknown;
    };
    const nested =
      parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as { message?: unknown }).message
        : undefined;
    const candidate = nested ?? parsed.message ?? parsed.detail ?? parsed.error;
    if (typeof candidate === 'string') {
      return candidate.replace(/\s+/g, ' ').trim().slice(0, 300);
    }
    if (candidate !== undefined) {
      return JSON.stringify(candidate).replace(/\s+/g, ' ').slice(0, 300);
    }
  } catch {
    // 非 JSON，按纯文本处理
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** 脱敏：确保错误细节/日志中绝不出现 API key 或 Bearer 令牌。 */
export function redactSecrets(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey && apiKey.length >= 4) out = out.split(apiKey).join('***');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***');
  return out;
}

function isTlsFailure(code: string, message: string): boolean {
  const upper = code.toUpperCase();
  const tlsCodes = [
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'CERT_UNTRUSTED',
    'UNABLE_TO_GET_ISSUER_CERT',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'ERR_SSL_',
    'ERR_TLS_',
  ];
  if (tlsCodes.some((c) => upper.includes(c))) return true;
  return /certificate|self[- ]signed|unable to verify|leaf signature/i.test(message);
}

/**
 * 将传输层/未知异常归一化为 LLMError。
 * 不会关闭 TLS 校验；遇到证书错误时给出安全的排查建议。
 */
export function wrapTransportError(err: unknown): LLMError {
  if (err instanceof LLMError) return err;
  if (err instanceof SyntaxError) {
    return new LLMError('LLM_BAD_REQUEST', '请求体不是合法的 JSON', { cause: err });
  }
  if (err instanceof HttpTimeoutError) {
    return new LLMError('LLM_TIMEOUT', `LLM 请求超时：${err.message}`, { cause: err });
  }
  if (
    err instanceof HttpAbortError ||
    (err instanceof Error && err.name === 'AbortError')
  ) {
    return new LLMError('LLM_ABORTED', 'LLM 请求已取消', { cause: err });
  }

  const error = err as NodeJS.ErrnoException & { code?: string };
  const code = typeof error?.code === 'string' ? error.code : '';
  const message = error?.message ? String(error.message) : String(err);
  const proxyHint = resolveProxyUrl('https:') ? '；当前检测到 HTTPS_PROXY/HTTP_PROXY 配置，请确认代理可用' : '';

  if (code === 'ETIMEDOUT' || /timed?\s*out|timeout/i.test(message)) {
    return new LLMError('LLM_TIMEOUT', `LLM 请求超时（${code || message}）`, { cause: err, detail: code || message });
  }

  if (isTlsFailure(code, message)) {
    return new LLMError(
      'LLM_TLS_ERROR',
      `无法与 LLM 服务建立安全连接：TLS 证书校验失败（${code || message}）。证书校验保持开启；` +
        '若本机 CA 证书库不完整，可设置 NODE_EXTRA_CA_CERTS 指向 CA 的 PEM 文件，' +
        '或在 Node ≥ 22.15 下使用 NODE_OPTIONS=--use-system-ca 复用系统证书库后重启服务' +
        `${proxyHint}`,
      { cause: err, detail: code || message },
    );
  }

  return new LLMError(
    'LLM_NETWORK_ERROR',
    `无法连接 LLM 服务（${code || message}）${proxyHint}`,
    { cause: err, detail: code || message },
  );
}

/** 统一把任意异常转成 LLMError（路由层用于生成明确错误响应）。 */
export function toLLMError(err: unknown): LLMError {
  return wrapTransportError(err);
}

function buildUpstreamError(status: number, body: string, cfg: LLMConfig): LLMError {
  const detail = redactSecrets(extractUpstreamDetail(body), cfg.apiKey);
  let message: string;
  if (status === 401 || status === 403) {
    message = `LLM 服务认证失败（HTTP ${status}）：请检查 server/.env 中的 DEEPSEEK_API_KEY 是否有效${detail ? `（${detail}）` : ''}`;
  } else if (status === 402) {
    message = `LLM 账户余额不足或不可用（HTTP 402）${detail ? `：${detail}` : ''}`;
  } else if (status === 429) {
    message = `LLM 请求过于频繁或额度受限（HTTP 429），请稍后重试${detail ? `：${detail}` : ''}`;
  } else if (status >= 500) {
    message = `LLM 上游服务暂时不可用（HTTP ${status}）${detail ? `：${detail}` : ''}`;
  } else {
    message = `LLM 上游返回错误（HTTP ${status}）${detail ? `：${detail}` : ''}`;
  }
  return new LLMError('LLM_UPSTREAM_ERROR', message, { upstreamStatus: status, detail });
}

/**
 * 判断错误是否为"配置的模型不存在/不可用"。
 * 仅对 400/404/422 且错误信息明确指向 model 时返回 true，避免把认证/余额/参数错误误判为模型问题。
 */
export function isModelNotFoundError(err: unknown): boolean {
  if (!(err instanceof LLMError) || err.code !== 'LLM_UPSTREAM_ERROR') return false;
  const status = err.upstreamStatus;
  if (status !== 400 && status !== 404 && status !== 422) return false;
  const detail = `${err.detail ?? ''} ${err.message}`;
  const mentionsModel = /model|模型/i.test(detail);
  // DeepSeek 实际返回的文案示例（2026-12 实测）：
  //   "The supported API model names are deepseek-flash, deepseek-v4-pro,
  //    but you passed deepseek-model-does-not-exist-xyz. (request_id: ...)"
  // 以及常见的 "Model Not Exist" / "model_not_found" / "model does not exist"。
  const notFound =
    /(not\s*exist|not\s*found|does\s*not\s*exist|unknown|invalid|unsupported|unavailable|no\s+such|not\s+supported|not\s+available|deprecated|retired|but\s+you\s+passed|supported\s+(?:api\s+)?model\s+names?|不存在|不支持|无效|不可用)/i.test(
      detail,
    );
  return mentionsModel && notFound;
}

// ── Model fallback bookkeeping ──

/**
 * 记住"配置模型不可用 → 已回退到 fallback"的结论（按配置模型名区分）。
 * 这样后续请求不必反复触发一次 400/404；用户修改 DEEPSEEK_MODEL 并重启后自动失效。
 */
let learnedFallback: { configured: string; model: string } | null = null;

/** 供测试/诊断读取当前回退状态；正常运行时无需调用。 */
export function getLearnedFallback(): { configured: string; model: string } | null {
  return learnedFallback;
}

/** 测试辅助：清除已记住的模型回退。 */
export function resetLearnedFallback(): void {
  learnedFallback = null;
}

function candidateModels(cfg: LLMConfig): string[] {
  if (learnedFallback && learnedFallback.configured === cfg.model) {
    return [learnedFallback.model];
  }
  const candidates = [cfg.model];
  if (cfg.fallbackModel && cfg.fallbackModel !== cfg.model) {
    candidates.push(cfg.fallbackModel);
  }
  return candidates;
}

function rememberFallback(cfg: LLMConfig, usedModel: string): void {
  if (usedModel === cfg.model) return;
  if (learnedFallback && learnedFallback.configured === cfg.model && learnedFallback.model === usedModel) {
    return;
  }
  learnedFallback = { configured: cfg.model, model: usedModel };
  console.warn(
    `[LLM] 已记住模型回退：DEEPSEEK_MODEL="${cfg.model}" 不可用，后续请求直接使用 "${usedModel}"；` +
      '修复配置后重启服务即可恢复。',
  );
}

// ── Request helpers ──

function buildRequestBody(
  messages: LLMMessage[],
  options: CompletionOptions | undefined,
  model: string,
  stream: boolean,
): string {
  return JSON.stringify({
    model,
    messages,
    temperature: options?.temperature ?? 0.7,
    max_tokens: options?.maxTokens ?? 1024,
    stream,
  });
}

function authHeaders(cfg: LLMConfig, stream: boolean): Record<string, string> {
  // 绝不记录此对象（含 Authorization）。
  return {
    'Content-Type': 'application/json',
    Accept: stream ? 'text/event-stream' : 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
  };
}

function requireApiKey(cfg: LLMConfig): void {
  if (!cfg.apiKey) {
    throw new LLMError(
      'LLM_NOT_CONFIGURED',
      'LLM 未配置：缺少 DEEPSEEK_API_KEY，请在 server/.env 中配置后重启服务',
    );
  }
}

// ── Output budget expansion (reasoning models) ──

/**
 * 构造"空内容（finish_reason=length）"时的 max_tokens 自动扩容阶梯。
 *
 * 背景：deepseek-flash 等推理模型会先消耗 token 输出 reasoning_content；当
 * max_tokens 较小时，预算可能全部用于 reasoning，最终 content 为空且
 * finish_reason="length"。此时不能把 reasoning_content 当时答案，而应放大
 * max_tokens 重试，直到拿到非空 content。
 *
 * 阶梯：初始 requested → max(2048, requested*4) → max(8192, requested*16)，
 * 每档不超过 cap（默认 8192，DEEPSEEK_MAX_TOKENS_CAP 可覆盖），去重后最多 3 次尝试
 * （即初始尝试 + 最多 2 次扩容重试）。
 *
 * 例（cap=8192）：
 *   requested=200  → [200, 2048, 8192]
 *   requested=512  → [512, 2048, 8192]
 *   requested=1024 → [1024, 4096, 8192]
 *   requested=2048 → [2048, 8192]
 *   requested=8192 → [8192]
 */
export function buildTokenBudgets(
  requestedMaxTokens: number | undefined,
  cap: number = DEFAULT_MAX_TOKENS_CAP,
): number[] {
  const requested =
    typeof requestedMaxTokens === 'number' && Number.isFinite(requestedMaxTokens) && requestedMaxTokens > 0
      ? Math.max(1, Math.floor(requestedMaxTokens))
      : DEFAULT_MAX_TOKENS;
  const upper =
    typeof cap === 'number' && Number.isFinite(cap) && cap > 0
      ? Math.max(requested, Math.floor(cap))
      : Math.max(requested, DEFAULT_MAX_TOKENS_CAP);

  const raw = [requested, Math.max(2048, requested * 4), Math.max(8192, requested * 16)];
  const budgets: number[] = [];
  for (const candidate of raw) {
    const value = Math.min(upper, candidate);
    if (!budgets.includes(value)) budgets.push(value);
  }
  return budgets.slice(0, 3);
}

// ── Public API ──

/**
 * Non-streaming chat completion.
 *
 * 若上游因输出预算耗尽只返回了 reasoning_content（content 为空且
 * finish_reason="length"），会自动放大 max_tokens 重试（见 buildTokenBudgets），
 * 绝不把 reasoning_content 当作答案返回；扩容后仍为空则抛 LLM_INVALID_RESPONSE。
 */
export async function chatCompletion(
  messages: LLMMessage[],
  options: CompletionOptions = {},
): Promise<LLMResponse> {
  const cfg = getConfig();
  requireApiKey(cfg);
  const chatUrl = buildChatCompletionsUrl(cfg.baseUrl);
  const candidates = candidateModels(cfg);
  const budgets = buildTokenBudgets(options.maxTokens, cfg.maxTokensCap);
  const initialMaxTokens = budgets[0];
  let lastError: LLMError | undefined;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    for (let b = 0; b < budgets.length; b++) {
      const maxTokens = budgets[b];
      try {
        const result = await requestChatOnce(cfg, model, messages, { ...options, maxTokens }, chatUrl);
        rememberFallback(cfg, model);
        if (b > 0) {
          console.warn(
            `[LLM] 非流式请求自动扩容成功：model="${model}"，max_tokens ${initialMaxTokens} → ${maxTokens}，已返回非空 content`,
          );
        }
        return result;
      } catch (err) {
        const e = toLLMError(err);

        // 模型不存在：切换候选模型（每个候选模型都从初始预算开始）。
        if (isModelNotFoundError(e) && i + 1 < candidates.length) {
          lastError = e;
          console.warn(
            `[LLM] 模型 "${model}" 不可用（HTTP ${e.upstreamStatus}: ${e.detail ?? e.message}）；` +
              `自动回退到 "${candidates[i + 1]}" 重试一次`,
          );
          break;
        }

        // 推理模型把预算全部用在 reasoning_content 上：content 为空且 finish_reason=length。
        // 放大 max_tokens 重试（最多 2 次）；即使重试也绝不用 reasoning_content 顶替答案。
        const lengthTruncated =
          e.code === 'LLM_INVALID_RESPONSE' && e.finishReason === 'length';
        if (lengthTruncated && b + 1 < budgets.length) {
          lastError = e;
          console.warn(
            `[LLM] 模型 "${model}" 返回空 content（finish_reason=length${e.reasoningOnly ? '，仅返回 reasoning_content' : ''}）；` +
              `max_tokens=${maxTokens} → ${budgets[b + 1]} 自动扩容重试（第 ${b + 1}/${budgets.length - 1} 次重试）`,
          );
          continue;
        }
        if (lengthTruncated) {
          const tried = budgets.slice(0, b + 1).join(' / ');
          throw new LLMError(
            'LLM_INVALID_RESPONSE',
            `${e.message}；已尝试 max_tokens=${tried}（含自动扩容重试）仍无正文内容（model=${model}）`,
            { finishReason: e.finishReason, reasoningOnly: e.reasoningOnly },
          );
        }
        throw e;
      }
    }
  }

  throw lastError ?? new LLMError('LLM_UPSTREAM_ERROR', 'LLM 请求失败：没有可用的模型');
}

async function requestChatOnce(
  cfg: LLMConfig,
  model: string,
  messages: LLMMessage[],
  options: CompletionOptions,
  chatUrl: string,
): Promise<LLMResponse> {
  let res: Awaited<ReturnType<typeof httpsRequest>>;
  try {
    res = await httpsRequest(chatUrl, {
      method: 'POST',
      headers: authHeaders(cfg, false),
      body: buildRequestBody(messages, options, model, false),
      agent: createProxyAgent(chatUrl),
      timeout: cfg.timeoutMs,
      signal: options.signal,
    });
  } catch (err) {
    throw wrapTransportError(err);
  }

  if (res.status !== 200) {
    const e = buildUpstreamError(res.status, res.body, cfg);
    console.error(`[LLM] chat HTTP ${res.status} (model=${model}): ${e.detail || '(empty body)'}`);
    throw e;
  }

  let parsed: {
    choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: string }>;
    error?: unknown;
  };
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new LLMError(
      'LLM_INVALID_RESPONSE',
      `LLM 返回了无法解析的响应（HTTP 200，但不是合法 JSON）：${redactSecrets(res.body.slice(0, 120), cfg.apiKey)}`,
    );
  }

  if (parsed && typeof parsed === 'object' && parsed.error) {
    const detail = redactSecrets(extractUpstreamDetail(res.body), cfg.apiKey);
    console.error(`[LLM] chat HTTP 200 with error payload (model=${model}): ${detail || '(unknown)'}`);
    throw new LLMError('LLM_UPSTREAM_ERROR', `LLM 上游返回错误：${detail || '未知错误'}`, { detail });
  }

  const choice = parsed?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== 'string') {
    throw new LLMError(
      'LLM_INVALID_RESPONSE',
      'LLM 响应格式异常：缺少 choices[0].message.content',
    );
  }
  if (content.trim().length === 0) {
    const reasoning = choice?.message?.reasoning_content;
    const reasoningOnly = typeof reasoning === 'string' && reasoning.trim().length > 0;
    const finishReason = choice?.finish_reason ?? 'unknown';
    throw new LLMError(
      'LLM_INVALID_RESPONSE',
      `LLM 返回了空内容（finish_reason=${finishReason}${reasoningOnly ? '，仅返回了 reasoning_content' : ''}）`,
      { finishReason, reasoningOnly },
    );
  }

  return {
    content,
    finishReason: choice?.finish_reason ?? 'stop',
    model,
  };
}

/**
 * Streaming chat completion — yields text tokens via async generator.
 *
 * 与非流式一致：若在尚未产出任何正文 token 前，上游只返回了 reasoning_content
 * 且 finish_reason="length"（预算耗尽），会自动放大 max_tokens 重试（最多 2 次）。
 * 绝不 yield reasoning_content；扩容后仍无正文则抛 LLM_INVALID_RESPONSE。
 */
export async function* streamChatCompletion(
  messages: LLMMessage[],
  options: CompletionOptions = {},
): AsyncGenerator<string, void, unknown> {
  const cfg = getConfig();
  requireApiKey(cfg);
  const chatUrl = buildChatCompletionsUrl(cfg.baseUrl);
  const candidates = candidateModels(cfg);
  const budgets = buildTokenBudgets(options.maxTokens, cfg.maxTokensCap);
  const initialMaxTokens = budgets[0];
  let lastError: LLMError | undefined;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    for (let b = 0; b < budgets.length; b++) {
      const maxTokens = budgets[b];
      let yieldedAny = false;
      try {
        for await (const token of streamChatOnce(cfg, model, messages, { ...options, maxTokens }, chatUrl)) {
          yieldedAny = true;
          yield token;
        }
        rememberFallback(cfg, model);
        if (b > 0) {
          console.warn(
            `[LLM] 流式请求自动扩容成功：model="${model}"，max_tokens ${initialMaxTokens} → ${maxTokens}，已返回非空正文`,
          );
        }
        return;
      } catch (err) {
        const e = toLLMError(err);
        // 只有尚未输出任何 token 时才可安全回退 / 扩容（已输出 token 后不能重放）。
        if (!yieldedAny && isModelNotFoundError(e) && i + 1 < candidates.length) {
          lastError = e;
          console.warn(
            `[LLM] 流式请求：模型 "${model}" 不可用（HTTP ${e.upstreamStatus}: ${e.detail ?? e.message}）；` +
              `自动回退到 "${candidates[i + 1]}" 重试一次`,
          );
          break;
        }

        const lengthTruncated =
          !yieldedAny && e.code === 'LLM_INVALID_RESPONSE' && e.finishReason === 'length';
        if (lengthTruncated && b + 1 < budgets.length) {
          lastError = e;
          console.warn(
            `[LLM] 流式请求：模型 "${model}" 未产出正文（finish_reason=length${e.reasoningOnly ? '，仅返回 reasoning_content' : ''}）；` +
              `max_tokens=${maxTokens} → ${budgets[b + 1]} 自动扩容重试（第 ${b + 1}/${budgets.length - 1} 次重试）`,
          );
          continue;
        }
        if (lengthTruncated) {
          const tried = budgets.slice(0, b + 1).join(' / ');
          throw new LLMError(
            'LLM_INVALID_RESPONSE',
            `${e.message}；已尝试 max_tokens=${tried}（含自动扩容重试）仍无正文内容（model=${model}）`,
            { finishReason: e.finishReason, reasoningOnly: e.reasoningOnly },
          );
        }
        throw e;
      }
    }
  }

  throw lastError ?? new LLMError('LLM_UPSTREAM_ERROR', 'LLM 流式请求失败：没有可用的模型');
}

function classifyStreamError(
  err: unknown,
  cfg: LLMConfig,
  externalSignal: AbortSignal | undefined,
  overallTimedOut: boolean,
  idleTimedOut: boolean,
): LLMError {
  if (err instanceof LLMError) return err;
  if (externalSignal?.aborted) {
    return new LLMError('LLM_ABORTED', 'LLM 请求已取消（客户端已断开）', { cause: err });
  }
  if (overallTimedOut) {
    return new LLMError(
      'LLM_TIMEOUT',
      `LLM 流式响应超过 ${cfg.streamTimeoutMs}ms 仍未完成，已中止`,
      { cause: err },
    );
  }
  if (idleTimedOut) {
    return new LLMError(
      'LLM_TIMEOUT',
      `LLM 流式响应超过 ${cfg.streamIdleTimeoutMs}ms 没有新数据（空闲超时）`,
      { cause: err },
    );
  }
  return wrapTransportError(err);
}

async function* streamChatOnce(
  cfg: LLMConfig,
  model: string,
  messages: LLMMessage[],
  options: CompletionOptions,
  chatUrl: string,
): AsyncGenerator<string, void, unknown> {
  const externalSignal = options.signal;
  const controller = new AbortController();
  let overallTimedOut = false;
  let idleTimedOut = false;

  // 总时长上限：避免上游缓慢滴流导致请求无限挂起。
  const overallTimer = setTimeout(() => {
    overallTimedOut = true;
    controller.abort(
      new LLMError('LLM_TIMEOUT', `LLM 流式响应超过 ${cfg.streamTimeoutMs}ms 仍未完成，已中止`),
    );
  }, cfg.streamTimeoutMs);
  overallTimer.unref?.();

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason ?? new Error('Client aborted'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let resp: IncomingMessage | undefined;
  let sawDone = false;
  let sawFinishReason = false;
  let finishReason: string | undefined;
  let sawContent = false;
  let sawReasoning = false;
  let stoppedAtDone = false;

  try {
    try {
      resp = await httpsStreamRequest(chatUrl, {
        method: 'POST',
        headers: authHeaders(cfg, true),
        body: buildRequestBody(messages, options, model, true),
        agent: createProxyAgent(chatUrl),
        // 等待响应头的超时（之后改用响应空闲超时）
        timeout: cfg.streamIdleTimeoutMs,
        signal: controller.signal,
      });
    } catch (err) {
      throw classifyStreamError(err, cfg, externalSignal, overallTimedOut, idleTimedOut);
    }

    // 响应头已到：每个 chunk 之间不允许超过 idle 超时。
    resp.setTimeout(cfg.streamIdleTimeoutMs, () => {
      idleTimedOut = true;
      resp?.destroy(
        new HttpTimeoutError(`LLM stream idle for more than ${cfg.streamIdleTimeoutMs}ms`),
      );
    });

    if (resp.statusCode !== 200) {
      let errBody = '';
      try {
        for await (const chunk of resp) {
          errBody += chunk.toString();
          if (errBody.length >= 8192 || controller.signal.aborted) break;
        }
      } catch {
        // 读取错误体失败时仍以 HTTP 状态为准
      }
      const e = buildUpstreamError(resp.statusCode ?? 0, errBody, cfg);
      console.error(
        `[LLM] stream HTTP ${resp.statusCode ?? 0} (model=${model}): ${e.detail || '(empty body)'}`,
      );
      throw e;
    }

    try {
      for await (const event of parseSSEEvents(resp)) {
        const data = event.data.trim();
        if (!data) continue;
        if (data === '[DONE]') {
          sawDone = true;
          stoppedAtDone = true;
          break;
        }

        let parsed: {
          choices?: Array<{
            delta?: { content?: unknown; reasoning_content?: unknown };
            finish_reason?: string | null;
            message?: { content?: unknown };
          }>;
          error?: unknown;
        };
        try {
          parsed = JSON.parse(data);
        } catch {
          console.warn(`[LLM] Skip unparseable SSE event (model=${model}): ${data.slice(0, 120)}`);
          continue;
        }

        if (parsed && typeof parsed === 'object' && parsed.error) {
          const detail = redactSecrets(
            extractUpstreamDetail(JSON.stringify(parsed)),
            cfg.apiKey,
          );
          console.error(`[LLM] stream SSE error event (model=${model}): ${detail || '(unknown)'}`);
          throw new LLMError('LLM_UPSTREAM_ERROR', `LLM 流式响应返回错误：${detail || '未知错误'}`, {
            detail,
          });
        }

        const choice = parsed?.choices?.[0];
        if (choice?.finish_reason) {
          sawFinishReason = true;
          finishReason = choice.finish_reason;
        }
        // reasoning_content 仅用于诊断（判断是否"推理耗尽预算"），绝不 yield 给调用方，
        // 更不会当作答案返回。
        const reasoningDelta = choice?.delta?.reasoning_content;
        if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
          sawReasoning = true;
        }
        const delta = choice?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          sawContent = true;
          yield delta;
        }
      }
    } catch (err) {
      if (err instanceof LLMError) throw err;
      throw classifyStreamError(err, cfg, externalSignal, overallTimedOut, idleTimedOut);
    }

    // 注意：只有"循环自然读到 EOF"（未在 [DONE] 处 break）时才检查 resp.complete。
    // 在 [DONE] 处 break 时，服务端可能尚未发送 chunked 终止块（resp.complete 仍为 false），
    // 这是正常的提前结束，不能当作连接中断。
    if (!stoppedAtDone && resp.complete === false) {
      throw new LLMError(
        'LLM_NETWORK_ERROR',
        `LLM 流式连接在响应完成前中断（响应未完整接收；已收到文本=${sawContent}，finish_reason=${sawFinishReason}，[DONE]=${sawDone}）`,
      );
    }
    if (!sawContent) {
      const reasoningOnly = sawReasoning;
      const suffix = finishReason
        ? `（finish_reason=${finishReason}${reasoningOnly ? '，仅返回了 reasoning_content' : ''}）`
        : '';
      throw new LLMError(
        'LLM_INVALID_RESPONSE',
        `LLM 流式响应已结束，但没有返回任何文本内容${suffix}`,
        { finishReason, reasoningOnly },
      );
    }
    if (!sawDone && !sawFinishReason) {
      console.warn(
        `[LLM] Stream ended without [DONE]/finish_reason (model=${model}); contentReceived=${sawContent}`,
      );
    }
  } finally {
    clearTimeout(overallTimer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

// ── Higher-level helpers ──

const SUMMARY_SYSTEM_PROMPT = `你是小柱的会话总结助手。请用一段中文总结以下对话的关键信息，重点关注：
1. 家长提出的问题和担忧
2. 孩子的症状和身体状况变化
3. 康复训练的执行情况
4. 需要跟进的事项

用2-3句话总结，不超过150字。`;

function buildSummaryPrompt(messages: LLMMessage[], patientName: string): LLMMessage[] {
  return [
    { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `请总结以下与${patientName}家长的对话：\n\n${messages.map((m) => `${m.role === 'assistant' ? '小柱' : '家长'}：${m.content}`).join('\n')}`,
    },
  ];
}

/**
 * Generate a concise session summary from conversation messages. Throws LLMError on
 * failure so callers (session-summary route) can return an explicit, actionable error.
 */
export async function summarizeSession(
  messages: LLMMessage[],
  patientName: string,
): Promise<{ summary: string; model: string }> {
  const result = await chatCompletion(buildSummaryPrompt(messages, patientName), {
    temperature: 0.3,
    // 推理模型的 reasoning_content 也占用输出预算：200 极易被推理耗尽而 content 为空；
    // 提高初始预算，若仍为空则 chatCompletion 会自动扩容重试（1024 → 4096 → 8192）。
    maxTokens: 1024,
  });
  const summary = result.content.trim();
  if (!summary) {
    throw new LLMError('LLM_INVALID_RESPONSE', 'LLM 返回了空的会话总结');
  }
  return { summary, model: result.model };
}

/**
 * Legacy helper: returns null instead of throwing (kept for any existing callers).
 * The HTTP route uses summarizeSession() so it can surface explicit errors.
 */
export async function generateSessionSummary(
  messages: LLMMessage[],
  patientName: string,
): Promise<{ summary: string } | null> {
  if (!isConfigured()) return null;
  try {
    const result = await summarizeSession(messages, patientName);
    return { summary: result.summary };
  } catch (err) {
    console.error('[LLM] Summary generation failed:', toLLMError(err).message);
    return null;
  }
}
