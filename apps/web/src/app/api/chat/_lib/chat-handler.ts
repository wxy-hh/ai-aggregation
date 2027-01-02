/**
 * 聊天路由处理器工厂
 *
 * 将鉴权、限流、配额、错误处理统一在此，provider 差异委派给适配器。
 */

import type { ProviderName } from '@repo/providers';
import type {
  ChatStreamEvent,
  ChatStreamRetrievalResultEvent,
  ChatStreamTerminalEvent,
  HistorySourceLocator,
  HistorySourceProofMode,
} from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { getRateLimiter } from '@repo/redis';
import { logger } from '@repo/logger';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { QuotaSession } from '@/lib/billing/quota-session';
import { getDefaultModel } from '@repo/providers';
import { createSseResponse } from './sse';
import { ProviderClientError, type ChatProviderAdapter, type StreamCompletionFact } from './types';
import { getCapabilityPack, resolveArtifactContext, parseChatRequestBody, type WireMessage } from '@repo/shared';
import {
  auditHistoryForModelPrompt,
  signHistorySourceProof,
} from '@/lib/chat/history-provenance';
import {
  createScopeGateSseStream,
  evaluateKnowledgeScopePreFlight,
  type KnowledgeScopeGateDeps,
} from '@/lib/chat/knowledge-scope-gate';
import {
  formatRetrievalStatusLabel,
  prependChatStreamEvents,
  resolveTurnConditions,
  resolveTurnScopeTargets,
  runOrdinaryChatScopedRetrieval,
  type OrdinaryChatScopedRetrievalDeps,
  type OrdinaryChatScopedRetrievalResult,
} from '@/lib/chat/scoped-chat-retrieval';
import type { AuthorizedKnowledgeScope } from '@/lib/agent/registry';
import {
  AGENT_MODEL,
  AGENT_PROVIDER,
  AGENT_RESEARCH_MAX_TOOL_CALLS_TOTAL,
  AGENT_RESEARCH_SUMMARY_OUTPUT_LIMIT,
  AGENT_SUMMARY_OUTPUT_LIMIT,
  resolveDecisionStepOutputLimit,
  type AgentStepBudget,
} from './agent/agent-config';
import {
  registerKnowledgeSourceDependencies,
  type RegisterKnowledgeSourceDependencyInput,
  type UserWebhookTool,
} from '@repo/db';
import {
  detectChatSensitiveTopic,
  buildChatBlockedText,
  createBlockedStream,
} from './chat-safety';
import { createFaqShortCircuitStream } from './faq-short-circuit';
import { knowledgeFaqMatchPolicy } from './faq-match-policy-defaults';
import type {
  FaqMatchFacts,
  KnowledgeFaqMatchDecision,
} from './faq-match-policy';
import { type AgentRuntimeContextOptions } from './agent/runtime-context';
import { type AgentRuntimeScope } from './agent/runtime-scope';
import {
  admitAgentRequest,
  probeAgentEnvironment,
  AgentAdmissionConflictError,
  AgentAdmissionOverloadedError,
  AgentMentionedToolUnavailableError,
  type AgentAdmissionGranted,
  type AgentQuotaSnapshot,
} from './agent-admission';
import { runAgent } from './agent/agent-runner';
import { getDefaultRunRegistry, type RunRegistry } from './agent/run-registry';
import {
  createRunSubscriptionStream,
  mapTerminalOutcomeToLiveRunStatus,
  pumpRunStream,
  type RunTerminalStatus,
} from './agent/run-stream';
import {
  ApprovalRejectedError,
  consumeApprovalToken,
} from '@/lib/agent/approval-token';
import { resolveFeishuPushTitle } from '@/lib/webhook/feishu-digest';
import { createRootTrace, type ObservabilityTrace } from '@/lib/observability/langfuse-client';
import {
  ChatCompletionLifecycle,
  declareNoSettlementCompletion,
  type ChatCompletionContext,
} from './completion';
import { AGENT_MIN_REQUIRED_TOKENS, checkAgentEnvironment } from './agent-probe';

export interface ChatHandlerConfig {
  /** 根据 provider 返回对应适配器 */
  getAdapter: (provider: ProviderName) => ChatProviderAdapter;
  /**
   * agent 整请求运行时间预算（毫秒）的注入点：默认 AGENT_RUN_TIME_BUDGET_MS（240s）。
   * 测试用缩短预算验证超时降级路径，不打真实时钟（spec Testing Decisions 4）。
   */
  agentRunTimeBudgetMs?: number;
  /**
   * 获取用户自定义已启用 Webhook 工具列表的可选注入点（测试替身 / 自定义数据源）。
   * 路由层不再亲自查询，仅透传给 AgentRuntimeContext；缺省时由运行时上下文
   * 默认从数据库查询（where: { userId, enabled: true }，spec §4.6）。
   */
  getUserTools?: (userId: string) => Promise<UserWebhookTool[]>;
  /** 获取用户 MCP 配置与快照的可选注入点（测试替身 / 自定义数据源） */
  getMcpServers?: AgentRuntimeContextOptions['loadMcpServers'];
  /** 运行内 MCP 客户端创建注入点（测试观测 close / 替身） */
  createMcpClient?: AgentRuntimeContextOptions['createMcpClient'];
  /** MCP 客户端调用额外选项（仅受控测试服务注入，生产不传） */
  mcpClientOptions?: AgentRuntimeContextOptions['mcpClientOptions'];
  /** MCP 调用审计写入注入点 */
  mcpCallAudit?: AgentRuntimeContextOptions['mcpCallAudit'];
  /** 官方连接器（飞书云文档）加载注入点（测试替身；仅网页端对话挂载） */
  getFeishuConnector?: AgentRuntimeContextOptions['loadFeishuConnector'];
  /**
   * 智能体运行环境探针函数（ADR-0060）：
   * 校验凭据与最低配额（4,096 tokens），不满足时平滑降级为极速对话。
   */
  checkAgentEnvironment?: typeof checkAgentEnvironment;
  /**
   * 运行注册表注入点（ADR-0061）；缺省使用进程内单例。
   * 测试注入独立实例，避免跨用例串状态。
   */
  runRegistry?: RunRegistry;
  /**
   * KnowledgeFaq 匹配政策注入点；缺省使用进程内单例。
   * 测试可注入以替身依赖构造的政策实例，使路由集成测试跑真实政策逻辑
   * 而不触发真实向量化与数据库查询。
   */
  faqMatchPolicy?: {
    match: (
      facts: FaqMatchFacts,
      options?: { hooks?: { onEmbedQuery?: () => void } }
    ) => Promise<KnowledgeFaqMatchDecision>;
  };
  /**
   * 会话知识范围前置核验依赖注入点（工单 15 / ADR-0105）。
   * 测试注入替身以隔离真实数据库查询。
   */
  scopeGateDeps?: KnowledgeScopeGateDeps;
  /**
   * 普通单聊显式范围分库检索执行器注入点（工单 17）。
   */
  scopedRetrievalFn?: OrdinaryChatScopedRetrievalDeps['executeScopedRetrievalFn'];
  /**
   * FAQ 命中计数递增注入点（工单 17）。
   */
  incrementFaqHitCountFn?: (faqId: string) => Promise<void>;
}

