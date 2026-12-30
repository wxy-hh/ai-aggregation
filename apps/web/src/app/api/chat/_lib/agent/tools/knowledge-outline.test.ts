import { describe, it, expect, vi } from 'vitest';
import { createKnowledgeOutlineTool } from './knowledge-outline';
import type { ToolExecutionContext } from '@/lib/agent/registry';
import type { DocumentOutline } from '@repo/shared';

describe('knowledge_outline 只读大纲工具单元测试 (TC06 / ADR-0036)', () => {
  const mockContext: ToolExecutionContext = {
    userId: 'user-alice',
    signal: new AbortController().signal,
    errorId: 'err-outline-123',
  };

  const sampleOutline: DocumentOutline = {
    version: 1,
    totalNodes: 4,
    maxDepth: 3,
    tree: [
      {
        id: 'node_1',
        title: '1. 总体设计',
        level: 1,
        headingPath: '1. 总体设计',
        chunkRange: [0, 2],
        tokenCount: 600,
        children: [
          {
            id: 'node_2',
            title: '1.1 技术架构',
            level: 2,
            headingPath: '1. 总体设计 > 1.1 技术架构',
            chunkRange: [0, 1],
            tokenCount: 400,
            children: [
              {
                id: 'node_3',
                title: '1.1.1 存储选型',
                level: 3,
                headingPath: '1. 总体设计 > 1.1 技术架构 > 1.1.1 存储选型',
                chunkRange: [1, 1],
                tokenCount: 200,
                children: [],
              },
            ],
          },
        ],
      },
      {
        id: 'node_4',
        title: '2. 权限模型',
        level: 1,
        headingPath: '2. 权限模型',
        chunkRange: [3, 4],
        tokenCount: 500,
        children: [],
      },
    ],
  };

  it('1. 知识库大纲核心契约：越权或不存在时物理拦截，合法文档输出标准 Markdown 层级大纲', async () => {
    // 1. 越权或不存在文档坚决物理拦截 (QA-010 / P-W1)
    const mockFindDocFail = vi.fn().mockResolvedValue(null);
    const toolFail = createKnowledgeOutlineTool({
      findDocumentFn: mockFindDocFail,
    });
    await expect(toolFail.execute({ documentId: 'doc-of-bob' }, mockContext)).rejects.toThrow(
      '指定的文档不存在或无权访问'
    );

    // 2. 合法文档输出标准 Markdown 层级大纲
    const mockFindDocSuccess = vi.fn().mockResolvedValue({
      id: 'doc-1',
      name: '架构方案.md',
      knowledgeBaseId: 'kb-1',
      metadata: { outline: sampleOutline },
    });
    const toolSuccess = createKnowledgeOutlineTool({
      findDocumentFn: mockFindDocSuccess,
    });
    const result = await toolSuccess.execute({ documentId: 'doc-1' }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('1. 总体设计');
    expect(result.contentForModel).toContain('2. 权限模型');
  });

  it('2. 参数校验与基础调用输出正常大纲', async () => {
    const mockFindDoc = vi.fn().mockResolvedValue({
      id: 'doc-1',
      name: '架构方案.md',
      knowledgeBaseId: 'kb-1',
      metadata: { outline: sampleOutline },
    });

    const tool = createKnowledgeOutlineTool({
      findDocumentFn: mockFindDoc,
    });

    const result = await tool.execute({ documentId: 'doc-1' }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('1. 总体设计');
    expect(result.contentForModel).toContain('2. 权限模型');
  });

  it('3. 传入 maxDepth: 2 参数时，返回的大纲树严格截断至二级，三级子标题被收敛', async () => {
    const mockFindDoc = vi.fn().mockResolvedValue({
      id: 'doc-1',
      name: '架构方案.md',
      knowledgeBaseId: 'kb-1',
      metadata: { outline: sampleOutline },
    });

    const tool = createKnowledgeOutlineTool({
      findDocumentFn: mockFindDoc,
    });

    // 默认 maxDepth 为 2
    const result = await tool.execute({ documentId: 'doc-1', maxDepth: 2 }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('1. 总体设计');
    expect(result.contentForModel).toContain('1.1 技术架构');
    // 三级标题应该被截断过滤掉
    expect(result.contentForModel).not.toContain('1.1.1 存储选型');

    // 若展开到 maxDepth: 3，则包含三级标题
    const resultDepth3 = await tool.execute({ documentId: 'doc-1', maxDepth: 3 }, mockContext);
    expect(resultDepth3.contentForModel).toContain('1.1.1 存储选型');
  });

  it('4. 针对存量未生成大纲的旧文档，返回友好降级引导提示，不中断调用链路', async () => {
    // 模拟存量旧文档，metadata 中无 outline 字段
    const mockFindDoc = vi.fn().mockResolvedValue({
      id: 'doc-legacy',
      name: '历史规范.txt',
      knowledgeBaseId: 'kb-1',
      metadata: { tags: ['历史'] },
    });

    const tool = createKnowledgeOutlineTool({
      findDocumentFn: mockFindDoc,
    });

    const result = await tool.execute({ documentId: 'doc-legacy' }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('暂无多级章节大纲');
    expect(result.contentForModel).toContain('建议直接调用 knowledge_search 工具');
    expect(result.summaryForDisplay).toContain('暂无多级大纲');
  });

  it('5. 无文档参数时支持汇总输出知识库文档大纲列表', async () => {
    const mockFindDocs = vi.fn().mockResolvedValue([
      {
        id: 'doc-1',
        name: '系统设计',
        knowledgeBaseId: 'kb-1',
        metadata: { outline: sampleOutline },
      },
      {
        id: 'doc-2',
        name: '无大纲文档',
        knowledgeBaseId: 'kb-1',
        metadata: {},
      },
    ]);

    const tool = createKnowledgeOutlineTool({
      findDocumentsWithOutlinesFn: mockFindDocs,
    });

    const result = await tool.execute({ knowledgeBaseId: 'kb-1' }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('【知识库可用文档大纲总览】');
    expect(result.contentForModel).toContain('系统设计');
    expect(result.contentForModel).toContain('无大纲文档');
  });

  it('6. 按知识库名称寻址：只列该库文档并报出该库文档总数', async () => {
    const tool = createKnowledgeOutlineTool({
      findKnowledgeBasesFn: async () => [
        { id: 'kb-feishu', name: '飞书笔记' },
        { id: 'kb-eng', name: '工程文档' },
      ],
      findDocumentsWithOutlinesFn: async (_userId: string, kbId?: string) =>
        kbId === 'kb-feishu'
          ? [
              {
                id: 'doc-1',
                name: '@土豆姐Lauren的那些神级提示词',
                knowledgeBaseId: 'kb-feishu',
                metadata: {},
              },
              {
                id: 'doc-2',
                name: '榨干 Claude Code 的 16 个实用小技巧',
                knowledgeBaseId: 'kb-feishu',
                metadata: {},
              },
            ]
          : [],
      countDocumentsFn: async () => 3,
    });

    const result = await tool.execute({ knowledgeBaseName: '飞书笔记' }, mockContext);

    expect(result.contentForModel).toContain('@土豆姐Lauren的那些神级提示词');
    expect(result.contentForModel).toContain('榨干 Claude Code 的 16 个实用小技巧');
    expect(result.contentForModel).not.toContain('工程文档');
    expect(result.contentForModel).toContain('共 3 篇');
    // 清单被截断时必须明说只列了前 N 篇，不能让用户以为看到的是全部
    expect(result.contentForModel).toContain('仅列出前 2 篇');
  });

  it('7. 库名不存在时提示并列出可用库名，不返回任何文档清单', async () => {
    const tool = createKnowledgeOutlineTool({
      findKnowledgeBasesFn: async () => [{ id: 'kb-feishu', name: '飞书笔记' }],
      findDocumentsWithOutlinesFn: async () => [
        { id: 'doc-1', name: '不该出现的文档', knowledgeBaseId: 'kb-feishu', metadata: {} },
      ],
    });

    const result = await tool.execute({ knowledgeBaseName: '不存在的库' }, mockContext);

    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('未找到');
    expect(result.contentForModel).toContain('《飞书笔记》');
    expect(result.contentForModel).not.toContain('不该出现的文档');
  });

  it('8. 库名与库 ID 同时传入时以 ID 为准，文档清单按 ID 取', async () => {
    const mockFindDocs = vi.fn().mockResolvedValue([
      { id: 'doc-1', name: '按 ID 取到的文档', knowledgeBaseId: 'kb-id', metadata: {} },
    ]);
    const tool = createKnowledgeOutlineTool({
      findKnowledgeBasesFn: async () => [{ id: 'kb-name', name: '飞书笔记' }],
      findDocumentsWithOutlinesFn: mockFindDocs,
      countDocumentsFn: async () => 1,
    });

    const result = await tool.execute(
      { knowledgeBaseId: 'kb-id', knowledgeBaseName: '飞书笔记' },
      mockContext
    );

    expect(mockFindDocs.mock.calls[0]?.[1]).toBe('kb-id');
    expect(result.contentForModel).toContain('按 ID 取到的文档');
  });

  it('9. 文档总数与列出篇数一致时不提示截断', async () => {
    const tool = createKnowledgeOutlineTool({
      findDocumentsWithOutlinesFn: async () => [
        { id: 'doc-1', name: '文档一', knowledgeBaseId: 'kb-1', metadata: {} },
        { id: 'doc-2', name: '文档二', knowledgeBaseId: 'kb-1', metadata: {} },
      ],
      countDocumentsFn: async () => 2,
    });

    const result = await tool.execute({ knowledgeBaseId: 'kb-1' }, mockContext);

    expect(result.contentForModel).toContain('共 2 篇');
    expect(result.contentForModel).not.toContain('仅列出前');
  });

  it('10. 文档总数统计失败时降级为不报总数，文档清单照常返回', async () => {
    const tool = createKnowledgeOutlineTool({
      findDocumentsWithOutlinesFn: async () => [
        { id: 'doc-1', name: '文档一', knowledgeBaseId: 'kb-1', metadata: {} },
      ],
      countDocumentsFn: async () => {
        throw new Error('统计失败');
      },
    });

    const result = await tool.execute({ knowledgeBaseId: 'kb-1' }, mockContext);

    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('文档一');
    // 统计失败时不得谎报总数
    expect(result.contentForModel).not.toContain('共 ');
  });

  it('11. 不传任何库参数时按用户域列出文档，不做库过滤', async () => {
    const mockFindDocs = vi.fn().mockResolvedValue([
      { id: 'doc-1', name: '任意库的文档', knowledgeBaseId: 'kb-任意', metadata: {} },
    ]);
    const tool = createKnowledgeOutlineTool({
      findDocumentsWithOutlinesFn: mockFindDocs,
      countDocumentsFn: async () => 1,
    });

    const result = await tool.execute({}, mockContext);

    expect(mockFindDocs.mock.calls[0]?.[1]).toBeUndefined();
    expect(result.contentForModel).toContain('任意库的文档');
  });

  it('12. 显式授权范围下拒绝越界库/文档，未传参时过滤文档清单不越界（工单 17）', async () => {
    const tool = createKnowledgeOutlineTool({
      findDocumentFn: async (_u, id) => ({
        id,
        name: id === 'doc-ok' ? '授权文档' : '越界文档',
        knowledgeBaseId: id === 'doc-ok' ? 'kb-ok' : 'kb-other',
        metadata: {},
      }),
      findDocumentsWithOutlinesFn: async () => [
        { id: 'doc-ok', name: '授权文档', knowledgeBaseId: 'kb-ok', metadata: {} },
        { id: 'doc-other', name: '越界文档', knowledgeBaseId: 'kb-other', metadata: {} },
      ],
      countDocumentsFn: async () => 2,
    });
    const authCtx = {
      ...mockContext,
      authorizedKnowledgeScope: {
        mode: 'explicit' as const,
        allowedKnowledgeBaseIds: ['kb-ok'],
      },
    };

    const denied = await tool.execute({ knowledgeBaseId: 'kb-other' }, authCtx);
    expect(denied.ok).toBe(false);
    expect(denied.contentForModel).toContain('超出当前会话授权范围');

    const deniedDoc = await tool.execute({ documentId: 'doc-other' }, authCtx);
    expect(deniedDoc.ok).toBe(false);
    expect(deniedDoc.contentForModel).toContain('超出当前会话授权范围');

    const listed = await tool.execute({}, authCtx);
    expect(listed.ok).toBe(true);
    expect(listed.contentForModel).toContain('授权文档');
    expect(listed.contentForModel).not.toContain('越界文档');

    const skipped = await tool.execute(
      {},
      { ...mockContext, authorizedKnowledgeScope: { mode: 'skipped' } }
    );
    expect(skipped.ok).toBe(false);
    expect(skipped.summaryForDisplay).toBe('本轮未检索');
  });

  it('13. 工单 20: metadata.parseCoverage 存在时显式披露收录/遗漏范围与原因，未全覆盖时禁宣称全表极值', async () => {
    const tool = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-wide',
        name: '监控宽表.xlsx',
        knowledgeBaseId: 'kb-1',
        metadata: {
          outline: sampleOutline,
          parseCoverage: {
            status: 'partial',
            sheets: [
              {
                name: '指标明细',
                totalRows: 600,
                includedRows: 500,
                omittedRows: 100,
                totalColumns: 70,
                includedColumns: 64,
                omittedColumns: 6,
                columnSplit: true,
                reasons: ['仅收录前 500 行', '仅收录前 64 列'],
              },
            ],
            pages: {
              totalPages: 5,
              includedPages: 4,
              emptyPages: [3],
              omittedPages: [3],
              reasons: ['第 3 页为空白页'],
            },
            chunks: { generated: 50, omitted: 4, maxChunksLimit: 50 },
            omissionReasons: ['仅收录前 500 行', '超出 50 切片上限'],
            fullTableExtremumSafe: false,
          },
        },
      }),
    });

    const result = await tool.execute({ documentId: 'doc-wide' }, mockContext);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('部分收录');
    expect(result.contentForModel).toContain('指标明细');
    expect(result.contentForModel).toContain('500/600');
    expect(result.contentForModel).toContain('64/70');
    expect(result.contentForModel).toContain('第 3 页');
    expect(result.contentForModel).toContain('仅收录前 500 行');
    expect(result.contentForModel).toContain('不得宣称全表极值');
  });

  it('14. parseCoverage 边界：数组忽略、完整收录提示、空 sheets 与空 reasons 均不误输出', async () => {
    // 非对象数组 parseCoverage 不输出覆盖提示
    const toolArr = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-arr',
        name: '数组元数据.md',
        knowledgeBaseId: 'kb-1',
        metadata: { outline: sampleOutline, parseCoverage: ['invalid'] },
      }),
    });
    const resArr = await toolArr.execute({ documentId: 'doc-arr' }, mockContext);
    expect(resArr.contentForModel).not.toContain('【解析覆盖范围】');

    // status=complete 且 fullTableExtremumSafe=true 输出「完整收录」，空 sheets 不输出工作表行
    const toolComplete = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-full',
        name: '完整文档.md',
        knowledgeBaseId: 'kb-1',
        metadata: {
          outline: sampleOutline,
          parseCoverage: {
            status: 'complete',
            fullTableExtremumSafe: true,
            sheets: [],
          },
        },
      }),
    });
    const resComplete = await toolComplete.execute({ documentId: 'doc-full' }, mockContext);
    expect(resComplete.contentForModel).toContain('完整收录');
    expect(resComplete.contentForModel).not.toContain('工作表「');

    // status=complete 但 fullTableExtremumSafe=false 仍按「部分收录」披露；空 reasons 不输出原因行
    const toolUnsafe = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-unsafe',
        name: '非全表极值安全.xlsx',
        knowledgeBaseId: 'kb-1',
        metadata: {
          outline: sampleOutline,
          parseCoverage: {
            status: 'complete',
            fullTableExtremumSafe: false,
            sheets: [
              {
                name: '汇总',
                totalRows: 10,
                includedRows: 10,
                omittedRows: 0,
                totalColumns: 5,
                includedColumns: 5,
                omittedColumns: 0,
                columnSplit: false,
                reasons: [],
              },
            ],
          },
        },
      }),
    });
    const resUnsafe = await toolUnsafe.execute({ documentId: 'doc-unsafe' }, mockContext);
    expect(resUnsafe.contentForModel).toContain('部分收录');
    expect(resUnsafe.contentForModel).toContain('工作表「汇总」');
    expect(resUnsafe.contentForModel).not.toContain('原因：');

    // sheets 缺失（undefined）与非数组时均不应抛出遍历异常
    const toolNoSheets = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-nosheets',
        name: '无工作表.md',
        knowledgeBaseId: 'kb-1',
        metadata: {
          outline: sampleOutline,
          parseCoverage: {
            status: 'complete',
            fullTableExtremumSafe: true,
          },
        },
      }),
    });
    const resNoSheets = await toolNoSheets.execute({ documentId: 'doc-nosheets' }, mockContext);
    expect(resNoSheets.ok).toBe(true);
    expect(resNoSheets.contentForModel).toContain('完整收录');
    expect(resNoSheets.contentForModel).not.toContain('工作表「');

    // pages.emptyPages 为空数组时不输出「空/未提取页」
    const toolNoEmptyPages = createKnowledgeOutlineTool({
      findDocumentFn: async () => ({
        id: 'doc-nopagegap',
        name: '无空页.pdf',
        knowledgeBaseId: 'kb-1',
        metadata: {
          outline: sampleOutline,
          parseCoverage: {
            status: 'complete',
            fullTableExtremumSafe: true,
            pages: { totalPages: 4, includedPages: 4, emptyPages: [] },
          },
        },
      }),
    });
    const resNoEmptyPages = await toolNoEmptyPages.execute({ documentId: 'doc-nopagegap' }, mockContext);
    expect(resNoEmptyPages.ok).toBe(true);
    expect(resNoEmptyPages.contentForModel).toContain('有效 4/4 页');
    expect(resNoEmptyPages.contentForModel).not.toContain('空/未提取页');
  });
});
