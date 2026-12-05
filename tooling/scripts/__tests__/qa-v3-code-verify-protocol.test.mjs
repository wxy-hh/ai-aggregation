import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const PREFLIGHT = fileURLToPath(new URL('../qa-preflight.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

function buildPlan({ cases, rows, deliveryEvidence = 'evidence/delivery.log' }) {
  return [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    ...cases,
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --version\` | \`${deliveryEvidence}\` |`,
    '',
    '## 计划变更',
    '- 无',
    '',
  ].join('\n');
}

async function setupV3Repo(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-proto-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  await writeDeep(path.join(dir, 'src/service.js'), [
    'export function computeOrderTotal(price, count) {',
    '  if (price < 0 || count < 0) return 0;',
    '  return price * count;',
    '}',
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'tests/service.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeOrderTotal } from '../src/service.js';",
    '',
    "test('计算订单总价', () => {",
    '  assert.equal(computeOrderTotal(10, 2), 20);',
    '});',
    '',
  ].join('\n'));

  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 订单计算规格',
    '## User Stories',
    '1. 正确计算订单总价并校验负值输入',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));

  const cases = [
    '### TC01: 订单总价计算',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. 正常数量与负值边界返回正确结果',
  ];
  const blockedRows = ['| TC01 | 1 | BLOCKED | 尚未执行 | | |'];
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({ cases, rows: blockedRows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-01', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src/service.js', 'tests/service.test.mjs']).status, 0);
  return { dir, feature, cases };
}

test('v3-T04-1 Code/Verify 新双轴、C/V 编号、可选建议不入表、预锚宽容封存与防撞号', async (t) => {
  const { dir, feature, cases } = await setupV3Repo(t);
  await writeFile(path.join(dir, 'src/service.js'), [
    'export function computeOrderTotal(price, count) {',
    '  if (price < 0 || count < 0) return 0;',
    '  return price * count; // 已验证参数',
    '}',
    '',
  ].join('\n'));
  const unitRun = runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']);
  assert.equal(unitRun.status, 0);

  const rows = ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'];
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({ cases, rows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  // 1) 验证机器预锚写入 checklist 与 skeleton，且不为 :1 或 <行号>
  const checklist = JSON.parse(await readFile(path.join(feature, '_qa/spec-review-checklist.json'), 'utf8'));
  const anchor = checklist.reviewUnits?.[0]?.anchor;
  assert.match(anchor ?? '', /^tests\/service\.test\.mjs:[2-9]\d*$/, `预锚行号应精确定位断言行，实际：${anchor}`);
  const skeleton = await readFile(path.join(feature, '_qa/spec-review-skeleton.md'), 'utf8');
  assert.ok(skeleton.includes(anchor), `Verify 骨架应包含预锚位置 ${anchor}`);
  assert.doesNotMatch(skeleton, /<行号>/, '预锚骨架不应再留 <行号> 占位符');

  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);

  // 2) Code 轴使用 [C1] 与文末可选建议（不阻断）
  await writeDeep(path.join(feature, 'review/r1-code.md'), [
    '### [C1] `src/service.js:2` 负值价格未返回明确错误提示，直接归零可能掩盖非法调用',
    '- 阻断类别：Spec缺失',
    '- 定位：`src/service.js:2`',
    '- 问题归属：Spec 实现边界缺失',
    '- 建议：校验失败显式抛出范围异常或返回状态说明',
    '',
    '## 可选建议（不阻断）',
    '- 可顺手为 `computeOrderTotal` 补充简短 JSDoc 参数说明（不纳入分流）。',
    '- 参数顺序亦可保持与调用方一致，不做强制调整。',
    '',
  ].join('\n'));
  const v3R1Ch = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  const codeSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', v3R1Ch.nonce, '--file', 'review/r1-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(codeSeal.status, 0, codeSeal.stdout + codeSeal.stderr);

  // 3) Verify 轴验证：先测 :1 敷衍与漏响应必审单元必须被阻断，再测宽容括号备注成功 seal
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '## [V1] 测试断言覆盖偏窄',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/service.test.mjs:1` 敷衍引用 | 不适用 |',
    '',
  ].join('\n'));
  const badLine1Seal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', v3R1Ch.nonce, '--file', 'review/r1-verify.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(badLine1Seal.status, 1);
  assert.match(badLine1Seal.stderr + badLine1Seal.stdout, /SPEC_REVIEW_SOURCE_INVALID/);

  await writeFile(path.join(feature, 'review/r1-verify.md'), [
    '### [V1] `tests/service.test.mjs:6` 仅断言正常场景，未覆写负值边界输入',
    '- 阻断类别：缺失覆盖',
    '- 定位：`tests/service.test.mjs:6`',
    '- 反证说明：缺少负值 `computeOrderTotal(-1, 2)` 用例',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    `| TC01-1 | 已核实（见 V1） | \`${anchor}\` assert.equal(computeOrderTotal(10, 2), 20) 缺负值断言 | 不适用 |`,
    '',
  ].join('\n'));
  const verifySeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', v3R1Ch.nonce, '--file', 'review/r1-verify.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(verifySeal.status, 0, verifySeal.stdout + verifySeal.stderr);

  // 4) scaffold-report 生成结构化 7 列表，仅收入 C1、V1，不含可选建议与 ## 默认驳回
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]).status, 0);
  const report = await readFile(path.join(feature, 'review-report.md'), 'utf8');
  assert.match(report, /\|\s*编号\s*\|\s*轴\s*\|\s*发现轮\s*\|\s*档位\s*\|\s*状态\s*\|\s*复核轮\s*\|\s*证据与理由\s*\|/);
  assert.match(report, /\|\s*C1\s*\|\s*code\s*\|\s*r1\s*\|\s*本次修\s*\|\s*待修\s*\|/);
  assert.match(report, /\|\s*V1\s*\|\s*verify\s*\|\s*r1\s*\|\s*本次修\s*\|\s*待修\s*\|/);
  assert.doesNotMatch(report, /可选建议|JSDoc|## 默认驳回/);

  // 5) 复用历史 [C1] 且无复审状态词应触发 FINDING_ID_COLLISION
  await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(price, count) { return price < 0 || count < 0 ? 0 : price * count; }\n');
  await writeFile(path.join(dir, 'tests/service.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeOrderTotal } from '../src/service.js';",
    '',
    "test('计算订单总价', () => {",
    '  assert.equal(computeOrderTotal(10, 2), 20);',
    '  assert.equal(computeOrderTotal(-1, 2), 0);',
    '});',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeFile(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；独立双轴子代理',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | — | 静态：已确认业务需返回 0 |',
    '| V1 | verify | r1 | 本次修 | 已修 | — | `evidence/unit-r2.log` |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);
  const v3R2Ch = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeFile(path.join(feature, 'review/r2-code.md'), '## [C1] 这是一个撞号新发现描述，没有标明复审结论词\n');
  const collisionSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r2', '--axis', 'code', '--nonce', v3R2Ch.nonce, '--file', 'review/r2-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'C1',
  ]);
  assert.equal(collisionSeal.status, 1);
  assert.match(collisionSeal.stderr + collisionSeal.stdout, /FINDING_ID_COLLISION/);
});

