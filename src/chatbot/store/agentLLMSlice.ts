/**
 * Agent LLM Slice — LLM 集成 + 自由文本对话
 *
 * 改进点：
 * 1. 使用结构化上下文模型 + 意图路由 + 动态注入（~200-570 tokens）
 * 2. Token 感知的历史消息截断
 * 3. 对话后异步要点提取（闭环回写 ChildContext）
 */
import { nanoid } from 'nanoid';
import type { ChatMessage } from '../types';
import type { AgentState, AgentToolId } from './agentTypes';
import {
  sendChatMessageStream,
  checkLLMAvailable,
  shouldFallback,
  resetFailureCount,
  type PatientContext,
} from '../utils/agentChatService';
// 新上下文工程
import {
  shouldExtract,
  scheduleExtraction,
  assembleFreeChatContext,
} from '../../context';
import { useChildContextStore } from '../../context';
import { countTokens } from '../utils/tokenCounter';
import { buildLLMMessages, getTruncationStats } from '../utils/contextWindow';
import { responseCache } from '../utils/responseCache';
import { consolidateSessionIfNewDay } from './agentLLMSlice.consolidate';

// ── Slice 类型 ──
export interface AgentLLMSlice {
  checkLLMStatus: () => Promise<boolean>;
  resetLLMStatus: () => void;
  sendFreeTextStream: (text: string) => Promise<void>;
  executeToolFromLLM: (toolId: string, reason?: string) => void;
}

