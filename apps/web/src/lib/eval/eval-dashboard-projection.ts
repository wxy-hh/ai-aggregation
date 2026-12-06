/**
 * 评测看板视图投影（Eval Dashboard Projection）。
 *
 * 职责：把数据库中的评测运行记录投影为看板可消费的**纯数据视图模型**，
 * 并承担「什么算有数据、什么算不可计算、什么算来源不可追溯」的判定。
 *
 * 规格：docs/agents/features/2026-12-01-eval-dashboard-honesty/spec.md
 * 边界（ADR-0063 §1 只读看板 / ADR-0067 诚实作用域）：
 * - 本模块**不含任何数据库模型类型**，输入输出均为纯数据结构；
 * - 任何情况下都**不产出示例数据、默认值或占位数值**——无数据即空投影；
 * - 分母不存在的指标返回空值（UnmeasurableMetric），不返回 0 或 1；
 * - 提交版本缺失的运行标记为不可追溯（EvalFactTraceability），工作树状态同样不冒充「干净」。
 */

/** 数据库运行记录的纯数据形状（不含 Prisma 类型，避免泄漏到浏览器包） */
export interface EvalRunRecord {
  id: string;
  suiteId: string | null;
  runType: string;
  experimentLabel: string | null;
  datasetVersion: string;
  modelProvider: string;
  modelId: string;
  commitHash: string | null;
  isDirty: boolean;
  usageEstimated: boolean;
  totalCases: number;
  passedCases: number;
  passRate: number;
  avgLatencyMs: number;
  estimatedCostRmb: number;
  judgeModel: string | null;
  createdAt: string;
  /** 消融组配置快照；非消融运行为 null */
  configSnapshot?: AblationConfigSnapshot | null;
}

/** 消融组配置快照：三个开关决定该组是否处于基准态 */
export interface AblationConfigSnapshot {
  disableRerank: boolean;
  disableEvaluator: boolean;
  enablePlanning: boolean;
}

/** 用例结果记录的纯数据形状 */
export interface EvalCaseResultRecord {
  id: string;
  caseId: string;
  category: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  tokensUsed: number;
  errorDetail: string | null;
  traceData: unknown;
}

/** 一次运行及其用例结果的组合 */
export interface EvalRunWithCases {
  run: EvalRunRecord;
  cases: EvalCaseResultRecord[];
}

/** 概览投影 */
export interface EvalSummaryProjection {
  runId: string;
  /** 运行类型："standalone" | "ablation" | "cross_model" */
  runType: string;
  /** 实验标签（消融组可读名）；非消融运行为 null */
  experimentLabel: string | null;
  totalCases: number;
  passedCases: number;
  passRate: number;
  avgLatencyMs: number;
  estimatedCostRmb: number;
  datasetVersion: string;
  modelProvider: string;
  modelId: string;
  createdAt: string;
  /** 该次运行是否启用了裁判模型（ADR-0063 §2 默认不启用） */
  judgeModel: string | null;
  /** 溯源信息：来源是否可追溯 */
  provenance: EvalProvenanceProjection;
}

/** 溯源投影 */
export interface EvalProvenanceProjection {
  /** 是否可追溯到产生来源（提交版本缺失即为不可追溯） */
  traceable: boolean;
  commitHash: string | null;
  /** 工作树状态；不可追溯时为 null（不冒充「干净」） */
  isDirty: boolean | null;
  /** 用量是否为估算 */
  usageEstimated: boolean;
}

/** 横评行投影 */
export interface EvalModelComparisonRow {
  id: string;
  modelProvider: string;
  modelId: string;
  modelName: string;
  passRate: number;
  /** 工具精准度；该运行无 tools 类用例时为 null（不可计算） */
  toolPrecisionRate: number | null;
  /** 安全拦截率；该运行无 security 类用例时为 null（不可计算） */
  securityGuardRate: number | null;
  avgLatencyMs: number;
  estimatedCostRmb: number;
  createdAt: string;
  datasetVersion: string;
  /** 横评各行数据集版本不一致时为 true */
  crossBatch: boolean;
}

/** 失败用例下钻投影 */
export interface EvalFailedCaseProjection {
  id: string;
  caseId: string;
  category: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  tokensUsed: number;
  errorDetail: string | null;
  traceData: unknown;
}

