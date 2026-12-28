import { describe, expect, it } from 'vitest';
import type { ChatResultShortcutAction } from '../channels';
import {
  FEISHU_CARD_MAX_IMAGES,
  FEISHU_CARD_SAFE_MAX_BYTES,
  FEISHU_CARD_SUMMARY_MAX_CHARS,
  buildCardImageElements,
  buildFeishuApprovalExecutedCard,
  buildFeishuApprovalExecutingCard,
  buildFeishuApprovalExpiredCard,
  buildFeishuApprovalPendingCard,
  buildFeishuApprovalRejectedCard,
  buildFeishuBriefingCard,
  buildFeishuChatPartialCard,
  buildFeishuChatSuccessCard,
  buildFeishuHelpCard,
  buildFeishuIngestDedupCard,
  buildFeishuIngestDuplicateSkippedCard,
  buildFeishuIngestFailedCard,
  buildFeishuIngestPendingCard,
  buildFeishuIngestSuccessCard,
  buildFeishuSubscriptionAutoPausedCard,
  buildFeishuSubscriptionCreatedCard,
  buildFeishuSubscriptionListCard,
  checkOwnerOnlyGroupGuard,
  extractUrlsFromText,
  formatFeishuPlainCopyText,
  matchKnowledgeBaseByName,
  measureFeishuCardPayloadBytes,
  parseApprovalTextDecision,
  parseBriefingTextFeedback,
  resolveChannelSessionMount,
  routeFeishuInboundBundle,
  truncateCardSummary,
} from '../channels';

const SAMPLE_KBS = [
  { id: 'kb-industry', name: '行业报告库' },
  { id: 'kb-retro', name: '复盘库' },
  { id: 'kb-comp', name: '竞品库' },
  { id: 'kb-inbox', name: '飞书收件箱' },
];

