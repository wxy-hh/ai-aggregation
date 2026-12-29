/**
 * chat-stream-contract.test.ts —— tool_approval_request 事件契约测试（AGENT-HITL-ACTION / ADR-0041）
 *
 * 覆盖 qa-plan TC01：
 * 1. 合法帧解析且字段原样保留；
 * 2. 缺审批凭证的帧作废；
 * 3. 调用 ID 为空的帧作废；
 * 4. 未知事件类型解析为 null 且不抛错（旧端前向兼容）。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  encodeChatStreamEvent,
  isChatStreamTerminalEvent,
  parseChatStreamEvent,
} from '../chat-stream-contract';

const validApproval = {
  callId: 'call-1',
  toolName: 'wh_notify',
  host: 'hooks.example.com',
  params: { message: '你好', count: 2, urgent: true },
  token: 'signed-token-abc',
  expiresAt: 1_790_000_000_000,
};

describe('tool_approval_request 事件契约', () => {
  it('1. 合法帧解析为同名事件，字段原样保留 (TC01-1)', () => {
    const event = parseChatStreamEvent({ type: 'tool_approval_request', approval: validApproval });
    expect(event).toEqual({ type: 'tool_approval_request', approval: validApproval });
  });

  it('2. 缺少审批凭证的帧解析为 null (TC01-2)', () => {
    const { token: _token, ...withoutToken } = validApproval;
    expect(
      parseChatStreamEvent({ type: 'tool_approval_request', approval: withoutToken })
    ).toBeNull();
  });

  it('3. 调用 ID 为空串的帧解析为 null (TC01-3)', () => {
    expect(
      parseChatStreamEvent({
        type: 'tool_approval_request',
        approval: { ...validApproval, callId: '' },
      })
    ).toBeNull();
  });

  it('4. 未知事件类型解析为 null 且不抛错 (TC01-4)', () => {
    expect(() => parseChatStreamEvent({ type: 'some_future_event', foo: 1 })).not.toThrow();
    expect(parseChatStreamEvent({ type: 'some_future_event', foo: 1 })).toBeNull();
  });

  it('5. toolDisplayName 与 tool_call/tool_result.displayName 合法保留、空串拒收', () => {
    const withDisplay = parseChatStreamEvent({
      type: 'tool_approval_request',
      approval: { ...validApproval, toolDisplayName: '飞书群机器人' },
    });
    expect(withDisplay).toEqual({
      type: 'tool_approval_request',
      approval: { ...validApproval, toolDisplayName: '飞书群机器人' },
    });
    expect(
      parseChatStreamEvent({
        type: 'tool_approval_request',
        approval: { ...validApproval, toolDisplayName: '' },
      })
    ).toBeNull();

    expect(
      parseChatStreamEvent({
        type: 'tool_call',
        call: { id: 'c1', name: 'wh_feishu_bot', displayName: '飞书群机器人', argsSummary: '{}' },
      })
    ).toEqual({
      type: 'tool_call',
      call: { id: 'c1', name: 'wh_feishu_bot', displayName: '飞书群机器人', argsSummary: '{}' },
    });
    expect(
      parseChatStreamEvent({
        type: 'tool_call',
        call: { id: 'c1', name: 'wh_feishu_bot', displayName: '', argsSummary: '{}' },
      })
    ).toBeNull();

    expect(
      parseChatStreamEvent({
        type: 'tool_result',
        callId: 'c1',
        name: 'wh_feishu_bot',
        displayName: '飞书群机器人',
        status: 'success',
        summary: '调用成功',
      })
    ).toEqual({
      type: 'tool_result',
      callId: 'c1',
      name: 'wh_feishu_bot',
      displayName: '飞书群机器人',
      status: 'success',
      summary: '调用成功',
    });
    expect(
      parseChatStreamEvent({
        type: 'tool_result',
        callId: 'c1',
        name: 'wh_feishu_bot',
        displayName: 123,
        status: 'success',
        summary: '调用成功',
      })
    ).toBeNull();
  });
});

describe('run_attached 事件契约（ADR-0061）', () => {
  it('合法帧解析为 run_attached 并保留字段', () => {
    expect(
      parseChatStreamEvent({ type: 'run_attached', runId: 'run-abc', resumed: false })
    ).toEqual({ type: 'run_attached', runId: 'run-abc', resumed: false });
  });

  it('runId 为空串或缺失时解析为 null', () => {
    expect(parseChatStreamEvent({ type: 'run_attached', runId: '', resumed: false })).toBeNull();
    expect(parseChatStreamEvent({ type: 'run_attached', resumed: false })).toBeNull();
  });

  it('resumed 非布尔值时解析为 null', () => {
    expect(parseChatStreamEvent({ type: 'run_attached', runId: 'run-abc', resumed: 'yes' })).toBeNull();
  });

  it('编码后可原样解析回同一事件', () => {
    const event = { type: 'run_attached' as const, runId: 'run-abc', resumed: true };
    const encoded = encodeChatStreamEvent(event);
    expect(encoded.startsWith('data: ')).toBe(true);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);
  });
});

/**
 * ADR-0074：唯一公共终止事件契约
 *
 * 覆盖 qa-plan TC01：
 * 1. 四种传输终态解析为同名事件并被判定为终止事件；
 * 2. 旧 done / error / [DONE] 不再被识别为终止事件；
 * 3. warning 与 artifact_end(error) 不被判定为终止事件；
 * 4. 非法 outcome 与非法 usage 的降级口径；
 * 5. 编码解码同源。
 */
