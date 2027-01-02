'use client';

import { create } from 'zustand';
import type { Attachment, Message, ProviderName } from '@/types/chat-message';
import { authFetch } from '@/lib/api/client';
import { getConversationPort } from './conversation-port';
import { createChatHistoryItem } from '@/lib/utils/history-helpers';
import { toArchivedMessages } from '@/lib/conversation/message-snapshots';
import {
  abortAgentRun,
  attachAgentRunWithReconnect,
  resumeAgentRun,
  streamChatResponse,
  type StreamChatRequest,
  type StreamChatResponseHandlers,
} from '@/lib/utils/chat-stream';
import { checkAndWarnLowBalance } from '@/lib/billing/balance-warning';
import { useSettingsStore } from '@/stores/settings-store';
import { trackArtifactEvent } from '@/lib/events/artifact-events';
import { trackPlanEvent, calculatePlanCompletionRate, recordAgentRunMetric } from '@/lib/events/plan-events';
import {
  buildArtifactContextRequest,
  type ArtifactContextRequest,
  type DerivationMetadata,
  type ChatStreamEvidenceGap,
  type ChatStreamRetrievalUsage,
  type ChatStreamScopeConfirmationRequiredEvent,
  type ChatStreamScopeStatusEvent,
  type ChatStreamUsage,
  type ConversationKnowledgeScope,
  type HistorySourceProof,
  type ToolCallRecord,
  type TurnRetrievalRetryRecord,
  type AgentNote,
  type Artifact,
  type ArtifactPatchResult,
  type AgentPlan,
  type CitationAnchor,
  toolCallRecordSchema,
  beginArtifactTurn,
  finalizeStreamingArtifacts,
  getArtifactVersions,
  rollbackArtifact,
  finalizePlanExecution,
  updatePlanStepStatus,
} from '@repo/shared';
import {
  applyEditedFeishuParams,
  buildPlanCheckpointMessage,
  extractApprovalPreviewText,
  isFeishuEditableApproval,
  resolveApprovalStatus,
  sanitizeInterruptedApprovals,
  type ApprovalResendRecord,
  type MessageApproval,
} from '@/lib/agent/approval-display';
import { buildChatRequestBody } from '@/lib/chat/request-projection';
import { resolveRetryChannelPlan } from '@/lib/chat/retrieval-retry-mode';
import {
  buildResearchFollowUpPrompt,
  collectEvidenceGapStepTitles,
  hasResearchEvidenceGap,
  resolveResearchFollowUpArtifactTarget,
} from '@/lib/agent/research-follow-up';
import { AGENT_DEFAULT_MODEL, AGENT_DEFAULT_PROVIDER } from '@/lib/constants/chat-models';
import {
  projectReasoningStart,
  projectCalculateReasoningDuration,
  projectStreamFrame,
  projectFinalizeStreamingMessage,
  projectToolCall,
  projectToolResult,
  projectRetrievalResult,
  projectAppendRetrievalRetry,
  projectAgentNote,
  projectArtifactStart,
  projectAssociateArtifact,
  projectArtifactDelta,
  projectArtifactEnd,
  projectFinalizeArtifacts,
  projectPlanCreated,
  projectPlanStepUpdate,
  projectToolApprovalRequest,
  projectExpireApprovals,
  projectRejectApproval,
  sanitizeToolCalls,
  hasRetainableContent,
  syncPlanStepOnToolSuccess,
} from './chat-projectors';

// ==================== 类型定义 ====================

// 会话相关类型从单一事实源转发，保持既有导入路径兼容
export type {
  ProviderName,
  AttachmentStatus,
  Attachment,
  Message,
} from '@/types/chat-message';
// 聊天状态管理接口
export interface ChatState {
  // ========== 状态数据 ==========
  messages: Message[]; // 当前对话的所有消息
  input: string; // 输入框的文本内容
  /** 待填入底部 ChatInput 的草稿指令（修复原 setInput 与输入框组件状态断联问题，ADR-0092） */
  pendingDraft: { id: string; text: string } | null;
  isLoading: boolean; // 是否正在等待AI回复
  error: Error | null; // 错误信息（如果有）
  provider: ProviderName; // 当前使用的AI提供商
  model: string | undefined; // 当前使用的模型名称
  activeConversationId: string | null; // 当前激活的对话ID
  attachment: Attachment | null; // 当前待发送的附件（单文件模式）
  activeCapabilityPackKey: string | null; // 当前激活的场景能力包 key（ADR-0014 / 工单 01）
  toolOverrides: Record<string, boolean>; // 当前会话的工具临时启停覆盖字典（ADR-0014 / 工单 02）
  // P1 Artifacts 工作台状态（ADR-0015）
  artifacts: Artifact[]; // 当前会话的产物集合池
  activeArtifactId: string | null; // 当前工作台聚焦的产物 ID
  isWorkspaceOpen: boolean; // 桌面端工作台是否展开
  viewingVersions: Record<string, number>; // 各产物当前查看的历史版本序号（缺省 = 查看当前版，瞬态不持久化，ADR-0037）
  /** 后台或前台正在流式运行的单聊会话 ID 列表（供侧边栏统一指示器订阅） */
  runningSingleConversationIds: string[];
  /** 是否在本次回复完成后通知飞书（默认 false，不触发自动推送） */
  notifyFeishuOnComplete: boolean;
  /** 会话级知识范围（工单 15 / ADR-0105）：仅界面主动选择或确认替换失效范围后更新 */
  knowledgeScope: ConversationKnowledgeScope | null;
  /** 本轮跳过知识检索标志（发出后自动复位为 false） */
  skipKnowledgeThisTurn: boolean;
  /** 当前待处理的范围/条件确认事件 */
  pendingScopeConfirmation: ChatStreamScopeConfirmationRequiredEvent | null;
  /** 确认请求执行中标记（防止双击重复发起） */
  confirmationInFlight: boolean;
  /** 最近一次范围状态提示文案（如「本轮未检索」） */
  lastScopeStatusLabel: string | null;

  // ========== 基础操作 ==========
  setNotifyFeishuOnComplete: (enabled: boolean) => void;
  setKnowledgeScope: (scope: ConversationKnowledgeScope | null) => void;
  setSkipKnowledgeThisTurn: (skip: boolean) => void;
  clearScopeConfirmation: () => void;
  respondScopeConfirmation: (optionId: string) => Promise<ChatStreamOutcome | 'skipped'>;
  setInput: (value: string) => void; // 设置输入框内容
  /** 请求把指定草稿填入底部 ChatInput（带聚焦与光标置尾，供审批重填、409 冲突恢复使用） */
  requestInputDraft: (text: string) => void;
  /** 消费并清理指定 id 的待填入草稿 */
  clearPendingDraft: (id: string) => void;
  setMessages: (messages: Message[]) => void; // 设置消息列表
  switchProvider: (provider: ProviderName, model?: string) => void; // 切换AI提供商和模型
  setAttachment: (attachment: Attachment | null) => void; // 设置附件
  setCapabilityPackKey: (key: string | null) => void; // 设置当前场景能力包
  setToolOverride: (toolKey: string, enabled: boolean) => void; // 切换单个工具临时启停
  setToolOverrides: (overrides: Record<string, boolean>) => void; // 批量更新工具覆盖字典
  setActiveArtifactId: (id: string | null) => void; // 设置工作台聚焦产物
  setWorkspaceOpen: (open: boolean) => void; // 开关工作台分栏
  closeWorkspace: () => void; // 关闭工作台分栏
  viewArtifactVersion: (artifactId: string, seq: number | null) => void; // 切换查看产物版本（null = 回到当前版，ADR-0037）
  rollbackArtifactToVersion: (artifactId: string, seq: number) => void; // 追加式回滚到某历史版本（ADR-0037）
  markArtifactDeposited: (artifactId: string, info: { knowledgeBaseId: string; knowledgeBaseName?: string; documentId: string; depositedAt: string }) => void; // 标记产物已入库 (ADR-0034)


  // ========== 核心交互功能 ==========
  sendMessage: (
    content?: string,
    derivation?: DerivationMetadata,
    options?: {
      mentionedToolNames?: string[];
      researchFollowUp?: boolean;
      researchFollowUpArtifactContext?: ArtifactContextRequest | null;
      onResearchFollowUpPatchResults?: (results: ArtifactPatchResult[]) => void;
      onResearchFollowUpDraftDiscarded?: () => void;
      /** 接收本轮 sendMessage 新建的 assistant 气泡 id 的容器（供补查结束精确按 id 定位气泡） */
      followUpTargetBox?: { id?: string };
      /** 是否为用户主动请求的通用建议模式（跳过私库检索，不改变会话范围） */
      genericAdviceMode?: boolean;
    }
  ) => Promise<'sent' | 'aborted' | 'failed' | 'skipped'>; // 发送消息（支持流式响应）；derivation 为接力派生元数据（REQ-016）；options 可携带 @ 点名工具名与补查上下文
  /** 对当前会话末条存在证据缺口的深度调研报告发起只读增量补查（ADR-0104） */
  startResearchFollowUp: (sourceMessageId: string) => Promise<'sent' | 'aborted' | 'failed' | 'skipped'>;
  /** 针对指定助手消息的失败范围发起独立分库补查（工单 19：不覆盖原回答、不计生成费） */
  retryMessageRetrieval: (
    messageId: string,
    options?: { retryMode?: 'failed_kbs' | 'chunks_only' }
  ) => Promise<TurnRetrievalRetryRecord | null>;
  /** 用户确认新用量弹窗后，基于指定单列补查记录发起全新补充回答请求（工单 19） */
  supplementAnswerFromRetry: (
    messageId: string,
    retryId: string
  ) => Promise<'sent' | 'aborted' | 'failed' | 'skipped'>;
  /** 用户主动请求不带私有知识库引用的通用建议（工单 18：不改会话范围） */
  requestGenericAdvice: (
    messageId: string
  ) => Promise<'sent' | 'aborted' | 'failed' | 'skipped'>;
  reload: (msgId?: string) => Promise<void>; // 重新生成AI回复
  stop: () => void; // 停止当前的AI生成
  /** 按会话 ID 精准中止指定单聊会话的在途流（删除会话时避免误杀其他并发会话） */
  abortConversationStream: (id: string) => void;
  /** 跨模式切换挂起：Agent 轻量退订保留后台运行，单聊留在后台流池继续输出 */
  suspendForSwitch: () => void;
  interruptAndResumeWithPlan: (messageId: string, modifiedPlan: AgentPlan) => Promise<void>; // 用户干预计划并中止续跑 (AGENT-PLAN-DAG / ADR-0038)
  confirmApproval: (
    messageId: string,
    options?: { editedText?: string }
  ) => Promise<ChatStreamOutcome | 'skipped'>; // 确认写操作审批：发起恢复请求，单步直出回执在原卡就地闭环 (ADR-0041 / ADR-0092)
  /** 飞书推送已送达或失败后的直发补发（0 模型调用，经 /api/chat/feishu-resend，ADR-0092） */
  resendFeishuApproval: (
    messageId: string,
    editedText: string
  ) => Promise<{ ok: boolean; summary: string }>;
  rejectApproval: (messageId: string) => void; // 拒绝写操作审批：纯前端终止，不发请求 (AGENT-HITL-ACTION / ADR-0041)
  attachAgentRun: (runId: string, assistantId: string) => Promise<void>; // 断点挂载并重建助手消息 (ADR-0061)
  resumePendingRuns: () => void; // 网络恢复/回到前台时重试待挂载运行 (ADR-0061)

  // ========== 生命周期管理 ==========
  loadConversation: (
    id: string,
    messages: Message[],
    provider: string,
    model: string,
    capabilityPack?: string | null,
    toolOverrides?: Record<string, boolean>,
    artifacts?: Artifact[],
    knowledgeScope?: ConversationKnowledgeScope
  ) => void; // 加载历史对话
  reset: () => void; // 重置聊天状态
}

// ==================== 统一会话编排 ====================

/** runChatStreamSession 依赖注入：把消息/错误/会话 id 的读写交给调用方（store），编排本身不含 store 引用，可单点测试 */
export interface ChatStreamSessionDeps {
  /** 获取当前消息列表快照（只读，供流中节流落盘合成最新数据，不经 setState） */
  getMessages: () => Message[];
  /** 用 updater 改消息列表，返回新列表（供完成/失败后同步到会话列表） */
  updateMessages: (updater: (messages: Message[]) => Message[]) => Message[];
  setError: (error: Error | null) => void;
  /** 恢复输入草稿（409 并发保护用） */
  setInput?: (input: string) => void;
  /** 同会话已有运行：移除本轮占位并挂载现有任务（409 并发保护用） */
  onRunInProgress?: (runId: string, assistantId: string) => void;
  /** 传输中断但运行可能仍在后台：交由挂载重连状态机继续（ADR-0061 / 工单 04） */
  onRunDetached?: (runId: string, assistantId: string) => void;
  activeConversationId: () => string | null;
  /** 获取当前会话产物池快照（可选） */
  getArtifacts?: () => Artifact[];
  /** 更新产物池（可选） */
  updateArtifacts?: (updater: (artifacts: Artifact[]) => Artifact[]) => void;
  /** 设置当前聚焦产物（可选） */
  setActiveArtifactId?: (id: string | null) => void;
  /** 设置工作台展开状态（可选） */
  setWorkspaceOpen?: (open: boolean) => void;
}

export type ChatStreamOutcome = 'sent' | 'aborted' | 'failed';

export interface RunChatStreamSessionOptions {
  /** 可注入的内容刷新调度器（默认为 requestAnimationFrame 包装，返回取消函数） */
  scheduleFlush?: (cb: () => void) => () => void;
  /** 本轮新增章节补丁结果回调（供补查流程汇总未应用项） */
  onPatchResultsSettled?: (results: ArtifactPatchResult[]) => void;
  /** 本轮未闭合补丁草稿被丢弃回调（F2） */
  onPatchDraftDiscarded?: () => void;
  /** 范围/条件确认请求回调（工单 15 / ADR-0105） */
  onScopeConfirmationRequired?: (event: ChatStreamScopeConfirmationRequiredEvent) => void;
  /** 范围状态告知回调（工单 15 / ADR-0105） */
  onScopeStatus?: (event: ChatStreamScopeStatusEvent) => void;
}

/**
 * 默认内容刷新调度器（基于 requestAnimationFrame 包装）
 * 当环境不支持 requestAnimationFrame 时回退到 setTimeout
 */
function defaultScheduleFlush(cb: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const handle = requestAnimationFrame(cb);
    return () => cancelAnimationFrame(handle);
  }
  const timer = setTimeout(cb, 0);
  return () => clearTimeout(timer);
}

/** 单聊内容合帧刷新状态：assistantId -> { text, reasoning, raf }（正文/推理独立累加，同帧提交） */
interface ContentFlushEntry {
  text: string;
  /** 最新累计推理文本；undefined 表示本轮尚未收到推理增量 */
  reasoning?: string;
  raf: (() => void) | null;
}

const contentFlushState = new Map<string, ContentFlushEntry>();

/** 单聊后台并发流状态：conversationId -> 运行期控制器与最新快照 */
interface BackgroundSingleStream {
  conversationId: string;
  controller: AbortController;
  messages: Message[];
  provider: ProviderName;
  model?: string;
  assistantId: string;
  artifacts: Artifact[];
  activeArtifactId: string | null;
  isWorkspaceOpen: boolean;
}

/** 正在运行的单聊会话流池（键为 conversationId，与前台视图解耦） */
const activeSingleStreams = new Map<string, BackgroundSingleStream>();

/** 正在挂载的运行控制器映射：runId -> AbortController（同步清理支持同 tick 切回重挂） */
const activeAttachControllers = new Map<string, AbortController>();
/** 流代际号：切会话、重置或发起新流时递增，隔离旧流的异步回调与清理副作用 */
let streamGeneration = 0;
/** 当前在途提问的原始 turnId：供范围确认续发沿用同一 turnId，避免生成重复 user 消息记录 */
let pendingScopeTurnId: string | null = null;
/** 用户主动停止的 runId：传输错误不得把它误判为可重连 */
const userStoppedRunIds = new Set<string>();

