/**
 * 服务端 LLM 调用链单测（不访问外网；全部使用本机 mock HTTP 服务与虚构测试 key）。
 *
 * 运行：npx vitest run server/__tests__/llm.test.ts
 *
 * 覆盖：
 *   - Base URL 归一化（尾部斜杠、已含 /v1、/v1/v1、完整端点等）
 *   - SSE 解析（\r\n、无空格 data:、末尾无换行、多行 data、注释、chunk 切分、[DONE]）
 *   - 非流式/流式真实请求（本机 mock）：成功、缺 key、401、模型不存在自动回退一次、
 *     非模型 400 不回退、200 内嵌错误、非法 JSON、空内容、超时、空闲超时、总超时、取消、断连
 *   - 脱敏（绝不把 key 写进错误信息）
 *   - 请求 message 归一化（角色校验 / 空内容过滤 / 不重复 system prompt）
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  buildChatCompletionsUrl,
  buildTokenBudgets,
  chatCompletion,
  isConfigured,
  isModelNotFoundError,
  LLMError,
  redactSecrets,
  resetLearnedFallback,
  streamChatCompletion,
  toLLMError,
  type LLMMessage,
} from '../llmClient';
import { parseSSEEvents, type SSEEvent } from '../sse';
import { shouldBypassProxy } from '../llmTransport';
import { normalizeLLMMessages, prependSystemPromptIfMissing } from '../chatMessages';

// ── Mock upstream server ──

type MockHandler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

interface RecordedRequest {
  url: string;
  method: string;
  auth: string;
  model?: string;
  stream?: boolean;
  messages?: LLMMessage[];
}

const ENV_KEYS = [
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL',
  'DEEPSEEK_MODEL',
  'DEEPSEEK_FALLBACK_MODEL',
  'DEEPSEEK_TIMEOUT_MS',
  'DEEPSEEK_STREAM_IDLE_TIMEOUT_MS',
  'DEEPSEEK_STREAM_TIMEOUT_MS',
  'DEEPSEEK_MAX_TOKENS_CAP',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
];

const DUMMY_KEY = 'test-key-not-real-0000';

let mockServer: http.Server;
let mockPort = 0;
let currentHandler: MockHandler = (_req, res) => {
  res.writeHead(500);
  res.end('no handler');
};
const recorded: RecordedRequest[] = [];
const cleanups: Array<() => void> = [];
let savedEnv: Record<string, string | undefined> = {};

function setMockConfig(overrides: Record<string, string> = {}): void {
  process.env.DEEPSEEK_API_KEY = DUMMY_KEY;
  process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${mockPort}`;
  process.env.DEEPSEEK_MODEL = 'deepseek-chat';
  delete process.env.DEEPSEEK_FALLBACK_MODEL;
  delete process.env.DEEPSEEK_TIMEOUT_MS;
  delete process.env.DEEPSEEK_STREAM_IDLE_TIMEOUT_MS;
  delete process.env.DEEPSEEK_STREAM_TIMEOUT_MS;
  delete process.env.DEEPSEEK_MAX_TOKENS_CAP;
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']) {
    delete process.env[key];
  }
  Object.assign(process.env, overrides);
}

function jsonHandler(status: number, payload: unknown, delayMs = 0): MockHandler {
  return (_req, res) => {
    const send = (): void => {
      if (res.destroyed || res.writableEnded) return;
      const body = JSON.stringify(payload);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body);
    };
    if (delayMs > 0) {
      const timer = setTimeout(send, delayMs);
      cleanups.push(() => clearTimeout(timer));
    } else {
      send();
    }
  };
}

function sseHandler(chunks: string[], opts: { status?: number } = {}): MockHandler {
  return (_req, res) => {
    res.writeHead(opts.status ?? 200, { 'Content-Type': 'text/event-stream' });
    for (const chunk of chunks) res.write(chunk);
    res.end();
  };
}

function sseChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;
}

async function collectStream(gen: AsyncGenerator<string>): Promise<string[]> {
  const tokens: string[] = [];
  for await (const token of gen) tokens.push(token);
  return tokens;
}

async function expectLLMError(promise: Promise<unknown>): Promise<LLMError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(LLMError);
    return err as LLMError;
  }
  throw new Error('Expected the promise to reject with LLMError, but it resolved');
}

async function expectStreamError(gen: AsyncGenerator<string>): Promise<LLMError> {
  try {
    // drain the generator without keeping an unused loop variable
    let step = await gen.next();
    while (!step.done) step = await gen.next();
  } catch (err) {
    expect(err).toBeInstanceOf(LLMError);
    return err as LLMError;
  }
  throw new Error('Expected the stream to reject with LLMError, but it completed');
}

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let parsed: { model?: string; stream?: boolean; messages?: LLMMessage[] } = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        // ignore non-JSON request bodies in mock
      }
      recorded.push({
        url: req.url || '',
        method: req.method || '',
        auth: String(req.headers.authorization || ''),
        model: parsed.model,
        stream: parsed.stream,
        messages: parsed.messages,
      });
      currentHandler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  mockPort = (mockServer.address() as AddressInfo).port;
});

afterAll(async () => {
  mockServer.closeAllConnections?.();
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
});

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  resetLearnedFallback();
  recorded.length = 0;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetLearnedFallback();
  for (const cleanup of cleanups.splice(0)) cleanup();
  // 注意：不要在这里 closeAllConnections —— Node 全局 agent 会复用 keep-alive socket，
  // 提前杀掉会在下一个用例里触发 ECONNRESET。空闲连接由 afterAll 的 close 清理。
  vi.restoreAllMocks();
});

function defaultMock(): MockHandler {
  return jsonHandler(200, {
    choices: [{ message: { content: '小柱在线' }, finish_reason: 'stop' }],
  });
}

// ── URL construction ──

describe('buildChatCompletionsUrl', () => {
  const cases: Array<[string | undefined, string]> = [
    [undefined, 'https://api.deepseek.com/v1/chat/completions'],
    ['', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com///', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/chat/completions/', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/v1/', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/beta', 'https://api.deepseek.com/beta/chat/completions'],
    ['https://api.deepseek.com/beta/', 'https://api.deepseek.com/beta/chat/completions'],
    ['https://gateway.example.com/openai/v1/', 'https://gateway.example.com/openai/v1/chat/completions'],
    ['  "https://api.deepseek.com/v1/"  ', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://api.deepseek.com/v1/?foo=bar#x', 'https://api.deepseek.com/v1/chat/completions'],
  ];

  it.each(cases)('normalizes %j', (input, expected) => {
    expect(buildChatCompletionsUrl(input)).toBe(expected);
  });

  it('rejects malformed or non-http(s) base URLs with LLM_INVALID_CONFIG', () => {
    for (const bad of ['not a url', 'ftp://example.com/v1', 'api.deepseek.com']) {
      try {
        buildChatCompletionsUrl(bad);
        throw new Error(`expected buildChatCompletionsUrl(${bad}) to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(LLMError);
        expect((err as LLMError).code).toBe('LLM_INVALID_CONFIG');
      }
    }
  });
});

// ── max_tokens expansion ladder ──

describe('buildTokenBudgets', () => {
  it('builds an ascending expansion ladder capped by cap (default 8192)', () => {
    expect(buildTokenBudgets(undefined, 8192)).toEqual([1024, 4096, 8192]);
    expect(buildTokenBudgets(200, 8192)).toEqual([200, 2048, 8192]);
    expect(buildTokenBudgets(512, 8192)).toEqual([512, 2048, 8192]);
    expect(buildTokenBudgets(1024, 8192)).toEqual([1024, 4096, 8192]);
    expect(buildTokenBudgets(2048, 8192)).toEqual([2048, 8192]);
    expect(buildTokenBudgets(8192, 8192)).toEqual([8192]);
    expect(buildTokenBudgets(16384, 8192)).toEqual([16384]);
    expect(buildTokenBudgets(512, 4096)).toEqual([512, 2048, 4096]);
    expect(buildTokenBudgets(512, 1024)).toEqual([512, 1024]);
    expect(buildTokenBudgets(0, 8192)).toEqual([1024, 4096, 8192]);
  });
});

// ── SSE parser ──

describe('parseSSEEvents', () => {
  async function* chunksOf(parts: Array<string | Uint8Array>): AsyncGenerator<string | Uint8Array> {
    for (const part of parts) yield part;
  }
  async function collectSSE(parts: Array<string | Uint8Array>): Promise<SSEEvent[]> {
    const events: SSEEvent[] = [];
    for await (const event of parseSSEEvents(chunksOf(parts))) events.push(event);
    return events;
  }

  it('parses standard LF events and [DONE]', async () => {
    const events = await collectSSE([
      'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    expect(events.map((e) => e.data)).toEqual([
      '{"choices":[{"delta":{"content":"你"}}]}',
      '[DONE]',
    ]);
  });

  it('handles CRLF split across chunks, no-space data:, comments and trailing fields', async () => {
    const events = await collectSSE([
      ': keep-alive\r\n\r\n',
      // 故意把 A 事件的 CRLF 与空行切开，分别落在两个 chunk 里
      'data:{"choices":[{"delta":{"content":"A"}}]}\r',
      '\n\r\n',
      'data: {"choices":[{"delta":{"content":"B"}}]}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
    ]);
    expect(events.map((e) => e.data)).toEqual([
      '{"choices":[{"delta":{"content":"A"}}]}',
      '{"choices":[{"delta":{"content":"B"}}]}',
      '[DONE]',
    ]);
  });

  it('handles CR-only line endings', async () => {
    const events = await collectSSE(['data: one\r\rdata: two\r\r']);
    expect(events.map((e) => e.data)).toEqual(['one', 'two']);
  });

  it('flushes the last event when the stream ends without a trailing newline or blank line', async () => {
    const events = await collectSSE(['data: first\n\ndata: last-without-newline']);
    expect(events.map((e) => e.data)).toEqual(['first', 'last-without-newline']);
  });

  it('joins multi-line data fields with newline and keeps event/id/retry metadata', async () => {
    const events = await collectSSE([
      'event: message\nid: 42\nretry: 1500\ndata: {"a":\ndata: 1}\n\n',
    ]);
    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('{"a":\n1}');
    expect(JSON.parse(events[0].data)).toEqual({ a: 1 });
    expect(events[0].event).toBe('message');
    expect(events[0].id).toBe('42');
    expect(events[0].retry).toBe(1500);
  });

  it('handles fields/chunks split at arbitrary positions', async () => {
    const parts = ['da', 'ta: hel', 'lo\n', '\n', 'data', ': [DO', 'NE]\n\n'];
    const events = await collectSSE(parts);
    expect(events.map((e) => e.data)).toEqual(['hello', '[DONE]']);
  });

  it('handles a lone trailing CR at EOF', async () => {
    const events = await collectSSE(['data: z\r']);
    expect(events.map((e) => e.data)).toEqual(['z']);
  });

  it('emits nothing for empty/comment-only streams', async () => {
    expect(await collectSSE(['', ': ping\n\n: ping\n\n'])).toEqual([]);
  });

  it('throws when a single event exceeds maxBufferLength', async () => {
    const gen = parseSSEEvents(chunksOf(['data: ' + 'x'.repeat(200)]), { maxBufferLength: 50 });
    await expect(gen.next()).rejects.toThrow(/max buffer length/i);
  });
});

// ── Non-streaming chatCompletion ──

describe('chatCompletion (mock upstream)', () => {
  const messages: LLMMessage[] = [{ role: 'user', content: '你好，请回复：小柱在线' }];

  it('returns real content and sends the expected request (base URL without /v1)', async () => {
    setMockConfig();
    currentHandler = defaultMock();

    const result = await chatCompletion(messages);

    expect(result).toEqual({ content: '小柱在线', finishReason: 'stop', model: 'deepseek-chat' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      url: '/v1/chat/completions',
      method: 'POST',
      auth: `Bearer ${DUMMY_KEY}`,
      model: 'deepseek-chat',
      stream: false,
      messages,
    });
  });

  it.each([
    ['with trailing slash', '/'],
    ['with /v1', '/v1'],
    ['with /v1/', '/v1/'],
    ['with full endpoint', '/v1/chat/completions'],
    ['with duplicate /v1', '/v1/v1/'],
  ])('hits /v1/chat/completions exactly once when base URL has %s', async (_label, suffix) => {
    setMockConfig({ DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}${suffix}` });
    currentHandler = defaultMock();

    const result = await chatCompletion(messages);

    expect(result.content).toBe('小柱在线');
    expect(recorded).toHaveLength(1);
    expect(recorded[0].url).toBe('/v1/chat/completions');
  });

  it('reports not configured without any network call when API key is missing', async () => {
    setMockConfig({ DEEPSEEK_API_KEY: '' });
    currentHandler = defaultMock();

    expect(isConfigured()).toBe(false);
    const err = await expectLLMError(chatCompletion(messages));

    expect(err.code).toBe('LLM_NOT_CONFIGURED');
    expect(err.httpStatus).toBe(503);
    expect(err.message).toContain('DEEPSEEK_API_KEY');
    expect(recorded).toHaveLength(0);
  });

  it('treats a whitespace-only API key as missing', async () => {
    setMockConfig({ DEEPSEEK_API_KEY: '   ' });
    expect(isConfigured()).toBe(false);
  });

  it('surfaces upstream 401 with status/detail and never leaks the key', async () => {
    setMockConfig();
    currentHandler = jsonHandler(401, {
      error: { message: 'Authentication Fails (governor)', type: 'authentication_error' },
    });

    const err = await expectLLMError(chatCompletion(messages));

    expect(err.code).toBe('LLM_UPSTREAM_ERROR');
    expect(err.upstreamStatus).toBe(401);
    expect(err.httpStatus).toBe(502);
    expect(err.message).toContain('HTTP 401');
    expect(err.message).toContain('Authentication Fails');
    expect(err.message).toContain('认证失败');
    expect(err.message).not.toContain(DUMMY_KEY);
    expect(err.detail).not.toContain(DUMMY_KEY);
    expect(isModelNotFoundError(err)).toBe(false);
    expect(recorded).toHaveLength(1);
  });

  it('falls back once to deepseek-chat when the configured model does not exist, then remembers it', async () => {
    setMockConfig({ DEEPSEEK_MODEL: 'deepseek-v4-flash' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { model: string };
      if (parsed.model === 'deepseek-v4-flash') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model Not Exist', type: 'invalid_request_error' } }));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '回退成功' }, finish_reason: 'stop' }] }));
      }
    };

    const first = await chatCompletion(messages);
    expect(first).toMatchObject({ content: '回退成功', model: 'deepseek-chat' });
    expect(recorded.map((r) => r.model)).toEqual(['deepseek-v4-flash', 'deepseek-chat']);
    expect(warn.mock.calls.some((args) => String(args[0]).includes('回退'))).toBe(true);

    // 第二次请求：直接使用已记住的 fallback，不再先打一次 400
    recorded.length = 0;
    const second = await chatCompletion(messages);
    expect(second.model).toBe('deepseek-chat');
    expect(recorded.map((r) => r.model)).toEqual(['deepseek-chat']);
  });

  it('does not fall back for a 400 that is not about the model', async () => {
    setMockConfig({ DEEPSEEK_MODEL: 'deepseek-v4-flash' });
    currentHandler = jsonHandler(400, {
      error: { message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]' },
    });

    const err = await expectLLMError(chatCompletion(messages));
    expect(err.code).toBe('LLM_UPSTREAM_ERROR');
    expect(err.upstreamStatus).toBe(400);
    expect(isModelNotFoundError(err)).toBe(false);
    expect(recorded.map((r) => r.model)).toEqual(['deepseek-v4-flash']);
  });

  it('does not fall back on 401 authentication errors', async () => {
    setMockConfig({ DEEPSEEK_MODEL: 'deepseek-v4-flash' });
    currentHandler = jsonHandler(401, { error: { message: 'Authentication Fails' } });

    const err = await expectLLMError(chatCompletion(messages));
    expect(err.upstreamStatus).toBe(401);
    expect(recorded.map((r) => r.model)).toEqual(['deepseek-v4-flash']);
  });

  it('handles an error payload embedded in a HTTP 200 response', async () => {
    setMockConfig();
    currentHandler = jsonHandler(200, {
      error: { message: 'upstream returned error inside 200', type: 'server_error' },
    });

    const err = await expectLLMError(chatCompletion(messages));
    expect(err.code).toBe('LLM_UPSTREAM_ERROR');
    expect(err.message).toContain('upstream returned error inside 200');
  });

  it('rejects non-JSON and empty-content 200 responses as LLM_INVALID_RESPONSE', async () => {
    setMockConfig();
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not-json');
    };
    const badJson = await expectLLMError(chatCompletion(messages));
    expect(badJson.code).toBe('LLM_INVALID_RESPONSE');
    expect(badJson.httpStatus).toBe(502);

    currentHandler = jsonHandler(200, { choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] });
    const empty = await expectLLMError(chatCompletion(messages));
    expect(empty.code).toBe('LLM_INVALID_RESPONSE');
  });

  it('times out instead of hanging forever when upstream never responds', async () => {
    setMockConfig({ DEEPSEEK_TIMEOUT_MS: '200' });
    currentHandler = () => {
      // 故意不响应；请求超时后由客户端销毁 socket
    };

    const startedAt = Date.now();
    const err = await expectLLMError(chatCompletion(messages));
    const elapsed = Date.now() - startedAt;

    expect(err.code).toBe('LLM_TIMEOUT');
    expect(err.httpStatus).toBe(504);
    expect(elapsed).toBeLessThan(3000);
    expect(elapsed).toBeGreaterThanOrEqual(150);
  });

  it('classifies client aborts as LLM_ABORTED', async () => {
    setMockConfig();
    currentHandler = () => {
      // never responds
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 80);
    cleanups.push(() => clearTimeout(timer));

    const err = await expectLLMError(chatCompletion(messages, { signal: controller.signal }));
    expect(err.code).toBe('LLM_ABORTED');
    expect(err.httpStatus).toBe(499);
  });

  it('classifies connection refused as LLM_NETWORK_ERROR', async () => {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    setMockConfig({ DEEPSEEK_BASE_URL: `http://127.0.0.1:${closedPort}`, DEEPSEEK_TIMEOUT_MS: '2000' });

    const err = await expectLLMError(chatCompletion(messages));
    expect(err.code).toBe('LLM_NETWORK_ERROR');
    expect(err.httpStatus).toBe(502);
    expect(err.message).toContain('无法连接 LLM 服务');
  });

  it('reports invalid DEEPSEEK_BASE_URL as LLM_INVALID_CONFIG', async () => {
    setMockConfig({ DEEPSEEK_BASE_URL: 'not a valid url' });
    const err = await expectLLMError(chatCompletion(messages));
    expect(err.code).toBe('LLM_INVALID_CONFIG');
    expect(err.httpStatus).toBe(500);
    expect(recorded).toHaveLength(0);
  });

  it('auto-expands max_tokens once when content is empty because reasoning consumed the budget', async () => {
    setMockConfig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (seenMaxTokens.length === 1) {
        // 第一次：推理把 512 token 全部耗尽，正文为空（真实 E2E 的 502 场景）
        res.end(
          JSON.stringify({
            choices: [
              {
                message: { content: '', reasoning_content: '让我先想一想孩子的坐姿问题……' },
                finish_reason: 'length',
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: { content: '小柱在线', reasoning_content: '内部推理，不应作为答案' },
                finish_reason: 'stop',
              },
            ],
          }),
        );
      }
    };

    const result = await chatCompletion(messages, { maxTokens: 512 });

    expect(result).toEqual({ content: '小柱在线', finishReason: 'stop', model: 'deepseek-chat' });
    // 512 → 2048（max(2048, 512*4)）；绝不把 reasoning_content 当答案
    expect(seenMaxTokens).toEqual([512, 2048]);
    expect(result.content).not.toContain('推理');
    expect(
      warn.mock.calls.some(
        (args) =>
          String(args[0]).includes('自动扩容重试') &&
          String(args[0]).includes('reasoning_content') &&
          String(args[0]).includes('512') &&
          String(args[0]).includes('2048'),
      ),
    ).toBe(true);
    expect(warn.mock.calls.some((args) => String(args[0]).includes('自动扩容成功'))).toBe(true);
    expect(recorded.map((r) => r.stream)).toEqual([false, false]);
  });

  it('auto-expands twice when needed: 512 → 2048 → 8192', async () => {
    setMockConfig();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (seenMaxTokens.length < 3) {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '', reasoning_content: 'x'.repeat(1000) }, finish_reason: 'length' }],
          }),
        );
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '第三次成功' }, finish_reason: 'stop' }] }));
      }
    };

    const result = await chatCompletion(messages, { maxTokens: 512 });

    expect(result.content).toBe('第三次成功');
    expect(seenMaxTokens).toEqual([512, 2048, 8192]);
  });

  it('respects DEEPSEEK_MAX_TOKENS_CAP when expanding', async () => {
    setMockConfig({ DEEPSEEK_MAX_TOKENS_CAP: '4096' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '', reasoning_content: 'think' }, finish_reason: 'length' }],
        }),
      );
    };

    const err = await expectLLMError(chatCompletion(messages, { maxTokens: 2048 }));
    expect(err.code).toBe('LLM_INVALID_RESPONSE');
    expect(seenMaxTokens).toEqual([2048, 4096]);
  });

  it('keeps non-empty validation: still fails after all budgets are exhausted, never returns reasoning_content', async () => {
    setMockConfig();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '   ', reasoning_content: '只有推理没有正文' }, finish_reason: 'length' }],
        }),
      );
    };

    const err = await expectLLMError(chatCompletion(messages, { maxTokens: 512 }));
    expect(err.code).toBe('LLM_INVALID_RESPONSE');
    expect(err.httpStatus).toBe(502);
    expect(err.finishReason).toBe('length');
    expect(err.reasoningOnly).toBe(true);
    expect(err.message).toContain('仅返回了 reasoning_content');
    expect(err.message).toContain('max_tokens=512 / 2048 / 8192');
    expect(seenMaxTokens).toEqual([512, 2048, 8192]);
  });

  it('does not retry when empty content has a non-length finish_reason', async () => {
    setMockConfig();
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '', reasoning_content: 'x' }, finish_reason: 'stop' }],
        }),
      );
    };

    const err = await expectLLMError(chatCompletion(messages, { maxTokens: 512 }));
    expect(err.code).toBe('LLM_INVALID_RESPONSE');
    expect(err.finishReason).toBe('stop');
    expect(seenMaxTokens).toEqual([512]);
  });

  it('returns a non-empty truncated answer (finish_reason=length) as-is without retrying', async () => {
    setMockConfig();
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '部分答案' }, finish_reason: 'length' }] }));
    };

    const result = await chatCompletion(messages, { maxTokens: 512 });
    expect(result).toEqual({ content: '部分答案', finishReason: 'length', model: 'deepseek-chat' });
    expect(seenMaxTokens).toEqual([512]);
  });
});

// ── Streaming chatCompletion ──

describe('streamChatCompletion (mock upstream)', () => {
  const messages: LLMMessage[] = [{ role: 'user', content: '你好，请回复：小柱在线' }];

  it('yields tokens from SSE with CRLF / no-space data: / split chunks and stops at [DONE]', async () => {
    setMockConfig();
    currentHandler = sseHandler([
      ': keep-alive\r\n\r\n',
      'data:{"choices":[{"delta":{"content":"小柱"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"在线"},"finish_reason":null}]}\n\n',
      'data: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"DONE之后不应出现"}}]}\n\n',
    ]);

    const tokens = await collectStream(streamChatCompletion(messages));

    expect(tokens).toEqual(['小柱', '在线']);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      url: '/v1/chat/completions',
      auth: `Bearer ${DUMMY_KEY}`,
      model: 'deepseek-chat',
      stream: true,
    });
  });

  it('does not treat a delayed chunked terminator after [DONE] as a dropped connection', async () => {
    setMockConfig();
    // 真实 DeepSeek 流中，[DONE] 与最后的 chunked 终止块可能不在同一个 TCP 包里：
    // 在 [DONE] 处 break 时 resp.complete 仍为 false，不应误报"连接中断"。
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseChunk({ content: '你好' }));
      res.write('data: [DONE]\n\n');
      const timer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) res.end();
      }, 150);
      cleanups.push(() => clearTimeout(timer));
    };

    expect(await collectStream(streamChatCompletion(messages))).toEqual(['你好']);
  });

  it('accepts a final event without trailing newline and without [DONE] when finish_reason is present', async () => {
    setMockConfig();
    currentHandler = sseHandler([
      'data: {"choices":[{"delta":{"content":"A"}}]}\n\n',
      'data:{"choices":[{"delta":{"content":"B"},"finish_reason":"stop"}]}',
    ]);

    expect(await collectStream(streamChatCompletion(messages))).toEqual(['A', 'B']);
  });

  it('skips unparseable SSE events but still yields valid tokens', async () => {
    setMockConfig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    currentHandler = sseHandler([
      'data: {broken-json}\n\n',
      sseChunk({ content: 'OK' }),
      'data: [DONE]\n\n',
    ]);

    expect(await collectStream(streamChatCompletion(messages))).toEqual(['OK']);
    expect(warn.mock.calls.some((args) => String(args[0]).includes('Skip unparseable'))).toBe(true);
  });

  it('falls back to deepseek-chat when the configured stream model returns 400 Model Not Exist', async () => {
    setMockConfig({ DEEPSEEK_MODEL: 'deepseek-v4-flash' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { model: string };
      if (parsed.model === 'deepseek-v4-flash') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model Not Exist', type: 'invalid_request_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseChunk({ content: '回退' }));
      res.write(sseChunk({ content: '成功' }, 'stop'));
      res.end('data: [DONE]\n\n');
    };

    const tokens = await collectStream(streamChatCompletion(messages));

    expect(tokens).toEqual(['回退', '成功']);
    expect(recorded.map((r) => r.model)).toEqual(['deepseek-v4-flash', 'deepseek-chat']);
    expect(recorded.every((r) => r.stream === true)).toBe(true);
    expect(warn.mock.calls.some((args) => String(args[0]).includes('流式请求') && String(args[0]).includes('回退'))).toBe(true);
  });

  it('auto-expands max_tokens when the stream only returns reasoning_content with finish_reason=length', async () => {
    setMockConfig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (seenMaxTokens.length === 1) {
        // 第一次：只流出了 reasoning_content，预算耗尽（finish_reason=length），正文为空
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先分析一下孩子的坐姿……' }, finish_reason: null }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '' }, finish_reason: 'length' }] })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
      } else {
        res.write(sseChunk({ content: '小柱' }));
        res.write(sseChunk({ content: '在线' }, 'stop'));
        res.end('data: [DONE]\n\n');
      }
    };

    const tokens = await collectStream(streamChatCompletion(messages, { maxTokens: 512 }));

    expect(tokens).toEqual(['小柱', '在线']);
    expect(seenMaxTokens).toEqual([512, 2048]);
    expect(
      warn.mock.calls.some(
        (args) =>
          String(args[0]).includes('流式请求') &&
          String(args[0]).includes('自动扩容重试') &&
          String(args[0]).includes('reasoning_content'),
      ),
    ).toBe(true);
    // reasoning_content 绝不会被当作正文 token 输出
    expect(tokens.join('')).not.toContain('先分析');
  });

  it('fails clearly after stream budget expansion is exhausted (never yields reasoning_content)', async () => {
    setMockConfig();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seenMaxTokens: number[] = [];
    currentHandler = (_req, res, body) => {
      const parsed = JSON.parse(body) as { max_tokens: number };
      seenMaxTokens.push(parsed.max_tokens);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '只有推理' }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '' }, finish_reason: 'length' }] })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    };

    const err = await expectStreamError(streamChatCompletion(messages, { maxTokens: 512 }));
    expect(err.code).toBe('LLM_INVALID_RESPONSE');
    expect(err.finishReason).toBe('length');
    expect(err.reasoningOnly).toBe(true);
    expect(err.message).toContain('仅返回了 reasoning_content');
    expect(err.message).toContain('max_tokens=512 / 2048 / 8192');
    expect(seenMaxTokens).toEqual([512, 2048, 8192]);
  });

  it('surfaces upstream 401 with status/detail (not a generic stream failure)', async () => {
    setMockConfig();
    currentHandler = jsonHandler(401, { error: { message: 'Authentication Fails (governor)' } });

    const err = await expectStreamError(streamChatCompletion(messages));
    expect(err.code).toBe('LLM_UPSTREAM_ERROR');
    expect(err.upstreamStatus).toBe(401);
    expect(err.message).toContain('HTTP 401');
    expect(err.message).toContain('Authentication Fails');
    expect(err.message).not.toContain(DUMMY_KEY);
  });

  it('fails clearly when upstream returns 200 with only [DONE] (no content)', async () => {
    setMockConfig();
    currentHandler = sseHandler(['data: [DONE]\n\n']);

    const err = await expectStreamError(streamChatCompletion(messages));
    expect(err.code).toBe('LLM_INVALID_RESPONSE');
    expect(err.message).toContain('没有返回任何文本内容');
  });

  it('times out when the stream stalls after partial content (idle timeout)', async () => {
    setMockConfig({ DEEPSEEK_STREAM_IDLE_TIMEOUT_MS: '220', DEEPSEEK_STREAM_TIMEOUT_MS: '5000' });
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseChunk({ content: 'partial' }));
      // 之后故意不发送任何数据也不结束
    };

    const startedAt = Date.now();
    const err = await expectStreamError(streamChatCompletion(messages));
    const elapsed = Date.now() - startedAt;

    expect(err.code).toBe('LLM_TIMEOUT');
    expect(err.httpStatus).toBe(504);
    expect(err.message).toContain('没有新数据');
    expect(elapsed).toBeLessThan(3000);
  });

  it('times out when a trickling stream exceeds the overall deadline', async () => {
    setMockConfig({ DEEPSEEK_STREAM_IDLE_TIMEOUT_MS: '1000', DEEPSEEK_STREAM_TIMEOUT_MS: '260' });
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        res.write(sseChunk({ content: 'x' }));
      }, 50);
      cleanups.push(() => clearInterval(timer));
      res.on('close', () => clearInterval(timer));
    };

    const startedAt = Date.now();
    const err = await expectStreamError(streamChatCompletion(messages));
    const elapsed = Date.now() - startedAt;

    expect(err.code).toBe('LLM_TIMEOUT');
    expect(err.message).toContain('超过');
    expect(elapsed).toBeLessThan(2000);
  });

  it('reports a mid-stream connection drop as a network error (or invalid response), never hangs', async () => {
    setMockConfig();
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseChunk({ content: 'half' }));
      setTimeout(() => res.destroy(), 30);
    };

    const err = await expectStreamError(streamChatCompletion(messages));
    expect(['LLM_NETWORK_ERROR', 'LLM_INVALID_RESPONSE']).toContain(err.code);
  });

  it('reports not configured without any network call when API key is missing', async () => {
    setMockConfig({ DEEPSEEK_API_KEY: '' });
    currentHandler = defaultMock();

    const err = await expectStreamError(streamChatCompletion(messages));
    expect(err.code).toBe('LLM_NOT_CONFIGURED');
    expect(err.httpStatus).toBe(503);
    expect(recorded).toHaveLength(0);
  });

  it('classifies external aborts as LLM_ABORTED and stops the upstream request', async () => {
    setMockConfig({ DEEPSEEK_STREAM_IDLE_TIMEOUT_MS: '5000', DEEPSEEK_STREAM_TIMEOUT_MS: '5000' });
    currentHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseChunk({ content: 'tick' }));
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150);
    cleanups.push(() => clearTimeout(timer));

    const err = await expectStreamError(streamChatCompletion(messages, { signal: controller.signal }));
    expect(err.code).toBe('LLM_ABORTED');
    expect(err.message).toContain('取消');
  });
});

// ── Error/message helpers ──

describe('error helpers', () => {
  it('isModelNotFoundError only matches model-related 400/404/422 upstream errors', () => {
    const mk = (status: number, detail: string): LLMError =>
      new LLMError('LLM_UPSTREAM_ERROR', `HTTP ${status}: ${detail}`, { upstreamStatus: status, detail });

    expect(isModelNotFoundError(mk(400, 'Model Not Exist'))).toBe(true);
    expect(isModelNotFoundError(mk(404, 'model not found'))).toBe(true);
    // DeepSeek 实际返回的"模型名不支持"文案（2026-12 实测）
    expect(
      isModelNotFoundError(
        mk(
          400,
          'The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed deepseek-model-does-not-exist-xyz. (request_id: test)',
        ),
      ),
    ).toBe(true);
    expect(isModelNotFoundError(mk(404, 'Not Found'))).toBe(false);
    expect(isModelNotFoundError(mk(400, 'Invalid max_tokens value'))).toBe(false);
    expect(isModelNotFoundError(mk(400, "This model's maximum context length is 65536 tokens"))).toBe(false);
    expect(isModelNotFoundError(mk(401, 'Authentication Fails'))).toBe(false);
    expect(isModelNotFoundError(mk(429, 'Model rate limit exceeded'))).toBe(false);
    expect(isModelNotFoundError(new LLMError('LLM_NOT_CONFIGURED', 'x'))).toBe(false);
    expect(isModelNotFoundError(new Error('Model Not Exist'))).toBe(false);
  });

  it('redacts API keys, Bearer tokens and sk- prefixed secrets from diagnostics', () => {
    const secret = 'real-looking-secret-123456';
    const text = `Authorization: Bearer ${secret}; key=${secret}; other sk-abcdefgh12345678`;
    const redacted = redactSecrets(text, secret);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain('sk-abcdefgh12345678');
    expect(redacted).toContain('***');
  });

  it('toLLMError maps JSON syntax errors to LLM_BAD_REQUEST (400)', () => {
    const err = toLLMError(new SyntaxError('Unexpected token'));
    expect(err.code).toBe('LLM_BAD_REQUEST');
    expect(err.httpStatus).toBe(400);
  });

  it('maps TLS/certificate errors to LLM_TLS_ERROR with safe hints and no verification bypass', () => {
    const tls = Object.assign(new Error('unable to verify the first certificate'), {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    const err = toLLMError(tls);
    expect(err.code).toBe('LLM_TLS_ERROR');
    expect(err.httpStatus).toBe(502);
    expect(err.message).toContain('TLS');
    expect(err.message).toContain('NODE_EXTRA_CA_CERTS');
    expect(err.message).toContain('--use-system-ca');
    expect(err.message).toContain('证书校验保持开启');
  });

  it('shouldBypassProxy skips loopback, honors NO_PROXY entries and wildcard', () => {
    expect(shouldBypassProxy(new URL('http://127.0.0.1:8000/x'))).toBe(true);
    expect(shouldBypassProxy(new URL('http://localhost:8000/x'))).toBe(true);
    expect(shouldBypassProxy(new URL('https://api.deepseek.com/v1'))).toBe(false);
    process.env.NO_PROXY = 'api.example.com,.internal.test,10.0.0.0:443';
    expect(shouldBypassProxy(new URL('https://api.example.com/v1'))).toBe(true);
    expect(shouldBypassProxy(new URL('https://svc.internal.test/x'))).toBe(true);
    expect(shouldBypassProxy(new URL('https://api.deepseek.com/v1'))).toBe(false);
    process.env.NO_PROXY = '*';
    expect(shouldBypassProxy(new URL('https://api.deepseek.com/v1'))).toBe(true);
    delete process.env.NO_PROXY;
  });
});

// ── Request message normalization ──

describe('chatMessages helpers', () => {
  it('validates roles/content and skips empty messages', () => {
    expect(
      normalizeLLMMessages([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '   ' },
        { role: 'assistant', content: 'hello' },
      ]),
    ).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);

    for (const bad of [undefined, null, 'hi', {}, [null], [{ role: 'tool', content: 'x' }], [{ role: 'user', content: 1 }]]) {
      try {
        normalizeLLMMessages(bad);
        throw new Error(`expected normalizeLLMMessages(${JSON.stringify(bad)}) to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(LLMError);
        expect((err as LLMError).code).toBe('LLM_BAD_REQUEST');
      }
    }
  });

  it('does not duplicate the system prompt when messages already include one', () => {
    const withSystem = prependSystemPromptIfMissing(
      [
        { role: 'system', content: 'client system' },
        { role: 'user', content: 'hi' },
      ],
      'fallback system',
    );
    expect(withSystem.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(withSystem[0].content).toBe('client system');

    const withoutSystem = prependSystemPromptIfMissing([{ role: 'user', content: 'hi' }], 'fallback system');
    expect(withoutSystem[0]).toEqual({ role: 'system', content: 'fallback system' });
    expect(withoutSystem).toHaveLength(2);

    // 没提供 system prompt 时不添加空的 system
    expect(prependSystemPromptIfMissing([{ role: 'user', content: 'hi' }], '  ')).toEqual([
      { role: 'user', content: 'hi' },
    ]);
  });
});