describe('stream_end 唯一终止事件契约 (ADR-0074)', () => {
  it('四种传输终态解析为同名事件并被判定为终止事件', () => {
    for (const outcome of ['success', 'partial', 'failed', 'stopped'] as const) {
      const event = parseChatStreamEvent({ type: 'stream_end', outcome });
      expect(event).toEqual({ type: 'stream_end', outcome });
      expect(event && isChatStreamTerminalEvent(event)).toBe(true);
    }
  });

  it('失败终态保留用户可读错误文案', () => {
    expect(
      parseChatStreamEvent({ type: 'stream_end', outcome: 'failed', error: '网络连接失败' })
    ).toEqual({ type: 'stream_end', outcome: 'failed', error: '网络连接失败' });
  });

  it('旧 done / error / [DONE] 一律不被识别为终止事件', () => {
    expect(parseChatStreamEvent({ type: 'done' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'error', error: '失败' })).toBeNull();
    expect(parseChatStreamEvent('[DONE]')).toBeNull();
  });

  it('warning 与 artifact_end(error) 不是终止事件', () => {
    const warning = parseChatStreamEvent({ type: 'warning', warning: '警告' });
    expect(warning && isChatStreamTerminalEvent(warning)).toBe(false);
    const artifactEnd = parseChatStreamEvent({
      type: 'artifact_end',
      id: 'a1',
      status: 'error',
    });
    expect(artifactEnd && isChatStreamTerminalEvent(artifactEnd)).toBe(false);
  });

  it('非法 outcome 与缺失 outcome 解析为 null', () => {
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'unknown' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'stream_end' })).toBeNull();
  });

  it('非法 usage 被丢弃，终止事件与 outcome 仍保留', () => {
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: 123,
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
  });

  it('编码后可原样解析回同一终止事件', () => {
    const event = {
      type: 'stream_end' as const,
      outcome: 'success' as const,
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, estimated: false },
    };
    const encoded = encodeChatStreamEvent(event);
    expect(encoded.startsWith('data: ')).toBe(true);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);
  });
});

/**
 * ADR-0074 静态形状核对（TC07-5）：
 * 公共协议删除旧终止帧，但产物错误状态必须保留。
 * 读源文本断言形状存在，删改后立即翻红，避免 vitest 全量运行冒充静态核对。
 */
describe('内部事件形状静态核对 (ADR-0074)', () => {
  it('产物 artifact_end 仍保留 status:error 形状', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../chat-stream-contract.ts'),
      'utf8'
    );
    expect(source).toContain("status: 'complete' | 'error'");
    expect(source).toContain("ev.status !== 'complete' && ev.status !== 'error'");
  });
});

describe('stream_end.sourceProof 来源凭据契约 (工单 06 / ADR-0106)', () => {
  const validProof = {
    messageId: 'msg-1',
    mode: 'kb_grounded' as const,
    sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 3 }],
    faqIds: ['faq-9'],
    token: 'sig-abc',
  };

  it('合法 sourceProof 随 stream_end 完整解析并可同源编解码', () => {
    const event = {
      type: 'stream_end' as const,
      outcome: 'success' as const,
      sourceProof: validProof,
    };
    const encoded = encodeChatStreamEvent(event);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);
  });

  it('非法 sourceProof 被安全丢弃，不影响 stream_end 终态本身', () => {
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        sourceProof: { messageId: '', mode: 'bad', token: '' },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
  });
});

