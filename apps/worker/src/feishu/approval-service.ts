/**
 * 飞书远程审批回调（card.action.trigger）与文字兜底统一状态机（PRD-06 场景 5 / ADR-0094）
 *
 * 职责与边界：
 * - 原生卡片按钮回调必须在 3 秒内同步返回 `{ toast, card: { type: 'raw', data } }`；
 * - 审批 HMAC token 仅存于服务端 ChannelSessionAnchor.payloadMeta，绝不写入飞书按钮载荷；
 * - 通过「属主强校验 + Redis/内存分布式防重锁 + DB 条件 CAS 状态迁移」三道防线确保零重放；
 * - 终态（执行完毕 / 拒绝 / 失效）彻底擦除 token；可重试故障（402/429/503）未过期时退回 pending 保留按钮。
 */

import { logger } from '@repo/logger';
import {
  buildFeishuApprovalExecutedCard,
  buildFeishuApprovalExecutingCard,
  buildFeishuApprovalExpiredCard,
  buildFeishuApprovalPendingCard,
  buildFeishuApprovalRejectedCard,
  FEISHU_REDIS_KEYS,
  type ChatStreamToolApproval,
  type FeishuApprovalCardCallbackValue,
  type FeishuCardCallbackResponse,
  type FeishuInternalExecuteStreamEvent,
} from '@repo/shared';
import {
  appendChannelConversationTurn,
  getUserChannelSessionAnchor,
  prisma,
  transitionUserChannelSessionAnchor,
  upsertChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
  type UserChannelBinding,
} from '@repo/db';
import {
  consumeNdjsonStream,
  deliverFeishuChatCompletion,
  resolveWebInternalUrl,
} from './chat-delivery';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

const APPROVAL_LOCK_TTL_SECONDS = 60;

const NON_RETRYABLE_APPROVAL_CODES = new Set([
  'APPROVAL_EXPIRED',
  'APPROVAL_USED',
  'APPROVAL_INVALID',
  'APPROVAL_TOOL_UNAVAILABLE',
  'APPROVAL_PARAMS_TOO_LARGE',
]);

const RETRYABLE_APPROVAL_CODES = new Set([
  'APPROVAL_UNAVAILABLE',
  'QUOTA_INSUFFICIENT',
  'AGENT_USER_CONCURRENCY_LIMIT',
  'AGENT_RUN_CONFLICT',
]);

/** 飞书 `card.action.trigger` 原始事件载荷（兼容 JSON 2.0 `context` 与旧版顶层结构） */
export interface FeishuRawCardActionEvent {
  context?: {
    open_message_id?: string;
    open_chat_id?: string;
  };
  open_message_id?: string;
  open_chat_id?: string;
  token?: string;
  operator?: {
    open_id?: string;
    user_id?: string;
  };
  action?: {
    value?: unknown;
    tag?: string;
    name?: string;
  };
}

export interface NormalizedFeishuCardAction {
  openMessageId: string;
  openChatId: string;
  operatorOpenId: string;
  actionValue: FeishuApprovalCardCallbackValue;
}

/** 锚点 `payloadMeta` 中存储的审批上下文（含服务端独占的审批 HMAC token） */
export interface FeishuApprovalAnchorMeta {
  shortTitle?: string;
  approvalScope: string;
  resumeUserPrompt?: string;
  userDisplayText?: string;
  chatType?: 'p2p' | 'group' | 'web';
  approval: Omit<ChatStreamToolApproval, 'token'> & { token?: string };
}

