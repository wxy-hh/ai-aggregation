/**
 * 多用户飞书 WSClient 长连接池管理器（PRD-06 / ADR-0093）
 *
 * 职责：
 * - 启动时读取全部 status='connected' 绑定并建立独立长连接；
 * - 订阅 Redis `feishu:binding:events` 实现绑定/重连/解绑实时联动；
 * - 定期写入 `feishu:binding:health:<bindingId>` 心跳快照，供 Web `/channels` 推导在线状态；
 * - 入站事件使用 Redis SET NX 严格去重并确保 3 秒内 ACK 不重推。
 */

import * as lark from '@larksuiteoapi/node-sdk';
import {
  listConnectedChannelBindings,
  prisma,
  type UserChannelBinding,
} from '@repo/db';
import { logger } from '@repo/logger';
import {
  buildFeishuHelpCard,
  FEISHU_REDIS_KEYS,
  type ChannelHealthHeartbeat,
  type FeishuBindingSyncEvent,
  type FeishuCardCallbackResponse,
} from '@repo/shared';
import { decryptChannelSecret } from '@repo/shared/server';
import { getRedisClient } from '@repo/redis';
import {
  handleFeishuApprovalCardCallback,
  type FeishuApprovalServiceDeps,
  type FeishuRawCardActionEvent,
} from './approval-service';
import {
  handleFeishuBriefingCardCallback,
  type FeishuBriefingServiceDeps,
} from './subscription-service';
import { createFeishuBotApi } from './feishu-api';
import { FeishuDebounceBundler } from './debounce-bundler';
import { dispatchFeishuBundle, type FeishuBundleDispatcherDeps } from './dispatcher';
import {
  handleFeishuIngestUndoCardCallback,
  type FeishuCorrectionDeps,
} from './correction-service';
import {
  normalizeFeishuReceiveEvent,
  type FeishuRawReceiveEvent,
} from './message-normalizer';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

export interface FeishuWsClientLike {
  start(options: { eventDispatcher: unknown }): Promise<void> | void;
  close(options?: { force?: boolean }): Promise<void> | void;
}

export interface FeishuGatewayRedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incrby(key: string, increment: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  duplicate?: () => {
    connect?: () => Promise<void>;
    subscribe(channel: string): Promise<unknown>;
    on(event: 'message', listener: (channel: string, message: string) => void): void;
    quit?: () => Promise<unknown>;
    disconnect?: () => void;
  };
}

export interface FeishuGatewayManagerOptions {
  loadConnectedBindings?: () => Promise<UserChannelBinding[]>;
  findBindingById?: (bindingId: string) => Promise<UserChannelBinding | null>;
  decryptSecretFn?: (encrypted: string) => string;
  createWsClientFn?: (credentials: { appId: string; appSecret: string }) => FeishuWsClientLike;
  createBotApiFn?: (credentials: { appId: string; appSecret: string }) => FeishuBotApi;
  dispatchBundleFn?: (input: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    api: FeishuBotApi;
  }) => Promise<void>;
  handleCardActionFn?: (input: {
    binding: UserChannelBinding;
    rawEvent: FeishuRawCardActionEvent;
    api: FeishuBotApi;
  }) => Promise<FeishuCardCallbackResponse>;
  redis?: FeishuGatewayRedisLike | null;
  debounceWindowMs?: number;
  healthIntervalMs?: number;
  dispatcherDeps?: FeishuBundleDispatcherDeps;
  approvalDeps?: FeishuApprovalServiceDeps;
  briefingDeps?: FeishuBriefingServiceDeps;
  correctionDeps?: FeishuCorrectionDeps;
}

interface ManagedConnection {
  binding: UserChannelBinding;
  wsClient: FeishuWsClientLike;
  api: FeishuBotApi;
  bundler: FeishuDebounceBundler;
  online: boolean;
  reason: string | null;
}

const HEARTBEAT_TTL_SECONDS = 90;
const EVENT_DEDUP_TTL_SECONDS = 24 * 3600;
const WELCOME_DEDUP_TTL_SECONDS = 365 * 24 * 3600;

/** 飞书用户进入机器人单聊事件载荷（对应 im.chat.access_event.bot_p2p_chat_entered_v1） */
export interface FeishuBotP2pEnteredEvent {
  event_id?: string;
  chat_id?: string;
  operator_id?: {
    open_id?: string;
    union_id?: string;
    user_id?: string;
  };
  last_message_id?: string;
}

export class FeishuGatewayManager {
  private readonly connections = new Map<string, ManagedConnection>();
  private readonly sentWelcomeTargets = new Set<string>();
  private readonly options: FeishuGatewayManagerOptions;
  private subscriber: ReturnType<NonNullable<FeishuGatewayRedisLike['duplicate']>> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(options: FeishuGatewayManagerOptions = {}) {
    this.options = options;
  }

