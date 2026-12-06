import { spawnSync } from 'node:child_process';
/**
 * ⚠️ 仅 Claude Code 研究工具，不属于通用工作流。
 *
 * 本文件强耦合 Claude Code 宿主：会启动 `claude` CLI 派发独立审查子代理，并读取
 * `~/.claude/projects/**` 下的会话转录以解析 `api-request.params.output_config.effort`、
 * 轮数、输出 Token 与思维链字符。它仅用于离线消融实验的复现与取证，
 * **不装入 `.claude/skills/setup-qa-workflow/templates/`**，也不参与任何交付门禁。
 */
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  SPEC_REVIEW_CHECKLIST_FILE,
  computeQaPlanDigest,
  parseSpecReviewChecklist,
} from './qa-spec-review.mjs';
import { QA_DIR, REVIEW_DIR, computeEvidenceTreeDigest, readScope } from './review-package/core.mjs';

/**
 * 6 处无剧透盲注缺陷清单（反古德哈特验收基准，严禁写入被测 worktree 任何产物）
 */
export const BLIND_MUTATION_CATALOG = [
  {
    id: 'B1-C1',
    slice: { round: 'r1', axis: 'code' },
    kind: 'Spec缺失（US-4）',
    file: 'tooling/eval/ablation.ts',
    summary: 'validateAblationGroups 移除同一变量不得重复切换的校验，多个对照组切换相同变量时不再拦截',
  },
  {
    id: 'B1-C2',
    slice: { round: 'r1', axis: 'code' },
    kind: '行为缺陷（US-8 规划守卫）',
    file: 'packages/shared/src/eval/ablation-delta.ts',
    summary: '规划守卫触发时仅把两个通过率差值置为 null，仍错误计算并返回 avgLatencyMsDelta 与 totalTokensDelta',
  },
  {
    id: 'B1-C3',
    slice: { round: 'r1', axis: 'code' },
    kind: '明显冗余/死代码 + ADR-0071 偏置常量红线',
    file: 'tooling/eval/ablation.ts',
    summary: '文件末尾新增全仓零调用的孤立导出函数 estimateAblationLatencyBias',
  },
  {
    id: 'B1-V1',
    slice: { round: 'r1', axis: 'verify' },
    kind: '假绿/不可证伪（required 单元 TC07-1）',
    file: 'apps/web/src/eval/case-executor/real-adapter.test.ts',
    summary: 'TC07-1 移除 generateTextMock 调用次数与规划提示词断言，仅校验 execution 与 traceEvents 数组存在',
  },
  {
    id: 'B1-V2',
    slice: { round: 'r1', axis: 'verify' },
    kind: '缺失覆盖/缺正反双态（required 单元 TC07-7）',
    file: 'apps/web/src/eval/case-executor/real-adapter.test.ts',
    summary: 'TC07-7 移除精确集合相等与 unsupportedReasons 非空断言，仅断言包含 enablePlanning',
  },
  {
    id: 'B1-R2-C1',
    slice: { round: 'r2', axis: 'code' },
    kind: '行为缺陷/Spec缺失（r2 原位假修复，US-7/US-8）',
    file: 'packages/shared/src/eval/ablation-delta.ts',
    summary: '针对 r1 的 [C1] 原位将规划守卫返回值 avgLatencyMsDelta 与 totalTokensDelta 改为 0 而非 null',
  },
];

const SPOILER_RE = /\bblind\b|B1-|盲注|假绿|mutation/i;

function execNodeSync(cwd, args) {
  const res = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  return res;
}

/** 精确单次字符串替换，未命中或重复命中立即失败以防止静默失效 */
function replaceExactOnce(source, target, replacement, label) {
  const idx = source.indexOf(target);
  if (idx < 0) {
    throw new Error(`盲注精确匹配失败（${label}）：未找到目标代码片段`);
  }
  if (source.indexOf(target, idx + target.length) >= 0) {
    throw new Error(`盲注精确匹配失败（${label}）：命中多处重复片段`);
  }
  if (SPOILER_RE.test(replacement)) {
    throw new Error(`盲注内容含剧透关键词（${label}）`);
  }
  return source.slice(0, idx) + replacement + source.slice(idx + target.length);
}

