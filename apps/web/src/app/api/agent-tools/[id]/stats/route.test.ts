/**
 * GET /api/agent-tools/[id]/stats 路由单元测试（工单 03 / spec §4.4 · ADR-0080）
 *
 * 验证目标：
 * 1. 鉴权防护：未登录返回 401
 * 2. 越权与存在性防护：访问不存在或他人工具返回 404
 * 3. 除零保护：0 次调用时 successRate、avgDurationMs、lastCalledAt、lastErrorSummary 均为 null
 * 4. 100% 成功聚合：正确计算 totalCalls, successRate: 100, avgDurationMs, lastCalledAt
 * 5. 部分失败聚合：正确计算 successRate，并返回最近一次失败的中文错误摘要
 *
 * 实现说明（ADR-0080）：本端点与列表端点共用共享聚合模块，聚合下沉到数据库层，
 * 因此 mock 面由「findMany 全量记录」改为「groupBy 分组聚合 + DISTINCT ON 最近失败」。
 * 夹具仍以**调用记录**书写（保持可读与口径可核对），由 `mockCallRecords` 转换为
 * 两种查询面的替身 —— 断言与口径一个字段都未改动。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-agent-tools-stats-test!';
  return {
    userFindUnique: vi.fn(),
    toolFindUnique: vi.fn(),
    toolCallGroupBy: vi.fn(),
    queryRaw: vi.fn(),
    toolCallCount: vi.fn(),
    check: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findUnique: mocks.userFindUnique,
    },
    userWebhookTool: {
      findUnique: mocks.toolFindUnique,
    },
    webhookToolCall: {
      groupBy: mocks.toolCallGroupBy,
      count: mocks.toolCallCount,
    },
    $queryRaw: mocks.queryRaw,
  },
}));

vi.mock('@/lib/rate-limit/feature-rate-limit', () => ({
  FEATURE_RATE_LIMITS: {
    agentToolsCrud: { prefix: 'ratelimit:agent-tools', limit: 60, windowSeconds: 60 },
  },
  enforceFeatureRateLimit: vi.fn().mockResolvedValue(null),
}));

import { GET } from './route';
import { signAccessToken } from '@/lib/auth/jwt';

const CURRENT_USER_ID = 'usr_owner_1';
const OTHER_USER_ID = 'usr_other_2';
const TOOL_ID = 'tool_test_1';

/** 调用记录夹具（与聚合查询面无关的原始事实） */
interface CallRecord {
  id: string;
  outcome: string;
  durationMs: number;
  statusCode: number | null;
  errorKind: string | null;
  createdAt: Date;
}

/**
 * 把调用记录夹具转换为共享聚合模块的两种查询面替身：
 * - groupBy：按 (toolId, outcome) 分组的 _count / _sum(durationMs) / _max(createdAt)；
 * - DISTINCT ON：每个工具最近一条「已结算且非 success」记录。
 *
 * 转换规则与生产实现同口径：pending_approval 计入总数但不计入成功率与均耗时分母。
 */