export function createAgentLLMSlice(
  set: (partial: Partial<AgentState> | ((s: AgentState) => Partial<AgentState>)) => void,
  get: () => AgentState,
): AgentLLMSlice {
  return {
    // ── LLM 状态检测 ──
    checkLLMStatus: async () => {
      const available = await checkLLMAvailable();
      // 健康检查成功说明服务恢复：清空连续失败计数，避免 "重连成功后仍立即降级"
      if (available) resetFailureCount();
      set({ llmAvailable: available });
      return available;
    },

    resetLLMStatus: () => {
      resetFailureCount();
      set({ llmAvailable: true, llmProcessing: false });
      console.log('[AgentStore] LLM status reset');
    },

    // ── 发送自由文本到 LLM（WebSocket 流式） ──
    sendFreeTextStream: async (text) => {
      // 防重入：上一条流式回复尚未结束时忽略重复发送（避免重复用户消息/并发流互相覆盖）
      if (get().llmProcessing) return;
      const requestPatientId = get().patientId;
      if (!requestPatientId) return;
      const stillCurrent = () => get().patientId === requestPatientId;
      // 立即占用“处理中”标记：覆盖 consolidate / 健康检查等前置 await，防止重复发送
      set({ llmProcessing: true });

      // 记录是否已经把用户消息写入列表：降级到规则引擎时据此避免重复回显用户消息
      let userMessageAdded = false;
      let botMsgId: string | null = null;

      try {
        await consolidateSessionIfNewDay(
          get().messages,
          get().patientName,
          get().lastAssessmentSummary,
          set,
        );
        if (!stillCurrent()) return;

        const state = get();
        const { hasDueReminder } = state;

        // 连续流式失败达到阈值 → 直接降级规则引擎，不再重复连接
        if (shouldFallback()) {
          set({ llmAvailable: false, llmProcessing: false });
          await get().advanceStep(text);
          return;
        }

        if (!state.llmAvailable) {
          // 快速重试一次健康检查（可能异步检测尚未完成）
          const rechecked = await checkLLMAvailable().catch(() => false);
          if (!stillCurrent()) return;
          if (rechecked) {
            resetFailureCount();
            set({ llmAvailable: true });
          } else {
            set({ llmProcessing: false });
            await get().advanceStep(text);
            return;
          }
        }

        // 本地缓存命中 — 即时响应
        const cachedResponse = responseCache.get(text);
        if (cachedResponse) {
          const userMsg: ChatMessage = {
            id: nanoid(8),
            role: 'user',
            text,
            timestamp: Date.now(),
          };
          set((s) => ({
            llmProcessing: false,
            messages: [
              ...s.messages,
              userMsg,
              { id: nanoid(8), role: 'bot', text: cachedResponse, timestamp: Date.now() },
            ],
          }));
          return;
        }

        const newBotMsgId = nanoid(8);
        botMsgId = newBotMsgId;
        const userMsg: ChatMessage = {
          id: nanoid(8),
          role: 'user',
          text,
          timestamp: Date.now(),
        };
        userMessageAdded = true;
        set((s) => ({
          llmProcessing: true,
          messages: [
            ...s.messages,
            userMsg,
            { id: newBotMsgId, role: 'bot', text: '', timestamp: Date.now() },
          ],
        }));

        // Phase B: 新上下文工程 — 意图路由 + 动态注入
        // 如果上下文工程失败，降级到简单模式
        let systemPrompt: string;
        let userMessage: string;
        let patientContext: PatientContext;
        let llmMessages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>;
        let intentLabel = 'chat';

        try {
          const childCtx = useChildContextStore.getState().context;
          const assembledContext = assembleFreeChatContext(text, childCtx);
          systemPrompt = assembledContext.systemPrompt;
          userMessage = assembledContext.userMessage || text;
          intentLabel = assembledContext.intent || 'chat';

          // Token 感知的消息构建
          llmMessages = buildLLMMessages(
            systemPrompt,
            state.messages,
            userMessage,
          );

          // 调试：记录 token 使用情况和截断统计
          const systemTokens = countTokens(systemPrompt);
          const stats = getTruncationStats(state.messages, llmMessages.slice(1, -1) as unknown as ChatMessage[]);
          console.log(`[LLM] Intent: ${intentLabel} | System: ${systemTokens}t | History: ${stats.originalCount}→${stats.truncatedCount} msgs`);

          patientContext = {
            name: assembledContext.snapshot.identity.displayName,
            age: assembledContext.snapshot.identity.age,
            hasHistory: state.hasHistory,
            hasDueReminder,
            riskLevel: assembledContext.snapshot.clinical.assessment?.riskLevel ?? null,
            lastAssessmentSummary:
              assembledContext.snapshot.clinical.assessment?.summaryText ?? state.lastAssessmentSummary,
          };
        } catch (ctxErr) {
          // 上下文工程失败时降级：构造一个简单的 system prompt 和 messages
          console.warn('[AgentStore] Context assembly failed, falling back to simple mode:', ctxErr);
          const fallbackSystemPrompt =
            `你是小柱，儿童脊柱康复小助手，用温暖简单的话和家长聊天。不做医学诊断，只说"筛查风险"。` +
            `家长相关信息：${state.patientName ? `服务对象：${state.patientName}` + (state.patientAge ? `，${state.patientAge}岁` : '') : ''}`;
          systemPrompt = fallbackSystemPrompt;
          userMessage = text;

          llmMessages = buildLLMMessages(
            systemPrompt,
            state.messages,
            userMessage,
          );

          patientContext = {
            name: state.patientName || '孩子',
            age: state.patientAge,
            hasHistory: state.hasHistory,
            hasDueReminder,
            riskLevel: state.lastAssessmentSummary ? 'low' : null,
            lastAssessmentSummary: state.lastAssessmentSummary,
          };
        }

        // 捕获回复文本用于提取
        let streamedReplyText = '';

        sendChatMessageStream(
          {
            messages: llmMessages,
            patientContext,
            availableTools: state.suggestedTools as AgentToolId[],
            systemPrompt,
          },
          {
            onToken: (token) => {
              if (!stillCurrent()) return;
              streamedReplyText += token;
              set((s) => ({
                messages: s.messages.map((m) =>
                  m.id === newBotMsgId ? { ...m, text: m.text + token } : m,
                ),
              }));
            },
            onDone: (result) => {
              if (!stillCurrent()) return;
              resetFailureCount();
              const rawText = result.content || streamedReplyText;
              const finalText = rawText.trim()
                ? rawText
                : '小柱刚才没有听清楚，可以换一种说法再问我一次吗？😊';
              if (result.content) {
                responseCache.set(text, result.content);
              }
              set((s) => ({
                llmProcessing: false,
                messages: s.messages.map((m) =>
                  m.id === newBotMsgId
                    ? {
                        ...m,
                        text: finalText,
                        ...(result.toolCall ? { toolCall: result.toolCall } : {}),
                      }
                    : m,
                ),
              }));

              // Phase C: 异步要点提取（不阻塞对话）
              try {
                if (shouldExtract(text, finalText)) {
                  const childCtx = useChildContextStore.getState().context;
                  scheduleExtraction(text, finalText, childCtx);
                }
              } catch (extractErr) {
                console.warn('[AgentStore] Extraction scheduling failed (non-fatal):', extractErr);
              }
            },
            onError: (error) => {
              console.warn('[AgentStore] Stream error:', error);
              // 患者已切换/退出：不把旧请求的失败写进新患者会话
              if (!stillCurrent()) return;
              const fallbackNow = shouldFallback();
              set((s) => ({
                llmProcessing: false,
                llmAvailable: fallbackNow ? false : s.llmAvailable,
                messages: s.messages.map((m) =>
                  m.id === newBotMsgId
                    ? { ...m, text: '小柱暂时无法连接，让我用另一种方式帮您。' }
                    : m,
                ),
              }));
              if (fallbackNow) {
                // 降级规则引擎：跳过用户消息回显，避免同一条提问出现两次
                void get().advanceStep(text, { skipUserEcho: userMessageAdded });
              }
            },
          },
        );
      } catch (err) {
        // 外层兜底：捕获所有未处理的异常，防止 UI 冻结
        console.error('[AgentStore] sendFreeTextStream unexpected error:', err);
        set((s) => {
          // 给用户一条友好的回复
          return {
            llmProcessing: false,
            messages: botMsgId
              ? s.messages.map((m) =>
                  m.id === botMsgId && m.text === ''
                    ? { ...m, text: '小柱暂时无法连接，让我用另一种方式帮您。' }
                    : m,
                )
              : s.messages,
          };
        });
        // 尝试规则引擎兜底
        try {
          await get().advanceStep(text, { skipUserEcho: userMessageAdded });
        } catch {
          // 彻底兜底
        }
      }
    },

    // ── 执行 LLM 请求的工具调用 ──
    executeToolFromLLM: (toolId, _reason) => {
      void _reason;
      const cleanId = toolId.replace(/^invoke_/, '');

      if (['vision3', 'rom', 'scales', 'comparison'].includes(cleanId)) {
        get().invokeTool(cleanId as AgentToolId);
      } else if (cleanId === 'psych') {
        get().invokeTool('psych');
      } else {
        console.warn('[AgentStore] Unknown LLM tool call:', toolId);
      }
    },
  };
}
