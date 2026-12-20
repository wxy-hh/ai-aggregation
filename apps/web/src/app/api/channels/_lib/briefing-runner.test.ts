import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, ChannelSubscription, UserChannelBinding } from '@repo/db';
import type { FeishuInternalExecuteStreamEvent } from '@repo/shared';
import type { sendFeishuCardMessage } from './feishu-client';
import { executeFeishuSubscriptionBriefing } from './briefing-runner';

function makeSub(overrides: Partial<ChannelSubscription> = {}): ChannelSubscription {
  return {
    id: 'sub-run-1',
    userId: 'user-1',
    channelType: 'feishu',
    title: '每周竞品复盘',
    prompt: '汇总近期入库文档并生成 3 条判断',
    frequency: 'weekly',
    dayOfWeek: 5,
    hour: 17,
    minute: 0,
    timezone: 'Asia/Shanghai',
    targetChatId: null,
    status: 'active',
    pauseReason: null,
    consecutiveFailures: 0,
    helpfulCount: 0,
    noiseCount: 0,
    lastRunAt: null,
    lastRunStatus: null,
    lastError: null,
    nextRunAt: new Date('2026-12-18T09:00:00.000Z'),
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    updatedAt: new Date('2026-12-17T00:00:00.000Z'),
    ...overrides,
  };
}

function makeBinding(overrides: Partial<UserChannelBinding> = {}): UserChannelBinding {
  return {
    id: 'bind-1',
    userId: 'user-1',
    channelType: 'feishu',
    externalUserId: 'ou_owner_1',
    tenantBrand: 'feishu',
    appId: 'cli_test_app',
    encryptedAppSecret: 'enc_app_secret',
    status: 'connected',
    disconnectReason: null,
    defaultKbId: 'kb-1',
    p2pPlainTextBubble: false,
    lastSyncAt: null,
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    updatedAt: new Date('2026-12-17T00:00:00.000Z'),
    ...overrides,
  };
}

function makeStream(events: FeishuInternalExecuteStreamEvent[]): ReadableStream<Uint8Array> {
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  return new Response(payload).body!;
}

function createFakeDb(sub: ChannelSubscription | null, binding: UserChannelBinding | null) {
  let updatedFailureCount = sub?.consecutiveFailures ?? 0;
  const anchorUpsert = vi.fn(async () => ({}));
  const subUpdate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    if (typeof data.consecutiveFailures === 'number') {
      updatedFailureCount = data.consecutiveFailures;
    }
    return {
      ...(sub ?? makeSub()),
      ...data,
      consecutiveFailures: updatedFailureCount,
    };
  });

  const db = {
    channelSubscription: {
      findFirst: vi.fn(async () => sub),
      update: subUpdate,
    },
    userChannelBinding: {
      findUnique: vi.fn(async () => binding),
    },
    channelSessionAnchor: {
      upsert: anchorUpsert,
    },
  } as unknown as ChannelDbClient;

  return { db, anchorUpsert, subUpdate };
}

