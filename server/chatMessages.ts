/**
 * chatMessages.ts — 请求体里 messages 的校验与归一化（HTTP / WS 共用）。
 *
 * 目标：
 *   - 给前端/调用方明确的 400 类错误（而不是让上游返回难懂的 400）；
 *   - 忽略空内容消息，避免 DeepSeek 以 "content must not be empty" 拒绝；
 *   - 避免重复注入 system prompt：
 *       前端（contextWindow.buildLLMMessages）已经把 system 消息放在 messages[0]，
 *       同时又传了 systemPrompt 字段；旧实现会再 prepend 一条，导致两份 system。
 *       现在：messages 中已有 system 时不再额外 prepend；没有时才用 systemPrompt /
 *       服务端默认 prompt 补一条。
 */

import { LLMError, type LLMMessage } from './llmClient';

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);

/**
 * 校验并归一化 messages。
 * @throws LLMError(code=LLM_BAD_REQUEST) 当结构非法时
 */
export function normalizeLLMMessages(input: unknown, fieldLabel = 'messages'): LLMMessage[] {
  if (input === undefined || input === null) {
    throw new LLMError('LLM_BAD_REQUEST', `${fieldLabel} 不能为空：应为 [{ role, content }] 数组`);
  }
  if (!Array.isArray(input)) {
    throw new LLMError('LLM_BAD_REQUEST', `${fieldLabel} 必须是数组：应为 [{ role, content }]`);
  }

  const normalized: LLMMessage[] = [];
  for (let i = 0; i < input.length; i++) {
    const item = input[i] as { role?: unknown; content?: unknown } | null | undefined;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new LLMError('LLM_BAD_REQUEST', `${fieldLabel}[${i}] 必须是 { role, content } 对象`);
    }
    const role = item.role;
    if (typeof role !== 'string' || !ALLOWED_ROLES.has(role)) {
      throw new LLMError(
        'LLM_BAD_REQUEST',
        `${fieldLabel}[${i}].role 不受支持：${String(role)}（仅支持 user / assistant / system）`,
      );
    }
    if (typeof item.content !== 'string') {
      throw new LLMError('LLM_BAD_REQUEST', `${fieldLabel}[${i}].content 必须是字符串`);
    }
    // 跳过空内容消息（例如历史里占位的空 bot 消息），避免上游 400。
    if (item.content.trim().length === 0) continue;
    normalized.push({ role: role as LLMMessage['role'], content: item.content });
  }

  return normalized;
}

/**
 * 若 clientMessages 中没有 system 消息，且提供了非空 systemPrompt，则在最前面补一条。
 * 若已有 system 消息则原样返回（避免重复 system）。
 */
export function prependSystemPromptIfMissing(
  clientMessages: LLMMessage[],
  systemPrompt?: string,
): LLMMessage[] {
  if (clientMessages.some((m) => m.role === 'system')) return clientMessages;
  const prompt = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';
  if (!prompt) return clientMessages;
  return [{ role: 'system', content: systemPrompt as string }, ...clientMessages];
}