export interface ApprovalRedisLockLike {
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export interface FeishuApprovalServiceDeps {
  db?: ChannelDbClient;
  redis?: ApprovalRedisLockLike | null;
  fetchFn?: typeof fetch;
  webInternalUrl?: string;
  internalSecret?: string;
  publicBaseUrl?: string | null;
  nowFn?: () => number;
  inMemoryLocks?: Set<string>;
  /** 仅用于测试等待后台异步执行完成或接管执行过程 */
  scheduleAsyncExecutionFn?: (task: () => Promise<void>) => void;
}

const sharedInMemoryLocks = new Set<string>();

function sanitizeApprovalMetaForTerminal(
  meta: FeishuApprovalAnchorMeta
): Record<string, unknown> {
  const { token: _removedToken, ...restApproval } = meta.approval;
  return {
    ...meta,
    approval: restApproval,
  };
}

function getToolLabel(approval: Pick<ChatStreamToolApproval, 'toolName' | 'toolDisplayName'>): string {
  return approval.toolDisplayName?.trim() || approval.toolName;
}

/** 标准化飞书卡片交互回调事件，仅接受 `kind: 'approval'` 结构 */
function normalizeFeishuCardActionEvent(
  raw: FeishuRawCardActionEvent
): NormalizedFeishuCardAction | null {
  const openMessageId = (raw.context?.open_message_id ?? raw.open_message_id)?.trim();
  const openChatId = (raw.context?.open_chat_id ?? raw.open_chat_id)?.trim();
  const operatorOpenId = raw.operator?.open_id?.trim();
  const val = raw.action?.value as Partial<FeishuApprovalCardCallbackValue> | undefined;

  if (!openMessageId || !openChatId || !operatorOpenId || !val || typeof val !== 'object') {
    return null;
  }
  if (val.kind !== 'approval') {
    return null;
  }
  if (val.decision !== 'approve' && val.decision !== 'reject') {
    return null;
  }
  if (typeof val.callId !== 'string' || !val.callId.trim()) {
    return null;
  }

  return {
    openMessageId,
    openChatId,
    operatorOpenId,
    actionValue: {
      v: 1,
      kind: 'approval',
      decision: val.decision,
      callId: val.callId.trim(),
    },
  };
}

async function acquireApprovalLock(
  bindingId: string,
  externalMessageId: string,
  deps: FeishuApprovalServiceDeps
): Promise<boolean> {
  const lockKey = FEISHU_REDIS_KEYS.approvalLockKey(bindingId, externalMessageId);
  const memLocks = deps.inMemoryLocks ?? sharedInMemoryLocks;
  if (memLocks.has(lockKey)) {
    return false;
  }
  memLocks.add(lockKey);

  if (deps.redis) {
    try {
      const ok = await deps.redis.set(lockKey, '1', 'EX', APPROVAL_LOCK_TTL_SECONDS, 'NX');
      if (ok !== 'OK' && ok !== true) {
        memLocks.delete(lockKey);
        return false;
      }
    } catch {
      // Redis 瞬态异常时保留本机内存锁并交由 DB 条件 CAS 做最终一致性保证
    }
  }
  return true;
}

async function releaseApprovalLock(
  bindingId: string,
  externalMessageId: string,
  deps: FeishuApprovalServiceDeps
): Promise<void> {
  const lockKey = FEISHU_REDIS_KEYS.approvalLockKey(bindingId, externalMessageId);
  const memLocks = deps.inMemoryLocks ?? sharedInMemoryLocks;
  memLocks.delete(lockKey);
  if (deps.redis) {
    await deps.redis.del(lockKey).catch(() => undefined);
  }
}

/** 构造可展示在待审批卡片里的完整载荷 */
function buildPendingCardOrThrowReason(
  approval: ChatStreamToolApproval | (Omit<ChatStreamToolApproval, 'token'> & { token?: string }),
  retryNotice?: string | null
) {
  return buildFeishuApprovalPendingCard({
    callId: approval.callId,
    toolName: approval.toolName,
    toolDisplayName: approval.toolDisplayName,
    serverName: approval.serverName,
    host: approval.host,
    params: approval.params,
    expiresAt: approval.expiresAt,
    retryNotice,
  });
}

/** 发生可重试阻塞或非恢复期异常时，退回待审批（保留按钮）或落终态失效 */
async function fallbackOrExpireAfterError(input: {
  binding: UserChannelBinding;
  openMessageId: string;
  meta: FeishuApprovalAnchorMeta;
  token: string;
  retryable: boolean;
  reason: string;
  api: FeishuBotApi;
  deps: FeishuApprovalServiceDeps;
  replyNoticeToMessageId?: string;
}): Promise<void> {
  const { binding, openMessageId, meta, token, retryable, reason, api, deps } = input;
  const db = deps.db ?? prisma;
  const nowFn = deps.nowFn ?? Date.now;
  const toolLabel = getToolLabel(meta.approval);
  const notExpired = nowFn() < meta.approval.expiresAt;

  if (retryable && notExpired) {
    const rebuilt = buildPendingCardOrThrowReason(meta.approval, reason);
    if (rebuilt.ok) {
      await transitionUserChannelSessionAnchor(
        {
          userId: binding.userId,
          channelType: 'feishu',
          externalMessageId: openMessageId,
          expectedAnchorTypes: ['approval_executing', 'approval_pending'],
          nextAnchorType: 'approval_pending',
          payloadMeta: {
            ...meta,
            approval: { ...meta.approval, token },
          } as unknown as Prisma.InputJsonValue,
        },
        db
      );
      await api.patchCard(openMessageId, rebuilt.card).catch(() => undefined);
      if (input.replyNoticeToMessageId) {
        await api
          .replyText(input.replyNoticeToMessageId, `本次暂未执行：${reason}`)
          .catch(() => undefined);
      }
      return;
    }
  }

  await transitionUserChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: openMessageId,
      expectedAnchorTypes: ['approval_executing', 'approval_pending'],
      nextAnchorType: 'approval_expired',
      payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
    },
    db
  );
  await api
    .patchCard(
      openMessageId,
      buildFeishuApprovalExpiredCard({
        toolDisplayName: toolLabel,
        host: meta.approval.host,
        reason,
      })
    )
    .catch(() => undefined);
  if (input.replyNoticeToMessageId) {
    await api.replyText(input.replyNoticeToMessageId, `审批已失效：${reason}`).catch(() => undefined);
  }
}

