import { describe, expect, it } from 'vitest';
import type { ChatStreamRetrievalResultEvent } from '@repo/shared';
import { resolveRetryChannelPlan } from './retrieval-retry-mode';

function makeResult(perKb: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}): ChatStreamRetrievalResultEvent {
  return {
    type: 'retrieval_result',
    scopeMode: 'explicit',
    requestedKnowledgeBaseIds: perKb.map((k) => String(k.knowledgeBaseId)),
    actualKnowledgeBases: perKb.map((k) => ({ id: String(k.knowledgeBaseId), source: 'explicit' as const })),
    overallStatus: 'partial_failed',
    statusLabel: '部分失败',
    perKnowledgeBase: perKb.map((k) => ({
      knowledgeBaseId: '',
      status: 'ok',
      degradationReasons: [],
      relaxedInferredFilter: false,
      denseCandidateCount: 0,
      lexicalCandidateCount: 0,
      returnedChunkCount: 0,
      eligibleFaqs: [],
      skippedFaqs: [],
      durationMs: 1,
      ...k,
    })),
    ...overrides,
  } as ChatStreamRetrievalResultEvent;
}

describe('resolveRetryChannelPlan 补查通道模式与目标库', () => {
  it('甲正常零命中、乙正文超时（无 FAQ 错误）：只补查正文且只针对乙库', () => {
    const r = makeResult([
      { knowledgeBaseId: 'kb-a', status: 'empty' },
      { knowledgeBaseId: 'kb-b', status: 'partial_failed', chunkErrorReason: '正文查询超时' },
    ]);
    expect(resolveRetryChannelPlan(r)).toEqual({ canRetry: true, retryMode: 'chunks_only', targetKbIds: ['kb-b'] });
  });

  it('库状态为 ok 但带 chunkErrorReason 时也识别为正文失败，走 chunks_only', () => {
    const r = makeResult([
      { knowledgeBaseId: 'kb-1', status: 'ok', chunkErrorReason: '正文连接中断' },
    ]);
    const plan = resolveRetryChannelPlan(r);
    expect(plan.retryMode).toBe('chunks_only');
    expect(plan.targetKbIds).toEqual(['kb-1']);
  });

  it('混合失败（某库 FAQ 也失败或整库 all_failed）：回退 failed_kbs 并带全部失败库', () => {
    const r = makeResult([
      { knowledgeBaseId: 'kb-a', status: 'partial_failed', chunkErrorReason: '正文超时' },
      { knowledgeBaseId: 'kb-b', status: 'partial_failed', faqErrorReason: 'FAQ 检索超时' },
      { knowledgeBaseId: 'kb-c', status: 'all_failed', errorReason: '数据库连接失败' },
    ]);
    const plan = resolveRetryChannelPlan(r);
    expect(plan.retryMode).toBe('failed_kbs');
    expect(plan.targetKbIds).toEqual(['kb-a', 'kb-b', 'kb-c']);
  });

  it('仅 FAQ 失败（faqErrorReason 非空且正文无错）：识别为失败库并用 failed_kbs 补查', () => {
    const r = makeResult([
      { knowledgeBaseId: 'kb-faq', status: 'ok', faqErrorReason: 'FAQ 匹配失败' },
    ]);
    const plan = resolveRetryChannelPlan(r);
    expect(plan.canRetry).toBe(true);
    expect(plan.retryMode).toBe('failed_kbs');
    expect(plan.targetKbIds).toEqual(['kb-faq']);
  });

  it('无失败库但 verification_incomplete：chunks_only 并带实际查询与请求库并集', () => {
    const r = makeResult(
      [{ knowledgeBaseId: 'kb-ok', status: 'ok' }],
      { faqVerificationStatus: 'verification_incomplete' }
    );
    const plan = resolveRetryChannelPlan(r);
    expect(plan.canRetry).toBe(true);
    expect(plan.retryMode).toBe('chunks_only');
    expect(plan.targetKbIds).toContain('kb-ok');
  });

  it('全部成功时 canRetry 为 false，显式 override 不改变空目标返回（防无效请求）', () => {
    const r = makeResult([{ knowledgeBaseId: 'kb-ok', status: 'ok' }], { overallStatus: 'ok' });
    expect(resolveRetryChannelPlan(r).canRetry).toBe(false);
  });
});

describe('resolveRetryChannelPlan 保守回退与空目标边界', () => {
  it('partial_failed 但未给出 chunkErrorReason 时不盲目只补正文，回退 failed_kbs', () => {
    const r = makeResult([{ knowledgeBaseId: 'kb-p', status: 'partial_failed' }]);
    expect(resolveRetryChannelPlan(r).retryMode).toBe('failed_kbs');
  });

  it('scope_invalid 且带 chunkErrorReason 时回退 failed_kbs', () => {
    const r = makeResult([{ knowledgeBaseId: 'kb-s', status: 'scope_invalid', chunkErrorReason: '失败' }]);
    expect(resolveRetryChannelPlan(r).retryMode).toBe('failed_kbs');
  });

  it('verification_incomplete 但实际查询与请求库均为空时 canRetry 为 false', () => {
    const r = makeResult([], {
      faqVerificationStatus: 'verification_incomplete',
      actualKnowledgeBases: [],
      requestedKnowledgeBaseIds: [],
      perKnowledgeBase: [],
    });
    const plan = resolveRetryChannelPlan(r);
    expect(plan.targetKbIds).toEqual([]);
    expect(plan.canRetry).toBe(false);
  });
});