describe('飞书意图路由（15 条修订后脏样本回放与模糊匹配）', () => {
  it('库名模糊匹配支持阈值 0.8 并能识别《》与后缀', () => {
    expect(matchKnowledgeBaseByName('存到行业报告库', SAMPLE_KBS)?.kbId).toBe('kb-industry');
    expect(matchKnowledgeBaseByName('《复盘库》', SAMPLE_KBS)?.kbId).toBe('kb-retro');
    expect(matchKnowledgeBaseByName('移到竞品', SAMPLE_KBS)?.kbId).toBe('kb-comp');
    expect(matchKnowledgeBaseByName('完全不相关的名称xyz', SAMPLE_KBS)).toBeNull();
  });

  it('回放全部 15 条脏样本，均精准命中唯一预期规则与会话挂载决策', () => {
    // 1. 私聊单张海报截图 -> R3
    const s1 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'image', imageKeys: ['img_1'] }],
      combinedText: '',
      urls: [],
      hasFile: false,
      imageCount: 1,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s1.rule).toBe('R3');
    expect(s1.category).toBe('ingest_image');

    // 2. 私聊 2 秒内连发 3 张 PPT 截图 -> 合并 R3/R7 批量视觉入库
    const s2 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [
        { kind: 'image', imageKeys: ['img_1'] },
        { kind: 'image', imageKeys: ['img_2'] },
        { kind: 'image', imageKeys: ['img_3'] },
      ],
      combinedText: '',
      urls: [],
      hasFile: false,
      imageCount: 3,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s2.rule).toBe('R3');
    expect(s2.category).toBe('ingest_image');

    // 3. 私聊图片 + 照这个构图画两张极简风头图 -> R4
    const s3 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [
        { kind: 'image', imageKeys: ['img_1'] },
        { kind: 'text', text: '照这个构图画两张极简风头图' },
      ],
      combinedText: '照这个构图画两张极简风头图',
      urls: [],
      hasFile: false,
      imageCount: 1,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s3.rule).toBe('R4');
    expect(s3.category).toBe('chat_with_image');
    expect(s3.isInImageTextEditRequest).toBe(false);

    // 4. 修订后脏样本 #4：富文本 post [图] + 把图里文字改成 Q4 发布 -> R4 且触发原图改字诚实边界标记
    const s4 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'post', text: '把图里文字改成 Q4 发布', imageKeys: ['img_post'] }],
      combinedText: '把图里文字改成 Q4 发布',
      urls: [],
      hasFile: false,
      imageCount: 1,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s4.rule).toBe('R4');
    expect(s4.isInImageTextEditRequest).toBe(true);

    // 5. 私聊 PDF + 存到行业报告库 -> R1 匹配 kb-industry
    const s5 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [
        { kind: 'file', fileName: 'report.pdf' },
        { kind: 'text', text: '存到行业报告库' },
      ],
      combinedText: '存到行业报告库',
      urls: [],
      hasFile: true,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s5.rule).toBe('R1');
    expect(s5.matchedKb?.kbId).toBe('kb-industry');

    // 6. 私聊 PDF + 总结里面 3 个核心风险 -> R2（同步解答且后台入库）
    const s6 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [
        { kind: 'file', fileName: 'risk.pdf' },
        { kind: 'text', text: '总结里面 3 个核心风险' },
      ],
      combinedText: '总结里面 3 个核心风险',
      urls: [],
      hasFile: true,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s6.rule).toBe('R2');
    expect(s6.alsoIngestInBackground).toBe(true);

    // 7. 私聊单发微信文章链接 -> R5
    const s7Urls = extractUrlsFromText('https://mp.weixin.qq.com/s/abcdefg');
    const s7 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: 'https://mp.weixin.qq.com/s/abcdefg', urls: s7Urls }],
      combinedText: 'https://mp.weixin.qq.com/s/abcdefg',
      urls: s7Urls,
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s7.rule).toBe('R5');
    expect(s7.urls).toEqual(['https://mp.weixin.qq.com/s/abcdefg']);

    // 8. 紧接 #7 激活 5 分钟补救槽，直接粘贴 >= 150 字纯正文 -> R10
    const longPaste = '这是一篇关于人工智能知识库工作流闭环设计的完整正文内容。'.repeat(12);
    const s8 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: longPaste }],
      combinedText: longPaste,
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      rescueSlotActive: true,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s8.rule).toBe('R10');
    expect(s8.category).toBe('ingest_rescue_slot');

    // 9. 合并转发 + 存到复盘库 -> R7 命中 kb-retro
    const s9 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [
        { kind: 'merge_forward' },
        { kind: 'text', text: '存到复盘库' },
      ],
      combinedText: '存到复盘库',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: true,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s9.rule).toBe('R7');
    expect(s9.matchedKb?.kbId).toBe('kb-retro');

    // 10. URL + 帮我翻译成中文并提炼金句 -> R6（默认不自动入库）
    const s10Text = 'https://x.com/example/status/1 帮我翻译成中文并提炼金句';
    const s10 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: s10Text, urls: extractUrlsFromText(s10Text) }],
      combinedText: s10Text,
      urls: extractUrlsFromText(s10Text),
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s10.rule).toBe('R6');
    expect(s10.alsoIngestInBackground).toBe(false);

    // 11. 收到图文卡 3 分钟后直发「文案压到 100 字以内」-> <=10min 微调词自动续接
    const now = Date.UTC(2026, 11, 16, 10, 0, 0);
    const m11 = resolveChannelSessionMount({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      text: '文案压到 100 字以内',
      nowMs: now,
      latestP2pConversation: {
        id: 'conv-prev-1',
        lastCompletedAtMs: now - 3 * 60 * 1000,
      },
    });
    expect(m11.mode).toBe('continue_recent');
    expect(m11.conversationId).toBe('conv-prev-1');
    expect(m11.isImplicitRecentContinue).toBe(true);

    // 12. 收到图文卡 4 分钟后直发「帮我写个明天请假半天的邮件」-> 换题检测自动新建
    const m12 = resolveChannelSessionMount({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      text: '帮我写个明天请假半天的邮件',
      nowMs: now,
      latestP2pConversation: {
        id: 'conv-prev-1',
        lastCompletedAtMs: now - 4 * 60 * 1000,
      },
    });
    expect(m12.mode).toBe('new');
    expect(m12.conversationId).toBeNull();

    // 13. 引用入库绿卡回复「移到竞品库」-> R11 move_kb 命中 kb-comp
    const s13 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '移到竞品库' }],
      combinedText: '移到竞品库',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'ingest_success',
      knowledgeBases: SAMPLE_KBS,
    });
    expect(s13.rule).toBe('R11');
    expect(s13.correctionAction).toEqual({
      type: 'move_kb',
      targetKbName: '竞品库',
      matchedKb: { kbId: 'kb-comp', kbName: '竞品库', score: 1 },
    });

    // 14. 修订后群聊：非绑定成员 B @机器人 被 OwnerOnlyGroupGuard 拦截；绑定者本人无引用新建
    const m14NonOwner = resolveChannelSessionMount({
      chatType: 'group',
      senderOpenId: 'ou_stranger',
      bindingExternalUserId: 'ou_owner',
      text: '报销标准是什么',
      nowMs: now,
    });
    expect(m14NonOwner.mode).toBe('rejected_non_owner');

    const m14OwnerNew = resolveChannelSessionMount({
      chatType: 'group',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      text: '报销标准是什么',
      nowMs: now,
      latestP2pConversation: {
        id: 'conv-prev-1',
        lastCompletedAtMs: now - 60 * 1000,
      },
    });
    expect(m14OwnerNew.mode).toBe('new');

    // 15. 群聊绑定者本人引用历史结果卡并 @机器人 发「上线日改 12/15」-> 强制续接原会话
    const m15OwnerRef = resolveChannelSessionMount({
      chatType: 'group',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      text: '上线日改 12/15',
      nowMs: now,
      referencedConversationId: 'conv-group-a',
    });
    expect(m15OwnerRef.mode).toBe('continue_referenced');
    expect(m15OwnerRef.conversationId).toBe('conv-group-a');
  });

  it('语音消息命中 R14 友好兜底，帮助/知识库命中 R13，引用结果卡命中 R12', () => {
    const r14 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'audio' }],
      combinedText: '',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: true,
    });
    expect(r14.rule).toBe('R14');

    const r13 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '知识库' }],
      combinedText: '知识库',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
    });
    expect(r13.rule).toBe('R13');
    expect(r13.systemShortcut).toBe('list_kbs');

    const r12 = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '发原图' }],
      combinedText: '发原图',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'chat_result',
    });
    expect(r12.rule).toBe('R12');
    expect(r12.chatResultShortcut).toEqual({ type: 'send_original_images' });
  });
});

