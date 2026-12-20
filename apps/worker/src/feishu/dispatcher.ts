/**
 * 飞书入站 Bundle 总调度器（PRD-06 / ADR-0093）
 *
 * 按优先级执行：OwnerOnlyGroupGuard → 查询引用锚点/知识库/补救槽 → R1–R15 路由 → 分发入库、纠错、快捷收尾或复合图文对话。
 */

import type { UserChannelBinding } from '@repo/db';
import {
  buildFeishuHelpCard,
  buildFeishuKbListCard,
  FEISHU_SESSION_CONTINUE_WINDOW_MS,
  FEISHU_VOICE_FALLBACK_TEXT,
  routeFeishuInboundBundle,
  type FeishuReplyAnchorType,
} from '@repo/shared';
import {
  getUserChannelSessionAnchor,
  prisma,
  type ChannelDbClient,
} from '@repo/db';
import {
  executeFeishuIngestBundle,
  peekFeishuRescueSlot,
  type FeishuIngestDeps,
  type FeishuRedisLike,
} from './ingest-service';
import {
  handleFeishuIngestCorrection,
  type FeishuCorrectionDeps,
} from './correction-service';
import {
  executeFeishuCompositeChat,
  handleFeishuPartialImageRetry,
  type FeishuChatOrchestratorDeps,
} from './chat-orchestrator';
import {
  ActiveRunTracker,
  getSharedActiveRunTracker,
} from './active-run-tracker';
import {
  handleFeishuApprovalTextFallback,
  type FeishuApprovalServiceDeps,
} from './approval-service';
import {
  handleFeishuChatResultShortcut,
  type FeishuResultShortcutDeps,
} from './result-shortcut-service';
import {
  handleFeishuBriefingTextFeedback,
  handleFeishuSubscriptionCommand,
  type FeishuBriefingServiceDeps,
} from './subscription-service';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

export interface FeishuBundleDispatcherDeps
  extends FeishuIngestDeps,
    FeishuCorrectionDeps,
    FeishuChatOrchestratorDeps,
    FeishuResultShortcutDeps,
    FeishuApprovalServiceDeps,
    FeishuBriefingServiceDeps {
  db?: ChannelDbClient;
  redis?: FeishuRedisLike | null;
  activeRunTracker?: ActiveRunTracker;
  onApprovalTextDecision?: (params: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    decision: 'approve' | 'reject';
    anchorExternalMessageId: string;
    api: FeishuBotApi;
  }) => Promise<void>;
  onCorrectionRequest?: (params: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    route: ReturnType<typeof routeFeishuInboundBundle>;
    anchorExternalMessageId: string;
    api: FeishuBotApi;
  }) => Promise<void>;
  onCompositeChatRequest?: (params: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    route: ReturnType<typeof routeFeishuInboundBundle>;
    api: FeishuBotApi;
  }) => Promise<void>;
  onChatResultShortcutRequest?: (params: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    route: ReturnType<typeof routeFeishuInboundBundle>;
    anchorExternalMessageId: string;
    api: FeishuBotApi;
  }) => Promise<void>;
}

