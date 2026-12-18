/**
 * llmTransport — Low-level HTTP(S) transport for the LLM proxy.
 *
 * Uses Node's native http/https module instead of global fetch so that:
 *   - we can honor HTTPS_PROXY / HTTP_PROXY / NO_PROXY (incl. lowercase variants);
 *   - we get full control over socket/idle timeouts and cancellation (AbortSignal);
 *   - no TLS certificate verification is ever disabled. If the machine's CA store
 *     is incomplete, TLS errors surface with actionable hints (NODE_EXTRA_CA_CERTS /
 *     Node's `--use-system-ca`) instead of silently weakening security.
 *
 * Proxy notes: only environment-variable proxies are supported. Windows "system
 * proxy" (WinINET registry) is intentionally not read here; set HTTPS_PROXY in the
 * shell or server/.env if a proxy is required. Loopback and NO_PROXY hosts bypass
 * the proxy.
 */

import https from 'node:https';
import http from 'node:http';
import { HttpsProxyAgent } from 'https-proxy-agent';

// ── Error types ──

export class HttpTimeoutError extends Error {
  constructor(message = 'Request timed out') {
    super(message);
    this.name = 'HttpTimeoutError';
  }
}

export class HttpAbortError extends Error {
  constructor(message = 'Request aborted') {
    super(message);
    this.name = 'HttpAbortError';
  }
}

/** 将 AbortSignal.reason 归一化为 Error（保留调用方传入的 Error 实例）。 */
function abortErrorFrom(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason.length > 0) return new HttpAbortError(reason);
  return new HttpAbortError('Request aborted');
}

// ── Proxy agent (lazy-init) ──

function readEnvTrimmed(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 按目标协议选择代理地址（大写优先，同时兼容常见的小写写法）。 */
export function resolveProxyUrl(targetProtocol: string): string | undefined {
  if (targetProtocol === 'https:') {
    return (
      readEnvTrimmed('HTTPS_PROXY') ||
      readEnvTrimmed('https_proxy') ||
      readEnvTrimmed('HTTP_PROXY') ||
      readEnvTrimmed('http_proxy') ||
      readEnvTrimmed('ALL_PROXY') ||
      readEnvTrimmed('all_proxy')
    );
  }
  return (
    readEnvTrimmed('HTTP_PROXY') ||
    readEnvTrimmed('http_proxy') ||
    readEnvTrimmed('ALL_PROXY') ||
    readEnvTrimmed('all_proxy')
  );
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.startsWith('127.')
  );
}

/** 解析 NO_PROXY / no_proxy（逗号分隔；支持 *、域名后缀、可选端口）。 */
export function shouldBypassProxy(url: URL): boolean {
  if (isLoopbackHost(url.hostname)) return true;

  const host = url.hostname.toLowerCase();
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  const noProxy = readEnvTrimmed('NO_PROXY') || readEnvTrimmed('no_proxy');
  if (!noProxy) return false;

  for (const rawEntry of noProxy.split(',')) {
    let entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;

    entry = entry.replace(/^https?:\/\//, '').split('/')[0];
    let entryHost = entry;
    let entryPort: string | undefined;

    // IPv6 字面量 [::1]:8000 或普通 host[:port]
    const bracketMatch = entry.match(/^(\[[^\]]+\])(?::(\d+))?$/);
    const plainMatch = entry.match(/^([^:]+)(?::(\d+))?$/);
    if (bracketMatch) {
      entryHost = bracketMatch[1];
      entryPort = bracketMatch[2];
    } else if (plainMatch) {
      entryHost = plainMatch[1];
      entryPort = plainMatch[2];
    }

    if (entryPort && entryPort !== port) continue;

    if (entryHost.startsWith('.')) {
      if (host.endsWith(entryHost)) return true;
    } else if (host === entryHost || host.endsWith(`.${entryHost}`)) {
      return true;
    }
  }

  return false;
}

export function createProxyAgent(targetUrl: string): http.Agent | undefined {
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (shouldBypassProxy(url)) return undefined;

  const proxyUrl = resolveProxyUrl(url.protocol);
  if (!proxyUrl) return undefined;

  try {
    // HttpsProxyAgent 通过 HTTP CONNECT 隧道转发，目标侧 TLS 仍由 Node 校验证书。
    return new HttpsProxyAgent(proxyUrl) as unknown as http.Agent;
  } catch {
    // 不打印 proxyUrl（可能含凭据）；直接回退为直连。
    console.warn('[LLM] Proxy configuration is invalid; falling back to a direct connection');
    return undefined;
  }
}

