/**
 * route.ts —— POST /api/destiny/astrology/report（星座寰宇首屏单次 JSON，零 AI）
 *
 * 依据 ADR-0095（D6）：
 * - 需登录（withAuth，未登录 401），但首屏不调用模型、不预留或扣减配额；
 * - 同一个 `at` 驱动星历事实计算（computeChartFactsAt）与本地断语合成（buildLocalAstrologyReport），
 *   保证 facts 内行运窗口与报告行运窗口完全一致；
 * - 一次返回 { schemaVersion: 2, chartFacts, analysis, report }，Content-Type 为 application/json。
 */

import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/api/with-auth';
import {
  computeChartFactsAt,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import {
  AstrologyReportRequestError,
  AstrologyReportRequestSchema,
  buildProfileFromRequestBody,
} from '../_lib/astrology-report-request';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(req: Request): Promise<Response> {
  return withAuth(req, async (_user, request) => {
    const raw = await request.json().catch(() => null);
    const parsed = AstrologyReportRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: '请求参数错误', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    let profile;
    try {
      profile = buildProfileFromRequestBody(parsed.data);
    } catch (error) {
      if (error instanceof AstrologyReportRequestError) {
        return NextResponse.json({ success: false, error: error.message }, { status: 400 });
      }
      throw error;
    }

    const at = new Date();
    const chartFacts = computeChartFactsAt(profile, at);
    const analysis = analyzeChartFacts(chartFacts);
    const report = buildLocalAstrologyReport(chartFacts, analysis, { topic: parsed.data.topic, at });

    return NextResponse.json({ schemaVersion: 2, chartFacts, analysis, report });
  });
}
