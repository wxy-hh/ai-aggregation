import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, UserChannelBinding } from '@repo/db';
import type { StorageProvider } from '@repo/storage';
import { dispatchFeishuBundle } from '../dispatcher';
import { classifyUrlFetchFailure } from '../ingest-service';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function createMemoryRedis() {
  const kv = new Map<string, string>();
  return {
    kv,
    async get(key: string) {
      return kv.get(key) ?? null;
    },
    async set(key: string, value: string) {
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
  };
}

function createFakeBot(fileBuffer: Buffer = Buffer.from('hello content')) {
  const repliedCards: Array<{ messageId: string; card: unknown }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const repliedTexts: Array<{ messageId: string; text: string }> = [];

  const api: FeishuBotApi = {
    async addReaction() {},
    async replyCard(messageId, card) {
      const id = `om_reply_card_${repliedCards.length + 1}`;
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
      return { buffer: fileBuffer, contentType: 'application/octet-stream' };
    },
    async uploadImage() {
      return 'img_mock';
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, repliedCards, patchedCards, repliedTexts };
}

function makeBinding(): UserChannelBinding {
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
    defaultKbId: 'kb-default',
    p2pPlainTextBubble: true,
    lastSyncAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeStorage(): StorageProvider {
  return {
    upload: vi.fn(async (key: string) => key),
    download: vi.fn(async () => Buffer.from('content')),
    delete: vi.fn(async () => {}),
    getUrl: vi.fn(async (key: string) => key),
  };
}

describe('工单 03：入库失败根因分级、5 分钟补救槽、防重覆盖与撤回改库', () => {
  it('准确区分飞书云文档无权限与网页反爬失败根因，反爬写入 5 分钟补救槽且支持 R10 粘贴归档', async () => {
    const feishuFail = classifyUrlFetchFailure('https://example.feishu.cn/docx/abc123', new Error('HTTP 403'));
    expect(feishuFail.category).toBe('feishu_doc_no_permission');

    const redis = createMemoryRedis();
    const bot = createFakeBot();
    const createdDocs: Array<Record<string, unknown>> = [];

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-report', name: '行业报告库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [
          { id: 'kb-report', name: '行业报告库', _count: { documents: 2 } },
          { id: 'kb-default', name: '默认库', _count: { documents: 1 } },
        ]),
      },
      document: {
        count: vi.fn(async () => 2),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          createdDocs.push(args.data);
          return { id: `doc-${createdDocs.length}` };
        }),
        update: vi.fn(async () => ({})),
      },
      channelSessionAnchor: { upsert: vi.fn(async () => ({})) },
      userChannelBinding: {
        findUnique: vi.fn(async () => makeBinding()),
        update: vi.fn(async () => makeBinding()),
      },
    } as unknown as ChannelDbClient;

    // 1. 发微信文章遇到反爬 HTTP 403 -> 红卡 + 写补救槽
    const urlBundle: FeishuMessageBundle = {
      bundleId: 'b-url-fail',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messages: [],
      combinedText: 'https://mp.weixin.qq.com/s/blocked 存到行业报告库',
      urls: ['https://mp.weixin.qq.com/s/blocked'],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_url_1',
    };

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: urlBundle,
      api: bot.api,
      deps: {
        db: fakeDb,
        redis,
        storage: makeStorage(),
        guardedFetchFn: vi.fn(async () => ({
          status: 403,
          headers: new Headers(),
          text: 'Forbidden',
          finalUrl: 'https://mp.weixin.qq.com/s/blocked',
        })) as never,
      },
    });

    expect(bot.patchedCards).toHaveLength(1);
    const redCardJson = JSON.stringify(bot.patchedCards[0]?.card);
    expect(redCardJson).toContain('"template":"red"');
    expect(redCardJson).toContain('5 分钟');
    expect(redis.kv.has('feishu:rescue:user-owner:oc_1')).toBe(true);

    // 2. 不足 150 字或含提问词不误触发补救槽，仍然保持补救槽存在
    const compositeCalled = vi.fn(async () => {});
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-short-q',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '为什么打不开？',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_q_1',
      },
      api: bot.api,
      deps: { db: fakeDb, redis, onCompositeChatRequest: compositeCalled },
    });
    expect(compositeCalled).toHaveBeenCalledTimes(1);
    expect(redis.kv.has('feishu:rescue:user-owner:oc_1')).toBe(true);

    // 3. 直接粘贴 >= 150 字正文命中 R10，继承原 URL 与原目标库《行业报告库》
    const longArticle = '这是一段人工从网页复制过来的深度行业研究报告正文。'.repeat(12);
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-rescue-ok',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: longArticle,
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_rescue_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis,
        storage: makeStorage(),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-1',
          version: 1,
          chunkCount: 6,
        })),
      },
    });

    expect(redis.kv.has('feishu:rescue:user-owner:oc_1')).toBe(false);
    expect(createdDocs[0]?.sourceUrl).toBe('https://mp.weixin.qq.com/s/blocked');
    expect(createdDocs[0]?.knowledgeBaseId).toBe('kb-report');
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('行业报告库');
  });

  it('覆盖不支持格式/空文件红卡，以及防重跳过与引用「覆盖更新」重索引', async () => {
    const bot = createFakeBot(Buffer.from('same-binary-pdf'));
    const storedAnchorMeta: { value: Record<string, unknown> } = { value: {} };

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-default', name: '默认库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };

    const existingDoc = {
      id: 'doc-dup-1',
      name: 'old.pdf',
      knowledgeBaseId: 'kb-default',
      knowledgeBaseName: '默认库',
      sourceUrl: null,
      contentHash: 'abc',
      version: 1,
      storageKey: 'docs/user-owner/doc-dup-1/v1/old.pdf',
      sourceType: 'file',
      createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      knowledgeBase: { id: 'kb-default', name: '默认库', status: 'active' },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-default', name: '默认库', _count: { documents: 1 } }]),
      },
      document: {
        count: vi.fn(async () => 1),
        findFirst: vi.fn(async () => existingDoc),
        update: vi.fn(async () => ({})),
      },
      channelSessionAnchor: {
        upsert: vi.fn(async (args: { create: { payloadMeta: Record<string, unknown> } }) => {
          storedAnchorMeta.value = args.create.payloadMeta;
          return {};
        }),
        findFirst: vi.fn(async () => ({
          id: 'anchor-dup',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_reply_card_1',
          externalChatId: 'oc_1',
          anchorType: 'ingest_dedup',
          kbId: 'kb-default',
          docId: 'doc-dup-1',
          payloadMeta: storedAnchorMeta.value,
        })),
        update: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    // 1. 不支持的 .exe 格式 -> red card
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-exe',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '',
        urls: [],
        hasFile: true,
        fileMessages: [
          {
            eventId: 'e1',
            messageId: 'om_exe',
            chatId: 'oc_1',
            chatType: 'p2p',
            senderOpenId: 'ou_owner',
            msgType: 'file',
            text: '',
            urls: [],
            fileKey: 'fk_exe',
            fileName: 'setup.exe',
            imageKeys: [],
            createdAtMs: Date.now(),
          },
        ],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_exe',
      },
      api: bot.api,
      deps: { db: fakeDb, storage: makeStorage() },
    });
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('不支持的文件类型');

    // 2. 发合法 PDF 但命中同指纹防重 -> 黄色防重卡
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-dup',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        messages: [],
        combinedText: '',
        urls: [],
        hasFile: true,
        fileMessages: [
          {
            eventId: 'e2',
            messageId: 'om_pdf',
            chatId: 'oc_1',
            chatType: 'p2p',
            senderOpenId: 'ou_owner',
            msgType: 'file',
            text: '',
            urls: [],
            fileKey: 'fk_pdf',
            fileName: 'new.pdf',
            imageKeys: [],
            createdAtMs: Date.now(),
          },
        ],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_pdf',
      },
      api: bot.api,
      deps: { db: fakeDb, storage: makeStorage() },
    });
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('检测到重复资料');

    // 3. 引用防重卡回复「覆盖更新」-> version 升至 2 重跑切片索引并 PATCH 绿卡
    const processSpy = vi.fn(async () => ({
      success: true,
      documentId: 'doc-dup-1',
      version: 2,
      chunkCount: 9,
    }));

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-overwrite',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_reply_card_1',
        messages: [],
        combinedText: '覆盖更新',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_ow_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        storage: makeStorage(),
        processRagIndexFn: processSpy,
      },
    });

    expect(processSpy).toHaveBeenCalledWith(
      expect.objectContaining({ version: 2, documentId: 'doc-dup-1' }),
      expect.anything()
    );
    expect(JSON.stringify(bot.patchedCards[2]?.card)).toContain('已覆盖更新至 v2');
  });

  it('引用入库绿卡回复「移到 X 库」与「撤回」原位更新原卡，目标库满 50 篇拒绝迁移', async () => {
    const bot = createFakeBot();
    let docKbId = 'kb-default';
    let docDeletedAt: Date | null = null;
    let targetDocCount = 50;

    const txClient = {
      document: {
        findFirst: vi.fn(async () =>
          docDeletedAt
            ? null
            : { id: 'doc-1', name: '竞品分析.md', knowledgeBaseId: docKbId }
        ),
        count: vi.fn(async () => targetDocCount),
        update: vi.fn(async (args: { data: { knowledgeBaseId: string } }) => {
          docKbId = args.data.knowledgeBaseId;
          return {};
        }),
      },
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-comp', name: '竞品库' })),
      },
      $executeRaw: vi.fn(async () => 4),
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [
          { id: 'kb-default', name: '默认库', _count: { documents: 1 } },
          { id: 'kb-comp', name: '竞品库', _count: { documents: targetDocCount } },
        ]),
      },
      document: {
        findFirst: vi.fn(async () =>
          docDeletedAt
            ? null
            : {
                id: 'doc-1',
                name: '竞品分析.md',
                knowledgeBaseId: docKbId,
                knowledgeBase: { name: docKbId === 'kb-comp' ? '竞品库' : '默认库' },
              }
        ),
        update: vi.fn(async () => {
          docDeletedAt = new Date();
          return {};
        }),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anchor-ok',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_green_1',
          externalChatId: 'oc_1',
          anchorType: 'ingest_success',
          kbId: docKbId,
          docId: 'doc-1',
          payloadMeta: { chunkCount: 4 },
        })),
        update: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    // 1. 满 50 篇拒收
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-move-full',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_green_1',
        messages: [],
        combinedText: '移到竞品库',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_move_1',
      },
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(bot.repliedTexts[0]?.text).toContain('上限');
    expect(docKbId).toBe('kb-default');

    // 2. 清理后迁移成功 -> PATCH 更新归属库绿卡
    targetDocCount = 10;
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-move-ok',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_green_1',
        messages: [],
        combinedText: '移到竞品库',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_move_2',
      },
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(docKbId).toBe('kb-comp');
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('竞品库');

    // 3. 引用绿卡「撤回」-> 软删文档 + PATCH 灰卡
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-withdraw',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_green_1',
        messages: [],
        combinedText: '撤回',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_wd_1',
      },
      api: bot.api,
      deps: { db: fakeDb },
    });
    expect(docDeletedAt).not.toBeNull();
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('已撤回入库');
  });

  it('R11 撤回带转存配图的文档时同步释放 @repo/storage 中的 Markdown 与配图资产', async () => {
    const bot = createFakeBot();
    const deletedKeys: string[] = [];
    const fakeStorage = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(async (key: string) => {
        deletedKeys.push(key);
      }),
      getUrl: vi.fn(),
    } as unknown as StorageProvider;

    const withdrawDb = {
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anchor-wd-1',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_green_wd',
          anchorType: 'ingest_success',
          kbId: 'kb-report',
          docId: 'doc-wd-1',
          sourceUrl: 'https://mp.weixin.qq.com/s/test',
          payloadMeta: { documentName: '文章.md', kbName: '行业报告库' },
        })),
        update: vi.fn(async () => ({})),
      },
      document: {
        findFirst: vi.fn(async () => ({
          id: 'doc-wd-1',
          name: '文章.md',
          knowledgeBaseId: 'kb-report',
          sourceType: 'url',
          storageKey: 'docs/user-owner/url-500-xyz/v1/content.md',
          metadata: {
            storedAssetKeys: ['docs/user-owner/url-500-xyz/v1/assets/img-1-deadbeef.png'],
          },
          knowledgeBase: { name: '行业报告库' },
        })),
        update: vi.fn(async () => ({})),
      },
      knowledgeBase: { findMany: vi.fn(async () => []) },
    } as unknown as ChannelDbClient;

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-wd-reclaim',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_green_wd',
        messages: [],
        combinedText: '撤回',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_wd_msg_1',
      },
      api: bot.api,
      deps: { db: withdrawDb, storage: fakeStorage },
    });

    expect(deletedKeys).toEqual([
      'docs/user-owner/url-500-xyz/v1/content.md',
      'docs/user-owner/url-500-xyz/v1/assets/img-1-deadbeef.png',
    ]);
  });

  it('R10 超过 5 分钟补救槽失效后，引用「入库失败红卡」粘贴正文仍可继承原 URL 与目标库入库，并处理原库已删除回退', async () => {
    const bot = createFakeBot();
    const createdDocs: Array<Record<string, unknown>> = [];

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-default', name: '默认库' })),
      },
      userChannelBinding: { update: vi.fn() },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [
          { id: 'kb-default', name: '默认库', _count: { documents: 1 } },
        ]),
        findFirst: vi.fn(async (args: { where: { id: string } }) => {
          if (args.where.id === 'kb-report') return { id: 'kb-report', name: '行业报告库' };
          if (args.where.id === 'kb-default') return { id: 'kb-default', name: '默认库' };
          return null;
        }),
      },
      document: {
        count: vi.fn(async () => 2),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          createdDocs.push(args.data);
          return { id: `doc-ref-${createdDocs.length}` };
        }),
        update: vi.fn(async () => ({})),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anchor-fail-1',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_red_card_1',
          anchorType: 'ingest_failed',
          kbId: 'kb-report',
          docId: null,
          sourceUrl: 'https://mp.weixin.qq.com/s/expired-slot',
          payloadMeta: { kbName: '行业报告库' },
        })),
        upsert: vi.fn(async () => ({})),
      },
      userChannelBinding: {
        findUnique: vi.fn(async () => makeBinding()),
        update: vi.fn(async () => makeBinding()),
      },
    } as unknown as ChannelDbClient;

    // 1. Redis 补救槽已过期，但引用红卡粘贴正文
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-reply-red-1',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_red_card_1',
        messages: [],
        combinedText: '这是手动从微信浏览器复制过来的报告正文，补救槽已过仍靠引用红卡找回原链接。',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_reply_red_1',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis: createMemoryRedis(),
        storage: makeStorage(),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-ref-1',
          version: 1,
          chunkCount: 4,
        })),
      },
    });

    expect(createdDocs[0]?.sourceUrl).toBe('https://mp.weixin.qq.com/s/expired-slot');
    expect(createdDocs[0]?.knowledgeBaseId).toBe('kb-report');
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('行业报告库');

    // 2. 原目标库已被硬删时，优雅回退当前默认库并提示
    (fakeDb.channelSessionAnchor.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 'anchor-fail-2',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_red_card_2',
      anchorType: 'ingest_failed',
      kbId: 'kb-deleted',
      docId: null,
      sourceUrl: 'https://mp.weixin.qq.com/s/deleted-kb',
      payloadMeta: { kbName: '已删库' },
    });

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-reply-red-2',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_red_card_2',
        messages: [],
        combinedText: '原库删掉后继续引用红卡补救的文本内容。',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_reply_red_2',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis: createMemoryRedis(),
        storage: makeStorage(),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-ref-2',
          version: 1,
          chunkCount: 3,
        })),
      },
    });

    expect(createdDocs[1]?.knowledgeBaseId).toBe('kb-default');
    expect(createdDocs[1]?.sourceUrl).toBe('https://mp.weixin.qq.com/s/deleted-kb');
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('原目标知识库已不存在');

    // 3. F1 回归：默认库已满 50 篇，但原失败锚点目标库《行业报告库》未满时，不被默认库满额误拦截
    const savedAnchors: Array<Record<string, unknown>> = [];
    (fakeDb.channelSessionAnchor.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'anchor-fail-3',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_red_card_3',
      anchorType: 'ingest_failed',
      kbId: 'kb-report',
      docId: null,
      sourceUrl: 'https://mp.weixin.qq.com/s/report-ok',
      payloadMeta: { kbName: '行业报告库' },
    });
    (fakeDb.channelSessionAnchor.upsert as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: { create: Record<string, unknown> }) => {
        savedAnchors.push(args.create);
        return {};
      }
    );
    (fakeDb.document.count as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: { where: { knowledgeBaseId: string } }) =>
        args.where.knowledgeBaseId === 'kb-default' ? 50 : 2
    );

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-reply-red-default-full',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_red_card_3',
        messages: [],
        combinedText: '默认库已满 50 篇时依然可以成功归入原目标库《行业报告库》。',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_reply_red_3',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis: createMemoryRedis(),
        storage: makeStorage(),
        processRagIndexFn: vi.fn(async () => ({
          success: true,
          documentId: 'doc-ref-3',
          version: 1,
          chunkCount: 3,
        })),
      },
    });
    expect(createdDocs[2]?.knowledgeBaseId).toBe('kb-report');
    expect(createdDocs[2]?.sourceUrl).toBe('https://mp.weixin.qq.com/s/report-ok');

    // 4. 若原目标库《行业报告库》自身已满 50 篇，红卡与锚点写回原目标库而非默认库
    (fakeDb.document.count as ReturnType<typeof vi.fn>).mockImplementation(async () => 50);
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-reply-red-target-full',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_red_card_3',
        messages: [],
        combinedText: '原目标库也满 50 篇时应准确写回原目标库锚点。',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_reply_red_4',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        redis: createMemoryRedis(),
        storage: makeStorage(),
      },
    });
    const lastFailedAnchor = savedAnchors.at(-1);
    expect(lastFailedAnchor?.kbId).toBe('kb-report');
    expect(lastFailedAnchor?.sourceUrl).toBe('https://mp.weixin.qq.com/s/report-ok');
    expect(JSON.stringify(bot.patchedCards.at(-1)?.card)).toContain('行业报告库');
  });

  it('工单 11: 飞书与 Web 争写同一版时拒绝覆盖并返回冲突及当前版本，v2 失败继续服务 v1，迟到纠错不覆盖 v3', async () => {
    const bot = createFakeBot();
    const deletedKeys: string[] = [];
    const uploadedKeys: string[] = [];
    const storage: StorageProvider = {
      upload: vi.fn(async (key: string) => {
        uploadedKeys.push(key);
        return key;
      }),
      download: vi.fn(async () => Buffer.from('content')),
      delete: vi.fn(async (key: string) => {
        deletedKeys.push(key);
      }),
      getUrl: vi.fn(async (key: string) => key),
    };

    // 场景 1：防重卡记录 expectedVersion = 1，但 Web 端已把文档推进到 v2（servingVersion = 2）
    let currentDoc = {
      id: 'doc-race-1',
      userId: 'user-owner',
      knowledgeBaseId: 'kb-default',
      name: '规范.md',
      storageKey: 'docs/user-owner/feishu-md-doc-race-1/v2/content.md',
      servingStorageKey: 'docs/user-owner/feishu-md-doc-race-1/v2/content.md',
      sourceType: 'file',
      sourceUrl: null,
      contentHash: 'hash_v2',
      version: 2,
      servingVersion: 2,
      status: 'ready',
      metadata: {},
      deletedAt: null,
      knowledgeBase: { id: 'kb-default', name: '默认库', status: 'active' },
    };

    const fakeDb = {
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-default', name: '默认库', _count: { documents: 1 } }]),
      },
      document: {
        findFirst: vi.fn(async () => (currentDoc.deletedAt ? null : currentDoc)),
        findUnique: vi.fn(async () => currentDoc),
        update: vi.fn(async (args: { data: Record<string, unknown> }) => {
          currentDoc = { ...currentDoc, ...args.data };
          return currentDoc;
        }),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anchor-race',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_dedup_race',
          externalChatId: 'oc_1',
          anchorType: 'ingest_dedup',
          kbId: 'kb-default',
          docId: 'doc-race-1',
          payloadMeta: {
            expectedVersion: 1,
            pendingReplacePayload: {
              kind: 'markdown',
              fileName: '规范.md',
              markdown: '# 飞书旧版覆盖稿',
              contentHash: 'hash_feishu',
            },
          },
        })),
        update: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-race-conflict',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_dedup_race',
        messages: [],
        combinedText: '覆盖更新',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_ow_race',
      },
      api: bot.api,
      deps: { db: fakeDb, storage },
    });

    expect(currentDoc.version).toBe(2);
    expect(currentDoc.servingVersion).toBe(2);
    expect(uploadedKeys).toHaveLength(0);
    expect(bot.repliedTexts.at(-1)?.text).toContain('冲突');
    expect(bot.repliedTexts.at(-1)?.text).toContain('v2');

    // 场景 2：v1 服务中、预期版本 1 匹配，但 v2 构建失败 -> 待处理卡提示仍在用 v1，失败红卡明示继续使用 v1 且不删 v1 对象
    currentDoc = {
      ...currentDoc,
      version: 1,
      servingVersion: 1,
      storageKey: 'docs/user-owner/feishu-md-doc-race-1/v1/content.md',
      servingStorageKey: 'docs/user-owner/feishu-md-doc-race-1/v1/content.md',
    };
    const v2FailRes = await Promise.resolve().then(async () => {
      await dispatchFeishuBundle({
        binding: makeBinding(),
        bundle: {
          bundleId: 'b-v2-fail',
          chatId: 'oc_1',
          chatType: 'p2p',
          senderOpenId: 'ou_owner',
          parentId: 'om_dedup_race',
          messages: [],
          combinedText: '覆盖更新',
          urls: [],
          hasFile: false,
          fileMessages: [],
          imageMessages: [],
          hasMergeForward: false,
          mergeForwardMessageIds: [],
          hasAudio: false,
          primaryMessageId: 'om_ow_v2_fail',
        },
        api: bot.api,
        deps: {
          db: fakeDb,
          storage,
          processRagIndexFn: vi.fn(async () => ({
            success: false,
            documentId: 'doc-race-1',
            version: 2,
            chunkCount: 0,
            errorMessage: '向量化超时',
          })),
        },
      });
      return bot.patchedCards.slice(-2);
    });

    expect(JSON.stringify(v2FailRes[0]?.card)).toContain('当前仍在使用 v1');
    expect(JSON.stringify(v2FailRes[0]?.card)).toContain('正在构建 v2');
    expect(JSON.stringify(v2FailRes[1]?.card)).toContain('v2 构建未完成');
    expect(JSON.stringify(v2FailRes[1]?.card)).toContain('当前仍继续使用 v1 提供检索');
    expect(currentDoc.status).toBe('ready');
    expect(currentDoc.servingVersion).toBe(1);
    expect(deletedKeys).toContain('docs/user-owner/feishu-md-doc-race-1/v2/content.md');
    expect(deletedKeys).not.toContain('docs/user-owner/feishu-md-doc-race-1/v1/content.md');

    // 场景 3：迟到纠错（v2 处理期间 Web 已升到 v3）-> 不覆盖 v3、不误报成功
    currentDoc = { ...currentDoc, version: 1, servingVersion: 1 };
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-late-v2',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_dedup_race',
        messages: [],
        combinedText: '覆盖更新',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_ow_late',
      },
      api: bot.api,
      deps: {
        db: fakeDb,
        storage,
        processRagIndexFn: vi.fn(async () => {
          currentDoc = { ...currentDoc, version: 3, servingVersion: 3 };
          return {
            success: false,
            documentId: 'doc-race-1',
            version: 2,
            chunkCount: 0,
            errorMessage: '版本已过期',
          };
        }),
      },
    });
    const lateCardJson = JSON.stringify(bot.patchedCards.at(-1)?.card);
    expect(lateCardJson).toContain('v3');
    expect(lateCardJson).not.toContain('已覆盖更新');

    // 场景 4：目标文档已删除 -> 绝不误报成功
    currentDoc = { ...currentDoc, deletedAt: new Date() as unknown as null };
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: {
        bundleId: 'b-deleted',
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: 'om_dedup_race',
        messages: [],
        combinedText: '覆盖更新',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: 'om_ow_del',
      },
      api: bot.api,
      deps: { db: fakeDb, storage },
    });
    expect(bot.repliedTexts.at(-1)?.text).toContain('已不存在');
  });
});
