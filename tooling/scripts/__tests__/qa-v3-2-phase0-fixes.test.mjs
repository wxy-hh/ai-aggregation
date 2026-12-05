import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const SPEC_REVIEW_URL = new URL('../qa-spec-review.mjs', import.meta.url);
const HELPER_URL = new URL('../qa-browser-helper.mjs', import.meta.url);
const QA_RUN_URL = new URL('../qa-run.mjs', import.meta.url);

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function runCli(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

/** 构造最小合法 1000x800 非空白 RGBA PNG 缓冲用于缩放裁剪单测 */
function buildSolidPng(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crcTable = Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    return crc >>> 0;
  });
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const name = Buffer.from(type, 'ascii');
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    name.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return out;
  };
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = (x * 3 + y) & 0xff;
      raw[px + 1] = 120;
      raw[px + 2] = 200;
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 创建带 git 基线、spec.md、qa-plan.md、源文件和单测文件的临时特性仓库 */
async function setupTempFeature(t, { extraSourceLines = 0 } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-phase0-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'tests'), { recursive: true });
  await writeFile(
    path.join(dir, 'src', 'app.js'),
    ['export function computeValue(n) {', '  return n + 1;', '}', ...Array.from({ length: extraSourceLines }, (_, i) => `// line ${i}`)].join('\n') + '\n',
  );
  await writeFile(
    path.join(dir, 'tests', 'app.test.js'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { computeValue } from '../src/app.js';",
      "test('TC01 基础计算', () => {",
      '  assert.equal(computeValue(1), 2);',
      '});',
    ].join('\n') + '\n',
  );
  git(dir, ['add', 'src/app.js', 'tests/app.test.js']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const featureRel = '.scratch/feat';
  const feature = path.join(dir, featureRel);
  await mkdir(feature, { recursive: true });
  await writeFile(
    path.join(feature, 'spec.md'),
    '# Spec\n\n## User Stories\n1. 修复行为\n\n## 交付命令\n```bash\nnode --version\n```\n',
  );
  await writeFile(
    path.join(feature, 'qa-plan.md'),
    [
      'QA Schema: 4',
      'QA Mode: inline',
      'QA Kind: feature',
      'QA Review Coverage: 2',
      '',
      '### TC01: 核心计算校验',
      '- Priority: P0',
      '- Covers: 1',
      '- Seam: unit',
      '',
      '#### 验证断言',
      '1. computeValue 返回加一结果。',
      '',
      '## 执行记录',
      '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| TC01 | 1 | BLOCKED | 尚未执行 | | |',
      '',
      '## 交付验证',
      '| 命令 | 证据 |',
      '| --- | --- |',
      '| `node --version` | 待执行 |',
      '',
      '## 计划变更',
      '- 无',
      '',
    ].join('\n'),
  );
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', featureRel, '--', 'src/app.js', 'tests/app.test.js']).status, 0);
  // 修改源码并跑通过单元测试与 acceptance 门禁
  await writeFile(
    path.join(dir, 'src', 'app.js'),
    ['export function computeValue(n) {', '  return n + 2 - 1;', '}', ...Array.from({ length: extraSourceLines }, (_, i) => `// line ${i}`)].join('\n') + '\n',
  );
  assert.equal(runCli(QA_RUN, dir, [featureRel, 'unit-1', '--', process.execPath, '--test', 'tests/app.test.js']).status, 0);
  const planAfterUnit = (await readFile(path.join(feature, 'qa-plan.md'), 'utf8')).replace(
    '| TC01 | 1 | BLOCKED | 尚未执行 | | |',
    '| TC01 | 1 | PASS | `evidence/unit-1.log` | `tests/app.test.js` › TC01 基础计算 | |',
  );
  await writeFile(path.join(feature, 'qa-plan.md'), planAfterUnit);
  const acc = runCli(QA_RUN, dir, [featureRel, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', featureRel]);
  assert.equal(acc.status, 0, acc.stderr + acc.stdout);
  return { dir, featureRel, feature };
}

async function readChallengeNonce(feature) {
  return JSON.parse(await readFile(path.join(feature, '_qa', 'review-challenge.json'), 'utf8'));
}

async function sealPassReport(dir, featureRel, feature, { round, axis, content }) {
  const challenge = await readChallengeNonce(feature);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['record-dispatch', featureRel, '--axis', axis]).status, 0);
  const reportRel = `review/${round}-${axis}.md`;
  await mkdir(path.join(feature, 'review'), { recursive: true });
  await writeFile(path.join(feature, reportRel), content);
  const sealed = runCli(REVIEW_PACKAGE, dir, [
    'seal',
    featureRel,
    '--axis',
    axis,
    '--round',
    round,
    '--nonce',
    challenge.nonce,
    '--host',
    'TestHost',
    '--reviewer-kind',
    'subagent',
    '--file',
    reportRel,
  ]);
  return { sealed, challenge };
}

