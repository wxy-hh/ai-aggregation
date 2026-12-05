/**
 * 聊天路由处理器工厂
 *
 * 参照 destiny 报告工厂的 createReportHandler 模式，
 * 将鉴权、限流、配额、错误处理统一在此，provider 差异委派给适配器。
 */

import type { ProviderName } from '@repo/providers';
import type { ChatStreamTerminalEvent } from '@repo/shared';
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
import { getAvailableQuota } from '@/lib/billing/quota-service';
import { estimateTextTokens, getCapabilityPack, resolveArtifactContext, parseChatRequestBody, type WireMessage } from '@repo/shared';
import {
  AGENT_MIN_STEPS,
  AGENT_MODEL,
  AGENT_PROVIDER,
  AGENT_SUMMARY_OUTPUT_LIMIT,
  fullAgentStepBudget,
  resolveAgentStepBudget,
  type AgentStepBudget,
} from './agent/agent-config';
import { type UserWebhookTool } from '@repo/db';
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
import { createAgentRuntimeContext, type AgentRuntimeContext, type AgentRuntimeContextOptions } from './agent/runtime-context';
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
  verifyApprovalToken,
} from '@/lib/agent/approval-token';
import { createRootTrace, type ObservabilityTrace } from '@/lib/observability/langfuse-client';
import {
  ChatCompletionLifecycle,
  declareNoSettlementCompletion,
  type ChatCompletionContext,
} from './completion';
import { checkAgentEnvironment } from './agent-probe';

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
  faqMatchPolicy?: { match: (facts: FaqMatchFacts) => Promise<KnowledgeFaqMatchDecision> };
}