describe('stream_end.evidenceGap 缺证限制契约 (工单 12)', () => {
  it('合法 evidenceGap 随 stream_end 完整解析并可同源编解码', () => {
    const event = {
      type: 'stream_end' as const,
      outcome: 'success' as const,
      evidenceGap: { partial: true, missingSummary: '缺少 2026 年 Q4 明细' },
    };
    const encoded = encodeChatStreamEvent(event);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);
  });

  it('partial 终态可同时携带 evidenceGap', () => {
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'partial',
        evidenceGap: { partial: true },
      })
    ).toEqual({
      type: 'stream_end',
      outcome: 'partial',
      evidenceGap: { partial: true },
    });
  });

  it('非法 evidenceGap 被安全丢弃，不影响终态', () => {
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        evidenceGap: { partial: 'yes', missingSummary: 123 },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
  });
});

describe('工单 15：scope_confirmation_required 与 scope_status 事件契约', () => {
  it('合法 scope_confirmation_required 帧可同源编解码并保留全部字段', () => {
    const event = {
      type: 'scope_confirmation_required' as const,
      confirmationId: 'conf-1',
      kind: 'replace_invalid_scope' as const,
      title: '部分已选资料已失效',
      message: '有 1 个已选知识库无法访问或已删除，是否使用剩余资料继续？',
      decisionToken: 'hmac-token-abc',
      invalidCount: 1,
      remainingScope: {
        mode: 'explicit' as const,
        knowledgeBaseIds: ['kb-2'],
      },
      options: [
        {
          id: 'use_remaining',
          label: '使用剩余 1 个库并更新会话范围',
          action: 'confirm' as const,
          updatesSessionScope: true,
        },
        { id: 'reselect', label: '重新选择', action: 'reselect' as const },
        { id: 'cancel', label: '取消', action: 'cancel' as const },
      ],
    };
    const encoded = encodeChatStreamEvent(event);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);
    expect(isChatStreamTerminalEvent(event)).toBe(false);
  });

  it('缺 decisionToken、非法 kind 或空 options 的确认事件被拒收', () => {
    expect(
      parseChatStreamEvent({
        type: 'scope_confirmation_required',
        confirmationId: 'conf-1',
        kind: 'cross_scope_once',
        title: '确认',
        message: '提示',
        decisionToken: '',
        options: [{ id: 'ok', label: '确认', action: 'confirm' }],
      })
    ).toBeNull();

    expect(
      parseChatStreamEvent({
        type: 'scope_confirmation_required',
        confirmationId: 'conf-1',
        kind: 'invalid_kind',
        title: '确认',
        message: '提示',
        decisionToken: 'tok',
        options: [{ id: 'ok', label: '确认', action: 'confirm' }],
      })
    ).toBeNull();

    expect(
      parseChatStreamEvent({
        type: 'scope_confirmation_required',
        confirmationId: 'conf-1',
        kind: 'cross_scope_once',
        title: '确认',
        message: '提示',
        decisionToken: 'tok',
        options: [],
      })
    ).toBeNull();
  });

  it('合法 scope_status 帧支持本轮未检索与 updatedSessionScope，空 label 被拒收', () => {
    const skipped = {
      type: 'scope_status' as const,
      skipped: true,
      label: '本轮未检索',
    };
    expect(parseChatStreamEvent(JSON.parse(encodeChatStreamEvent(skipped).slice(6)))).toEqual(skipped);

    const updated = {
      type: 'scope_status' as const,
      label: '已更新会话范围',
      updatedSessionScope: {
        mode: 'explicit' as const,
        knowledgeBaseIds: ['kb-2'],
      },
    };
    expect(parseChatStreamEvent(JSON.parse(encodeChatStreamEvent(updated).slice(6)))).toEqual(updated);

    expect(parseChatStreamEvent({ type: 'scope_status', label: '' })).toBeNull();
    expect(
      parseChatStreamEvent({
        type: 'scope_status',
        label: '范围异常',
        updatedSessionScope: { mode: 'bad', knowledgeBaseIds: [] },
      })
    ).toBeNull();
  });
});

