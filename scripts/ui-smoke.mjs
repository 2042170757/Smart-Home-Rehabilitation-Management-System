#!/usr/bin/env node
/**
 * Read-only browser smoke test for the parent app.
 *
 * Requires the three services to be running (usually `npm run dev:all`).
 * It uses an installed Chrome/Edge through playwright-core; no browser download
 * is needed and no test data is written to the database.
 *
 * Usage:
 *   npm run test:ui
 *   UI_BASE_URL=http://localhost:5175 npm run test:ui
 *   CHROME_PATH=/path/to/chrome npm run test:ui
 */
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = (process.env.UI_BASE_URL || 'http://localhost:5175').replace(/\/+$/, '');

function findBrowser() {
  const explicit = process.env.CHROME_PATH;
  const candidates = [
    explicit,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const executablePath = findBrowser();
  if (!executablePath) {
    console.error('未找到 Chrome/Edge；请通过 CHROME_PATH 指定浏览器可执行文件。');
    process.exit(1);
  }

  let health;
  try {
    const r = await fetch(`${BASE}/api/chatbot/health`);
    health = r.ok ? await r.json() : null;
  } catch {
    health = null;
  }
  if (!health) {
    console.error(`无法访问 ${BASE}；请先运行 npm run dev:all（或分别启动三个服务）。`);
    process.exit(1);
  }

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({
    viewport: { width: 1365, height: 900 },
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) {
      errors.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });

  const login = async (code) => {
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#family-code');
    // 让 Vite dev 的首次模块求值/React effect 完成后再输入，避免极快自动化在
    // onChange 绑定前改写 input.value。
    await page.waitForTimeout(800);
    await page.fill('#family-code', code);
    await page.getByRole('button', { name: /确认绑定并登录/ }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /确认绑定并登录/ }).click();
    await page.waitForURL('**/chat', { timeout: 10_000 });
    await page.waitForSelector('#xiaozhu-chat-console');
    await page.waitForTimeout(500);
    const know = page.getByRole('button', { name: '知道了' });
    if (await know.isVisible().catch(() => false)) await know.click();
  };

  try {
    await login('ABC123');
    check('家庭码登录进入首页', (await page.locator('body').innerText()).includes('今日建议行动'));

    // 等待首页建议请求稳定（已配置 LLM 时给真实调用留出时间）
    await page.waitForTimeout(health.llm ? 6000 : 1500);
    check('首页展示小明档案与训练处方', (await page.locator('body').innerText()).includes('小明'));

    await page.getByRole('button', { name: '报告处方', exact: true }).click();
    await page.waitForURL('**/result', { timeout: 10_000 });
    await page.waitForTimeout(1500);
    const resultText = await page.locator('body').innerText();
    check(
      '报告处方页展示评估、量表与康复师处方分区',
      resultText.includes('最新评估摘要') &&
        resultText.includes('最近量表结果') &&
        resultText.includes('康复师处方'),
    );

    await page.getByRole('button', { name: '训练打卡', exact: true }).click();
    await page.waitForURL('**/tracking', { timeout: 10_000 });
    await page.waitForTimeout(1000);
    await page.getByRole('button', { name: '趋势总览', exact: true }).click();
    await page.waitForTimeout(1200);
    const dashText = await page.locator('body').innerText();
    const barHeights = await page.evaluate(() =>
      [...document.querySelectorAll('div[style*="height"]')]
        .map((el) => Math.round(el.getBoundingClientRect().height))
        .filter((height) => height > 0),
    );
    check(
      '趋势总览正常渲染（无无限更新、柱图可见）',
      dashText.includes('7天趋势') &&
        !dashText.includes('页面出现异常') &&
        barHeights.length > 0,
      `柱数=${barHeights.length}`,
    );

    if (health.llm) {
      await page.getByRole('button', { name: '首页', exact: true }).click();
      await page.waitForURL('**/chat', { timeout: 10_000 });
      await page.waitForSelector('#xiaozhu-chat-console');
      await page.waitForTimeout(1000);
      const input = page.locator('#xiaozhu-chat-console input[type="text"]');
      await input.fill('孩子运动时要注意什么？');
      await input.press('Enter');
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('#xiaozhu-chat-console .chat-bubble-bot')].some(
            (el) => (el.textContent || '').trim().length > 10,
          ),
        null,
        { timeout: 60_000 },
      );
      check('WebSocket 流式对话收到真实回复', true);
    } else {
      console.log('ℹ 跳过 LLM 对话检查：/api/chatbot/health 返回 llm=false');
    }

    check('浏览器控制台 / API 无错误', errors.length === 0, errors.slice(0, 4).join(' | '));
  } finally {
    await browser.close();
  }

  const failed = checks.filter((item) => !item.ok);
  console.log(`\nUI SMOKE ${failed.length === 0 ? 'PASSED' : 'FAILED'} — ${checks.length - failed.length}/${checks.length}`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