export function createChatHandler(config: ChatHandlerConfig) {
  return async function POST(req: Request) {
    const errorId = createErrorId();
    const startTime = Date.now();
    // 提升到 try 外：初始化/适配器启动失败时也需释放预留与运行时连接
    let session: QuotaSession | null = null;
    // 运行时所有权 scope（ADR-0073）：准入期持有，交接给执行期后由执行期唯一释放
    let agentScope: AgentRuntimeScope | null = null;

    try {
      // 1. 鉴权
      const user = await getCurrentUser(req);
      console.log('[chat] 鉴权通过', { errorId, userId: user.id, t: Date.now() - startTime });

      // 2. 限流
      await checkRateLimit(user.id, errorId);

      // 3. 解析请求（评审 C4 / ADR-0050）：白名单运行时解析取代类型断言。
      // 未知字段静默剥离；已知字段畸变 400（error/code/errorId/details）；
      // 布尔门控脏值归一化 false（B-7）；历史残缺附件自愈剥离，末条损坏 400。
      const rawBody: unknown = await req.json();
      const parsed = parseChatRequestBody(rawBody);
      if (!parsed.ok) {
        return jsonResponse(
          {
            error: parsed.error.message,
            code: parsed.error.code,
            errorId,
            details: parsed.error.details,
          },
          400
        );
      }
      const {
        messages,
        model,
        provider,
        chatScene,
        reservationId,
        agent: rawAgent,
        capabilityPack,
        disabledToolKeys,
        mentionedToolNames,
        thinking,
        conversationId,
        turnId,
        artifactContext,
        approvalResume,
        approvalScope,
        notifyFeishuOnComplete,
        researchFollowUp,
        knowledgeScope,
        turnKnowledgeTarget,
        skipKnowledgeRetrieval,
        genericAdviceMode,
        explicitConditions,
        inferredConditions,
        scopeConfirmation,
      } = parsed.body;
      const isGenericAdviceMode = genericAdviceMode === true;
      // 增量补查显式模式（ADR-0104）：仅在 agent 模式下生效，全程只读检索、不复用能力包白名单漂移
      const isResearchFollowUp = rawAgent && researchFollowUp === true;

      // 请求幂等标识提前确定：显式 @ 点名工具在早段准入拒绝返回 402 时需携带 requestId
      const requestId = getBillingRequestId(req, rawBody as Record<string, unknown>);
      const hasMentionedTools = Boolean(mentionedToolNames && mentionedToolNames.length > 0); // qa-mutate-ignore: 契约层已保证 mentionedToolNames 为非空数组或 undefined，等价防御

      // 智能体环境探针检测（ADR-0060）与准入早段额度快照（ADR-0073）：
      // 早段位于合规拦截与 FAQ 直出之前，只做一次可用额度读取、环境探针与降级判定；
      // 成功读取的快照在准入晚段换算步数预算时复用，整条请求只读一次额度。
      let agent = rawAgent;
      let agentFallback = false;
      let agentFallbackReason = '';
      let quotaSnapshot: AgentQuotaSnapshot | undefined;

      if (agent && config.checkAgentEnvironment) {
        const probe = await probeAgentEnvironment({
          userId: user.id,
          errorId,
          checkAgentEnvironment: config.checkAgentEnvironment,
        });
        quotaSnapshot = probe.snapshot;
        if (!probe.proceedAsAgent) {
          // 增量补查严禁静默降级为「不联网、不看报告原文」的普通聊天（ADR-0104）：明确拒绝且不扣费
          if (isResearchFollowUp) {
            const isLowQuota =
              probe.snapshot.availableQuota !== undefined &&
              probe.snapshot.availableQuota < AGENT_MIN_REQUIRED_TOKENS;
            if (isLowQuota) {
              throw new BillingError(
                'QUOTA_INSUFFICIENT',
                '当前额度不足，未能执行联网补查，请充值后重试',
                { requestId }
              );
            }
            return jsonResponse(
              {
                error: '当前联网检索服务暂不可用，未能执行补查，请稍后重试',
                code: 'AGENT_UNAVAILABLE',
                errorId,
              },
              503
            );
          }
          // T5 / ADR-0100 决策 6：用户显式 @ 工具时严禁经 x-agent-fallback 静默降级普通对话
          if (hasMentionedTools) {
            const isLowQuota =
              probe.snapshot.availableQuota !== undefined &&
              probe.snapshot.availableQuota < AGENT_MIN_REQUIRED_TOKENS;
            if (isLowQuota) {
              throw new BillingError(
                'QUOTA_INSUFFICIENT',
                '当前 Token 余额不足以执行所点名的工具，请充值后再试',
                { requestId }
              );
            }
            return jsonResponse(
              {
                error: '智能体工具服务暂不可用，无法执行所点名的工具，请稍后再试或联系管理员',
                code: 'AGENT_UNAVAILABLE',
                errorId,
              },
              503
            );
          }
          agent = false;
          agentFallback = true;
          agentFallbackReason = probe.fallbackReason;
        }
      }

      // 场景能力包（ADR-0014 / 工单 01）：契约已在 agent 门控内完成形状归一，此处只取解析结果；
      // 补查模式刻意不绑定能力包，避免用户中途切换芯片导致白名单漂移（如 visual-report 混入出图、剔除 web_fetch）
      const effectiveCapabilityPackKey = isResearchFollowUp ? undefined : capabilityPack;
      const activeCapabilityPack = agent ? getCapabilityPack(effectiveCapabilityPackKey) : undefined;
      // 产物上下文注入（ADR-0037 §4）：仅 agent 模式；服务端复核长度与标题结构，不信任客户端
      // 注入文本只追加到当次系统提示词，不写入消息历史；其字符数以一条估算专用伪消息计入输入估算
      const artifactResolution = agent ? resolveArtifactContext(artifactContext) : null;
      const billingMessages: WireMessage[] = artifactResolution
        ? [...messages, { role: 'system', content: artifactResolution.text }]
        : messages;
      // 飞书收件人正文的渲染源（ADR-0088）：与工作台开关解耦——聚焦产物全文优先，
      // 缺省时回退到产物目录标题 + 最近一条助手回复；两者都没有则不提供，
      // 由编排器显式阻止推送（绝不把模型原文发进群）。
      const feishuPushSource = (() => {
        if (!agent) return undefined; // qa-mutate-ignore: 非 agent 模式无推送工具，防御性门控
        const ctx = (
          artifactContext && typeof artifactContext === 'object' ? artifactContext : {}
        ) as Record<string, unknown>;
        // 聚焦产物：沿用既有口径——仅工作台展开且字段为非空字符串时才认
        const focus =
          ctx.workspaceOpen === true && typeof ctx.focus === 'object' && ctx.focus !== null
            ? (ctx.focus as Record<string, unknown>)
            : undefined;
        const focusTitle =
          typeof focus?.title === 'string' && focus.title.trim() ? focus.title.trim() : undefined;
        const focusContent =
          typeof focus?.content === 'string' && focus.content.trim() ? focus.content : undefined;
        const directory = Array.isArray(ctx.directory) ? ctx.directory : [];
        const lastEntry =
          directory.length > 0
            ? (directory[directory.length - 1] as Record<string, unknown> | undefined)
            : undefined;
        const directoryTitle =
          typeof lastEntry?.title === 'string' && lastEntry.title.trim()
            ? lastEntry.title.trim()
            : undefined;
        const lastAssistant = [...messages]
          .reverse()
          .find((m) => m.role === 'assistant' && m.content.trim());
        const firstUser = messages.find((m) => m.role === 'user' && m.content.trim());
        const content = focusContent ?? lastAssistant?.content ?? '';
        if (!content.trim()) return undefined;
        const title = resolveFeishuPushTitle({
          focusTitle,
          directoryTitle,
          content,
          firstUserPrompt: firstUser?.content,
        });
        return { title, content };
      })();

      // 生效提供方/模型在合规拦截之前即可确定：
      // 无计费短路也要经完成生命周期声明唯一完成事实（ADR-0074），需要这些上下文。
      // agent 模式：服务端强制 provider/model（spec §5.2 静默覆盖，不报错）
      const effectiveProvider: ProviderName = agent ? AGENT_PROVIDER : provider;
      const modelName = agent ? AGENT_MODEL : model || getDefaultModel(effectiveProvider);

      // 合规前置拦截：命中即返回安全话术，不预留额度、不调模型、不计费
      const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');
      const topic = lastUserMessage ? detectChatSensitiveTopic(lastUserMessage.content) : null;
      if (topic) {
        console.warn('[chat] 输入命中合规拦截', { errorId, userId: user.id, topic });
        const blockedText = buildChatBlockedText(topic);
        const terminal = await declareNoSettlementCompletion({
          userId: user.id,
          requestId,
          errorId,
          effectiveProvider,
          modelName,
          messages,
          outputText: blockedText,
        });
        return createSseResponse(createBlockedStream(blockedText, terminal));
      }

      const messagesCount = messages.length;
      const attachmentCount = messages.reduce(
        (count, m) => count + (m.attachments?.length ?? 0),
        0
      );

      console.log('[chat] 请求参数:', {
        provider: effectiveProvider,
        model: modelName,
        messagesCount,
        agent,
      });

      // 3.4 会话知识范围前置核验与零浪费额度确认门控（工单 15 / ADR-0105）
      // 必须在 FAQ 匹配与 QuotaSession.reserve 之前完成，待确认/取消绝不预留额度或发出待授权查询。
      // 主动通用建议模式（工单 18）：不放宽明确条件、不修改会话范围，直接跳过全部私库与 FAQ 检索。
      const lastUserMsg = messages[messages.length - 1];
      const scopePreFlight = isGenericAdviceMode
        ? {
            status: 'skip_retrieval' as const,
            skipPrivateKnowledge: true, // qa-mutate-ignore: 外层已由 isGenericAdviceMode || 短路，此字段与通用建议态语义一致
            statusEvent: {
              type: 'scope_status' as const,
              skipped: true,
              label: '通用建议（未引用私有知识库）',
            },
          }
        : await evaluateKnowledgeScopePreFlight(
            {
              userId: user.id,
              conversationId,
              chatScene,
              query: typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '',
              knowledgeScope,
              turnKnowledgeTarget,
              skipKnowledgeRetrieval,
              explicitConditions,
              inferredConditions,
              scopeConfirmation,
            },
            config.scopeGateDeps
          );

      if (scopePreFlight.status === 'confirm_required') {
        const terminal: ChatStreamTerminalEvent = {
          type: 'stream_end',
          outcome: 'success',
        };
        return createSseResponse(createScopeGateSseStream([scopePreFlight.event], terminal));
      }

      if (
        scopePreFlight.status === 'cancelled' ||
        scopePreFlight.status === 'reselect_required'
      ) {
        const terminal: ChatStreamTerminalEvent = {
          type: 'stream_end',
          outcome: 'success',
        };
        return createSseResponse(
          createScopeGateSseStream(
            [
              scopePreFlight.statusEvent,
            ],
            terminal
          )
        );
      }

      const skipKnowledgeForTurn =
        scopePreFlight.status === 'skip_retrieval' ||
        scopePreFlight.skipPrivateKnowledge;
      const scopeStatusEvent = scopePreFlight.statusEvent;
      const isSkipRetrievalExplicit = scopePreFlight.status === 'skip_retrieval';
      const effectiveScopeForTurn =
        scopePreFlight.status === 'proceed' ? scopePreFlight.effectiveScope : undefined;
      const turnTargetForTurn =
        scopePreFlight.status === 'proceed' ? scopePreFlight.turnTarget : undefined;
      const relaxedExplicitForTurn =
        scopePreFlight.status === 'proceed' ? scopePreFlight.relaxedExplicitConditions : false;
      const preFlightCannotComplyNotice =
        scopePreFlight.status === 'proceed' ? scopePreFlight.cannotComplyNotice : undefined;
      const queryText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '';

      const prefixEvents: ChatStreamEvent[] = [];
      if (scopeStatusEvent) {
        prefixEvents.push(scopeStatusEvent);
      }

      // 构建不可遵守明确条件时的免预留提示流（绝不静默丢弃限制或扩大范围）
      const buildCannotComplyResponse = async (
        noticeText: string,
        retrievalEvent: ChatStreamRetrievalResultEvent
      ) => {
        const terminal = await declareNoSettlementCompletion({
          userId: user.id,
          requestId,
          errorId,
          effectiveProvider,
          modelName,
          messages,
          outputText: noticeText,
          retrievalUsage: retrievalEvent.retrievalUsage,
        });
        const encoder = new TextEncoder();
        const noticeStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-delta', text: noticeText })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(terminal)}\n\n`));
            controller.close();
          },
        });
        return createSseResponse(prependChatStreamEvents(noticeStream, [...prefixEvents, retrievalEvent]));
      };

      // 前置检测到不支持的明确条件运算符/空值：在预留额度前立即阻断
      if (preFlightCannotComplyNotice) {
        const event: ChatStreamRetrievalResultEvent = {
          type: 'retrieval_result',
          scopeMode: effectiveScopeForTurn?.mode === 'explicit' ? 'explicit' : 'auto',
          requestedKnowledgeBaseIds: effectiveScopeForTurn?.knowledgeBaseIds ?? [],
          actualKnowledgeBases: [],
          overallStatus: 'scope_invalid',
          statusLabel: formatRetrievalStatusLabel('scope_invalid'),
          perKnowledgeBase: [],
          cannotComplyNotice: preFlightCannotComplyNotice,
          retrievalUsage: {
            embeddingCalls: 0,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 0,
            durationMs: 0,
            generationBilled: false,
          },
        };
        return await buildCannotComplyResponse(preFlightCannotComplyNotice, event);
      }

      const hasExplicitScopeForOrdinaryChat =
        !agent &&
        chatScene !== 'compare' &&
        !skipKnowledgeForTurn &&
        (effectiveScopeForTurn?.mode === 'explicit' || Boolean(turnTargetForTurn));

      // 计算传递至 Agent 的授权范围边界（供 knowledge_search / knowledge_outline 强制遵守）
      let authorizedKnowledgeScope: AuthorizedKnowledgeScope | undefined;
      if (agent) {
        if (isSkipRetrievalExplicit) {
          authorizedKnowledgeScope = { mode: 'skipped' };
        } else if (effectiveScopeForTurn?.mode === 'explicit' || turnTargetForTurn) {
          const resolvedTargets = resolveTurnScopeTargets({
            effectiveScope: effectiveScopeForTurn,
            turnTarget: turnTargetForTurn,
          });
          const resolvedConds = resolveTurnConditions({
            query: queryText,
            explicitConditions,
            inferredConditions,
            relaxedExplicitConditions: relaxedExplicitForTurn,
          });
          authorizedKnowledgeScope = {
            mode: 'explicit',
            allowedKnowledgeBaseIds: resolvedTargets.knowledgeBaseIds,
            ...(resolvedTargets.documentTargets.length > 0
              ? { allowedDocumentTargets: resolvedTargets.documentTargets }
              : {}),
            ...(resolvedConds.explicitFilter ? { explicitFilter: resolvedConds.explicitFilter } : {}),
            ...(resolvedConds.inferredFilter ? { inferredFilter: resolvedConds.inferredFilter } : {}),
          };
        } else {
          const resolvedConds = resolveTurnConditions({
            query: queryText,
            explicitConditions,
            inferredConditions,
            relaxedExplicitConditions: relaxedExplicitForTurn,
          });
          authorizedKnowledgeScope = {
            mode: 'auto',
            ...(resolvedConds.explicitFilter ? { explicitFilter: resolvedConds.explicitFilter } : {}),
            ...(resolvedConds.inferredFilter ? { inferredFilter: resolvedConds.inferredFilter } : {}),
          };
        }
      }

      // 3.5 普通单聊显式范围查证（并行查询 FAQ 与正文切片，等待全部核对结果）
      let scopedOrdinaryResult: OrdinaryChatScopedRetrievalResult | null = null;
      if (hasExplicitScopeForOrdinaryChat) {
        scopedOrdinaryResult = await runOrdinaryChatScopedRetrieval(
          {
            userId: user.id,
            query: queryText,
            messages,
            effectiveScope: effectiveScopeForTurn,
            turnTarget: turnTargetForTurn,
            explicitConditions,
            inferredConditions,
            relaxedExplicitConditions: relaxedExplicitForTurn,
          },
          {
            executeScopedRetrievalFn: config.scopedRetrievalFn,
            incrementFaqHitCountFn: config.incrementFaqHitCountFn,
          }
        );

        if (scopedOrdinaryResult.kind === 'cannot_comply') {
          return await buildCannotComplyResponse(
            scopedOrdinaryResult.noticeText,
            scopedOrdinaryResult.retrievalEvent
          );
        }

        if (
          scopedOrdinaryResult.kind === 'short_circuit' ||
          scopedOrdinaryResult.kind === 'faq_verification_incomplete'
        ) {
          const faq = scopedOrdinaryResult.adoptedFaq;
          const faqMessageId = `${requestId}-faq`;
          const faqSourceProof = signHistorySourceProof({
            userId: user.id,
            conversationId,
            messageId: faqMessageId,
            content: scopedOrdinaryResult.directText,
            mode: 'kb_grounded',
            sources: [{ knowledgeBaseId: faq.knowledgeBaseId, faqId: faq.faqId }],
            faqIds: [faq.faqId],
          });
          try {
            await registerKnowledgeSourceDependencies([
              {
                userId: user.id,
                consumerType: 'chat_message',
                consumerId: faqMessageId,
                sourceKnowledgeBaseId: faq.knowledgeBaseId,
                sourceFaqId: faq.faqId,
              },
            ]);
          } catch (depErr) {
            console.warn('[chat] 登记显式范围 FAQ 来源依赖失败（容错不阻断）', { errorId, error: depErr });
          }
          const terminal = await declareNoSettlementCompletion({
            userId: user.id,
            requestId,
            errorId,
            effectiveProvider,
            modelName,
            messages,
            outputText: scopedOrdinaryResult.directText,
            sourceProof: faqSourceProof,
            retrievalUsage: scopedOrdinaryResult.retrievalEvent.retrievalUsage,
          });
          const directText = scopedOrdinaryResult.directText;
          const encoder = new TextEncoder();
          const directStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: 'text-delta', text: directText })}\n\n`
                )
              );
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(terminal)}\n\n`));
              controller.close();
            },
          });
          return createSseResponse(
            prependChatStreamEvents(directStream, [
              ...prefixEvents,
              scopedOrdinaryResult.retrievalEvent,
            ])
          );
        }

        if (scopedOrdinaryResult.kind === 'all_failed_notice') {
          const directText = scopedOrdinaryResult.directText;
          const terminal = await declareNoSettlementCompletion({
            userId: user.id,
            requestId,
            errorId,
            effectiveProvider,
            modelName,
            messages,
            outputText: directText,
            retrievalUsage: scopedOrdinaryResult.retrievalEvent.retrievalUsage,
          });
          const encoder = new TextEncoder();
          const noticeStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: 'text-delta', text: directText })}\n\n`
                )
              );
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(terminal)}\n\n`));
              controller.close();
            },
          });
          return createSseResponse(
            prependChatStreamEvents(noticeStream, [
              ...prefixEvents,
              scopedOrdinaryResult.retrievalEvent,
            ])
          );
        }

        prefixEvents.push(scopedOrdinaryResult.retrievalEvent);
      }

      // 3.5b 本轮跳过检索或主动通用建议模式：显式发出 retrieval_result(not_queried)
      if (!agent && isSkipRetrievalExplicit) {
        prefixEvents.push({
          type: 'retrieval_result',
          turnDiagnosticsId: createErrorId(),
          recordedAt: new Date().toISOString(),
          scopeMode: 'skipped',
          requestedKnowledgeBaseIds: [],
          actualKnowledgeBases: [],
          overallStatus: 'not_queried',
          statusLabel: isGenericAdviceMode ? '通用建议（未引用私有知识库）' : '本轮未检索',
          perKnowledgeBase: [],
          ...(isGenericAdviceMode ? { genericAdviceOnly: true } : {}),
          retrievalUsage: {
            embeddingCalls: 0,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 0,
            durationMs: 0,
            generationBilled: isGenericAdviceMode,
          },
        });
      }

      // 3.5c 自动范围 FAQ 极高置信度前置强短路检测 (ADR-0027 / ADR-0055)
      // 本轮不查、对比模式或已走显式范围分支时直接跳过；仍遵守下文的历史来源核验。
      const faqPolicy = config.faqMatchPolicy ?? knowledgeFaqMatchPolicy;
      let faqDecision: KnowledgeFaqMatchDecision = { kind: 'no-match', reason: 'lookup-failed' };
      let autoScopeRetrievalEvent: ChatStreamRetrievalResultEvent | undefined;
      let autoScopeCompetingFaqsBlock: string | undefined;
      let autoScopeCompetingFaqs: Array<{ faqId: string; knowledgeBaseId: string }> = [];

      if (!skipKnowledgeForTurn && !hasExplicitScopeForOrdinaryChat) {
        const autoConds = resolveTurnConditions({
          query: queryText,
          explicitConditions,
          inferredConditions,
          relaxedExplicitConditions: relaxedExplicitForTurn,
        });
        if (!agent && autoConds.cannotComply) {
          const notice =
            autoConds.cannotComplyNotice ??
            '无法遵守当前明确筛选限制，已停止检索且未扩大范围。';
          const event: ChatStreamRetrievalResultEvent = {
            type: 'retrieval_result',
            scopeMode: 'auto',
            requestedKnowledgeBaseIds: [],
            actualKnowledgeBases: [],
            overallStatus: 'scope_invalid',
            statusLabel: formatRetrievalStatusLabel('scope_invalid'),
            perKnowledgeBase: [],
            cannotComplyNotice: notice,
            retrievalUsage: {
              embeddingCalls: 0,
              rerankCalls: 0,
              queriedKnowledgeBaseCount: 0,
              durationMs: 0,
              generationBilled: false,
            },
          };
          return await buildCannotComplyResponse(notice, event);
        }

        const faqStartedAt = performance.now();
        const faqFacts: FaqMatchFacts = {
          form: 'direct-answer',
          userId: user.id,
          query: queryText,
          ...(autoConds.explicitFilter ? { explicitFilter: autoConds.explicitFilter } : {}),
          agent,
          chatScene,
          hasReservation: Boolean(reservationId),
          currentMessage:
            lastUserMsg && lastUserMsg.role === 'user' ? lastUserMsg : null,
        };
        // 路由侧防御：政策模块自身保证选库/向量化/候选查询异常降级为未命中；
        // 此处再兜住契约违例等模块级异常，确保 FAQ 故障不阻断主聊天。
        let faqEmbedCalls = 0;
        try {
          faqDecision = await faqPolicy.match(faqFacts, {
            hooks: {
              onEmbedQuery: () => {
                faqEmbedCalls += 1;
              },
            },
          });
        } catch (faqError) {
          console.warn('[chat] FAQ 前置短路异常，按无 FAQ 降级', { errorId, error: faqError });
        }
        const faqDurationMs = Math.max(0, Math.round(performance.now() - faqStartedAt));

        if (
          !agent &&
          faqDecision.queriedKnowledgeBases &&
          faqDecision.queriedKnowledgeBases.length > 0
        ) {
          const actualKbs = faqDecision.queriedKnowledgeBases.map((kb) => ({
            id: kb.id,
            ...(kb.name ? { name: kb.name } : {}),
            source: 'auto_faq' as const,
          }));
          const isShortCircuit = faqDecision.kind === 'short-circuit';
          const isLookupFailed =
            faqDecision.kind === 'no-match' && faqDecision.reason === 'lookup-failed';
          const isCompeting =
            faqDecision.kind === 'no-match' && faqDecision.reason === 'competing-conflict';
          const overallStatus = isShortCircuit
            ? 'ok'
            : isLookupFailed
              ? 'all_failed'
              : 'empty';
          autoScopeRetrievalEvent = {
            type: 'retrieval_result',
            scopeMode: 'auto',
            requestedKnowledgeBaseIds: actualKbs.map((kb) => kb.id),
            actualKnowledgeBases: actualKbs,
            overallStatus,
            statusLabel: formatRetrievalStatusLabel(overallStatus),
            perKnowledgeBase: actualKbs.map((kb) => ({
              knowledgeBaseId: kb.id,
              ...(kb.name ? { knowledgeBaseName: kb.name } : {}),
              status: overallStatus,
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: isShortCircuit && faqDecision.kind === 'short-circuit' && faqDecision.faq.knowledgeBaseId === kb.id
                ? [
                    {
                      faqId: faqDecision.faq.faqId,
                      knowledgeBaseId: faqDecision.faq.knowledgeBaseId,
                      question: faqDecision.faq.question,
                      similarity: faqDecision.faq.similarity,
                      adopted: true,
                    },
                  ]
                : [],
              skippedFaqs:
                faqDecision.skippedFaqs?.filter((s) => s.knowledgeBaseId === kb.id) ?? [],
              durationMs: faqDurationMs,
            })),
            ...(isShortCircuit && faqDecision.kind === 'short-circuit'
              ? {
                  adoptedFaqs: [
                    {
                      faqId: faqDecision.faq.faqId,
                      knowledgeBaseId: faqDecision.faq.knowledgeBaseId,
                      question: faqDecision.faq.question,
                      similarity: faqDecision.faq.similarity,
                      adopted: true,
                    },
                  ],
                }
              : {}),
            ...(faqDecision.skippedFaqs && faqDecision.skippedFaqs.length > 0
              ? { skippedFaqs: faqDecision.skippedFaqs }
              : {}),
            ...(isCompeting ? { hasCompetingFaqs: true } : {}),
            ...(faqDecision.conflictSummary
              ? { conflictSummary: faqDecision.conflictSummary }
              : {}),
            retrievalUsage: {
              embeddingCalls: faqEmbedCalls === 0 ? 0 : faqEmbedCalls,
              rerankCalls: 0,
              queriedKnowledgeBaseCount: actualKbs.length,
              durationMs: faqDurationMs,
              generationBilled: !isShortCircuit,
            },
          };

          if (isCompeting && faqDecision.kind === 'no-match' && faqDecision.competingFaqs?.length) {
            autoScopeCompetingFaqs = faqDecision.competingFaqs.map((f) => ({
              faqId: f.faqId,
              knowledgeBaseId: f.knowledgeBaseId,
            }));
            const lines = faqDecision.competingFaqs.map(
              (f, idx) => `${idx + 1}. [库 ${f.knowledgeBaseId}] 标准问：${f.question}\n   答案：${f.answer}`
            );
            const followUps = faqDecision.conflictSummary?.followUpQuestions ?? [];
            autoScopeCompetingFaqsBlock = [
              '【自动范围检测到冲突的标准问答候选】',
              '以下多条高置信标准问答答案存在差异，严禁盲从单一来源，请并列向用户说明差异并追问决定性条件：',
              ...lines,
              ...(followUps.length > 0
                ? ['建议追问：', ...followUps.map((q) => `- ${q}`)]
                : []),
            ].join('\n');
          }
        }
      }

      // Agent 请求不得直出（ADR-0055 §8）：即使政策误返回直出命中，也必须保留
      // 工具编排、引用、产物、审计与正常运行生命周期。此处是执行侧硬守卫，
      // 不重复政策的资格判断。
      if (faqDecision.kind === 'short-circuit' && !agent) {
        console.log('[chat] 触发 FAQ 前置强短路直出', {
          userId: user.id,
          question: faqDecision.faq.question,
        });
        const faqText = `💡 **官方标准口径答复**\n\n${faqDecision.faq.answer}`;
        const faqRecord = faqDecision.faq as unknown as {
          faqId?: unknown;
          id?: unknown;
          knowledgeBaseId?: unknown;
        };
        const faqId =
          typeof faqRecord.faqId === 'string'
            ? faqRecord.faqId
            : typeof faqRecord.id === 'string'
              ? faqRecord.id
              : undefined;
        const faqKnowledgeBaseId =
          typeof faqRecord.knowledgeBaseId === 'string' ? faqRecord.knowledgeBaseId : undefined;
        const faqMessageId = `${requestId}-faq`;
        const faqSourceProof = signHistorySourceProof({
          userId: user.id,
          conversationId,
          messageId: faqMessageId,
          content: faqText,
          mode: 'kb_grounded',
          sources: faqKnowledgeBaseId || faqId
            ? [
                {
                  ...(faqKnowledgeBaseId ? { knowledgeBaseId: faqKnowledgeBaseId } : {}),
                  ...(faqId ? { faqId } : {}),
                },
              ]
            : [],
          ...(faqId ? { faqIds: [faqId] } : {}),
        });
        if (faqId || faqKnowledgeBaseId) {
          try {
            await registerKnowledgeSourceDependencies([
              {
                userId: user.id,
                consumerType: 'chat_message',
                consumerId: faqMessageId,
                sourceKnowledgeBaseId: faqKnowledgeBaseId ?? null,
                sourceFaqId: faqId ?? null,
              },
            ]);
          } catch (depErr) {
            console.warn('[chat] 登记 FAQ 来源依赖失败（容错不阻断）', { errorId, error: depErr });
          }
        }
        const terminal = await declareNoSettlementCompletion({
          userId: user.id,
          requestId,
          errorId,
          effectiveProvider,
          modelName,
          messages,
          outputText: faqText,
          sourceProof: faqSourceProof,
          ...(autoScopeRetrievalEvent?.retrievalUsage
            ? { retrievalUsage: autoScopeRetrievalEvent.retrievalUsage }
            : {}),
        });
        const stream = createFaqShortCircuitStream(faqDecision.faq, terminal);
        const eventsToPrepend: ChatStreamEvent[] = [...prefixEvents];
        if (autoScopeRetrievalEvent) {
          eventsToPrepend.push(autoScopeRetrievalEvent);
        }
        return createSseResponse(prependChatStreamEvents(stream, eventsToPrepend));
      }

      if (autoScopeRetrievalEvent) {
        prefixEvents.push(autoScopeRetrievalEvent);
      }

      // 3.6 历史来源凭据核验与入模前净化（工单 06 / ADR-0106）
      const historyAudit = await auditHistoryForModelPrompt({
        userId: user.id,
        conversationId,
        messages,
      });
      const sanitizedMessages = historyAudit.messages;
      // 若普通单聊显式范围、自动范围竞争 FAQ 或通用建议模式产出了提示块，合并至送模与预留消息中
      const modelMessagesForOrdinary: WireMessage[] = (() => {
        if (agent) return sanitizedMessages;
        if (isGenericAdviceMode) {
          const genericNotice = [
            '【通用建议模式（未引用私有知识库）】',
            '请在回答开头明确标注「以下为通用建议（非私有知识库依据）」。',
            '严禁添加任何 [^n] 私有知识库引用角标，也不要假设或虚构私有制度内容。',
          ].join('\n');
          if (sanitizedMessages[0]?.role === 'system') {
            return [
              {
                ...sanitizedMessages[0],
                content: `${sanitizedMessages[0].content}\n\n${genericNotice}`,
              },
              ...sanitizedMessages.slice(1),
            ];
          }
          return [{ role: 'system', content: genericNotice }, ...sanitizedMessages];
        }
        if (scopedOrdinaryResult?.kind === 'generate_with_evidence') {
          const groundingMsg = scopedOrdinaryResult.groundedMessages[0];
          if (groundingMsg?.role === 'system') {
            if (sanitizedMessages[0]?.role === 'system') {
              return [
                {
                  ...sanitizedMessages[0],
                  content: `${sanitizedMessages[0].content}\n\n${groundingMsg.content}`,
                },
                ...sanitizedMessages.slice(1),
              ];
            }
            return [groundingMsg, ...sanitizedMessages];
          }
        }
        if (autoScopeCompetingFaqsBlock) {
          if (sanitizedMessages[0]?.role === 'system') {
            return [
              {
                ...sanitizedMessages[0],
                content: `${sanitizedMessages[0].content}\n\n${autoScopeCompetingFaqsBlock}`,
              },
              ...sanitizedMessages.slice(1),
            ];
          }
          return [{ role: 'system', content: autoScopeCompetingFaqsBlock }, ...sanitizedMessages];
        }
        return sanitizedMessages;
      })();
      // 合并产物上下文时基于 modelMessagesForOrdinary，确保配额预留同时覆盖显式范围与竞争 FAQ 的证据提示块
      const sanitizedBillingMessages: WireMessage[] = artifactResolution
        ? [...modelMessagesForOrdinary, { role: 'system', content: artifactResolution.text }]
        : modelMessagesForOrdinary;
      if (historyAudit.blockedCount > 0) {
        console.warn('[chat] 入模前已拦截失效或不可核验的历史消息', {
          errorId,
          userId: user.id,
          blockedCount: historyAudit.blockedCount,
        });
      }

      // 4. 配额管理：QuotaSession 统一 reserve → finalize（评审 C1 唯一决策表）
      // agent 模式：准入晚段（ADR-0073）用早段快照换算步数预算、创建运行时、
      // 执行审批恢复验签与过载 / 容量守卫，交回带释放责任的 scope；
      // 额度不足、验签拒绝与守卫拒绝都在配额预留之前完成，不产生任何扣费。
      let agentBudget: AgentStepBudget | null = null;
      // agent 运行时上下文：工具装配与调次统计全部内聚在运行时内部（Candidate 04 / ADR-0011），
      // 路由层只负责创建它并把 userId 交给它
      let agentTrace: ObservabilityTrace | null = null;
      let verifiedResume: AgentAdmissionGranted['verifiedResume'] = null;
      const runRegistry = config.runRegistry ?? getDefaultRunRegistry();
      if (agent) {
        const admission = await admitAgentRequest({
          userId: user.id,
          errorId,
          requestId,
          snapshot: quotaSnapshot,
          billingMessages,
          capabilityPack: activeCapabilityPack,
          // 补查预算基准固定 5 步（预留 10,240，自然给出最多 3 轮工具决策 + 独立无工具收尾）
          ...(isResearchFollowUp ? { maxStepsOverride: 5 } : {}),
          conversationId,
          approvalResume,
          approvalScope,
          runRegistry,
          mentionedToolNames,
          runtimeOptions: {
            loadUserTools: config.getUserTools,
            loadMcpServers: config.getMcpServers,
            createMcpClient: config.createMcpClient,
            mcpClientOptions: config.mcpClientOptions,
            mcpCallAudit: config.mcpCallAudit,
            // 只有网页对话显式挂载官方连接器（飞书机器人内网执行路径不开启，ADR-0101）；
            // 补查强制 excludeExternalTools 隔离外部 Webhook/MCP/连接器，绝不重复推送或写文档
            mountOfficialConnectors: !isResearchFollowUp,
            loadFeishuConnector: config.getFeishuConnector,
            capabilityPack: activeCapabilityPack?.key,
            disabledToolKeys: isResearchFollowUp ? [] : disabledToolKeys,
            ...(isSkipRetrievalExplicit ? { skipKnowledgeRetrieval: true } : {}),
            ...(isResearchFollowUp
              ? { excludeExternalTools: true, readonlyResearchOnly: true }
              : {}),
          },
        });
        agentBudget = admission.budget;
        agentScope = admission.scope;
        verifiedResume = admission.verifiedResume;

        // 统一创建 Root Trace：traceId=errorId、runId=requestId、关联 conversationId（工单 01）
        agentTrace = createRootTrace({
          traceId: errorId,
          runId: requestId,
          conversationId,
          userId: user.id,
          name: activeCapabilityPack ? `chat-agent:${activeCapabilityPack.key}` : 'chat-agent',
          input: messages,
          tags: activeCapabilityPack ? ['agent-rag', activeCapabilityPack.key] : ['agent-rag'],
          metadata: {
            errorId,
            model: modelName,
            provider: effectiveProvider,
            ...(activeCapabilityPack ? { capabilityPack: activeCapabilityPack.key } : {}),
            thinking,
          },
        });
      }

      const reservedSession = await QuotaSession.reserve({
        userId: user.id,
        requestId,
        feature: agent ? 'chat-agent' : 'chat',
        provider: effectiveProvider,
        model: modelName,
        messages: sanitizedBillingMessages,
        ...(agentBudget ? { maxOutputTokens: agentBudget.reserveOutputLimit } : {}),
        metadata: { messagesCount, attachmentCount, ...(agent ? { agent: true } : {}) },
        reservationId,
      }, user.role);
      session = reservedSession;

      // 一次性标记（ADR-0041 §4）：放在预留成功之后，额度不足不会烧掉凭证；
      // 重放返回「已使用」，Redis 不可用则失败关闭。任何拒绝都会在 catch 中释放刚预留的额度。
      if (verifiedResume) {
        await consumeApprovalToken(verifiedResume.nonce);
      }

      // 5. 完成态回调：收口到聊天完成生命周期 module（评审 C5 / ADR-0051）。
      // 副作用顺序契约、恰好一次守卫与 AgentRun 审计构造的唯一事实源在 ChatCompletionLifecycle，
      // 路由只提供会话上下文与完成事实。
      const completionContext: ChatCompletionContext = {
        userId: user.id,
        requestId,
        errorId,
        conversationId: conversationId ?? null,
        turnId,
        effectiveProvider,
        modelName,
        messages,
        reservedSession,
        messagesCount,
        attachmentCount,
        ...(notifyFeishuOnComplete === true && !isResearchFollowUp
          ? { notifyFeishuOnComplete: true }
          : {}),
        agentContext: {
          enabled: agent,
          ...(activeCapabilityPack ? { activeCapabilityPack } : {}),
          // agent 模式静默覆盖留痕：用户请求的提供商/模型与强制值不同时，记录原始值以备审计追溯
          ...(agent && provider !== AGENT_PROVIDER ? { overriddenProvider: provider } : {}),
          ...(agent && model && model !== AGENT_MODEL ? { overriddenModel: model } : {}),
        },
      };
      const completionLifecycle = new ChatCompletionLifecycle();
      const onFinish = async (fact: StreamCompletionFact): Promise<ChatStreamTerminalEvent> => {
        try {
          const { sources: toolSources, usedPrivateKnowledge: toolUsedPrivate } =
            extractKnowledgeSourcesFromToolCalls(fact.toolCalls);
          const ordinaryScopedSources: HistorySourceLocator[] = [];
          const ordinaryFaqIds: string[] = [];
          if (!agent && scopedOrdinaryResult?.kind === 'generate_with_evidence') {
            if (scopedOrdinaryResult.citations) {
              for (const anchor of Object.values(scopedOrdinaryResult.citations)) {
                ordinaryScopedSources.push({
                  ...(anchor.knowledgeBaseId ? { knowledgeBaseId: anchor.knowledgeBaseId } : {}),
                  ...(anchor.documentId ? { documentId: anchor.documentId } : {}),
                  ...(anchor.documentVersion ? { documentVersion: anchor.documentVersion } : {}),
                });
              }
            }
            for (const faq of scopedOrdinaryResult.adoptedFaqs) {
              ordinaryFaqIds.push(faq.faqId);
              ordinaryScopedSources.push({
                knowledgeBaseId: faq.knowledgeBaseId,
                faqId: faq.faqId,
              });
            }
          }
          // 自动范围冲突 FAQ 候选已注入送模上下文，必须同步登记来源依赖、签发私库凭据并隔离长期记忆（ADR-0106）
          for (const faq of autoScopeCompetingFaqs) {
            ordinaryFaqIds.push(faq.faqId);
            ordinaryScopedSources.push({
              knowledgeBaseId: faq.knowledgeBaseId,
              faqId: faq.faqId,
            });
          }
          const combinedSources = [...toolSources, ...ordinaryScopedSources];
          const usedPrivateKnowledge =
            toolUsedPrivate ||
            autoScopeCompetingFaqs.length > 0 ||
            Boolean(!agent && scopedOrdinaryResult?.kind === 'generate_with_evidence' && scopedOrdinaryResult.usedPrivateKnowledge);
          const usedFaq = ordinaryFaqIds.length > 0;
          const derivedFromMessageIds = historyAudit.historicalMessageIds;
          const derivedFromPrivateKnowledge = derivedFromMessageIds.length > 0;
          const mode: HistorySourceProofMode =
            usedPrivateKnowledge || combinedSources.length > 0
              ? 'kb_grounded'
              : derivedFromPrivateKnowledge
                ? 'derived'
                : 'no_kb';
          const assistantMessageId =
            fact.sourceProof?.messageId ?? `${requestId}-assistant`;
          const sourceProof =
            fact.sourceProof ??
            signHistorySourceProof({
              userId: user.id,
              conversationId,
              messageId: assistantMessageId,
              content: fact.outputText ?? '',
              mode,
              sources: combinedSources,
              ...(ordinaryFaqIds.length > 0 ? { faqIds: ordinaryFaqIds } : {}),
              ...(derivedFromPrivateKnowledge ? { derivedFromMessageIds } : {}),
            });

          // 登记直接与派生来源依赖（用于跨会话历史拦截、记忆隔离与删除失效传播）
          if (mode === 'kb_grounded' || mode === 'derived') {
            const depsToRegister: RegisterKnowledgeSourceDependencyInput[] = [];
            const consumerType = mode === 'derived' ? 'derived_message' : 'chat_message';
            for (const src of combinedSources) {
              depsToRegister.push({
                userId: user.id,
                consumerType,
                consumerId: assistantMessageId,
                sourceKnowledgeBaseId: src.knowledgeBaseId ?? null,
                sourceDocumentId: src.documentId ?? null,
                sourceDocumentVersion: src.documentVersion ?? null,
                sourceFaqId: src.faqId ?? null,
              });
            }
            for (const parentMsgId of derivedFromMessageIds) {
              depsToRegister.push({
                userId: user.id,
                consumerType: 'derived_message',
                consumerId: assistantMessageId,
                parentConsumerType: 'chat_message',
                parentConsumerId: parentMsgId,
              });
            }
            if (depsToRegister.length > 0) {
              try {
                await registerKnowledgeSourceDependencies(depsToRegister);
              } catch (depErr) {
                console.warn('[chat] 登记回答来源依赖失败（容错不阻断）', {
                  errorId,
                  error: depErr,
                });
              }
            }
          }

          const ordinaryEvidenceGap =
            !agent &&
            scopedOrdinaryResult?.kind === 'generate_with_evidence' &&
            scopedOrdinaryResult.hasFailureGap
              ? {
                  partial: true,
                  ...(scopedOrdinaryResult.missingSummary
                    ? { missingSummary: scopedOrdinaryResult.missingSummary }
                    : {}),
                }
              : undefined;
          const ordinaryRetrievalUsage =
            !agent && scopedOrdinaryResult?.kind === 'generate_with_evidence'
              ? scopedOrdinaryResult.retrievalEvent.retrievalUsage
              : !agent
                ? autoScopeRetrievalEvent?.retrievalUsage
                : undefined;

          const enrichedFact: StreamCompletionFact = {
            ...fact,
            sourceProof,
            ...(fact.evidenceGap ?? ordinaryEvidenceGap
              ? { evidenceGap: fact.evidenceGap ?? ordinaryEvidenceGap }
              : {}),
            ...(fact.retrievalUsage ?? ordinaryRetrievalUsage
              ? { retrievalUsage: fact.retrievalUsage ?? ordinaryRetrievalUsage }
              : {}),
            memoryEligibility: {
              ...fact.memoryEligibility,
              ...(usedPrivateKnowledge ? { usedPrivateKnowledge: true } : {}),
              ...(usedFaq ? { usedFaq: true } : {}),
              ...(derivedFromPrivateKnowledge ? { derivedFromPrivateKnowledge: true } : {}),
            },
          };
          await completionLifecycle.complete(completionContext, enrichedFact);
          // 唯一公共终止事件由完成生命周期投影；调用方在 await 之后才可发出终态帧。
          return completionLifecycle.terminalEvent()!;
        } catch (error) {
          // 完成生命周期本身出现程序契约违例等异常时，仍需保证：
          // 1) 配额预留不悬空（幂等释放）；2) 一次流恰好发出一个终态帧。
          // 否则 adapter 的上报回调抛错会让消费端落入 EOF 截断分支。
          const reason = error instanceof Error ? error.message : String(error);
          console.warn('[chat] 完成生命周期异常，按失败终态兜底', { errorId, error });
          try {
            await session?.release({ reason: '完成生命周期异常兜底释放', meterType: 'tokens' });
            session = null;
          } catch (releaseError) {
            console.warn('[chat] 完成生命周期异常时释放预留失败', { errorId, error: releaseError });
          }
          return {
            type: 'stream_end',
            outcome: 'failed',
            error: reason || '生成失败，请重试',
          };
        }
      };

      // 6. 分流：agent 走多步自主循环编排，其余委派适配器（adapter 只产流）
      let stream: ReadableStream<Uint8Array>;
      if (agentBudget && agentScope) {
        const run = runRegistry.start({
          userId: user.id,
          conversationId: conversationId ?? '',
        });
        if (!run) {
          // 工单 06 会把守卫前移到配额预留之前；此处先释放预留并明确拒绝
          try {
            await reservedSession.release({
              reason: '活跃智能体任务过多',
              meterType: 'tokens',
            });
            session = null;
          } catch (error) {
            console.warn('[chat] 活跃任务过载时释放预留失败', { errorId, error });
          }
          return jsonResponse(
            { error: '当前任务过多，请稍后再试', code: 'AGENT_RUN_OVERLOADED', errorId },
            503
          );
        }

        // ADR-0074：LiveRun 终态由完成事实裁决给出，传输层不再从字节反解。
        // Agent 专用的完成回调在完成生命周期闭环后记录终态，供泵在流结束时读取。
        let agentTerminalStatus: RunTerminalStatus | undefined;
        const agentOnFinish = async (fact: StreamCompletionFact): Promise<ChatStreamTerminalEvent> => {
          const terminal = await onFinish(fact);
          agentTerminalStatus = mapTerminalOutcomeToLiveRunStatus(terminal.outcome);
          return terminal;
        };

        const agentStream = runAgent({
          userId: user.id,
          provider: effectiveProvider,
          model: modelName,
          messages: sanitizedMessages,
          // 决策步上限与预算基准解耦（4,096 tokens），同时受总预留输出限额动态封顶
          stepOutputLimit: resolveDecisionStepOutputLimit(reservedSession.outputLimit),
          totalOutputLimit: reservedSession.outputLimit,
          // 收尾步上限：深度调研放宽至 12288（ADR-0103，配合提示词精炼篇幅防万字报告撞 8192 截断），
          // 其余模式保持 8192；实际执行时还受 runner 内会话剩余预留额度动态封顶
          summaryOutputLimit:
            activeCapabilityPack?.key === 'deep-research'
              ? AGENT_RESEARCH_SUMMARY_OUTPUT_LIMIT
              : AGENT_SUMMARY_OUTPUT_LIMIT,
          maxSteps: agentBudget.steps,
          // 深度调研放宽全局工具调用预算至 24 次（常规决策轮数仍由 maxSteps 封顶，ADR-0103）
          ...(activeCapabilityPack?.key === 'deep-research'
            ? { maxToolCallsTotal: AGENT_RESEARCH_MAX_TOOL_CALLS_TOTAL }
            : {}),
          runTimeBudgetMs: config.agentRunTimeBudgetMs,
          // 执行信号来自 LiveRun：HTTP 请求断开不再等于任务结束（ADR-0061）
          signal: run.controller.signal,
          errorId,
          runtime: agentScope,
          capabilityPack: activeCapabilityPack?.key,
          disabledToolKeys: isResearchFollowUp ? [] : disabledToolKeys,
          mentionedToolNames: isResearchFollowUp ? [] : mentionedToolNames,
          thinking,
          trace: agentTrace ?? undefined,
          artifactContextPrompt: artifactResolution?.text,
          ...(isResearchFollowUp
            ? {
                researchFollowUp: true,
                researchFollowUpPatchInPlace: artifactResolution?.mode === 'full',
                enablePlanning: false,
                disableEvaluator: true,
                maxToolCallsTotal: 12,
                summaryOutputLimit: AGENT_SUMMARY_OUTPUT_LIMIT,
              }
            : {}),
          feishuPushSource,
          connectorSourceContext: { artifactContext },
          approvalScope,
          ...(authorizedKnowledgeScope ? { authorizedKnowledgeScope } : {}),
          ...(approvalResume && verifiedResume
            ? {
                resume: {
                  callId: approvalResume.callId,
                  toolName: approvalResume.toolName,
                  params: verifiedResume.effectiveParams,
                  // 终态标志由服务端凭证签发时锁定，经验签读回；客户端无从传入
                  hasPendingSteps: verifiedResume.hasPendingSteps,
                },
                // 恢复请求沿用前端已有计划，不重新规划、不重复下发 plan_created
                enablePlanning: false,
              }
            : {}),
          onFinish: agentOnFinish,
        });

        // 泵与响应解耦：客户端断开后继续执行并写满事件日志（此后连接生命周期交由 runAgent 负责）
        // 运行时所有权已在 runAgent 入口一次性交接（ADR-0073），此处不再重复释放
        pumpRunStream(agentStream, run, () => agentTerminalStatus);
        stream = createRunSubscriptionStream({
          registry: runRegistry,
          runId: run.runId,
          userId: user.id,
          resumed: false,
        });
      } else {
        const adapter = config.getAdapter(effectiveProvider);
        stream = await adapter.stream({
          userId: user.id,
          provider: effectiveProvider,
          model: modelName,
          messages: modelMessagesForOrdinary,
          outputLimit: reservedSession.outputLimit,
          signal: req.signal,
          errorId,
          thinking,
          onFinish,
        });
      }

      console.log('[chat] 流开始', {
        userId: user.id, provider: effectiveProvider, model: modelName, agent,
        duration: `${Date.now() - startTime}ms`,
      });

      const outputStream =
        prefixEvents.length > 0
          ? prependChatStreamEvents(stream, prefixEvents)
          : stream;

      return createSseResponse(
        outputStream,
        agentFallback
          ? {
              'x-agent-fallback': 'true',
              'x-agent-fallback-reason': encodeURIComponent(agentFallbackReason),
            }
          : undefined
      );

    } catch (error) {
      // 流尚未开始（豆包文件未就绪、上游 401/429、适配器初始化失败等）：
      // 释放预留额度，避免 reservation 永久泄漏。
      // 响应已发出后的错误由 onFinish → QuotaSession.finalize 在流内结算/释放，不会走到这里。
      if (session) {
        await session.release({
          reason: error instanceof Error ? error.message : '聊天请求失败',
          meterType: 'tokens',
        });
      }
      return handleError(error, errorId, startTime);
    } finally {
      // 准入期若未把运行时所有权交接给执行期（额度不足、验签拒绝、活跃冲突、容量不足、
      // 预留失败或任何提前 return/catch），由 scope 幂等释放连接，防止连接泄漏；
      // 已交接的请求在此处释放为空操作，连接只由执行期终态释放（ADR-0073 §3 单 owner）。
      if (agentScope) {
        await agentScope.release().catch((disposeError) => {
          console.warn('[chat] 提前退出释放运行时连接失败', { errorId, disposeError });
        });
      }
    }
  };
}

