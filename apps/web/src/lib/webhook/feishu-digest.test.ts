import { describe, it, expect } from 'vitest';
import {
  FEISHU_DIRECT_SHORT_TEXT_MAX_CHARS,
  FEISHU_MAX_TITLE_CHARS,
  FEISHU_WEBHOOK_HOSTS,
  FEISHU_WEBHOOK_MAX_BODY_BYTES,
  MAX_BULLET_CHARS,
  RECIPIENT_FOOTER,
  RECIPIENT_SCOPE_NOTE,
  buildFeishuTextPayload,
  checkFeishuPayloadByteLimit,
  clampFeishuTitle,
  evaluateFeishuDirectShortText,
  extractDeterministicDigest,
  extractFeishuCandidateText,
  findSenderSideTerms,
  generateFeishuDigest,
  isDanglingMediaText,
  isFeishuWebhookHost,
  isMinimalFeishuPlaceholder,
  parseFeishuWebhookBusinessError,
  renderFeishuCardDigestText,
  renderFeishuDigest,
  renderFeishuDigestText,
  renderFeishuPayload,
  resolveFeishuPushTitle,
} from './feishu-digest';

/**
 * 真实回归素材：用户手机实际收到的那条推送正文（ADR-0088）。
 * 模型当年就是这么写的——它把「写给用户的话」原样发进了飞书群。
 */
const REAL_MODEL_BODY = [
  '【国内大模型编程领域深度调研报告 · 已交付】',
  '报告已在右侧工作台生成（identifier: cn-llm-coding-research-2026，标题：国内大模型编程领域深度调研报告（2026））。',
  '核心结论速览：',
  '1. 单题编程能力已追平：国产模型在 SWE-bench 类任务上与全球旗舰差距 ≤1pp，部分指标反超。',
  '2. IDE 层四分天下：大厂（字节/阿里/腾讯/百度）占据编程工具入口主导地位。',
  '3. Token 经济首次跑通：智谱 2026 中报显示 API 收入同比 +27 倍、ARR 约 16 亿美元、API 均价 +101%，首次验证商业化可行性。',
  '4. 真正短板：Terminal-Bench 类长程智能体任务落后 8–13pp，是下一阶段主战场。',
  '如需调整篇幅、补充某一厂商细颗粒数据或改为英文版，请打开右侧工作台并聚焦该产物后告知。',
].join('\n');

