/**
 * 飞书订阅式定时简报统一执行与投递服务（PRD-06 场景 4 / ADR-0095）
 *
 * 单一事实源：同时服务 Worker 定时调度与 Web `/channels`「立即试跑」，
 * 自动注入近期知识库入库资料与会话产物摘要，并在触发外部写操作时平滑联动 Phase 2A 远程审批。
 */

import {
  getUserChannelBinding,
  getUserChannelSubscription,
  loadRecentUserWorkspaceDigestContext,
  markChannelSubscriptionRunResult,
  prisma,
  upsertChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
} from '@repo/db';
import {
  buildFeishuApprovalPendingCard,
  buildFeishuBriefingCard,
  buildFeishuSubscriptionAutoPausedCard,
  formatSubscriptionScheduleLabel,
  type ChannelSubscriptionFrequency,
  type FeishuCardImageItem,
  type FeishuInternalExecuteStreamEvent,
} from '@repo/shared';
import { decryptChannelSecret } from '@repo/shared/server';
import { startFeishuInternalExecute } from '../../internal/feishu/_lib/execute-service';
import { sendFeishuCardMessage, verifyFeishuAppCredentials } from './feishu-client';
import {
  defaultDownloadImage,
  uploadRemoteImageToFeishu,
  type DownloadPushImageFn,
} from './feishu-push';

export interface RunFeishuBriefingInput {
  userId: string;
  subscriptionId: string;
  trigger: 'schedule' | 'manual';
}

export interface RunFeishuBriefingDeps {
  db?: ChannelDbClient;
  fetchFn?: typeof fetch;
  decryptSecretFn?: (encrypted: string) => string;
  downloadImageFn?: DownloadPushImageFn;
  startExecuteFn?: typeof startFeishuInternalExecute;
  verifyCredentialsFn?: typeof verifyFeishuAppCredentials;
  sendCardFn?: typeof sendFeishuCardMessage;
  loadContextFn?: typeof loadRecentUserWorkspaceDigestContext;
  publicBaseUrl?: string | null;
  nowFn?: () => Date;
}

export type RunFeishuBriefingResult =
  | {
      ok: true;
      status: 'success' | 'partial' | 'approval_pending';
      feishuMessageId: string;
      conversationId: string;
    }
  | {
      ok: false;
      code: string;
      error: string;
      autoPaused: boolean;
    };

const DAY_MS = 24 * 60 * 60 * 1000;

/** 消费 NDJSON 流并捕获完成事件或审批暂停事件 */
async function readBriefingExecuteStream(stream: ReadableStream<Uint8Array>): Promise<{
  completed: Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }> | null;
  approvalRequired: Extract<FeishuInternalExecuteStreamEvent, { type: 'approval_required' }> | null;
  failed: Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null;
}> {
  const text = await new Response(stream).text();
  let completed: Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }> | null = null;
  let approvalRequired: Extract<
    FeishuInternalExecuteStreamEvent,
    { type: 'approval_required' }
  > | null = null;
  let failed: Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null = null;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const ev = JSON.parse(trimmed) as FeishuInternalExecuteStreamEvent;
      if (ev.type === 'completed') {
        completed = ev;
      } else if (ev.type === 'approval_required') {
        approvalRequired = ev;
      } else if (ev.type === 'failed') {
        failed = ev;
      }
    } catch {
      // 忽略残片行
    }
  }

  return { completed, approvalRequired, failed };
}

/** 构造注入定时简报执行上下文的近期私有资料提示 */
function buildDigestContextPrompt(input: {
  title: string;
  prompt: string;
  scheduleLabel: string;
  recentDocuments: Array<{ name: string; knowledgeBaseName: string }>;
  recentConversations: Array<{ title: string }>;
}): string {
  const docLines =
    input.recentDocuments.length > 0
      ? input.recentDocuments
          .map((d, idx) => `${idx + 1}. 《${d.name}》（所属库：${d.knowledgeBaseName}）`)
          .join('\n')
      : '（本周期暂无新增入库文档，请优先使用 knowledge_search 检索已有知识库内容）';

  const convLines =
    input.recentConversations.length > 0
      ? input.recentConversations.map((c, idx) => `${idx + 1}. ${c.title}`).join('\n')
      : '（本周期暂无近期工作台/飞书对话产出）';

  return (
    `【定时简报自动执行任务 · ${input.title}（${input.scheduleLabel}）】\n\n` +
    `近期入库资料清单：\n${docLines}\n\n` +
    `近期会话产出清单：\n${convLines}\n\n` +
    `请根据以下订阅要求，必要时主动检索知识库与外部信息，产出精炼、可直接阅读的图文或文字简报（单条配图不超过 3 张）：\n` +
    `${input.prompt}`
  );
}

