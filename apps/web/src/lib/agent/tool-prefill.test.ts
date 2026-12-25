/**
 * tool-prefill.test.ts —— 工具预填纯函数单元测试
 */

import { describe, it, expect } from 'vitest';
import {
  isPlaceholderWebhookUrl,
  buildSafeAiCompletionPrompt,
} from './tool-prefill';

describe('isPlaceholderWebhookUrl', () => {
  it('命中常见示例占位域名及其子域与占位关键词时返回 true', () => {
    expect(isPlaceholderWebhookUrl('https://api.example.com/hook')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://example.com')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://sub.example.org/v1')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://api.example.net/test')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://hook.xxx.com/send')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://my-placeholder.service.cn/api')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://your-domain.com/hook')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://yourdomain.cn/hook')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://demo-domain.io/hook')).toBe(true);
    expect(isPlaceholderWebhookUrl('https://my-domain.io/hook')).toBe(true);
  });

  it('真实公网业务域名与空串/非法 URL 返回 false', () => {
    expect(isPlaceholderWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abc')).toBe(false);
    expect(isPlaceholderWebhookUrl('https://oapi.dingtalk.com/robot/send')).toBe(false);
    expect(isPlaceholderWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send')).toBe(false);
    expect(isPlaceholderWebhookUrl('https://api.github.com/repos/owner/repo')).toBe(false);
    expect(isPlaceholderWebhookUrl('https://myexample.com/api')).toBe(false);
    expect(isPlaceholderWebhookUrl('')).toBe(false);
    expect(isPlaceholderWebhookUrl('not-a-valid-url')).toBe(false);
    expect(isPlaceholderWebhookUrl('mailto:user@example.com')).toBe(false);
  });
});

describe('buildSafeAiCompletionPrompt', () => {
  it('仅保留 origin + pathname、方法与参数名类型，彻底剥离敏感 query 与 hash', () => {
    const prompt = buildSafeAiCompletionPrompt({
      method: 'POST',
      url: 'https://oapi.dingtalk.com/robot/send?access_token=secret_123&key=abc#frag',
      params: [
        { name: 'title', type: 'string', required: true, description: '' },
        { name: 'count', type: 'number', required: false, description: '' },
      ],
    });

    expect(prompt).toContain('POST');
    expect(prompt).toContain('https://oapi.dingtalk.com/robot/send');
    expect(prompt).toContain('title(string)');
    expect(prompt).toContain('count(number)');
    expect(prompt).not.toContain('secret_123');
    expect(prompt).not.toContain('access_token');
    expect(prompt).not.toContain('abc');
    expect(prompt).not.toContain('#frag');
    expect(prompt.length).toBeLessThanOrEqual(450);
  });

  it('无参数与非法 URL 时也能生成安全且长度受控的摘要', () => {
    const prompt = buildSafeAiCompletionPrompt({
      method: 'GET',
      url: 'api.github.com/repos?token=tok_xyz',
      params: [],
    });

    expect(prompt).toContain('GET');
    expect(prompt).toContain('api.github.com/repos');
    expect(prompt).not.toContain('tok_xyz');
    expect(prompt).not.toContain('参数：');
    expect(prompt.length).toBeLessThanOrEqual(450);
  });

  it('超长地址与 20 个参数时严格截断在 450 字符以内', () => {
    const prompt = buildSafeAiCompletionPrompt({
      method: 'POST',
      url: `https://api.service.com/${'segment/'.repeat(50)}endpoint?secret=hidden`,
      params: Array.from({ length: 25 }, (_, i) => ({
        name: `param_long_name_${i}`,
        type: 'string' as const,
        required: true,
        description: '',
      })),
    });

    expect(prompt.length).toBeLessThanOrEqual(450);
    expect(prompt).not.toContain('hidden');
  });
});
