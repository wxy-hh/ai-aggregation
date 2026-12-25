import { describe, expect, it } from 'vitest';
import { deriveFeishuDocsConnectorStatus } from './connector-state';

describe('deriveFeishuDocsConnectorStatus', () => {
  it('未绑定飞书时不可启用', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: null,
      scopeCheck: null,
    });
    expect(status.status).toBe('unbound');
    expect(status.canEnable).toBe(false);
    expect(status.enabled).toBe(false);
  });

  it('绑定待审批或已断开时提示渠道未连接，不给出启用', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: { status: 'pending_approval', externalUserId: 'ou_1' },
      scopeCheck: null,
    });
    expect(status.status).toBe('channel_disconnected');
    expect(status.canEnable).toBe(false);
    expect(status.enabled).toBe(false);
  });

  it('已连接但缺本人 open_id 时要求先给机器人发消息', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: { status: 'connected', externalUserId: null },
      scopeCheck: { kind: 'checked', missing: [] },
    });
    expect(status.status).toBe('missing_identity');
    expect(status.canEnable).toBe(false);
  });

  it('权限核对查到缺失时返回缺失清单且不可启用', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: { status: 'connected', externalUserId: 'ou_1' },
      scopeCheck: { kind: 'checked', missing: ['drive:drive', 'docx:document'] },
    });
    expect(status.status).toBe('missing_scopes');
    expect(status.missingScopes).toEqual(['drive:drive', 'docx:document']);
    expect(status.canEnable).toBe(false);
  });

  it('权限未核对时也允许启用，但标记未核对警示', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: { status: 'connected', externalUserId: 'ou_1' },
      scopeCheck: { kind: 'unavailable' },
    });
    expect(status.status).toBe('ready_to_enable');
    expect(status.canEnable).toBe(true);
    expect(status.scopeVerified).toBe(false);
  });

  it('权限齐全但未启用时允许启用；已启用时返回 enabled', () => {
    const ready = deriveFeishuDocsConnectorStatus({
      connector: null,
      binding: { status: 'connected', externalUserId: 'ou_1' },
      scopeCheck: { kind: 'checked', missing: [] },
    });
    expect(ready.status).toBe('ready_to_enable');
    expect(ready.canEnable).toBe(true);
    expect(ready.scopeVerified).toBe(true);

    const enabled = deriveFeishuDocsConnectorStatus({
      connector: { enabled: true },
      binding: { status: 'connected', externalUserId: 'ou_1' },
      scopeCheck: { kind: 'checked', missing: [] },
    });
    expect(enabled.status).toBe('enabled');
    expect(enabled.canEnable).toBe(false);
  });

  it('权限核对发现缺失且数据库已启用时，状态标记警示但 enabled 与数据库一致（与 Agent 挂载不分叉）', () => {
    const status = deriveFeishuDocsConnectorStatus({
      connector: { enabled: true },
      binding: { status: 'connected', externalUserId: 'ou_1' },
      scopeCheck: { kind: 'checked', missing: ['drive:drive'] },
    });
    expect(status.status).toBe('missing_scopes');
    expect(status.canEnable).toBe(false);
  });

});
