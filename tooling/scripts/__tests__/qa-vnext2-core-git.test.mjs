import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendEvent,
  computeCodeTreeOid,
  diffTreeOids,
  getChangedLineMap,
  getWorktreeId,
  initFeatureState,
  normalizeScopes,
  readState,
  sha256,
  withIsolatedWorktree,
  writeState,
  writeStateMerged,
} from '../qa/core-git.mjs';

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function setupTempRepo(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-git-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/a.ts'), 'export const a = 1;\nexport const b = 2;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);
  return root;
}

test('CoreGit-1: normalizeScopes 过滤 .scratch 与越界路径', () => {
  const got = normalizeScopes(['src/', '.scratch/demo', '../outside', './src', 'lib']);
  assert.deepEqual(got, ['lib', 'src']);
});

test('CoreGit-2: computeCodeTreeOid 零污染 .git/index 且自动跳过敏感与二进制文件', async (t) => {
  const root = await setupTempRepo(t);
  const indexBefore = sha256(await fs.readFile(path.join(root, '.git/index')));

  await fs.writeFile(path.join(root, 'src/.env.local'), 'SECRET=123456\n');
  await fs.writeFile(path.join(root, 'src/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
  const oid1 = await computeCodeTreeOid(root, ['src']);

  await fs.writeFile(path.join(root, 'src/.env.local'), 'SECRET=changed\n');
  const oid2 = await computeCodeTreeOid(root, ['src']);

  assert.equal(oid1, oid2, '敏感配置变化不应影响 codeTreeOid');
  const indexAfter = sha256(await fs.readFile(path.join(root, '.git/index')));
  assert.equal(indexAfter, indexBefore, '主仓 .git/index 不得被改动');
});

test('CoreGit-3: diffTreeOids 折叠重命名且 getChangedLineMap 精确提取变更行号', async (t) => {
  const root = await setupTempRepo(t);
  const baseOid = await computeCodeTreeOid(root, ['src']);

  await fs.writeFile(path.join(root, 'src/a.ts'), 'export const a = 1;\nexport const b = 99;\nexport const c = 3;\n');
  await fs.writeFile(path.join(root, 'src/long.ts'), Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join('\n'));
  const midOid = await computeCodeTreeOid(root, ['src']);
  const lineMap = getChangedLineMap(root, baseOid, midOid);
  assert.deepEqual([...lineMap.get('src/a.ts')], [2, 3]);

  await fs.rename(path.join(root, 'src/long.ts'), path.join(root, 'src/long-renamed.ts'));
  const renameOid = await computeCodeTreeOid(root, ['src']);
  const { files } = diffTreeOids(root, midOid, renameOid);
  assert.equal(files.some((f) => f.status === 'R' && f.oldPath === 'src/long.ts' && f.path === 'src/long-renamed.ts'), true);
});

test('CoreGit-4: initFeatureState(Schema 7)、--add 与 withIsolatedWorktree 隔离与清理', async (t) => {
  const root = await setupTempRepo(t);
  const featureDir = path.join(root, '.scratch', 'demo');
  const state = await initFeatureState(root, featureDir, ['src']);
  assert.equal(state.schemaVersion, 7);
  assert.equal(state.worktreeId, getWorktreeId(root));

  await fs.mkdir(path.join(root, 'lib'), { recursive: true });
  await fs.writeFile(path.join(root, 'lib/x.ts'), 'export const x = 1;\n');
  const updated = await initFeatureState(root, featureDir, ['lib'], { add: true });
  assert.deepEqual(updated.scopes, ['lib', 'src']);
  assert.equal((await readState(featureDir)).scopes.length, 2);

  const curOid = await computeCodeTreeOid(root, updated.scopes);
  let capturedWt = '';
  const val = await withIsolatedWorktree(root, curOid, async (wtDir) => {
    capturedWt = wtDir;
    const content = await fs.readFile(path.join(wtDir, 'lib/x.ts'), 'utf8');
    assert.match(content, /export const x = 1/);
    return 'ok';
  });
  assert.equal(val, 'ok');
  await assert.rejects(() => fs.stat(capturedWt), /ENOENT/);
});

test('CoreGit-5: computeBaseTreeOid 过滤与 --add 默认从 baseCommit 合并（显式 --absorb-dirty-add 才吸收脏态）', async (t) => {
  const root = await setupTempRepo(t);
  await fs.writeFile(path.join(root, 'src/bin.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
  await fs.writeFile(path.join(root, 'src/blob.dat'), Buffer.from([0x41, 0x00, 0x42]));
  await fs.writeFile(path.join(root, 'src/huge.txt'), 'A'.repeat(600 * 1024));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add bin and huge']);

  const baseOid = await computeCodeTreeOid(root, ['src']);
  const featureDir = path.join(root, '.scratch', 'bin-demo');
  const st1 = await initFeatureState(root, featureDir, ['src']);
  assert.equal(st1.baseTreeOid, baseOid, 'computeBaseTreeOid 与 computeCodeTreeOid 对二进制与超大文件过滤口径必须一致');
  assert.equal(diffTreeOids(root, st1.baseTreeOid, baseOid).files.length, 0);

  // 制造脏改动后用 --accept-dirty 初始化，再新建 lib/y.ts 并默认 --add（不带 --absorb-dirty-add）
  await fs.writeFile(path.join(root, 'src/a.ts'), 'export const a = 999;\n');
  const dirtyFeature = path.join(root, '.scratch', 'dirty-add');
  const dirtyInit = await initFeatureState(root, dirtyFeature, ['src'], { acceptDirty: true });
  const expectedSrcOid = await computeCodeTreeOid(root, ['src']);
  assert.equal(dirtyInit.baseTreeOid, expectedSrcOid);

  await fs.mkdir(path.join(root, 'lib'), { recursive: true });
  await fs.writeFile(path.join(root, 'lib/y.ts'), 'export const y = 2;\n');
  const afterDefaultAdd = await initFeatureState(root, dirtyFeature, ['lib'], { add: true });
  const combinedNow = await computeCodeTreeOid(root, ['src', 'lib']);
  const diffFiles = diffTreeOids(root, afterDefaultAdd.baseTreeOid, combinedNow).files;
  assert.deepEqual(diffFiles.map((f) => f.path), ['lib/y.ts'], '默认 --add 必须按 baseCommit 合并并完整暴露新增未提交文件 diff');

  // 显式 --absorb-dirty-add 才允许吸收新增范围的工作区脏状态
  await fs.mkdir(path.join(root, 'extra'), { recursive: true });
  await fs.writeFile(path.join(root, 'extra/z.ts'), 'export const z = 3;\n');
  const afterAbsorb = await initFeatureState(root, dirtyFeature, ['extra'], { add: true, absorbDirtyAdd: true });
  const afterDiff = diffTreeOids(root, afterAbsorb.baseTreeOid, await computeCodeTreeOid(root, ['src', 'lib', 'extra'])).files;
  assert.deepEqual(afterDiff.map((f) => f.path), ['lib/y.ts']);
});

test('CoreGit-6: writeStateMerged 保全已封存 review 与更新的 commands latest，appendEvent 写入事件流', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-merge-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const featureDir = path.join(root, '.scratch', 'merge');
  await fs.mkdir(path.join(featureDir, '_qa'), { recursive: true });

  await writeState(featureDir, {
    schemaVersion: 7,
    review: { nonce: 'n0', codeTreeOid: 'o0', dispatchedAt: 't0', completedAt: 't1', sealedAt: 't1' },
    commands: { typecheck: { firstFail: { log: 'a.log' }, latest: { at: '2026-01-02T00:00:00.000Z', exitCode: 0 } } },
  });

  // 传入「陈旧内存草稿」：review 未封存、commands latest 更旧
  await writeStateMerged(featureDir, () => ({
    schemaVersion: 7,
    review: { nonce: 'n1', codeTreeOid: 'o1', dispatchedAt: 't2', completedAt: null, sealedAt: null },
    commands: { typecheck: { latest: { at: '2026-01-01T00:00:00.000Z', exitCode: 1 } } },
  }));

  const merged = await readState(featureDir);
  assert.equal(merged.review.sealedAt, 't1', '磁盘已封存 review 不得被未封存草稿覆盖');
  assert.equal(merged.commands.typecheck.latest.at, '2026-01-02T00:00:00.000Z', '磁盘更新的 latest 不得被更旧草稿回退');
  assert.equal(merged.commands.typecheck.firstFail.log, 'a.log', '磁盘 firstFail 证据链不得丢失');

  await appendEvent(featureDir, { type: 'test_evt', detail: 'ok' });
  const eventsRaw = await fs.readFile(path.join(featureDir, '_qa/events.jsonl'), 'utf8');
  const parsed = JSON.parse(eventsRaw.trim());
  assert.equal(parsed.type, 'test_evt');
  assert.ok(parsed.at);
});
