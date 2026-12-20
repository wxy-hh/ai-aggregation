/**
 * Worker 侧飞书定时简报自然语言管理与反馈回调服务（PRD-06 场景 4 / ADR-0095）
 *
 * 复用同一核心反馈处理逻辑支持两种等价闭环入口：
 * 1. 简报卡片 JSON 2.0 按钮回调（👍 有帮助 / 👎 噪音 / ⏸️ 暂停订阅）
 * 2. 引用简报卡片回复文字兜底（有帮助 / 噪音 / 暂停订阅）
 */

import type { ChannelSubscription, Prisma, UserChannelBinding } from '@repo/db';
import {
  createUserChannelSubscription,
  deleteUserChannelSubscription,
  getUserChannelSessionAnchor,
  listUserChannelSubscriptions,
  prisma,
  recordChannelSubscriptionFeedback,
  transitionUserChannelSessionAnchor,
  updateUserChannelSubscription,
  type ChannelDbClient,
} from '@repo/db';
import {
  buildFeishuBriefingCard,
  buildFeishuSubscriptionCreatedCard,
  buildFeishuSubscriptionListCard,
  CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
  computeNextSubscriptionRunAt,
  formatSubscriptionScheduleLabel,
  type ChannelSubscriptionFeedbackAction,
  type ChannelSubscriptionFrequency,
  type ChannelSubscriptionLastRunStatus,
  type ChannelSubscriptionStatus,
  type ChannelSubscriptionSummary,
  type FeishuBriefingCardCallbackValue,
  type FeishuCardCallbackResponse,
  type FeishuCardImageItem,
  type FeishuCardJson,
  type ParsedSubscriptionCommand,
} from '@repo/shared';
import type { FeishuRawCardActionEvent } from './approval-service';
import { resolveWebInternalUrl } from './chat-delivery';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

export interface FeishuBriefingServiceDeps {
  db?: ChannelDbClient;
  fetchFn?: typeof fetch;
  webInternalUrl?: string;
  internalSecret?: string;
  publicBaseUrl?: string | null;
  briefingNowFn?: () => Date;
}

const VALID_FEEDBACK_ACTIONS = new Set<ChannelSubscriptionFeedbackAction>([
  'helpful',
  'noise',
  'pause',
]);

function toSubscriptionSummary(sub: ChannelSubscription): ChannelSubscriptionSummary {
  const frequency = sub.frequency as ChannelSubscriptionFrequency;
  return {
    id: sub.id,
    channelType: 'feishu',
    title: sub.title,
    prompt: sub.prompt,
    frequency,
    dayOfWeek: sub.dayOfWeek,
    hour: sub.hour,
    minute: sub.minute,
    timezone: sub.timezone,
    scheduleLabel: formatSubscriptionScheduleLabel({
      frequency,
      dayOfWeek: sub.dayOfWeek,
      hour: sub.hour,
      minute: sub.minute,
    }),
    status: sub.status as ChannelSubscriptionStatus,
    pauseReason: sub.pauseReason ?? null,
    consecutiveFailures: sub.consecutiveFailures,
    helpfulCount: sub.helpfulCount,
    noiseCount: sub.noiseCount,
    lastRunAt: sub.lastRunAt ? sub.lastRunAt.toISOString() : null,
    lastRunStatus: (sub.lastRunStatus as ChannelSubscriptionLastRunStatus | null) ?? null,
    lastError: sub.lastError ?? null,
    nextRunAt: sub.nextRunAt.toISOString(),
    createdAt: sub.createdAt.toISOString(),
    updatedAt: sub.updatedAt.toISOString(),
  };
}

function getFeedbackConfirmText(action: ChannelSubscriptionFeedbackAction, title?: string): string {
  const label = title ? `「${title}」` : '';
  if (action === 'helpful') {
    return `已记录对简报${label}的正向反馈，后续会继续沿用你的偏好。`;
  }
  if (action === 'noise') {
    return `已记录对简报${label}的降噪反馈，你可以在「我的订阅」中随时微调指令。`;
  }
  return `已暂停定时简报${label}。发送「恢复订阅${title ? ` ${title}` : ''}」可随时重新开启。`;
}