/** 会话至少包含一轮问答时归档到本地历史记录 */
function archiveCompletedConversation(
  conversationId: string | null,
  finalMessages: Message[],
  provider: ProviderName,
  model?: string,
  derivation?: DerivationMetadata
): void {
  if (finalMessages.length < 2 || !conversationId) return;
  const historyItem = {
    id: conversationId,
    ...createChatHistoryItem(
      // 历史归档走唯一转换入口：保留工具记录、计划、审批与工具产出附件，
      // 丢弃用户上传附件原文、过程旁白、推理、用量、引用与产物关联
      toArchivedMessages(finalMessages),
      provider,
      model || 'unknown'
    ),
    ...derivation,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  getConversationPort().appendHistory(historyItem);
}

/** 合帧兜底时暂存的最新流式产出（code-review Standards 轴：复用 ContentFlushEntry 同构类型，消灭匿名类型） */
type LatestStreamContent = Pick<ContentFlushEntry, 'text' | 'reasoning'>;

// ==================== 共享流事件应用编排（StreamEventApplier） ====================
// Q1-A：把实时请求与重连挂载两条来源的事件应用与收尾收敛到一处；
// 传输包装、重连状态机、快进/落盘节奏差异留在各调用方（ADR-0045 / ADR-0061）。
// 领域投影规则仍来自 chat-projectors.ts 的纯函数，本编排器不复制第二套规则。

/** 一次运行的语义终态事实：由调用方按各自生命周期判定后传入共享收尾器 */
export type StreamTerminalFact =
  | { kind: 'done'; usage?: ChatStreamUsage; partial?: boolean; evidenceGap?: ChatStreamEvidenceGap }
  | { kind: 'incomplete'; retainContent?: boolean; evidenceGap?: ChatStreamEvidenceGap }
  | { kind: 'aborted' }
  | { kind: 'stop_requested' }
  | { kind: 'stopped' }
  | { kind: 'failed'; retainContent?: boolean; evidenceGap?: ChatStreamEvidenceGap }
  | { kind: 'unavailable'; evidenceGap?: ChatStreamEvidenceGap }
  | { kind: 'reconnect-failed' }
  | { kind: 'detached' };

export interface StreamEventApplierConfig {
  deps: ChatStreamSessionDeps;
  assistantId: string;
  /** 落盘出口：由调用方注入（实时侧走 ConversationPort，Attach 侧走自己的 persist） */
  persist: (next: Message[]) => void;
  /** 事件来源：影响推理计时、埋点与快进节奏（Q2 白名单 / Q3 阶段化节奏） */
  source: 'live' | 'replay';
  /** 可注入的内容刷新调度器（默认 rAF 包装） */
  scheduleFlush?: (cb: () => void) => () => void;
  /** 是否上报运行/补丁埋点：重放来源应关闭，避免重复上报（Q2 白名单） */
  trackMetrics?: boolean;
  /** 章节补丁埋点回调（实时侧注入，默认不启用） */
  onPatchReport?: (
    event: 'artifact.patch_applied' | 'artifact.patch_failed',
    payload: { type: Artifact['type']; versionSeq: number; contentLength: number }
  ) => void;
  /** 本轮新增的章节补丁逐项结果回调（在 patchReport 被下一轮清除前回调，供补查流程汇总未应用项） */
  onPatchResultsSettled?: (results: ArtifactPatchResult[]) => void;
  /** 章节补丁草稿因截断/异常未闭合被版本引擎丢弃时的回调（F2：draft-discarded 不写 patchReport） */
  onPatchDraftDiscarded?: (artifactId: string) => void;
  /** 收到范围或条件确认请求事件时回调（工单 15 / ADR-0105） */
  onScopeConfirmationRequired?: (event: ChatStreamScopeConfirmationRequiredEvent) => void;
  /** 收到范围状态告知事件时回调（工单 15 / ADR-0105） */
  onScopeStatus?: (event: ChatStreamScopeStatusEvent) => void;
  /** 完成率埋点回调：由调用方注入，重放来源不触发（Q2 白名单） */
  onRunMetric?: (payload: {
    planId: string;
    durationMs: number;
    stepCount: number;
    completionRate: number;
  }) => void;
}

export interface StreamEventApplier {
  /** 统一的 StreamChatResponseHandlers：两个来源共用同一套事件分发 */
  handlers: StreamChatResponseHandlers;
  /** 统一收尾：工具归一 / 计划终态 / 产物收尾 / 用量落盘 */
  finalize: (fact: StreamTerminalFact) => Message[];
  /** 重连重建或收尾前清理待刷新合帧，防止旧文本覆写（Q3-A rAF 跨重试污染） */
  resetFlush: () => LatestStreamContent | undefined;
  /** 只 patch 连接层运行态标记（重连次数/不可用/放弃），由 Attach 生命周期调用 */
  patchConnectionState: (patch: Partial<Message>) => void;
  /** 当前累计正文（供 Attach 全量替换语义兜底） */
  getContent: () => string;
}

/**
 * 创建共享事件应用编排器。
 *
 * 领域投影经 chat-projectors.ts 纯函数；本函数只编排「事件 → 状态增量 → 落盘/收尾」。
 * `ChatStreamSessionDeps` 签名保持不变（ADR-0045 §3），不引入平行 Store。
 */
export function createStreamEventApplier(config: StreamEventApplierConfig): StreamEventApplier {
  const { deps, assistantId, persist, source, trackMetrics = true } = config;
  const scheduleFlush = config.scheduleFlush ?? defaultScheduleFlush;
  const isReplay = source === 'replay';
  // 每个编排器实例以干净的计时/合帧状态起步，避免同 assistantId 的两次运行互相污染（TC01）
  contentFlushState.delete(assistantId);
  reasoningTimingState.delete(assistantId);

  let streamUsage: ChatStreamUsage | undefined;
  let streamRetrievalUsage: ChatStreamRetrievalUsage | undefined;
  let streamTerminalOutcome: 'success' | 'partial' | undefined;
  let streamSourceProof: HistorySourceProof | undefined;
  let streamEvidenceGap: ChatStreamEvidenceGap | undefined;
  let content = '';
  let noteConsumed = 0;
  // 章节补丁埋点已上报游标：artifactId -> 已上报条数（避免重放或多次 end 重复上报）
  const reportedPatchCounts = new Map<string, number>();
  // 同一轮已被丢弃的补丁草稿 id 集合（避免重复 end 帧重复上报）
  const discardedDraftIds = new Set<string>();
  // 快进窗口：重放来源的历史帧一次性灌入，合帧折叠且静默，末尾由 finalize 一次性落盘（Q3-A）。
  // 退出不依赖分隔事件（协议没有）：首个距节流基准 ≥ 1s 的正文帧自然切回常规 1s 节流——
  // 仍在后台运行的 run 在终态到来前也会逐步落盘（spec §3「仍在跑则自然进入常规节流」/ US 8）
  let lastPersistAt = isReplay ? Date.now() : 0;
  /** 是否仍处于重放快进窗口（实时来源恒为 false） */
  let fastForwarding = isReplay;

  /**
   * 快进窗口的纯客户端退出判定：重放来源的正文帧距节流基准 ≥ 1s 时关闭快进。
   * 只关标志、不动基准——退出帧紧接着会被下方 1s 节流分支捕获（同一条件成立）
   * 而立即落盘，并由该分支推进基准，恢复常规节奏。
   */
  const exitFastForwardIfElapsed = (now: number) => {
    if (!fastForwarding || now - lastPersistAt < 1000) return;
    fastForwarding = false;
  };

  /** 低频事件（工具/计划/审批/产物关联）共用：更新 state 后立即落盘 */
  const projectAndPersist = (
    projector: (messages: readonly Message[]) => { messages: Message[]; changed: boolean }
  ) => {
    let changed = false;
    const next = deps.updateMessages((messages) => {
      const res = projector(messages);
      changed = res.changed;
      return res.messages;
    });
    if (changed) persist(next);
    return next;
  };

  const persistNow = (next: Message[]) => {
    if (fastForwarding) return; // 快进静默，不逐帧落盘
    persist(next);
  };

  const updateAssistant = (updater: (m: Message) => Message) => {
    const next = deps.updateMessages((messages) =>
      messages.map((m) => (m.id === assistantId ? updater(m) : m))
    );
    persistNow(next);
    return next;
  };

  /** 收尾残留的流式产物（正常结束缺 end 帧、中止、失败共用） */
  const finalizeArtifacts = (): Artifact[] | undefined => {
    const before = deps.getArtifacts?.();
    if (!before) return undefined;
    const res = projectFinalizeArtifacts(before);
    if (res.changed) deps.updateArtifacts?.(() => res.artifacts);
    return res.artifacts;
  };

  /** 把合帧兜底的最新正文/推理与冻结后的推理时长合并进消息（失败/中止收尾前调用） */
  const mergeLatestAndClear = (reasoningDurationMs?: number) => {
    const latest = flushLatestContentAndClear(assistantId);
    if (latest !== undefined || reasoningDurationMs !== undefined) {
      deps.updateMessages((messages) =>
        messages.map((m) =>
          m.id === assistantId ? mergeLatestStreamContent(m, latest, reasoningDurationMs) : m
        )
      );
    }
    return latest;
  };

  /** 统一收尾：按语义终态事实产出唯一变更，并驱动落盘 */
  const finalize = (fact: StreamTerminalFact): Message[] => {
    const reasoningDurationMs = isReplay ? undefined : freezeReasoningDuration(assistantId);
    const latest = flushLatestContentAndClear(assistantId);
    const artifacts = finalizeArtifacts();
    const finalUsage =
      (fact.kind === 'done' ? fact.usage : undefined) ?? streamUsage;

    // 两个非终态：detached 马上转 Attach，不收敛计划；
    // reconnect-failed 只清转圈态、保留待挂载标记，后续重连由 onRunAttached 全量重建
    // （Q5 收尾矩阵；两者均不置 failed，避免被 message-item.tsx 误显为「生成中断」）。
    if (fact.kind === 'detached') {
      const pending = deps.updateMessages((messages) =>
        messages.map((m) =>
          m.id === assistantId
            ? { ...m, isStreaming: false, failed: false, stopped: false, runPending: true }
            : m
        )
      );
      persist(pending);
      return pending;
    }
    if (fact.kind === 'reconnect-failed') {
      // 只清转圈态，保留待挂载标记并置重连放弃标记（重连入口 UI 的唯一开关，US 15）；
      // 不置 failed，避免被 message-item.tsx 误显为「生成中断」。后续重连由 onRunAttached 全量重建。
      // 计划同步收敛为终态（agent-plan-dag-fix-1 / TC02）：消息层已结束而计划仍停在运行中
      // 构成用户可见矛盾；收敛口径与同分支「运行不可用」一致（本次挂载已放弃、待后续重建）。
      const next = deps.updateMessages((messages) =>
        messages.map((m) =>
          m.id === assistantId
            ? sanitizeToolCalls({
                ...m,
                ...(m.plan ? { plan: finalizePlanExecution(m.plan, 'aborted') } : {}),
                isStreaming: false,
                runPending: true,
                failed: false,
                runReconnectFailed: true,
                reconnectingAttempt: undefined,
              })
            : m
        )
      );
      deps.updateArtifacts?.(() => artifacts ?? deps.getArtifacts?.() ?? []);
      persist(next);
      return next;
    }

    const planStatus =
      fact.kind === 'done' && !fact.partial && streamTerminalOutcome !== 'partial'
        ? ('completed' as const)
        : fact.kind === 'failed'
          ? ('failed' as const)
          : ('aborted' as const);

    // Attach 专有连接层运行态字段（spec §2 白名单：实时路径本就没有，不凭空写入）。
    // 实时侧只清 stopUnconfirmed——它是实时 stop 5s 兜底可能残留的「停止待确认」标记，
    // 服务端终态确认时须清；其余四个字段仅 Attach 收尾需要。
    const connectionCleanup: Partial<Message> = isReplay
      ? {
          runPending: false,
          runUnavailable: false,
          reconnectingAttempt: undefined,
          runReconnectFailed: false,
          stopUnconfirmed: false,
        }
      : { stopUnconfirmed: false };
    const isPartialDone =
      fact.kind === 'done' && (fact.partial === true || streamTerminalOutcome === 'partial'); // qa-mutate-ignore: 当前调用点均未传 fact.partial，仅作未来可选字段守卫
    const statusFlags: Partial<Message> =
      isPartialDone
        ? {
            isStreaming: false,
            deliveryState: 'incomplete',
            ...connectionCleanup,
          }
        : fact.kind === 'done'
          ? {
              isStreaming: false,
              deliveryState: 'complete',
              ...connectionCleanup,
            }
          : fact.kind === 'incomplete'
            ? {
                isStreaming: false,
                failed: true,
                deliveryState: 'incomplete',
                ...connectionCleanup,
              }
            : fact.kind === 'unavailable'
              ? {
                  isStreaming: false,
                  stopped: true,
                  deliveryState: 'incomplete',
                  ...connectionCleanup,
                  runUnavailable: true,
                }
              : fact.kind === 'stopped'
                ? {
                    isStreaming: false,
                    stopped: true,
                    failed: false,
                    deliveryState: 'stopped',
                    ...connectionCleanup,
                    stopUnconfirmed: false,
                  }
                : fact.kind === 'stop_requested' || fact.kind === 'aborted'
                  ? {
                      isStreaming: false,
                      stopped: true,
                      failed: false,
                      deliveryState: 'stop_requested',
                      ...connectionCleanup,
                      stopUnconfirmed: true,
                    }
                  : {
                      isStreaming: false,
                      failed: true,
                      deliveryState: 'incomplete',
                      ...connectionCleanup,
                    };

    let finalMessages: Message[];
    if ((fact.kind === 'failed' || fact.kind === 'incomplete') && fact.retainContent === false) {
      // 实时侧「空删有留」：零产出移除消息；Attach 侧永不走此分支（ADR-0061 §5）
      finalMessages = deps.updateMessages((messages) =>
        messages.filter((m) => m.id !== assistantId)
      );
    } else {
      finalMessages = deps.updateMessages((messages) =>
        messages.map((m) => {
          if (m.id !== assistantId) return m;
          const seeded = {
            ...m,
            ...(latest !== undefined ? { content: latest.text } : {}),
            ...(latest?.reasoning !== undefined ? { reasoningContent: latest.reasoning } : {}),
            ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
          };
          const finalEvidenceGap =
            ('evidenceGap' in fact && fact.evidenceGap ? fact.evidenceGap : undefined) ??
            streamEvidenceGap ??
            (fact.kind === 'unavailable' ? m.evidenceGap : undefined);
          const finalized = projectFinalizeStreamingMessage(seeded, {
            ...(latest !== undefined ? { latestText: latest.text } : {}),
            ...(latest?.reasoning !== undefined ? { latestReasoning: latest.reasoning } : {}),
            ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
            ...(finalUsage ? { usage: finalUsage } : {}),
            ...(streamRetrievalUsage ? { retrievalUsage: streamRetrievalUsage } : {}),
            ...(streamSourceProof ? { sourceProof: streamSourceProof, provenanceStatus: 'verified' as const } : {}),
            ...(finalEvidenceGap ? { evidenceGap: finalEvidenceGap } : {}),
            planStatus,
          });
          return { ...finalized, ...statusFlags };
        })
      );
    }

    const conversationId = deps.activeConversationId();
    if (conversationId) persist(finalMessages);

    // 完成率埋点只在实时真实运行上报一次（Q2 白名单）；
    // 调用方注入回调时只经回调上报（含真实时长），未注入才直报兜底，避免双报
    if (fact.kind === 'done' && trackMetrics && !isReplay) {
      const finished = finalMessages.find((m) => m.id === assistantId);
      if (finished?.plan) {
        const payload = {
          planId: finished.plan.id,
          durationMs: 0,
          stepCount: finished.plan.steps.length,
          completionRate: calculatePlanCompletionRate(finished.plan.steps),
        };
        if (config.onRunMetric) {
          config.onRunMetric(payload);
        } else {
          recordAgentRunMetric(payload);
        }
      }
    }
    contentFlushState.delete(assistantId);
    reasoningTimingState.delete(assistantId);
    return finalMessages;
  };

  const handlers: StreamChatResponseHandlers = {
    onChunk: (text) => {
      content = text;
      if (!isReplay) freezeReasoningDuration(assistantId);
      let entry = contentFlushState.get(assistantId);
      if (!entry) {
        entry = { text, raf: null };
        contentFlushState.set(assistantId, entry);
      }
      entry.text = text;
      scheduleEntryFlush(assistantId, entry, deps, scheduleFlush);
      // 渲染与落盘分离：快进静默，实时 1s 节流（后台停帧时不受影响）
      const now = Date.now();
      exitFastForwardIfElapsed(now);
      if (!fastForwarding && now - lastPersistAt >= 1000) {
        lastPersistAt = now;
        const conversationId = deps.activeConversationId();
        if (conversationId) {
          const persisted = deps
            .getMessages()
            .map((m) => (m.id === assistantId ? { ...m, content: text } : m));
          persist(persisted);
        }
      }
    },
    onReasoning: (reasoning) => {
      if (!isReplay) recordReasoningStart(assistantId);
      let entry = contentFlushState.get(assistantId);
      if (!entry) {
        entry = { text: '', raf: null };
        contentFlushState.set(assistantId, entry);
      }
      entry.reasoning = reasoning;
      scheduleEntryFlush(assistantId, entry, deps, scheduleFlush);
    },
    onToolCall: (call) => {
      projectAndPersist((msgs) => projectToolCall(msgs, assistantId, call));
    },
    onToolResult: (result) => {
      projectAndPersist((msgs) => {
        const withResult = projectToolResult(msgs, assistantId, result);
        // 写操作恢复请求 enablePlanning:false，服务端不会下发 plan_step_update；
        // 由前端依 tool_result 把 running 步骤同步为 completed，供终态锁定判定（ADR-0083）。
        return syncPlanStepOnToolSuccess(withResult.messages, assistantId, result);
      });
    },
    onAgentNote: (accumulated) => {
      const delta = accumulated.slice(noteConsumed);
      noteConsumed = accumulated.length;
      if (!delta) return;
      projectAndPersist((msgs) => projectAgentNote(msgs, assistantId, delta));
    },
    onPlanCreated: (plan) => {
      projectAndPersist((msgs) => projectPlanCreated(msgs, assistantId, plan));
    },
    onPlanStepUpdate: (stepId, status, summary) => {
      projectAndPersist((msgs) => projectPlanStepUpdate(msgs, assistantId, stepId, status, summary));
    },
    onToolApprovalRequest: (approval) => {
      projectAndPersist((msgs) => projectToolApprovalRequest(msgs, assistantId, approval));
    },
    onArtifactStart: (artifact) => {
      deps.updateArtifacts?.((prev) => projectArtifactStart(prev, artifact, Date.now()));
      deps.setActiveArtifactId?.(artifact.id);
      deps.setWorkspaceOpen?.(true);
      projectAndPersist((msgs) => projectAssociateArtifact(msgs, assistantId, artifact.id));
    },
    onArtifactDelta: (id, delta) => {
      deps.updateArtifacts?.((prev) => projectArtifactDelta(prev, id, delta, Date.now()));
    },
    onArtifactEnd: (id, status) => {
      const reportedBefore = reportedPatchCounts.get(id) ?? 0;
      deps.updateArtifacts?.((prev) => projectArtifactEnd(prev, id, status, Date.now()));
      const settled = deps.getArtifacts?.().find((a) => a.id === id);
      const patchReport = settled?.patchReport ?? [];
      if (trackMetrics && !isReplay && patchReport.length > reportedBefore) {
        const versions = getArtifactVersions(settled!);
        const base = {
          type: settled!.type,
          versionSeq: versions[versions.length - 1]?.seq ?? 1,
          contentLength: settled!.content.length,
        };
        for (const result of patchReport.slice(reportedBefore)) {
          config.onPatchReport?.(
            result.status === 'applied' ? 'artifact.patch_applied' : 'artifact.patch_failed',
            base
          );
        }
      }
      if (config.onPatchResultsSettled && patchReport.length !== reportedBefore) {
        config.onPatchResultsSettled(patchReport.slice(reportedBefore));
      }
      // F2：未闭合补丁草稿被丢弃（discardDraft）时，正文虽回滚但版本引擎不写 patchReport，必须单独通知上层如实反馈
      if (status === 'error' || settled?.notice === 'draft-discarded') {
        if (!discardedDraftIds.has(id)) {
          discardedDraftIds.add(id);
          config.onPatchDraftDiscarded?.(id);
        }
      }
      reportedPatchCounts.set(id, patchReport.length);
      persistNow(deps.getMessages());
    },
    onRunAttached: (runId, resumed) => {
      if (isReplay) {
        if (!resumed) return;
        // 重连重放：先清理待刷新合帧，再按 ADR-0061 全量重建消息（Q3-A 防旧文本覆写）；
        // 每次重建把节流基准重置为当前时刻并重开快进窗口（新一轮尝试从历史帧重新灌入）
        flushLatestContentAndClear(assistantId);
        content = '';
        noteConsumed = 0;
        streamUsage = undefined;
        streamRetrievalUsage = undefined;
        streamTerminalOutcome = undefined;
        streamSourceProof = undefined;
        streamEvidenceGap = undefined;
        lastPersistAt = Date.now();
        fastForwarding = true;
        updateAssistant((m) => ({
          ...m,
          content: '',
          reasoningContent: undefined,
          reasoningDurationMs: undefined,
          toolCalls: [],
          agentNotes: [],
          plan: undefined,
          approval: undefined,
          artifactIds: [],
          citations: undefined,
          usage: undefined,
          retrievalResult: undefined,
          retrievalUsage: undefined,
          retrievalRetries: undefined,
          sourceProof: undefined,
          provenanceStatus: undefined,
          evidenceGap: undefined,
          truncationWarning: undefined,
          isStreaming: true,
          stopped: false,
          failed: false,
          runPending: true,
          runUnavailable: false,
        }));
        return;
      }
      // 实时侧：初始请求只在本地快照写入 runId，不重建消息（ADR-0061 / 工单 01）
      if (resumed) return;
      projectAndPersist((msgs) => {
        let changed = false;
        const messages = msgs.map((m) => {
          if (m.id !== assistantId || m.runId === runId) return m;
          changed = true;
          return { ...m, runId };
        });
        return { messages, changed };
      });
    },
    onWarning: (warning) => {
      updateAssistant((m) => ({ ...m, truncationWarning: warning }));
    },
    onScopeConfirmationRequired: (event) => {
      config.onScopeConfirmationRequired?.(event);
    },
    onScopeStatus: (event) => {
      config.onScopeStatus?.(event);
    },
    onRetrievalResult: (event) => {
      if (event.retrievalUsage) {
        streamRetrievalUsage = event.retrievalUsage;
      }
      projectAndPersist((msgs) => projectRetrievalResult(msgs, assistantId, event));
    },
    onDone: (usage, outcome, sourceProof, evidenceGap, retrievalUsage) => {
      streamUsage = usage;
      streamTerminalOutcome = outcome;
      streamSourceProof = sourceProof;
      streamEvidenceGap = evidenceGap;
      if (retrievalUsage !== undefined) {
        streamRetrievalUsage = retrievalUsage;
      }
      fastForwarding = false;
      // 记账 usage、检索用量、来源凭据、缺证限制与终态，统一收尾由调用方在流结束后调用 finalize（避免与 rAF 兜底 flush 竞争）
    },
  };

  return {
    handlers,
    finalize,
    resetFlush: () => {
      const latest = flushLatestContentAndClear(assistantId);
      // 重连尝试重新灌入历史帧：重开快进窗口并重置节流基准（Q3-A）
      lastPersistAt = Date.now();
      fastForwarding = true;
      return latest;
    },
    patchConnectionState: (patch) => {
      const next = deps.updateMessages((messages) =>
        messages.map((m) => (m.id === assistantId ? { ...m, ...patch } : m))
      );
      persistNow(next);
    },
    getContent: () => content,
  };
}

/** 清理并取消某条消息的待刷新合帧，返回最后暂存的最新正文与推理（若有） */
function flushLatestContentAndClear(
  assistantId: string
): LatestStreamContent | undefined {
  const entry = contentFlushState.get(assistantId);
  if (!entry) return undefined;
  if (entry.raf) {
    entry.raf();
    entry.raf = null;
  }
  contentFlushState.delete(assistantId);
  return { text: entry.text, reasoning: entry.reasoning };
}

/**
 * 把合帧兜底的最新正文/推理与冻结后的推理时长合并进消息。
 * code-review Standards 轴：done / catch 两处收尾的同一合并形状提取，消除重复。
 */
function mergeLatestStreamContent(
  m: Message,
  latest: LatestStreamContent | undefined,
  reasoningDurationMs: number | undefined
): Message {
  return {
    ...m,
    ...(latest !== undefined ? { content: latest.text } : {}),
    ...(latest?.reasoning !== undefined ? { reasoningContent: latest.reasoning } : {}),
    ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
  };
}

/**
 * 调度一帧合帧刷新：把暂存的最新正文与推理一次性写入消息（每帧最多一次 setState）。
 * 正文与推理共用同一帧：任一增量到达时若已有待执行帧则只更新暂存，不重复调度。
 */
function scheduleEntryFlush(
  assistantId: string,
  entry: ContentFlushEntry,
  deps: ChatStreamSessionDeps,
  scheduleFlush: (cb: () => void) => () => void
): void {
  if (entry.raf) return;
  let executed = false;
  const cancelFn = scheduleFlush(() => {
    executed = true;
    const current = contentFlushState.get(assistantId);
    if (!current) return;
    current.raf = null;
    // 首 text-delta 冻结后时长随本帧即落消息：「正文中」阶段折叠头定格为「已思考 X 秒」，
    // 不再等 done 才写入（code-review Spec 轴发现的定格滞后问题）
    const frozenDurationMs = reasoningTimingState.get(assistantId)?.durationMs;
    deps.updateMessages((messages) =>
      messages.map((m) =>
        m.id === assistantId
          ? projectStreamFrame(m, {
              content: current.text,
              reasoningContent: current.reasoning,
              reasoningDurationMs: frozenDurationMs,
            })
          : m
      )
    );
  });
  if (!executed && contentFlushState.has(assistantId)) {
    entry.raf = cancelFn;
  }
}

/** 推理计时状态：assistantId -> 首个推理增量时间戳 / 分界点冻结后的时长（store 内部变量，不持久化） */
interface ReasoningTimingEntry {
  startedAt?: number;
  durationMs?: number;
}

const reasoningTimingState = new Map<string, ReasoningTimingEntry>();

/** 首个推理增量到达时记录开始时间戳（使用纯投影器计算，重复调用幂等） */
function recordReasoningStart(assistantId: string): void {
  const current = reasoningTimingState.get(assistantId);
  const next = projectReasoningStart(current);
  reasoningTimingState.set(assistantId, next);
}

/**
 * 分界点冻结推理时长：首个 text-delta / done / error / abort 先到先冻。
 * 未收到过推理增量返回 undefined；已冻结后重复调用返回原值。
 */
function freezeReasoningDuration(assistantId: string): number | undefined {
  const current = reasoningTimingState.get(assistantId);
  const { timing, durationMs } = projectCalculateReasoningDuration(current);
  if (timing) {
    reasoningTimingState.set(assistantId, timing);
  }
  return durationMs;
}

/**
 * 中止收尾（空删有留）：有部分内容（正文/推理/工具记录任一）标记 stopped 保留，空内容移除。
 * 与服务商计费语义同构（空退 failed / 有扣 partial）。
 * match 由调用方给定：编排层按消息 id 匹配，store 层按「正在流式的 assistant 消息」匹配。
 * keepEmptyStopped：用户主动停止（stop()）时置位——零产出也保留消息并标记 stopped，
 * 让「已停止 · 未生成内容」在会话里有迹可循；隐式中止（切会话/切模式）保持空删。
 */
function finalizeAbortedMessages(
  messages: Message[],
  match: (m: Message) => boolean,
  options?: { keepEmptyStopped?: boolean }
): { next: Message[]; changed: boolean } {
  const target = messages.find(match);
  // 未找到或已被收尾（isStreaming 已为 false）时不重复处理
  if (!target || !target.isStreaming) return { next: messages, changed: false };
  const next = hasRetainableContent(target)
    ? messages.map((m) =>
        m.id === target.id
          ? // 不再流式就必须没有 running 工具调用：中止时工具还没回 tool_result，
            // 不清洗的话过程卡片会永远停在「正在调用…」的转圈态（T07 实测发现）
            sanitizeToolCalls({
              ...m,
              ...(m.plan ? { plan: finalizePlanExecution(m.plan, 'aborted') } : {}),
              isStreaming: false,
              stopped: true,
              deliveryState: 'stop_requested',
            })
          : m
      )
    : options?.keepEmptyStopped
      ? messages.map((m) =>
          m.id === target.id
            ? sanitizeToolCalls({
                ...m,
                ...(m.plan ? { plan: finalizePlanExecution(m.plan, 'aborted') } : {}),
                isStreaming: false,
                stopped: true,
                deliveryState: 'stop_requested',
              })
            : m
        )
      : messages.filter((m) => m.id !== target.id);
  return { next, changed: true };
}

/**
 * 剥离过程旁白（二期）：旁白是过程性内容，只服务于本轮 live 展示，
 * 刷新还原时不恢复（spec D-二期-6「不入历史持久化」；流式期间的会话落盘事件
 * 落盘的会话列表快照里可能带着旁白，加载时在此剥离）。
 * 注意只挂在 loadConversation 还原路径：done/abort/failed 的 live 收尾共用
 * sanitizeToolCalls 但**不**剥离——收尾后用户仍应能在过程卡片里回看完整旁白。
 * 无旁白时返回原引用（loadConversation 用引用比较检测变更）。
 */
function stripAgentNotes(m: Message): Message {
  if (!m.agentNotes?.length) return m;
  return { ...m, agentNotes: undefined };
}

/**
 * 单聊会话流统一编排（评审 C6：sendMessage / reload 共用，删除重复模板）。
 *
 * 职责：streamChatResponse（fetch → !ok 抛错 → SSE 消费）+ 完成/失败/中止的语义映射：
 * - chunk/warning → 更新 assistant 消息（rAF 合帧每帧最多一次 setState，后台停帧时 1s 节流落盘仍正常工作）；
 * - 完成 → cancelAnimationFrame 并兜底 flush 最新文本，移除 isStreaming 并同步到会话列表，回调 onDone；
 * - AbortError → cancelAnimationFrame 并兜底 flush 最新文本，返回 aborted，不设错误、按空删有留原则收尾并同步会话（若未被调用方收尾）；
 * - 其他失败 → cancelAnimationFrame 并兜底 flush 最新文本，设错误，按有留空删原则收尾并同步会话（有内容保留并标记 failed，空内容移除）。
 * 调用方只负责：deps 注入、请求体构造、前置校验与历史保存钩子。
 */
/** 从原轮分库事实中提取本次目标库实际应用的过滤条件（首个非空 Map；全空返回 {} 以区分「明确无过滤」） */
function canonicalFilterKey(value: Record<string, unknown> | undefined): string {
  if (!value || Object.keys(value).length === 0) return '';
  return JSON.stringify(
    Object.keys(value)
      .sort()
      .map((k) => [k, value[k]])
  );
}

function pickAppliedFilterMap(
  perKb: Array<{ knowledgeBaseId: string; explicitFilterApplied?: Record<string, unknown>; inferredFilterApplied?: Record<string, unknown> }>,
  field: 'explicitFilterApplied' | 'inferredFilterApplied',
  targetKbIds: string[]
): Record<string, unknown> {
  const targets = new Set(targetKbIds);
  // 同一库可能有多条分库执行事实（如按文档拆任务），先按库合并非空 filter
  const byKb = new Map<string, Record<string, unknown> | undefined>();
  for (const kb of perKb) {
    if (!targets.has(kb.knowledgeBaseId)) continue;
    if (kb[field] && Object.keys(kb[field]!).length) {
      byKb.set(kb.knowledgeBaseId, kb[field]);
    } else if (!byKb.has(kb.knowledgeBaseId)) {
      byKb.set(kb.knowledgeBaseId, undefined);
    }
  }
  if (byKb.size === 0) return {};
  const keys = new Set(Array.from(byKb.values()).map(canonicalFilterKey));
  // 仅当全部目标库生效条件完全一致（含一致为空）时才统一下发；
  // 部分库原轮已放宽推断条件导致不一致时返回 {}，避免把旧 filter 强加给已放宽的库
  if (keys.size !== 1) return {};
  for (const value of byKb.values()) {
    if (value) return value;
  }
  return {};
}

export async function runChatStreamSession(
  deps: ChatStreamSessionDeps,
  assistantId: string,
  request: StreamChatRequest,
  onDone?: (finalMessages: Message[]) => void,
  options?: RunChatStreamSessionOptions
): Promise<ChatStreamOutcome> {
  const scheduleFlush = options?.scheduleFlush ?? defaultScheduleFlush;
  // 落盘统一走会话端口：事件总线已删除，聊天 store 不感知具体会话/历史 store
  const port = getConversationPort();

  const streamStartTime = Date.now();
  // 工具调用/结果/旁白三类低频事件共用的落盘出口：更新 state 后立即同步会话列表
  const persistConversation = (next: Message[]) => {
    const conversationId = deps.activeConversationId();
    if (conversationId) {
      const currentArtifacts = deps.getArtifacts ? deps.getArtifacts() : undefined;
      port.saveMessages(conversationId, next, currentArtifacts);
    }
  };
  // 收尾残留的流式产物（AbortError 分支用）：
  // 有上一版则丢弃草稿保留上一版，全新产物保留半成品并标记未完成。返回当前产物池与是否有变化
  const finalizeArtifacts = (): { artifacts: Artifact[] | undefined; changed: boolean } => {
    const before = deps.getArtifacts?.();
    if (!before) return { artifacts: undefined, changed: false };
    const res = projectFinalizeArtifacts(before);
    if (res.changed) {
      deps.updateArtifacts?.(() => res.artifacts);
    }
    return res;
  };
  // 新一轮开始：清除上一轮的章节补丁合并标记与结果，使本轮补丁产生新版本（ADR-0037）
  deps.updateArtifacts?.((prev) => beginArtifactTurn(prev));

  // S-H2 / P-M1：实时侧同样消费共享编排器，事件分发与收尾只有一份 glue；
  // 409 并发、detached、用户停止、空删有留等生命周期判定仍留在本调用方。
  const applier = createStreamEventApplier({
    deps,
    assistantId,
    persist: persistConversation,
    source: 'live',
    scheduleFlush,
    onPatchReport: (event, payload) => trackArtifactEvent(event, payload),
    onPatchResultsSettled: options?.onPatchResultsSettled,
    onPatchDraftDiscarded: () => options?.onPatchDraftDiscarded?.(),
    onScopeConfirmationRequired: options?.onScopeConfirmationRequired,
    onScopeStatus: options?.onScopeStatus,
    onRunMetric: (metric) => {
      recordAgentRunMetric({
        planId: metric.planId,
        durationMs: Date.now() - streamStartTime,
        stepCount: metric.stepCount,
        completionRate: metric.completionRate,
      });
    },
  });

  try {
    await streamChatResponse(request, applier.handlers);

    // 完成：统一收尾交给共享编排器（flush 兜底 + 工具归一 + plan 终态 + usage + 产物收尾 + 一次性落盘）
    const finalMessages = applier.finalize({ kind: 'done' });
    onDone?.(finalMessages);
    return 'sent';
  } catch (err) {
    // 中止/失败收尾前必须 cancelAnimationFrame 并用最新正文/推理兜底 flush
    // 现有「中止/失败」的「空删有留」判断基于 store 里的 content/reasoningContent 判空，兜底 flush 必须先于它们执行
    const latest = flushLatestContentAndClear(assistantId);
    // 分界点：error / abort 冻结推理时长（先到先冻，已冻结则取原值）
    const reasoningDurationMs = freezeReasoningDuration(assistantId);
    if (latest !== undefined || reasoningDurationMs !== undefined) {
      deps.updateMessages((messages) =>
        messages.map((m) =>
          m.id === assistantId ? mergeLatestStreamContent(m, latest, reasoningDurationMs) : m
        )
      );
    }

    // 用户主动取消不算错误：按空删有留收尾并同步会话（已被调用方同步收尾时幂等跳过）
    if (err instanceof Error && err.name === 'AbortError') {
      let result = { next: [] as Message[], changed: false };
      deps.updateMessages((messages) => {
        result = finalizeAbortedMessages(messages, (m) => m.id === assistantId);
        return result.next;
      });
      const abortedArtifacts = finalizeArtifacts();
      if (result.changed || abortedArtifacts.changed) {
        const conversationId = deps.activeConversationId();
        if (conversationId) {
          port.saveMessages(
            conversationId,
            result.changed ? result.next : deps.getMessages(),
            abortedArtifacts.artifacts
          );
        }
      }
      return 'aborted';
    }

    // 用户主动停止后的服务端终态：按「已停止」统一收尾（工具归一/plan 终态/产物收尾），不显示为生成失败
    const stoppedTarget = deps.getMessages().find((m) => m.id === assistantId);
    const stoppedRunId = stoppedTarget?.runId;
    // ADR-0074：服务端明确的 stream_end(outcome='stopped') 是停止终态，不是失败终态。
    // 只有收到服务端显式 outcome='stopped' 才标记 deliveryState='stopped'；
    // 本地已点停止但未收到服务端确认时标记 deliveryState='stop_requested'。
    const stoppedOutcome = (err as { outcome?: string }).outcome;
    if (stoppedOutcome === 'stopped') {
      if (stoppedRunId) userStoppedRunIds.delete(stoppedRunId);
      applier.finalize({ kind: 'stopped' });
      return 'aborted';
    }
    if (stoppedRunId && userStoppedRunIds.has(stoppedRunId)) {
      userStoppedRunIds.delete(stoppedRunId);
      applier.finalize({ kind: 'stop_requested' });
      return 'aborted';
    }

    // 传输中断但运行可能仍在后台（刷新、锁屏、网络跳变）：保留待挂载标记，交给重连状态机
    const detachedTarget = deps.getMessages().find((m) => m.id === assistantId);
    const detachedRunId = detachedTarget?.runId;
    const detachedStatus = (err as { status?: number }).status;
    const detachedTerminal = (err as { terminal?: boolean }).terminal;
    if (
      detachedRunId &&
      !userStoppedRunIds.has(detachedRunId) &&
      !detachedTerminal &&
      detachedStatus !== 401 &&
      detachedStatus !== 403 &&
      detachedStatus !== 410
    ) {
      // P-M2：detached 终态事实接入共享编排器（保留 runPending，不收敛 plan）
      applier.finalize({ kind: 'detached' });
      deps.onRunDetached?.(detachedRunId, assistantId);
      return 'failed';
    }

    // 同会话已有任务（ADR-0061 / 工单 06）：不报错、不丢草稿，挂载现有运行
    const conflictRunId = (err as { runId?: string }).runId;
    const conflictStatus = (err as { status?: number }).status;
    if (conflictStatus === 409 && typeof conflictRunId === 'string' && conflictRunId) {
      const current = deps.getMessages();
      const assistantIndex = current.findIndex((m) => m.id === assistantId);
      const removedUser =
        assistantIndex > 0 && current[assistantIndex - 1]?.role === 'user'
          ? current[assistantIndex - 1]
          : null;
      const next = current.filter((message, index) => {
        if (message.id === assistantId) return false;
        if (removedUser && index === assistantIndex - 1) return false;
        return true;
      });
      deps.updateMessages(() => next);
      if (removedUser?.content) {
        deps.setInput?.(removedUser.content);
      }
      const conversationId = deps.activeConversationId();
      if (conversationId) {
        port.saveMessages(conversationId, next, deps.getArtifacts?.());
      }
      deps.onRunInProgress?.(conflictRunId, assistantId);
      return 'failed';
    }

    deps.setError(err instanceof Error ? err : new Error('未知错误'));
    // P-M1 / 工单 02：失败或 EOF 截断收尾统一走共享编排器，
    // 有部分内容保留并标记 failed + deliveryState='incomplete'，零产出按空删有留移除消息。
    const isIncomplete = (err as { incomplete?: boolean }).incomplete === true;
    const failedTarget = deps.getMessages().find((m) => m.id === assistantId);
    const retainContent = failedTarget ? hasRetainableContent(failedTarget) : false;
    applier.finalize(
      isIncomplete
        ? { kind: 'incomplete', retainContent }
        : { kind: 'failed', retainContent }
    );
    return 'failed';
  } finally {
    // 最终防御：确保清理模块级 Map 条目，防止内存泄漏
    flushLatestContentAndClear(assistantId);
    reasoningTimingState.delete(assistantId);
  }
}

// ==================== Store 实现 ====================

export const useChatStore = create<ChatState>((set, get) => {
  // AbortController 实例：用于取消正在进行的网络请求
  // 不作为响应式状态，避免触发不必要的重新渲染
  let abortController: AbortController | null = null;

  // 产物上下文请求字段（ADR-0037 §4）：无可编辑产物时返回空对象，请求体与改造前一致
  const artifactContextField = (): { artifactContext?: ArtifactContextRequest } => {
    const { artifacts, activeArtifactId, isWorkspaceOpen } = get();
    const artifactContext = buildArtifactContextRequest({ artifacts, activeArtifactId, isWorkspaceOpen });
    return artifactContext ? { artifactContext } : {};
  };

  // 统一会话编排的依赖注入（评审 C6）：按流代际隔离旧请求的异步状态写入
  const sessionDeps = (generation: number): ChatStreamSessionDeps => {
    const isStale = () => generation !== streamGeneration;
    return {
      getMessages: () => get().messages,
      updateMessages: (updater) => {
        if (isStale()) return [];
        const next = updater(get().messages);
        set({ messages: next });
        return next;
      },
      setError: (error) => {
        if (isStale()) return;
        set({ error });
      },
      setInput: (input) => {
        if (isStale()) return;
        get().requestInputDraft(input);
      },
      onRunDetached: (runId, assistantId) => {
        if (isStale()) return;
        void get().attachAgentRun(runId, assistantId);
      },
      onRunInProgress: (runId, assistantId) => {
        if (isStale()) return;
        attachConflictRun(runId, assistantId);
      },
      activeConversationId: () => (isStale() ? null : get().activeConversationId),
      getArtifacts: () => get().artifacts,
      updateArtifacts: (updater) => {
        if (isStale()) return;
        const next = updater(get().artifacts);
        set({ artifacts: next });
      },
      setActiveArtifactId: (id) => {
        if (isStale()) return;
        set({ activeArtifactId: id });
      },
      setWorkspaceOpen: (open) => {
        if (isStale()) return;
        set({ isWorkspaceOpen: open });
      },
    };
  };

  // 刷新同步正在运行的单聊会话列表
  const syncRunningSingleIds = () => {
    set({ runningSingleConversationIds: Array.from(activeSingleStreams.keys()) });
  };

  // 409 冲突复用既有运行或插入待挂载占位的共享收尾（供实时会话与单聊池复用）
  const attachConflictRun = (runId: string, assistantId: string) => {
    const existing = get().messages.find(
      (message) => message.role === 'assistant' && message.runId === runId
    );
    if (existing) {
      void get().attachAgentRun(runId, existing.id);
      return;
    }
    const placeholder: Message = {
      id: assistantId,
      role: 'assistant',
      content: '',
      provider: AGENT_DEFAULT_PROVIDER,
      model: AGENT_DEFAULT_MODEL,
      isStreaming: true,
      runId,
      runPending: true,
    };
    const next = [...get().messages, placeholder];
    set({ messages: next });
    const conversationId = get().activeConversationId;
    if (conversationId) {
      getConversationPort().saveMessages(conversationId, next, get().artifacts);
    }
    void get().attachAgentRun(runId, assistantId);
  };

  // 注册单聊后台并发池条目并返回对应依赖（供 sendMessage 与 reload 复用）
  const startSinglePoolEntry = (
    targetConversationId: string,
    requestController: AbortController,
    newMessages: Message[],
    effectiveProvider: ProviderName,
    effectiveModel: string | undefined,
    assistantId: string
  ): ChatStreamSessionDeps => {
    activeSingleStreams.set(targetConversationId, {
      conversationId: targetConversationId,
      controller: requestController,
      messages: newMessages,
      provider: effectiveProvider,
      model: effectiveModel,
      assistantId,
      artifacts: get().artifacts,
      activeArtifactId: get().activeArtifactId,
      isWorkspaceOpen: get().isWorkspaceOpen,
    });
    syncRunningSingleIds();
    return createSingleSessionDeps(targetConversationId, requestController);
  };

  // 单聊流自然结束时从并发池移除并在仍处前台时复位 isLoading
  const finishSinglePoolEntry = (
    targetConversationId: string,
    requestController: AbortController
  ) => {
    if (activeSingleStreams.get(targetConversationId)?.controller !== requestController) {
      return;
    }
    activeSingleStreams.delete(targetConversationId);
    set((state) => ({
      runningSingleConversationIds: Array.from(activeSingleStreams.keys()),
      ...(state.activeConversationId === targetConversationId ? { isLoading: false } : {}),
    }));
  };

  // 为纳入后台并发池的单聊流构建按会话 ID 隔离的编排依赖
  const createSingleSessionDeps = (
    targetConversationId: string,
    controller: AbortController
  ): ChatStreamSessionDeps => {
    const isActiveEntry = () =>
      activeSingleStreams.get(targetConversationId)?.controller === controller;
    const isForeground = () =>
      isActiveEntry() && get().activeConversationId === targetConversationId;
    const readField = <K extends 'messages' | 'artifacts'>(key: K): ChatState[K] => {
      const entry = activeSingleStreams.get(targetConversationId);
      if (!entry || entry.controller !== controller) return [] as ChatState[K];
      return get().activeConversationId === targetConversationId
        ? get()[key]
        : (entry[key] as ChatState[K]);
    };
    const writeField = <
      K extends 'messages' | 'artifacts' | 'activeArtifactId' | 'isWorkspaceOpen',
    >(
      key: K,
      value: BackgroundSingleStream[K]
    ) => {
      const entry = activeSingleStreams.get(targetConversationId);
      if (!entry || entry.controller !== controller) return false;
      entry[key] = value;
      if (get().activeConversationId === targetConversationId) {
        set({ [key]: value } as Partial<ChatState>);
      }
      return true;
    };
    return {
      getMessages: () => readField('messages'),
      updateMessages: (updater) => {
        if (!isActiveEntry()) return [];
        const next = updater(readField('messages'));
        return writeField('messages', next) ? next : [];
      },
      setError: (error) => {
        if (isForeground()) set({ error });
      },
      setInput: (input) => {
        if (isForeground()) get().requestInputDraft(input);
      },
      onRunDetached: (runId, assistantId) => {
        if (!isActiveEntry()) return;
        activeSingleStreams.delete(targetConversationId);
        syncRunningSingleIds();
        if (get().activeConversationId === targetConversationId) {
          void get().attachAgentRun(runId, assistantId);
        }
      },
      onRunInProgress: (runId, assistantId) => {
        if (!isActiveEntry()) return;
        activeSingleStreams.delete(targetConversationId);
        syncRunningSingleIds();
        if (get().activeConversationId === targetConversationId) {
          attachConflictRun(runId, assistantId);
        }
      },
      activeConversationId: () => (isActiveEntry() ? targetConversationId : null),
      getArtifacts: () => readField('artifacts'),
      updateArtifacts: (updater) => {
        if (!isActiveEntry()) return;
        writeField('artifacts', updater(readField('artifacts')));
      },
      setActiveArtifactId: (id) => {
        writeField('activeArtifactId', id);
      },
      setWorkspaceOpen: (open) => {
        writeField('isWorkspaceOpen', open);
      },
    };
  };

  // 将当前单聊流同步合并进对应会话快照后移交后台继续输出（不中止请求，不提前冻结推理计时）
  const parkActiveSingleStream = (): boolean => {
    const activeId = get().activeConversationId;
    if (!activeId) return false;
    const entry = activeSingleStreams.get(activeId);
    if (!entry) return false;
    const latest = flushLatestContentAndClear(entry.assistantId);
    const reasoningDurationMs = reasoningTimingState.get(entry.assistantId)?.durationMs;
    const { messages, artifacts, activeArtifactId, isWorkspaceOpen } = get();
    const syncedMessages =
      latest !== undefined || reasoningDurationMs !== undefined
        ? messages.map((m) =>
            m.id === entry.assistantId ? mergeLatestStreamContent(m, latest, reasoningDurationMs) : m
          )
        : messages;
    entry.messages = syncedMessages;
    entry.artifacts = artifacts;
    entry.activeArtifactId = activeArtifactId;
    entry.isWorkspaceOpen = isWorkspaceOpen;
    getConversationPort().saveMessages(activeId, syncedMessages, artifacts);
    return true;
  };

  // 精准中止指定会话的单聊后台流并按空删有留规则收尾
  const abortSingleStream = (
    targetConversationId: string,
    options?: { keepEmptyStopped?: boolean; persist?: boolean }
  ): boolean => {
    const entry = activeSingleStreams.get(targetConversationId);
    if (!entry) return false;
    activeSingleStreams.delete(targetConversationId);
    syncRunningSingleIds();

    const foreground = get().activeConversationId === targetConversationId;
    const sourceMessages = foreground ? get().messages : entry.messages;
    const sourceArtifacts = foreground ? get().artifacts : entry.artifacts;

    const latest = flushLatestContentAndClear(entry.assistantId);
    const reasoningDurationMs = freezeReasoningDuration(entry.assistantId);
    reasoningTimingState.delete(entry.assistantId);

    const preparedMessages =
      latest !== undefined || reasoningDurationMs !== undefined
        ? sourceMessages.map((m) =>
            m.id === entry.assistantId ? mergeLatestStreamContent(m, latest, reasoningDurationMs) : m
          )
        : sourceMessages;

    const { next, changed } = finalizeAbortedMessages(
      preparedMessages,
      (m) => m.id === entry.assistantId,
      { keepEmptyStopped: options?.keepEmptyStopped }
    );

    if (foreground) {
      set({
        ...(changed ? { messages: next } : {}),
        isLoading: false,
      });
    }
    if (changed && options?.persist !== false) {
      getConversationPort().saveMessages(targetConversationId, next, sourceArtifacts);
    }

    entry.controller.abort();
    return true;
  };

  // 推进流代际并同步取消当前全部前端 SSE 订阅（实时流与挂载重连流），释放挂载锁
  const cancelActiveSubscriptions = () => {
    streamGeneration += 1;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    for (const controller of activeAttachControllers.values()) {
      controller.abort();
    }
    activeAttachControllers.clear();
  };

  // 离开会话时若存在未主动停止的 Agent 运行：保留消息并置 runPending 退订，切回时自动 resume
  const detachActiveAgentRun = (): boolean => {
    const { messages, activeConversationId, artifacts } = get();
    const target = [...messages]
      .reverse()
      .find(
        (m) =>
          m.role === 'assistant' &&
          Boolean(m.runId) &&
          !userStoppedRunIds.has(m.runId!) &&
          Boolean(m.isStreaming || m.runPending || m.reconnectingAttempt)
      );
    if (!target) return false;

    const latest = flushLatestContentAndClear(target.id);
    const reasoningDurationMs = freezeReasoningDuration(target.id);
    reasoningTimingState.delete(target.id);

    const next = messages.map((m) => {
      if (m.id !== target.id) return m;
      const merged = mergeLatestStreamContent(m, latest, reasoningDurationMs);
      return {
        ...merged,
        isStreaming: false,
        stopped: false,
        failed: false,
        runPending: true,
        reconnectingAttempt: undefined,
        runReconnectFailed: false,
      };
    });

    set({ messages: next, isLoading: false });
    if (activeConversationId) {
      getConversationPort().saveMessages(activeConversationId, next, artifacts);
    }
    cancelActiveSubscriptions();
    return true;
  };

  // 中止前同步收尾当前流式消息：有部分内容标记 stopped 并同步会话列表落盘，空内容删除。
  // keepEmptyStopped 仅用户主动停止（stop()）置位：零产出也保留消息标记 stopped，
  // 让「已停止 · 未生成内容」在会话里有迹可循；其余隐式中止路径（切会话/重载/再发送）维持空删
  const finalizeStreamingMessage = (options?: { keepEmptyStopped?: boolean }) => {
    const { messages, activeConversationId } = get();
    const streamingAssistant = messages.find(
      (m) => m.isStreaming === true && m.role === 'assistant'
    );
    if (streamingAssistant) {
      // 若存在未 flush 的最新正文/推理，先取消调度并同步最新内容
      const latest = flushLatestContentAndClear(streamingAssistant.id);
      if (latest !== undefined) {
        streamingAssistant.content = latest.text;
        if (latest.reasoning !== undefined) {
          streamingAssistant.reasoningContent = latest.reasoning;
        }
      }
      // 分界点：abort 冻结推理时长（先到先冻；未开始推理时不写字段）
      const reasoningDurationMs = freezeReasoningDuration(streamingAssistant.id);
      if (reasoningDurationMs !== undefined) {
        streamingAssistant.reasoningDurationMs = reasoningDurationMs;
      }
      reasoningTimingState.delete(streamingAssistant.id);
    }
    const { next, changed } = finalizeAbortedMessages(
      messages,
      (m) => m.isStreaming === true && m.role === 'assistant',
      { keepEmptyStopped: options?.keepEmptyStopped }
    );
    if (!changed) return;
    set({ messages: next });
    if (activeConversationId) {
      getConversationPort().saveMessages(activeConversationId, next);
    }
  };

  return {
    // ========== 初始状态 ==========
    messages: [], // 空消息列表
    input: '', // 空输入框
    pendingDraft: null, // 无待消费的外部草稿预填
    isLoading: false, // 未加载
    error: null, // 无错误
    provider: 'xunfei', // 默认使用讯飞星火
    model: undefined, // 使用默认模型
    activeConversationId: null, // 无激活对话
    attachment: null, // 无附件
    activeCapabilityPackKey: null, // 当前无激活场景能力包
    toolOverrides: {}, // 当前无工具覆盖字典（ADR-0014 / 工单 02）
    artifacts: [], // 产物集合池（ADR-0015）
    activeArtifactId: null, // 当前工作台聚焦产物 ID
    isWorkspaceOpen: false, // 桌面端工作台是否展开
    viewingVersions: {}, // 无历史版本查看态
    runningSingleConversationIds: [], // 当前流式运行的单聊会话 ID 列表
    notifyFeishuOnComplete: false, // 默认关闭「完成后飞书通知我」
    knowledgeScope: null, // 默认自动知识范围
    skipKnowledgeThisTurn: false, // 默认不跳过本轮知识检索
    pendingScopeConfirmation: null, // 无待处理范围确认
    confirmationInFlight: false, // 无在途确认请求
    lastScopeStatusLabel: null, // 无范围状态提示

    // ========== 基础操作方法 ==========
    setNotifyFeishuOnComplete: (enabled) => set({ notifyFeishuOnComplete: enabled }),

    setKnowledgeScope: (scope) => {
      set({ knowledgeScope: scope, lastScopeStatusLabel: null });
      const convId = get().activeConversationId;
      if (convId) {
        getConversationPort().saveKnowledgeScope?.(convId, scope ?? undefined);
      }
    },

    setSkipKnowledgeThisTurn: (skip) =>
      set({
        skipKnowledgeThisTurn: skip,
        ...(skip ? { lastScopeStatusLabel: '本轮不查知识库（下轮自动恢复）' } : {}),
      }),

    clearScopeConfirmation: () => {
      pendingScopeTurnId = null;
      set({ pendingScopeConfirmation: null, confirmationInFlight: false });
    },

    respondScopeConfirmation: async (optionId) => {
      const state = get();
      const pending = state.pendingScopeConfirmation;
      if (!pending || state.confirmationInFlight) return 'skipped';

      const selectedOption = pending.options.find((opt) => opt.id === optionId);
      if (!selectedOption) return 'skipped';

      // 防重复点击：立即进入在途锁定态
      set({ confirmationInFlight: true });

      if (selectedOption.action === 'cancel') {
        pendingScopeTurnId = null;
        set({
          pendingScopeConfirmation: null,
          confirmationInFlight: false,
          lastScopeStatusLabel: '已取消待授权查询',
        });
        return 'aborted';
      }

      if (selectedOption.action === 'reselect') {
        pendingScopeTurnId = null;
        set({
          pendingScopeConfirmation: null,
          confirmationInFlight: false,
          lastScopeStatusLabel: '请重新选择资料范围',
        });
        return 'skipped';
      }

      const {
        provider,
        model,
        activeConversationId,
        activeCapabilityPackKey,
        toolOverrides,
        knowledgeScope,
        messages,
      } = state;
      const agentMode = useSettingsStore.getState().agentModeEnabled;
      const thinkingMode = useSettingsStore.getState().thinkingModeEnabled;
      const disabledToolKeys = Object.entries(toolOverrides)
        .filter(([, enabled]) => enabled === false)
        .map(([key]) => key);

      const effectiveHistory = messages.filter(
        (m) => !(m.role === 'assistant' && !m.content.trim() && !m.toolCalls?.length)
      );
      if (effectiveHistory.length === 0) {
        set({ pendingScopeConfirmation: null, confirmationInFlight: false });
        return 'skipped';
      }

      const lastUser = [...effectiveHistory].reverse().find((m) => m.role === 'user');
      if (!lastUser) {
        set({ pendingScopeConfirmation: null, confirmationInFlight: false });
        return 'skipped';
      }

      const confirmTurnId = pendingScopeTurnId ? pendingScopeTurnId : lastUser.id;
      pendingScopeTurnId = null;
      const generation = ++streamGeneration;
      const requestController = new AbortController();
      abortController = requestController;
      const effectiveProvider: ProviderName = agentMode ? AGENT_DEFAULT_PROVIDER : provider;
      const effectiveModel = agentMode ? AGENT_DEFAULT_MODEL : model;
      const assistantMessage: Message = {
        id: `assistant-scope-${Date.now()}`,
        role: 'assistant',
        content: '',
        provider: effectiveProvider,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        isStreaming: true,
      };
      const allowUpdateSessionScope =
        pending.kind !== 'cross_scope_once' && selectedOption.updatesSessionScope === true;

      set({
        messages: [...effectiveHistory, assistantMessage],
        pendingScopeConfirmation: null,
        isLoading: true,
        error: null,
      });

      try {
        const outcome = await runChatStreamSession(
          sessionDeps(generation),
          assistantMessage.id,
          {
            body: buildChatRequestBody({
              mode: 'send',
              messages: effectiveHistory,
              provider,
              model,
              thinking: thinkingMode,
              agentMode,
              conversationId: activeConversationId,
              turnId: confirmTurnId,
              capabilityPackKey: activeCapabilityPackKey,
              disabledToolKeys,
              knowledgeScope,
              scopeConfirmation: {
                confirmationId: pending.confirmationId,
                kind: pending.kind,
                action: 'confirm',
                decisionToken: pending.decisionToken,
                selectedOptionId: selectedOption.id,
              },
            }),
            signal: requestController.signal,
          },
          undefined,
          {
            onScopeConfirmationRequired: (ev) => {
              set((prev) => ({
                pendingScopeConfirmation: ev,
                messages: prev.messages.filter(
                  (m) => !(m.id === assistantMessage.id && !m.content.trim())
                ),
              }));
            },
            onScopeStatus: (ev) => {
              set({ lastScopeStatusLabel: ev.label });
              // 仅在非 cross_scope_once 且用户明确确认更新会话范围时才写回并持久化
              if (allowUpdateSessionScope && ev.updatedSessionScope) {
                set({ knowledgeScope: ev.updatedSessionScope });
                if (activeConversationId) {
                  getConversationPort().saveKnowledgeScope?.(
                    activeConversationId,
                    ev.updatedSessionScope
                  );
                }
              }
            },
          }
        );
        return outcome;
      } finally {
        if (generation === streamGeneration) {
          set({ isLoading: false, confirmationInFlight: false });
        } else {
          set({ confirmationInFlight: false });
        }
        if (abortController === requestController) {
          abortController = null;
        }
      }
    },

    // 设置输入框内容
    setInput: (value) => set({ input: value }),

    // 请求向底部 ChatInput 填入草稿（含聚焦与视觉反馈，同步写入 input 以保持状态一致）
    requestInputDraft: (text) =>
      set({
        input: text,
        pendingDraft: {
          id: `store-draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text,
        },
      }),

    // 消费后清理对应的 pendingDraft
    clearPendingDraft: (id) => {
      const current = get().pendingDraft;
      if (current && current.id === id) {
        set({ pendingDraft: null });
      }
    },

    // 设置消息列表
    setMessages: (messages) => set({ messages }),

    // 设置附件
    setAttachment: (attachment) => set({ attachment }),

    // 设置当前激活的场景能力包
    setCapabilityPackKey: (key) => set({ activeCapabilityPackKey: key }),

    // 设置工作台聚焦产物
    setActiveArtifactId: (id) => set({ activeArtifactId: id }),

    // 开关工作台分栏
    setWorkspaceOpen: (open) => set({ isWorkspaceOpen: open }),

    // 关闭工作台分栏
    closeWorkspace: () => set({ isWorkspaceOpen: false }),

    // 切换查看产物版本：选择当前版（末尾版本）等同于回到当前版，不留历史查看态
    viewArtifactVersion: (artifactId, seq) => {
      const { artifacts, viewingVersions } = get();
      const artifact = artifacts.find((a) => a.id === artifactId);
      const versions = artifact ? getArtifactVersions(artifact) : [];
      const isHistorical =
        seq !== null &&
        versions.some((v) => v.seq === seq) &&
        seq !== versions[versions.length - 1]?.seq;
      if (isHistorical) {
        set({ viewingVersions: { ...viewingVersions, [artifactId]: seq } });
      } else if (artifactId in viewingVersions) {
        const { [artifactId]: _removed, ...rest } = viewingVersions;
        set({ viewingVersions: rest });
      }
    },

    // 追加式回滚（ADR-0037）：把所选历史版本复制为新的末尾版本，工作台随即回到新当前版
    rollbackArtifactToVersion: (artifactId, seq) => {
      const { artifacts, viewingVersions, messages, activeConversationId } = get();
      let changed = false;
      const next = artifacts.map((art) => {
        if (art.id !== artifactId) return art;
        const rolled = rollbackArtifact(art, seq, Date.now());
        if (rolled !== art) changed = true;
        return rolled;
      });
      if (!changed) return;
      const { [artifactId]: _removed, ...restViewing } = viewingVersions;
      set({ artifacts: next, viewingVersions: restViewing });
      // 回滚产生新版本，同步落盘会话产物池
      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, messages, next);
      }
    },

    // 标记产物已入库 (ADR-0034)；入库状态绑定当时的当前版本（ADR-0037）
    markArtifactDeposited: (artifactId, info) => {
      const current = get().artifacts;
      const next = current.map((art) => {
        if (art.id === artifactId) {
          const versions = getArtifactVersions(art);
          const currentVersion = versions[versions.length - 1];
          return {
            ...art,
            kbDeposit: {
              deposited: true,
              knowledgeBaseId: info.knowledgeBaseId,
              knowledgeBaseName: info.knowledgeBaseName,
              documentId: info.documentId,
              depositedAt: info.depositedAt,
              ...(currentVersion ? { versionId: currentVersion.id } : {}),
            },
          };
        }
        return art;
      });
      set({ artifacts: next });
    },


    // 切换单个工具的临时启停状态
    setToolOverride: (toolKey, enabled) => {
      const current = get().toolOverrides;
      const next = { ...current, [toolKey]: enabled };
      set({ toolOverrides: next });
      const conversationId = get().activeConversationId;
      if (conversationId) {
        getConversationPort().saveToolOverrides(conversationId, next);
      }
    },

    // 批量设置工具覆盖字典
    setToolOverrides: (overrides) => {
      const next = { ...overrides };
      set({ toolOverrides: next });
      const conversationId = get().activeConversationId;
      if (conversationId) {
        getConversationPort().saveToolOverrides(conversationId, next);
      }
    },

    // 切换AI提供商和模型
    // 切换时会清空附件（因为不同提供商支持的附件类型可能不同）
    // 但保留接力图片（有 sourceId 的附件）以支持图片接力场景
    switchProvider: (provider, model) =>
      set((state) => ({
        provider,
        model,
        // 只清空非接力图片（无 sourceId 的附件）
        attachment: state.attachment?.sourceId ? state.attachment : null,
      })),

    // 加载历史对话
    // 用于从对话列表切换到某个历史对话（支持还原绑定的能力包、工具覆盖、产物池与知识范围，ADR-0014 / ADR-0015 / ADR-0105）
    loadConversation: (
      id,
      messages,
      provider,
      model,
      capabilityPack,
      toolOverrides,
      artifacts,
      knowledgeScope
    ) => {
      // 刷新恢复时保留的待挂载运行（ADR-0061）：必须在清洗流式消息前捕获 runId
      const pendingRun = messages.find(
        (m) => m.role === 'assistant' && m.runId && (m.runPending || m.isStreaming)
      );
      // 离开当前会话：Agent 轻量退订，单聊保留在后台流池，仅无归属普通流按旧策略收尾
      if (!detachActiveAgentRun() && !parkActiveSingleStream()) {
        finalizeStreamingMessage();
      }
      cancelActiveSubscriptions();

      // 若目标会话仍有单聊流在后台运行：直接切回实时流态并跳过中断清洗（只读已冻结推理时长，不提前冻结）
      const runningSingle = activeSingleStreams.get(id);
      if (runningSingle) {
        const latest = flushLatestContentAndClear(runningSingle.assistantId);
        const reasoningDurationMs = reasoningTimingState.get(runningSingle.assistantId)?.durationMs;
        const hydratedMessages =
          latest !== undefined || reasoningDurationMs !== undefined
            ? runningSingle.messages.map((m) =>
                m.id === runningSingle.assistantId
                  ? mergeLatestStreamContent(m, latest, reasoningDurationMs)
                  : m
              )
            : runningSingle.messages;
        runningSingle.messages = hydratedMessages;
        set({
          activeConversationId: id,
          messages: hydratedMessages,
          provider: runningSingle.provider,
          model: runningSingle.model,
          activeCapabilityPackKey: capabilityPack ?? null,
          toolOverrides: toolOverrides ? { ...toolOverrides } : {},
          artifacts: runningSingle.artifacts,
          activeArtifactId: runningSingle.activeArtifactId,
          viewingVersions: {},
          isWorkspaceOpen: runningSingle.isWorkspaceOpen,
          input: '',
          isLoading: true,
          error: null,
        });
        return;
      }

      // 清洗历史消息：处理持久化数据中残留的流式消息（有内容标记 stopped，无内容直接过滤；
      // 但命中的待挂载 pendingRun 即使尚无正文也必须保留，且保持非 stopped 等待 attachAgentRun 重放）
      // 判空口径与「有留空删」一致：正文/推理/工具记录任一非空即算有内容
      // 另：toolCalls 里残留的 running 中间态一并归一为 failed（刷新时未收到 tool_result）；
      // 过程旁白（agentNotes）属过程性内容，还原时剥离不恢复（spec D-二期-6）
      const sanitizedMessages = sanitizeInterruptedApprovals(
        projectExpireApprovals(
          messages
            .filter((m) => !(m.isStreaming && !hasRetainableContent(m) && m.id !== pendingRun?.id))
            .map((m) =>
              stripAgentNotes(
                sanitizeToolCalls(
                  m.isStreaming
                    ? {
                        ...m,
                        ...(m.plan ? { plan: finalizePlanExecution(m.plan, 'aborted') } : {}),
                        isStreaming: false,
                        ...(m.id === pendingRun?.id
                          ? { stopped: false, runPending: true }
                          : { stopped: true }),
                      }
                    : m
                )
              )
            )
        )
      );
      // 清洗有实际变化时回写会话列表，避免持久化层残留脏数据、每次加载重复清洗
      const sanitizedChanged =
        sanitizedMessages.length !== messages.length ||
        sanitizedMessages.some((m, i) => m !== messages[i]);
      // 还原路径收尾残留的流式产物（刷新/崩溃时来不及收到 artifact_end），避免卡在假进度（ADR-0037）
      const finalizedArtifacts = artifacts ? finalizeStreamingArtifacts(artifacts) : undefined;
      const artifactsChanged = finalizedArtifacts !== artifacts;
      if (sanitizedChanged || artifactsChanged) {
        getConversationPort().saveMessages(id, sanitizedMessages, finalizedArtifacts);
      }

      // 过滤掉纯图片的冗余产物（图片已由消息流原生卡片直接承载，不污染工作台）
      const initialArtifacts = (finalizedArtifacts ? [...finalizedArtifacts] : []).filter(
        (a) => a.type !== 'image'
      );
      const latestArtifactId = initialArtifacts.length > 0 ? initialArtifacts[initialArtifacts.length - 1].id : null;

      // 更新状态
      set({
        activeConversationId: id, // 设置当前对话ID
        messages: sanitizedMessages, // 加载清洗后的历史消息
        provider: provider as ProviderName, // 恢复之前使用的提供商
        model, // 恢复之前使用的模型
        activeCapabilityPackKey: capabilityPack ?? null, // 恢复绑定的场景能力包
        toolOverrides: toolOverrides ? { ...toolOverrides } : {}, // 恢复会话级工具覆盖字典
        artifacts: initialArtifacts, // 恢复会话级产物池（ADR-0015）
        activeArtifactId: latestArtifactId, // 聚焦最新产物
        viewingVersions: {}, // 切换会话后不沿用上一会话的历史版本查看态
        isWorkspaceOpen: false, // 加载历史会话保持单栏沉浸阅读，不强行分屏打扰（可由用户点击顶部或卡片按需展开）
        input: '', // 清空输入框
        isLoading: false, // 重置加载状态
        error: null, // 清空错误
        knowledgeScope: knowledgeScope ?? null, // 恢复会话知识范围（工单 15 / ADR-0105）
        skipKnowledgeThisTurn: false,
        pendingScopeConfirmation: null,
        confirmationInFlight: false,
        lastScopeStatusLabel: null,
      });
      pendingScopeTurnId = null;

      if (pendingRun?.runId) {
        void get().attachAgentRun(pendingRun.runId, pendingRun.id);
      }
    },

    // 断点挂载：重建既有助手消息并消费运行事件日志（ADR-0061 / 工单 03）
    // Q1-A：事件应用与收尾统一走 createStreamEventApplier；重连状态机、连接层标记与
    // 410/aborted/重连放弃的生命周期判定留在本调用方。
    attachAgentRun: async (runId, assistantId) => {
      if (activeAttachControllers.has(runId)) return;
      const generation = ++streamGeneration;
      const attachController = new AbortController();
      activeAttachControllers.set(runId, attachController);

      const deps = sessionDeps(generation);
      const port = getConversationPort();
      const persist = (next: Message[]) => {
        const conversationId = deps.activeConversationId();
        if (conversationId) {
          port.saveMessages(conversationId, next, deps.getArtifacts?.());
        }
      };
      const applier = createStreamEventApplier({
        deps,
        assistantId,
        persist,
        source: 'replay',
        trackMetrics: false, // Q2 白名单：重放不重复上报埋点
      });

      let terminal = false;
      set({ isLoading: true, error: null });

      /** 统一收尾：把语义终态事实交给共享编排器一次性落盘（spec §3） */
      const finalize = (fact: StreamTerminalFact) => {
        if (generation !== streamGeneration) return;
        terminal = true;
        const finalMessages = applier.finalize(fact);
        set({ isLoading: false });
        if (fact.kind === 'done') {
          const target = finalMessages.find((m) => m.id === assistantId);
          archiveCompletedConversation(
            deps.activeConversationId(),
            finalMessages,
            target?.provider ?? AGENT_DEFAULT_PROVIDER,
            target?.model ?? AGENT_DEFAULT_MODEL
          );
        }
      };

      try {
        await attachAgentRunWithReconnect(
          runId,
          async (signal) => {
            // 每次重连重放前清理待刷新合帧，防止上一轮残留 rAF 把旧文本覆写回重建消息（Q3-A）
            applier.resetFlush();
            await resumeAgentRun(runId, applier.handlers, { signal });
            // Q3-A：onDone 只记账，流结束后统一 flush + finalize，避免与 rAF 兜底 flush 竞争
            if (!terminal) {
              finalize({ kind: 'done' });
            }
          },
          {
            signal: attachController.signal,
            onReconnectScheduled: (attempt) => {
              if (generation !== streamGeneration) return;
              applier.patchConnectionState({
                isStreaming: true,
                reconnectingAttempt: attempt,
                runReconnectFailed: false,
                runUnavailable: false,
                failed: false,
                stopped: false,
              });
            },
          }
        );

        if (!terminal) {
          finalize({ kind: 'stopped' });
        }
      } catch (error) {
        if (generation !== streamGeneration) return;
        const status = (error as { status?: number }).status;
        const aborted = (error as { aborted?: boolean }).aborted;
        const isTerminal = (error as { terminal?: boolean }).terminal;
        // ADR-0074：重放到的 stream_end(outcome='stopped') 是服务端明确停止终态，
        // 他端挂载也必须显示「已停止」，不能与 failed 混为一种收尾。
        const outcome = (error as { outcome?: string }).outcome;
        const errorEvidenceGap = (error as { evidenceGap?: ChatStreamEvidenceGap }).evidenceGap;
        if (status === 410) {
          // 进程重启、日志过期或旧运行帧不可安全恢复：保留半截内容与已有缺证限制，明确提示不可恢复（ADR-0061 §5 / 工单 12）
          finalize({ kind: 'unavailable', ...(errorEvidenceGap ? { evidenceGap: errorEvidenceGap } : {}) });
        } else if (aborted || outcome === 'stopped') {
          finalize({ kind: 'stopped' });
        } else if (isTerminal) {
          finalize({ kind: 'failed', ...(errorEvidenceGap ? { evidenceGap: errorEvidenceGap } : {}) });
        } else {
          // 自动重连放弃：保留 runPending，等待网络恢复或用户手动重新连接；
          // 只清转圈态，后续重连由 onRunAttached 全量重建（Q5 收尾矩阵）
          finalize({ kind: 'reconnect-failed' });
        }
      } finally {
        if (activeAttachControllers.get(runId) === attachController) {
          activeAttachControllers.delete(runId);
        }
        if (generation === streamGeneration) {
          userStoppedRunIds.delete(runId);
        }
      }
    },

    // 网络恢复或回到前台：重试仍待挂载的运行
    resumePendingRuns: () => {
      for (const message of get().messages) {
        if (
          message.role === 'assistant' &&
          message.runId &&
          (message.runPending || message.runReconnectFailed)
        ) {
          void get().attachAgentRun(message.runId, message.id);
        }
      }
    },

    // 重置聊天状态
    // 用于整体清空本地会话与在途流池
    reset: () => {
      for (const id of Array.from(activeSingleStreams.keys())) {
        abortSingleStream(id, { persist: false });
      }
      finalizeStreamingMessage();
      cancelActiveSubscriptions();

      // 重置所有状态
      set({
        messages: [], // 清空消息
        input: '', // 清空输入框
        pendingDraft: null, // 清空待填草稿
        isLoading: false, // 重置加载状态
        error: null, // 清空错误
        activeConversationId: null, // 清空对话ID
        activeCapabilityPackKey: null, // 清空能力包选择
        toolOverrides: {}, // 清空工具覆盖字典
        artifacts: [], // 清空产物池
        activeArtifactId: null, // 清空活动产物
        viewingVersions: {}, // 清空历史版本查看态
        isWorkspaceOpen: false, // 关闭工作台
        runningSingleConversationIds: [],
        notifyFeishuOnComplete: false,
        knowledgeScope: null,
        skipKnowledgeThisTurn: false,
        pendingScopeConfirmation: null,
        confirmationInFlight: false,
        lastScopeStatusLabel: null,
        // 注意：provider 和 model 保持不变，保留用户的选择
      });
      pendingScopeTurnId = null;
    },

    suspendForSwitch: () => {
      if (detachActiveAgentRun()) return;
      if (parkActiveSingleStream()) {
        cancelActiveSubscriptions();
        set({ isLoading: false });
        return;
      }
      finalizeStreamingMessage();
      cancelActiveSubscriptions();
      set({ isLoading: false });
    },

    abortConversationStream: (id) => {
      abortSingleStream(id);
    },

    // 停止AI生成
    // 用于用户主动中断AI回复
    stop: () => {
      // Agent 运行：先请求服务端停止，等待终态事件；5s 未确认则本地收尾
      const activeRun = [...get().messages]
        .reverse()
        .find(
          (message) =>
            message.role === 'assistant' &&
            message.runId &&
            (message.isStreaming || message.runPending || message.reconnectingAttempt)
        );

      if (activeRun?.runId) {
        const runId = activeRun.runId;
        const messageId = activeRun.id;
        const originGeneration = streamGeneration;
        const originConversationId = get().activeConversationId;
        userStoppedRunIds.add(runId);

        void abortAgentRun(runId).catch((error) => {
          console.warn('[chat] 请求停止失败，将在 5 秒后本地收尾', error);
        });

        setTimeout(() => {
          // 切走会话或代际推进后，只清停止标记，避免污染新会话状态
          if (
            originGeneration !== streamGeneration ||
            get().activeConversationId !== originConversationId
          ) {
            userStoppedRunIds.delete(runId);
            return;
          }
          const message = get().messages.find((item) => item.id === messageId);
          if (
            !message ||
            (!message.isStreaming && !message.runPending && !message.reconnectingAttempt)
          ) {
            return;
          }
          // 服务端未在时限内回传终态：终止本地消费并诚实标记「已请求停止」
          const attachCtrl = activeAttachControllers.get(runId);
          if (attachCtrl) {
            attachCtrl.abort();
            activeAttachControllers.delete(runId);
          }
          if (abortController) {
            abortController.abort();
            abortController = null;
          }
          const next = get().messages.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  isStreaming: false,
                  runPending: false,
                  stopped: true,
                  stopUnconfirmed: true,
                  deliveryState: 'stop_requested' as const,
                  reconnectingAttempt: undefined,
                  runReconnectFailed: false,
                }
              : item
          );
          set({ messages: next, isLoading: false });
          userStoppedRunIds.delete(runId);
          const conversationId = get().activeConversationId;
          if (conversationId) {
            getConversationPort().saveMessages(conversationId, next, get().artifacts);
          }
        }, 5000);
        return;
      }

      // 普通对话停流：优先按当前会话 ID 精确中止（不误杀其他后台单聊）
      const activeId = get().activeConversationId;
      if (activeId && abortSingleStream(activeId, { keepEmptyStopped: true })) {
        return;
      }

      // 无会话归属的前台普通对话维持本地同步停流
      finalizeStreamingMessage({ keepEmptyStopped: true });
      cancelActiveSubscriptions();
      set({ isLoading: false });
    },

    // 发送消息
    sendMessage: async (contentOverrides, derivation, options = {}) => {
      const {
        input,
        provider,
        model,
        isLoading,
        activeConversationId,
        attachment,
        activeCapabilityPackKey,
        toolOverrides,
      } = get();
      const content = contentOverrides || input;
      // agent 模式开关（settings-store）。仅在开启时往请求体带标志；
      // 增量补查强制开启 agent 请求标志，不受用户中途关掉 Agent 开关影响（ADR-0104）
      const isResearchFollowUp = options?.researchFollowUp === true;
      const { researchFollowUpArtifactContext = null } = options;
      const agentMode = isResearchFollowUp || useSettingsStore.getState().agentModeEnabled;
      // 深度思考模式开关（ADR-0016 / 工单 03）
      const thinkingMode = useSettingsStore.getState().thinkingModeEnabled;
      // 会话级临时停用工具差异项（ADR-0014 / 工单 02）：补查模式剥离停用键防搜索被误拦
      const disabledToolKeys = isResearchFollowUp
        ? []
        : Object.entries(toolOverrides)
            .filter(([_, enabled]) => enabled === false)
            .map(([key]) => key);

      // 有附件时允许空文本，否则需要文本内容
      if ((!content.trim() && !attachment) || isLoading) return 'skipped';

      // 附件只能在豆包模型下使用（agent 模式服务端强制走豆包，故此时一并放行）
      if (attachment && provider !== 'doubao' && !agentMode) {
        set({ error: new Error('附件功能仅支持豆包模型') });
        return 'skipped';
      }

      // 附件必须准备就绪
      if (attachment && attachment.status !== 'ready') {
        set({ error: new Error('附件尚未准备就绪') });
        return 'skipped';
      }

      // 1. 若有同会话旧流则先行清理；无后台归属的前台旧流同步收尾，保留其他后台单聊流
      const useSinglePool = !agentMode && Boolean(activeConversationId);
      if (activeConversationId && activeSingleStreams.has(activeConversationId)) {
        abortSingleStream(activeConversationId);
      }
      finalizeStreamingMessage();
      cancelActiveSubscriptions();
      const generation = ++streamGeneration;
      const requestController = new AbortController();
      if (!useSinglePool) {
        abortController = requestController;
      }
      const currentMessages = get().messages;

      // 2. 构造消息对象（按实际运行模式记录产出模型，Agent 模式对齐为 DeepSeek Flash）
      const effectiveProvider: ProviderName = agentMode ? AGENT_DEFAULT_PROVIDER : provider;
      const effectiveModel = agentMode ? AGENT_DEFAULT_MODEL : model;

      const userMessage: Message = {
        id: `user-${Date.now()}`,
        role: 'user',
        content,
        // 包含附件
        attachments: attachment ? [attachment] : undefined,
      };

      const assistantMessage: Message = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: '',
        provider: effectiveProvider,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        isStreaming: true,
      };
      // 补查调用方通过容器接收本轮精确气泡 id，防止结束后按「最后一条」误定位到后续新消息
      if (options.followUpTargetBox) {
        options.followUpTargetBox.id = assistantMessage.id;
      }

      const currentKnowledgeScope = get().knowledgeScope;
      const shouldSkipKnowledgeThisTurn = get().skipKnowledgeThisTurn;

      // 3. 更新 UI 状态（此前待确认的审批卡片因其后已有新消息而失效，ADR-0041）
      // 本轮不查开关在发出后自动复位为 false，确保下一轮自动恢复
      const newMessages = projectExpireApprovals([...currentMessages, userMessage, assistantMessage]);
      set({
        messages: newMessages,
        input: '',
        isLoading: true,
        error: null,
        // 清空附件
        attachment: null,
        skipKnowledgeThisTurn: false,
        pendingScopeConfirmation: null,
      });
      pendingScopeTurnId = null;

      // 同步到对话列表（通过事件总线，避免静态依赖）
      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, newMessages);
      }

      const streamDeps =
        useSinglePool && activeConversationId
          ? startSinglePoolEntry(
              activeConversationId,
              requestController,
              newMessages,
              effectiveProvider,
              effectiveModel,
              assistantMessage.id
            )
          : sessionDeps(generation);

      try {
        // ===== 4-9. 流式消费 + 完成/失败/中止的语义映射（统一编排 runChatStreamSession，评审 C6） =====
        // 前置校验已在上方完成；历史保存/接力派生经 onDone 钩子
        const outcome = await runChatStreamSession(
          streamDeps,
          assistantMessage.id,
          {
            // 请求体经唯一投影出口组装（评审 C4）：历史投影（审批剥离/拒绝转写/附件自愈）
            // 与顶层 agent 门控字段都在 request-projection 内完成
            body: buildChatRequestBody({
              mode: 'send',
              messages: [...currentMessages, userMessage],
              provider, // AI提供商
              model, // 模型名称
              thinking: thinkingMode, // 深度思考模式开关（ADR-0016 / 工单 03）
              agentMode,
              researchFollowUp: isResearchFollowUp,
              conversationId: activeConversationId,
              turnId: userMessage.id,
              capabilityPackKey: isResearchFollowUp ? null : activeCapabilityPackKey,
              disabledToolKeys,
              mentionedToolNames: isResearchFollowUp ? undefined : options?.mentionedToolNames,
              artifactContext: isResearchFollowUp
                ? researchFollowUpArtifactContext
                : agentMode
                  ? artifactContextField().artifactContext
                  : null,
              notifyFeishuOnComplete: isResearchFollowUp
                ? false
                : get().notifyFeishuOnComplete,
              knowledgeScope: currentKnowledgeScope,
              skipKnowledgeRetrieval:
                options?.genericAdviceMode === true ? true : shouldSkipKnowledgeThisTurn,
              genericAdviceMode: options?.genericAdviceMode === true ? true : undefined,
            }),
            signal: requestController.signal, // 支持取消请求
          },
          (finalMessages) => {
            if (useSinglePool && activeConversationId) {
              if (activeSingleStreams.get(activeConversationId)?.controller !== requestController) {
                return;
              }
            } else if (generation !== streamGeneration) {
              return;
            }
            archiveCompletedConversation(
              activeConversationId,
              finalMessages,
              effectiveProvider,
              effectiveModel,
              derivation
            );
          },
          {
            onPatchResultsSettled: isResearchFollowUp
              ? options?.onResearchFollowUpPatchResults
              : undefined,
            onPatchDraftDiscarded: isResearchFollowUp
              ? options?.onResearchFollowUpDraftDiscarded
              : undefined,
            onScopeConfirmationRequired: (ev) => {
              pendingScopeTurnId = userMessage.id;
              set((prev) => ({
                pendingScopeConfirmation: ev,
                messages: prev.messages.filter(
                  (m) => !(m.id === assistantMessage.id && !m.content.trim())
                ),
              }));
            },
            onScopeStatus: (ev) => {
              set({ lastScopeStatusLabel: ev.label });
              if (ev.updatedSessionScope) {
                set({ knowledgeScope: ev.updatedSessionScope });
                if (activeConversationId) {
                  getConversationPort().saveKnowledgeScope?.(
                    activeConversationId,
                    ev.updatedSessionScope
                  );
                }
              }
            },
          }
        );
        const stillValid =
          useSinglePool && activeConversationId
            ? activeSingleStreams.get(activeConversationId)?.controller === requestController
            : generation === streamGeneration;
        if (stillValid && outcome === 'sent') {
          void checkAndWarnLowBalance(activeConversationId);
        }
        return outcome;
      } finally {
        // ===== 10. 清理工作 =====
        if (useSinglePool && activeConversationId) {
          finishSinglePoolEntry(activeConversationId, requestController);
        } else {
          if (generation === streamGeneration) {
            set({ isLoading: false }); // 重置加载状态
          }
          if (abortController === requestController) {
            abortController = null; // 清空 AbortController
          }
        }
      }
    },

    // 增量补查（ADR-0104）：对末条有证据缺口的回答发起只读补查，原位补丁更新或生成新版报告
    startResearchFollowUp: async (sourceMessageId) => {
      const state = get();
      if (state.isLoading) return 'skipped';
      const msgs = state.messages;
      const index = msgs.findIndex((m) => m.id === sourceMessageId);
      if (index === -1) return 'skipped';
      const source = msgs[index];
      const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
      const agentModeEnabled = useSettingsStore.getState().agentModeEnabled;
      const canRun = hasResearchEvidenceGap(source, {
        isAgentMode: agentModeEnabled || state.activeCapabilityPackKey === 'deep-research',
        isLastAssistant: lastAssistant?.id === source.id,
        isStreaming: Boolean(source.isStreaming),
        isLoading: state.isLoading,
      });
      if (!canRun) return 'skipped';

      const target = resolveResearchFollowUpArtifactTarget(source, state.artifacts);
      const gapTitles = source.plan ? collectEvidenceGapStepTitles(source.plan) : [];
      const promptText = buildResearchFollowUpPrompt(gapTitles, target.canPatchInPlace);

      // 在本轮补丁结算瞬间收集结果（避免 patchReport 被下一轮 beginArtifactTurn 清空后丢失误判）
      const collectedPatchResults: ArtifactPatchResult[] = [];
      let discardedDraftCount = 0;
      const targetId = target.targetArtifact?.id;
      const startConversationId = get().activeConversationId;
      const startContent = target.targetArtifact?.content;
      const followUpBox: { id?: string } = {};
      const outcome = await get().sendMessage(promptText, undefined, {
        researchFollowUp: true,
        researchFollowUpArtifactContext: target.context,
        followUpTargetBox: followUpBox,
        onResearchFollowUpPatchResults: (results) => {
          collectedPatchResults.push(...results);
        },
        onResearchFollowUpDraftDiscarded: () => {
          discardedDraftCount += 1;
        },
      });

      // 原位补丁失败、草稿被丢弃或未产生任何变更时，如实提示；严格绑定发起会话与本轮补查气泡 id，绝不跨会话串写
      if (outcome === 'sent' && target.canPatchInPlace && targetId) {
        const current = get();
        if (current.activeConversationId === startConversationId) {
          const targetMsg = current.messages.find((m) => m.id === followUpBox.id);
          if (targetMsg) {
            const failedCount = collectedPatchResults.filter((r) => r.status === 'failed').length;
            const settledTarget = current.artifacts.find((a) => a.id === targetId);
            const contentUnchanged = Boolean(
              settledTarget && startContent !== undefined && settledTarget.content === startContent
            );
            const appliedCount = collectedPatchResults.filter((r) => r.status === 'applied').length;

            let tip: string | null = null;
            if (failedCount > 0 || discardedDraftCount > 0) {
              tip =
                '提示：部分章节更新未能应用（存在未匹配或重复的标题、格式不符，或未完整写入即被截断的改动），请打开右侧工作台查看详情。';
            } else if (appliedCount === 0 && contentUnchanged) {
              tip = '提示：本次未检测到原报告章节发生变更，可打开右侧工作台确认报告版本或重试。';
            }
            if (tip && !targetMsg.content.includes(tip)) {
              const nextMessages = current.messages.map((m) =>
                m.id === targetMsg.id ? { ...m, content: `${m.content.trimEnd()}\n\n${tip}` } : m
              );
              set({ messages: nextMessages });
              if (current.activeConversationId) {
                getConversationPort().saveMessages(current.activeConversationId, nextMessages, current.artifacts);
              }
            }
          }
        }
      }

      return outcome;
    },

    // 分库补查（工单 19）：仅提取失败库与原最小引用定位调用独立补查接口，单列落盘且原回答不变
    retryMessageRetrieval: async (messageId, options) => {
      const state = get();
      const index = state.messages.findIndex((m) => m.id === messageId);
      if (index === -1) return null;
      const target = state.messages[index];
      if (!target || target.role !== 'assistant' || !target.retrievalResult) return null;

      let userQuery = '';
      for (let i = index - 1; i >= 0; i -= 1) {
        if (state.messages[i]?.role === 'user') {
          userQuery = state.messages[i]!.content;
          break;
        }
      }
      if (!userQuery.trim()) return null;

      const plan = resolveRetryChannelPlan(target.retrievalResult, options?.retryMode);
      if (!plan.canRetry) return null;
      const { retryMode, targetKbIds } = plan;

      const priorCitations = Object.values(target.citations ?? {})
        .filter((c) => Boolean(c && (c.knowledgeBaseId || c.documentId)))
        .map((c) => ({
          ...(c.knowledgeBaseId ? { knowledgeBaseId: c.knowledgeBaseId } : {}),
          ...(c.documentId ? { documentId: c.documentId } : {}),
          ...(typeof c.documentVersion === 'number' && c.documentVersion > 0
            ? { documentVersion: c.documentVersion }
            : {}),
        }));

      const targetKbSet = new Set(targetKbIds);
      const documentTargets = (target.retrievalResult.documentTargets ?? []).filter((doc) =>
        targetKbSet.has(doc.knowledgeBaseId)
      );

      const response = await authFetch('/api/chat/retrieval-retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: userQuery,
          failedKnowledgeBaseIds: targetKbIds,
          retryMode,
          // 显式带上原轮实际生效的过滤条件（未生效即空对象 {}），避免服务端从问题文字重新解析已被放宽的条件
          appliedExplicitFilter: pickAppliedFilterMap(target.retrievalResult.perKnowledgeBase, 'explicitFilterApplied', targetKbIds),
          appliedInferredFilter: pickAppliedFilterMap(target.retrievalResult.perKnowledgeBase, 'inferredFilterApplied', targetKbIds),
          ...(documentTargets.length > 0 ? { documentTargets } : {}),
          ...(priorCitations.length > 0 ? { priorCitations } : {}),
        }),
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errData?.error || '分库补查失败，请稍后重试');
      }

      const data = (await response.json()) as { ok?: boolean; retry?: TurnRetrievalRetryRecord };
      if (!data?.retry) {
        throw new Error('补查响应格式异常');
      }

      const currentState = get();
      const projected = projectAppendRetrievalRetry(currentState.messages, messageId, data.retry);
      if (projected.changed) {
        set({ messages: projected.messages });
        if (currentState.activeConversationId) {
          getConversationPort().saveMessages(
            currentState.activeConversationId,
            projected.messages,
            currentState.artifacts
          );
        }
      }
      return data.retry;
    },

    // 用户确认新用量弹窗后，基于单列补查记录发起全新补充回答请求（原回答与原用量不变）
    supplementAnswerFromRetry: async (messageId, retryId) => {
      const state = get();
      if (state.isLoading) return 'skipped';
      const index = state.messages.findIndex((m) => m.id === messageId);
      if (index === -1) return 'skipped';
      const source = state.messages[index];
      const retryRecord = source?.retrievalRetries?.find((r) => r.retryId === retryId);
      if (!retryRecord) return 'skipped';

      let userQuery = '';
      for (let i = index - 1; i >= 0; i -= 1) {
        if (state.messages[i]?.role === 'user') {
          userQuery = state.messages[i]!.content;
          break;
        }
      }

      const docLabels = Object.values(retryRecord.result.citations ?? {})
        .map((c) => `《${c.documentName}》(v${c.documentVersion})`)
        .filter(Boolean);
      const uniqueDocs = Array.from(new Set(docLabels));
      const invalidatedNotice =
        retryRecord.priorEvidenceStatus === 'invalidated'
          ? '注意：原回答部分旧依据已失效或无法复验，请勿沿用已失效旧依据。'
          : '';
      const prompt = [
        `请针对原问题「${userQuery || '上一轮问题'}」，基于本次补查范围（${retryRecord.retriedKnowledgeBaseIds.join('、')}）补充回答。`,
        uniqueDocs.length > 0 ? `新补查命中的资料包括：${uniqueDocs.join('、')}。` : '请结合当前有效资料核实并说明最新结果。',
        invalidatedNotice,
        '请明确区分补充依据与未完成核实的部分。',
      ]
        .filter(Boolean)
        .join('\n');

      return get().sendMessage(prompt);
    },

    // 用户主动点击「补充通用建议」后发起独立通用建议消息（不改会话范围、不引用私库）
    requestGenericAdvice: async (messageId) => {
      const state = get();
      if (state.isLoading) return 'skipped';
      const index = state.messages.findIndex((m) => m.id === messageId);
      let userQuery = '';
      if (index > 0) {
        for (let i = index - 1; i >= 0; i -= 1) {
          if (state.messages[i]?.role === 'user') {
            userQuery = state.messages[i]!.content;
            break;
          }
        }
      }
      const prompt = userQuery.trim()
        ? `请仅基于通用知识，针对以下问题给出一般性建议（不引用私有知识库，并注明为通用建议）：\n${userQuery.trim()}`
        : '请仅基于通用知识给出一般性建议（不引用私有知识库，并注明为通用建议）。';
      return get().sendMessage(prompt, undefined, { genericAdviceMode: true });
    },

    // 重新生成
    reload: async (msgId) => {
      const { messages, isLoading, provider, model, activeConversationId, activeCapabilityPackKey, toolOverrides } = get();
      if (isLoading) return;
      // 重新生成沿用当前的 agent 开关与思考模式状态（与 sendMessage 同一来源）
      const agentMode = useSettingsStore.getState().agentModeEnabled;
      const thinkingMode = useSettingsStore.getState().thinkingModeEnabled;
      // 会话级临时停用工具差异项（ADR-0014 / 工单 02；评审 C4 修复：reload 漏传漂移）
      const disabledToolKeys = Object.entries(toolOverrides)
        .filter(([_, enabled]) => enabled === false)
        .map(([key]) => key);

      // 最后一轮 user 消息定位（无参 = 重新生成最后一次）
      let lastUserIndex = messages.length - 1;
      while (lastUserIndex >= 0 && messages[lastUserIndex].role !== 'user') lastUserIndex--;
      if (lastUserIndex === -1) return;

      let index = lastUserIndex;
      if (msgId) {
        const found = messages.findIndex((m) => m.id === msgId);
        if (found === -1 || messages[found].role !== 'user') return;
        // 线性会话无分支模型：仅允许重新生成最后一轮；
        // 中间轮重生成会静默丢弃后续消息（数据丢失缺陷修复）
        if (found !== lastUserIndex) {
          console.warn('[chat] 仅支持重新生成最后一轮回答，已忽略对历史轮次的请求');
          return;
        }
        index = found;
      }

      const history = messages.slice(0, index);
      const content = messages[index].content;
      // 原轮 assistant 的检索结果快照（决定「本轮不查」「通用建议」是否属于该轮一次性语义）
      const prevAssistantMessage = messages
        .slice(index + 1)
        .find((m) => m.role === 'assistant');
      const prevAssistantTurnScope = prevAssistantMessage?.retrievalResult;
      // 重新生成复用被重新生成那一轮的 user 消息 ID，保证服务端不会重复写 user 行
      const turnId = messages[index].id;

      // 中断同会话旧流（若有）；其余后台单聊流不受影响
      const useSinglePool = !agentMode && Boolean(activeConversationId);
      if (activeConversationId && activeSingleStreams.has(activeConversationId)) {
        abortSingleStream(activeConversationId);
      }
      cancelActiveSubscriptions();
      const generation = ++streamGeneration;
      const requestController = new AbortController();
      if (!useSinglePool) {
        abortController = requestController;
      }

      // 构造新消息（按实际运行模式记录产出模型）
      const effectiveProvider: ProviderName = agentMode ? AGENT_DEFAULT_PROVIDER : provider;
      const effectiveModel = agentMode ? AGENT_DEFAULT_MODEL : model;

      const userMessage: Message = {
        // 重新生成复用原轮 user 消息 ID，保证本地消息、请求 turnId 与确认续发身份一致
        id: turnId,
        role: 'user',
        content,
      };
      const assistantMessage: Message = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: '',
        provider: effectiveProvider,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        isStreaming: true,
      };

      const newMessages = [...history, userMessage, assistantMessage];

      set({
        messages: newMessages,
        isLoading: true,
        error: null,
      });

      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, newMessages);
      }

      const streamDeps =
        useSinglePool && activeConversationId
          ? startSinglePoolEntry(
              activeConversationId,
              requestController,
              newMessages,
              effectiveProvider,
              effectiveModel,
              assistantMessage.id
            )
          : sessionDeps(generation);

      try {
        // 会话流统一编排（评审 C6），与 sendMessage 共用三态归一；
        // reload 不需要历史保存钩子（沿用既有会话记录）
        const outcome = await runChatStreamSession(
          streamDeps,
          assistantMessage.id,
          {
            // 请求体经唯一投影出口组装（评审 C4）；reload 维持不带附件的既有行为，
            // 并修复漏传 capabilityPack / disabledToolKeys 的既有漂移（与 sendMessage 同出口）
            body: buildChatRequestBody({
              mode: 'reload',
              messages: [...history, userMessage],
              provider,
              model,
              thinking: thinkingMode,
              agentMode,
              conversationId: activeConversationId,
              turnId,
              capabilityPackKey: activeCapabilityPackKey,
              disabledToolKeys,
              artifactContext: agentMode ? artifactContextField().artifactContext : null,
              notifyFeishuOnComplete: get().notifyFeishuOnComplete,
              // 当前会话知识范围（与输入区显示一致；对比模式由投影出口自动排除）
              ...(get().knowledgeScope ? { knowledgeScope: get().knowledgeScope } : {}),
              // 沿用原轮一次性选择：原轮「本轮不查」或通用建议则继续不查，单次跨范围授权不续用
              skipKnowledgeRetrieval: prevAssistantTurnScope?.scopeMode === 'skipped',
              genericAdviceMode: prevAssistantTurnScope?.genericAdviceOnly === true ? true : undefined,
            }),
            signal: requestController.signal,
          },
          undefined,
          {
            onScopeConfirmationRequired: (ev) => {
              pendingScopeTurnId = turnId;
              set((prev) => ({
                pendingScopeConfirmation: ev,
                messages: prev.messages.filter((m) => m.id !== assistantMessage.id),
              }));
            },
            onScopeStatus: (ev) => {
              set({ lastScopeStatusLabel: ev.label });
              if (ev.updatedSessionScope) {
                set({ knowledgeScope: ev.updatedSessionScope });
                if (activeConversationId) {
                  getConversationPort().saveKnowledgeScope?.(
                    activeConversationId,
                    ev.updatedSessionScope
                  );
                }
              }
            },
          }
        );
        const stillValid =
          useSinglePool && activeConversationId
            ? activeSingleStreams.get(activeConversationId)?.controller === requestController
            : generation === streamGeneration;
        if (stillValid && outcome === 'sent') {
          void checkAndWarnLowBalance(activeConversationId);
        }
      } finally {
        if (useSinglePool && activeConversationId) {
          finishSinglePoolEntry(activeConversationId, requestController);
        } else {
          if (generation === streamGeneration) {
            set({ isLoading: false });
          }
          if (abortController === requestController) {
            abortController = null;
          }
        }
      }
    },

    // 中止当前任务并按用户干预后的计划继续执行 (AGENT-PLAN-DAG / ADR-0038)
    interruptAndResumeWithPlan: async (messageId: string, modifiedPlan: AgentPlan) => {
      // 1. 如果正在流式生成，先中止旧流
      const { isLoading, stop, activeConversationId } = get();
      if (isLoading) {
        stop();
      }

      // 2. 埋点上报用户干预
      trackPlanEvent('plan.intervened', {
        planId: modifiedPlan.id,
        stepCount: modifiedPlan.steps.length,
        action: 'modify_plan',
      });

      // 3. 更新对应消息的 plan
      const updatedMessages = get().messages.map((m) =>
        m.id === messageId ? { ...m, plan: modifiedPlan } : m
      );
      set({ messages: updatedMessages });
      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, updatedMessages);
      }

      // 4. 计算当前未完成/调整后的步骤，构造轻量提示并发起续跑
      const pendingSteps = modifiedPlan.steps.filter(
        (s) => s.status === 'pending' || s.status === 'running'
      );
      if (pendingSteps.length > 0) {
        const nextStepDesc = pendingSteps.map((s, idx) => `${idx + 1}. ${s.title}`).join('\n');
        const resumePrompt = `请根据已调整的计划继续执行后续步骤：\n${nextStepDesc}`;
        await get().sendMessage(resumePrompt);
      }
    },

    // 拒绝写操作审批（AGENT-HITL-ACTION / ADR-0041）：纯前端终止，不发请求、不调用模型、不耗额度
    rejectApproval: (messageId: string) => {
      const { messages, activeConversationId } = get();
      const target = messages.find((m) => m.id === messageId);
      if (!target?.approval || resolveApprovalStatus(target.approval) !== 'pending') return;

      const next = projectRejectApproval(messages, messageId);
      set({ messages: next });
      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, next);
      }
    },

    // 确认写操作审批（AGENT-HITL-ACTION / ADR-0041 / ADR-0092）：
    // 单步终态写操作（Fast Finish）在原审批卡就地流转并收敛为确定性人话回执，不再新建空正文第二气泡；
    // 仅当服务端因多步计划续跑实际下发正文/推理/后续工具/产物/新审批时，才懒创建后续助手气泡。
    confirmApproval: async (messageId: string, options?: { editedText?: string }) => {
      const { messages, isLoading, provider, model, activeConversationId, activeCapabilityPackKey, toolOverrides } = get();
      if (isLoading) return 'skipped';
      const index = messages.findIndex((m) => m.id === messageId);
      const target = messages[index];
      // 只有仍在有效期内、且为最后一条消息的待确认卡片可以确认（其余已失效）
      if (!target?.approval || resolveApprovalStatus(target.approval) !== 'pending') return 'skipped';
      if (index !== messages.length - 1) return 'skipped';

      const thinkingMode = useSettingsStore.getState().thinkingModeEnabled;
      const disabledToolKeys = Object.entries(toolOverrides)
        .filter(([_, enabled]) => enabled === false)
        .map(([key]) => key);
      const { callId, toolName, params: originalParams, token, host } = target.approval;
      const editedText =
        typeof options?.editedText === 'string' && options.editedText.trim()
          ? options.editedText
          : undefined;
      const previewText = editedText ?? extractApprovalPreviewText(originalParams, host) ?? undefined;
      const displayParams = editedText
        ? applyEditedFeishuParams(originalParams, editedText)
        : originalParams;

      // 历史投影 + 计划已完成检查点（卡片与凭证不进历史）——组装统一走请求投影出口（评审 C4）
      // 传给服务端投影历史的快照使用审批卡片修改前的原始历史列表
      const checkpoint = buildPlanCheckpointMessage(target.plan);

      cancelActiveSubscriptions();
      const generation = ++streamGeneration;
      const requestController = new AbortController();
      abortController = requestController;

      // A1 单卡闭环：原位更新审批卡为 confirmed + executing，不预设第二条空正文气泡
      const confirmedMessages = messages.map((m) =>
        m.id === messageId && m.approval
          ? {
              ...m,
              approval: {
                ...m.approval,
                status: 'confirmed' as const,
                params: displayParams,
                execution: {
                  state: 'executing' as const,
                  ...(previewText ? { sentText: previewText } : {}),
                },
              },
            }
          : m
      );
      set({ messages: confirmedMessages, isLoading: true, error: null });
      if (activeConversationId) {
        getConversationPort().saveMessages(activeConversationId, confirmedMessages);
      }

      const deps = sessionDeps(generation);
      const port = getConversationPort();
      const persistNow = () => {
        if (generation !== streamGeneration) return;
        const cid = get().activeConversationId;
        if (cid) {
          port.saveMessages(cid, get().messages, get().artifacts);
        }
      };

      const followUpState: {
        assistantId: string | null;
        applier: ReturnType<typeof createStreamEventApplier> | null;
      } = {
        assistantId: null,
        applier: null,
      };
      let pendingRunId: string | null = null;
      let serverAccepted = false;
      let capturedArgsSummary = '';
      const streamStartTime = Date.now();

      const updateApprovalCard = (
        updater: (approval: MessageApproval, message: Message) => {
          approval: MessageApproval;
          plan?: AgentPlan;
        }
      ) => {
        const next = get().messages.map((m) => {
          if (m.id !== messageId || !m.approval) return m;
          const patch = updater(m.approval, m);
          return {
            ...m,
            approval: patch.approval,
            ...(patch.plan !== undefined ? { plan: patch.plan } : {}),
          };
        });
        set({ messages: next });
        persistNow();
      };

      const ensureFollowUpApplier = () => {
        if (followUpState.applier && followUpState.assistantId) {
          return followUpState.applier;
        }
        const assistantId = `assistant-${Date.now()}`;
        followUpState.assistantId = assistantId;
        const followUpMessage: Message = {
          id: assistantId,
          role: 'assistant',
          content: '',
          provider: AGENT_DEFAULT_PROVIDER,
          model: AGENT_DEFAULT_MODEL,
          isStreaming: true,
          ...(pendingRunId ? { runId: pendingRunId } : {}),
        };
        const withFollowUp = [...get().messages, followUpMessage];
        set({ messages: withFollowUp });
        if (activeConversationId) {
          port.saveMessages(activeConversationId, withFollowUp, get().artifacts);
        }
        followUpState.applier = createStreamEventApplier({
          deps,
          assistantId,
          persist: (next) => {
            const cid = deps.activeConversationId();
            if (cid) {
              port.saveMessages(cid, next, deps.getArtifacts?.());
            }
          },
          source: 'live',
          scheduleFlush: defaultScheduleFlush,
          onPatchReport: (event, payload) => trackArtifactEvent(event, payload),
          onRunMetric: (metric) => {
            recordAgentRunMetric({
              planId: metric.planId,
              durationMs: Date.now() - streamStartTime,
              stepCount: metric.stepCount,
              completionRate: metric.completionRate,
            });
          },
        });
        return followUpState.applier;
      };

      try {
        await streamChatResponse(
          {
            body: buildChatRequestBody({
              mode: 'approval_resume',
              messages,
              planCheckpoint: checkpoint,
              provider,
              model,
              thinking: thinkingMode,
              // 恢复请求只在 agent 模式有意义，与暂停请求的作用域一致才能通过验签
              agentMode: true,
              conversationId: activeConversationId,
              turnId: [...messages].reverse().find((m) => m.role === 'user')?.id,
              capabilityPackKey: activeCapabilityPackKey,
              disabledToolKeys,
              artifactContext: artifactContextField().artifactContext,
              approvalResume: {
                token,
                callId,
                toolName,
                params: originalParams,
                ...(editedText ? { editedText } : {}),
              },
            }),
            signal: requestController.signal,
          },
          {
            onRunAttached: (runId, resumed) => {
              if (generation !== streamGeneration) return;
              serverAccepted = true;
              if (followUpState.applier) {
                followUpState.applier.handlers.onRunAttached?.(runId, resumed);
              } else {
                pendingRunId = runId;
              }
            },
            onToolCall: (call) => {
              serverAccepted = true;
              if (call.id === callId) {
                capturedArgsSummary = call.argsSummary;
                return;
              }
              ensureFollowUpApplier().handlers.onToolCall?.(call);
            },
            onToolResult: (result) => {
              serverAccepted = true;
              if (result.callId === callId) {
                updateApprovalCard((current, msg) => {
                  let updatedPlan = msg.plan;
                  if (updatedPlan) {
                    const runningStep = updatedPlan.steps.find((s) => s.status === 'running');
                    if (runningStep) {
                      updatedPlan = updatePlanStepStatus(
                        updatedPlan,
                        runningStep.id,
                        result.status === 'success' ? 'completed' : 'failed',
                        result.status === 'success'
                          ? `已完成：${result.summary}`
                          : `失败：${result.summary}`
                      );
                    }
                  }
                  return {
                    approval: {
                      ...current,
                      ...(result.displayName ? { toolDisplayName: result.displayName } : {}),
                      execution: {
                        state: result.status === 'success' ? 'succeeded' : 'failed',
                        summary: result.summary,
                        ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
                        completedAt: Date.now(),
                        ...(capturedArgsSummary ? { argsSummary: capturedArgsSummary } : {}),
                        ...(previewText ? { sentText: previewText } : {}),
                      },
                    },
                    ...(updatedPlan !== msg.plan ? { plan: updatedPlan } : {}),
                  };
                });
                // 若此次调用额外携带了产物附件或引用字典，仍按后续气泡承载
                if (result.attachment || result.citations) {
                  ensureFollowUpApplier().handlers.onToolResult?.(result);
                }
                return;
              }
              const applier = ensureFollowUpApplier();
              applier.handlers.onToolResult?.(result);
            },
            onChunk: (accumulated) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onChunk?.(accumulated);
            },
            onReasoning: (accumulated) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onReasoning?.(accumulated);
            },
            onAgentNote: (accumulated) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onAgentNote?.(accumulated);
            },
            onArtifactStart: (artifact) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onArtifactStart?.(artifact);
            },
            onArtifactDelta: (id, delta) => {
              serverAccepted = true;
              followUpState.applier?.handlers.onArtifactDelta?.(id, delta);
            },
            onArtifactEnd: (id, status) => {
              serverAccepted = true;
              followUpState.applier?.handlers.onArtifactEnd?.(id, status);
            },
            onPlanCreated: (plan) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onPlanCreated?.(plan);
            },
            onPlanStepUpdate: (stepId, status, summary) => {
              serverAccepted = true;
              if (followUpState.applier) {
                followUpState.applier.handlers.onPlanStepUpdate?.(stepId, status, summary);
              } else {
                const updated = projectPlanStepUpdate(get().messages, messageId, stepId, status, summary);
                if (updated.changed) {
                  set({ messages: updated.messages });
                  persistNow();
                }
              }
            },
            onToolApprovalRequest: (approval) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onToolApprovalRequest?.(approval);
            },
            onWarning: (warning) => {
              serverAccepted = true;
              ensureFollowUpApplier().handlers.onWarning?.(warning);
            },
            onDone: (usage, outcome, sourceProof) => {
              serverAccepted = true;
              followUpState.applier?.handlers.onDone?.(usage, outcome, sourceProof);
            },
          }
        );

        if (followUpState.applier) {
          followUpState.applier.finalize({ kind: 'done' });
        } else {
          // 兜底：极端情况下未收到 tool_result 即结束流，确保卡片不卡在执行中状态
          const currentTarget = get().messages.find((m) => m.id === messageId);
          if (currentTarget?.approval?.execution?.state === 'executing') {
            updateApprovalCard((current) => ({
              approval: {
                ...current,
                execution: {
                  ...current.execution,
                  state: 'succeeded',
                  completedAt: Date.now(),
                },
              },
            }));
          }
        }
        void checkAndWarnLowBalance(activeConversationId);
        return 'sent';
      } catch (err) {
        if (generation !== streamGeneration) {
          return 'aborted';
        }
        if (err instanceof Error && err.name === 'AbortError') {
          if (followUpState.assistantId) {
            const assistantId = followUpState.assistantId;
            const latest = flushLatestContentAndClear(assistantId);
            const reasoningDurationMs = freezeReasoningDuration(assistantId);
            if (latest !== undefined || reasoningDurationMs !== undefined) {
              deps.updateMessages((msgs) =>
                msgs.map((m) =>
                  m.id === assistantId
                    ? mergeLatestStreamContent(m, latest, reasoningDurationMs)
                    : m
                )
              );
            }
            const aborted = finalizeAbortedMessages(get().messages, (m) => m.id === assistantId);
            if (aborted.changed) {
              set({ messages: aborted.next });
              persistNow();
            }
          } else {
            updateApprovalCard((current) => ({
              approval: {
                ...current,
                execution: {
                  ...current.execution,
                  state: 'failed',
                  summary: '发送已被中止，请核对目标群消息状态后再决定是否重发',
                  completedAt: Date.now(),
                },
              },
            }));
          }
          return 'aborted';
        }

        const errorObj = err instanceof Error ? err : new Error('请求失败，请稍后重试');
        set({ error: errorObj });

        if (followUpState.applier && followUpState.assistantId) {
          const assistantId = followUpState.assistantId;
          const latest = flushLatestContentAndClear(assistantId);
          const reasoningDurationMs = freezeReasoningDuration(assistantId);
          if (latest !== undefined || reasoningDurationMs !== undefined) {
            deps.updateMessages((msgs) =>
              msgs.map((m) =>
                m.id === assistantId
                  ? mergeLatestStreamContent(m, latest, reasoningDurationMs)
                  : m
              )
            );
          }
          const failedTarget = get().messages.find((m) => m.id === assistantId);
          followUpState.applier.finalize({
            kind: 'failed',
            retainContent: failedTarget ? hasRetainableContent(failedTarget) : false,
          });
          return 'failed';
        }

        // 未被服务端受理前的可重试失败（503/429/402/断网零产出）：卡片回退 pending 允许重新确认
        const failureStatus = (err as { status?: number }).status;
        const retryableStatuses = [402, 429, 503];
        const canRestorePending =
          !serverAccepted &&
          (failureStatus === undefined || retryableStatuses.includes(failureStatus));

        if (canRestorePending) {
          updateApprovalCard((current) => ({
            approval: {
              ...current,
              status: 'pending',
              params: originalParams,
              execution: undefined,
            },
          }));
        } else {
          // 已被受理后中断，或 409/403/410 等拒绝错误：保持 confirmed 并写入清晰失败原因
          updateApprovalCard((current) => ({
            approval: {
              ...current,
              status: 'confirmed',
              execution: {
                ...current.execution,
                state: 'failed',
                summary: errorObj.message,
                completedAt: Date.now(),
              },
            },
          }));
        }
        return 'failed';
      } finally {
        if (generation === streamGeneration) {
          set({ isLoading: false });
        }
        if (abortController === requestController) {
          abortController = null;
        }
      }
    },

    // 飞书直发补发（B1-Post / ADR-0092）：跳过模型直接经 /api/chat/feishu-resend 再发一条新消息
    resendFeishuApproval: async (messageId: string, editedText: string) => {
      const { messages, activeConversationId } = get();
      const target = messages.find((m) => m.id === messageId);
      if (!target?.approval || !isFeishuEditableApproval(target.approval)) {
        return { ok: false, summary: '当前消息不支持飞书直发补发' };
      }

      const trimmed = editedText.trim();
      if (!trimmed) {
        return { ok: false, summary: '发送内容不能为空' };
      }

      const resendId = `resend-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const pendingRecord: ApprovalResendRecord = {
        id: resendId,
        status: 'executing',
        text: editedText,
        sentAt: Date.now(),
      };

      const patchResendRecord = (record: ApprovalResendRecord) => {
        const next = get().messages.map((m) => {
          if (m.id !== messageId || !m.approval) return m;
          const prevResends = m.approval.resends ?? [];
          const exists = prevResends.some((r) => r.id === record.id);
          const nextResends = exists
            ? prevResends.map((r) => (r.id === record.id ? record : r))
            : [...prevResends, record];
          return {
            ...m,
            approval: {
              ...m.approval,
              resends: nextResends,
            },
          };
        });
        set({ messages: next });
        const cid = get().activeConversationId ?? activeConversationId;
        if (cid) {
          getConversationPort().saveMessages(cid, next, get().artifacts);
        }
      };

      patchResendRecord(pendingRecord);

      try {
        const response = await authFetch('/api/chat/feishu-resend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            toolName: target.approval.toolName,
            text: editedText,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          summary?: string;
          durationMs?: number;
          sentAt?: number;
          error?: string;
        };

        if (!response.ok) {
          const failSummary = data.error || `发送失败 (HTTP ${response.status})`;
          patchResendRecord({
            id: resendId,
            status: 'failed',
            text: editedText,
            summary: failSummary,
            sentAt: Date.now(),
          });
          return { ok: false, summary: failSummary };
        }

        const ok = data.ok === true;
        const summary = data.summary || (ok ? '发送成功' : '发送失败');
        patchResendRecord({
          id: resendId,
          status: ok ? 'succeeded' : 'failed',
          text: editedText,
          summary,
          ...(typeof data.durationMs === 'number' ? { durationMs: data.durationMs } : {}),
          sentAt: typeof data.sentAt === 'number' ? data.sentAt : Date.now(),
        });
        return { ok, summary };
      } catch (err) {
        const failSummary = err instanceof Error ? err.message : '网络请求失败，请稍后重试';
        patchResendRecord({
          id: resendId,
          status: 'failed',
          text: editedText,
          summary: failSummary,
          sentAt: Date.now(),
        });
        return { ok: false, summary: failSummary };
      }
    },
  };
});

// 仅在本地开发或 E2E 自动化测试环境向 window 暴露用于状态校验，生产环境严格禁用
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  (window as unknown as { __chatStore?: typeof useChatStore }).__chatStore = useChatStore;
}

