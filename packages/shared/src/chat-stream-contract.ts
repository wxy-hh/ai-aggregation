import {
  agentPlanSchema,
  planStepStatusSchema,
  type AgentPlan,
  type PlanStepStatus,
} from './agent-plan';
import {
  SCOPE_CONFIRMATION_ACTIONS,
  SCOPE_CONFIRMATION_KINDS,
  parseConversationKnowledgeScope,
  parseHistorySourceProof,
  type ConversationKnowledgeScope,
  type HistorySourceProof,
  type KnowledgeDocumentTarget,
  type ScopeConfirmationAction,
  type ScopeConfirmationKind,
} from './chat-wire-contract';
import {
  sanitizeCitationRecord,
  type CitationAnchor,
  type MetadataFilterLoose,
} from './rag-retrieval';
import type {
  RetrievalExecutionStatus,
  SkippedFaqCandidate,
} from './rag-scoped-retrieval';

// ============================================
// 聊天流式 SSE 事件契约 — 前后端唯一权威定义
// --------------------------------------------
// 适用链路（BFF → 前端 SSE）：
//   - /api/chat（generic / xunfei / doubao 三适配器）
//
// 事件类型（联合类型即完整枚举）：
//   - text-delta       增量文本（可重复出现；text 一定为非空字符串）
//   - reasoning-delta  推理增量文本（可重复出现；text 一定为非空字符串；
//                      仅 supportsReasoning 模型可能产生，先于 text-delta 到达；
//                      推理与正文的分界由消费端推断：首个 text-delta 或流终止）
//   - agent_note       过程旁白（可重复出现；agent 模式专用；text 一定为非空字符串；
//                      中间轮决策文本的载体，进过程卡片、不进正文、不入历史持久化）
//   - tool_call        工具调用开始（可重复出现；agent 模式专用；与对应 tool_result 按 callId
//                      成对且有序。仅承载展示摘要，完整参数只留在服务端上下文）
//   - tool_result      工具执行结束（可重复出现；agent 模式专用；必然先于总结步的首个
//                      text-delta。注意：决策步正文可先于 tool_call 到达——模型先说一句
//                      「我查一下」再调工具时 text-delta 更早，消费端不得假设工具事件先于一切正文。
//   - plan_created     智能体任务初始规划创建事件（可出现一次；agent 模式专用；下发完整阶段检查点列表）
//   - plan_step_update 智能体检查点状态跃迁更新事件（可重复出现；agent 模式专用；实时同步单步状态与摘要）
//   - tool_approval_request 写操作审批请求（可出现一次；agent 模式专用；ADR-0041）：
//                      需审批的 Webhook 工具被调用时下发，此时请求尚未出站；
//                      其后流以唯一终止事件正常结束，用户确认后由新请求携带凭证恢复
//   - warning          警告信息（可重复出现；不终止流）
//   - stream_end       唯一终止事件（ADR-0074；一次流恰好一次，且必须是最后一个事件）
//                      携带显式 outcome（success / partial / failed / stopped 传输语义）、
//                      可选展示用量与可选用户可读错误文案。
//
// 状态机约束（消费端 consumeChatResponse 强制执行）：
//   - 终止事件 = stream_end，每个流只允许出现一次，且必须是最后一个事件；
//   - 流 EOF（网络关闭）时若未收到任何终止事件，视为上游被截断，消费端必须抛错，
//     禁止把「无内容空回答」当作成功；
//   - 消费端收到 outcome 为 failed 或 stopped 的终止事件时必须抛错并终止；
//   - 消费端收到未知事件类型时必须显式忽略（协议前向演进时旧端优雅降级）。
//
// 线协议：单帧单事件，`data: <JSON>\n\n`；
// 心跳行：实现可能在事件帧之间穿插 `: ping` 注释心跳行，消费方应按 SSE 规范忽略注释行。
// ============================================

/** 增量文本事件 */
export type ChatStreamTextDeltaEvent = { type: 'text-delta'; text: string };
/** 推理增量事件（模型真实推理流，非终止事件；仅推理模型产生） */
export type ChatStreamReasoningDeltaEvent = { type: 'reasoning-delta'; text: string };
/** 过程旁白事件（agent 模式专用；中间轮决策文本的载体，进过程卡片、不进正文、不入历史持久化） */
export type ChatStreamAgentNoteEvent = { type: 'agent_note'; text: string };

/**
 * 工具调用展示记录（agent 模式）。
 *
 * 只承载「可展示」的截断摘要 —— 完整参数与完整工具结果留在服务端上下文，
 * 不下发前端：结果可能含大段网页正文，下发既费流量也泄内容。
 */
export interface ChatStreamToolCall {
  /** 工具调用 id（与对应 tool_result 的 callId 配对） */
  id: string;
  /** 工具名（如 image_generate / web_fetch / mcp_<server>_<tool>） */
  name: string;
  /** 可选工具中文展示名（如自定义 Webhook 名称「飞书群机器人」） */
  displayName?: string;
  /** 参数展示摘要（已截断；无参数工具允许为空串） */
  argsSummary: string;
  /** 可选来源服务名（仅 MCP 工具携带，供前端展示 `[MCP: <Server>]`） */
  serverName?: string;
}

/** 工具调用开始事件（agent 模式专用；与对应 tool_result 按 callId 成对且有序） */
export type ChatStreamToolCallEvent = { type: 'tool_call'; call: ChatStreamToolCall };
/** 工具执行状态 */
export type ChatStreamToolStatus = 'success' | 'failed';

/**
 * 工具产物附件（agent 模式）。
 * 仅图片类工具携带：生成结果本身就是给用户看的产物，不属于「不下发的大段正文」。
 */
export interface ChatStreamToolAttachment {
  kind: 'image';
  url: string;
}

/** 工具执行结束事件（agent 模式专用；与某个 tool_call 按 callId 配对） */
export type ChatStreamToolResultEvent = {
  type: 'tool_result';
  /** 配对的工具调用 id */
  callId: string;
  /** 工具名（冗余携带，便于消费端在缺省 call 记录时仍可展示） */
  name: string;
  /** 可选工具中文展示名（如自定义 Webhook 名称「飞书群机器人」） */
  displayName?: string;
  status: ChatStreamToolStatus;
  /** 结果展示摘要（已截断） */
  summary: string;
  /** 可选来源服务名（仅 MCP 工具携带） */
  serverName?: string;
  /** 产物附件（可选；仅 image_generate 等产出文件的工具携带） */
  attachment?: ChatStreamToolAttachment;
  /** 工具执行真实耗时（毫秒；可选，缺省向后兼容） */
  durationMs?: number;
  /** 结构化切片引用映射字典（可选；仅知识库检索等工具携带） */
  citations?: Record<string | number, any>;
};

