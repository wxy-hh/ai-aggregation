import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(path.resolve('package.json'));
const ts = require('typescript');

const QA_DIR = path.resolve('tooling/scripts/qa');
const FORBIDDEN_REPO_TOKENS = [
  'apps/web', 'packages/', '@repo/', 'chunfen',
  'history-workspace', 'chat-workspace', 'postgres:5432', 'dev-port', '44px',
  'ego-browser', 'Q14',
  'ADR-0077', '0077-qa-workflow', 'Q1-B', 'P0-2', 'P0-6', 'P0-7', 'B1-C3',
];
// 仅约束核心 4 模块：宿主包管理器与构建产物目录名必须经项目插件注入（项目插件模板本身允许宿主化）
const FORBIDDEN_HOST_TOKENS = [...FORBIDDEN_REPO_TOKENS, 'pnpm', '.turbo', '.next'];

function countAstRegexes(file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let count = 0;
  const walk = (node) => {
    if (ts.isRegularExpressionLiteral(node)) count += 1;
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'RegExp') count += 1;
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return count;
}

test('vNext2-Contract-1(Q4-A): 核心 4 模块 LOC ≤2,000、TS AST 正则 <50、严格无环、零反向依赖与零私货', async () => {
  const files = (await fs.readdir(QA_DIR)).filter((f) => f.endsWith('.mjs')).sort();
  assert.deepEqual(files, ['cli.mjs', 'core-git.mjs', 'falsify.mjs', 'review-once.mjs']);

  let totalLoc = 0;
  let totalRegex = 0;
  const graph = new Map();

  for (const file of files) {
    const src = await fs.readFile(path.join(QA_DIR, file), 'utf8');
    totalLoc += src.split('\n').length - 1;
    totalRegex += countAstRegexes(file, src);

    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const localDeps = [];
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text;
        assert.equal(spec.includes('qa-rules') || spec.includes('qa-browser-helper'), false, `禁止核心模块 ${file} 反向依赖插件或辅助器：${spec}`);
        if (spec.startsWith('./')) localDeps.push(spec.slice(2));
      }
    }
    graph.set(file, localDeps);
    for (const token of FORBIDDEN_HOST_TOKENS) {
      assert.equal(src.includes(token), false, `${file} 禁止出现本仓私货标识：${token}`);
    }
  }

  assert.ok(totalLoc <= 2000, `核心代码量超 2000 LOC 预算：${totalLoc}`);
  assert.ok(totalRegex < 50, `核心 TS AST 正则数超 50 预算：${totalRegex}`);

  const visiting = new Set();
  const visited = new Set();
  function dfs(node) {
    if (visiting.has(node)) throw new Error(`检测到模块循环依赖：${node}`);
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dep of graph.get(node) ?? []) dfs(dep);
    visiting.delete(node);
    visited.add(node);
  }
  for (const file of files) dfs(file);
});

test('vNext2-Contract-2: 旧版 qa-vnext 目录已彻底物理清理', async () => {
  await assert.rejects(() => fs.stat(path.resolve('tooling/scripts/qa-vnext')), /ENOENT/);
});

test('vNext2-Contract-3: 安装模板文档零本仓私货且零旧版 QA 符号残留', async () => {
  const tplDir = path.resolve('.claude/skills/setup-qa-workflow/templates');
  const scriptsMirrorDir = path.join(tplDir, 'scripts');
  const legacyTokens = [
    'qa-vnext', 'qa-plan.json', 'qa-plan.md', 'triage.json', 'coverage.units',
    'WAITING_HUMAN', 'review-report.md', 'qa-check', 'qa-run', 'verify-axis',
    'Schema 4', 'Schema 5',
    '--seal-micro', 'targeted-micro-review', '--worktree-mutate', 'skipped-non-production-logic', 'code-only.diff',
    'Schema 6', '定点微复核', 'setup-matt-pocock-skills', '@spec(',
  ];
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (full === scriptsMirrorDir) continue;
      if (entry.isDirectory()) await walk(full);
      else files.push(full);
    }
  }
  await walk(tplDir);
  assert.ok(files.length >= 9, '模板目录文件数量异常');
  for (const full of files) {
    const src = await fs.readFile(full, 'utf8');
    const rel = path.relative(tplDir, full);
    for (const token of FORBIDDEN_REPO_TOKENS) {
      assert.equal(src.includes(token), false, `模板 ${rel} 禁止含本仓私货：${token}`);
    }
    for (const old of legacyTokens) {
      assert.equal(src.includes(old), false, `模板 ${rel} 禁止残留旧版符号：${old}`);
    }
  }
});

