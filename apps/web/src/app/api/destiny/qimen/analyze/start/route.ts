import { NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@repo/logger';
import {
  qimenAnalyzeRequestSchema,
  computeQimenChart,
  type QimenSectionKey,
} from '@repo/shared';
import { QimenAnalysisStore, WorkerHeartbeatStore, getRedisClient } from '@repo/redis';
import { qimenBaseQueue, qimenSectionQueue } from '@repo/queue';
import { withAuth } from '@/lib/api/with-auth';
import { getBillingRequestId } from '@/lib/billing/request-id';

export const runtime = 'nodejs';
export const maxDuration = 30;

const SECTION_KEYS: QimenSectionKey[] = ['strategyOverview', 'timingWindows', 'chartSummary'];

export async function POST(request: Request) {
  return withAuth(request, async (user) => {
    const store = new QimenAnalysisStore(getRedisClient());
    const heartbeatStore = new WorkerHeartbeatStore(getRedisClient());

    try {
      const userId = user.id;
      if (process.env.NODE_ENV === 'production') {
        const workerHealthy = await heartbeatStore.isHealthy('apps-worker');

        if (!workerHealthy) {
          logger.error('奇门分析任务创建失败', new Error('异步 Worker 未就绪'), {
            reason: 'worker_heartbeat_missing',
          });
          return NextResponse.json(
            {
              success: false,
              error: '异步 Worker 未就绪，请先部署或启动 apps/worker 服务后再试。',
            },
            { status: 503 }
          );
        }
      }

      const body = await request.json();
      const parsed = qimenAnalyzeRequestSchema.safeParse(body);

      if (!parsed.success) {
        return NextResponse.json(
          {
            success: false,
            error: '请求参数错误',
            details: parsed.error.errors.map((item) => ({
              path: item.path.join('.'),
              message: item.message,
            })),
          },
          { status: 400 }
        );
      }

      const providerParsed = z
        .enum(['doubao', 'deepseek'])
        .safeParse((body as { provider?: unknown } | null)?.provider);
      const provider: 'doubao' | 'deepseek' = providerParsed.success
        ? providerParsed.data
        : 'doubao';

      const analysisId = crypto.randomUUID();
      const billingRequestId =
        user.role === 'admin'
          ? undefined
          : getBillingRequestId(request, body as Record<string, unknown>);
      // ADR-0049 Fail-Closed：非管理员的计费幂等键缺失即拒绝入队，杜绝静默落入免计费路径
      if (user.role !== 'admin' && (!billingRequestId || typeof billingRequestId !== 'string')) {
        throw new Error('非管理员奇门分析请求缺少计费幂等键，拒绝入队');
      }
      await store.initializeAnalysis(analysisId, userId);

      // 本地排盘：由算法精确计算盘局，不再依赖 LLM 生成
      const chart = computeQimenChart({
        datetime: parsed.data.context.datetime,
        longitude: parsed.data.context.longitude,
      });
      await store.saveBaseResult(analysisId, chart);

      logger.info('奇门分析任务初始化完成（本地排盘）', {
        analysisId,
        chartMethod: parsed.data.context.chartMethod,
        questionCategory: parsed.data.question.category,
        dun: chart.chartMeta.dun,
        ju: chart.chartMeta.ju,
      });

      // 基础盘面 job：仅用于状态跟踪，不再调用 LLM 排盘
      await qimenBaseQueue.add(
        analysisId,
        {
          analysisId,
          userId,
          input: parsed.data,
          precomputedChart: true,
          provider,
        },
        {
          jobId: `${analysisId}-baseResult`,
        }
      );

      // 分块分析 job：Worker 从 Redis 读取盘局数据，传给 LLM 做分析解读
      await qimenSectionQueue.addBulk(
        SECTION_KEYS.map((sectionKey) => ({
          name: sectionKey,
          data: {
            analysisId,
            userId,
            billingRequestId: billingRequestId ? `${billingRequestId}:${sectionKey}` : undefined,
            sectionKey,
            input: parsed.data,
            provider,
          },
          jobId: `${analysisId}-${sectionKey}`,
        }))
      );
      logger.info('奇门分块任务入队完成', {
        analysisId,
        queueName: 'qimen-section',
        sectionKeys: SECTION_KEYS,
      });

      return NextResponse.json({
        success: true,
        analysisId,
      });
    } catch (error) {
      logger.error('奇门分析任务创建失败', error as Error);
      return NextResponse.json(
        {
          success: false,
          error: error instanceof Error ? error.message : '服务暂时不可用，请稍后重试',
        },
        { status: 500 }
      );
    }
  });
}