test('v3-T04-2 结构化 7 列分流校验、r2+ INCOMPLETE_TRIAGE 漏修拦截与 r2 未收敛进入 WAITING_HUMAN', async (t) => {
  const { dir, feature, cases } = await setupV3Repo(t);
  await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return p < 0 || c < 0 ? 0 : p * c; }\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);
  const t042R1Ch = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));

  await writeDeep(path.join(feature, 'review/r1-code.md'), '## [C1] 生产边界缺说明\n- 阻断类别：Spec缺失\n- 定位：`src/service.js:1`\n');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '## [V1] 缺少负值测试',
    '- 阻断类别：缺失覆盖',
    '- 定位：`tests/service.test.mjs:6`',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实（见 V1） | `tests/service.test.mjs:6` 仅正数断言 | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', t042R1Ch.nonce, '--file', 'review/r1-code.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', t042R1Ch.nonce, '--file', 'review/r1-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]).status, 0);

  // 1) 未修待办时直接 r2 collect → 必须阻断 INCOMPLETE_TRIAGE
  const preflightBad = runCli(PREFLIGHT, dir, [feature]);
  assert.equal(preflightBad.status, 0, '待修属于在途工作流状态，不阻断静态 preflight；漏修由 r2 collect 阻断');
  const blockedCollect1 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(blockedCollect1.status, 1);
  assert.match(blockedCollect1.stderr + blockedCollect1.stdout, /INCOMPLETE_TRIAGE/);

  // 2) 改为驳回但理由为空同样阻断 INCOMPLETE_TRIAGE
  await writeFile(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；独立双轴子代理',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 已修的错误档 | 已修 | — | 静态：错写 |',
    '| C1 | code | r1 | 驳回 | — | — |  |',
    '| V1 | verify | r1 | 本次修 | 已修 | — |  |',
    '',
  ].join('\n').replace('| C1 | code | r1 | 已修的错误档 | 已修 | — | 静态：错写 |\n', ''));
  const blockedCollect2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(blockedCollect2.status, 1);
  assert.match(blockedCollect2.stderr + blockedCollect2.stdout, /INCOMPLETE_TRIAGE/);

  // 3) 补齐真实修复证据与理由后 r2 collect 放行，随后 r2 复审未修自动止损 WAITING_HUMAN
  await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return (p < 0 || c < 0) ? 0 : p * c; }\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  await writeFile(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；独立双轴子代理',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` 已补充防护 |',
    '| V1 | verify | r1 | 驳回 | — | r2 | ADR-0069 允许边界用例另案跟踪 |',
    '',
  ].join('\n'));
  const okCollectR2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(okCollectR2.status, 0, okCollectR2.stdout + okCollectR2.stderr);
  const t042R2Ch = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));

  await writeFile(path.join(feature, 'review/r2-code.md'), '[C1] 未修：仍直接返回 0 且无错误码\n');
  await writeFile(path.join(feature, 'review/r2-verify.md'), [
    '[V1] 改档不成立：负值边界为 P0 核心断言，不得驳回',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实（见 V1） | `tests/service.test.mjs:6` assert.equal(computeOrderTotal(10, 2), 20) | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r2', '--axis', 'code', '--nonce', t042R2Ch.nonce, '--file', 'review/r2-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'C1',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r2', '--axis', 'verify', '--nonce', t042R2Ch.nonce, '--file', 'review/r2-verify.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'V1',
  ]).status, 0);

  await writeFile(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；独立双轴子代理',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 未修 | r2 | `evidence/unit-r2.log` 仍需确认是否抛出异常 |',
    '| V1 | verify | r1 | 驳回 | 改档不成立 | r2 | 审查意见要求补测试 |',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'delivery-r2', '--', process.execPath, '--version']).status, 0);
  const reviewCheck = runCli(QA_CHECK, dir, ['review', feature]);
  assert.equal(reviewCheck.status, 1);
  assert.match(reviewCheck.stdout, /暂停终态:\s*WAITING_HUMAN/);
  assert.match(reviewCheck.stdout, /--allow-manual-round/);
});

