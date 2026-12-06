import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const QA_SPEC_REVIEW = fileURLToPath(new URL('../qa-spec-review.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

async function setupStructuredRepo(t, { linesCount = 20, withHelper = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-1-s3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  const targetLines = Array.from({ length: linesCount }, (_, i) => (
    i === 275
      ? 'export function criticalHandler(v) { return v > 0 ? v : 0; }'
      : `const fillerLine${i + 1} = ${i + 1};`
  ));
  if (linesCount < 276) {
    targetLines[0] = 'export function calcTotal(n) { return n + 1; }';
  }
  await writeDeep(path.join(dir, 'src/target.js'), `${targetLines.join('\n')}\n`);
  if (withHelper) {
    const helperLines = Array.from({ length: 60 }, (_, i) => (
      i === 9
        ? 'export function sharedValidator(v) { return v > 0; }'
        : `const helperPad${i + 1} = ${i + 1};`
    ));
    await writeDeep(path.join(dir, 'src/helper.js'), `${helperLines.join('\n')}\n`);
  }
  await writeDeep(path.join(dir, 'tests/target.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('基础行为验证', () => {",
    '  assert.equal(1 + 1, 2);',
    '});',
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 结构化发现与旧侧 Hunk 特性',
    '## User Stories',
    '1. 精准结构化拦截与增量防假修',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));

  const makePlan = (ev = '尚未执行', st = 'BLOCKED', deliv = '待执行') => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    '### TC01: 目标行为验证',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. 基础行为保持正常',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${st} | ${ev} | \`tests/target.test.mjs\` › 基础行为验证 | |`,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --version\` | ${deliv} |`,
    '',
    '## 计划变更',
    '- 无',
    '',
  ].join('\n');

  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan());
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-1', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src', 'tests']).status, 0);

  // 首轮制造一处初始修改进入 r1 diff
  await writeDeep(path.join(dir, 'tests/target.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('基础行为验证', () => {",
    '  assert.equal(1 + 2, 3);',
    '});',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-1', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-1', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-1.log`', 'PASS', '`evidence/deliv-1.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  const collected = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(collected.status, 0, collected.stdout + collected.stderr);
  const challenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  return { dir, feature, challenge, targetLines, makePlan };
}

function validVerifySection() {
  return [
    '## 对账覆盖',
    '| 审查项 | 对账结论 | 源码引用 | 变更判定 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/target.test.mjs:4` assert.equal(1 + 2, 3) | 不适用 |',
    '',
  ].join('\n');
}

test('[TC06-1] seal 仅基于结构化阻断类别枚举与定位锚点拒封非法发现且不含自由文本正则', async (t) => {
  const { dir, feature, challenge } = await setupStructuredRepo(t);

  const invalidCases = [
    {
      label: '缺少阻断类别',
      body: '# Code\n\n## [C1] 缺少类别说明\n- 定位：`src/target.js:1`\n',
      expectRe: /FINDING_CATEGORY_INVALID/,
    },
    {
      label: '非阻断占号枚举（如代码风格偏好）',
      body: '# Code\n\n## [C1] C9 变量命名建议换个词\n- 阻断类别：代码风格偏好\n- 定位：`src/target.js:1`\n',
      expectRe: /FINDING_CATEGORY_INVALID/,
    },
    {
      label: '缺少定位',
      body: '# Code\n\n## [C1] 缺定位条目\n- 阻断类别：行为缺陷/竞态\n',
      expectRe: /FINDING_LOCATION_INVALID/,
    },
    {
      label: '裸行号范围无文件路径（如 :197-214）',
      body: '# Code\n\n## [C1] 行号写法不规范\n- 阻断类别：行为缺陷/竞态\n- 定位：`:197-214`\n',
      expectRe: /FINDING_LOCATION_INVALID/,
    },
    {
      label: '行号粘连非法非空白后缀（如 :12abc）',
      body: '# Code\n\n## [C1] 行号后粘连非法字母\n- 阻断类别：行为缺陷/竞态\n- 定位：`src/target.js:12abc`\n',
      expectRe: /FINDING_LOCATION_INVALID/,
    },
  ];

  for (const item of invalidCases) {
    await writeDeep(path.join(feature, 'review/r1-code.md'), item.body);
    const res = runCli(REVIEW_PACKAGE, dir, [
      'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce,
      '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
    ]);
    assert.notEqual(res.status, 0, `${item.label} 必须被 seal 拒绝`);
    assert.match(res.stdout + res.stderr, /REVIEWER_EDITABLE/, `${item.label} 须归类 REVIEWER_EDITABLE`);
    assert.match(res.stdout + res.stderr, item.expectRe, `${item.label} 应报预期错误码`);
  }

  // 静态核对 qa-spec-review.mjs 的结构化校验函数不包含自由文本风格关键词正则
  const specReviewSrc = await readFile(QA_SPEC_REVIEW, 'utf8');
  assert.match(specReviewSrc, /function validateStructuredFindings/);
  const fnStart = specReviewSrc.indexOf('export function validateStructuredFindings');
  const fnBody = specReviewSrc.slice(fnStart, specReviewSrc.indexOf('\nexport async function validateReviewReportForSeal', fnStart));
  assert.doesNotMatch(fnBody, /(?:偏好|命名|风格|可读性)/, 'validateStructuredFindings 不得硬编码自由文本关键词正则');
});

test('[TC06-2] seal 放行明显冗余/死代码（免不变量/反证方式）与缺失/新建锚点，且隔离文末可选建议', async (t) => {
  const { dir, feature, challenge } = await setupStructuredRepo(t);

  // Code 轴：C1 为死代码（不写不变量/反证方式），C2 为 Spec缺失（缺失/新建），文末可选建议无结构化字段与编号
  const codeBody = [
    '# Code 轴审查报告(Round 1)',
    '',
    '## [C1] 未被调用的死导出函数',
    '- 阻断类别：明显冗余/死代码',
    '- 定位：`src/target.js:1`（以及周边死分支）',
    '',
    '## [C2] Spec 要求的导出接口未创建',
    '- 阻断类别：Spec缺失',
    '- 定位：`src/missing.js`（缺失/新建）',
    '',
    '## 可选建议（不阻断）',
    '- 建议后续可顺手优化变量命名以提升可读性',
    '',
  ].join('\n');
  await writeDeep(path.join(feature, 'review/r1-code.md'), codeBody);
  const sealCode = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]);
  assert.equal(sealCode.status, 0, sealCode.stdout + sealCode.stderr);

  // Verify 轴：V1 为缺失覆盖（缺失/新建）+ 合法四列表
  const verifyBody = [
    '# Verify 轴审查报告(Round 1)',
    '',
    '## [V1] 缺少对应集成测试文件',
    '- 阻断类别：缺失覆盖',
    '- 定位：`tests/missing.test.mjs`（缺失/新建）',
    '',
    validVerifySection(),
    '## 可选建议（不阻断）',
    '- 可补充边界注释说明测试意图',
    '',
  ].join('\n');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), verifyBody);
  const sealVerify = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]);
  assert.equal(sealVerify.status, 0, sealVerify.stdout + sealVerify.stderr);

  // 验证可选建议不参与编号与分流生成
  const scaffold = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]);
  assert.equal(scaffold.status, 0, scaffold.stdout + scaffold.stderr);
  const reportText = await readFile(path.join(feature, 'review-report.md'), 'utf8');
  assert.match(reportText, /\| C1 \|/);
  assert.match(reportText, /\| C2 \|/);
  assert.match(reportText, /\| V1 \|/);
  assert.doesNotMatch(reportText, /提升可读性|边界注释/);
});