/** 分发并处理单个聚合后的飞书入站消息 Bundle */
export async function dispatchFeishuBundle(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  api: FeishuBotApi;
  deps?: FeishuBundleDispatcherDeps;
}): Promise<void> {
  let binding = input.binding;
  const { bundle, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;

  // 0. 若手动接入留空 Open ID，则在首条私聊消息（含「帮助」）到达时原子自动绑定属主 Open ID
  if (bundle.chatType === 'p2p' && !binding.externalUserId && bundle.senderOpenId) {
    const candidateDb = db as {
      userChannelBinding?: {
        updateMany?: (args: unknown) => Promise<{ count?: number }>;
      };
    };
    if (typeof candidateDb.userChannelBinding?.updateMany === 'function') {
      await candidateDb.userChannelBinding.updateMany({
        where: { id: binding.id, externalUserId: null },
        data: { externalUserId: bundle.senderOpenId },
      });
    }
    binding = {
      ...binding,
      externalUserId: bundle.senderOpenId,
    };
  }

  // 1. 若引用了历史消息，先查本人名下卡片锚点（只读，不含副作用）
  let replyAnchor: Awaited<ReturnType<typeof getUserChannelSessionAnchor>> = null;
  if (bundle.parentId) {
    replyAnchor = await getUserChannelSessionAnchor(
      binding.userId,
      'feishu',
      bundle.parentId,
      db
    );
  }

  // 2. 先基于轻路径做 OwnerOnlyGroupGuard；未通过时不查知识库、不扣费、只回轻量拒绝
  const preRoute = routeFeishuInboundBundle({
    chatType: bundle.chatType,
    senderOpenId: bundle.senderOpenId,
    bindingExternalUserId: binding.externalUserId,
    items: [],
    combinedText: bundle.combinedText,
    urls: bundle.urls,
    hasFile: bundle.hasFile,
    imageCount: bundle.imageMessages.length,
    hasMergeForward: bundle.hasMergeForward,
    hasAudio: bundle.hasAudio,
    replyToAnchorType: (replyAnchor?.anchorType as FeishuReplyAnchorType | undefined) ?? null,
  });

  if (!preRoute.ownerGuard.allowed) {
    await api.replyText(
      bundle.primaryMessageId,
      preRoute.ownerGuard.reason || '当前仅支持绑定账号本人在群内操作机器人。'
    );
    return;
  }

  // 3. 查询用户名下活跃知识库与 5 分钟反爬补救槽状态
  const [userKbs, rescueSlot] = await Promise.all([
    db.knowledgeBase.findMany({
      where: { userId: binding.userId, status: 'active' },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        name: true,
        _count: { select: { documents: { where: { deletedAt: null } } } },
      },
    }),
    peekFeishuRescueSlot(deps.redis, binding.userId, bundle.chatId),
  ]);

  const kbOptions = userKbs.map((kb) => ({
    id: kb.id,
    name: kb.name,
    documentCount: kb._count.documents,
  }));

  const route = routeFeishuInboundBundle({
    chatType: bundle.chatType,
    senderOpenId: bundle.senderOpenId,
    bindingExternalUserId: binding.externalUserId,
    items: bundle.messages.map((m) => ({
      kind: (m.msgType as 'text') || 'text',
      text: m.text,
      urls: m.urls,
      fileName: m.fileName,
      imageKeys: m.imageKeys,
    })),
    combinedText: bundle.combinedText,
    urls: bundle.urls,
    hasFile: bundle.hasFile,
    imageCount: bundle.imageMessages.length,
    hasMergeForward: bundle.hasMergeForward,
    hasAudio: bundle.hasAudio,
    replyToAnchorType: (replyAnchor?.anchorType as FeishuReplyAnchorType | undefined) ?? null,
    rescueSlotActive: Boolean(rescueSlot),
    knowledgeBases: kbOptions,
  });

  // 4. 按决策路由精准分派
  if (route.rule === 'R14') {
    await api.replyText(bundle.primaryMessageId, FEISHU_VOICE_FALLBACK_TEXT);
    return;
  }

  if (route.category === 'subscription_command' && route.subscriptionCommand) {
    await handleFeishuSubscriptionCommand({
      binding,
      bundle,
      api,
      command: route.subscriptionCommand,
      deps,
    });
    return;
  }

  if (route.rule === 'R13') {
    if (route.systemShortcut === 'help') {
      await api.replyCard(bundle.primaryMessageId, buildFeishuHelpCard());
    } else {
      await api.replyCard(
        bundle.primaryMessageId,
        buildFeishuKbListCard({
          knowledgeBases: kbOptions,
          defaultKbId: binding.defaultKbId,
        })
      );
    }
    return;
  }

  if (route.rule === 'R11' && bundle.parentId) {
    if (deps.onCorrectionRequest) {
      await deps.onCorrectionRequest({
        binding,
        bundle,
        route,
        anchorExternalMessageId: bundle.parentId,
        api,
      });
      return;
    }
    await handleFeishuIngestCorrection({
      binding,
      bundle,
      route,
      anchorExternalMessageId: bundle.parentId,
      api,
      deps,
    });
    return;
  }

  if (route.category === 'approval_text_decision' && route.approvalDecision && bundle.parentId) {
    if (deps.onApprovalTextDecision) {
      await deps.onApprovalTextDecision({
        binding,
        bundle,
        decision: route.approvalDecision,
        anchorExternalMessageId: bundle.parentId,
        api,
      });
      return;
    }
    await handleFeishuApprovalTextFallback({
      binding,
      bundle,
      decision: route.approvalDecision,
      anchorExternalMessageId: bundle.parentId,
      api,
      deps,
    });
    return;
  }

  if (route.category === 'briefing_text_feedback' && route.briefingFeedback && bundle.parentId) {
    await handleFeishuBriefingTextFeedback({
      binding,
      bundle,
      action: route.briefingFeedback,
      anchorExternalMessageId: bundle.parentId,
      api,
      deps,
    });
    return;
  }

  if (route.rule === 'R12' && bundle.parentId) {
    if (deps.onChatResultShortcutRequest) {
      await deps.onChatResultShortcutRequest({
        binding,
        bundle,
        route,
        anchorExternalMessageId: bundle.parentId,
        api,
      });
      return;
    }
    if (route.chatResultShortcut?.type === 'retry_partial_image') {
      await handleFeishuPartialImageRetry({
        binding,
        bundle,
        anchorExternalMessageId: bundle.parentId,
        imageIndex: route.chatResultShortcut.imageIndex,
        retryAllFailed: route.chatResultShortcut.retryAllFailed,
        api,
        deps,
      });
      return;
    }
    await handleFeishuChatResultShortcut({
      binding,
      bundle,
      route,
      anchorExternalMessageId: bundle.parentId,
      api,
      deps: {
        ...deps,
        onRetryCompositeChat: async ({ conversationId }) => {
          await executeFeishuCompositeChat({
            binding,
            bundle,
            route,
            api,
            deps,
            overrideConversationId: conversationId,
          });
        },
      },
    });
    return;
  }

  if (route.rule === 'R16') {
    // 「最近一条产出」按完成时间取最近 10 分钟内的那张卡（chat_result / chat_partial）
    const latestOutput = await db.channelSessionAnchor.findFirst({
      where: {
        userId: binding.userId,
        channelType: 'feishu',
        externalChatId: bundle.chatId,
        anchorType: { in: ['chat_result', 'chat_partial'] },
        createdAt: { gte: new Date(Date.now() - FEISHU_SESSION_CONTINUE_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { externalMessageId: true },
    });

    // 超窗（10 分钟内无产出）：给引导提示，不写入任何内容，也不进入对话编排
    if (!latestOutput) {
      await api.replyText(
        bundle.primaryMessageId,
        '最近 10 分钟没有可存的内容。长按要存的那张卡片 → 回复「存一下」即可存入知识库。'
      );
      return;
    }
    await handleFeishuChatResultShortcut({
      binding,
      bundle,
      route,
      anchorExternalMessageId: latestOutput.externalMessageId,
      api,
      deps,
    });
    return;
  }

  if (
    route.category === 'ingest_file' ||
    route.category === 'ingest_image' ||
    route.category === 'ingest_url' ||
    route.category === 'ingest_merge_forward' ||
    route.category === 'ingest_text' ||
    route.category === 'ingest_rescue_slot'
  ) {
    await executeFeishuIngestBundle({
      binding,
      bundle,
      route,
      api,
      deps,
      replyAnchor,
    });
    return;
  }

  if (deps.onCompositeChatRequest) {
    await deps.onCompositeChatRequest({
      binding,
      bundle,
      route,
      api,
    });
    return;
  }

  const tracker = deps.activeRunTracker ?? getSharedActiveRunTracker();
  const slotKey = `${binding.id}:${bundle.chatId}`;
  const slotCheck = tracker.tryAcquireOrEnqueue(slotKey, bundle.combinedText || route.strippedText);

  if (!slotCheck.acquired) {
    await api.replyText(
      bundle.primaryMessageId,
      '已收到补充，当前任务完成后将基于你的补充自动续接。'
    );
    return;
  }

  let currentBundle = bundle;
  let currentRoute = route;
  let overrideConvId: string | null | undefined;

  try {
    while (true) {
      const res = await executeFeishuCompositeChat({
        binding,
        bundle: currentBundle,
        route: currentRoute,
        api,
        deps,
        overrideConversationId: overrideConvId,
      });

      const nextQueued = tracker.completeAndDequeue(slotKey, res.conversationId);
      if (!nextQueued) {
        break;
      }

      currentBundle = {
        ...bundle,
        combinedText: nextQueued.text,
        parentId: null,
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        urls: [],
      };
      currentRoute = {
        ...route,
        rule: 'R15',
        category: 'chat_natural',
        strippedText: nextQueued.text,
        urls: [],
      };
      overrideConvId = nextQueued.conversationId;
    }
  } catch (err) {
    tracker.forceRelease(slotKey);
    throw err;
  }
}
