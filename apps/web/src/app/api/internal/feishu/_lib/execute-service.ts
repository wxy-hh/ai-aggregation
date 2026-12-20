/**
 * 飞书内网 Agent 流式执行编排服务（ADR-0012 / ADR-0041 / ADR-0082 / ADR-0088 / ADR-0093 / ADR-0094）
 *
 * - 复用 getDefaultToolRegistry() 并在请求级克隆包装 `image_generate`，
 *   无需改动 agent-runner.ts 核心循环即可精确捕获每张生图的 prompt/size/url/error；
 * - 默认放开用户在 `/tools` 配置并启用的 Webhook / MCP 外部工具挂载，写操作自动触发审批暂停；
 * - 完整复用 admitAgentRequest（审批验签）、QuotaSession（先预留后消耗凭证）、RunRegistry（3 并发）、runAgent（含 Fast Finish）、ChatCompletionLifecycle；
 * - 低余额或并发超限严格返回错误，绝不降级无检索裸聊（ADR-0012）。
 */

import { randomUUID } from 'node:crypto';
import {
  appendChannelConversationTurn,
  getUserChannelConversationWithMessages,
  prisma,
  recordChannelPendingUserTurn,
  type ChannelDbClient,
  type Prisma,
} from '@repo/db';
import {
  formatFeishuPlainCopyText,
  type Artifact,
  type ArtifactType,
  type ChatStreamToolApproval,
  type FeishuApprovalExecutionReceipt,
  type FeishuImageMeta,
  type FeishuInternalExecuteRequest,
  type FeishuInternalExecuteStreamEvent,
} from '@repo/shared';
import { ApprovalRejectedError, consumeApprovalToken } from '@/lib/agent/approval-token';
import { createToolRegistry, type ToolRegistry } from '@/lib/agent/registry';
import { BillingError } from '@/lib/billing/billing-errors';
import { QuotaSession } from '@/lib/billing/quota-session';
import { resolveFeishuPushTitle } from '@/lib/webhook/feishu-digest';
import { getDefaultToolRegistry } from '@/app/api/chat/_lib/agent/tools';
import {
  AGENT_MODEL,
  AGENT_PROVIDER,
  AGENT_SUMMARY_OUTPUT_LIMIT,
  resolveDecisionStepOutputLimit,
} from '@/app/api/chat/_lib/agent/agent-config';
import { runAgent } from '@/app/api/chat/_lib/agent/agent-runner';
import { getDefaultRunRegistry, type RunRegistry } from '@/app/api/chat/_lib/agent/run-registry';
import {
  admitAgentRequest,
  AgentAdmissionConflictError,
  AgentAdmissionOverloadedError,
} from '@/app/api/chat/_lib/agent-admission';
import { ChatCompletionLifecycle, type ChatCompletionContext } from '@/app/api/chat/_lib/completion';
import type { StreamCompletionFact } from '@/app/api/chat/_lib/types';

export interface ExecuteFeishuAgentDeps {
  db?: ChannelDbClient;
  runRegistry?: RunRegistry;
  baseRegistry?: ToolRegistry;
  admitAgentFn?: typeof admitAgentRequest;
  reserveQuotaFn?: typeof QuotaSession.reserve;
  consumeApprovalTokenFn?: typeof consumeApprovalToken;
  runAgentFn?: typeof runAgent;
  appendTurnFn?: typeof appendChannelConversationTurn;
  recordPendingUserTurnFn?: typeof recordChannelPendingUserTurn;
}

export class FeishuExecutionRejectedError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'FeishuExecutionRejectedError';
  }
}

const MAX_FEISHU_BUBBLE_CHARS = 6000;