function mockCallRecords(records: CallRecord[]) {
  const groups = new Map<string, { count: number; durationSum: number; maxCreatedAt: Date }>();
  for (const record of records) {
    const key = `${TOOL_ID}::${record.outcome}`;
    const bucket = groups.get(key) ?? { count: 0, durationSum: 0, maxCreatedAt: record.createdAt };
    bucket.count += 1;
    bucket.durationSum += record.durationMs;
    if (record.createdAt > bucket.maxCreatedAt) bucket.maxCreatedAt = record.createdAt;
    groups.set(key, bucket);
  }

  mocks.toolCallGroupBy.mockResolvedValue(
    [...groups.entries()].map(([key, bucket]) => {
      const [toolId, outcome] = key.split('::');
      return {
        toolId,
        outcome,
        _count: { _all: bucket.count },
        _sum: { durationMs: bucket.durationSum },
        _max: { createdAt: bucket.maxCreatedAt },
      };
    })
  );

  // 最近一条真实失败/拦截记录（排除 success / pending_approval / skipped）
  const latestFailure = records
    .filter(
      (record) =>
        record.outcome !== 'success' &&
        record.outcome !== 'pending_approval' &&
        record.outcome !== 'skipped'
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

  mocks.queryRaw.mockResolvedValue(
    latestFailure
      ? [
          {
            toolId: TOOL_ID,
            outcome: latestFailure.outcome,
            errorKind: latestFailure.errorKind,
            statusCode: latestFailure.statusCode,
          },
        ]
      : []
  );
}

function makeGetRequest(token?: string | null): NextRequest {
  const headers = new Headers();
  if (token) {
    headers.set('authorization', `Bearer ${token}`);
  }
  return new NextRequest(`http://localhost:3000/api/agent-tools/${TOOL_ID}/stats`, {
    method: 'GET',
    headers,
  });
}

describe('GET /api/agent-tools/[id]/stats', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.userFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === CURRENT_USER_ID) {
        return {
          id: CURRENT_USER_ID,
          email: 'owner@example.com',
          role: 'USER',
          status: 'ACTIVE',
        };
      }
      return null;
    });

    mocks.toolFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === TOOL_ID) {
        return {
          id: TOOL_ID,
          userId: CURRENT_USER_ID,
          name: '测试工具',
          callName: 'test_tool',
        };
      }
      return null;
    });
  });

  it('未登录请求返回 401', async () => {
    const req = makeGetRequest();
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toBeDefined();
  });

  it('请求不存在的工具返回 404', async () => {
    mocks.toolFindUnique.mockResolvedValueOnce(null);
    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: 'non_existent_tool' }) });
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('工具不存在');
  });

  it('越权访问他人的工具返回 404', async () => {
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: TOOL_ID,
      userId: OTHER_USER_ID,
      name: '他人工具',
    });
    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('工具不存在');
  });

  it('调用总数为 0 时，返回除零保护的空态统计数据', async () => {
    mockCallRecords([]);

    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
      settledCalls: 0,
      pendingCount: 0,
      skippedCount: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    });
  });

  it('全部调用成功时，返回 100% 成功率与正确平均耗时', async () => {
    const now = new Date();
    mockCallRecords([
      {
        id: 'call_2',
        outcome: 'success',
        durationMs: 200,
        statusCode: 200,
        errorKind: null,
        createdAt: now,
      },
      {
        id: 'call_1',
        outcome: 'success',
        durationMs: 100,
        statusCode: 200,
        errorKind: null,
        createdAt: new Date(now.getTime() - 1000),
      },
    ]);

    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.totalCalls).toBe(2);
    expect(json.data.successRate).toBe(100);
    expect(json.data.avgDurationMs).toBe(150);
    expect(json.data.lastCalledAt).toBe(now.toISOString());
    expect(json.data.lastErrorSummary).toBeNull();
  });

  it('部分失败时，正确计算成功率并提取最近失败的中文原因摘要', async () => {
    const t1 = new Date('2026-10-10T10:00:00.000Z');
    const t2 = new Date('2026-10-10T10:05:00.000Z');
    const t3 = new Date('2026-10-10T10:10:00.000Z');

    mockCallRecords([
      {
        id: 'call_3',
        outcome: 'failed',
        durationMs: 300,
        statusCode: 504,
        errorKind: 'timeout',
        createdAt: t3,
      },
      {
        id: 'call_2',
        outcome: 'success',
        durationMs: 150,
        statusCode: 200,
        errorKind: null,
        createdAt: t2,
      },
      {
        id: 'call_1',
        outcome: 'success',
        durationMs: 150,
        statusCode: 200,
        errorKind: null,
        createdAt: t1,
      },
    ]);

    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.totalCalls).toBe(3);
    // 2 / 3 约等于 66.7%
    expect(json.data.successRate).toBeCloseTo(66.7, 1);
    expect(json.data.avgDurationMs).toBe(200);
    expect(json.data.lastCalledAt).toBe(t3.toISOString());
    expect(json.data.lastErrorSummary).toBe('连接超时');
  });

  describe('pending_approval 记录（ADR-0041）', () => {
    const t1 = new Date('2026-10-10T10:00:00.000Z');
    const t2 = new Date('2026-10-10T10:05:00.000Z');
    const withPending = [
      { id: 'call_2', outcome: 'pending_approval', durationMs: 0, statusCode: null, errorKind: null, createdAt: t2 },
      { id: 'call_1', outcome: 'success', durationMs: 100, statusCode: 200, errorKind: null, createdAt: t1 },
    ];

    async function fetchStats() {
      mockCallRecords(withPending);
      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      return (await res.json()).data;
    }

    it('1. 1 条 success 与 1 条 pending_approval 时成功率为 100 (TC12-1)', async () => {
      expect((await fetchStats()).successRate).toBe(100);
    });

    it('2. 仅有 success 与 pending_approval 时不产生最近失败摘要 (TC12-2)', async () => {
      expect((await fetchStats()).lastErrorSummary).toBeNull();
    });

    it('3. 平均耗时的分母不含 pending_approval 记录 (TC12-3)', async () => {
      expect((await fetchStats()).avgDurationMs).toBe(100);
    });

    it('4. totalCalls 仍含 pending_approval 记录 (TC12-4)', async () => {
      expect((await fetchStats()).totalCalls).toBe(2);
    });

    it('5. 全部为 pending_approval 时成功率与平均耗时为 null，不出现 NaN (TC12-1)', async () => {
      mockCallRecords([withPending[0]]);
      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const data = (await res.json()).data;
      expect(data.successRate).toBeNull();
      expect(data.avgDurationMs).toBeNull();
      expect(data.totalCalls).toBe(1);
    });
  });

  it('失败原因为 http_error 且带 500 时，返回 HTTP 500 错误', async () => {
    const t = new Date('2026-10-10T12:00:00.000Z');
    mockCallRecords([
      {
        id: 'call_1',
        outcome: 'failed',
        durationMs: 80,
        statusCode: 500,
        errorKind: 'http_error',
        createdAt: t,
      },
    ]);

    const token = signAccessToken(CURRENT_USER_ID, 'user');
    const req = makeGetRequest(token);
    const res = await GET(req, { params: Promise.resolve({ id: TOOL_ID }) });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.totalCalls).toBe(1);
    expect(json.data.successRate).toBe(0);
    expect(json.data.lastErrorSummary).toBe('HTTP 500 错误');
  });

  it('新增 errorKind（business_error / keyword_missing / template_error / payload_too_large）正确投影为中文摘要', async () => {
    const cases: Array<[string, string]> = [
      ['business_error', '上游业务报错'],
      ['keyword_missing', '未包含必填关键词'],
      ['template_error', '请求体模板渲染失败'],
      ['payload_too_large', '请求体超出大小上限'],
    ];
    for (const [errorKind, expected] of cases) {
      mockCallRecords([
        {
          id: `call_${errorKind}`,
          outcome: 'failed',
          durationMs: 10,
          statusCode: errorKind === 'business_error' ? 200 : null,
          errorKind,
          createdAt: new Date('2026-10-10T12:00:00.000Z'),
        },
      ]);
      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const json = await res.json();
      expect(json.data.lastErrorSummary).toBe(expected);
    }
  });

  describe('T2 指标口径修订（ADR-0100 决策 2 局部取代 ADR-0080 §2）', () => {
    it('skipped 与 pending_approval 均不计入 settledCalls / 成功率 / 均耗时 / 失败口径', async () => {
      const tSuccess = new Date('2026-12-25T08:00:00.000Z');
      const tPending = new Date('2026-12-25T08:02:00.000Z');
      const tSkipped = new Date('2026-12-25T08:05:00.000Z');
      mockCallRecords([
        { id: 'c1', outcome: 'success', durationMs: 200, statusCode: 200, errorKind: null, createdAt: tSuccess },
        { id: 'c2', outcome: 'pending_approval', durationMs: 0, statusCode: null, errorKind: null, createdAt: tPending },
        { id: 'c3', outcome: 'skipped', durationMs: 0, statusCode: null, errorKind: null, createdAt: tSkipped },
      ]);

      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const json = await res.json();

      expect(json.data).toEqual({
        totalCalls: 3,
        settledCalls: 1,
        pendingCount: 1,
        skippedCount: 1,
        successRate: 100,
        avgDurationMs: 200,
        lastCalledAt: tSkipped.toISOString(),
        lastSuccessAt: tSuccess.toISOString(),
        lastFailureAt: null,
        lastErrorSummary: null,
      });

      // 断言 DISTINCT ON 原始 SQL 已通过参数化排除 pending_approval 与 skipped
      const callArgs = mocks.queryRaw.mock.calls[0] ?? [];
      const sqlStrings = callArgs[0];
      const joinedSql = Array.isArray(sqlStrings) ? sqlStrings.join(' ') : String(sqlStrings);
      expect(joinedSql).toContain(`"outcome" <> 'success'`);
      expect(joinedSql.match(/"outcome"\s*<>/g)?.length).toBe(3);
      expect(callArgs).toContain('pending_approval');
      expect(callArgs).toContain('skipped');
    });

    it('仅有 skipped 与 pending_approval 时 settledCalls 为 0，成功率与均耗时为 null', async () => {
      const t1 = new Date('2026-12-25T08:00:00.000Z');
      mockCallRecords([
        { id: 'c1', outcome: 'skipped', durationMs: 0, statusCode: null, errorKind: null, createdAt: t1 },
        { id: 'c2', outcome: 'pending_approval', durationMs: 0, statusCode: null, errorKind: null, createdAt: t1 },
      ]);

      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const json = await res.json();

      expect(json.data.totalCalls).toBe(2);
      expect(json.data.settledCalls).toBe(0);
      expect(json.data.pendingCount).toBe(1);
      expect(json.data.skippedCount).toBe(1);
      expect(json.data.successRate).toBeNull();
      expect(json.data.avgDurationMs).toBeNull();
      expect(json.data.lastFailureAt).toBeNull();
      expect(json.data.lastErrorSummary).toBeNull();
    });

    it('blocked 属于真实拦截，计入 settledCalls / lastFailureAt / lastErrorSummary', async () => {
      const tSuccess = new Date('2026-12-25T07:00:00.000Z');
      const tBlocked = new Date('2026-12-25T08:00:00.000Z');
      mockCallRecords([
        { id: 'c1', outcome: 'success', durationMs: 100, statusCode: 200, errorKind: null, createdAt: tSuccess },
        { id: 'c2', outcome: 'blocked', durationMs: 10, statusCode: null, errorKind: 'blocked', createdAt: tBlocked },
      ]);

      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const json = await res.json();

      expect(json.data.settledCalls).toBe(2);
      expect(json.data.successRate).toBe(50);
      expect(json.data.lastSuccessAt).toBe(tSuccess.toISOString());
      expect(json.data.lastFailureAt).toBe(tBlocked.toISOString());
      expect(json.data.lastErrorSummary).toBe('安全策略拦截');
    });

    it('先失败后成功（已恢复）保留 lastErrorSummary 原值并准确输出双时间戳', async () => {
      const tFail = new Date('2026-12-25T07:00:00.000Z');
      const tSuccess = new Date('2026-12-25T09:00:00.000Z');
      mockCallRecords([
        { id: 'c1', outcome: 'failed', durationMs: 100, statusCode: 500, errorKind: 'http_error', createdAt: tFail },
        { id: 'c2', outcome: 'success', durationMs: 120, statusCode: 200, errorKind: null, createdAt: tSuccess },
      ]);

      const token = signAccessToken(CURRENT_USER_ID, 'user');
      const res = await GET(makeGetRequest(token), { params: Promise.resolve({ id: TOOL_ID }) });
      const json = await res.json();

      expect(json.data.lastFailureAt).toBe(tFail.toISOString());
      expect(json.data.lastSuccessAt).toBe(tSuccess.toISOString());
      expect(json.data.lastErrorSummary).toBe('HTTP 500 错误');
    });
  });
});