describe('飞书 Interactive Card JSON 2.0 渲染契约', () => {
  it('强制 update_multi=true，正文严格截断至 180 字内，多图封顶 3 张采用上 1 下 2 网格', () => {
    const longCopy = '飞书图文工作台能力评测结论总结如下。'.repeat(25);
    const truncated = truncateCardSummary(longCopy);
    expect(truncated.length).toBeLessThanOrEqual(FEISHU_CARD_SUMMARY_MAX_CHARS);

    const grid3 = buildCardImageElements([
      { feishuImgKey: 'img_1' },
      { feishuImgKey: 'img_2' },
      { feishuImgKey: 'img_3' },
      { feishuImgKey: 'img_4_extra' },
    ]);
    expect(FEISHU_CARD_MAX_IMAGES).toBe(3);
    expect(grid3).toHaveLength(2);
    expect(grid3[0]?.tag).toBe('img');
    expect((grid3[1] as { columns: unknown[] }).columns).toHaveLength(2);

    const successCard = buildFeishuChatSuccessCard({
      shortTitle: '产品发布配图',
      copyText: longCopy,
      images: [
        { feishuImgKey: 'img_1' },
        { feishuImgKey: 'img_2' },
        { feishuImgKey: 'img_3' },
      ],
      citations: ['竞品分析报告.pdf'],
      conversationId: 'conv-abc',
      versionLabel: 'v2 · 续接上一轮',
      publicBaseUrl: 'https://www.chunfen.ink',
    });

    expect(successCard.schema).toBe('2.0');
    expect(successCard.config.update_multi).toBe(true);
    expect(successCard.header.template).toBe('green');
    expect(JSON.stringify(successCard)).toContain('https://www.chunfen.ink/chat?historyId=conv-abc');
  });

  it('入库成功卡、失败红卡与半成功橙卡包含正确按钮深链与补救指引', () => {
    const ingestOk = buildFeishuIngestSuccessCard({
      title: '2026 智能体行业架构深度洞察报告长标题超长部分截断',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      chunkCount: 14,
      summary: '这是一篇关于私有知识库构建实践的总结摘要。',
      kbFallbackNotice: '未指定目标库，已自动存入《飞书收件箱》',
    });
    expect(ingestOk.header.template).toBe('green');
    expect(JSON.stringify(ingestOk)).toContain('/knowledge?kbId=kb-1&docId=doc-1');

    const failCard = buildFeishuIngestFailedCard({
      category: 'anti_crawl',
      reasonDetail: '目标域名返回验证码拦截页',
      kbName: '行业报告库',
    });
    expect(failCard.header.template).toBe('red');
    expect(JSON.stringify(failCard)).toContain('5 分钟');

    const partialCard = buildFeishuChatPartialCard({
      shortTitle: '海报创作',
      copyText: '这里是一段完整的海报推广文案。',
      succeededImages: [{ feishuImgKey: 'img_ok_1' }],
      failedImages: [{ index: 2, reason: '生图上游超时' }],
      conversationId: 'conv-partial',
    });
    expect(partialCard.header.template).toBe('orange');
    expect(JSON.stringify(partialCard)).toContain('补画第 2 张');
  });

  it('extractUrlsFromText 在知乎/博客园/小红书分享文案紧跟中文时精准截断并保留目标库匹配语', () => {
    const zhihuText = 'https://zhuanlan.zhihu.com/p/2024962102616408173存到飞书笔记';
    const zhihuUrls = extractUrlsFromText(zhihuText);
    expect(zhihuUrls).toEqual(['https://zhuanlan.zhihu.com/p/2024962102616408173']);

    const zhihuRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: zhihuText, urls: zhihuUrls }],
      combinedText: zhihuText,
      urls: zhihuUrls,
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: [{ id: 'kb-feishu', name: '飞书笔记' }],
    });
    expect(zhihuRoute.rule).toBe('R5');
    expect(zhihuRoute.matchedKb?.kbId).toBe('kb-feishu');

    const cnblogsUrls = extractUrlsFromText(
      'https://www.cnblogs.com/javastack/p/18888888.html存到飞书笔记'
    );
    expect(cnblogsUrls).toEqual(['https://www.cnblogs.com/javastack/p/18888888.html']);

    const xhsUrls = extractUrlsFromText(
      'http://xhslink.com/a/abcDEF123，复制本条信息，打开【小红书】App查看精彩内容！'
    );
    expect(xhsUrls).toEqual(['http://xhslink.com/a/abcDEF123']);

    const encodedAndParenUrls = extractUrlsFromText(
      '(https://en.wikipedia.org/wiki/Markdown_(markup)) 以及 https://mp.weixin.qq.com/s?__biz=MzA=&amp;mid=1#wechat_redirect。'
    );
    expect(encodedAndParenUrls).toEqual([
      'https://en.wikipedia.org/wiki/Markdown_(markup)',
      'https://mp.weixin.qq.com/s?__biz=MzA=&mid=1#wechat_redirect',
    ]);
  });

  it('F3 回归：群聊在 bindingExternalUserId 缺失时 fail-closed 拦截，私聊放行以触发自动绑定', () => {
    const blocked = checkOwnerOnlyGroupGuard('group', 'ou_stranger', null);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain('发送「帮助」完成绑定');

    const p2pAllowed = checkOwnerOnlyGroupGuard('p2p', 'ou_owner', null);
    expect(p2pAllowed.allowed).toBe(true);
  });

  it('F4 回归：R10 反爬补救槽接收含常规叙述词（如何/说明/分析/？）的长文章不误判 R15，句首显式提问才走 R15', () => {
    const longArticle =
      '现代企业知识库工程演进深度分析：很多团队在早期落地时常问一个基础问题——如何保证检索召回率与精度平衡？本文将详细说明分块策略、混合检索与重排流水线的核心设计。' +
      '在向量检索阶段，通过引入语义切分与多路召回机制，可以有效解决长文档上下文割裂的问题，确保关键结论不丢失，并能稳定支撑多轮复杂问答与引用溯源闭环验证。';
    expect(longArticle.length).toBeGreaterThanOrEqual(150);

    const rescueRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: longArticle }],
      combinedText: longArticle,
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      rescueSlotActive: true,
    });
    expect(rescueRoute.rule).toBe('R10');

    const explicitQuestion =
      '帮我总结一下：下面这段超长的项目复盘资料里有哪些关键风险需要下周优先整改，请列出三点具体行动建议并说明负责人分工安排，最好同步给出一份简洁的周报汇报提纲，便于周一晨会直接对齐各方团队并推进落实闭环。';
    const chatRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: explicitQuestion }],
      combinedText: explicitQuestion,
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      rescueSlotActive: true,
    });
    expect(chatRoute.rule).toBe('R15');
  });

  it('方案 A 单卡一体交付：短文直出不折叠、长文用 collapsible_panel 展开全文、万字超长文受 26KB 字节护栏约束、R12 支持「发纯文本」与无 Markdown 清洗', () => {
    // 1. R12 「发纯文本 / 纯文本 / 复制版」路由命中 send_plain_text
    for (const cmd of ['发纯文本', '纯文本', '复制版']) {
      const r12Text = routeFeishuInboundBundle({
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        bindingExternalUserId: 'ou_owner',
        items: [{ kind: 'text', text: cmd }],
        combinedText: cmd,
        urls: [],
        hasFile: false,
        imageCount: 0,
        hasMergeForward: false,
        hasAudio: false,
        replyToAnchorType: 'chat_result',
      });
      expect(r12Text.rule).toBe('R12');
      expect(r12Text.chatResultShortcut).toEqual({ type: 'send_plain_text' });
    }

    // 2. 短文（<= 350 字）直接在卡片展示完整 Markdown，不包含折叠面板
    const shortCard = buildFeishuChatSuccessCard({
      shortTitle: '简短公告',
      copyText: '## 本周上线速览\n\n已完成 **飞书单卡交付** 优化。',
      images: [{ feishuImgKey: 'img_short_1' }],
      conversationId: 'conv-short',
    });
    const shortJson = JSON.stringify(shortCard);
    expect(shortJson).not.toContain('collapsible_panel');
    expect(shortJson).toContain('已完成 **飞书单卡交付** 优化。');

    // 3. 中长文（约 3700 字）：顶部为去寒暄去 Markdown 符号的精炼导语，正文放进 collapsible_panel
    const articleBody =
      '# 榨干 Claude Code：日常编程技巧\n\n' +
      '## 一、先审计再改写\n\n每次改动前让模型读取边界条件与相关测试[1]。\n\n'.repeat(85);
    const wrappedWithPreamble =
      '两张配图已生成：第一张是深色终端风格，第二张是工作流插画。\n\n' +
      '下面是整理好的图文一体介绍文稿，可直接复制转发。\n\n' +
      articleBody;
    const longCard = buildFeishuChatSuccessCard({
      shortTitle: '编程技巧指南',
      copyText: wrappedWithPreamble,
      images: [{ feishuImgKey: 'img_1' }, { feishuImgKey: 'img_2' }],
      conversationId: 'conv-long',
    });
    const elements = longCard.body.elements;
    const leadContent = String(elements[0]?.content ?? '');
    expect(leadContent).not.toContain('两张配图已生成');
    expect(leadContent).not.toContain('# ');
    expect(leadContent).not.toContain('**');

    const panel = elements.find((el) => el.tag === 'collapsible_panel') as
      | {
          expanded?: boolean;
          header?: { title?: { content?: string } };
          elements?: Array<{ content?: string }>;
        }
      | undefined;
    expect(panel).toBeDefined();
    expect(panel?.expanded).toBe(false);
    expect(panel?.header?.title?.content).toContain('展开完整图文正文');
    expect(panel?.elements?.[0]?.content).toContain('# 榨干 Claude Code：日常编程技巧');
    expect(panel?.elements?.[0]?.content).not.toContain('两张配图已生成');
    expect(measureFeishuCardPayloadBytes(longCard)).toBeLessThanOrEqual(FEISHU_CARD_SAFE_MAX_BYTES);

    // 4. 万字超长文 + 代码块：触发 26 KB 精确字节护栏并闭合截断代码块
    const megaMarkdown =
      '# 万字深度指南\n\n' +
      ('这里是详细工程实践正文，包含关键结论、边界约束与落地步骤说明。\n\n```ts\nconst x = "--dangerously-skip-permissions";\n```\n\n').repeat(
        180
      );
    const megaCard = buildFeishuChatSuccessCard({
      shortTitle: '万字指南',
      copyText: megaMarkdown,
      images: [{ feishuImgKey: 'img_1' }, { feishuImgKey: 'img_2' }],
      conversationId: 'conv-mega',
    });
    expect(measureFeishuCardPayloadBytes(megaCard)).toBeLessThanOrEqual(FEISHU_CARD_SAFE_MAX_BYTES);
    const megaPanel = megaCard.body.elements.find((el) => el.tag === 'collapsible_panel') as {
      elements?: Array<{ content?: string }>;
    };
    const clippedBody = String(megaPanel?.elements?.[0]?.content ?? '');
    expect(clippedBody).toContain('引用本卡回复「发纯文本」获取完整纯文本');
    const codeFences = (clippedBody.match(/```/g) ?? []).length;
    expect(codeFences % 2).toBe(0);

    // 5. formatFeishuPlainCopyText 彻底去除寒暄、Markdown 符号与脚标，且不误伤参数连字符
    const plain = formatFeishuPlainCopyText(
      wrappedWithPreamble +
        '\n\n| 步骤 | 命令 |\n| --- | --- |\n| 跳过权限 | `--dangerously-skip-permissions` |\n\n**核心提醒**：切勿在生产环境滥用。\n\n参考来源：技术笔记.md'
    );
    expect(plain).not.toContain('两张配图已生成');
    expect(plain).not.toContain('**');
    expect(plain).not.toContain('`');
    expect(plain).not.toContain('[1]');
    expect(plain).not.toContain('参考来源');
    expect(plain).toContain('【榨干 Claude Code：日常编程技巧】');
    expect(plain).toContain('跳过权限 · --dangerously-skip-permissions');
  });

  it('Phase 1 缺口补齐：R10 引用入库失败红卡补救（含短追问豁免）与 R4/R6/R8 显式并入库判定', () => {
    const kbs = [{ id: 'kb-comp', name: '竞品库' }];

    // 1. 引用入库失败红卡粘贴正文（无 5 分钟补救槽、即使短文本也直接走 R10）
    const replyRedRescue = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '存：这是手动复制回来的核心数据摘要正文内容，至少两句话用于验证引用红卡补救。' }],
      combinedText: '存：这是手动复制回来的核心数据摘要正文内容，至少两句话用于验证引用红卡补救。',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'ingest_failed',
      rescueSlotActive: false,
      knowledgeBases: kbs,
    });
    expect(replyRedRescue.rule).toBe('R10');
    expect(replyRedRescue.strippedText).toBe('这是手动复制回来的核心数据摘要正文内容，至少两句话用于验证引用红卡补救。');

    // 2. 引用红卡发短单行追问不误入库，走 R15 对话解释
    const replyRedQuestion = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '为什么失败了？' }],
      combinedText: '为什么失败了？',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'ingest_failed',
      knowledgeBases: kbs,
    });
    expect(replyRedQuestion.rule).toBe('R15');

    // 3. 引用红卡改发 PDF 走 R1
    const replyRedPdf = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'file', fileName: '导出文章.pdf' }],
      combinedText: '',
      urls: [],
      hasFile: true,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'ingest_failed',
      knowledgeBases: kbs,
    });
    expect(replyRedPdf.rule).toBe('R1');

    // 4. R4 / R6 / R8 显式附带「并存进知识库 / 并存到某库 / 并入库」识别，且默认不入库保持隔离
    const r4Save = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'image', imageKeys: ['img_1'] }],
      combinedText: '总结海报亮点并存进知识库',
      urls: [],
      hasFile: false,
      imageCount: 1,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: kbs,
    });
    expect(r4Save.rule).toBe('R4');
    expect(r4Save.alsoIngestInBackground).toBe(true);

    const r4NoSave = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'image', imageKeys: ['img_2'] }],
      combinedText: '总结海报亮点',
      urls: [],
      hasFile: false,
      imageCount: 1,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: kbs,
    });
    expect(r4NoSave.rule).toBe('R4');
    expect(r4NoSave.alsoIngestInBackground).toBe(false);

    const r6Save = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: 'https://example.com/a 总结 3 点并存到竞品库' }],
      combinedText: 'https://example.com/a 总结 3 点并存到竞品库',
      urls: ['https://example.com/a'],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      knowledgeBases: kbs,
    });
    expect(r6Save.rule).toBe('R6');
    expect(r6Save.alsoIngestInBackground).toBe(true);
    expect(r6Save.matchedKb?.kbId).toBe('kb-comp');

    const r8Save = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'merge_forward' }],
      combinedText: '整理会议纪要并入库',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: true,
      hasAudio: false,
      knowledgeBases: kbs,
    });
    expect(r8Save.rule).toBe('R8');
    expect(r8Save.alsoIngestInBackground).toBe(true);
  });

  it('Phase 2A 远程审批：五态审批卡 JSON 2.0 按钮回调结构、26KB 参数超限阻断及文字兜底路由', () => {
    // 1. 待审批卡：含完整参数（绝不塞 token）、JSON 2.0 column_set 回调按钮与帮助卡文案
    const expiresAt = Date.UTC(2026, 11, 17, 10, 30, 0);
    const pendingRes = buildFeishuApprovalPendingCard({
      callId: 'call_ok_1',
      toolName: 'wh_notify',
      toolDisplayName: '飞书群播报',
      host: 'open.feishu.cn',
      params: { text: '版本发布通知：今日 18:00 上线' },
      expiresAt,
      retryNotice: '账户余额不足，充值后可继续点击批准',
    });
    expect(pendingRes.ok).toBe(true);
    if (pendingRes.ok) {
      const jsonStr = JSON.stringify(pendingRes.card);
      expect(pendingRes.card.schema).toBe('2.0');
      expect(pendingRes.card.config.update_multi).toBe(true);
      expect(pendingRes.card.header.template).toBe('yellow');
      expect(jsonStr).toContain('approval_approve');
      expect(jsonStr).toContain('approval_reject');
      expect(jsonStr).toContain('"kind":"approval"');
      expect(jsonStr).toContain('"callId":"call_ok_1"');
      expect(jsonStr).toContain('账户余额不足');
      expect(jsonStr).not.toContain('hmac_secret_token');
    }

    // 2. 长参数（>600 字）放入 collapsible_panel 保持完整展示；超 26 KB 返回 ok: false 绝不截断
    const mediumParams = { body: 'A'.repeat(700) };
    const mediumRes = buildFeishuApprovalPendingCard({
      callId: 'call_med',
      toolName: 'mcp_write_doc',
      serverName: 'Notion Workspace',
      host: 'api.notion.com',
      params: mediumParams,
      expiresAt,
    });
    expect(mediumRes.ok).toBe(true);
    if (mediumRes.ok) {
      expect(JSON.stringify(mediumRes.card)).toContain('collapsible_panel');
      expect(JSON.stringify(mediumRes.card)).toContain('A'.repeat(700));
    }

    const hugeRes = buildFeishuApprovalPendingCard({
      callId: 'call_huge',
      toolName: 'wh_huge',
      host: 'api.example.com',
      params: { huge: 'X'.repeat(30 * 1024) },
      expiresAt,
    });
    expect(hugeRes.ok).toBe(false);

    // 3. 执行中 / 已执行 / 已拒绝 / 已失效四态卡片及帮助卡
    const executingCard = buildFeishuApprovalExecutingCard({
      toolDisplayName: '飞书群播报',
      host: 'open.feishu.cn',
    });
    expect(executingCard.header.template).toBe('blue');

    const executedCard = buildFeishuApprovalExecutedCard({
      toolDisplayName: 'Notion 写入',
      serverName: 'Notion Workspace',
      host: 'api.notion.com',
      status: 'success',
      summary: '已创建周报页面',
      durationMs: 1200,
      conversationId: 'conv-exec-1',
      publicBaseUrl: 'https://www.chunfen.ink',
    });
    expect(executedCard.header.template).toBe('green');
    expect(JSON.stringify(executedCard)).toContain('/chat?historyId=conv-exec-1');

    const rejectedCard = buildFeishuApprovalRejectedCard({
      toolDisplayName: '飞书群播报',
      host: 'open.feishu.cn',
    });
    expect(rejectedCard.header.template).toBe('grey');
    expect(JSON.stringify(rejectedCard)).toContain('未产生任何外部写入');

    const expiredCard = buildFeishuApprovalExpiredCard({
      toolDisplayName: '飞书群播报',
      host: 'open.feishu.cn',
      reason: '超过 10 分钟有效期',
    });
    expect(expiredCard.header.template).toBe('grey');
    expect(JSON.stringify(expiredCard)).toContain('超过 10 分钟有效期');

    expect(JSON.stringify(buildFeishuHelpCard())).toContain('批准 / 拒绝');

    // 4. 文字回复兜底路由与纯函数校验
    expect(parseApprovalTextDecision('批准执行！', 'approval_pending')).toBe('approve');
    expect(parseApprovalTextDecision('拒绝。', 'approval_executed')).toBe('reject');
    expect(parseApprovalTextDecision('批准', 'chat_result')).toBeNull();

    const textApproveRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '同意' }],
      combinedText: '同意',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'approval_pending',
    });
    expect(textApproveRoute.category).toBe('approval_text_decision');
    expect(textApproveRoute.approvalDecision).toBe('approve');
  });
});

