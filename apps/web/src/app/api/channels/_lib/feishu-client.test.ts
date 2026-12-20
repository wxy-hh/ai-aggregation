import { describe, expect, it, vi } from 'vitest';
import { verifyFeishuAppCredentials, sendFeishuCardMessage } from './feishu-client';

describe('feishu-client 凭证校验与待审批识别', () => {
  it('拦截个人版租户 21001（不误判为 pendingApproval），准确识别审批中错误码与文案', async () => {
    const personalToken = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 21001, msg: 'pending approval' })));
    const resPersonal = await verifyFeishuAppCredentials(
      { appId: 'cli_p', appSecret: 'sec_p' },
      { fetchFn: personalToken as unknown as typeof fetch }
    );
    expect(resPersonal).toMatchObject({ ok: false, code: 21001, pendingApproval: false });

    const tokenPending = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 10013, msg: 'app is pending approval' }))
    );
    const resTokenPending = await verifyFeishuAppCredentials(
      { appId: 'cli_pend', appSecret: 'sec_pend' },
      { fetchFn: tokenPending as unknown as typeof fetch }
    );
    expect(resTokenPending).toMatchObject({ ok: false, code: 10013, pendingApproval: true });

    const tokenBadSecret = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 10003, msg: 'invalid app_secret' }))
    );
    const resBadSecret = await verifyFeishuAppCredentials(
      { appId: 'cli_bad', appSecret: 'sec_bad' },
      { fetchFn: tokenBadSecret as unknown as typeof fetch }
    );
    expect(resBadSecret).toMatchObject({ ok: false, code: 10003, pendingApproval: false });

    const botPending = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 99991672, msg: '应用未发布或管理员审批中' }))
      );
    const resBotPending = await verifyFeishuAppCredentials(
      { appId: 'cli_bot_pend', appSecret: 'sec_bot_pend' },
      { fetchFn: botPending as unknown as typeof fetch }
    );
    expect(resBotPending).toMatchObject({ ok: false, code: 99991672, pendingApproval: true });

    const botPersonal = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 21001, msg: 'pending' })));
    const resBotPersonal = await verifyFeishuAppCredentials(
      { appId: 'cli_bot_p', appSecret: 'sec_bot_p' },
      { fetchFn: botPersonal as unknown as typeof fetch }
    );
    expect(resBotPersonal).toMatchObject({ ok: false, code: 21001, pendingApproval: false });
  });

  it('校验成功且 bot 能力就绪时返回 tenantAccessToken 并支持发送卡片', async () => {
    const okFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't_ok' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, bot: { app_name: '助手' } })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { message_id: 'om_test_1' } }))
      );

    const sendRes = await sendFeishuCardMessage(
      {
        appId: 'cli_ok',
        appSecret: 'sec_ok',
        receiveId: 'ou_1',
        receiveIdType: 'open_id',
        card: { schema: '2.0' },
      },
      { fetchFn: okFetch as unknown as typeof fetch }
    );
    expect(sendRes).toEqual({ ok: true, messageId: 'om_test_1' });
  });
});
