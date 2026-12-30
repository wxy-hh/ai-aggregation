import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '@repo/shared';
import {
  MessageEvidenceRegistry,
  splitOversizedEvidenceChunk,
} from './evidence-packer';

function createChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const documentId = overrides.documentId ?? 'doc-1';
  const documentName = overrides.documentName ?? '规范手册';
  const documentVersion = overrides.documentVersion ?? 1;
  const content = overrides.content ?? '默认切片正文内容。';
  return {
    chunkId: overrides.chunkId ?? 'chunk-1',
    documentId,
    documentName,
    documentVersion,
    content,
    contentSegmented: overrides.contentSegmented ?? content,
    score: overrides.score ?? 0.9,
    denseRank: overrides.denseRank ?? 1,
    lexicalRank: overrides.lexicalRank ?? 1,
    citationAnchor: {
      knowledgeBaseId: 'kb-1',
      documentId,
      documentName,
      documentVersion,
      pageNumber: 1,
      headingPath: '1. 总则',
      chunkIndex: 0,
      ...(overrides.citationAnchor ?? {}),
    },
  };
}

describe('完整证据装入与消息级稳定编号（工单 10）', () => {
  describe('splitOversizedEvidenceChunk', () => {
    it('未超出上限的切片保持原样不拆分', () => {
      const chunk = createChunk({ content: '短段落内容。' });
      const result = splitOversizedEvidenceChunk(chunk, 100);
      expect(result).toHaveLength(1);
      expect(result[0].content).toBe('短段落内容。');
      expect(result[0].anchor.subSegmentIndex).toBeUndefined();
      expect(result[0].anchor.subSegmentCount).toBeUndefined();
    });

    it('超长切片按段落与句末边界拆分，保留 chunkIndex 并赋予独立子段序号', () => {
      const content = [
        '第一段说明核心审批条件。必须满足双人复核。',
        '第二段说明例外情况。紧急故障可事后补录。',
        '第三段说明归档期限。所有记录保存五年。',
      ].join('\n\n');
      const chunk = createChunk({
        chunkId: 'big-1',
        content,
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-big',
          documentName: '审批规范',
          documentVersion: 2,
          pageNumber: 5,
          headingPath: '2.1 审批流',
          chunkIndex: 7,
        },
      });

      const parts = splitOversizedEvidenceChunk(chunk, 30);
      expect(parts.length).toBeGreaterThanOrEqual(3);
      expect(parts.every((p) => p.content.length <= 30)).toBe(true);
      expect(parts.map((p) => p.anchor.chunkIndex)).toEqual(parts.map(() => 7));
      expect(parts.map((p) => p.anchor.subSegmentIndex)).toEqual(
        parts.map((_, idx) => idx)
      );
      expect(parts.every((p) => p.anchor.subSegmentCount === parts.length)).toBe(true);
      // 拼接后不丢失原始关键事实
      const merged = parts.map((p) => p.content).join('');
      expect(merged).toContain('双人复核');
      expect(merged).toContain('事后补录');
      expect(merged).toContain('保存五年');
    });

    it('边界切分：长度恰好等于上限不拆分，无分隔超长文本按固定步长硬切且各级边界精确', () => {
      // 长度恰好等于 maxBlockChars 不拆分
      const exactChunk = createChunk({ content: '1234567890' });
      expect(splitOversizedEvidenceChunk(exactChunk, 10)).toHaveLength(1);
      expect(splitOversizedEvidenceChunk(exactChunk, 10)[0].content).toBe('1234567890');

      // 仅单换行边界，且单行恰好等于 maxLen 时不应递归拆分
      const singleLineContent = 'abcdef\nghi\njklmn';
      const lineParts = splitOversizedEvidenceChunk(createChunk({ content: singleLineContent }), 6);
      expect(lineParts.map((p) => p.content)).toEqual(['abcdef', 'ghi', 'jklmn']);
      expect(lineParts.every((p) => p.content.length <= 6)).toBe(true);
      // 验证 current.length + unit.length === maxLen 时保持合并（'ab\ncd\nef' 总长 8 > 5 才会进入 mergeUnits）
      const mergeExact = splitOversizedEvidenceChunk(createChunk({ content: 'ab\ncd\nef' }), 5);
      expect(mergeExact.map((p) => p.content)).toEqual(['ab\ncd', 'ef']);
      const mergeBoundary = splitOversizedEvidenceChunk(createChunk({ content: 'ab\ncd\nef' }), 6);
      expect(mergeBoundary.map((p) => p.content)).toEqual(['ab\ncd', 'ef']);

      // 仅句末标点边界
      const sentenceContent = '甲甲甲。乙乙乙。丙丙丙。';
      const sentenceParts = splitOversizedEvidenceChunk(createChunk({ content: sentenceContent }), 4);
      expect(sentenceParts.map((p) => p.content)).toEqual(['甲甲甲。', '乙乙乙。', '丙丙丙。']);

      // 仅空白边界
      const wordContent = 'aaaa bbbb cccc';
      const wordParts = splitOversizedEvidenceChunk(createChunk({ content: wordContent }), 5);
      expect(wordParts.every((p) => p.content.length <= 5)).toBe(true);
      expect(wordParts.map((p) => p.content)).toEqual(['aaaa', 'bbbb', 'cccc']);

      // 纯无分隔超长字符串硬切，长度恰好是 maxLen 倍数时不应产生空子段
      const hardContent = 'ABCDEFGHIJ';
      const hardParts = splitOversizedEvidenceChunk(createChunk({ content: hardContent }), 5);
      expect(hardParts.map((p) => p.content)).toEqual(['ABCDE', 'FGHIJ']);

      // maxBlockChars 为 NaN 或 0 时不拆分，保持原样且不写 subSegmentIndex
      const longChunk = createChunk({ content: '超长文本内容'.repeat(20) });
      const nanParts = splitOversizedEvidenceChunk(longChunk, Number.NaN);
      expect(nanParts).toHaveLength(1);
      expect(nanParts[0].anchor.subSegmentIndex).toBeUndefined();
      const zeroParts = splitOversizedEvidenceChunk(longChunk, 0);
      expect(zeroParts).toHaveLength(1);
      expect(zeroParts[0].anchor.subSegmentIndex).toBeUndefined();

      // 含首尾空白但 trim 后仅剩 1 段时不应标记 subSegmentIndex（覆盖 segments.length <= 1 边界）
      const singleTrimmed = splitOversizedEvidenceChunk(createChunk({ content: '   hello   ' }), 8);
      expect(singleTrimmed).toHaveLength(1);
      expect(singleTrimmed[0].anchor.subSegmentIndex).toBeUndefined();
    });
  });

  describe('MessageEvidenceRegistry', () => {
    it('预留上下文预算后按完整块装入，被裁掉的候选绝不分配编号', () => {
      const registry = new MessageEvidenceRegistry();
      const c1 = createChunk({
        chunkId: 'c1',
        documentId: 'doc-1',
        content: '证据一：' + '甲'.repeat(40),
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '文档一',
          documentVersion: 1,
          pageNumber: 1,
          headingPath: null,
          chunkIndex: 0,
        },
      });
      const c2 = createChunk({
        chunkId: 'c2',
        documentId: 'doc-2',
        content: '证据二：' + '乙'.repeat(80),
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-2',
          documentName: '文档二',
          documentVersion: 1,
          pageNumber: 1,
          headingPath: null,
          chunkIndex: 0,
        },
      });

      const packed = registry.registerAndPack({
        chunks: [c1, c2],
        callId: 'call-budget',
        maxContextChars: 140,
        reservedChars: 60,
      });

      expect(packed.availableChars).toBe(80);
      expect(packed.packedEntries).toHaveLength(1);
      expect(packed.droppedCount).toBe(1);
      expect(packed.packedEntries[0].index).toBe(1);
      expect(Object.keys(registry.getCitations())).toEqual(['1']);
      expect(registry.getCitations()[2]).toBeUndefined();
    });

    it('相同证据跨调用复用编号并追加 callId；不同版本或不同子段绝不复用', () => {
      const registry = new MessageEvidenceRegistry();
      const v1Sub0 = createChunk({
        chunkId: 'c-v1-0',
        documentId: 'doc-a',
        documentVersion: 1,
        content: '第一版子段零。',
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-a',
          documentName: '制度A',
          documentVersion: 1,
          pageNumber: 2,
          headingPath: '条款',
          chunkIndex: 3,
          subSegmentIndex: 0,
          subSegmentCount: 2,
          snippet: '应当被剥离的摘要副本',
        },
      });
      const v2Sub0 = createChunk({
        chunkId: 'c-v2-0',
        documentId: 'doc-a',
        documentVersion: 2,
        content: '第二版子段零。',
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-a',
          documentName: '制度A',
          documentVersion: 2,
          pageNumber: 2,
          headingPath: '条款',
          chunkIndex: 3,
          subSegmentIndex: 0,
          subSegmentCount: 2,
        },
      });
      const v1Sub1 = createChunk({
        chunkId: 'c-v1-1',
        documentId: 'doc-a',
        documentVersion: 1,
        content: '第一版子段一。',
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-a',
          documentName: '制度A',
          documentVersion: 1,
          pageNumber: 2,
          headingPath: '条款',
          chunkIndex: 3,
          subSegmentIndex: 1,
          subSegmentCount: 2,
        },
      });

      const r1 = registry.registerAndPack({
        chunks: [v1Sub0],
        callId: 'call-1',
        maxContextChars: 4000,
      });
      const r2 = registry.registerAndPack({
        chunks: [v2Sub0, v1Sub1, v1Sub0],
        callId: 'call-2',
        maxContextChars: 4000,
      });

      expect(r1.packedEntries[0].index).toBe(1);
      expect(r1.packedEntries[0].reused).toBe(false);

      expect(r2.packedEntries.map((item) => item.index)).toEqual([2, 3, 1]);
      expect(r2.packedEntries[2].reused).toBe(true);

      const citations = registry.getCitations();
      expect(citations[1].callIds).toEqual(['call-1', 'call-2']);
      expect(citations[1].documentVersion).toBe(1);
      expect(citations[1].subSegmentIndex).toBe(0);
      expect(citations[1]).not.toHaveProperty('snippet');
      expect(citations[2].documentVersion).toBe(2);
      expect(citations[3].subSegmentIndex).toBe(1);
    });

    it('工具逆序返回或重复命中时已发编号不漂移', () => {
      const registry = new MessageEvidenceRegistry();
      const alpha = createChunk({
        chunkId: 'alpha',
        documentId: 'doc-alpha',
        content: 'Alpha 证据',
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-alpha',
          documentName: 'Alpha',
          documentVersion: 1,
          pageNumber: 1,
          headingPath: null,
          chunkIndex: 0,
        },
      });
      const beta = createChunk({
        chunkId: 'beta',
        documentId: 'doc-beta',
        content: 'Beta 证据',
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-beta',
          documentName: 'Beta',
          documentVersion: 1,
          pageNumber: 1,
          headingPath: null,
          chunkIndex: 0,
        },
      });

      const first = registry.registerAndPack({
        chunks: [alpha, beta],
        callId: 'call-a',
        maxContextChars: 4000,
      });
      const reversed = registry.registerAndPack({
        chunks: [beta, alpha],
        callId: 'call-b',
        maxContextChars: 4000,
      });

      expect(first.packedEntries.map((e) => [e.citationAnchor.documentId, e.index])).toEqual([
        ['doc-alpha', 1],
        ['doc-beta', 2],
      ]);
      expect(reversed.packedEntries.map((e) => [e.citationAnchor.documentId, e.index])).toEqual([
        ['doc-beta', 2],
        ['doc-alpha', 1],
      ]);
    });

    it('排除无效文档标识（FAQ / 记忆占位），不分配文档引用编号', () => {
      const registry = new MessageEvidenceRegistry();
      const invalidDoc = createChunk({
        chunkId: 'mem-1',
        documentId: '',
        documentName: '记忆片段',
        documentVersion: 0,
        citationAnchor: {
          documentId: '',
          documentName: '记忆片段',
          documentVersion: 0,
          pageNumber: null,
          headingPath: null,
          chunkIndex: -1,
          locatorStatus: 'unverifiable',
        },
      });
      const validDoc = createChunk({
        chunkId: 'real-1',
        documentId: 'doc-real',
        documentName: '正式手册',
        documentVersion: 1,
        content: '有效正文。',
      });

      const packed = registry.registerAndPack({
        chunks: [invalidDoc, validDoc],
        callId: 'call-mix',
        maxContextChars: 4000,
      });

      expect(packed.packedEntries).toHaveLength(1);
      expect(packed.packedEntries[0].index).toBe(1);
      expect(packed.packedEntries[0].citationAnchor.documentId).toBe('doc-real');
      expect(registry.getCitedDocuments('参考 [^1]').documents).toEqual([
        { documentId: 'doc-real', documentName: '正式手册', documentVersion: 1 },
      ]);
    });
  });
});
