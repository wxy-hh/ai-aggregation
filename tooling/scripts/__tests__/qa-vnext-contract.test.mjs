import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initScope } from '../qa-vnext/git-snapshot.mjs';
import { freezeQaPlan, scaffoldTriage } from '../qa-vnext/qa-state.mjs';
import { collectRound, recordDispatch, sealRoundAxis } from '../qa-vnext/review-engine.mjs';
import { runCommandWithEvidence } from '../qa-vnext/verify-dag.mjs';

const VNEXT_DIR = path.resolve('tooling/scripts/qa-vnext');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

test('Phase5-Contract-1: 核心代码量 ≤ 5,500 LOC、正则数 < 165 且 6 模块严格无环', async () => {
  const files = (await fs.readdir(VNEXT_DIR)).filter((f) => f.endsWith('.mjs')).sort();
  assert.deepEqual(files, [
    'cli.mjs',
    'git-snapshot.mjs',
    'qa-state.mjs',
    'review-engine.mjs',
    'ts-ast-lint.mjs',
    'verify-dag.mjs',
  ]);

  let totalLoc = 0;
  let totalRegex = 0;
  const graph = new Map();

  for (const file of files) {
    const src = await fs.readFile(path.join(VNEXT_DIR, file), 'utf8');
    totalLoc += src.split('\n').length;
    totalRegex += (src.match(/\/[^/\n*][^/\n]+\/[gimsuy]*/g) || []).length;
    const imports = [...src.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)].map((m) => m[1]);
    graph.set(file, imports);
  }

  assert.ok(totalLoc <= 5500, `vNext 核心代码量超预算：${totalLoc} > 5500 LOC`);
  assert.ok(totalRegex < 165, `vNext 正则数量超预算：${totalRegex} >= 165`);

  // DFS 拓扑环检测：6 模块必须严格无环
  const visiting = new Set();
  const visited = new Set();
  function dfs(node) {
    if (visiting.has(node)) throw new Error(`检测到循环依赖：${node}`);
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dep of graph.get(node) ?? []) dfs(dep);
    visiting.delete(node);
    visited.add(node);
  }
  for (const file of files) dfs(file);
});