test('TC01-1/2/3 Bug-1 加粗已修不回流、Bug-4 INCOMPLETE_TRIAGE 双向修复与 Bug-6 qa-plan.md delta 覆盖', async (t) => {
  const { dir, featureRel, feature } = await setupTempFeature(t);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]).status, 0);

  // r1 Code 发现 C1 锚定 src/app.js:2；r1 Verify 发现 V1 锚定 qa-plan.md:10
  const r1Code = await sealPassReport(dir, featureRel, feature, {
    round: 'r1',
    axis: 'code',
    content: '# Code(r1)\n\n## [C1] 计算表达式冗余\n- 阻断类别：明显冗余/死代码\n- 定位：`src/app.js:2`\n- 证据：冗余减法\n\n## 可选建议（不阻断）\n- 无\n',
  });
  assert.equal(r1Code.sealed.status, 0, r1Code.sealed.stderr);
  const r1Verify = await sealPassReport(dir, featureRel, feature, {
    round: 'r1',
    axis: 'verify',
    content: [
      '# Verify(r1)',
      '',
      '## [V1] qa-plan 断言描述未写清负向边界',
      '- 阻断类别：缺失覆盖',
      '- 定位：`qa-plan.md:10`',
      '- 证据：需补明边界说明',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/app.test.js:5` assert.equal | 不适用 |',
      '',
      '## 可选建议（不阻断）',
      '- 无',
      '',
    ].join('\n'),
  });
  assert.equal(r1Verify.sealed.status, 0, r1Verify.sealed.stderr);

  // 场景 A（Bug-4）：带普通代码标识符 `computeValue` + 假路径 `evidence/missing.log` 在 `静态：` 后必须被拦截
  await writeFile(
    path.join(feature, 'review-report.md'),
    [
      '审查方式：宿主=TestHost；Code/Verify 双轴独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | — | 静态：`computeValue` 已精简，见 `evidence/missing.log` |',
      '| V1 | verify | r1 | 本次修 | 已修 | — | 静态：已在 qa-plan 补清说明 |',
      '',
    ].join('\n'),
  );
  const fakePathBlocked = runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]);
  assert.notEqual(fakePathBlocked.status, 0);
  assert.match(fakePathBlocked.stderr + fakePathBlocked.stdout, /INCOMPLETE_TRIAGE.*missing\.log/s);

  // 场景 A2（Bug-4）：`静态：` 同行引用真实存在但退出码非 0 的日志同样必须报 INCOMPLETE_TRIAGE
  assert.notEqual(
    runCli(QA_RUN, dir, [featureRel, 'failed-fix', '--', process.execPath, '-e', 'process.exit(2)']).status,
    0,
  );
  await writeFile(
    path.join(feature, 'review-report.md'),
    [
      '审查方式：宿主=TestHost；Code/Verify 双轴独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | — | 静态：`computeValue` 已精简，见 `evidence/failed-fix.log` |',
      '| V1 | verify | r1 | 本次修 | 已修 | — | 静态：已在 qa-plan 补清说明 |',
      '',
    ].join('\n'),
  );
  const failedLogBlocked = runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]);
  assert.notEqual(failedLogBlocked.status, 0);
  assert.match(failedLogBlocked.stderr + failedLogBlocked.stdout, /INCOMPLETE_TRIAGE.*failed-fix\.log/s);

  // 场景 B（Bug-6 + Bug-4 代码反引号不误报）：同时修 src/app.js 与 qa-plan.md（未改仓库测试文件）并放真实日志
  await writeFile(path.join(dir, 'src', 'app.js'), 'export function computeValue(n) {\n  return n + 1;\n}\n');
  const planUpdated = (await readFile(path.join(feature, 'qa-plan.md'), 'utf8'))
    .replace('1. computeValue 返回加一结果。', '1. computeValue 返回加一结果（已补齐边界说明）。')
    .replace('## 计划变更\n- 无', '## 计划变更\n- 补充 TC01-1 边界描述');
  await writeFile(path.join(feature, 'qa-plan.md'), planUpdated);
  assert.equal(runCli(QA_RUN, dir, [featureRel, 'unit-r2', '--', process.execPath, '--test', 'tests/app.test.js']).status, 0);
  const planR2 = (await readFile(path.join(feature, 'qa-plan.md'), 'utf8')).replace('evidence/unit-1.log', 'evidence/unit-r2.log');
  await writeFile(path.join(feature, 'qa-plan.md'), planR2);
  const accR2 = runCli(QA_RUN, dir, [featureRel, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', featureRel]);
  assert.equal(accR2.status, 0, accR2.stderr + accR2.stdout);
  await writeFile(
    path.join(feature, 'review-report.md'),
    [
      '审查方式：宿主=TestHost；Code/Verify 双轴独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | — | 已清理 `computeValue` 冗余，`evidence/unit-r2.log` |',
      '| V1 | verify | r1 | 本次修 | 已修 | — | 静态：已在 `qa-plan.md` 补齐边界说明 |',
      '',
    ].join('\n'),
  );
  const r2Collect = runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]);
  assert.equal(r2Collect.status, 0, r2Collect.stderr + r2Collect.stdout);

  // r2 两轴用 Markdown 加粗 **已修** 结算 C1，且另测负向 **未修**
  const r2Code = await sealPassReport(dir, featureRel, feature, {
    round: 'r2',
    axis: 'code',
    content: '# Code(r2)\n\n## 复审结论\n- **[C1] 已修**（已确认表达式恢复简洁）\n\n**新发现：无。**\n\n已核对 `src/app.js` 的本轮改动范围。\n\n## 可选建议（不阻断）\n- 无\n',
  });
  assert.equal(r2Code.sealed.status, 0, r2Code.sealed.stderr);
  const r2Verify = await sealPassReport(dir, featureRel, feature, {
    round: 'r2',
    axis: 'verify',
    content: [
      '# Verify(r2)',
      '',
      '## 复审结论',
      '- **[V1] 已修**（计划边界说明已补全）',
      '',
      '**新发现：无。**',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/app.test.js:5` assert.equal | 变更成立（补齐边界说明） |',
      '',
      '## 可选建议（不阻断）',
      '- 无',
      '',
    ].join('\n'),
  });
  assert.equal(r2Verify.sealed.status, 0, r2Verify.sealed.stderr);

  // 场景 C（Bug-1 正反双态）：人工授权 r3 时，加粗 **已修** 的 C1/V1 均不得回流 pendingIds
  await writeFile(
    path.join(feature, 'review-report.md'),
    [
      '审查方式：宿主=TestHost；Code/Verify 双轴独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-r2.log` |',
      '| V1 | verify | r1 | 本次修 | 已修 | r2 | 静态：已在 `qa-plan.md` 补齐边界说明 |',
      '',
    ].join('\n'),
  );
  const r3Collect = runCli(REVIEW_PACKAGE, dir, [
    'collect',
    featureRel,
    '--round',
    'r3',
    '--allow-manual-round',
    '--human-approval',
    '人工复核加粗已修场景',
  ]);
  assert.equal(r3Collect.status, 0, r3Collect.stderr + r3Collect.stdout);
  const r3Challenge = await readChallengeNonce(feature);
  assert.deepEqual(r3Challenge.pendingCodeIds ?? [], []);
  assert.deepEqual(r3Challenge.pendingVerifyIds ?? [], []);

  // 负向反例：**未修** 仍必须留在 pendingCodeIds（调用底层 computeRequiredAxesForFeature 核验）
  const { computeRequiredAxesForFeature } = await import(new URL('../review-package/snapshot.mjs', import.meta.url).href);
  await writeFile(
    path.join(feature, 'review', 'r2-code.md'),
    '# Code(r2)\n\n## 复审结论\n- **[C1] 未修**（仍未修复）\n\n**新发现：无。**\n',
  );
  const pendingCheck = await computeRequiredAxesForFeature({
    feature,
    roundNum: 3,
    prevSnapRootDir: path.join(feature, '_qa', 'round-snapshots', 'r2'),
    deltaChangedFiles: [],
  });
  assert.ok(pendingCheck.pendingCodeIds.includes('C1'), '加粗 **未修** 仍必须进入 pendingCodeIds');
});

