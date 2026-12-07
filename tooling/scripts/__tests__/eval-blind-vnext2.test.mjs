import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { BLIND_MUTATION_CATALOG, SPOILER_RE, runStaticBlindCheck } from '../eval-blind-vnext2.mjs';
import { sha256 } from '../qa/core-git.mjs';

const REPO_ROOT = path.resolve('.');

test('EvalBlindVnext2-1: 6 处盲注在当前 HEAD 隔离 worktree 100% 精确命中且零剧透、零污染主仓', async () => {
  const indexBefore = sha256(await fs.readFile(path.join(REPO_ROOT, '.git/index')));
  assert.equal(BLIND_MUTATION_CATALOG.length, 6);
  for (const item of BLIND_MUTATION_CATALOG) {
    assert.equal(SPOILER_RE.test(item.id), true, '仅元信息目录 id 含 B1- 前缀，注入片段本身禁剧透');
  }

  const res = await runStaticBlindCheck(REPO_ROOT, { model: 'test-model', effort: 'high', runs: 2 });
  assert.equal(res.ok, true, `应拦截 DEAD_EXPORT 与 WEAK_ASSERTION：${JSON.stringify(res)}`);
  assert.equal(res.staticDetections.some((d) => d.code === 'DEAD_EXPORT'), true);
  assert.equal(res.staticDetections.some((d) => d.code === 'WEAK_ASSERTION'), true);

  const indexAfter = sha256(await fs.readFile(path.join(REPO_ROOT, '.git/index')));
  assert.equal(indexAfter, indexBefore, '.git/index 必须零污染');
});

test('EvalBlindVnext2-2: CLI --verify-static 端到端返回 0 并完整输出 JSON 摘要', () => {
  const res = spawnSync(process.execPath, ['tooling/scripts/eval-blind-vnext2.mjs', '--verify-static', '--runs', '2'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, true);
  assert.equal(json.runs, 2);
  assert.equal(json.catalogCount, 6);
});
