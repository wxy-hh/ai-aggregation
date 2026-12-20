/**
 * 飞书定时简报订阅列表与新建接口
 * - GET  /api/channels/feishu/subscriptions：查询当前用户订阅列表
 * - POST /api/channels/feishu/subscriptions：支持自然语言描述或结构化参数创建订阅（上限 5 条）
 */

import { NextRequest } from 'next/server';
import {
  createUserChannelSubscription,
  listUserChannelSubscriptions,
} from '@repo/db';
import {
  CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
  computeNextSubscriptionRunAt,
  createChannelSubscriptionSchema,
  deriveSubscriptionTitle,
  parseNaturalSubscriptionCommand,
  type ChannelSubscriptionFrequency,
} from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, ErrorCode, handleAuthError } from '@/lib/api/responses';
import { toChannelSubscriptionSummary } from '@/app/api/channels/_lib/summary';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const rows = await listUserChannelSubscriptions(user.id, 'feishu');
    return createSuccessResponse({
      subscriptions: rows.map(toChannelSubscriptionSummary),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/subscriptions] 获取订阅列表失败:', error);
    return ApiError.internalError('获取定时简报列表失败，请稍后重试');
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = createChannelSubscriptionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiError.badRequest(parsed.error.errors[0]?.message || '订阅参数无效');
    }

    let title: string;
    let prompt: string;
    let frequency: ChannelSubscriptionFrequency;
    let dayOfWeek: number | null;
    let hour: number;
    let minute: number;

    if (parsed.data.naturalText) {
      const nl = parseNaturalSubscriptionCommand(parsed.data.naturalText);
      if (!nl) {
        return ApiError.badRequest(
          '未能识别到推送周期，请在描述中注明「每天」「每个工作日」或「每周X」，例如：每周五 17:00 汇总本周资料推给我'
        );
      }
      if (nl.kind === 'rejected_frequency') {
        return ApiError.badRequest(nl.reason);
      }
      if (nl.kind !== 'create') {
        return ApiError.badRequest('请输入创建定时简报的周期描述，而非管理或查询口令');
      }
      title = nl.title;
      prompt = nl.prompt;
      frequency = nl.frequency;
      dayOfWeek = nl.dayOfWeek;
      hour = nl.hour;
      minute = nl.minute;
    } else {
      prompt = parsed.data.prompt!;
      frequency = parsed.data.frequency!;
      dayOfWeek = frequency === 'weekly' ? (parsed.data.dayOfWeek ?? 5) : null;
      hour = parsed.data.hour ?? 9;
      minute = parsed.data.minute ?? 0;
      title = parsed.data.title?.trim() || deriveSubscriptionTitle(prompt);
    }

    const nextRunAt = computeNextSubscriptionRunAt({
      frequency,
      dayOfWeek,
      hour,
      minute,
      timezone: CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
    });

    const created = await createUserChannelSubscription({
      userId: user.id,
      channelType: 'feishu',
      title,
      prompt,
      frequency,
      dayOfWeek,
      hour,
      minute,
      timezone: CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
      nextRunAt,
    });

    if (!created.ok) {
      return ApiError.badRequest(created.message, ErrorCode.INVALID_REQUEST, { code: created.code });
    }

    return createSuccessResponse(
      { subscription: toChannelSubscriptionSummary(created.subscription) },
      '已创建飞书定时简报订阅',
      201
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/subscriptions] 创建订阅失败:', error);
    return ApiError.internalError('创建定时简报失败，请稍后重试');
  }
}
