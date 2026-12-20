import { describe, expect, it, vi } from 'vitest';
import type { ChannelDbClient, ChannelSessionAnchor, ChannelSubscription, UserChannelBinding } from '@repo/db';
import { dispatchFeishuBundle } from '../dispatcher';
import { FeishuGatewayManager } from '../gateway-manager';
import {
  handleFeishuBriefingCardCallback,
  handleFeishuBriefingTextFeedback,
  handleFeishuSubscriptionCommand,
} from '../subscription-service';
import type { FeishuBotApi, FeishuMessageBundle } from '../types';

function makeBinding(overrides: Partial<UserChannelBinding> = {}): UserChannelBinding {
  return {
    id: 'bind-brief-1',
    userId: 'user-owner',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_brief_1',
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

function makeSub(overrides: Partial<ChannelSubscription> = {}): ChannelSubscription {
  return {
    id: 'sub-w-1',
    userId: 'user-owner',
    channelType: 'feishu',
    title: '周五项目复盘',
    prompt: '汇总本周入库资料与产出',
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

function makeTextBundle(text: string, parentId?: string | null): FeishuMessageBundle {
  return {
    bundleId: 'bnd-1',
    chatId: 'oc_p2p_1',
    chatType: 'p2p',
    senderOpenId: 'ou_owner',
    parentId: parentId ?? null,
    messages: [
      {
        eventId: 'ev-1',
        messageId: 'om_msg_1',
        parentId: parentId ?? null,
        chatId: 'oc_p2p_1',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        msgType: 'text',
        text,
        urls: [],
        imageKeys: [],
        createdAtMs: Date.now(),
      },
    ],
    combinedText: text,
    urls: [],
    hasFile: false,
    fileMessages: [],
    imageMessages: [],
    hasMergeForward: false,
    mergeForwardMessageIds: [],
    hasAudio: false,
    primaryMessageId: 'om_msg_1',
  };
}

function createFakeApi() {
  const replyCards: Array<{ messageId: string; card: unknown }> = [];
  const replyTexts: Array<{ messageId: string; text: string }> = [];
  const patchedCards: Array<{ messageId: string; card: unknown }> = [];
  const reactions: string[] = [];

  const api: FeishuBotApi = {
    async addReaction(_msgId, emoji = 'OK') {
      reactions.push(emoji);
    },
    async replyCard(messageId, card) {
      replyCards.push({ messageId, card });
      return { messageId: 'om_reply_card' };
    },
    async sendCardToChat() {
      return { messageId: 'om_chat_card' };
    },
    async patchCard(messageId, card) {
      patchedCards.push({ messageId, card });
    },
    async sendText() {
      return { messageId: 'om_txt' };
    },
    async replyText(messageId, text) {
      replyTexts.push({ messageId, text });
      return { messageId: 'om_reply_txt' };
    },
    async sendImage() {
      return { messageId: 'om_img' };
    },
    async downloadMessageResource() {
      return { buffer: Buffer.from('') };
    },
    async uploadImage() {
      return 'img_key';
    },
    async getMergeForwardChildren() {
      return [];
    },
  };

  return { api, replyCards, replyTexts, patchedCards, reactions };
}

describe('飞书 Phase 2B 自然语言订阅管理、简报卡片回调与文字兜底', () => {
  it('handleFeishuSubscriptionCommand 覆盖查看、超频拒绝、新建成功/满5条拒绝与暂停/恢复/删除/试跑', async () => {
    const binding = makeBinding();
    const { api, replyCards, replyTexts, reactions } = createFakeApi();
    const sub1 = makeSub();

    let countVal = 0;
    const txDb = {
      channelSubscription: {
        count: vi.fn(async () => countVal),
        create: vi.fn(async () => ({ ...sub1, id: 'sub-created' })),
      },
    };
    const db = {
      channelSubscription: {
        findMany: vi.fn(async () => [sub1]),
        findFirst: vi.fn(async () => sub1),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...sub1, ...data })),
        deleteMany: vi.fn(async () => ({ count: 1 })),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txDb) => Promise<unknown>) => cb(txDb)),
    } as unknown as ChannelDbClient;

    // 1. 列表卡片
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('我的订阅'),
      api,
      command: { kind: 'list' },
      deps: { db, publicBaseUrl: 'https://www.chunfen.ink' },
    });
    expect(replyCards).toHaveLength(1);
    expect(JSON.stringify(replyCards[0]!.card)).toContain('1/5');

    // 2. 高频拒绝
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('每小时推一次'),
      api,
      command: { kind: 'rejected_frequency', reason: '最小支持周期为每天 1 次' },
      deps: { db },
    });
    expect(replyTexts[0]!.text).toContain('每天 1 次');

    // 3. 创建成功与超过 5 条上限拒绝
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('每天 09:00 总结资料'),
      api,
      command: {
        kind: 'create',
        title: '每日总结',
        prompt: '总结资料',
        frequency: 'daily',
        dayOfWeek: null,
        hour: 9,
        minute: 0,
      },
      deps: { db, briefingNowFn: () => new Date('2026-12-18T00:00:00.000Z') },
    });
    expect(replyCards).toHaveLength(2);
    expect(JSON.stringify(replyCards[1]!.card)).toContain('已开启定时简报');

    countVal = 5;
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('每天 10:00 再建一条'),
      api,
      command: {
        kind: 'create',
        title: '第 6 条',
        prompt: '超限指令',
        frequency: 'daily',
        dayOfWeek: null,
        hour: 10,
        minute: 0,
      },
      deps: { db },
    });
    expect(replyTexts.at(-1)!.text).toContain('最多同时保留 5 条');

    // 4. 暂停、恢复、立即试跑与删除
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('暂停订阅 第1个'),
      api,
      command: { kind: 'pause', targetQuery: '第1个', targetIndex: 1 },
      deps: { db },
    });
    expect(replyTexts.at(-1)!.text).toContain('已暂停定时简报');

    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('恢复订阅 周五'),
      api,
      command: { kind: 'resume', targetQuery: '周五', targetIndex: null },
      deps: { db },
    });
    expect(replyTexts.at(-1)!.text).toContain('已恢复定时简报');

    const fetchRun = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('立即执行订阅 第1个'),
      api,
      command: { kind: 'run_now', targetQuery: '第1个', targetIndex: 1 },
      deps: {
        db,
        fetchFn: fetchRun as unknown as typeof fetch,
        webInternalUrl: 'http://127.0.0.1:3030',
        internalSecret: 'sec-1',
      },
    });
    expect(fetchRun).toHaveBeenCalledTimes(1);
    expect(reactions).toContain('OK');

    await handleFeishuSubscriptionCommand({
      binding,
      bundle: makeTextBundle('删除订阅 第1个'),
      api,
      command: { kind: 'delete', targetQuery: '第1个', targetIndex: 1 },
      deps: { db },
    });
    expect(replyTexts.at(-1)!.text).toContain('已删除定时简报');
  });

  it('handleFeishuBriefingCardCallback 与文字兜底校验属主权限、CAS 防重与反馈卡片替换', async () => {
    const binding = makeBinding();
    const sub = makeSub();
    const { api, patchedCards, replyTexts } = createFakeApi();

    let anchorType: ChannelSessionAnchor['anchorType'] = 'briefing_delivered';
    const anchorRow: ChannelSessionAnchor = {
      id: 'anc-brief-1',
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: 'om_brief_card_1',
      externalChatId: 'oc_p2p_1',
      anchorType,
      conversationId: 'conv-b1',
      channelMessageId: 'cm-b1',
      kbId: null,
      docId: null,
      sourceUrl: null,
      payloadMeta: {
        subscriptionId: sub.id,
        subscriptionTitle: sub.title,
        scheduleLabel: '每周五 17:00',
        copyText: '本周共新增 5 篇资料',
        images: [],
        citations: [],
        conversationId: 'conv-b1',
        outcome: 'success',
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const db = {
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({ ...anchorRow, anchorType })),
        updateMany: vi.fn(async ({ data }: { data: { anchorType: ChannelSessionAnchor['anchorType'] } }) => {
          if (anchorType !== 'briefing_delivered') return { count: 0 };
          anchorType = data.anchorType;
          return { count: 1 };
        }),
      },
      channelSubscription: {
        findFirst: vi.fn(async ({ where }: { where: { id?: string; userId?: string } }) =>
          where?.id === sub.id && where?.userId === binding.userId ? sub : null
        ),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...sub,
          helpfulCount: data.helpfulCount ? 1 : 0,
        })),
      },
    } as unknown as ChannelDbClient;

    // 1. 非属主与 Fail-Closed 拦截（操作者缺失 / 绑定尚未写入 externalUserId 均必须拒绝）
    const nonOwner = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_other_user' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(nonOwner.toast?.type).toBe('warning');

    const missingOperator = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(missingOperator.toast?.type).toBe('warning');

    const unboundOwner = await handleFeishuBriefingCardCallback({
      binding: makeBinding({ externalUserId: null }),
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(unboundOwner.toast?.type).toBe('warning');

    const whitespaceOwner = await handleFeishuBriefingCardCallback({
      binding: makeBinding({ externalUserId: '   ' }),
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(whitespaceOwner.toast?.type).toBe('warning');

    // 1b. 缺失 open_message_id、锚点不存在、非简报锚点态或跨订阅篡改，均不得消耗 CAS 锚点或写订阅表
    const missingMsgId = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(missingMsgId.toast?.type).toBe('error');

    const findFirstOrig = db.channelSessionAnchor.findFirst;
    (db.channelSessionAnchor.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const missingAnchor = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_missing_anchor' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(missingAnchor.toast?.type).toBe('warning');

    // 跨订阅越权篡改（回调载荷携带 sub-other，而锚点属于 sub-w-1）：必须在 CAS 之前拒绝
    const tamperedSubRes = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'pause', subscriptionId: 'sub-other' } },
      },
      api,
      deps: { db },
    });
    expect(tamperedSubRes.toast?.type).toBe('error');
    expect(tamperedSubRes.toast?.content).toContain('不匹配');

    // 非简报锚点类型（如 chat_result / approval_pending）拦截
    anchorType = 'chat_result';
    const wrongAnchorChat = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(wrongAnchorChat.toast?.type).toBe('warning');

    anchorType = 'approval_pending';
    const wrongAnchorApproval = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(wrongAnchorApproval.toast?.type).toBe('warning');

    // 以上全部负向拦截均未触达锚点 CAS 更新与订阅写库
    expect(db.channelSessionAnchor.updateMany).not.toHaveBeenCalled();
    expect(db.channelSubscription.update).not.toHaveBeenCalled();

    // CAS 并发竞争失败路径（findFirst 读到 briefing_delivered，但 updateMany 返回 count=0）
    anchorType = 'briefing_delivered';
    db.channelSessionAnchor.findFirst = findFirstOrig;
    (db.channelSessionAnchor.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      count: 0,
    });
    const raceLostRes = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(raceLostRes.toast?.type).toBe('info');
    expect(db.channelSubscription.update).not.toHaveBeenCalled();

    // 2. 属主点击「👍 有帮助」成功替换卡片并记录计数
    const okRes = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'helpful', subscriptionId: sub.id } },
      },
      api,
      deps: { db, publicBaseUrl: 'https://www.chunfen.ink' },
    });
    expect(okRes.toast?.type).toBe('success');
    expect(okRes.card?.type).toBe('raw');
    expect(JSON.stringify(okRes.card?.data)).toContain('已记录反馈：有帮助');
    expect(JSON.stringify(okRes.card?.data)).not.toContain('briefing_helpful');

    // 3. 重复点击与文字兜底均触发幂等防重提示
    const dupRes = await handleFeishuBriefingCardCallback({
      binding,
      rawEvent: {
        operator: { open_id: 'ou_owner' },
        context: { open_message_id: 'om_brief_card_1' },
        action: { value: { v: 1, kind: 'briefing', action: 'noise', subscriptionId: sub.id } },
      },
      api,
      deps: { db },
    });
    expect(dupRes.toast?.type).toBe('info');

    // 4. 重置状态后验证文字兜底「暂停订阅」更新原卡片 + 回复文本
    anchorType = 'briefing_delivered';
    await handleFeishuBriefingTextFeedback({
      binding,
      bundle: makeTextBundle('暂停订阅', 'om_brief_card_1'),
      action: 'pause',
      anchorExternalMessageId: 'om_brief_card_1',
      api,
      deps: { db },
    });
    expect(patchedCards).toHaveLength(1);
    expect(JSON.stringify(patchedCards[0]!.card)).toContain('已暂停该定时订阅');
    expect(replyTexts.at(-1)!.text).toContain('已暂停定时简报');
  });

  it('dispatchFeishuBundle 与 FeishuGatewayManager 正确分流 R13 订阅指令与 kind=briefing 卡片回调', async () => {
    const binding = makeBinding();
    const { api, replyCards, patchedCards, replyTexts } = createFakeApi();
    const sub = makeSub();

    let anchorType: ChannelSessionAnchor['anchorType'] = 'briefing_delivered';
    const db = {
      knowledgeBase: {
        findMany: vi.fn(async () => [{ id: 'kb-1', name: '默认库', _count: { documents: 2 } }]),
      },
      channelSubscription: {
        findMany: vi.fn(async () => [sub]),
        findFirst: vi.fn(async () => sub),
        update: vi.fn(async () => ({ ...sub, helpfulCount: 1 })),
      },
      channelSessionAnchor: {
        findFirst: vi.fn(async () => ({
          id: 'anc-b',
          userId: binding.userId,
          channelType: 'feishu',
          externalMessageId: 'om_b_dispatch',
          externalChatId: 'oc_p2p_1',
          anchorType,
          conversationId: null,
          channelMessageId: null,
          kbId: null,
          docId: null,
          sourceUrl: null,
          payloadMeta: {
            subscriptionId: sub.id,
            subscriptionTitle: sub.title,
            scheduleLabel: '每周五 17:00',
            copyText: '简报摘要',
            images: [],
            citations: [],
            outcome: 'success',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        updateMany: vi.fn(async () => {
          anchorType = 'briefing_feedback_done';
          return { count: 1 };
        }),
      },
    } as unknown as ChannelDbClient;

    // 1. 「我的订阅」必须命中订阅列表卡，而非掉入 R13 知识库列表
    await dispatchFeishuBundle({
      binding,
      bundle: makeTextBundle('我的订阅'),
      api,
      deps: { db },
    });
    expect(replyCards).toHaveLength(1);
    expect(JSON.stringify(replyCards[0]!.card)).toContain('我的定时简报');

    // 2. 引用简报卡回复「有帮助」必须在 dispatcher 中优先走简报反馈，不掉入 R12 成果快捷键
    await dispatchFeishuBundle({
      binding,
      bundle: makeTextBundle('有帮助', 'om_b_dispatch'),
      api,
      deps: { db },
    });
    expect(patchedCards).toHaveLength(1);
    expect(replyTexts.at(-1)!.text).toContain('正向反馈');

    // 3. GatewayManager.handleCardActionEvent 对 kind=briefing 精准走简报回调
    anchorType = 'briefing_delivered';
    const manager = new FeishuGatewayManager({
      loadConnectedBindings: async () => [binding],
      findBindingById: async () => binding,
      decryptSecretFn: (s) => s,
      createWsClientFn: () => ({
        start: async () => {},
        close: () => {},
      }),
      createBotApiFn: () => api,
      briefingDeps: { db },
      redis: null,
    });
    await manager.start();
    const cbRes = await manager.handleCardActionEvent(binding.id, {
      operator: { open_id: 'ou_owner' },
      context: { open_message_id: 'om_b_dispatch' },
      action: {
        value: {
          v: 1,
          kind: 'briefing',
          action: 'noise',
          subscriptionId: sub.id,
        },
      },
    });
    expect(cbRes.toast?.type).toBe('success');
    expect(JSON.stringify(cbRes.card?.data)).toContain('偏向噪音');
    await manager.stop();
  });
});
