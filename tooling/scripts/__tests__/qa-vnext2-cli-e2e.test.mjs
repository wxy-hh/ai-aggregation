import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// 相对测试文件解析被测 CLI（而非 process.cwd()），使该套件在隔离/变异验证下真正钉住 cli.mjs 本身
const CLI_PATH = fileURLToPath(new URL('../qa/cli.mjs', import.meta.url));

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function runCli(cwd, args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { cwd, encoding: 'utf8' });
}

test('vNext2-CLI-E2E: 真实 CLI 端到端闭环（init → check → review → seal → ship 微复核 → 人类裁决 → READY）', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-e2e-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function price(n: number) { return n * 2; }\n');
  await fs.writeFile(path.join(root, 'src/index.ts'), 'import { price } from "./app.ts";\nexport default function main() { return price(2); }\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);

  const fRel = '.scratch/e2e-demo';
  const fAbs = path.join(root, fRel);
  await fs.mkdir(fAbs, { recursive: true });
  await fs.writeFile(path.join(fAbs, 'spec.md'), '# E2E Demo\n## 交付命令\n构建豁免：E2E 沙箱\n```bash\nnode -e "console.log(\'shipped\')"\n```\n');

  assert.equal(runCli(root, ['init', fRel, '--', 'src']).status, 0);
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function price(n: number) { return n > 0 ? n * 2 : 0; }\n');

  const chk1 = runCli(root, ['check', fRel, '--run', 'unit', '--', process.execPath, '-e', 'console.log("ok")']);
  assert.equal(chk1.status, 0, chk1.stderr);

  const rev = runCli(root, ['review', fRel]);
  assert.equal(rev.status, 0, rev.stderr);
  const pkg = JSON.parse(rev.stdout);

  await fs.writeFile(path.join(fAbs, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid: pkg.codeTreeOid,
    checkedScope: ['src/app.ts'],
    adrChecks: [],
    findings: [{
      id: 'HR-1',
      severity: 'high-risk',
      verificationMode: 'targeted-micro-review',
      category: '边界确认',
      path: 'src/app.ts',
      invariant: 'n<=0 归零',
      evidence: '需要确认负数输入策略',
    }],
    optionalSuggestions: [],
  }));

  const seal = runCli(root, ['review', fRel, '--seal', '--nonce', pkg.nonce, '--host', 'cli-e2e']);
  assert.equal(seal.status, 0, seal.stderr);

  // 修复并 check
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function price(n: number) { return n >= 0 ? n * 2 : 0; }\n');
  assert.equal(runCli(root, ['check', fRel]).status, 0);

  // ship 第 1 次：退出码 2（NEEDS_MICRO_REVIEW）
  const ship1 = runCli(root, ['ship', fRel, '--skip-env-probe']);
  assert.equal(ship1.status, 2);
  const ship1Out = JSON.parse(ship1.stdout);
  assert.equal(ship1Out.status, 'NEEDS_MICRO_REVIEW');

  // 封存微复核为 unresolved -> ship 产出 NEEDS_HUMAN_DECISION（退出码 2）
  const sealMicro = runCli(root, [
    'ship', fRel, '--seal-micro', 'HR-1', '--nonce', ship1Out.microPending[0].nonce,
    '--host', 'micro-bot', '--verdict', 'unresolved', '--reason', '0 值边界需人拍板',
  ]);
  assert.equal(sealMicro.status, 0, sealMicro.stderr);

  const ship2 = runCli(root, ['ship', fRel, '--skip-env-probe']);
  assert.equal(ship2.status, 2);
  assert.equal(JSON.parse(ship2.stdout).status, 'NEEDS_HUMAN_DECISION');

  // 人类终审裁决 -> verdict 升为 READY，退出码 0
  const human = runCli(root, ['ship', fRel, '--accept-human', 'HR-1', '--decision', 'accept', '--reason', '确认 >=0']);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(JSON.parse(human.stdout).verdict, 'READY');
});

