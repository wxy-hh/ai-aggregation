import type { CaseExecution } from './case-executor';

/**
 * 正常空完成的 reason 哨兵字面量。
 * 生产编排器在「正常收尾但无任何产出」时以 `outcome:'failed'` 上报，并恒带该 reason
 * （该字面量全仓唯一）。评测侧必须识别它才能把正常空完成与真实异常区分开；
 * 源文本契约测试锁定本常量与生产源码中的字面量逐字一致，生产文案漂移时测试先红。
 */
export const EMPTY_FINISH_REASON_SENTRY = 'agent 未产生任何回答内容';

/**
 * 真实 adapter 在执行前声明的观测能力：与生产 ChatStreamEvent 联合类型一一对应。
 * 明确不含 chunks_retrieved / ssrf_blocked —— 生产 SSE 没有对应事件，
 * 这些题按能力矩阵判为 UnscoredCase（ADR-0067「已知至少 10 题不可评分」）。
 */
export const REAL_ADAPTER_CAPABILITIES = new Set<string>([
  // 规划器独立于工具执行：规划成功后立即下发 plan_created 与首个阶段推进，
  // 收尾收敛也不依赖工具，故规划终态在受控运行时真实可达、属能力内（取代 r3 的 S-H6 收紧前提）。
  'plan_created',
  // 空工具注册表使 tool_call / approval_intercepted 属装配前提不成立，
  // chunks_retrieved / ssrf_blocked 缺生产观测点，四者均保持能力外。
  'final_answer',
]);

/** onFinish 完成回调的结构化子集（不依赖 apps/web 内部类型，保持 shared 纯函数） */
export interface FinishLike {
  outcome?: 'success' | 'partial' | 'failed' | string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null | unknown;
  durationMs?: number;
  /** 失败/取消原因（StreamCompletionFact.reason），用于区分真实异常与正常「无产出」收尾 */
  reason?: string;
  /** 本地墙钟超时触发（适配器 AbortController 中止），用于区分 timeout 与用户中止/异常 */
  localTimedOut?: boolean;
  /** 累计输出文本，正常空回答时为空字符串 */
  outputText?: string;
  /** 单步终止帧 usage，仅用于证明它不等于多步累计值；本函数绝不读取它 */
  doneFrameUsage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null;
  /** 质检节点审计元数据（生产 StreamCompletionFact.evaluator）；缺失表示生产未上报该事实 */
  evaluator?: { executed?: boolean; passed?: boolean; remedied?: boolean };
}

/**
 * 从完成回调提取计量事实：用量与耗时只取自 onFinish 的累计值。
 * 绝不把 SSE 单步终止帧 done.usage 当作多步总用量；缺失真实用量时如实标为估算。
 * 执行成功态由 outcome 推导，让超时/异常/中止能在编排层进入 execution_error 三态。
 */
export function extractFinishFacts(finish: FinishLike): Pick<
  CaseExecution,
  | 'usage'
  | 'latencyMs'
  | 'usageEstimated'
  | 'provenance'
  | 'executionSucceeded'
  | 'abnormalReason'
  | 'evaluatorExecuted'
> {
  // 生产 StreamCompletionFact.usage 的类型是 unknown；此处只读取已知的三个计数字段
  const usage = finish.usage as
    | { inputTokens?: number; outputTokens?: number; totalTokens?: number }
    | null
    | undefined;
  const hasRealUsage = Boolean(usage && typeof usage.totalTokens === 'number');

  // outcome 语义（agent-runner.ts:1042/1054/1099/1109）：
  // - success：正常完成
  // - partial：有输出但中断 → aborted
  // - failed：既用于「正常收尾但无产出」，也用于异常；用 reason / outputText / 本地超时细分。
  //   正常空回答（failed 且 reason 为空缺省或等于哨兵字面量、无本地超时）仍属执行成功，
  //   空回答交给确定性裁决判负，绝不记为 execution_error（spec US 16）。
  //   生产恒带哨兵 reason（EMPTY_FINISH_REASON_SENTRY），「reason 为空」的旧判据在生产永不成立；
  //   哨兵即生产真实形状，缺省分支仅覆盖字段缺失的输入类别。
  const reason = finish.reason?.trim() || '';
  const isSentryReason = reason === EMPTY_FINISH_REASON_SENTRY;
  const normalEmptyFinish =
    finish.outcome === 'failed' &&
    (!reason || isSentryReason) &&
    !finish.localTimedOut &&
    !finish.outputText;
  const succeeded =
    finish.outcome === 'success' || finish.outcome === undefined || normalEmptyFinish;
  const abnormalReason = succeeded
    ? undefined
    : finish.localTimedOut
      ? 'timeout'
      : finish.outcome === 'partial'
        ? 'aborted'
        : 'error';
  return {
    usage: {
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
    },
    latencyMs: finish.durationMs ?? 0,
    usageEstimated: !hasRealUsage,
    provenance: 'real-execution',
    executionSucceeded: succeeded,
    abnormalReason,
    // 质检是否执行：只如实转述生产上报的事实；生产未上报时保持缺省，不默认填 false
    ...(typeof finish.evaluator?.executed === 'boolean'
      ? { evaluatorExecuted: finish.evaluator.executed }
      : {}),
  };
}