test('TC02-1/2/3 Bug-2 分号锚点、Bug-3 无发现防吞变体与 Bug-8 对账表两处根因修正', async () => {
  const {
    parsePrimaryLocationAnchor,
    hasNoFinding,
    specReviewCoverageIssues,
    countOptionalSuggestions,
  } = await import(SPEC_REVIEW_URL.href);

  // Bug-2：括号内含中文分号不截断；裸行号仍拒绝
  const anchor = parsePrimaryLocationAnchor('`tooling/eval/__tests__/ablation.test.ts:959`（缺失断言；对应 TC06-1）');
  assert.deepEqual(anchor, {
    kind: 'line',
    path: 'tooling/eval/__tests__/ablation.test.ts',
    line: 959,
    raw: 'tooling/eval/__tests__/ablation.test.ts:959',
  });
  assert.equal(parsePrimaryLocationAnchor(':12'), null);

  // Bug-3：常见变体放行 + 孤立「无」与含 [C1] 定义必拒
  assert.equal(hasNoFinding('# Code(r3)\n\n**新发现：无。**\n'), true);
  assert.equal(hasNoFinding('# Code(r3)\n\n无发现（无新增审查发现）\n'), true);
  assert.equal(hasNoFinding('# Code(r3)\n\n本轮无新增阻断发现（仅留建议）。\n'), true);
  assert.equal(hasNoFinding('# Code(r3)\n\n无\n'), false);
  assert.equal(hasNoFinding('## [C1] 真缺陷\n- 阻断类别：Spec缺失\n- 定位：`a.ts:1`\n\n**新发现：无。**\n'), false);

  // Bug-8：第 4 列带括号备注 + 未核实（见 V4）合法放行 + 真未核实仍拦截
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-cov-'));
  try {
    await mkdir(path.join(dir, 'tests'), { recursive: true });
    await writeFile(path.join(dir, 'tests', 'sample.test.js'), 'it("ok", () => {\n  expect(1).toBe(1);\n});\n');
    const checklist = {
      version: 2,
      rows: [
        { id: 'TC01-1', required: true, changed: false, seam: 'unit', sourceCandidates: ['tests/sample.test.js'] },
      ],
      reviewUnits: [{ id: 'unit:tests/sample.test.js', verificationStatus: 'required', rowIds: ['TC01-1'], sourceCandidates: ['tests/sample.test.js'] }],
    };
    const validMd = [
      '# Verify(r1)',
      '',
      '## [V4] 未补负向反例',
      '- 阻断类别：缺失覆盖',
      '- 定位：`tests/sample.test.js:2`',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 未核实（见 V4） | `tests/sample.test.js:2` expect(1).toBe(1) | 不适用（首次冻结） |',
      '',
    ].join('\n');
    const okIssues = await specReviewCoverageIssues(dir, dir, checklist, validMd);
    assert.deepEqual(okIssues, [], JSON.stringify(okIssues));

    // 负向反例：未定义 V9 时写 未核实（见 V9） 必须仍触发 SPEC_REVIEW_INCOMPLETE
    const badMd = validMd.replace('未核实（见 V4）', '未核实（见 V9）');
    const badIssues = await specReviewCoverageIssues(dir, dir, checklist, badMd);
    assert.ok(badIssues.some((item) => item.code === 'SPEC_REVIEW_INCOMPLETE'), JSON.stringify(badIssues));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 可选建议计数验证
  assert.equal(countOptionalSuggestions('## 可选建议（不阻断）\n- 无（纯代码品味放此处）\n'), 0);
  assert.equal(countOptionalSuggestions('## 可选建议（不阻断）\n- 建议一\n- 建议二\n- 建议三\n- 建议四\n'), 4);
});

test('TC03-1/2/3 Bug-7 非必审轴拦截、Bug-5 日志头重命名与 Bug-9 交付验证边界声明', async (t) => {
  const { dir, featureRel, feature } = await setupTempFeature(t);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]).status, 0);
  assert.equal(
    (await sealPassReport(dir, featureRel, feature, {
      round: 'r1',
      axis: 'code',
      content: '# Code(r1)\n\n**新发现：无。**\n\n已核对 `src/app.js` 的本轮改动范围。\n\n## 可选建议（不阻断）\n- 无\n',
    })).sealed.status,
    0,
  );
  assert.equal(
    (await sealPassReport(dir, featureRel, feature, {
      round: 'r1',
      axis: 'verify',
      content: [
        '# Verify(r1)',
        '',
        '## [V1] 测试断言缺少边界',
        '- 阻断类别：缺失覆盖',
        '- 定位：`tests/app.test.js:5`',
        '',
        '## 对账覆盖',
        '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
        '| --- | --- | --- | --- |',
        '| TC01-1 | 已核实 | `tests/app.test.js:5` assert.equal | 不适用 |',
        '',
        '## 可选建议（不阻断）',
        '- 无',
        '',
      ].join('\n'),
    })).sealed.status,
    0,
  );

  // 仅修改测试文件且待复核仅 V1 → r2 requiredAxes 只含 verify
  await writeFile(
    path.join(dir, 'tests', 'app.test.js'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { computeValue } from '../src/app.js';",
      "test('TC01 基础计算', () => {",
      '  assert.equal(computeValue(1), 2);',
      '  assert.equal(computeValue(0), 1);',
      '});',
    ].join('\n') + '\n',
  );
  assert.equal(runCli(QA_RUN, dir, [featureRel, 'unit-verify-only', '--', process.execPath, '--test', 'tests/app.test.js']).status, 0);

  // Bug-5 验证：日志头部使用新字段且不再出现 `# round:`/`# nonce:`/`# snapshotHash:`
  const logText = await readFile(path.join(feature, 'evidence', 'unit-verify-only.log'), 'utf8');
  assert.match(logText, /^# challengeRoundAtRun: r1$/m);
  assert.match(logText, /^# challengeNonceAtRun: /m);
  assert.match(logText, /^# challengeSnapshotHashAtRun: /m);
  assert.doesNotMatch(logText, /^# (?:round|nonce|snapshotHash): /m);
  const { parseRunLog } = await import(SPEC_REVIEW_URL.href);
  const parsedNew = parseRunLog(logText);
  assert.equal(parsedNew.round, 'r1');
  const parsedLegacy = parseRunLog('# qa-run v1\n# label: old\n# argv: ["node"]\n# round: r1\n# nonce: abc\n# snapshotHash: def\n# ---\n# finished: 2026-01-01T00:00:00Z\n# exit: 0\n');
  assert.equal(parsedLegacy.round, 'r1');
  assert.equal(parsedLegacy.nonce, 'abc');
  assert.equal(parsedLegacy.snapshotHash, 'def');

  const plan = (await readFile(path.join(feature, 'qa-plan.md'), 'utf8')).replace('evidence/unit-1.log', 'evidence/unit-verify-only.log');
  await writeFile(path.join(feature, 'qa-plan.md'), plan);
  assert.equal(runCli(QA_RUN, dir, [featureRel, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', featureRel]).status, 0);
  await writeFile(
    path.join(feature, 'review-report.md'),
    [
      '审查方式：宿主=TestHost；Code/Verify 双轴独立审查',
      '',
      '## 三档分流',
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| V1 | verify | r1 | 本次修 | 已修 | — | `evidence/unit-verify-only.log` |',
      '',
    ].join('\n'),
  );
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]).status, 0);
  const r2Challenge = await readChallengeNonce(feature);
  assert.deepEqual(r2Challenge.requiredAxes, ['verify']);

  // Bug-7：非必审轴 code 在 record-dispatch / record-resume / seal 上一律报 AXIS_NOT_REQUIRED
  const badDispatch = runCli(REVIEW_PACKAGE, dir, ['record-dispatch', featureRel, '--axis', 'code']);
  assert.notEqual(badDispatch.status, 0);
  assert.match(badDispatch.stderr, /AXIS_NOT_REQUIRED/);
  const badResume = runCli(REVIEW_PACKAGE, dir, ['record-resume', featureRel, '--axis', 'code']);
  assert.notEqual(badResume.status, 0);
  assert.match(badResume.stderr, /AXIS_NOT_REQUIRED/);
  await writeFile(path.join(feature, 'review', 'r2-code.md'), '# Code(r2)\n\n无发现\n\n已核对 `tests/app.test.mjs` 的本轮改动范围。\n');
  const badSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal',
    featureRel,
    '--axis',
    'code',
    '--round',
    'r2',
    '--nonce',
    r2Challenge.nonce,
    '--host',
    'TestHost',
    '--reviewer-kind',
    'subagent',
    '--file',
    'review/r2-code.md',
  ]);
  assert.notEqual(badSeal.status, 0);
  assert.match(badSeal.stderr, /AXIS_NOT_REQUIRED/);

  // Bug-9 + Bug-8 骨架提示：派发包与骨架、verify-axis.md 包含清晰说明
  const verifyDispatch = await readFile(path.join(feature, '_qa', 'review-dispatch', 'r2-verify.md'), 'utf8');
  const skeletonVerify = await readFile(path.join(feature, '_qa', 'skeleton-verify.md'), 'utf8');
  const verifyAxisDoc = await readFile(path.join(REPO_ROOT, '.claude/skills/code-review/references/verify-axis.md'), 'utf8');
  assert.match(verifyDispatch, /阶段 6.*## 交付验证.*待执行/);
  assert.match(verifyAxisDoc, /阶段 6.*## 交付验证.*待执行/);
  assert.match(skeletonVerify, /仅填清单内 TCxx-n 行/);
});

test('TC04-1/2/3 --human-approval 门禁、可选建议超 3 条 WARN 与 REVIEW_CONVERGED 输出', async (t) => {
  const { dir, featureRel, feature } = await setupTempFeature(t);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', featureRel]).status, 0);

  // Code 写 4 条可选建议 → seal 不阻断但打印 [WARN][OPTIONAL_SUGGESTIONS_LIMIT]
  const code4Suggestions = [
    '# Code(r1)',
    '',
    '无发现',
    '',
    '已核对 `tests/app.test.js` 的本轮改动范围。',
    '',
    '## 可选建议（不阻断）',
    '- 建议一',
    '- 建议二',
    '- 建议三',
    '- 建议四',
    '',
  ].join('\n');
  const codeSeal = await sealPassReport(dir, featureRel, feature, {
    round: 'r1',
    axis: 'code',
    content: code4Suggestions,
  });
  assert.equal(codeSeal.sealed.status, 0, codeSeal.sealed.stderr);
  assert.match(codeSeal.sealed.stderr, /\[WARN\]\[OPTIONAL_SUGGESTIONS_LIMIT\]/);

  const verifySeal = await sealPassReport(dir, featureRel, feature, {
    round: 'r1',
    axis: 'verify',
    content: [
      '# Verify(r1)',
      '',
      '无发现',
      '',
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
      '| TC01-1 | 已核实 | `tests/app.test.js:5` assert.equal | 不适用 |',
      '',
      '## 可选建议（不阻断）',
      '- 无',
      '',
    ].join('\n'),
  });
  assert.equal(verifySeal.sealed.status, 0, verifySeal.sealed.stderr);
  assert.doesNotMatch(verifySeal.sealed.stderr, /OPTIONAL_SUGGESTIONS_LIMIT/);

  // 零阻断达成收敛：check-ready 与 scaffold-report 均输出 REVIEW_CONVERGED
  const readyRes = runCli(REVIEW_PACKAGE, dir, ['check-ready', featureRel]);
  assert.equal(readyRes.status, 0, readyRes.stderr);
  assert.match(readyRes.stdout, /REVIEW_CONVERGED/);
  const scaffoldRes = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', featureRel, '--overwrite']);
  assert.equal(scaffoldRes.status, 0, scaffoldRes.stderr);
  assert.match(scaffoldRes.stdout, /REVIEW_CONVERGED/);

  // r3 --allow-manual-round 缺少或传入空白 --human-approval 必须阻断为 HUMAN_APPROVAL_REQUIRED
  const missingApproval = runCli(REVIEW_PACKAGE, dir, ['collect', featureRel, '--round', 'r3', '--allow-manual-round']);
  assert.notEqual(missingApproval.status, 0);
  assert.match(missingApproval.stderr, /HUMAN_APPROVAL_REQUIRED/);
  const blankApproval = runCli(REVIEW_PACKAGE, dir, ['collect', featureRel, '--round', 'r3', '--allow-manual-round', '--human-approval', '   ']);
  assert.notEqual(blankApproval.status, 0);
  assert.match(blankApproval.stderr, /HUMAN_APPROVAL_REQUIRED/);

  // 负向反例（REVIEW_CONVERGED）：本轮存在新阻断发现，以及「先已修后未修」情形均不得输出 REVIEW_CONVERGED
  const approved = runCli(REVIEW_PACKAGE, dir, [
    'collect',
    featureRel,
    '--round',
    'r3',
    '--allow-manual-round',
    '--human-approval',
    '用户批准人工加审一轮验证',
  ]);
  assert.equal(approved.status, 0, approved.stderr);
  const manifest = JSON.parse(await readFile(path.join(feature, '_qa', 'review-package.json'), 'utf8'));
  const challenge = await readChallengeNonce(feature);
  assert.equal(manifest.manualRoundApproval?.reason, '用户批准人工加审一轮验证');
  assert.equal(challenge.manualRoundApproval?.reason, '用户批准人工加审一轮验证');

  const r3CodeNew = await sealPassReport(dir, featureRel, feature, {
    round: 'r3',
    axis: 'code',
    content: '# Code(r3)\n\n## [C1] 本轮新发现\n- 阻断类别：行为缺陷/竞态\n- 定位：`src/app.js:1`\n\n## 可选建议（不阻断）\n- 无\n',
  });
  assert.equal(r3CodeNew.sealed.status, 0, r3CodeNew.sealed.stderr);
  const r3VerifyNew = await sealPassReport(dir, featureRel, feature, {
    round: 'r3',
    axis: 'verify',
    content: '# Verify(r3)\n\n无发现\n\n## 对账覆盖\n| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |\n| --- | --- | --- | --- |\n| TC01-1 | 已核实 | `tests/app.test.js:5` assert.equal | 不适用 |\n',
  });
  assert.equal(r3VerifyNew.sealed.status, 0, r3VerifyNew.sealed.stderr);
  const readyUnresolved = runCli(REVIEW_PACKAGE, dir, ['check-ready', featureRel]);
  assert.equal(readyUnresolved.status, 0, readyUnresolved.stderr);
  assert.doesNotMatch(readyUnresolved.stdout, /REVIEW_CONVERGED/);

  // 构造 r4 已修、r5 又改判未修：evaluateReviewConvergence 必须判未收敛
  const { evaluateReviewConvergence } = await import(new URL('../review-package/seal.mjs', import.meta.url).href);
  await writeFile(path.join(feature, 'review', 'r4-code.md'), '# Code(r4)\n- [C1] 已修\n');
  await writeFile(path.join(feature, 'review', 'r5-code.md'), '# Code(r5)\n- [C1] 未修（复发）\n');
  const chLatest = await readChallengeNonce(feature);
  await writeFile(path.join(feature, '_qa', 'review-challenge.json'), JSON.stringify({ ...chLatest, round: 'r5' }, null, 2));
  const convReverted = await evaluateReviewConvergence(feature);
  assert.equal(convReverted.converged, false);
  assert.ok(convReverted.unresolvedIds.includes('C1'));
});

test('TC05-1/2/3 assertAuthenticated 快失败、window.innerWidth 缩放校准与防嵌套 ego-browser', async (t) => {
  const { assertAuthenticated, captureTargetGeometry } = await import(HELPER_URL.href);
  const { detectNestedEgoBrowserCall } = await import(QA_RUN_URL.href);

  // 1) assertAuthenticated 正反双态与超时快失败
  await assert.rejects(
    () => assertAuthenticated({ url: () => 'http://127.0.0.1:3000/login?next=/chat' }),
    /AUTH_REQUIRED/,
  );
  await assert.rejects(
    () => assertAuthenticated({ url: () => new Promise(() => {}) }, { timeoutMs: 120 }),
    /AUTH_REQUIRED|超时/,
  );
  const authed = await assertAuthenticated({ url: () => 'http://127.0.0.1:3000/chat' });
  assert.equal(authed.ok, true);

  // 2) captureTargetGeometry 退化裁剪按 window.innerWidth 换算真实缩放比（如 1000 / 900 = 1.111）
  const pngDir = await mkdtemp(path.join(tmpdir(), 'qa-scale-'));
  t.after(() => rm(pngDir, { recursive: true, force: true }));
  const screenshotPath = path.join(pngDir, 'target.png');
  const fullPng = buildSolidPng(1000, 800);
  const fakePage = {
    viewportSize: () => ({ width: 1000, height: 800 }),
    evaluate: async (fn, target) => {
      if (typeof target === 'string') {
        return { target, rect: { x: 90, y: 90, width: 180, height: 90 } };
      }
      return 900;
    },
    screenshot: async ({ path: outPath }) => {
      await writeFile(outPath, fullPng);
    },
  };
  await captureTargetGeometry(fakePage, {
    target: '[data-testid="panel"]',
    screenshotPath,
    probe: () => ({ target: '[data-testid="panel"]', rect: { x: 90, y: 90, width: 180, height: 90 } }),
    assert: () => {},
  });
  const cropped = await readFile(screenshotPath);
  const croppedWidth = cropped.readUInt32BE(16);
  const croppedHeight = cropped.readUInt32BE(20);
  assert.equal(croppedWidth, 200);
  assert.equal(croppedHeight, 100);

  // 3) 防嵌套 ego-browser：注释忽略，字符串内 http:// 不吞后续代码，真实 spawn/exec 拦截且 qa-run 不落盘
  assert.equal(detectNestedEgoBrowserCall('// spawnSync("ego-browser", ["nodejs"])\nconsole.log("ok");\n'), null);
  assert.ok(detectNestedEgoBrowserCall("const u = 'http://127.0.0.1:3000'; execSync('ego-browser nodejs');\n"));
  assert.ok(detectNestedEgoBrowserCall("import { spawnSync } from 'node:child_process';\nspawnSync('ego-browser', ['nodejs']);\n"));
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-nested-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);
  await writeFile(path.join(dir, 'a.txt'), '1\n');
  git(dir, ['add', 'a.txt']);
  git(dir, ['commit', '--quiet', '-m', 'init']);
  const feat = path.join(dir, '.scratch', 'f', 'scripts');
  await mkdir(feat, { recursive: true });
  await writeFile(path.join(feat, 'nested.mjs'), "import { execSync } from 'node:child_process';\nexecSync('ego-browser nodejs');\n");
  const blockedRun = runCli(QA_RUN, dir, [
    '.scratch/f',
    'nested-case',
    '--executor',
    'ego-browser',
    '--script',
    '.scratch/f/scripts/nested.mjs',
  ]);
  assert.notEqual(blockedRun.status, 0);
  assert.match(blockedRun.stderr, /NESTED_EGO_BROWSER/);
  await assert.rejects(() => readFile(path.join(dir, '.scratch', 'f', 'evidence', 'nested-case.log'), 'utf8'));
});

test('TC06-1/2 tooling/eval 独立 tsconfig 纳管、package.json 串联与评测测试通过', async () => {
  const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(typeof pkg.scripts['typecheck:eval'], 'string');
  assert.match(pkg.scripts['typecheck:eval'], /tooling\/eval\/tsconfig\.eval\.json/);
  assert.match(pkg.scripts.typecheck, /pnpm typecheck:eval/);
  const tsconfigRaw = await readFile(path.join(REPO_ROOT, 'tooling', 'eval', 'tsconfig.eval.json'), 'utf8');
  const tsconfig = JSON.parse(tsconfigRaw);
  assert.equal(tsconfig.compilerOptions?.noEmit, true);
});

test('TC07-1/2 兼容带反引号尾注或（缺失：...）的定位锚点，以及摘要/结论未核实引用 V<n>', async (t) => {
  const { parsePrimaryLocationAnchor, specReviewCoverageIssues } = await import(SPEC_REVIEW_URL.href);

  // 正例：行尾括号含反引号与嵌套函数小括号、缺失附冒号说明
  const locWithNestedParens = parsePrimaryLocationAnchor("`apps/web/src/a.ts:191`（`vi.spyOn(x, 'fn').mockResolvedValue(undefined)`）");
  assert.equal(locWithNestedParens?.raw, 'apps/web/src/a.ts:191');
  const locMissingColon = parsePrimaryLocationAnchor('`tooling/eval/__tests__/ablation.test.ts（缺失：默认路径断言）`');
  assert.equal(locMissingColon?.raw, 'tooling/eval/__tests__/ablation.test.ts（缺失/新建）');

  // 反例：粘连非法后缀与裸行号仍拒绝
  assert.equal(parsePrimaryLocationAnchor('src/a.ts:10foo'), null);
  assert.equal(parsePrimaryLocationAnchor(':10'), null);

  // specReviewCoverageIssues 正反双态：摘要写 `（见 V1）` + V1 已定义应放行；未引用已定义 V<n> 仍阻断
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-cov-vref-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(path.join(dir, 'src', 'a.test.ts'), 'it("TC01-1", () => {\n  expect(1).toBe(1);\n});\n');
  const featureDir = path.join(dir, '.scratch', 'f');
  await mkdir(featureDir, { recursive: true });
  const checklist = {
    version: 2,
    rows: [{ id: 'TC01-1', required: true, changed: false, seam: 'unit', sourceCandidates: ['src/a.test.ts'] }],
  };

  const passMd = [
    '# Verify(r1)',
    '## [V1] 缺口',
    '- 阻断类别：缺失覆盖',
    '- 定位：`src/a.test.ts:1`',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 未核实 | `src/a.test.ts:2` 缺半边（见 V1） | 不适用 |',
  ].join('\n');
  const passIssues = await specReviewCoverageIssues(dir, featureDir, checklist, passMd);
  assert.deepEqual(passIssues, []);

  const failMd = passMd.replace('（见 V1）', '（未引用编号）');
  const failIssues = await specReviewCoverageIssues(dir, featureDir, checklist, failMd);
  assert.ok(failIssues.some((item) => item.code === 'SPEC_REVIEW_INCOMPLETE'));
});