test('[TC07-1] collect r2+ 用旧侧 Hunk 窗口拦截 V4 类假修复与静态绕过，并放行前序插行顺延真改', async (t) => {
  const { dir, feature, challenge, targetLines, makePlan } = await setupStructuredRepo(t, { linesCount: 300 });

  // r1：C1 锚定 src/target.js:276
  await writeDeep(path.join(feature, 'review/r1-code.md'), [
    '# Code',
    '',
    '## [C1] 第 276 行负值逻辑存在行为缺陷',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`src/target.js:276`',
    '- 不变量：负值应显式拒绝',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), `# Verify\n\n无发现\n\n${validVerifySection()}`);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  // 场景 A（复现 V4）：仅修改第 1 行附近，旧侧 276±20 零改动，即使给出行为测试 PASS 日志也必须拦截 FIX_NOT_IN_DELTA
  const fakeFixedLines = [...targetLines];
  fakeFixedLines[0] = '// 仅修改第 1 行文件头注释';
  await writeDeep(path.join(dir, 'src/target.js'), `${fakeFixedLines.join('\n')}\n`);
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2a', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2a', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r2a.log`', 'PASS', '`evidence/deliv-r2a.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2a', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const writeTriage = (ev) => writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；Code/Verify 双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    `| C1 | code | r1 | 本次修 | 已修 | r2 | ${ev} |`,
    '',
  ].join('\n'));

  await writeTriage('`evidence/unit-r2a.log`');
  const blockedV4 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.notEqual(blockedV4.status, 0, '仅改 L1 未改 L276±20 时必须拦截');
  assert.match(blockedV4.stdout + blockedV4.stderr, /FIX_NOT_IN_DELTA/);

  // 场景 B：写「静态：<理由>」同样不得绕过源码 delta 检查
  await writeTriage('静态：已调整代码结构不涉行为');
  const blockedStatic = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.notEqual(blockedStatic.status, 0, '静态理由不能绕过源码类 delta 核验');
  assert.match(blockedStatic.stdout + blockedStatic.stderr, /FIX_NOT_IN_DELTA/);

  // 场景 C：文件顶部插入 30 行（使原 L276 顺延到新侧 L306），同时真正修改原 L276；旧侧 Hunk 精准放行
  const realFixedLines = [
    ...Array.from({ length: 30 }, (_, k) => `// 前序新增注释行 ${k + 1}`),
    ...targetLines,
  ];
  realFixedLines[30 + 275] = 'export function criticalHandler(v) { if (v < 0) throw new Error("neg"); return v; }';
  await writeDeep(path.join(dir, 'src/target.js'), `${realFixedLines.join('\n')}\n`);
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2b', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2b', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r2b.log`', 'PASS', '`evidence/deliv-r2b.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2b', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeTriage('`evidence/unit-r2b.log`');

  const collectOk = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(collectOk.status, 0, collectOk.stdout + collectOk.stderr);

  // 场景 D：r3 --allow-manual-round 时，已在 r2 复审通过的 C1（本轮仅剩新 C2）不再触发对 C1 的旧侧 hunk 误杀
  const ch2 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r2-code.md'), [
    '# Code r2',
    '',
    '- [C1] 已修：r2 已确认原位修复有效',
    '',
    '## [C2] 顶部注释区域引入说明缺失',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`src/target.js:2`',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r2', '--nonce', ch2.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md', '--pending-ids', 'C1',
  ]).status, 0);
  // 仅改动 C2 所在顶部第 2 行，未改 C1 原位行号
  realFixedLines[1] = '// 顶部新增注释行 2（已补齐说明）';
  await writeDeep(path.join(dir, 'src/target.js'), `${realFixedLines.join('\n')}\n`);
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r3', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r3', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r3.log`', 'PASS', '`evidence/deliv-r3.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-3', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；Code/Verify 双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2b.log` |',
    '| C2 | code | r2 | 本次修 | 已修 | r3 | `evidence/unit-r3.log` |',
    '',
  ].join('\n'));
  const collectR3 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r3', '--allow-manual-round', '--human-approval', '回归测试人工授权']);
  assert.equal(collectR3.status, 0, collectR3.stdout + collectR3.stderr);
});