export function createChatHandler(config: ChatHandlerConfig) {
  return async function POST(req: Request) {
    const errorId = createErrorId();
    const startTime = Date.now();
    // 提升到 try 外：初始化/适配器启动失败时也需释放预留与运行时连接
    let session: QuotaSession | null = null;
    let agentRuntime: AgentRuntimeContext | null = null;
    let runtimeHandedOffToRunner = false;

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
        thinking,
        conversationId,
        turnId,
        artifactContext,
        approvalResume,
        approvalScope,
      } = parsed.body;

      // 智能体环境探针检测（ADR-0060）：若启用探针则前置校验凭据与可用配额
      let agent = rawAgent;
      let agentFallback = false;
      let agentFallbackReason = '';

      if (agent && config.checkAgentEnvironment) {
        let availableQuota: number | undefined;
        try {
          availableQuota = await getAvailableQuota(user.id);
        } catch (error) {
          console.warn('[chat] 余额预检读取异常', { errorId, userId: user.id, error });
        }

        const probeResult = config.checkAgentEnvironment({ availableQuota });
        if (probeResult.fallback) {
          console.warn('[chat] 智能体环境探针触发自动优雅降级', {
            errorId,
            userId: user.id,
            reason: probeResult.reason,
          });
          agent = false;
          agentFallback = true;
          agentFallbackReason = probeResult.reason || '已自动切换为极速对话';
        }
      }

      // 场景能力包（ADR-0014 / 工单 01）：契约已在 agent 门控内完成形状归一，此处只取解析结果
      const activeCapabilityPack = agent ? getCapabilityPack(capabilityPack) : undefined;
      // 产物上下文注入（ADR-0037 §4）：仅 agent 模式；服务端复核长度与标题结构，不信任客户端
      // 注入文本只追加到当次系统提示词，不写入消息历史；其字符数以一条估算专用伪消息计入输入估算
      const artifactResolution = agent ? resolveArtifactContext(artifactContext) : null;
      const billingMessages: WireMessage[] = artifactResolution
        ? [...messages, { role: 'system', content: artifactResolution.text }]
        : messages;

      // 请求幂等标识与生效提供方/模型在合规拦截之前即可确定：
      // 无计费短路也要经完成生命周期声明唯一完成事实（ADR-0074），需要这些上下文。
      const requestId = getBillingRequestId(req, rawBody as Record<string, unknown>);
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

      // 3.5 FAQ 极高置信度前置强短路检测 (ADR-0027 / ADR-0055)
      // 场景资格与阈值裁决统一由 KnowledgeFaq 匹配政策 module 拥有；本层只投影
      // ChatRequestContract 已解析的事实并按判别结果分流。
      const lastUserMsg = messages[messages.length - 1];
      const faqPolicy = config.faqMatchPolicy ?? knowledgeFaqMatchPolicy;
      const faqFacts: FaqMatchFacts = {
        form: 'direct-answer',
        userId: user.id,
        query: typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '',
        agent,
        chatScene,
        hasReservation: Boolean(reservationId),
        currentMessage:
          lastUserMsg && lastUserMsg.role === 'user' ? lastUserMsg : null,
      };
      // FaqMatchingFallback 路由侧防御：政策 module 自身保证选库/向量化/候选查询异常
      // 降级为未命中；此处再兜住契约违例等 module 级异常，确保 FAQ 故障不阻断主聊天。
      let faqDecision: KnowledgeFaqMatchDecision = { kind: 'no-match', reason: 'lookup-failed' };
      try {
        faqDecision = await faqPolicy.match(faqFacts);
      } catch (faqError) {
        console.warn('[chat] FAQ 前置短路异常，按无 FAQ 降级', { errorId, error: faqError });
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
        const terminal = await declareNoSettlementCompletion({
          userId: user.id,
          requestId,
          errorId,
          effectiveProvider,
          modelName,
          messages,
          outputText: faqText,
        });
        const stream = createFaqShortCircuitStream(faqDecision.faq, terminal);
        return createSseResponse(stream);
      }

      // 4. 配额管理：QuotaSession 统一 reserve → finalize（评审 C1 唯一决策表）
      // agent 模式：计算可负担步数，按实际步数预留；不足下限拒绝；预检失败兜底满配
      // （步数 ↔ token 的换算唯一出处是 agent-config 的 resolveAgentStepBudget）
      let agentBudget: AgentStepBudget | null = null;
      // agent 运行时上下文：工具装配与调次统计全部内聚在运行时内部（Candidate 04 / ADR-0011），
      // 路由层只负责创建它并把 userId 交给它
      let agentTrace: ObservabilityTrace | null = null;
      let verifiedResume: { nonce: string } | null = null;
      if (agent) {
        let affordable;
        try {
          affordable = resolveAgentStepBudget(
            await getAvailableQuota(user.id),
            estimateTextTokens(billingMessages),
            activeCapabilityPack?.maxSteps
          );
        } catch (error) {
          console.warn('[chat] 余额预检异常，按满配步数尝试预留', {
            errorId,
            userId: user.id,
            error: error instanceof Error ? error.message : String(error),
          });
          affordable = null;
        }

        if (affordable && affordable.steps < AGENT_MIN_STEPS) {
          throw new BillingError('QUOTA_INSUFFICIENT', '当前额度不足以处理本次对话', {
            requestId,
          });
        }
        agentBudget = affordable ?? fullAgentStepBudget(activeCapabilityPack?.maxSteps);

        // 创建运行时上下文：按需加载用户 Webhook / MCP 工具并依据能力包白名单严格收敛内置工具
        agentRuntime = await createAgentRuntimeContext({
          userId: user.id,
          errorId,
          loadUserTools: config.getUserTools,
          loadMcpServers: config.getMcpServers,
          createMcpClient: config.createMcpClient,
          mcpClientOptions: config.mcpClientOptions,
          mcpCallAudit: config.mcpCallAudit,
          capabilityPack: activeCapabilityPack?.key,
          disabledToolKeys,
        });

        // 审批恢复验签（ADR-0041 §4）：先验签名/绑定/有效期，再确认工具仍可用；
        // 都在预留额度之前完成，被拒绝的恢复请求不产生任何扣费。
        if (approvalResume) {
          // 工具已停用、删除或不再需要审批：没有可绑定的工具身份，直接视为不可用
          const resumeApproval = agentRuntime.registry.get(approvalResume.toolName)?.approval;
          if (!resumeApproval) {
            throw new ApprovalRejectedError('tool_unavailable');
          }
          // 工具 ID、目标域名与 MCP 配置指纹全部取自当前服务端配置与快照，不接受请求体传入；
          // 修改 URL / 鉴权 / 刷新 Schema / 停用 Server / 改策略后旧凭证一律失效
          verifiedResume = verifyApprovalToken(approvalResume.token, {
            userId: user.id,
            scope: approvalScope,
            toolName: approvalResume.toolName,
            toolId: resumeApproval.toolId,
            host: resumeApproval.host,
            params: approvalResume.params,
            ...(resumeApproval.mcp
              ? {
                  mcp: {
                    serverId: resumeApproval.mcp.serverId,
                    snapshotVersion: resumeApproval.mcp.snapshotVersion,
                    configFingerprint: resumeApproval.mcp.configFingerprint,
                  },
                }
              : {}),
          });
        }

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

      // 并发与过载守卫（ADR-0061 / 工单 06）：必须在配额预留之前拒绝
      const runRegistry = config.runRegistry ?? getDefaultRunRegistry();
      if (agent && conversationId) {
        const activeRun = runRegistry.getActiveByConversation(conversationId);
        if (activeRun) {
          return jsonResponse(
            {
              error: '当前任务仍在执行，请先停止或等待完成',
              code: 'RUN_IN_PROGRESS',
              errorId,
              ...(activeRun.userId === user.id ? { runId: activeRun.runId } : {}),
            },
            409
          );
        }
      }
      if (agent && !runRegistry.hasCapacity()) {
        return jsonResponse(
          { error: '当前任务过多，请稍后再试', code: 'AGENT_RUN_OVERLOADED', errorId },
          503
        );
      }

      const reservedSession = await QuotaSession.reserve({
        userId: user.id,
        requestId,
        feature: agent ? 'chat-agent' : 'chat',
        provider: effectiveProvider,
        model: modelName,
        messages: billingMessages,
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
          await completionLifecycle.complete(completionContext, fact);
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
      if (agentBudget && agentRuntime) {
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
          messages,
          // 单步上限 = 预留总量 / 实际步数，保证各步之和不超过预留
          stepOutputLimit: Math.max(
            1,
            Math.floor(reservedSession.outputLimit / agentBudget.steps)
          ),
          // 收尾步上限：在总预留限额与模型单次最大输出（8192）之间取合规值，确保长文研报不被截断
          summaryOutputLimit: Math.min(
            AGENT_SUMMARY_OUTPUT_LIMIT,
            Math.max(
              Math.floor(reservedSession.outputLimit / agentBudget.steps),
              reservedSession.outputLimit
            )
          ),
          maxSteps: agentBudget.steps,
          runTimeBudgetMs: config.agentRunTimeBudgetMs,
          // 执行信号来自 LiveRun：HTTP 请求断开不再等于任务结束（ADR-0061）
          signal: run.controller.signal,
          errorId,
          runtime: agentRuntime,
          capabilityPack: activeCapabilityPack?.key,
          disabledToolKeys,
          thinking,
          trace: agentTrace ?? undefined,
          artifactContextPrompt: artifactResolution?.text,
          approvalScope,
          ...(approvalResume && verifiedResume
            ? {
                resume: {
                  callId: approvalResume.callId,
                  toolName: approvalResume.toolName,
                  params: approvalResume.params,
                },
                // 恢复请求沿用前端已有计划，不重新规划、不重复下发 plan_created
                enablePlanning: false,
              }
            : {}),
          onFinish: agentOnFinish,
        });

        // 泵与响应解耦：客户端断开后继续执行并写满事件日志（此后连接生命周期交由 runAgent 负责）
        runtimeHandedOffToRunner = true;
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
          messages,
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

      return createSseResponse(
        stream,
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
      // 若运行时已创建但未进入 runAgent（验签拒绝、额度不足、活跃冲突、容量不足、预留失败或任何提前 return/catch），
      // 必须在这里幂等释放连接，防止连接泄漏。
      if (agentRuntime && !runtimeHandedOffToRunner) {
        await agentRuntime.dispose?.().catch((disposeError) => {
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
