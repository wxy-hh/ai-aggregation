import { describe, expect, it } from 'vitest';
import { resolveConnectorDocBody } from './source-body';

describe('resolveConnectorDocBody', () => {
  it('工作台打开且有聚焦产物时取聚焦产物全文', () => {
    const result = resolveConnectorDocBody({
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'a1', type: 'markdown', title: '年度规划' }],
        focus: { id: 'a1', type: 'markdown', title: '年度规划', content: '# 年度规划\n\n完整正文' },
      },
      messages: [
        { role: 'assistant', content: '我已经生成了报告，请查看右侧工作台。' },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      markdown: '# 年度规划\n\n完整正文',
      suggestedTitle: '年度规划',
    });
  });

  it('聚焦代码产物时包裹为代码块', () => {
    const result = resolveConnectorDocBody({
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'c1', type: 'code', title: '脚本' }],
        focus: { id: 'c1', type: 'code', title: '脚本', content: 'console.log(1)' },
      },
      messages: [],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.markdown).toContain('console.log(1)');
      expect(result.markdown.startsWith('```')).toBe(true);
      expect(result.markdown.endsWith('```')).toBe(true);
    }
  });

  it('会话没有任何产物时回退到最近一条非空助手回复', () => {
    const result = resolveConnectorDocBody({
      artifactContext: undefined,
      messages: [
        { role: 'user', content: '介绍一下 SQL 索引' },
        { role: 'assistant', content: '第一版回答' },
        { role: 'assistant', content: '   ' },
        { role: 'assistant', content: '最终完整回答' },
      ],
    });
    expect(result).toMatchObject({ ok: true, markdown: '最终完整回答' });
  });

  it('会话有产物但工作台关闭时不给原文并说明原因（不返回上一条回答）', () => {
    const result = resolveConnectorDocBody({
      artifactContext: {
        workspaceOpen: false,
        directory: [{ id: 'a1', type: 'markdown', title: '年度规划' }],
      },
      messages: [{ role: 'assistant', content: '报告已在右侧生成，你可以点击卡片查看。' }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('工作台');
      expect(result.reason).toContain('发送到');
    }
  });

  it('工作台展开标记为真但聚焦内容为空且会话有产物时也不回退', () => {
    const result = resolveConnectorDocBody({
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'a1', type: 'markdown', title: '空产物' }],
      },
      messages: [{ role: 'assistant', content: '刚才的回答' }],
    });
    expect(result.ok).toBe(false);
  });

  it('既没有产物也没有助手回复时返回无内容原因', () => {
    const result = resolveConnectorDocBody({
      artifactContext: undefined,
      messages: [{ role: 'user', content: '存一下' }],
    });
    expect(result.ok).toBe(false);
  });

  it('产物正文超过 512 KB 字节上限时拒绝签发', () => {
    const result = resolveConnectorDocBody({
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'a1', type: 'markdown', title: '超长报告' }],
        focus: { id: 'a1', type: 'markdown', title: '超长报告', content: '中'.repeat(200_000) },
      },
      messages: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('上限');
  });
});