/** 飞书渠道专属系统提示词：高效规划检索与生图步数、禁止虚构配图与 DSML 协议泄漏、外部写操作如实交由审批 */
const FEISHU_CHANNEL_SYSTEM_PROMPT = `【飞书终端输出与工具协同规范】：
1. 当用户同时要求「查知识库/资料」与「配图/画图」时，必须在决策阶段高效分配步数：第 1 轮直接用 knowledge_search 传入精准关键词检索（无需先调 knowledge_outline，也严禁使用 query="*" 等空通配词浪费步数），拿到核心素材后，第 2 轮立即并行调用 image_generate 生成所需配图（单次最多 3 张，入参为 prompt 与 size，可选 1024x1024 / 1024x768 / 1024x576 / 768x1024，不要传 aspect_ratio）。
2. 严禁虚构配图状态，严禁在正文中输出 <｜DSML｜...>、<|DSML|...> 或任何 XML 工具调用标记；只有当 image_generate 工具真实执行并返回成功结果后，才可在文案中提及配图已生成；若未调用或生图失败，请完整交付文字内容并在文末如实说明。
3. 你的回答会直接渲染为飞书图文一体卡片（不是桌面网页端）。严禁在正文前写「两张配图已生成…下面是整理好的文稿，可直接复制转发」等重复元叙述寒暄，也严禁只输出「已整理在右侧工作台」而省略正文；若使用了 <artifact> 标签产出长文，请把完整排版正文直接写在 <artifact> 内，标签外仅用 1 句核心结论导语即可。
4. 若用户的请求涉及调用已启用的外部 Webhook 或 MCP 写工具，请直接发起对应的工具调用（系统会自动向用户推送飞书确认卡片），严禁在未收到真实成功返回前声称「已发送」「已推送」或「已写入」。
5. 当用户问某个知识库里有哪些文档（例如「飞书笔记里有哪些文档」「工程文档都存了什么」）时，必须调用 knowledge_outline 并把库名放进 knowledgeBaseName 参数（knowledgeBaseId 只接受 ID）；严禁把库名当作检索关键词去 knowledge_search——库名与文档名都不在文档正文里，那样检索必然零命中，最后只能给出「没有这个分类」的错误结论。`;

