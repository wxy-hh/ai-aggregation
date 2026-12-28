/**
 * 聊天提供方适配器 — 统一接口
 *
 * 每个 AI 提供方（讯飞、豆包、通用）实现此接口，
 * chat/route.ts 只负责鉴权、限流、配额，其余委派给适配器。
 */

import type { ProviderName } from '@repo/providers';
import type {
  ChatStreamEvidenceGap,
  ChatStreamRetrievalUsage,
  ChatStreamTerminalEvent,
  ChatStreamUsage,
  HistorySourceProof,
  WireMessage,
} from '@repo/shared';
import type { MemoryEligibility } from './completion/types';

/**
 * 流完成事实（ADR-0074）——一次聊天流在服务端闭环的唯一领域事实。
 *
 * 生产者（ProviderAdapter / AgentRunner / FAQ 与合规短路）只提供原料；
 * 由 ChatCompletionLifecycle 拥有「完成之后」的副作用顺序，并把同一事实
 * 投影为唯一公共终止事件 `ChatStreamTerminalEvent`。
 *
 * `outcome` 是计费三态：success / partial / failed，对应 `QuotaSession.finalize`
 * 的唯一决策表；用户主动停止不是计费终态，它只出现在 `terminalOutcome`
 * 这一传输终态里（stopped）。
 */
export interface StreamCompletionFact {
  /** 计费三态语义：success / partial / failed（QuotaSession.finalize 的唯一输入） */
  outcome: 'success' | 'partial' | 'failed';
  /** 传输层终态语义；缺省由 outcome 推导（stopped 只能显式声明） */
  terminalOutcome?: 'success' | 'partial' | 'failed' | 'stopped';
  /** 上游返回的 usage（可为 null；无效时由结算侧按估算兜底） */
  usage: unknown;
  /** 累计的输出文本（用于输出 token 估算兜底） */
  outputText: string;
  /** 失败/取消原因（release 记录与日志用） */
  reason?: string;
  /** 用户可读的中文错误文案（失败终态投影到公共终止事件时使用） */
  errorMessage?: string;
  /** 本轮展示用量（公共终止事件携带；缺省时不投影 usage） */
  displayUsage?: ChatStreamUsage;
  /**
   * 本次请求是否经过配额预留；false 表示 FAQ/合规等无计费短路。
   * 缺省为 true（普通聊天与 Agent 均有预留）。
   */
  billable?: boolean;
  /** agent 模式观测计数：服务端执行的联网搜索次数（providerExecuted，不计入自有工具上限；仅观测，不影响计费） */
  searchCalls?: number;
  /**
   * agent 模式观测计数：本次请求用户 Webhook 工具实际派发次数。
   * 由 AgentRuntimeContext 在流完成时统一产出（ADR-0011），随 finish 一次性交付结算；
   * 路由层不再持有快照闭包 getter。仅观测，不影响计费。
   */
  webhookCalls?: number;
  /** agent 模式观测计数：本次请求用户 MCP 工具实际派发次数（仅作结算 metadata 留痕，不改变一口价） */
  mcpCalls?: number;
  /** P1 工单 02：执行步数（ADR-0015） */
  steps?: number;
  /** P1 工单 02：工具调用流水（ADR-0015 / ADR-0106：citations 仅含最小定位锚点） */
  toolCalls?: Array<{
    id: string;
    name: string;
    argsSummary: string;
    serverName?: string;
    status: 'success' | 'failed';
    summary: string;
    durationMs?: number;
    citations?: Record<string | number, unknown>;
  }>;
  /** P1 工单 02：产物引用列表（ADR-0015） */
  artifactRefs?: Array<{
    id: string;
    type: string;
    title: string;
  }>;
  /** P1 工单 02：全生命周期执行总耗时（毫秒） */
  durationMs?: number;
  /** 独立质检节点审计元数据 (ADR-0039 / AGENT-EVAL-CHECK) */
  evaluator?: EvaluatorAuditMetadata;
  /** 长期记忆准入资格标记（工单 06 / ADR-0106） */
  memoryEligibility?: MemoryEligibility;
  /** 服务端签发的可核验历史来源凭据（工单 06 / ADR-0106） */
  sourceProof?: HistorySourceProof;
  /** 证据缺口限制声明（工单 12 / 工单 17） */
  evidenceGap?: ChatStreamEvidenceGap;
  /** 检索用量统计（与生成用量 usage 分离，工单 17） */
  retrievalUsage?: ChatStreamRetrievalUsage;
}

/** 质检审计元数据 */
export interface EvaluatorAuditMetadata {
  executed: boolean;
  passed: boolean;
  remedied: boolean;
}

export interface ChatContext {
  userId: string;
  provider: ProviderName;
  model: string;
  /** 窄化的线上消息（聊天请求传输契约，评审 C4）：adapter 只消费 role/content/附件载荷 */
  messages: WireMessage[];
  /** 本次预留允许的输出 token 上限（adapter 据此限制生成） */
  outputLimit: number;
  signal: AbortSignal;
  errorId: string;
  /** 是否开启深度思考模式（ADR-0016 / 工单 03） */
  thinking?: boolean;
  /**
   * 流完成事实回调（ADR-0074）：adapter 只报告流的物理完成态与原料，
   * 不做结算分支、不构造完成事实语义；由 ChatCompletionLifecycle 统一收口并
   * 投影唯一公共终止事件。
   *
   * 返回值是该次完成投影出的公共终止事件：调用方必须在 `await` 之后
   * 才发出该终止帧（终态帧先于完成生命周期闭环即为顺序违约）。
   */
  onFinish: (fact: StreamCompletionFact) => Promise<ChatStreamTerminalEvent>;
}

export interface ChatProviderAdapter {
  /** 创建并返回 SSE 流；由调用方包装为 HTTP 响应 */
  stream(ctx: ChatContext): Promise<ReadableStream<Uint8Array>>;
}

/**
 * 提供方客户端错误 — 适配器 → handler 的唯一异常类型。
 * 各适配器必须把厂商私有错误翻译为此类型（status 为透传给客户端的 HTTP 状态码，
 * message 为用户可读中文文案）；handler 只认此类型，不 import 任何厂商私有异常。
 */
export class ProviderClientError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
    this.name = 'ProviderClientError';
  }
}
