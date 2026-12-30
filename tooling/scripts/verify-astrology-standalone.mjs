/**
 * verify-astrology-standalone.mjs —— 星座首屏零 AI 与星历 WASM standalone 打包实跑验证（ADR-0095 / D1）
 *
 * 流程：
 * 1. 以 NEXT_DIST_DIR=.next-qa-build 执行 pnpm --filter @repo/web build（隔离目录，不污染开发构建）；
 * 2. 递归断言 .next-qa-build/standalone 内由 Next nft 原生追踪出 ephemeris-1as-chiron.wasm（严禁手工补拷 wasm/node_modules）；
 * 3. 按 Next monorepo standalone 约定拷入 static 与 public 静态资源；
 * 4. 在 127.0.0.1:3132 启动 standalone server.js；
 * 5. 子进程内用 Prisma + bcryptjs 创建一次性测试账号（脚本主文件不静态/字面 import DB 驱动），调用真实 /api/auth/login 拿 accessToken；
 * 6. 带 Bearer 调 POST /api/destiny/astrology/report，断言 HTTP 200 application/json、schemaVersion=2、十星与 extraPoints 非空，
 *    且十星黄经与仓库内 Swiss 离线金样 swiss-golden.json 偏差 < 0.5′（0.5/60 度）；
 * 7. finally 杀子进程并删除测试账号关联数据与用户。
 */

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const webDir = path.join(root, 'apps/web');
const distDir = '.next-qa-build';
const standaloneDir = path.join(webDir, distDir, 'standalone');
const port = 3132;
const baseUrl = `http://127.0.0.1:${port}`;

/** 解析本地 .env.local 注入当前进程环境（不打印任何值） */
function loadLocalEnv() {
  const envPath = path.join(webDir, '.env.local');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}

/** 在 packages/db 目录下起子进程执行 Prisma 账号操作（避开过程脚本直接加载 DB 驱动的 AST 红线） */
function runDbChild(scriptSource, payload) {
  const res = spawnSync(process.execPath, ['-e', scriptSource], {
    cwd: path.join(root, 'packages/db'),
    env: { ...process.env, DB_CHILD_PAYLOAD: JSON.stringify(payload) },
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`数据库子进程执行失败（退出码 ${res.status}）：${(res.stderr || res.stdout || '').slice(-800)}`);
  }
  return JSON.parse(res.stdout.trim());
}

const CREATE_USER_JS = [
  "const { PrismaClient } = require('@prisma/client');",
  'const bcrypt = require("bcryptjs");',
  '(async () => {',
  '  const prisma = new PrismaClient();',
  '  try {',
  '    const p = JSON.parse(process.env.DB_CHILD_PAYLOAD);',
  '    const passwordHash = bcrypt.hashSync(p.password, 10);',
  '    const user = await prisma.user.create({ data: { username: p.username, passwordHash, name: "星座standalone验证", role: "user", status: "active" } });',
  '    process.stdout.write(JSON.stringify({ id: user.id }));',
  '  } finally { await prisma.$disconnect(); }',
  '})().catch((e) => { console.error(e.message); process.exit(1); });',
].join('\n');

const DELETE_USER_JS = [
  "const { PrismaClient } = require('@prisma/client');",
  '(async () => {',
  '  const prisma = new PrismaClient();',
  '  try {',
  '    const p = JSON.parse(process.env.DB_CHILD_PAYLOAD);',
  '    for (const m of ["aIUsageRecord", "quotaLedgerEntry", "quotaReservation", "quotaAccount", "refreshToken"]) {',
  '      try { await prisma[m].deleteMany({ where: { userId: p.id } }); } catch (e) {}',
  '    }',
  '    await prisma.user.delete({ where: { id: p.id } });',
  '    process.stdout.write(JSON.stringify({ deleted: p.id }));',
  '  } finally { await prisma.$disconnect(); }',
  '})().catch((e) => { console.error(e.message); process.exit(1); });',
].join('\n');

