/**
 * 飞书绑定事件发布与 Worker 长连接心跳读取（经 @repo/redis 通信）
 */

import {
  FEISHU_REDIS_KEYS,
  type ChannelHealthHeartbeat,
  type FeishuBindingSyncEvent,
} from '@repo/shared';
import { getRedisClient } from '@repo/redis';

export interface RedisLike {
  publish: (channel: string, message: string) => Promise<unknown>;
  get: (key: string) => Promise<string | null>;
}

/** 通知 Worker 增删或重连对应用户的飞书长连接；Redis 不可用时仅告警，不阻断接口响应 */
export async function publishFeishuBindingEvent(
  event: FeishuBindingSyncEvent,
  redis: RedisLike = getRedisClient()
): Promise<void> {
  try {
    await redis.publish(FEISHU_REDIS_KEYS.bindingEvents, JSON.stringify(event));
  } catch (error) {
    console.warn('[channels] 发布飞书绑定同步事件失败（Worker 将在下次巡检收敛）:', error);
  }
}

/** 读取 Worker 上报的飞书长连接实时心跳 */
export async function readFeishuBindingHealth(
  bindingId: string,
  redis: RedisLike = getRedisClient()
): Promise<ChannelHealthHeartbeat | null> {
  try {
    const raw = await redis.get(FEISHU_REDIS_KEYS.healthKey(bindingId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChannelHealthHeartbeat>;
    if (typeof parsed.online !== 'boolean' || typeof parsed.updatedAt !== 'number') {
      return null;
    }
    return {
      online: parsed.online,
      reason: parsed.reason ?? null,
      updatedAt: parsed.updatedAt,
    };
  } catch (error) {
    console.warn('[channels] 读取飞书长连接健康心跳失败:', error);
    return null;
  }
}
