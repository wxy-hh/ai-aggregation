import { describe, it, expect } from 'vitest';
import {
  FEISHU_WEBHOOK_HOSTS,
  MAX_BULLET_CHARS,
  RECIPIENT_FOOTER,
  RECIPIENT_SCOPE_NOTE,
  extractDeterministicDigest,
  findSenderSideTerms,
  generateFeishuDigest,
  isFeishuWebhookHost,
  renderFeishuDigest,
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
});
