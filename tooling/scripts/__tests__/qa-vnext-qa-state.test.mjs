import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  decideTriage,
  freezeQaPlan,
  parseSpecDeliveryCommands,
  recordExecution,
  renderQaPlanMd,
  renderReviewMd,
  renderTriageReportMd,
  scaffoldTriage,
  sealReviewJson,
  validateQaPlan,
  validateReviewReport,
  validateTriage,
} from '../qa-vnext/qa-state.mjs';

const CLI_PATH = path.resolve('tooling/scripts/qa-vnext/cli.mjs');

async function makeTempFeature(prefix = 'qa-vnext-state-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const featureDir = path.join(dir, '.scratch', 'demo');
  await fs.mkdir(featureDir, { recursive: true });
  return { root: dir, featureDir };
}

function samplePlan() {
  return {
    schemaVersion: 5,
    feature: '.scratch/demo',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: ['src/new-feature.ts'],
    cases: [
      {
        id: 'TC01',
        title: '核心单测场景',
        priority: 'P0',
        covers: [1],
        seam: 'unit',
        assertions: [
          { num: 1, text: '输入合法时返回成功' },
          { num: 2, text: '输入非法时抛出错误' },
        ],
      },
      {
        id: 'TC02',
        title: '真实浏览器主链路',
        priority: 'P0',
        covers: [2],
        seam: 'browser',
        visualTarget: { region: '结果卡片', locator: '[data-testid="result-card"]', viewports: ['1440x900', '390x844'] },
        assertions: [{ num: 1, text: '点击发送后显示终态结果' }],
      },
    ],
    executions: [
      {
        id: 'TC01-1',
        status: 'PASS',
        evidenceLogs: ['evidence/unit-1.log'],
        binding: { file: 'src/core.test.ts', title: 'TC01-1: 合法输入' },
      },
      {
        id: 'TC01-2',
        status: 'PASS',
        evidenceLogs: ['evidence/unit-1.log'],
        binding: { file: 'src/core.test.ts', title: 'TC01-2: 非法输入' },
      },
      {
        id: 'TC02-1',
        status: 'PASS',
        evidenceLogs: ['evidence/browser-1.log'],
        screenshots: ['screenshots/tc02-desktop.png'],
        script: 'scripts/tc02-smoke.mjs',
        observed: '结果卡片可见且文本匹配',
      },
    ],
    deliveries: [
      { command: 'node --test src/core.test.ts', log: null },
    ],
  };
}

test('Phase2-1: parseSpecDeliveryCommands 正确提取交付命令与代码块外构建豁免', () => {
  const spec = [
    '# Spec',
    '## 交付命令',
    '构建豁免：纯脚本模块无编译构建产物',
    '```bash',
    '# 注释行应忽略',
    'node --test src/core.test.ts',
    'pnpm lint',
    '```',
    '## Out of Scope',
    '- none',
  ].join('\n');

  const parsed = parseSpecDeliveryCommands(spec);
  assert.deepEqual(parsed.commands, ['node --test src/core.test.ts', 'pnpm lint']);
  assert.equal(parsed.buildExemption, '纯脚本模块无编译构建产物');

  // 代码块内的构建豁免必须无效
  const insideFence = '## 交付命令\n```bash\n构建豁免：写在代码块里无效\nnode --test\n```\n';
  const parsedInside = parseSpecDeliveryCommands(insideFence);
  assert.equal(parsedInside.buildExemption, null);
});