/** 产物类型枚举 */
export type ArtifactType = 'markdown' | 'table' | 'code' | 'image';

/** 产物元数据（标识、类型、标题、编程语言） */
export interface ArtifactMeta {
  id: string;
  type: ArtifactType;
  title: string;
  language?: string;
  /**
   * 章节定位（可选）：Markdown 章节补丁的标题行原样抄写，如 `## 第三章 方案`；
   * 仅出现在 `artifact_start` 帧，表示本次输出只替换该章节（ADR-0037）。
   */
  section?: string;
}

/** 产物知识库沉淀元数据 (AGENT-KB-LOOP / ADR-0034) */
export interface ArtifactKbDepositInfo {
  deposited: boolean;
  knowledgeBaseId?: string;
  knowledgeBaseName?: string;
  documentId?: string;
  depositedAt?: string;
  /** 入库于哪一版（形如 `v2`；老数据缺省按「入库于首版」处理，ADR-0037） */
  versionId?: string;
}

/** 产物版本来源（ADR-0037）：模型整篇生成 / 章节补丁合并 / 追加式回滚自某版 */
export type ArtifactVersionSource =
  | { kind: 'generated' }
  | { kind: 'patch' }
  | { kind: 'rollback'; fromSeq: number };

/** 产物正式版本（仅收到 `artifact_end: complete` 的内容才成为正式版本） */
export interface ArtifactVersion {
  /** 版本 id，形如 `v3`，与序号一一对应 */
  id: string;
  /** 单调递增的版本序号；淘汰后不复用 */
  seq: number;
  content: string;
  createdAt: number;
  source: ArtifactVersionSource;
}

/** 章节补丁未应用的原因：找不到标题 / 标题重复无法唯一定位 / 补丁正文未以该标题行开头 */
export type SectionPatchFailureReason = 'not-found' | 'duplicate' | 'not-heading-start';

/** 单个章节补丁的应用结果（失败时给出可区分的原因，ADR-0037） */
export type ArtifactPatchResult =
  | { section: string; status: 'applied' }
  | { section: string; status: 'failed'; reason: SectionPatchFailureReason };

/** 产物完整实体（包含正文与流式完成态） */
export interface Artifact extends ArtifactMeta {
  content: string;
  status: 'streaming' | 'complete' | 'error';
  createdAt?: number;
  /** 知识库沉淀状态 (AGENT-KB-LOOP / ADR-0034) */
  kbDeposit?: ArtifactKbDepositInfo;
  /** 正式版本链（最多 5 个，末尾为当前版；老数据缺省，ADR-0037） */
  versions?: ArtifactVersion[];
  /** 一次性提示标记：本次修改未完成，草稿已丢弃并保留上一版 */
  notice?: 'draft-discarded';
  /** 流式中的章节补丁草稿（瞬态；收尾时清除，不作为正式版本） */
  patchDraft?: { section: string; content: string };
  /** 本轮补丁会话标记（瞬态）：versionSeq 为本轮已合并出的新版本序号，null 表示尚未产生 */
  patchTurn?: { versionSeq: number | null };
  /** 最近一轮章节补丁的逐个应用结果，供工作台展示失败章节与原因 */
  patchReport?: ArtifactPatchResult[];
}

/** 产物开始生成事件（首帧声明产物元数据） */
export type ChatStreamArtifactStartEvent = {
  type: 'artifact_start';
  artifact: ArtifactMeta;
};

/** 产物增量正文事件 */
export type ChatStreamArtifactDeltaEvent = {
  type: 'artifact_delta';
  id: string;
  delta: string;
};

/** 产物生成结束事件 */
export type ChatStreamArtifactEndEvent = {
  type: 'artifact_end';
  id: string;
  status: 'complete' | 'error';
};

/**
 * 写操作审批请求载荷 (AGENT-HITL-ACTION / ADR-0041)。
 *
 * params 为模型给出的原始参数（卡片展示用）；token 为服务端 HMAC 签名凭证，
 * 绑定用户、会话、工具、参数哈希与过期时间，确认时随恢复请求回传。
 */
export interface ChatStreamToolApproval {
  /** 被暂停的工具调用 id */
  callId: string;
  /** 工具名（模型侧名称，如 wh_notify） */
  toolName: string;
  /** 可选工具中文展示名（供审批卡与回执直接展示友好名称） */
  toolDisplayName?: string;
  /** 个人远程 MCP 所属服务名称（可选，Webhook 缺省） */
  serverName?: string;
  /** 目标域名（仅 hostname，不含路径与凭证） */
  host: string;
  /** 模型给出的调用参数 */
  params: Record<string, unknown>;
  /** 审批凭证 */
  token: string;
  /** 凭证过期时间（毫秒时间戳） */
  expiresAt: number;
}

/** 写操作审批请求事件（agent 模式专用；之后流正常结束） */
export type ChatStreamToolApprovalRequestEvent = {
  type: 'tool_approval_request';
  approval: ChatStreamToolApproval;
};

/** 智能体计划生成事件 (AGENT-PLAN-DAG / ADR-0038) */
export type ChatStreamPlanCreatedEvent = {
  type: 'plan_created';
  plan: AgentPlan;
};

/** 智能体计划步骤状态更新事件 (AGENT-PLAN-DAG / ADR-0038) */
export type ChatStreamPlanStepUpdateEvent = {
  type: 'plan_step_update';
  stepId: string;
  status: PlanStepStatus;
  summary?: string;
};

/** 聊天流式展示用量统计（由唯一终止事件 stream_end 携带） */
export interface ChatStreamUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number;
  /** true=估算值（上游未返回 usage，按结算同口径估算）；false=上游真实返回 */
  estimated: boolean;
}

/**
 * 运行挂载事件（ADR-0061）
 *
 * 每次连接（初始请求或断点重载）的首帧，告知客户端本次运行标识与是否为重建。
 * 它属于投递帧，不写入运行事件日志。
 */
export type ChatStreamRunAttachedEvent = {
  type: 'run_attached';
  runId: string;
  /** true = 重连挂载（客户端需重建消息）；false = 初始请求 */
  resumed: boolean;
};

