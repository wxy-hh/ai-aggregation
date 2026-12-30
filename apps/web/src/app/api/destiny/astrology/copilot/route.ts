/**
 * route.ts —— POST /api/destiny/astrology/copilot（星语问答，SSE；ADR-0095 D9）
 *
 * 服务端重算口径（不信任客户端传来的盘面或报告）：
 * - 请求体只收原始生辰字段（与首屏 report 请求同基座 strict schema）+ question + history；
 * - 严格前置顺序：
 *   ① AstrologyQaRequestSchema.safeParse（失败 400，不进敏感检测/模型/配额）
 *   → ② 敏感话题（医疗/财务/法律）确定性拦截：只推一帧 { type:'answer', answer: blocked }，
 *        0 resolveModelConfig、0 QuotaSession.reserve、0 streamModel；
 *   → ③ 服务端重算：buildProfileFromRequestBody + computeChartFactsAt + analyzeChartFacts +
 *        buildLocalAstrologyReport + selectActiveTransits + startOfNaturalWeekLocal，
 *        计算异常返回 400/500 中文 JSON，不进模型不扣配额；
 *   → ④ resolveModelConfig（缺失 500）→ ⑤ QuotaSession.reserve（不足 402）。
 *
 * 事件顺序（协议见 lib/astrology/qa-events.ts）：
 *   正常回答：text-delta…（正文增量）→ answer（完整回答 + 白名单收敛后的引用）
 *   敏感拦截：answer（kind='blocked'，安全话术与自我观察方向）
 *   失败：error（中文说明，此后流关闭）
 */

