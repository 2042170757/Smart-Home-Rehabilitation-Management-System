/**
 * Start the three local services with one command:
 *   - FastAPI data/business backend :8000 (backend/)
 *   - Node LLM gateway              :8002 (server/, internal only)
 *   - Vite web app                  :5175 (src/)
 *
 * Stop everything with Ctrl+C.  Individual commands still exist for people
 * who prefer three separate terminals.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { findPython, pythonInstallHint } from './python-runtime.mjs';

const root = path.resolve(import.meta.dirname, '..');
const ports = [
  { name: '数据后端', port: 8000 },
  { name: 'LLM 服务', port: 8002 },
  { name: '前端 Vite', port: 5175 },
];

const python = findPython();
if (!python.ok) {
  console.error(pythonInstallHint(python));
  process.exit(1);
}

function canConnect(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function isListening(port) {
  // Vite binds to localhost (often ::1 on Windows); the other services bind
  // IPv4 / dual-stack. Check both so an existing instance is always detected.
  if (await canConnect('127.0.0.1', port)) return true;
  return canConnect('::1', port);
}

const busy = [];
for (const { name, port } of ports) {
  if (await isListening(port)) busy.push(`${name} :${port}`);
}
if (busy.length > 0) {
  console.error(`以下端口已被占用：${busy.join('、')}`);
  console.error('请先停止占用端口的旧进程，再运行 npm run dev:all。');
  process.exit(1);
}

const children = [];
let stopping = false;

function prefixOutput(stream, prefix) {
  const lines = readline.createInterface({ input: stream });
  lines.on('line', (line) => process.stdout.write(`[${prefix}] ${line}\n`));
}

function start(name, command, args) {
  const child = spawn(command, args, {
    cwd: root,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push({ name, child });
  prefixOutput(child.stdout, name);
  prefixOutput(child.stderr, name);
  child.on('error', (err) => {
    console.error(`[${name}] 启动失败: ${err.message}`);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`\n[${name}] 已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}），正在停止其余服务...`);
    stop(code && code !== 0 ? code : 1);
  });
  return child;
}

function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    if (!child.pid || child.exitCode !== null) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill('SIGTERM');
    }
  }

  if (process.platform === 'win32') {
    process.exit(exitCode);
  } else {
    setTimeout(() => process.exit(exitCode), 800);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('\n正在停止家康服务...');
    stop(0);
  });
}

console.log('正在启动家康服务（FastAPI :8000 / Node LLM 网关 :8002 / Vite :5175）...');
console.log('按 Ctrl+C 可同时停止三个服务。\n');

start('backend', python.command, [
  ...python.prefixArgs,
  '-m',
  'uvicorn',
  'backend.main:app',
  '--app-dir',
  '.',
  '--host',
  '127.0.0.1',
  '--port',
  '8000',
]);
start('llm', process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'server/index.ts']);
start('web', process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js')]);
