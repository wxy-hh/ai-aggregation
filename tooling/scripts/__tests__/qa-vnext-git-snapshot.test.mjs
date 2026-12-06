import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
  EMPTY_TREE_OID,
  addScope,
  captureTreeOid,
  computeCodeTreeOid,
  computeQaTreeOid,
  diffTreeOids,
  initScope,
  isNonContractDoc,
} from '../qa-vnext/git-snapshot.mjs';

const CLI_PATH = path.resolve('tooling/scripts/qa-vnext/cli.mjs');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function createTempRepo(prefix = 'qa-vnext-test-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'qa-vnext@example.com']);
  git(dir, ['config', 'user.name', 'QA vNext Test']);
  return dir;
}

async function writeRepoFile(root, rel, content) {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

test('US-1: captureTreeOid 生成 40 字节不可变 OID、空集返回规范空树且对主仓 .git/index 零污染', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'src/a.ts', 'export const a = 1;\n');
  await writeRepoFile(root, 'src/file with spaces.ts', 'export const s = "ok";\n');
  await writeRepoFile(root, 'src/中文 路径.ts', 'export const zh = "你好";\n');
  git(root, ['add', 'src/a.ts']);
  git(root, ['commit', '-m', 'init']);

  // 制造已暂存但未提交的 index 状态，验证 captureTreeOid 绝不干扰主仓 .git/index
  await writeRepoFile(root, 'src/staged.ts', 'export const staged = true;\n');
  git(root, ['add', 'src/staged.ts']);
  await writeRepoFile(root, 'src/untracked.ts', 'export const u = 2;\n');

  const statusBefore = git(root, ['status', '--porcelain=v1']);
  const cachedBefore = git(root, ['diff', '--cached']);

  const emptyOid = await captureTreeOid(root, []);
  assert.equal(emptyOid, EMPTY_TREE_OID);

  const oid1 = await captureTreeOid(root, ['src/a.ts', 'src/file with spaces.ts', 'src/中文 路径.ts', 'src/untracked.ts']);
  assert.match(oid1, /^[0-9a-f]{40}$/);
  assert.notEqual(oid1, EMPTY_TREE_OID);

  // 空树到新树的 diff（纯新增文件特性场景）必须准确列出含中文与空格的路径
  const fromEmptyDiff = await diffTreeOids(root, EMPTY_TREE_OID, oid1);
  assert.ok(fromEmptyDiff.changedFiles.includes('src/中文 路径.ts'));
  assert.ok(fromEmptyDiff.changedFiles.includes('src/file with spaces.ts'));

  // 幂等性：相同内容产生完全一致的 OID
  const oid2 = await captureTreeOid(root, ['src/untracked.ts', 'src/中文 路径.ts', 'src/a.ts', 'src/file with spaces.ts']);
  assert.equal(oid1, oid2);

  // 主仓 .git/index 零污染断言（先验 status 与 cached 与调用前完全一致）
  assert.equal(git(root, ['status', '--porcelain=v1']), statusBefore);
  assert.equal(git(root, ['diff', '--cached']), cachedBefore);

  // 负向反例：修改单字节必然改变 OID，且仍不污染已暂存区
  await writeRepoFile(root, 'src/a.ts', 'export const a = 2;\n');
  const oid3 = await captureTreeOid(root, ['src/a.ts', 'src/file with spaces.ts', 'src/untracked.ts']);
  assert.notEqual(oid3, oid1);
  assert.equal(git(root, ['diff', '--cached']), cachedBefore);
});