describe('飞书 Phase 2B 定时简报卡片、列表卡与文字兜底路由', () => {
  it('简报卡片包含三按钮回调载荷，并在反馈/暂停后切换为只读确认态', () => {
    const initial = buildFeishuBriefingCard({
      subscriptionId: 'sub_1',
      subscriptionTitle: '每周AI产品复盘',
      scheduleLabel: '每周五 17:00',
      copyText: '本周共新增 4 篇资料并生成 2 份分析文案。',
      images: [{ feishuImgKey: 'img_b1' }],
      citations: ['竞品观察.md'],
      conversationId: 'conv-brief-1',
      publicBaseUrl: 'https://www.chunfen.ink',
      outcome: 'success',
    });

    const initialJson = JSON.stringify(initial);
    expect(initial.header.template).toBe('green');
    expect(initialJson).toContain('"kind":"briefing"');
    expect(initialJson).toContain('"action":"helpful"');
    expect(initialJson).toContain('"action":"noise"');
    expect(initialJson).toContain('"action":"pause"');
    expect(initialJson).toContain('"subscriptionId":"sub_1"');
    expect(initialJson).toContain('/chat?historyId=conv-brief-1');

    const helpfulDone = buildFeishuBriefingCard({
      subscriptionId: 'sub_1',
      subscriptionTitle: '每周AI产品复盘',
      scheduleLabel: '每周五 17:00',
      copyText: '正文回顾',
      images: [],
      feedbackState: 'helpful',
    });
    expect(JSON.stringify(helpfulDone)).toContain('已记录反馈：有帮助');
    expect(JSON.stringify(helpfulDone)).not.toContain('briefing_helpful');

    const partialPaused = buildFeishuBriefingCard({
      subscriptionId: 'sub_1',
      subscriptionTitle: '每周AI产品复盘',
      scheduleLabel: '每周五 17:00',
      copyText: '部分完成正文',
      images: [],
      outcome: 'partial',
      feedbackState: 'paused',
    });
    expect(partialPaused.header.template).toBe('orange');
    expect(JSON.stringify(partialPaused)).toContain('已暂停该定时订阅');
  });

  it('列表卡、创建确认卡、连续失败自动暂停橙卡与帮助卡格式正确', () => {
    const emptyList = buildFeishuSubscriptionListCard({
      subscriptions: [],
      publicBaseUrl: 'https://www.chunfen.ink',
    });
    expect(JSON.stringify(emptyList)).toContain('暂无');

    const filledList = buildFeishuSubscriptionListCard({
      subscriptions: [
        {
          id: 'sub_1',
          channelType: 'feishu',
          title: '行业早报',
          prompt: '每日行业总结',
          frequency: 'daily',
          dayOfWeek: null,
          hour: 9,
          minute: 0,
          timezone: 'Asia/Shanghai',
          scheduleLabel: '每天 09:00',
          status: 'active',
          pauseReason: null,
          consecutiveFailures: 0,
          helpfulCount: 2,
          noiseCount: 1,
          lastRunAt: null,
          lastRunStatus: null,
          lastError: null,
          nextRunAt: '2026-12-18T01:00:00.000Z',
          createdAt: '2026-12-17T00:00:00.000Z',
          updatedAt: '2026-12-17T00:00:00.000Z',
        },
      ],
      publicBaseUrl: 'https://www.chunfen.ink',
    });
    expect(JSON.stringify(filledList)).toContain('1/5');
    expect(JSON.stringify(filledList)).toContain('行业早报');
    expect(JSON.stringify(filledList)).toContain('👍2/👎1');

    const createdCard = buildFeishuSubscriptionCreatedCard({
      subscription: {
        id: 'sub_1',
        channelType: 'feishu',
        title: '行业早报',
        prompt: '每日行业总结',
        frequency: 'daily',
        dayOfWeek: null,
        hour: 9,
        minute: 0,
        timezone: 'Asia/Shanghai',
        scheduleLabel: '每天 09:00',
        status: 'active',
        pauseReason: null,
        consecutiveFailures: 0,
        helpfulCount: 0,
        noiseCount: 0,
        lastRunAt: null,
        lastRunStatus: null,
        lastError: null,
        nextRunAt: '2026-12-18T01:00:00.000Z',
        createdAt: '2026-12-17T00:00:00.000Z',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
    });
    expect(createdCard.header.template).toBe('green');

    const autoPaused = buildFeishuSubscriptionAutoPausedCard({
      title: '行业早报',
      reason: '飞书渠道已断开',
    });
    expect(autoPaused.header.template).toBe('orange');
    expect(JSON.stringify(autoPaused)).toContain('连续 **3 次** 执行失败');

    expect(JSON.stringify(buildFeishuHelpCard())).toContain('我的订阅');
  });

  it('引用简报卡片文字兜底路由与非引用态自然语言订阅路由精准分发', () => {
    expect(parseBriefingTextFeedback('有帮助', 'briefing_delivered')).toBe('helpful');
    expect(parseBriefingTextFeedback('噪音', 'briefing_delivered')).toBe('noise');
    expect(parseBriefingTextFeedback('暂停订阅', 'briefing_delivered')).toBe('pause');
    // 已反馈态仍命中兜底分流以触发幂等提示，避免落入常规对话；非简报锚点严格返回 null
    expect(parseBriefingTextFeedback('有帮助', 'briefing_feedback_done')).toBe('helpful');
    expect(parseBriefingTextFeedback('有帮助', 'chat_result')).toBeNull();

    const feedbackRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '有帮助' }],
      combinedText: '有帮助',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
      replyToAnchorType: 'briefing_delivered',
    });
    expect(feedbackRoute.rule).toBe('R12');
    expect(feedbackRoute.category).toBe('briefing_text_feedback');
    expect(feedbackRoute.briefingFeedback).toBe('helpful');

    const cmdRoute = routeFeishuInboundBundle({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      bindingExternalUserId: 'ou_owner',
      items: [{ kind: 'text', text: '我的订阅' }],
      combinedText: '我的订阅',
      urls: [],
      hasFile: false,
      imageCount: 0,
      hasMergeForward: false,
      hasAudio: false,
    });
    expect(cmdRoute.rule).toBe('R13');
    expect(cmdRoute.category).toBe('subscription_command');
    expect(cmdRoute.subscriptionCommand).toEqual({ kind: 'list' });
  });
});

