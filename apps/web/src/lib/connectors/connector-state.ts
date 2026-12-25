/**
 * 官方连接器状态推导（纯函数，零 IO）
 *
 * 连接器状态由启用记录与 /channels 飞书渠道绑定现算：
 * 解绑飞书即自动失效，重新绑定后沿用原启用记录（ADR-0101 决策 2）。
 */

export type ConnectorProvider = 'feishu_docs';

export type FeishuDocsConnectorStatusKind =
  | 'unbound'
  | 'channel_disconnected'
  | 'missing_identity'
  | 'missing_scopes'
  | 'ready_to_enable'
  | 'enabled';

/** 权限核对结果：unavailable 表示查询接口不可用，未能确认（非确认齐全） */
export type ScopeCheckResult =
  | { kind: 'checked'; missing: string[] }
  | { kind: 'unavailable' };

export interface ConnectorBindingLike {
  status: string;
  externalUserId: string | null;
}

export interface FeishuDocsConnectorStatusView {
  provider: 'feishu_docs';
  status: FeishuDocsConnectorStatusKind;
  /** 当前是否处于启用且可挂载态 */
  enabled: boolean;
  canEnable: boolean;
  scopeVerified: boolean;
  missingScopes: string[];
  message: string;
  actionHint: string | null;
}

export function deriveFeishuDocsConnectorStatus(input: {
  connector: { enabled: boolean } | null;
  binding: ConnectorBindingLike | null;
  scopeCheck: ScopeCheckResult | null;
}): FeishuDocsConnectorStatusView {
  const { connector, binding, scopeCheck } = input;
  const missingScopes =
    scopeCheck && scopeCheck.kind === 'checked' ? [...scopeCheck.missing] : [];
  const scopeVerified = Boolean(scopeCheck && scopeCheck.kind === 'checked');

  const base = {
    provider: 'feishu_docs' as const,
    scopeVerified,
    missingScopes,
  };

  if (!binding) {
    return {
      ...base,
      status: 'unbound',
      enabled: false,
      canEnable: false,
      message: '尚未绑定飞书应用。连接器复用「消息渠道」中已绑定的飞书应用凭证，不单独保存密钥。',
      actionHint: 'bind_channel',
    };
  }

  if (binding.status !== 'connected') {
    return {
      ...base,
      status: 'channel_disconnected',
      enabled: false,
      canEnable: false,
      message:
        binding.status === 'pending_approval'
          ? '飞书应用正在等待企业管理员审批，审批通过后连接器才可用。'
          : '飞书渠道未处于已连接状态，请先在「消息渠道」恢复连接。',
      actionHint: 'check_channel',
    };
  }

  if (!binding.externalUserId?.trim()) {
    return {
      ...base,
      status: 'missing_identity',
      enabled: false,
      canEnable: false,
      message: '尚未获取你的飞书个人标识（open_id），建出的文档无法转给你。请在飞书里给机器人发一条私聊消息，然后回来重新检查。',
      actionHint: 'recheck',
    };
  }

  if (missingScopes.length > 0) {
    return {
      ...base,
      status: 'missing_scopes',
      enabled: false,
      canEnable: false,
      message: `飞书应用缺少 ${missingScopes.length} 项云文档权限，补齐并发布应用版本后才能启用。`,
      actionHint: 'grant_scopes',
    };
  }

  const enabled = connector?.enabled === true;
  return {
    ...base,
    status: enabled ? 'enabled' : 'ready_to_enable',
    enabled,
    canEnable: !enabled,
    message: enabled
      ? '飞书云文档连接器已启用，可在对话与产物「发送到…」中使用。'
      : '飞书绑定已就绪，启用后 Agent 即可读取已授权的文档，并在你确认后新建文档。',
    actionHint: null,
  };
}