test('v3-T04-3 requiredAxes 确定性路由（仅 code、仅 verify 与双轴）及跨树安全沿用', async (t) => {
  // 场景 A：仅改生产代码且只有 C1 → requiredAxes: ['code'] → 单轴 code 复审后 PASS
  {
    const { dir, feature, cases } = await setupV3Repo(t);
    await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return p < 0 || c < 0 ? 0 : p * c; }\n');
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);

    await writeDeep(path.join(feature, 'review/r1-code.md'), '## [C1] `src/service.js:1` 缺少清晰命名规范\n- 阻断类别：规范/ADR红线\n- 定位：`src/service.js:1`\n');
    await writeDeep(path.join(feature, 'review/r1-verify.md'), [
      '无发现',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/service.test.mjs:6` assert.equal(computeOrderTotal(10, 2), 20) | 不适用 |',
      '',
    ].join('\n'));
    const chA1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', chA1.nonce, '--file', 'review/r1-code.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', chA1.nonce, '--file', 'review/r1-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);

    // 仅改生产代码，测试文件不变、断言与绑定不变，仅换新证据日志重跑通过
    await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(price, count) { return price < 0 || count < 0 ? 0 : price * count; }\n');
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
      deliveryEvidence: 'evidence/delivery-r2.log',
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    await writeDeep(path.join(feature, 'review-report.md'), [
      '审查方式：宿主=Antigravity；独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` 参数已重命名并通过测试 |',
      '',
    ].join('\n'));

    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);
    const manifestR2 = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
    assert.deepEqual(manifestR2.requiredAxes, ['code'], '只改生产且无待复核 V 编号时仅应触发 code 轴');

    await writeFile(path.join(feature, 'review/r2-code.md'), '[C1] 已修：参数命名清晰，未影响逻辑\n无新增发现\n\n已核对 `src/service.js` 的本轮改动范围。\n');
    assert.equal(runCli(REVIEW_PACKAGE, dir, [
      'seal', feature, '--round', 'r2', '--axis', 'code', '--nonce', manifestR2.nonce, '--file', 'review/r2-code.md',
      '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'C1',
    ]).status, 0);
    assert.equal(runCli(QA_RUN, dir, [feature, 'delivery-r2', '--', 'node', '--version']).status, 0);

    const reviewRes = runCli(QA_CHECK, dir, ['review', feature]);
    assert.equal(reviewRes.status, 0, reviewRes.stdout + reviewRes.stderr);
    assert.match(reviewRes.stdout, /结果:\s*PASS/);
  }

  // 场景 B：仅改测试文件且只有 V1 → requiredAxes: ['verify'] → 单轴 verify 复审后 PASS
  {
    const { dir, feature, cases } = await setupV3Repo(t);
    await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(price, count) { return price < 0 || count < 0 ? 0 : price * count; }\n');
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);

    await writeDeep(path.join(feature, 'review/r1-code.md'), '无发现\n\n已核对 `tests/app.test.mjs` 的本轮改动范围。\n');
    await writeDeep(path.join(feature, 'review/r1-verify.md'), [
      '## [V1] 测试缺负值用例',
      '- 阻断类别：缺失覆盖',
      '- 定位：`tests/service.test.mjs:6`',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实（见 V1） | `tests/service.test.mjs:6` assert.equal(computeOrderTotal(10, 2), 20) | 不适用 |',
      '',
    ].join('\n'));
    const chB1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', chB1.nonce, '--file', 'review/r1-code.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', chB1.nonce, '--file', 'review/r1-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);

    // 只改测试文件，不动生产代码
    await writeFile(path.join(dir, 'tests/service.test.mjs'), [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { computeOrderTotal } from '../src/service.js';",
      '',
      "test('计算订单总价', () => {",
      '  assert.equal(computeOrderTotal(10, 2), 20);',
      '  assert.equal(computeOrderTotal(-5, 2), 0);',
      '});',
      '',
    ].join('\n'));
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
      deliveryEvidence: 'evidence/delivery-r2.log',
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    await writeDeep(path.join(feature, 'review-report.md'), [
      '审查方式：宿主=Antigravity；独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| V1 | verify | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` 已补充负值测试 |',
      '',
    ].join('\n'));

    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);
    const manifestB = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
    assert.deepEqual(manifestB.requiredAxes, ['verify'], '只改测试且无待复核 C 编号时仅应触发 verify 轴');

    await writeFile(path.join(feature, 'review/r2-verify.md'), [
      '[V1] 已修：已补充负值单测断言',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/service.test.mjs:7` assert.equal(computeOrderTotal(-5, 2), 0) | 不适用 |',
      '',
    ].join('\n'));
    assert.equal(runCli(REVIEW_PACKAGE, dir, [
      'seal', feature, '--round', 'r2', '--axis', 'verify', '--nonce', manifestB.nonce, '--file', 'review/r2-verify.md',
      '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'V1',
    ]).status, 0);
    assert.equal(runCli(QA_RUN, dir, [feature, 'delivery-r2', '--', 'node', '--version']).status, 0);

    const reviewResB = runCli(QA_CHECK, dir, ['review', feature]);
    assert.equal(reviewResB.status, 0, reviewResB.stdout + reviewResB.stderr);
    assert.match(reviewResB.stdout, /结果:\s*PASS/);
  }

  // 场景 C：同时修改生产代码与测试文件 → requiredAxes 等于 ['code', 'verify']
  {
    const { dir, feature, cases } = await setupV3Repo(t);
    await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return p < 0 || c < 0 ? 0 : p * c; }\n');
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);
    const chC1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
    await writeDeep(path.join(feature, 'review/r1-code.md'), '[C1] 示例待修\n');
    await writeDeep(path.join(feature, 'review/r1-verify.md'), [
      '无发现',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/service.test.mjs:6` assert.equal(computeOrderTotal(10, 2), 20) | 不适用 |',
      '',
    ].join('\n'));
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', chC1.nonce, '--file', 'review/r1-code.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', chC1.nonce, '--file', 'review/r1-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);

    await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return (p < 0 || c < 0) ? 0 : p * c; }\n');
    await writeFile(path.join(dir, 'tests/service.test.mjs'), [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { computeOrderTotal } from '../src/service.js';",
      '',
      "test('计算订单总价', () => {",
      '  assert.equal(computeOrderTotal(10, 2), 20);',
      '  assert.equal(computeOrderTotal(0, 5), 0);',
      '});',
      '',
    ].join('\n'));
    assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
    await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
      cases,
      rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
      deliveryEvidence: 'evidence/delivery-r2.log',
    }));
    assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
    await writeDeep(path.join(feature, 'review-report.md'), [
      '审查方式：宿主=Antigravity；独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` 已调整并补测试 |',
      '',
    ].join('\n'));
    assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);
    const manifestC = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
    assert.deepEqual(manifestC.requiredAxes, ['code', 'verify'], '生产与测试均改动时应触发双轴');
  }
});

