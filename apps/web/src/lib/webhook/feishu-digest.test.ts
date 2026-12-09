import { describe, it, expect } from 'vitest';
import {
  FEISHU_WEBHOOK_HOSTS,
  buildWorkspaceDeepLink,
  extractDeterministicDigest,
  generateFeishuDigest,
  isFeishuWebhookHost,
  renderFeishuDigest,
} from './feishu-digest';

describe('飞书交付渲染器（FeishuWebhookDigest）', () => {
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

  it('渲染三段式正文：标题、摘要、可点回的深链', () => {
    const result = renderFeishuDigest({
      title: '国内大模型编程领域深度调研报告',
      digest: '1. 结论一\n2. 结论二\n3. 结论三',
      conversationId: 'conv-1',
      artifactId: 'art-1',
      origin: 'https://app.example.com/',
    });
    expect(result.msg_type).toBe('text');
    const content = JSON.parse(result.content) as { text: string };
    expect(content.text).toContain('【国内大模型编程领域深度调研报告】');
    expect(content.text).toContain('1. 结论一');
    expect(content.text).toContain('https://app.example.com/chat?historyId=conv-1&artifactId=art-1');
  });

  it('摘要为空时降级为标题+深链，仍是收件人可读内容', () => {
    const result = renderFeishuDigest({
      title: '报告',
      digest: '   ',
      conversationId: 'conv-1',
      artifactId: 'art-1',
    });
    const content = JSON.parse(result.content) as { text: string };
    expect(content.text).toContain('【报告】');
    expect(content.text).toContain('/chat?historyId=conv-1&artifactId=art-1');
    expect(content.text).not.toContain('undefined');
  });

  it('深链只带存在的标识，缺省时不含空参数', () => {
    expect(buildWorkspaceDeepLink({})).toBe('/chat');
    expect(buildWorkspaceDeepLink({ conversationId: 'c' })).toBe('/chat?historyId=c');
    expect(buildWorkspaceDeepLink({ artifactId: 'a' })).toBe('/chat?artifactId=a');
    expect(
      buildWorkspaceDeepLink({ conversationId: 'c', artifactId: 'a', origin: 'https://x.io/' })
    ).toBe('https://x.io/chat?historyId=c&artifactId=a');
  });

  it('轻量摘要模型输出被采用；模型抛错时降级为确定性提取，不阻断', async () => {
    const ok = await generateFeishuDigest({
      title: '报告',
      content: '# 章节\n正文',
      generateText: async () => ({ text: '1. 结论一\n2. 结论二' }),
    });
    expect(ok).toBe('1. 结论一\n2. 结论二');

    const fallback = await generateFeishuDigest({
      title: '报告',
      content: '# 第一章 背景\n正文内容足够长\n## 第二章 结论\n另一段足够长的正文',
      generateText: async () => {
        throw new Error('model down');
      },
    });
    expect(fallback).toContain('第一章 背景');
    expect(fallback).toContain('第二章 结论');
  });

  it('确定性提取从标题与段落首句取要点，最多 5 条且截断到上限', () => {
    const content = [
      '# 标题一',
      '段落正文一足够长',
      '## 标题二',
      '段落正文二',
      '# 标题三',
      '# 标题四',
      '# 标题五',
      '# 标题六',
    ].join('\n');
    const digest = extractDeterministicDigest(content, 80);
    expect(digest.split('\n').length).toBeLessThanOrEqual(5);
    expect(digest.length).toBeLessThanOrEqual(80);
    expect(digest).toContain('1. 标题一');
  });
});
