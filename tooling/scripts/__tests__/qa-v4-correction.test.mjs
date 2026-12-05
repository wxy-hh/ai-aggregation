import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlan, extractFailedTestsFromLog } from '../qa-check/plan.mjs';
import { buildVerifyMachineFacts, buildCodePushPacket, splitUnifiedDiffByFile } from '../review-package/context-bundle.mjs';
import { specReviewCoverageIssues } from '../qa-spec-review.mjs';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const REPO_ROOT = path.resolve(process.cwd());
const TEMPLATE_ROOT = path.join(REPO_ROOT, '.claude/skills/setup-qa-workflow/templates');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
}

/** 构造带「已知既有失败（基线锁定）」段的 qa-plan.md */
function buildPlanWithBaselineSection({ baselineRows = [], deliveryEvidence = '`evidence/deliv.log`' }) {
  return [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Kind: feature',
    'QA Review Coverage: 2',
    '',
    '# 基线豁免撤除测试',
    '',
    '### TC01: 用例一',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '',
    '#### 验证断言',
    '1. 断言一。',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| TC01 | 1 | PASS | `evidence/tc01.log` | `tests/legacy.test.mjs` › 存量已知失败用例Alpha | — |',
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --test tests/legacy.test.mjs\` | ${deliveryEvidence} |`,
    '',
    '## 已知既有失败（基线锁定）',
    '| 命令 | 失败测试项 | 基线证据 | 追踪说明 |',
    '| --- | --- | --- | --- |',
    ...baselineRows,
    '',
    '## 计划变更',
    '',
  ].join('\n');
}

test('[V4C-TC01] 撤除「已知既有失败（基线锁定）」豁免机制：不再解析基线条目且非零退出必阻断', async (t) => {
  // 断言 1：plan.mjs 不再解析该段为 knownBaselineFailures 条目（字段整体移除）
  const plan = parsePlan(buildPlanWithBaselineSection({
    baselineRows: ['| `node --test tests/legacy.test.mjs` | `存量已知失败用例Alpha` | `evidence/baseline-suite.log` | 与本需求无关 |'],
  }));
  assert.equal(
    Object.prototype.hasOwnProperty.call(plan, 'knownBaselineFailures'),
    false,
    'knownBaselineFailures 字段须整体移除',
  );

  // 断言 4：extractFailedTestsFromLog 作为通用失败项解析能力保留
  const parsed = extractFailedTestsFromLog([
    'not ok 1 - 存量已知失败用例Alpha',
    'FAIL src/mod.test.ts [ src/mod.test.ts ]',
    'not ok 2 - 另一个失败',
  ].join('\n'));
  assert.equal(parsed.parsed, true);
  assert.ok(parsed.failures.includes('存量已知失败用例Alpha'), '用例级失败项仍须可解析');
  assert.ok(parsed.failures.some((item) => item.includes('src/mod.test.ts')), '文件级失败项仍须可解析');

  // 断言 2/3：端到端——即使登记了基线条目，非零退出仍必须 VERIFICATION_FAILED 且不出现豁免文案
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v4c-baseline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);
  await writeDeep(path.join(dir, 'src/mod.mjs'), 'export const val = 1;\n');
  await writeDeep(path.join(dir, 'tests/legacy.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('存量已知失败用例Alpha', () => { assert.equal(1, 2); });",
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'tests/feature.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { val } from '../src/mod.mjs';",
    "test('新功能主用例', () => { assert.equal(val, 2); });",
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = '.scratch/feature-baseline';
  await mkdir(path.join(dir, feature, 'evidence'), { recursive: true });
  await writeDeep(path.join(dir, feature, 'spec.md'), [
    '# 基线豁免撤除测试 Spec',
    '',
    '## User Stories',
    '',
    '1. **US-1**：交付命令非零退出一律阻断，不设既有失败豁免。',
    '',
    '## 交付命令',
    '',
    '```bash',
    'node --test tests/feature.test.mjs tests/legacy.test.mjs',
    '```',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, feature, 'us-traceability.md'), [
    '# US 实现映射',
    '',
    '| US | 实现位置 | 说明 |',
    '| --- | --- | --- |',
    '| US-1 | `src/mod.mjs` | 交付命令非零退出一律阻断 |',
    '',
  ].join('\n'));

  const delivCmd = ['node', '--test', 'tests/feature.test.mjs', 'tests/legacy.test.mjs'];
  const planText = (delivEvidence, execStatus = '待执行') => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Kind: feature',
    'QA Review Coverage: 2',
    '',
    '# 基线豁免撤除测试',
    '',
    '### TC01: 用例一',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '',
    '#### 验证断言',
    '1. 断言一。',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${execStatus} | \`evidence/tc01-pass.log\` | \`tests/feature.test.mjs\` › 新功能主用例 | — |`,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --test tests/feature.test.mjs tests/legacy.test.mjs\` | ${delivEvidence} |`,
    '',
    '## 已知既有失败（基线锁定）',
    '| 命令 | 失败测试项 | 基线证据 | 追踪说明 |',
    '| --- | --- | --- | --- |',
    '| `node --test tests/feature.test.mjs tests/legacy.test.mjs` | `存量已知失败用例Alpha` | `evidence/deliv.log` | 与本需求无关 |',
    '',
    '## 计划变更',
    '',
  ].join('\n');

  // 计划冻结必须早于任何验收执行：先 init 冻结计划，再执行
  await writeFile(path.join(dir, feature, 'qa-plan.md'), planText('`evidence/deliv.log`'));
  const initRes = runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src/mod.mjs', 'tests/legacy.test.mjs']);
  assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);

  await writeFile(path.join(dir, 'src/mod.mjs'), 'export const val = 2;\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'tc01-pass', '--', 'node', '--test', 'tests/feature.test.mjs']).status, 0);
  await writeFile(path.join(dir, feature, 'qa-plan.md'), planText('`evidence/deliv.log`', 'PASS'));
  const gateAcc = runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]);
  assert.equal(gateAcc.status, 0, gateAcc.stdout + gateAcc.stderr);
  const collectRes = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(collectRes.status, 0, collectRes.stdout + collectRes.stderr);

  // 交付命令真实非零退出（存量用例失败）
  const delivRun = runCli(QA_RUN, dir, [feature, 'deliv', '--', ...delivCmd]);
  assert.notEqual(delivRun.status, 0, '交付命令须真实非零退出');

  await writeFile(path.join(dir, feature, 'qa-plan.md'), planText('`evidence/deliv.log`', 'PASS'));
  const review = runCli(QA_CHECK, dir, ['review', feature]);
  const reviewOut = review.stdout + review.stderr;
  assert.match(reviewOut, /VERIFICATION_FAILED/, `必须报 VERIFICATION_FAILED；实际输出：${reviewOut}`);
  assert.doesNotMatch(reviewOut, /基线豁免未通过/, '不得再出现「基线豁免未通过」措辞');
  assert.doesNotMatch(reviewOut, /\[基线既有失败豁免\]/, '不得再输出基线豁免笔记');
});