test('Phase2-2: qa-plan.json 校验、冻结、变更拦截与单向只读 Markdown 渲染', async (t) => {
  const { root, featureDir } = await makeTempFeature();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const plan = samplePlan();
  const v1 = validateQaPlan(plan, { specCommands: ['node --test src/core.test.ts'] });
  assert.equal(v1.ok, true, JSON.stringify(v1.issues));

  // 负向反例：deliveries 缺 spec 命令 -> DELIVERY_COMMAND_MISMATCH
  const vMismatch = validateQaPlan(plan, { specCommands: ['node --test src/core.test.ts', 'pnpm build'] });
  assert.equal(vMismatch.ok, false);
  assert.ok(vMismatch.issues.some((i) => i.code === 'DELIVERY_COMMAND_MISMATCH'));

  // 负向反例：kind === 'fix' 缺 reproductionLog -> MISSING_REPRODUCTION
  const fixPlan = { ...samplePlan(), kind: 'fix' };
  const vFix = validateQaPlan(fixPlan);
  assert.equal(vFix.ok, false);
  assert.ok(vFix.issues.some((i) => i.code === 'MISSING_REPRODUCTION'));

  // 写入并冻结计划，验证 frozenText 落盘且渲染只读 qa-plan.md
  await fs.writeFile(path.join(featureDir, 'qa-plan.json'), JSON.stringify(plan, null, 2));
  const frozen = await freezeQaPlan(featureDir);
  assert.equal(frozen.cases[0].assertions[0].frozenText, '输入合法时返回成功');
  const renderedMd = await fs.readFile(path.join(featureDir, 'qa-plan.md'), 'utf8');
  assert.match(renderedMd, /GENERATED VIEW: DO NOT EDIT/);
  assert.match(renderedMd, /TC01-1/);
  assert.match(renderedMd, /src\/core\.test\.ts/);

  // 负向反例：冻结后修改断言但未写 changeReason -> UNDECLARED_PLAN_CHANGE
  frozen.cases[0].assertions[0].text = '悄悄修改断言';
  const vChanged = validateQaPlan(frozen);
  assert.equal(vChanged.ok, false);
  assert.ok(vChanged.issues.some((i) => i.code === 'UNDECLARED_PLAN_CHANGE'));

  // 补齐 changeReason 后恢复 PASS
  frozen.cases[0].assertions[0].changeReason = '对齐新错误码契约';
  assert.equal(validateQaPlan(frozen).ok, true);

  // recordExecution 更新单行并自动重渲染 qa-plan.md
  await fs.writeFile(path.join(featureDir, 'qa-plan.json'), JSON.stringify(frozen, null, 2));
  await recordExecution(featureDir, {
    id: 'TC02-1',
    status: 'BLOCKED',
    evidenceLogs: ['evidence/browser-2.log'],
    observed: '上游配额不足 402',
  });
  const updatedMd = await fs.readFile(path.join(featureDir, 'qa-plan.md'), 'utf8');
  assert.match(updatedMd, /BLOCKED/);
  assert.match(updatedMd, /上游配额不足 402/);
});

