/**
 * 家康内部 LLM 网关入口（P0 切片 3）。
 * 仅由 Python 后端通过 x-internal-token 调用；不向浏览器暴露业务接口。
 * LLM_MOCK=1 时使用确定性 mock（测试/离线演示）；默认调用 DeepSeek。
 */
import './env';
import { createGatewayServer } from './llm/gateway';

const PORT = Number(process.env.LLM_GATEWAY_PORT || process.env.PORT || 8002);
const server = createGatewayServer();

server.on('error', (err) => {
  console.error(`[llm] 网关启动失败：${err.message}`);
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => {
  const mode = process.env.LLM_MOCK === '1' ? 'mock' : 'deepseek';
  console.log(`[llm] 家康内部 LLM 网关已启动：http://127.0.0.1:${PORT}（mode=${mode}；仅内部调用）`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
