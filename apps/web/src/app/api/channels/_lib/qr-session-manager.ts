/**
 * 飞书官方扫码一键创建应用会话管理器 (RFC 8628 Device Flow)
 *
 * 职责：
 * - 基于 `@larksuiteoapi/node-sdk` 的 `registerApp` 生成 10 分钟有效二维码并后台轮询；
 * - 会话严格按 userId 隔离，禁止跨用户读取或抢占；
 * - 扫码确认后立即校验租户出站可用性（拦截个人版 21001），通过后加密存库并通知 Worker 建连。
 */

import { randomBytes, randomUUID } from 'node:crypto';
import * as lark from '@larksuiteoapi/node-sdk';
import {
  countWeeklyChannelIngestDocs,
  getUserChannelBinding,
  upsertUserChannelBinding,
} from '@repo/db';
import {
  type FeishuChannelSummary,
  type FeishuQrSessionCreated,
  type FeishuQrSessionPollResult,
  type FeishuQrSessionStatus,
} from '@repo/shared';
import { encryptChannelSecret as serverEncryptChannelSecret } from '@repo/shared/server';
import { publishFeishuBindingEvent } from './binding-sync';
import { verifyFeishuAppCredentials } from './feishu-client';
import { toFeishuChannelSummary } from './summary';

interface QrSessionRecord {
  sessionId: string;
  userId: string;
  qrUrl: string;
  pairCode: string;
  status: FeishuQrSessionStatus;
  errorMessage: string | null;
  binding: FeishuChannelSummary | null;
  expiresAtMs: number;
  abortController: AbortController;
  expiryTimer: NodeJS.Timeout | null;
}

const SESSION_RETENTION_AFTER_TERMINAL_MS = 15 * 60 * 1000;
const DEFAULT_EXPIRE_SECONDS = 600;

const globalStoreKey = '__ai_agg_feishu_qr_sessions__' as const;
const globalObj = globalThis as typeof globalThis & {
  [globalStoreKey]?: Map<string, QrSessionRecord>;
};

function getSessionStore(): Map<string, QrSessionRecord> {
  if (!globalObj[globalStoreKey]) {
    globalObj[globalStoreKey] = new Map<string, QrSessionRecord>();
  }
  return globalObj[globalStoreKey];
}

/** 生成 8 位易于识别的配对码（形如 GBRS-T2CN） */
function createPairCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function cleanupExpiredSessions(nowMs: number = Date.now()): void {
  const store = getSessionStore();
  for (const [id, item] of store.entries()) {
    if (nowMs > item.expiresAtMs + SESSION_RETENTION_AFTER_TERMINAL_MS) {
      if (item.expiryTimer) clearTimeout(item.expiryTimer);
      item.abortController.abort();
      store.delete(id);
    }
  }
}

export interface QrSessionDeps {
  registerAppFn?: typeof lark.registerApp;
  verifyCredentialsFn?: typeof verifyFeishuAppCredentials;
  /** 附加官方连接器所需的飞书云文档权限（T7 / ADR-0101；默认 false 保持原有扫码范围） */
  includeDocsScopes?: boolean;
}

/** 云文档连接器需要的附加租户权限 */
const FEISHU_CONNECTOR_DOC_SCOPES = [
  'drive:drive',
  'docs:document.content:read',
  'wiki:node:read',
] as const;

type RegisterAppOptions = Parameters<typeof lark.registerApp>[0];

/** 构造飞书扫码一键建应用的默认预置权限与事件订阅 */
function buildFeishuAppRegistrationOptions(
  existingAppId: string | null | undefined,
  includeDocsScopes: boolean
): Omit<RegisterAppOptions, 'onQRCodeReady' | 'onStatusChange' | 'signal'> {
  return {
    appPreset: {
      name: 'AI 工作助手（{user}）',
      desc: '个人飞书对话、生图与知识库高频闭环助手',
    },
    addons: {
      preset: true,
      scopes: {
        tenant: [
          'im:message.p2p_msg:readonly',
          'im:message.group_at_msg:readonly',
          'im:message:send_as_bot',
          'im:message:readonly',
          'im:message.reactions:write_only',
          'im:resource',
          ...(includeDocsScopes ? [...FEISHU_CONNECTOR_DOC_SCOPES] : []),
        ],
      },
      events: {
        items: {
          tenant: [
            'im.message.receive_v1',
            'im.chat.access_event.bot_p2p_chat_entered_v1',
          ],
        },
      },
      callbacks: {
        items: ['card.action.trigger'],
      },
    },
    ...(existingAppId ? { appId: existingAppId } : {}),
    createOnly: false,
  };
}