test('[V4C-TC02] V2 账本删除 §3 绑定精确定位：不再输出断言谓词与推测源码行号', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v4c-facts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const feature = path.join(dir, 'feature');
  await mkdir(path.join(feature, 'evidence'), { recursive: true });
  await writeDeep(path.join(feature, 'qa-plan.md'), [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Kind: feature',
    'QA Review Coverage: 2',
    '',
    '# 用例',
    '',
    '### TC01: 用例一',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '',
    '#### 验证断言',
    '1. 断言一。',
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    '| `node --test tests/x.test.mjs` | `evidence/deliv.log` |',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'evidence/deliv.log'), [
    '# qa-run log',
    '# exit: 0',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'src/a.test.ts'), [
    "import { describe, it, expect } from 'vitest';",
    "describe('必需单元', () => {",
    "  it('必需单元主断言', () => {",
    "    expect(1).toBe(1);",
    "  });",
    "});",
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'src/b.test.ts'), [
    "import { describe, it, expect } from 'vitest';",
    "describe('抽检单元', () => {",
    "  it('抽检单元主断言', () => {",
    "    expect(2).toBe(2);",
    "  });",
    "});",
    '',
  ].join('\n'));

  const checklist = {
    evidenceTree: 'a'.repeat(64),
    reviewUnits: [
      {
        unitId: 'integration:src/a.test.ts',
        verificationStatus: 'required',
        rowIds: ['TC01-1'],
        sourceCandidates: ['src/a.test.ts'],
      },
      {
        unitId: 'integration:src/b.test.ts',
        verificationStatus: 'sampled',
        rowIds: ['TC02-1'],
        sourceCandidates: ['src/b.test.ts'],
      },
    ],
  };

  const rel = await buildVerifyMachineFacts({
    root: dir,
    feature,
    round: 'r1',
    treeDigest: 'deadbeef',
    evidenceTree: '',
    qaArtifactsDigest: 'cafe',
    checklist,
    planText: await readFile(path.join(feature, 'qa-plan.md'), 'utf8'),
  });
  const text = await readFile(path.join(feature, rel), 'utf8');

  // 断言 1/2：不得再输出谓词定位形态（允许「不推测断言谓词行号」这类否定表述）
  assert.doesNotMatch(text, /精确源码锚点/, '账本不得再输出「精确源码锚点」');
  assert.doesNotMatch(text, /`src\/[a-z]\.test\.ts:\d+`/, '账本不得再输出推测的源码行号锚点');
  assert.doesNotMatch(text, /断言谓词\s*`/, '账本不得再输出断言谓词锚点');
  assert.doesNotMatch(text, /\| [^|]*命中 \|/, '账本不得再输出「命中」定位行');

  // 断言 3：§1 标题不得宣称「机器校验通过」；§2 与 §4 仍在
  assert.doesNotMatch(text, /机器校验通过/, '账本不得再宣称「机器校验通过」');
  assert.match(text, /活跃引用日志账本/, '§2 活跃日志账本须保留');
  assert.match(text, /单元分层/, '§4 单元分层声明须保留');
  assert.match(text, /required=1/, 'required 单元计数须保留');
  assert.match(text, /sampled=1/, 'sampled 单元计数须保留');

  // 断言 4：账本仍正确解析日志存在性 / exitCode / 树新鲜度 / 测试计数摘要
  // 构造一份**真实格式**的 qa-run 日志（`# qa-run v1` 头 + 字段 + `# ---` 分隔），
  // 含非零 exit、tree 标记与测试计数摘要
  const realTree = 'a'.repeat(64);
  await writeDeep(path.join(feature, 'evidence/deliv-real.log'), [
    '# qa-run v1',
    '# label: deliv-real',
    '# command: node --test tests/x.test.mjs',
    '# argv: ["node","--test","tests/x.test.mjs"]',
    '# cwd: .',
    '# tree: ' + realTree,
    '# started: 2026-12-03T08:00:00.000Z',
    '# ---',
    'not ok 1 - 失败用例',
    'ok 2 - 通过用例一',
    'ok 3 - 通过用例二',
    '# pass 2',
    '# fail 1',
    '# ---',
    '# exit: 1',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'qa-plan.md'), [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Kind: feature',
    'QA Review Coverage: 2',
    '',
    '# 用例',
    '',
    '### TC01: 用例一',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '',
    '#### 验证断言',
    '1. 断言一。',
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    '| `node --test tests/x.test.mjs` | `evidence/deliv-real.log` |',
    '',
  ].join('\n'));

  const relReal = await buildVerifyMachineFacts({
    root: dir,
    feature,
    round: 'r1',
    treeDigest: 'a'.repeat(64),
    evidenceTree: 'a'.repeat(64),
    qaArtifactsDigest: 'cafe',
    checklist,
    planText: await readFile(path.join(feature, 'qa-plan.md'), 'utf8'),
  });
  const realText = await readFile(path.join(feature, relReal), 'utf8');

  // 存在性 + exitCode + 树新鲜度 + 测试计数摘要
  assert.match(realText, /`evidence\/deliv-real\.log`\s*\|\s*存在\s*\|\s*1\s*\|\s*同树一致\s*\|/, '账本须正确解析日志存在性、exitCode 与同树性');
  assert.match(realText, /pass 2 \/ fail 1/, '账本须正确解析测试计数摘要（Node 风格 `# pass 2` / `# fail 1`）');
  assert.doesNotMatch(realText, /`evidence\/deliv-real\.log`\s*\|\s*缺失/, '已存在的日志不得被记为缺失');
  assert.doesNotMatch(realText, /非测试摘要日志/, '含测试计数的日志不得被记为「非测试摘要日志」');
});

