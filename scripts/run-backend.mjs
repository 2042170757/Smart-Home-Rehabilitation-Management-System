/** Run the FastAPI data/business backend on :8000 from any working directory. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { findPython, pythonInstallHint } from './python-runtime.mjs';

const root = path.resolve(import.meta.dirname, '..');
const port = process.env.REHAB_PORT || '8000';
const python = findPython();

if (!python.ok) {
  console.error(pythonInstallHint(python));
  process.exit(1);
}

const child = spawn(
  python.command,
  [
    ...python.prefixArgs,
    '-m',
    'uvicorn',
    'backend.main:app',
    '--app-dir',
    '.',
    '--host',
    '127.0.0.1',
    '--port',
    port,
  ],
  { cwd: root, stdio: 'inherit', env: process.env },
);

child.on('error', (err) => {
  console.error('[backend] 启动失败:', err.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
