/**
 * 聊天完成生命周期管理模块 (ChatCompletionLifecycle)
 *
 * 统一管辖普通聊天与 Agent 模式的完成收尾处理，保证：
 * 1. 恰好一次守卫 (Duplicate-Complete Idempotency)
 * 2. 严格同步副作用顺序契约：输出合规 → finalize 结算 → AgentRun 落库 → 观测 flush (500ms 超时熔断) → 记忆派发
 * 3. 业务异常永不 reject，单点失败独立隔离不阻断后续
 * 4. 终态非法降级为 failed 并驱动配额释放
 * 5. AgentRun 审计构造与 SettlementResult 账实真同源
 *
 * 规范：ADR-0051 / spec.md 决策 2, 4, 5, 6, 7
 */

import {
  prisma,
  persistMemoryTurn,
  type PersistMemoryTurnInput,
  type PersistMemoryTurnResult,
} from '@repo/db';
import { detectChatSensitiveTopic } from '../chat-safety';
import { flushObservability } from '@/lib/observability/langfuse-client';
import type {
  ChatStreamEvidenceGap,
  ChatStreamRetrievalUsage,
  ChatStreamTerminalEvent,
  HistorySourceProof,
} from '@repo/shared';
import type { StreamCompletionFact } from '../types';
import type {
  ChatCompletionContext,
  ChatCompletionDependencies,
  ChatCompletionSideEffects,
  ChatCompletionSummary,
} from './types';

const VALID_OUTCOMES: ReadonlySet<string> = new Set(['success', 'partial', 'failed']);
const DEFAULT_FLUSH_TIMEOUT_MS = 500;
const DEFAULT_FEISHU_NOTIFY_TIMEOUT_MS = 5000;

export class ChatCompletionLifecycle {
  private completed = false;
  private initialOutcome: string | null = null;
  private cachedSummary: ChatCompletionSummary | null = null;
  private cachedTerminal: ChatStreamTerminalEvent | null = null;
  /** 进行中的完成处理：并发重复完成共享同一结果，避免双结算与双终态 */
  private completionPromise: Promise<ChatCompletionSummary> | null = null;