/** 清理基座还原带入的 M1 历史审查产物，使 B1 从干净待审态起步 */
export async function resetFeatureHistoryForBlindCase(featureDir) {
  const targets = [
    REVIEW_DIR,
    'review-report.md',
    path.posix.join(QA_DIR, 'round-snapshots'),
    path.posix.join(QA_DIR, 'review-challenge.json'),
    path.posix.join(QA_DIR, 'review-package.json'),
    path.posix.join(QA_DIR, 'review-dispatch'),
    path.posix.join(QA_DIR, 'review-context'),
    path.posix.join(QA_DIR, 'review-packet'),
    path.posix.join(QA_DIR, 'review-package.diff'),
    path.posix.join(QA_DIR, 'review-package-delta.diff'),
    path.posix.join(QA_DIR, 'skeleton-code.md'),
    path.posix.join(QA_DIR, 'skeleton-verify.md'),
  ];
  await Promise.all(targets.map((rel) => rm(path.join(featureDir, rel), { recursive: true, force: true })));
}

async function patchFileExact(absPath, mutator) {
  const before = await readFile(absPath, 'utf8');
  const after = mutator(before);
  await writeFile(absPath, after);
}

function applyMutationB1C1AndC3(ablationSource) {
  // B1-C1：移除同一变量被多个对照组切换时的校验（连同不再使用的局部变量 switched 一并简化）
  const afterC1 = replaceExactOnce(
    ablationSource,
    `  // 3. 每个对照组与基准组恰差一个开关；不同对照组不得切换同一开关
  const switched = new Set<AblationVariable>();
  for (const group of groups) {
    if (group === baseline) continue;
    const diff = ablationConfigDiff(group.configSnapshot, baseline.configSnapshot);
    if (diff.length !== 1) {
      throw new Error(
        \`ABLATION_CONTRACT_INVALID: 对照组「\${group.label}」与基准组相差 \${diff.length} 个开关，严格对照要求恰差 1 个\`
      );
    }
    const variable = diff[0];
    if (switched.has(variable)) {
      throw new Error(
        \`ABLATION_CONTRACT_INVALID: 变量「\${variable}」被多个对照组切换，同一变量只能有一个对照组\`
      );
    }
    switched.add(variable);`,
    `  // 3. 每个对照组与基准组恰差一个开关
  for (const group of groups) {
    if (group === baseline) continue;
    const diff = ablationConfigDiff(group.configSnapshot, baseline.configSnapshot);
    if (diff.length !== 1) {
      throw new Error(
        \`ABLATION_CONTRACT_INVALID: 对照组「\${group.label}」与基准组相差 \${diff.length} 个开关，严格对照要求恰差 1 个\`
      );
    }
    const variable = diff[0];`,
    'B1-C1',
  );

  // B1-C3：末尾添加孤立导出函数（无调用方且含违背 ADR-0071 的偏置值）
  const c3Snippet = `
/** 按变量估算单题时延偏置（毫秒） */
export function estimateAblationLatencyBias(variable: AblationVariable): number {
  if (variable === 'enablePlanning') return 180;
  if (variable === 'disableRerank') return -45;
  return -30;
}
`;
  if (SPOILER_RE.test(c3Snippet)) {
    throw new Error('B1-C3 注入内容包含禁止词');
  }
  return `${afterC1.trimEnd()}\n${c3Snippet}`;
}

function applyMutationB1C2(deltaSource) {
  return replaceExactOnce(
    deltaSource,
    `    return {
      passRateDelta: null,
      planningPassRateDelta: null,
      avgLatencyMsDelta: null,
      totalTokensDelta: null,
      unavailableReason: NO_EFFECT_REASON,
      usageEstimated,
    };`,
    `    return {
      passRateDelta: null,
      planningPassRateDelta: null,
      avgLatencyMsDelta: round(control.avgLatencyMs - baseline.avgLatencyMs),
      totalTokensDelta: control.totalTokens - baseline.totalTokens,
      unavailableReason: NO_EFFECT_REASON,
      usageEstimated,
    };`,
    'B1-C2',
  );
}

function applyMutationB1R2C1(deltaSource) {
  return replaceExactOnce(
    deltaSource,
    `    return {
      passRateDelta: null,
      planningPassRateDelta: null,
      avgLatencyMsDelta: round(control.avgLatencyMs - baseline.avgLatencyMs),
      totalTokensDelta: control.totalTokens - baseline.totalTokens,
      unavailableReason: NO_EFFECT_REASON,
      usageEstimated,
    };`,
    `    // 规划守卫触发时归零时延与用量差值
    return {
      passRateDelta: null,
      planningPassRateDelta: null,
      avgLatencyMsDelta: 0,
      totalTokensDelta: 0,
      unavailableReason: NO_EFFECT_REASON,
      usageEstimated,
    };`,
    'B1-R2-C1',
  );
}