/** 异步执行已批准的内网 Agent 恢复调用，并按结果原位刷新卡片或发起二次审批新卡 */
async function runApprovedFeishuExecution(input: {
  binding: UserChannelBinding;
  openMessageId: string;
  openChatId: string;
  conversationId: string | null;
  meta: FeishuApprovalAnchorMeta;
  token: string;
  api: FeishuBotApi;
  deps?: FeishuApprovalServiceDeps;
  replyNoticeToMessageId?: string;
}): Promise<void> {
  const { binding, openMessageId, openChatId, conversationId, meta, token, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const fetchFn = deps.fetchFn ?? fetch;
  const webInternalUrl = resolveWebInternalUrl(deps.webInternalUrl);
  const internalSecret = deps.internalSecret ?? process.env.INTERNAL_CHANNEL_SECRET ?? '';
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const toolLabel = getToolLabel(meta.approval);
  const chatType = meta.chatType ?? 'p2p';

  let response: Response;
  try {
    response = await fetchFn(`${webInternalUrl}/api/internal/feishu/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${internalSecret}`,
      },
      body: JSON.stringify({
        userId: binding.userId,
        conversationId,
        externalChatId: openChatId,
        chatType,
        userDisplayText: meta.userDisplayText || meta.shortTitle || `执行 ${toolLabel}`,
        approvalScope: meta.approvalScope,
        approvalResume: {
          token,
          callId: meta.approval.callId,
          toolName: meta.approval.toolName,
          params: meta.approval.params,
        },
        messages: meta.resumeUserPrompt?.trim()
          ? [{ role: 'user', content: meta.resumeUserPrompt }]
          : [],
      }),
    });
  } catch (err) {
    await fallbackOrExpireAfterError({
      binding,
      openMessageId,
      meta,
      token,
      retryable: true,
      reason: err instanceof Error ? err.message : '内网执行服务连接失败，请稍后重试',
      api,
      deps,
      replyNoticeToMessageId: input.replyNoticeToMessageId,
    });
    return;
  }

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    const code = errBody.code ?? '';
    const isNonRetryable = NON_RETRYABLE_APPROVAL_CODES.has(code);
    const isRetryable =
      !isNonRetryable &&
      (RETRYABLE_APPROVAL_CODES.has(code) ||
        response.status === 402 ||
        response.status === 429 ||
        response.status >= 500);
    const reason =
      errBody.error ||
      (response.status === 402
        ? '账户可用额度不足，请先充值后再点击批准'
        : response.status === 429
          ? '同时运行中的智能体任务已达上限，请稍后再试'
          : `审批执行返回异常（HTTP ${response.status}）`);

    await fallbackOrExpireAfterError({
      binding,
      openMessageId,
      meta,
      token,
      retryable: isRetryable,
      reason,
      api,
      deps,
      replyNoticeToMessageId: input.replyNoticeToMessageId,
    });
    return;
  }

  let completedEvent: Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }> | null =
    null;
  let nextApprovalEvent: Extract<
    FeishuInternalExecuteStreamEvent,
    { type: 'approval_required' }
  > | null = null;
  let failedEvent: Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null = null;

  await consumeNdjsonStream(response, (ev) => {
    if (ev.type === 'approval_required') {
      nextApprovalEvent = ev;
    } else if (ev.type === 'completed') {
      completedEvent = ev;
    } else if (ev.type === 'failed') {
      failedEvent = ev;
    }
  });

  // 场景 A：多步恢复继续执行后触发了下一个需要审批的工具调用
  if (nextApprovalEvent !== null) {
    const nextEv = nextApprovalEvent as Extract<
      FeishuInternalExecuteStreamEvent,
      { type: 'approval_required' }
    >;
    await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: openMessageId,
        expectedAnchorTypes: ['approval_executing', 'approval_pending'],
        nextAnchorType: 'approval_executed',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    await api
      .patchCard(
        openMessageId,
        buildFeishuApprovalExecutedCard({
          toolDisplayName: toolLabel,
          host: meta.approval.host,
          serverName: meta.approval.serverName,
          status: 'success',
          summary: '当前步骤已执行，流程继续向下推进。',
          conversationId: nextEv.conversationId,
          publicBaseUrl,
          followUpNotice: '检测到下一步外部操作仍需确认，请在下方新卡片拍板。',
        })
      )
      .catch(() => undefined);

    const nextCardRes = buildPendingCardOrThrowReason(nextEv.approval);
    if (!nextCardRes.ok) {
      await api
        .sendText('chat_id', openChatId, nextCardRes.reason)
        .catch(() => undefined);
      return;
    }

    const sentNext = await api.sendCardToChat(openChatId, nextCardRes.card);
    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: sentNext.messageId,
        externalChatId: openChatId,
        anchorType: 'approval_pending',
        conversationId: nextEv.conversationId,
        payloadMeta: {
          shortTitle: meta.shortTitle,
          approvalScope: nextEv.approvalScope,
          resumeUserPrompt: meta.resumeUserPrompt,
          userDisplayText: meta.userDisplayText,
          chatType,
          approval: nextEv.approval,
        } as unknown as Prisma.InputJsonValue,
      },
      db
    );
    return;
  }

  // 场景 B：流级失败（擦除一次性凭证并显示红卡）
  if (failedEvent !== null || completedEvent === null) {
    const f = failedEvent as Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null;
    await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: openMessageId,
        expectedAnchorTypes: ['approval_executing', 'approval_pending'],
        nextAnchorType: 'approval_executed',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    await api
      .patchCard(
        openMessageId,
        buildFeishuApprovalExecutedCard({
          toolDisplayName: toolLabel,
          host: meta.approval.host,
          serverName: meta.approval.serverName,
          status: 'failed',
          summary: f?.message || '操作执行未完成',
          conversationId,
          publicBaseUrl,
        })
      )
      .catch(() => undefined);
    return;
  }

  const done = completedEvent as Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }>;

  // 场景 C：ADR-0082 Fast Finish 单步写操作零模型直出回执
  if (done.approvalExecution?.fastFinish) {
    const exec = done.approvalExecution;
    await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: openMessageId,
        expectedAnchorTypes: ['approval_executing', 'approval_pending'],
        nextAnchorType: 'approval_executed',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    await api
      .patchCard(
        openMessageId,
        buildFeishuApprovalExecutedCard({
          toolDisplayName: exec.toolDisplayName || toolLabel,
          host: meta.approval.host,
          serverName: exec.serverName || meta.approval.serverName,
          status: exec.status,
          summary: exec.summary || done.copyText,
          durationMs: exec.durationMs,
          conversationId: done.conversationId,
          publicBaseUrl,
        })
      )
      .catch(() => undefined);
    return;
  }

  // 场景 D：多步恢复续跑产出完整图文成果，复用交付器更新卡片并转写结果锚点（自动清理 token）
  await deliverFeishuChatCompletion({
    binding,
    chatId: openChatId,
    chatType,
    targetMessageId: openMessageId,
    shortTitle: meta.shortTitle || toolLabel,
    done,
    publicBaseUrl,
    api,
    fetchFn,
    db,
  });
}

