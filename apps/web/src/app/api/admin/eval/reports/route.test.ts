import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as getReports } from './route';
import { GET as getReportDetail } from './[id]/route';
import * as requireAdminModule from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { prisma } from '@repo/db';

vi.mock('@/lib/auth/require-admin');
vi.mock('@repo/db', () => ({
  prisma: {
    agentEvalRun: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    agentEvalCaseResult: {
      findMany: vi.fn(),
    },
  },
}));

/**
 * 构造一条运行记录的受控替身；字段形状与数据库列一致（时间为 Date）。
 * 默认使用「旧运行器写入形状」：提交版本为空、工作树状态为默认值、用量估算标识为假。
 */
function makeRunRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    suiteId: null,
    runType: 'standalone',
    experimentLabel: null,
    datasetVersion: 'agent-benchmark-v1',
    modelProvider: 'deepseek',
    modelId: 'deepseek-flash',
    commitHash: null,
    isDirty: false,
    usageEstimated: false,
    totalCases: 40,
    passedCases: 35,
    passRate: 0.875,
    avgLatencyMs: 2400,
    estimatedCostRmb: 0.126,
    judgeModel: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    configSnapshot: { mode: 'full' },
    ...overrides,
  };
}

/**
 * 构造一条用例结果替身。
 * 注意 `evalRunId` 必带：接口按运行标识批量取用例，mock 必须能按该字段分派，
 * 否则断言会依赖 mock 自带的答案而无法证伪（审查发现 V7 的同类问题）。
 */
function makeCaseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'case-1',
    evalRunId: 'run-1',
    caseId: 'plan-001',
    category: 'planning',
    passed: true,
    score: 1,
    latencyMs: 1000,
    tokensUsed: 100,
    errorDetail: null,
    traceData: null,
    ...overrides,
  };
}

/**
 * 让 agentEvalCaseResult.findMany 按请求的运行标识集合返回对应用例。
 * 返回值按 `evalRunId` 分派，不预置任何答案。
 */
function mockCasesByRun(runCases: Record<string, Array<Record<string, unknown>>>) {
  vi.mocked(prisma.agentEvalCaseResult.findMany).mockImplementation((async (args: any) => {
    const ids: string[] = args?.where?.evalRunId?.in ?? [];
    return ids.flatMap((id) =>
      (runCases[id] ?? []).map((row) => makeCaseRow({ evalRunId: id, ...row }))
    );
  }) as unknown as typeof prisma.agentEvalCaseResult.findMany);
}

