/**
 * /api/chat/retrieval-retry 路由集成测试（工单 19 / TDD 红→绿）
 *
 * 锁定核心契约：
 * 1. 未登录返回 401；
 * 2. 限流触发返回 429，限流设施异常时 fail-open 放行并留痕；
 * 3. 非法请求体（空 query、空 failedKnowledgeBaseIds、非法 retryMode）返回 400；
 * 4. 合法请求调用 executeTurnRetrievalRetry，返回 200 { ok: true, retry }；
 * 5. 全程不预留生成额度、不结算原回答、不调用生成模型。
 */

import { describe, expect, it, vi } from 'vitest';
import type { TurnRetrievalRetryRecord } from '@repo/shared';
import { AuthError } from '@/lib/auth/errors';
import { createRetrievalRetryHandler } from '../_lib/retrieval-retry';
import type { executeTurnRetrievalRetry } from '@/lib/chat/turn-retrieval-retry';
import { POST } from './route';

function makeRequest(body: unknown): Request {
  return new Request('http://localhost/api/chat/retrieval-retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeRetryRecord(): TurnRetrievalRetryRecord {
  return {
    retryId: 'retry-1',
    createdAt: '2026-12-29T01:15:00.000Z',
    retriedKnowledgeBaseIds: ['kb-failed'],
    retryMode: 'failed_kbs',
    priorEvidenceStatus: 'valid',
    autoRegenerated: false,
    result: {
      type: 'retrieval_result',
      turnDiagnosticsId: 'diag-retry-1',
      recordedAt: '2026-12-29T01:15:00.000Z',
      scopeMode: 'explicit',
      requestedKnowledgeBaseIds: ['kb-failed'],
      actualKnowledgeBases: [{ id: 'kb-failed', name: '财务库', source: 'explicit' }],
      overallStatus: 'ok',
      statusLabel: '已完成检索',
      perKnowledgeBase: [],
      retrievalUsage: {
        embeddingCalls: 1,
        rerankCalls: 0,
        queriedKnowledgeBaseCount: 1,
        durationMs: 25,
        generationBilled: false,
      },
    },
  };
}

describe('POST /api/chat/retrieval-retry', () => {
  it('默认导出 POST 为可用处理器函数', () => {
    expect(typeof POST).toBe('function');
  });

  it('未登录返回 401', async () => {
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => {
        throw new AuthError('未登录', 'UNAUTHORIZED');
      },
      executeRetryFn: vi.fn(),
    });

    const res = await handler(
      makeRequest({
        query: '测试',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'failed_kbs',
      })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).ok).toBe(false);

    // AuthError 空 message 时回退中文默认提示
    const emptyMsgHandler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => {
        throw new AuthError('', 'FORBIDDEN');
      },
      executeRetryFn: vi.fn(),
    });
    const emptyMsgRes = await emptyMsgHandler(
      makeRequest({ query: '测试', failedKnowledgeBaseIds: ['kb-failed'], retryMode: 'failed_kbs' })
    );
    expect(emptyMsgRes.status).toBe(403);
    expect(await emptyMsgRes.json()).toEqual({ ok: false, error: '请先登录后重试' });

    // 非 AuthError 鉴权异常返回 401 且 ok: false
    const unknownAuthHandler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => {
        throw new Error('session broken');
      },
      executeRetryFn: vi.fn(),
    });
    const unknownAuthRes = await unknownAuthHandler(
      makeRequest({ query: '测试', failedKnowledgeBaseIds: ['kb-failed'], retryMode: 'failed_kbs' })
    );
    expect(unknownAuthRes.status).toBe(401);
    expect(await unknownAuthRes.json()).toEqual({ ok: false, error: '鉴权失败，请重新登录' });
  });

  it('参数校验失败（空 failedKnowledgeBaseIds / 空 query / 非法 retryMode）返回 400', async () => {
    const mockRetry = vi.fn();
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => ({ id: 'u-1', email: 'a@b.com' }),
      getRateLimiterFn: () => ({ check: async () => ({ allowed: true, remaining: 9, reset: 0 }) }),
      executeRetryFn: mockRetry,
    });

    const emptyKb = await handler(
      makeRequest({ query: '测试', failedKnowledgeBaseIds: [], retryMode: 'failed_kbs' })
    );
    expect(emptyKb.status).toBe(400);
    expect((await emptyKb.json()).ok).toBe(false);

    // 非法 JSON 请求体返回 400 且 ok: false
    const badJsonRes = await handler(
      new Request('http://localhost/api/chat/retrieval-retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      })
    );
    expect(badJsonRes.status).toBe(400);
    expect(await badJsonRes.json()).toEqual({ ok: false, error: '请求体不是合法的 JSON' });

    const emptyQuery = await handler(
      makeRequest({ query: '   ', failedKnowledgeBaseIds: ['kb-1'], retryMode: 'failed_kbs' })
    );
    expect(emptyQuery.status).toBe(400);

    const badMode = await handler(
      makeRequest({ query: '测试', failedKnowledgeBaseIds: ['kb-1'], retryMode: 'invalid' })
    );
    expect(badMode.status).toBe(400);

    expect(mockRetry).not.toHaveBeenCalled();
  });

  it('限流拒绝时返回 429', async () => {
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => ({ id: 'u-1', email: 'a@b.com' }),
      getRateLimiterFn: () => ({ check: async () => ({ allowed: false, remaining: 0, reset: 60 }) }),
      executeRetryFn: vi.fn(),
    });

    const res = await handler(
      makeRequest({
        query: '报销标准',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'failed_kbs',
      })
    );
    expect(res.status).toBe(429);
    expect((await res.json()).ok).toBe(false);
  });

  it('限流设施异常时 fail-open 放行并返回 200', async () => {
    const mockRetry = vi.fn().mockResolvedValue(makeRetryRecord());
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => ({ id: 'u-1', email: 'a@b.com' }),
      getRateLimiterFn: () => ({
        check: async () => {
          throw new Error('Redis 连接超时');
        },
      }),
      executeRetryFn: mockRetry,
    });

    const res = await handler(
      makeRequest({
        query: '报销标准',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'chunks_only',
        priorCitations: [
          { knowledgeBaseId: 'kb-ok', documentId: 'doc-1', documentVersion: 2 },
        ],
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.retry.retryId).toBe('retry-1');
    expect(json.retry.autoRegenerated).toBe(false);
    expect(json.retry.result.retrievalUsage.generationBilled).toBe(false);
    expect(mockRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        query: '报销标准',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'chunks_only',
        priorCitations: [
          { knowledgeBaseId: 'kb-ok', documentId: 'doc-1', documentVersion: 2 },
        ],
      })
    );
  });
});