function resolveSubscriptionTarget(
  rows: ChannelSubscription[],
  targetIndex: number | null,
  targetQuery: string
):
  | { ok: true; subscription: ChannelSubscription }
  | { ok: false; message: string } {
  if (rows.length === 0) {
    return {
      ok: false,
      message:
        '你目前还没有配置定时简报，可以直接发一句「每周五 17:00 汇总本周资料推给我」创建一条。',
    };
  }

  if (targetIndex !== null) {
    const picked = rows[targetIndex - 1];
    if (!picked) {
      return {
        ok: false,
        message: `未找到第 ${targetIndex} 条订阅，当前共有 ${rows.length} 条；发送「我的订阅」可查看准确序号。`,
      };
    }
    return { ok: true, subscription: picked };
  }

  const trimmedQuery = targetQuery.trim().toLowerCase();
  if (trimmedQuery) {
    const matched = rows.filter(
      (row) =>
        row.title.toLowerCase().includes(trimmedQuery) ||
        row.prompt.toLowerCase().includes(trimmedQuery)
    );
    if (matched.length === 1) {
      return { ok: true, subscription: matched[0]! };
    }
    if (matched.length > 1) {
      const names = matched.map((m, idx) => `${idx + 1}. ${m.title}`).join('、');
      return {
        ok: false,
        message: `匹配到多条定时简报（${names}），请发送「我的订阅」查看序号并用「第 1 个」指定。`,
      };
    }
    return {
      ok: false,
      message: `未找到名称包含「${targetQuery.trim()}」的订阅，发送「我的订阅」可查看全部列表。`,
    };
  }

  if (rows.length === 1) {
    return { ok: true, subscription: rows[0]! };
  }

  return {
    ok: false,
    message: `当前共有 ${rows.length} 条定时简报，请发送「我的订阅」后按序号指定（如「暂停订阅 第1个」）。`,
  };
}

/** 处理飞书聊天流自然语言定时简报管理指令（查看 / 新建 / 启停 / 删除 / 立即试跑） */
export async function handleFeishuSubscriptionCommand(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  api: FeishuBotApi;
  command: ParsedSubscriptionCommand;
  deps?: FeishuBriefingServiceDeps;
}): Promise<void> {
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const fetchFn = deps.fetchFn ?? fetch;
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const now = (deps.briefingNowFn ?? (() => new Date()))();
  const { binding, bundle, api, command } = input;

  if (command.kind === 'rejected_frequency') {
    await api.replyText(bundle.primaryMessageId, command.reason);
    return;
  }

  if (command.kind === 'list') {
    const rows = await listUserChannelSubscriptions(binding.userId, 'feishu', db);
    await api.replyCard(
      bundle.primaryMessageId,
      buildFeishuSubscriptionListCard({
        subscriptions: rows.map(toSubscriptionSummary),
        publicBaseUrl,
      })
    );
    return;
  }

  if (command.kind === 'create') {
    const nextRunAt = computeNextSubscriptionRunAt(
      {
        frequency: command.frequency,
        dayOfWeek: command.dayOfWeek,
        hour: command.hour,
        minute: command.minute,
        timezone: CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
      },
      now
    );

    const created = await createUserChannelSubscription(
      {
        userId: binding.userId,
        channelType: 'feishu',
        title: command.title,
        prompt: command.prompt,
        frequency: command.frequency,
        dayOfWeek: command.dayOfWeek,
        hour: command.hour,
        minute: command.minute,
        timezone: CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
        targetChatId: bundle.chatType === 'group' ? bundle.chatId : null,
        nextRunAt,
      },
      db
    );

    if (!created.ok) {
      await api.replyText(bundle.primaryMessageId, created.message);
      return;
    }

    await api.replyCard(
      bundle.primaryMessageId,
      buildFeishuSubscriptionCreatedCard({
        subscription: toSubscriptionSummary(created.subscription),
        publicBaseUrl,
      })
    );
    return;
  }

  const rows = await listUserChannelSubscriptions(binding.userId, 'feishu', db);
  const resolved = resolveSubscriptionTarget(rows, command.targetIndex, command.targetQuery);
  if (!resolved.ok) {
    await api.replyText(bundle.primaryMessageId, resolved.message);
    return;
  }
  const target = resolved.subscription;

  if (command.kind === 'pause') {
    await updateUserChannelSubscription(
      binding.userId,
      target.id,
      {
        status: 'paused',
        pauseReason: '用户通过飞书消息指令暂停订阅',
      },
      db
    );
    await api.replyText(
      bundle.primaryMessageId,
      `已暂停定时简报「${target.title}」。发送「恢复订阅 ${target.title}」可随时重启。`
    );
    return;
  }

  if (command.kind === 'resume') {
    await updateUserChannelSubscription(
      binding.userId,
      target.id,
      { status: 'active' },
      db
    );
    const label = formatSubscriptionScheduleLabel({
      frequency: target.frequency as ChannelSubscriptionFrequency,
      dayOfWeek: target.dayOfWeek,
      hour: target.hour,
      minute: target.minute,
    });
    await api.replyText(
      bundle.primaryMessageId,
      `已恢复定时简报「${target.title}」（${label}），将按既定周期为你推送。`
    );
    return;
  }

  if (command.kind === 'delete') {
    await deleteUserChannelSubscription(binding.userId, target.id, db);
    await api.replyText(bundle.primaryMessageId, `已删除定时简报「${target.title}」。`);
    return;
  }

  // command.kind === 'run_now'
  const webInternalUrl = resolveWebInternalUrl(deps.webInternalUrl);
  const internalSecret =
    deps.internalSecret ??
    process.env.INTERNAL_CHANNEL_SECRET?.trim() ??
    '';

  try {
    const response = await fetchFn(`${webInternalUrl}/api/internal/feishu/run-briefing`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(internalSecret ? { Authorization: `Bearer ${internalSecret}` } : {}),
      },
      body: JSON.stringify({
        userId: binding.userId,
        subscriptionId: target.id,
      }),
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
    } | null;

    if (!response.ok || !payload?.ok) {
      await api.replyText(
        bundle.primaryMessageId,
        payload?.error || `立即执行「${target.title}」未成功（HTTP ${response.status}），请稍后重试。`
      );
      return;
    }

    await api.addReaction(bundle.primaryMessageId, 'OK').catch(() => undefined);
  } catch (error) {
    await api.replyText(
      bundle.primaryMessageId,
      `立即执行「${target.title}」失败：${error instanceof Error ? error.message : '内部服务暂不可用'}`
    );
  }
}

