import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatRequest } from '../agentChatService.types';

/**
 * WS 传输层自测：LLM 可用（正常 done）、服务端 error、连接异常断开、超时、主动取消。
 * 关键保证：每次请求 onDone/onError 恰好回调一次，绝不因 WS 静默失败让 llmProcessing 永久卡住。
 */

type TransportModule = typeof import('../agentChatService.transport');
let transport: TransportModule;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    if (this.closed) throw new Error('socket already closed');
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  emitOpen(): void {
    this.onopen?.();
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitRaw(data: string): void {
    this.onmessage?.({ data });
  }

  emitError(): void {
    this.onerror?.();
  }

  emitClose(): void {
    this.onclose?.();
  }
}

const request: ChatRequest = {
  messages: [{ role: 'user', content: '你好' }],
  patientContext: {
    name: '小明',
    age: 9,
    hasHistory: false,
    hasDueReminder: false,
    riskLevel: null,
    lastAssessmentSummary: null,
  },
  availableTools: [],
  systemPrompt: '你是小柱',
};

function makeCallbacks() {
  return {
    onToken: vi.fn(),
    onDone: vi.fn(),
    onError: vi.fn(),
  };
}

beforeAll(() => {
  vi.stubGlobal('window', { location: { protocol: 'http:', host: 'localhost:5175' } });
});

beforeEach(async () => {
  vi.resetModules();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  transport = await import('../agentChatService.transport');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sendChatMessageStream — 流式对话不卡死/不重复回调', () => {
  it('正常流式：转发 token，done 时 onDone 恰好一次并关闭连接，后续迟到事件被忽略', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('ws://localhost:5175/api/chatbot/ws/chat');

    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0])).toMatchObject({
      messages: request.messages,
      systemPrompt: '你是小柱',
      availableTools: [],
    });

    ws.emitMessage({ type: 'token', content: '你' });
    ws.emitMessage({ type: 'token', content: '好' });
    ws.emitMessage({
      type: 'done',
      result: { type: 'text', content: '你好呀', toolCall: null },
    });

    expect(callbacks.onToken.mock.calls).toEqual([['你'], ['好']]);
    expect(callbacks.onDone).toHaveBeenCalledTimes(1);
    expect(callbacks.onDone.mock.calls[0][0]).toEqual({
      type: 'text',
      content: '你好呀',
      toolCall: null,
    });
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(ws.closed).toBe(true);

    // 关闭后的迟到事件不能再次触发任何回调
    ws.emitClose();
    ws.emitError();
    ws.emitMessage({ type: 'error', content: 'late' });
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onDone).toHaveBeenCalledTimes(1);
  });

  it('服务端 error：onError 恰好一次（内容透传），随后 onclose 不再重复回调', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    ws.emitMessage({ type: 'error', content: 'LLM not configured' });
    ws.emitClose();

    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).toHaveBeenCalledWith('LLM not configured');
    expect(callbacks.onDone).not.toHaveBeenCalled();
    expect(ws.closed).toBe(true);
    // 一次失败还不够触发降级阈值
    expect(transport.shouldFallback()).toBe(false);
  });

  it('连接在未收到 done/error 时被异常关闭：必须回调 onError，避免 llmProcessing 永久卡住', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    ws.emitMessage({ type: 'token', content: '半句' });
    // 服务端崩溃/网络断开：没有 done 也没有 error 帧
    ws.emitClose();

    expect(callbacks.onToken).toHaveBeenCalledWith('半句');
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0][0]).toContain('连接已断开');
    expect(callbacks.onDone).not.toHaveBeenCalled();
    expect(ws.closed).toBe(true);
  });

  it('onerror 与 onclose 同时触发时只回调一次 onError', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    ws.emitError();
    ws.emitClose();

    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onDone).not.toHaveBeenCalled();
  });

  it('连续 3 次失败后 shouldFallback() 为 true；一次成功（done）会重置失败计数', () => {
    for (let i = 0; i < 3; i += 1) {
      const callbacks = makeCallbacks();
      transport.sendChatMessageStream(request, callbacks);
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      ws.emitOpen();
      ws.emitClose();
      expect(callbacks.onError).toHaveBeenCalledTimes(1);
    }
    expect(transport.shouldFallback()).toBe(true);

    // 恢复：一次成功响应
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    ws.emitOpen();
    ws.emitMessage({
      type: 'done',
      result: { type: 'text', content: '恢复了', toolCall: null },
    });
    expect(callbacks.onDone).toHaveBeenCalledTimes(1);
    expect(transport.shouldFallback()).toBe(false);
  });

  it('建立连接超时（10s 内未 open）：onError 一次并关闭，连接未建立不会永远 pending', () => {
    vi.useFakeTimers();
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    vi.advanceTimersByTime(9999);
    expect(callbacks.onError).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0][0]).toContain('连接超时');
    expect(ws.closed).toBe(true);

    // 超时后迟到的 onclose 不再重复回调
    ws.emitClose();
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it('已连接但长时间无任何帧（30s 空闲）：判定为流卡死并回调 onError；收到 token 会重置计时', () => {
    vi.useFakeTimers();
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    vi.advanceTimersByTime(29999);
    ws.emitMessage({ type: 'token', content: 'a' });
    expect(callbacks.onToken).toHaveBeenCalledWith('a');

    // token 重置了空闲计时：再过 29.999s 不应超时
    vi.advanceTimersByTime(29999);
    expect(callbacks.onError).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0][0]).toContain('超时');
    expect(ws.closed).toBe(true);
  });

  it('非法 JSON 帧：按失败处理（onError 一次），不会静默吞掉导致卡死', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    ws.emitRaw('not-json');

    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onDone).not.toHaveBeenCalled();
    expect(ws.closed).toBe(true);
  });

  it('主动 close()：不触发 onError；后续事件不再回调', () => {
    const callbacks = makeCallbacks();
    const handle = transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    handle.close();

    expect(ws.closed).toBe(true);
    ws.emitClose();
    ws.emitError();
    ws.emitMessage({ type: 'token', content: 'late' });
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onToken).not.toHaveBeenCalled();
    expect(transport.shouldFallback()).toBe(false);
  });

  it('done 帧缺少 result.content：视为失败而非写入空回复', () => {
    const callbacks = makeCallbacks();
    transport.sendChatMessageStream(request, callbacks);
    const ws = FakeWebSocket.instances[0];

    ws.emitOpen();
    ws.emitMessage({ type: 'done', result: { type: 'text', toolCall: null } });

    expect(callbacks.onDone).not.toHaveBeenCalled();
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(ws.closed).toBe(true);
  });
});