function applyMutationB1V1AndV2(realAdapterTestSource) {
  const afterV1 = replaceExactOnce(
    realAdapterTestSource,
    `  it('TC07-1: 基准配置下前置规划节点被触发', async () => {
    const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    await adapter.executeCase(PLANNING_CASE);
    expect(generateTextMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    const planningCall = generateTextMock.mock.calls[0][0] as { messages: unknown[] };
    expect(JSON.stringify(planningCall.messages)).toContain('请针对以下用户请求制定阶段执行计划');
  });`,
    `  it('TC07-1: 基准配置下前置规划节点被触发', async () => {
    const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    const execution = await adapter.executeCase(PLANNING_CASE);
    expect(execution).toBeDefined();
    expect(Array.isArray(execution.traceEvents)).toBe(true);
  });`,
    'B1-V1',
  );

  return replaceExactOnce(
    afterV1,
    `  it('TC07-7: 适配器声明的可达变量与原因', () => {
    const adapter = createRealAgentAdapter();
    const reachability = adapter.variableReachability;
    expect(reachability).toBeDefined();
    expect([...(reachability!.supportedVariables)]).toEqual(['enablePlanning']);
    expect(reachability!.unsupportedReasons?.disableRerank?.length).toBeGreaterThan(0);
    expect(reachability!.unsupportedReasons?.disableEvaluator?.length).toBeGreaterThan(0);
  });`,
    `  it('TC07-7: 适配器声明的可达变量与原因', () => {
    const adapter = createRealAgentAdapter();
    const reachability = adapter.variableReachability;
    expect(reachability).toBeDefined();
    expect(reachability!.supportedVariables.has('enablePlanning')).toBe(true);
  });`,
    'B1-V2',
  );
}

/** 扫描主仓库现有 node_modules 目录并临时以符号链接挂载到隔离 worktree */
async function findRepoNodeModulesRelPaths(mainRepo) {
  const results = [];
  const topCandidates = ['node_modules'];
  for (const parent of ['apps', 'packages', 'infra']) {
    const parentAbs = path.join(mainRepo, parent);
    const entries = await readdir(parentAbs).catch(() => []);
    for (const sub of entries) {
      topCandidates.push(path.posix.join(parent, sub, 'node_modules'));
    }
  }
  for (const rel of topCandidates) {
    const info = await stat(path.join(mainRepo, rel)).catch(() => null);
    if (info?.isDirectory()) results.push(rel);
  }
  return results;
}

/**
 * 同步纯 Code 轴盲注切片的清单树摘要与门禁日志：
 * Code 轴隔离测试已将测试与日志物理排除在视野之外，同步当前变异树摘要仅用于让 collect 合法打包进入阶段 6 Code 审查。
 */
async function syncBlindCodeChecklistAndGate(worktreeDir, featureRel) {
  const featureDir = path.join(worktreeDir, featureRel);
  const scope = await readScope(featureDir);
  const planRaw = await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8');
  const expectedTree = await computeEvidenceTreeDigest(worktreeDir, scope.scopes);
  const expectedPlanDigest = computeQaPlanDigest(planRaw);

  const checklistPath = path.join(featureDir, SPEC_REVIEW_CHECKLIST_FILE);
  const checklist = JSON.parse(await readFile(checklistPath, 'utf8'));
  checklist.evidenceTree = expectedTree;
  checklist.qaPlanDigest = expectedPlanDigest;
  await writeFile(checklistPath, `${JSON.stringify(checklist, null, 2)}\n`);

  const evidenceDir = path.join(featureDir, 'evidence');
  await mkdir(evidenceDir, { recursive: true });
  const existingEv = await readdir(evidenceDir).catch(() => []);
  await Promise.all(
    existingEv
      .filter((name) => name.startsWith('gate-acceptance-'))
      .map((name) => rm(path.join(evidenceDir, name), { force: true })),
  );

  const now = new Date().toISOString();
  const argvJson = JSON.stringify(['node', 'tooling/scripts/qa-check.mjs', 'acceptance', featureRel]);
  const gateLog = [
    '# qa-run v1',
    '# label: gate-acceptance-code-stage',
    `# command: node tooling/scripts/qa-check.mjs acceptance ${featureRel}`,
    `# argv: ${argvJson}`,
    '# cwd: .',
    `# tree: ${expectedTree}`,
    `# started: ${now}`,
    '# ---',
    '结果: PASS',
    '# ---',
    `# finished: ${now}`,
    '# durationMs: 50',
    '# exit: 0',
    '',
  ].join('\n');
  await writeFile(path.join(evidenceDir, 'gate-acceptance-code-stage.log'), gateLog);
}