/** 处理拒绝分支公共逻辑（供卡片按钮同步回调与文字兜底共用） */
async function executeRejectBranch(input: {
  binding: UserChannelBinding;
  openMessageId: string;
  openChatId: string;
  conversationId: string | null;
  meta: FeishuApprovalAnchorMeta;
  db: ChannelDbClient;
}): Promise<
  | { ok: true; rejectedCard: ReturnType<typeof buildFeishuApprovalRejectedCard> }
  | { ok: false }
> {
  const { binding, openMessageId, openChatId, conversationId, meta, db } = input;
  const cas = await transitionUserChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: openMessageId,
      expectedAnchorTypes: ['approval_pending'],
      nextAnchorType: 'approval_rejected',
      payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
    },
    db
  );
  if (!cas.updated) {
    return { ok: false };
  }

  const toolLabel = getToolLabel(meta.approval);
  if (conversationId) {
    // 拒绝不调大模型、不扣额度，仅在渠道会话追加拒绝留痕供后续对话可见（ADR-0041 §6）
    await appendChannelConversationTurn(
      {
        userId: binding.userId,
        channelType: 'feishu',
        conversationId,
        externalChatId: openChatId,
        chatType: meta.chatType ?? 'p2p',
        assistantContent: `用户拒绝了执行「${toolLabel}」（目标域名 ${meta.approval.host}），未产生外部写入。`,
      },
      db
    ).catch((err) => {
      logger.warn('[feishu-approval] 写入拒绝留痕消息失败', {
        conversationId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return {
    ok: true,
    rejectedCard: buildFeishuApprovalRejectedCard({
      toolDisplayName: toolLabel,
      host: meta.approval.host,
      serverName: meta.approval.serverName,
    }),
  };
}

/**
 * 处理飞书 `card.action.trigger` 卡片交互回调：
 * - 严格控制在 3 秒内同步返回 `{ toast, card: { type: 'raw', data } }`；
 * - 批准分支立即同步返回蓝卡，并在后台异步触发内网执行 + `patchCard` 更新。
 */
export async function handleFeishuApprovalCardCallback(input: {
  binding: UserChannelBinding;
  rawEvent: FeishuRawCardActionEvent;
  api: FeishuBotApi;
  deps?: FeishuApprovalServiceDeps;
}): Promise<FeishuCardCallbackResponse> {
  const { binding, rawEvent, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const nowFn = deps.nowFn ?? Date.now;

  const normalized = normalizeFeishuCardActionEvent(rawEvent);
  if (!normalized) {
    return {
      toast: { type: 'info', content: '暂不支持该卡片操作' },
    };
  }

  if (!binding.externalUserId || normalized.operatorOpenId !== binding.externalUserId) {
    return {
      toast: { type: 'error', content: '仅绑定账号本人可操作审批卡片' },
    };
  }

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    normalized.openMessageId,
    db
  );
  if (!anchor) {
    return {
      toast: { type: 'warning', content: '未找到对应的审批记录' },
    };
  }

  if (anchor.anchorType === 'approval_executing') {
    return {
      toast: { type: 'info', content: '操作正在执行中，请稍候查看结果' },
    };
  }

  if (anchor.anchorType !== 'approval_pending') {
    return {
      toast: { type: 'info', content: '该审批已处理完成，无需重复操作' },
    };
  }

  const meta = (anchor.payloadMeta ?? {}) as unknown as FeishuApprovalAnchorMeta;
  if (!meta.approval || meta.approval.callId !== normalized.actionValue.callId) {
    return {
      toast: { type: 'error', content: '审批指令与当前卡片不匹配，已拒绝操作' },
    };
  }

  const toolLabel = getToolLabel(meta.approval);
  const storedToken = meta.approval.token;

  if (!storedToken || nowFn() > meta.approval.expiresAt) {
    const expiredCard = buildFeishuApprovalExpiredCard({
      toolDisplayName: toolLabel,
      host: meta.approval.host,
      reason: storedToken ? '已超过 10 分钟确认有效期' : '审批凭证已消费或失效',
    });
    await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: normalized.openMessageId,
        expectedAnchorTypes: ['approval_pending'],
        nextAnchorType: 'approval_expired',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    return {
      toast: { type: 'warning', content: '审批已过期或失效，请重新发起指令' },
      card: { type: 'raw', data: expiredCard },
    };
  }

  const locked = await acquireApprovalLock(binding.id, normalized.openMessageId, deps);
  if (!locked) {
    return {
      toast: { type: 'info', content: '操作处理中，请勿重复点击' },
    };
  }

  if (normalized.actionValue.decision === 'reject') {
    try {
      const rejectRes = await executeRejectBranch({
        binding,
        openMessageId: normalized.openMessageId,
        openChatId: normalized.openChatId,
        conversationId: anchor.conversationId ?? null,
        meta,
        db,
      });
      if (!rejectRes.ok) {
        return {
          toast: { type: 'info', content: '该审批已处理完成，无需重复操作' },
        };
      }
      return {
        toast: { type: 'info', content: '已拒绝本次操作，未产生外部写入' },
        card: { type: 'raw', data: rejectRes.rejectedCard },
      };
    } finally {
      await releaseApprovalLock(binding.id, normalized.openMessageId, deps);
    }
  }

  // 批准执行：先 CAS 抢占 approval_executing 并立即回写蓝卡，异步完成实际调用并释放锁
  const cas = await transitionUserChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: normalized.openMessageId,
      expectedAnchorTypes: ['approval_pending'],
      nextAnchorType: 'approval_executing',
      payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
    },
    db
  );
  if (!cas.updated) {
    await releaseApprovalLock(binding.id, normalized.openMessageId, deps);
    return {
      toast: { type: 'info', content: '该审批已处理完成，无需重复操作' },
    };
  }

  const runTask = async () => {
    try {
      await runApprovedFeishuExecution({
        binding,
        openMessageId: normalized.openMessageId,
        openChatId: normalized.openChatId,
        conversationId: anchor.conversationId ?? null,
        meta,
        token: storedToken,
        api,
        deps,
      });
    } catch (err) {
      logger.error(
        '[feishu-approval] 后台执行已批准操作异常',
        err instanceof Error ? err : new Error(String(err)),
        { bindingId: binding.id, openMessageId: normalized.openMessageId }
      );
    } finally {
      await releaseApprovalLock(binding.id, normalized.openMessageId, deps);
    }
  };

  if (deps.scheduleAsyncExecutionFn) {
    deps.scheduleAsyncExecutionFn(runTask);
  } else {
    void runTask();
  }

  return {
    toast: { type: 'info', content: '已批准，正在执行操作…' },
    card: {
      type: 'raw',
      data: buildFeishuApprovalExecutingCard({
        toolDisplayName: toolLabel,
        host: meta.approval.host,
        serverName: meta.approval.serverName,
      }),
    },
  };
}

/**
 * 处理引用审批卡片回复「批准 / 拒绝」的文字兜底通道：
 * 共享同一属主锚点、有效期检验、锁与 CAS 状态机，平滑兼容未重授权 `card.action.trigger` 的旧应用。
 */
export async function handleFeishuApprovalTextFallback(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  decision: 'approve' | 'reject';
  anchorExternalMessageId: string;
  api: FeishuBotApi;
  deps?: FeishuApprovalServiceDeps;
}): Promise<void> {
  const { binding, bundle, decision, anchorExternalMessageId, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const nowFn = deps.nowFn ?? Date.now;

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    anchorExternalMessageId,
    db
  );
  if (!anchor) {
    await api.replyText(bundle.primaryMessageId, '未找到对应的审批卡片记录，请重新发起指令。');
    return;
  }

  if (anchor.anchorType === 'approval_executing') {
    await api.replyText(bundle.primaryMessageId, '该操作正在执行中，请稍候查看原卡片更新。');
    return;
  }

  if (anchor.anchorType !== 'approval_pending') {
    await api.replyText(bundle.primaryMessageId, '该审批卡片已处理或已失效，无需重复操作。');
    return;
  }

  const meta = (anchor.payloadMeta ?? {}) as unknown as FeishuApprovalAnchorMeta;
  if (!meta.approval) {
    await api.replyText(bundle.primaryMessageId, '审批上下文已损坏，请重新发起指令。');
    return;
  }

  const toolLabel = getToolLabel(meta.approval);
  const storedToken = meta.approval.token;

  if (!storedToken || nowFn() > meta.approval.expiresAt) {
    const expiredCard = buildFeishuApprovalExpiredCard({
      toolDisplayName: toolLabel,
      host: meta.approval.host,
      reason: storedToken ? '已超过 10 分钟确认有效期' : '审批凭证已消费或失效',
    });
    await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: anchorExternalMessageId,
        expectedAnchorTypes: ['approval_pending'],
        nextAnchorType: 'approval_expired',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    await api.patchCard(anchorExternalMessageId, expiredCard).catch(() => undefined);
    await api.replyText(bundle.primaryMessageId, '该审批已超过 10 分钟有效期，请重新发起指令。');
    return;
  }

  const locked = await acquireApprovalLock(binding.id, anchorExternalMessageId, deps);
  if (!locked) {
    await api.replyText(bundle.primaryMessageId, '操作处理中，请勿重复回复确认。');
    return;
  }

  try {
    if (decision === 'reject') {
      const rejectRes = await executeRejectBranch({
        binding,
        openMessageId: anchorExternalMessageId,
        openChatId: bundle.chatId,
        conversationId: anchor.conversationId ?? null,
        meta,
        db,
      });
      if (!rejectRes.ok) {
        await api.replyText(bundle.primaryMessageId, '该审批卡片已处理完成，无需重复操作。');
        return;
      }
      await api.patchCard(anchorExternalMessageId, rejectRes.rejectedCard).catch(() => undefined);
      await api.replyText(bundle.primaryMessageId, '已拒绝本次操作，未产生外部写入。');
      return;
    }

    const cas = await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: anchorExternalMessageId,
        expectedAnchorTypes: ['approval_pending'],
        nextAnchorType: 'approval_executing',
        payloadMeta: sanitizeApprovalMetaForTerminal(meta) as Prisma.InputJsonValue,
      },
      db
    );
    if (!cas.updated) {
      await api.replyText(bundle.primaryMessageId, '该审批卡片已处理完成，无需重复操作。');
      return;
    }

    await api
      .patchCard(
        anchorExternalMessageId,
        buildFeishuApprovalExecutingCard({
          toolDisplayName: toolLabel,
          host: meta.approval.host,
          serverName: meta.approval.serverName,
        })
      )
      .catch(() => undefined);

    await runApprovedFeishuExecution({
      binding,
      openMessageId: anchorExternalMessageId,
      openChatId: bundle.chatId,
      conversationId: anchor.conversationId ?? null,
      meta,
      token: storedToken,
      api,
      deps,
      replyNoticeToMessageId: bundle.primaryMessageId,
    });
  } finally {
    await releaseApprovalLock(binding.id, anchorExternalMessageId, deps);
  }
}