/** 证据缺口说明（工单 12）：区分“完整交付但部分缺证”与“回答未完成” */
export interface ChatStreamEvidenceGap {
  /** 是否存在部分缺证 */
  partial: boolean;
  /** 缺失依据的简短中文说明（可选） */
  missingSummary?: string;
}

/** 检索用量统计（与模型生成用量 usage 明确分离，工单 17） */
export interface ChatStreamRetrievalUsage {
  /** 本轮向量化调用次数 */
  embeddingCalls: number;
  /** 本轮二次精排调用次数 */
  rerankCalls: number;
  /** 实际查询的知识库数量 */
  queriedKnowledgeBaseCount: number;
  /** 检索总耗时（毫秒） */
  durationMs: number;
  /** 本轮是否实际计入模型生成费 */
  generationBilled: boolean;
}

/** 实际查询的知识库摘要 */
export interface RetrievalActualKnowledgeBase {
  id: string;
  name?: string;
  source?: 'auto_faq' | 'auto_chunk' | 'explicit' | 'turn_once';
}

/** 传输层 FAQ 命中/采用摘要（严禁携带标准答案以外的切片正文副本） */
export interface RetrievalFaqSummary {
  faqId: string;
  knowledgeBaseId: string;
  question: string;
  similarity: number;
  adopted?: boolean;
}

/** 标准问答核验状态（工单 18） */
export type FaqVerificationStatus =
  | 'verified'
  | 'no_doc_corroboration'
  | 'verification_incomplete';

/** 冲突裁决候选依据（严禁携带切片正文副本） */
export interface RetrievalConflictCandidate {
  sourceType: 'faq' | 'document';
  label: string;
  summary: string;
  knowledgeBaseId?: string;
  faqId?: string;
  documentId?: string;
  documentVersion?: number;
}

/** 检索冲突裁决摘要（工单 18） */
export interface RetrievalConflictSummary {
  status: 'resolved' | 'unresolved';
  kind: 'faq_vs_faq' | 'faq_vs_doc';
  reason: string;
  winnerLabel?: string;
  candidates: RetrievalConflictCandidate[];
  followUpQuestions: string[];
}

/** 分库执行事实的流传输投影（不含任何切片正文或 snippet 字段） */
export interface RetrievalPerKnowledgeBaseFact {
  knowledgeBaseId: string;
  knowledgeBaseName?: string;
  status: RetrievalExecutionStatus;
  errorReason?: string;
  /** 正文通道独立故障原因 */
  chunkErrorReason?: string;
  /** 标准问答通道独立故障原因 */
  faqErrorReason?: string;
  /** 是否已完成跨编码器精排 */
  isReranked?: boolean;
  /** 中文排序或降级路径说明 */
  rankingPath?: string;
  degradationReasons: string[];
  explicitFilterApplied?: MetadataFilterLoose;
  inferredFilterApplied?: MetadataFilterLoose;
  relaxedInferredFilter: boolean;
  relaxationNotice?: string;
  denseCandidateCount: number;
  lexicalCandidateCount: number;
  returnedChunkCount: number;
  eligibleFaqs: RetrievalFaqSummary[];
  skippedFaqs: SkippedFaqCandidate[];
  durationMs: number;
}

/** 检索结果与分库执行事实事件（工单 17/18/19 / ADR-0105） */
export type ChatStreamRetrievalResultEvent = {
  type: 'retrieval_result';
  /** 当轮诊断记录唯一标识（不可变） */
  turnDiagnosticsId?: string;
  /** 当轮诊断记录生成时间（ISO 字符串） */
  recordedAt?: string;
  scopeMode: 'auto' | 'explicit' | 'skipped';
  requestedKnowledgeBaseIds: string[];
  actualKnowledgeBases: RetrievalActualKnowledgeBase[];
  documentTargets?: KnowledgeDocumentTarget[];
  overallStatus: RetrievalExecutionStatus;
  statusLabel: string;
  perKnowledgeBase: RetrievalPerKnowledgeBaseFact[];
  citations?: Record<number, CitationAnchor>;
  adoptedFaqs?: RetrievalFaqSummary[];
  skippedFaqs?: SkippedFaqCandidate[];
  hasCompetingFaqs?: boolean;
  /** 标准问答与正文核验状态 */
  faqVerificationStatus?: FaqVerificationStatus;
  /** 标准问答核验未完成或无佐证原因 */
  faqVerificationReason?: string;
  /** 标准问答通道独立故障原因（不影响正文作答） */
  faqFailureReason?: string;
  /** 冲突裁决摘要 */
  conflictSummary?: RetrievalConflictSummary;
  /** 是否为用户主动请求的通用建议模式（未引用私有知识库） */
  genericAdviceOnly?: boolean;
  degradationReasons?: string[];
  relaxationNotices?: string[];
  cannotComplyNotice?: string;
  retrievalUsage?: ChatStreamRetrievalUsage;
};

/** 单列分库补查结果记录（工单 19：绝不覆盖原回答或原始 retrievalResult） */
export interface TurnRetrievalRetryRecord {
  retryId: string;
  createdAt: string;
  retriedKnowledgeBaseIds: string[];
  retryMode: 'failed_kbs' | 'chunks_only';
  priorEvidenceStatus: 'valid' | 'invalidated';
  invalidatedSources?: Array<{
    knowledgeBaseId?: string;
    documentId?: string;
    documentVersion?: number;
    reason: string;
  }>;
  result: ChatStreamRetrievalResultEvent;
  /** 补查本身绝不自动重写原回答 */
  autoRegenerated: false;
}

/** 唯一终止事件（ADR-0074）：一次聊天流的结构化完成声明 */
export type ChatStreamTerminalEvent = {
  type: 'stream_end';
  /** 传输层完成语义：success 正常结束 / partial 部分交付 / failed 失败 / stopped 主动停止 */
  outcome: 'success' | 'partial' | 'failed' | 'stopped';
  /** 本轮模型生成展示用量（仅正常结束或部分交付且有生成时有值） */
  usage?: ChatStreamUsage;
  /** 本轮检索用量统计（与生成用量 usage 明确分离，工单 17） */
  retrievalUsage?: ChatStreamRetrievalUsage;
  /** 用户可读的中文错误文案（失败时给出） */
  error?: string;
  /** 服务端签发的可核验历史来源凭据（工单 06 / ADR-0106） */
  sourceProof?: HistorySourceProof;
  /** 证据缺口限制声明（工单 12）：可独立于生成终态存在 */
  evidenceGap?: ChatStreamEvidenceGap;
};
/** 警告事件（不终止流） */
export type ChatStreamWarningEvent = { type: 'warning'; warning: string };

