/**
 * 阶段 5 探针的前置登录准备脚本（在探针脚本外运行）：
 * 通过真实注册 + 登录表单取得会话 Cookie，并把浏览器 storageState 落到本地 _qa 目录。
 * 正式探针脚本只读取该 storageState（由应用自身刷新令牌恢复会话），不在探针内登录、写库或注入 Cookie。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = '/Users/weixiaoyu/Desktop/practice/AI-aggregation';
const require = createRequire(path.join(ROOT, 'package.json'));
const { chromium } = require('playwright');

const BASE_URL = process.env.QA_WEB_URL || 'http://localhost:3032';
const ACCOUNT_FILE = path.join(ROOT, '.scratch/chat-retrieval-scope-retry/_qa/qa-account.json');
const STATE_FILE = path.join(ROOT, '.scratch/chat-retrieval-scope-retry/_qa/browser-storage-state.json');

const password = 'QaGroup3Pass2026!';
let account = null;
if (fs.existsSync(ACCOUNT_FILE)) {
  account = JSON.parse(fs.readFileSync(ACCOUNT_FILE, 'utf8'));
} else {
  account = { username: `qa_g3_${Date.now().toString(36)}`.slice(0, 28), password };
}

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  // 优先直接真实登录（已注册过）；首次不存在时走注册接口后登录
  await page.goto(`${BASE_URL}/login?logout=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#login-username', { timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.fill('#login-username', account.username);
  await page.fill('#login-password', account.password);
  const loginRespPromise = page.waitForResponse((r) => r.url().includes('/api/auth/login'), { timeout: 30_000 });
  await page.click('button[type="submit"]');
  let loginResp = await loginRespPromise;

  if (loginResp.status() === 401) {
    const regResp = await page.request.post(`${BASE_URL}/api/auth/register`, {
      data: { username: account.username, password: account.password },
    });
    if (!regResp.ok()) {
      throw new Error(`注册失败: ${regResp.status()} ${await regResp.text()}`);
    }
    await page.goto(`${BASE_URL}/login?logout=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#login-username', { timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', account.password);
    const retryPromise = page.waitForResponse((r) => r.url().includes('/api/auth/login'), { timeout: 30_000 });
    await page.click('button[type="submit"]');
    loginResp = await retryPromise;
  }

  if (loginResp.status() !== 200) {
    throw new Error(`登录失败: ${loginResp.status()} ${await loginResp.text()}`);
  }
  await page.waitForURL((url) => !new URL(url).pathname.startsWith('/login'), { timeout: 30_000 });
  await page.waitForTimeout(1200);

  fs.writeFileSync(ACCOUNT_FILE, JSON.stringify(account), { mode: 0o600 });
  await context.storageState({ path: STATE_FILE });
  fs.chmodSync(STATE_FILE, 0o600);
  console.log(`登录准备完成：storageState 已写入 ${STATE_FILE}`);
} finally {
  await browser.close();
}