// ==================== 内部工具函数 ====================

function createErrorId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 从工具调用审计记录中提取最小知识库来源定位信息与私库使用标记（ADR-0106） */
function extractKnowledgeSourcesFromToolCalls(
  toolCalls: StreamCompletionFact['toolCalls']
): { sources: HistorySourceLocator[]; usedPrivateKnowledge: boolean } {
  if (!toolCalls || toolCalls.length === 0) {
    return { sources: [], usedPrivateKnowledge: false };
  }
  let usedPrivateKnowledge = false;
  const seen = new Set<string>();
  const sources: HistorySourceLocator[] = [];
  for (const tc of toolCalls) {
    if (tc.name === 'knowledge_search' || tc.name === 'knowledge_outline') {
      usedPrivateKnowledge = true;
    }
    if (tc.citations && typeof tc.citations === 'object') {
      for (const raw of Object.values(tc.citations)) {
        if (!raw || typeof raw !== 'object') continue;
        const c = raw as Record<string, unknown>;
        const locator: HistorySourceLocator = {};
        if (typeof c.knowledgeBaseId === 'string' && c.knowledgeBaseId.trim()) {
          locator.knowledgeBaseId = c.knowledgeBaseId.trim();
        }
        if (typeof c.documentId === 'string' && c.documentId.trim()) {
          locator.documentId = c.documentId.trim();
        }
        if (
          typeof c.documentVersion === 'number' &&
          Number.isInteger(c.documentVersion) &&
          c.documentVersion >= 1
        ) {
          locator.documentVersion = c.documentVersion;
        }
        if (typeof c.faqId === 'string' && c.faqId.trim()) {
          locator.faqId = c.faqId.trim();
        }
        if (!locator.knowledgeBaseId && !locator.documentId && !locator.faqId) continue;
        usedPrivateKnowledge = true;
        const key = `${locator.knowledgeBaseId ?? ''}|${locator.documentId ?? ''}|${locator.documentVersion ?? ''}|${locator.faqId ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sources.push(locator);
      }
    }
  }
  return { sources, usedPrivateKnowledge };
}

function jsonResponse(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function checkRateLimit(userId: string, errorId: string): Promise<void> {
  try {
    const rateLimiter = getRateLimiter();
    const result = await rateLimiter.check(userId);
    if (!result.allowed) {
      throw new RateLimitError(result.remaining, result.reset);
    }
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    // 限流设施故障不阻断对话，但必须留痕（限流器内部按 fail-open 放行）
    logger.warn('[chat] 限流检查异常，已放行请求', {
      errorId,
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function handleError(error: unknown, errorId: string, startTime: number): Response {
  const duration = Date.now() - startTime;

  console.error('[chat] 请求错误:', {
    errorId,
    duration: `${duration}ms`,
    error: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });

  // 限流
  if (error instanceof RateLimitError) {
    return new Response(
      JSON.stringify({ error: '请求过于频繁，请稍后再试', errorId, retryAfter: 60 }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': String(error.remaining),
          'X-RateLimit-Reset': String(error.reset),
          'Retry-After': '60',
        },
      }
    );
  }

  // 认证错误
  if (error instanceof AuthError) {
    return jsonResponse(
      { error: error.message, errorId },
      error.code === 'FORBIDDEN' ? 403 : 401
    );
  }

  // 审批被拒绝（ADR-0041）：文案本身就是给用户的下一步指引
  if (error instanceof ApprovalRejectedError) {
    return jsonResponse({ error: error.message, errorId }, error.status);
  }

  // 准入守卫拒绝（ADR-0073 / ADR-0061）：同会话已有活跃任务或运行容量已满，
  // 两者都在配额预留之前判定，不产生扣费。
  if (error instanceof AgentAdmissionConflictError) {
    return jsonResponse(
      {
        error: error.message,
        code: 'RUN_IN_PROGRESS',
        errorId,
        ...(error.runId ? { runId: error.runId } : {}),
      },
      409
    );
  }
  if (error instanceof AgentAdmissionOverloadedError) {
    return jsonResponse(
      { error: error.message, code: error.code, errorId },
      503
    );
  }
  if (error instanceof AgentMentionedToolUnavailableError) {
    return jsonResponse(
      {
        error: error.message,
        code: 'MENTIONED_TOOL_UNAVAILABLE',
        missingTools: error.missingTools,
        errorId,
      },
      400
    );
  }

  // 计费错误
  if (error instanceof BillingError) {
    return billingErrorResponse(error, 402);
  }

  // 提供方客户端错误（适配器已翻译为统一异常，status 直透客户端）
  if (error instanceof ProviderClientError) {
    return jsonResponse({ error: error.message, errorId }, error.status);
  }

  // 通用 Error
  if (error instanceof Error) {
    if (error.message.includes('Missing') || error.message.includes('未设置'))
      return jsonResponse({ error: '服务配置错误，请联系管理员', errorId }, 500);
    if (error.message.includes('timeout') || error.message.includes('超时'))
      return jsonResponse({ error: '请求超时，请稍后重试', errorId }, 504);
    if (error.message.includes('fetch') || error.message.includes('network'))
      return jsonResponse({ error: '网络连接失败，请检查网络后重试', errorId }, 503);
  }

  return jsonResponse({ error: '服务暂时不可用，请稍后重试', errorId }, 500);
}

class RateLimitError extends Error {
  constructor(
    public remaining: number,
    public reset: number
  ) {
    super('请求过于频繁');
    this.name = 'RateLimitError';
  }
}