/** 剔除模型偶发泄漏的 DSML 工具调用原始文本（二道防线，优先匹配外层 calls/invoke 闭合块） */
function stripLeakedDsmlMarkup(raw: string): string {
  return raw
    .replace(/<[|｜\s]*DSML[|｜\s]*(?:function_)?calls[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*(?:function_)?calls\s*>/giu, '')
    .replace(/<[|｜\s]*DSML[|｜\s]*invoke[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*invoke\s*>/giu, '')
    .replace(/<[|｜\s]*DSML[|｜\s]*[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*[^>]*>/giu, '')
    .replace(/<[|｜\s]*DSML[\s\S]*$/giu, '')
    .trim();
}

/** 剥离寒暄前缀、Markdown 裸符号与引用脚标，产出适合飞书/微信一键复制的纯净纯文本 */
function buildCleanFeishuBubbleText(rawText: string): string {
  return formatFeishuPlainCopyText(rawText, MAX_FEISHU_BUBBLE_CHARS);
}

/** 将最终文本与捕获的 Artifact 产物正文合并为飞书可直读交付全文 */
function buildFeishuDeliverableText(finalText: string, artifacts: Artifact[]): string {
  const cleanedLead = finalText
    .replace(
      /[，。！？\s]*(?:以上|完整)?(?:图文)?(?:文档|报告|内容|正文|文章|产物)?已整理在右侧工作台[。！]?/gu,
      ''
    )
    .replace(/[，。！？\s]*您可以在?右侧(?:工作台)?(?:中)?查看[。！]?/gu, '')
    .trim();

  const artifactBlocks = artifacts
    .filter((a) => a.content.trim().length > 0)
    .map((a) => {
      const body = a.content.trim();
      if (a.title && !/^#{1,2}\s/.test(body)) {
        return `## ${a.title}\n\n${body}`;
      }
      return body;
    });

  if (artifactBlocks.length === 0) {
    return cleanedLead || finalText.trim();
  }

  // 有结构化 Artifact 时直接交付完整产物，避免把聊天框寒暄与配图说明拼到正文前面
  return artifactBlocks.join('\n\n---\n\n');
}

/** 从 SSE 数据流提取 JSON 帧并回调事件（兼容分片传输与 :ping 注释行） */
async function consumeSseEvents(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: Record<string, unknown>) => Promise<void> | void
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const drainBuffer = async (flushAll: boolean) => {
    const frames = buffer.split('\n\n');
    buffer = flushAll ? '' : frames.pop()!;

    for (const frame of frames) {
      const lines = frame.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonPart = trimmed.slice(5).trim();
        if (jsonPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonPart) as Record<string, unknown>;
          await onEvent(parsed);
        } catch {
          // 忽略非 JSON 心跳或残片
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      await drainBuffer(true);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    await drainBuffer(false);
  }
}

/** 包装基础工具注册表，观察 image_generate 调用原始入参及出图结果 */
function createInstrumentedToolRegistry(
  sourceRegistry: ToolRegistry,
  onImageGenerated: (meta: FeishuImageMeta) => void,
  onImageFailed: (meta: FeishuImageMeta) => void
): ToolRegistry {
  let nextImageIndex = 1;
  const wrappedSpecs = sourceRegistry.list().map((spec) => {
    if (spec.name !== 'image_generate') {
      return spec;
    }
    return {
      ...spec,
      execute: async (
        args: unknown,
        ctx: Parameters<typeof spec.execute>[1]
      ) => {
        const currentIndex = nextImageIndex++;
        const parsedArgs = (args && typeof args === 'object' ? args : {}) as {
          prompt?: string;
          size?: string;
        };
        const prompt = typeof parsedArgs.prompt === 'string' ? parsedArgs.prompt : '';
        const size = typeof parsedArgs.size === 'string' ? parsedArgs.size : '1024x1024';

        try {
          const outcome = await spec.execute(args, ctx);
          if (outcome.ok && outcome.attachment?.kind === 'image' && outcome.attachment.url) {
            onImageGenerated({
              index: currentIndex,
              prompt,
              size,
              status: 'succeeded',
              url: outcome.attachment.url,
              retryCount: 0,
            });
          } else {
            onImageFailed({
              index: currentIndex,
              prompt,
              size,
              status: 'failed',
              error: outcome.summaryForDisplay || '图片生成未返回有效结果',
              retryCount: 0,
            });
          }
          return outcome;
        } catch (err) {
          onImageFailed({
            index: currentIndex,
            prompt,
            size,
            status: 'failed',
            error: err instanceof Error ? err.message : '图片生成服务暂不可用',
            retryCount: 0,
          });
          throw err;
        }
      },
    };
  });

  return createToolRegistry(wrappedSpecs);
}

const MAX_PRIOR_HISTORY_MESSAGES = 12;
const MAX_PRIOR_MESSAGE_CHARS = 6000;

interface LoadedPriorChannelContext {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  latestArtifact: { title: string; content: string } | null;
  latestAssistantText: string | null;
  firstUserText: string | null;
}

/** 按属主查询并投影飞书会话历史消息及最新产物，供多轮续接与飞书推送摘要复用 */
async function loadPriorChannelContext(
  conversationId: string | null | undefined,
  userId: string,
  db: ChannelDbClient
): Promise<LoadedPriorChannelContext> {
  const empty: LoadedPriorChannelContext = {
    messages: [],
    latestArtifact: null,
    latestAssistantText: null,
    firstUserText: null,
  };
  if (!conversationId || !conversationId.startsWith('conv-')) {
    return empty;
  }
  const candidateDb = db as { channelConversation?: { findFirst?: unknown } };
  if (typeof candidateDb.channelConversation?.findFirst !== 'function') {
    return empty;
  }

  const record = await getUserChannelConversationWithMessages(userId, conversationId, db);
  if (!record || !Array.isArray(record.messages)) {
    return empty;
  }

  const normalized: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const msg of record.messages.slice(-MAX_PRIOR_HISTORY_MESSAGES)) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const trimmed = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!trimmed) continue;
    normalized.push({
      role: msg.role,
      content: trimmed.slice(0, MAX_PRIOR_MESSAGE_CHARS),
    });
  }

  let latestArtifact: { title: string; content: string } | null = null;
  let latestAssistantText: string | null = null;
  let firstUserText: string | null = null;

  for (const msg of record.messages) {
    if (!firstUserText && msg.role === 'user' && typeof msg.content === 'string' && msg.content.trim()) {
      firstUserText = msg.content.trim();
    }
    if (msg.role === 'assistant') {
      if (typeof msg.content === 'string' && msg.content.trim()) {
        latestAssistantText = msg.content.trim();
      }
      const rawArtifacts = Array.isArray(msg.artifacts) ? msg.artifacts : [];
      for (const art of rawArtifacts) {
        if (art && typeof art === 'object') {
          const item = art as { title?: unknown; content?: unknown };
          if (typeof item.content === 'string' && item.content.trim()) {
            latestArtifact = {
              title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : '飞书会话摘要',
              content: item.content,
            };
          }
        }
      }
    }
  }

  return {
    messages: normalized,
    latestArtifact,
    latestAssistantText,
    firstUserText,
  };
}