/** 范围/条件确认卡片的可选操作项 */
export interface ChatStreamScopeConfirmationOption {
  id: string;
  label: string;
  action: ScopeConfirmationAction;
  /** 点击该确认项后是否更新持久化的会话知识范围 */
  updatesSessionScope?: boolean;
}

/** 范围或条件确认请求事件（在额度预留与待授权检索之前下发，ADR-0105） */
export type ChatStreamScopeConfirmationRequiredEvent = {
  type: 'scope_confirmation_required';
  confirmationId: string;
  kind: ScopeConfirmationKind;
  title: string;
  message: string;
  decisionToken: string;
  invalidCount?: number;
  remainingScope?: ConversationKnowledgeScope;
  options: ChatStreamScopeConfirmationOption[];
};

/** 范围状态告知事件（如本轮未检索、确认替换失效范围后的新会话范围） */
export type ChatStreamScopeStatusEvent = {
  type: 'scope_status';
  skipped?: boolean;
  label: string;
  updatedSessionScope?: ConversationKnowledgeScope;
};

/** 聊天流式事件联合类型 — 编码（后端）与解码（前端）共用同一类型，杜绝双端字符串漂移 */
export type ChatStreamEvent =
  | ChatStreamTextDeltaEvent
  | ChatStreamReasoningDeltaEvent
  | ChatStreamAgentNoteEvent
  | ChatStreamToolCallEvent
  | ChatStreamToolResultEvent
  | ChatStreamToolApprovalRequestEvent
  | ChatStreamArtifactStartEvent
  | ChatStreamArtifactDeltaEvent
  | ChatStreamArtifactEndEvent
  | ChatStreamPlanCreatedEvent
  | ChatStreamPlanStepUpdateEvent
  | ChatStreamRunAttachedEvent
  | ChatStreamScopeConfirmationRequiredEvent
  | ChatStreamScopeStatusEvent
  | ChatStreamRetrievalResultEvent
  | ChatStreamTerminalEvent
  | ChatStreamWarningEvent;

const RETRIEVAL_EXECUTION_STATUSES: ReadonlySet<RetrievalExecutionStatus> = new Set([
  'not_queried',
  'empty',
  'ok',
  'partial_failed',
  'all_failed',
  'scope_invalid',
]);

const RETRIEVAL_SCOPE_MODES: ReadonlySet<ChatStreamRetrievalResultEvent['scopeMode']> = new Set([
  'auto',
  'explicit',
  'skipped',
]);

const RETRIEVAL_KB_SOURCES: ReadonlySet<NonNullable<RetrievalActualKnowledgeBase['source']>> = new Set([
  'auto_faq',
  'auto_chunk',
  'explicit',
  'turn_once',
]);

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function parseRetrievalUsage(raw: unknown): ChatStreamRetrievalUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const u = raw as Record<string, unknown>;
  if (
    !isNonNegativeInt(u.embeddingCalls) ||
    !isNonNegativeInt(u.rerankCalls) ||
    !isNonNegativeInt(u.queriedKnowledgeBaseCount) ||
    typeof u.durationMs !== 'number' ||
    !Number.isFinite(u.durationMs) ||
    u.durationMs < 0 ||
    typeof u.generationBilled !== 'boolean'
  ) {
    return undefined;
  }
  return {
    embeddingCalls: u.embeddingCalls,
    rerankCalls: u.rerankCalls,
    queriedKnowledgeBaseCount: u.queriedKnowledgeBaseCount,
    durationMs: Math.round(u.durationMs),
    generationBilled: u.generationBilled,
  };
}

function parseFaqSummary(raw: unknown): RetrievalFaqSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.faqId !== 'string' || !f.faqId.trim()) return null;
  if (typeof f.knowledgeBaseId !== 'string' || !f.knowledgeBaseId.trim()) return null;
  if (typeof f.question !== 'string') return null;
  if (typeof f.similarity !== 'number' || !Number.isFinite(f.similarity)) return null;
  if (f.adopted !== undefined && typeof f.adopted !== 'boolean') return null;
  return {
    faqId: f.faqId,
    knowledgeBaseId: f.knowledgeBaseId,
    question: f.question,
    similarity: f.similarity,
    ...(f.adopted !== undefined ? { adopted: f.adopted } : {}),
  };
}

function parseSkippedFaq(raw: unknown): SkippedFaqCandidate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.faqId !== 'string' || !s.faqId.trim()) return null;
  if (typeof s.knowledgeBaseId !== 'string' || !s.knowledgeBaseId.trim()) return null;
  if (typeof s.question !== 'string') return null;
  if (typeof s.skipReason !== 'string') return null;
  return {
    faqId: s.faqId,
    knowledgeBaseId: s.knowledgeBaseId,
    question: s.question,
    skipReason: s.skipReason,
  };
}

const FAQ_VERIFICATION_STATUSES: ReadonlySet<FaqVerificationStatus> = new Set([
  'verified',
  'no_doc_corroboration',
  'verification_incomplete',
]);

function parseConflictCandidate(raw: unknown): RetrievalConflictCandidate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (c.sourceType !== 'faq' && c.sourceType !== 'document') return null;
  if (typeof c.label !== 'string' || !c.label.trim()) return null;
  if (typeof c.summary !== 'string' || !c.summary.trim()) return null;
  return {
    sourceType: c.sourceType,
    label: c.label.trim(),
    summary: c.summary.trim(),
    ...(typeof c.knowledgeBaseId === 'string' && c.knowledgeBaseId.trim()
      ? { knowledgeBaseId: c.knowledgeBaseId.trim() }
      : {}),
    ...(typeof c.faqId === 'string' && c.faqId.trim() ? { faqId: c.faqId.trim() } : {}),
    ...(typeof c.documentId === 'string' && c.documentId.trim()
      ? { documentId: c.documentId.trim() }
      : {}),
    ...(typeof c.documentVersion === 'number' &&
    Number.isInteger(c.documentVersion) &&
    c.documentVersion > 0
      ? { documentVersion: c.documentVersion }
      : {}),
  };
}