  private readonly prisma: any;
  private readonly detectSensitiveTopic: (text: string) => string | null;
  private readonly flushObservability: () => Promise<void>;
  private readonly memoryIndexQueue?: {
    add: (name: string, data: any, opts: any) => Promise<any>;
  };
  private readonly persistMemoryTurn: (
    input: PersistMemoryTurnInput
  ) => Promise<PersistMemoryTurnResult>;
  private readonly flushTimeoutMs: number;
  private readonly pushFeishuOnComplete?: (input: {
    userId: string;
    conversationId?: string | null;
    userPrompt?: string;
    content: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  private readonly feishuNotifyTimeoutMs: number;
  private readonly logger: {
    warn: (message: string, ...args: any[]) => void;
    error?: (message: string, ...args: any[]) => void;
    info?: (message: string, ...args: any[]) => void;
  };

  constructor(dependencies: ChatCompletionDependencies = {}) {
    this.prisma = dependencies.prisma ?? prisma;
    this.detectSensitiveTopic = dependencies.detectSensitiveTopic ?? detectChatSensitiveTopic;
    this.flushObservability = dependencies.flushObservability ?? flushObservability;
    this.memoryIndexQueue = dependencies.memoryIndexQueue;
    this.persistMemoryTurn = dependencies.persistMemoryTurnFn ?? persistMemoryTurn;
    this.flushTimeoutMs = dependencies.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
    this.pushFeishuOnComplete = dependencies.pushFeishuOnCompleteFn;
    this.feishuNotifyTimeoutMs =
      dependencies.feishuNotifyTimeoutMs ?? DEFAULT_FEISHU_NOTIFY_TIMEOUT_MS;
    this.logger = dependencies.logger ?? console;
  }

  /**
   * 执行聊天完成生命周期收尾处理，并把完成事实投影为唯一公共终止事件。
   *
   * 并发重复完成与串行重复完成同样只生效一次：共享同一完成结果，
   * 避免双结算、双运行记录与双终态帧（ADR-0074）。
   *
   * @param context 聊天上下文
   * @param fact 流完成事实（唯一完成事实的原料）
   * @returns 聊天完成摘要
   */
  async complete(
    context: ChatCompletionContext,
    fact: StreamCompletionFact
  ): Promise<ChatCompletionSummary> {
    // 2. 恰好一次守卫 (Idempotency Guard)
    if (this.completed) {
      this.logger.warn('[chat] 重复完成调用被忽略', {
        requestId: context?.requestId,
        initialOutcome: this.initialOutcome,
        duplicateOutcome: fact?.outcome,
      });
      return this.cachedSummary!;
    }
    // 并发重复完成：与串行重复一样只生效一次，复用同一完成结果
    if (this.completionPromise) {
      this.logger.warn('[chat] 并发重复完成调用被忽略', {
        requestId: context?.requestId,
        initialOutcome: this.initialOutcome,
        duplicateOutcome: fact?.outcome,
      });
      return this.completionPromise;
    }

    const run = this.runCompletion(context, fact);
    this.completionPromise = run;
    try {
      return await run;
    } finally {
      this.completionPromise = null;
    }
  }

  /** 完成处理的实际执行体（由 complete 的守卫串行化后调用） */
  private async runCompletion(
    context: ChatCompletionContext,
    fact: StreamCompletionFact
  ): Promise<ChatCompletionSummary> {
    // 1. 程序契约违例 fail-fast
    if (!context || !context.userId || !context.requestId) {
      throw new TypeError('ChatCompletionContext 契约违例: userId, requestId 为必填项');
    }
    if (!fact) {
      throw new TypeError('StreamCompletionFact 契约违例: fact 为必填项');
    }
    // 无计费完成事实（FAQ / 合规短路）没有配额预留；其余完成事实必须有预留会话。
    // 判定显式：只有 billable === false 才走无结算路径，避免缺省值静默变成免结算。
    const billable = fact.billable !== false;
    if (billable && !context.reservedSession) {
      throw new TypeError('ChatCompletionContext 契约违例: 有计费完成事实必须提供 reservedSession');
    }

    // 3. 非法终态降级为 failed 并输出结构化告警 (TC07-5)
    const isOutcomeValid = VALID_OUTCOMES.has(fact.outcome);
    const effectiveOutcome: 'success' | 'partial' | 'failed' = isOutcomeValid ? fact.outcome : 'failed';
    if (!isOutcomeValid) {
      this.logger.warn('[chat] 未知完成终态，已降级为 failed', {
        requestId: context.requestId,
        rawOutcome: fact.outcome,
      });
    }
    // 传输终态：显式声明优先，缺省由计费三态推导（stopped 只能显式声明）
    const terminalOutcome =
      fact.terminalOutcome ??
      (effectiveOutcome === 'success' || effectiveOutcome === 'partial' || effectiveOutcome === 'failed'
        ? effectiveOutcome
        : 'failed');

    const sideEffects: ChatCompletionSideEffects = {
      safetyFlag: null,
      quotaSettled: false,
      agentRunPersisted: false,
      memoryPersisted: false,
      observabilityFlushed: false,
      memoryJobDispatched: false,
    };

    // 副作用 1: 输出合规检测 (输出合规前置，safetyFlag 进入 finalize 元数据)
    let safetyFlag: string | null = null;
    try {
      safetyFlag = fact.outputText ? this.detectSensitiveTopic(fact.outputText) : null;
      if (safetyFlag) {
        this.logger.warn('[chat] 输出命中合规审计', {
          errorId: context.errorId,
          userId: context.userId,
          topic: safetyFlag,
        });
      }
    } catch (safetyErr) {
      this.logger.warn('[chat] 输出合规检测异常 (容错不阻断):', safetyErr);
    }
    sideEffects.safetyFlag = safetyFlag;

    // 副作用 2: finalize 结算 (严格同步)
    // 无计费完成事实（FAQ / 合规短路）没有预留：不触发结算，也不伪造用量。
    let settled = false;
    let settledUnits = 0;
    const isAgent = Boolean(context.agentContext?.enabled);
    const messagesCount = context.messagesCount ?? context.messages.length;
    const attachmentCount = context.attachmentCount ?? 0;

    if (!billable) {
      sideEffects.quotaSettled = false;
    } else {
      try {
        const finalizeResult = await context.reservedSession!.finalize(effectiveOutcome, {
          requestId: context.requestId,
          action: 'chat-stream',
          endpoint: '/api/chat',
          usage: fact.usage,
          outputText: fact.outputText,
          reason: fact.reason,
          provider: context.effectiveProvider,
          model: context.modelName,
          userId: context.userId,
          feature: isAgent ? 'chat-agent' : 'chat',
          metadata: {
            errorId: context.errorId,
            messagesCount,
            attachmentCount,
            ...(isAgent
              ? {
                  agent: true,
                  webhookCalls: fact.webhookCalls ?? 0,
                  mcpCalls: fact.mcpCalls ?? 0,
                  searchCalls: fact.searchCalls ?? 0,
                  ...(context.agentContext?.activeCapabilityPack
                    ? { capabilityPack: context.agentContext.activeCapabilityPack.key }
                    : {}),
                  ...(fact.evaluator ? { evaluator: fact.evaluator } : {}),
                }
              : {}),
            ...(isAgent && context.agentContext?.overriddenProvider
              ? { overriddenProvider: context.agentContext.overriddenProvider }
              : {}),
            ...(isAgent && context.agentContext?.overriddenModel
              ? { overriddenModel: context.agentContext.overriddenModel }
              : {}),
            ...(safetyFlag ? { safetyFlag } : {}),
          },
        });

        if (finalizeResult && typeof finalizeResult.settled === 'boolean') {
          settled = finalizeResult.settled;
          settledUnits = finalizeResult.settledUnits ?? 0;
        }
        sideEffects.quotaSettled = settled;
      } catch (finalizeErr) {
        this.logger.warn('[chat] 配额结算异常 (容错不阻断):', finalizeErr);
        sideEffects.quotaSettled = false;
        settled = false;
        settledUnits = 0;
      }
    }

    // 副作用 3: AgentRun 审计记录落库 (仅 agent 模式且有计费完成事实，配额成本直接消费结算结果)
    // 无计费完成事实（FAQ / 合规短路）不写运行记录：它们没有配额结算也没有 Agent 执行。
    let agentRunId: string | undefined;
    if (isAgent && billable) {
      try {
        const lastUserMessage = [...context.messages].reverse().find((m) => m.role === 'user');
        const goalText = (lastUserMessage?.content || '').slice(0, 2000);
        // 配额成本消费结算结果：结算物理失败（settled=false）时记 0；失败终态时按契约记 0
        const quotaCost = settled && effectiveOutcome !== 'failed' ? settledUnits : 0;

        const prismaClient = this.prisma;
        if (prismaClient?.agentRun?.create) {
          const created = await prismaClient.agentRun.create({
            data: {
              userId: context.userId,
              conversationId: context.conversationId ?? null,
              messageId: null,
              goalText: goalText || '无目标文本',
              steps: fact.steps ?? 1,
              toolCalls: fact.toolCalls ? (fact.toolCalls as any) : [],
              artifactRefs: fact.artifactRefs ? (fact.artifactRefs as any) : [],
              capabilityPack: context.agentContext?.activeCapabilityPack?.key || null,
              outcome: effectiveOutcome,
              quotaCost,
              durationMs: fact.durationMs ?? 0,
            },
          });
          agentRunId = created?.id;
          sideEffects.agentRunPersisted = true;
        } else {
          sideEffects.agentRunPersisted = false;
        }
      } catch (dbError) {
        this.logger.warn('[chat] agent_runs 记录落盘失败 (容错不阻断):', dbError);
        sideEffects.agentRunPersisted = false;
      }
    } else {
      // 非 agent 模式：若携带审计字段，静默告警忽略且不落库 (TC07-6)
      const hasAuditFields =
        fact.steps !== undefined ||
        (fact.toolCalls && fact.toolCalls.length > 0) ||
        (fact.artifactRefs && fact.artifactRefs.length > 0) ||
        fact.durationMs !== undefined ||
        fact.evaluator !== undefined;

      if (hasAuditFields) {
        this.logger.warn('[chat] 非 Agent 模式携带审计字段，已忽略不落库', {
          requestId: context.requestId,
        });
      }
      sideEffects.agentRunPersisted = false;
    }

    // 副作用 4: 记忆输入消息持久化 (ADR-0058 / ADR-0106)
    // 只有开启记忆、完整成功结束、未使用私库/FAQ/派生自私库历史、会话/轮次身份齐全且本轮有完整正文时才写入；
    // 写入失败不阻断响应，但跳过派发。
    // 无计费完成事实（FAQ / 合规短路）或未完成/主动停止轮次均严禁写记忆输入及派发索引任务。
    const usedPrivateKnowledge =
      Boolean(context.memoryEligibility?.usedPrivateKnowledge) ||
      Boolean(fact.memoryEligibility?.usedPrivateKnowledge);
    const usedFaq =
      Boolean(context.memoryEligibility?.usedFaq) ||
      Boolean(fact.memoryEligibility?.usedFaq);
    const derivedFromPrivateKnowledge =
      Boolean(context.memoryEligibility?.derivedFromPrivateKnowledge) ||
      Boolean(fact.memoryEligibility?.derivedFromPrivateKnowledge);
    const isCompleteSuccess =
      effectiveOutcome === 'success' && terminalOutcome === 'success';
    const isMemoryEligible =
      billable &&
      isCompleteSuccess &&
      !usedPrivateKnowledge &&
      !usedFaq &&
      !derivedFromPrivateKnowledge;

    let memoryEnabled = isMemoryEligible ? context.memorySearchEnabled : false;
    if (isMemoryEligible && memoryEnabled === undefined) {
      const prismaClient = this.prisma;
      try {
        const dbUser = await (prismaClient?.user?.findUnique
          ? prismaClient.user.findUnique({
              where: { id: context.userId },
              select: { memorySearchEnabled: true },
            })
          : null);
        memoryEnabled = dbUser?.memorySearchEnabled ?? false;
      } catch (memorySettingErr) {
        this.logger.warn('[chat] 读取记忆开关失败，已跳过记忆持久化 (容错不阻断)', {
          requestId: context.requestId,
          userId: context.userId,
          error: memorySettingErr,
        });
        memoryEnabled = false;
      }
    }

    if (memoryEnabled) {
      const lastUserMessage = [...context.messages].reverse().find((m) => m.role === 'user');
      const userContent = lastUserMessage?.content ?? '';
      const assistantContent = fact.outputText ?? '';

      if (!context.conversationId || !context.turnId) {
        this.logger.warn('[chat] 记忆输入消息缺少会话或轮次身份，已跳过持久化', {
          requestId: context.requestId,
          userId: context.userId,
          conversationId: context.conversationId ?? null,
          hasTurnId: Boolean(context.turnId),
        });
      } else if (userContent.trim() && assistantContent.trim()) {
        try {
          const persisted = await this.persistMemoryTurn({
            userId: context.userId,
            sessionId: context.conversationId,
            turnId: context.turnId,
            requestId: context.requestId,
            userContent,
            assistantContent,
          });
          sideEffects.memoryPersisted = persisted.persisted;
          if (!persisted.persisted) {
            this.logger.warn('[chat] 记忆输入消息未写入', {
              requestId: context.requestId,
              userId: context.userId,
              conversationId: context.conversationId,
              reason: persisted.reason,
            });
          }
        } catch (persistErr) {
          this.logger.warn('[chat] 记忆输入消息持久化失败 (容错不阻断):', persistErr);
          sideEffects.memoryPersisted = false;
        }
      }
    }

    // 副作用 5: 观测 flush (超时熔断，默认 500ms)
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutMs = this.flushTimeoutMs;
      await Promise.race([
        this.flushObservability(),
        new Promise((_, reject) => {
          flushTimer = setTimeout(() => {
            reject(new Error(`观测事件刷新超时（${timeoutMs}ms）`));
          }, timeoutMs);
        }),
      ]);
      sideEffects.observabilityFlushed = true;
    } catch (flushErr) {
      this.logger.warn('[chat] 观测事件刷新超时熔断或失败 (容错不阻断):', flushErr);
      sideEffects.observabilityFlushed = false;
    } finally {
      if (flushTimer) {
        clearTimeout(flushTimer);
      }
    }

    // 副作用 6: 记忆派发 (防抖 30s 派发 memory-index 任务)
    if (memoryEnabled && sideEffects.memoryPersisted && context.conversationId) {
      try {
        const queue = this.memoryIndexQueue ?? (await import('@repo/queue')).memoryIndexQueue;
        await queue.add(
          'memory-index',
          { userId: context.userId, sessionId: context.conversationId },
          {
            jobId: `memory-index-${context.conversationId}`,
            delay: 30_000,
            removeOnComplete: true,
          }
        );
        sideEffects.memoryJobDispatched = true;
      } catch (memoryQueueErr) {
        this.logger.warn('[chat] 派发会话记忆索引任务失败 (容错不阻断):', memoryQueueErr);
        sideEffects.memoryJobDispatched = false;
      }
    } else {
      sideEffects.memoryJobDispatched = false;
    }

    // 副作用 7: 显式「完成后飞书通知我」（仅用户主动勾选为 true 且存在有效正文产出时触发）
    if (
      context.notifyFeishuOnComplete === true &&
      effectiveOutcome !== 'failed' &&
      fact.outputText &&
      fact.outputText.trim().length > 0
    ) {
      let notifyTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const firstUserText = context.messages
          .slice()
          .reverse()
          .find((m) => m.role === 'user' && typeof m.content === 'string')
          ?.content;
        const notifyInput = {
          userId: context.userId,
          conversationId: context.conversationId,
          userPrompt: firstUserText,
          content: fact.outputText,
        };
        const notifyRes = await Promise.race([
          this.pushFeishuOnComplete
            ? this.pushFeishuOnComplete(notifyInput)
            : import('@/app/api/channels/_lib/feishu-push').then((m) =>
                m.pushWebMessageToFeishu(notifyInput)
              ),
          new Promise<{ ok: false; error: string }>((resolve) => {
            notifyTimer = setTimeout(() => {
              resolve({ ok: false, error: '飞书推送超时熔断' });
            }, this.feishuNotifyTimeoutMs);
          }),
        ]);
        sideEffects.feishuNotified = Boolean(notifyRes.ok);
        if (!notifyRes.ok) {
          this.logger.warn('[chat] 完成后飞书通知投递未成功（容错不阻断）:', {
            userId: context.userId,
            error: notifyRes.error,
          });
        }
      } catch (notifyErr) {
        this.logger.warn('[chat] 完成后飞书通知异常（容错不阻断）:', notifyErr);
        sideEffects.feishuNotified = false;
      } finally {
        if (notifyTimer) clearTimeout(notifyTimer);
      }
    }

    const summary: ChatCompletionSummary = {
      settled,
      settledUnits,
      ...(agentRunId ? { agentRunId } : {}),
      sideEffects,
    };

    // 投影唯一公共终止事件（ADR-0074 / ADR-0106）：同一完成事实的传输投影，
    // 由完成生命周期唯一拥有；调用方据此发出唯一 stream_end 帧。
    const sourceProof = fact.sourceProof ?? context.sourceProof;
    const terminal: ChatStreamTerminalEvent = {
      type: 'stream_end',
      outcome: terminalOutcome,
      ...(fact.displayUsage ? { usage: fact.displayUsage } : {}),
      ...(fact.retrievalUsage ? { retrievalUsage: fact.retrievalUsage } : {}),
      ...(fact.errorMessage ? { error: fact.errorMessage } : {}),
      ...(sourceProof ? { sourceProof } : {}),
      ...(fact.evidenceGap ? { evidenceGap: fact.evidenceGap } : {}),
    };

    this.completed = true;
    this.initialOutcome = fact.outcome;
    this.cachedSummary = summary;
    this.cachedTerminal = terminal;

    return summary;
  }

