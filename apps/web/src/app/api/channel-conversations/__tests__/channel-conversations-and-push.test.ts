import { describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { ChannelDbClient } from '@repo/db';
import { AuthError } from '@/lib/auth/errors';
import { encryptChannelSecret } from '@repo/shared/server';

const { getCurrentUserMock, getConversationMock, listConversationsMock } = vi.hoisted(() => ({
  getCurrentUserMock: vi.fn(),
  getConversationMock: vi.fn(),
  listConversationsMock: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: getCurrentUserMock,
}));

vi.mock('@repo/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/db')>();
  return {
    ...actual,
    getUserChannelConversationWithMessages: getConversationMock,
    listUserChannelConversations: listConversationsMock,
  };
});

import { GET as listGet } from '../route';
import { GET } from '../[id]/route';
import { pushWebMessageToFeishu } from '../../channels/_lib/feishu-push';

describe('工单 06：渠道会话按需导入与显式推回飞书接口', () => {
  it('GET /api/channel-conversations/[id] 未登录返回 401，跨用户/不存在返回 404，本人返回完整会话', async () => {
    getCurrentUserMock.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res401 = await GET(new Request('http://localhost/api/channel-conversations/conv-1') as NextRequest, {
      params: Promise.resolve({ id: 'conv-1' }),
    });
    expect(res401.status).toBe(401);

    getCurrentUserMock.mockResolvedValue({ id: 'user-a', role: 'user' });
    getConversationMock.mockResolvedValueOnce(null);
    const res404 = await GET(new Request('http://localhost/api/channel-conversations/conv-other') as NextRequest, {
      params: Promise.resolve({ id: 'conv-other' }),
    });
    expect(res404.status).toBe(404);

    getConversationMock.mockResolvedValueOnce({
      id: 'conv-1',
      channelType: 'feishu',
      externalChatId: 'oc_1',
      chatType: 'p2p',
      title: '发布会海报精修',
      version: 3,
      lastCompletedAt: new Date('2026-12-16T08:00:00Z'),
      createdAt: new Date('2026-12-16T07:00:00Z'),
      updatedAt: new Date('2026-12-16T08:00:00Z'),
      messages: [
        {
          id: 'cm-1',
          role: 'assistant',
          content: '精修后的定稿文案',
          versionNumber: 3,
          attachments: [],
          artifacts: [],
          citations: [],
          createdAt: new Date('2026-12-16T08:00:00Z'),
        },
      ],
    });

    const res200 = await GET(new Request('http://localhost/api/channel-conversations/conv-1') as NextRequest, {
      params: Promise.resolve({ id: 'conv-1' }),
    });
    expect(res200.status).toBe(200);
    const json = await res200.json();
    expect(json.data.conversation.version).toBe(3);
    expect(json.data.messages[0].content).toBe('精修后的定稿文案');
  });

  it('GET /api/channel-conversations 未登录返回 401，已登录返回本人最近渠道会话列表', async () => {
    getCurrentUserMock.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res401 = await listGet(new Request('http://localhost/api/channel-conversations') as NextRequest);
    expect(res401.status).toBe(401);

    getCurrentUserMock.mockResolvedValueOnce({ id: 'user-a', role: 'user' });
    listConversationsMock.mockResolvedValueOnce([
      {
        id: 'conv-feishu-1',
        channelType: 'feishu',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        title: '土豆姐日常编程技巧',
        version: 1,
        lastCompletedAt: new Date('2026-12-16T07:17:09Z'),
        createdAt: new Date('2026-12-16T07:17:00Z'),
        updatedAt: new Date('2026-12-16T07:17:09Z'),
      },
    ]);

    const res200 = await listGet(new Request('http://localhost/api/channel-conversations') as NextRequest);
    expect(res200.status).toBe(200);
    const json = await res200.json();
    expect(listConversationsMock).toHaveBeenCalledWith('user-a', 20);
    expect(json.data.conversations).toHaveLength(1);
    expect(json.data.conversations[0].id).toBe('conv-feishu-1');
    expect(json.data.conversations[0].title).toBe('土豆姐日常编程技巧');
  });

  it('pushWebMessageToFeishu 未绑定时返 FEISHU_NOT_BOUND；已绑定时发卡片 + 纯净气泡并更新锚点', async () => {
    const emptyDb = {
      userChannelBinding: {
        findUnique: vi.fn(async () => null),
      },
    } as unknown as ChannelDbClient;

    const notBound = await pushWebMessageToFeishu(
      { userId: 'u-1', content: '定稿正文' },
      { db: emptyDb }
    );
    expect(notBound).toMatchObject({ ok: false, code: 'FEISHU_NOT_BOUND' });

    const prevKey = process.env.WEBHOOK_SECRET_KEY;
    process.env.WEBHOOK_SECRET_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    try {
      const encSecret = encryptChannelSecret('sec-plain');
      const sentTypes: string[] = [];
      const upsertSpy = vi.fn(async () => ({}));

      const txDb = {
        channelConversation: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async () => ({ id: 'conv-pushed-1', version: 1 })),
        },
        channelMessage: {
          create: vi.fn(async () => ({ id: 'cm-pushed-1' })),
        },
      };

      const boundDb = {
        $transaction: vi.fn(async (fn: (tx: typeof txDb) => Promise<unknown>) => fn(txDb)),
        userChannelBinding: {
          findUnique: vi.fn(async () => ({
            id: 'bind-1',
            userId: 'u-1',
            channelType: 'feishu',
            externalUserId: 'ou_owner',
            appId: 'cli_1',
            encryptedAppSecret: encSecret,
            status: 'connected',
            p2pPlainTextBubble: true,
          })),
          update: vi.fn(async () => ({})),
        },
        channelSessionAnchor: {
          upsert: upsertSpy,
        },
      } as unknown as ChannelDbClient;

      const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('tenant_access_token')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 't-1', expire: 7200 }), {
            status: 200,
          });
        }
        if (s.includes('/bot/v3/info')) {
          return new Response(JSON.stringify({ code: 0, bot: { app_name: '助手' } }), { status: 200 });
        }
        if (s.includes('/im/v1/messages')) {
          const body = JSON.parse(String(init?.body)) as { msg_type: string };
          sentTypes.push(body.msg_type);
          return new Response(JSON.stringify({ code: 0, data: { message_id: `om_push_${sentTypes.length}` } }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      });

      const okRes = await pushWebMessageToFeishu(
        {
          userId: 'u-1',
          title: '精修定稿',
          content: '精修后的发布文案正文[1]。',
          citations: ['手册.pdf'],
        },
        { db: boundDb, fetchFn: fakeFetch as unknown as typeof fetch }
      );

      expect(okRes).toMatchObject({
        ok: true,
        conversationId: 'conv-pushed-1',
        feishuMessageId: 'om_push_1',
      });
      expect(sentTypes).toEqual(['interactive', 'text']);
      expect(upsertSpy).toHaveBeenCalledTimes(1);

      // 缺少 externalUserId 返回 FEISHU_OPEN_ID_MISSING
      const noOpenIdDb = {
        userChannelBinding: {
          findUnique: vi.fn(async () => ({
            id: 'bind-2',
            userId: 'u-1',
            channelType: 'feishu',
            externalUserId: null,
            appId: 'cli_1',
            encryptedAppSecret: encSecret,
            status: 'connected',
            p2pPlainTextBubble: true,
          })),
        },
      } as unknown as ChannelDbClient;
      const missingOpenId = await pushWebMessageToFeishu(
        { userId: 'u-1', content: '正文' },
        { db: noOpenIdDb }
      );
      expect(missingOpenId).toMatchObject({ ok: false, code: 'FEISHU_OPEN_ID_MISSING' });

      // 验证鉴权失败返回 FEISHU_SEND_FAILED
      const badAuthFetch = vi.fn(async () => new Response(JSON.stringify({ code: 21001 })));
      const authFailed = await pushWebMessageToFeishu(
        { userId: 'u-1', content: '正文' },
        { db: boundDb, fetchFn: badAuthFetch as unknown as typeof fetch }
      );
      expect(authFailed).toMatchObject({ ok: false, code: 'FEISHU_SEND_FAILED' });

      // 图片上传成功 + 下载失败/上传code!=0混合 + SSRF 内网地址拦截 + 关闭纯文本气泡
      const imgTypes: string[] = [];
      let uploadedImageType = '';
      let uploadCallIdx = 0;
      const anchorMetaSnapshots: Array<{ generatedImages?: Array<{ feishuImgKey?: string }> }> = [];
      const downloadCalls: string[] = [];
      const uploadFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('tenant_access_token')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 't-img' }));
        }
        if (s.includes('/bot/v3/info')) {
          return new Response(JSON.stringify({ code: 0, bot: { app_name: '助手' } }));
        }
        if (s.includes('/im/v1/images')) {
          uploadCallIdx += 1;
          const fd = init?.body as FormData;
          const imgBlob = fd?.get('image') as Blob | null;
          if (uploadCallIdx === 1 && imgBlob) {
            uploadedImageType = imgBlob.type;
            return new Response(JSON.stringify({ code: 0, data: { image_key: 'img_uploaded_1' } }));
          }
          // 即使 data.image_key 存在但 code !== 0，必须拒绝采纳
          return new Response(JSON.stringify({ code: 4001, data: { image_key: 'bad_key' } }));
        }
        if (s.includes('/im/v1/messages')) {
          const body = JSON.parse(String(init?.body)) as { msg_type: string };
          imgTypes.push(body.msg_type);
          return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_img_ok' } }));
        }
        return new Response(JSON.stringify({ code: 0 }));
      });
      const fakeDownloadImage = vi.fn(async (url: string) => {
        downloadCalls.push(url);
        if (url.includes('/cdn/ok.png')) {
          return { buffer: new Uint8Array([1, 2, 3]) };
        }
        if (url.includes('/cdn/badcode.png')) {
          return { buffer: new Uint8Array([4, 5, 6]), contentType: 'image/jpeg' };
        }
        return null;
      });
      const noBubbleDb = {
        ...boundDb,
        userChannelBinding: {
          findUnique: vi.fn(async () => ({
            id: 'bind-1',
            userId: 'u-1',
            channelType: 'feishu',
            externalUserId: 'ou_owner',
            appId: 'cli_1',
            encryptedAppSecret: encSecret,
            status: 'connected',
            p2pPlainTextBubble: false,
          })),
          update: vi.fn(async () => ({})),
        },
        channelSessionAnchor: {
          upsert: vi.fn(async (args: { create: { payloadMeta: unknown } }) => {
            anchorMetaSnapshots.push(
              args.create.payloadMeta as { generatedImages?: Array<{ feishuImgKey?: string }> }
            );
            return {};
          }),
        },
      } as unknown as ChannelDbClient;
      const withImgs = await pushWebMessageToFeishu(
        {
          userId: 'u-1',
          content: '[1]\n参考来源：foo',
          images: [
            { url: 'https://example.com/cdn/ok.png' },
            { url: 'http://127.0.0.1/internal.png' },
            { url: 'https://example.com/cdn/badcode.png' },
          ],
        },
        {
          db: noBubbleDb,
          fetchFn: uploadFetch as unknown as typeof fetch,
          downloadImageFn: fakeDownloadImage,
        }
      );
      expect(withImgs).toMatchObject({ ok: true, feishuMessageId: 'om_img_ok' });
      expect(uploadedImageType).toBe('image/png');
      // 环回地址必须在前置 validateUrlLiteral 被拦下，绝不调用下载器
      expect(downloadCalls.some((u) => u.includes('127.0.0.1'))).toBe(false);
      expect(anchorMetaSnapshots[0]?.generatedImages?.[0]?.feishuImgKey).toBe('img_uploaded_1');
      expect(anchorMetaSnapshots[0]?.generatedImages?.[1]?.feishuImgKey).toBeUndefined();
      expect(imgTypes).toEqual(['interactive']);

      // 发送卡片最终失败分支：绝不调用 appendChannelConversationTurn 写入脏会话记录
      const cardFailFetch = vi.fn(async (url: string | URL | Request) => {
        const s = String(url);
        if (s.includes('tenant_access_token')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 't-1' }));
        }
        if (s.includes('/bot/v3/info')) {
          return new Response(JSON.stringify({ code: 0, bot: { app_name: '助手' } }));
        }
        return new Response(JSON.stringify({ code: 999, msg: '发送受阻' }), { status: 400 });
      });
      const failTxDb = {
        channelConversation: { create: vi.fn(), findFirst: vi.fn() },
        channelMessage: { create: vi.fn() },
      };
      const failDb = {
        $transaction: vi.fn(async (fn: (tx: typeof failTxDb) => Promise<unknown>) => fn(failTxDb)),
        userChannelBinding: boundDb.userChannelBinding,
        channelSessionAnchor: { upsert: vi.fn() },
      } as unknown as ChannelDbClient;
      const cardFail = await pushWebMessageToFeishu(
        { userId: 'u-1', content: '普通正文' },
        { db: failDb, fetchFn: cardFailFetch as unknown as typeof fetch }
      );
      expect(cardFail).toMatchObject({ ok: false, code: 'FEISHU_SEND_FAILED', error: '发送受阻' });
      expect(failTxDb.channelConversation.create).not.toHaveBeenCalled();
      expect(failTxDb.channelMessage.create).not.toHaveBeenCalled();
    } finally {
      if (prevKey === undefined) delete process.env.WEBHOOK_SECRET_KEY;
      else process.env.WEBHOOK_SECRET_KEY = prevKey;
    }
  });
});