function parseConflictSummary(raw: unknown): RetrievalConflictSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  if (s.status !== 'resolved' && s.status !== 'unresolved') return undefined;
  if (s.kind !== 'faq_vs_faq' && s.kind !== 'faq_vs_doc') return undefined;
  if (typeof s.reason !== 'string' || !s.reason.trim()) return undefined;
  if (!Array.isArray(s.candidates)) return undefined;
  const candidates: RetrievalConflictCandidate[] = [];
  for (const item of s.candidates) {
    const parsed = parseConflictCandidate(item);
    if (parsed) candidates.push(parsed);
  }
  const followUpQuestions = Array.isArray(s.followUpQuestions)
    ? s.followUpQuestions.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
    : [];
  return {
    status: s.status,
    kind: s.kind,
    reason: s.reason.trim(),
    ...(typeof s.winnerLabel === 'string' && s.winnerLabel.trim()
      ? { winnerLabel: s.winnerLabel.trim() }
      : {}),
    candidates,
    followUpQuestions,
  };
}

function parsePerKnowledgeBaseFact(raw: unknown): RetrievalPerKnowledgeBaseFact | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fact = raw as Record<string, unknown>;
  if (typeof fact.knowledgeBaseId !== 'string' || !fact.knowledgeBaseId.trim()) return null;
  if (!RETRIEVAL_EXECUTION_STATUSES.has(fact.status as RetrievalExecutionStatus)) return null;
  if (!Array.isArray(fact.degradationReasons)) return null;
  if (typeof fact.relaxedInferredFilter !== 'boolean') return null;
  if (!isNonNegativeInt(fact.denseCandidateCount)) return null;
  if (!isNonNegativeInt(fact.lexicalCandidateCount)) return null;
  if (!isNonNegativeInt(fact.returnedChunkCount)) return null;
  if (typeof fact.durationMs !== 'number' || !Number.isFinite(fact.durationMs) || fact.durationMs < 0) {
    return null;
  }
  const eligibleFaqs: RetrievalFaqSummary[] = [];
  if (Array.isArray(fact.eligibleFaqs)) {
    for (const item of fact.eligibleFaqs) {
      const parsed = parseFaqSummary(item);
      if (parsed) eligibleFaqs.push(parsed);
    }
  }
  const skippedFaqs: SkippedFaqCandidate[] = [];
  if (Array.isArray(fact.skippedFaqs)) {
    for (const item of fact.skippedFaqs) {
      const parsed = parseSkippedFaq(item);
      if (parsed) skippedFaqs.push(parsed);
    }
  }
  const isFilterObject = (v: unknown): v is MetadataFilterLoose =>
    Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  // 显式白名单投影，严禁透传任何 chunk 正文或 snippet 字段
  return {
    knowledgeBaseId: fact.knowledgeBaseId,
    ...(typeof fact.knowledgeBaseName === 'string' && fact.knowledgeBaseName.trim()
      ? { knowledgeBaseName: fact.knowledgeBaseName.trim() }
      : {}),
    status: fact.status as RetrievalExecutionStatus,
    ...(typeof fact.errorReason === 'string' && fact.errorReason.trim()
      ? { errorReason: fact.errorReason.trim() }
      : {}),
    ...(typeof fact.chunkErrorReason === 'string' && fact.chunkErrorReason.trim()
      ? { chunkErrorReason: fact.chunkErrorReason.trim() }
      : {}),
    ...(typeof fact.faqErrorReason === 'string' && fact.faqErrorReason.trim()
      ? { faqErrorReason: fact.faqErrorReason.trim() }
      : {}),
    ...(typeof fact.isReranked === 'boolean' ? { isReranked: fact.isReranked } : {}),
    ...(typeof fact.rankingPath === 'string' && fact.rankingPath.trim()
      ? { rankingPath: fact.rankingPath.trim() }
      : {}),
    degradationReasons: fact.degradationReasons.filter(
      (r): r is string => typeof r === 'string' && r.trim().length > 0
    ),
    ...(isFilterObject(fact.explicitFilterApplied)
      ? { explicitFilterApplied: fact.explicitFilterApplied }
      : {}),
    ...(isFilterObject(fact.inferredFilterApplied)
      ? { inferredFilterApplied: fact.inferredFilterApplied }
      : {}),
    relaxedInferredFilter: fact.relaxedInferredFilter,
    ...(typeof fact.relaxationNotice === 'string' && fact.relaxationNotice.trim()
      ? { relaxationNotice: fact.relaxationNotice.trim() }
      : {}),
    denseCandidateCount: fact.denseCandidateCount,
    lexicalCandidateCount: fact.lexicalCandidateCount,
    returnedChunkCount: fact.returnedChunkCount,
    eligibleFaqs,
    skippedFaqs,
    durationMs: Math.round(fact.durationMs),
  };
}

function parseDocumentTarget(raw: unknown): KnowledgeDocumentTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.knowledgeBaseId !== 'string' || !d.knowledgeBaseId.trim()) return null;
  if (typeof d.documentId !== 'string' || !d.documentId.trim()) return null;
  if (d.documentVersion !== undefined && (!Number.isInteger(d.documentVersion) || (d.documentVersion as number) <= 0)) {
    return null;
  }
  if (d.documentName !== undefined && typeof d.documentName !== 'string') return null;
  return {
    knowledgeBaseId: d.knowledgeBaseId.trim(),
    documentId: d.documentId.trim(),
    ...(typeof d.documentVersion === 'number' ? { documentVersion: d.documentVersion } : {}),
    ...(typeof d.documentName === 'string' && d.documentName.trim()
      ? { documentName: d.documentName.trim() }
      : {}),
  };
}

/**
 * 解析单个 SSE data: 帧的 JSON payload（已 JSON.parse 的结果）为契约事件。
 *
 * 返回值说明：
 * - 合法的契约事件（见文件头部枚举）→ 对应事件对象；
 * - null → 非 JSON 对象、未知事件类型或字段不合法。消费端必须显式忽略并继续等待
 *   终止事件（未知类型不代表流结束；只有 stream_end 才结束流）。
 */
