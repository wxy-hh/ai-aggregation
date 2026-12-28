import { describe, expect, it } from 'vitest';
import {
  buildEvidenceCanonicalKey,
  sanitizeCitationAnchor,
  sanitizeCitationRecord,
  stripToolCallCitationSnapshots,
  summarizeCitedDocuments,
  type CitationAnchor,
} from '../rag-retrieval';

describe('引用最小定位剥离工具（ADR-0106）', () => {
  it('sanitizeCitationAnchor 仅保留最小必要定位字段并移除一切原文副本', () => {
    const raw = {
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '保密手册.md',
      documentVersion: 2,
      chunkIndex: 3,
      pageNumber: 5,
      headingPath: '第2章/条款3',
      snippet: '不应保留的切片摘要',
      content: '不应保留的正文内容',
      text: '不应保留的 text',
      rawText: '不应保留的 rawText',
      fallbackSnippet: '不应保留的回退快照',
      excerpt: '不应保留的摘录',
      quote: '不应保留的引文',
      extraField: '不应保留的额外字段',
    } as unknown as CitationAnchor;

    const result = sanitizeCitationAnchor(raw);

    expect(result).toEqual({
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '保密手册.md',
      documentVersion: 2,
      chunkIndex: 3,
      pageNumber: 5,
      headingPath: '第2章/条款3',
      locatorStatus: 'verifiable',
    });
    expect(result).not.toHaveProperty('snippet');
    expect(result).not.toHaveProperty('content');
    expect(result).not.toHaveProperty('text');
    expect(result).not.toHaveProperty('rawText');
    expect(result).not.toHaveProperty('fallbackSnippet');
    expect(result).not.toHaveProperty('excerpt');
    expect(result).not.toHaveProperty('quote');
    expect(result).not.toHaveProperty('extraField');
  });

  it('缺少 documentId 或缺少合法正整数 documentVersion 时标记 unverifiable', () => {
    const missingDocId = sanitizeCitationAnchor({
      documentId: '',
      documentName: '同名文档.md',
      documentVersion: 1,
      chunkIndex: 0,
      pageNumber: null,
      headingPath: null,
    });
    expect(missingDocId.locatorStatus).toBe('unverifiable');

    const zeroVersion = sanitizeCitationAnchor({
      documentId: 'doc-1',
      documentName: '手册.md',
      documentVersion: 0,
      chunkIndex: 0,
      pageNumber: null,
      headingPath: null,
    });
    expect(zeroVersion.locatorStatus).toBe('unverifiable');

    const floatVersion = sanitizeCitationAnchor({
      documentId: 'doc-1',
      documentName: '手册.md',
      documentVersion: 1.5,
      chunkIndex: 0,
      pageNumber: null,
      headingPath: null,
    });
    expect(floatVersion.locatorStatus).toBe('unverifiable');

    const negativeChunkNoLocation = sanitizeCitationAnchor({
      documentId: 'doc-1',
      documentName: '手册.md',
      documentVersion: 1,
      chunkIndex: -1,
      pageNumber: null,
      headingPath: null,
    });
    expect(negativeChunkNoLocation.locatorStatus).toBe('unverifiable');

    const explicitUnverifiable = sanitizeCitationAnchor({
      documentId: 'doc-1',
      documentName: '手册.md',
      documentVersion: 1,
      chunkIndex: 0,
      pageNumber: 1,
      headingPath: '概述',
      locatorStatus: 'unverifiable',
    });
    expect(explicitUnverifiable.locatorStatus).toBe('unverifiable');
  });

  it('sanitizeCitationRecord 批量清理消息级引用字典且不修改原对象', () => {
    const record: Record<number, CitationAnchor> = {
      1: {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-1',
        documentName: '规则.md',
        documentVersion: 1,
        chunkIndex: 0,
        pageNumber: null,
        headingPath: '一、总则',
        snippet: '泄露的原文片段',
      },
      2: {
        documentId: '',
        documentName: '未知文档.md',
        documentVersion: 0,
        chunkIndex: 0,
        pageNumber: null,
        headingPath: null,
        text: '泄露的旧字段',
      } as unknown as CitationAnchor,
    };

    const sanitized = sanitizeCitationRecord(record);

    expect(sanitized?.[1]).toEqual({
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '规则.md',
      documentVersion: 1,
      chunkIndex: 0,
      pageNumber: null,
      headingPath: '一、总则',
      locatorStatus: 'verifiable',
    });
    expect(sanitized?.[2]?.locatorStatus).toBe('unverifiable');
    expect(sanitized?.[2]).not.toHaveProperty('text');
    // 不修改原对象
    expect(record[1].snippet).toBe('泄露的原文片段');
  });

  it('stripToolCallCitationSnapshots 不可变递归剥离工具记录嵌套引用与切片原文副本', () => {
    const original = [
      {
        id: 'call-kb-1',
        name: 'knowledge_search',
        argsSummary: '{"query":"熔断"}',
        status: 'success',
        resultSummary: '命中 2 条切片',
        durationMs: 120,
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentName: '规范.md',
            documentVersion: 3,
            chunkIndex: 2,
            pageNumber: 4,
            headingPath: '4.1 熔断',
            snippet: '连败 3 次触发熔断',
            content: '完整切片原文',
            fallbackSnippet: '回退原文',
          },
        },
        chunks: [
          {
            chunkId: 'chk-1',
            documentId: 'doc-1',
            documentName: '规范.md',
            documentVersion: 3,
            chunkIndex: 2,
            pageNumber: 4,
            headingPath: '4.1 熔断',
            content: '切片全文不应保留',
            rawText: '原始文本不应保留',
            excerpt: '摘录不应保留',
            quote: '引文不应保留',
          },
        ],
      },
      {
        id: 'call-obj-summary',
        name: 'knowledge_search',
        status: 'success',
        resultSummary: {
          summary: '找到 1 条结果',
          citations: {
            1: {
              documentId: 'doc-2',
              documentName: '手册.md',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: null,
              headingPath: null,
              snippet: '嵌套 resultSummary 中的原文',
            },
          },
        },
      },
    ];

    const cleaned = stripToolCallCitationSnapshots(original) as Array<Record<string, any>>;

    expect(cleaned[0].resultSummary).toBe('命中 2 条切片');
    expect(cleaned[0].citations[1]).toEqual({
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '规范.md',
      documentVersion: 3,
      chunkIndex: 2,
      pageNumber: 4,
      headingPath: '4.1 熔断',
      locatorStatus: 'verifiable',
    });
    expect(cleaned[0].chunks[0]).not.toHaveProperty('content');
    expect(cleaned[0].chunks[0]).not.toHaveProperty('rawText');
    expect(cleaned[0].chunks[0]).not.toHaveProperty('excerpt');
    expect(cleaned[0].chunks[0]).not.toHaveProperty('quote');
    expect(cleaned[0].chunks[0].documentId).toBe('doc-1');

    expect(cleaned[1].resultSummary.summary).toBe('找到 1 条结果');
    expect(cleaned[1].resultSummary.citations[1]).not.toHaveProperty('snippet');
    expect(cleaned[1].resultSummary.citations[1].locatorStatus).toBe('verifiable');

    // 验证不可变性：原对象未被修改
    const orig = original as Array<Record<string, any>>;
    expect(orig[0].citations[1].snippet).toBe('连败 3 次触发熔断');
    expect(orig[0].chunks[0].content).toBe('切片全文不应保留');
    expect(orig[1].resultSummary.citations[1].snippet).toBe('嵌套 resultSummary 中的原文');
  });
});

