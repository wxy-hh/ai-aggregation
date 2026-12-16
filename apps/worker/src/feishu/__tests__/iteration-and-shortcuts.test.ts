import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, UserChannelBinding } from '@repo/db';
import type { StorageProvider } from '@repo/storage';
import { ActiveRunTracker } from '../active-run-tracker';
import { dispatchFeishuBundle } from '../dispatcher';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function makeBinding(): UserChannelBinding {
  return {
    id: 'bind-iter',
    userId: 'user-owner',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_app_1',
    encryptedAppSecret: 'enc',
    status: 'connected',
    disconnectReason: null,
    defaultKbId: 'kb-default',
    p2pPlainTextBubble: true,
    lastSyncAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createFakeBot() {
  const repliedCards: Array<{ messageId: string; card: unknown }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const repliedTexts: Array<{ messageId: string; text: string }> = [];
  const sentImages: Array<{ receiveId: string; imageKey: string }> = [];

  const api: FeishuBotApi = {
    async addReaction() {},
    async replyCard(messageId, card) {
      const id = `om_card_${repliedCards.length + 1}`;
      repliedCards.push({ messageId, card });
      return { messageId: id };
    },
    async sendCardToChat() {
      return { messageId: 'om_send_1' };
    },
    async patchCard(messageId, card) {
      patchedCards.push({ messageId, card });
    },
    async sendText() {
      return { messageId: 'om_txt_1' };
    },
    async replyText(messageId, text) {
      repliedTexts.push({ messageId, text });
      return { messageId: `om_reply_txt_${repliedTexts.length}` };
    },
    async sendImage(_type, receiveId, imageKey) {
      sentImages.push({ receiveId, imageKey });
      return { messageId: `om_img_${sentImages.length}` };
    },
    async downloadMessageResource() {
      return { buffer: Buffer.from('bytes'), contentType: 'image/png' };
    },
    async uploadImage() {
      return 'fk_new_1';
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, repliedCards, patchedCards, repliedTexts, sentImages };
}

function makeBundle(overrides: Partial<FeishuMessageBundle>): FeishuMessageBundle {
  return {
    bundleId: `b-${Math.random()}`,
    chatId: 'oc_p2p_1',
    chatType: 'p2p',
    senderOpenId: 'ou_owner',
    messages: [],
    combinedText: '',
    urls: [],
    hasFile: false,
    fileMessages: [],
    imageMessages: [],
    hasMergeForward: false,
    mergeForwardMessageIds: [],
    hasAudio: false,
    primaryMessageId: `om_${Math.random()}`,
    ...overrides,
  };
}

describe('工单 05：轻度迭代、运行中追发合并、群聊属主与快捷收尾', () => {
  it('私聊 ≤10 分钟微调词自动续接并标 v2 · 续接上一轮，明显换题则新建会话', async () => {
    const bot = createFakeBot();
    const sentConvIds: Array<string | null> = [];

    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: {
        findFirst: vi.fn(async () => ({
          id: 'conv-prev-10',
          version: 1,
          lastCompletedAt: new Date(Date.now() - 3 * 60 * 1000),
        })),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { conversationId?: string | null };
      sentConvIds.push(body.conversationId ?? null);
      const isSecond = body.conversationId === 'conv-prev-10';
      return new Response(
        JSON.stringify({
          type: 'completed',
          conversationId: isSecond ? 'conv-prev-10' : 'conv-fresh-20',
          channelMessageId: 'cm-1',
          versionNumber: isSecond ? 2 : 1,
          copyText: '调整完成的正文结果。',
          cleanBubbleText: '调整完成的正文结果。',
          images: [],
          citations: [],
          outcome: 'success',
        }) + '\n',
        { status: 200 }
      );
    });

    // 1. ≤10 分钟命中微调词 -> 续接 conv-prev-10 且出 v2 · 续接上一轮 新卡
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '文案压到 100 字以内', primaryMessageId: 'om_refine' }),
      api: bot.api,
      deps: {
        db: fakeDb,
        activeRunTracker: new ActiveRunTracker(),
        fetchFn: mockFetch as unknown as typeof fetch,
        internalSecret: 'sec',
        minPatchIntervalMs: 0,
      },
    });

    expect(sentConvIds[0]).toBe('conv-prev-10');
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('v2 · 续接上一轮');

    // 2. ≤10 分钟明显换题 -> 新建会话（conversationId 为 null）
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '帮我写个明天请假半天的邮件', primaryMessageId: 'om_new_topic' }),
      api: bot.api,
      deps: {
        db: fakeDb,
        activeRunTracker: new ActiveRunTracker(),
        fetchFn: mockFetch as unknown as typeof fetch,
        internalSecret: 'sec',
        minPatchIntervalMs: 0,
      },
    });

    expect(sentConvIds[1]).toBeNull();
    expect(bot.repliedCards).toHaveLength(2);
  });

  it('同一运行中任务追发多条补充，合并为 1 轮自动续接（排队上限 1 轮，不打断当前轮）', async () => {
    const bot = createFakeBot();
    const tracker = new ActiveRunTracker();
    const executedPrompts: Array<{ prompt: string; convId: string | null }> = [];

    let releaseFirstRun!: () => void;
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });

    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    let callNum = 0;
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callNum += 1;
      const body = JSON.parse(String(init?.body)) as {
        conversationId?: string | null;
        messages: Array<{ content: string }>;
      };
      executedPrompts.push({
        prompt: body.messages[0]!.content,
        convId: body.conversationId ?? null,
      });

      if (callNum === 1) {
        await firstRunGate;
      }

      return new Response(
        JSON.stringify({
          type: 'completed',
          conversationId: 'conv-queue-1',
          channelMessageId: `cm-${callNum}`,
          versionNumber: callNum,
          copyText: `第 ${callNum} 轮结果`,
          cleanBubbleText: `第 ${callNum} 轮结果`,
          images: [],
          citations: [],
          outcome: 'success',
        }) + '\n',
        { status: 200 }
      );
    });

    const commonDeps = {
      db: fakeDb,
      activeRunTracker: tracker,
      fetchFn: mockFetch as unknown as typeof fetch,
      internalSecret: 'sec',
      minPatchIntervalMs: 0,
    };

    const p1 = dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '写一篇春季发布文案', primaryMessageId: 'om_q_0' }),
      api: bot.api,
      deps: commonDeps,
    });

    // 等待第 1 轮真正进入执行期
    await vi.waitFor(() => expect(executedPrompts).toHaveLength(1));

    // 运行中连续追发 3 条补充
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '加上优惠券信息', primaryMessageId: 'om_q_1' }),
      api: bot.api,
      deps: commonDeps,
    });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '语气更活泼一点', primaryMessageId: 'om_q_2' }),
      api: bot.api,
      deps: commonDeps,
    });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '最后补一句限时 3 天', primaryMessageId: 'om_q_3' }),
      api: bot.api,
      deps: commonDeps,
    });

    expect(bot.repliedTexts.filter((r) => r.text.includes('已收到补充'))).toHaveLength(3);

    // 放行第 1 轮，自动触发合并后的第 2 轮（且仅执行这 1 轮合并续接）
    releaseFirstRun();
    await p1;

    expect(executedPrompts).toHaveLength(2);
    expect(executedPrompts[1]?.convId).toBe('conv-queue-1');
    expect(executedPrompts[1]?.prompt).toContain('加上优惠券信息');
    expect(executedPrompts[1]?.prompt).toContain('语气更活泼一点');
    expect(executedPrompts[1]?.prompt).toContain('最后补一句限时 3 天');
  });

  it('R12 引用结果卡「存一下/存到 X 库」入库绿卡，「发原图」拆发独立 image 气泡，以及 R13/R14 即时回执', async () => {
    const bot = createFakeBot();
    const storage: StorageProvider = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(async () => Buffer.from('md')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const fakeDb = {
      knowledgeBase: {
        findMany: vi.fn(async () => [
          { id: 'kb-default', name: '默认库', _count: { documents: 2 } },
          { id: 'kb-comp', name: '竞品库', _count: { documents: 5 } },
        ]),
      },
      channelMessage: {
        findFirst: vi.fn(async () => ({
          content: '这是经过精炼后的高质量发布会定稿正文。',
          artifacts: [],
        })),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anc-res',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_res_card',
          externalChatId: 'oc_p2p_1',
          anchorType: 'chat_result',
          conversationId: 'conv-1',
          channelMessageId: 'cm-1',
          payloadMeta: {
            shortTitle: '发布会定稿',
            copyText:
              '两张配图已生成。\n\n# 发布会定稿\n\n这是经过精炼后的 **高质量** 发布会定稿正文，详见 `release-v1`[1]。\n\n参考来源：产品手册.pdf',
            generatedImages: [
              { index: 1, prompt: 'p1', size: '1024x1024', status: 'succeeded', feishuImgKey: 'fk_orig_1', retryCount: 0 },
              { index: 2, prompt: 'p2', size: '1024x1024', status: 'succeeded', feishuImgKey: 'fk_orig_2', retryCount: 0 },
            ],
          },
        })),
        upsert: vi.fn(async () => ({})),
      },
      document: {
        create: vi.fn(async () => ({ id: 'doc-saved-1' })),
      },
      userChannelBinding: {
        update: vi.fn(async () => makeBinding()),
      },
    } as unknown as ChannelDbClient;

    // 1. 发原图 -> 发送 2 个独立 image 气泡
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ parentId: 'om_res_card', combinedText: '发原图', primaryMessageId: 'om_orig' }),
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(bot.sentImages).toEqual([
      { receiveId: 'oc_p2p_1', imageKey: 'fk_orig_1' },
      { receiveId: 'oc_p2p_1', imageKey: 'fk_orig_2' },
    ]);

    // 2. 存到竞品库 -> 直接切片入库并 PATCH 绿卡
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ parentId: 'om_res_card', combinedText: '存到竞品库', primaryMessageId: 'om_save' }),
      api: bot.api,
      deps: {
        db: fakeDb,
        storage,
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-saved-1',
          version: 1,
          chunkCount: 2,
        })),
      },
    });
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('已入库');
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('竞品库');

    // 3. R13 「帮助」与「知识库」
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '帮助', primaryMessageId: 'om_help' }),
      api: bot.api,
      deps: { db: fakeDb },
    });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '知识库', primaryMessageId: 'om_kbs' }),
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(JSON.stringify(bot.repliedCards[1]?.card)).toContain('4 步速查');
    expect(JSON.stringify(bot.repliedCards[2]?.card)).toContain('《默认库》**（默认入库）');

    // 4. R14 语音消息友好兜底
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ hasAudio: true, primaryMessageId: 'om_audio' }),
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(bot.repliedTexts[0]?.text).toContain('语音转文字');

    // 5. R12 「发纯文本」按需输出去除寒暄、Markdown 符号与脚标的干净文本
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ parentId: 'om_res_card', combinedText: '发纯文本', primaryMessageId: 'om_plain' }),
      api: bot.api,
      deps: { db: fakeDb },
    });
    const plainReply = bot.repliedTexts[1]?.text ?? '';
    expect(plainReply).toContain('【发布会定稿】');
    expect(plainReply).toContain('高质量');
    expect(plainReply).not.toContain('**');
    expect(plainReply).not.toContain('`');
    expect(plainReply).not.toContain('[1]');
    expect(plainReply).not.toContain('两张配图已生成');
    expect(plainReply).not.toContain('参考来源');
  });
});