test('vNext2-CLI-E2E-2(P0-11, P0-4, P0-6): 布尔标志前置解析、--run browser-main 及 --decision reject 退出 1', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-e2e2-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function keep(n: number) { return n * 2; }\nexport function removeMe() { return 0; }\n');
  await fs.writeFile(path.join(root, 'src/index.ts'), 'import { keep } from "./app.ts";\nexport default () => keep(1);\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);

  // 制造脏改动后前置 --accept-dirty 测试布尔开关不吞掉 featureDir
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function keep(n: number) { return n * 3; }\nexport function removeMe() { return 0; }\n');
  const fRel = '.scratch/flag-e2e';
  const fAbs = path.join(root, fRel);
  await fs.mkdir(fAbs, { recursive: true });
  await fs.writeFile(path.join(fAbs, 'spec.md'), '# Flag E2E\n## 交付命令\n构建豁免：CLI E2E\n```bash\nnode -e "console.log(1)"\n```\n');

  const initRes = runCli(root, ['init', '--accept-dirty', fRel, '--', 'src']);
  assert.equal(initRes.status, 0, initRes.stderr);

  const chk = runCli(root, ['check', fRel, '--run', 'browser-main', '--', process.execPath, '-e', 'console.log("ok")']);
  assert.equal(chk.status, 0, chk.stderr);
  const st = JSON.parse(await fs.readFile(path.join(fAbs, '_qa/state.json'), 'utf8'));
  assert.equal(st.commands['browser-main'].latest.kind, 'browser');

  const rev = runCli(root, ['review', fRel]);
  assert.equal(rev.status, 0, rev.stderr);
  const pkg = JSON.parse(rev.stdout);
  await fs.writeFile(path.join(fAbs, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid: pkg.codeTreeOid,
    checkedScope: ['src/app.ts'],
    adrChecks: [],
    findings: [
      { id: 'F-DEL', severity: 'blocking', verificationMode: 'browser-probe', category: '死代码', path: 'src/app.ts', invariant: '删除 removeMe', evidence: 'dead' },
      { id: 'HR-1', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '边界', path: 'src/app.ts', invariant: '确认乘法倍数', evidence: 'ev' },
    ],
  }));
  assert.equal(runCli(root, ['review', '--seal', fRel, '--nonce', pkg.nonce, '--host', 'cli-e2e']).status, 0);

  // 通过纯删除 removeMe 修复 F-DEL，并按文档命令重跑 browser-main
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function keep(n: number) { return n * 3; }\n');
  assert.equal(runCli(root, ['check', fRel, '--run', 'browser-main', '--', process.execPath, '-e', 'console.log("PASS F-DEL: ok")']).status, 0);

  const ship1 = runCli(root, ['ship', '--skip-env-probe', fRel]);
  assert.equal(ship1.status, 2);
  const ship1Out = JSON.parse(ship1.stdout);
  assert.equal(ship1Out.fixVerifications[0].status, 'VERIFIED');

  assert.equal(runCli(root, [
    'ship', fRel, '--seal-micro', 'HR-1', '--nonce', ship1Out.microPending[0].nonce,
    '--host', 'micro-bot', '--verdict', 'unresolved', '--reason', '需要人拒绝',
  ]).status, 0);

  const ship2 = runCli(root, ['ship', '--skip-env-probe', fRel]);
  assert.equal(ship2.status, 2);

  const rej = runCli(root, ['ship', fRel, '--accept-human', 'HR-1', '--decision', 'reject', '--reason', '存在风险拒绝合入']);
  assert.equal(rej.status, 1, 'reject 裁决必须返回非零退出码 1');
  assert.equal(JSON.parse(rej.stdout).verdict, 'BLOCKED');
});

test('vNext2-CLI-E2E-3(B1): --and-run 缺省按 browser 严格校验，显式 --kind check 才放行', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-e2e3-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function price(n: number) { return n * 2; }\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);

  const mkFeature = async (name) => {
    const fRel = `.scratch/${name}`;
    await fs.mkdir(path.join(root, fRel), { recursive: true });
    await fs.writeFile(path.join(root, fRel, 'spec.md'), `# ${name}\n## 交付命令\n构建豁免：CLI E2E\n\`\`\`bash\nnode -e "console.log(1)"\n\`\`\`\n`);
    return fRel;
  };
  const silentFail = 'console.log("[TC-2] FAIL 触控热区 16x16")';

  // 1) --and-run 缺省 kind：必须按 browser 严格校验并让 check 转红
  const f1 = await mkFeature('and-run-default');
  assert.equal(runCli(root, ['init', f1, '--', 'src']).status, 0);
  await fs.writeFile(path.join(root, 'src/app.ts'), 'export function price(n: number) { return n * 3; }\n');
  const chk1 = runCli(root, ['check', f1, '--run', 'unit', '--', process.execPath, '-e', 'console.log("ok")', '--and-run', 'e2e-probe', '--', process.execPath, '-e', silentFail]);
  assert.equal(chk1.status, 1, 'and-run 静默 FAIL 必须让 check 转红');
  const st1 = JSON.parse(await fs.readFile(path.join(root, f1, '_qa/state.json'), 'utf8'));
  assert.equal(st1.commands['e2e-probe'].latest.kind, 'browser');
  assert.equal(st1.commands['e2e-probe'].latest.exitCode, 1);

  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'after part1']);

  // 2) 显式 --kind check：按普通命令登记，不套浏览器守卫
  const f2 = await mkFeature('and-run-check');
  assert.equal(runCli(root, ['init', f2, '--', 'src']).status, 0);
  const chk2 = runCli(root, ['check', f2, '--run', 'unit', '--', process.execPath, '-e', 'console.log("ok")', '--and-run', 'lintish', '--kind', 'check', '--', process.execPath, '-e', silentFail]);
  assert.equal(chk2.status, 0, chk2.stderr);
  const st2 = JSON.parse(await fs.readFile(path.join(root, f2, '_qa/state.json'), 'utf8'));
  assert.equal(st2.commands.lintish.latest.kind, 'check');
  assert.equal(st2.commands.lintish.latest.exitCode, 0);

  // 3) --and-run 缺少命令体：必须报清晰参数错误而非底层 TypeError
  const emptyAndRun = runCli(root, ['check', f2, '--run', 'unit', '--', process.execPath, '-e', 'console.log("ok")', '--and-run', 'empty-probe', '--']);
  assert.notEqual(emptyAndRun.status, 0);
  assert.match(emptyAndRun.stderr, /--and-run <label> 必须在 -- 之后提供要执行的命令/);
});