/** 消融矩阵行投影 */
export interface EvalAblationRow {
  id: string;
  experimentLabel: string | null;
  passRate: number;
  avgLatencyMs: number;
  /** 该组是否被判定为基准组 */
  isBaseline: boolean;
  /** 相对基准组的通过率差值；基准组无法唯一定位时为 null */
  deltaPassRate: number | null;
  configSnapshot: AblationConfigSnapshot | null;
}

/** 消融矩阵投影 */
export interface EvalAblationMatrixProjection {
  suiteId: string;
  runs: EvalAblationRow[];
}

/** 基准态开关组合：关闭精排=否、关闭质检=否、启用规划=是 */
const BASELINE_CONFIG: AblationConfigSnapshot = {
  disableRerank: false,
  disableEvaluator: false,
  enablePlanning: true,
};

/** 判断某消融组是否处于基准态 */
function isBaselineConfig(config: AblationConfigSnapshot | null | undefined): boolean {
  if (!config) return false;
  return (
    config.disableRerank === BASELINE_CONFIG.disableRerank &&
    config.disableEvaluator === BASELINE_CONFIG.disableEvaluator &&
    config.enablePlanning === BASELINE_CONFIG.enablePlanning
  );
}

/** 计算某类用例的通过率；该类无用例时返回 null（不可计算），不返回 0 或 1 */
function categoryPassRate(
  cases: EvalCaseResultRecord[],
  category: string
): number | null {
  const scoped = cases.filter((item) => item.category === category);
  if (scoped.length === 0) return null;
  return scoped.filter((item) => item.passed).length / scoped.length;
}

/** 把时间戳统一为可比较的毫秒数 */
function toTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 溯源投影：提交版本缺失即为不可追溯。
 * 旧版运行器写入的记录未写提交版本，且工作树状态因数据库默认值恒为「干净」——
 * 此处不可追溯时把工作树状态一并置空，避免把不可追溯的数据反向误标为可信。
 */
export function projectRunProvenance(
  run: EvalRunRecord
): EvalProvenanceProjection {
  const traceable = typeof run.commitHash === 'string' && run.commitHash.trim() !== '';
  return {
    traceable,
    commitHash: traceable ? run.commitHash : null,
    isDirty: traceable ? run.isDirty : null,
    usageEstimated: run.usageEstimated,
  };
}

/**
 * 概览投影：取最新一次运行；无运行记录时返回 null（空投影），不返回任何默认数值。
 */
export function projectSummary(runs: EvalRunRecord[]): EvalSummaryProjection | null {
  if (!runs.length) return null;
  const latest = [...runs].sort((a, b) => toTime(b.createdAt) - toTime(a.createdAt))[0];
  return {
    runId: latest.id,
    runType: latest.runType,
    experimentLabel: latest.experimentLabel,
    totalCases: latest.totalCases,
    passedCases: latest.passedCases,
    passRate: latest.passRate,
    avgLatencyMs: latest.avgLatencyMs,
    estimatedCostRmb: latest.estimatedCostRmb,
    datasetVersion: latest.datasetVersion,
    modelProvider: latest.modelProvider,
    modelId: latest.modelId,
    createdAt: latest.createdAt,
    judgeModel: latest.judgeModel,
    provenance: projectRunProvenance(latest),
  };
}

/**
 * 横评投影：一行 = 一个模型（模型提供方 + 模型标识），取该模型最新一次运行。
 * 局部缺类时对应比率为 null（不可计算），不冒充 100%。
 */
export function projectModelComparison(
  entries: EvalRunWithCases[]
): EvalModelComparisonRow[] {
  const latestByModel = new Map<string, EvalRunWithCases>();
  for (const entry of entries) {
    const key = `${entry.run.modelProvider}::${entry.run.modelId}`;
    const existing = latestByModel.get(key);
    if (!existing || toTime(entry.run.createdAt) > toTime(existing.run.createdAt)) {
      latestByModel.set(key, entry);
    }
  }

  const picked = [...latestByModel.values()];
  const versions = new Set(picked.map((entry) => entry.run.datasetVersion));
  const crossBatch = versions.size > 1;

  return picked.map(({ run, cases }) => ({
    id: run.id,
    modelProvider: run.modelProvider,
    modelId: run.modelId,
    modelName: `${run.modelProvider} / ${run.modelId}`,
    passRate: run.passRate,
    toolPrecisionRate: categoryPassRate(cases, 'tools'),
    securityGuardRate: categoryPassRate(cases, 'security'),
    avgLatencyMs: run.avgLatencyMs,
    estimatedCostRmb: run.estimatedCostRmb,
    createdAt: run.createdAt,
    datasetVersion: run.datasetVersion,
    crossBatch,
  }));
}

