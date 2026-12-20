import { z } from 'zod';
import type { ChannelSubscriptionSummary } from './subscriptions';

/** 平台支持的双向消息渠道类型清单（Phase 1 优先落地飞书，预留其余三端） */
export const CHANNEL_TYPES = ['feishu', 'dingtalk', 'wecom', 'wechat'] as const;

export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** 渠道连接持久化状态 */
const CHANNEL_PERSISTED_STATUSES = ['connected', 'pending_approval', 'disconnected'] as const;
export type ChannelPersistedStatus = (typeof CHANNEL_PERSISTED_STATUSES)[number];

/** 前端展示的渠道四态生命周期 */
const CHANNEL_VIEW_STATUSES = [
  'unbound',
  'connected',
  'pending_approval',
  'disconnected',
] as const;
export type ChannelViewStatus = (typeof CHANNEL_VIEW_STATUSES)[number];

/** 扫码弹窗五态流转状态 */
export type FeishuQrModalState =
  | 'ready'
  | 'scanned_waiting'
  | 'connected'
  | 'expired'
  | 'manual';

/** 飞书扫码会话轮询状态 */
export type FeishuQrSessionStatus =
  | 'ready'
  | 'scanned_waiting'
  | 'connected'
  | 'pending_approval'
  | 'expired'
  | 'failed';

/** 飞书个人版 / 豆包账号租户拦截错误码（PRD-06 §6.1） */
export const FEISHU_PERSONAL_TENANT_ERROR_CODE = 21001 as const;

/** 飞书个人版租户拦截标准中文错误文案 */
export const FEISHU_PERSONAL_TENANT_ERROR_MESSAGE =
  '检测到当前飞书账号属于个人版/豆包测试租户（错误码 21001），平台策略禁止机器人主动出站发消息。请免费创建一个独立的企业/团队测试租户（免营业执照认证）后重新扫码绑定。';

/** 默认懒创建知识库名称（DefaultKbSelfHealing） */
export const DEFAULT_FEISHU_INBOX_KB_NAME = '飞书收件箱';

/** Worker 与 Web 间 Redis 同步、健康心跳与审批防重锁键契约 */
export const FEISHU_REDIS_KEYS = {
  bindingEvents: 'feishu:binding:events',
  healthKey: (bindingId: string) => `feishu:binding:health:${bindingId}`,
  welcomeKey: (bindingId: string, targetId: string) => `feishu:welcome:${bindingId}:${targetId}`,
  approvalLockKey: (bindingId: string, externalMessageId: string) =>
    `feishu:approval:lock:${bindingId}:${externalMessageId}`,
} as const;

/** 飞书卡片按钮回调载荷（严禁包含审批 HMAC token 等敏感凭据，ADR-0094） */
export interface FeishuApprovalCardCallbackValue {
  v: 1;
  kind: 'approval';
  decision: 'approve' | 'reject';
  callId: string;
}

/**
 * 飞书入库绿卡撤回按钮回调载荷（无参数，ADR-0094）
 *
 * 回调时以卡片消息 ID 反查渠道会话锚点取文档 ID，按钮载荷不携带任何标识或凭据。
 */
export interface FeishuIngestUndoCardCallbackValue {
  v: 1;
  kind: 'ingest_undo';
}

/** 飞书绑定事件类型 */
export type FeishuBindingSyncAction = 'upsert' | 'delete';

export interface FeishuBindingSyncEvent {
  action: FeishuBindingSyncAction;
  bindingId: string;
  userId: string;
  at: number;
  /** 仅首次绑定激活时标记为 true，用于触发单次欢迎速查卡 */
  isNewBinding?: boolean;
}

/** Worker 上报给 Redis 的长连接健康快照 */
export interface ChannelHealthHeartbeat {
  online: boolean;
  reason?: string | null;
  updatedAt: number;
}

/** 渠道视图 DTO（前端消费，绝不含 App Secret 密文或明文） */
export interface FeishuChannelSummary {
  channelType: 'feishu';
  status: ChannelViewStatus;
  connectionOnline: boolean;
  disconnectReason: string | null;
  appIdMasked: string | null;
  externalUserId: string | null;
  tenantBrand: string | null;
  defaultKbId: string | null;
  p2pPlainTextBubble: boolean;
  lastSyncAt: string | null;
  weeklyIngestCount: number;
}

export interface ChannelKnowledgeBaseOption {
  id: string;
  name: string;
  documentCount: number;
}

export interface ChannelsOverviewResponse {
  feishu: FeishuChannelSummary;
  knowledgeBases: ChannelKnowledgeBaseOption[];
  subscriptions?: ChannelSubscriptionSummary[];
}

export interface FeishuQrSessionCreated {
  sessionId: string;
  qrUrl: string;
  pairCode: string;
  expiresAt: string;
  expireInSeconds: number;
}

export interface FeishuQrSessionPollResult {
  sessionId: string;
  status: FeishuQrSessionStatus;
  errorMessage?: string | null;
  binding?: FeishuChannelSummary | null;
}

/** 手动接入飞书自建应用校验契约 */
export const manualFeishuBindingSchema = z.object({
  appId: z.string().trim().min(1, '请填写飞书应用的 App ID').max(128, 'App ID 长度过长'),
  appSecret: z.string().trim().min(1, '请填写飞书应用的 App Secret').max(256, 'App Secret 长度过长'),
  externalUserId: z
    .string()
    .trim()
    .max(128, 'Open ID 长度过长')
    .optional()
    .transform((val) => (val ? val : undefined)),
  defaultKbId: z
    .string()
    .trim()
    .max(128)
    .optional()
    .nullable(),
});

export type ManualFeishuBindingInput = z.infer<typeof manualFeishuBindingSchema>;

/** 实时修改飞书渠道配置校验契约 */
export const updateFeishuChannelConfigSchema = z
  .object({
    defaultKbId: z.string().trim().min(1).max(128).nullable().optional(),
    p2pPlainTextBubble: z.boolean().optional(),
  })
  .refine(
    (data) => data.defaultKbId !== undefined || data.p2pPlainTextBubble !== undefined,
    { message: '请至少提供一个要更新的配置项' }
  );

export type UpdateFeishuChannelConfigInput = z.infer<typeof updateFeishuChannelConfigSchema>;