test('v3-C2-r2-删除场景：r2 仅删除生产文件时 review-triage 与 collect 均判定必需 code 轴', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-c2-del-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);
  await writeDeep(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return p * c; }\n');
  await writeDeep(path.join(dir, 'src/obsolete.js'), 'export const OBSOLETE = 1;\n');
  await writeDeep(path.join(dir, 'tests/service.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeOrderTotal } from '../src/service.js';",
    "test('计算订单总价', () => { assert.equal(computeOrderTotal(2, 3), 6); });",
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), '# 规格\n## User Stories\n1. 移除废弃文件\n## 交付命令\n```bash\nnode --version\n```\n\n构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）\n');
  const cases = ['### TC01: 订单总价计算', '- Priority: P0', '- Covers: 1', '- Seam: unit', '#### 验证断言', '1. 正常计算'];
  await writeDeep(path.join(feature, 'qa-plan.md'), buildPlan({ cases, rows: ['| TC01 | 1 | BLOCKED | 尚未执行 | | |'] }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-01', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src/service.js', 'src/obsolete.js', 'tests/service.test.mjs']).status, 0);

  await writeFile(path.join(dir, 'src/service.js'), 'export function computeOrderTotal(p, c) { return Math.max(0, p * c); }\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  const colR1 = runCli(REVIEW_PACKAGE, dir, ['collect', feature]);
  assert.equal(colR1.status, 0, colR1.stdout + colR1.stderr);
  const c2R1Ch = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r1-code.md'), '### [C1] `src/obsolete.js:1` 需移除废弃文件 src/obsolete.js\n- 阻断类别：明显冗余/死代码\n- 定位：`src/obsolete.js:1`\n');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/service.test.mjs:4` assert.equal(computeOrderTotal(2, 3), 6) | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', c2R1Ch.nonce, '--file', 'review/r1-code.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', c2R1Ch.nonce, '--file', 'review/r1-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']).status, 0);

  // r2 仅删除 src/obsolete.js（测试不变）
  await rm(path.join(dir, 'src/obsolete.js'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/service.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | r2 | 静态：已删除 src/obsolete.js |',
    '',
  ].join('\n'));
  const colR2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(colR2.status, 0, colR2.stdout + colR2.stderr);
  const manifest = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
  assert.deepEqual(manifest.requiredAxes, ['code']);

  // 验证即使有 r2-verify.md（latest === 2），缺少 r2-code.md 时 review-triage 也不得误放行跨树沿用 r1-code
  await writeDeep(path.join(feature, 'review/r2-verify.md'), [
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/service.test.mjs:4` assert.equal(computeOrderTotal(2, 3), 6) | 不适用 |',
    '',
  ].join('\n'));
  const nonRequiredVerifySeal = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--round', 'r2', '--axis', 'verify', '--nonce', manifest.nonce, '--file', 'review/r2-verify.md', '--reviewer-kind', 'subagent', '--host', 'Antigravity']);
  assert.notEqual(nonRequiredVerifySeal.status, 0);
  assert.match(nonRequiredVerifySeal.stderr, /AXIS_NOT_REQUIRED/);
  const revMissing = runCli(QA_CHECK, dir, ['review', feature]);
  assert.notEqual(revMissing.status, 0, 'r2 删除生产文件后缺少 r2-code.md 时 review-triage 不应放行');
  assert.match(revMissing.stdout, /REVIEW_RAW_MISSING/);

  // 清除未封存的非必审轴 r2-verify.md，补齐 r2-code.md 后，r2 应可沿用 r1-verify 并 PASS
  await rm(path.join(feature, 'review/r2-verify.md'));
  await writeDeep(path.join(feature, 'review/r2-code.md'), '[C1] 已修：已确认删除 src/obsolete.js\n');
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r2', '--axis', 'code', '--nonce', manifest.nonce, '--file', 'review/r2-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity', '--pending-ids', 'C1',
  ]).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'delivery-r2', '--', 'node', '--version']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: ['| TC01 | 1 | PASS | `evidence/unit-r2.log` | `tests/service.test.mjs` › 计算订单总价 | |'],
    deliveryEvidence: 'evidence/delivery-r2.log',
  }));
  const revOk = runCli(QA_CHECK, dir, ['review', feature]);
  assert.equal(revOk.status, 0, revOk.stdout + revOk.stderr);
  assert.match(revOk.stdout, /结果:\s*PASS/);
});