/** 根据已审批工具调用结果构造确定性单步中文回执（ADR-0082 Fast Finish） */
function buildFastFinishReceiptText(receipt: FeishuApprovalExecutionReceipt): string {
  const label = receipt.toolDisplayName?.trim() || receipt.toolName;
  const detail = receipt.summary?.trim();
  if (receipt.status === 'success') {
    return detail ? `已执行「${label}」：${detail}` : `已成功执行「${label}」。`;
  }
  return detail ? `执行「${label}」失败：${detail}` : `执行「${label}」未成功。`;
}

/** 构造 ADR-0088 飞书群机器人收件人正文源（优先最新产物，其次最近助手回复，最后回退当前用户输入） */
function buildChannelFeishuPushSource(input: {
  priorContext: LoadedPriorChannelContext;
  requestMessages: FeishuInternalExecuteRequest['messages'];
  userDisplayText: string;
}): { title: string; content: string } | undefined {
  const lastInputUser = [...input.requestMessages]
    .reverse()
    .find((m) => m.role === 'user' && m.content.trim());
  const firstPrompt = input.priorContext.firstUserText ?? lastInputUser?.content ?? input.userDisplayText;

  if (input.priorContext.latestArtifact) {
    return {
      title: input.priorContext.latestArtifact.title,
      content: input.priorContext.latestArtifact.content,
    };
  }
  const content =
    input.priorContext.latestAssistantText ||
    lastInputUser?.content ||
    input.userDisplayText.trim();
  if (!content.trim()) {
    return undefined;
  }
  const title = resolveFeishuPushTitle({
    content,
    firstUserPrompt: firstPrompt,
  });
  return { title, content };
}