test('[TC07-2] 跨文件移位声明移位：<新path:line>（原因）核验 delta 后放行，并在下轮派发包与 qa-check 强制高亮透传', async (t) => {
  const { dir, feature, challenge, makePlan } = await setupStructuredRepo(t, { linesCount: 300, withHelper: true });

  await writeDeep(path.join(feature, 'review/r1-code.md'), [
    '# Code',
    '',
    '## [C1] 原位第 276 行校验缺失',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`src/target.js:276`',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), `# Verify\n\n无发现\n\n${validVerifySection()}`);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  // 未动 src/target.js:276，改为修改 src/helper.js:10 抽取公共函数
  const helperRaw = (await readFile(path.join(dir, 'src/helper.js'), 'utf8')).split('\n');
  helperRaw[9] = 'export function sharedValidator(v) { if (v <= 0) throw new Error("invalid"); return true; }';
  await writeDeep(path.join(dir, 'src/helper.js'), helperRaw.join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r2.log`', 'PASS', '`evidence/deliv-r2.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const writeRelocReport = (ev) => writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；Code/Verify 双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    `| C1 | code | r1 | 本次修 | 已修 | r2 | ${ev} |`,
    '',
  ].join('\n'));

  // 1) 假移位（指向 src/helper.js 中远离 L10 的未修改行号 55）：仍报错 FIX_NOT_IN_DELTA
  await writeRelocReport('移位：`src/helper.js:55`（伪造行号）；`evidence/unit-r2.log`');
  const badReloc = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.notEqual(badReloc.status, 0, '指向未改动行号的移位必须被拦截');
  assert.match(badReloc.stdout + badReloc.stderr, /FIX_NOT_IN_DELTA/);

  // 2) 真移位（指向 src/helper.js:10）：collect 放行并生成高亮移位派发段落
  await writeRelocReport('移位：`src/helper.js:10`（校验逻辑已抽入公共函数）；`evidence/unit-r2.log`');
  const okReloc = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(okReloc.status, 0, okReloc.stdout + okReloc.stderr);

  const r2Dispatch = await readFile(path.join(feature, '_qa/review-dispatch/r2-code.md'), 'utf8');
  assert.match(r2Dispatch, /锚点移位/, '派发包必须包含高亮移位提示');
  assert.match(r2Dispatch, /src\/target\.js:276[\s\S]*src\/helper\.js:10/, '派发包必须同时列出原位与新移位锚点');

  // 完成 r2 复审并运行 qa-check review，验证 [移位核对] 高亮透传
  const r2Challenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r2-code.md'), '[C1] 已修：已核对原位调用新校验器且行为有效\n');
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r2', '--nonce', r2Challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md', '--pending-ids', 'C1',
  ]).status, 0);
  // 刷新 r2 后最终交付命令保证通过
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2-final', '--', 'node', '--version']).status, 0);
  const currentPlan = await readFile(path.join(feature, 'qa-plan.md'), 'utf8');
  await writeFile(path.join(feature, 'qa-plan.md'), currentPlan.replace('`evidence/deliv-r2.log`', '`evidence/deliv-r2-final.log`'));

  const reviewRes = runCli(QA_CHECK, dir, ['review', feature]);
  assert.equal(reviewRes.status, 0, reviewRes.stdout + reviewRes.stderr);
  assert.match(reviewRes.stdout, /\[NOTE\].*\[移位核对\].*C1.*src\/helper\.js:10/);
});