describe('引用定位扩展与实际引用文档统计（工单 10）', () => {
  it('sanitizeCitationAnchor 保留子段、调用关联与表格定位字段，仍严格剥离原文副本', () => {
    const raw = {
      knowledgeBaseId: 'kb-9',
      documentId: 'doc-tbl',
      documentName: '预算明细.xlsx',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: null,
      headingPath: 'Sheet1',
      subSegmentIndex: 1,
      subSegmentCount: 3,
      callIds: ['call-1', 'call-2', 'call-1', ''],
      sheetName: '年度预算',
      rowRange: '2-15',
      columnRange: 'A-H',
      content: '绝不允许保留的原文',
      snippet: '绝不允许保留的摘要',
    } as unknown as CitationAnchor;

    const cleaned = sanitizeCitationAnchor(raw);
    expect(cleaned).toEqual({
      knowledgeBaseId: 'kb-9',
      documentId: 'doc-tbl',
      documentName: '预算明细.xlsx',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: null,
      headingPath: 'Sheet1',
      subSegmentIndex: 1,
      subSegmentCount: 3,
      callIds: ['call-1', 'call-2'],
      sheetName: '年度预算',
      rowRange: '2-15',
      columnRange: 'A-H',
      locatorStatus: 'verifiable',
    });
    expect(cleaned).not.toHaveProperty('content');
    expect(cleaned).not.toHaveProperty('snippet');
  });

  it('sanitizeCitationAnchor 过滤非法的子段序号与表格字段', () => {
    const cleaned = sanitizeCitationAnchor({
      documentId: 'doc-1',
      documentName: '规范.md',
      documentVersion: 1,
      chunkIndex: 0,
      pageNumber: null,
      headingPath: null,
      subSegmentIndex: -1,
      subSegmentCount: 0,
      callIds: ['  ', 123] as unknown as string[],
      sheetName: '  ',
      rowRange: '',
      columnRange: null as unknown as string,
    });

    expect(cleaned).not.toHaveProperty('subSegmentIndex');
    expect(cleaned).not.toHaveProperty('subSegmentCount');
    expect(cleaned).not.toHaveProperty('callIds');
    expect(cleaned).not.toHaveProperty('sheetName');
    expect(cleaned).not.toHaveProperty('rowRange');
    expect(cleaned).not.toHaveProperty('columnRange');
  });

  it('buildEvidenceCanonicalKey 区分知识库、文档、版本、切片与子段', () => {
    const base = {
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentVersion: 1,
      chunkIndex: 2,
    };
    const k0 = buildEvidenceCanonicalKey(base);
    const k0Explicit = buildEvidenceCanonicalKey({ ...base, subSegmentIndex: 0 });
    const k1 = buildEvidenceCanonicalKey({ ...base, subSegmentIndex: 1 });
    const kV2 = buildEvidenceCanonicalKey({ ...base, documentVersion: 2 });
    const kKb2 = buildEvidenceCanonicalKey({ ...base, knowledgeBaseId: 'kb-2' });

    expect(k0).toBe(k0Explicit);
    expect(k1).not.toBe(k0);
    expect(kV2).not.toBe(k0);
    expect(kKb2).not.toBe(k0);
  });

  it('summarizeCitedDocuments 仅统计正文中实际引用的有效文档并按版本去重', () => {
    const citations: Record<number, CitationAnchor> = {
      1: {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-a',
        documentName: '文档A',
        documentVersion: 2,
        chunkIndex: 0,
        pageNumber: 1,
        headingPath: null,
      },
      2: {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-a',
        documentName: '文档A',
        documentVersion: 2,
        chunkIndex: 1,
        pageNumber: 2,
        headingPath: null,
      },
      3: {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-a',
        documentName: '文档A',
        documentVersion: 1,
        chunkIndex: 0,
        pageNumber: 1,
        headingPath: null,
      },
      4: {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-unused',
        documentName: '未被引用候选',
        documentVersion: 1,
        chunkIndex: 0,
        pageNumber: 1,
        headingPath: null,
      },
      5: {
        documentId: '',
        documentName: 'FAQ/记忆占位',
        documentVersion: 0,
        chunkIndex: -1,
        pageNumber: null,
        headingPath: null,
        locatorStatus: 'unverifiable',
      },
    };

    const summary = summarizeCitedDocuments(
      citations,
      '结论一来自新版 [^1] 和 [^2]，对比旧版 [^3]，另含幻觉编号 [^9] 与无效占位 [^5]。'
    );

    expect(summary.documentCount).toBe(2);
    expect(summary.citationCount).toBe(3);
    expect(summary.documents).toEqual([
      { documentId: 'doc-a', documentName: '文档A', documentVersion: 2 },
      { documentId: 'doc-a', documentName: '文档A', documentVersion: 1 },
    ]);
  });
});