test('[V4C-TC03] 撤除 sampled 过度压制与「直接采信」指令，且不引入对账表混行错误路径', async (t) => {
  const [dispatch, verifyAxis] = await Promise.all([
    readFile(path.join(REPO_ROOT, 'tooling/scripts/review-package/dispatch-bundle.mjs'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/code-review/references/verify-axis.md'), 'utf8'),
  ]);
  const ctxBundle = await readFile(path.join(REPO_ROOT, 'tooling/scripts/review-package/context-bundle.mjs'), 'utf8');

  // 断言 1：不再出现「直接采信」与禁止展开 sampled 的指令
  // 说明：「可直接采信」只允许用于脚本解析的确定事实（日志存在性/exitCode/树哈希/测试计数），
  //      「直接采信」用于启发式行号定位才是被禁止的；此处只禁止后者与禁止展开指令。
  for (const [name, content] of [['dispatch-bundle.mjs', dispatch], ['verify-axis.md', verifyAxis], ['context-bundle.mjs', ctxBundle]]) {
    assert.doesNotMatch(content, /(?<!可)直接采信/, `${name} 不得再出现「直接采信」（启发式行号定位）`);
    assert.doesNotMatch(content, /严禁将 `sampled` 单元展开写入/, `${name} 不得再出现禁止展开 sampled 的指令`);
    assert.doesNotMatch(content, /`sampled` 单元禁止展开写入/, `${name} 不得再出现禁止展开 sampled 的指令`);
  }

  // 断言 2/3：须含「静态预定位」类辅助定位表述与 sampled 关键断言抽查指引
  assert.match(verifyAxis, /静态预定位/, 'verify-axis.md 须明示行号仅作静态预定位辅助');
  assert.match(verifyAxis, /自核断言谓词|自核.*谓词/, 'verify-axis.md 须明示仍须自核断言谓词');
  assert.match(verifyAxis, /关键断言/, 'verify-axis.md 须保留 sampled 关键断言抽查指引');
  assert.match(dispatch, /关键断言/, 'dispatch-bundle.mjs 须保留 sampled 关键断言抽查指引');

  // 断言 4（负向反例）：新措辞不得把审查者引向「把 sampled 条目写进 ## 对账覆盖」的错误路径
  // —— 该表只接受清单内 TCxx-n 行；混入非清单行必须仍报 SPEC_REVIEW_COVERAGE_INVALID / SPEC_REVIEW_SOURCE_INVALID
  const feature = await mkdtemp(path.join(tmpdir(), 'qa-v4c-coverage-'));
  t.after(() => rm(feature, { recursive: true, force: true }));
  await writeDeep(path.join(feature, 'tests/a.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('断言常规用例存在', () => { assert.equal(1, 1); });",
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'tests/b.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('抽检用例存在', () => { assert.equal(2, 2); });",
    '',
  ].join('\n'));
  const checklist = {
    version: 2,
    rows: [
      { id: 'TC01-1', status: 'PASS', seam: 'unit', sourceCandidates: ['tests/a.test.mjs'], changed: false, required: true },
      { id: 'TC02-1', status: 'PASS', seam: 'unit', sourceCandidates: ['tests/b.test.mjs'], changed: false, required: false },
    ],
  };
  const coverageHeader = [
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
  ].join('\n');

  // 正向：只填清单内 required 行 → 无覆盖类问题
  const validCoverage = await specReviewCoverageIssues(
    feature,
    feature,
    checklist,
    `${coverageHeader}\n| TC01-1 | 已核实 | \`tests/a.test.mjs:3\` 断言谓词 | 不适用 |\n\n## 抽检范围\n- 已抽检 \`tests/b.test.mjs\`：断言常规用例存在，无发现。\n`,
  );
  assert.deepEqual(
    validCoverage.filter((item) => item.code.startsWith('SPEC_REVIEW_COVERAGE') || item.code === 'SPEC_REVIEW_SOURCE_INVALID'),
    [],
    '清单内 required 行 + 完整抽检范围不应产生覆盖类问题',
  );

  // 负向 A：混入清单外 ID → 必须报 SPEC_REVIEW_COVERAGE_UNKNOWN
  // 说明：本表只接受**清单内** TCxx-n 行；清单内的 sampled 行允许响应（协议不禁止、也不强制），
  //      但清单外的任何行（含非清单汇总行）必须被拦截。
  const mixedUnknown = await specReviewCoverageIssues(
    feature,
    feature,
    checklist,
    `${coverageHeader}\n| TC01-1 | 已核实 | \`tests/a.test.mjs:3\` 断言谓词 | 不适用 |\n| TC99-1 | 已核实 | \`tests/a.test.mjs:3\` 断言谓词 | 不适用 |\n\n## 抽检范围\n- 已抽检 \`tests/b.test.mjs\`：断言常规用例存在，无发现。\n`,
  );
  assert.ok(
    mixedUnknown.some((item) => item.code === 'SPEC_REVIEW_COVERAGE_UNKNOWN'),
    `清单外 ID 混入「## 对账覆盖」必须报 SPEC_REVIEW_COVERAGE_UNKNOWN；实际：${JSON.stringify(mixedUnknown)}`,
  );

  // 负向 B：混入非清单的汇总文字行 → 必须报覆盖类问题
  const mixedSummary = await specReviewCoverageIssues(
    feature,
    feature,
    checklist,
    `${coverageHeader}\n| TC01-1 | 已核实 | \`tests/a.test.mjs:3\` 断言谓词 | 不适用 |\n| 增量 1：补充说明 | 已核实 | \`tests/a.test.mjs:4\` | 不适用 |\n\n## 抽检范围\n- 已抽检 \`tests/b.test.mjs\`：断言常规用例存在，无发现。\n`,
  );
  assert.ok(
    mixedSummary.some((item) => item.code === 'SPEC_REVIEW_COVERAGE_UNKNOWN' || item.code === 'SPEC_REVIEW_COVERAGE_INVALID'),
    `汇总文字行混入「## 对账覆盖」必须报错；实际：${JSON.stringify(mixedSummary)}`,
  );
});

test('[V4C-TC04] 内联预算软化：不得再称硬预算，且明确不截断 diff', async (t) => {
  const ctxBundle = await readFile(path.join(REPO_ROOT, 'tooling/scripts/review-package/context-bundle.mjs'), 'utf8');
  // 断言 1：不得再出现「硬预算」
  assert.doesNotMatch(ctxBundle, /硬预算/, '不得再称内联预算为硬预算');
  assert.match(ctxBundle, /软预算/, '须表述为软预算');

  // 断言 3：未新增体积上限常量（扫全文件而非固定长度窗口，避免常量定义在窗口外而漏检）
  assert.doesNotMatch(ctxBundle, /maxBytes|totalLimit|diffLimit|maxTotalBytes|diffMaxBytes/i, '不得新增体积上限常量');

  // 断言 2：实际生成 code-packet，验证 Code-only Diff 完整保留（不截断），且内联超预算时降级为大纲/窗口
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v4c-packet-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const feature = path.join(dir, 'feature');
  await mkdir(path.join(feature, 'evidence'), { recursive: true });

  // 构造一个足够大的生产文件，使内联预算被超出（> 90 KB）
  const bigLines = Array.from({ length: 4000 }, (_, i) => `export function helper${i}(v: number) { return v + ${i}; }`);
  await writeDeep(path.join(dir, 'repo/src/big.ts'), [
    "import { helper0 } from './other';",
    ...bigLines,
    'export function main(v: number) { return helper0(v); }',
    '',
  ].join('\n'));

  // 两个文件的完整 diff（每行各带 + 前缀），足以显著超过任何内联预算
  const diffText = [
    'diff --git a/src/big.ts b/src/big.ts',
    '--- a/src/big.ts',
    '+++ b/src/big.ts',
    '@@ -1,3 +1,4001 @@',
    ...bigLines.map((l) => `+${l}`),
    'diff --git a/src/other.ts b/src/other.ts',
    '--- a/src/other.ts',
    '+++ b/src/other.ts',
    '@@ -1 +1,2 @@',
    '+export function helper0(v: number) { return v; }',
    '+export function helperExtra(v: number) { return v * 2; }',
    '',
  ].join('\n');

  const result = await buildCodePushPacket({
    root: dir,
    feature,
    round: 'r1',
    roundNum: 1,
    isInitialReview: true,
    briefText: '# 简报\n',
    specText: '# spec\n',
    fullDiffText: diffText,
    snapRepoDir: path.join(dir, 'repo'),
  });

  const packet = await readFile(path.join(feature, result.packetRel), 'utf8');

  // 断言 2a：diff 段完整保留——被改动的每一行都必须出现在包里，不得被截断或摘要化
  assert.ok(packet.includes('export function helper3999(v: number) { return v + 3999; }'), 'diff 末行必须完整保留（不得截断）');
  assert.ok(packet.includes('export function helperExtra(v: number) { return v * 2; }'), '第二个文件的改动也必须完整保留');
  assert.ok(packet.includes('## Code-only Diff'), '包内必须保留 Code-only Diff 段');

  // 断言 2b：软预算表述必须在包内可见，并明示不截断 diff
  assert.match(packet, /软预算/, '包内须表述为软预算');
  assert.match(packet, /不截断 Code-only Diff/, '包内须明示不截断 Code-only Diff');

  // 断言 3（运行时）：超出内联预算的大文件须**逐文件**降级为大纲/窗口，而不是被整体丢弃或全文内联
  // 断言必须绑定到 `src/big.ts` 这一行本身（降级标记逐文件生成），不得用「包里出现任一关键词」判定。
  assert.match(
    packet,
    /- `src\/big\.ts`（90 KB 软预算已用尽，已降级为结构大纲与变动窗口、未全文内联/,
    '超出内联预算的文件须逐文件标注降级（结构大纲与变动窗口），而非全文内联',
  );
  assert.match(
    packet,
    /### `src\/big\.ts`（软预算已用尽未内联，变动区间 L\d+-\d+ \/ 共 \d+ 行）/,
    '超出内联预算的文件须给出变动区间窗口',
  );
  // 全文内联的判据：该文件的**内容**不得出现在内联段（大文件正文不进包）
  const inlineSection = packet.slice(packet.indexOf('## 变更生产文件源码内联'));
  const inlineBody = inlineSection.slice(0, inlineSection.indexOf('## 输出骨架') > 0 ? inlineSection.indexOf('## 输出骨架') : inlineSection.length);
  assert.doesNotMatch(
    inlineBody,
    /export function helper3999\(v: number\)/,
    '超出内联预算的大文件正文不得被全文内联',
  );
  assert.doesNotMatch(
    inlineBody,
    /export function helper3998\(v: number\)/,
    '超出内联预算的大文件正文不得被全文内联（末行样本）',
  );
});

test('[V4C-TC05] ADR-0072 与指南口径纠偏：撤回过度宣称并补效果证据口径', async () => {
  const [adr, guide, workflow, readme] = await Promise.all([
    readFile(path.join(REPO_ROOT, 'docs/adr/0072-qa-workflow-v4-review-context-and-machine-facts.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'docs/agents/qa-workflow-guide.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'docs/agents/qa-workflow.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'tooling/scripts/README.md'), 'utf8'),
  ]);

  // 断言 1：撤回已否决的过度宣称（允许出现在「已撤回的过度宣称（不得再引用）」清单中）
  const claimsSection = adr.slice(adr.indexOf('### 已撤回的过度宣称'), adr.indexOf('### 验证方式声明'));
  const adrBody = adr.slice(0, adr.indexOf('### 已撤回的过度宣称')) + adr.slice(adr.indexOf('### 验证方式声明'));
  for (const [label, pattern] of [
    ['Stage C 7/7 全部 sealed', /7\/7 全部 `sealed`/],
    ['100% 盲注召回', /100% 盲注召回/],
    ['历史缺陷 100% 召回', /历史缺陷 100% 召回/],
    ['注意力 U 型最佳甜蜜区', /注意力 U 型最佳甜蜜区/],
  ]) {
    assert.doesNotMatch(adrBody, pattern, `ADR 正文不得再宣称「${label}」`);
    assert.match(claimsSection, pattern, `ADR 的「已撤回的过度宣称」清单须列出「${label}」`);
  }

  // 断言 2：状态行不得再是旧口径
  assert.doesNotMatch(adr, /\*\*状态\*\*：已采纳（Phase 2 代码与文档已合入/, 'ADR 状态行须改写');

  // 断言 3：须含效果证据口径与如实说明
  assert.match(adr, /效果证据口径/, 'ADR 须补「效果证据口径」段');
  assert.match(adr, /29 次/, 'ADR 须披露 29 次运行明细');
  assert.match(adr, /K = 1|K=1/, 'ADR 须披露 K = 1 局限');
  // 断言 3（可证伪）：ADR 必须**明确**声称已覆盖双轴独立审查，并列出本轮 6 条阻断编号；
  // 若 ADR 改回「未经双轴独立审查」或漏列编号，断言必须失败——不得写成「已审/未审都 PASS」。
  // 必须能区分「经」与「未经」：用否定前瞻排除「未经阶段 6 …」的最小编辑
  assert.match(
    adr,
    /(?<!未经)经阶段 6 \*\*双轴独立审查\*\*/,
    'ADR 须明确声称已覆盖阶段 6 双轴独立审查（且不得写成「未经」）',
  );
  assert.doesNotMatch(
    adr,
    /未经阶段 6 \*\*双轴独立审查\*\*/,
    'ADR 不得同时声称「未经阶段 6 双轴独立审查」',
  );
  for (const id of ['C1', 'V1', 'V2', 'V3', 'V4', 'V5']) {
    assert.match(adr, new RegExp('^\\| .' + id + '. \\|', 'm'), `ADR 的审查发现表须列出 ${id}`);
  }
  assert.match(adr, /isVerifyDiffPath/, 'ADR 须记录审查额外暴露的 diff 分类缺陷');

  // 断言 4：指南纠偏
  assert.doesNotMatch(guide, /实证表明 `low` 档即可达 100% 盲注召回/, '指南不得再宣称 low 档 100% 召回');
  assert.doesNotMatch(guide, /qa-plan\.md` 可选段 `## 已知既有失败/, '指南不得再提供基线豁免登记指引');
  assert.doesNotMatch(guide, /\[基线既有失败豁免\]/, '指南不得再宣称基线豁免机制');
  assert.doesNotMatch(guide, /直接采信/, '指南不得再保留「直接采信」');
  assert.match(guide, /模型(?:名称|别名)后缀/, '指南须保留「模型名后缀 ≠ 实发 effort」的排查方法表述');
  assert.match(guide, /output_config\.effort/, '指南须保留实发 effort 排查方法');
  assert.match(guide, /建议档位/, '指南须标注档位为建议');
  assert.match(guide, /非工作流强制|非强制/, '指南须声明档位非工作流强制');

  // 断言 5：工作流协议与 README 纠偏
  assert.doesNotMatch(workflow, /已知既有失败（基线锁定）/, 'qa-workflow.md 不得再保留基线豁免');
  assert.doesNotMatch(workflow, /required` 绑定精确行号/, 'qa-workflow.md 不得再宣称绑定精确行号');
  assert.doesNotMatch(readme, /已知既有失败（基线锁定）/, 'README 不得再保留基线豁免');
});

test('[V4C-TC07] Code 轴 diff 分类：仓库内生产 `scripts/` 目录不得被误判为 Verify 侧而剔除', () => {
  const diff = [
    'diff --git a/tooling/scripts/qa-check/plan.mjs b/tooling/scripts/qa-check/plan.mjs',
    '--- a/tooling/scripts/qa-check/plan.mjs',
    '+++ b/tooling/scripts/qa-check/plan.mjs',
    '@@ -1 +1 @@',
    '+// changed',
    'diff --git a/tooling/scripts/review-package/context-bundle.mjs b/tooling/scripts/review-package/context-bundle.mjs',
    '--- a/tooling/scripts/review-package/context-bundle.mjs',
    '+++ b/tooling/scripts/review-package/context-bundle.mjs',
    '@@ -1 +1 @@',
    '+// changed',
    'diff --git a/scripts/deploy.mjs b/scripts/deploy.mjs',
    '--- a/scripts/deploy.mjs',
    '+++ b/scripts/deploy.mjs',
    '@@ -1 +1 @@',
    '+// changed',
    'diff --git a/apps/web/src/app/page.tsx b/apps/web/src/app/page.tsx',
    '--- a/apps/web/src/app/page.tsx',
    '+++ b/apps/web/src/app/page.tsx',
    '@@ -1 +1 @@',
    '+// changed',
    'diff --git a/.scratch/feat/scripts/tc01.mjs b/.scratch/feat/scripts/tc01.mjs',
    '--- a/.scratch/feat/scripts/tc01.mjs',
    '+++ b/.scratch/feat/scripts/tc01.mjs',
    '@@ -1 +1 @@',
    '+// changed',
    'diff --git a/apps/web/src/app/page.test.tsx b/apps/web/src/app/page.test.tsx',
    '--- a/apps/web/src/app/page.test.tsx',
    '+++ b/apps/web/src/app/page.test.tsx',
    '@@ -1 +1 @@',
    '+// changed',
  ].join('\n');

  const parsed = splitUnifiedDiffByFile(diff, '/repo/root');
  const byPath = new Map(parsed.sections.map((s) => [s.path, s.isVerify]));

  // 生产代码（即使位于 scripts/ 目录）必须留在 Code 轴
  assert.equal(byPath.get('tooling/scripts/qa-check/plan.mjs'), false, 'tooling/scripts 下的生产代码不得被剔除');
  assert.equal(byPath.get('tooling/scripts/review-package/context-bundle.mjs'), false, 'tooling/scripts 下的生产代码不得被剔除');
  assert.equal(byPath.get('scripts/deploy.mjs'), false, '仓库根 scripts/ 下的生产代码不得被剔除');
  assert.equal(byPath.get('apps/web/src/app/page.tsx'), false, '普通生产代码不得被剔除');

  // 测试与特性产物仍归 Verify 侧
  assert.equal(byPath.get('.scratch/feat/scripts/tc01.mjs'), true, '特性目录过程脚本仍归 Verify 侧');
  assert.equal(byPath.get('apps/web/src/app/page.test.tsx'), true, '测试文件仍归 Verify 侧');
});

test('[V4C-TC06] 模板逐字节同步、研究工具标注与离线工具不入模板', async () => {
  // 断言 1：13 个脚本与安装模板逐字节一致
  const pairs = [
    ['tooling/scripts/qa-spec-review.mjs', 'qa-spec-review.mjs'],
    ['tooling/scripts/qa-run.mjs', 'qa-run.mjs'],
    ['tooling/scripts/qa-browser-helper.mjs', 'qa-browser-helper.mjs'],
    ['tooling/scripts/review-package.mjs', 'review-package.mjs'],
    ['tooling/scripts/review-package/context-bundle.mjs', 'review-package/context-bundle.mjs'],
    ['tooling/scripts/review-package/dispatch-bundle.mjs', 'review-package/dispatch-bundle.mjs'],
    ['tooling/scripts/review-package/seal.mjs', 'review-package/seal.mjs'],
    ['tooling/scripts/review-package/snapshot.mjs', 'review-package/snapshot.mjs'],
    ['tooling/scripts/review-package/core.mjs', 'review-package/core.mjs'],
    ['tooling/scripts/review-package/triage-scaffold.mjs', 'review-package/triage-scaffold.mjs'],
    ['tooling/scripts/qa-check/plan.mjs', 'qa-check/plan.mjs'],
    ['tooling/scripts/qa-check/acceptance.mjs', 'qa-check/acceptance.mjs'],
    ['tooling/scripts/qa-check/review-triage.mjs', 'qa-check/review-triage.mjs'],
  ];
  for (const [src, tpl] of pairs) {
    const a = await readFile(path.join(REPO_ROOT, src));
    const b = await readFile(path.join(TEMPLATE_ROOT, tpl));
    assert.equal(a.equals(b), true, `${src} 与安装模板 ${tpl} 必须逐字节一致`);
  }

  // 断言 2：离线研究工具不得进入安装模板
  for (const name of ['eval-review-replay.mjs', 'eval-review-variants.mjs', 'eval-blind-mutations.mjs']) {
    await assert.rejects(
      () => readFile(path.join(TEMPLATE_ROOT, name)),
      '离线研究工具不得进入安装模板',
    );
  }

  // 断言 2b：安装模板必须保留可移植占位符且不得含本仓私货
  const tplWorkflow = await readFile(path.join(TEMPLATE_ROOT, 'qa-workflow.md'), 'utf8');
  for (const placeholder of ['{DEV_COMMAND}', '{WEB_PORT}', '{E2E_COMMAND}', '{E2E_DIR}', '{CORE_LINKS}', '{TEST_COMMAND}']) {
    assert.ok(tplWorkflow.includes(placeholder), `安装模板必须保留占位符 ${placeholder}`);
  }
  assert.doesNotMatch(
    tplWorkflow,
    /@repo\/web|test_user|AI 聚合平台|pnpm (?:qa:|dev:probe|test:tooling)|pnpm dev:web|pnpm --filter/,
    '安装模板不得含本仓私货',
  );
  assert.match(tplWorkflow, /verify-machine-facts\.md/, '安装模板须同步 v4 上下文包说明');
  assert.match(tplWorkflow, /code-packet\.md/, '安装模板须同步 v4 上下文包说明');
  assert.doesNotMatch(tplWorkflow, /已知既有失败（基线锁定）/, '安装模板不得再保留基线豁免');

  // 断言 2c：安装模板与仓库正本的**门禁语义表述必须一致**（防「改了正本忘同步模板」导致
  // 按模板安装的项目拿到一条必然被拒绝的命令）。r1 的 C1（指南）与 r2 的 C2（安装模板）均为此类漂移。
  const repoWorkflow = await readFile(path.join(REPO_ROOT, 'docs/agents/qa-workflow.md'), 'utf8');
  for (const gate of ['REVIEW_CONVERGED', 'AXIS_NOT_REQUIRED', 'manualRoundApproval', '--human-approval']) {
    assert.ok(repoWorkflow.includes(gate), `仓库正本应含门禁表述「${gate}」`);
    assert.ok(tplWorkflow.includes(gate), `安装模板须与正本同步门禁表述「${gate}」`);
  }
  // 模板与正本都不得出现裸 `--allow-manual-round`（必须配 `--human-approval`）
  for (const [name, content] of [['仓库正本', repoWorkflow], ['安装模板', tplWorkflow]]) {
    assert.doesNotMatch(
      content,
      /--allow-manual-round(?!\s+--human-approval)/,
      `${name} 不得出现裸 --allow-manual-round（必须配 --human-approval）`,
    );
  }

  // 断言 3：研究工具文件头须有显著标注
  for (const name of ['eval-review-replay.mjs', 'eval-review-variants.mjs', 'eval-blind-mutations.mjs']) {
    const head = (await readFile(path.join(REPO_ROOT, 'tooling/scripts', name), 'utf8')).slice(0, 800);
    assert.match(head, /仅 Claude Code 研究工具/, `${name} 须标注「仅 Claude Code 研究工具」`);
    assert.match(head, /不属于通用工作流/, `${name} 须标注「不属于通用工作流」`);
  }
});
