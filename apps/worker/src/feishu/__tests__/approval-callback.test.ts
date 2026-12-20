import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, UserChannelBinding } from '@repo/db';
import type { FeishuInternalExecuteStreamEvent } from '@repo/shared';
import { dispatchFeishuBundle } from '../dispatcher';
import { FeishuGatewayManager } from '../gateway-manager';
import { handleFeishuApprovalCardCallback } from '../approval-service';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function makeBinding(overrides: Partial<UserChannelBinding> = {}): UserChannelBinding {
  return {
    id: 'bind-apv-1',
    userId: 'user-owner',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_apv_1',
    encryptedAppSecret: 'enc-sec',
    status: 'connected',
    disconnectReason: null,
    defaultKbId: 'kb-1',
    p2pPlainTextBubble: false,
    lastSyncAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeNdjsonResponse(events: FeishuInternalExecuteStreamEvent[]): Response {
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  return new Response(text, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

function createFakeBot() {
  const sentCards: Array<{ chatId: string; card: unknown }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const repliedTexts: Array<{ messageId: string; text: string }> = [];
  const sentTexts: Array<{ receiveId: string; text: string }> = [];

  const api: FeishuBotApi = {
    async addReaction() {},
    async replyCard() {
      return { messageId: 'om_reply_card' };
    },
    async sendCardToChat(chatId, card) {
      const id = `om_next_card_${sentCards.length + 1}`;
      sentCards.push({ chatId, card });
      return { messageId: id };
    },
    async patchCard(messageId, card) {
      patchedCards.push({ messageId, card });
    },
    async sendText(_type, receiveId, text) {
      sentTexts.push({ receiveId, text });
      return { messageId: 'om_sent_txt' };
    },
    async replyText(messageId, text) {
      repliedTexts.push({ messageId, text });
      return { messageId: `om_replied_${repliedTexts.length}` };
    },
    async sendImage() {
      return { messageId: 'om_img' };
    },
    async downloadMessageResource() {
      return { buffer: Buffer.from('bytes'), contentType: 'image/png' };
    },
    async uploadImage() {
      return 'fk_img_1';
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, sentCards, patchedCards, repliedTexts, sentTexts };
}

function createMemoryAnchorDb(
  initialAnchor: {
    id: string;
    userId: string;
    channelType: string;
    externalMessageId: string;
    externalChatId: string;
    anchorType: string;
    conversationId: string | null;
    docId?: string | null;
    payloadMeta: Record<string, unknown>;
  },
  options: { docMetadata?: Record<string, unknown> } = {}
) {
  const anchors = new Map<string, typeof initialAnchor>([
    [initialAnchor.externalMessageId, initialAnchor],
  ]);
  const appendedTurns: Array<Record<string, unknown>> = [];
  const softDeletedDocs: Array<{ id: string; deletedAt: unknown }> = [];

  const db = {
    knowledgeBase: { findMany: vi.fn(async () => []) },
    document: {
      findFirst: vi.fn(async (args: { where?: { id?: string } }) => {
        // 软删后 deletedAt 非空，按未删除条件查不到
        if (softDeletedDocs.length > 0) return null;
        if (args?.where?.id !== 'doc-undo-1') return null;
        return {
          id: 'doc-undo-1',
          name: '定稿.md',
          knowledgeBaseId: 'kb-1',
          sourceType: 'file',
          storageKey: 'docs/user-owner/feishu-md-1/v1/content.md',
          metadata: options.docMetadata ?? {},
          knowledgeBase: { name: '默认库' },
        };
      }),
      update: vi.fn(async (args: { where: { id: string }; data: { deletedAt?: unknown } }) => {
        softDeletedDocs.push({ id: args.where.id, deletedAt: args.data.deletedAt });
        return { id: args.where.id };
      }),
    },
    channelSessionAnchor: {
      findFirst: vi.fn(async (args: { where: Record<string, any> }) => {
        const item = args.where.externalMessageId
          ? anchors.get(args.where.externalMessageId)
          : [...anchors.values()].find((anchor) => anchor.id === args.where.id);
        if (!item || item.userId !== args.where.userId) return null;
        return item;
      }),
      update: vi.fn(async (args: { where: { id: string }; data: { anchorType?: string } }) => {
        const item = [...anchors.values()].find((anchor) => anchor.id === args.where.id);
        if (item && args.data.anchorType) item.anchorType = args.data.anchorType;
        return item ?? {};
      }),
      updateMany: vi.fn(
        async (args: {
          where: {
            userId: string;
            channelType: string;
            externalMessageId: string;
            anchorType: { in: string[] };
          };
          data: { anchorType: string; payloadMeta?: Record<string, unknown> };
        }) => {
          const item = anchors.get(args.where.externalMessageId);
          if (
            !item ||
            item.userId !== args.where.userId ||
            !args.where.anchorType.in.includes(item.anchorType)
          ) {
            return { count: 0 };
          }
          item.anchorType = args.data.anchorType;
          if (args.data.payloadMeta !== undefined) {
            item.payloadMeta = args.data.payloadMeta;
          }
          return { count: 1 };
        }
      ),
      upsert: vi.fn(
        async (args: {
          where: { channelType_externalMessageId: { externalMessageId: string } };
          create: typeof initialAnchor;
        }) => {
          const id = args.where.channelType_externalMessageId.externalMessageId;
          anchors.set(id, { ...args.create, id: `anc_${anchors.size + 1}` });
          return anchors.get(id);
        }
      ),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        channelConversation: {
          findFirst: vi.fn(async () => ({ id: initialAnchor.conversationId, version: 1 })),
          update: vi.fn(async () => ({ id: initialAnchor.conversationId, version: 2 })),
        },
        channelMessage: {
          count: vi.fn(async () => 1),
          create: vi.fn(async (args: { data: Record<string, unknown> }) => {
            appendedTurns.push(args.data);
            return { id: `cm_${appendedTurns.length}`, ...args.data };
          }),
        },
      })
    ),
  } as unknown as ChannelDbClient;

  return { db, anchors, appendedTurns, softDeletedDocs };
}

function makePendingMeta(expiresOffsetMs = 600_000) {
  return {
    shortTitle: '飞书群播报',
    approvalScope: 'feishu:conv-apv-1',
    resumeUserPrompt: '把汇报发给群机器人',
    userDisplayText: '把汇报发给群机器人',
    chatType: 'p2p',
    approval: {
      callId: 'call_apv_1',
      toolName: 'wh_feishu_group',
      toolDisplayName: '飞书群播报',
      host: 'open.feishu.cn',
      params: { msg_type: 'text', content: '{"text":"今日进展"}' },
      token: 'sig_apv_1',
      expiresAt: Date.now() + expiresOffsetMs,
    },
  };
}

describe('Phase 2A：飞书卡片回调底座（card.action.trigger）与远程审批状态机', () => {
  it('WSClient EventDispatcher 注册 card.action.trigger，拦截非属主，批准同步回蓝卡并异步完成 Fast Finish 绿卡且擦除 token', async () => {
    const bot = createFakeBot();
    const { db, anchors } = createMemoryAnchorDb({
      id: 'anc-1',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_card_apv_1',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-apv-1',
      payloadMeta: makePendingMeta(),
    });

    const redisKv = new Map<string, string>();
    const fakeRedis = {
      get: vi.fn(async (k: string) => redisKv.get(k) ?? null),
      set: vi.fn(async (k: string, v: string, ...args: unknown[]) => {
        if (args.includes('NX') && redisKv.has(k)) return null;
        redisKv.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (k: string) => {
        redisKv.delete(k);
        return 1;
      }),
      incrby: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
    };

    const scheduledTasks: Array<() => Promise<void>> = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        approvalScope?: string;
        approvalResume?: { token?: string; callId?: string };
      };
      expect(body.approvalScope).toBe('feishu:conv-apv-1');
      expect(body.approvalResume?.token).toBe('sig_apv_1');
      expect(body.approvalResume?.callId).toBe('call_apv_1');
      return makeNdjsonResponse([
        {
          type: 'completed',
          conversationId: 'conv-apv-1',
          channelMessageId: 'cm-fast-1',
          versionNumber: 2,
          copyText: '已执行「飞书群播报」：消息推送成功',
          cleanBubbleText: '已执行「飞书群播报」：消息推送成功',
          images: [],
          citations: [],
          outcome: 'success',
          approvalExecution: {
            callId: 'call_apv_1',
            toolName: 'wh_feishu_group',
            toolDisplayName: '飞书群播报',
            host: 'open.feishu.cn',
            status: 'success',
            summary: '消息推送成功',
            durationMs: 420,
            fastFinish: true,
          },
        },
      ]);
    });

    const capturedDispatchers: Array<{
      handles?: Map<string, (data: unknown) => Promise<unknown>>;
    }> = [];
    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [makeBinding()],
      decryptSecretFn: (s) => s,
      createBotApiFn: () => bot.api,
      createWsClientFn: () => ({
        start: async ({ eventDispatcher }) => {
          capturedDispatchers.push(
            eventDispatcher as { handles?: Map<string, (data: unknown) => Promise<unknown>> }
          );
        },
        close: async () => {},
      }),
      redis: fakeRedis,
      approvalDeps: {
        db,
        redis: fakeRedis,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-apv',
        publicBaseUrl: 'https://www.chunfen.ink',
        inMemoryLocks: new Set(),
        scheduleAsyncExecutionFn: (task) => {
          scheduledTasks.push(task);
        },
      },
    });

    await manager.start();
    const cardHandler = capturedDispatchers[0]?.handles?.get('card.action.trigger');
    expect(typeof cardHandler).toBe('function');

    // 1. 非绑定属主点击被拒绝
    const strangerResp = (await cardHandler!({
      context: { open_message_id: 'om_card_apv_1', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_stranger' },
      action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
    })) as { toast?: { type: string; content: string } };
    expect(strangerResp.toast?.type).toBe('error');
    expect(strangerResp.toast?.content).toContain('仅绑定账号本人');

    // 2. 属主点击批准：3 秒内同步返回 toast + raw 执行中蓝卡
    const approveResp = (await cardHandler!({
      context: { open_message_id: 'om_card_apv_1', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
    })) as { toast?: { content: string }; card?: { type: string; data: { header: { template: string } } } };

    expect(approveResp.toast?.content).toContain('正在执行');
    expect(approveResp.card?.type).toBe('raw');
    expect(approveResp.card?.data.header.template).toBe('blue');
    expect(anchors.get('om_card_apv_1')?.anchorType).toBe('approval_executing');

    // 3. 执行中双击防护：再次点击立即提示正在执行且不重复入队
    const dupResp = (await cardHandler!({
      context: { open_message_id: 'om_card_apv_1', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
    })) as { toast?: { content: string } };
    expect(dupResp.toast?.content).toContain('正在执行中');
    expect(scheduledTasks).toHaveLength(1);

    // 4. 运行异步恢复任务：patch 原卡为绿卡并彻底擦除 token
    await scheduledTasks[0]!();
    expect(bot.patchedCards).toHaveLength(1);
    const patchedStr = JSON.stringify(bot.patchedCards[0]?.card);
    expect(patchedStr).toContain('已执行');
    expect(patchedStr).toContain('消息推送成功');
    expect(patchedStr).toContain('https://www.chunfen.ink/chat?historyId=conv-apv-1');

    const finalAnchor = anchors.get('om_card_apv_1');
    expect(finalAnchor?.anchorType).toBe('approval_executed');
    expect((finalAnchor?.payloadMeta?.approval as Record<string, unknown>)?.token).toBeUndefined();

    await manager.stop();
  });

  it('拒绝分支零消耗同步返回灰卡并写会话留痕；过期审批自动失效并擦除 token', async () => {
    const bot = createFakeBot();
    const { db, anchors, appendedTurns } = createMemoryAnchorDb({
      id: 'anc-rej',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_card_rej',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-rej-1',
      payloadMeta: makePendingMeta(),
    });

    const rejectRes = await handleFeishuApprovalCardCallback({
      binding: makeBinding(),
      rawEvent: {
        context: { open_message_id: 'om_card_rej', open_chat_id: 'oc_p2p_1' },
        operator: { open_id: 'ou_owner' },
        action: { value: { v: 1, kind: 'approval', decision: 'reject', callId: 'call_apv_1' } },
      },
      api: bot.api,
      deps: { db, inMemoryLocks: new Set() },
    });

    expect(rejectRes.toast?.content).toContain('已拒绝');
    expect(rejectRes.card?.type).toBe('raw');
    expect(rejectRes.card?.data.header.template).toBe('grey');
    expect(anchors.get('om_card_rej')?.anchorType).toBe('approval_rejected');
    expect(
      (anchors.get('om_card_rej')?.payloadMeta?.approval as Record<string, unknown>)?.token
    ).toBeUndefined();
    expect(appendedTurns[0]?.content).toContain('用户拒绝了执行');

    // 超时 10 分钟后触发审批 -> 迁移为 approval_expired 灰卡并擦除 token
    const expDb = createMemoryAnchorDb({
      id: 'anc-exp',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_card_exp',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-exp-1',
      payloadMeta: makePendingMeta(-10_000),
    });

    const expRes = await handleFeishuApprovalCardCallback({
      binding: makeBinding(),
      rawEvent: {
        context: { open_message_id: 'om_card_exp', open_chat_id: 'oc_p2p_1' },
        operator: { open_id: 'ou_owner' },
        action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
      },
      api: bot.api,
      deps: { db: expDb.db, inMemoryLocks: new Set() },
    });
    expect(expRes.toast?.type).toBe('warning');
    expect(expRes.card?.data.header.template).toBe('grey');
    expect(expDb.anchors.get('om_card_exp')?.anchorType).toBe('approval_expired');
    expect(
      (expDb.anchors.get('om_card_exp')?.payloadMeta?.approval as Record<string, unknown>)?.token
    ).toBeUndefined();
  });

  it('402 余额不足可重试错误未过期时退回 pending 保留按钮与 token；支持多步二次审批新卡链式推送', async () => {
    // 1. 402 余额不足 -> 退回 approval_pending 保留按钮与 token
    const bot1 = createFakeBot();
    const mem1 = createMemoryAnchorDb({
      id: 'anc-402',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_402',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-402',
      payloadMeta: makePendingMeta(300_000),
    });
    const tasks1: Array<() => Promise<void>> = [];

    await handleFeishuApprovalCardCallback({
      binding: makeBinding(),
      rawEvent: {
        context: { open_message_id: 'om_402', open_chat_id: 'oc_p2p_1' },
        operator: { open_id: 'ou_owner' },
        action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
      },
      api: bot1.api,
      deps: {
        db: mem1.db,
        inMemoryLocks: new Set(),
        fetchFn: vi.fn(async () =>
          new Response(JSON.stringify({ code: 'QUOTA_INSUFFICIENT', error: '额度不足请先充值' }), {
            status: 402,
          })
        ) as unknown as typeof fetch,
        scheduleAsyncExecutionFn: (t) => {
          tasks1.push(t);
        },
      },
    });
    await tasks1[0]!();
    expect(mem1.anchors.get('om_402')?.anchorType).toBe('approval_pending');
    expect((mem1.anchors.get('om_402')?.payloadMeta?.approval as { token?: string })?.token).toBe(
      'sig_apv_1'
    );
    expect(JSON.stringify(bot1.patchedCards[0]?.card)).toContain('额度不足请先充值');
    expect(JSON.stringify(bot1.patchedCards[0]?.card)).toContain('approval_approve');

    // 2. 多步恢复触发二次审批：原卡转绿卡 + 下发新待审批卡并落库新锚点
    const bot2 = createFakeBot();
    const mem2 = createMemoryAnchorDb({
      id: 'anc-chain',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_chain_1',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-chain-1',
      payloadMeta: makePendingMeta(300_000),
    });
    const tasks2: Array<() => Promise<void>> = [];

    await handleFeishuApprovalCardCallback({
      binding: makeBinding(),
      rawEvent: {
        context: { open_message_id: 'om_chain_1', open_chat_id: 'oc_p2p_1' },
        operator: { open_id: 'ou_owner' },
        action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
      },
      api: bot2.api,
      deps: {
        db: mem2.db,
        inMemoryLocks: new Set(),
        fetchFn: vi.fn(async () =>
          makeNdjsonResponse([
            {
              type: 'approval_required',
              conversationId: 'conv-chain-1',
              approvalScope: 'feishu:conv-chain-1',
              approval: {
                callId: 'call_apv_2',
                toolName: 'mcp_notion_create',
                toolDisplayName: 'Notion 写入',
                serverName: 'Notion',
                host: 'api.notion.com',
                params: { title: '发布记录' },
                token: 'sig_apv_step2',
                expiresAt: Date.now() + 600_000,
              },
            },
          ])
        ) as unknown as typeof fetch,
        scheduleAsyncExecutionFn: (t) => {
          tasks2.push(t);
        },
      },
    });
    await tasks2[0]!();
    expect(mem2.anchors.get('om_chain_1')?.anchorType).toBe('approval_executed');
    expect(bot2.sentCards).toHaveLength(1);
    expect(JSON.stringify(bot2.sentCards[0]?.card)).toContain('Notion 写入');
    expect(mem2.anchors.get('om_next_card_1')?.anchorType).toBe('approval_pending');
  });

  it('文字回复兜底通道：引用审批卡回复「批准」触发执行且完成后阻断重复回复', async () => {
    const bot = createFakeBot();
    const { db, anchors } = createMemoryAnchorDb({
      id: 'anc-txt',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_card_txt_1',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-txt-1',
      payloadMeta: makePendingMeta(),
    });

    const mockFetch = vi.fn(async () =>
      makeNdjsonResponse([
        {
          type: 'completed',
          conversationId: 'conv-txt-1',
          channelMessageId: 'cm-txt-1',
          versionNumber: 2,
          copyText: '已完成执行',
          cleanBubbleText: '已完成执行',
          images: [],
          citations: [],
          outcome: 'success',
          approvalExecution: {
            callId: 'call_apv_1',
            toolName: 'wh_feishu_group',
            toolDisplayName: '飞书群播报',
            status: 'success',
            summary: '文字兜底推送成功',
            fastFinish: true,
          },
        },
      ])
    );

    const bundle: FeishuMessageBundle = {
      bundleId: 'b-txt-apv',
      chatId: 'oc_p2p_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      parentId: 'om_card_txt_1',
      messages: [],
      combinedText: '批准',
      urls: [],
      hasFile: false,
      fileMessages: [],
      imageMessages: [],
      hasMergeForward: false,
      mergeForwardMessageIds: [],
      hasAudio: false,
      primaryMessageId: 'om_user_approve_1',
    };

    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle,
      api: bot.api,
      deps: {
        db,
        fetchFn: mockFetch as unknown as typeof fetch,
        webInternalUrl: 'http://web:3000',
        internalSecret: 'sec-txt',
        inMemoryLocks: new Set(),
      },
    });

    expect(anchors.get('om_card_txt_1')?.anchorType).toBe('approval_executed');
    expect(bot.patchedCards).toHaveLength(2);
    expect(JSON.stringify(bot.patchedCards[1]?.card)).toContain('文字兜底推送成功');

    // 终态后再次文字回复「批准」直接友好提示已处理，不再打内网接口
    await dispatchFeishuBundle({
      binding: makeBinding(),
      bundle: { ...bundle, primaryMessageId: 'om_user_approve_2' },
      api: bot.api,
      deps: {
        db,
        fetchFn: mockFetch as unknown as typeof fetch,
        inMemoryLocks: new Set(),
      },
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(bot.repliedTexts[0]?.text).toContain('已处理或已失效');
  });

  it('手动接入留空 Open ID 在数据库补齐后按钮回调自动刷新属主并放行，且支持 5xx 瞬态错误退回待审批', async () => {
    const bot = createFakeBot();
    const { db, anchors } = createMemoryAnchorDb({
      id: 'anc-lazy-owner',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_lazy_owner',
      externalChatId: 'oc_p2p_1',
      anchorType: 'approval_pending',
      conversationId: 'conv-lazy-owner',
      payloadMeta: makePendingMeta(300_000),
    });
    const tasks: Array<() => Promise<void>> = [];

    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [makeBinding({ externalUserId: null })],
      findBindingById: async () => makeBinding({ externalUserId: 'ou_owner' }),
      decryptSecretFn: (s) => s,
      createBotApiFn: () => bot.api,
      createWsClientFn: () => ({
        start: async () => {},
        close: async () => {},
      }),
      approvalDeps: {
        db,
        inMemoryLocks: new Set(),
        fetchFn: vi.fn(async () => new Response('Bad Gateway', { status: 502 })) as unknown as typeof fetch,
        scheduleAsyncExecutionFn: (t) => {
          tasks.push(t);
        },
      },
    });

    await manager.start();
    const res = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_lazy_owner', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'approval', decision: 'approve', callId: 'call_apv_1' } },
    });

    expect(res.toast?.content).toContain('正在执行');
    expect(anchors.get('om_lazy_owner')?.anchorType).toBe('approval_executing');
    await tasks[0]!();
    // 502 瞬态错误未过期时退回 approval_pending 保留按钮与凭证
    expect(anchors.get('om_lazy_owner')?.anchorType).toBe('approval_pending');
    expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('HTTP 502');
    await manager.stop();
  });

  it('入库绿卡「撤回」按钮回调：拦截非属主，属主撤回软删文档并翻锚点改灰原卡，连点幂等', async () => {
    const bot = createFakeBot();
    const { db, anchors, softDeletedDocs } = createMemoryAnchorDb({
      id: 'anc-undo-1',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_undo_card',
      externalChatId: 'oc_p2p_1',
      anchorType: 'ingest_success',
      conversationId: null,
      docId: 'doc-undo-1',
      payloadMeta: { kbName: '默认库', documentName: '定稿.md', chunkCount: 2 },
    });

    const storage = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(async () => Buffer.from('md')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [makeBinding()],
      decryptSecretFn: (s) => s,
      createBotApiFn: () => bot.api,
      createWsClientFn: () => ({
        start: async () => {},
        close: async () => {},
      }),
      correctionDeps: { db, storage },
    });
    await manager.start();

    // 1. 非属主点击 → 拒绝，不动文档
    const denied = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_undo_card', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_other' },
      action: { value: { v: 1, kind: 'ingest_undo' } },
    });
    expect(denied.toast?.type).toBe('warning');
    expect(denied.toast?.content).toContain('仅绑定账号本人');
    expect(softDeletedDocs).toHaveLength(0);

    // 2. 属主点击 → 撤回成功，文档软删、锚点翻已撤回、原卡改灰
    const ok = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_undo_card', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'ingest_undo' } },
    });
    expect(ok.toast?.type).toBe('success');
    expect(softDeletedDocs).toHaveLength(1);
    expect(anchors.get('om_undo_card')?.anchorType).toBe('ingest_undone');
    await vi.waitFor(() =>
      expect(JSON.stringify(bot.patchedCards[0]?.card)).toContain('已撤回入库')
    );

    // 3. 连点 → 幂等，不重复软删
    const again = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_undo_card', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'ingest_undo' } },
    });
    expect(again.toast?.content).toContain('已经撤回过');
    expect(softDeletedDocs).toHaveLength(1);

    await manager.stop();
  });

  it('撤回带配图的入库内容时，正文与配图资产一并从对象存储回收', async () => {
    const bot = createFakeBot();
    const assetKey = 'docs/user-owner/feishu-md-1/v1/assets/img-1-abcdef12.png';
    const { db, softDeletedDocs } = createMemoryAnchorDb(
      {
        id: 'anc-undo-img',
        userId: 'user-owner',
        channelType: 'feishu',
        externalMessageId: 'om_undo_img',
        externalChatId: 'oc_p2p_1',
        anchorType: 'ingest_success',
        conversationId: null,
        docId: 'doc-undo-1',
        payloadMeta: {
          kbName: '默认库',
          documentName: '定稿.md',
          chunkCount: 2,
          storedImageCount: 1,
        },
      },
      { docMetadata: { storedAssetKeys: [assetKey] } }
    );

    const storage = {
      upload: vi.fn(async (key: string) => key),
      download: vi.fn(async () => Buffer.from('md')),
      delete: vi.fn(async () => {}),
      getUrl: vi.fn(async (key: string) => key),
    };

    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [makeBinding()],
      decryptSecretFn: (s) => s,
      createBotApiFn: () => bot.api,
      createWsClientFn: () => ({
        start: async () => {},
        close: async () => {},
      }),
      correctionDeps: { db, storage },
    });
    await manager.start();

    const res = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_undo_img', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'ingest_undo' } },
    });

    expect(res.toast?.type).toBe('success');
    expect(softDeletedDocs).toHaveLength(1);
    await vi.waitFor(() => {
      const deleted = (storage.delete as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(
        (call) => call[0]
      );
      expect(deleted).toContain('docs/user-owner/feishu-md-1/v1/content.md');
      expect(deleted).toContain(assetKey);
    });

    await manager.stop();
  });

  it('撤回失败（文档已不存在）时锚点保持入库成功态，用户仍可重试，不得先落终态', async () => {
    const bot = createFakeBot();
    const { db, anchors, softDeletedDocs } = createMemoryAnchorDb({
      id: 'anc-undo-2',
      userId: 'user-owner',
      channelType: 'feishu',
      externalMessageId: 'om_undo_missing',
      externalChatId: 'oc_p2p_1',
      anchorType: 'ingest_success',
      conversationId: null,
      docId: 'doc-already-gone',
      payloadMeta: { kbName: '默认库', documentName: '缺失文档.md', chunkCount: 2 },
    });

    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [makeBinding()],
      decryptSecretFn: (s) => s,
      createBotApiFn: () => bot.api,
      createWsClientFn: () => ({
        start: async () => {},
        close: async () => {},
      }),
      correctionDeps: {
        db,
        storage: {
          upload: vi.fn(async (key: string) => key),
          download: vi.fn(async () => Buffer.from('md')),
          delete: vi.fn(async () => {}),
          getUrl: vi.fn(async (key: string) => key),
        },
      },
    });
    await manager.start();

    const res = await manager.handleCardActionEvent('bind-apv-1', {
      context: { open_message_id: 'om_undo_missing', open_chat_id: 'oc_p2p_1' },
      operator: { open_id: 'ou_owner' },
      action: { value: { v: 1, kind: 'ingest_undo' } },
    });

    expect(res.toast?.type).toBe('error');
    expect(softDeletedDocs).toHaveLength(0);
    // 关键不变量：软删失败时锚点不得被推进到终态，否则用户无法重试
    expect(anchors.get('om_undo_missing')?.anchorType).toBe('ingest_success');

    await manager.stop();
  });
});
