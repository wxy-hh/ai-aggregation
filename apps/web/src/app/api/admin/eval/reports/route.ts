import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { createSuccessResponse, handleAuthError, ApiError } from '@/lib/api/responses';
import {
  projectSummary,
  projectModelComparison,
  projectFailedCases,
  projectAblationMatrix,
  projectRunProvenance,
  type EvalRunRecord,
  type EvalRunWithCases,
} from '@/lib/eval/eval-dashboard-projection';

/**
 * 管理员评测大盘只读接口。
 *
 * 诚实化约束（规格：docs/agents/features/2026-12-01-eval-dashboard-honesty/spec.md）：
 * - 查不到任何基准运行时返回**空投影**，绝不回填示例数值；
 * - 横评一行 = 一个模型，各取该模型最新一次基准运行（不在查询层先截断再分组，避免高频模型挤出其他模型）；
 * - 局部缺类（某次运行没有 tools / security 类用例）对应比率为不可计算（null），不回退 100%；
 * - 全部视图事实由纯只读投影模块产出，本路由只负责取数与编排。
 */

/** 查询字段白名单：显式列出，避免把数据库模型类型泄漏进视图投影 */
const RUN_FIELDS = {
  id: true,
  suiteId: true,
  runType: true,
  experimentLabel: true,
  datasetVersion: true,
  modelProvider: true,
  modelId: true,
  commitHash: true,
  isDirty: true,
  usageEstimated: true,
  totalCases: true,
  passedCases: true,
  passRate: true,
  avgLatencyMs: true,
  estimatedCostRmb: true,
  judgeModel: true,
  createdAt: true,
  configSnapshot: true,
} as const;

const CASE_FIELDS = {
  id: true,
  caseId: true,
  category: true,
  passed: true,
  score: true,
  latencyMs: true,
  tokensUsed: true,
  errorDetail: true,
  traceData: true,
} as const;

/** 把数据库记录转为投影模块的纯数据形状 */
function toRunRecord(row: {
  id: string;
  suiteId: string | null;
  runType: string;
  experimentLabel: string | null;
  datasetVersion: string;
  modelProvider: string;
  modelId: string;
  commitHash: string | null;
  isDirty: boolean;
  usageEstimated: boolean;
  totalCases: number;
  passedCases: number;
  passRate: number;
  avgLatencyMs: number;
  estimatedCostRmb: number;
  judgeModel: string | null;
  createdAt: Date;
  configSnapshot: unknown;
}): EvalRunRecord {
  return {
    id: row.id,
    suiteId: row.suiteId,
    runType: row.runType,
    experimentLabel: row.experimentLabel,
    datasetVersion: row.datasetVersion,
    modelProvider: row.modelProvider,
    modelId: row.modelId,
    commitHash: row.commitHash,
    isDirty: row.isDirty,
    usageEstimated: row.usageEstimated,
    totalCases: row.totalCases,
    passedCases: row.passedCases,
    passRate: row.passRate,
    avgLatencyMs: row.avgLatencyMs,
    estimatedCostRmb: row.estimatedCostRmb,
    judgeModel: row.judgeModel,
    createdAt: row.createdAt.toISOString(),
    configSnapshot: (row.configSnapshot ?? null) as EvalRunRecord['configSnapshot'],
  };
}