describe('飞书收件人正文渲染器（RecipientBody）', () => {
  it('只识别飞书域名，非飞书 Webhook 不进入渲染（hostname 白名单而非工具名）', () => {
    expect(FEISHU_WEBHOOK_HOSTS).toContain('open.feishu.cn');
    expect(isFeishuWebhookHost('open.feishu.cn')).toBe(true);
    expect(isFeishuWebhookHost('OPEN.FEISHU.CN')).toBe(true);
    expect(isFeishuWebhookHost('sub.open.feishu.cn')).toBe(true);
    // 相似域名与非飞书域名一律不渲染
    expect(isFeishuWebhookHost('open.feishu.cn.evil.com')).toBe(false);
    expect(isFeishuWebhookHost('hooks.example.com')).toBe(false);
    expect(isFeishuWebhookHost('')).toBe(false);
  });

  it('正文骨架固定：标题 + 要点 + 范围说明 + 落款，且不含任何链接', () => {
    const result = renderFeishuDigest({
      title: '国内大模型编程领域深度调研报告（2026）',
      digest: '1. 结论一\n2. 结论二\n3. 结论三',
    });
    expect(result.msg_type).toBe('text');
    const { text } = JSON.parse(result.content) as { text: string };
    expect(text).toContain('【国内大模型编程领域深度调研报告（2026）】');
    expect(text).toContain('1. 结论一');
    expect(text).toContain('3. 结论三');
    expect(text).toContain(RECIPIENT_SCOPE_NOTE);
    expect(text).toContain(RECIPIENT_FOOTER);
    // 反态：正文里不允许再出现任何回跳链接
    expect(text).not.toContain('http');
    expect(text).not.toContain('/chat?historyId=');
  });

  it('标题豁免内部词校验：作者自己的产物名可以带「工作台」', () => {
    const result = renderFeishuDigest({ title: '工作台使用体验调研', digest: '1. 结论一' });
    const { text } = JSON.parse(result.content) as { text: string };
    expect(text).toContain('【工作台使用体验调研】');
  });

  it('内部词判定正反双态：命中与不命中都可证伪', () => {
    expect(findSenderSideTerms('报告已在右侧工作台生成')).toEqual(
      expect.arrayContaining(['工作台', '右侧'])
    );
    expect(findSenderSideTerms('identifier: cn-llm-coding-research-2026')).toContain('identifier');
    expect(findSenderSideTerms('IDENTIFIER: X')).toContain('identifier');
    // 反态：正常收件人可读的句子不命中任何内部词
    expect(findSenderSideTerms('国产模型在 SWE-bench 类任务上与全球旗舰差距 ≤1pp')).toEqual([]);
  });

  it('模型要点按行过滤内部词，合规行保留并重新编号', async () => {
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: '# 报告\n正文',
      generateText: async () => ({
        text: [
          '报告已在右侧工作台生成（identifier: cn-llm-coding-research-2026）',
          '单题编程能力已追平，差距 ≤1pp',
          '如需调整篇幅，请打开右侧工作台并聚焦该产物',
          'IDE 层四分天下',
        ].join('\n'),
      }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.digest).toBe('1. 单题编程能力已追平，差距 ≤1pp\n2. IDE 层四分天下');
  });

  it('真实截图正文作为模型输出时，最终正文不含任何发送方内部词', async () => {
    const outcome = await generateFeishuDigest({
      title: '国内大模型编程领域深度调研报告（2026）',
      content: '# 报告\n正文',
      generateText: async () => ({ text: REAL_MODEL_BODY }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { text } = JSON.parse(
      renderFeishuDigest({ title: '国内大模型编程领域深度调研报告（2026）', digest: outcome.digest })
        .content
    ) as { text: string };
    expect(findSenderSideTerms(text)).toEqual([]);
    expect(text).not.toContain('cn-llm-coding-research-2026');
    // 正态：真正的结论仍然在
    expect(text).toContain('单题编程能力已追平');
  });

  it('模型输出全不合规时退回确定性提取，提取同样过滤内部词', async () => {
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: [
        '报告已在右侧工作台生成',
        '## 单题编程能力已追平',
        '国产模型在 SWE-bench 类任务上与全球旗舰差距 ≤1pp',
        '## 真正短板在长程任务',
        'Terminal-Bench 类任务落后 8–13pp',
      ].join('\n'),
      generateText: async () => ({ text: '报告已在右侧工作台生成\n如需调整请打开右侧工作台' }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(findSenderSideTerms(outcome.digest)).toEqual([]);
    expect(outcome.digest).toContain('单题编程能力已追平');
  });

  it('模型抛错时同样退回确定性提取，不阻断', async () => {
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: '# 第一章 背景\n正文内容足够长\n## 第二章 结论\n另一段足够长的正文',
      generateText: async () => {
        throw new Error('model down');
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.digest).toContain('第一章 背景');
    expect(outcome.digest).toContain('第二章 结论');
  });

  it('源文本只剩内部词时返回不可用，绝不退回模型原文', async () => {
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: '报告已在右侧工作台生成（identifier: cn-llm-coding-research-2026）',
      generateText: async () => ({ text: '报告已在右侧工作台生成' }),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBeTruthy();
  });

  it('源内容为空时直接返回不可用', async () => {
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: '   ',
      generateText: async () => ({ text: '1. 结论' }),
    });
    expect(outcome.ok).toBe(false);
  });

  it('单条要点超过上限时截断并以省略号收尾', async () => {
    const long = '长'.repeat(MAX_BULLET_CHARS + 20);
    const outcome = await generateFeishuDigest({
      title: '报告',
      content: '# 报告\n正文',
      generateText: async () => ({ text: long }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const bullet = outcome.digest.replace(/^1\.\s*/, '');
    expect(bullet.length).toBe(MAX_BULLET_CHARS + 1);
    expect(bullet.endsWith('…')).toBe(true);
  });

  it('确定性提取最多 5 条，且丢弃含内部词的行', () => {
    const bullets = extractDeterministicDigest(
      [
        '# 标题一',
        '报告已在右侧工作台生成',
        '## 标题二',
        '# 标题三',
        '# 标题四',
        '# 标题五',
        '# 标题六',
      ].join('\n')
    );
    expect(bullets.length).toBeLessThanOrEqual(5);
    expect(bullets).toContain('标题一');
    expect(bullets.some((b) => b.includes('工作台'))).toBe(false);
  });

  it('飞书 20 KB UTF-8 硬上限校验：20,480 B 通过，20,481 B 拒绝，7,862 汉字被拒', () => {
    expect(FEISHU_WEBHOOK_MAX_BODY_BYTES).toBe(20 * 1024);

    const exactOk = checkFeishuPayloadByteLimit('a'.repeat(FEISHU_WEBHOOK_MAX_BODY_BYTES));
    expect(exactOk).toEqual({ ok: true, bytes: FEISHU_WEBHOOK_MAX_BODY_BYTES });

    const overAscii = checkFeishuPayloadByteLimit('a'.repeat(FEISHU_WEBHOOK_MAX_BODY_BYTES + 1));
    expect(overAscii).toEqual({
      ok: false,
      bytes: FEISHU_WEBHOOK_MAX_BODY_BYTES + 1,
      limitBytes: FEISHU_WEBHOOK_MAX_BODY_BYTES,
    });

    // 7,862 个汉字 UTF-8 占 23,586 字节，远超 20 KB 上限
    const reportBody = JSON.stringify({ msg_type: 'text', content: JSON.stringify({ text: '字'.repeat(7862) }) });
    const overReport = checkFeishuPayloadByteLimit(reportBody);
    expect(overReport.ok).toBe(false);
    if (!overReport.ok) {
      expect(overReport.bytes).toBeGreaterThan(FEISHU_WEBHOOK_MAX_BODY_BYTES);
    }
  });

  it('支持 msg_type_content 与 plain_text 双载体渲染，超长标题截断后仍远低于 20 KB', () => {
    const longTitle = '标'.repeat(FEISHU_MAX_TITLE_CHARS + 50);
    const plainText = renderFeishuDigestText({ title: longTitle, digest: '1. 核心结论' });
    expect(plainText).toContain(`【${'标'.repeat(FEISHU_MAX_TITLE_CHARS)}…】`);
    expect(plainText).not.toContain('标'.repeat(FEISHU_MAX_TITLE_CHARS + 1));

    // 边界：恰等于 FEISHU_MAX_TITLE_CHARS 时完整保留且不加省略号
    const exactTitle = '正'.repeat(FEISHU_MAX_TITLE_CHARS);
    const exactText = renderFeishuDigestText({ title: exactTitle, digest: '1. 结论' });
    expect(exactText).toContain(`【${exactTitle}】`);
    expect(exactText).not.toContain(`${exactTitle}…`);

    const msgContentPayload = renderFeishuPayload(
      { title: '深度报告', digest: '1. 要点一' },
      'msg_type_content'
    );
    expect(msgContentPayload.msg_type).toBe('text');
    expect(typeof msgContentPayload.content).toBe('string');
    expect(checkFeishuPayloadByteLimit(JSON.stringify(msgContentPayload)).ok).toBe(true);

    const plainPayload = renderFeishuPayload(
      { title: '告警通知', digest: '1. 接口耗时升高' },
      'plain_text'
    );
    expect(plainPayload).toEqual({
      text: renderFeishuDigestText({ title: '告警通知', digest: '1. 接口耗时升高' }),
    });
    expect(checkFeishuPayloadByteLimit(JSON.stringify(plainPayload)).ok).toBe(true);
  });

  it('resolveFeishuPushTitle 智能提炼标题，避免暴力截断复合 Prompt 在数字中间', () => {
    expect(
      resolveFeishuPushTitle({
        focusTitle: '产物标题',
        directoryTitle: '目录标题',
        content: '# 正文标题\n结论',
        firstUserPrompt: '用户提示',
      })
    ).toBe('产物标题');

    expect(
      resolveFeishuPushTitle({
        directoryTitle: '目录标题',
        content: '# 正文标题\n结论',
      })
    ).toBe('目录标题');

    // 跳过无信息量泛化标题「总结」，采用正文真正主题标题
    expect(
      resolveFeishuPushTitle({
        content: '# 总结\n## 大闹天宫经典动画考据\n由上海美术电影制片厂出品',
        firstUserPrompt: '请简短调研动画电影《大闹天宫》的出品年份',
      })
    ).toBe('大闹天宫经典动画考据');

    // 复合多任务 Prompt（用户实测复现素材）提取首段核心主题，不再暴力截断为「…最后用 2」
    const realTitle = resolveFeishuPushTitle({
      content: '1961年出品，由上海美术电影制片厂制作。',
      firstUserPrompt:
        '请简短调研动画电影《大闹天宫》的出品年份，并生成一张孙悟空闹天宫插图，最后用 200 字总结',
    });
    expect(realTitle).toBe('动画电影《大闹天宫》的出品年份');
    expect(realTitle).not.toContain('最后用');

    expect(
      resolveFeishuPushTitle({
        content: '正文内容足够长的一段话。',
        firstUserPrompt: '请帮我深入分析一下动画电影《大闹天宫》的制作工艺与艺术影响力，然后发到群里',
      })
    ).toBe('《大闹天宫》要点摘要');

    // 标题长度边界：1 字忽略、2 字保留、36 字保留、37 字忽略并回退到 Prompt 主题
    expect(resolveFeishuPushTitle({ content: '# 短\n正文', firstUserPrompt: '回退主题测试' })).toBe('回退主题测试');
    expect(resolveFeishuPushTitle({ content: '# 两字\n正文', firstUserPrompt: '回退主题测试' })).toBe('两字');
    const title36 = '甲'.repeat(36);
    const title37 = '乙'.repeat(37);
    expect(resolveFeishuPushTitle({ content: `# ${title36}\n正文`, firstUserPrompt: '回退主题测试' })).toBe(title36);
    expect(resolveFeishuPushTitle({ content: `# ${title37}\n正文`, firstUserPrompt: '回退主题测试' })).toBe('回退主题测试');

    expect(resolveFeishuPushTitle({ content: '纯段落无标题', firstUserPrompt: '   \n  ' })).toBe('消息推送');
    expect(resolveFeishuPushTitle({ content: '纯段落无标题' })).toBe('消息推送');
  });

  it('过滤纯文本飞书消息中的悬空配图描述句', async () => {
    const outcome = await generateFeishuDigest({
      title: '《大闹天宫》要点摘要',
      content: '正文',
      generateText: async () => ({
        text: [
          '1. 1961年至1964年出品，由上美影制作。',
          '2. 配图把京剧脸谱式造型与工笔重彩相结合：披金甲持金箍棒的孙悟空立在云海。',
          '3. 插图展示了金色天宫。',
          '4. 详见上图对比说明。',
          '5. 影片获第二届电影百花奖最佳美术片奖。',
        ].join('\n'),
      }),
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.digest).toContain('1961年至1964年出品');
      expect(outcome.digest).toContain('最佳美术片奖');
      expect(outcome.digest).not.toContain('配图');
      expect(outcome.digest).not.toContain('插图');
      expect(outcome.digest).not.toContain('上图');
    }

    const det = extractDeterministicDigest('配图描绘了金色天宫\n影片历时四年纯手绘完成，全片近7万幅画作。');
    expect(det).toEqual(['影片历时四年纯手绘完成，全片近7万幅画作。']);
  });

  it('buildFeishuTextPayload 与 parseFeishuWebhookBusinessError 准确识别飞书业务码', () => {
    expect(buildFeishuTextPayload({ extra: 'a' }, '你好', 'msg_type_content')).toEqual({
      extra: 'a',
      msg_type: 'text',
      content: JSON.stringify({ text: '你好' }),
    });
    expect(buildFeishuTextPayload({ extra: 'a' }, '你好', 'plain_text')).toEqual({
      extra: 'a',
      text: '你好',
    });

    expect(parseFeishuWebhookBusinessError('open.feishu.cn', JSON.stringify({ code: 0, msg: 'success' }))).toBeNull();
    expect(parseFeishuWebhookBusinessError('open.feishu.cn', JSON.stringify({ StatusCode: 0 }))).toBeNull();
    expect(parseFeishuWebhookBusinessError('hooks.example.com', JSON.stringify({ code: 19024 }))).toBeNull();
    expect(parseFeishuWebhookBusinessError('open.feishu.cn', 'not-json')).toBeNull();

    const err19024 = parseFeishuWebhookBusinessError(
      'open.feishu.cn',
      JSON.stringify({ code: 19024, msg: 'Key Words Not Found' })
    );
    expect(err19024?.code).toBe(19024);
    expect(err19024?.friendlyReason).toContain('自定义关键词');

    const err11232 = parseFeishuWebhookBusinessError(
      'open.larksuite.com',
      JSON.stringify({ StatusCode: 11232, StatusMessage: 'rate limit' })
    );
    expect(err11232?.code).toBe(11232);
    expect(err11232?.friendlyReason).toContain('频率限制');

    const err19001 = parseFeishuWebhookBusinessError(
      'open.feishu.cn',
      JSON.stringify({ code: 19001, msg: 'param invalid' })
    );
    expect(err19001?.code).toBe(19001);
    expect(err19001?.friendlyReason).toContain('参数');

    const err19002 = parseFeishuWebhookBusinessError(
      'open.feishu.cn',
      JSON.stringify({ code: 19002, msg: 'missing field' })
    );
    expect(err19002?.code).toBe(19002);
    expect(err19002?.friendlyReason).toContain('必填');

    const errUnknown = parseFeishuWebhookBusinessError(
      'open.feishu.cn',
      JSON.stringify({ code: 99999, msg: 'custom fail' })
    );
    expect(errUnknown?.friendlyReason).toContain('99999');
    expect(errUnknown?.friendlyReason).toContain('custom fail');
  });

  it('受控双模短文本守卫：500 字边界、占位符、内部词、悬空配图语与候选文本提取', () => {
    expect(FEISHU_DIRECT_SHORT_TEXT_MAX_CHARS).toBe(500);

    // 正常短通知直通（含恰等于 500 字）
    expect(evaluateFeishuDirectShortText('今晚 19:00 发版，请值班同学提前检查监控告警')).toEqual({
      ok: true,
      text: '今晚 19:00 发版，请值班同学提前检查监控告警',
    });
    expect(evaluateFeishuDirectShortText('字'.repeat(500))).toEqual({
      ok: true,
      text: '字'.repeat(500),
    });

    // 超 500 字、空串、占位符、内部词与悬空配图语全部拒绝
    expect(evaluateFeishuDirectShortText('字'.repeat(501))).toEqual({ ok: false, reason: 'too_long' });
    expect(evaluateFeishuDirectShortText('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(evaluateFeishuDirectShortText(null)).toEqual({ ok: false, reason: 'empty' });
    expect(evaluateFeishuDirectShortText('...')).toEqual({ ok: false, reason: 'placeholder' });
    expect(evaluateFeishuDirectShortText('【占位】')).toEqual({ ok: false, reason: 'placeholder' });
    expect(evaluateFeishuDirectShortText('placeholder')).toEqual({ ok: false, reason: 'placeholder' });
    expect(evaluateFeishuDirectShortText('a')).toEqual({ ok: false, reason: 'placeholder' });
    expect(evaluateFeishuDirectShortText('摘要')).toEqual({ ok: false, reason: 'placeholder' });
    expect(evaluateFeishuDirectShortText('报告已在右侧工作台生成')).toEqual({
      ok: false,
      reason: 'sender_side_term',
    });
    expect(evaluateFeishuDirectShortText('详见上图对比结果')).toEqual({
      ok: false,
      reason: 'dangling_media',
    });

    expect(isMinimalFeishuPlaceholder('---')).toBe(true);
    expect(isMinimalFeishuPlaceholder('ab')).toBe(false);
    expect(isMinimalFeishuPlaceholder('数据库 CPU 升至 92%，请尽快排查')).toBe(false);
    expect(isDanglingMediaText('')).toBe(false);
    expect(isDanglingMediaText('第一行正常\n配图展示核心流程')).toBe(true);
    expect(isDanglingMediaText('第一行正常\n第二行也正常')).toBe(false);

    // 提取候选文本兼容 plain_text 与 msg_type_content（含双重序列化 JSON 对象）
    expect(extractFeishuCandidateText({ text: '  发版通知  ' }, 'plain_text')).toBe('发版通知');
    expect(extractFeishuCandidateText({ text: '   ' }, 'plain_text')).toBeNull();
    expect(extractFeishuCandidateText({ text: 123 }, 'plain_text')).toBeNull();
    expect(
      extractFeishuCandidateText({ content: JSON.stringify({ text: '  告警恢复  ' }) }, 'msg_type_content')
    ).toBe('告警恢复');
    expect(
      extractFeishuCandidateText({ content: JSON.stringify({ text: '   ' }) }, 'msg_type_content')
    ).toBeNull();
    expect(extractFeishuCandidateText({ content: '原始纯文本告警' }, 'msg_type_content')).toBe(
      '原始纯文本告警'
    );
    expect(extractFeishuCandidateText({ content: '{非合法JSON' }, 'msg_type_content')).toBe(
      '{非合法JSON'
    );
    expect(extractFeishuCandidateText({ content: '{"other":"x"}' }, 'msg_type_content')).toBe(
      '{"other":"x"}'
    );
    expect(extractFeishuCandidateText({ content: '   ' }, 'msg_type_content')).toBeNull();
  });

  it('renderFeishuCardDigestText 面向交互卡片 bodyTemplate 不重复渲染【标题】', () => {
    const cardBody = renderFeishuCardDigestText('1. 核心结论一\n2. 核心结论二');
    expect(cardBody).toBe(`1. 核心结论一\n2. 核心结论二\n\n${RECIPIENT_SCOPE_NOTE}\n${RECIPIENT_FOOTER}`);
    expect(cardBody).not.toContain('【');
    expect(clampFeishuTitle('   ')).toBe('消息推送');
    expect(clampFeishuTitle('短标题')).toBe('短标题');
  });
});
