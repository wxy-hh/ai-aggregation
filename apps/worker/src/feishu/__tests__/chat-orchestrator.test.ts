import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, UserChannelBinding } from '@repo/db';
import type { FeishuInternalExecuteStreamEvent } from '@repo/shared';
import type { StorageProvider } from '@repo/storage';
import { dispatchFeishuBundle } from '../dispatcher';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function makeNdjsonResponse(events: FeishuInternalExecuteStreamEvent[]): Response {
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  return new Response(text, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

function makeBinding(overrides: Partial<UserChannelBinding> = {}): UserChannelBinding {
  return {
    id: 'bind-1',
    userId: 'user-owner',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_app_1',
    encryptedAppSecret: 'enc',
    status: 'connected',
    disconnectReason: null,
    defaultKbId: 'kb-1',
    p2pPlainTextBubble: true,
    lastSyncAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function createFakeBot() {
  const repliedCards: Array<{ messageId: string; card: unknown }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const repliedTexts: Array<{ messageId: string; text: string }> = [];
  const uploadedBufs: Buffer[] = [];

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
    async sendImage() {
      return { messageId: 'om_img_1' };
    },
    async downloadMessageResource() {
      return { buffer: Buffer.from('file-or-img-bytes'), contentType: 'image/png' };
    },
    async uploadImage(buf) {
      uploadedBufs.push(buf);
      return `fk_img_${uploadedBufs.length}`;
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, repliedCards, patchedCards, repliedTexts };
}

describe('工单 04：飞书复合图文对话编排与半成功局部补画', () => {
  it('私聊 R4（原图改字诉求）注入视觉理解与诚实边界，分阶段出绿卡 + 紧跟 1 条纯净文本气泡', async () => {
    const bot = createFakeBot();
    let capturedPrompt = '';

    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: {
        findFirst: vi.fn(async () => null),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/api/internal/feishu/execute')) {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ content: string }>;
        };
        capturedPrompt = body.messages[0]!.content;
        return makeNdjsonResponse([
          {
            type: 'stage_copy_ready',
            conversationId: 'conv-1',
            copyText: '这是基于你的极简海报重构的 Q4 发布推广文案正文。',
            expectedImageCount: 1,
          },
          {
            type: 'completed',
            conversationId: 'conv-1',
            channelMessageId: 'cm-1',
            versionNumber: 1,
            copyText: '这是基于你的极简海报重构的 Q4 发布推广文案正文。',
            cleanBubbleText: '这是基于你的极简海报重构的 Q4 发布推广文案正文。',
            images: [
              {
                index: 1,
                prompt: '极简 Q4 发布海报',
                size: '1024x1024',
                status: 'succeeded',
                url: 'https://cdn.example.com/q4.png',
                retryCount: 0,
              },
            ],
            citations: ['设计规范.md'],
            outcome: 'success',
          },
        ]);
      }
      return new Response(Uint8Array.from([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-r4',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: '把图里文字改成 Q4 发布',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [{ messageId: 'om_img_1', imageKey: 'img_in_1' }],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_img_1',
    };

    await dispatchFeishuBundle({
      binding: makeBinding({ p2pPlainTextBubble: true }),
      bundle,
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        internalSecret: 'sec-1',
        minPatchIntervalMs: 0,
        analyzeVisionFn: vi.fn(async () => ({
          summary: '蓝色极简海报名版',
          styleTags: ['极简'],
          ocrText: 'Q3 发布',
          markdown: '# 视觉理解\n蓝色极简海报',
          provider: 'siliconflow' as const,
          model: 'mock',
        })),
      },
    });

    expect(capturedPrompt).toContain('蓝色极简海报');
    expect(capturedPrompt).toContain('不支持在原图上像素级局部修改文字');
    expect(bot.repliedCards).toHaveLength(1);
    expect(bot.patchedCards.length).toBeGreaterThanOrEqual(1);
    const lastCard = JSON.stringify(bot.patchedCards[bot.patchedCards.length - 1]?.card);
    expect(lastCard).toContain('"template":"green"');
    expect(lastCard).toContain('fk_img_1');
    expect(lastCard).toContain('/chat?historyId=conv-1');
    expect(bot.repliedTexts).toEqual([
      {
        messageId: 'om_card_1',
        text: '这是基于你的极简海报重构的 Q4 发布推广文案正文。',
      },
    ]);
  });

  it('群聊始终单卡控噪（不发纯净文本气泡），低余额红卡按 ADR-0012 阻断不降级裸聊', async () => {
    const bot = createFakeBot();
    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetchQuotaErr = vi.fn(async () =>
      new Response(JSON.stringify({ error: '当前额度不足以处理本次对话', code: 'QUOTA_INSUFFICIENT' }), {
        status: 402,
      })
    );

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-group-fail',
      chatId: 'oc_group_1',
      chatType: 'group',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: '写一篇周报并配图',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_grp_1',
    };

    await dispatchFeishuBundle({
      binding: makeBinding({ p2pPlainTextBubble: true }),
      bundle,
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetchQuotaErr as unknown as typeof fetch,
        internalSecret: 'sec-1',
        minPatchIntervalMs: 0,
      },
    });

    expect(bot.repliedTexts).toHaveLength(0);
    const failedJson = JSON.stringify(bot.patchedCards[bot.patchedCards.length - 1]?.card);
    expect(failedJson).toContain('"template":"red"');
    expect(failedJson).toContain('当前额度不足以处理本次对话');
  });

  it('引用半成功橙卡回复「补画第 2 张」仅上传新图，保留原图 key 刷新为绿卡', async () => {
    const bot = createFakeBot();
    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anc-partial',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_orange_card',
          externalChatId: 'oc_p2p_1',
          anchorType: 'chat_partial',
          conversationId: 'conv-1',
          channelMessageId: 'cm-1',
          payloadMeta: { shortTitle: '活动海报', versionNumber: 2 },
        })),
        update: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/internal/feishu/retry-image')) {
        return new Response(
          JSON.stringify({
            conversationId: 'conv-1',
            channelMessageId: 'cm-1',
            copyText: '保留下来的高质量活动文案。',
            citations: ['活动规范.md'],
            outcome: 'success',
            images: [
              { index: 1, prompt: 'p1', size: '1024x1024', status: 'succeeded', url: 'https://cdn/1.png', feishuImgKey: 'fk_old_1', retryCount: 0 },
              { index: 2, prompt: 'p2', size: '1024x1024', status: 'succeeded', url: 'https://cdn/2.png', retryCount: 1 },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(Uint8Array.from([4, 5, 6]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-retry-2',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_orange_card',
        messages: [],
        combinedText: '补画第 2 张',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_req_retry',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        internalSecret: 'sec-1',
      },
    });

    expect(bot.patchedCards).toHaveLength(1);
    const patchedJson = JSON.stringify(bot.patchedCards[0]?.card);
    expect(patchedJson).toContain('"template":"green"');
    expect(patchedJson).toContain('fk_old_1');
    expect(patchedJson).toContain('fk_img_1');
    expect(patchedJson).toContain('v2');
  });

  it('未传 deps.webInternalUrl 时，按 WEB_INTERNAL_URL > BILLING_API_URL > WEB_PORT 自动对齐本地端口', async () => {
    const prevWebInternal = process.env.WEB_INTERNAL_URL;
    const prevBilling = process.env.BILLING_API_URL;
    const prevWebPort = process.env.WEB_PORT;
    const prevPort = process.env.PORT;

    const runWithEnv = async () => {
      const bot = createFakeBot();
      const calledUrls: string[] = [];
      const fakeDb = {
        knowledgeBase: { findMany: vi.fn(async () => []) },
        channelConversation: { findFirst: vi.fn(async () => null) },
        channelSessionAnchor: {
          findFirst: vi.fn(async () => null),
          upsert: vi.fn(async () => ({})),
        },
      } as unknown as ChannelDbClient;

      const mockFetch = vi.fn(async (url: string | URL | Request) => {
        calledUrls.push(String(url));
        return makeNdjsonResponse([
          {
            type: 'completed',
            conversationId: 'conv-port-1',
            channelMessageId: 'cm-port-1',
            versionNumber: 1,
            copyText: '端口自动对齐测试完成。',
            cleanBubbleText: '端口自动对齐测试完成。',
            images: [],
            citations: [],
            outcome: 'success',
          },
        ]);
      });

      await dispatchFeishuBundle({
        binding: makeBinding({ p2pPlainTextBubble: false }),
        bundle: {
          bundleId: 'b-port-check',
          chatId: 'oc_p2p_1',
          chatType: 'p2p',
          senderOpenId: 'ou_owner',
          messages: [],
          combinedText: '测试端口对齐',
          urls: [],
          hasFile: false,
          fileMessages: [],
          imageMessages: [],
          hasMergeForward: false,
          mergeForwardMessageIds: [],
          hasAudio: false,
          primaryMessageId: 'om_port_1',
        },
        api: bot.api,
        deps: {
          db: fakeDb,
          fetchFn: mockFetch as unknown as typeof fetch,
          internalSecret: 'sec-port',
          minPatchIntervalMs: 0,
        },
      });

      return calledUrls[0];
    };

    try {
      delete process.env.WEB_INTERNAL_URL;
      process.env.BILLING_API_URL = 'http://localhost:3030/';
      process.env.WEB_PORT = '3031';
      expect(await runWithEnv()).toBe('http://localhost:3030/api/internal/feishu/execute');

      delete process.env.BILLING_API_URL;
      process.env.WEB_PORT = '3031';
      expect(await runWithEnv()).toBe('http://127.0.0.1:3031/api/internal/feishu/execute');

      process.env.WEB_INTERNAL_URL = 'http://web:3000/';
      process.env.BILLING_API_URL = 'http://localhost:3030';
      expect(await runWithEnv()).toBe('http://web:3000/api/internal/feishu/execute');
    } finally {
      if (prevWebInternal === undefined) delete process.env.WEB_INTERNAL_URL;
      else process.env.WEB_INTERNAL_URL = prevWebInternal;
      if (prevBilling === undefined) delete process.env.BILLING_API_URL;
      else process.env.BILLING_API_URL = prevBilling;
      if (prevWebPort === undefined) delete process.env.WEB_PORT;
      else process.env.WEB_PORT = prevWebPort;
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }
  });

  it('单卡一体长文守卫：即便 p2pPlainTextBubble=true，超过 600 字长文也不自动补发第二条文本气泡', async () => {
    const bot = createFakeBot();
    const longCopy = '## 核心技巧总结\n\n这是一段适合在卡片折叠面板展开查看的深度编程笔记内容。'.repeat(25);
    expect(longCopy.replace(/\s+/g, '').length).toBeGreaterThan(600);

    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async () =>
      makeNdjsonResponse([
        {
          type: 'completed',
          conversationId: 'conv-long-1',
          channelMessageId: 'cm-long-1',
          versionNumber: 1,
          copyText: longCopy,
          cleanBubbleText: '核心技巧总结',
          images: [],
          citations: [],
          outcome: 'success',
        },
      ])
    );

    await dispatchFeishuBundle({
      binding: makeBinding({ p2pPlainTextBubble: true }),
      bundle: {
        bundleId: 'b-long-single-card',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '整理成图文介绍',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_long_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
      },
    });

    expect(bot.patchedCards).toHaveLength(1);
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('collapsible_panel');
    expect(bot.repliedTexts).toHaveLength(0);
  });

  it('R4/R6/R8 显式「并入库」触发后台入库且 R8 提取合并转发内嵌图片视觉描述（不重复扣 VLM 额度）', async () => {
    const bot = createFakeBot();
    const bgRoutes: string[] = [];
    let capturedPrompt = '';

    bot.api.getMergeForwardChildren = vi.fn(async () => [
      { id: 'om_sub_1', senderName: '产品经理', msgType: 'text', content: JSON.stringify({ text: '看下这张原型图' }) },
      { id: 'om_sub_2', senderName: '设计师', msgType: 'image', content: JSON.stringify({ image_key: 'img_sub_1' }) },
    ]);

    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      capturedPrompt = body.messages[0]!.content;
      return makeNdjsonResponse([
        {
          type: 'completed',
          conversationId: 'conv-r8-1',
          channelMessageId: 'cm-r8-1',
          versionNumber: 1,
          copyText: '已整理含截图信息的会议纪要并同步存入知识库。',
          cleanBubbleText: '已整理含截图信息的会议纪要并同步存入知识库。',
          images: [],
          citations: [],
          outcome: 'success',
        },
      ]);
    });

    const analyzeVisionFn = vi.fn(async () => ({
      summary: '蓝色渐变仪表盘设计草图',
      styleTags: ['极简'],
      ocrText: 'Q4 数据看板',
      markdown: '蓝色渐变仪表盘设计草图，含 Q4 数据看板字样。',
      provider: 'siliconflow' as const,
      model: 'qwen-vl',
    }));

    // 1. R8 合并转发含图片 + 「并入库」
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-r8-vision-save',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '整理成会议纪要并入库',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: true,
        mergeForwardMessageIds: ['om_mf_1'],
        hasAudio: false,
        primaryMessageId: 'om_r8_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
        analyzeVisionFn,
        onBackgroundIngest: async (targetRoute) => {
          if (targetRoute) bgRoutes.push(targetRoute.rule);
        },
      },
    });

    expect(analyzeVisionFn).toHaveBeenCalledTimes(1);
    expect(capturedPrompt).toContain('蓝色渐变仪表盘设计草图');
    expect(bgRoutes).toEqual(['R7']);

    // 2. R4 图片 + 「并存进知识库」触发 R3 后台入库
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-r4-save',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '总结配色风格并存进知识库',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [{ messageId: 'om_img_in', imageKey: 'img_in_1' }],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_r4_save_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
        analyzeVisionFn,
        onBackgroundIngest: async (targetRoute) => {
          if (targetRoute) bgRoutes.push(targetRoute.rule);
        },
      },
    });
    expect(bgRoutes).toEqual(['R7', 'R3']);

    // 3. R6 网页链接 + 「并入库」触发 R5 后台入库
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-r6-save',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: 'https://example.com/post 总结要点并入库',
        urls: ['https://example.com/post'],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_r6_save_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
        guardedFetchFn: vi.fn(async (url: string) => ({
          status: 200,
          finalUrl: url,
          contentType: 'text/html',
          text: '<html><body><article><h1>测试文章</h1><p>正文核心结论。</p></article></body></html>',
          buffer: Buffer.from(''),
          isTruncated: false,
        })) as never,
        onBackgroundIngest: async (targetRoute) => {
          if (targetRoute) bgRoutes.push(targetRoute.rule);
        },
      },
    });
    expect(bgRoutes).toEqual(['R7', 'R3', 'R5']);
  });

  it('F2 回归：R8 合并转发含图片 + 「并入库」走真实 executeFeishuIngestBundle 链路，只拉取 1 次子消息且仅扣 1 张 VLM 日配额', async () => {
    const bot = createFakeBot();
    const redisKv = new Map<string, string>();
    const redis = {
      async get(key: string) {
        return redisKv.get(key) ?? null;
      },
      async set(key: string, value: string) {
        redisKv.set(key, value);
        return 'OK';
      },
      async del(key: string) {
        redisKv.delete(key);
        return 1;
      },
      async incrby(key: string, inc: number) {
        const next = (Number(redisKv.get(key) ?? '0') || 0) + inc;
        redisKv.set(key, String(next));
        return next;
      },
      async expire() {
        return 1;
      },
    };

    const getChildrenMock = vi.fn(async () => [
      { id: 'om_sub_1', senderName: '产品', msgType: 'text', content: JSON.stringify({ text: '方案对比' }) },
      { id: 'om_sub_2', senderName: '设计', msgType: 'image', content: JSON.stringify({ image_key: 'img_sub_real' }) },
    ]);
    bot.api.getMergeForwardChildren = getChildrenMock;

    const uploadedMarkdowns: string[] = [];
    const storage: StorageProvider = {
      upload: vi.fn(async (key: string, body: Buffer) => {
        uploadedMarkdowns.push(body.toString('utf-8'));
        return key;
      }),
      download: vi.fn(async () => Buffer.from('')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const indexedJobs: Array<unknown> = [];
    const processRagIndexFn = vi.fn(async (job: unknown) => {
      indexedJobs.push(job);
      return {
        success: true,
        documentId: 'doc-r8-real',
        version: 1,
        chunkCount: 3,
      };
    });

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-1', name: '默认知识库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '默认知识库', _count: { documents: 1 } }]),
      },
      document: {
        count: vi.fn(async () => 1),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({ id: 'doc-r8-real' })),
        update: vi.fn(async () => ({})),
      },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
      userChannelBinding: {
        findUnique: vi.fn(async () => makeBinding()),
        update: vi.fn(async () => makeBinding()),
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async () =>
      makeNdjsonResponse([
        {
          type: 'completed',
          conversationId: 'conv-r8-real',
          channelMessageId: 'cm-r8-real',
          versionNumber: 1,
          copyText: '已完成合并转发纪要提炼并同步后台入库。',
          cleanBubbleText: '已完成合并转发纪要提炼并同步后台入库。',
          images: [],
          citations: [],
          outcome: 'success',
        },
      ])
    );

    const analyzeVisionFn = vi.fn(async () => ({
      summary: '真实链路视觉摘要：Q4 发布路线图截图',
      styleTags: ['路线图'],
      ocrText: 'Q4 发布计划',
      markdown: '真实链路视觉摘要：Q4 发布路线图截图',
      provider: 'siliconflow' as const,
      model: 'qwen-vl',
    }));

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-r8-real-bg',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '整理成会议纪要并入库',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: true,
        mergeForwardMessageIds: ['om_mf_real'],
        hasAudio: false,
        primaryMessageId: 'om_r8_real_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis,
        storage,
        processRagIndexFn,
        analyzeVisionFn,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
      },
    });

    await vi.waitFor(() => {
      expect(indexedJobs).toHaveLength(1);
    });

    expect(getChildrenMock).toHaveBeenCalledTimes(1);
    expect(analyzeVisionFn).toHaveBeenCalledTimes(1);
    const expectedDailyKey = `feishu:vision:daily:user-owner:${new Date().toISOString().slice(0, 10)}`;
    expect(redisKv.get(expectedDailyKey)).toBe('1');
    expect(uploadedMarkdowns.some((md) => md.includes('真实链路视觉摘要：Q4 发布路线图截图'))).toBe(
      true
    );
  });

  it('命中外部工具 approval_required 时原位更新待审批黄卡并持久化独占 token 锚点，超 26 KB 参数直接阻断', async () => {
    const bot = createFakeBot();
    const upsertAnchorSpy = vi.fn(async () => ({}));
    const fakeDb = {
      knowledgeBase: { findMany: vi.fn(async () => []) },
      channelConversation: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => null),
        upsert: upsertAnchorSpy,
      },
    } as unknown as ChannelDbClient;

    const mockFetch = vi.fn(async () =>
      makeNdjsonResponse([
        {
          type: 'approval_required',
          conversationId: 'conv-apv-w1',
          approvalScope: 'feishu:conv-apv-w1',
          approval: {
            callId: 'call_w1',
            toolName: 'wh_feishu',
            toolDisplayName: '飞书群播报',
            host: 'open.feishu.cn',
            params: { text: '版本发布完成' },
            token: 'hmac_tok_secret',
            expiresAt: Date.now() + 600_000,
          },
        },
      ])
    );

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-apv-1',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '把版本发布完成播报到群里',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_apv_in_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
      },
    });

    expect(bot.patchedCards).toHaveLength(1);
    const patchedStr = JSON.stringify(bot.patchedCards[0]?.card);
    expect(patchedStr).toContain('等待确认执行');
    expect(patchedStr).not.toContain('hmac_tok_secret');
    expect(upsertAnchorSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { channelType_externalMessageId: { channelType: 'feishu', externalMessageId: 'om_card_1' } },
        create: expect.objectContaining({
          anchorType: 'approval_pending',
          conversationId: 'conv-apv-w1',
        }),
      })
    );

    // 超 26 KB 参数触发硬阻断红卡且不落库待审批锚点
    upsertAnchorSpy.mockClear();
    const botHuge = createFakeBot();
    const mockFetchHuge = vi.fn(async () =>
      makeNdjsonResponse([
        {
          type: 'approval_required',
          conversationId: 'conv-apv-huge',
          approvalScope: 'feishu:conv-apv-huge',
          approval: {
            callId: 'call_huge',
            toolName: 'mcp_huge',
            host: 'api.example.com',
            params: { payload: 'H'.repeat(30 * 1024) },
            token: 'hmac_tok_huge',
            expiresAt: Date.now() + 600_000,
          },
        },
      ])
    );

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-apv-huge',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '发送超长参数',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_apv_huge',
      },
      api: botHuge.api,
      deps: {
        db: fakeDb,
        fetchFn: mockFetchHuge as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-test',
        minPatchIntervalMs: 0,
      },
    });

    expect(JSON.stringify(botHuge.patchedCards[0]?.card)).toContain('26 KB');
    expect(upsertAnchorSpy).not.toHaveBeenCalled();
  });
});