describe('飞书私聊自然语言存库（R16 裸指令）', () => {
  type SaveShortcut = Extract<
    ChatResultShortcutAction,
    { type: 'save_to_kb' }
  >;

  const baseInput = {
    chatType: 'p2p' as const,
    senderOpenId: 'ou_owner',
    bindingExternalUserId: 'ou_owner',
    items: [],
    urls: [],
    hasFile: false,
    imageCount: 0,
    hasMergeForward: false,
    hasAudio: false,
    knowledgeBases: SAMPLE_KBS,
  };

  it('裸指令在私聊纯文本无回复锚点时判为存最近一条产出', () => {
    const r = routeFeishuInboundBundle({ ...baseInput, combinedText: '存一下' });
    expect(r.rule).toBe('R16');
    expect(r.category).toBe('save_recent_output');
    expect(r.chatResultShortcut).toEqual({
      type: 'save_to_kb',
      targetKbName: null,
      matchedKb: null,
    });
  });

  it('认得带填充词的自然句式，并带出点名库名与匹配结果', () => {
    const natural = routeFeishuInboundBundle({
      ...baseInput,
      combinedText: '帮我把刚才那篇存一下',
    });
    expect(natural.rule).toBe('R16');
    expect((natural.chatResultShortcut as SaveShortcut | undefined)?.targetKbName).toBeNull();

    const named = routeFeishuInboundBundle({
      ...baseInput,
      combinedText: '存到行业报告库',
    });
    expect(named.rule).toBe('R16');
    const namedShortcut = named.chatResultShortcut as SaveShortcut | undefined;
    expect(namedShortcut?.targetKbName).toBe('行业报告库');
    expect(namedShortcut?.matchedKb?.kbId).toBe('kb-industry');
  });

  it('「存入知识库」等泛指目的地视为未指定目的地，走默认库', () => {
    const generic = routeFeishuInboundBundle({ ...baseInput, combinedText: '存入知识库' });
    expect(generic.rule).toBe('R16');
    const genericShortcut = generic.chatResultShortcut as SaveShortcut | undefined;
    expect(genericShortcut?.targetKbName).toBeNull();
    expect(genericShortcut?.matchedKb).toBeNull();
  });

  it('含实质内容或量词结构的句子不判存库；「存 一下」不被 R9 吞掉', () => {
    expect(routeFeishuInboundBundle({ ...baseInput, combinedText: '存个草稿' }).rule).not.toBe('R16');
    expect(routeFeishuInboundBundle({ ...baseInput, combinedText: '记一下这个思路' }).rule).not.toBe('R16');

    const withContent = routeFeishuInboundBundle({
      ...baseInput,
      combinedText: '存 这个需求文档：明天要上线',
    });
    expect(withContent.rule).toBe('R9');
    expect(withContent.strippedText).toBe('这个需求文档：明天要上线');

    const spaced = routeFeishuInboundBundle({ ...baseInput, combinedText: '存 一下' });
    expect(spaced.rule).toBe('R16');
  });

  it('疑问句不是存库指令：不得因剥掉句末问号而把「存一下？」当成肯定句', () => {
    for (const text of ['存一下？', '存到竞品库？', '帮我把刚才那篇存一下？']) {
      const route = routeFeishuInboundBundle({ ...baseInput, combinedText: text });
      expect(route.rule).not.toBe('R16');
    }
    // 句号收尾的肯定指令仍然认
    expect(routeFeishuInboundBundle({ ...baseInput, combinedText: '存一下。' }).rule).toBe('R16');
  });

  it('群聊、带媒体、带链接、带回复锚点均不判存库', () => {
    expect(
      routeFeishuInboundBundle({ ...baseInput, chatType: 'group', combinedText: '存一下' }).rule,
    ).not.toBe('R16');
    expect(
      routeFeishuInboundBundle({ ...baseInput, imageCount: 1, combinedText: '存一下' }).rule,
    ).not.toBe('R16');
    expect(
      routeFeishuInboundBundle({
        ...baseInput,
        urls: ['https://example.com/a'],
        combinedText: '存一下',
      }).rule,
    ).not.toBe('R16');
    expect(
      routeFeishuInboundBundle({
        ...baseInput,
        replyToAnchorType: 'chat_result',
        combinedText: '存一下',
      }).rule,
    ).toBe('R12');
  });

  it('库名匹配忽略中间空白', () => {
    expect(matchKnowledgeBaseByName('存到行业 报告库', SAMPLE_KBS)?.kbId).toBe('kb-industry');
  });
});