/** 发起飞书扫码授权会话，等待二维码 URL 就绪后返回 */
export async function startFeishuQrSession(
  userId: string,
  {
    registerAppFn = lark.registerApp,
    verifyCredentialsFn = verifyFeishuAppCredentials,
    includeDocsScopes = false,
  }: QrSessionDeps = {}
): Promise<FeishuQrSessionCreated> {
  cleanupExpiredSessions();
  const verifyFn = verifyCredentialsFn;

  // 若同一用户已有未终态旧会话，先中止释放轮询资源
  const store = getSessionStore();
  for (const item of store.values()) {
    if (item.userId === userId && (item.status === 'ready' || item.status === 'scanned_waiting')) {
      if (item.expiryTimer) clearTimeout(item.expiryTimer);
      item.abortController.abort();
      item.status = 'expired';
    }
  }

  const existingBinding = await getUserChannelBinding(userId, 'feishu');
  const sessionId = randomUUID();
  const pairCode = createPairCode();
  const abortController = new AbortController();
  const regOptions = buildFeishuAppRegistrationOptions(existingBinding?.appId, includeDocsScopes);

  return new Promise<FeishuQrSessionCreated>((resolveReady, rejectReady) => {
    let qrResolved = false;

    const record: QrSessionRecord = {
      sessionId,
      userId,
      qrUrl: '',
      pairCode,
      status: 'ready',
      errorMessage: null,
      binding: null,
      expiresAtMs: Date.now() + DEFAULT_EXPIRE_SECONDS * 1000,
      abortController,
      expiryTimer: null,
    };

    const armExpiryTimer = (expireSeconds: number) => {
      if (record.expiryTimer) clearTimeout(record.expiryTimer);
      const ttlMs = Math.max(10_000, expireSeconds * 1000);
      record.expiresAtMs = Date.now() + ttlMs;
      record.expiryTimer = setTimeout(() => {
        if (record.status === 'ready' || record.status === 'scanned_waiting') {
          record.status = 'expired';
          record.errorMessage = '二维码已过期，请刷新后重试';
          abortController.abort();
        }
      }, ttlMs);
    };

    registerAppFn({
      ...regOptions,
      signal: abortController.signal,
      onQRCodeReady: (info) => {
        const expireInSeconds =
          Number.isFinite(info.expireIn) && info.expireIn > 0
            ? Math.round(info.expireIn)
            : DEFAULT_EXPIRE_SECONDS;
        record.qrUrl = info.url;
        armExpiryTimer(expireInSeconds);
        store.set(sessionId, record);

        if (!qrResolved) {
          qrResolved = true;
          resolveReady({
            sessionId,
            qrUrl: info.url,
            pairCode,
            expiresAt: new Date(record.expiresAtMs).toISOString(),
            expireInSeconds,
          });
        }
      },
      onStatusChange: (statusInfo) => {
        if (statusInfo.status === 'slow_down' && record.status === 'ready') {
          record.status = 'scanned_waiting';
        }
      },
    })
      .then(async (result) => {
        if (record.expiryTimer) clearTimeout(record.expiryTimer);
        if (abortController.signal.aborted) return;

        const verifyRes = await verifyFn({
          appId: result.client_id,
          appSecret: result.client_secret,
        });

        if (!verifyRes.ok && !verifyRes.pendingApproval) {
          record.status = 'failed';
          record.errorMessage = verifyRes.error;
          return;
        }

        const persistedStatus = verifyRes.ok ? 'connected' : 'pending_approval';
        const encryptedAppSecret = serverEncryptChannelSecret(result.client_secret);
        const saved = await upsertUserChannelBinding({
          userId,
          channelType: 'feishu',
          externalUserId: result.user_info?.open_id ?? existingBinding?.externalUserId ?? null,
          tenantBrand: result.user_info?.tenant_brand ?? 'feishu',
          appId: result.client_id,
          encryptedAppSecret,
          status: persistedStatus,
          disconnectReason: verifyRes.ok ? null : verifyRes.error,
          lastSyncAt: new Date(),
        });

        await publishFeishuBindingEvent({
          action: 'upsert',
          bindingId: saved.id,
          userId,
          at: Date.now(),
          ...(persistedStatus === 'connected' && !existingBinding ? { isNewBinding: true } : {}),
        });

        const weeklyCount = await countWeeklyChannelIngestDocs(userId, 'feishu');
        record.status = persistedStatus;
        record.errorMessage = verifyRes.ok ? null : verifyRes.error;
        record.binding = toFeishuChannelSummary(saved, null, weeklyCount);
      })
      .catch((error) => {
        if (record.expiryTimer) clearTimeout(record.expiryTimer);
        const message = error instanceof Error ? error.message : String(error);

        if (!qrResolved) {
          qrResolved = true;
          rejectReady(new Error(`生成飞书授权二维码失败：${message}`));
          return;
        }

        if (abortController.signal.aborted || record.status === 'expired') {
          return;
        }
        record.status = 'failed';
        record.errorMessage = `扫码授权未完成：${message}`;
      });
  });
}

/** 按 userId 隔离轮询扫码会话最新状态；归属不符或不存在返回 null */
export function getFeishuQrSession(
  sessionId: string,
  userId: string
): FeishuQrSessionPollResult | null {
  const store = getSessionStore();
  const record = store.get(sessionId);
  if (!record || record.userId !== userId) {
    return null;
  }

  if (
    (record.status === 'ready' || record.status === 'scanned_waiting') &&
    Date.now() >= record.expiresAtMs
  ) {
    record.status = 'expired';
    record.errorMessage = '二维码已过期，请刷新后重试';
    record.abortController.abort();
  }

  return {
    sessionId: record.sessionId,
    status: record.status,
    errorMessage: record.errorMessage,
    binding: record.binding,
  };
}