/**
 * 失败用例下钻投影：只列未通过的用例；无运行记录时返回空数组。
 */
export function projectFailedCases(
  latest: EvalRunWithCases | null | undefined
): EvalFailedCaseProjection[] {
  if (!latest) return [];
  return latest.cases
    .filter((item) => !item.passed)
    .map((item) => ({
      id: item.id,
      caseId: item.caseId,
      category: item.category,
      passed: item.passed,
      score: item.score,
      latencyMs: item.latencyMs,
      tokensUsed: item.tokensUsed,
      errorDetail: item.errorDetail,
      traceData: item.traceData,
    }));
}

/**
 * 消融矩阵投影。
 * 基准组由配置快照的开关状态唯一确定；套件内不存在**唯一**基准组时
 * （零组或多组并列），全部差值一律为空值，不取任意一组充数。
 */
export function projectAblationMatrix(
  entries: EvalRunWithCases[] | null | undefined
): EvalAblationMatrixProjection | null {
  if (!entries || !entries.length) return null;

  const suiteId = entries[0].run.suiteId;
  if (!suiteId) return null;

  const baselineCandidates = entries.filter((entry) => isBaselineConfig(entry.run.configSnapshot));
  const baseline = baselineCandidates.length === 1 ? baselineCandidates[0] : null;

  const runs: EvalAblationRow[] = entries.map(({ run }) => ({
    id: run.id,
    experimentLabel: run.experimentLabel,
    passRate: run.passRate,
    avgLatencyMs: run.avgLatencyMs,
    isBaseline: baseline !== null && baseline.run.id === run.id,
    deltaPassRate:
      baseline === null ? null : Number((run.passRate - baseline.run.passRate).toFixed(6)),
    configSnapshot: run.configSnapshot ?? null,
  }));

  return { suiteId, runs };
}

/**
 * 导出 Markdown 文本（纯函数）。
 * 标题不宣称权威；溯源字段缺失写「未记录」；不可追溯时显式声明；
 * 空区域写「暂无数据」；不可计算单元格写「—」。
 */
export interface EvalExportInput {
  summary: EvalSummaryProjection | null;
  modelComparison: EvalModelComparisonRow[];
  ablationMatrix: EvalAblationMatrixProjection | null;
  failedCases: EvalFailedCaseProjection[];
  /** 概览为空时为 true，表示没有任何可导出的观测事实 */
  empty: boolean;
}

const NOT_RECORDED = '未记录';
const UNTRACEABLE_NOTICE = '本次数据来源不可追溯，无法确认为真实执行';

/**
 * 把可空数值渲染为单元格文本；不可计算时写「—」。
 * 百分比统一保留一位小数，避免非整除比例导出浮点长尾（如 66.66666666666666%）。
 */
function renderCell(value: number | null | undefined, suffix = ''): string {
  if (value === null || value === undefined) return '—';
  if (suffix === '%') return `${value.toFixed(1)}%`;
  return `${value}${suffix}`;
}

/** 把可空布尔渲染为单元格文本；null 时写「未记录（不可追溯）」 */
function renderProvenanceFlag(value: boolean | null): string {
  if (value === null) return `${NOT_RECORDED}（不可追溯）`;
  return value ? '是（dirty）' : '否（clean）';
}

