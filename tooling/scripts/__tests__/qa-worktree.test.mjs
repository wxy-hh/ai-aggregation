import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ffOnlyReuseDecision, parseWorktreeArgs, runWorktree } from '../qa-worktree.mjs';

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

test('QaWorktree-1: parseWorktreeArgs 与 ffOnlyReuseDecision 契约校验', () => {
  assert.equal(parseWorktreeArgs(['finish', 'demo', '--confirm-word', 'x']).error?.includes('未知选项'), true);
  assert.equal(parseWorktreeArgs(['create', 'demo', '--link-env', '.env.local']).linkEnv, '.env.local');
  assert.equal(ffOnlyReuseDecision({
    priorEvidenceTree: 'a'.repeat(40),
    priorQaArtifactsDigest: 'a'.repeat(40),
    evidenceTree: 'a'.repeat(40),
    qaArtifactsDigest: 'a'.repeat(40),
    greenDeliveryLog: true,
  }).reuse, true);
  assert.equal(ffOnlyReuseDecision({
    priorEvidenceTree: 'a'.repeat(40),
    priorQaArtifactsDigest: 'a'.repeat(40),
    evidenceTree: 'b'.repeat(40),
    qaArtifactsDigest: 'b'.repeat(40),
    greenDeliveryLog: true,
  }).reuse, false);
});

test('QaWorktree-2(P1-1): create → 只读 finish 预演零写 → finish --apply 沿用同 tree 绿灯放行', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-wt-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.writeFile(path.join(root, 'README.md'), '# demo\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);

  runGit(root, ['checkout', '-b', 'feat/demo']);
  await fs.writeFile(path.join(root, 'app.ts'), 'export const v = 1;\n');
  runGit(root, ['add', 'app.ts']);
  runGit(root, ['commit', '-m', 'feat']);
  runGit(root, ['checkout', 'main']);

  const cr = runWorktree(['create', 'demo'], root);
  assert.equal(cr.code, 0, cr.err);
  const wtDir = path.join(path.dirname(root), `${path.basename(root)}-wt-demo`);
  const oid = 'c'.repeat(40);
  await fs.mkdir(path.join(wtDir, '.scratch/demo/_qa/logs'), { recursive: true });
  await fs.writeFile(path.join(wtDir, '.scratch/demo/_qa/state.json'), JSON.stringify({ schemaVersion: 6, lastCheck: { codeTreeOid: oid } }));
  await fs.writeFile(path.join(wtDir, '.scratch/demo/_qa/logs/check.log'), `# qa-run v6\n# codeTreeOid: ${oid}\n# exit: 0\n`);

  // 不带 --apply 只读预演绝不合入
  const dry = runWorktree(['finish', 'demo'], root);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /只读预演/);
  assert.equal(await fs.stat(path.join(root, 'app.ts')).then(() => true).catch(() => false), false);

  // --apply 沿用同 codeTreeOid 绿灯日志放行并清理 worktree 与分支
  const applied = runWorktree(['finish', 'demo', '--apply'], root);
  assert.equal(applied.code, 0, applied.err);
  assert.match(applied.out, /codeTreeOid 未变，沿用既有同 tree、exit 0 日志放行/);
  assert.equal(await fs.stat(path.join(root, 'app.ts')).then(() => true).catch(() => false), true);
  assert.equal(await fs.stat(wtDir).then(() => true).catch(() => false), false);
});

test('QaWorktree-3(P0-2): Schema 7 双树 OID（runtimeDepsOid !== codeTreeOid）精准匹配 # runtimeDepsOid 日志复用放行', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-wt-s7-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.writeFile(path.join(root, 'README.md'), '# demo\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);

  runGit(root, ['checkout', '-b', 'feat/s7']);
  await fs.writeFile(path.join(root, 'app.ts'), 'export const v = 2;\n');
  runGit(root, ['add', 'app.ts']);
  runGit(root, ['commit', '-m', 'feat s7']);
  runGit(root, ['checkout', 'main']);

  const cr = runWorktree(['create', 's7'], root);
  assert.equal(cr.code, 0, cr.err);
  const wtDir = path.join(path.dirname(root), `${path.basename(root)}-wt-s7`);
  const codeOid = 'd'.repeat(40);
  const rtOid = 'e'.repeat(40);
  await fs.mkdir(path.join(wtDir, '.scratch/s7/_qa/logs'), { recursive: true });
  await fs.writeFile(path.join(wtDir, '.scratch/s7/_qa/state.json'), JSON.stringify({ schemaVersion: 7, lastCheck: { codeTreeOid: codeOid, runtimeDepsOid: rtOid } }));
  await fs.writeFile(path.join(wtDir, '.scratch/s7/_qa/logs/lint.log'), `# qa-run v7\n# runtimeDepsOid: ${rtOid}\n# exit: 0\n`);

  const applied = runWorktree(['finish', 's7', '--apply'], root);
  assert.equal(applied.code, 0, applied.err);
  assert.match(applied.out, /沿用既有同 tree、exit 0 日志放行/);
});
