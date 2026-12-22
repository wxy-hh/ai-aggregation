/**
 * body-template.test.ts —— JSON AST 请求体模板校验、安全插值与存量飞书兼容性测试
 */

import { describe, it, expect } from 'vitest';
import {
  MAX_BODY_TEMPLATE_BYTES,
  MAX_BODY_TEMPLATE_DEPTH,
  validateBodyTemplate,
  renderBodyTemplate,
  normalizeLegacyFeishuBody,
} from './body-template';

describe('validateBodyTemplate 合法性校验', () => {
  it('接受合法顶层 JSON 对象模板并返回解析对象', () => {
    const raw = JSON.stringify({ msgtype: 'markdown', markdown: { title: '{{title}}', text: '{{text}}' } });
    const res = validateBodyTemplate(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.parsed).toEqual({
        msgtype: 'markdown',
        markdown: { title: '{{title}}', text: '{{text}}' },
      });
    }
  });

  it('拒绝非法 JSON、顶层数组、原始值与 null', () => {
    for (const invalid of ['{bad', '[]', '"hello"', '123', 'true', 'null', '']) {
      const res = validateBodyTemplate(invalid);
      expect(res.ok, `应拒绝非法模板: ${invalid}`).toBe(false);
    }
  });

  it('拒绝超过 16 KB（UTF-8）的模板', () => {
    const oversized = JSON.stringify({ text: '测'.repeat(6000) });
    expect(Buffer.byteLength(oversized, 'utf8')).toBeGreaterThan(MAX_BODY_TEMPLATE_BYTES);
    const res = validateBodyTemplate(oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain('16 KB');
    }
  });

  it('拒绝嵌套深度超过 16 层的模板，恰等于 16 层允许通过', () => {
    let exact: Record<string, unknown> = { leaf: '{{x}}' };
    for (let i = 1; i < MAX_BODY_TEMPLATE_DEPTH; i++) {
      exact = { child: exact };
    }
    expect(validateBodyTemplate(JSON.stringify(exact)).ok).toBe(true);

    const tooDeep = { root: exact };
    const res = validateBodyTemplate(JSON.stringify(tooDeep));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain('16 层');
    }

    // 嵌套数组同样受 16 层深度上限约束
    let nestedArray: unknown = 'leaf';
    for (let i = 0; i < MAX_BODY_TEMPLATE_DEPTH; i++) {
      nestedArray = [nestedArray];
    }
    const deepArrayRes = validateBodyTemplate(JSON.stringify({ list: nestedArray }));
    expect(deepArrayRes.ok).toBe(false);
    if (!deepArrayRes.ok) {
      expect(deepArrayRes.reason).toContain('16 层');
    }
  });

  it('UTF-8 体积恰等于 16 KB 边界时允许通过', () => {
    const prefix = '{"t":"';
    const suffix = '"}';
    const exactRaw = `${prefix}${'a'.repeat(MAX_BODY_TEMPLATE_BYTES - prefix.length - suffix.length)}${suffix}`;
    expect(new TextEncoder().encode(exactRaw).byteLength).toBe(MAX_BODY_TEMPLATE_BYTES);
    expect(validateBodyTemplate(exactRaw).ok).toBe(true);
  });
});

describe('renderBodyTemplate JSON AST 安全插值', () => {
  it('字符串含双引号、换行、反斜杠时不会破坏 JSON 结构或注入额外字段', () => {
    const template = JSON.stringify({
      msgtype: 'text',
      text: { content: '前缀 {{text}} 后缀' },
    });
    const malicious = '第一行\n第二行 "}, "injected": true, "x": "\\path';
    const rendered = renderBodyTemplate(template, { text: malicious });
    expect(rendered).toEqual({
      msgtype: 'text',
      text: { content: `前缀 ${malicious} 后缀` },
    });
    expect(Object.keys(rendered)).toEqual(['msgtype', 'text']);
    expect(() => JSON.parse(JSON.stringify(rendered))).not.toThrow();
  });

  it('整串精确匹配占位符时保留 number 与 boolean 原生类型，混合文本则按字符串拼接', () => {
    const template = JSON.stringify({
      count: '{{count}}',
      urgent: '{{urgent}}',
      label: '共 {{count}} 条（紧急：{{urgent}}）',
      extra: '{{obj}}',
      missing: '{{absent}}',
    });
    const rendered = renderBodyTemplate(template, {
      count: 42,
      urgent: false,
      obj: { k: 'v' },
    });
    expect(rendered).toEqual({
      count: 42,
      urgent: false,
      label: '共 42 条（紧急：false）',
      extra: '{"k":"v"}',
      missing: '',
    });
  });

  it('飞书交互式卡片模板可选 title 为空时自动兜底为「消息通知」，非空时保留原值', () => {
    const feishuTemplate = JSON.stringify({
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          title: { tag: 'plain_text', content: '{{title}}' },
        },
        elements: [{ tag: 'markdown', content: '{{text}}' }],
      },
    });
    const withoutTitle = renderBodyTemplate(feishuTemplate, { text: '正文内容' });
    expect(withoutTitle).toMatchObject({
      card: { header: { title: { content: '消息通知' } } },
    });

    const withTitle = renderBodyTemplate(feishuTemplate, {
      title: '发布通知',
      text: '正文内容',
    });
    expect(withTitle).toMatchObject({
      card: { header: { title: { content: '发布通知' } } },
    });

    const customFallback = renderBodyTemplate(
      feishuTemplate,
      { title: '   ', text: '正文内容' },
      { feishuCardTitleFallback: '群机器人提醒' }
    );
    expect(customFallback).toMatchObject({
      card: { header: { title: { content: '群机器人提醒' } } },
    });
  });

  it('模板非法时抛出中文错误', () => {
    expect(() => renderBodyTemplate('not-json', {})).toThrow(/模板/);
  });
});

describe('normalizeLegacyFeishuBody 存量飞书请求体兼容', () => {
  it('将扁平 { text } 封装为飞书 v2 标准对象 { msg_type, content }', () => {
    expect(normalizeLegacyFeishuBody({ text: '大家好' })).toEqual({
      msg_type: 'text',
      content: { text: '大家好' },
    });
  });

  it('将双重序列化的 content JSON 字符串自动解包为标准对象', () => {
    expect(
      normalizeLegacyFeishuBody({
        msg_type: 'text',
        content: JSON.stringify({ text: '来自历史工具' }),
      })
    ).toEqual({
      msg_type: 'text',
      content: { text: '来自历史工具' },
    });
  });

  it('content 非法 JSON 或解包后非对象时保持原样；非对象入参返回空对象', () => {
    expect(normalizeLegacyFeishuBody({ msg_type: 'text', content: 'plain-string' })).toEqual({
      msg_type: 'text',
      content: 'plain-string',
    });
    expect(normalizeLegacyFeishuBody({ msg_type: 'text', content: '[1,2]' })).toEqual({
      msg_type: 'text',
      content: '[1,2]',
    });
    expect(normalizeLegacyFeishuBody(null)).toEqual({});
    expect(normalizeLegacyFeishuBody('str')).toEqual({});
  });
});