/** 执行一次飞书订阅简报：支持自动注入上下文、远程审批联动及连续失败 3 次自动暂停 */
export async function executeFeishuSubscriptionBriefing(
  input: RunFeishuBriefingInput,
  deps: RunFeishuBriefingDeps = {}
): Promise<RunFeishuBriefingResult> {
  const {
    db = prisma,
    fetchFn = fetch,
    decryptSecretFn: decryptFn = decryptChannelSecret,
    downloadImageFn = defaultDownloadImage,
    startExecuteFn = startFeishuInternalExecute,
    verifyCredentialsFn = verifyFeishuAppCredentials,
    sendCardFn = sendFeishuCardMessage,
    loadContextFn = loadRecentUserWorkspaceDigestContext,
    publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL,
    nowFn = () => new Date(),
  } = deps;
  const now = nowFn();

  const subscription = await getUserChannelSubscription(input.userId, input.subscriptionId, db);
  if (!subscription) {
    return {
      ok: false,
      code: 'SUBSCRIPTION_NOT_FOUND',
      error: '未找到对应的定时简报订阅',
      autoPaused: false,
    };
  }

  const binding = await getUserChannelBinding(input.userId, 'feishu', db);
  const receiveId = subscription.targetChatId?.trim() || binding?.externalUserId?.trim() || '';
  const receiveIdType: 'chat_id' | 'open_id' = subscription.targetChatId?.trim()
    ? 'chat_id'
    : 'open_id';

  const recordFailureAndMaybeNotify = async (code: string, error: string): Promise<RunFeishuBriefingResult> => {
    const marked = await markChannelSubscriptionRunResult(
      {
        userId: input.userId,
        subscriptionId: subscription.id,
        status: 'failed',
        error,
        runAt: now,
      },
      db
    );

    if (marked.autoPaused && binding?.status === 'connected' && receiveId) {
      try {
        const appSecret = decryptFn(binding.encryptedAppSecret);
        await sendCardFn(
          {
            appId: binding.appId,
            appSecret,
            receiveId,
            receiveIdType,
            card: buildFeishuSubscriptionAutoPausedCard({
              title: subscription.title,
              reason: error,
              publicBaseUrl,
            }) as unknown as Record<string, unknown>,
          },
          { fetchFn }
        );
      } catch {
        // 告警卡投递失败不覆盖真实错误
      }
    }

    return {
      ok: false,
      code,
      error,
      autoPaused: marked.autoPaused,
    };
  };

  if (!binding || binding.status !== 'connected' || !receiveId) {
    return recordFailureAndMaybeNotify(
      'FEISHU_NOT_READY',
      '飞书渠道尚未连接或缺少接收者 Open ID，无法投递定时简报'
    );
  }

  const appSecret = decryptFn(binding.encryptedAppSecret);
  const scheduleLabel = formatSubscriptionScheduleLabel({
    frequency: subscription.frequency as ChannelSubscriptionFrequency,
    dayOfWeek: subscription.dayOfWeek,
    hour: subscription.hour,
    minute: subscription.minute,
  });

  const lookbackMs = subscription.frequency === 'weekly' ? 7 * DAY_MS : DAY_MS;
  const recentCtx = await loadContextFn(input.userId, new Date(now.getTime() - lookbackMs), db);
  const promptWithContext = buildDigestContextPrompt({
    title: subscription.title,
    prompt: subscription.prompt,
    scheduleLabel,
    recentDocuments: recentCtx.recentDocuments,
    recentConversations: recentCtx.recentConversations,
  });

  let stream: ReadableStream<Uint8Array>;
  try {
    stream = await startExecuteFn(
      {
        userId: input.userId,
        externalChatId: receiveId,
        chatType: receiveIdType === 'chat_id' ? 'group' : 'p2p',
        userDisplayText: `[定时简报] ${subscription.title}`,
        messages: [{ role: 'user', content: promptWithContext }],
      },
      new AbortController().signal,
      { db }
    );
  } catch (err) {
    return recordFailureAndMaybeNotify(
      'BRIEFING_EXECUTE_REJECTED',
      err instanceof Error ? err.message : '定时简报执行准入失败'
    );
  }

  const { completed, approvalRequired, failed } = await readBriefingExecuteStream(stream);

  // 分支 1：简报触发了外部写操作，投递 Phase 2A 远程审批卡等待拍板
  if (approvalRequired) {
    const pendingCard = buildFeishuApprovalPendingCard({
      callId: approvalRequired.approval.callId,
      toolName: approvalRequired.approval.toolName,
      toolDisplayName: approvalRequired.approval.toolDisplayName,
      serverName: approvalRequired.approval.serverName,
      host: approvalRequired.approval.host,
      params: approvalRequired.approval.params,
      expiresAt: approvalRequired.approval.expiresAt,
      retryNotice: `来自定时简报「${subscription.title}」，批准后将完成外部写入。`,
    });

    if (!pendingCard.ok) {
      return recordFailureAndMaybeNotify('APPROVAL_CARD_TOO_LARGE', pendingCard.reason);
    }

    const sendRes = await sendCardFn(
      {
        appId: binding.appId,
        appSecret,
        receiveId,
        receiveIdType,
        card: pendingCard.card as unknown as Record<string, unknown>,
      },
      { fetchFn }
    );
    if (!sendRes.ok) {
      return recordFailureAndMaybeNotify('FEISHU_SEND_FAILED', sendRes.error);
    }

    await upsertChannelSessionAnchor(
      {
        userId: input.userId,
        channelType: 'feishu',
        externalMessageId: sendRes.messageId,
        externalChatId: receiveId,
        anchorType: 'approval_pending',
        conversationId: approvalRequired.conversationId,
        payloadMeta: {
          shortTitle: subscription.title,
          approvalScope: approvalRequired.approvalScope,
          approval: approvalRequired.approval,
          resumeUserPrompt: promptWithContext,
          userDisplayText: `[定时简报] ${subscription.title}`,
          chatType: receiveIdType === 'chat_id' ? 'group' : 'p2p',
        } as unknown as Prisma.InputJsonValue,
      },
      db
    );

    await markChannelSubscriptionRunResult(
      {
        userId: input.userId,
        subscriptionId: subscription.id,
        status: 'approval_pending',
        runAt: now,
      },
      db
    );

    return {
      ok: true,
      status: 'approval_pending',
      feishuMessageId: sendRes.messageId,
      conversationId: approvalRequired.conversationId,
    };
  }

  if (failed || !completed) {
    return recordFailureAndMaybeNotify(
      failed?.code || 'BRIEFING_EXECUTION_FAILED',
      failed?.message || '定时简报未产出有效正文或配图'
    );
  }

  // 分支 2：正常或部分配图完成，转传生成图后发送带三按钮反馈的简报卡片
  const cardImages: FeishuCardImageItem[] = [];
  const rawSucceeded = completed.images.filter((i) => i.status === 'succeeded' && Boolean(i.url)).slice(0, 3);
  if (rawSucceeded.length > 0) {
    const auth = await verifyCredentialsFn({ appId: binding.appId, appSecret }, { fetchFn });
    if (auth.ok) {
      for (const img of rawSucceeded) {
        const key = await uploadRemoteImageToFeishu(
          img.url!,
          auth.tenantAccessToken,
          fetchFn,
          downloadImageFn
        );
        if (key) {
          cardImages.push({ feishuImgKey: key });
        }
      }
    }
  }

  const card = buildFeishuBriefingCard({
    subscriptionId: subscription.id,
    subscriptionTitle: subscription.title,
    scheduleLabel,
    copyText: completed.copyText,
    images: cardImages,
    citations: completed.citations,
    conversationId: completed.conversationId,
    publicBaseUrl,
    outcome: completed.outcome,
  });

  const sent = await sendCardFn(
    {
      appId: binding.appId,
      appSecret,
      receiveId,
      receiveIdType,
      card: card as unknown as Record<string, unknown>,
    },
    { fetchFn }
  );
  if (!sent.ok) {
    return recordFailureAndMaybeNotify('FEISHU_SEND_FAILED', sent.error);
  }

  await upsertChannelSessionAnchor(
    {
      userId: input.userId,
      channelType: 'feishu',
      externalMessageId: sent.messageId,
      externalChatId: receiveId,
      anchorType: 'briefing_delivered',
      conversationId: completed.conversationId,
      channelMessageId: completed.channelMessageId,
      payloadMeta: {
        subscriptionId: subscription.id,
        subscriptionTitle: subscription.title,
        scheduleLabel,
        copyText: completed.copyText,
        images: cardImages,
        citations: completed.citations,
        outcome: completed.outcome,
      } as unknown as Prisma.InputJsonValue,
    },
    db
  );

  await markChannelSubscriptionRunResult(
    {
      userId: input.userId,
      subscriptionId: subscription.id,
      status: completed.outcome,
      runAt: now,
    },
    db
  );

  return {
    ok: true,
    status: completed.outcome,
    feishuMessageId: sent.messageId,
    conversationId: completed.conversationId,
  };
}