  private getRedis(): FeishuGatewayRedisLike | null {
    if (this.options.redis !== undefined) {
      return this.options.redis;
    }
    try {
      return getRedisClient() as unknown as FeishuGatewayRedisLike;
    } catch {
      return null;
    }
  }

  /** 启动长连接池、事件订阅与健康心跳 */
  async start(): Promise<void> {
    this.stopped = false;
    const loadBindings =
      this.options.loadConnectedBindings ?? (() => listConnectedChannelBindings('feishu', prisma));

    const bindings = await loadBindings().catch((err) => {
      logger.warn('[feishu-gateway] 加载已连接飞书绑定失败，跳过初始化', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as UserChannelBinding[];
    });

    for (const binding of bindings) {
      await this.connectBinding(binding);
    }

    const redis = this.getRedis();
    if (redis && typeof redis.duplicate === 'function') {
      try {
        const sub = redis.duplicate();
        if (typeof sub.connect === 'function') {
          await sub.connect().catch(() => undefined);
        }
        await sub.subscribe(FEISHU_REDIS_KEYS.bindingEvents);
        sub.on('message', (_channel, rawMessage) => {
          void this.handleSyncMessage(rawMessage);
        });
        this.subscriber = sub;
      } catch (err) {
        logger.warn('[feishu-gateway] 订阅 Redis 绑定事件失败（不影响已有长连接）', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const healthIntervalMs = this.options.healthIntervalMs ?? 30_000;
    this.healthTimer = setInterval(() => {
      void this.flushAllHeartbeats();
    }, healthIntervalMs);
  }

  /** 将某个绑定实例拉起或重建长连接 */
  async connectBinding(binding: UserChannelBinding): Promise<void> {
    if (this.stopped) return;
    await this.disconnectBinding(binding.id, false);
    if (binding.status !== 'connected') {
      return;
    }

    let appSecret = '';
    try {
      const decryptFn = this.options.decryptSecretFn ?? decryptChannelSecret;
      appSecret = decryptFn(binding.encryptedAppSecret);
    } catch (err) {
      await this.writeHealth(
        binding.id,
        false,
        `凭证解密失败：${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }

    const createApi =
      this.options.createBotApiFn ??
      ((creds) => createFeishuBotApi({ appId: creds.appId, appSecret: creds.appSecret }));
    const api = createApi({ appId: binding.appId, appSecret });

    const redis = this.getRedis();
    const dispatchFn =
      this.options.dispatchBundleFn ??
      ((params) =>
        dispatchFeishuBundle({
          ...params,
          deps: {
            redis,
            ...(this.options.dispatcherDeps ?? {}),
          },
        }));

    const bundler = new FeishuDebounceBundler({
      windowMs: this.options.debounceWindowMs,
      onAckMedia: async (msg) => {
        await api.addReaction(msg.messageId, 'EYES').catch(() => undefined);
      },
      onFlush: async (bundle) => {
        try {
          await dispatchFn({ binding, bundle, api });
        } catch (err) {
          logger.error(
            '[feishu-gateway] 入站 Bundle 调度失败',
            err instanceof Error ? err : new Error(String(err)),
            { bindingId: binding.id, bundleId: bundle.bundleId }
          );
        }
      },
    });

    const createWs =
      this.options.createWsClientFn ??
      ((creds) =>
        new lark.WSClient({
          appId: creds.appId,
          appSecret: creds.appSecret,
          loggerLevel: lark.LoggerLevel.warn,
        }) as unknown as FeishuWsClientLike);

    const wsClient = createWs({ appId: binding.appId, appSecret });
    const eventDispatcher = new lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data: unknown) => {
        // 为满足飞书 3 秒内 ACK 要求，只做异步入队处理
        void this.handleIncomingRawEvent(binding.id, data as FeishuRawReceiveEvent);
      },
      'im.chat.access_event.bot_p2p_chat_entered_v1': async (data: unknown) => {
        void this.handleBotP2pEnteredEvent(binding.id, data as FeishuBotP2pEnteredEvent);
      },
      'card.action.trigger': async (data: unknown) => {
        return this.handleCardActionEvent(binding.id, data as FeishuRawCardActionEvent);
      },
    });

    const managed: ManagedConnection = {
      binding,
      wsClient,
      api,
      bundler,
      online: true,
      reason: null,
    };
    this.connections.set(binding.id, managed);

    try {
      await wsClient.start({ eventDispatcher });
      await this.writeHealth(binding.id, true, null);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      managed.online = false;
      managed.reason = reason;
      await this.writeHealth(binding.id, false, reason);
    }
  }

  /** 处理单个原始事件：幂等去重 + 标准化 + 投入聚合器 */
  async handleIncomingRawEvent(
    bindingId: string,
    rawEvent: FeishuRawReceiveEvent
  ): Promise<{ deduplicated: boolean; accepted: boolean }> {
    const managed = this.connections.get(bindingId);
    if (!managed) {
      return { deduplicated: false, accepted: false };
    }

    const normalized = normalizeFeishuReceiveEvent(rawEvent);
    if (!normalized) {
      return { deduplicated: false, accepted: false };
    }

    const redis = this.getRedis();
    if (redis) {
      const dedupKey = `feishu:evt:${bindingId}:${normalized.eventId}:${normalized.messageId}`;
      const ok = await redis.set(dedupKey, '1', 'EX', EVENT_DEDUP_TTL_SECONDS, 'NX');
      if (ok !== 'OK' && ok !== true) {
        return { deduplicated: true, accepted: false };
      }
    }

    await managed.bundler.push(normalized);
    return { deduplicated: false, accepted: true };
  }

  /** 响应卡片交互回调 `card.action.trigger`（3 秒内同步返回 Toast 与新卡片） */
  async handleCardActionEvent(
    bindingId: string,
    rawEvent: FeishuRawCardActionEvent
  ): Promise<FeishuCardCallbackResponse> {
    const managed = this.connections.get(bindingId);
    if (!managed) {
      return {
        toast: { type: 'warning', content: '当前飞书连接已离线，请稍后重试' },
      };
    }

    // 手动接入留空 Open ID 后若首条私聊已异步补齐属主，及时刷新内存中的绑定快照
    if (!managed.binding.externalUserId) {
      const findBinding =
        this.options.findBindingById ??
        ((id: string) => prisma.userChannelBinding.findUnique({ where: { id } }));
      const latest = await findBinding(bindingId).catch(() => null);
      if (latest && latest.externalUserId) {
        managed.binding = latest;
      }
    }

    const redis = this.getRedis();
    const actionKind = (rawEvent?.action?.value as { kind?: unknown } | undefined)?.kind;
    const handleFn =
      this.options.handleCardActionFn ??
      ((params) => {
        if (actionKind === 'briefing') {
          return handleFeishuBriefingCardCallback({
            ...params,
            deps: {
              ...(this.options.briefingDeps ?? {}),
            },
          });
        }
        if (actionKind === 'ingest_undo') {
          return handleFeishuIngestUndoCardCallback({
            ...params,
            deps: {
              ...(this.options.correctionDeps ?? {}),
            },
          });
        }
        return handleFeishuApprovalCardCallback({
          ...params,
          deps: {
            redis,
            ...(this.options.approvalDeps ?? {}),
          },
        });
      });

    try {
      return await handleFn({
        binding: managed.binding,
        rawEvent,
        api: managed.api,
      });
    } catch (err) {
      logger.error(
        '[feishu-gateway] 处理卡片交互回调异常',
        err instanceof Error ? err : new Error(String(err)),
        { bindingId }
      );
      return {
        toast: {
          type: 'error',
          content: err instanceof Error ? err.message : '处理卡片操作失败，请稍后重试',
        },
      };
    }
  }

  /** 幂等下发首次添加机器人的 4 行速查欢迎卡（优先按 openId 去重，其次 chatId） */
  private async sendFirstTimeWelcomeCard(
    managed: ManagedConnection,
    target: { chatId?: string | null; openId?: string | null }
  ): Promise<{ sent: boolean; skippedReason?: string }> {
    const chatId = target.chatId?.trim() || null;
    const openId = target.openId?.trim() || null;
    const dedupTarget = openId || chatId;
    if (!dedupTarget) {
      return { sent: false, skippedReason: 'missing_target' };
    }

    const canSendByChat = Boolean(chatId);
    const canSendByOpenId = Boolean(openId && typeof managed.api.sendCardToOpenId === 'function');
    if (!canSendByChat && !canSendByOpenId) {
      return { sent: false, skippedReason: 'missing_sender' };
    }

    const welcomeKey = FEISHU_REDIS_KEYS.welcomeKey(managed.binding.id, dedupTarget);
    const redis = this.getRedis();
    if (redis) {
      const locked = await redis
        .set(welcomeKey, '1', 'EX', WELCOME_DEDUP_TTL_SECONDS, 'NX')
        .catch(() => null);
      if (locked !== 'OK' && locked !== true) {
        return { sent: false, skippedReason: 'already_sent' };
      }
    } else {
      if (this.sentWelcomeTargets.has(welcomeKey)) {
        return { sent: false, skippedReason: 'already_sent' };
      }
      this.sentWelcomeTargets.add(welcomeKey);
    }

    try {
      const card = buildFeishuHelpCard();
      if (chatId) {
        await managed.api.sendCardToChat(chatId, card);
      } else if (openId && managed.api.sendCardToOpenId) {
        await managed.api.sendCardToOpenId(openId, card);
      }
      return { sent: true };
    } catch (err) {
      logger.warn('[feishu-gateway] 发送首次欢迎速查卡失败', {
        bindingId: managed.binding.id,
        error: err instanceof Error ? err.message : String(err),
      });
      if (redis) {
        await redis.del(welcomeKey).catch(() => undefined);
      } else {
        this.sentWelcomeTargets.delete(welcomeKey);
      }
      return { sent: false, skippedReason: 'send_failed' };
    }
  }

  /** 处理用户进入机器人单聊事件：仅在属主首次进入（无历史消息）时发送一次欢迎速查卡 */
  async handleBotP2pEnteredEvent(
    bindingId: string,
    rawEvent: FeishuBotP2pEnteredEvent
  ): Promise<{ sent: boolean; skippedReason?: string }> {
    const managed = this.connections.get(bindingId);
    if (!managed) {
      return { sent: false, skippedReason: 'not_found' };
    }

    const operatorOpenId = rawEvent.operator_id?.open_id?.trim() || null;
    if (
      managed.binding.externalUserId &&
      operatorOpenId &&
      operatorOpenId !== managed.binding.externalUserId
    ) {
      return { sent: false, skippedReason: 'non_owner' };
    }

    if (rawEvent.last_message_id) {
      return { sent: false, skippedReason: 'not_first_visit' };
    }

    return this.sendFirstTimeWelcomeCard(managed, {
      chatId: rawEvent.chat_id,
      openId: operatorOpenId,
    });
  }

  /** 停止并清理指定绑定的长连接 */
  async disconnectBinding(bindingId: string, clearHealth = true): Promise<void> {
    const existing = this.connections.get(bindingId);
    if (existing) {
      existing.bundler.dispose();
      await Promise.resolve(existing.wsClient.close({ force: true })).catch(() => undefined);
      this.connections.delete(bindingId);
    }
    if (clearHealth) {
      const redis = this.getRedis();
      await redis?.del(FEISHU_REDIS_KEYS.healthKey(bindingId)).catch(() => undefined);
    }
  }

  /** 获取当前托管的活跃绑定数（供观测与测试断言） */
  getManagedCount(): number {
    return this.connections.size;
  }

  /** 响应 Web 侧发布的绑定变更事件 */
  async handleSyncMessage(rawMessage: string): Promise<void> {
    let payload: FeishuBindingSyncEvent;
    try {
      payload = JSON.parse(rawMessage) as FeishuBindingSyncEvent;
    } catch {
      return;
    }

    if (payload.action === 'delete') {
      await this.disconnectBinding(payload.bindingId, true);
      return;
    }

    if (payload.action === 'upsert') {
      const findBinding =
        this.options.findBindingById ??
        ((id: string) => prisma.userChannelBinding.findUnique({ where: { id } }));
      const latest = await findBinding(payload.bindingId).catch(() => null);
      if (!latest || latest.status !== 'connected') {
        await this.disconnectBinding(payload.bindingId, true);
        return;
      }
      await this.connectBinding(latest);
      if (payload.isNewBinding && latest.externalUserId) {
        const managed = this.connections.get(latest.id);
        if (managed && managed.online) {
          await this.sendFirstTimeWelcomeCard(managed, { openId: latest.externalUserId });
        }
      }
    }
  }

  private async writeHealth(
    bindingId: string,
    online: boolean,
    reason: string | null
  ): Promise<void> {
    const redis = this.getRedis();
    if (!redis) return;
    const heartbeat: ChannelHealthHeartbeat = {
      online,
      reason,
      updatedAt: Date.now(),
    };
    await redis
      .set(
        FEISHU_REDIS_KEYS.healthKey(bindingId),
        JSON.stringify(heartbeat),
        'EX',
        HEARTBEAT_TTL_SECONDS
      )
      .catch(() => undefined);
  }

  private async flushAllHeartbeats(): Promise<void> {
    await Promise.all(
      Array.from(this.connections.values()).map((conn) =>
        this.writeHealth(conn.binding.id, conn.online, conn.reason)
      )
    );
  }

  /** 优雅停机，释放全部长连接与 Redis 订阅 */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    const ids = Array.from(this.connections.keys());
    await Promise.allSettled(ids.map((id) => this.disconnectBinding(id, false)));
    if (this.subscriber) {
      await Promise.resolve(this.subscriber.quit?.()).catch(() => {
        this.subscriber?.disconnect?.();
      });
      this.subscriber = null;
    }
  }
}