// ── HTTP helpers ──

export interface HttpResult {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  agent?: http.Agent;
  /** 连接 / socket 空闲超时（毫秒） */
  timeout?: number;
  signal?: AbortSignal;
}

/**
 * Perform a non-streaming HTTP request and return status + body.
 * Rejects with HttpTimeoutError / HttpAbortError for timeout and cancellation.
 */
export function httpsRequest(urlStr: string, options: HttpRequestOptions = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const timeoutMs = options.timeout ?? 30000;

    const reqOpts: https.RequestOptions = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers: {
        ...options.headers,
        ...(options.body !== undefined
          ? { 'Content-Length': Buffer.byteLength(options.body).toString() }
          : {}),
      },
      agent: options.agent,
      timeout: timeoutMs,
    };

    let settled = false;

    const cleanup = (): void => {
      options.signal?.removeEventListener('abort', onAbort);
    };
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    // 说明：onAbort 在 req 初始化后才可能被调用（见下方 signal 注册位置），
    // 因此闭包内引用后面声明的 const req 是安全的。
    function onAbort(): void {
      const err = abortErrorFrom(options.signal);
      req.destroy(err);
      settle(() => reject(err));
    }

    const req = mod.request(reqOpts, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        data += chunk;
      });
      res.on('end', () => {
        settle(() => resolve({ status: res.statusCode || 0, body: data, headers: res.headers }));
      });
      res.on('error', (err) => {
        settle(() => reject(err));
      });
      res.on('aborted', () => {
        settle(() => reject(new Error('Response aborted before completion')));
      });
    });

    req.on('error', (err) => {
      settle(() => reject(err));
    });
    req.on('timeout', () => {
      const err = new HttpTimeoutError(`Request timed out after ${timeoutMs}ms`);
      req.destroy(err);
      settle(() => reject(err));
    });

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/**
 * Perform a streaming HTTP request and resolve with the raw IncomingMessage.
 *
 * Lifetime notes:
 *  - `timeout` covers connecting / waiting for response headers (socket timeout);
 *  - after headers arrive, callers should use `res.setTimeout(idleMs, cb)` to detect
 *    a stalled stream, and can cancel via `options.signal` (req/res destroyed);
 *  - `signal` remains attached after resolve and is cleaned up when the response closes,
 *    so aborting it at any point tears down the upstream connection.
 */
export function httpsStreamRequest(
  urlStr: string,
  options: HttpRequestOptions = {},
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const timeoutMs = options.timeout ?? 30000;

    const reqOpts: https.RequestOptions = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method: options.method || 'POST',
      headers: {
        ...options.headers,
        ...(options.body !== undefined
          ? { 'Content-Length': Buffer.byteLength(options.body).toString() }
          : {}),
      },
      agent: options.agent,
      timeout: timeoutMs,
    };

    let settled = false;

    const cleanup = (): void => {
      options.signal?.removeEventListener('abort', onAbort);
    };
    // 说明：onAbort 在 req 初始化后才可能被调用（见下方 signal 注册位置），
    // 因此闭包内引用后面声明的 const req 是安全的。
    function onAbort(): void {
      const err = abortErrorFrom(options.signal);
      req.destroy(err);
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }

    const req = mod.request(reqOpts, (res) => {
      if (settled) {
        res.destroy();
        return;
      }

      if (options.signal?.aborted) {
        const err = abortErrorFrom(options.signal);
        settled = true;
        cleanup();
        res.destroy(err);
        req.destroy(err);
        reject(err);
        return;
      }

      settled = true;
      // 响应关闭后解除 abort 监听；在此之前 abort 仍可销毁底层请求/响应。
      res.once('close', cleanup);
      resolve(res);
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
      // 已 resolve 后的错误由响应流的 async iterator 抛出。
    });
    req.on('timeout', () => {
      const err = new HttpTimeoutError(`Stream request timed out after ${timeoutMs}ms`);
      req.destroy(err);
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    if (options.signal) {
      if (options.signal.aborted) {
        const err = abortErrorFrom(options.signal);
        settled = true;
        reject(err);
        req.destroy(err);
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}
