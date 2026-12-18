/**
 * env.ts 单测：Rehab API base 配置规范化、默认值、与 cwd 无关的 server/.env 路径解析。
 *
 * 运行：npx vitest run server/__tests__/env.test.ts
 */

import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REHAB_API_BASE,
  envLoadInfo,
  getRehabApiBase,
  normalizeHttpBase,
} from '../env';

describe('normalizeHttpBase', () => {
  it('trims whitespace/quotes and removes trailing slashes', () => {
    expect(normalizeHttpBase('http://127.0.0.1:8000/')).toBe('http://127.0.0.1:8000');
    expect(normalizeHttpBase('http://127.0.0.1:8000///')).toBe('http://127.0.0.1:8000');
    expect(normalizeHttpBase('  "http://127.0.0.1:9001/"  ')).toBe('http://127.0.0.1:9001');
    expect(normalizeHttpBase('https://rehab.example.com/base/')).toBe('https://rehab.example.com/base');
  });

  it('strips an accidentally included /api/integration suffix', () => {
    expect(normalizeHttpBase('http://127.0.0.1:9001/api/integration/')).toBe('http://127.0.0.1:9001');
    expect(normalizeHttpBase('http://127.0.0.1:9001/api/integration')).toBe('http://127.0.0.1:9001');
  });
});

describe('getRehabApiBase', () => {
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env.REHAB_API_BASE;
    delete process.env.REHAB_API_BASE;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.REHAB_API_BASE;
    else process.env.REHAB_API_BASE = saved;
  });

  it('defaults to IPv4 loopback 127.0.0.1:8000 (avoids Windows localhost -> ::1 surprises)', () => {
    expect(DEFAULT_REHAB_API_BASE).toBe('http://127.0.0.1:8000');
    expect(getRehabApiBase()).toBe('http://127.0.0.1:8000');
  });

  it('reads REHAB_API_BASE from the environment and normalizes trailing slashes', () => {
    process.env.REHAB_API_BASE = 'http://127.0.0.1:9100/';
    expect(getRehabApiBase()).toBe('http://127.0.0.1:9100');

    process.env.REHAB_API_BASE = ' http://127.0.0.1:9100/api/integration/ ';
    expect(getRehabApiBase()).toBe('http://127.0.0.1:9100');
  });

  it('falls back to the default when REHAB_API_BASE is blank', () => {
    process.env.REHAB_API_BASE = '   ';
    expect(getRehabApiBase()).toBe('http://127.0.0.1:8000');
  });
});

describe('server/.env path resolution', () => {
  it('resolves server/.env relative to the module directory, not process.cwd()', () => {
    expect(path.isAbsolute(envLoadInfo.serverEnvPath)).toBe(true);
    expect(envLoadInfo.serverEnvPath).toBe(path.resolve(import.meta.dirname, '..', '.env'));
    expect(envLoadInfo.rootEnvPath).toBe(path.resolve(import.meta.dirname, '..', '..', '.env'));
    // 两个路径互不相同，确保根 .env 不会抢占 server/.env 的优先级
    expect(envLoadInfo.serverEnvPath).not.toBe(envLoadInfo.rootEnvPath);
  });

  it('never exposes env values (only counts) through envLoadInfo', () => {
    expect(Object.keys(envLoadInfo).sort()).toEqual(
      [
        'rootEnvLoaded',
        'rootEnvPath',
        'rootEnvVarCount',
        'serverEnvLoaded',
        'serverEnvPath',
        'serverEnvVarCount',
      ].sort(),
    );
    expect(JSON.stringify(envLoadInfo)).not.toMatch(/DEEPSEEK_API_KEY|sk-/);
  });
});
