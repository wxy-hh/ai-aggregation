/**
 * message-snapshots.test.ts —— 双快照转换测试
 *
 * 锁定的外部行为（ADR-0046 / ADR-0106 / 工单 04）：
 * 1. 运行时 → 本地快照：保留全部运行时字段，但剥离 citations 与 toolCalls 中的原文副本；
 * 2. 运行时 → 历史归档：保留正文、最小定位 citations、清理后的 toolCalls、计划、审批与工具产出附件；
 * 3. 历史归档 → 运行时：恢复最小引用定位，位置不明标为 unverifiable，旧归档无 citations 兼容不丢正文。
 */

import { describe, expect, it } from 'vitest';
import type { AgentPlan, CitationAnchor, ToolCallRecord } from '@repo/shared';
import type { MessageApproval } from '@/lib/agent/approval-display';
import type { Attachment, ArchivedMessage, Message } from '@/types/chat-message';
import {
  fromArchivedMessages,
  toArchivedMessages,
  toLocalSnapshot,
} from '@/lib/conversation/message-snapshots';

const userAttachment: Attachment = {
  id: 'upload-1',
  type: 'image',
  name: '用户上传.png',
  imageUrl: 'data:image/png;base64,AAAA',
  status: 'ready',
};

const toolAttachment: Attachment = {
  id: 'tool-call_1',
  type: 'image',
  name: '工具生成.png',
  imageUrl: 'https://cdn.example.com/a.png',
  status: 'ready',
};

const toolCall: ToolCallRecord = {
  id: 'call_1',
  name: 'image_generate',
  argsSummary: '{"prompt":"一只猫"}',
  status: 'success',
  resultSummary: '已生成图片',
};

const ragToolCallWithSnapshot = {
  id: 'call_kb',
  name: 'knowledge_search',
  argsSummary: '{"query":"退款"}',
  status: 'success',
  resultSummary: '命中 1 条切片',
  citations: {
    1: {
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '退款规则.md',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: 2,
      headingPath: '退款时效',
      snippet: '不应落盘的退款规则原文快照',
      content: '不应落盘的全文',
    },
  },
} as unknown as ToolCallRecord;

const plan = {
  id: 'plan-1',
  title: '调研计划',
  steps: [],
} as unknown as AgentPlan;

const approval = {
  id: 'approval-1',
  status: 'pending',
  action: 'write_file',
} as unknown as MessageApproval;

const fullMessage: Message = {
  id: 'm1',
  role: 'assistant',
  content: '正文回答',
  isStreaming: false,
  stopped: true,
  usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: false },
  reasoningContent: '模型推理内容',
  reasoningDurationMs: 1200,
  attachments: [userAttachment, toolAttachment],
  toolCalls: [toolCall, ragToolCallWithSnapshot],
  agentNotes: [
    { id: 'note-1', content: '过程旁白', beforeCallIndex: 0 },
  ] as unknown as Message['agentNotes'],
  artifactIds: ['art-1'],
  citations: {
    1: {
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '退款规则.md',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: 2,
      headingPath: '退款时效',
      snippet: '不应留在快照里的原文片段',
      text: '旧字段原文',
    } as unknown as CitationAnchor,
  },
  plan,
  approval,
};