test('Phase2-3: Review JSON 校验覆盖全部硬红线与历史 6 项对抗边界（含管道符 | 转义渲染）', () => {
  // 1) Code 轴无发现但缺 checkedScope -> CODE_NO_FINDING_NO_SCOPE
  const badNoScope = {
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: [],
    rereviews: [],
    findings: [],
    optionalSuggestions: [],
  };
  const r1 = validateReviewReport(badNoScope, 'code');
  assert.equal(r1.ok, false);
  assert.ok(r1.issues.some((i) => i.code === 'CODE_NO_FINDING_NO_SCOPE'));

  // 2) Code 轴含括号中文分号、缺失型 location 与撞号检测
  const codeDoc = {
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/a.ts'],
    rereviews: [],
    findings: [
      {
        id: 'C1',
        title: '边界缺失',
        category: '行为缺陷/竞态',
        location: { kind: 'line', path: 'src/a.ts', line: 42 },
        invariant: '不得返回 0',
        evidence: 'src/a.ts:42 返回了 0（旧实现；需改为 null）',
      },
      {
        id: 'C2',
        title: '缺少单测文件',
        category: 'Spec缺失',
        location: { kind: 'missing', path: 'src/b.test.ts', reason: '未新建' },
        invariant: 'US-2 要求覆盖',
        evidence: '仓库中无该文件',
      },
    ],
    optionalSuggestions: ['可抽离常量'],
  };
  assert.equal(validateReviewReport(codeDoc, 'code').ok, true);
  // 撞号拦截
  const collision = validateReviewReport(codeDoc, 'code', { knownIds: ['C1'] });
  assert.equal(collision.ok, false);
  assert.ok(collision.issues.some((i) => i.code === 'FINDING_ID_COLLISION'));

  // 3) Verify 轴含未转义管道符 | 的 summary（Schema 4 炸裂用例）-> JSON 通过且单向渲染自动转义 \|
  const verifyDoc = {
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/a.test.ts'],
    rereviews: [],
    findings: [
      {
        id: 'V1',
        title: 'TC01-2 为弱断言',
        category: '假绿/不可证伪',
        location: { kind: 'line', path: 'src/a.test.ts', line: 28 },
        invariant: '需校验精确错误码',
        evidence: '仅调用 toBeDefined()',
      },
    ],
    coverage: {
      units: [
        {
          ids: ['TC01-1'],
          verdict: '已核实',
          citation: { path: 'src/a.test.ts', line: 12 },
          summary: '校验 a | b 均成立（含嵌套 (line 12) 说明）',
          changeReview: '不适用',
        },
        {
          ids: ['TC01-2'],
          verdict: '未核实',
          citation: { path: 'src/a.test.ts', line: 28 },
          summary: '断言过弱',
          changeReview: '不适用',
          linkedFindingId: 'V1',
        },
      ],
      sampled: { files: ['src/helper.test.ts'], summary: '抽检 2 条辅助断言，无发现' },
    },
    optionalSuggestions: [],
  };
  const vOk = validateReviewReport(verifyDoc, 'verify', {
    requiredUnitRowIds: ['TC01-1', 'TC01-2'],
    hasSampledUnits: true,
  });
  assert.equal(vOk.ok, true, JSON.stringify(vOk.issues));
  const verifyMd = renderReviewMd(verifyDoc);
  assert.match(verifyMd, /校验 a \\\| b 均成立/);

  // 4) 负向反例：未核实但未关联本轮 V<n> -> UNVERIFIED_WITHOUT_FINDING
  const badVerify = structuredClone(verifyDoc);
  delete badVerify.coverage.units[1].linkedFindingId;
  const vBad = validateReviewReport(badVerify, 'verify', { requiredUnitRowIds: ['TC01-1', 'TC01-2'] });
  assert.equal(vBad.ok, false);
  assert.ok(vBad.issues.some((i) => i.code === 'UNVERIFIED_WITHOUT_FINDING'));

  // 5) 负向反例：r2 漏复核 pendingIds -> FINDING_NOT_REREVIEWED
  const r2Missing = {
    schemaVersion: 5,
    round: 'r2',
    axis: 'code',
    checkedScope: ['src/a.ts'],
    rereviews: [],
    findings: [],
    optionalSuggestions: [],
  };
  const vR2 = validateReviewReport(r2Missing, 'code', { pendingIds: ['C1'] });
  assert.equal(vR2.ok, false);
  assert.ok(vR2.issues.some((i) => i.code === 'FINDING_NOT_REREVIEWED'));
});