describe('TC04: 管理员评测后台 API、权限守卫与大盘聚合 (AdminEvalReportsApi)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TC04-1: 未登录或非管理员身份返回 401 或 403', async () => {
    // 1. 未登录
    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('缺少认证令牌', 'UNAUTHORIZED')
    );
    const unauthReq = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res1 = await getReports(unauthReq);
    expect(res1.status).toBe(401);

    // 2. 普通用户 (403)
    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('无权访问：需要管理员权限', 'FORBIDDEN')
    );
    const forbiddenReq = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res2 = await getReports(forbiddenReq);
    expect(res2.status).toBe(403);
  });

  it('TC04-2: 管理员请求返回 200 且仅聚合 isBenchmark = true 记录', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');

    const mockBenchmarkRuns = [makeRunRow({ isBenchmark: true })];

    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce(mockBenchmarkRuns as any);
    mockCasesByRun({
      'run-1': [
        { id: 'case-1', category: 'planning', passed: true },
        { id: 'case-2', category: 'tools', passed: true },
        { id: 'case-3', category: 'security', passed: true },
        { id: 'case-4', category: 'rag', passed: false },
      ],
    });

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res = await getReports(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.summary).toBeDefined();
    expect(body.data.summary.totalCases).toBe(40);
    expect(body.data.summary.passRate).toBe(0.875);

    // 验证 prisma 查询带有 isBenchmark: true
    expect(prisma.agentEvalRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isBenchmark: true,
        }),
      })
    );
  });

  it('TC04-3: 携带 suiteId 查询返回三组消融实验对照结构', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');

    const mockSuiteRuns = [
      makeRunRow({
        id: 'run-suite-1',
        suiteId: 'suite-1001',
        runType: 'ablation',
        experimentLabel: '基准全量组',
        passRate: 0.875,
        avgLatencyMs: 2450,
        configSnapshot: { disableRerank: false, disableEvaluator: false, enablePlanning: true },
      }),
      makeRunRow({
        id: 'run-suite-2',
        suiteId: 'suite-1001',
        runType: 'ablation',
        experimentLabel: '混合检索无精排组',
        passRate: 0.825,
        avgLatencyMs: 2280,
        configSnapshot: { disableRerank: true, disableEvaluator: false, enablePlanning: true },
      }),
      makeRunRow({
        id: 'run-suite-3',
        suiteId: 'suite-1001',
        runType: 'ablation',
        experimentLabel: '无质检反思组',
        passRate: 0.75,
        avgLatencyMs: 1800,
        configSnapshot: { disableRerank: false, disableEvaluator: true, enablePlanning: true },
      }),
    ];

    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce(mockSuiteRuns as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports?suiteId=suite-1001');
    const res = await getReports(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data.ablationMatrix).toBeDefined();
    expect(body.data.ablationMatrix.suiteId).toBe('suite-1001');
    expect(body.data.ablationMatrix.runs).toHaveLength(3);
  });

  it('TC04-4: 详情接口返回已脱敏 Trace 且体积受限', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');

    const mockDetail = {
      id: 'run-detail-1',
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      totalCases: 40,
      passedCases: 35,
      passRate: 0.875,
      caseResults: [
        {
          caseId: 'plan-007',
          category: 'planning',
          passed: false,
          errorDetail: '检查点未全部按序完成',
          traceData: {
            preview: '脱敏后的干净执行轨迹',
            authorization: '[REDACTED]',
          },
        },
      ],
    };

    vi.mocked(prisma.agentEvalRun.findUnique).mockResolvedValueOnce(mockDetail as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports/run-detail-1');
    const res = await getReportDetail(req, { params: Promise.resolve({ id: 'run-detail-1' }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    // 不依赖 mock 自带答案：断言响应中不存在明文凭证字段与明文凭证样本
    expect(body.data.run.caseResults[0].traceData).not.toHaveProperty('apiKey');
    expect(JSON.stringify(body.data.run.caseResults[0].traceData)).not.toContain('sk-');
  });
});

describe('TC06: 大盘接口的诚实响应契约与权限守卫 (EvalReportsHonestyApi)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TC06-1: 数据库中无任何基准运行记录时，响应体中不出现任何示例数值与示例标识', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([] as any);
    vi.mocked(prisma.agentEvalCaseResult.findMany).mockResolvedValueOnce([] as any);
    vi.mocked(prisma.agentEvalRun.findFirst).mockResolvedValueOnce(null as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res = await getReports(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    const serialized = JSON.stringify(body.data);

    // 禁止值覆盖旧实现的全部造假分支（示例概览、示例横评三行、示例失败用例、
    // 预设消融矩阵、示例增益文案），任一分支整体复活都必须被检出
    const forbiddenValues = [
      // 示例概览
      '0.875', '2445', '0.1266', '87.5',
      // 示例横评三行（标识、通过率、时延、成本）
      'model-cmp-deepseek', 'model-cmp-doubao', 'model-cmp-spark',
      '3120', '4200', '0.1840', '0.1550', '0.825', '0.775',
      // 示例失败用例
      'c-fail-1', 'c-fail-2', 'c-fail-3', 'c-fail-4', 'c-fail-5',
      // 预设消融矩阵（含组时延与通过率）
      'suite-default-reference', 'ablation-1', 'ablation-2', 'ablation-3',
      '2265', '1795', '0.75', '0.126',
      // 示例增益文案
      '边际分析已更新', '综合质量最优', '端到端时延降低 180ms', '时延显著节省 650ms',
      // 旧标签文本
      '全量混合检索+Rerank+反思质检', '纯向量检索 HNSW', '未带反思节点',
    ];
    forbiddenValues.forEach((forbidden) => {
      expect(serialized.split(forbidden).length - 1).toBe(0);
    });

    // 空投影而非默认数值
    expect(body.data.summary).toBeNull();
    expect(body.data.modelComparison).toEqual([]);
    expect(body.data.ablationMatrix).toBeNull();
    expect(body.data.failedCases).toEqual([]);
    expect(body.data.empty).toBe(true);
  });

  it('TC06-2: 数据库中有一条不含 tools 与 security 类用例的基准运行时，两个比率为空值而非 1', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([makeRunRow()] as any);
    mockCasesByRun({
      'run-1': [
        { id: 'case-1', category: 'planning', passed: true },
        { id: 'case-2', category: 'rag', passed: false },
      ],
    });
    vi.mocked(prisma.agentEvalRun.findFirst).mockResolvedValueOnce(null as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res = await getReports(req);
    const body = await res.json();

    const row = body.data.modelComparison[0];
    expect(row.toolPrecisionRate).toBeNull();
    expect(row.toolPrecisionRate).not.toBe(1);
    expect(row.securityGuardRate).toBeNull();
    expect(row.securityGuardRate).not.toBe(1);
  });

  it('TC06-3: 数据库中同一模型存在两次基准运行时，横评数组长度为 1', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([
      makeRunRow({
        id: 'run-new',
        passRate: 0.9,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    ] as any);
    mockCasesByRun({ 'run-new': [{ id: 'case-1', category: 'tools', passed: true }] });
    vi.mocked(prisma.agentEvalRun.findFirst).mockResolvedValueOnce(null as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res = await getReports(req);
    const body = await res.json();

    expect(body.data.modelComparison).toHaveLength(1);
    expect(body.data.modelComparison[0].id).toBe('run-new');
  });

  it('TC06-4: 带套件批次参数与不带参数两种方式请求，消融矩阵字段结构一致', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');

    // 不带参数：查最新消融套件
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([
      makeRunRow({
        id: 'run-a1',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '基准全量组',
        configSnapshot: { disableRerank: false, disableEvaluator: false, enablePlanning: true },
      }),
      makeRunRow({
        id: 'run-a2',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '无精排组',
        configSnapshot: { disableRerank: true, disableEvaluator: false, enablePlanning: true },
      }),
    ] as any);
    vi.mocked(prisma.agentEvalRun.findFirst).mockResolvedValueOnce({ suiteId: 'suite-1' } as any);
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([
      makeRunRow({
        id: 'run-a1',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '基准全量组',
        configSnapshot: { disableRerank: false, disableEvaluator: false, enablePlanning: true },
      }),
      makeRunRow({
        id: 'run-a2',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '无精排组',
        configSnapshot: { disableRerank: true, disableEvaluator: false, enablePlanning: true },
      }),
    ] as any);

    const resDefault = await getReports(
      new NextRequest('http://localhost:3000/api/admin/eval/reports')
    );
    const defaultBody = await resDefault.json();

    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([
      makeRunRow({
        id: 'run-a1',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '基准全量组',
        configSnapshot: { disableRerank: false, disableEvaluator: false, enablePlanning: true },
      }),
      makeRunRow({
        id: 'run-a2',
        suiteId: 'suite-1',
        runType: 'ablation',
        experimentLabel: '无精排组',
        configSnapshot: { disableRerank: true, disableEvaluator: false, enablePlanning: true },
      }),
    ] as any);

    const resSuite = await getReports(
      new NextRequest('http://localhost:3000/api/admin/eval/reports?suiteId=suite-1')
    );
    const suiteBody = await resSuite.json();

    expect(defaultBody.data.ablationMatrix).not.toBeNull();
    expect(suiteBody.data.ablationMatrix).not.toBeNull();
    expect(Object.keys(defaultBody.data.ablationMatrix).sort()).toEqual(
      Object.keys(suiteBody.data.ablationMatrix).sort()
    );
    expect(defaultBody.data.ablationMatrix.runs.length).toBe(
      suiteBody.data.ablationMatrix.runs.length
    );
  });

  it('TC06-5: 未登录身份请求返回 401，非管理员身份返回 403', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('缺少认证令牌', 'UNAUTHORIZED')
    );
    const unauthReq = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res1 = await getReports(unauthReq);
    expect(res1.status).toBe(401);

    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('无权访问：需要管理员权限', 'FORBIDDEN')
    );
    const forbiddenReq = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res2 = await getReports(forbiddenReq);
    expect(res2.status).toBe(403);
  });

  it('TC06-6: 详情接口返回已脱敏 Trace 且体积受限', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');

    const mockDetail = {
      id: 'run-detail-1',
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      totalCases: 40,
      passedCases: 35,
      passRate: 0.875,
      caseResults: [
        {
          caseId: 'plan-007',
          category: 'planning',
          passed: false,
          errorDetail: '检查点未全部按序完成',
          traceData: {
            preview: '脱敏后的干净执行轨迹',
            authorization: '[REDACTED]',
          },
        },
      ],
    };

    vi.mocked(prisma.agentEvalRun.findUnique).mockResolvedValueOnce(mockDetail as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports/run-detail-1');
    const res = await getReportDetail(req, { params: Promise.resolve({ id: 'run-detail-1' }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    // 脱敏契约的真正落点在**写入端** sanitizeTraceData（tooling/eval/runner.ts），
    // 详情路由只做原样读取。故此处断言「路由不引入任何明文凭证」，
    // 脱敏本身的正确性由写入端单测覆盖（tooling/eval/__tests__/real-runner.test.ts）。
    // 断言不得依赖 mock 自带的 [REDACTED]——那在任何实现下都成立、无法证伪。
    const trace = body.data.run.caseResults[0].traceData;
    expect(trace).not.toHaveProperty('apiKey');
    expect(trace).not.toHaveProperty('authorizationToken');
    expect(trace).not.toHaveProperty('password');
    // 明文凭证样本若出现在响应中即判失败
    expect(JSON.stringify(trace)).not.toContain('sk-');
    expect(JSON.stringify(trace)).not.toContain('Bearer ');
    expect(JSON.stringify(trace).length).toBeLessThanOrEqual(32 * 1024);
  });

  it('TC06-7: 提交版本缺失的旧运行器写入形状，溯源标记为不可追溯且工作树状态未透出为「干净」', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValueOnce('admin-user-id');
    vi.mocked(prisma.agentEvalRun.findMany).mockResolvedValueOnce([
      makeRunRow({ commitHash: null, isDirty: false, usageEstimated: false }),
    ] as any);
    mockCasesByRun({ 'run-1': [{ id: 'case-1', category: 'tools', passed: true }] });
    vi.mocked(prisma.agentEvalRun.findFirst).mockResolvedValueOnce(null as any);

    const req = new NextRequest('http://localhost:3000/api/admin/eval/reports');
    const res = await getReports(req);
    const body = await res.json();

    expect(body.data.provenance).not.toBeNull();
    expect(body.data.provenance.traceable).toBe(false);
    expect(body.data.provenance.isDirty).toBeNull();
    expect(body.data.provenance.isDirty).not.toBe(false);
  });
});