  /**
   * 读取该次完成已投影的公共终止事件。
   * 未完成时返回 null；重复完成时返回首次投影的同一终态（保证「恰好一个终态」）。
   */
  terminalEvent(): ChatStreamTerminalEvent | null {
    return this.cachedTerminal;
  }
}

/**
 * 无计费完成事实的声明通道（ADR-0074）
 *
 * FAQ 精准短路与合规拦截不预留额度、不调模型、不计费，但它们同样是一次
 * 聊天流的结束，必须由完成生命周期声明唯一完成事实并投影唯一公共终止事件，
 * 不能自造旧终止帧绕过 owner（ADR-0051/0074）。
 *
 * 本函数只提供「无预留」的完成事实声明入口；副作用顺序、幂等守卫与
 * 终态投影仍由 ChatCompletionLifecycle 拥有。
 */

export interface NoSettlementCompletionInput {
  userId: string;
  requestId: string;
  errorId: string;
  effectiveProvider: string;
  modelName: string;
  /** 本轮正文（用于输出合规检测与记忆写入判定） */
  outputText: string;
  /** 消息列表（用于 goalText 提取与记忆写入判定） */
  messages: Array<{ role?: string; content?: string }>;
  conversationId?: string | null;
  turnId?: string;
  /** 传输终态；缺省 success */
  terminalOutcome?: 'success' | 'partial' | 'failed' | 'stopped';
  /** 用户可读的中文错误文案（失败终态投影用） */
  errorMessage?: string;
  /** 服务端签发的可核验历史来源凭据（工单 06 / ADR-0106） */
  sourceProof?: HistorySourceProof;
  /** 证据缺口限制声明（工单 12 / 工单 17） */
  evidenceGap?: ChatStreamEvidenceGap;
  /** 检索用量统计（与生成用量 usage 分离，工单 17） */
  retrievalUsage?: ChatStreamRetrievalUsage;
}

