import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, UserChannelBinding } from '@repo/db';
import type { StorageProvider } from '@repo/storage';
import { FeishuGatewayManager } from '../gateway-manager';
import { dispatchFeishuBundle } from '../dispatcher';
import {
  executeFeishuIngestBundle,
  indexMarkdownToKnowledgeBase,
} from '../ingest-service';
import type { FeishuRouteDecision } from '@repo/shared';
import { normalizeFeishuReceiveEvent } from '../message-normalizer';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function createMemoryRedis() {
  const kv = new Map<string, string>();
  const handlers: Array<(channel: string, message: string) => void> = [];
  return {
    kv,
    emitPubSub(channel: string, payload: unknown) {
      for (const h of handlers) {
        h(channel, JSON.stringify(payload));
      }
    },
    async get(key: string) {
      return kv.get(key) ?? null;
    },
    async set(key: string, value: string, ...args: unknown[]) {
      const hasNx = args.includes('NX');
      if (hasNx && kv.has(key)) return null;
      kv.set(key, value);
      return 'OK';
    },
    async del(key: string) {
      kv.delete(key);
      return 1;
    },
    async incrby(key: string, increment: number) {
      const next = (Number(kv.get(key) ?? '0') || 0) + increment;
      kv.set(key, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    duplicate() {
      return {
        async connect() {},
        async subscribe() {},
        on(_event: 'message', listener: (channel: string, message: string) => void) {
          handlers.push(listener);
        },
        async quit() {},
      };
    },
  };
}

function createFakeBotApi() {
  const reactions: Array<{ messageId: string; emoji?: string }> = [];
  const repliedCards: Array<{ messageId: string; card: unknown }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const repliedTexts: Array<{ messageId: string; text: string }> = [];

  const api: FeishuBotApi = {
    async addReaction(messageId, emoji) {
      reactions.push({ messageId, emoji });
    },
    async replyCard(messageId, card) {
      const id = `om_card_${repliedCards.length + 1}`;
      repliedCards.push({ messageId, card });
      return { messageId: id };
    },
    async sendCardToChat() {
      return { messageId: 'om_chat_card_1' };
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
      return { buffer: Buffer.from('fake-image-bytes'), contentType: 'image/png' };
    },
    async uploadImage() {
      return 'img_key_mock';
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, reactions, repliedCards, patchedCards, repliedTexts };
}

function makeBinding(overrides: Partial<UserChannelBinding> = {}): UserChannelBinding {
  return {
    id: 'bind-1',
    userId: 'user-owner',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_app_1',
    encryptedAppSecret: 'enc-secret',
    status: 'connected',
    disconnectReason: null,
    defaultKbId: null,
    p2pPlainTextBubble: true,
    lastSyncAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('FeishuGatewayManager 与入库/群聊守卫链路', () => {
  it('启动建立多用户 WSClient、写心跳、event_id 严格去重并支持热解绑', async () => {
    const redis = createMemoryRedis();
    const binding = makeBinding();
    const wsCloses: string[] = [];
    const manager = new FeishuGatewayManager({
      redis,
      loadConnectedBindings: async () => [binding],
      findBindingById: async () => binding,
      decryptSecretFn: () => 'plain-secret',
      createWsClientFn: ({ appId }) => ({
        start: vi.fn(async () => {}),
        close: vi.fn(async () => {
          wsCloses.push(appId);
        }),
      }),
      createBotApiFn: () => createFakeBotApi().api,
      dispatchBundleFn: vi.fn(async () => {}),
      healthIntervalMs: 60_000,
    });

    await manager.start();
    expect(manager.getManagedCount()).toBe(1);
    expect(redis.kv.get('feishu:binding:health:bind-1')).toContain('"online":true');

    // 同一 event_id 仅允许一次投递
    const rawEvt = {
      event_id: 'evt_same_1',
      sender: { sender_id: { open_id: 'ou_owner' } },
      message: {
        message_id: 'om_same_1',
        chat_id: 'oc_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: '帮助' }),
      },
    };
    const first = await manager.handleIncomingRawEvent('bind-1', rawEvt);
    const second = await manager.handleIncomingRawEvent('bind-1', rawEvt);
    expect(first.deduplicated).toBe(false);
    expect(first.accepted).toBe(true);
    expect(second.deduplicated).toBe(true);
    expect(second.accepted).toBe(false);

    // 收到解绑消息后立即断开连接并清除心跳
    await manager.handleSyncMessage(
      JSON.stringify({ action: 'delete', bindingId: 'bind-1', userId: 'user-owner', at: Date.now() })
    );
    expect(manager.getManagedCount()).toBe(0);
    expect(wsCloses).toEqual(['cli_app_1']);
    expect(redis.kv.has('feishu:binding:health:bind-1')).toBe(false);

    await manager.stop();
  });

  it('群聊非绑定成员 @机器人 直接被 OwnerOnlyGroupGuard 拦截且零查库', async () => {
    const bot = createFakeBotApi();
    const findKbSpy = vi.fn();
    const fakeDb = {
      knowledgeBase: { findMany: findKbSpy },
    } as unknown as ChannelDbClient;

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-group',
      chatId: 'oc_group_1',
      chatType: 'group',
      senderOpenId: 'ou_stranger',
      messages: [],
      combinedText: '帮我查知识库',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_stranger_1',
    };

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle,
      api: bot.api,
      deps: { db: fakeDb },
    });

    expect(findKbSpy).not.toHaveBeenCalled();
    expect(bot.repliedTexts).toHaveLength(1);
    expect(bot.repliedTexts[0]?.text).toContain('属主');
  });

  it('多图合并入库走 DefaultKbSelfHealing 懒建飞书收件箱、视觉提纯与绿卡 PATCH', async () => {
    const redis = createMemoryRedis();
    const bot = createFakeBotApi();
    const binding = makeBinding();

    const uploadedKeys: string[] = [];
    const storage: StorageProvider = {
      upload: vi.fn(async (key: string) => {
        uploadedKeys.push(key);
        return key;
      }),
      download: vi.fn(async () => Buffer.from('md')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({ id: 'kb-inbox-1', name: '飞书收件箱' })),
      },
      userChannelBinding: {
        update: vi.fn(async () => binding),
      },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: { findMany: vi.fn(async () => []) },
      document: {
        count: vi.fn(async () => 0),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({ id: 'doc-vis-1' })),
        update: vi.fn(async () => ({})),
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
      userChannelBinding: {
        findUnique: vi.fn(async () => binding),
        update: vi.fn(async () => binding),
      },
    } as unknown as ChannelDbClient;

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-imgs',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: '',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [
        { messageId: 'om_i1', imageKey: 'img_1' },
        { messageId: 'om_i2', imageKey: 'img_2' },
      ],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_i1',
    };

    await dispatchFeishuBundle({
      binding,
      bundle,
      api: bot.api,
      deps: {
        db: fakeDb,
        redis,
        storage,
        analyzeVisionFn: vi.fn(async () => ({
          summary: '高对比度海报图',
          styleTags: ['极简'],
          ocrText: '年度复盘',
          markdown: '# 图片提纯\n高对比度海报图',
          provider: 'siliconflow' as const,
          model: 'mock-vl',
        })),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-vis-1',
          version: 1,
          chunkCount: 3,
        })),
      },
    });

    // 蓝卡发出后被绿卡原位 PATCH
    expect(bot.repliedCards).toHaveLength(1);
    expect(JSON.stringify(bot.repliedCards[0]?.card)).toContain('正在入库 · 飞书收件箱');
    expect(bot.patchedCards).toHaveLength(1);
    const patchedJson = JSON.stringify(bot.patchedCards[0]?.card);
    expect(patchedJson).toContain('已入库');
    expect(patchedJson).toContain('/knowledge?kbId=kb-inbox-1&docId=doc-vis-1');
    expect(uploadedKeys.length).toBeGreaterThanOrEqual(2);
    expect(redis.kv.get(`feishu:vision:daily:user-owner:${new Date().toISOString().slice(0, 10)}`)).toBe('2');
  });

  it('视觉日配额超出 30 张时拒绝入库并原位刷新失败红卡', async () => {
    const redis = createMemoryRedis();
    const dayKey = `feishu:vision:daily:user-owner:${new Date().toISOString().slice(0, 10)}`;
    redis.kv.set(dayKey, '30');

    const bot = createFakeBotApi();
    const binding = makeBinding({ defaultKbId: 'kb-1' });
    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-1', name: '设计库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };
    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '设计库', _count: { documents: 1 } }]),
      },
      document: { count: vi.fn(async () => 1) },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
    } as unknown as ChannelDbClient;

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-quota',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: '',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [{ messageId: 'om_i_over', imageKey: 'img_over' }],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_i_over',
    };

    await dispatchFeishuBundle({
      binding,
      bundle,
      api: bot.api,
      deps: { db: fakeDb, redis, visionDailyLimit: 30 },
    });

    expect(bot.patchedCards).toHaveLength(1);
    const cardJson = JSON.stringify(bot.patchedCards[0]?.card);
    expect(cardJson).toContain('"template":"red"');
    expect(cardJson).toContain('今日图片视觉提纯额度已达上限');
  });

  it('post 富文本链接 a.href 保留完整 URL，不与相邻中文粘连', () => {
    const normalized = normalizeFeishuReceiveEvent({
      event_id: 'ev-post-link',
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
      message: {
        message_id: 'om_post_1',
        chat_id: 'oc_p2p_1',
        chat_type: 'p2p',
        message_type: 'post',
        content: JSON.stringify({
          zh_cn: {
            content: [
              [
                {
                  tag: 'a',
                  text: '@神级提示词',
                  href: 'https://mp.weixin.qq.com/s/abc_123?scene=27#wechat_redirect',
                },
                { tag: 'text', text: '存到飞书笔记' },
              ],
            ],
          },
        }),
      },
    });
    expect(normalized?.urls).toEqual([
      'https://mp.weixin.qq.com/s/abc_123?scene=27#wechat_redirect',
    ]);
  });

  it('F3 回归：手动绑定留空 Open ID 时，私聊入站消息自动原子回填 externalUserId', async () => {
    const bot = createFakeBotApi();
    const binding = makeBinding({ externalUserId: null });
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const fakeDb = {
      userChannelBinding: { updateMany },
      knowledgeBase: { findMany: vi.fn(async () => []) },
    } as unknown as ChannelDbClient;

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-f3',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_real_owner_99',
      messages: [],
      combinedText: '帮助',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_help_1',
    };

    await dispatchFeishuBundle({
      binding,
      bundle,
      api: bot.api,
      deps: { db: fakeDb, redis: createMemoryRedis() },
    });

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: binding.id, externalUserId: null },
      data: { externalUserId: 'ou_real_owner_99' },
    });
    expect(bot.repliedCards).toHaveLength(1);
  });

  it('F5 回归：R5 多链接独立发接单蓝卡并按链接防重互不阻断，R7 合并转发命中 contentHash 防重', async () => {
    const bot = createFakeBotApi();
    const binding = makeBinding();
    const uploadedKeys: string[] = [];
    const fakeStorage = {
      upload: vi.fn(async (key: string) => {
        uploadedKeys.push(key);
        return key;
      }),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn((key: string) => `https://cdn.example.com/${key}`),
    } as unknown as StorageProvider;

    const findDocFirst = vi.fn(
      async (args: { where?: { OR?: Array<{ sourceUrl?: string; contentHash?: string }> } }) => {
        const hitDup1 = args.where?.OR?.some(
          (cond) => cond.sourceUrl === 'https://example.com/dup-1'
        );
        if (hitDup1) {
          return {
            id: 'doc-dup-1',
            name: '已有文章一',
            knowledgeBaseId: 'kb-1',
            createdAt: new Date(),
            knowledgeBase: { name: '研发库', status: 'active' },
          };
        }
        return null;
      }
    );
    const docCreate = vi.fn(async () => ({ id: 'doc-new-2', name: '网页文章', version: 1 }));
    const fakeDb = {
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '研发库', _count: { documents: 1 } }]),
      },
      document: {
        findFirst: findDocFirst,
        count: vi.fn(async () => 1),
        create: docCreate,
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
      userChannelBinding: { updateMany: vi.fn(async () => ({ count: 1 })) },
    } as unknown as ChannelDbClient;

    const multiUrlBundle: FeishuMessageBundle = {
      bundleId: 'b-multi-url',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: 'https://example.com/dup-1 https://example.com/fresh-2 存到研发库',
      urls: ['https://example.com/dup-1', 'https://example.com/fresh-2'],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_multi_1',
    };

    await dispatchFeishuBundle({
      binding,
      bundle: multiUrlBundle,
      api: bot.api,
      deps: {
        db: fakeDb,
        storage: fakeStorage,
        redis: createMemoryRedis(),
        guardedFetchFn: vi.fn(async (url: string) => ({
          status: 200,
          finalUrl: url,
          contentType: 'text/html',
          text: `<html><title>新文章二</title><body><p>这是第二篇真实技术文章的完整正文内容，专门用于验证多条网页链接同时入库时，第一条链接命中防重后不会中断后续第二条链接的正常抓取、分块切片与绿卡索引闭环流程。</p></body></html>`,
          buffer: Buffer.from(''),
          isTruncated: false,
        })),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-new-2',
          version: 1,
          chunkCount: 6,
        })),
      },
    });

    // 2 条 URL 各自拥有独立接单卡 + 各自原位 PATCH（第 1 条黄卡防重，第 2 条绿卡入库成功）
    expect(bot.repliedCards).toHaveLength(2);
    expect(bot.patchedCards).toHaveLength(2);
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('"template":"yellow"');
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('"template":"green"');
    expect(docCreate).toHaveBeenCalledTimes(1);

    // 验证 R7 合并转发同样走 contentHash 防重
    const botR7 = createFakeBotApi();
    botR7.api.getMergeForwardChildren = vi.fn(async () => [
      { id: 'sub-1', msgType: 'text', content: JSON.stringify({ text: '合并转发的核心讨论纪要' }) },
    ]);
    const r7Tx = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-1', name: '研发库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };
    const r7Db = {
      $transaction: vi.fn(async (fn: (tx: typeof r7Tx) => Promise<unknown>) => fn(r7Tx)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '研发库', _count: { documents: 1 } }]),
      },
      document: {
        findFirst: vi.fn(
          async (args: { where?: { OR?: Array<{ contentHash?: string }> } }) =>
            args.where?.OR?.some((cond) => Boolean(cond.contentHash))
              ? {
                  id: 'doc-r7-dup',
                  name: '飞书讨论归档.md',
                  knowledgeBaseId: 'kb-1',
                  createdAt: new Date(),
                  knowledgeBase: { name: '研发库', status: 'active' },
                }
              : null
        ),
        count: vi.fn(async () => 1),
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
    } as unknown as ChannelDbClient;

    await dispatchFeishuBundle({
      binding,
      bundle: {
        bundleId: 'b-r7-dup',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: true,
        mergeForwardMessageIds: ['om_mf_1'],
        hasAudio: false,
        primaryMessageId: 'om_r7_1',
      },
      api: botR7.api,
      deps: { db: r7Db, storage: fakeStorage, redis: createMemoryRedis() },
    });

    expect(botR7.patchedCards).toHaveLength(1);
    expect(JSON.stringify(botR7.patchedCards[0]?.card)).toContain('"template":"yellow"');
  });

  it('R5 网页入库绿卡摘要自动剥离首行 ![Image](...) 等 Markdown 图片语法，仅展示干净正文', async () => {
    const bot = createFakeBotApi();
    const binding = makeBinding();
    const fakeStorage = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn((key: string) => key),
    } as unknown as StorageProvider;
    const fakeDb = {
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '飞书笔记', _count: { documents: 1 } }]),
      },
      document: {
        findFirst: vi.fn(async () => null),
        count: vi.fn(async () => 1),
        create: vi.fn(async () => ({ id: 'doc-wx-1', name: '提示词.md', version: 1 })),
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
    } as unknown as ChannelDbClient;

    await dispatchFeishuBundle({
      binding,
      bundle: {
        bundleId: 'b-wx-clean-summary',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: 'https://mp.weixin.qq.com/s/sample123 存到飞书笔记',
        urls: ['https://mp.weixin.qq.com/s/sample123'],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_wx_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        storage: fakeStorage,
        redis: createMemoryRedis(),
        guardedFetchFn: vi.fn(async (url: string) => ({
          status: 200,
          finalUrl: url,
          contentType: 'text/html',
          text: `<html><body><h1 id="activity-name">神级提示词</h1><div id="js_content"><p><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/longkey/0?wx_fmt=jpeg" alt="Image" /></p><p>最近土豆姐发的几条提示词在社区里很火，这里系统整理了完整的实战方法、目标设定准则与自动化验证闭环技巧供你直接复用。</p></div></body></html>`,
          buffer: Buffer.from(''),
          isTruncated: false,
        })),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-wx-1',
          version: 1,
          chunkCount: 8,
        })),
      },
    });

    expect(bot.patchedCards).toHaveLength(1);
    const cardJson = JSON.stringify(bot.patchedCards[0]?.card);
    expect(cardJson).toContain('"template":"green"');
    expect(cardJson).toContain('最近土豆姐发的几条提示词在社区里很火');
    expect(cardJson).not.toContain('![Image]');
    expect(cardJson).not.toContain('mmbiz.qpic.cn');
  });

  it('normalizeFeishuReceiveEvent 剥离私聊字面 @机器人 前缀且不误伤 @土豆姐 等文章标题', () => {
    const botPrefixed = normalizeFeishuReceiveEvent({
      event_id: 'evt_mention_p2p',
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
      message: {
        message_id: 'om_mention_1',
        chat_id: 'oc_p2p_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({
          text: '@AI 工作助手（位笑雨） 在飞书笔记知识库中查找一下土豆姐日常编程技巧',
        }),
      },
    });
    expect(botPrefixed?.text).toBe('在飞书笔记知识库中查找一下土豆姐日常编程技巧');

    const articleTitleNoSpace = normalizeFeishuReceiveEvent({
      event_id: 'evt_article_at',
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
      message: {
        message_id: 'om_article_1',
        chat_id: 'oc_p2p_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({
          text: '@土豆姐Lauren的那些神级提示词',
        }),
      },
    });
    expect(articleTitleNoSpace?.text).toBe('@土豆姐Lauren的那些神级提示词');

    const articleTitleWithUrl = normalizeFeishuReceiveEvent({
      event_id: 'evt_article_at_url',
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
      message: {
        message_id: 'om_article_2',
        chat_id: 'oc_p2p_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({
          text: '@土豆姐Lauren的那些神级提示词 https://mp.weixin.qq.com/s/demo',
        }),
      },
    });
    expect(articleTitleWithUrl?.text).toBe(
      '@土豆姐Lauren的那些神级提示词 https://mp.weixin.qq.com/s/demo'
    );
  });

  it('首次添加机器人进入私聊或新绑定完成时幂等发送 4 行帮助速查卡，二次进入不重复发送', async () => {
    const redis = createMemoryRedis();
    const binding = makeBinding();
    const sentToChats: Array<{ chatId: string; card: unknown }> = [];
    const sentToOpenIds: Array<{ openId: string; card: unknown }> = [];
    const baseBot = createFakeBotApi().api;

    const botApi: FeishuBotApi = {
      ...baseBot,
      async sendCardToChat(chatId, card) {
        sentToChats.push({ chatId, card });
        return { messageId: `om_welcome_chat_${sentToChats.length}` };
      },
      async sendCardToOpenId(openId, card) {
        sentToOpenIds.push({ openId, card });
        return { messageId: `om_welcome_open_${sentToOpenIds.length}` };
      },
    };

    const manager = new FeishuGatewayManager({
      redis,
      loadConnectedBindings: async () => [binding],
      findBindingById: async () => binding,
      decryptSecretFn: () => 'plain-secret',
      createWsClientFn: () => ({
        start: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      }),
      createBotApiFn: () => botApi,
      dispatchBundleFn: vi.fn(async () => {}),
      healthIntervalMs: 60_000,
    });

    await manager.start();

    // 1. 已有历史消息（非首次进入）跳过
    const revisit = await manager.handleBotP2pEnteredEvent('bind-1', {
      chat_id: 'oc_p2p_1',
      operator_id: { open_id: 'ou_owner' },
      last_message_id: 'om_prev_1',
    });
    expect(revisit.sent).toBe(false);
    expect(revisit.skippedReason).toBe('not_first_visit');

    // 2. 非属主进入跳过
    const stranger = await manager.handleBotP2pEnteredEvent('bind-1', {
      chat_id: 'oc_p2p_stranger',
      operator_id: { open_id: 'ou_other' },
    });
    expect(stranger.sent).toBe(false);
    expect(stranger.skippedReason).toBe('non_owner');

    // 3. 属主首次进入单聊（无 last_message_id）发送帮助卡并加锁
    const firstEnter = await manager.handleBotP2pEnteredEvent('bind-1', {
      chat_id: 'oc_p2p_1',
      operator_id: { open_id: 'ou_owner' },
    });
    expect(firstEnter.sent).toBe(true);
    expect(sentToChats).toHaveLength(1);
    expect(JSON.stringify(sentToChats[0]?.card)).toContain('4 步速查');

    // 4. 重复进入事件或随后新绑定同步事件均命中同一幂等键，不再重复发卡
    const dupEnter = await manager.handleBotP2pEnteredEvent('bind-1', {
      chat_id: 'oc_p2p_1',
      operator_id: { open_id: 'ou_owner' },
    });
    expect(dupEnter.sent).toBe(false);
    expect(dupEnter.skippedReason).toBe('already_sent');

    await manager.handleSyncMessage(
      JSON.stringify({
        action: 'upsert',
        bindingId: 'bind-1',
        userId: 'user-owner',
        at: Date.now(),
        isNewBinding: true,
      })
    );
    expect(sentToOpenIds).toHaveLength(0);

    // 5. 若是全新绑定首次同步（尚未进入单聊），主动通过 openId 下发一次欢迎卡
    await redis.del('feishu:welcome:bind-1:ou_owner');
    await manager.handleSyncMessage(
      JSON.stringify({
        action: 'upsert',
        bindingId: 'bind-1',
        userId: 'user-owner',
        at: Date.now(),
        isNewBinding: true,
      })
    );
    expect(sentToOpenIds).toHaveLength(1);
    expect(sentToOpenIds[0]?.openId).toBe('ou_owner');

    await manager.stop();
  });

  it('工单 11: 同一次飞书保存重复触发幂等只产生一份结果，且写入 DocumentVersion 与投递意图', async () => {
    const bot = createFakeBotApi();
    const binding = makeBinding({ defaultKbId: 'kb-1' });
    const docs = new Map<string, Record<string, unknown>>();
    const versions = new Map<string, Record<string, unknown>>();
    const intents = new Map<string, Record<string, unknown>>();
    const processRagFn = vi.fn(async (job: { documentId: string; version: number }) => {
      const doc = docs.get(job.documentId);
      if (doc) {
        doc.status = 'ready';
        doc.servingVersion = job.version;
        doc.servingChunkCount = 4;
      }
      const intentKey = `${job.documentId}:${job.version}`;
      const intent = intents.get(intentKey);
      if (intent) intent.deliveryStage = 'ready';
      return {
        success: true,
        documentId: job.documentId,
        version: job.version,
        chunkCount: 4,
      };
    });

    const storage: StorageProvider = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(async () => Buffer.from('content')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-1', name: '技术库', status: 'active' })),
      },
      document: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          const id = `doc-feishu-${docs.size + 1}`;
          const row = { id, version: 1, servingVersion: null, deletedAt: null, ...args.data };
          docs.set(id, row);
          return row;
        }),
        update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = docs.get(args.where.id) ?? {};
          Object.assign(row, args.data);
          docs.set(args.where.id, row);
          return row;
        }),
      },
      documentVersion: {
        upsert: vi.fn(async (args: { create: Record<string, unknown> }) => {
          const key = `${args.create.documentId}:${args.create.version}`;
          versions.set(key, args.create);
          return args.create;
        }),
      },
      documentDispatchIntent: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          const key = `${args.data.documentId}:${args.data.documentVersion}`;
          intents.set(key, args.data);
          return args.data;
        }),
      },
      userChannelBinding: {
        update: vi.fn(async () => binding),
      },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '技术库', _count: { documents: docs.size } }]),
        findFirst: vi.fn(async () => ({ id: 'kb-1', name: '技术库', status: 'active' })),
      },
      document: {
        count: vi.fn(async () => docs.size),
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async (args: { where: { id: string } }) => docs.get(args.where.id) ?? null),
        create: txClient.document.create,
        update: txClient.document.update,
      },
      documentVersion: txClient.documentVersion,
      documentDispatchIntent: {
        ...txClient.documentDispatchIntent,
        findUnique: vi.fn(
          async (args: {
            where: {
              userId_knowledgeBaseId_channel_requestId?: {
                userId: string;
                knowledgeBaseId: string;
                channel: string;
                requestId: string;
              };
            };
          }) => {
            const req = args.where.userId_knowledgeBaseId_channel_requestId;
            if (!req) return null;
            for (const intent of intents.values()) {
              if (
                intent.userId === req.userId &&
                intent.knowledgeBaseId === req.knowledgeBaseId &&
                intent.channel === req.channel &&
                intent.requestId === req.requestId
              ) {
                return {
                  ...intent,
                  document: docs.get(String(intent.documentId)) ?? null,
                };
              }
            }
            return null;
          }
        ),
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
      userChannelBinding: {
        findUnique: vi.fn(async () => binding),
        update: vi.fn(async () => binding),
      },
    } as unknown as ChannelDbClient;

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-idem',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: '存：这是用于幂等测试的飞书笔记正文。',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_idem_001',
    };

    await dispatchFeishuBundle({
      binding,
      bundle,
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: processRagFn },
    });
    await dispatchFeishuBundle({
      binding,
      bundle,
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: processRagFn },
    });

    expect(docs.size).toBe(1);
    expect(versions.size).toBe(1);
    expect(intents.size).toBe(1);
    expect(processRagFn).toHaveBeenCalledTimes(1);
    const lastCardJson = JSON.stringify(bot.patchedCards.at(-1)?.card);
    expect(lastCardJson).toContain('**版本**：v1');
  });

  it('工单 11: 目标知识库已归档或已删除时拒绝入库，绝不误报成功', async () => {
    const bot = createFakeBotApi();
    const binding = makeBinding({ defaultKbId: 'kb-archived' });
    const createDocSpy = vi.fn();
    const storage: StorageProvider = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(async () => Buffer.from('content')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
        fn({
          knowledgeBase: {
            findFirst: vi.fn(async () => ({ id: 'kb-archived', name: '旧库', status: 'archived' })),
          },
          userChannelBinding: {
            update: vi.fn(async () => binding),
          },
        })
      ),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-archived', name: '旧库', _count: { documents: 0 } }]),
        findFirst: vi.fn(async () => null),
      },
      document: {
        count: vi.fn(async () => 0),
        findFirst: vi.fn(async () => null),
        create: createDocSpy,
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
    } as unknown as ChannelDbClient;

    await dispatchFeishuBundle({
      binding,
      bundle: {
        bundleId: 'b-archived',
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '存：内容不应该入库。',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_archived_001',
      },
      api: bot.api,
      deps: { db: fakeDb, storage },
    });

    expect(createDocSpy).not.toHaveBeenCalled();
    const patchedJson = JSON.stringify(bot.patchedCards.at(-1)?.card);
    expect(patchedJson).toContain('"template":"red"');
    expect(patchedJson).not.toContain('已入库');
  });

  describe('工单 02：飞书入库源文件保留与幂等重传一致性', () => {
    function createMapStorage() {
      const objects = new Map<string, Buffer>();
      const deleted: string[] = [];
      const storage: StorageProvider = {
        upload: vi.fn(async (key: string, body: Buffer) => {
          objects.set(key, Buffer.from(body));
          return key;
        }),
        download: vi.fn(async (key: string) => {
          const found = objects.get(key);
          if (!found) throw new Error(`源文件不存在: ${key}`);
          return found;
        }),
        delete: vi.fn(async (key: string) => {
          deleted.push(key);
          objects.delete(key);
        }),
        getUrl: vi.fn(async (key: string) => key),
      };
      return { objects, deleted, storage };
    }

    function createIngestDb(options?: { failCreateTx?: boolean }) {
      const binding = makeBinding({ defaultKbId: 'kb-1' });
      const docs = new Map<string, Record<string, unknown>>();
      const versions = new Map<string, Record<string, unknown>>();
      const intents = new Map<string, Record<string, unknown>>();
      const reclaimRows: Array<Record<string, unknown>> = [];
      let docSeq = 0;

      const runWrite = (tx: Record<string, unknown>) => tx;

      const makeTxClient = () => ({
        knowledgeBase: {
          findFirst: vi.fn(async () => ({ id: 'kb-1', name: '技术库', status: 'active' })),
        },
        userChannelBinding: {
          update: vi.fn(async () => binding),
        },
        document: {
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            docSeq += 1;
            const id = `doc-file-${docSeq}`;
            const row = { id, version: 1, servingVersion: null, deletedAt: null, ...args.data };
            docs.set(id, row);
            return row;
          }),
          update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
            const row = docs.get(args.where.id) ?? {};
            Object.assign(row, args.data);
            docs.set(args.where.id, row);
            return row;
          }),
        },
        documentVersion: {
          upsert: vi.fn(async (args: { create: Record<string, unknown> }) => {
            versions.set(`${args.create.documentId}:${args.create.version}`, args.create);
            return args.create;
          }),
        },
        documentDispatchIntent: {
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            const row: Record<string, unknown> = {
              deliveryStage: 'received',
              attemptCount: 0,
              maxAttempts: 3,
              ...args.data,
            };
            intents.set(`${args.data.documentId}:${args.data.documentVersion}`, row);
            return row;
          }),
        },
      });

      const sharedTx = makeTxClient();
      const fakeDb = {
        $transaction: vi.fn(async (fn: (tx: Record<string, unknown>) => Promise<unknown>) => {
          if (options?.failCreateTx) {
            throw Object.assign(new Error('唯一约束冲突 P2002'), { code: 'P2002' });
          }
          return fn(sharedTx as unknown as Record<string, unknown>);
        }),
        knowledgeBase: {
          findFirst: vi.fn(async () => ({ id: 'kb-1', name: '技术库', status: 'active' })),
          findMany: vi.fn(async () => [{ id: 'kb-1', name: '技术库', _count: { documents: 0 } }]),
        },
        document: {
          count: vi.fn(async () => 0),
          findFirst: vi.fn(async () => null),
          findUnique: vi.fn(async (args: { where: { id: string } }) => docs.get(args.where.id) ?? null),
          create: sharedTx.document.create,
          update: sharedTx.document.update,
        },
        documentVersion: {
          upsert: sharedTx.documentVersion.upsert,
          findUnique: vi.fn(
            async (args: { where: { documentId_version: { documentId: string; version: number } } }) => {
              const key = `${args.where.documentId_version.documentId}:${args.where.documentId_version.version}`;
              return versions.get(key) ?? null;
            }
          ),
          updateMany: vi.fn(
            async (args: {
              where: { documentId: string; version: number };
              data: Record<string, unknown>;
            }) => {
              const row = versions.get(`${args.where.documentId}:${args.where.version}`);
              if (row) Object.assign(row, args.data);
              return { count: row ? 1 : 0 };
            }
          ),
        },
        documentDispatchIntent: {
          create: sharedTx.documentDispatchIntent.create,
          findUnique: vi.fn(
            async (args: {
              where: {
                userId_knowledgeBaseId_channel_requestId?: {
                  userId: string;
                  knowledgeBaseId: string;
                  channel: string;
                  requestId: string;
                };
              };
            }) => {
              const req = args.where.userId_knowledgeBaseId_channel_requestId;
              if (!req) return null;
              for (const intent of intents.values()) {
                if (
                  intent.userId === req.userId &&
                  intent.knowledgeBaseId === req.knowledgeBaseId &&
                  intent.channel === req.channel &&
                  intent.requestId === req.requestId
                ) {
                  return { ...intent, document: docs.get(String(intent.documentId)) ?? null };
                }
              }
              return null;
            }
          ),
        },
        storageReclaimTask: {
          findFirst: vi.fn(
            async (args: { where: { storageKey: string } }) =>
              reclaimRows.find(
                (row) => row.storageKey === args.where.storageKey && row.status === 'pending'
              ) ?? null
          ),
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            const row = { id: `reclaim-${reclaimRows.length + 1}`, ...args.data };
            reclaimRows.push(row);
            return row;
          }),
        },
        channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
        userChannelBinding: {
          findUnique: vi.fn(async () => binding),
          update: vi.fn(async () => binding),
        },
      } as unknown as ChannelDbClient;

      return { binding, docs, versions, intents, reclaimRows, fakeDb };
    }

    function makeFileBundle(primaryMessageId: string, fileName: string): FeishuMessageBundle {
      return {
        bundleId: `b-${primaryMessageId}`,
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '',
        urls: [],
        hasFile: true,
        fileMessages: [
          {
            eventId: `e-${primaryMessageId}`,
            messageId: primaryMessageId,
            chatId: 'oc_p2p_1',
            chatType: 'p2p',
            senderOpenId: 'ou_owner',
            msgType: 'file',
            text: '',
            urls: [],
            fileKey: `fk-${primaryMessageId}`,
            fileName,
            imageKeys: [],
            createdAtMs: Date.now(),
          },
        ],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId,
      };
    }

    function makeFileRoute(): FeishuRouteDecision {
      return {
        rule: 'R1',
        urls: [],
        strippedText: '',
        matchedKb: { kbId: 'kb-1', kbName: '技术库' },
      } as unknown as FeishuRouteDecision;
    }

    it('文件入库索引暂时失败时保留已受理源文件，不调用 storage.delete(源文件键)', async () => {
      const { binding, docs, fakeDb } = createIngestDb();
      const { objects, deleted, storage } = createMapStorage();
      const bot = createFakeBotApi();
      const sourceBytes = Buffer.from('文件原始正文内容，供后续重试下载');

      const processRagFn = vi.fn(async () => ({
        success: false,
        documentId: 'doc-file-1',
        version: 1,
        chunkCount: 0,
        errorMessage: '向量化服务暂时 503',
      }));

      await executeFeishuIngestBundle({
        binding,
        bundle: makeFileBundle('om_file_fail_1', 'notes.txt'),
        route: makeFileRoute(),
        api: {
          ...bot.api,
          downloadMessageResource: vi.fn(async () => ({
            buffer: sourceBytes,
            contentType: 'text/plain',
          })),
        },
        deps: {
          db: fakeDb,
          storage,
          processRagIndexFn: processRagFn as never,
        },
      });

      const doc = [...docs.values()][0]!;
      const storageKey = String(doc.storageKey);
      expect(storageKey).not.toBe('pending');
      expect(deleted).not.toContain(storageKey);
      expect(objects.get(storageKey)?.equals(sourceBytes)).toBe(true);
      expect(JSON.stringify(bot.patchedCards.at(-1)?.card)).toContain('向量化服务暂时 503');
    });

    it('首次入库成功后 Document 与 DocumentVersion 的 storageKey 一致且带尝试目录', async () => {
      const { binding, docs, versions, fakeDb } = createIngestDb();
      const { objects, storage } = createMapStorage();
      const bot = createFakeBotApi();
      const sourceBytes = Buffer.from('成功入库的正文内容');

      const processRagFn = vi.fn(async (job: { documentId: string; version: number; storageKey: string }) => ({
        success: true,
        documentId: job.documentId,
        version: job.version,
        chunkCount: 2,
      }));

      await executeFeishuIngestBundle({
        binding,
        bundle: makeFileBundle('om_file_ok_1', 'notes.txt'),
        route: makeFileRoute(),
        api: {
          ...bot.api,
          downloadMessageResource: vi.fn(async () => ({
            buffer: sourceBytes,
            contentType: 'text/plain',
          })),
        },
        deps: {
          db: fakeDb,
          storage,
          processRagIndexFn: processRagFn as never,
        },
      });

      const doc = [...docs.values()][0]!;
      const version = [...versions.values()][0]!;
      expect(String(doc.storageKey)).toMatch(/^docs\/user-owner\/[^/]+\/v1\/[a-zA-Z0-9]+\/notes\.txt$/);
      expect(version.storageKey).toBe(doc.storageKey);
      expect(objects.get(String(doc.storageKey))?.equals(sourceBytes)).toBe(true);
    });

    it('幂等重入复用未发布意图（reuseDocId）时重传至该版本已登记键，不另起随机目录', async () => {
      const { binding, docs, versions, intents, fakeDb } = createIngestDb();
      const { objects, storage } = createMapStorage();
      const bot = createFakeBotApi();

      // 预置一条首次尝试留下的未发布 v1 意图（上一次上传中断或索引失败退避中），源键已登记
      const firstKey = 'docs/user-owner/doc-file-99/v1/AbCd1234/notes.txt';
      docs.set('doc-file-99', {
        id: 'doc-file-99',
        name: 'notes.txt',
        storageKey: firstKey,
        version: 1,
        servingVersion: null,
        chunkCount: 0,
        servingChunkCount: 0,
        deletedAt: null,
        knowledgeBaseId: 'kb-1',
      });
      versions.set('doc-file-99:1', {
        documentId: 'doc-file-99',
        version: 1,
        storageKey: firstKey,
      });
      intents.set('doc-file-99:1', {
        userId: binding.userId,
        knowledgeBaseId: 'kb-1',
        channel: 'feishu',
        requestId: 'feishu:om_file_reuse_1',
        documentId: 'doc-file-99',
        documentVersion: 1,
        deliveryStage: 'queued',
        leaseExpiresAt: null,
      });

      const jobs: Array<{ storageKey: string; version: number }> = [];
      const processRagFn = vi.fn(async (job: { documentId: string; version: number; storageKey: string }) => {
        jobs.push({ storageKey: job.storageKey, version: job.version });
        // 第二次运行模拟索引暂时失败：已重传源文件也必须保留
        return {
          success: jobs.length > 1,
          documentId: job.documentId,
          version: job.version,
          chunkCount: jobs.length > 1 ? 3 : 0,
          ...(jobs.length > 1 ? {} : { errorMessage: '暂时失败' }),
        };
      });

      const bundle = makeFileBundle('om_file_reuse_1', 'notes.txt');
      const api = {
        ...bot.api,
        downloadMessageResource: vi.fn(async () => ({
          buffer: Buffer.from('重入上传内容'),
          contentType: 'text/plain',
        })),
      };

      await executeFeishuIngestBundle({
        binding,
        bundle,
        route: makeFileRoute(),
        api,
        deps: { db: fakeDb, storage, processRagIndexFn: processRagFn as never },
      });
      await executeFeishuIngestBundle({
        binding,
        bundle,
        route: makeFileRoute(),
        api,
        deps: { db: fakeDb, storage, processRagIndexFn: processRagFn as never },
      });

      // 复用已有 doc，不新建第二份文档；两次运行都传回同一个已登记 storageKey
      expect(docs.size).toBe(1);
      expect(jobs).toHaveLength(2);
      expect(jobs[0]!.storageKey).toBe(firstKey);
      expect(jobs[1]!.storageKey).toBe(firstKey);
      expect(String(versions.get('doc-file-99:1')!.storageKey)).toBe(firstKey);
      expect(objects.get(firstKey)?.toString('utf-8')).toBe('重入上传内容');
    });

    it('Markdown 写库失败时清理本次上传对象并兜底登记删除失败的键；索引失败则保留已受理源文件', async () => {
      const bot = createFakeBotApi();
      const bundle = { chatId: 'oc_1', primaryMessageId: 'om_md_1' };
      const kbRes = { kbId: 'kb-1', kbName: '技术库', fallbackNotice: null };
      const baseParams = {
        api: bot.api,
        binding: makeBinding({ defaultKbId: 'kb-1' }),
        bundle,
        pendingMessageId: 'om_md_1',
        kbRes,
        title: '笔记.md',
        markdown: '# 笔记正文',
        sourceType: 'file' as const,
        contentHash: 'hash-md',
        summaryHint: '摘要',
        publicBaseUrl: null,
      };

      // 1. 写库事务失败 + 删除接口抛错 -> 上传键进入 late_worker_orphan 回收表，异常被正常抛出而非未捕获拒绝
      const failDb = createIngestDb({ failCreateTx: true });
      const failStorage = createMapStorage();
      failStorage.storage.delete = vi.fn(async () => {
        throw new Error('对象存储暂时不可用');
      });
      await expect(
        indexMarkdownToKnowledgeBase({
          ...baseParams,
          db: failDb.fakeDb,
          storage: failStorage.storage,
          processRagFn: vi.fn() as never,
        })
      ).rejects.toThrow('P2002');
      expect(failStorage.storage.upload).toHaveBeenCalledTimes(1);
      const attemptedKey = (failStorage.storage.upload as ReturnType<typeof vi.fn>).mock
        .calls[0]![0] as string;
      expect(failDb.reclaimRows).toHaveLength(1);
      expect(failDb.reclaimRows[0]).toMatchObject({
        storageKey: attemptedKey,
        reason: 'late_worker_orphan',
      });

      // 2. 写库事务失败且删除正常 -> 刚上传对象立即被清理、零回收残留
      const okCleanupDb = createIngestDb({ failCreateTx: true });
      const okCleanupStorage = createMapStorage();
      await expect(
        indexMarkdownToKnowledgeBase({
          ...baseParams,
          db: okCleanupDb.fakeDb,
          storage: okCleanupStorage.storage,
          processRagFn: vi.fn() as never,
        })
      ).rejects.toThrow('P2002');
      expect(okCleanupStorage.objects.size).toBe(0);
      expect(okCleanupDb.reclaimRows).toHaveLength(0);

      // 3. 已受理后索引失败 -> 不删除已受理源文件
      const indexFailDb = createIngestDb();
      const indexFailStorage = createMapStorage();
      const failProcessFn = vi.fn(async () => ({
        success: false,
        documentId: 'doc-file-1',
        version: 1,
        chunkCount: 0,
        errorMessage: '向量化暂时超时',
      }));
      await indexMarkdownToKnowledgeBase({
        ...baseParams,
        db: indexFailDb.fakeDb,
        storage: indexFailStorage.storage,
        processRagFn: failProcessFn as never,
      });
      const acceptedKey = String([...indexFailDb.docs.values()][0]!.storageKey);
      expect(acceptedKey).not.toBe('pending');
      expect(indexFailStorage.deleted).not.toContain(acceptedKey);
      expect(indexFailStorage.objects.get(acceptedKey)?.toString('utf-8')).toBe('# 笔记正文');
    });
  });
});