test('vNext2-Contract-5: setup-qa-workflow 内置 6 个通用脚本镜像与源脚本逐字节一致', async () => {
  const pairs = [
    ['tooling/scripts/qa/cli.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa/cli.mjs'],
    ['tooling/scripts/qa/core-git.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa/core-git.mjs'],
    ['tooling/scripts/qa/falsify.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa/falsify.mjs'],
    ['tooling/scripts/qa/review-once.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa/review-once.mjs'],
    ['tooling/scripts/qa-browser-helper.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa-browser-helper.mjs'],
    ['tooling/scripts/qa-worktree.mjs', '.claude/skills/setup-qa-workflow/templates/scripts/qa-worktree.mjs'],
  ];
  for (const [srcRel, tplRel] of pairs) {
    const [srcBuf, tplBuf] = await Promise.all([
      fs.readFile(path.resolve(srcRel)),
      fs.readFile(path.resolve(tplRel)),
    ]);
    assert.equal(tplBuf.equals(srcBuf), true, `模板镜像 ${tplRel} 与源文件 ${srcRel} 不同步`);
  }
});

test('快捷键安装契约：宿主指令与安装说明指向同一文档，旧版文档允许跳过推荐', async () => {
  const setup = await fs.readFile(path.resolve('.claude/skills/setup-qa-workflow/SKILL.md'), 'utf8');
  const directive = await fs.readFile(path.resolve('.claude/skills/setup-qa-workflow/templates/claude-qa-directive.md'), 'utf8');
  const hostDirective = await fs.readFile(path.resolve('CLAUDE.md'), 'utf8');
  const target = 'docs/agents/prompt-shortcuts.md';
  const install = setup.split('\n').find((line) => line.includes(target) && line.includes('templates/prompt-shortcuts.md'));
  assert.ok(install?.includes('缺失') && install.includes('原样保留'));
  for (const [label, text] of [['安装模板指令', directive], ['宿主 CLAUDE.md', hostDirective]]) {
    const entry = text.split(/^### /m).find((section) => section.includes(target));
    assert.ok(entry?.includes('主动推荐'), `${label} 缺少快捷键入口`);
    assert.match(entry, /缺失.*跳过/);
    assert.match(entry, /最多一条/);
    assert.match(entry, /明确接受/);
  }
});

test('快捷键推荐表只引用有口令的自由 Prompt，包含两种审查问法，不派发技能', async () => {
  const targets = [
    path.resolve('.claude/skills/setup-qa-workflow/templates/prompt-shortcuts.md'),
    path.resolve('docs/agents/prompt-shortcuts.md'),
  ];
  for (const target of targets) {
    const text = await fs.readFile(target, 'utf8');
    const section = (title) => {
      const block = text.split(/^## /m).find((part) => part.startsWith(title + '\n'));
      assert.ok(block, `${target} 缺少快捷键章节 ${title}`);
      return block;
    };
    const rules = section('主动推荐');
    const prompts = section('自由 Prompt');
    // 跳过表头和 Markdown 分隔行。
    const rows = rules.split('\n').filter((line) => line.startsWith('|')).slice(2)
      .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
    const names = rows.map(([name]) => name);
    assert.deepEqual(names.sort(), ['第一性原理', '钢人论证', '假设审计', '对抗性审查', '事前验尸', '二阶思考', '消融实验'].sort());
    const examples = prompts.match(/「[^」\n]+」/g) ?? [];
    for (const [name, situation] of rows) {
      assert.ok(situation, `${name} 缺少场景`);
      assert.ok(examples.some((example) => example.includes(name)), `${name} 缺少可直接使用的口令`);
    }
    assert.doesNotMatch(rules, /\/[a-z][a-z-]+/);
  }
});

test('vNext2-Contract-4(P1-5): 活跃技能与工作流规范零旧版符号残留，且技能包零本仓 ADR-0077', async () => {
  const docTargets = [
    path.resolve('docs/agents/qa-workflow.md'),
    path.resolve('docs/agents/qa-workflow-guide.md'),
    path.resolve('docs/agents/issue-tracker.md'),
    path.resolve('tooling/scripts/README.md'),
  ];
  const skillTargets = [];
  async function collectDir(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await collectDir(full);
      else skillTargets.push(full);
    }
  }
  await collectDir(path.resolve('.claude/skills'));

  const legacyTokens = [
    'qa-vnext', 'qa-plan.json', 'qa-plan.md', 'triage.json', 'WAITING_HUMAN', 'coverage.units', 'Schema 4', 'Schema 5',
    '--seal-micro', 'targeted-micro-review', '--worktree-mutate', 'skipped-non-production-logic', 'code-only.diff',
    'Schema 6', '定点微复核', 'setup-matt-pocock-skills', '@spec(',
  ];
  await assert.rejects(() => fs.stat(path.resolve('.claude/skills/setup-matt-pocock-skills')), /ENOENT/, '已合并至 setup-qa-workflow，旧目录必须移除');
  for (const full of [...docTargets, ...skillTargets]) {
    const src = await fs.readFile(full, 'utf8');
    const rel = path.relative(path.resolve('.'), full);
    for (const old of legacyTokens) {
      assert.equal(src.includes(old), false, `${rel} 禁止残留旧版符号：${old}`);
    }
  }
  for (const full of skillTargets) {
    const src = await fs.readFile(full, 'utf8');
    const rel = path.relative(path.resolve('.'), full);
    for (const token of ['ADR-0077', '0077-qa-workflow']) {
      assert.equal(src.includes(token), false, `可分发技能 ${rel} 禁止引用本仓演进文档：${token}`);
    }
  }
});
