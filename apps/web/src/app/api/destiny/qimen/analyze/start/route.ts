import { NextResponse } from 'next/server';
import { logger } from '@repo/logger';
import { buildLocalQimenReport, qimenAnalyzeRequestSchema } from '@repo/shared';
import { withAuth } from '@/lib/api/with-auth';

export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * 奇门首屏同步零 AI 接口（ADR-0094 第 1 条）：
 * 本地排盘 + 断语库确定性合成，一次返回完整 JSON；0 模型调用、0 配额扣减、不依赖 Worker 与 Redis 轮询。
 */
export async function POST(request: Request) {
  return withAuth(request, async (user) => {
    try {
      const body = await request.json().catch(() => null);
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

      const report = buildLocalQimenReport({
        datetime: parsed.data.context.datetime,
        longitude: parsed.data.context.longitude,
        timezone: parsed.data.context.timezone,
        isStandardTime: parsed.data.context.isStandardTime,
        juMethod: parsed.data.context.juMethod,
        category: parsed.data.question.category,
        outputLength: parsed.data.question.outputLength,
      });

      logger.info('奇门首屏本地同步生成完成（零 AI）', {
        userId: user.id,
        juMethod: report.baseResult.juMethod,
        questionCategory: parsed.data.question.category,
        dun: report.baseResult.chartMeta.dun,
        ju: report.baseResult.chartMeta.ju,
        stance: report.stance.label,
      });

      return NextResponse.json({
        success: true,
        baseResult: report.baseResult,
        sections: {
          strategyOverview: report.strategyOverview,
          timingWindows: report.timingWindows,
          chartSummary: report.chartSummary,
        },
      });
    } catch (error) {
      logger.error('奇门首屏本地排盘失败', error as Error);
      return NextResponse.json(
        {
          success: false,
          error: error instanceof Error ? error.message : '排盘服务暂时不可用，请稍后重试',
        },
        { status: 400 }
      );
    }
  });
}
