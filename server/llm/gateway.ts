/**
 * 家康内部结构化 LLM 网关（P0 切片 3）。
 *
 * 仅由 Python 后端通过内部 token 调用；浏览器不直接访问。
 * - POST /internal/llm/plan-draft
 * - POST /internal/llm/stage-analysis
 * - POST /internal/llm/adjustment-draft
 * - GET  /health
 *
 * 输出严格校验；结构不合格时带校验错误自动重试 1 次，仍不合格返回 LLM_INVALID_OUTPUT。
 * 真实模式调用 DeepSeek（复用 llmClient 的超时/重试/模型回退/预算扩容）；LLM_MOCK=1 时使用确定性 mock。
 */
import http from 'node:http';
import { chatCompletion, getConfig, isConfigured, toLLMError, type LLMMessage } from '../llmClient';
import { buildPrompt, PROMPT_VERSIONS, type LlmPurpose } from './prompts';
import { buildMockOutput } from './mock';
import {
  InputValidationError,
  OutputValidationError,
  prepareAdjustmentDraft,
  preparePlanDraft,
  prepareStageAnalysis,
  validateAdjustmentDraftOutput,
  validatePlanDraftOutput,
  validateStageAnalysisOutput,
} from './contracts';

type ChatResult = { content: string; model: string; finishReason?: string };
export type ChatFn = (messages: LLMMessage[], options: { temperature?: number; maxTokens?: number }) => Promise<ChatResult>;

export interface GatewayOptions {
  token?: string;
  mock?: boolean;
  chat?: ChatFn;
}

const DEFAULT_TOKEN = 'jiakang-local-internal-token';
const ROUTES: Record<string, LlmPurpose> = {
  '/internal/llm/plan-draft': 'plan-draft',
  '/internal/llm/stage-analysis': 'stage-analysis',
  '/internal/llm/adjustment-draft': 'adjustment-draft',
};
const MAX_TOKENS: Record<LlmPurpose, number> = {
  'plan-draft': 2600,
  'stage-analysis': 1400,
  'adjustment-draft': 2800,
};

class GatewayError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        done = true;
        reject(new GatewayError(413, 'PAYLOAD_TOO_LARGE', '请求体不能超过 2MB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.trim()) {
          reject(new GatewayError(400, 'INVALID_REQUEST', '请求体不能为空'));
          return;
        }
        resolve(JSON.parse(text));
      } catch {
        reject(new GatewayError(400, 'INVALID_REQUEST', '请求体不是合法 JSON'));
      }
    });
    req.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

function extractJsonObject(content: string): unknown {
  let text = (content || '').trim();
  if (!text) throw new OutputValidationError(['模型返回空内容']);
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1].trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
    throw new OutputValidationError(['模型输出不是合法 JSON']);
  }
}

function mapChatError(err: unknown): GatewayError {
  const normalized = toLLMError(err);
  const code = normalized.code || 'LLM_UPSTREAM_ERROR';
  let status = 502;
  if (code === 'LLM_NOT_CONFIGURED') status = 503;
  else if (code === 'LLM_TIMEOUT' || code === 'LLM_ABORTED') status = 504;
  else if (code === 'LLM_NETWORK_ERROR' || code === 'LLM_TLS_ERROR') status = 503;
  return new GatewayError(status, code, normalized.message || 'LLM 调用失败', { upstreamStatus: normalized.upstreamStatus });
}

