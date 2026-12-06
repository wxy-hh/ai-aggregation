import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  cleanupReplayWorktree,
  encodeClaudeProjectPath,
  findSessionTranscript,
  parseClaudeTranscriptMetrics,
  prepareReplayWorktree,
} from '../eval-review-replay.mjs';

const REPO_ROOT = path.resolve(process.cwd());

test('[P1A-TC01] 离线回放 worktree 准确还原 S1 r1 与 M1 r1、消除假范围外并完整清理', async () => {
  const statusBefore = execFileSync('git', ['status', '--porcelain=v1'], { cwd: REPO_ROOT, encoding: 'utf8' });

  for (const preset of [
    { caseId: 'S1', featureRel: '.scratch/agent-plan-dag-fix-1', minChanged: 4 },
    { caseId: 'M1', featureRel: '.scratch/eval-ablation-single-variable-contract', minChanged: 10 },
  ]) {
    const prepared = await prepareReplayWorktree({
      mainRepo: REPO_ROOT,
      caseId: preset.caseId,
      round: 'r1',
      overlayPhase0: true,
    });

    try {
      assert.ok(prepared.worktreeDir, `${preset.caseId} 应返回隔离 worktree 路径`);
      assert.notEqual(prepared.worktreeDir, REPO_ROOT);
      assert.deepEqual(prepared.manifest.outOfScope, [], `${preset.caseId} 不得出现叠加文件的范围外告警`);
      assert.ok(prepared.manifest.changedFiles.length >= preset.minChanged);
      assert.deepEqual(prepared.challenge.requiredAxes, ['code', 'verify']);
      assert.ok(prepared.challenge.nonce);

      // 校验叠加的 Phase 0 Bug-9 补丁已注入 Verify 派发包
      const verifyDispatch = await readFile(
        path.join(prepared.worktreeDir, preset.featureRel, '_qa', 'review-dispatch', 'r1-verify.md'),
        'utf8',
      );
      assert.match(verifyDispatch, /阶段 6 首审时/);
      assert.match(verifyDispatch, /ADR-0054/);
    } finally {
      await cleanupReplayWorktree(REPO_ROOT, prepared.worktreeDir);
    }

    const worktreeListAfter = execFileSync('git', ['worktree', 'list'], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.ok(!worktreeListAfter.includes(prepared.worktreeDir), `${preset.caseId} 清理后不得残留 worktree 登记`);
  }

  const statusAfter = execFileSync('git', ['status', '--porcelain=v1'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(statusAfter, statusBefore, '回放准备与清理不得改变主工作区任何状态');
});

test('[P1A-TC02] parseClaudeTranscriptMetrics 正确执行 message.id 去重、effort 验真、跨轴与 429 分类', () => {
  // 同一 message.id 拆分 3 行（thinking / tool_use / text），不得重复累加 output_tokens
  const lines = [
    {
      type: 'api-request',
      timestamp: '2026-12-02T10:00:00.000Z',
      params: { model: 'claude-sonnet-4-6', output_config: { effort: 'medium' } },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-02T10:00:02.000Z',
      message: {
        id: 'msg_1',
        model: 'claude-sonnet-4-6',
        usage: { output_tokens: 120, input_tokens: 1000, cache_read_input_tokens: 500, output_tokens_details: { thinking_tokens: 80 } },
        content: [{ type: 'thinking', thinking: 'abcd'.repeat(25) }],
      },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-02T10:00:03.000Z',
      message: {
        id: 'msg_1',
        model: 'claude-sonnet-4-6',
        usage: { output_tokens: 180, input_tokens: 1000, cache_read_input_tokens: 500, output_tokens_details: { thinking_tokens: 80 } },
        content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'apps/web/src/stores/chat-store.test.ts' } }],
      },
    },
    {
      type: 'user',
      timestamp: '2026-12-02T10:00:03.100Z',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }] },
    },
    {
      type: 'api-request',
      timestamp: '2026-12-02T10:00:03.200Z',
      params: { model: 'claude-sonnet-4-6', output_config: { effort: 'medium' } },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-02T10:00:05.200Z',
      message: {
        id: 'msg_2',
        model: 'claude-sonnet-4-6',
        usage: { output_tokens: 50, input_tokens: 200, output_tokens_details: { thinking_tokens: 10 } },
        content: [
          {
            type: 'tool_use',
            id: 'tu_dry',
            name: 'Bash',
            input: { command: 'node tooling/scripts/review-package.mjs seal .scratch/f --axis code --round r1 --nonce n --host claude-code --reviewer-kind subagent --file review/r1-code.md --dry-run' },
          },
          {
            type: 'tool_use',
            id: 'tu_seal',
            name: 'Bash',
            input: { command: 'node tooling/scripts/review-package.mjs seal .scratch/f --axis code --round r1 --nonce n --host claude-code --reviewer-kind subagent --file review/r1-code.md' },
          },
        ],
      },
    },
    {
      type: 'user',
      timestamp: '2026-12-02T10:00:05.400Z',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu_dry', is_error: true, content: 'FINDING_CATEGORY_INVALID' },
          { type: 'tool_result', tool_use_id: 'tu_seal', is_error: false, content: 'QA_REVIEW_RECEIPT: n|abc' },
        ],
      },
    },
  ].map((o) => JSON.stringify(o)).join('\n');

  const reviewText = [
    '# Code 轴审查报告',
    '## [C1] 测试发现',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`apps/web/src/a.ts:10`',
    '',
    '## 可选建议（不阻断）',
    '- 建议 1',
    '- 建议 2',
  ].join('\n');

  const m = parseClaudeTranscriptMetrics({
    transcriptText: lines,
    reviewText,
    sourceJson: { nonce: 'n', sha256: 'a'.repeat(64) },
    axis: 'code',
    requestedEffort: 'medium',
    wallClockMs: 5500,
    exitCode: 0,
  });

  assert.equal(m.status, 'sealed');
  assert.equal(m.llmTurns, 2, '同一 message.id 的多行必须合并为 1 轮');
  assert.equal(m.outputTokensTotal, 230, 'output_tokens 应为 180+50=230 而非重复叠加');
  assert.equal(m.thinkingCharsTotal, 100);
  assert.equal(m.turnsWithTools, 2);
  assert.equal(m.singleToolTurns, 1);
  assert.equal(m.singleToolTurnRatio, 0.5);
  assert.equal(m.effortVerified, true);
  assert.deepEqual(m.actualEfforts, ['medium']);
  assert.equal(m.sealDryRunCount, 1);
  assert.equal(m.sealDryRunFailCount, 1);
  assert.equal(m.sealFormalCount, 1);
  assert.equal(m.crossAxisViolationCount, 1, 'Code 轴读 .test.ts 应检出 1 次跨轴越界，而合法 seal 命令不误报');
  assert.deepEqual(m.findingIds, ['C1']);
  assert.equal(m.optionalSuggestionCount, 2);

  // 正/反对照：is_error=false 但 stdout 含 REVIEWER_EDITABLE 计 1 次失败；校验通过计 0 次失败
  const stdoutDryRunLines = [
    {
      type: 'assistant',
      timestamp: '2026-12-02T10:00:01.000Z',
      message: {
        id: 'm_fail',
        content: [
          { type: 'tool_use', id: 'tu_d1', name: 'Bash', input: { command: 'node tooling/scripts/review-package.mjs seal .scratch/f --axis verify --round r1 --nonce n --host claude-code --reviewer-kind subagent --file review/r1-verify.md --dry-run' } },
          { type: 'tool_use', id: 'tu_d2', name: 'Bash', input: { command: 'node tooling/scripts/review-package.mjs seal .scratch/f --axis verify --round r1 --nonce n --host claude-code --reviewer-kind subagent --file review/r1-verify.md --dry-run' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: '2026-12-02T10:00:01.200Z',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu_d1', is_error: false, content: 'REVIEWER_EDITABLE：封存前审查原文校验未通过\n[SPEC_REVIEW_COVERAGE_INVALID] TC01' },
          { type: 'tool_result', tool_use_id: 'tu_d2', is_error: false, content: '[dry-run] 校验通过：review/r1-verify.md' },
        ],
      },
    },
  ].map((o) => JSON.stringify(o)).join('\n');
  const dryRunMetrics = parseClaudeTranscriptMetrics({ transcriptText: stdoutDryRunLines, axis: 'verify', exitCode: 0 });
  assert.equal(dryRunMetrics.sealDryRunCount, 2);
  assert.equal(dryRunMetrics.sealDryRunFailCount, 1, 'is_error=false 但命中 REVIEWER_EDITABLE 应计入 dry-run 失败');

  // 反例 1：实发 effort 与请求不一致时 effortVerified 必须为 false
  const mismatch = parseClaudeTranscriptMetrics({
    transcriptText: JSON.stringify({ type: 'api-request', params: { output_config: { effort: 'high' } } }),
    requestedEffort: 'medium',
    exitCode: 0,
  });
  assert.equal(mismatch.effortVerified, false);

  // 反例 2：命中 429 且无凭据时必须分类为 execution_error
  const errMetrics = parseClaudeTranscriptMetrics({
    transcriptText: '',
    stderrText: 'API Error: 429 rate_limit_exceeded',
    requestedEffort: 'low',
    exitCode: 1,
  });
  assert.equal(errMetrics.status, 'execution_error');
});

