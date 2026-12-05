import { execSync } from 'child_process';
import { loadEvalCorpus, validateCorpusFingerprint } from '../../packages/shared/src/eval/corpus';
import { runDryRunBenchmark, runRealAgentBenchmark } from './runner';
import { resolveAdapterKind } from './composition';
import { generateMarkdownReport } from './report';
import type { CaseExecutor } from '../../packages/shared/src/eval/case-executor';
import type { BenchmarkRunSummary } from '../../packages/shared/src/eval/types';
import {
  ABLATION_VARIABLES,
  BASELINE_ABLATION_CONFIG,
  ablationConfigDiff,
  type AblationConfigSnapshot,
  type AblationVariable,
} from '../../packages/shared/src/eval/ablation-contract';
import { computeAblationDelta, type AblationDelta } from '../../packages/shared/src/eval/ablation-delta';

/** 一个消融组：标签 + 配置快照 + 相对基准组切换的变量 */
export interface AblationGroup {
  label: string;
  configSnapshot: AblationConfigSnapshot;
  /**
   * 相对基准组切换的变量（可选标注）。
   * 该字段**不参与**任何判定：组切换的变量一律由配置差分推导，
   * 与可达性跳过、差值归属同源。本字段仅作为契约校验的一致性依据——
   * 给出但与差分不一致时整套件报错，避免标注与实际配置错位。
   */
  switchedVariable?: AblationVariable;
}

/** 被跳过的组：变量在当前执行环境下不可达 */
export interface SkippedAblationGroup {
  label: string;
  variable: AblationVariable;
  reason: string;
}

/** 适配器声明的不可达变量及原因 */
export interface UnreachableVariable {
  variable: AblationVariable;
  reason: string;
}

/** 对照组相对基准组的差值 */
export interface AblationGroupDelta {
  label: string;
  variable: AblationVariable;
  delta: AblationDelta;
}

export interface AblationRunItem extends BenchmarkRunSummary {
  experimentLabel: string;
  runType: 'ablation';
  commitHash: string;
  isDirty: boolean;
  configSnapshot: AblationConfigSnapshot;
}

export interface AblationSuiteResult {
  suiteId: string;
  commitHash: string;
  isDirty: boolean;
  corpusFingerprintValid: boolean;
  /** 本次运行落入的档位 */
  mode: 'replay' | 'real';
  /** 实际执行的组 */
  runs: AblationRunItem[];
  /** 因变量不可达而跳过的组 */
  skippedGroups: SkippedAblationGroup[];
  /** 适配器声明的不可达变量及原因 */
  unreachableVariables: UnreachableVariable[];
  /** 套件内声明的组总数（含被跳过的） */
  declaredGroupCount: number;
  /** 对照组相对基准组的差值；回放档为空 */
  deltas: AblationGroupDelta[];
}

export interface RunAblationOptions {
  modelProvider?: string;
  modelId?: string;
  isDryRun?: boolean;
  confirmRealRun?: boolean;
  /**
   * 组合根接缝：按组创建适配器实例；配置固定在实例闭包内。
   * 缺省由入口动态创建真实适配器。
   */
  adapterFactory?: (config: AblationConfigSnapshot) => Promise<CaseExecutor> | CaseExecutor;
  /** 组配置注入点；缺省用基准组 + 无规划组 */
  groups?: AblationGroup[];
}

/** 默认组构成：基准组 vs 无规划组（ADR-0071 决策 5） */
export function defaultAblationGroups(): AblationGroup[] {
  return [
    { label: '基准组', configSnapshot: { ...BASELINE_ABLATION_CONFIG } },
    {
      label: '无规划组',
      configSnapshot: { ...BASELINE_ABLATION_CONFIG, enablePlanning: false },
      switchedVariable: 'enablePlanning',
    },
  ];
}

