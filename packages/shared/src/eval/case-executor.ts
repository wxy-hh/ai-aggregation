import type { BenchmarkCase, TraceEvent } from './types';
import type { AblationConfigSnapshot, AblationVariable } from './ablation-contract';

/**
 * 评测事实来源（EvalFactProvenance）：区分真实执行、固定回放、估算与缺失。
 * 实现概念，不属于领域术语字典；用于让每项事实的出处可复核。
 */
export type EvalFactProvenance = 'real-execution' | 'replay' | 'estimated' | 'missing';

/** 单次用例执行的计量事实 */
export interface CaseUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens: number;
}

/**
 * 用例执行结果：裁决事实与计量事实分开，各自带来源，避免把回放或估算冒充真实观测。
 * missingFacts 由预声明观测能力矩阵填充（工单 03 落地），本阶段为最小形状。
 */
export interface CaseExecution {
  traceEvents: TraceEvent[];
  missingFacts: string[];
  usage: CaseUsage;
  latencyMs: number;
  usageEstimated: boolean;
  provenance: EvalFactProvenance;
  /** 执行是否成功完成；超时/异常/中止为 false，由适配器从完成回调终态推导 */
  executionSucceeded?: boolean;
  abnormalReason?: 'timeout' | 'error' | 'aborted';
  /**
   * 开关注入探针：执行端实际收到的消融配置。
   * 用于把「开关传到了执行端」与「开关真的生效了」分成两个可独立断言的事实。
   */
  appliedConfig?: AblationConfigSnapshot;
  /**
   * 质检节点是否执行（ADR-0039 审计元数据的评测侧投影）。
   * 缺省时表示生产未上报该事实，不等于「未执行」。
   */
  evaluatorExecuted?: boolean;
}

/**
 * 适配器声明的消融变量可达性。
 * 可达性由唯一知情者（实际执行该开关的适配器）声明，契约层据此跳过不可达组。
 */
export interface AblationVariableReachability {
  /** 该适配器在当前执行环境下支持的变量 */
  supportedVariables: Set<AblationVariable>;
  /** 不支持的变量及原因（原因文本直接呈现给使用者，不做二次包装） */
  unsupportedReasons?: Partial<Record<AblationVariable, string>>;
}

/**
 * CaseExecutor：评测运行器唯一接缝。运行器只消费该接口，不感知适配器内部。
 * kind 用于区分回放与真实执行；provenance 声明该适配器产出的事实来源。
 */
export interface CaseExecutor {
  kind: 'replay' | 'real';
  provenance: EvalFactProvenance;
  /** 执行前声明的可观测能力集合，与用例所需事实比对产生未评分态 */
  declaredCapabilities?: Set<string>;
  /** 适配器声明的消融变量可达性；缺省表示不声明任何变量可达 */
  variableReachability?: AblationVariableReachability;
  executeCase(testCase: BenchmarkCase): Promise<CaseExecution> | CaseExecution;
}