/** 把用例结果行转为投影模块的纯数据形状 */
function toCaseRecord(row: {
  id: string;
  caseId: string;
  category: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  tokensUsed: number;
  errorDetail: string | null;
  traceData: unknown;
}) {
  return {
    id: row.id,
    caseId: row.caseId,
    category: row.category,
    passed: row.passed,
    score: row.score,
    latencyMs: row.latencyMs,
    tokensUsed: row.tokensUsed,
    errorDetail: row.errorDetail,
    traceData: row.traceData,
  };
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin(req);

    const { searchParams } = new URL(req.url);
    const suiteId = searchParams.get('suiteId');

    // 1. 若携带 suiteId，返回特定消融实验套件的所有实验对照
    if (suiteId) {
      // 消融投影不消费用例结果，故此处不连带加载用例与轨迹
      const runs = await prisma.agentEvalRun.findMany({
        where: { suiteId },
        orderBy: { createdAt: 'asc' },
        select: RUN_FIELDS,
      });

      const entries: EvalRunWithCases[] = runs.map((row) => ({
        run: toRunRecord(row),
        cases: [],
      }));

      return createSuccessResponse({
        ablationMatrix: projectAblationMatrix(entries),
      });
    }

    // 2. 默认查询正式基准记录（排除 smoke 调试数据）
    //
    // 取数分两步，避免把全部历史运行的用例轨迹一并读入内存：
    // 2.1 先按 (modelProvider, modelId) 各取最新一次运行（只取运行字段，不连带用例）；
    // 2.2 再只对「概览最新那次」与「各模型最新那次」补取用例结果。
    const latestRuns = await prisma.agentEvalRun.findMany({
      where: { isBenchmark: true },
      orderBy: { createdAt: 'desc' },
      select: RUN_FIELDS,
      distinct: ['modelProvider', 'modelId'],
    });

    const latestRunRecords = latestRuns.map(toRunRecord);
    const summary = projectSummary(latestRunRecords);

    // 概览对应的那次运行（最新一次），失败下钻取自它的用例结果
    const summaryRunId = summary?.runId ?? null;

    // 一次性取回这批运行各自的用例结果（用于分类别通过率与失败下钻），避免逐条查询
    const neededRunIds = latestRunRecords.map((run) => run.id);
    const caseRows = neededRunIds.length
      ? await prisma.agentEvalCaseResult.findMany({
          where: { evalRunId: { in: neededRunIds } },
          select: { ...CASE_FIELDS, evalRunId: true },
        })
      : [];
    const casesByRunId = new Map<string, ReturnType<typeof toCaseRecord>[]>();
    for (const row of caseRows) {
      const list = casesByRunId.get(row.evalRunId) ?? [];
      list.push(toCaseRecord(row));
      casesByRunId.set(row.evalRunId, list);
    }

    const entries: EvalRunWithCases[] = latestRunRecords.map((run) => ({
      run,
      cases: casesByRunId.get(run.id) ?? [],
    }));

    const modelComparison = projectModelComparison(entries);
    const latestEntry = summaryRunId
      ? entries.find((entry) => entry.run.id === summaryRunId) ?? null
      : null;
    const failedCases = projectFailedCases(latestEntry);

    // 查询最新消融实验数据；不存在时返回空投影，不构造预设矩阵
    const latestAblationRun = await prisma.agentEvalRun.findFirst({
      where: { runType: 'ablation', suiteId: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { suiteId: true },
    });

    let ablationMatrix = null;
    if (latestAblationRun?.suiteId) {
      // 消融投影不消费用例结果，故此处不连带加载用例与轨迹
      const ablationRuns = await prisma.agentEvalRun.findMany({
        where: { suiteId: latestAblationRun.suiteId },
        orderBy: { createdAt: 'asc' },
        select: RUN_FIELDS,
      });
      const ablationEntries: EvalRunWithCases[] = ablationRuns.map((row) => ({
        run: toRunRecord(row),
        cases: [],
      }));
      ablationMatrix = projectAblationMatrix(ablationEntries);
    }

    return createSuccessResponse({
      summary,
      modelComparison,
      ablationMatrix,
      failedCases,
      /** 溯源信息单独透出，便于页面概览直接显示可采信性标识 */
      provenance: latestEntry ? projectRunProvenance(latestEntry.run) : null,
      /** 无任何基准记录时为 true，页面据此呈现空态而非占位内容 */
      empty: !summary,
    });
  } catch (error) {
    console.error('[eval-reports error]:', error);
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    return ApiError.internalError('获取评测大盘数据异常');
  }
}