describe('补查路由透传原轮实际过滤条件 appliedFilters', () => {
  it('请求体携带 appliedExplicitFilter / appliedInferredFilter 时传给执行器；未携带时 appliedFilters 为 undefined', async () => {
    const executeRetry = vi.fn(async (_input: Parameters<typeof executeTurnRetrievalRetry>[0]) => makeRetryRecord());
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => ({ id: 'u-1' }),
      getRateLimiterFn: () => ({ check: async () => ({ allowed: true, remaining: 10, reset: 0 }) }),
      executeRetryFn: executeRetry,
    });

    const r1 = await handler(
      makeRequest({
        query: '只查 2026 年政策',
        failedKnowledgeBaseIds: ['kb-1'],
        retryMode: 'chunks_only',
        appliedExplicitFilter: { year: 2025 },
        appliedInferredFilter: {},
      })
    );
    expect(r1.status).toBe(200);
    expect(executeRetry.mock.calls[0]?.[0]).toMatchObject({
      appliedFilters: { explicitFilter: { year: 2025 }, inferredFilter: {} },
    });

    await handler(
      makeRequest({
        query: '政策',
        failedKnowledgeBaseIds: ['kb-1'],
        retryMode: 'failed_kbs',
      })
    );
    expect(executeRetry.mock.calls[1]?.[0]?.appliedFilters).toBeUndefined();
  });
});

describe('补查路由 appliedFilters 单字段传入边界', () => {
  it('只传 appliedExplicitFilter 时仅带 explicitFilter 键；只传 appliedInferredFilter 时仅带 inferredFilter 键', async () => {
    const executeRetry = vi.fn(async (_input: Parameters<typeof executeTurnRetrievalRetry>[0]) => makeRetryRecord());
    const handler = createRetrievalRetryHandler({
      getCurrentUserFn: async () => ({ id: 'u-1' }),
      getRateLimiterFn: () => ({ check: async () => ({ allowed: true, remaining: 10, reset: 0 }) }),
      executeRetryFn: executeRetry,
    });
    await handler(
      makeRequest({
        query: 'q', failedKnowledgeBaseIds: ['kb-1'], retryMode: 'failed_kbs',
        appliedExplicitFilter: { year: 2024 },
      })
    );
    const f1 = executeRetry.mock.calls[0]?.[0].appliedFilters;
    expect(f1).toEqual({ explicitFilter: { year: 2024 } });

    await handler(
      makeRequest({
        query: 'q', failedKnowledgeBaseIds: ['kb-1'], retryMode: 'failed_kbs',
        appliedInferredFilter: { tag: '人事' },
      })
    );
    const f2 = executeRetry.mock.calls[1]?.[0].appliedFilters;
    expect(f2).toEqual({ inferredFilter: { tag: '人事' } });
  });
});