interface StoredBriefingAnchorMeta {
  subscriptionId?: string;
  subscriptionTitle?: string;
  scheduleLabel?: string;
  copyText?: string;
  images?: FeishuCardImageItem[];
  citations?: string[];
  conversationId?: string | null;
  outcome?: 'success' | 'partial';
}

function buildUpdatedBriefingCard(input: {
  subscription: ChannelSubscription;
  meta: StoredBriefingAnchorMeta;
  action: ChannelSubscriptionFeedbackAction;
  publicBaseUrl: string | null;
}): FeishuCardJson {
  const feedbackState = input.action === 'pause' ? 'paused' : input.action;
  const fallbackLabel = formatSubscriptionScheduleLabel({
    frequency: input.subscription.frequency as ChannelSubscriptionFrequency,
    dayOfWeek: input.subscription.dayOfWeek,
    hour: input.subscription.hour,
    minute: input.subscription.minute,
  });

  return buildFeishuBriefingCard({
    subscriptionId: input.subscription.id,
    subscriptionTitle: input.meta.subscriptionTitle || input.subscription.title,
    scheduleLabel: input.meta.scheduleLabel || fallbackLabel,
    copyText: input.meta.copyText || input.subscription.prompt,
    images: Array.isArray(input.meta.images) ? input.meta.images : [],
    citations: Array.isArray(input.meta.citations) ? input.meta.citations : [],
    conversationId: input.meta.conversationId ?? null,
    publicBaseUrl: input.publicBaseUrl,
    outcome: input.meta.outcome ?? 'success',
    feedbackState,
  });
}

async function applyBriefingFeedback(input: {
  userId: string;
  externalMessageId: string;
  subscriptionId?: string | null;
  action: ChannelSubscriptionFeedbackAction;
  db: ChannelDbClient;
  publicBaseUrl: string | null;
}): Promise<
  | { status: 'updated'; subscription: ChannelSubscription; card: FeishuCardJson }
  | { status: 'already_done' }
  | { status: 'mismatch' }
  | { status: 'not_found' }
> {
  const targetMessageId = input.externalMessageId.trim();
  if (!targetMessageId) {
    return { status: 'not_found' };
  }

  // 严格先校验存在且处于可反馈态的简报锚点，杜绝缺失/伪造锚点绕过 CAS 无限刷反馈计数
  const anchor = await getUserChannelSessionAnchor(
    input.userId,
    'feishu',
    targetMessageId,
    input.db
  );
  if (!anchor) {
    return { status: 'not_found' };
  }

  const anchorMeta = (anchor.payloadMeta as StoredBriefingAnchorMeta | null) ?? {};
  // 强制以服务端锚点落库的 subscriptionId 作为唯一权威来源，所有校验必须在消耗 CAS 锚点之前完成
  const anchorSubscriptionId =
    typeof anchorMeta.subscriptionId === 'string' ? anchorMeta.subscriptionId.trim() : '';
  if (!anchorSubscriptionId) {
    return { status: 'not_found' };
  }

  const requestedSubId = input.subscriptionId?.trim() ?? '';
  if (requestedSubId && requestedSubId !== anchorSubscriptionId) {
    return { status: 'mismatch' };
  }

  if (anchor.anchorType === 'briefing_feedback_done') {
    return { status: 'already_done' };
  }
  if (anchor.anchorType !== 'briefing_delivered') {
    return { status: 'not_found' };
  }

  const cas = await transitionUserChannelSessionAnchor(
    {
      userId: input.userId,
      channelType: 'feishu',
      externalMessageId: targetMessageId,
      expectedAnchorTypes: ['briefing_delivered'],
      nextAnchorType: 'briefing_feedback_done',
      payloadMeta: {
        ...anchorMeta,
        feedbackState: input.action === 'pause' ? 'paused' : input.action,
      } as unknown as Prisma.InputJsonValue,
    },
    input.db
  );
  if (!cas.updated) {
    return { status: 'already_done' };
  }

  const updatedSub = await recordChannelSubscriptionFeedback(
    input.userId,
    anchorSubscriptionId,
    input.action,
    input.db
  );
  if (!updatedSub) {
    return { status: 'not_found' };
  }

  return {
    status: 'updated',
    subscription: updatedSub,
    card: buildUpdatedBriefingCard({
      subscription: updatedSub,
      meta: anchorMeta,
      action: input.action,
      publicBaseUrl: input.publicBaseUrl,
    }),
  };
}

