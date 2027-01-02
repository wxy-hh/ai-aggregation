import { describe, expect, it, vi } from 'vitest';
import {
  DocumentVersionConflictError,
  type ChannelDbClient,
  type UserChannelBinding,
} from '@repo/db';
import type { StorageProvider } from '@repo/storage';
import type { FeishuRouteDecision } from '@repo/shared';
import { dispatchFeishuBundle } from '../dispatcher';
import { classifyUrlFetchFailure } from '../ingest-service';
import { handleFeishuIngestCorrection } from '../correction-service';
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
    // v2 已被受理，索引暂时失败时保留 v2 源文件供补投重试，且不删 v1 服务版对象
    expect(deletedKeys.some((key) => key.includes('/v2/'))).toBe(false);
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

  describe('工单 02：飞书并发覆盖对象隔离与回收兜底', () => {
    function createMemoryStorage() {
      const objects = new Map<string, Buffer>();
      const deletedKeys: string[] = [];
      const storage: StorageProvider = {
        upload: vi.fn(async (key: string, body: Buffer | string) => {
          objects.set(key, Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(body));
          return key;
        }),
        download: vi.fn(async (key: string) => {
          const found = objects.get(key);
          if (!found) throw new Error(`对象不存在: ${key}`);
          return found;
        }),
        delete: vi.fn(async (key: string) => {
          deletedKeys.push(key);
          objects.delete(key);
        }),
        getUrl: vi.fn(async (key: string) => key),
      };
      return { objects, deletedKeys, storage };
    }

    function makeOverwriteBundle(messageId: string, anchorMessageId: string): FeishuMessageBundle {
      return {
        bundleId: `b-${messageId}`,
        chatId: 'oc_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        parentId: anchorMessageId,
        messages: [],
        combinedText: '覆盖更新',
        urls: [],
        hasFile: false,
        fileMessages: [],
        imageMessages: [],
        hasMergeForward: false,
        mergeForwardMessageIds: [],
        hasAudio: false,
        primaryMessageId: messageId,
      };
    }

    function makeOverwriteRoute(): FeishuRouteDecision {
      return {
        rule: 'R11',
        correctionAction: { type: 'overwrite' },
      } as unknown as FeishuRouteDecision;
    }

    async function runConcurrentOverwrite(params: {
      pendingA: Record<string, unknown>;
      pendingB: Record<string, unknown>;
      anchorMessageIds: [string, string];
      failDeleteForKey?: (key: string) => boolean;
    }) {
      const mem = createMemoryStorage();
      const initialV1Key = 'docs/user-owner/doc-iso-1/v1/规范.md';
      mem.objects.set(initialV1Key, Buffer.from('# 旧版 v1 正文', 'utf-8'));
      if (params.failDeleteForKey) {
        const predicate = params.failDeleteForKey;
        mem.storage.delete = vi.fn(async (key: string) => {
          if (predicate(key)) throw new Error(`模拟删除失败: ${key}`);
          mem.deletedKeys.push(key);
          mem.objects.delete(key);
        });
      }

      const initialDoc = {
        id: 'doc-iso-1',
        userId: 'user-owner',
        knowledgeBaseId: 'kb-default',
        name: '规范.md',
        storageKey: 'docs/user-owner/doc-iso-1/v1/规范.md',
        servingStorageKey: 'docs/user-owner/doc-iso-1/v1/规范.md',
        sourceType: 'file',
        sourceUrl: null,
        contentHash: 'hash-v1',
        version: 1,
        servingVersion: 1,
        status: 'ready',
        metadata: {},
        deletedAt: null,
        knowledgeBase: { id: 'kb-default', name: '默认库', status: 'active' },
      };

      // 模拟共享数据库当前已提交版本与行锁：进入事务后先按行锁串行，锁内读取最新 version 做乐观锁仲裁
      let committedDoc = { ...initialDoc };
      let txChain: Promise<unknown> = Promise.resolve();
      let findFirstCalls = 0;
      let releaseFindFirst!: () => void;
      const bothReadSnapshot = new Promise<void>((resolve) => {
        releaseFindFirst = resolve;
      });
      let releaseBarrier!: () => void;
      const readBarrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const barrierCheck = () => {
        if (findFirstCalls >= 2) {
          releaseFindFirst();
          releaseBarrier();
        }
      };

      const anchors = new Map<string, Record<string, unknown>>();
      for (const [index, msgId] of params.anchorMessageIds.entries()) {
        anchors.set(msgId, {
          id: `anchor-${index + 1}`,
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: msgId,
          externalChatId: 'oc_1',
          anchorType: 'ingest_dedup',
          kbId: 'kb-default',
          docId: 'doc-iso-1',
          payloadMeta: {
            expectedVersion: 1,
            pendingReplacePayload: index === 0 ? params.pendingA : params.pendingB,
          },
        });
      }

      const versionRows: Array<Record<string, unknown>> = [];
      const reclaimRows: Array<Record<string, unknown>> = [];
      const reclaimDb = {
        storageReclaimTask: {
          findFirst: vi.fn(async (args: { where: { storageKey: string } }) =>
            reclaimRows.find((row) => row.storageKey === args.where.storageKey && row.status === 'pending') ?? null
          ),
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            const row = { id: `reclaim-${reclaimRows.length + 1}`, ...args.data };
            reclaimRows.push(row);
            return row;
          }),
        },
      };

      const makeTx = () => ({
        $queryRaw: async () => [
          {
            id: committedDoc.id,
            knowledge_base_id: committedDoc.knowledgeBaseId,
            user_id: committedDoc.userId,
            version: committedDoc.version,
            serving_version: committedDoc.servingVersion,
            serving_storage_key: committedDoc.servingStorageKey,
            serving_chunk_count: 1,
            deleted_at: null,
          },
        ],
        document: {
          update: async (args: { data: Record<string, unknown> }) => {
            committedDoc = { ...committedDoc, ...args.data };
            return committedDoc;
          },
        },
        documentVersion: {
          upsert: async (args: { create: Record<string, unknown> }) => {
            versionRows.push(args.create);
            return args.create;
          },
        },
        documentDispatchIntent: {
          create: async (args: { data: Record<string, unknown> }) => args.data,
        },
      });

      const txSkeleton = makeTx();
      const fakeDb = {
        ...reclaimDb,
        documentVersion: txSkeleton.documentVersion,
        documentDispatchIntent: txSkeleton.documentDispatchIntent,
        $transaction: <T,>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> => {
          const run = txChain.then(() => fn(makeTx()));
          txChain = run.catch(() => undefined);
          return run;
        },
        document: {
          findFirst: vi.fn(async () => {
            findFirstCalls += 1;
            barrierCheck();
            await readBarrier;
            // 返回各自独立的 v1 快照拷贝
            return { ...initialDoc, knowledgeBase: initialDoc.knowledgeBase };
          }),
          findUnique: vi.fn(async () => ({ ...committedDoc })),
        },
        channelSessionAnchor: {
          findFirst: vi.fn(async (args: { where: { externalMessageId: string } }) =>
            anchors.get(args.where.externalMessageId) ?? null
          ),
          update: vi.fn(async () => ({})),
        },
      } as unknown as ChannelDbClient;

      const bots = [createFakeBot(), createFakeBot()];
      const indexedJobs: Array<{ storageKey: string; content: string }> = [];
      let indexCallCount = 0;

      const makeProcessFn = (winnerTag: 'A' | 'B') =>
        vi.fn(async (job: { documentId: string; version: number; storageKey: string }) => {
          indexCallCount += 1;
          // 等两个并发请求都已越过前置快照读取
          await bothReadSnapshot;
          const content = (await mem.storage.download(job.storageKey)).toString('utf-8');
          indexedJobs.push({ storageKey: job.storageKey, content });
          return { success: true, documentId: job.documentId, version: job.version, chunkCount: 3 };
        });

      await Promise.all([
        handleFeishuIngestCorrection({
          binding: makeBinding(),
          bundle: makeOverwriteBundle('om_iso_a', params.anchorMessageIds[0]),
          route: makeOverwriteRoute(),
          anchorExternalMessageId: params.anchorMessageIds[0],
          api: bots[0]!.api,
          deps: {
            db: fakeDb,
            storage: mem.storage,
            processRagIndexFn: makeProcessFn('A') as never,
          },
        }),
        handleFeishuIngestCorrection({
          binding: makeBinding(),
          bundle: makeOverwriteBundle('om_iso_b', params.anchorMessageIds[1]),
          route: makeOverwriteRoute(),
          anchorExternalMessageId: params.anchorMessageIds[1],
          api: bots[1]!.api,
          deps: {
            db: fakeDb,
            storage: mem.storage,
            processRagIndexFn: makeProcessFn('B') as never,
          },
        }),
      ]);

      return { mem, committedDoc, versionRows, reclaimRows, indexedJobs, bots };
    }

    it('并发文件覆盖只有一个版本胜出，胜出对象字节完整且失败方只删自己的键', async () => {
      const textA = '# 并发稿 A\n来自 A 的正文';
      const textB = '# 并发稿 B\n来自 B 的正文';
      const result = await runConcurrentOverwrite({
        pendingA: {
          kind: 'file',
          fileName: '规范.md',
          contentBase64: Buffer.from(textA).toString('base64'),
        },
        pendingB: {
          kind: 'file',
          fileName: '规范.md',
          contentBase64: Buffer.from(textB).toString('base64'),
        },
        anchorMessageIds: ['om_card_iso_a', 'om_card_iso_b'],
      });

      const uploadedKeys = (result.mem.storage.upload as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0] as string
      );
      expect(uploadedKeys).toHaveLength(2);
      expect(new Set(uploadedKeys).size).toBe(2);

      // 只有一个版本被受理并写入 v2 版本行，另一路收到冲突提示
      expect(result.versionRows).toHaveLength(1);
      expect(result.committedDoc.version).toBe(2);
      const acceptedKey = String(result.versionRows[0]!.storageKey);
      const winnerContent = result.indexedJobs.find((job) => job.storageKey === acceptedKey)?.content;
      expect([textA, textB]).toContain(winnerContent);
      expect(Buffer.from(result.mem.objects.get(acceptedKey) ?? Buffer.alloc(0)).toString('utf-8')).toBe(winnerContent);

      // 失败方本次新传的对象全部被清掉，胜出的新对象在存储替身里逐字节等于胜出内容
      const loserKeys = uploadedKeys.filter((key) => key !== acceptedKey);
      for (const loserKey of loserKeys) {
        expect(result.mem.objects.has(loserKey)).toBe(false);
      }
      expect(result.mem.objects.get(acceptedKey)?.toString('utf-8')).toBe(winnerContent);
      // 除胜出方索引成功后回收上一版本旧键（oldKeys）外，所有被删对象都属于失败方本次上传的键
      const previousVersionKeys = new Set(['docs/user-owner/doc-iso-1/v1/规范.md']);
      const deletedByLoser = result.mem.deletedKeys.filter((key) => !previousVersionKeys.has(key));
      expect(deletedByLoser.length).toBeGreaterThan(0);
      for (const deleted of deletedByLoser) {
        expect(loserKeys).toContain(deleted);
      }

      // 冲突方给用户回了冲突提示
      const allTexts = [...result.bots[0].repliedTexts, ...result.bots[1].repliedTexts].map((t) => t.text);
      expect(allTexts.some((t) => t.includes('版本冲突'))).toBe(true);
    });

    it('并发 Markdown 覆盖键互不相同，失败方清理不误删胜出内容', async () => {
      const mdA = '# Markdown 甲版本';
      const mdB = '# Markdown 乙版本';
      const result = await runConcurrentOverwrite({
        pendingA: { kind: 'markdown', fileName: '规范.md', markdown: mdA },
        pendingB: { kind: 'markdown', fileName: '规范.md', markdown: mdB },
        anchorMessageIds: ['om_md_iso_a', 'om_md_iso_b'],
      });

      const uploadedKeys = (result.mem.storage.upload as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0] as string
      );
      expect(uploadedKeys).toHaveLength(2);
      expect(new Set(uploadedKeys).size).toBe(2);
      for (const key of uploadedKeys) {
        expect(key).toMatch(/^docs\/user-owner\/feishu-md-doc-iso-1\/v2\/[a-zA-Z0-9]+\/content\.md$/);
      }

      const acceptedKey = String(result.versionRows[0]!.storageKey);
      expect(uploadedKeys).toContain(acceptedKey);
      const winnerContent = result.indexedJobs.find((job) => job.storageKey === acceptedKey)?.content;
      expect([mdA, mdB]).toContain(winnerContent);
      expect(result.mem.objects.get(acceptedKey)?.toString('utf-8')).toBe(winnerContent);
      expect(result.mem.deletedKeys).not.toContain(acceptedKey);
    });

    it('事务冲突且即时删除失败时，只针对本次尝试上传的键登记 late_worker_orphan 回收兜底', async () => {
      const textB = '# 被拒稿';
      // 用非事务路径（updateMany 返回 count=0）直接稳定触发「未胜出方清理 + 删除失败」分支
      const mem = createMemoryStorage();
      const uploaded: string[] = [];
      mem.storage.upload = vi.fn(async (key: string, body: Buffer | string) => {
        uploaded.push(key);
        mem.objects.set(key, Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(body));
        return key;
      });
      mem.storage.delete = vi.fn(async () => {
        throw new Error('对象存储暂时 503');
      });

      const existingDoc = {
        id: 'doc-reclaim-1',
        userId: 'user-owner',
        knowledgeBaseId: 'kb-default',
        name: '规范.md',
        storageKey: 'docs/user-owner/doc-reclaim-1/v1/规范.md',
        servingStorageKey: 'docs/user-owner/doc-reclaim-1/v1/规范.md',
        sourceType: 'file',
        sourceUrl: null,
        contentHash: 'hash-v1',
        version: 1,
        servingVersion: 1,
        status: 'ready',
        metadata: {},
        deletedAt: null,
        knowledgeBase: { id: 'kb-default', name: '默认库', status: 'active' },
      };
      const reclaimRows: Array<Record<string, unknown>> = [];
      const fakeDb = {
        storageReclaimTask: {
          findFirst: vi.fn(async (args: { where: { storageKey: string } }) =>
            reclaimRows.find((row) => row.storageKey === args.where.storageKey) ?? null
          ),
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            const row = { id: `reclaim-${reclaimRows.length + 1}`, ...args.data };
            reclaimRows.push(row);
            return row;
          }),
        },
        document: {
          findFirst: vi.fn(async () => ({ ...existingDoc })),
          findUnique: vi.fn(async () => ({ version: 2, servingVersion: 1, deletedAt: null })),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        channelSessionAnchor: {
          findFirst: vi.fn(async () => ({
            id: 'anchor-reclaim',
            userId: 'user-owner',
            channelType: 'feishu',
            externalMessageId: 'om_reclaim_card',
            externalChatId: 'oc_1',
            anchorType: 'ingest_dedup',
            kbId: 'kb-default',
            docId: 'doc-reclaim-1',
            payloadMeta: {
              expectedVersion: 1,
              pendingReplacePayload: {
                kind: 'file',
                fileName: '规范.md',
                contentBase64: Buffer.from(textB).toString('base64'),
              },
            },
          })),
          update: vi.fn(async () => ({})),
        },
      } as unknown as ChannelDbClient;

      const bot = createFakeBot();
      await handleFeishuIngestCorrection({
        binding: makeBinding(),
        bundle: makeOverwriteBundle('om_reclaim_overwrite', 'om_reclaim_card'),
        route: makeOverwriteRoute(),
        anchorExternalMessageId: 'om_reclaim_card',
        api: bot.api,
        deps: { db: fakeDb, storage: mem.storage },
      });

      expect(uploaded).toHaveLength(1);
      expect(uploaded[0]).not.toBe(existingDoc.storageKey);
      expect(reclaimRows).toHaveLength(1);
      expect(reclaimRows[0]).toMatchObject({
        storageKey: uploaded[0],
        reason: 'late_worker_orphan',
        documentId: 'doc-reclaim-1',
        userId: 'user-owner',
      });
    });

    it('覆盖事务抛 DocumentVersionConflictError 且清理删除失败时，同样登记回收任务并回复冲突提示', async () => {
      const mem = createMemoryStorage();
      mem.storage.delete = vi.fn(async () => {
        throw new Error('S3 删除暂时失败');
      });
      const reclaimRows: Array<Record<string, unknown>> = [];
      const existingDoc = {
        id: 'doc-tx-conflict',
        userId: 'user-owner',
        knowledgeBaseId: 'kb-default',
        name: '规范.md',
        storageKey: 'docs/user-owner/doc-tx-conflict/v1/规范.md',
        servingStorageKey: 'docs/user-owner/doc-tx-conflict/v1/规范.md',
        sourceType: 'file',
        sourceUrl: null,
        contentHash: 'hash-v1',
        version: 1,
        servingVersion: 1,
        status: 'ready',
        metadata: {},
        deletedAt: null,
        knowledgeBase: { id: 'kb-default', name: '默认库', status: 'active' },
      };
      const txClient = {
        $queryRaw: async () => [
          {
            id: existingDoc.id,
            knowledge_base_id: existingDoc.knowledgeBaseId,
            user_id: existingDoc.userId,
            version: 2,
            serving_version: 1,
            serving_storage_key: existingDoc.storageKey,
            serving_chunk_count: 1,
            deleted_at: null,
          },
        ],
        document: { update: vi.fn() },
        documentVersion: { upsert: vi.fn() },
        documentDispatchIntent: { create: vi.fn() },
      };
      const fakeDb = {
        $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
        storageReclaimTask: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            const row = { id: `rc-${reclaimRows.length + 1}`, ...args.data };
            reclaimRows.push(row);
            return row;
          }),
        },
        document: {
          findFirst: vi.fn(async () => existingDoc),
          findUnique: vi.fn(async () => existingDoc),
        },
        documentVersion: { upsert: txClient.documentVersion.upsert },
        documentDispatchIntent: { create: txClient.documentDispatchIntent.create },
        channelSessionAnchor: {
          findFirst: vi.fn(async () => ({
            id: 'anchor-tx',
            userId: 'user-owner',
            channelType: 'feishu',
            externalMessageId: 'om_tx_card',
            externalChatId: 'oc_1',
            anchorType: 'ingest_dedup',
            kbId: 'kb-default',
            docId: existingDoc.id,
            payloadMeta: {
              expectedVersion: 1,
              pendingReplacePayload: {
                kind: 'file',
                fileName: '规范.md',
                contentBase64: Buffer.from('# 冲突事务正文').toString('base64'),
              },
            },
          })),
          update: vi.fn(async () => ({})),
        },
      } as unknown as ChannelDbClient;

      const bot = createFakeBot();
      await handleFeishuIngestCorrection({
        binding: makeBinding(),
        bundle: makeOverwriteBundle('om_tx_overwrite', 'om_tx_card'),
        route: makeOverwriteRoute(),
        anchorExternalMessageId: 'om_tx_card',
        api: bot.api,
        deps: { db: fakeDb, storage: mem.storage },
      });

      const uploadedKey = (mem.storage.upload as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
      expect(uploadedKey).toMatch(/^docs\/user-owner\/doc-tx-conflict\/v2\/[a-zA-Z0-9]+\/规范\.md$/);
      expect(reclaimRows).toHaveLength(1);
      expect(reclaimRows[0]).toMatchObject({
        storageKey: uploadedKey,
        reason: 'late_worker_orphan',
        documentId: existingDoc.id,
        documentVersion: 2,
      });
      expect(bot.repliedTexts.at(-1)?.text).toContain('版本冲突');
    });
  });
});
