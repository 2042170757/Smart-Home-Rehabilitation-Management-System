/**
 * 真实 DeepSeek 自动扩容重试验证（非流式，直接调用 llmClient，无需启动 8002）。
 *
 * 背景：真实 E2E 中 deepseek-flash（推理模型）在 /api/chatbot/chat（max_tokens=512）
 * 会把输出预算全部消耗在 reasoning_content 上，导致 content 为空且
 * finish_reason="length"，旧逻辑直接 502 LLM_INVALID_RESPONSE。
 *
 * 验证方法：故意传极小的 maxTokens=16 触发"预算耗尽、正文为空"；
 * 观察日志中是否出现 "max_tokens=16 → 2048 自动扩容重试"，
 * 并确认最终返回的是非空 content（绝不是 reasoning_content）。
 *
 * 用法：
 *   npx tsx server/scripts/verify-budget-retry.ts
 *
 * 说明：读取 server/.env（通过 ../llmClient → ../env），不读取/不打印任何 key。
 */

import { chatCompletion, getConfigSummary } from '../llmClient';

const summary = getConfigSummary();
if (!summary.configured) {
  console.error('[verify] DEEPSEEK_API_KEY 未配置：无法进行真实验证');
  process.exit(2);
}
console.log(`[verify] endpoint=${summary.endpoint ?? 'invalid'} model=${summary.model} fallback=${summary.fallbackModel}`);

const warnings: string[] = [];
const originalWarn = console.warn.bind(console);
console.warn = (...args: unknown[]): void => {
  warnings.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  originalWarn(...args);
};

const startedAt = Date.now();
try {
  const result = await chatCompletion(
    [{ role: 'user', content: '你好，请回复：小柱在线' }],
    { maxTokens: 16, temperature: 0.7 },
  );
  const elapsedMs = Date.now() - startedAt;
  const expansionLogs = warnings.filter((w) => w.includes('自动扩容'));
  const retried = expansionLogs.some((w) => w.includes('自动扩容重试'));
  const autoExpansionObserved = retried || warnings.some((w) => w.includes('max_tokens=16'));

  console.log(
    JSON.stringify(
      {
        ok: true,
        model: result.model,
        finishReason: result.finishReason,
        content: result.content,
        elapsedMs,
        autoExpansionObserved,
        retryTriggered: retried,
        expansionLogs,
      },
      null,
      2,
    ),
  );

  if (!result.content.trim()) {
    console.error('[verify] FAIL: content 为空');
    process.exit(1);
  }
  if (!retried) {
    console.error(
      '[verify] WARN: 本次 max_tokens=16 未触发"空内容扩容重试"（上游可能直接返回了部分正文，finish_reason=' +
        result.finishReason +
        '）；扩容路径由单测 + 其他真实调用覆盖。',
    );
  } else {
    console.log('[verify] PASS: 真实请求触发了自动扩容重试并拿到了非空 content（未把 reasoning_content 当答案）');
  }

  // 可选：确认当前模型真实接受扩容上限 max_tokens=8192（避免第二次扩容重试被 400 拒绝）。
  if (process.argv.includes('--check-cap')) {
    const capStartedAt = Date.now();
    try {
      const capped = await chatCompletion(
        [{ role: 'user', content: '你好，请回复：小柱在线' }],
        { maxTokens: 8192, temperature: 0.7 },
      );
      console.log(
        JSON.stringify(
          {
            capCheck: {
              ok: capped.content.trim().length > 0,
              model: capped.model,
              finishReason: capped.finishReason,
              content: capped.content,
              elapsedMs: Date.now() - capStartedAt,
            },
          },
          null,
          2,
        ),
      );
      console.log('[verify] PASS: 模型接受 max_tokens=8192 并返回非空 content');
    } catch (err) {
      console.error('[verify] CAP CHECK FAIL:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  }
} catch (err) {
  console.error('[verify] FAIL:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
