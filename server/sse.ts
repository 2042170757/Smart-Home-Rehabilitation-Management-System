/**
 * sse.ts — 健壮的 Server-Sent Events 解析器（零依赖、可单测）。
 *
 * 处理以下现实情况：
 *   - 行结束符 `\n`、`\r\n`，以及 chunk 边界刚好切在 `\r` / `\n` 之间；
 *   - `data:xxx` 与 `data: xxx`（冒号后空格可有可无）；
 *   - 一个事件跨多个 chunk，或一个 chunk 包含多个事件；
 *   - SSE 注释行（`: keep-alive`）与 `event:` / `id:` / `retry:` 字段；
 *   - 多行 `data:` 按规范以 `\n` 拼接，空行触发事件分发；
 *   - 流结束时末尾没有换行 / 没有空行，也会把最后一个事件刷出；
 *   - 防止异常上游无限缓冲（maxBufferLength）。
 *
 * 注意：本模块只负责把字节流拆成 SSE 事件，不解释 JSON / `[DONE]`。
 */

export interface SSEEvent {
  /** 该事件所有 data 行按 `\n` 拼接后的内容（可能为多行 JSON 文本） */
  data: string;
  event?: string;
  id?: string;
  retry?: number;
}

export interface SSEParserOptions {
  /** 单个未完成事件允许累积的最大字符数，超出抛错以免无限占用内存。默认 1 MiB。 */
  maxBufferLength?: number;
}

/**
 * 从缓冲中切出完整行。遇到结尾单独的 `\r` 时先保留（等待下一 chunk 判断是否 `\r\n`），
 * 除非 final=true。返回剩余未消费的片段。
 */
function extractLines(buffer: string, final: boolean): { lines: string[]; rest: string } {
  const lines: string[] = [];
  let start = 0;
  let i = 0;

  while (i < buffer.length) {
    const ch = buffer[i];
    if (ch === '\n') {
      lines.push(buffer.slice(start, i));
      i += 1;
      start = i;
    } else if (ch === '\r') {
      if (i + 1 < buffer.length) {
        lines.push(buffer.slice(start, i));
        i += buffer[i + 1] === '\n' ? 2 : 1;
        start = i;
      } else if (final) {
        lines.push(buffer.slice(start, i));
        i += 1;
        start = i;
      } else {
        // 可能是被 chunk 切开的 \r\n，留到下一个 chunk 再判断
        break;
      }
    } else {
      i += 1;
    }
  }

  return { lines, rest: buffer.slice(start) };
}

/**
 * 将任意文本/字节流解析为 SSE 事件。会消费整个输入流，直到 EOF。
 *
 * @example
 *   for await (const ev of parseSSEEvents(resp)) {
 *     if (ev.data.trim() === '[DONE]') break;
 *     ...
 *   }
 */
export async function* parseSSEEvents(
  source: AsyncIterable<string | Uint8Array>,
  options: SSEParserOptions = {},
): AsyncGenerator<SSEEvent, void, unknown> {
  const maxBufferLength = options.maxBufferLength ?? 1024 * 1024;

  let buffer = '';
  let dataLines: string[] = [];
  let eventName: string | undefined;
  let eventId: string | undefined;
  let retry: number | undefined;

  const resetEvent = (): void => {
    dataLines = [];
    eventName = undefined;
    eventId = undefined;
    retry = undefined;
  };

  function* dispatch(): Generator<SSEEvent, void, unknown> {
    if (dataLines.length === 0) {
      resetEvent();
      return;
    }
    const event: SSEEvent = { data: dataLines.join('\n') };
    if (eventName !== undefined) event.event = eventName;
    if (eventId !== undefined) event.id = eventId;
    if (retry !== undefined) event.retry = retry;
    resetEvent();
    yield event;
  }

  function* processLine(line: string): Generator<SSEEvent, void, unknown> {
    // 空行：事件边界
    if (line === '') {
      yield* dispatch();
      return;
    }
    // 以 ':' 开头的是注释 / 心跳（如 `: keep-alive`），忽略
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    // 规范：冒号后若紧跟一个空格，仅去掉这一个空格
    if (value.startsWith(' ')) value = value.slice(1);

    switch (field) {
      case 'data':
        dataLines.push(value);
        break;
      case 'event':
        eventName = value;
        break;
      case 'id':
        if (!value.includes('\0')) eventId = value;
        break;
      case 'retry': {
        if (/^\d+$/.test(value)) retry = Number(value);
        break;
      }
      default:
        // 未知字段按 SSE 规范忽略
        break;
    }
  }

  for await (const chunk of source) {
    buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    if (buffer.length > maxBufferLength) {
      throw new Error(`SSE event exceeded max buffer length (${maxBufferLength} chars)`);
    }

    const { lines, rest } = extractLines(buffer, false);
    buffer = rest;
    for (const line of lines) {
      yield* processLine(line);
    }
  }

  // EOF：刷出剩余内容（包括末尾没有换行的最后一行）
  if (buffer.length > 0) {
    const { lines, rest } = extractLines(buffer, true);
    for (const line of lines) {
      yield* processLine(line);
    }
    if (rest.length > 0) {
      yield* processLine(rest);
    }
  }

  // 末尾没有空行分隔的最后一个事件也要分发
  yield* dispatch();
}
