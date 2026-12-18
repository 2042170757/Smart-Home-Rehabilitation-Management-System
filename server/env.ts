/**
 * env.ts — 统一、与当前工作目录无关的环境变量加载。
 *
 * 加载优先级（高 → 低）：
 *   1. 启动进程时已显式传入的环境变量（例如 `DEEPSEEK_MODEL=... npm run server`）
 *   2. server/.env   — README 约定的配置位置，始终按本模块所在目录解析（不依赖 cwd）
 *   3. <repo>/.env   — 仓库根目录 fallback；仅在 server/.env 未提供该变量时生效
 *
 * ESM 注意事项：本模块必须在任何读取 process.env 的业务模块之前求值。
 * index.ts 与 llmClient.ts 都把 `import './env'` 放在首位；同时 LLM 配置采用
 * 惰性读取（见 llmClient.getConfig），双重避免 import hoisting 导致的时序问题。
 *
 * 安全约定：本模块只记录"加载了哪个文件 / 多少个变量 / 是否已配置"，
 * 绝不读取、打印或返回任何密钥值。
 */

import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/** server/ 目录（按模块位置解析，因此从任意 cwd 启动都一致） */
const SERVER_DIR = import.meta.dirname;

export const SERVER_ENV_PATH = path.resolve(SERVER_DIR, '.env');
export const ROOT_ENV_PATH = path.resolve(SERVER_DIR, '..', '.env');

export interface EnvLoadInfo {
  serverEnvPath: string;
  serverEnvLoaded: boolean;
  serverEnvVarCount: number;
  rootEnvPath: string;
  rootEnvLoaded: boolean;
  rootEnvVarCount: number;
}

function loadEnvFile(file: string): { loaded: boolean; count: number } {
  if (!fs.existsSync(file)) return { loaded: false, count: 0 };

  try {
    // override:false → 不覆盖已有的 process.env；先加载 server/.env 再加载根 .env，
    // 即可实现 "server/.env 优先、根 .env 仅补缺" 的语义。
    const result = dotenv.config({ path: file, override: false, quiet: true });
    if (result.error) {
      console.warn(`[env] 读取 ${file} 失败: ${result.error.message}`);
      return { loaded: false, count: 0 };
    }
    // 只统计数据条数用于诊断日志，不输出任何键名或值。
    return { loaded: true, count: Object.keys(result.parsed ?? {}).length };
  } catch (err) {
    console.warn(`[env] 读取 ${file} 异常: ${(err as Error).message}`);
    return { loaded: false, count: 0 };
  }
}

// 先 server/.env，后根 .env（fallback）。
const serverResult = loadEnvFile(SERVER_ENV_PATH);
const rootResult = loadEnvFile(ROOT_ENV_PATH);

export const envLoadInfo: EnvLoadInfo = {
  serverEnvPath: SERVER_ENV_PATH,
  serverEnvLoaded: serverResult.loaded,
  serverEnvVarCount: serverResult.count,
  rootEnvPath: ROOT_ENV_PATH,
  rootEnvLoaded: rootResult.loaded,
  rootEnvVarCount: rootResult.count,
};

// 启动时打印加载结果（路径 + 数量，不含任何值）。
console.log(
  serverResult.loaded
    ? `[env] server/.env loaded (${serverResult.count} vars) from ${SERVER_ENV_PATH}`
    : `[env] server/.env not found at ${SERVER_ENV_PATH} (falling back to process env / root .env)`,
);
if (rootResult.loaded) {
  console.log(`[env] root .env fallback loaded (${rootResult.count} vars; only fills vars absent from server/.env)`);
}
if (!serverResult.loaded && !rootResult.loaded) {
  console.warn('[env] No .env file loaded; using process environment only.');
}

/** 读取去除首尾空白后的环境变量；空字符串视为未设置。 */
export function readEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 规范化代理/上游 base URL：去空白、去包裹引号、去尾部斜杠。 */
export function normalizeHttpBase(raw: string): string {
  let value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  // 去掉尾部斜杠；若用户把 /api/integration 也写进 base，则一并去掉，避免路径重复。
  value = value.replace(/\/+$/, '');
  value = value.replace(/\/api\/integration$/i, '');
  return value.replace(/\/+$/, '');
}

/**
 * Rehab Python 数据后端地址（供 /api/chatbot/assessment-* 代理使用）。
 * 默认 127.0.0.1 而非 localhost：Windows 上 localhost 可能先解析到 ::1，
 * 而 uvicorn 通常只监听 IPv4，导致无谓的连接失败/延迟。
 * 可通过 server/.env 的 REHAB_API_BASE 覆盖（如 http://127.0.0.1:8000）。
 */
export const DEFAULT_REHAB_API_BASE = 'http://127.0.0.1:8000';

export function getRehabApiBase(): string {
  const configured = readEnv('REHAB_API_BASE');
  return normalizeHttpBase(configured || DEFAULT_REHAB_API_BASE) || DEFAULT_REHAB_API_BASE;
}