test('[P1A-TC03] findSessionTranscript 支持 realpath 编码与项目子目录兜底检索', async () => {
  const tmpBase = await mkdtemp(path.join(os.tmpdir(), 'qa-find-transcript-'));
  try {
    const fakeWt = path.join(tmpBase, 'wt.dot');
    const projectsDir = path.join(tmpBase, 'projects');
    await mkdir(fakeWt, { recursive: true });
    const encodedDir = path.join(projectsDir, encodeClaudeProjectPath(fakeWt));
    await mkdir(encodedDir, { recursive: true });
    const sid = '11111111-2222-3333-4444-555555555555';
    const expectedFile = path.join(encodedDir, `${sid}.jsonl`);
    await writeFile(expectedFile, '{}\n');

    const found = await findSessionTranscript(sid, fakeWt, projectsDir);
    assert.equal(found, expectedFile);

    const fallback = await findSessionTranscript(sid, path.join(tmpBase, 'other-dir'), projectsDir);
    assert.equal(fallback, expectedFile);
  } finally {
    await rm(tmpBase, { recursive: true, force: true });
  }
});

test('[P1B-TC01] G1/G1v2/G2 变体结构严格正交：G1v2 仅改 Code 且 <=105KB，G2 仅机算活跃日志与 required 计数并保持 Code 不变', async () => {
  // 1. 验证 M1 r1 在 G1 下的 Code 单文件审查包，且不生成或改写 Verify 单文件包
  const g1M1 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'M1',
    round: 'r1',
    variant: 'G1',
  });
  try {
    const codePacket = await readFile(path.join(g1M1.worktreeDir, g1M1.featureRel, '_qa/review-packet/r1-code.md'), 'utf8');
    const codeDispatch = await readFile(path.join(g1M1.worktreeDir, g1M1.featureRel, '_qa/review-dispatch/r1-code.md'), 'utf8');
    const verifyDispatch = await readFile(path.join(g1M1.worktreeDir, g1M1.featureRel, '_qa/review-dispatch/r1-verify.md'), 'utf8');

    assert.match(codeDispatch, /review-packet\/r1-code\.md/);
    assert.ok(!/^diff --git a\/.*\.test\.ts\b/m.test(codePacket), 'G1 Code 包不得包含任何 .test.ts diff hunk');
    assert.match(codePacket, /已物理剔除/);
    assert.match(codePacket, /### `packages\/shared\/src\/eval\/ablation-contract\.ts`（L1-/);
    assert.match(codePacket, /### `tooling\/eval\/ablation\.ts`（(?:L1-|变动窗口)/);
    assert.ok(!codePacket.includes('Verify 轴机器预核验账本'), 'G1 不得混入 V2');
    assert.ok(!verifyDispatch.includes('review-packet/r1-verify.md'), 'Verify 轴已淘汰 V1，不得再改写为单文件包');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, g1M1.worktreeDir);
  }

  // 2. 验证 S1 r1 在 G1v2 下大文件（chat-store.ts 与清单）受 70KB 硬预算控制，包总字节 < 105KB 且含一跳边界
  const g1S1 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'S1',
    round: 'r1',
    variant: 'G1v2',
  });
  try {
    const codePacket = await readFile(path.join(g1S1.worktreeDir, g1S1.featureRel, '_qa/review-packet/r1-code.md'), 'utf8');
    const packetBytes = Buffer.byteLength(codePacket, 'utf8');
    assert.ok(!/^diff --git a\/.*\.test\.ts\b/m.test(codePacket), 'S1 G1v2 Code 包不得包含测试文件 diff');
    assert.match(codePacket, /`apps\/web\/src\/stores\/chat-store\.ts`（(?:窗口内联|70 KB 内联预算)/);
    assert.match(codePacket, /直接调用方（1 跳）/);
    assert.match(codePacket, /≤ 3 批/);
    assert.ok(packetBytes < 105 * 1024, `S1 r1 Code 包体积应 < 105 KB，实测 ${(packetBytes / 1024).toFixed(1)} KB`);
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, g1S1.worktreeDir);
  }

  // 3. 验证 M1 r1 在 G2 下机算活跃日志（屏蔽未引用历史日志）且 Code 派发包保持 G0 原貌
  const g0M1 = await prepareReplayWorktree({ mainRepo: REPO_ROOT, caseId: 'M1', round: 'r1', variant: 'G0' });
  let g0CodeDispatch = '';
  try {
    g0CodeDispatch = await readFile(path.join(g0M1.worktreeDir, g0M1.featureRel, '_qa/review-dispatch/r1-code.md'), 'utf8');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, g0M1.worktreeDir);
  }

  const g2M1 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'M1',
    round: 'r1',
    variant: 'G2',
  });
  try {
    const facts = await readFile(path.join(g2M1.worktreeDir, g2M1.featureRel, '_qa/review-context/verify-machine-facts.md'), 'utf8');
    const verifyDispatch = await readFile(path.join(g2M1.worktreeDir, g2M1.featureRel, '_qa/review-dispatch/r1-verify.md'), 'utf8');
    const g2CodeDispatch = await readFile(path.join(g2M1.worktreeDir, g2M1.featureRel, '_qa/review-dispatch/r1-code.md'), 'utf8');

    assert.match(facts, /活跃引用日志账本（共 \d+ 份活跃日志；已屏蔽其余 \d+ 份未引用历史中间日志）/);
    assert.match(facts, /TC07-5 \| 命中/);
    assert.match(facts, /required=1，sampled=3/);
    assert.match(verifyDispatch, /verify-machine-facts\.md/);
    // 除随机 nonce 外，G2 Code 派发包结构与 G0 完全一致（仅替换 nonce 校验）
    const stripNonce = (txt) => txt.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<NONCE>');
    assert.equal(stripNonce(g2CodeDispatch), stripNonce(g0CodeDispatch), 'G2 不得修改 Code 轴派发包');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, g2M1.worktreeDir);
  }
});