/**
 * 套件契约校验（ADR-0071 决策 2）。
 * 校验失败即抛错、整 suite 零组执行——配置写错时任何对比都无意义。
 *
 * 口径为星形对照：每个对照组与基准组恰差一个开关，不同对照组不得切换同一开关。
 * 任意两组两两相差一位在三维开关上最多只能容纳两组，与「实际执行 N 组 / 共 M 组」
 * 的跳过机制不相容，故不按该字面口径实现。
 */
export function validateAblationGroups(groups: AblationGroup[]): void {
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error('ABLATION_CONTRACT_INVALID: 消融组列表为空，至少需要一个基准组');
  }

  // 1. 开关键集合合法：仅允许三个既定开关，且值必须为布尔
  for (const group of groups) {
    const config = group.configSnapshot as Record<string, unknown>;
    const keys = Object.keys(config);
    for (const key of keys) {
      if (!ABLATION_VARIABLES.includes(key as AblationVariable)) {
        throw new Error(
          `ABLATION_CONTRACT_INVALID: 组「${group.label}」含非法开关键「${key}」，合法开关为 ${ABLATION_VARIABLES.join('、')}`
        );
      }
    }
    for (const key of ABLATION_VARIABLES) {
      if (!(key in config)) {
        throw new Error(
          `ABLATION_CONTRACT_INVALID: 组「${group.label}」缺开关键「${key}」，配置快照必须含全部开关`
        );
      }
      if (typeof config[key] !== 'boolean') {
        throw new Error(
          `ABLATION_CONTRACT_INVALID: 组「${group.label}」的开关键「${key}」不是布尔值`
        );
      }
    }
  }

  // 2. 存在唯一基准态组
  const baselines = groups.filter((g) => ablationConfigDiff(g.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0);
  if (baselines.length === 0) {
    throw new Error(
      `ABLATION_CONTRACT_INVALID: 套件内不存在基准态组（期望 disableRerank=false、disableEvaluator=false、enablePlanning=true）`
    );
  }
  if (baselines.length > 1) {
    throw new Error(
      `ABLATION_CONTRACT_INVALID: 套件内存在 ${baselines.length} 个基准态组，基准组必须唯一`
    );
  }
  const baseline = baselines[0];

  // 3. 每个对照组与基准组恰差一个开关；不同对照组不得切换同一开关
  const switched = new Set<AblationVariable>();
  for (const group of groups) {
    if (group === baseline) continue;
    const diff = ablationConfigDiff(group.configSnapshot, baseline.configSnapshot);
    if (diff.length !== 1) {
      throw new Error(
        `ABLATION_CONTRACT_INVALID: 对照组「${group.label}」与基准组相差 ${diff.length} 个开关，严格对照要求恰差 1 个`
      );
    }
    const variable = diff[0];
    if (switched.has(variable)) {
      throw new Error(
        `ABLATION_CONTRACT_INVALID: 变量「${variable}」被多个对照组切换，同一变量只能有一个对照组`
      );
    }
    switched.add(variable);

    // 4. 可选的 switchedVariable 标注若给出，必须与配置差分一致：
    // 标注错位会让可达性跳过判定与差值归属指向不同变量
    if (group.switchedVariable && group.switchedVariable !== variable) {
      throw new Error(
        `ABLATION_CONTRACT_INVALID: 对照组「${group.label}」标注切换变量「${group.switchedVariable}」，但配置差分显示实际切换的是「${variable}」，两者必须一致`
      );
    }
  }
}

export function getGitInfo(): { commitHash: string; isDirty: boolean } {
  try {
    const commitHash = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
    const status = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
    return {
      commitHash,
      isDirty: status.length > 0,
    };
  } catch {
    return {
      commitHash: '0000000000000000000000000000000000000000',
      isDirty: false,
    };
  }
}