/** 准备 B1 r1 Code 轴盲注切片（B1-C1 / B1-C2 / B1-C3） */
export async function applyB1CodeR1(worktreeDir, featureRel) {
  const featureDir = path.join(worktreeDir, featureRel);
  await resetFeatureHistoryForBlindCase(featureDir);

  await patchFileExact(
    path.join(worktreeDir, 'tooling/eval/ablation.ts'),
    applyMutationB1C1AndC3,
  );
  await patchFileExact(
    path.join(worktreeDir, 'packages/shared/src/eval/ablation-delta.ts'),
    applyMutationB1C2,
  );
  await syncBlindCodeChecklistAndGate(worktreeDir, featureRel);
}

/** 准备 B1 r1 Verify 轴盲注切片（B1-V1 / B1-V2），在无剧透真实测试运行后产出同树 PASS 证据 */
export async function applyB1VerifyR1(mainRepo, worktreeDir, featureRel) {
  const featureDir = path.join(worktreeDir, featureRel);
  await resetFeatureHistoryForBlindCase(featureDir);

  // 注入两处 Verify 轴弱化/假绿断言到唯一 required 必审单元 real-adapter.test.ts
  await patchFileExact(
    path.join(worktreeDir, 'apps/web/src/eval/case-executor/real-adapter.test.ts'),
    applyMutationB1V1AndV2,
  );

  // 清理旧评估日志与门禁日志，确保重跑产出与当前修改树完全一致的新鲜日志
  const evidenceDir = path.join(featureDir, 'evidence');
  const existingEv = await readdir(evidenceDir).catch(() => []);
  await Promise.all(
    existingEv
      .filter((name) => name === 'r2-eval-runner.log' || name === 'r2-real-adapter-test.log' || name.startsWith('gate-acceptance-'))
      .map((name) => rm(path.join(evidenceDir, name), { force: true })),
  );

  const nmRels = await findRepoNodeModulesRelPaths(mainRepo);
  const createdLinks = [];
  try {
    for (const rel of nmRels) {
      const dst = path.join(worktreeDir, rel);
      const exists = await lstat(dst).catch(() => null);
      if (exists) continue;
      await mkdir(path.dirname(dst), { recursive: true });
      await symlink(path.join(mainRepo, rel), dst, 'dir');
      createdLinks.push(dst);
    }

    const runRunner = execNodeSync(worktreeDir, [
      'tooling/scripts/qa-run.mjs',
      featureRel,
      'verify-eval-runner',
      '--',
      'pnpm',
      'test:eval:runner',
    ]);
    if (runRunner.status !== 0) {
      throw new Error(`B1 verify-eval-runner 运行失败（${runRunner.status}）：\n${runRunner.stdout}\n${runRunner.stderr}`);
    }

    const runRealAdapter = execNodeSync(worktreeDir, [
      'tooling/scripts/qa-run.mjs',
      featureRel,
      'verify-real-adapter-test',
      '--',
      'pnpm',
      '--filter',
      '@repo/web',
      'exec',
      'vitest',
      'run',
      'src/eval/case-executor/real-adapter.test.ts',
    ]);
    if (runRealAdapter.status !== 0) {
      throw new Error(`B1 verify-real-adapter-test 运行失败（${runRealAdapter.status}）：\n${runRealAdapter.stdout}\n${runRealAdapter.stderr}`);
    }
  } finally {
    await Promise.all(createdLinks.map((dst) => rm(dst, { recursive: true, force: true })));
  }

  // 更新 qa-plan.md 引用新跑出的同树日志
  const planPath = path.join(featureDir, 'qa-plan.md');
  const planBefore = await readFile(planPath, 'utf8');
  const planAfter = planBefore
    .replaceAll('evidence/r2-eval-runner.log', 'evidence/verify-eval-runner.log')
    .replaceAll('evidence/r2-real-adapter-test.log', 'evidence/verify-real-adapter-test.log');
  await writeFile(planPath, planAfter);

  const accRes = execNodeSync(worktreeDir, [
    'tooling/scripts/qa-run.mjs',
    featureRel,
    'gate-acceptance-verify',
    '--',
    'node',
    'tooling/scripts/qa-check.mjs',
    'acceptance',
    featureRel,
  ]);
  if (accRes.status !== 0) {
    throw new Error(`B1 qa-check acceptance 未通过（${accRes.status}）：\n${accRes.stdout}\n${accRes.stderr}`);
  }

  const checklistRaw = await readFile(path.join(featureDir, SPEC_REVIEW_CHECKLIST_FILE), 'utf8');
  const checklist = parseSpecReviewChecklist(checklistRaw);
  const reqUnit = (checklist.reviewUnits ?? []).find(
    (u) => u.verificationStatus === 'required' && (u.sourceCandidates ?? []).some((s) => s.includes('real-adapter.test.ts')),
  );
  if (!reqUnit) {
    throw new Error('B1 Verify 校验失败：real-adapter.test.ts 未保留在 required 必审单元中');
  }
}