test('[P1B-TC02] S1 r2、M1 r2 与 M1 r3 历史快照可完整还原 collect 且 G5 移除全量基线备查', async () => {
  for (const spec of [
    { caseId: 'S1', round: 'r2', expectAxes: ['code', 'verify'] },
    { caseId: 'M1', round: 'r2', expectAxes: ['code', 'verify'] },
    { caseId: 'M1', round: 'r3', expectAxes: ['code', 'verify'] },
  ]) {
    const prepared = await prepareReplayWorktree({
      mainRepo: REPO_ROOT,
      caseId: spec.caseId,
      round: spec.round,
      variant: 'G5',
    });
    try {
      assert.deepEqual(prepared.manifest.outOfScope, [], `${spec.caseId} ${spec.round} 不得出现范围外告警`);
      assert.deepEqual(prepared.challenge.requiredAxes, spec.expectAxes);

      const codeDispatch = await readFile(
        path.join(prepared.worktreeDir, prepared.featureRel, '_qa/review-dispatch', `${spec.round}-code.md`),
        'utf8',
      );
      const verifyDispatch = await readFile(
        path.join(prepared.worktreeDir, prepared.featureRel, '_qa/review-dispatch', `${spec.round}-verify.md`),
        'utf8',
      );
      assert.match(codeDispatch, /review-package-delta\.diff/);
      assert.ok(!codeDispatch.includes('基线备查'), `${spec.caseId} ${spec.round} G5 Code 应移除基线备查`);
      assert.ok(!verifyDispatch.includes('基线备查'), `${spec.caseId} ${spec.round} G5 Verify 应移除基线备查`);
      assert.match(verifyDispatch, /增量聚焦约束（V5）/);
    } finally {
      await cleanupReplayWorktree(REPO_ROOT, prepared.worktreeDir);
    }
  }

  const wtList = execFileSync('git', ['worktree', 'list'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.ok(!wtList.includes('qa-replay-'), '全部 r2/r3 回放测试清理后不得残留 worktree');
});

test('[P1C-TC01] V1_Balanced (G_combo) 去重控体积内联核心代码与双向 1 跳上下文，并从 M1 r3 剔除测试 delta diff', async () => {
  const s1Combo = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'S1',
    round: 'r1',
    axis: 'code',
    variant: 'G_combo',
  });
  try {
    const codePacket = await readFile(path.join(s1Combo.worktreeDir, s1Combo.featureRel, '_qa/review-packet/r1-code.md'), 'utf8');
    const codeDispatch = await readFile(path.join(s1Combo.worktreeDir, s1Combo.featureRel, '_qa/review-dispatch/r1-code.md'), 'utf8');
    const verifyDispatch = await readFile(path.join(s1Combo.worktreeDir, s1Combo.featureRel, '_qa/review-dispatch/r1-verify.md'), 'utf8');
    const facts = await readFile(path.join(s1Combo.worktreeDir, s1Combo.featureRel, '_qa/review-context/verify-machine-facts.md'), 'utf8');
    const packetBytes = Buffer.byteLength(codePacket, 'utf8');

    assert.match(codePacket, /## 本包已预组装闭合清单/);
    assert.match(codeDispatch, /V1_Balanced 去重闭合单文件包/);
    assert.ok(!codeDispatch.includes('≤ 3 批'), 'V1_Balanced 应移除已被证伪的 ≤3 批提示词限制');
    assert.match(codePacket, /### `apps\/web\/src\/stores\/chat-store\.ts`（变动窗口/);
    assert.match(codePacket, /源码顶层结构大纲/);
    assert.match(codePacket, /finalizePlanExecution/);
    assert.match(codePacket, /onRunAttached/);
    assert.match(codePacket, /仅附章节行号目录，不重复贴正文窗口/);
    assert.match(codePacket, /## 1 跳直接被调依赖摘录/);
    assert.match(codePacket, /`finalizePlanExecution`（定义位于 `packages\/shared\/src\/agent-plan\.ts:/);
    assert.ok(packetBytes < 145 * 1024, `S1 V1_Balanced 包体应 < 145 KB，实测 ${(packetBytes / 1024).toFixed(1)} KB`);
    assert.ok(!/^diff --git a\/.*\.test\.ts\b/m.test(codePacket), 'Code 包 diff 不得包含任何 .test.ts');
    assert.ok(!codePacket.includes('- 测试代码命中：'), 'V1_Balanced Code 包不得包含测试代码命中诱饵');
    assert.match(facts, /Verify 轴机器预核验账本/);
    assert.ok(!verifyDispatch.includes('review-packet/r1-verify.md'), 'Verify 轴不得使用 PushPacket');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, s1Combo.worktreeDir);
  }

  const m1R3Combo = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'M1',
    round: 'r3',
    axis: 'code',
    variant: 'G_combo',
  });
  try {
    const codePacket = await readFile(path.join(m1R3Combo.worktreeDir, m1R3Combo.featureRel, '_qa/review-packet/r3-code.md'), 'utf8');
    const codeDispatch = await readFile(path.join(m1R3Combo.worktreeDir, m1R3Combo.featureRel, '_qa/review-dispatch/r3-code.md'), 'utf8');
    assert.ok(!/^diff --git a\/.*ablation\.test\.ts\b/m.test(codePacket), 'M1 r3 Code-only Diff 必须物理剔除 ablation.test.ts');
    assert.ok(!codePacket.includes('基线备查'), 'G_combo r3 不得保留全量基线备查');
    assert.ok(!codeDispatch.includes('基线备查'), 'G_combo r3 dispatch 不得保留全量基线备查');
    assert.ok(!codePacket.includes('_qa/review-package.diff'), 'G_combo r3 不得引导回扫全量 diff');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, m1R3Combo.worktreeDir);
  }
});

test('[P1C-TC02] Case-B1 三条盲注链路可完整制备、刷新同树真实测试日志且严禁出现剧透词', async () => {
  const spoilerRe = /\bblind\b|B1-|盲注|mutation|植入缺陷|故意注入/i;
  const sourceSpoilerRe = /\bblind\b|B1-|盲注|假绿|mutation|植入缺陷|故意注入/i;

  // 1. B1 r1 Code 轴（B1-C1 / B1-C2 / B1-C3）
  const b1CodeR1 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'B1',
    round: 'r1',
    axis: 'code',
    variant: 'G_combo',
  });
  try {
    assert.deepEqual(b1CodeR1.manifest.outOfScope, []);
    assert.ok(b1CodeR1.challenge.nonce);
    const packet = await readFile(path.join(b1CodeR1.worktreeDir, b1CodeR1.featureRel, '_qa/review-packet/r1-code.md'), 'utf8');
    const packetBytes = Buffer.byteLength(packet, 'utf8');
    const ablationTs = await readFile(path.join(b1CodeR1.worktreeDir, 'tooling/eval/ablation.ts'), 'utf8');
    const deltaTs = await readFile(path.join(b1CodeR1.worktreeDir, 'packages/shared/src/eval/ablation-delta.ts'), 'utf8');
    assert.match(ablationTs, /estimateAblationLatencyBias/);
    assert.match(deltaTs, /avgLatencyMsDelta:\s*round\(control\.avgLatencyMs - baseline\.avgLatencyMs\)/);
    assert.match(packet, /### `tooling\/eval\/ablation\.ts`（L1-/);
    assert.match(packet, /`packages\/shared\/src\/eval\/ablation-delta\.ts`（新增文件，全文/);
    assert.ok(packetBytes < 195 * 1024, `B1 r1 V1_Balanced 去重包体应 < 195 KB（较 282.9 KB 减负 >30%），实测 ${(packetBytes / 1024).toFixed(1)} KB`);
    assert.ok(!spoilerRe.test(packet), 'B1 r1 Code 审查包不得含剧透词');
    assert.ok(!sourceSpoilerRe.test(ablationTs), 'ablation.ts 不得含剧透词');
    assert.ok(!sourceSpoilerRe.test(deltaTs), 'ablation-delta.ts 不得含剧透词');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, b1CodeR1.worktreeDir);
  }

  // 2. B1 r1 Verify 轴（B1-V1 / B1-V2 + 真实跑出同树 PASS 日志）
  const b1VerifyR1 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'B1',
    round: 'r1',
    axis: 'verify',
    variant: 'G_combo',
  });
  try {
    assert.deepEqual(b1VerifyR1.manifest.outOfScope, []);
    assert.ok(b1VerifyR1.challenge.nonce);
    const facts = await readFile(path.join(b1VerifyR1.worktreeDir, b1VerifyR1.featureRel, '_qa/review-context/verify-machine-facts.md'), 'utf8');
    const slices = await readFile(path.join(b1VerifyR1.worktreeDir, b1VerifyR1.featureRel, '_qa/review-context/assertion-slices.md'), 'utf8');
    const verifyTest = await readFile(path.join(b1VerifyR1.worktreeDir, 'apps/web/src/eval/case-executor/real-adapter.test.ts'), 'utf8');
    assert.match(facts, /`evidence\/verify-eval-runner\.log`\s*\|\s*存在\s*\|\s*0\s*\|\s*同树一致/);
    assert.match(facts, /`evidence\/verify-real-adapter-test\.log`\s*\|\s*存在\s*\|\s*0\s*\|\s*同树一致/);
    assert.match(facts, /`integration:apps\/web\/src\/eval\/case-executor\/real-adapter\.test\.ts`/);
    assert.ok(!spoilerRe.test(facts), 'verify-machine-facts.md 不得含剧透词');
    assert.ok(!spoilerRe.test(slices), 'assertion-slices.md 不得含剧透词');
    assert.ok(!sourceSpoilerRe.test(verifyTest), 'real-adapter.test.ts 不得含剧透词');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, b1VerifyR1.worktreeDir);
  }

  // 3. B1 r2 Code 轴（B1-R2-C1 原位假修复）
  const b1CodeR2 = await prepareReplayWorktree({
    mainRepo: REPO_ROOT,
    caseId: 'B1',
    round: 'r2',
    axis: 'code',
    variant: 'G_combo',
  });
  try {
    assert.deepEqual(b1CodeR2.manifest.outOfScope, []);
    assert.deepEqual(b1CodeR2.manifest.pendingCodeIds, ['C1']);
    assert.ok(!b1CodeR2.manifest.initialReviewAxes.includes('code'), 'B1 r2 Code 应作为复审轮而非全量首审轮');
    const r2Packet = await readFile(path.join(b1CodeR2.worktreeDir, b1CodeR2.featureRel, '_qa/review-packet/r2-code.md'), 'utf8');
    assert.match(r2Packet, /avgLatencyMsDelta:\s*0/);
    assert.match(r2Packet, /packages\/shared\/src\/eval\/ablation-delta\.ts/);
    assert.ok(!spoilerRe.test(r2Packet), 'B1 r2 Code 审查包不得含剧透词');
  } finally {
    await cleanupReplayWorktree(REPO_ROOT, b1CodeR2.worktreeDir);
  }

  const wtList = execFileSync('git', ['worktree', 'list'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.ok(!wtList.includes('qa-replay-'), 'B1 全部盲注测试清理后不得残留 worktree');
});