/** 执行飞书入站 Agent 任务并返回 NDJSON 可读流 */
export async function startFeishuInternalExecute(
  payload: FeishuInternalExecuteRequest,
  signal: AbortSignal,
  {
    db = prisma,
    runRegistry = getDefaultRunRegistry(),
    baseRegistry = getDefaultToolRegistry(),
    admitAgentFn = admitAgentRequest,
    reserveQuotaFn = QuotaSession.reserve,
    consumeApprovalTokenFn = consumeApprovalToken,
    runAgentFn = runAgent,
    appendTurnFn = appendChannelConversationTurn,
    recordPendingUserTurnFn = recordChannelPendingUserTurn,
  }: ExecuteFeishuAgentDeps = {}
): Promise<ReadableStream<Uint8Array>> {
  const admitFn = admitAgentFn;
  const reserveFn = reserveQuotaFn;
  const consumeTokenFn = consumeApprovalTokenFn;

  const user = await db.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, role: true },
  });
  if (!user) {
    throw new FeishuExecutionRejectedError(404, 'USER_NOT_FOUND', '绑定用户不存在');
  }

  const errorId = `feishu_err_${randomUUID().slice(0, 8)}`;
  const requestId = `feishu_req_${randomUUID()}`;
  const effectiveConversationId = payload.conversationId?.startsWith('conv-')
    ? payload.conversationId
    : `conv-${randomUUID()}`;
  const effectiveApprovalScope =
    payload.approvalScope?.trim() || `feishu:${effectiveConversationId}`;
  const excludeExternalTools = payload.excludeExternalTools === true;

  const priorContext = await loadPriorChannelContext(payload.conversationId, user.id, db);
  let effectiveMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  if (payload.approvalResume) {
    if (payload.messages.length === 0) {
      effectiveMessages =
        priorContext.messages.length > 0
          ? [...priorContext.messages]
          : [{ role: 'user', content: payload.userDisplayText || '执行已批准操作' }];
    } else if (
      priorContext.messages.length > 0 &&
      priorContext.messages[priorContext.messages.length - 1]?.role === 'user'
    ) {
      // 审批恢复时用带媒体预处理/完整语境的本轮 user 消息替换数据库末条纯文本，避免重复喂给模型
      effectiveMessages = [...priorContext.messages.slice(0, -1), ...payload.messages];
    } else {
      effectiveMessages = [...priorContext.messages, ...payload.messages];
    }
  } else {
    effectiveMessages = [...priorContext.messages, ...payload.messages];
  }

  const billingMessages = effectiveMessages.map((m) => ({ content: m.content }));
  const feishuPushSource = excludeExternalTools
    ? undefined
    : buildChannelFeishuPushSource({
        priorContext,
        requestMessages: payload.messages,
        userDisplayText: payload.userDisplayText,
      });

  const capturedImages: FeishuImageMeta[] = [];
  const pendingImageEvents: FeishuInternalExecuteStreamEvent[] = [];

  const wrappedRegistry = createInstrumentedToolRegistry(
    baseRegistry,
    (meta) => {
      capturedImages.push(meta);
      pendingImageEvents.push({ type: 'image_generated', image: meta });
    },
    (meta) => {
      capturedImages.push(meta);
      pendingImageEvents.push({ type: 'image_failed', image: meta });
    }
  );

  let agentAdmission: Awaited<ReturnType<typeof admitAgentRequest>>;
  try {
    agentAdmission = await admitFn({
      userId: user.id,
      errorId,
      requestId,
      billingMessages,
      conversationId: payload.conversationId ?? undefined,
      approvalScope: effectiveApprovalScope,
      ...(payload.approvalResume ? { approvalResume: payload.approvalResume } : {}),
      runRegistry,
      runtimeOptions: {
        excludeExternalTools,
        baseRegistry: wrappedRegistry,
      },
    });
  } catch (err) {
    if (err instanceof ApprovalRejectedError) {
      throw new FeishuExecutionRejectedError(
        err.status,
        `APPROVAL_${err.kind.toUpperCase()}`,
        err.message
      );
    }
    if (err instanceof BillingError) {
      throw new FeishuExecutionRejectedError(402, err.code, err.message);
    }
    if (err instanceof AgentAdmissionConflictError) {
      throw new FeishuExecutionRejectedError(409, 'AGENT_RUN_CONFLICT', err.message);
    }
    if (err instanceof AgentAdmissionOverloadedError) {
      throw new FeishuExecutionRejectedError(429, err.code, err.message);
    }
    throw err;
  }

  let reservedSession: QuotaSession;
  try {
    reservedSession = await reserveFn(
      {
        userId: user.id,
        requestId,
        feature: 'chat-agent',
        provider: AGENT_PROVIDER,
        model: AGENT_MODEL,
        messages: billingMessages,
        maxOutputTokens: agentAdmission.budget.reserveOutputLimit,
        metadata: {
          channelType: 'feishu',
          agent: true,
        },
      },
      user.role
    );
  } catch (err) {
    await agentAdmission.scope.release();
    if (err instanceof BillingError) {
      throw new FeishuExecutionRejectedError(402, err.code, err.message);
    }
    throw err;
  }

  const run = runRegistry.start({
    userId: user.id,
    conversationId: payload.conversationId ?? `feishu-tmp-${requestId}`,
  });
  if (!run) {
    await reservedSession
      .release({ reason: '活跃智能体任务过多', meterType: 'tokens' })
      .catch(() => undefined);
    await agentAdmission.scope.release();
    throw new FeishuExecutionRejectedError(
      429,
      'AGENT_USER_CONCURRENCY_LIMIT',
      '同时进行的智能体任务已达上限（最多 3 个），请等待任一任务完成后再试'
    );
  }

  // 一次性凭证消费放在预留与并发准入全部成功之后，确保余额不足或 429 并发满绝不误烧凭证（ADR-0041 §4）
  if (agentAdmission.verifiedResume) {
    try {
      await consumeTokenFn(agentAdmission.verifiedResume.nonce);
    } catch (err) {
      run.finalize('failed');
      await reservedSession
        .release({ reason: '审批凭证一次性消费失败', meterType: 'tokens' })
        .catch(() => undefined);
      await agentAdmission.scope.release();
      if (err instanceof ApprovalRejectedError) {
        throw new FeishuExecutionRejectedError(
          err.status,
          `APPROVAL_${err.kind.toUpperCase()}`,
          err.message
        );
      }
      throw new FeishuExecutionRejectedError(
        503,
        'APPROVAL_UNAVAILABLE',
        '审批服务暂时不可用，该操作未执行，请稍后重试'
      );
    }
  }

  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (ev: FeishuInternalExecuteStreamEvent) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
      };

      const completionContext: ChatCompletionContext = {
        userId: user.id,
        requestId,
        errorId,
        conversationId: effectiveConversationId,
        effectiveProvider: AGENT_PROVIDER,
        modelName: AGENT_MODEL,
        messages: effectiveMessages,
        reservedSession,
        agentContext: { enabled: true },
      };
      const lifecycle = new ChatCompletionLifecycle();
      let terminalOutcome = 'failed' as 'success' | 'partial' | 'failed';
      let terminalError = '';

      const onAbort = () => run.controller.abort();
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        const agentSse = runAgentFn({
          userId: user.id,
          provider: AGENT_PROVIDER,
          model: AGENT_MODEL,
          messages: effectiveMessages,
          systemPrompt: FEISHU_CHANNEL_SYSTEM_PROMPT,
          stepOutputLimit: resolveDecisionStepOutputLimit(reservedSession.outputLimit),
          totalOutputLimit: reservedSession.outputLimit,
          summaryOutputLimit: Math.min(
            AGENT_SUMMARY_OUTPUT_LIMIT,
            Math.max(
              Math.floor(reservedSession.outputLimit / agentAdmission.budget.steps),
              reservedSession.outputLimit
            )
          ),
          maxSteps: agentAdmission.budget.steps,
          signal: run.controller.signal,
          errorId,
          runtime: agentAdmission.scope,
          thinking: Boolean(payload.thinking),
          approvalScope: effectiveApprovalScope,
          ...(feishuPushSource ? { feishuPushSource } : {}),
          ...(payload.approvalResume && agentAdmission.verifiedResume
            ? {
                resume: {
                  callId: payload.approvalResume.callId,
                  toolName: payload.approvalResume.toolName,
                  params: agentAdmission.verifiedResume.effectiveParams,
                  hasPendingSteps: agentAdmission.verifiedResume.hasPendingSteps,
                },
                enablePlanning: false,
              }
            : {}),
          onFinish: async (fact: StreamCompletionFact) => {
            await lifecycle.complete(completionContext, fact);
            return lifecycle.terminalEvent()!;
          },
        });

        let textAccum = '';
        let copyEmitted = false;
        let expectedImagesCount = 0;
        let capturedApproval: ChatStreamToolApproval | null = null;
        let resumedToolResult: FeishuApprovalExecutionReceipt | null = null;
        const citationTitles = new Set<string>();
        const capturedArtifacts = new Map<string, Artifact>();
        const flushPendingImageEvents = () => {
          while (pendingImageEvents.length > 0) {
            const ev = pendingImageEvents.shift()!;
            emit(ev);
          }
        };

        await consumeSseEvents(agentSse, (ev) => {
          flushPendingImageEvents();

          if (ev.type === 'text-delta' && typeof ev.text === 'string') {
            textAccum += ev.text;
          } else if (
            ev.type === 'tool_approval_request' &&
            ev.approval &&
            typeof ev.approval === 'object'
          ) {
            capturedApproval = ev.approval as ChatStreamToolApproval;
          } else if (ev.type === 'artifact_start' && ev.artifact && typeof ev.artifact === 'object') {
            const art = ev.artifact as {
              id?: unknown;
              type?: unknown;
              title?: unknown;
              language?: unknown;
              section?: unknown;
            };
            const artId = typeof art.id === 'string' ? art.id.trim() : '';
            if (artId) {
              const existing = capturedArtifacts.get(artId);
              if (!existing) {
                const rawType = typeof art.type === 'string' ? art.type : 'markdown';
                const safeType: ArtifactType =
                  rawType === 'table' || rawType === 'code' || rawType === 'image'
                    ? rawType
                    : 'markdown';
                capturedArtifacts.set(artId, {
                  id: artId,
                  type: safeType,
                  title: typeof art.title === 'string' && art.title.trim() ? art.title.trim() : '生成文档',
                  ...(typeof art.language === 'string' && art.language.trim()
                    ? { language: art.language.trim() }
                    : {}),
                  content: '',
                  status: 'streaming',
                  createdAt: Date.now(),
                });
              } else {
                existing.status = 'streaming';
                if (!art.section) {
                  existing.content = '';
                }
              }
            }
          } else if (
            ev.type === 'artifact_delta' &&
            typeof ev.id === 'string' &&
            typeof ev.delta === 'string'
          ) {
            const entry = capturedArtifacts.get(ev.id.trim());
            if (entry) {
              entry.content += ev.delta;
            }
          } else if (ev.type === 'artifact_end' && typeof ev.id === 'string') {
            const entry = capturedArtifacts.get(ev.id.trim());
            if (entry) {
              entry.status = ev.status === 'error' ? 'error' : 'complete';
            }
          } else if (
            ev.type === 'tool_call' &&
            ev.call &&
            typeof (ev.call as { name?: string }).name === 'string'
          ) {
            const callName = (ev.call as { name: string }).name;
            if (callName === 'image_generate') {
              expectedImagesCount++;
              // 一旦开始调生图工具且尚未推文案先行阶段，先发阶段 2 提示
              if (!copyEmitted && textAccum.trim().length > 0) {
                copyEmitted = true;
                emit({
                  type: 'stage_copy_ready',
                  conversationId: effectiveConversationId,
                  copyText: textAccum.trim(),
                  expectedImageCount: expectedImagesCount,
                });
              }
            }
          } else if (ev.type === 'tool_result') {
            flushPendingImageEvents();
            if (
              payload.approvalResume &&
              typeof ev.callId === 'string' &&
              ev.callId === payload.approvalResume.callId
            ) {
              resumedToolResult = {
                callId: ev.callId,
                toolName:
                  typeof ev.name === 'string' && ev.name.trim()
                    ? ev.name
                    : payload.approvalResume.toolName,
                ...(typeof ev.displayName === 'string' && ev.displayName.trim()
                  ? { toolDisplayName: ev.displayName.trim() }
                  : {}),
                ...(typeof ev.serverName === 'string' && ev.serverName.trim()
                  ? { serverName: ev.serverName.trim() }
                  : {}),
                status: ev.status === 'success' ? 'success' : 'failed',
                summary: typeof ev.summary === 'string' ? ev.summary : '',
                ...(typeof ev.durationMs === 'number' ? { durationMs: ev.durationMs } : {}),
                fastFinish: false,
              };
            }
            const rawCits = ev.citations;
            const citList = Array.isArray(rawCits)
              ? rawCits
              : rawCits && typeof rawCits === 'object'
                ? Object.values(rawCits as Record<string, unknown>)
                : [];
            for (const item of citList) {
              if (
                item &&
                typeof item === 'object' &&
                typeof (item as { documentName?: unknown }).documentName === 'string' &&
                (item as { documentName: string }).documentName.trim()
              ) {
                citationTitles.add((item as { documentName: string }).documentName.trim());
              }
            }
          } else if (ev.type === 'stream_end') {
            const outcome = ev.outcome;
            if (outcome === 'success' || outcome === 'partial') {
              terminalOutcome = outcome;
            } else {
              terminalOutcome = 'failed';
              terminalError = typeof ev.error === 'string' ? ev.error : '任务执行未成功';
            }
          }
        });

        flushPendingImageEvents();

        // 分支 1：触发了外部工具审批暂停（含首次暂停与多步恢复后的二次暂停）
        if (capturedApproval !== null) {
          const pendingApproval: ChatStreamToolApproval = capturedApproval;
          let activeConversationId = effectiveConversationId;

          if (!payload.approvalResume) {
            const savedUserTurn = await recordPendingUserTurnFn(
              {
                userId: user.id,
                channelType: 'feishu',
                conversationId: effectiveConversationId,
                externalChatId: payload.externalChatId,
                chatType: payload.chatType,
                userContent: payload.userDisplayText,
              },
              db
            );
            activeConversationId = savedUserTurn.conversation.id;
          } else if (resumedToolResult !== null) {
            const stepReceipt = resumedToolResult as FeishuApprovalExecutionReceipt;
            await appendTurnFn(
              {
                userId: user.id,
                channelType: 'feishu',
                conversationId: activeConversationId,
                externalChatId: payload.externalChatId,
                chatType: payload.chatType,
                assistantContent: buildFastFinishReceiptText(stepReceipt),
              },
              db
            );
          }

          emit({
            type: 'approval_required',
            conversationId: activeConversationId,
            approvalScope: effectiveApprovalScope,
            approval: pendingApproval,
          });
          return;
        }

        const finalText = stripLeakedDsmlMarkup(textAccum);
        const finalizedArtifacts: Artifact[] = Array.from(capturedArtifacts.values())
          .map((a) => ({
            ...a,
            content: stripLeakedDsmlMarkup(a.content),
            status: a.status === 'streaming' ? ('complete' as const) : a.status,
          }))
          .filter((a) => a.content.trim().length > 0);
        const hasSucceededImages = capturedImages.some((i) => i.status === 'succeeded');
        const hasFailedImages = capturedImages.some((i) => i.status === 'failed');

        // 分支 2：ADR-0082 Fast Finish 单步写操作零模型直出（无 text-delta，基于 tool_result 产出确定性回执）
        if (
          payload.approvalResume &&
          resumedToolResult !== null &&
          !finalText &&
          finalizedArtifacts.length === 0 &&
          !hasSucceededImages
        ) {
          const baseReceipt = resumedToolResult as FeishuApprovalExecutionReceipt;
          const fastReceipt: FeishuApprovalExecutionReceipt = {
            ...baseReceipt,
            fastFinish: true,
          };
          const receiptText = buildFastFinishReceiptText(fastReceipt);
          const saved = await appendTurnFn(
            {
              userId: user.id,
              channelType: 'feishu',
              conversationId: effectiveConversationId,
              externalChatId: payload.externalChatId,
              chatType: payload.chatType,
              assistantContent: receiptText,
            },
            db
          );

          emit({
            type: 'completed',
            conversationId: saved.conversation.id,
            channelMessageId: saved.assistantMessage.id,
            versionNumber: saved.versionNumber,
            copyText: receiptText,
            cleanBubbleText: buildCleanFeishuBubbleText(receiptText),
            images: [],
            citations: [],
            outcome: fastReceipt.status === 'success' ? 'success' : 'partial',
            approvalExecution: fastReceipt,
          });
          return;
        }

        if (!finalText && finalizedArtifacts.length === 0 && !hasSucceededImages) {
          emit({
            type: 'failed',
            code: 'EXECUTION_FAILED',
            message: terminalError || '未产生有效输出，请稍后重试',
          });
          return;
        }

        const deliverableText = buildFeishuDeliverableText(finalText, finalizedArtifacts);
        const effectiveCopyText =
          deliverableText || (hasSucceededImages ? '已为你生成以下配图。' : '');
        const dbAssistantContent =
          finalText ||
          (finalizedArtifacts.length > 0
            ? `已为你生成《${finalizedArtifacts[0]!.title}》，可在右侧工作台查看与精修。`
            : effectiveCopyText);
        const resolvedOutcome: 'success' | 'partial' =
          hasFailedImages || terminalOutcome === 'partial' ? 'partial' : 'success';

        const saved = await appendTurnFn(
          {
            userId: user.id,
            channelType: 'feishu',
            conversationId: payload.approvalResume
              ? effectiveConversationId
              : (payload.conversationId ?? undefined),
            externalChatId: payload.externalChatId,
            chatType: payload.chatType,
            // 审批恢复请求不再重复落库 user 消息，仅追加助手交付
            ...(payload.approvalResume ? {} : { userContent: payload.userDisplayText }),
            assistantContent: dbAssistantContent,
            assistantAttachments: capturedImages as unknown as Prisma.InputJsonValue,
            assistantArtifacts: finalizedArtifacts as unknown as Prisma.InputJsonValue,
            assistantCitations: Array.from(citationTitles) as unknown as Prisma.InputJsonValue,
          },
          db
        );

        emit({
          type: 'completed',
          conversationId: saved.conversation.id,
          channelMessageId: saved.assistantMessage.id,
          versionNumber: saved.versionNumber,
          copyText: effectiveCopyText,
          cleanBubbleText: buildCleanFeishuBubbleText(effectiveCopyText),
          images: capturedImages,
          citations: Array.from(citationTitles),
          outcome: resolvedOutcome,
          ...(resumedToolResult !== null
            ? { approvalExecution: resumedToolResult as FeishuApprovalExecutionReceipt }
            : {}),
        });
      } catch (err) {
        emit({
          type: 'failed',
          code: 'EXECUTION_EXCEPTION',
          message: err instanceof Error ? err.message : '内部执行异常',
        });
      } finally {
        signal.removeEventListener('abort', onAbort);
        run.finalize(terminalOutcome === 'failed' ? 'failed' : 'completed');
        await agentAdmission.scope.release().catch(() => undefined);
        controller.close();
      }
    },
  });
}
