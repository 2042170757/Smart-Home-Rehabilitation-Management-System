/**
 * 家康 LLM 网关占位入口（P0 切片 1）。
 *
 * 旧聊天、会话总结、量表/评估工具接口已在切片 1 移除；
 * 结构化计划草案 / 阶段分析 / 调整草案接口将在切片 3 接入，
 * 复用 server/llmClient.ts（DeepSeek、超时、重试、模型回退、预算扩容）。
 *
 * 当前只提供健康检查，便于 dev:all 与后续切片过渡；前端不直接调用本服务。
 */
import './env';
import http from 'node:http';

const PORT = Number(process.env.LLM_GATEWAY_PORT || process.env.PORT || 8002);

function send(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

const server = http.createServer((req, res) => {
  const url = (req.url || '').split('?')[0];
  if (req.method === 'GET' && (url === '/health' || url === '/api/health' || url === '/api/chatbot/health')) {
    send(res, 200, {
      status: 'ok',
      service: 'jiakang-llm-gateway',
      mode: 'slice1-stub',
      llm: false,
      note: '结构化 LLM 网关将在切片 3 启用；当前不接收业务请求。',
    });
    return;
  }
  send(res, 503, {
    error: {
      code: 'LLM_GATEWAY_NOT_READY',
      message: '结构化 LLM 网关将在切片 3 启用；当前切片不接收业务调用。',
    },
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[llm] 家康 LLM 网关占位服务已启动：http://127.0.0.1:${PORT}（切片 3 启用结构化接口）`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
