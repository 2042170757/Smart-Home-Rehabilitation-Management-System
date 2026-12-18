export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE = '/api';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function safeMessage(payload: unknown, fallback: string): { code: string; message: string; details?: unknown } {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const err = (payload as { error?: { code?: unknown; message?: unknown; details?: unknown } }).error;
    if (err && typeof err.code === 'string' && typeof err.message === 'string') {
      return { code: err.code, message: err.message, details: err.details };
    }
  }
  return { code: 'HTTP_ERROR', message: fallback };
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接服务器，请确认后端服务已启动后重试');
  }

  let payload: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const info = safeMessage(payload, `请求失败（${response.status}），请稍后重试`);
    if (response.status === 401 && !path.startsWith('/auth/login') && path !== '/auth/me' && path !== '/auth/logout' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('jiakang:unauthorized'));
    }
    throw new ApiError(response.status, info.code, info.message, info.details);
  }
  return payload as T;
}

export function errorMessage(err: unknown, fallback = '操作失败，请稍后重试'): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}