describe('入库绿卡：撤回按钮、措辞与配图注记', () => {
  it('绿卡带无参数撤回回调按钮，措辞改为「长按本卡 → 回复」', () => {
    const card = buildFeishuIngestSuccessCard({
      title: '测试产出',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      chunkCount: 3,
      summary: '这是一段摘要。',
    });
    const json = JSON.stringify(card);
    expect(json).toContain('长按本卡 → 回复');
    expect(json).not.toContain('引用本卡回复');

    const callbackValues = card.body.elements
      .filter((el) => el.tag === 'button' && Array.isArray(el.behaviors))
      .flatMap((el) => el.behaviors as Array<{ type?: string; value?: unknown }>)
      .filter((behavior) => behavior.type === 'callback')
      .map((behavior) => behavior.value);
    expect(callbackValues).toContainEqual({ v: 1, kind: 'ingest_undo' });
  });

  it('配图未入库时绿卡注明仅存入文字与张数', () => {
    const card = buildFeishuIngestSuccessCard({
      title: '带图产出',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      chunkCount: 3,
      summary: '这是一段摘要。',
      omittedImageCount: 2,
    });
    const json = JSON.stringify(card);
    expect(json).toContain('仅存入文字');
    expect(json).toContain('2 张配图未入库');
  });

  it('防重卡措辞同样改为「长按本卡 → 回复」', () => {
    const card = buildFeishuIngestDedupCard({
      title: '重复资料',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      daysAgoLabel: '3 天前',
    });
    const json = JSON.stringify(card);
    expect(json).toContain('长按本卡 → 回复');
    expect(json).not.toContain('引用本卡回复');
  });

  it('绿卡写明已入库配图张数，另有未入库时如实注明', () => {
    const card = buildFeishuIngestSuccessCard({
      title: '带图产出',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      chunkCount: 3,
      summary: '这是一段摘要。',
      storedImageCount: 2,
      omittedImageCount: 1,
    });
    const json = JSON.stringify(card);
    expect(json).toContain('**配图**：2 张');
    expect(json).toContain('另有 1 张配图未入库');
    // 已入库 ≥1 张时不得再出现「仅存入文字」
    expect(json).not.toContain('仅存入文字');
  });

  it('一张配图都没入库时绿卡写明「仅存入文字」，不谎报有图', () => {
    const card = buildFeishuIngestSuccessCard({
      title: '带图产出',
      kbId: 'kb-1',
      kbName: '飞书收件箱',
      docId: 'doc-1',
      chunkCount: 3,
      summary: '这是一段摘要。',
      storedImageCount: 0,
      omittedImageCount: 2,
    });
    const json = JSON.stringify(card);
    expect(json).toContain('仅存入文字');
    expect(json).toContain('2 张配图未入库');
    expect(json).not.toContain('**配图**：');
  });

  it('判重拦下时改灰卡，如实告知已存过而非入库成功', () => {
    const card = buildFeishuIngestDuplicateSkippedCard({ kbName: '飞书收件箱' });
    const json = JSON.stringify(card);
    expect(json).toContain('已经存进《飞书收件箱》');
    expect(json).toContain('不重复存');
    expect(json).not.toContain('已入库');
    expect(json).not.toContain('ingest_undo');
  });

  it('待处理卡在带配图时改用更长的耗时预估', () => {
    const withImages = buildFeishuIngestPendingCard({
      kbName: '飞书收件箱',
      objectLabel: '定稿《测试产出》',
      hasImages: true,
    });
    expect(JSON.stringify(withImages)).toContain('10～30 秒');

    const withoutImages = buildFeishuIngestPendingCard({
      kbName: '飞书收件箱',
      objectLabel: '定稿《测试产出》',
    });
    expect(JSON.stringify(withoutImages)).toContain('3～10 秒');
  });

  it('工单 11: 四态入库卡片透出当前服务版本与目标构建版本，不误报旧版失效', () => {
    const pendingWithServing = buildFeishuIngestPendingCard({
      kbName: '行业报告库',
      objectLabel: '报告.pdf',
      servingVersion: 1,
      latestVersion: 2,
    });
    expect(JSON.stringify(pendingWithServing)).toContain('当前仍在使用 v1');
    expect(JSON.stringify(pendingWithServing)).toContain('正在构建 v2');

    const successWithVersion = buildFeishuIngestSuccessCard({
      title: '报告',
      kbId: 'kb-1',
      kbName: '行业报告库',
      docId: 'doc-1',
      chunkCount: 5,
      summary: '摘要',
      version: 2,
    });
    expect(JSON.stringify(successWithVersion)).toContain('**版本**：v2');

    const failedWithServing = buildFeishuIngestFailedCard({
      category: 'empty_or_scanned',
      reasonDetail: '解析超时',
      kbName: '行业报告库',
      servingVersion: 1,
      latestVersion: 2,
    });
    const failedJson = JSON.stringify(failedWithServing);
    expect(failedJson).toContain('v2 构建未完成');
    expect(failedJson).toContain('当前仍继续使用 v1 提供检索');

    const dedupWithVersion = buildFeishuIngestDedupCard({
      title: '报告.pdf',
      kbName: '行业报告库',
      kbId: 'kb-1',
      docId: 'doc-1',
      daysAgoLabel: '昨天',
      version: 3,
      servingVersion: 2,
    });
    expect(JSON.stringify(dedupWithVersion)).toContain('v2');
  });
});
