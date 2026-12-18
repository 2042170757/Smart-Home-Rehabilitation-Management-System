#!/usr/bin/env node
/**
 * 家康 · P0 切片 1 真实浏览器端到端验证。
 *
 * 启动隔离的 FastAPI（临时 SQLite + 临时端口）与 Vite（独立端口，代理到测试后端），
 * 用本机 Chrome/Edge + Playwright 真实点击完成：
 *   患者注册 → 待审核不能登录 → 管理员通过 → 患者登录 → 完善档案/偏好 →
 *   医护注册/通过/登录 → 查看与编辑患者档案 → 管理员停用/启用/重置密码 → 移动视口检查。
 *
 * 不写默认数据库；不读取真实密钥；无需预先启动服务。
 * 用法：node scripts/e2e.mjs
 * 同时启动 LLM_MOCK=1 的内部 LLM 网关（默认 :8014），验证医护工作台的 AI 网关状态卡。
 * 环境变量：E2E_API_PORT（默认 8013）、E2E_WEB_PORT（默认 5177）、E2E_LLM_PORT（默认 8014）、CHROME_PATH（可选）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { findPython } from './python-runtime.mjs';

const root = path.resolve(import.meta.dirname, '..');
const API_PORT = Number(process.env.E2E_API_PORT || 8013);
const WEB_PORT = Number(process.env.E2E_WEB_PORT || 5177);
const LLM_PORT = Number(process.env.E2E_LLM_PORT || 8014);
const INTERNAL_TOKEN = 'e2e-internal-token';
const BASE = `http://127.0.0.1:${WEB_PORT}`;
const ADMIN_PASSWORD = 'Admin@123456';
const ARTIFACT_DIR = path.join(root, '.work', 'e2e');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jiakang-e2e-'));
const DB_PATH = path.join(TMP_DIR, 'e2e.db');

const children = [];
const checks = [];
let browser = null;

function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  let lastError = '';
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err?.message || String(err);
    }
    await sleep(300);
  }
  throw new Error(`等待 ${url} 超时：${lastError}`);
}

function startProcess(name, command, args, env) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push({ name, child });
  let log = '';
  const collect = (chunk) => {
    log = (log + chunk.toString()).slice(-8000);
    if (process.env.E2E_VERBOSE) process.stdout.write(`[${name}] ${chunk}`);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  child.on('error', (err) => {
    console.error(`[${name}] spawn error: ${err.message}`);
  });
  child.getLog = () => log;
  return child;
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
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

async function waitForText(page, text, timeout = 10000) {
  const locator = typeof text === 'string' ? page.getByText(text, { exact: false }).first() : page.getByText(text).first();
  await locator.waitFor({ state: 'visible', timeout });
  return locator;
}

async function gotoAndSettle(page, route) {
  await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function login(page, username, password) {
  await gotoAndSettle(page, '/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function register(page, { role, username, displayName, patientName, title, password }) {
  await gotoAndSettle(page, '/register');
  if (role === 'medical') {
    await page.getByRole('radio', { name: /医护/ }).click();
    await page.getByLabel(/职称 \/ 岗位说明/).fill(title || '医生');
  } else {
    await page.getByLabel(/患者姓名/).fill(patientName);
  }
  await page.getByLabel(/^用户名/).fill(username);
  await page.getByLabel(/姓名 \/ 昵称/).fill(displayName);
  await page.getByLabel(/^密码/).fill(password);
  await page.getByLabel(/确认密码/).fill(password);
  await page.getByRole('button', { name: /提交注册/ }).click();
  await page.waitForURL('**/pending**', { timeout: 10000 });
}

function attachErrorCollectors(page, bucket) {
  page.on('pageerror', (err) => bucket.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // 预期内的 4xx（待审核/停用登录、密码错误等）由浏览器记为 console error；其余才是问题。
    if (text.includes('Failed to load resource') && /status of (401|403|409|422|429)/.test(text)) return;
    bucket.push(`console: ${text}`);
  });
}