test('US-2: computeCodeTreeOid 非契约文档排除边界与 computeQaTreeOid deliveries 解构剔除', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  // 正反双态测试 isNonContractDoc
  assert.equal(isNonContractDoc('GLOSSARY.md'), true);
  assert.equal(isNonContractDoc('CONTEXT.md'), true);
  assert.equal(isNonContractDoc('packages/foo/README.md'), true);
  assert.equal(isNonContractDoc('docs/adr/0075-vnext.md'), true);
  assert.equal(isNonContractDoc('docs/features/chat.md'), true);
  assert.equal(isNonContractDoc('CLAUDE.md'), false);
  assert.equal(isNonContractDoc('AGENTS.md'), false);
  assert.equal(isNonContractDoc('docs/agents/qa-workflow.md'), false);
  assert.equal(isNonContractDoc('.claude/skills/code-review/SKILL.md'), false);
  assert.equal(isNonContractDoc('src/prompt.md'), false);

  await writeRepoFile(root, 'src/app.ts', 'export const v = 1;\n');
  await writeRepoFile(root, 'GLOSSARY.md', '# Glossary v1\n');
  await writeRepoFile(root, 'CLAUDE.md', '# Rules v1\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);

  const scopes = ['src/app.ts', 'GLOSSARY.md', 'CLAUDE.md'];
  const codeOid1 = await computeCodeTreeOid(root, scopes);

  // 修改非契约文档 GLOSSARY.md 不应改变 codeTreeOid
  await writeRepoFile(root, 'GLOSSARY.md', '# Glossary v2\n');
  const codeOidAfterGlossary = await computeCodeTreeOid(root, scopes);
  assert.equal(codeOidAfterGlossary, codeOid1);

  // 修改契约文档 CLAUDE.md 或源码必然改变 codeTreeOid
  await writeRepoFile(root, 'CLAUDE.md', '# Rules v2\n');
  const codeOidAfterClaude = await computeCodeTreeOid(root, scopes);
  assert.notEqual(codeOidAfterClaude, codeOid1);

  // qaTreeOid：修改 deliveries 不改变，修改断言或脚本必然改变
  const featureDir = path.join(root, '.scratch', 'demo-feat');
  const basePlan = {
    schemaVersion: 5,
    feature: '.scratch/demo-feat',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: [],
    cases: [{ id: 'TC01', title: 't', priority: 'P0', covers: [1], seam: 'unit', assertions: [{ num: 1, text: 'a1' }] }],
    executions: [{ id: 'TC01-1', status: 'PASS', evidenceLogs: ['evidence/t.log'], binding: { file: 'src/app.test.ts', title: 't' } }],
    deliveries: [{ command: 'node --test', log: null }],
  };
  await writeRepoFile(root, '.scratch/demo-feat/qa-plan.json', JSON.stringify(basePlan, null, 2));
  await writeRepoFile(root, '.scratch/demo-feat/scripts/smoke.mjs', 'console.log("ok");\n');
  await writeRepoFile(root, '.scratch/demo-feat/screenshots/tc01.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const qaOid1 = await computeQaTreeOid(root, featureDir);
  assert.match(qaOid1, /^[0-9a-f]{40}$/);

  // 阶段 7 回填 deliveries 日志路径不得改变 qaTreeOid
  const updatedDeliveryPlan = { ...basePlan, deliveries: [{ command: 'node --test', log: 'evidence/final-1.log' }] };
  await writeRepoFile(root, '.scratch/demo-feat/qa-plan.json', JSON.stringify(updatedDeliveryPlan, null, 2));
  const qaOidAfterDelivery = await computeQaTreeOid(root, featureDir);
  assert.equal(qaOidAfterDelivery, qaOid1);

  // 修改断言正文必然改变 qaTreeOid
  const mutatedAssertionPlan = {
    ...updatedDeliveryPlan,
    cases: [{ ...basePlan.cases[0], assertions: [{ num: 1, text: 'a1-modified' }] }],
  };
  await writeRepoFile(root, '.scratch/demo-feat/qa-plan.json', JSON.stringify(mutatedAssertionPlan, null, 2));
  const qaOidAfterAssertion = await computeQaTreeOid(root, featureDir);
  assert.notEqual(qaOidAfterAssertion, qaOid1);

  // 修改过程脚本必然改变 qaTreeOid
  await writeRepoFile(root, '.scratch/demo-feat/scripts/smoke.mjs', 'console.log("changed");\n');
  const qaOidAfterScript = await computeQaTreeOid(root, featureDir);
  assert.notEqual(qaOidAfterScript, qaOidAfterAssertion);
});

test('US-3: diffTreeOids 单次原生 git diff-tree 精确识别增删改与 18 对 Rename 折叠', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const beforeFiles = [];
  for (let i = 1; i <= 18; i += 1) {
    const rel = `src/old/mod-${i}.ts`;
    await writeRepoFile(root, rel, `export function fn${i}(x: number) {\n  const base = ${i * 10};\n  return x + base;\n}\n`);
    beforeFiles.push(rel);
  }
  await writeRepoFile(root, 'src/keep.ts', 'export const keep = 1;\n');
  await writeRepoFile(root, 'src/drop.ts', 'export const drop = true;\n');
  beforeFiles.push('src/keep.ts', 'src/drop.ts');

  const leftOid = await captureTreeOid(root, beforeFiles);

  // 18 个搬家（其中 1 个顺带微改 1 行），1 个原地修改，1 个删除，1 个新增
  const afterFiles = [];
  for (let i = 1; i <= 18; i += 1) {
    const rel = `src/new/mod-${i}.ts`;
    const body = i === 1
      ? `export function fn1(x: number) {\n  const base = 10;\n  return x + base + 1;\n}\n`
      : `export function fn${i}(x: number) {\n  const base = ${i * 10};\n  return x + base;\n}\n`;
    await writeRepoFile(root, rel, body);
    afterFiles.push(rel);
  }
  await writeRepoFile(root, 'src/keep.ts', 'export const keep = 2;\n');
  await writeRepoFile(root, 'src/added.ts', 'export const added = 3;\n');
  afterFiles.push('src/keep.ts', 'src/added.ts');

  const rightOid = await captureTreeOid(root, afterFiles);
  const diff = await diffTreeOids(root, leftOid, rightOid);

  assert.equal(diff.renames.length, 18);
  const r1 = diff.renames.find((r) => r.from === 'src/old/mod-1.ts');
  assert.ok(r1);
  assert.equal(r1.to, 'src/new/mod-1.ts');
  assert.ok(r1.similarity >= 55 && r1.similarity < 100);

  const r2 = diff.renames.find((r) => r.from === 'src/old/mod-2.ts');
  assert.equal(r2?.similarity, 100);
  assert.equal(r2?.identical, true);

  assert.ok(diff.changedFiles.includes('src/keep.ts'));
  assert.ok(diff.changedFiles.includes('src/added.ts'));
  assert.ok(diff.changedFiles.includes('src/drop.ts'));
  assert.match(diff.patch, /rename from src\/old\/mod-1\.ts/);
  assert.match(diff.patch, /rename to src\/new\/mod-1\.ts/);
  assert.match(diff.patch, /\+export const keep = 2;/);
});