/** 生成导出报告文本；概览为空（无任何可采信观测事实）时不产出正文 */
export function buildEvalReportMarkdown(input: EvalExportInput): string {
  if (input.empty || !input.summary) return '';

  const { summary } = input;
  const provenance = summary.provenance;

  const lines: string[] = [];
  lines.push('# Agent & RAG 评测基准报告');
  lines.push('');
  lines.push('## 数据来源');
  lines.push('');
  lines.push(`- 运行标识: ${summary.runId}`);
  lines.push(`- 评测时间: ${summary.createdAt}`);
  lines.push(`- 数据集版本: ${summary.datasetVersion}`);
  lines.push(`- 被测模型: ${summary.modelProvider} / ${summary.modelId}`);
  lines.push(`- 提交版本: ${provenance.commitHash ?? NOT_RECORDED}`);
  lines.push(`- 工作树状态: ${renderProvenanceFlag(provenance.isDirty)}`);
  lines.push(`- 用量是否估算: ${provenance.usageEstimated ? '是' : '否'}`);
  lines.push(`- 运行类型: ${summary.runType || NOT_RECORDED}`);
  lines.push(`- 实验标签: ${summary.experimentLabel ?? NOT_RECORDED}`);
  lines.push(`- 裁判模型: ${summary.judgeModel ?? NOT_RECORDED}`);
  if (!provenance.traceable) {
    lines.push(`- 来源可追溯性: ${UNTRACEABLE_NOTICE}`);
  }
  lines.push('');
  lines.push('## 概览指标');
  lines.push('');
  lines.push(`- 总测试用例: ${summary.totalCases} 个`);
  lines.push(`- 通过用例数: ${summary.passedCases} 个`);
  lines.push(`- 综合通过率: ${(summary.passRate * 100).toFixed(1)}%`);
  lines.push('- 通过率分母: 本次运行的用例总数（落库结构暂无已评分列）');
  lines.push(`- 单任务平均时延: ${summary.avgLatencyMs.toFixed(0)} ms`);
  lines.push(`- 估算单任务成本: ¥${summary.estimatedCostRmb.toFixed(4)}`);
  lines.push('');

  lines.push('## 1. 多模型横评对比 (Cross-Model Matrix)');
  lines.push('');
  if (!input.modelComparison.length) {
    lines.push('暂无数据');
  } else {
    lines.push('| 模型 | 综合通过率 | 工具精准度 | 恶意注入拦截率 | 平均耗时 | 单任务成本 | 数据集版本 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    input.modelComparison.forEach((row) => {
      lines.push(
        `| ${row.modelName} | ${(row.passRate * 100).toFixed(1)}% | ${renderCell(
          row.toolPrecisionRate === null ? null : row.toolPrecisionRate * 100,
          '%'
        )} | ${renderCell(
          row.securityGuardRate === null ? null : row.securityGuardRate * 100,
          '%'
        )} | ${row.avgLatencyMs.toFixed(0)}ms | ¥${row.estimatedCostRmb.toFixed(4)} | ${
          row.datasetVersion
        }${row.crossBatch ? '（跨批次横评仅供参考）' : ''} |`
      );
    });
    // 口径行置于表格之后：GFM 要求分隔行紧邻表头行，插入其间会使整表退化为纯文本
    lines.push('');
    lines.push('> 横评各行的综合通过率分母为该次运行的用例总数（落库结构暂无已评分列）。');
  }
  lines.push('');

  lines.push('## 2. 消融实验分析 (Ablation Matrix)');
  lines.push('');
  if (!input.ablationMatrix || !input.ablationMatrix.runs.length) {
    lines.push('暂无数据');
  } else {
    lines.push(`套件批次: ${input.ablationMatrix.suiteId}`);
    lines.push('');
    lines.push('| 实验组别 | 综合通过率 | 平均时延 | 相对基准组差值 |');
    lines.push('| :--- | :--- | :--- | :--- |');
    input.ablationMatrix.runs.forEach((row) => {
      lines.push(
        `| ${row.experimentLabel ?? row.id} | ${(row.passRate * 100).toFixed(1)}% | ${row.avgLatencyMs.toFixed(
          0
        )}ms | ${renderCell(
          row.deltaPassRate === null ? null : row.deltaPassRate * 100,
          '%'
        )} |`
      );
    });
  }
  lines.push('');

  lines.push('## 3. 失败用例下钻详情 (客观负结果记录)');
  lines.push('');
  if (!input.failedCases.length) {
    lines.push('本次基准全部通过（0 条失败）');
  } else {
    input.failedCases.forEach((item) => {
      lines.push(
        `- [${item.caseId}] (${item.category}): ${item.errorDetail ?? '未通过断言'} (${item.latencyMs}ms, ${item.tokensUsed} tokens)`
      );
    });
  }
  lines.push('');

  return lines.join('\n');
}