/**
 * 声明一次无计费的完成事实，返回其唯一公共终止事件。
 *
 * 无计费路径不触发配额结算、不写 AgentRun 审计记录、不派发记忆索引任务；
 * 但仍经过 ChatCompletionLifecycle 的恰好一次守卫与副作用顺序。
 */
export async function declareNoSettlementCompletion(
  input: NoSettlementCompletionInput
): Promise<ChatStreamTerminalEvent> {
  const lifecycle = new ChatCompletionLifecycle();
  const context: ChatCompletionContext = {
    userId: input.userId,
    requestId: input.requestId,
    errorId: input.errorId,
    conversationId: input.conversationId ?? null,
    turnId: input.turnId,
    effectiveProvider: input.effectiveProvider,
    modelName: input.modelName,
    messages: input.messages,
    // 无计费完成事实没有配额预留会话
    reservedSession: undefined,
    agentContext: { enabled: false },
  };
  await lifecycle.complete(context, {
    outcome: 'success',
    terminalOutcome: input.terminalOutcome ?? 'success',
    usage: null,
    outputText: input.outputText,
    billable: false,
    ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
    ...(input.sourceProof ? { sourceProof: input.sourceProof } : {}),
    ...(input.evidenceGap ? { evidenceGap: input.evidenceGap } : {}),
    ...(input.retrievalUsage ? { retrievalUsage: input.retrievalUsage } : {}),
  });
  return lifecycle.terminalEvent()!;
}