import {
  ModelConfigError,
  ModelUpstreamError,
  resolveModelConfig,
  streamModel,
  type ModelConfig,
} from '@repo/shared';
import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/api/with-auth';
import { AuthError } from '@/lib/auth/errors';
import { encodeSseEvent, SSE_HEADERS } from '@/lib/utils/sse';
import {
  computeChartFactsAt,
  startOfNaturalWeekLocal,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import { ASTROLOGY_MODULE_TITLE, type ModuleId } from '@repo/destiny-engine/astrology';
import type { AstrologyChartFacts } from '@repo/destiny-engine/astrology';
import type { AstrologyChartAnalysis } from '@repo/destiny-engine/astrology';
import type { ModuleReading } from '@repo/destiny-engine/astrology';
import { buildQaCitations } from '@/lib/astrology/qa-events';
import { selectActiveTransits } from '@repo/destiny-engine/astrology';
import { QuotaSession } from '@/lib/billing/quota-session';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import {
  createQuotaStream,
  type QuotaStreamControl,
} from '../../_lib/quota-stream';
import { buildAstrologyPromptPayload } from '../_lib/astrology-prompt';
import {
  AstrologyQaAnswerError,
  createAnswerTextScanner,
  parseAnswerJson,
} from '../_lib/astrology-qa-answer';
import {
  ASTROLOGY_QA_JSON_SCHEMA,
  ASTROLOGY_QA_SCHEMA_NAME,
} from '../_lib/astrology-qa-json-schema';
import {
  buildAstrologyQaSystemPrompt,
  buildAstrologyQaUserPrompt,
} from '../_lib/astrology-qa-prompt';
import { AstrologyQaRequestSchema } from '../_lib/astrology-qa-request';
import {
  AstrologyReportRequestError,
  buildProfileFromRequestBody,
} from '../_lib/astrology-report-request';
import { buildBlockedAnswer, detectSensitiveTopic } from '../_lib/astrology-qa-safety';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** 问答超时上限（毫秒） */
const ASTROLOGY_QA_TIMEOUT_MS = 55_000;
/** 输出上限（tokens；余额不足时由预留返回的 outputLimit 收紧） */
const ASTROLOGY_QA_MAX_OUTPUT_TOKENS = 2048;
/** 问答温度偏低：保事实忠实 */
const ASTROLOGY_QA_TEMPERATURE = 0.3;

/** 本地安全话术模块偏好列表（拦截发生在服务端重算之前，无需跑星历即可给出真实模块定位） */
const BLOCKED_FALLBACK_MODULES: Array<{ id: ModuleId; title: string }> = (
  ['who', 'week', 'love'] as ModuleId[]
).map((id) => ({ id, title: ASTROLOGY_MODULE_TITLE[id] }));

export async function POST(req: Request) {
  return withAuth(req, async (user) => {
    let session: QuotaSession | null = null;

    try {
      // ① 请求体 strict 校验（携带 report/facts/modules/provider 等额外字段直接 400）
      const rawBody = await req.json().catch(() => null);
      const parsed = AstrologyQaRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: '请求参数错误',
            details: parsed.error.errors.map((item) => ({
              path: item.path.join('.'),
              message: item.message,
            })),
          },
          { status: 400 }
        );
      }

      const { question, history } = parsed.data;

      // ② 敏感话题确定性前置拦截：不过 LLM、不解析模型配置、不预留额度
      const sensitiveTopic = detectSensitiveTopic(question);
      if (sensitiveTopic) {
        const answer = buildBlockedAnswer(sensitiveTopic, BLOCKED_FALLBACK_MODULES);
        return new Response(createBlockedStream(answer), { headers: SSE_HEADERS });
      }

      // ③ 服务端重算星盘与本地报告（不信任客户端盘面）
      let profile;
      try {
        profile = buildProfileFromRequestBody(parsed.data);
      } catch (error) {
        if (error instanceof AstrologyReportRequestError) {
          return NextResponse.json({ error: error.message }, { status: 400 });
        }
        console.error('[astrology/copilot] 出生资料换算失败:', error);
        return NextResponse.json({ error: '出生资料换算失败，请核对后重试' }, { status: 500 });
      }

      let facts: AstrologyChartFacts;
      let analysis: AstrologyChartAnalysis;
      let reportModules: ModuleReading[];
      let weekWindow: { startMs: number; endMs: number };
      let selectedTransits;
      try {
        const at = new Date();
        facts = computeChartFactsAt(profile, at);
        analysis = analyzeChartFacts(facts);
        reportModules = buildLocalAstrologyReport(facts, analysis, { topic: parsed.data.topic, at }).modules;
        weekWindow = startOfNaturalWeekLocal(profile.timezone, at);
        selectedTransits = selectActiveTransits(facts, { limit: 8 });
      } catch (error) {
        console.error('[astrology/copilot] 服务端星盘重算失败:', error);
        return NextResponse.json({ error: '星盘重算失败，请稍后重试' }, { status: 500 });
      }

      const payload = buildAstrologyPromptPayload(facts, {
        timePrecision: profile.timePrecision,
        selectedTransits,
        analysis,
        transitsWindow: { startMs: weekWindow.startMs, endMs: weekWindow.endMs },
        timeZone: profile.timezone,
      });
      const allowedRefs = new Set(Object.keys(payload.factReferenceKeys));

      // ④ 模型配置解析
      let config: ModelConfig;
      try {
        config = resolveModelConfig();
      } catch (error) {
        if (error instanceof ModelConfigError) {
          return NextResponse.json({ error: error.message }, { status: 500 });
        }
        throw error;
      }

      // history 展开在 system 与最终 user 之间，保持多轮上下文顺序
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: buildAstrologyQaSystemPrompt() },
        ...history.slice(-20).map((m) => ({ role: m.role, content: m.content })),
        {
          role: 'user',
          content: buildAstrologyQaUserPrompt({
            question,
            payload,
            modules: reportModules.map((module) => ({
              id: module.id,
              title: module.title,
              summary: module.summary,
              action: module.action,
            })),
            allowedRefs: [...allowedRefs],
          }),
        },
      ];

      const requestId = getBillingRequestId(req, rawBody as Record<string, unknown>);

      // ⑤ 额度预留（管理员免扣逻辑由 QuotaSession 决策表承担）
      session = await QuotaSession.reserve(
        {
          userId: user.id,
          requestId,
          feature: 'destiny',
          provider: config.provider,
          model: config.model,
          messages,
          maxOutputTokens: ASTROLOGY_QA_MAX_OUTPUT_TOKENS,
          metadata: { reportType: 'astrology', stream: true },
        },
        user.role
      );

      const { control, wrap } = createQuotaStream({
        context: {
          requestId,
          action: 'destiny-copilot',
          endpoint: '/api/destiny/astrology/copilot',
          userId: user.id,
          feature: 'destiny',
          provider: config.provider,
          model: config.model,
          metadata: {
            reportType: 'astrology',
            stream: true,
            questionLength: question.length,
          },
        },
        logLabel: 'astrology/copilot',
      });
      control.bindSession(session);

      const rawStream = createQaStream({
        config,
        messages,
        facts,
        analysis,
        modules: reportModules.map((m) => ({ id: m.id, title: m.title })),
        allowedRefs,
        outputLimit: session.outputLimit,
        control,
      });

      return new Response(wrap(rawStream), { headers: SSE_HEADERS });
    } catch (error) {
      if (session) {
        await session.release({ reason: '星语问答请求失败', meterType: 'tokens' });
      }
      if (error instanceof AuthError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.code === 'FORBIDDEN' ? 403 : 401 }
        );
      }
      if (error instanceof Error && error.name === 'AbortError') {
        return NextResponse.json({ error: '问答超时，请稍后重试' }, { status: 504 });
      }
      if (error instanceof BillingError) return billingErrorResponse(error);
      console.error('[astrology/copilot] 问答请求失败:', error);
      return NextResponse.json({ error: '问答失败，请稍后重试' }, { status: 500 });
    }
  });
}