async function main() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const python = findPython();
  if (!python.ok) throw new Error('未找到可用的 Python 或缺少 FastAPI/uvicorn');
  const browserPath = findBrowser();
  if (!browserPath) throw new Error('未找到 Chrome/Edge；请设置 CHROME_PATH');
  for (const p of [API_PORT, WEB_PORT, LLM_PORT]) {
    if (!(await portFree(p))) throw new Error(`测试端口 ${p} 被占用；请设置 E2E_API_PORT / E2E_WEB_PORT 后重试`);
  }

  console.log(`启动隔离后端 :${API_PORT}（临时库）、前端 :${WEB_PORT} 与 LLM mock 网关 :${LLM_PORT} …`);
  const llmGateway = startProcess(
    'llm',
    process.execPath,
    [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'server/index.ts')],
    { LLM_GATEWAY_PORT: String(LLM_PORT), LLM_MOCK: '1', LLM_INTERNAL_TOKEN: INTERNAL_TOKEN },
  );
  const backend = startProcess(
    'api',
    python.command,
    [...python.prefixArgs, '-m', 'uvicorn', 'backend.main:app', '--app-dir', root, '--host', '127.0.0.1', '--port', String(API_PORT)],
    {
      REHAB_DB_PATH: DB_PATH,
      REHAB_AUTO_SEED: '0',
      ADMIN_USERNAME: 'admin',
      ADMIN_INITIAL_PASSWORD: ADMIN_PASSWORD,
      LLM_GATEWAY_URL: `http://127.0.0.1:${LLM_PORT}`,
      LLM_INTERNAL_TOKEN: INTERNAL_TOKEN,
      PYTHONUNBUFFERED: '1',
    },
  );
  const vite = startProcess('web', process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1'], {
    VITE_PORT: String(WEB_PORT),
    VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${LLM_PORT}/health`);
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`);
    await waitForHttp(`${BASE}/login`);
    await sleep(600);

    browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const patientCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const medicalCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const errors = [];
    const admin = await adminCtx.newPage();
    const patient = await patientCtx.newPage();
    const medical = await medicalCtx.newPage();
    for (const p of [admin, patient, medical]) attachErrorCollectors(p, errors);

    // 1. 登录页与品牌
    await gotoAndSettle(admin, '/login');
    check('登录页显示「家康」品牌与登录表单', (await admin.getByText('家康').count()) > 0 && (await admin.getByRole('button', { name: '登录', exact: true }).isVisible()));
    await admin.screenshot({ path: path.join(ARTIFACT_DIR, '01-login.png'), fullPage: true });

    // 2. 患者注册 → 待审核
    await register(patient, {
      role: 'patient',
      username: 'e2e_patient',
      displayName: '端到端家属',
      patientName: '端到端患者',
      password: 'Patient@123',
    });
    await waitForText(patient, '等待管理员审核');
    check('患者注册后进入待审核页', patient.url().includes('/pending'));
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '02-pending.png'), fullPage: true });

    // 3. 待审核账号不能登录
    await login(patient, 'e2e_patient', 'Patient@123');
    await waitForText(patient, '等待管理员审核');
    check('待审核账号登录被拒并提示等待审核', (await patient.getByRole('alert').innerText()).includes('等待管理员审核'));
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '03-pending-login-blocked.png'), fullPage: true });

    // 4. 管理员登录、查看待审核并通过
    await login(admin, 'admin', ADMIN_PASSWORD);
    await admin.waitForURL('**/admin/accounts', { timeout: 10000 });
    await waitForText(admin, '账号管理');
    await waitForText(admin, 'e2e_patient');
    check('管理员登录进入账号管理并看到待审核患者', (await admin.getByText('e2e_patient').count()) > 0);
    await admin.screenshot({ path: path.join(ARTIFACT_DIR, '04-admin-pending.png'), fullPage: true });
    await admin.getByRole('button', { name: '通过 e2e_patient 的注册申请' }).click();
    await waitForText(admin, '已通过 e2e_patient 的注册申请');
    check('管理员点击通过后提示成功', true);

    // 5. 医护注册 → 管理员通过
    await register(medical, {
      role: 'medical',
      username: 'e2e_medical',
      displayName: '端到端医生',
      title: '医生',
      password: 'Medical@123',
    });
    await waitForText(medical, '等待管理员审核');
    check('医护注册后进入待审核页', medical.url().includes('/pending'));
    await admin.getByRole('button', { name: '刷新' }).click();
    await waitForText(admin, 'e2e_medical');
    await admin.getByRole('button', { name: '通过 e2e_medical 的注册申请' }).click();
    await waitForText(admin, '已通过 e2e_medical 的注册申请');
    check('管理员通过医护注册申请', true);

    // 6. 患者登录（档案不完整 → 引导档案页）
    await login(patient, 'e2e_patient', 'Patient@123');
    await patient.waitForURL('**/app/profile', { timeout: 10000 });
    await waitForText(patient, '我的档案');
    await waitForText(patient, '档案尚未完整');
    check('患者审核通过后可登录并进入档案补全页', (await patient.getByText('档案尚未完整').count()) > 0);
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '05-patient-profile-incomplete.png'), fullPage: true });

    // 7. 补全档案
    await patient.getByLabel(/性别/).selectOption('female');
    await patient.getByLabel(/出生日期/).fill('1988-06-15');
    await patient.getByLabel(/联系方式/).fill('13900001234');
    await patient.getByLabel(/居住地址/).fill('示例市端到端路 8 号（合成）');
    await patient.getByLabel(/紧急联系人/).fill('家属 13900005678');
    await patient.getByLabel(/健康概况/).fill('膝关节术后居家康复，需要逐步恢复关节活动度与下肢肌力。');
    await patient.getByLabel(/康复注意事项/).fill('训练中出现明显疼痛或肿胀时立即停止并联系医护；平时需家属陪同。');
    await patient.getByRole('button', { name: '保存患者档案' }).click();
    await waitForText(patient, '患者档案已保存');
    await waitForText(patient, '档案完整');
    check('患者补全档案并保存后状态变为档案完整', true);
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '06-patient-profile-complete.png'), fullPage: true });

    // 8. 提醒偏好版本化
    await waitForText(patient, '当前 v1');
    await patient.getByLabel(/允许 AI 辅助计划草案与阶段分析/).uncheck();
    await patient.getByLabel(/允许提醒开始时间/).fill('08:30');
    await patient.getByLabel(/每日自动提醒上限/).fill('2');
    await patient.getByRole('button', { name: '保存提醒偏好' }).click();
    await waitForText(patient, '当前版本 v2');
    check('保存提醒偏好后生成新版本 v2，且旧版本保留在记录中', (await patient.getByText('v1').count()) > 0 && (await patient.getByText('当前 v2').count()) > 0);
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '07-patient-preferences-v2.png'), fullPage: true });

    // 9. 患者首页
    await gotoAndSettle(patient, '/app/home');
    await waitForText(patient, '你好，端到端家属');
    await waitForText(patient, '账号已审核 · 档案已完整');
    check('患者首页显示欢迎、档案完整与后续流程', (await patient.getByText('接下来会发生什么').count()) > 0);
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '08-patient-home.png'), fullPage: true });

    // 10. 医护登录、查看全部患者、打开档案并编辑
    await login(medical, 'e2e_medical', 'Medical@123');
    await medical.waitForURL('**/workbench', { timeout: 10000 });
    await waitForText(medical, '医护工作台');
    await waitForText(medical, '端到端医生');
    await waitForText(medical, '可见患者');
    await waitForText(medical, 'AI 网关状态');
    await waitForText(medical, '已连接');
    await waitForText(medical, '离线 mock（仅测试/演示）');
    check('医护登录进入工作台并显示共享患者数', (await medical.getByText('可见患者').count()) > 0);
    check('医护工作台显示 AI 网关已连接（mock 模式，浏览器不直接调用模型）', (await medical.getByText('离线 mock（仅测试/演示）').count()) > 0);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '09-medical-home.png'), fullPage: true });
    await medical.getByRole('link', { name: /查看患者/ }).click();
    await medical.waitForURL('**/workbench/patients', { timeout: 10000 });
    await waitForText(medical, '患者列表');
    await waitForText(medical, '端到端患者');
    check('医护患者列表可见已审核患者', true);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '10-medical-patients.png'), fullPage: true });
    await medical.getByText('端到端患者', { exact: true }).first().click();
    await medical.waitForURL('**/workbench/patients/**', { timeout: 10000 });
    await waitForText(medical, '患者档案');
    await waitForText(medical, '膝关节术后居家康复');
    check('医护可打开患者档案详情', true);
    await medical.getByRole('button', { name: '编辑档案' }).click();
    await medical.getByLabel(/健康概况/).fill('膝关节术后居家康复（医护补充：目前可独立行走，需继续肌力训练）。');
    await medical.getByRole('button', { name: '保存修改' }).click();
    await waitForText(medical, '患者档案已保存');
    await waitForText(medical, '医护补充');
    check('医护可编辑患者档案并保存', true);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '11-medical-patient-detail.png'), fullPage: true });

    // 10b. 临床资料：资料不完整 → 新增评估 → 新增参考方案 → 资料完整 → 更正评估
    await waitForText(medical, '资料不完整');
    check('临床资料初始为不完整：缺评估与参考方案', (await medical.getByText(/尚缺：.*至少一份有效评估/).count()) > 0);
    await medical.getByRole('button', { name: '新增评估' }).click();
    await waitForText(medical, '新增临床评估');
    await medical.getByLabel(/评估来源/).fill('门诊评估（端到端合成）');
    await medical.getByLabel(/健康概况/).fill('端到端评估：脑卒中后居家康复，右侧肢体活动受限。');
    await medical.getByLabel(/功能与活动情况/).fill('坐位平衡可，站立需辅助，右上肢抬举与抓握受限。');
    await medical.getByLabel(/康复目标/).fill('4 周内提高右上肢主动活动与坐站转移能力，降低跌倒风险。');
    await medical.getByLabel(/禁忌 \/ 注意事项/).fill('训练需家属陪同；出现头晕、胸闷或明显不适立即停止并联系医护。');
    await medical.getByLabel(/补充备注/).fill('端到端测试评估记录（合成）');
    await medical.getByRole('button', { name: '保存评估' }).click();
    await waitForText(medical, '评估已保存');
    await waitForText(medical, '当前有效');
    await waitForText(medical, '有效评估 1 份');
    check('医护新增评估成功，当前有效评估 1 份', (await medical.getByText('门诊评估（端到端合成）').count()) > 0);
    await waitForText(medical, '资料不完整');
    check('仅新增评估后仍缺参考方案，资料未判定完整', (await medical.getByText(/尚缺：.*至少一份参考方案/).count()) > 0);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '11b-medical-assessment-created.png'), fullPage: true });

    await medical.getByRole('button', { name: '新增参考方案' }).click();
    await waitForText(medical, '新增参考方案');
    await medical.getByLabel(/参考方案标题/).fill('脑卒中后居家功能训练参考方案（端到端合成）');
    await medical.getByLabel(/方案来源/).fill('康复医学科参考方案（端到端合成）');
    await medical.getByLabel(/适用目标/).fill('改善右上肢活动、坐站转移与日常生活活动参与。');
    await medical.getByLabel(/建议活动/).fill('坐位上肢抬举与抓握练习；辅助下坐站转移；家属陪同下短距离步行。');
    await medical.getByLabel(/建议频次/).fill('每日 1 次，每周 5 天');
    await medical.getByLabel(/建议时长/).fill('每次约 20–30 分钟');
    await medical.getByLabel(/建议强度/).fill('低至中等强度，动作质量优先');
    await medical.getByLabel(/^注意事项/).fill('需家属陪同；头晕、胸闷或明显不适立即停止并联系医护。');
    await medical.getByLabel(/附件名称/).fill('端到端参考方案摘要（合成）.pdf');
    await medical.getByRole('button', { name: '保存参考方案' }).click();
    await waitForText(medical, '参考方案已保存');
    await waitForText(medical, '资料完整');
    await waitForText(medical, '有效参考方案 1 份');
    check('新增参考方案后资料完整性通过（资料完整）', (await medical.getByText(/AI 与人工草案将在后续切片接入/).count()) > 0);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '11c-medical-readiness-ready.png'), fullPage: true });

    await medical.getByRole('button', { name: /更正评估/ }).click();
    await waitForText(medical, '更正临床评估');
    await medical.getByLabel(/健康概况/).fill('端到端评估（医护更正补充）：目前可独立行走，需继续肌力训练。');
    await medical.getByLabel(/更正原因/).fill('补充功能变化与当前行走能力');
    await medical.getByRole('button', { name: '保存更正' }).click();
    await waitForText(medical, '评估更正已保存');
    await waitForText(medical, /历史版本（1 份/);
    check('更正评估生成新当前版本并保留历史版本', (await medical.getByText('当前有效').count()) > 0 && (await medical.getByText(/历史版本（1 份/).count()) > 0);
    await medical.screenshot({ path: path.join(ARTIFACT_DIR, '11d-medical-assessment-corrected.png'), fullPage: true });

    // 11. 患者能看到医护修改后的健康概况
    await gotoAndSettle(patient, '/app/profile');
    await waitForText(patient, '医护补充');
    check('医护修改对患者可见', true);
    await gotoAndSettle(patient, '/app/clinical');
    await waitForText(patient, '评估与方案');
    await waitForText(patient, '端到端评估（医护更正补充）');
    await waitForText(patient, '脑卒中后居家功能训练参考方案（端到端合成）');
    check('患者端只读展示当前有效评估（更正后的版本）与参考方案', (await patient.getByText('历史版本').count()) === 0);
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '11e-patient-clinical.png'), fullPage: true });

    // 12. 管理员按正常状态查询、停用患者 → 患者会话失效且不能登录
    await gotoAndSettle(admin, '/admin/accounts');
    await admin.getByLabel('账号状态').selectOption('active');
    await waitForText(admin, 'e2e_patient');
    await admin.getByRole('button', { name: '停用 e2e_patient' }).click();
    await waitForText(admin, '已停用 e2e_patient');
    check('管理员可停用正常账号', true);
    await gotoAndSettle(patient, '/app/home');
    await patient.waitForURL('**/login', { timeout: 10000 });
    check('被停用账号的旧会话立即失效并回到登录页', true);
    await login(patient, 'e2e_patient', 'Patient@123');
    await waitForText(patient, '账号已停用');
    check('停用账号登录被拒并提示已停用', (await patient.getByRole('alert').innerText()).includes('已停用'));
    await patient.screenshot({ path: path.join(ARTIFACT_DIR, '12-disabled-login.png'), fullPage: true });

    // 13. 管理员启用患者 → 重新登录；再重置密码 → 旧密码失效、临时密码可登录
    await gotoAndSettle(admin, '/admin/accounts');
    await admin.getByLabel('账号状态').selectOption('disabled');
    await waitForText(admin, 'e2e_patient');
    await admin.getByRole('button', { name: '启用 e2e_patient' }).click();
    await waitForText(admin, '已启用 e2e_patient');
    check('管理员可重新启用账号', true);
    await gotoAndSettle(admin, '/admin/accounts');
    await admin.getByLabel('账号状态').selectOption('active');
    await waitForText(admin, 'e2e_patient');
    await admin.getByRole('button', { name: '重置 e2e_patient 的密码' }).click();
    await waitForText(admin, '临时密码（只显示一次）');
    const tempPassword = (await admin.locator('[role="dialog"] code').innerText()).trim();
    check('管理员重置密码后显示一次性临时密码', tempPassword.length >= 8);
    await admin.screenshot({ path: path.join(ARTIFACT_DIR, '13-reset-password-modal.png'), fullPage: true });
    await admin.getByRole('button', { name: '我已记录，关闭' }).click();
    await gotoAndSettle(patient, '/app/home');
    await patient.waitForURL('**/login', { timeout: 10000 });
    await login(patient, 'e2e_patient', 'Patient@123');
    await waitForText(patient, '用户名或密码错误');
    check('重置密码后旧密码不能登录', true);
    await login(patient, 'e2e_patient', tempPassword);
    await patient.waitForURL('**/app/home', { timeout: 10000 });
    await waitForText(patient, '你好，端到端家属');
    check('使用临时密码可登录', true);

    // 14. 管理员拒绝另一个待审账号
    const rejectCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const rejectPage = await rejectCtx.newPage();
    attachErrorCollectors(rejectPage, errors);
    await register(rejectPage, {
      role: 'medical',
      username: 'e2e_reject',
      displayName: '待拒绝医护',
      title: '护理人员',
      password: 'Medical@123',
    });
    await waitForText(rejectPage, '等待管理员审核');
    await gotoAndSettle(admin, '/admin/accounts');
    await waitForText(admin, 'e2e_reject');
    await admin.getByRole('button', { name: '拒绝 e2e_reject 的注册申请' }).click();
    await waitForText(admin, '拒绝 e2e_reject 的注册申请');
    await admin.getByLabel(/拒绝原因/).fill('注册信息不完整，请补充后重新申请');
    await admin.getByRole('button', { name: '确认拒绝' }).click();
    await waitForText(admin, '已拒绝 e2e_reject 的注册申请');
    check('管理员拒绝待审账号并填写原因', true);
    await login(rejectPage, 'e2e_reject', 'Medical@123');
    await waitForText(rejectPage, '审核未通过');
    check('被拒绝账号登录被拒并提示审核未通过', true);
    await rejectCtx.close();

    // 15. 管理员不能进入临床/患者端；患者不能进入管理端；医护不能进入管理端
    await gotoAndSettle(admin, '/workbench');
    await admin.waitForURL('**/admin/accounts', { timeout: 10000 });
    check('管理员访问医护工作台被重定向回管理员入口', true);
    await gotoAndSettle(patient, '/admin/accounts');
    await patient.waitForURL('**/app/home', { timeout: 10000 });
    check('患者访问管理员后台被重定向回患者首页', true);
    await gotoAndSettle(medical, '/admin/accounts');
    await medical.waitForURL('**/workbench', { timeout: 10000 });
    check('医护访问管理员后台被重定向回医护工作台', true);

    // 16. 移动视口
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const mobile = await mobileCtx.newPage();
    attachErrorCollectors(mobile, errors);
    await login(mobile, 'e2e_patient', tempPassword);
    await mobile.waitForURL('**/app/home', { timeout: 10000 });
    await waitForText(mobile, '你好，端到端家属');
    const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('手机视口（390×844）患者首页无横向滚动', overflow <= 1, `overflow=${overflow}px`);
    await mobile.screenshot({ path: path.join(ARTIFACT_DIR, '14-mobile-patient-home.png'), fullPage: true });
    await mobileCtx.close();

    // 17. 控制台错误
    check('所有页面无未解释的 pageerror / console error', errors.length === 0, errors.slice(0, 3).join(' | '));

    await adminCtx.close();
    await patientCtx.close();
    await medicalCtx.close();

    const failed = checks.filter((c) => !c.ok);
    console.log(`\nE2E ${failed.length === 0 ? 'PASSED' : 'FAILED'} — ${checks.length - failed.length}/${checks.length} checks`);
    if (failed.length > 0) {
      console.log('失败项：');
      for (const f of failed) console.log(` - ${f.name}${f.detail ? `：${f.detail}` : ''}`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('\nE2E 运行异常：', err);
    console.error('后端日志尾部：\n', backend.getLog?.().slice(-3000));
    console.error('前端日志尾部：\n', vite.getLog?.().slice(-2000));
    console.error('LLM 网关日志尾部：\n', llmGateway.getLog?.().slice(-1000));
    process.exitCode = 1;
  } finally {
    try {
      await browser?.close();
    } catch {
      // ignore
    }
    killTree(vite);
    killTree(backend);
    killTree(llmGateway);
    await sleep(500);
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

await main();
