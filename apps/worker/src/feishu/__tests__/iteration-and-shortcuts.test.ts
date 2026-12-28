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

function createFakeBot(options: { imageResources?: Record<string, Buffer | 'error'> } = {}) {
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
    async downloadMessageResource(_messageId: string, fileKey: string) {
      const resource = options.imageResources?.[fileKey];
      if (resource === 'error') {
        throw new Error('飞书消息资源读取失败');
      }
      if (resource) {
        return { buffer: resource, contentType: 'image/png' };
      }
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

/** 最小合法 PNG 字节：只需文件头与 IHDR，够识别真实图片格式 */
function makePngBytes(size = 320): Buffer {
  const buf = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.write('IHDR', 12, 'ascii');
  return buf;
}

/** 假存储：记录仍在库里的键，用于断言「不留孤儿资产」 */
interface FakeStorage extends StorageProvider {
  liveKeys: Set<string>;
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
        findFirst: vi.fn(async () => null),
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

describe('R16 私聊裸指令：存最近一条产出', () => {
  const LATEST_OUTPUT_ANCHOR = {
    id: 'anc-latest',
    userId: 'user-owner',
    channelType: 'feishu',
    externalMessageId: 'om_latest_output',
    externalChatId: 'oc_p2p_1',
    anchorType: 'chat_result',
    conversationId: 'conv-latest',
    channelMessageId: null,
    kbId: null,
    docId: null,
    sourceUrl: null,
    payloadMeta: {
      shortTitle: '上一条产出',
      copyText: '这是上一条产出的完整正文内容。',
      generatedImages: [
        { index: 1, prompt: 'p1', size: '1024x1024', status: 'succeeded', feishuImgKey: 'fk_1', retryCount: 0 },
        { index: 2, prompt: 'p2', size: '1024x1024', status: 'succeeded', feishuImgKey: 'fk_2', retryCount: 0 },
      ],
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  function makeSaveFakeDb(
    options: {
      hasOutput?: boolean;
      staleOnly?: boolean;
      existingDoc?: boolean;
      existingDocInOtherKb?: boolean;
      /** 覆盖产出锚点里的配图列表 */
      images?: Array<{
        index: number;
        prompt: string;
        size: string;
        status: 'succeeded' | 'failed';
        feishuImgKey?: string;
        retryCount: number;
      }>;
      /** 追加一条入库成功锚点（供「移到某库」路径引用） */
      ingestAnchor?: {
        externalMessageId: string;
        docId: string;
        payloadMeta: Record<string, unknown>;
      };
    } = {}
  ) {
    const createdDocs: Array<Record<string, unknown>> = [];
    const freshOutputAnchor = {
      ...LATEST_OUTPUT_ANCHOR,
      createdAt: new Date(),
      ...(options.images
        ? {
            payloadMeta: {
              ...LATEST_OUTPUT_ANCHOR.payloadMeta,
              generatedImages: options.images,
            },
          }
        : {}),
    };
    const staleOutputAnchor = {
      ...LATEST_OUTPUT_ANCHOR,
      id: 'anc-stale',
      externalMessageId: 'om_stale_output',
      createdAt: new Date(Date.now() - 30 * 60 * 1000),
    };
    const ingestAnchor = options.ingestAnchor
      ? {
          id: 'anc-ingest',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: options.ingestAnchor.externalMessageId,
          externalChatId: 'oc_p2p_1',
          anchorType: 'ingest_success',
          conversationId: null,
          channelMessageId: null,
          kbId: 'kb-default',
          docId: options.ingestAnchor.docId,
          sourceUrl: null,
          payloadMeta: options.ingestAnchor.payloadMeta,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      : null;
    // 锚点候选按查询条件真实过滤（会话 + 时间窗），删除时间窗过滤时该 mock 会暴露差异
    const outputAnchors = options.staleOnly
      ? [staleOutputAnchor]
      : options.hasOutput === false
        ? []
        : [freshOutputAnchor, staleOutputAnchor];
    const allAnchors = ingestAnchor ? [...outputAnchors, ingestAnchor] : outputAnchors;

    const fakeDb: Record<string, unknown> = {
      knowledgeBase: {
        findMany: vi.fn(async () => [
          { id: 'kb-default', name: '默认库', _count: { documents: 2 } },
          { id: 'kb-comp', name: '竞品库', _count: { documents: 5 } },
        ]),
        findFirst: vi.fn(async (args: { where?: { id?: string } }) => {
          const id = args?.where?.id;
          if (id === 'kb-comp') return { id: 'kb-comp', name: '竞品库' };
          return { id: 'kb-default', name: '默认库' };
        }),
      },
      channelMessage: { findFirst: vi.fn(async () => null) },
      channelSessionAnchor: {
        findFirst: vi.fn(async (args: { where?: Record<string, any> }) => {
          const where = args?.where ?? {};
          if (where.anchorType?.in) {
            const min = where.createdAt?.gte ? new Date(where.createdAt.gte).getTime() : 0;
            return (
              outputAnchors.find(
                (anchor) =>
                  (!where.externalChatId || anchor.externalChatId === where.externalChatId) &&
                  anchor.createdAt.getTime() >= min
              ) ?? null
            );
          }
          if (where.externalMessageId) {
            return (
              allAnchors.find((anchor) => anchor.externalMessageId === where.externalMessageId) ??
              null
            );
          }
          return null;
        }),
        upsert: vi.fn(async () => ({})),
        update: vi.fn(async (args: { where: { id: string }; data: { anchorType?: string } }) => {
          const item = allAnchors.find((anchor) => anchor.id === args.where.id);
          if (item && args.data.anchorType) item.anchorType = args.data.anchorType;
          return item ?? {};
        }),
      },
      document: {
        findFirst: vi.fn(async (args: { where?: Record<string, any> }) => {
          const where = args?.where ?? {};
          const kbId = where.knowledgeBaseId;
          if (options.existingDocInOtherKb && kbId === 'kb-comp') {
            return { id: 'doc-other-kb', name: '别的库的同名文档' };
          }
          if (options.existingDoc && kbId === 'kb-default') {
            return { id: 'doc-existing', name: '已有文档' };
          }
          // 真实按内容指纹匹配已建文档：命中才算「已经存过」
          const hash = where.contentHash;
          if (typeof hash === 'string') {
            const hit = createdDocs.find(
              (doc) => doc.contentHash === hash && doc.knowledgeBaseId === kbId
            );
            if (hit) {
              return { id: String(hit.id), name: String(hit.name) };
            }
          }
          if (where.id) {
            return {
              id: where.id,
              name: '定稿.md',
              knowledgeBaseId: 'kb-default',
              userId: 'user-owner',
              deletedAt: null,
            };
          }
          return null;
        }),
        count: vi.fn(async () => 0),
        update: vi.fn(async (args: { where: { id: string } }) => ({ id: args.where.id })),
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          const data = { ...args.data, id: `doc-new-${createdDocs.length + 1}` };
          createdDocs.push(data);
          return { id: data.id as string };
        }),
      },
      userChannelBinding: {
        findUnique: vi.fn(async () => makeBinding()),
        update: vi.fn(async () => makeBinding()),
      },
      $executeRaw: vi.fn(async () => 0),
    };
    fakeDb.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(fakeDb));
    return { fakeDb: fakeDb as unknown as ChannelDbClient, createdDocs };
  }

  function makeFakeStorage(): FakeStorage {
    const liveKeys = new Set<string>();
    return {
      liveKeys,
      upload: vi.fn(async (key: string, _data?: Buffer) => {
        liveKeys.add(key);
        return key;
      }),
      download: vi.fn(async () => Buffer.from('md')),
      delete: vi.fn(async (key: string) => {
        liveKeys.delete(key);
      }),
      getUrl: vi.fn(async (key: string) => key),
    };
  }

  const ragIndexer = vi.fn(async () => ({
    success: true,
    documentId: 'doc-new-1',
    version: 1,
    chunkCount: 2,
  }));

  it('「存一下」把最近一条产出存入默认库，绿卡带撤回按钮并注明配图未入库', async () => {
    const bot = createFakeBot();
    const { fakeDb, createdDocs } = makeSaveFakeDb();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_r16' }),
      api: bot.api,
      deps: { db: fakeDb, storage: makeFakeStorage(), processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(createdDocs[0]).toMatchObject({ knowledgeBaseId: 'kb-default' });
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('已入库');
    expect(card).toContain('默认库');
    expect(card).toContain('ingest_undo');
    expect(card).toContain('2 张配图未入库');
  });

  it('点名库名直存该库；库名匹配不上时不写入并列出可用库名', async () => {
    const bot = createFakeBot();
    const { fakeDb, createdDocs } = makeSaveFakeDb();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存到竞品库', primaryMessageId: 'om_r16_named' }),
      api: bot.api,
      deps: { db: fakeDb, storage: makeFakeStorage(), processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(createdDocs[0]).toMatchObject({ knowledgeBaseId: 'kb-comp' });

    const bot2 = createFakeBot();
    const unmatched = makeSaveFakeDb();
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存到根本不存在库', primaryMessageId: 'om_r16_miss' }),
      api: bot2.api,
      deps: {
        db: unmatched.fakeDb,
        storage: makeFakeStorage(),
        processRagIndexFn: ragIndexer,
      },
    });

    expect(unmatched.createdDocs).toHaveLength(0);
    const reply = bot2.repliedTexts[0]?.text ?? '';
    expect(reply).toContain('没找到《根本不存在库》');
    expect(reply).toContain('《竞品库》');
    expect(reply).toContain('存到');
  });

  it('同一份内容已在目标库时不重复入库；超窗时给引导提示且不写入', async () => {
    const bot = createFakeBot();
    const duplicated = makeSaveFakeDb({ existingDoc: true });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_r16_dup' }),
      api: bot.api,
      deps: {
        db: duplicated.fakeDb,
        storage: makeFakeStorage(),
        processRagIndexFn: ragIndexer,
      },
    });
    expect(duplicated.createdDocs).toHaveLength(0);
    expect(bot.repliedTexts[0]?.text ?? '').toContain('已经存进《默认库》');

    const bot2 = createFakeBot();
    const expired = makeSaveFakeDb({ staleOnly: true });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_r16_expired' }),
      api: bot2.api,
      deps: {
        db: expired.fakeDb,
        storage: makeFakeStorage(),
        processRagIndexFn: ragIndexer,
      },
    });
    expect(expired.createdDocs).toHaveLength(0);
    const expiredReply = bot2.repliedTexts[0]?.text ?? '';
    expect(expiredReply).toContain('长按');
    expect(expiredReply).toContain('存一下');
  });

  it('同一份内容已在别的库时仍照存到目标库：只有同库才拦', async () => {
    const bot = createFakeBot();
    const crossKb = makeSaveFakeDb({ existingDocInOtherKb: true });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_r16_cross' }),
      api: bot.api,
      deps: {
        db: crossKb.fakeDb,
        storage: makeFakeStorage(),
        processRagIndexFn: ragIndexer,
      },
    });
    expect(crossKb.createdDocs).toHaveLength(1);
    expect(crossKb.createdDocs[0]).toMatchObject({ knowledgeBaseId: 'kb-default' });

    const bot2 = createFakeBot();
    const sameKb = makeSaveFakeDb({ existingDocInOtherKb: true });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存到竞品库', primaryMessageId: 'om_r16_same' }),
      api: bot2.api,
      deps: {
        db: sameKb.fakeDb,
        storage: makeFakeStorage(),
        processRagIndexFn: ragIndexer,
      },
    });
    expect(sameKb.createdDocs).toHaveLength(0);
    expect(bot2.repliedTexts[0]?.text ?? '').toContain('已经存进《竞品库》');
  });

  it('带配图的产出存库时配图随正文入库，文档含配图小节与图注，绿卡写明配图张数', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: makePngBytes(), fk_2: makePngBytes() },
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_save' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    const metadata = createdDocs[0].metadata as { storedAssetKeys?: string[] };
    expect(metadata.storedAssetKeys).toHaveLength(2);
    expect(metadata.storedAssetKeys?.[0]).toContain('/v1/assets/');

    const uploadCalls = (storage.upload as unknown as { mock: { calls: unknown[][] } }).mock
      .calls;
    const markdown = uploadCalls
      .map((call) => call[1])
      .filter((data): data is Buffer => Buffer.isBuffer(data))
      .map((data) => data.toString('utf8'))
      .find((text) => text.includes('## 配图'));
    expect(markdown).toContain('生图提示词：p1');
    expect(markdown).toContain('生图提示词：p2');

    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：2 张');
  });

  it('单张配图取回失败时其余照常入库，绿卡注明未入库张数', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: 'error', fk_2: makePngBytes() },
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_partial' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    const metadata = createdDocs[0].metadata as { storedAssetKeys?: string[] };
    expect(metadata.storedAssetKeys).toHaveLength(1);
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：1 张');
    expect(card).toContain('另有 1 张配图未入库');
  });

  it('库里已有只入部分图的同正文文档时不再写第二份，待处理卡改灰并告知已存过', async () => {
    const imageResources = { fk_1: 'error' as const, fk_2: makePngBytes() };
    const bot = createFakeBot({ imageResources });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    // 第一次存：fk_1 取回失败，只有 fk_2 入库
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_first' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });
    expect(createdDocs).toHaveLength(1);
    const assetsAfterFirst = [...storage.liveKeys].filter((key) => key.includes('/assets/'));
    expect(assetsAfterFirst).toHaveLength(1);

    // 第二次存同一条产出：正文与入库的那张图都相同，必须被判重拦下
    const bot2 = createFakeBot({ imageResources });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_second' }),
      api: bot2.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(bot2.repliedTexts[0]?.text ?? '').toContain('已经存进《默认库》');
    const patched = JSON.stringify(bot2.patchedCards[0]?.card ?? '');
    expect(patched).not.toContain('已入库');
    // 判重拦下时不得留下孤儿资产：对象存储里的配图数量与第一次存完时一致
    const assetsAfterSecond = [...storage.liveKeys].filter((key) => key.includes('/assets/'));
    expect(assetsAfterSecond).toHaveLength(assetsAfterFirst.length);
  });

  it('上次缺图、这次取到了：再存作为新的一篇入库，不被旧文档拦下', async () => {
    const bot = createFakeBot({ imageResources: { fk_1: 'error', fk_2: makePngBytes() } });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_gap_first' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });
    expect(createdDocs).toHaveLength(1);
    expect((createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys).toHaveLength(1);

    // 这次 fk_1 取回成功 → 实际入库的图变了 → 指纹随之变化 → 允许再存
    const bot2 = createFakeBot({
      imageResources: { fk_1: makePngBytes(), fk_2: makePngBytes() },
    });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_gap_second' }),
      api: bot2.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(2);
    expect((createdDocs[1].metadata as { storedAssetKeys?: string[] }).storedAssetKeys).toHaveLength(2);
  });

  it('单张配图超出体积上限时跳过该张，其余照常入库并注明未入库张数', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: makePngBytes(3 * 1024 * 1024), fk_2: makePngBytes() },
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_oversize' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toHaveLength(1);
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：1 张');
    expect(card).toContain('另有 1 张配图未入库');
  });

  it('取回的字节不是图片时跳过该张，其余照常入库并注明未入库张数', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: Buffer.from('这不是图片'), fk_2: makePngBytes() },
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_notimage' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toHaveLength(1);
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：1 张');
    expect(card).toContain('另有 1 张配图未入库');
  });

  it('配图张数超上限时只入库前若干张，其余计入未入库张数', async () => {
    const manyImages = Array.from({ length: 14 }, (_, i) => ({
      index: i + 1,
      prompt: `p${i + 1}`,
      size: '1024x1024',
      status: 'succeeded' as const,
      feishuImgKey: `fk_many_${i + 1}`,
      retryCount: 0,
    }));
    const bot = createFakeBot({
      imageResources: Object.fromEntries(
        manyImages.map((img) => [img.feishuImgKey!, makePngBytes()])
      ),
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb({ images: manyImages });
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_many' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toHaveLength(12);
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：12 张');
    expect(card).toContain('另有 2 张配图未入库');
  });

  it('配图总体积超上限时跳过超出的那张，其余照常入库', async () => {
    const nearLimit = makePngBytes(1900 * 1024);
    const fiveImages = Array.from({ length: 5 }, (_, i) => ({
      index: i + 1,
      prompt: `p${i + 1}`,
      size: '1024x1024',
      status: 'succeeded' as const,
      feishuImgKey: `fk_vol_${i + 1}`,
      retryCount: 0,
    }));
    const bot = createFakeBot({
      imageResources: Object.fromEntries(
        fiveImages.map((img) => [img.feishuImgKey!, nearLimit])
      ),
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb({ images: fiveImages });
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_volume' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    // 单张 1.9MB：前 4 张共 7.6MB 仍在 8MB 内，第 5 张超出总量上限被跳过
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toHaveLength(4);
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('**配图**：4 张');
    expect(card).toContain('另有 1 张配图未入库');
  });

  it('一张配图都没入库时绿卡写明「仅存入文字」，不谎报有图', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: Buffer.from('x'), fk_2: Buffer.from('y') },
    });
    const { fakeDb, createdDocs } = makeSaveFakeDb();
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_none' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toBeUndefined();
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).toContain('仅存入文字');
    expect(card).toContain('2 张配图未入库');
    expect(card).not.toContain('**配图**：');
  });

  it('产出没有配图时按纯文字入库，绿卡不出现配图行', async () => {
    const bot = createFakeBot();
    const { fakeDb, createdDocs } = makeSaveFakeDb({ images: [] });
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_textonly' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    expect(createdDocs).toHaveLength(1);
    expect(
      (createdDocs[0].metadata as { storedAssetKeys?: string[] }).storedAssetKeys
    ).toBeUndefined();
    const card = JSON.stringify(bot.patchedCards[0]?.card);
    expect(card).not.toContain('配图');
  });

  it('图注保留生图提示词，超长时截断', async () => {
    const longPrompt = '长'.repeat(260);
    const bot = createFakeBot({
      imageResources: { fk_1: makePngBytes(), fk_2: makePngBytes() },
    });
    const { fakeDb } = makeSaveFakeDb({
      images: [
        {
          index: 1,
          prompt: longPrompt,
          size: '1024x1024',
          status: 'succeeded',
          feishuImgKey: 'fk_1',
          retryCount: 0,
        },
        {
          index: 2,
          prompt: '短提示词',
          size: '1024x1024',
          status: 'succeeded',
          feishuImgKey: 'fk_2',
          retryCount: 0,
        },
      ],
    });
    const storage = makeFakeStorage();

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({ combinedText: '存一下', primaryMessageId: 'om_img_caption' }),
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: ragIndexer },
    });

    const uploadCalls = (storage.upload as unknown as { mock: { calls: unknown[][] } }).mock
      .calls;
    const markdown = uploadCalls
      .map((call) => call[1])
      .filter((data): data is Buffer => Buffer.isBuffer(data))
      .map((data) => data.toString('utf8'))
      .find((text) => text.includes('## 配图'));
    expect(markdown).toContain('生图提示词：短提示词');
    // 超长提示词被截断到 200 字并以省略号收尾
    expect(markdown).toContain(`生图提示词：${'长'.repeat(199)}…`);
  });

  it('跨库迁移后绿卡仍写明配图张数', async () => {
    const bot = createFakeBot();
    const { fakeDb } = makeSaveFakeDb({
      ingestAnchor: {
        externalMessageId: 'om_ingest_card',
        docId: 'doc-move-1',
        payloadMeta: {
          kbName: '默认库',
          documentName: '带图产出.md',
          chunkCount: 2,
          storedImageCount: 2,
          omittedImageCount: 1,
        },
      },
    });

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: makeBundle({
        parentId: 'om_ingest_card',
        combinedText: '移到竞品库',
        primaryMessageId: 'om_move',
      }),
      api: bot.api,
      deps: { db: fakeDb, storage: makeFakeStorage(), processRagIndexFn: ragIndexer },
    });

    const card = JSON.stringify(bot.patchedCards[0]?.card ?? '');
    expect(card).toContain('**配图**：2 张');
    expect(card).toContain('另有 1 张配图未入库');
    expect(bot.repliedTexts[0]?.text ?? '').toContain('迁移到《竞品库》');
  });

  it('工单 11: 快捷入库重复触发同一消息幂等复用已有结果，保留配图张数与版本标识', async () => {
    const bot = createFakeBot({
      imageResources: { fk_1: makePngBytes() },
    });
    const docs = new Map<string, Record<string, unknown>>();
    const intents = new Map<string, Record<string, unknown>>();
    const versions = new Map<string, Record<string, unknown>>();
    const processRagFn = vi.fn(async (job: { documentId: string; version: number }) => {
      const doc = docs.get(job.documentId);
      if (doc) {
        doc.status = 'ready';
        doc.servingVersion = job.version;
        doc.servingChunkCount = 2;
      }
      const intent = intents.get(`${job.documentId}:${job.version}`);
      if (intent) intent.deliveryStage = 'ready';
      return {
        success: true,
        documentId: job.documentId,
        version: job.version,
        chunkCount: 2,
      };
    });

    const txClient = {
      knowledgeBase: {
        findFirst: vi.fn(async () => ({ id: 'kb-default', name: '默认库', status: 'active' })),
      },
      document: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          const id = `doc-sc-${docs.size + 1}`;
          const row = { id, version: 1, servingVersion: null, deletedAt: null, ...args.data };
          docs.set(id, row);
          return row;
        }),
        update: vi.fn(async () => ({})),
      },
      documentVersion: {
        upsert: vi.fn(async (args: { create: Record<string, unknown> }) => {
          versions.set(`${args.create.documentId}:${args.create.version}`, args.create);
          return args.create;
        }),
      },
      documentDispatchIntent: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          intents.set(`${args.data.documentId}:${args.data.documentVersion}`, args.data);
          return args.data;
        }),
      },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-default', name: '默认库', _count: { documents: docs.size } }]),
        findFirst: vi.fn(async () => ({ id: 'kb-default', name: '默认库', status: 'active' })),
      },
      channelMessage: {
        findFirst: vi.fn(async () => ({
          content: '带图快捷定稿正文',
          artifacts: [],
        })),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anc-sc-idem',
          userId: 'user-owner',
          channelType: 'feishu',
          externalMessageId: 'om_res_card_sc',
          externalChatId: 'oc_p2p_1',
          anchorType: 'chat_result',
          conversationId: 'conv-sc',
          channelMessageId: 'cm-sc',
          payloadMeta: {
            shortTitle: '带图定稿',
            copyText: '带图快捷定稿正文',
            generatedImages: [
              {
                index: 1,
                prompt: '极简插画',
                size: '1024x1024',
                status: 'succeeded',
                feishuImgKey: 'fk_1',
                retryCount: 0,
              },
            ],
          },
        })),
        upsert: vi.fn(async () => ({})),
      },
      document: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async (args: { where: { id: string } }) => docs.get(args.where.id) ?? null),
        create: txClient.document.create,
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
                return { ...intent, document: docs.get(String(intent.documentId)) ?? null };
              }
            }
            return null;
          }
        ),
      },
      userChannelBinding: {
        update: vi.fn(async () => makeBinding()),
      },
    } as unknown as ChannelDbClient;

    const storage = makeFakeStorage();
    const bundle = makeBundle({
      parentId: 'om_res_card_sc',
      combinedText: '存一下',
      primaryMessageId: 'om_sc_idem_1',
    });

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle,
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: processRagFn },
    });
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle,
      api: bot.api,
      deps: { db: fakeDb, storage, processRagIndexFn: processRagFn },
    });

    expect(docs.size).toBe(1);
    expect(processRagFn).toHaveBeenCalledTimes(1);
    const secondCardJson = JSON.stringify(bot.patchedCards.at(-1)?.card);
    expect(secondCardJson).toContain('**版本**：v1');
    expect(secondCardJson).toContain('**配图**：1 张');
  });
});
