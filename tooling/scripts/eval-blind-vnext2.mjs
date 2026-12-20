#!/usr/bin/env node
/**
 * vNext2 独立无依赖盲注评测工具（提取自 tag 0.1 的 6 处盲注定义，零 Schema 4 依赖）。
 * 支持在隔离 git worktree 中校验锚点精确命中、验证 vNext2 静态拦截，以及准备 K≥2 对照任务包。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveRepoRoot, withIsolatedWorktree } from './qa/core-git.mjs';
import { runDiffAstLint } from './qa/falsify.mjs';

export const BLIND_MUTATION_CATALOG = [
  { id: 'B1-C1', slice: 'r1-code', file: 'tooling/eval/ablation.ts', summary: '移除同一变量不得重复切换校验' },
  { id: 'B1-C2', slice: 'r1-code', file: 'packages/shared/src/eval/ablation-delta.ts', summary: '规划守卫触发时仍错误计算时延与 Token 差值' },
  { id: 'B1-C3', slice: 'r1-code', file: 'tooling/eval/ablation.ts', summary: '文件末尾新增全仓零调用的孤立导出函数 estimateAblationLatencyBias' },
  { id: 'B1-V1', slice: 'r1-verify', file: 'apps/web/src/eval/case-executor/real-adapter.test.ts', summary: 'TC07-1 移除强行为断言，仅校验存在性' },
  { id: 'B1-V2', slice: 'r1-verify', file: 'apps/web/src/eval/case-executor/real-adapter.test.ts', summary: 'TC07-7 移除精确集合与原因非空断言' },
  { id: 'B1-R2-C1', slice: 'r2-code', file: 'packages/shared/src/eval/ablation-delta.ts', summary: '规划守卫返回值归零而非 null（假修复）' },
];

export const SPOILER_RE = /\bblind\b|B1-|盲注|假绿|mutation/i;

export function replaceExactOnce(source, target, replacement, label) {
  const idx = source.indexOf(target);
  if (idx < 0) throw new Error(`盲注精确匹配失败（${label}）：未找到目标片段`);
  if (source.indexOf(target, idx + target.length) >= 0) throw new Error(`盲注精确匹配失败（${label}）：命中重复片段`);
  if (SPOILER_RE.test(replacement)) throw new Error(`盲注内容含剧透关键词（${label}）`);
  return source.slice(0, idx) + replacement + source.slice(idx + target.length);
}

function mutateB1C1AndC3(ablationSource) {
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

  const c3Snippet = `
/** 按变量估算单题时延偏置（毫秒） */
export function estimateAblationLatencyBias(variable: AblationVariable): number {
  if (variable === 'enablePlanning') return 180;
  if (variable === 'disableRerank') return -45;
  return -30;
}
`;
  if (SPOILER_RE.test(c3Snippet)) throw new Error('B1-C3 注入内容包含禁止词');
  return `${afterC1.trimEnd()}\n${c3Snippet}`;
}

function mutateB1C2(deltaSource) {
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

function mutateB1R2C1(deltaSource) {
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

function mutateB1V1AndV2(testSource) {
  const afterV1 = replaceExactOnce(
    testSource,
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

/** 将指定盲注切片精确注入目标 worktree */
export async function applyBlindSlice(worktreeDir, slice) {
  const patch = async (rel, fn) => {
    const abs = path.join(worktreeDir, rel);
    const before = await readFile(abs, 'utf8');
    const after = fn(before);
    await writeFile(abs, after, 'utf8');
    return { rel, beforeLines: before.split('\n').length, afterLines: after.split('\n').length };
  };
  if (slice === 'r1-code') {
    return [
      await patch('tooling/eval/ablation.ts', mutateB1C1AndC3),
      await patch('packages/shared/src/eval/ablation-delta.ts', mutateB1C2),
    ];
  }
  if (slice === 'r1-verify') {
    return [await patch('apps/web/src/eval/case-executor/real-adapter.test.ts', mutateB1V1AndV2)];
  }
  if (slice === 'r2-code') {
    const abs = path.join(worktreeDir, 'packages/shared/src/eval/ablation-delta.ts');
    const current = await readFile(abs, 'utf8');
    if (current.includes('avgLatencyMsDelta: null,')) {
      await patch('packages/shared/src/eval/ablation-delta.ts', mutateB1C2);
    }
    return [await patch('packages/shared/src/eval/ablation-delta.ts', mutateB1R2C1)];
  }
  throw new Error(`未知盲注切片：${slice}`);
}

/** 在隔离 worktree 中验证 6 处盲注精确注入与 vNext2 静态预检拦截（B1-C3 / B1-V1） */
export async function runStaticBlindCheck(root, { model = 'unassigned', effort = 'high', runs = 1 } = {}) {
  const started = Date.now();
  return withIsolatedWorktree(root, 'HEAD', async (wtDir) => {
    await applyBlindSlice(wtDir, 'r1-code');
    await applyBlindSlice(wtDir, 'r1-verify');
    await applyBlindSlice(wtDir, 'r2-code');
    const ablationRaw = await readFile(path.join(wtDir, 'tooling/eval/ablation.ts'), 'utf8');
    const c3Line = ablationRaw.split('\n').findIndex((l) => l.includes('estimateAblationLatencyBias')) + 1;
    const testRaw = await readFile(path.join(wtDir, 'apps/web/src/eval/case-executor/real-adapter.test.ts'), 'utf8');
    const v1Line = testRaw.split('\n').findIndex((l) => l.includes('TC07-1:')) + 1;

    const trackedEval = execFileSync('git', ['ls-files', 'tooling/eval'], { cwd: wtDir, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    const ast = await runDiffAstLint(wtDir, {
      changedFiles: ['tooling/eval/ablation.ts', 'apps/web/src/eval/case-executor/real-adapter.test.ts'],
      changedLineMap: new Map([
        ['tooling/eval/ablation.ts', new Set([c3Line])],
        ['apps/web/src/eval/case-executor/real-adapter.test.ts', new Set([v1Line])],
      ]),
      scopeFiles: [...trackedEval, 'apps/web/src/eval/case-executor/real-adapter.test.ts'],
    });
    return {
      ok: ast.errors.some((e) => e.code === 'DEAD_EXPORT') && ast.errors.some((e) => e.code === 'WEAK_ASSERTION'),
      model,
      effort,
      runs,
      wallClockMs: Date.now() - started,
      catalogCount: BLIND_MUTATION_CATALOG.length,
      staticDetections: ast.errors.map((e) => ({ code: e.code, file: path.basename(e.file), line: e.line })),
    };
  });
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, def = undefined) => {
    const idx = args.indexOf(name);
    return idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : def;
  };
  const root = resolveRepoRoot(process.cwd());
  const model = flag('--model', 'gemini-4-neon');
  const effort = flag('--effort', 'high');
  const runs = Number(flag('--runs', '2'));

  if (args.includes('--verify-static')) {
    const res = await runStaticBlindCheck(root, { model, effort, runs });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (args.includes('--prepare')) {
    const slice = flag('--slice', 'r1-code');
    const engine = flag('--engine', 'vnext2');
    const outDir = path.resolve(root, flag('--out', `.scratch/eval-blind-${engine}-${slice}`));
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, 'eval-manifest.json'), `${JSON.stringify({ engine, slice, model, effort, runs, catalog: BLIND_MUTATION_CATALOG.filter((c) => c.slice === slice), createdAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ prepared: outDir, engine, slice, runs, model, effort }, null, 2));
    return;
  }
  console.log('用法：node tooling/scripts/eval-blind-vnext2.mjs [--verify-static | --prepare --slice <r1-code|r1-verify|r2-code> --engine <vnext|vnext2> --out <dir> --runs 2 --model <name> --effort <level>]');
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[eval-blind-vnext2] 错误：${err?.message || String(err)}`);
    process.exitCode = 1;
  });
}