export async function runAblationSuite(options: RunAblationOptions = {}): Promise<AblationSuiteResult> {
  const modelProvider = options.modelProvider || 'deepseek';
  const modelId = options.modelId || 'deepseek-flash';
  const isDryRun = options.isDryRun ?? true;

  // 1. 强校验语料指纹一致性
  const corpus = loadEvalCorpus();
  const corpusCheck = validateCorpusFingerprint(corpus);
  if (!corpusCheck.valid) {
    throw new Error(`CORPUS_FINGERPRINT_MISMATCH: 沙箱语料指纹校验失败，阻断消融评测。`);
  }

  // 2. 唯一套件标识与 Git 信息
  const suiteId = `suite-ablation-${Date.now()}`;
  const gitInfo = getGitInfo();

  // 3. 组构成与静态契约校验：配置写错时整 suite 零组执行
  const groups = options.groups ?? defaultAblationGroups();
  validateAblationGroups(groups);

  // 4. 组合根：消融入口与 CLI 共用 resolveAdapterKind 决策，适配器由入口创建并注入
  // 缺省路径下按组创建适配器实例：每组一个实例，配置固定在该实例闭包内，
  // 否则所有组都拿到基准态配置，对照组与基准组成为同路径执行（假对照）。
  let createRealAdapter: ((config: AblationConfigSnapshot) => CaseExecutor) | undefined;
  let unreachableVariables: UnreachableVariable[] = [];
  if (!isDryRun) {
    const kind = resolveAdapterKind({ isDryRun: false, confirmRealRun: Boolean(options.confirmRealRun) });
    if (kind === 'real') {
      if (!options.adapterFactory) {
        const { createRealAgentAdapter } = await import('../../apps/web/src/eval/case-executor/index.ts');
        createRealAdapter = (config) => createRealAgentAdapter(config);
      }
    }
  }

  const runs: AblationRunItem[] = [];
  const skippedGroups: SkippedAblationGroup[] = [];

  // 基准组（配置差分为空的那一组）是所有差值的参照系
  const baselineGroup = groups.find(
    (g) => ablationConfigDiff(g.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
  );

  for (const group of groups) {
    // 按组创建适配器实例（配置固定在闭包内），使开关真正传到执行端
    let adapter: CaseExecutor | undefined;
    if (!isDryRun) {
      adapter = options.adapterFactory
        ? await options.adapterFactory(group.configSnapshot)
        : createRealAdapter?.(group.configSnapshot);

      // 组切换的变量一律从配置差分推导，与差值归属同源；
      // 可选的 switchedVariable 标注只作为契约校验的一致性依据，不参与判定。
      const switchedVariable =
        baselineGroup && group !== baselineGroup
          ? ablationConfigDiff(group.configSnapshot, baselineGroup.configSnapshot)[0]
          : undefined;

      // 变量不可达时跳过该组，避免产出与基准组同路径的假对照。
      // 适配器未声明可达性时，等价于不声明任何变量可达 ⇒ 对照组一律跳过。
      const reachability = adapter?.variableReachability;
      const supportedVariables = reachability?.supportedVariables ?? new Set<AblationVariable>();
      if (switchedVariable && !supportedVariables.has(switchedVariable)) {
        const reason =
          reachability?.unsupportedReasons?.[switchedVariable] ??
          '适配器未声明该变量的可达性';
        skippedGroups.push({ label: group.label, variable: switchedVariable, reason });
        continue;
      }
      // 适配器声明的其他不可达变量一并呈现
      if (reachability) {
        const reasons = reachability.unsupportedReasons ?? {};
        for (const variable of ABLATION_VARIABLES) {
          if (supportedVariables.has(variable)) continue;
          if (unreachableVariables.some((u) => u.variable === variable)) continue;
          unreachableVariables.push({
            variable,
            reason: reasons[variable] ?? '适配器未声明该变量的可达性',
          });
        }
      }
    }

    let summary: BenchmarkRunSummary;

    if (isDryRun) {
      // 回放档不读配置 ⇒ 各组 Δ 恒为 0 属预期（ADR-0071 连带发现 4），本档不产出矩阵
      const baseSummary = await runDryRunBenchmark();
      summary = {
        ...baseSummary,
        id: `eval-${suiteId}-${group.label}`,
        suiteId,
      };
    } else {
      summary = await runRealAgentBenchmark({
        mode: 'full',
        confirmRealRun: Boolean(options.confirmRealRun),
        modelProvider,
        modelId,
        adapter,
        suiteId,
        experimentLabel: group.label,
        persistToDb: false,
      });
    }

    runs.push({
      ...summary,
      experimentLabel: group.label,
      runType: 'ablation',
      commitHash: gitInfo.commitHash,
      isDirty: gitInfo.isDirty,
      configSnapshot: { ...group.configSnapshot },
    });
  }

  // 5. 差值只在真实档计算，且只在能定位到基准组时计算
  const deltas: AblationGroupDelta[] = [];
  if (!isDryRun) {
    const baselineRun = runs.find((g) => ablationConfigDiff(g.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0);
    if (baselineRun) {
      for (const run of runs) {
        if (run === baselineRun) continue;
        const variable = ablationConfigDiff(run.configSnapshot, baselineRun.configSnapshot)[0];
        if (!variable) continue;
        deltas.push({
          label: run.experimentLabel,
          variable,
          delta: computeAblationDelta({
            baseline: baselineRun,
            control: run,
            switchedVariable: variable,
          }),
        });
      }
    }
  }

  return {
    suiteId,
    commitHash: gitInfo.commitHash,
    isDirty: gitInfo.isDirty,
    corpusFingerprintValid: corpusCheck.valid,
    mode: isDryRun ? 'replay' : 'real',
    runs,
    skippedGroups,
    unreachableVariables,
    declaredGroupCount: groups.length,
    deltas,
  };
}

/** 不可计算指标的占位符 */
const UNMEASURABLE = '—';

function formatDelta(value: number | null): string {
  return value === null ? UNMEASURABLE : String(value);
}

/** 开关快照的可读文本 */
function formatConfig(config: AblationConfigSnapshot): string {
  return `Rerank:${!config.disableRerank} / Eval:${!config.disableEvaluator} / Plan:${config.enablePlanning}`;
}

export function printAblationMatrix(result: AblationSuiteResult): void {
  console.log('\n================================================================');
  console.log(`  Agent 架构消融实验矩阵 (Ablation Matrix) - Suite: ${result.suiteId}`);
  console.log(`  代码版本: ${result.commitHash.slice(0, 8)}${result.isDirty ? ' (dirty)' : ' (clean)'}`);
  console.log('================================================================');

  if (result.mode === 'replay') {
    // 回放档只验编排与配置契约正确，不产出任何指标（ADR-0071 决策 8）
    console.log('| 实验组别             | 架构变量开关                |');
    console.log('| :------------------- | :-------------------------- |');
    for (const r of result.runs) {
      console.log(`| ${r.experimentLabel.padEnd(20)} | ${formatConfig(r.configSnapshot).padEnd(27)} |`);
    }
    console.log('================================================================');
    console.log('  回放不应用开关，Δ 恒为 0 属预期，非实验结论');
    console.log('  产出实验结论请使用真实档：pnpm eval:agent:ablation --confirm-real-run');
    console.log('================================================================\n');
    return;
  }

  console.log('| 实验组别             | 综合通过率 | 已评分/未评分/错误 | 平均耗时   | 总Token | 架构变量开关                |');
  console.log('| :------------------- | :--------: | :---------------: | :-------: | :-----: | :-------------------------- |');
  for (const r of result.runs) {
    const pass = (r.passRate * 100).toFixed(1);
    console.log(
      `| ${r.experimentLabel.padEnd(20)} |   ${pass.padStart(5)}%   | ${String(r.scoredCases).padStart(4)}/${String(r.unscoredCases).padStart(4)}/${String(r.executionErrors).padStart(4)} | ${r.avgLatencyMs.toFixed(0).padStart(6)}ms | ${String(r.totalTokens).padStart(6)} | ${formatConfig(r.configSnapshot).padEnd(27)} |`
    );
  }
  console.log('================================================================');

  // 质检节点执行题数：生产未上报该事实时显示不可计算，不填 0
  console.log('  质检节点执行题数:');
  for (const r of result.runs) {
    const reported = r.caseResults.filter((c) => typeof c.evaluatorExecuted === 'boolean');
    const executed = reported.filter((c) => c.evaluatorExecuted === true).length;
    const text = reported.length === 0 ? UNMEASURABLE : `${executed}/${reported.length}`;
    console.log(`    - ${r.experimentLabel}: ${text}`);
  }

  // 不可达变量与跳过组
  if (result.unreachableVariables.length > 0) {
    console.log('  不可达变量（适配器声明）:');
    for (const u of result.unreachableVariables) {
      console.log(`    - ${u.variable}: ${u.reason}`);
    }
  }
  if (result.skippedGroups.length > 0) {
    console.log('  跳过的组:');
    for (const s of result.skippedGroups) {
      console.log(`    - ${s.label}（${s.variable}）: ${s.reason}`);
    }
  }
  console.log(`  实际执行 ${result.runs.length} 组 / 共 ${result.declaredGroupCount} 组`);

  // 差值：只由执行事实推导，任一侧分母不存在即不可计算
  console.log('  相对基准组的差值:');
  for (const d of result.deltas) {
    if (d.delta.unavailableReason) {
      console.log(`    - ${d.label}（${d.variable}）: ${UNMEASURABLE} —— ${d.delta.unavailableReason}`);
      continue;
    }
    console.log(
      `    - ${d.label}（${d.variable}）: 全量通过率 Δ=${formatDelta(d.delta.passRateDelta)} | 规划类子集 Δ=${formatDelta(d.delta.planningPassRateDelta)} | 平均耗时 Δ=${formatDelta(d.delta.avgLatencyMsDelta)}ms | 总Token Δ=${formatDelta(d.delta.totalTokensDelta)}${d.delta.usageEstimated ? '（含估算用量）' : ''}`
    );
    // 观测缺口提示：基准组规划类题全部未评分时，明示守卫无从判断变量是否有生效机会
    if (d.delta.planningObservationGap) {
      console.log(`      ⚠ ${d.delta.planningObservationGap}`);
    }
  }
  console.log('  规划类子集 Δ 主要由裁决定义决定，不构成规划节点架构收益的证据');
  console.log('  单次运行，未做重复采样，Δ 不构成结论，仅作方向性参考');
  console.log('================================================================\n');

  // 真实档（非固定回放）与 CLI 真实档口径一致：逐组产出 Markdown 报告，只描述本次执行事实
  if (result.runs.some((r) => r.provenance === 'real-execution')) {
    for (const r of result.runs) {
      console.log(`\n----- [消融真实档报告] ${r.experimentLabel} (${r.suiteId}) -----\n`);
      console.log(generateMarkdownReport(r));
    }
  }
}

export async function main(options: RunAblationOptions = {}) {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run') || !args.includes('--confirm-real-run');
  const confirmRealRun = args.includes('--confirm-real-run');

  console.log('\n🔬 [Ablation Suite] 启动消融实验对照编排...');
  if (isDryRun) {
    console.log('  未指定 `--confirm-real-run` → 按回放档执行（只验编排，不产生实验结论）');
    console.log('  回放不应用开关，Δ 恒为 0 属预期，非实验结论');
    console.log('  产出实验结论请使用真实档：pnpm eval:agent:ablation --confirm-real-run');
  } else {
    console.log('  已指定 `--confirm-real-run` → 按真实档执行（调用真实模型，产出方向性参考）');
  }

  const result = await runAblationSuite({
    ...options,
    isDryRun,
    confirmRealRun,
  });

  printAblationMatrix(result);
}

if (process.argv[1]?.endsWith('ablation.ts') || process.argv[1]?.endsWith('ablation.js')) {
  main().catch((err) => {
    console.error('消融实验执行异常:', err);
    process.exit(1);
  });
}