describe('executeFeishuSubscriptionBriefing 飞书简报执行与投递服务', () => {
  it('订阅不存在时直接返回 SUBSCRIPTION_NOT_FOUND', async () => {
    const { db } = createFakeDb(null, null);
    const res = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: 'missing', trigger: 'schedule' },
      { db }
    );
    expect(res).toEqual({
      ok: false,
      code: 'SUBSCRIPTION_NOT_FOUND',
      error: '未找到对应的定时简报订阅',
      autoPaused: false,
    });
  });

  it('第 3 次失败（含渠道未连接）触发自动暂停并向飞书投递橙色告警卡，且卡片发送抛错不覆盖原失败结果', async () => {
    const sub = makeSub({ consecutiveFailures: 2 });
    const disconnectedBinding = makeBinding({ status: 'disconnected' });
    const { db } = createFakeDb(sub, disconnectedBinding);
    const sendCardFn = vi.fn();

    const res = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: sub.id, trigger: 'schedule' },
      { db, sendCardFn, decryptSecretFn: () => 'plain-secret' }
    );
    expect(res).toMatchObject({
      ok: false,
      code: 'FEISHU_NOT_READY',
      autoPaused: true,
    });
    expect(sendCardFn).not.toHaveBeenCalled();

    // 当绑定在线但执行准入拒绝且第 3 次失败时，推送自动暂停橙卡（即使 sendCardFn 失败也不抛出异常）
    const subFail = makeSub({ consecutiveFailures: 2 });
    const connectedBinding = makeBinding();
    const { db: db2 } = createFakeDb(subFail, connectedBinding);
    const sendFail = vi.fn<typeof sendFeishuCardMessage>(async () => {
      throw new Error('push failed');
    });
    const res2 = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: subFail.id, trigger: 'manual' },
      {
        db: db2,
        decryptSecretFn: () => 'plain-secret',
        loadContextFn: async () => ({ recentDocuments: [], recentConversations: [] }),
        startExecuteFn: async () => {
          throw new Error('模型额度不足');
        },
        sendCardFn: sendFail,
      }
    );
    expect(res2).toEqual({
      ok: false,
      code: 'BRIEFING_EXECUTE_REJECTED',
      error: '模型额度不足',
      autoPaused: true,
    });
    expect(sendFail).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendFail.mock.calls[0]![0].card)).toContain('定时简报已自动暂停');
  });

  it('正常图文完成：注入近期入库资料与会话上下文、发送简报卡、落库 briefing_delivered 锚点与成功状态', async () => {
    const sub = makeSub({ targetChatId: 'oc_group_1' });
    const binding = makeBinding();
    const { db, anchorUpsert, subUpdate } = createFakeDb(sub, binding);

    let capturedPrompt = '';
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('open.feishu.cn/open-apis/im/v1/images')) {
        return new Response(JSON.stringify({ code: 0, data: { image_key: 'img_uploaded_1' } }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const sendCardFn = vi.fn<typeof sendFeishuCardMessage>(async () => ({
      ok: true as const,
      messageId: 'om_brief_1',
    }));

    const res = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: sub.id, trigger: 'schedule' },
      {
        db,
        fetchFn: fetchMock,
        decryptSecretFn: () => 'plain-secret',
        publicBaseUrl: 'https://www.chunfen.ink',
        nowFn: () => new Date('2026-12-18T09:00:00.000Z'),
        loadContextFn: async () => ({
          recentDocuments: [
            {
              id: 'd1',
              name: 'Q4 竞品复盘.pdf',
              knowledgeBaseName: '竞品库',
              createdAt: new Date(),
            },
          ],
          recentConversations: [{ id: 'c1', title: '上周发布会海报', updatedAt: new Date() }],
        }),
        verifyCredentialsFn: async () => ({ ok: true, tenantAccessToken: 't_access' }),
        downloadImageFn: async () => ({
          buffer: Buffer.from('fake-png'),
          contentType: 'image/png',
        }),
        startExecuteFn: async (params) => {
          capturedPrompt = params.messages[0]?.content ?? '';
          expect(params.chatType).toBe('group');
          expect(params.externalChatId).toBe('oc_group_1');
          return makeStream([
            {
              type: 'completed',
              conversationId: 'conv-b-1',
              channelMessageId: 'cm-b-1',
              versionNumber: 1,
              copyText: '本周共新增 Q4 竞品复盘等重点材料，核心建议如下：',
              cleanBubbleText: '本周共新增 Q4 竞品复盘等重点材料。',
              images: [
                {
                  index: 1,
                  prompt: '竞品观察图',
                  size: '1024x1024',
                  retryCount: 0,
                  status: 'succeeded',
                  url: 'https://cdn.example.com/a.png',
                },
              ],
              citations: ['Q4 竞品复盘.pdf'],
              outcome: 'success',
            },
          ]);
        },
        sendCardFn,
      }
    );

    expect(res).toEqual({
      ok: true,
      status: 'success',
      feishuMessageId: 'om_brief_1',
      conversationId: 'conv-b-1',
    });
    expect(capturedPrompt).toContain('Q4 竞品复盘.pdf');
    expect(capturedPrompt).toContain('上周发布会海报');
    expect(sendCardFn).toHaveBeenCalledTimes(1);
    expect(sendCardFn.mock.calls[0]![0].receiveIdType).toBe('chat_id');
    expect(JSON.stringify(sendCardFn.mock.calls[0]![0].card)).toContain('"kind":"briefing"');
    expect(anchorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          anchorType: 'briefing_delivered',
          externalMessageId: 'om_brief_1',
          conversationId: 'conv-b-1',
        }),
      })
    );
    expect(subUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastRunStatus: 'success',
          consecutiveFailures: 0,
        }),
      })
    );
  });

  it('触发外部写工具 approval_required 时，联动推送远程审批卡并落库 approval_pending 锚点与状态', async () => {
    const sub = makeSub();
    const binding = makeBinding();
    const { db, anchorUpsert, subUpdate } = createFakeDb(sub, binding);
    const sendCardFn = vi.fn<typeof sendFeishuCardMessage>(async () => ({
      ok: true as const,
      messageId: 'om_apv_brief_1',
    }));

    const res = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: sub.id, trigger: 'schedule' },
      {
        db,
        decryptSecretFn: () => 'plain-secret',
        loadContextFn: async () => ({ recentDocuments: [], recentConversations: [] }),
        startExecuteFn: async () =>
          makeStream([
            {
              type: 'approval_required',
              conversationId: 'conv-apv-b1',
              approvalScope: 'feishu:ou_owner_1',
              approval: {
                callId: 'call_brief_1',
                token: ['signed', 'approval', '1'].join('-'),
                toolName: 'wh_sync_notion',
                toolDisplayName: 'Notion 周报同步',
                serverName: 'Notion',
                host: 'api.notion.com',
                params: { title: '周五周报' },
                expiresAt: Date.now() + 10 * 60 * 1000,
              },
            },
          ]),
        sendCardFn,
      }
    );

    expect(res).toEqual({
      ok: true,
      status: 'approval_pending',
      feishuMessageId: 'om_apv_brief_1',
      conversationId: 'conv-apv-b1',
    });
    expect(JSON.stringify(sendCardFn.mock.calls[0]![0].card)).toContain('Notion 周报同步');
    expect(anchorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          anchorType: 'approval_pending',
          externalMessageId: 'om_apv_brief_1',
        }),
      })
    );
    expect(subUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastRunStatus: 'approval_pending',
          consecutiveFailures: 0,
        }),
      })
    );
  });

  it('流内返回 failed 或飞书发送失败时记为失败次数 +1', async () => {
    const sub = makeSub({ consecutiveFailures: 0 });
    const binding = makeBinding();
    const { db } = createFakeDb(sub, binding);

    let capturedEmptyPrompt = '';
    const resFailed = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: sub.id, trigger: 'schedule' },
      {
        db,
        decryptSecretFn: () => 'plain-secret',
        loadContextFn: async () => ({ recentDocuments: [], recentConversations: [] }),
        startExecuteFn: async (params) => {
          capturedEmptyPrompt = params.messages[0]?.content ?? '';
          return makeStream([{ type: 'failed', code: 'UPSTREAM_TIMEOUT', message: '上游检索超时' }]);
        },
      }
    );
    expect(capturedEmptyPrompt).toContain('（本周期暂无新增入库文档');
    expect(capturedEmptyPrompt).toContain('（本周期暂无近期工作台/飞书对话产出）');
    expect(resFailed).toEqual({
      ok: false,
      code: 'UPSTREAM_TIMEOUT',
      error: '上游检索超时',
      autoPaused: false,
    });

    const resSendFail = await executeFeishuSubscriptionBriefing(
      { userId: 'user-1', subscriptionId: sub.id, trigger: 'manual' },
      {
        db,
        decryptSecretFn: () => 'plain-secret',
        loadContextFn: async () => ({ recentDocuments: [], recentConversations: [] }),
        startExecuteFn: async () =>
          makeStream([
            {
              type: 'completed',
              conversationId: 'c1',
              channelMessageId: 'cm1',
              versionNumber: 1,
              copyText: '正文内容',
              cleanBubbleText: '正文内容',
              images: [],
              citations: [],
              outcome: 'success',
            },
          ]),
        sendCardFn: async () => ({ ok: false, code: 9999, error: '飞书发送被限流' }),
      }
    );
    expect(resSendFail).toEqual({
      ok: false,
      code: 'FEISHU_SEND_FAILED',
      error: '飞书发送被限流',
      autoPaused: false,
    });
  });
});
