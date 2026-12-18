/**
 * Locate a Python interpreter that can run the FastAPI data backend.
 *
 * The project targets Python >= 3.10.  Most Windows installations expose
 * `python`, while many Linux/macOS installations expose `python3`; setting
 * the PYTHON environment variable always takes precedence.
 */
import { spawnSync } from 'node:child_process';

const DEPENDENCY_PROBE = 'import fastapi, uvicorn';

function probe(command, prefixArgs) {
  const version = spawnSync(command, [...prefixArgs, '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (version.error || version.status !== 0) {
    return { ok: false, reason: 'not found' };
  }

  const deps = spawnSync(command, [...prefixArgs, '-c', DEPENDENCY_PROBE], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (deps.status !== 0) {
    return {
      ok: false,
      reason: 'missing dependencies',
      version: `${version.stdout || ''}${version.stderr || ''}`.trim(),
    };
  }

  return {
    ok: true,
    command,
    prefixArgs,
    version: `${version.stdout || ''}${version.stderr || ''}`.trim(),
  };
}

export function findPython() {
  const candidates = [];
  if (process.env.PYTHON) candidates.push({ command: process.env.PYTHON, prefixArgs: [] });

  if (process.platform === 'win32') {
    candidates.push(
      { command: 'python', prefixArgs: [] },
      { command: 'python3', prefixArgs: [] },
      { command: 'py', prefixArgs: ['-3'] },
    );
  } else {
    candidates.push(
      { command: 'python3', prefixArgs: [] },
      { command: 'python', prefixArgs: [] },
    );
  }

  let foundWithoutDeps = null;
  for (const candidate of candidates) {
    const result = probe(candidate.command, candidate.prefixArgs);
    if (result.ok) return result;
    if (result.reason === 'missing dependencies' && !foundWithoutDeps) {
      foundWithoutDeps = { ...candidate, version: result.version };
    }
  }

  if (foundWithoutDeps) {
    return {
      ok: false,
      reason: 'missing dependencies',
      command: foundWithoutDeps.command,
      prefixArgs: foundWithoutDeps.prefixArgs,
    };
  }

  return { ok: false, reason: 'not found' };
}

export function pythonInstallHint(python) {
  if (python.reason === 'missing dependencies') {
    const executable = [python.command, ...python.prefixArgs].join(' ');
    return [
      `检测到 Python（${python.version || '版本未知'}），但缺少 FastAPI/Uvicorn 依赖。`,
      '请先安装后端依赖：',
      `  ${executable} -m pip install -r backend/requirements.txt`,
    ].join('\n');
  }
  return [
    '未找到可用的 Python 3.10+ 解释器。',
    '请安装 Python 并确保 python / python3 在 PATH 中，或设置 PYTHON 环境变量指向解释器。',
    '安装依赖：python -m pip install -r backend/requirements.txt',
  ].join('\n');
}