test('Phase5-Contract-2: sealRoundAxis 端到端拦截 :1 敷衍引用、错误 nonce、未分流 r2 及脚本改动触发 verify', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-vnext-c5-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'qa@example.com']);
  git(root, ['config', 'user.name', 'QA']);

  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/a.ts'), 'export const a = 1;\n');
  await fs.writeFile(
    path.join(root, 'src/a.test.ts'),
    [
      "import { a } from './a.js';",
      'const pad1 = 1;',
      'const pad2 = 2;',
      'const pad3 = 3;',
      'const pad4 = 4;',
      'const pad5 = 5;',
      "it('TC01-1', () => { expect(a).toBe(1); });",
    ].join('\n'),
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);

  const featureDir = path.join(root, '.scratch', 'c5-demo');
  await fs.mkdir(path.join(featureDir, 'review'), { recursive: true });
  await fs.mkdir(path.join(featureDir, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(featureDir, 'scripts/s1.mjs'), 'console.log("[TC01-1] PASS ok");\n');
  await initScope(root, '.scratch/c5-demo', ['src']);

  await fs.writeFile(path.join(root, 'src/a.ts'), 'export const a = 2;\n');
  const ev = await runCommandWithEvidence(root, featureDir, {
    label: 'u1',
    argv: [process.execPath, '-e', 'console.log("ok")'],
  });

  const plan = {
    schemaVersion: 5,
    feature: '.scratch/c5-demo',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: [],
    cases: [{ id: 'TC01', title: 'a', priority: 'P0', covers: [1], seam: 'unit', assertions: [{ num: 1, text: 'a=2' }] }],
    executions: [{ id: 'TC01-1', status: 'PASS', evidenceLogs: [ev.logRel], binding: { file: 'src/a.test.ts', title: 'TC01-1' } }],
    deliveries: [{ command: 'node -e "console.log(1)"', log: null }],
  };
  await fs.writeFile(path.join(featureDir, 'qa-plan.json'), JSON.stringify(plan, null, 2));
  await freezeQaPlan(featureDir);

  const r1 = await collectRound(root, featureDir);
  await recordDispatch(featureDir, 'verify');

  // 1) 错误 nonce 必须被 sealRoundAxis 拦截
  await fs.writeFile(path.join(featureDir, 'review/r1-verify.json'), JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/a.test.ts'],
    rereviews: [],
    findings: [],
    coverage: { units: [{ ids: ['TC01-1'], verdict: '已核实', citation: { path: 'src/a.test.ts', line: 1 }, summary: '敷衍引用', changeReview: '不适用' }] },
    optionalSuggestions: [],
  }, null, 2));

  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'verify',
      round: 'r1',
      nonce: 'wrong-nonce',
      host: 'claude-code',
      fileRel: 'review/r1-verify.json',
    }),
    /NONCE_MISMATCH/,
  );

  // 2) 正确 nonce 但 citation 指向第 1 行 import -> 必须被 AST 谓词校验拦截（封堵 :1 敷衍）
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'verify',
      round: 'r1',
      nonce: r1.state.nonce,
      host: 'claude-code',
      fileRel: 'review/r1-verify.json',
    }),
    /SPEC_REVIEW_SOURCE_INVALID/,
  );

  // 3) 修正 citation 到第 7 行真实 expect -> 封存成功并记录 metrics
  await fs.writeFile(path.join(featureDir, 'review/r1-verify.json'), JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/a.test.ts'],
    rereviews: [],
    findings: [],
    coverage: { units: [{ ids: ['TC01-1'], verdict: '已核实', citation: { path: 'src/a.test.ts', line: 7 }, summary: '断言 a=1', changeReview: '不适用' }] },
    optionalSuggestions: [],
  }, null, 2));
  const sealedV = await sealRoundAxis(root, featureDir, {
    axis: 'verify',
    round: 'r1',
    nonce: r1.state.nonce,
    host: 'claude-code',
    fileRel: 'review/r1-verify.json',
  });
  assert.match(sealedV.receiptLine, /^QA_REVIEW_RECEIPT:/);

  // 封存 r1-code 带 C1，但不建 triage.json -> r2 collect 必须报 INCOMPLETE_TRIAGE
  await recordDispatch(featureDir, 'code');
  await fs.writeFile(path.join(featureDir, 'review/r1-code.json'), JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/a.ts'],
    rereviews: [],
    findings: [{ id: 'C1', title: 'fix', category: '行为缺陷/竞态', location: { kind: 'line', path: 'src/a.ts', line: 1 }, invariant: 'inv', evidence: 'ev' }],
    optionalSuggestions: [],
  }, null, 2));
  await sealRoundAxis(root, featureDir, {
    axis: 'code',
    round: 'r1',
    nonce: r1.state.nonce,
    host: 'claude-code',
    fileRel: 'review/r1-code.json',
  });
  await assert.rejects(() => collectRound(root, featureDir, { roundInput: 'r2' }), /INCOMPLETE_TRIAGE/);

  // 补齐 triage.json 并修改 scripts/s1.mjs（未改测试文件）-> verifySignature 变化应将 verify 纳入 r2 requiredAxes
  await scaffoldTriage(featureDir, { host: 'claude-code', mode: 'subagent' });
  await fs.writeFile(path.join(featureDir, 'scripts/s1.mjs'), 'console.log("[TC01-1] PASS updated");\n');
  const r2 = await collectRound(root, featureDir, { roundInput: 'r2' });
  assert.ok(r2.state.requiredAxes.includes('verify'), '修改过程脚本必须触发 Verify 轴复审');
  assert.ok(r2.state.requiredAxes.includes('code'), '存在待复核 C1 必须包含 Code 轴');
});