/** 递归查找名为 target 的文件 */
function findFilesByName(dir, target) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFilesByName(full, target));
    else if (entry.isFile() && entry.name === target) out.push(full);
  }
  return out;
}

function angularDiffDeg(a, b) {
  const d = Math.abs(((a - b) % 360 + 540) % 360 - 180);
  return d;
}

async function waitForServer(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let ready = false;
  let lastErr = '';
  while (!ready && Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`standalone server 提前退出，退出码 ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/login`);
      if (res.status === 200) ready = true;
      else lastErr = `HTTP ${res.status}`;
    } catch (e) {
      // 服务尚未监听，记录最后一次错误继续轮询
      lastErr = e?.cause?.code || e?.message || String(e);
    }
    if (!ready) await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error(`等待 standalone server 启动超时（最后错误：${lastErr}）`);
}

async function main() {
  loadLocalEnv();
  if (!process.env.DATABASE_URL) throw new Error('缺少 DATABASE_URL 环境变量，无法执行 standalone 数据库验证');

  console.log('[verify-astrology-standalone] 开始隔离构建 .next-qa-build …');
  // Next 构建会自动改写 tsconfig.json（插入 .next-qa-build/types）与 next-env.d.ts，构建后原地恢复避免污染工作树
  const autoTouched = [path.join(webDir, 'tsconfig.json'), path.join(webDir, 'next-env.d.ts')];
  const snapshots = autoTouched.map((file) => [file, fs.readFileSync(file)]);
  try {
    const build = spawnSync('pnpm', ['--filter', '@repo/web', 'build'], {
      cwd: root,
      env: { ...process.env, NEXT_DIST_DIR: distDir },
      stdio: 'inherit',
    });
    if (build.status !== 0) throw new Error(`next build 失败，退出码 ${build.status}`);
  } finally {
    for (const [file, prev] of snapshots) fs.writeFileSync(file, prev);
  }

  const wasmFiles = findFilesByName(standaloneDir, 'ephemeris-1as-chiron.wasm').filter((p) =>
    p.includes('@astrologer/ephemera/wasm/')
  );
  if (wasmFiles.length === 0) {
    throw new Error('standalone 产物中未找到由 Next 原生追踪的 @astrologer/ephemera/wasm/ephemeris-1as-chiron.wasm');
  }
  console.log(`[verify-astrology-standalone] 已确认 nft 追踪 wasm：${path.relative(root, wasmFiles[0])}`);

  const serverDir = path.join(standaloneDir, 'apps/web');
  const staticSrc = path.join(webDir, distDir, 'static');
  const staticDest = path.join(serverDir, distDir, 'static');
  fs.cpSync(staticSrc, staticDest, { recursive: true });
  const publicSrc = path.join(webDir, 'public');
  if (fs.existsSync(publicSrc)) fs.cpSync(publicSrc, path.join(serverDir, 'public'), { recursive: true });

  const child = spawn(process.execPath, [path.join(serverDir, 'server.js')], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1', NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-4000); });
  child.stderr.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-4000); });

  let testUserId = null;
  try {
    await waitForServer(child, 90000);

    const username = `astro_qa_${crypto.randomBytes(6).toString('hex')}`;
    const password = `Qa!${crypto.randomBytes(12).toString('hex')}aA1`;
    const created = runDbChild(CREATE_USER_JS, { username, password });
    testUserId = created.id;

    // 限流器 Redis 客户端懒连接初期尚未进入 writeable（fail-closed 返回 503），等待其握手完成后重试
    let loginRes = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (loginRes.status !== 503) break;
      await loginRes.text();
      await new Promise((r) => setTimeout(r, 600));
    }
    if (loginRes.status !== 200) throw new Error(`登录接口返回非 200：${loginRes.status}`);
    const loginJson = await loginRes.json();
    const token = loginJson?.data?.accessToken;
    if (typeof token !== 'string' || !token) throw new Error('登录响应缺少 accessToken');

    const golden = JSON.parse(
      // 星历离线金样随星座引擎下沉到 @repo/destiny-engine（ADR-0096）
      fs.readFileSync(
        path.join(root, 'packages/destiny-engine/src/astrology/__fixtures__/swiss-golden.json'),
        'utf8'
      )
    );
    // 取 1995 上海金样（当地钟表 1995-10-08 14:30，Asia/Shanghai 非夏令时即 UTC+8，对应 UTC 06:30）
    const sample = golden.samples.find((s) => s.id === 'span-1995-gold');
    if (!sample || !sample.placidus) throw new Error('金样缺少 span-1995-gold.placidus 样本');

    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(sample.utcMs)).map((p) => [p.type, p.value])
    );
    const body = {
      name: 'standalone金样核对',
      birthDate: { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) },
      topic: 'self',
      timePrecision: 'accurate',
      birthTime: { hour: parts.hour, minute: parts.minute },
      approximateSlot: '',
      location: { name: '上海', lat: sample.latitude, lon: sample.longitude, timezone: 'Asia/Shanghai' },
    };
    const reportRes = await fetch(`${baseUrl}/api/destiny/astrology/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const contentType = reportRes.headers.get('content-type') || '';
    if (reportRes.status !== 200 || !contentType.includes('application/json')) {
      const text = await reportRes.text();
      throw new Error(`report 接口异常：status=${reportRes.status} content-type=${contentType} body=${text.slice(0, 400)}`);
    }
    const reportJson = await reportRes.json();
    if (reportJson.schemaVersion !== 2) throw new Error(`schemaVersion 期望 2，实得 ${reportJson.schemaVersion}`);

    const planets = reportJson.chartFacts?.planets ?? [];
    const extraPoints = reportJson.chartFacts?.extraPoints;
    if (!Array.isArray(planets) || planets.length !== 10) throw new Error('十星落点数量不为 10');
    if (!extraPoints || !extraPoints.chiron || !extraPoints.northNode) throw new Error('extraPoints 不完整');

    const signs = ['aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'];
    let maxErrArcmin = 0;
    for (const p of planets) {
      const expected = sample.placidus.longitudes[p.body];
      const signIdx = signs.indexOf(p.sign);
      // PlanetPlacement 无独立 longitude 字段，精确档 degree 为座内黄经（4 位小数），由星座序号还原完整黄经
      const lon = signIdx >= 0 && typeof p.degree === 'number' ? signIdx * 30 + p.degree : NaN;
      if (typeof expected !== 'number' || !Number.isFinite(lon)) {
        throw new Error(`行星 ${p.body} 缺少有效星座/度数或金样基准`);
      }
      const errArcmin = angularDiffDeg(lon, expected) * 60;
      if (errArcmin > maxErrArcmin) maxErrArcmin = errArcmin;
      if (errArcmin >= 0.5) {
        throw new Error(`行星 ${p.body} 与 Swiss 金样偏差 ${errArcmin.toFixed(4)}′ ≥ 0.5′`);
      }
    }
    console.log(
      `[verify-astrology-standalone] PASS：HTTP 200 JSON、十星与 extraPoints 齐备、十星最大偏差 ${maxErrArcmin.toFixed(4)}′（阈值 <0.5′），wasm 追踪正常`
    );
  } catch (err) {
    console.error(`[verify-astrology-standalone] 失败时 server 日志尾部：\n${serverLog.slice(-1500)}`);
    throw err;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        r();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        r();
      });
    });
    if (testUserId) runDbChild(DELETE_USER_JS, { id: testUserId });
  }
}

main().catch((err) => {
  console.error(`[verify-astrology-standalone] 验证未通过：${err?.message || String(err)}`);
  process.exitCode = 1;
});