export function parseChatStreamEvent(payload: unknown): ChatStreamEvent | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const ev = payload as Record<string, unknown>;
  switch (ev.type) {
    case 'text-delta':
      // text 一定非空：空增量无意义，视为非法帧放弃
      return typeof ev.text === 'string' && ev.text.length > 0
        ? { type: 'text-delta', text: ev.text }
        : null;
    case 'reasoning-delta':
      // 与 text-delta 同款严格度：空推理增量无意义，视为非法帧放弃
      return typeof ev.text === 'string' && ev.text.length > 0
        ? { type: 'reasoning-delta', text: ev.text }
        : null;
    case 'agent_note':
      // 过程旁白文本必须非空：空旁白无意义，视为非法帧放弃
      return typeof ev.text === 'string' && ev.text.length > 0
        ? { type: 'agent_note', text: ev.text }
        : null;
    case 'tool_call': {
      // id / name 是配对与展示的必要字段，必须非空；argsSummary 允许空串（无参数工具）
      const call = ev.call as Record<string, unknown> | null | undefined;
      if (typeof call !== 'object' || call === null) return null;
      const { id, name, displayName, argsSummary, serverName } = call as Record<string, unknown>;
      if (typeof id !== 'string' || !id) return null;
      if (typeof name !== 'string' || !name) return null;
      if (displayName !== undefined && (typeof displayName !== 'string' || !displayName)) return null;
      if (typeof argsSummary !== 'string') return null;
      if (serverName !== undefined && (typeof serverName !== 'string' || !serverName)) return null;
      return {
        type: 'tool_call',
        call: {
          id,
          name,
          ...(typeof displayName === 'string' ? { displayName } : {}),
          argsSummary,
          ...(typeof serverName === 'string' ? { serverName } : {}),
        },
      };
    }
    case 'tool_result': {
      // callId / name 非空；status 必须落在枚举内；summary 允许空串
      if (typeof ev.callId !== 'string' || !ev.callId) return null;
      if (typeof ev.name !== 'string' || !ev.name) return null;
      if (ev.displayName !== undefined && (typeof ev.displayName !== 'string' || !ev.displayName)) {
        return null;
      }
      if (ev.status !== 'success' && ev.status !== 'failed') return null;
      if (typeof ev.summary !== 'string') return null;
      if (ev.serverName !== undefined && (typeof ev.serverName !== 'string' || !ev.serverName)) {
        return null;
      }
      // durationMs 为可选：若传必须为非负整数，否则视为非法帧废弃
      if (
        ev.durationMs !== undefined &&
        (typeof ev.durationMs !== 'number' ||
          !Number.isInteger(ev.durationMs) ||
          ev.durationMs < 0)
      ) {
        return null;
      }
      // attachment 为可选：给了就必须合法，非法则整个事件作废（不静默降级成无附件）
      let attachment: ChatStreamToolAttachment | undefined;
      if (ev.attachment !== undefined) {
        const att = ev.attachment as Record<string, unknown> | null;
        if (typeof att !== 'object' || att === null) return null;
        if (att.kind !== 'image') return null;
        if (typeof att.url !== 'string' || !att.url) return null;
        attachment = { kind: 'image', url: att.url };
      }
      let citations: Record<string | number, any> | undefined;
      if (ev.citations !== undefined && typeof ev.citations === 'object' && ev.citations !== null) {
        citations = ev.citations as Record<string | number, any>;
      }
      return {
        type: 'tool_result',
        callId: ev.callId,
        name: ev.name,
        ...(typeof ev.displayName === 'string' ? { displayName: ev.displayName } : {}),
        status: ev.status,
        summary: ev.summary,
        ...(typeof ev.serverName === 'string' ? { serverName: ev.serverName } : {}),
        ...(attachment ? { attachment } : {}),
        ...(typeof ev.durationMs === 'number' ? { durationMs: ev.durationMs } : {}),
        ...(citations ? { citations } : {}),
      };
    }
    case 'tool_approval_request': {
      // 所有字段都是执行审批所必需：任一缺失或类型不对即整帧作废，不降级成残缺卡片
      const approval = ev.approval as Record<string, unknown> | null | undefined;
      if (typeof approval !== 'object' || approval === null) return null;
      const { callId, toolName, toolDisplayName, serverName, host, params, token, expiresAt } =
        approval;
      if (typeof callId !== 'string' || !callId) return null;
      if (typeof toolName !== 'string' || !toolName) return null;
      if (
        toolDisplayName !== undefined &&
        (typeof toolDisplayName !== 'string' || !toolDisplayName)
      ) {
        return null;
      }
      if (serverName !== undefined && (typeof serverName !== 'string' || !serverName)) return null;
      if (typeof host !== 'string' || !host) return null;
      if (typeof params !== 'object' || params === null || Array.isArray(params)) return null;
      if (typeof token !== 'string' || !token) return null;
      if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        return null;
      }
      return {
        type: 'tool_approval_request',
        approval: {
          callId,
          toolName,
          ...(typeof toolDisplayName === 'string' ? { toolDisplayName } : {}),
          ...(serverName ? { serverName } : {}),
          host,
          params: params as Record<string, unknown>,
          token,
          expiresAt,
        },
      };
    }
    case 'artifact_start': {
      const art = ev.artifact as Record<string, unknown> | null | undefined;
      if (typeof art !== 'object' || art === null) return null;
      const { id, type, title, language, section } = art;
      if (typeof id !== 'string' || !id) return null;
      if (type !== 'markdown' && type !== 'table' && type !== 'code' && type !== 'image') return null;
      if (typeof title !== 'string' || !title) return null;
      if (language !== undefined && (typeof language !== 'string' || !language)) return null;
      // section 为可选：给了就必须是非空字符串，非法则整帧作废（缺省的旧帧照常解析）
      if (section !== undefined && (typeof section !== 'string' || !section)) return null;
      return {
        type: 'artifact_start',
        artifact: {
          id,
          type,
          title,
          ...(language ? { language } : {}),
          ...(section ? { section } : {}),
        },
      };
    }
    case 'artifact_delta': {
      if (typeof ev.id !== 'string' || !ev.id) return null;
      if (typeof ev.delta !== 'string' || ev.delta.length === 0) return null;
      return {
        type: 'artifact_delta',
        id: ev.id,
        delta: ev.delta,
      };
    }
    case 'artifact_end': {
      if (typeof ev.id !== 'string' || !ev.id) return null;
      if (ev.status !== 'complete' && ev.status !== 'error') return null;
      return {
        type: 'artifact_end',
        id: ev.id,
        status: ev.status,
      };
    }
    case 'plan_created': {
      const parsed = agentPlanSchema.safeParse(ev.plan);
      if (!parsed.success) return null;
      return {
        type: 'plan_created',
        plan: parsed.data,
      };
    }
    case 'plan_step_update': {
      if (typeof ev.stepId !== 'string' || !ev.stepId) return null;
      const parsedStatus = planStepStatusSchema.safeParse(ev.status);
      if (!parsedStatus.success) return null;
      if (ev.summary !== undefined && typeof ev.summary !== 'string') return null;
      return {
        type: 'plan_step_update',
        stepId: ev.stepId,
        status: parsedStatus.data,
        ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
      };
    }
    case 'run_attached': {
      if (typeof ev.runId !== 'string' || ev.runId.length === 0) return null;
      if (typeof ev.resumed !== 'boolean') return null;
      return { type: 'run_attached', runId: ev.runId, resumed: ev.resumed };
    }
    case 'stream_end': {
      const outcome = ev.outcome;
      if (
        outcome !== 'success' &&
        outcome !== 'partial' &&
        outcome !== 'failed' &&
        outcome !== 'stopped'
      ) {
        return null;
      }
      const terminal: ChatStreamTerminalEvent = { type: 'stream_end', outcome };
      if (typeof ev.error === 'string' && ev.error.length > 0) {
        terminal.error = ev.error;
      }
      if (typeof ev.usage === 'object' && ev.usage !== null) {
        const u = ev.usage as Record<string, unknown>;
        const isValidTokenNumber = (v: unknown): v is number =>
          typeof v === 'number' && Number.isFinite(v) && v >= 0;
        const isValidSubToken = (v: unknown): v is number | null =>
          v === null || isValidTokenNumber(v);
        if (
          isValidTokenNumber(u.totalTokens) &&
          isValidSubToken(u.inputTokens) &&
          isValidSubToken(u.outputTokens) &&
          typeof u.estimated === 'boolean'
        ) {
          terminal.usage = {
            inputTokens: u.inputTokens,
            outputTokens: u.outputTokens,
            totalTokens: u.totalTokens,
            estimated: u.estimated,
          };
        }
      }
      if (ev.sourceProof !== undefined) {
        const proof = parseHistorySourceProof(ev.sourceProof);
        if (proof) {
          terminal.sourceProof = proof;
        }
      }
      if (ev.retrievalUsage !== undefined) {
        const retrievalUsage = parseRetrievalUsage(ev.retrievalUsage);
        if (retrievalUsage) {
          terminal.retrievalUsage = retrievalUsage;
        }
      }
      if (typeof ev.evidenceGap === 'object' && ev.evidenceGap !== null) {
        const gap = ev.evidenceGap as Record<string, unknown>;
        if (typeof gap.partial === 'boolean') {
          if (gap.missingSummary === undefined) {
            terminal.evidenceGap = { partial: gap.partial };
          } else if (typeof gap.missingSummary === 'string') {
            terminal.evidenceGap = {
              partial: gap.partial,
              ...(gap.missingSummary.trim() ? { missingSummary: gap.missingSummary.trim() } : {}),
            };
          }
        }
      }
      return terminal;
    }
    case 'scope_confirmation_required': {
      if (typeof ev.confirmationId !== 'string' || !ev.confirmationId.trim()) return null;
      if (!SCOPE_CONFIRMATION_KINDS.includes(ev.kind as ScopeConfirmationKind)) return null;
      if (typeof ev.title !== 'string' || !ev.title.trim()) return null;
      if (typeof ev.message !== 'string' || !ev.message.trim()) return null;
      if (typeof ev.decisionToken !== 'string' || !ev.decisionToken.trim()) return null;
      if (!Array.isArray(ev.options) || ev.options.length === 0) return null;

      const options: ChatStreamScopeConfirmationOption[] = [];
      for (const rawOpt of ev.options) {
        if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) return null;
        const opt = rawOpt as Record<string, unknown>;
        if (typeof opt.id !== 'string' || !opt.id.trim()) return null;
        if (typeof opt.label !== 'string' || !opt.label.trim()) return null;
        if (!SCOPE_CONFIRMATION_ACTIONS.includes(opt.action as ScopeConfirmationAction)) return null;
        if (opt.updatesSessionScope !== undefined && typeof opt.updatesSessionScope !== 'boolean') {
          return null;
        }
        options.push({
          id: opt.id.trim(),
          label: opt.label.trim(),
          action: opt.action as ScopeConfirmationAction,
          ...(opt.updatesSessionScope !== undefined
            ? { updatesSessionScope: opt.updatesSessionScope }
            : {}),
        });
      }

      let invalidCount: number | undefined;
      if (ev.invalidCount !== undefined) {
        if (
          typeof ev.invalidCount !== 'number' ||
          !Number.isInteger(ev.invalidCount) ||
          ev.invalidCount < 0
        ) {
          return null;
        }
        invalidCount = ev.invalidCount;
      }

      let remainingScope: ConversationKnowledgeScope | undefined;
      if (ev.remainingScope !== undefined) {
        const parsedScope = parseConversationKnowledgeScope(ev.remainingScope);
        if (!parsedScope) return null;
        remainingScope = parsedScope;
      }

      return {
        type: 'scope_confirmation_required',
        confirmationId: ev.confirmationId.trim(),
        kind: ev.kind as ScopeConfirmationKind,
        title: ev.title.trim(),
        message: ev.message.trim(),
        decisionToken: ev.decisionToken.trim(),
        ...(invalidCount !== undefined ? { invalidCount } : {}),
        ...(remainingScope ? { remainingScope } : {}),
        options,
      };
    }
    case 'retrieval_result': {
      if (!RETRIEVAL_SCOPE_MODES.has(ev.scopeMode as ChatStreamRetrievalResultEvent['scopeMode'])) {
        return null;
      }
      if (!Array.isArray(ev.requestedKnowledgeBaseIds)) return null;
      if (!Array.isArray(ev.actualKnowledgeBases)) return null;
      if (!RETRIEVAL_EXECUTION_STATUSES.has(ev.overallStatus as RetrievalExecutionStatus)) {
        return null;
      }
      if (typeof ev.statusLabel !== 'string' || !ev.statusLabel.trim()) return null;
      if (!Array.isArray(ev.perKnowledgeBase)) return null;

      const requestedKnowledgeBaseIds = ev.requestedKnowledgeBaseIds.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0
      );
      const actualKnowledgeBases: RetrievalActualKnowledgeBase[] = [];
      for (const rawKb of ev.actualKnowledgeBases) {
        if (!rawKb || typeof rawKb !== 'object' || Array.isArray(rawKb)) return null;
        const kb = rawKb as Record<string, unknown>;
        if (typeof kb.id !== 'string' || !kb.id.trim()) return null;
        if (kb.name !== undefined && typeof kb.name !== 'string') return null;
        if (
          kb.source !== undefined &&
          !RETRIEVAL_KB_SOURCES.has(kb.source as NonNullable<RetrievalActualKnowledgeBase['source']>)
        ) {
          return null;
        }
        actualKnowledgeBases.push({
          id: kb.id.trim(),
          ...(typeof kb.name === 'string' && kb.name.trim() ? { name: kb.name.trim() } : {}),
          ...(kb.source !== undefined
            ? { source: kb.source as RetrievalActualKnowledgeBase['source'] }
            : {}),
        });
      }

      const perKnowledgeBase: RetrievalPerKnowledgeBaseFact[] = [];
      for (const rawFact of ev.perKnowledgeBase) {
        const parsedFact = parsePerKnowledgeBaseFact(rawFact);
        if (!parsedFact) return null;
        perKnowledgeBase.push(parsedFact);
      }

      const documentTargets: KnowledgeDocumentTarget[] = [];
      if (Array.isArray(ev.documentTargets)) {
        for (const rawDoc of ev.documentTargets) {
          const parsedDoc = parseDocumentTarget(rawDoc);
          if (parsedDoc) documentTargets.push(parsedDoc);
        }
      }

      // 强制通过 sanitizeCitationRecord 剥离任何引用原文副本
      const citations =
        ev.citations && typeof ev.citations === 'object' && !Array.isArray(ev.citations)
          ? sanitizeCitationRecord(ev.citations as Record<string | number, unknown>)
          : undefined;

      const adoptedFaqs: RetrievalFaqSummary[] = [];
      if (Array.isArray(ev.adoptedFaqs)) {
        for (const rawFaq of ev.adoptedFaqs) {
          const parsedFaq = parseFaqSummary(rawFaq);
          if (parsedFaq) adoptedFaqs.push(parsedFaq);
        }
      }

      const skippedFaqs: SkippedFaqCandidate[] = [];
      if (Array.isArray(ev.skippedFaqs)) {
        for (const rawSkipped of ev.skippedFaqs) {
          const parsedSkipped = parseSkippedFaq(rawSkipped);
          if (parsedSkipped) skippedFaqs.push(parsedSkipped);
        }
      }

      const degradationReasons = Array.isArray(ev.degradationReasons)
        ? ev.degradationReasons.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        : undefined;
      const relaxationNotices = Array.isArray(ev.relaxationNotices)
        ? ev.relaxationNotices.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        : undefined;
      const retrievalUsage =
        ev.retrievalUsage !== undefined ? parseRetrievalUsage(ev.retrievalUsage) : undefined;
      const faqVerificationStatus =
        typeof ev.faqVerificationStatus === 'string' &&
        FAQ_VERIFICATION_STATUSES.has(ev.faqVerificationStatus as FaqVerificationStatus)
          ? (ev.faqVerificationStatus as FaqVerificationStatus)
          : undefined;
      const conflictSummary =
        ev.conflictSummary !== undefined ? parseConflictSummary(ev.conflictSummary) : undefined;

      return {
        type: 'retrieval_result',
        ...(typeof ev.turnDiagnosticsId === 'string' && ev.turnDiagnosticsId.trim()
          ? { turnDiagnosticsId: ev.turnDiagnosticsId.trim() }
          : {}),
        ...(typeof ev.recordedAt === 'string' && ev.recordedAt.trim()
          ? { recordedAt: ev.recordedAt.trim() }
          : {}),
        scopeMode: ev.scopeMode as ChatStreamRetrievalResultEvent['scopeMode'],
        requestedKnowledgeBaseIds,
        actualKnowledgeBases,
        ...(documentTargets.length > 0 ? { documentTargets } : {}),
        overallStatus: ev.overallStatus as RetrievalExecutionStatus,
        statusLabel: ev.statusLabel.trim(),
        perKnowledgeBase,
        ...(citations ? { citations } : {}),
        ...(adoptedFaqs.length > 0 ? { adoptedFaqs } : {}),
        ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        ...(typeof ev.hasCompetingFaqs === 'boolean' ? { hasCompetingFaqs: ev.hasCompetingFaqs } : {}),
        ...(faqVerificationStatus ? { faqVerificationStatus } : {}),
        ...(typeof ev.faqVerificationReason === 'string' && ev.faqVerificationReason.trim()
          ? { faqVerificationReason: ev.faqVerificationReason.trim() }
          : {}),
        ...(typeof ev.faqFailureReason === 'string' && ev.faqFailureReason.trim()
          ? { faqFailureReason: ev.faqFailureReason.trim() }
          : {}),
        ...(conflictSummary ? { conflictSummary } : {}),
        ...(typeof ev.genericAdviceOnly === 'boolean'
          ? { genericAdviceOnly: ev.genericAdviceOnly }
          : {}),
        ...(degradationReasons && degradationReasons.length > 0 ? { degradationReasons } : {}),
        ...(relaxationNotices && relaxationNotices.length > 0 ? { relaxationNotices } : {}),
        ...(typeof ev.cannotComplyNotice === 'string' && ev.cannotComplyNotice.trim()
          ? { cannotComplyNotice: ev.cannotComplyNotice.trim() }
          : {}),
        ...(retrievalUsage ? { retrievalUsage } : {}),
      };
    }
    case 'scope_status': {
      if (typeof ev.label !== 'string' || !ev.label.trim()) return null;
      if (ev.skipped !== undefined && typeof ev.skipped !== 'boolean') return null;
      let updatedSessionScope: ConversationKnowledgeScope | undefined;
      if (ev.updatedSessionScope !== undefined) {
        const parsedScope = parseConversationKnowledgeScope(ev.updatedSessionScope);
        if (!parsedScope) return null;
        updatedSessionScope = parsedScope;
      }
      return {
        type: 'scope_status',
        ...(ev.skipped !== undefined ? { skipped: ev.skipped } : {}),
        label: ev.label.trim(),
        ...(updatedSessionScope ? { updatedSessionScope } : {}),
      };
    }
    case 'warning':
      return typeof ev.warning === 'string' ? { type: 'warning', warning: ev.warning } : null;
    default:
      return null;
  }
}

/** 是否为流终止事件（stream_end） */
export function isChatStreamTerminalEvent(
  event: ChatStreamEvent
): event is ChatStreamTerminalEvent {
  return event.type === 'stream_end';
}

/**
 * 编码一个契约事件为 SSE 帧字符串（`data: <JSON>\n\n`）。
 * 与 parseChatStreamEvent 同源：编码产物必然能被解析回同一类型。
 */
export function encodeChatStreamEvent(event: ChatStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