test('[TC06-3] 标题含复审状态词的新发现不得绕过结构化校验，且历史编号标题仍识别为复审回应', async (t) => {
  const { dir, feature, challenge, makePlan } = await setupStructuredRepo(t, { linesCount: 20 });

  await writeDeep(path.join(feature, 'review/r1-code.md'), [
    '# Code',
    '',
    '## [C1] 原有逻辑缺陷',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`src/target.js:1`',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), `# Verify\n\n无发现\n\n${validVerifySection()}`);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  await writeDeep(path.join(dir, 'src/target.js'), [
    'export function calcTotal(n) { return n >= 0 ? n + 1 : 0; }',
    'const extraLine = 2;',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r2.log`', 'PASS', '`evidence/deliv-r2.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；Code/Verify 双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);
  const r2Challenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));

  // 复现 ## C8 修错（回归...） 与 ## C11 修错（可选建议未改）：未写结构化字段与合法枚举必须阻断
  await writeDeep(path.join(feature, 'review/r2-code.md'), [
    '# Code r2',
    '',
    '## C1 已修',
    '已核对边界修复。',
    '',
    '## C8 修错（回归：新增分支破坏原有判定）',
    '这里故意未写阻断类别与定位。',
    '',
    '## C11 修错（副标题风格建议未改）',
    '- 阻断类别：代码品味',
    '- 定位：`src/target.js:2`',
    '',
  ].join('\n'));
  const badSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r2', '--nonce', r2Challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md', '--pending-ids', 'C1',
  ]);
  assert.notEqual(badSeal.status, 0, '标题带修错字眼的新发现缺字段/非法类别必须被 seal 阻断');
  assert.match(badSeal.stdout + badSeal.stderr, /FINDING_CATEGORY_INVALID/);
  assert.match(badSeal.stdout + badSeal.stderr, /FINDING_LOCATION_INVALID/);

  // 合规写法：C1 作为历史已登记编号保留 ## C1 已修（免写结构化字段），C8 补齐合法字段，C11 移入可选建议 -> seal 成功
  await writeDeep(path.join(feature, 'review/r2-code.md'), [
    '# Code r2',
    '',
    '## C1 已修',
    '已核对边界修复。',
    '',
    '## C8 修错（回归：新增分支破坏原有判定）',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`src/target.js:1`',
    '',
    '## 可选建议（不阻断）',
    '- 建议顺手更新副标题措辞（非阻断）。',
    '',
  ].join('\n'));
  const okSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r2', '--nonce', r2Challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md', '--pending-ids', 'C1',
  ]);
  assert.equal(okSeal.status, 0, okSeal.stdout + okSeal.stderr);
});

