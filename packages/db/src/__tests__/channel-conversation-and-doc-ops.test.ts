import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../client';
import {
  appendChannelConversationTurn,
  deleteUserChannelConversations,
  findDuplicateUserDocument,
  getUserChannelConversationWithMessages,
  getUserChannelSessionAnchor,
  moveDocumentToKnowledgeBase,
  recordChannelPendingUserTurn,
  softDeleteUserDocument,
  transitionUserChannelSessionAnchor,
  upsertChannelSessionAnchor,
} from '../channels';
import { replaceDocumentChunksInTransaction } from '../rag';

const runDbTests = process.env.DATABASE_URL ? describe : describe.skip;

runDbTests('渠道会话仓储与文档防重/跨库迁移集成测试', () => {
  const userAId = `test-ch-conv-a-${Date.now()}`;
  const userBId = `test-ch-conv-b-${Date.now()}`;

  beforeAll(async () => {
    await prisma.user.createMany({
      data: [
        {
          id: userAId,
          email: `${userAId}@example.com`,
          username: userAId,
          passwordHash: 'hash',
          role: 'user',
        },
        {
          id: userBId,
          email: `${userBId}@example.com`,
          username: userBId,
          passwordHash: 'hash',
          role: 'user',
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.documentChunk.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.document.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.knowledgeBase.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.channelSessionAnchor.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.channelConversation.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.chatSession.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  it('ChannelConversation 跨用户 ACL 隔离且清理 ADR-0058 ChatSession 时不误删渠道会话', async () => {
    const turn1 = await appendChannelConversationTurn({
      userId: userAId,
      channelType: 'feishu',
      externalChatId: 'oc_1',
      chatType: 'p2p',
      userContent: '帮我写一份发布会海报文案',
      assistantContent: '第一版文案内容。',
      assistantCitations: ['品牌手册.pdf'],
    });

    expect(turn1.conversation.id.startsWith('conv-')).toBe(true);
    expect(turn1.versionNumber).toBe(1);

    const turn2 = await appendChannelConversationTurn({
      userId: userAId,
      channelType: 'feishu',
      conversationId: turn1.conversation.id,
      userContent: '再精简一点',
      assistantContent: '第二版精简文案。',
    });
    expect(turn2.conversation.version).toBe(2);
    expect(turn2.versionNumber).toBe(2);

    // 跨用户 B 读取必须返回 null
    const leaked = await getUserChannelConversationWithMessages(userBId, turn1.conversation.id);
    expect(leaked).toBeNull();

    // 模拟关闭 ADR-0058 会话记忆清理（只清 chatSession，不触碰 channelConversation）
    await prisma.chatSession.deleteMany({ where: { userId: userAId } });

    const own = await getUserChannelConversationWithMessages(userAId, turn1.conversation.id);
    expect(own?.messages).toHaveLength(4);

    // 锚点写入与归属隔离
    await upsertChannelSessionAnchor({
      userId: userAId,
      channelType: 'feishu',
      externalMessageId: `om_anchor_${Date.now()}`,
      externalChatId: 'oc_1',
      anchorType: 'chat_result',
      conversationId: turn1.conversation.id,
      channelMessageId: turn2.assistantMessage.id,
    });
    const badAnchor = await getUserChannelSessionAnchor(userBId, 'feishu', `om_anchor_${Date.now()}`);
    expect(badAnchor).toBeNull();
  });

  it('支持同 URL/指纹防重、事务化跨库迁移与满 50 篇上限回滚及撤回软删', async () => {
    const [kbSrc, kbDst, kbFull] = await Promise.all([
      prisma.knowledgeBase.create({ data: { userId: userAId, name: '源库', status: 'active' } }),
      prisma.knowledgeBase.create({ data: { userId: userAId, name: '目标库', status: 'active' } }),
      prisma.knowledgeBase.create({ data: { userId: userAId, name: '满载库', status: 'active' } }),
    ]);

    const doc = await prisma.document.create({
      data: {
        userId: userAId,
        knowledgeBaseId: kbSrc.id,
        name: '竞品周报.md',
        storageKey: 'rag/test/doc-1.md',
        status: 'ready',
        sourceType: 'url',
        sourceUrl: 'https://example.com/weekly',
        contentHash: 'hash_abc_123',
        chunkCount: 1,
      },
    });

    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 1,
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: kbSrc.id,
          userId: userAId,
          documentVersion: 1,
          chunkIndex: 0,
          content: '测试切片正文',
          contentSegmented: '测试 切片 正文',
          embedding: new Array(1024).fill(0.01),
        },
      ],
    });

    const dupByUrl = await findDuplicateUserDocument({
      userId: userAId,
      sourceUrl: 'https://example.com/weekly',
    });
    expect(dupByUrl?.id).toBe(doc.id);

    const dupByHash = await findDuplicateUserDocument({
      userId: userAId,
      contentHash: 'hash_abc_123',
    });
    expect(dupByHash?.knowledgeBaseName).toBe('源库');

    // 给 kbFull 填满 50 篇未删除文档
    await prisma.document.createMany({
      data: Array.from({ length: 50 }, (_, idx) => ({
        userId: userAId,
        knowledgeBaseId: kbFull.id,
        name: `doc-${idx}.txt`,
        storageKey: `rag/full/${idx}.txt`,
        status: 'ready',
      })),
    });

    const fullRes = await moveDocumentToKnowledgeBase({
      userId: userAId,
      documentId: doc.id,
      targetKbId: kbFull.id,
    });
    expect(fullRes.ok).toBe(false);
    if (!fullRes.ok) {
      expect(fullRes.reason).toBe('target_kb_full');
    }

    // 验证满载失败后原文档与切片仍留在源库
    const unchangedChunks = await prisma.documentChunk.findMany({
      where: { documentId: doc.id },
      select: { knowledgeBaseId: true },
    });
    expect(unchangedChunks[0]?.knowledgeBaseId).toBe(kbSrc.id);

    // 迁移至未满目标库：主表与切片同步更新
    const moveRes = await moveDocumentToKnowledgeBase({
      userId: userAId,
      documentId: doc.id,
      targetKbId: kbDst.id,
    });
    expect(moveRes.ok).toBe(true);
    const movedChunks = await prisma.documentChunk.findMany({
      where: { documentId: doc.id },
      select: { knowledgeBaseId: true },
    });
    expect(movedChunks[0]?.knowledgeBaseId).toBe(kbDst.id);

    // 软删撤回后查重不再命中
    const delRes = await softDeleteUserDocument({ userId: userAId, documentId: doc.id });
    expect(delRes.ok).toBe(true);
    const afterDelDup = await findDuplicateUserDocument({
      userId: userAId,
      contentHash: 'hash_abc_123',
    });
    expect(afterDelDup).toBeNull();
  });

  it('listUserChannelConversations 按 userId 隔离返回并受上限约束', async () => {
    const { listUserChannelConversations } = await import('../channels/conversation-store');
    const [listA, listB] = await Promise.all([
      listUserChannelConversations(userAId, 100),
      listUserChannelConversations(userBId, 10),
    ]);
    expect(listA.length).toBeGreaterThanOrEqual(1);
    expect(listA.every((item) => item.userId === userAId)).toBe(true);
    expect(listB).toHaveLength(0);
  });

  it('deleteUserChannelConversations 空数组返回 0、跨用户 ACL 隔离、幂等删除并置空关联锚点', async () => {
    expect(await deleteUserChannelConversations(userAId, [])).toBe(0);

    const created = await appendChannelConversationTurn({
      userId: userAId,
      channelType: 'feishu',
      externalChatId: 'oc_del',
      chatType: 'p2p',
      userContent: '待删飞书对话',
      assistantContent: '待删飞书回复',
    });

    const anchorMsgId = `om_del_${Date.now()}`;
    await upsertChannelSessionAnchor({
      userId: userAId,
      channelType: 'feishu',
      externalMessageId: anchorMsgId,
      externalChatId: 'oc_del',
      anchorType: 'chat_result',
      conversationId: created.conversation.id,
      channelMessageId: created.assistantMessage.id,
    });

    // 跨用户删除必须被 ACL 隔离拦截
    expect(await deleteUserChannelConversations(userBId, [created.conversation.id])).toBe(0);
    expect(await getUserChannelConversationWithMessages(userAId, created.conversation.id)).not.toBeNull();

    // 归属用户删除：级联删消息且锚点 conversationId 置 null
    expect(await deleteUserChannelConversations(userAId, [created.conversation.id])).toBe(1);
    expect(await getUserChannelConversationWithMessages(userAId, created.conversation.id)).toBeNull();

    const anchorAfter = await getUserChannelSessionAnchor(userAId, 'feishu', anchorMsgId);
    expect(anchorAfter).not.toBeNull();
    expect(anchorAfter?.conversationId).toBeNull();

    // 重复删除幂等返回 0
    expect(await deleteUserChannelConversations(userAId, [created.conversation.id])).toBe(0);
  });

  it('recordChannelPendingUserTurn 仅写用户消息且 transitionUserChannelSessionAnchor 支持原子 CAS 状态迁移', async () => {
    const pendingConvId = `conv-pending-${Date.now()}`;
    const pendingTurn = await recordChannelPendingUserTurn({
      userId: userAId,
      channelType: 'feishu',
      conversationId: pendingConvId,
      externalChatId: 'oc_apv',
      chatType: 'p2p',
      userContent: '把这份调研推到群里',
    });
    expect(pendingTurn.conversation.id).toBe(pendingConvId);
    expect(pendingTurn.userMessage?.role).toBe('user');

    const loaded = await getUserChannelConversationWithMessages(userAId, pendingConvId);
    expect(loaded?.messages).toHaveLength(1);
    expect(loaded?.messages[0]?.role).toBe('user');

    const anchorMsgId = `om_apv_${Date.now()}`;
    await upsertChannelSessionAnchor({
      userId: userAId,
      channelType: 'feishu',
      externalMessageId: anchorMsgId,
      externalChatId: 'oc_apv',
      anchorType: 'approval_pending',
      conversationId: pendingConvId,
      payloadMeta: { step: 1 },
    });

    // 跨用户 B CAS 失败，归属用户 A 首次 CAS 成功、二次竞争失败
    const casOther = await transitionUserChannelSessionAnchor({
      userId: userBId,
      channelType: 'feishu',
      externalMessageId: anchorMsgId,
      expectedAnchorTypes: ['approval_pending'],
      nextAnchorType: 'approval_executing',
    });
    expect(casOther.updated).toBe(false);

    const casFirst = await transitionUserChannelSessionAnchor({
      userId: userAId,
      channelType: 'feishu',
      externalMessageId: anchorMsgId,
      expectedAnchorTypes: ['approval_pending'],
      nextAnchorType: 'approval_executing',
      payloadMeta: { step: 2 },
    });
    expect(casFirst.updated).toBe(true);

    const casSecond = await transitionUserChannelSessionAnchor({
      userId: userAId,
      channelType: 'feishu',
      externalMessageId: anchorMsgId,
      expectedAnchorTypes: ['approval_pending'],
      nextAnchorType: 'approval_executing',
    });
    expect(casSecond.updated).toBe(false);
  });
});