/** 敏感拦截流：只推一个正常回答帧（前端无协议分支），随流关闭 */
function createBlockedStream(answer: ReturnType<typeof buildBlockedAnswer>) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encodeSseEvent({ type: 'answer', answer } as unknown as Record<string, unknown>)
      );
      controller.close();
    },
  });
}

/**
 * 问答流：正文增量边流边推，终帧给出完整回答与白名单收敛后的引用。
 * 外部管道 createQuotaStream 统一托管终态结算与异常释放。
 */
function createQaStream({
  config,
  messages,
  facts,
  analysis,
  modules,
  allowedRefs,
  outputLimit,
  control,
}: {
  config: ModelConfig;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  facts: AstrologyChartFacts;
  analysis: AstrologyChartAnalysis;
  modules: Array<{ id: ModuleId; title: string }>;
  allowedRefs: Set<string>;
  outputLimit: number;
  control: QuotaStreamControl;
}) {
  return new ReadableStream<Uint8Array>({
    async start(streamController) {
      const scanner = createAnswerTextScanner();
      let rawUsage: unknown = null;

      try {
        const stream = streamModel({
          config,
          messages,
          temperature: ASTROLOGY_QA_TEMPERATURE,
          maxTokens: outputLimit,
          timeoutMs: ASTROLOGY_QA_TIMEOUT_MS,
          // 问答取「引用事实后作答」，不需要深推理，推理摘要会挤掉正文预算
          reasoningEffort: 'none',
          json: {
            schema: { name: ASTROLOGY_QA_SCHEMA_NAME, schema: ASTROLOGY_QA_JSON_SCHEMA },
          },
        });

        for await (const event of stream) {
          if (event.type === 'text-delta') {
            control.appendOutputText(event.text);
            const delta = scanner.push(event.text);
            if (delta) {
              streamController.enqueue(encodeSseEvent({ type: 'text-delta', text: delta }));
            }
          } else if (event.type === 'done') {
            rawUsage = event.rawUsage;
          } else if (event.type === 'error') {
            throw new ModelUpstreamError(event.error, 502);
          }
        }

        // 终局解析：正文与引用键必须齐备，否则诚实报错（不做任何文案兜底）
        const parsed = parseAnswerJson(scanner.raw());
        const citations = buildQaCitations(parsed.citations, {
          facts,
          allowedRefs,
          modules,
          patterns: analysis.patterns,
        });
        streamController.enqueue(
          encodeSseEvent({
            type: 'answer',
            answer: { kind: 'answer', text: parsed.text, citations },
          } as unknown as Record<string, unknown>)
        );
        await control.finish({ outcome: 'success', usage: rawUsage });
      } catch (error) {
        const message =
          error instanceof ModelUpstreamError || error instanceof AstrologyQaAnswerError
            ? error.message
            : error instanceof Error && error.name === 'AbortError'
              ? '问答超时，请稍后重试'
              : '问答失败，请稍后重试';
        streamController.enqueue(
          encodeSseEvent({
            type: 'error',
            error: message,
          } as unknown as Record<string, unknown>)
        );
        await control.finish({ outcome: 'failed', reason: message });
      } finally {
        streamController.close();
      }
    },
  });
}