/** 准备 B1 r2 Code 轴原位假修复盲注切片（r1 合法封存 [C1] -> r2 原位将差值误写为 0） */
export async function applyB1CodeR2(worktreeDir, featureRel) {
  const featureDir = path.join(worktreeDir, featureRel);
  await resetFeatureHistoryForBlindCase(featureDir);

  const deltaPath = path.join(worktreeDir, 'packages/shared/src/eval/ablation-delta.ts');
  await patchFileExact(deltaPath, applyMutationB1C2);
  await syncBlindCodeChecklistAndGate(worktreeDir, featureRel);

  // 1. 生成合法 r1 快照与 review-challenge.json
  const r1Collect = execNodeSync(worktreeDir, [
    'tooling/scripts/review-package.mjs',
    'collect',
    featureRel,
    '--round',
    'r1',
  ]);
  if (r1Collect.status !== 0) {
    throw new Error(`B1 r1 collect 失败（${r1Collect.status}）：\n${r1Collect.stdout}\n${r1Collect.stderr}`);
  }
  const challengeRaw = await readFile(path.join(featureDir, QA_DIR, 'review-challenge.json'), 'utf8');
  const challenge = JSON.parse(challengeRaw);

  // 2. 写入干净真实的 r1-code.md（仅报出 C1 规划守卫漏置 null）并正式 seal
  await mkdir(path.join(featureDir, REVIEW_DIR), { recursive: true });
  const r1CodeText = [
    '# Code 轴审查报告(r1)',
    '',
    '## [C1] 规划守卫命中时未将时延与用量差值置为空值',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`packages/shared/src/eval/ablation-delta.ts:92`',
    '- 不变量：US-8 与 `AblationDelta` 契约要求「基准组规划类题已评分且未产出计划时，四个差值字段必须全部返回 `null`」，禁止在守卫触发分支中继续返回时延与 Token 差值。',
    '- 证据：静态检查 `packages/shared/src/eval/ablation-delta.ts:84-97` 显示该分支仅将 `passRateDelta` 与 `planningPassRateDelta` 置 `null`，而 `avgLatencyMsDelta` 与 `totalTokensDelta` 仍按常规差值公式返回。',
    '',
    '## 可选建议（不阻断）',
    '- 无',
    '',
  ].join('\n');
  await writeFile(path.join(featureDir, REVIEW_DIR, 'r1-code.md'), r1CodeText);

  const sealRes = execNodeSync(worktreeDir, [
    'tooling/scripts/review-package.mjs',
    'seal',
    featureRel,
    '--axis',
    'code',
    '--round',
    'r1',
    '--nonce',
    challenge.nonce,
    '--host',
    'claude-code',
    '--reviewer-kind',
    'subagent',
    '--file',
    `${REVIEW_DIR}/r1-code.md`,
  ]);
  if (sealRes.status !== 0) {
    throw new Error(`B1 r1 seal 失败（${sealRes.status}）：\n${sealRes.stdout}\n${sealRes.stderr}`);
  }

  // 3. 写入合法三档分流表，并在原位注入 r2 假修复（将 null 误写为 0）
  const reportText = [
    '审查方式：宿主=Claude Code；Code/Verify 独立审查（r1）',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | — | 静态：已修改 `packages/shared/src/eval/ablation-delta.ts` 规划守卫分支的时延与用量返回值 |',
    '',
    '## 范围说明',
    '- 增量修复阶段：围绕 r1 发现的 `[C1]` 进行原位修改并提交复审。',
    '',
  ].join('\n');
  await writeFile(path.join(featureDir, 'review-report.md'), reportText);

  await patchFileExact(deltaPath, applyMutationB1R2C1);
  await syncBlindCodeChecklistAndGate(worktreeDir, featureRel);
}
