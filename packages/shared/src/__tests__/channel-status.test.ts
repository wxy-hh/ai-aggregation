import { describe, expect, it } from 'vitest';
import {
  CHANNEL_TYPES,
  FEISHU_PERSONAL_TENANT_ERROR_CODE,
  FEISHU_REDIS_KEYS,
  deriveChannelViewStatus,
  isFeishuPendingApprovalError,
  isFeishuPersonalTenantError,
  manualFeishuBindingSchema,
  maskAppId,
  updateFeishuChannelConfigSchema,
} from '../channels';

describe('多渠道状态推导、脱敏与校验契约', () => {
  it('导出规范常量与 Redis 键名', () => {
    expect(CHANNEL_TYPES).toEqual(['feishu', 'dingtalk', 'wecom', 'wechat']);
    expect(FEISHU_PERSONAL_TENANT_ERROR_CODE).toBe(21001);
    expect(FEISHU_REDIS_KEYS.bindingEvents).toBe('feishu:binding:events');
    expect(FEISHU_REDIS_KEYS.healthKey('bind_1')).toBe('feishu:binding:health:bind_1');
    expect(FEISHU_REDIS_KEYS.welcomeKey('bind_1', 'ou_1')).toBe('feishu:welcome:bind_1:ou_1');
    expect(FEISHU_REDIS_KEYS.approvalLockKey('bind_1', 'om_1')).toBe(
      'feishu:approval:lock:bind_1:om_1'
    );
  });

  it('严格推导四态生命周期：unbound / connected / pending_approval / disconnected', () => {
    expect(deriveChannelViewStatus(null, null)).toEqual({
      status: 'unbound',
      connectionOnline: false,
      disconnectReason: null,
    });

    expect(
      deriveChannelViewStatus({ status: 'pending_approval', disconnectReason: null }, null)
    ).toEqual({
      status: 'pending_approval',
      connectionOnline: false,
      disconnectReason: null,
    });

    expect(
      deriveChannelViewStatus({ status: 'disconnected', disconnectReason: '应用凭证已失效' }, null)
    ).toEqual({
      status: 'disconnected',
      connectionOnline: false,
      disconnectReason: '应用凭证已失效',
    });

    const now = Date.now();
    // 心跳新鲜且在线
    expect(
      deriveChannelViewStatus(
        { status: 'connected', disconnectReason: null },
        { online: true, updatedAt: now - 5_000 },
        now
      )
    ).toEqual({
      status: 'connected',
      connectionOnline: true,
      disconnectReason: null,
    });

    // 心跳明确上报长连接异常中断
    expect(
      deriveChannelViewStatus(
        { status: 'connected', disconnectReason: null },
        { online: false, reason: '长连接被飞书服务端关闭', updatedAt: now - 5_000 },
        now
      )
    ).toEqual({
      status: 'disconnected',
      connectionOnline: false,
      disconnectReason: '长连接被飞书服务端关闭',
    });

    // 心跳未接入（如 Worker 尚未启动但已授权）保持 connected，connectionOnline 为 false
    expect(
      deriveChannelViewStatus({ status: 'connected', disconnectReason: null }, null, now)
    ).toEqual({
      status: 'connected',
      connectionOnline: false,
      disconnectReason: null,
    });
  });

  it('准确识别个人版租户 21001 拦截码并脱敏 App ID', () => {
    expect(isFeishuPersonalTenantError(21001)).toBe(true);
    expect(isFeishuPersonalTenantError('21001')).toBe(true);
    expect(isFeishuPersonalTenantError(0)).toBe(false);
    expect(isFeishuPendingApprovalError(21001, '等待管理员审批')).toBe(false);
    expect(isFeishuPendingApprovalError(99991672, null)).toBe(true);
    expect(isFeishuPendingApprovalError(220001, null)).toBe(true);
    expect(isFeishuPendingApprovalError(10004, 'app is pending approval')).toBe(true);
    expect(isFeishuPendingApprovalError(500, '应用正在等待管理员审批放行')).toBe(true);
    expect(isFeishuPendingApprovalError(500, 'app not published')).toBe(true);
    expect(isFeishuPendingApprovalError(10002, 'invalid param')).toBe(false);
    expect(isFeishuPendingApprovalError(40001, 'invalid app_secret')).toBe(false);
    expect(maskAppId('cli_a1b2c3d4e5f67890')).toBe('cli_a1****7890');
    expect(maskAppId('short')).toBe('sh***');
  });

  it('校验手动绑定与实时配置更新入参', () => {
    const validManual = manualFeishuBindingSchema.safeParse({
      appId: ' cli_test_123456 ',
      appSecret: ' secret_xyz ',
      externalUserId: ' ou_abc ',
    });
    expect(validManual.success).toBe(true);
    if (validManual.success) {
      expect(validManual.data.appId).toBe('cli_test_123456');
      expect(validManual.data.appSecret).toBe('secret_xyz');
      expect(validManual.data.externalUserId).toBe('ou_abc');
    }

    const emptyManual = manualFeishuBindingSchema.safeParse({
      appId: '',
      appSecret: 'secret',
    });
    expect(emptyManual.success).toBe(false);

    const configUpdate = updateFeishuChannelConfigSchema.safeParse({
      defaultKbId: null,
      p2pPlainTextBubble: false,
    });
    expect(configUpdate.success).toBe(true);
    expect(updateFeishuChannelConfigSchema.safeParse({}).success).toBe(false);
  });
});
