import {
  FEISHU_PERSONAL_TENANT_ERROR_CODE,
  type ChannelHealthHeartbeat,
  type ChannelPersistedStatus,
  type ChannelViewStatus,
} from './types';

/** 心跳超时阈值（90 秒；Worker 每 30 秒上报一次，3 倍窗口容错） */
const CHANNEL_HEARTBEAT_TTL_MS = 90_000;

export interface DerivedChannelStatus {
  status: ChannelViewStatus;
  connectionOnline: boolean;
  disconnectReason: string | null;
}

/**
 * 由数据库绑定状态与 Redis 长连接健康快照共同推导页面四态：
 * - 无绑定 -> unbound
 * - pending_approval -> pending_approval
 * - disconnected 或心跳明确上报断连/超期 -> disconnected
 * - 其余已授权态 -> connected（connectionOnline 反映长连接是否已就绪）
 */
export function deriveChannelViewStatus(
  binding: {
    status: ChannelPersistedStatus | string;
    disconnectReason?: string | null;
  } | null,
  heartbeat: ChannelHealthHeartbeat | null,
  nowMs: number = Date.now()
): DerivedChannelStatus {
  if (!binding) {
    return {
      status: 'unbound',
      connectionOnline: false,
      disconnectReason: null,
    };
  }

  if (binding.status === 'pending_approval') {
    return {
      status: 'pending_approval',
      connectionOnline: false,
      disconnectReason: null,
    };
  }

  if (binding.status === 'disconnected') {
    return {
      status: 'disconnected',
      connectionOnline: false,
      disconnectReason: binding.disconnectReason ?? '飞书长连接已断开，请重新授权连接',
    };
  }

  if (heartbeat) {
    const isFresh = nowMs - heartbeat.updatedAt <= CHANNEL_HEARTBEAT_TTL_MS;
    if (!heartbeat.online) {
      return {
        status: 'disconnected',
        connectionOnline: false,
        disconnectReason: heartbeat.reason || binding.disconnectReason || '飞书长连接已中断',
      };
    }
    if (!isFresh) {
      return {
        status: 'disconnected',
        connectionOnline: false,
        disconnectReason: '长连接心跳超时，Worker 服务可能离线',
      };
    }
    return {
      status: 'connected',
      connectionOnline: true,
      disconnectReason: null,
    };
  }

  // 刚完成绑定、Worker 尚未写第一帧心跳或 Redis 未就绪时保持已连接态
  return {
    status: 'connected',
    connectionOnline: false,
    disconnectReason: null,
  };
}

/** 判定飞书业务错误码是否属于个人版租户出站拦截（21001） */
export function isFeishuPersonalTenantError(code: unknown): boolean {
  return Number(code) === FEISHU_PERSONAL_TENANT_ERROR_CODE;
}

/** 对 App ID 做展示脱敏，仅保留前 6 位与后 4 位 */
export function maskAppId(appId: string): string {
  const trimmed = appId.trim();
  if (trimmed.length <= 10) {
    return trimmed.length <= 2 ? '***' : `${trimmed.slice(0, 2)}***`;
  }
  return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`;
}