describe('工单 17：retrieval_result 与 stream_end.retrievalUsage 事件契约', () => {
  const validUsage = {
    embeddingCalls: 1,
    rerankCalls: 1,
    queriedKnowledgeBaseCount: 2,
    durationMs: 120,
    generationBilled: true,
  };

  it('合法 retrieval_result 帧同源编解码并剥离引用原文副本与切片正文', () => {
    const event = {
      type: 'retrieval_result' as const,
      scopeMode: 'explicit' as const,
      requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
      actualKnowledgeBases: [
        { id: 'kb-1', name: '财务库', source: 'explicit' as const },
        { id: 'kb-2', name: '人事库', source: 'turn_once' as const },
      ],
      documentTargets: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2 }],
      overallStatus: 'partial_failed' as const,
      statusLabel: '部分知识库检索失败',
      perKnowledgeBase: [
        {
          knowledgeBaseId: 'kb-1',
          knowledgeBaseName: '财务库',
          status: 'ok' as const,
          degradationReasons: ['重排超时已降级'],
          explicitFilterApplied: { year: 2026 },
          relaxedInferredFilter: false,
          denseCandidateCount: 5,
          lexicalCandidateCount: 3,
          returnedChunkCount: 1,
          eligibleFaqs: [
            {
              faqId: 'faq-1',
              knowledgeBaseId: 'kb-1',
              question: '差旅标准？',
              similarity: 0.91,
              adopted: false,
            },
          ],
          skippedFaqs: [
            {
              faqId: 'faq-2',
              knowledgeBaseId: 'kb-1',
              question: '旧版标准？',
              skipReason: '来源版本不一致',
            },
          ],
          durationMs: 80,
          snippet: '不得透传的切片副本',
        },
        {
          knowledgeBaseId: 'kb-2',
          knowledgeBaseName: '人事库',
          status: 'all_failed' as const,
          errorReason: '向量检索超时',
          degradationReasons: [],
          relaxedInferredFilter: false,
          denseCandidateCount: 0,
          lexicalCandidateCount: 0,
          returnedChunkCount: 0,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: 40,
        },
      ],
      citations: {
        1: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '财务规范',
          documentVersion: 2,
          pageNumber: 3,
          headingPath: '2. 差旅',
          chunkIndex: 1,
          snippet: '必须剥离的原文快照',
        },
      },
      adoptedFaqs: [
        {
          faqId: 'faq-1',
          knowledgeBaseId: 'kb-1',
          question: '差旅标准？',
          similarity: 0.91,
          adopted: true,
        },
      ],
      hasCompetingFaqs: false,
      degradationReasons: ['重排超时已降级'],
      relaxationNotices: ['已放宽推断条件'],
      retrievalUsage: validUsage,
    };

    const parsed = parseChatStreamEvent(JSON.parse(encodeChatStreamEvent(event).slice(6)));
    expect(parsed).not.toBeNull();
    expect(parsed?.type).toBe('retrieval_result');
    if (parsed?.type !== 'retrieval_result') return;

    // 原文副本必须被彻底剥离
    expect(parsed.citations?.[1]).not.toHaveProperty('snippet');
    expect(parsed.citations?.[1]).toMatchObject({
      documentId: 'doc-1',
      documentVersion: 2,
      locatorStatus: 'verifiable',
    });
    expect(parsed.perKnowledgeBase[0]).not.toHaveProperty('snippet');
    expect(parsed.retrievalUsage).toEqual(validUsage);
    expect(isChatStreamTerminalEvent(parsed)).toBe(false);
  });

  it('非法 retrieval_result（非法 scopeMode、非法 overallStatus、缺失 statusLabel）被拒收', () => {
    expect(
      parseChatStreamEvent({
        type: 'retrieval_result',
        scopeMode: 'unknown',
        requestedKnowledgeBaseIds: [],
        actualKnowledgeBases: [],
        overallStatus: 'empty',
        statusLabel: '零命中',
        perKnowledgeBase: [],
      })
    ).toBeNull();
    expect(
      parseChatStreamEvent({
        type: 'retrieval_result',
        scopeMode: 'auto',
        requestedKnowledgeBaseIds: [],
        actualKnowledgeBases: [],
        overallStatus: 'broken',
        statusLabel: '异常',
        perKnowledgeBase: [],
      })
    ).toBeNull();
    expect(
      parseChatStreamEvent({
        type: 'retrieval_result',
        scopeMode: 'auto',
        requestedKnowledgeBaseIds: [],
        actualKnowledgeBases: [],
        overallStatus: 'empty',
        statusLabel: '',
        perKnowledgeBase: [],
      })
    ).toBeNull();
  });

  it('stream_end.retrievalUsage 与生成 usage 分离并可同源编解码', () => {
    const event = {
      type: 'stream_end' as const,
      outcome: 'success' as const,
      retrievalUsage: {
        embeddingCalls: 1,
        rerankCalls: 0,
        queriedKnowledgeBaseCount: 1,
        durationMs: 35,
        generationBilled: false,
      },
    };
    const encoded = encodeChatStreamEvent(event);
    expect(parseChatStreamEvent(JSON.parse(encoded.slice(6)))).toEqual(event);

    // 非法 retrievalUsage 安全丢弃，不影响 stream_end 终态
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        retrievalUsage: { embeddingCalls: -1, rerankCalls: 0, queriedKnowledgeBaseCount: 1, durationMs: 10, generationBilled: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
  });

  it('工单 18/19：retrieval_result 支持诊断标识、独立通道故障、排序路径、核验状态、冲突摘要与通用建议标记', () => {
    const event = {
      type: 'retrieval_result' as const,
      turnDiagnosticsId: 'diag-1',
      recordedAt: '2026-12-28T10:00:00.000Z',
      scopeMode: 'explicit' as const,
      requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
      actualKnowledgeBases: [{ id: 'kb-1', name: '制度库', source: 'explicit' as const }],
      overallStatus: 'partial_failed' as const,
      statusLabel: '部分知识库检索失败',
      faqVerificationStatus: 'verification_incomplete' as const,
      faqVerificationReason: '正文通道超时',
      faqFailureReason: '标准问答向量化失败',
      genericAdviceOnly: false,
      conflictSummary: {
        status: 'unresolved' as const,
        kind: 'faq_vs_doc' as const,
        reason: '适用对象未明确，无法裁决',
        candidates: [
          {
            sourceType: 'faq' as const,
            label: '标准问答',
            summary: '补贴 500 元',
            knowledgeBaseId: 'kb-1',
            faqId: 'faq-1',
          },
          {
            sourceType: 'document' as const,
            label: '差旅制度 v2',
            summary: '补贴 300 元',
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentVersion: 2,
          },
        ],
        followUpQuestions: ['请问出差城市是一线城市还是二线城市？'],
      },
      perKnowledgeBase: [
        {
          knowledgeBaseId: 'kb-1',
          knowledgeBaseName: '制度库',
          status: 'partial_failed' as const,
          chunkErrorReason: '正文查询超时',
          faqErrorReason: '标准问答服务不可用',
          isReranked: true,
          rankingPath: 'RRF + Cross-Encoder 精排',
          degradationReasons: ['精排降级'],
          relaxedInferredFilter: false,
          denseCandidateCount: 5,
          lexicalCandidateCount: 3,
          returnedChunkCount: 2,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: 120,
          snippet: '绝不应透传的正文',
        },
      ],
      citations: {
        1: {
          documentId: 'doc-1',
          documentName: '差旅制度',
          documentVersion: 2,
          chunkIndex: 0,
          snippet: '绝不应保留的切片原文',
        },
      },
    };

    const parsed = parseChatStreamEvent(event);
    expect(parsed).not.toBeNull();
    if (!parsed || parsed.type !== 'retrieval_result') return;

    expect(parsed.turnDiagnosticsId).toBe('diag-1');
    expect(parsed.recordedAt).toBe('2026-12-28T10:00:00.000Z');
    expect(parsed.faqVerificationStatus).toBe('verification_incomplete');
    expect(parsed.faqVerificationReason).toBe('正文通道超时');
    expect(parsed.faqFailureReason).toBe('标准问答向量化失败');
    expect(parsed.genericAdviceOnly).toBe(false);
    expect(parsed.conflictSummary?.status).toBe('unresolved');
    expect(parsed.conflictSummary?.candidates).toHaveLength(2);
    expect(parsed.perKnowledgeBase[0].chunkErrorReason).toBe('正文查询超时');
    expect(parsed.perKnowledgeBase[0].faqErrorReason).toBe('标准问答服务不可用');
    expect(parsed.perKnowledgeBase[0].isReranked).toBe(true);
    expect(parsed.perKnowledgeBase[0].rankingPath).toBe('RRF + Cross-Encoder 精排');
    expect(JSON.stringify(parsed)).not.toContain('绝不应透传的正文');
    expect(JSON.stringify(parsed)).not.toContain('绝不应保留的切片原文');

    // 非法核验状态与冲突摘要应安全丢弃而不炸掉合法检索事件
    const stripped = parseChatStreamEvent({
      ...event,
      faqVerificationStatus: 'bogus_status',
      conflictSummary: { status: 'invalid' },
    });
    expect(stripped).not.toBeNull();
    if (stripped && stripped.type === 'retrieval_result') {
      expect(stripped.faqVerificationStatus).toBeUndefined();
      expect(stripped.conflictSummary).toBeUndefined();
    }
  });
});