/** 处理飞书简报卡片 JSON 2.0 回调事件（👍 有帮助 / 👎 噪音 / ⏸️ 暂停订阅） */
export async function handleFeishuBriefingCardCallback(input: {
  binding: UserChannelBinding;
  rawEvent: FeishuRawCardActionEvent;
  api: FeishuBotApi;
  deps?: FeishuBriefingServiceDeps;
}): Promise<FeishuCardCallbackResponse> {
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const { binding, rawEvent } = input;

  // 属主强校验 Fail-Closed：绑定属主 Open ID 或回调操作者任一缺失即拒绝，与审批回调保持同一安全基线
  const ownerOpenId = binding.externalUserId?.trim() ?? '';
  const operatorOpenId = rawEvent.operator?.open_id?.trim() ?? '';
  if (!ownerOpenId || !operatorOpenId || operatorOpenId !== ownerOpenId) {
    return {
      toast: { type: 'warning', content: '仅绑定账号本人可操作此简报订阅。' },
    };
  }

  const rawValue = (rawEvent.action?.value ?? {}) as Partial<FeishuBriefingCardCallbackValue>;
  if (
    rawValue.kind !== 'briefing' ||
    !rawValue.action ||
    !VALID_FEEDBACK_ACTIONS.has(rawValue.action) ||
    typeof rawValue.subscriptionId !== 'string' ||
    !rawValue.subscriptionId.trim()
  ) {
    return {
      toast: { type: 'error', content: '简报回调参数无效，请尝试引用卡片回复反馈。' },
    };
  }

  const externalMessageId =
    rawEvent.context?.open_message_id?.trim() || rawEvent.open_message_id?.trim() || '';
  if (!externalMessageId) {
    return {
      toast: { type: 'error', content: '缺少简报卡片消息标识，请引用卡片回复反馈。' },
    };
  }

  const applied = await applyBriefingFeedback({
    userId: binding.userId,
    externalMessageId,
    subscriptionId: rawValue.subscriptionId,
    action: rawValue.action,
    db,
    publicBaseUrl,
  });

  if (applied.status === 'mismatch') {
    return {
      toast: { type: 'error', content: '简报卡片与目标订阅不匹配，操作已拒绝。' },
    };
  }
  if (applied.status === 'already_done') {
    return {
      toast: { type: 'info', content: '该条简报已记录过反馈。' },
    };
  }
  if (applied.status === 'not_found') {
    return {
      toast: { type: 'warning', content: '对应定时简报已被删除或不存在。' },
    };
  }

  return {
    toast: {
      type: 'success',
      content: getFeedbackConfirmText(rawValue.action, applied.subscription.title),
    },
    card: {
      type: 'raw',
      data: applied.card,
    },
  };
}

/** 处理引用简报卡片回复文字的兜底反馈（有帮助 / 噪音 / 暂停订阅） */
export async function handleFeishuBriefingTextFeedback(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  action: ChannelSubscriptionFeedbackAction;
  anchorExternalMessageId: string;
  api: FeishuBotApi;
  deps?: FeishuBriefingServiceDeps;
}): Promise<void> {
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;

  const applied = await applyBriefingFeedback({
    userId: input.binding.userId,
    externalMessageId: input.anchorExternalMessageId,
    action: input.action,
    db,
    publicBaseUrl,
  });

  if (applied.status === 'already_done') {
    await input.api.replyText(
      input.bundle.primaryMessageId,
      '该条简报已记录过反馈，发送「我的订阅」可统一调整订阅状态。'
    );
    return;
  }
  if (applied.status !== 'updated') {
    await input.api.replyText(
      input.bundle.primaryMessageId,
      applied.status === 'mismatch'
        ? '简报卡片与目标订阅不匹配，操作已拒绝。'
        : '未找到该简报对应的订阅，可能已被删除；发送「我的订阅」可查看当前列表。'
    );
    return;
  }

  await input.api.patchCard(input.anchorExternalMessageId, applied.card).catch(() => undefined);
  await input.api.replyText(
    input.bundle.primaryMessageId,
    getFeedbackConfirmText(input.action, applied.subscription.title)
  );
}