test('Phase2-4: sealReviewJson、scaffoldTriage、decideTriage 与 CLI 端到端闭环', async (t) => {
  const { root, featureDir } = await makeTempFeature();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await fs.mkdir(path.join(featureDir, 'review'), { recursive: true });
  const r1Code = {
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/a.ts'],
    rereviews: [],
    findings: [
      {
        id: 'C1',
        title: '空指针风险',
        category: '行为缺陷/竞态',
        location: { kind: 'line', path: 'src/a.ts', line: 15 },
        invariant: 'user 不可为空',
        evidence: 'src/a.ts:15 直接解构',
      },
    ],
    optionalSuggestions: [],
  };
  await fs.writeFile(path.join(featureDir, 'review/r1-code.json'), JSON.stringify(r1Code, null, 2));

  // 正式 seal 生成 .source.json 与只读 r1-code.md
  const sealed = await sealReviewJson(featureDir, {
    axis: 'code',
    round: 'r1',
    nonce: 'nonce-123',
    host: 'claude-code',
    reviewerKind: 'subagent',
    fileRel: 'review/r1-code.json',
    codeTreeOid: 'a'.repeat(40),
    qaTreeOid: 'b'.repeat(40),
  });
  assert.match(sealed.receiptLine, /^QA_REVIEW_RECEIPT: nonce-123\|[0-9a-f]{64}$/);
  const renderedCodeMd = await fs.readFile(path.join(featureDir, 'review/r1-code.md'), 'utf8');
  assert.match(renderedCodeMd, /## \[C1\] 空指针风险/);

  // 禁止覆盖已有 .source.json 凭据
  await assert.rejects(
    () => sealReviewJson(featureDir, {
      axis: 'code',
      round: 'r1',
      nonce: 'nonce-123',
      host: 'claude-code',
      reviewerKind: 'subagent',
      fileRel: 'review/r1-code.json',
    }),
    /RECEIPT_EXISTS/,
  );

  // scaffoldTriage 自动生成 triage.json 与只读 review-report.md
  const scaffolded = await scaffoldTriage(featureDir, { host: 'claude-code', mode: 'subagent' });
  assert.equal(scaffolded.items.length, 1);
  assert.equal(scaffolded.items[0].id, 'C1');
  assert.equal(scaffolded.items[0].tier, '本次修');
  assert.equal(scaffolded.items[0].status, '待修');
  assert.equal(validateTriage(scaffolded, { expectedFindingIds: ['C1'] }).ok, true);

  // decideTriage 1 行改档并自动重渲染 review-report.md
  const decided = await decideTriage(featureDir, 'C1', {
    tier: '驳回',
    status: '人工接受',
    reason: 'ADR-0075 明确允许该场景',
  });
  assert.equal(decided.items[0].tier, '驳回');
  assert.equal(decided.items[0].status, '人工接受');
  const reportMd = await fs.readFile(path.join(featureDir, 'review-report.md'), 'utf8');
  assert.match(reportMd, /GENERATED VIEW: DO NOT EDIT/);
  assert.match(reportMd, /\| C1 \| code \| r1 \| 驳回 \| 人工接受 \|/);

  // CLI 端到端测试 triage decide 与 plan verify（含构建豁免）
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：纯脚本单测无编译构建产物\n```bash\nnode --test src/core.test.ts\n```\n');
  await fs.writeFile(path.join(featureDir, 'qa-plan.json'), JSON.stringify(samplePlan(), null, 2));
  const verifyRun = spawnSync(process.execPath, [CLI_PATH, 'plan', 'verify', '.scratch/demo'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(verifyRun.status, 0, verifyRun.stderr);

  const decideRun = spawnSync(process.execPath, [
    CLI_PATH, 'triage', 'decide', '.scratch/demo', 'C1',
    '--tier', '本次修', '--status', '已修', '--evidence', 'evidence/fix-1.log',
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(decideRun.status, 0, decideRun.stderr);
  const finalTriage = JSON.parse(await fs.readFile(path.join(featureDir, 'triage.json'), 'utf8'));
  assert.equal(finalTriage.items[0].status, '已修');
  assert.deepEqual(finalTriage.items[0].evidenceLogs, ['evidence/fix-1.log']);

  // 禁止非 review/*.json 路径或 round 不一致封存
  await assert.rejects(
    () => sealReviewJson(featureDir, {
      axis: 'code',
      round: 'r1',
      nonce: 'nonce-123',
      host: 'claude-code',
      fileRel: 'review/r1-code.md',
    }),
    /INVALID_REVIEW_FILE/,
  );

  // 禁止 triage.json 证据路径越界
  await assert.rejects(
    () => decideTriage(featureDir, 'C1', { evidenceLogs: ['../secret.log'] }),
    /INVALID_TRIAGE_EVIDENCE_PATH/,
  );

  // renderQaPlanMd / renderTriageReportMd 纯函数冒烟
  assert.match(renderQaPlanMd(samplePlan()), /# QA 验收计划/);
  assert.match(renderTriageReportMd(finalTriage), /## 三档分流/);
});