test('US-4: initScope 与 addScope 落盘 ScopeV5、过滤 .scratch、跳过敏感/二进制文件且 add 以 baseCommit 为前值', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'src/core.ts', 'export const core = "base";\n');
  await writeRepoFile(root, 'src/extra.ts', 'export const extra = "base-extra";\n');
  await writeRepoFile(root, '.env.local', 'SECRET=do-not-capture\n');
  await writeRepoFile(root, 'assets/logo.bin', Buffer.from([0x00, 0x01, 0x02, 0x03]));
  git(root, ['add', 'src/core.ts', 'src/extra.ts', 'assets/logo.bin']);
  git(root, ['commit', '-m', 'base']);

  // 开工前修改 extra.ts（模拟阶段 1-2 已产生的改动，随后经 add 纳入）
  await writeRepoFile(root, 'src/extra.ts', 'export const extra = "modified-before-add";\n');
  // 准备 qa-plan.json 声明一个尚未存在的新路径 src/planned-new.ts
  await writeRepoFile(root, '.scratch/f1/qa-plan.json', JSON.stringify({
    schemaVersion: 5,
    feature: '.scratch/f1',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: ['src/planned-new.ts'],
    cases: [],
    executions: [],
    deliveries: [],
  }));

  // 拒绝跨特性 .scratch/<other>
  await assert.rejects(
    () => initScope(root, '.scratch/f1', ['src/core.ts', '.scratch/other/spec.md']),
    /拒绝跨特性/,
  );

  // 拒绝未声明的新路径
  await assert.rejects(
    () => initScope(root, '.scratch/f1', ['src/core.ts', 'src/undeclared-new.ts']),
    /UNKNOWN_SCOPE_PATH/,
  );

  // 正常 init：自动过滤当前 .scratch/f1，跳过 .env.local 与二进制文件，允许 plannedNewPaths
  const initRes = await initScope(root, '.scratch/f1', [
    'src/core.ts',
    '.env.local',
    'assets/logo.bin',
    'src/planned-new.ts',
    '.scratch/f1/spec.md',
  ]);
  assert.equal(initRes.scope.schemaVersion, 5);
  assert.match(initRes.scope.baseTreeOid, /^[0-9a-f]{40}$/);
  assert.ok(!initRes.scope.scopes.some((s) => s.startsWith('.scratch/')));
  assert.ok(initRes.scope.skipped.some((s) => s.path === '.env.local' && s.reason === '敏感配置'));
  assert.ok(initRes.scope.skipped.some((s) => s.path === 'assets/logo.bin' && s.reason === '二进制文件'));
  // 不再创建 prechange/files 目录拷贝
  await assert.rejects(() => fs.stat(path.join(root, '.scratch/f1/_qa/prechange')));

  // 重复 init 必须阻断
  await assert.rejects(
    () => initScope(root, '.scratch/f1', ['src/core.ts']),
    /SCOPE_EXISTS/,
  );

  // addScope 纳入 src/extra.ts：前值必须取自 baseCommit（"base-extra"），而非工作区的 "modified-before-add"
  const addRes = await addScope(root, '.scratch/f1', ['src/extra.ts']);
  assert.ok(addRes.scope.scopes.includes('src/extra.ts'));
  assert.ok(addRes.scope.fromBase.includes('src/extra.ts'));

  // 用 baseTreeOid 与当前工作区 codeTreeOid 做 diff，必须能看到 src/extra.ts 从 base-extra -> modified-before-add 的改动！
  const liveOid = await computeCodeTreeOid(root, addRes.scope.scopes);
  const diff = await diffTreeOids(root, addRes.scope.baseTreeOid, liveOid);
  assert.ok(diff.changedFiles.includes('src/extra.ts'));
  assert.match(diff.patch, /-export const extra = "base-extra";/);
  assert.match(diff.patch, /\+export const extra = "modified-before-add";/);
});