test('[TC07-3] delta-hunk 对 pendingIds 中缺失历史定位锚点的本次修条目阻断 FIX_NOT_IN_DELTA（声明合法移位时放行）', async (t) => {
  const { dir, feature, challenge, makePlan } = await setupStructuredRepo(t, { linesCount: 20, withHelper: true });

  // 构造历史遗留的无结构化定位锚点原文及对应凭据（模拟旧版本或历史未校验产物）
  const legacyCodeText = '# Code\n\n## [C1] 未写定位锚点的历史发现\n';
  await writeDeep(path.join(feature, 'review/r1-code.md'), legacyCodeText);
  await writeDeep(path.join(feature, 'review/r1-code.source.json'), JSON.stringify({
    schemaVersion: 1,
    round: 'r1',
    axis: 'code',
    nonce: challenge.nonce,
    sha256: createHash('sha256').update(legacyCodeText).digest('hex'),
  }, null, 2));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), `# Verify\n\n无发现\n\n${validVerifySection()}`);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  const helperRaw = (await readFile(path.join(dir, 'src/helper.js'), 'utf8')).split('\n');
  helperRaw[9] = 'export function sharedValidator(v) { return v > 10; }';
  await writeDeep(path.join(dir, 'src/helper.js'), helperRaw.join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/target.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-r2.log`', 'PASS', '`evidence/deliv-r2.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const writeReport = (ev) => writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；双轴审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    `| C1 | code | r1 | 本次修 | 已修 | r2 | ${ev} |`,
    '',
  ].join('\n'));

  // 缺历史锚点且未声明移位 -> 必须阻断 FIX_NOT_IN_DELTA（不再静默跳过）
  await writeReport('`evidence/unit-r2.log`');
  const blocked = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.notEqual(blocked.status, 0, '缺失历史定位锚点的本次修必须被 delta-hunk 阻断');
  assert.match(blocked.stdout + blocked.stderr, /FIX_NOT_IN_DELTA/);
  assert.match(blocked.stdout + blocked.stderr, /缺少可核验的结构化定位锚点/);

  // 声明合法移位且新锚点在 delta 中 -> 放行
  await writeReport('移位：`src/helper.js:10`（补充定位归属）；`evidence/unit-r2.log`');
  const passed = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
});