describe('双快照转换', () => {
  it('运行时转本地快照：保留运行时字段，同时剥离 citations 与 toolCalls 中的原文副本', () => {
    const [snapshot] = toLocalSnapshot([fullMessage]);

    expect(snapshot.reasoningContent).toBe('模型推理内容');
    expect(snapshot.usage).toEqual(fullMessage.usage);
    expect(snapshot.artifactIds).toEqual(['art-1']);
    expect(snapshot.citations?.[1]).toEqual({
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '退款规则.md',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: 2,
      headingPath: '退款时效',
      locatorStatus: 'verifiable',
    });
    expect(snapshot.citations?.[1]).not.toHaveProperty('snippet');
    expect(snapshot.citations?.[1]).not.toHaveProperty('text');

    const kbCall = snapshot.toolCalls?.[1] as unknown as { citations: Record<number, Record<string, unknown>> };
    expect(kbCall.citations[1]).not.toHaveProperty('snippet');
    expect(kbCall.citations[1]).not.toHaveProperty('content');
    expect(kbCall.citations[1].locatorStatus).toBe('verifiable');
  });

  it('运行时转历史归档：保留最小引用定位并剥离工具记录与引用中的原文副本', () => {
    const [archived] = toArchivedMessages([fullMessage]);

    expect(archived).toEqual({
      role: 'assistant',
      content: '正文回答',
      toolCalls: [
        toolCall,
        {
          id: 'call_kb',
          name: 'knowledge_search',
          argsSummary: '{"query":"退款"}',
          status: 'success',
          resultSummary: '命中 1 条切片',
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-1',
              documentName: '退款规则.md',
              documentVersion: 2,
              chunkIndex: 4,
              pageNumber: 2,
              headingPath: '退款时效',
              locatorStatus: 'verifiable',
            },
          },
        },
      ],
      citations: {
        1: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '退款规则.md',
          documentVersion: 2,
          chunkIndex: 4,
          pageNumber: 2,
          headingPath: '退款时效',
          locatorStatus: 'verifiable',
        },
      },
      plan,
      approval,
      attachments: [toolAttachment],
    });
    expect(archived).not.toHaveProperty('reasoningContent');
    expect(archived).not.toHaveProperty('usage');
    expect(archived).not.toHaveProperty('artifactIds');
    expect(archived).not.toHaveProperty('agentNotes');
  });

  it('历史归档转运行时：恢复最小引用定位，剥离存量快照原文，且不补造产物关联', () => {
    const archivedWithLegacySnippet: ArchivedMessage = {
      role: 'assistant',
      content: '正文回答',
      toolCalls: [ragToolCallWithSnapshot],
      citations: {
        1: {
          documentId: 'doc-1',
          documentName: '退款规则.md',
          documentVersion: 2,
          chunkIndex: 4,
          pageNumber: 2,
          headingPath: '退款时效',
          snippet: '存量归档残留的原文',
        },
        2: {
          documentId: '',
          documentName: '同名文档.md',
          documentVersion: 0,
          chunkIndex: 0,
          pageNumber: null,
          headingPath: null,
          fallbackSnippet: '无法核验的旧快照',
        } as unknown as CitationAnchor,
      },
      plan,
      approval,
      attachments: [toolAttachment],
    };

    const [restored] = fromArchivedMessages([archivedWithLegacySnippet], 'conv-1');

    expect(restored.id).toBe('conv-1-msg-0');
    expect(restored.role).toBe('assistant');
    expect(restored.content).toBe('正文回答');
    expect(restored.plan).toEqual(plan);
    expect(restored.approval).toEqual(approval);
    expect(restored.attachments).toEqual([toolAttachment]);
    expect(restored.artifactIds).toBeUndefined();

    expect(restored.citations?.[1]).toEqual({
      documentId: 'doc-1',
      documentName: '退款规则.md',
      documentVersion: 2,
      chunkIndex: 4,
      pageNumber: 2,
      headingPath: '退款时效',
      locatorStatus: 'verifiable',
    });
    expect(restored.citations?.[1]).not.toHaveProperty('snippet');
    expect(restored.citations?.[2]?.locatorStatus).toBe('unverifiable');
    expect(restored.citations?.[2]).not.toHaveProperty('fallbackSnippet');

    const kbCall = restored.toolCalls?.[0] as unknown as { citations: Record<number, Record<string, unknown>> };
    expect(kbCall.citations[1]).not.toHaveProperty('snippet');
    expect(kbCall.citations[1]).not.toHaveProperty('content');
  });

  it('旧归档缺少 citations 时不报错且完整保留旧回答正文', () => {
    const legacyArchived: ArchivedMessage = {
      role: 'assistant',
      content: '这是一段旧归档的普通回答正文',
    };

    const [restored] = fromArchivedMessages([legacyArchived], 'conv-legacy');

    expect(restored.id).toBe('conv-legacy-msg-0');
    expect(restored.content).toBe('这是一段旧归档的普通回答正文');
    expect(restored.citations).toBeUndefined();
    expect(restored.provenanceStatus).toBeUndefined();
  });

  it('工单 06: 保留并恢复 sourceProof 与 provenanceStatus', () => {
    const sourceProof = {
      messageId: 'm-proof-1',
      mode: 'kb_grounded' as const,
      sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2 }],
      token: 'sig-xyz',
    };
    const msg: Message = {
      id: 'm-proof-1',
      role: 'assistant',
      content: '有凭据回答',
      sourceProof,
      provenanceStatus: 'verified',
    };

    const [local] = toLocalSnapshot([msg]);
    expect(local.sourceProof).toEqual(sourceProof);
    expect(local.provenanceStatus).toBe('verified');

    const [archived] = toArchivedMessages([msg]);
    expect(archived.sourceProof).toEqual(sourceProof);
    expect(archived.provenanceStatus).toBe('verified');

    const [restored] = fromArchivedMessages([archived], 'conv-proof');
    expect(restored.sourceProof).toEqual(sourceProof);
    expect(restored.provenanceStatus).toBe('verified');
  });

  it('工单 06: 旧归档含 knowledge_search 调用却缺少 citations 与 sourceProof 时标为 unverifiable 且保留正文', () => {
    const legacyKbArchived: ArchivedMessage = {
      role: 'assistant',
      content: '旧版查库回答正文，应完整可读',
      toolCalls: [
        {
          id: 'c-kb-old',
          name: 'knowledge_search',
          argsSummary: '{"query":"制度"}',
          status: 'success',
          resultSummary: '命中 2 条',
        },
      ],
    };

    const [restored] = fromArchivedMessages([legacyKbArchived], 'conv-old-kb');
    expect(restored.content).toBe('旧版查库回答正文，应完整可读');
    expect(restored.provenanceStatus).toBe('unverifiable');
  });

  it('工单 19: retrievalResult 与 retrievalRetries 完整保留并剥离全部 snippet', () => {
    const msg: Message = {
      id: 'm-retry-snap',
      role: 'assistant',
      content: '原回答正文',
      retrievalResult: {
        type: 'retrieval_result',
        turnDiagnosticsId: 'diag-orig-1',
        recordedAt: '2026-12-29T01:00:00.000Z',
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
        actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
        overallStatus: 'partial_failed',
        statusLabel: '部分知识库检索失败',
        perKnowledgeBase: [],
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentName: '财务规范.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
            snippet: '应被剥离的原始检索快照',
          },
        },
      },
      retrievalRetries: [
        {
          retryId: 'retry-1',
          createdAt: '2026-12-29T01:05:00.000Z',
          retriedKnowledgeBaseIds: ['kb-2'],
          retryMode: 'failed_kbs',
          priorEvidenceStatus: 'valid',
          autoRegenerated: false,
          result: {
            type: 'retrieval_result',
            turnDiagnosticsId: 'retry-1',
            recordedAt: '2026-12-29T01:05:00.000Z',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-2'],
            actualKnowledgeBases: [{ id: 'kb-2', name: '人事库', source: 'explicit' }],
            overallStatus: 'ok',
            statusLabel: '已完成检索',
            perKnowledgeBase: [],
            citations: {
              1: {
                knowledgeBaseId: 'kb-2',
                documentId: 'doc-2',
                documentName: '人事制度.md',
                documentVersion: 2,
                chunkIndex: 1,
                pageNumber: 3,
                headingPath: '假期',
                snippet: '应被剥离的补查快照',
              },
            },
          },
        },
      ],
    };

    const [local] = toLocalSnapshot([msg]);
    expect(local.retrievalResult?.citations?.[1]).not.toHaveProperty('snippet');
    expect(local.retrievalRetries).toHaveLength(1);
    expect(local.retrievalRetries?.[0]?.result.citations?.[1]).not.toHaveProperty('snippet');

    const [archived] = toArchivedMessages([msg]);
    expect(archived.retrievalResult?.citations?.[1]).not.toHaveProperty('snippet');
    expect(archived.retrievalRetries).toHaveLength(1);
    expect(archived.retrievalRetries?.[0]?.result.citations?.[1]).not.toHaveProperty('snippet');

    const [restored] = fromArchivedMessages([archived], 'conv-retry-1');
    expect(restored.retrievalResult?.turnDiagnosticsId).toBe('diag-orig-1');
    expect(restored.retrievalRetries).toHaveLength(1);
    expect(restored.retrievalRetries?.[0]?.retryId).toBe('retry-1');
    expect(restored.retrievalRetries?.[0]?.result.citations?.[1]).not.toHaveProperty('snippet');
    expect(restored.retrievalRetries?.[0]?.result.citations?.[1]?.documentId).toBe('doc-2');
  });

  it('异常 retrievalResult 或全无效 retrievalRetries 被安全清理为 undefined', () => {
    const dirtyMsg = {
      id: 'm-dirty',
      role: 'assistant' as const,
      content: '正文',
      retrievalResult: 'not-an-object' as unknown as Message['retrievalResult'],
      retrievalRetries: [
        null as unknown as NonNullable<Message['retrievalRetries']>[number],
        {
          retryId: 'r-bad',
          result: null,
        } as unknown as NonNullable<Message['retrievalRetries']>[number],
      ],
    };
    const [local] = toLocalSnapshot([dirtyMsg]);
    expect(local.retrievalResult).toBeUndefined();
    expect(local.retrievalRetries).toBeUndefined();

    const [archived] = toArchivedMessages([dirtyMsg]);
    expect(archived.retrievalResult).toBeUndefined();
    expect(archived.retrievalRetries).toBeUndefined();
  });
});