export function createGatewayServer(options: GatewayOptions = {}): http.Server {
  const mockMode = options.mock ?? process.env.LLM_MOCK === '1';
  const token = options.token ?? process.env.LLM_INTERNAL_TOKEN ?? DEFAULT_TOKEN;
  const configuredChat: ChatFn | undefined = options.chat;

  async function callModel(purpose: LlmPurpose, payload: unknown, messages: LLMMessage[]): Promise<ChatResult> {
    if (configuredChat) {
      return configuredChat(messages, { temperature: 0.2, maxTokens: MAX_TOKENS[purpose] });
    }
    if (mockMode) {
      return {
        content: JSON.stringify(buildMockOutput(purpose, payload)),
        model: 'mock-deepseek',
        finishReason: 'stop',
      };
    }
    return chatCompletion(messages, { temperature: 0.2, maxTokens: MAX_TOKENS[purpose] });
  }

  async function runStructured(purpose: LlmPurpose, payload: unknown) {
    let validate: (data: unknown) => unknown;
    if (purpose === 'plan-draft') {
      const ctx = preparePlanDraft(payload);
      validate = (data) => validatePlanDraftOutput(data, ctx);
    } else if (purpose === 'stage-analysis') {
      const ctx = prepareStageAnalysis(payload);
      validate = (data) => validateStageAnalysisOutput(data, ctx);
    } else {
      const ctx = prepareAdjustmentDraft(payload);
      validate = (data) => validateAdjustmentDraftOutput(data, ctx);
    }

    const prompt = buildPrompt(purpose, payload);
    const messages: LLMMessage[] = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ];

    let lastErrors: string[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let result: ChatResult;
      try {
        result = await callModel(purpose, payload, messages);
      } catch (err) {
        throw mapChatError(err);
      }
      try {
        const parsed = extractJsonObject(result.content);
        const data = validate(parsed);
        return {
          data,
          meta: {
            purpose,
            prompt_version: prompt.promptVersion,
            model: result.model,
            attempts: attempt + 1,
            mode: mockMode && !configuredChat ? 'mock' : 'deepseek',
          },
        };
      } catch (err) {
        if (!(err instanceof OutputValidationError)) throw err;
        lastErrors = err.errors;
        if (attempt === 0) {
          // 把上一次不合格输出与具体校验错误反馈给模型，做一次纠错重试
          messages.push({ role: 'assistant', content: String(result.content).slice(0, 12000) });
          messages.push({
            role: 'user',
            content: `上一次输出未通过结构化校验：\n- ${err.errors.join('\n- ')}\n请修正上述所有问题，只输出一个符合要求的 JSON 对象，不要 Markdown 代码块或额外说明。`,
          });
        }
      }
    }
    throw new GatewayError(422, 'LLM_INVALID_OUTPUT', '模型输出未通过结构化校验，已重试 1 次', {
      attempts: 2,
      errors: lastErrors,
    });
  }

  return http.createServer(async (req, res) => {
    const url = (req.url || '').split('?')[0];
    try {
      if (req.method === 'GET' && (url === '/health' || url === '/api/health')) {
        const cfg = getConfig();
        sendJson(res, 200, {
          status: 'ok',
          service: 'jiakang-llm-gateway',
          slice: 'P0-3',
          mode: mockMode ? 'mock' : 'deepseek',
          llm: mockMode || isConfigured(),
          model: mockMode ? 'mock-deepseek' : cfg.model,
          fallback_model: mockMode ? 'mock-deepseek' : cfg.fallbackModel,
          prompt_versions: PROMPT_VERSIONS,
          purposes: Object.keys(ROUTES).map((p) => p.replace('/internal/llm/', '')),
        });
        return;
      }

      const purpose = ROUTES[url];
      if (!purpose) {
        sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' } });
        return;
      }
      const provided = String(req.headers['x-internal-token'] || '');
      if (!provided || provided !== token) {
        sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: '内部调用令牌无效' } });
        return;
      }
      const payload = await readJsonBody(req);
      const result = await runStructured(purpose, payload);
      sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof InputValidationError) {
        sendJson(res, 400, { error: { code: 'INVALID_REQUEST', message: err.message } });
        return;
      }
      if (err instanceof GatewayError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
        return;
      }
      const normalized = toLLMError(err);
      sendJson(res, 500, { error: { code: normalized.code || 'INTERNAL_ERROR', message: '模型网关内部错误' } });
    }
  });
}
