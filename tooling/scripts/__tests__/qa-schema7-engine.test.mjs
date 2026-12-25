import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const engineDir = path.join(repoRoot, 'tooling/scripts/qa');
const cliPath = path.join(engineDir, 'cli.mjs');

async function loadEngine() {
  const reviewOnce = await import(pathToFileURL(path.join(engineDir, 'review-once.mjs')).href);
  return { reviewOnce };
}

function runCli(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout }));
  });
}

async function makeTempRepo() {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-s7-'));
  const init = await runGit(root, ['init', '-q']);
  assert.equal(init.exitCode, 0);
  return root;
}

/** 写入带合法 receiptSha256 的回执，直接驱动真实 CLI 的 --accept-human 分支 */
async function writePendingReceipt(featureDir, extra = {}) {
  const { reviewOnce } = await loadEngine();
  const receipt = {
    schemaVersion: 7,
    sequence: 1,
    finalCodeTreeOid: 'a'.repeat(40),
    finalRuntimeDepsOid: 'b'.repeat(40),
    reviewCodeTreeOid: 'a'.repeat(40),
    fixVerifications: [],
    deliveries: [{ command: 'pnpm test', exitCode: 0, durationMs: 10, log: '_qa/logs/d.log' }],
    unresolvedForHuman: [
      { id: 'SUPPRESS:a.ts', path: 'a.ts', reason: '等价变异 1' },
      { id: 'SUPPRESS:b.ts', path: 'b.ts', reason: '等价变异 2' },
    ],
    humanDecisions: [],
    verdict: 'NEEDS_HUMAN_DECISION',
    shippedAt: new Date().toISOString(),
    ...extra,
  };
  receipt.receiptSha256 = reviewOnce.computeReceiptDigest(receipt);
  await mkdir(path.join(featureDir, '_qa'), { recursive: true });
  await writeFile(path.join(featureDir, 'ship-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test('建议1：--accept-human 部分签章返回 exit 2（待人工），全部签完返回 exit 0，reject 返回 exit 1', async () => {
  const root = await makeTempRepo();
  const featureRel = '.scratch/s7-human';
  await writePendingReceipt(path.join(root, featureRel));

  const first = await runCli(root, ['ship', featureRel, '--accept-human', 'SUPPRESS:a.ts', '--decision', 'accept', '--reason', '确认等价']);
  assert.equal(first.exitCode, 2, `未签完应返回 2（NEEDS_HUMAN_DECISION），实际 stdout=${first.stdout} stderr=${first.stderr}`);
  assert.equal(JSON.parse(first.stdout).verdict, 'NEEDS_HUMAN_DECISION');

  const second = await runCli(root, ['ship', featureRel, '--accept-human', 'SUPPRESS:b.ts', '--decision', 'accept', '--reason', '确认等价']);
  assert.equal(second.exitCode, 0, `全部签完应返回 0（READY），实际 stdout=${second.stdout} stderr=${second.stderr}`);
  assert.equal(JSON.parse(second.stdout).verdict, 'READY');

  const rejectRoot = await makeTempRepo();
  await writePendingReceipt(path.join(rejectRoot, featureRel));
  const rejected = await runCli(rejectRoot, ['ship', featureRel, '--accept-human', 'SUPPRESS:a.ts', '--decision', 'reject', '--reason', '不同意豁免']);
  assert.equal(rejected.exitCode, 1, 'reject 导致 BLOCKED 应返回 1');
  assert.equal(JSON.parse(rejected.stdout).verdict, 'BLOCKED');
});

test('建议1：机器交付命令已失败时，即便签完所有待人工项也返回 exit 1（BLOCKED 不升级为 READY）', async () => {
  const root = await makeTempRepo();
  const featureRel = '.scratch/s7-blocked';
  await writePendingReceipt(path.join(root, featureRel), {
    deliveries: [{ command: 'pnpm test', exitCode: 1, durationMs: 10, log: '_qa/logs/d.log' }],
  });

  const r1 = await runCli(root, ['ship', featureRel, '--accept-human', 'SUPPRESS:a.ts', '--decision', 'accept', '--reason', 'ok']);
  assert.equal(r1.exitCode, 1, '机器门禁已失败时，首次签章后 verdict 立即为 BLOCKED（exit 1），不得误报为待人工 exit 2');
  assert.equal(JSON.parse(r1.stdout).verdict, 'BLOCKED');
  const r2 = await runCli(root, ['ship', featureRel, '--accept-human', 'SUPPRESS:b.ts', '--decision', 'accept', '--reason', 'ok']);
  assert.equal(r2.exitCode, 1);
  assert.equal(JSON.parse(r2.stdout).verdict, 'BLOCKED');
});

test('建议2-A：resolveBuildLockKeys 识别非构建命令、同目录不同写法收敛、--filter 与 --dir 对齐、未命中保守兜底', async () => {
  const { reviewOnce } = await loadEngine();
  assert.equal(typeof reviewOnce.resolveBuildLockKeys, 'function', '应导出 resolveBuildLockKeys');
  const pkgMap = { '@repo/web': 'apps/web', '@repo/worker': 'apps/worker' };

  // 非构建命令返回 null（不进入构建互斥）
  assert.equal(reviewOnce.resolveBuildLockKeys('pnpm test', pkgMap), null);
  assert.equal(reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/web test', pkgMap), null);

  // 同目录不同写法解析到同一个互斥 key
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm --dir apps/web typecheck', pkgMap), ['apps/web']);
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm -C ./apps/web/ build', pkgMap), ['apps/web']);
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('cd apps/web && pnpm build', pkgMap), ['apps/web']);

  // --filter 通过工作区包名映射解析到包目录，与 --dir 互斥
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/web typecheck', pkgMap), ['apps/web']);
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/worker build', pkgMap), ['apps/worker']);
  assert.notDeepEqual(
    reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/web build', pkgMap),
    reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/worker build', pkgMap),
  );

  // 未命中的 --filter（含部分命中部分未命中）与无目录构建命令归入 '@all' 通配组
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm --filter unknown-pkg build', pkgMap), ['@all']);
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm --filter @repo/web --filter unknown-pkg build', pkgMap), ['@all']);
  assert.deepEqual(reviewOnce.resolveBuildLockKeys('pnpm build', pkgMap), ['@all']);
});

test('建议2-A：runDeliveriesWithBuildLocks 同目录串行、跨目录与非构建并发、结果顺序不变', async () => {
  const { reviewOnce } = await loadEngine();
  assert.equal(typeof reviewOnce.runDeliveriesWithBuildLocks, 'function', '应导出 runDeliveriesWithBuildLocks');

  const started = [];
  const gate0 = deferred();
  const started0 = deferred();
  const commands = [
    'pnpm --dir apps/web typecheck', // index 0：先启动并阻塞在 gate0
    'pnpm --dir apps/web build',     // index 1：同目录，必须等 0 完成
    'pnpm --dir apps/worker build',  // index 2：不同目录，应与 0 并发
    'pnpm test',                    // index 3：非构建命令，应与 0 并发
  ];

  const runOne = async (command, i) => {
    started.push(i);
    if (i === 0) { started0.resolve(); await gate0.promise; }
    return { command, exitCode: 0, durationMs: 1, log: `log-${i}` };
  };

  const pending = reviewOnce.runDeliveriesWithBuildLocks(commands, runOne, {
    resolveKeys: (cmd) => reviewOnce.resolveBuildLockKeys(cmd, {}),
  });
  await started0.promise;
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(started.includes(0), '任务 0 应已启动');
  assert.ok(!started.includes(1), '同目录的 apps/web build 不得在 typecheck 未结束时启动');
  assert.ok(started.includes(2), '不同目录的 apps/worker build 应与 apps/web 并发执行');
  assert.ok(started.includes(3), '非构建命令 pnpm test 不应被构建锁阻塞');

  gate0.resolve();
  const results = await pending;
  assert.ok(started.includes(1), '释放后同目录 build 必须执行');
  assert.deepEqual(results.map((r) => r.log), ['log-0', 'log-1', 'log-2', 'log-3'], '返回数组顺序必须与输入顺序一致');
});

test('建议2-A：同目录互斥覆盖 afterDelivery 等清理阶段（基于 ship 原始 runOne 包装语义）', async () => {
  const { reviewOnce } = await loadEngine();
  // 验证当 runOne 内部在 finally 中执行清理时，下一个同 key 任务只会在整个 runOne resolve 后才开始
  const events = [];
  await reviewOnce.runDeliveriesWithBuildLocks(
    ['cd apps/web && pnpm build', 'cd apps/web && pnpm typecheck'],
    async (command, i) => {
      events.push(`begin-${i}`);
      await new Promise((r) => setTimeout(r, 15));
      events.push(`afterDelivery-${i}`);
      return { command, exitCode: 0, durationMs: 15, log: `l${i}` };
    },
    { resolveKeys: (cmd) => reviewOnce.resolveBuildLockKeys(cmd, {}) },
  );
  assert.deepEqual(events, ['begin-0', 'afterDelivery-0', 'begin-1', 'afterDelivery-1']);
});

test('建议2-A：根目录全量构建（@all）会与具体子包构建互斥，不能并发互踩', async () => {
  const { reviewOnce } = await loadEngine();
  const started = [];
  const gate = deferred();
  const gateReady = deferred();

  const pending = reviewOnce.runDeliveriesWithBuildLocks(
    ['pnpm build', 'pnpm --dir apps/web build'],
    async (command, i) => {
      started.push(i);
      if (i === 0) { gateReady.resolve(); await gate.promise; }
      return { command, exitCode: 0, durationMs: 1, log: `l${i}` };
    },
    { resolveKeys: (cmd) => reviewOnce.resolveBuildLockKeys(cmd, { '@repo/web': 'apps/web' }) },
  );
  await gateReady.promise;
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(started, [0], '根目录全量构建未结束时，具体子包构建不得并发启动');
  gate.resolve();
  await pending;
  assert.deepEqual(started, [0, 1]);
});

test('建议2-A 集成：完整跑通 init → check → review --seal → ship，build 与 typecheck 并发不再互踩产物', async () => {
  const root = await makeTempRepo();
  const featureRel = '.scratch/e2e-build-lock';
  const featureAbs = path.join(root, featureRel);

  // 构造最小 pnpm workspace 仓库：基线提交后 init，再改业务文件产生 delta
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'apps/web/.next'), { recursive: true });
  await mkdir(path.join(root, 'tooling/scripts'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'tmp-root', private: true, workspaces: ['apps/*'] }));
  await writeFile(path.join(root, 'src/a.js'), 'export const v = 1;\n');
  await writeFile(path.join(root, 'apps/web/.next/types.json'), '{"ok":true}\n');
  // 模拟最小项目插件：预检命令为空，变异沙箱直接判 killed（exit 0），避免依赖外部 vitest
  await writeFile(path.join(root, 'tooling/scripts/qa-rules.mjs'), [
    'export async function checkCommands() { return []; }',
    'export async function astRules() { return []; }',
    'export async function probeEnvironment() { return { ok: true, checks: [] }; }',
    'export const mutationConfig = { runner: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), resolveTests: async () => [] };',
  ].join('\n'));
  // 构建脚本：启动时删掉 types.json，稍作停顿后重建（复刻 next build 清空 .next）
  await writeFile(path.join(root, 'apps/web/build.mjs'), [
    'import { rmSync, writeFileSync } from "node:fs";',
    'rmSync(".next/types.json", { force: true });',
    'setTimeout(() => { writeFileSync(".next/types.json", "{\\"ok\\":true}\\n"); }, 250);',
    'setTimeout(() => process.exit(0), 350);',
  ].join('\n'));
  // 类型检查脚本：运行期间反复读取 types.json，一旦文件被并发清理立即退出 1
  await writeFile(path.join(root, 'apps/web/typecheck.mjs'), [
    'import { readFileSync, existsSync } from "node:fs";',
    'const started = Date.now();',
    'while (Date.now() - started < 250) {',
    '  if (!existsSync(".next/types.json")) { console.error("missing .next/types.json"); process.exit(1); }',
    '  readFileSync(".next/types.json", "utf8");',
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);',
    '}',
    'process.exit(0);',
  ].join('\n'));

  // 在临时仓库放一份引擎副本，使 cli.mjs 的相对导入与 cwd git root 解耦
  for (const f of ['cli.mjs', 'core-git.mjs', 'falsify.mjs', 'review-once.mjs']) {
    await mkdir(path.join(root, 'tooling/scripts/qa'), { recursive: true });
    await writeFile(path.join(root, 'tooling/scripts/qa', f), await readFile(path.join(engineDir, f)));
  }
  const tmpCli = path.join(root, 'tooling/scripts/qa/cli.mjs');
  const runTmpCli = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [tmpCli, ...args], { cwd: root });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });

  await runGit(root, ['config', 'user.email', 'qa@example.test']);
  await runGit(root, ['config', 'user.name', 'QA']);
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-qm', 'baseline']);

  const initRes = await runTmpCli(['init', featureRel, '--', 'src/a.js']);
  assert.equal(initRes.exitCode, 0, `init 失败：${initRes.stderr}`);

  // init 后修改业务文件产生有效代码 delta
  await writeFile(path.join(root, 'src/a.js'), 'export const v = 2;\n');
  await writeFile(path.join(featureAbs, 'spec.md'), [
    '# E2E',
    '',
    '## 交付命令',
    '',
    '```bash',
    'cd apps/web && node build.mjs',
    'cd apps/web && node typecheck.mjs',
    '```',
    '',
  ].join('\n'));

  const checkRes = await runTmpCli(['check', featureRel, '--skip-mutation']);
  assert.equal(checkRes.exitCode, 0, `check 失败：${checkRes.stdout}\n${checkRes.stderr}`);

  const reviewRes = await runTmpCli(['review', featureRel]);
  assert.equal(reviewRes.exitCode, 0, `review 失败：${reviewRes.stderr}`);
  const nonce = JSON.parse(reviewRes.stdout).nonce;
  const state = JSON.parse(await readFile(path.join(featureAbs, '_qa/state.json'), 'utf8'));
  await writeFile(path.join(featureAbs, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid: state.review.codeTreeOid, checkedScope: [], adrChecks: [], findings: [],
  }));
  const sealRes = await runTmpCli(['review', featureRel, '--seal', '--nonce', nonce, '--host', 'node-test']);
  assert.equal(sealRes.exitCode, 0, `seal 失败：${sealRes.stderr}`);

  const shipRes = await runTmpCli(['ship', featureRel]);
  assert.equal(shipRes.exitCode, 0, `ship 应通过：${shipRes.stdout}\n${shipRes.stderr}`);
  assert.equal(JSON.parse(shipRes.stdout).receipt.verdict, 'READY');
});

test('两份引擎副本（工作区与技能模板）逐字一致', async () => {
  for (const name of ['cli.mjs', 'core-git.mjs', 'falsify.mjs', 'review-once.mjs']) {
    const a = await readFile(path.join(repoRoot, 'tooling/scripts/qa', name), 'utf8');
    const b = await readFile(path.join(repoRoot, '.claude/skills/setup-qa-workflow/templates/scripts/qa', name), 'utf8');
    assert.equal(a, b, `${name} 在工作区与技能模板中不一致`);
  }
});