test('US-5: CLI 端到端执行与 50 文件性能预算（<150ms、基线文件 <10KB）', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const paths = [];
  for (let i = 0; i < 50; i += 1) {
    const rel = `src/mod-${String(i).padStart(2, '0')}.ts`;
    await writeRepoFile(root, rel, `export const v${i} = ${i};\n`.repeat(20));
    paths.push(rel);
  }
  git(root, ['add', '.']);
  git(root, ['commit', '-m', '50 files']);
  await fs.mkdir(path.join(root, '.scratch', 'perf-feat'), { recursive: true });

  const t0 = performance.now();
  const initRun = spawnSync(process.execPath, [CLI_PATH, 'init', '.scratch/perf-feat', '--', 'src'], {
    cwd: root,
    encoding: 'utf8',
  });
  const elapsedMs = performance.now() - t0;
  assert.equal(initRun.status, 0, initRun.stderr);
  assert.ok(elapsedMs < 500, `CLI cold-start + 50 files init took ${elapsedMs.toFixed(1)}ms`);

  // 纯 captureTreeOid 50 文件热路径预算 < 150ms
  const tHot0 = performance.now();
  const treeOid = await captureTreeOid(root, paths);
  const hotMs = performance.now() - tHot0;
  assert.match(treeOid, /^[0-9a-f]{40}$/);
  assert.ok(hotMs < 150, `captureTreeOid(50 files) took ${hotMs.toFixed(1)}ms (budget <150ms)`);

  // 基线文件占用 < 10KB
  const scopeStat = await fs.stat(path.join(root, '.scratch/perf-feat/_qa/scope.json'));
  assert.ok(scopeStat.size < 10 * 1024, `scope.json size ${scopeStat.size} bytes >= 10KB`);

  // CLI tree & diff 命令校验
  await writeRepoFile(root, 'src/mod-00.ts', 'export const v0 = 999;\n');
  const treeRun = spawnSync(process.execPath, [CLI_PATH, 'tree', '.scratch/perf-feat'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(treeRun.status, 0, treeRun.stderr);
  const parsedTree = JSON.parse(treeRun.stdout);
  assert.match(parsedTree.codeTreeOid, /^[0-9a-f]{40}$/);
  assert.match(parsedTree.qaTreeOid, /^[0-9a-f]{40}$/);

  const diffRun = spawnSync(process.execPath, [CLI_PATH, 'diff', '.scratch/perf-feat'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(diffRun.status, 0, diffRun.stderr);
  assert.match(diffRun.stdout, /src\/mod-00\.ts/);
});
