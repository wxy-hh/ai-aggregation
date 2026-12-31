import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isChinaTimeZone,
  ModelConfigError,
  ModelUpstreamError,
  resolveModelConfig,
  streamModel,
  type CompatibilityPillarSummary,
  type ModelMessage,
  type RelationType,
} from '@repo/shared';
import { computeGanZhiRelations, mergeRelations } from '@repo/shared/bazi-analysis';
import { encodeChatSseEvent, SSE_HEADERS } from '@/lib/utils/sse';
import { QuotaSession } from '@/lib/billing/quota-session';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { createQuotaStream, type QuotaStreamControl } from '../quota-stream';
import { composeCompatibilityReport } from '@repo/destiny-engine/compatibility';
import type { CompatibilityPersonInput } from '@repo/destiny-engine/compatibility';

const COMPAT_COPILOT_TIMEOUT_MS = 100000;

const PersonSchema = z
  .object({
    name: z.string().trim().max(40).optional(),
    gender: z.enum(['male', 'female']).nullable().optional(),
    calendarType: z.enum(['lunar', 'solar']).optional().default('solar'),
    birthDate: z.object({
      year: z.number().int().min(1900).max(2100),
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
      isLeapMonth: z.boolean().optional(),
    }),
    birthTime: z
      .object({
        hour: z
          .string()
          .regex(/^\d{2}$/, '出生小时须为两位数字')
          .refine((v) => Number(v) >= 0 && Number(v) <= 23, '出生小时须在 0 到 23 之间'),
        minute: z
          .string()
          .regex(/^\d{2}$/, '出生分钟须为两位数字')
          .refine((v) => Number(v) >= 0 && Number(v) <= 59, '出生分钟须在 0 到 59 之间'),
        isStandardTime: z.boolean().optional(),
      })
      .nullable(),
    location: z
      .object({
        name: z.string().trim().max(80).optional(),
        lat: z.number().finite('请提供有效的出生地纬度'),
        lon: z.number().finite('请提供有效的出生地经度'),
        timezone: z
          .string()
          .refine((v) => isChinaTimeZone(v), '仅支持中国大陆时区')
          .optional(),
      })
      .nullable(),
  })
  .superRefine((val, ctx) => {
    if (!val.birthTime) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['birthTime'], message: '出生时间必填' });
    }
    if (!val.location || val.location.lat === undefined || val.location.lon === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['location'], message: '出生地经纬度必填' });
    }
    if (val.calendarType === 'solar') {
      const { year, month, day } = val.birthDate;
      const dt = new Date(Date.UTC(year, month - 1, day));
      if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['birthDate'], message: '出生日期不是真实有效的公历日期' });
      }
    }
  });

const CompatCopilotBodySchema = z.object({
  discipline: z.literal('bazi-compatibility'),
  self: PersonSchema,
  partner: PersonSchema,
  relationType: z.enum(['romance', 'marriage', 'friendship', 'partnership']).optional().default('romance'),
  focusTags: z
    .array(z.string().trim().min(1).max(40, '单个关心标签不能超过 40 字'))
    .max(8, '关心标签最多 8 个')
    .optional()
    .default([]),
  question: z.string().trim().min(1, '问题不能为空').max(1000, '问题不能超过 1000 字'),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1, '历史内容不能为空').max(4000, '单条历史不能超过 4000 字'),
      })
    )
    .max(20, '对话历史不能超过 20 条')
    .optional()
    .default([]),
});

const RELATION_LABEL: Record<RelationType, string> = {
  romance: '恋爱',
  marriage: '婚姻',
  friendship: '朋友',
  partnership: '合作',
};

const EMPTY_OUTPUT_MESSAGE = '模型服务暂时不可用，请稍后重试';

/** 将校验通过的输入规整为本地合成器所需的完整双方生辰结构 */
function toPersonInput(
  p: z.infer<typeof PersonSchema>,
  role: 'self' | 'partner'
): CompatibilityPersonInput {
  return {
    name: p.name?.trim() || (role === 'self' ? '我' : 'TA'),
    gender: p.gender ?? null,
    calendarType: p.calendarType,
    birthDate: p.birthDate,
    birthTime: {
      hour: p.birthTime!.hour,
      minute: p.birthTime!.minute,
      isStandardTime: p.birthTime!.isStandardTime,
    },
    location: {
      name: p.location!.name || '已定位城市',
      lat: p.location!.lat,
      lon: p.location!.lon,
      timezone: p.location!.timezone,
    },
  };
}

/** 按四柱干支本地计算各自原局刑冲合害（与个人八字追问同一判定口径，不含大运流年） */
function natalRelationsText(pillars: CompatibilityPillarSummary[]): string {
  const pick = (label: string) => {
    const p = pillars.find((item) => item.label === label);
    return p ? { stem: p.stem, branch: p.branch } : null;
  };
  const year = pick('年柱');
  const month = pick('月柱');
  const day = pick('日柱');
  const hour = pick('时柱');
  if (!year || !month || !day || !hour) return '原局四柱之间无明显刑冲合害';
  const natal = computeGanZhiRelations({ natal: { year, month, day, hour } }).filter(
    (r) => r.scope === '原局'
  );
  return natal.length
    ? mergeRelations(natal)
        .map((r) => `${r.text}（${r.positionGroups.join('、')}）`)
        .join('、')
    : '原局四柱之间无明显刑冲合害';
}

/** 组装合盘追问消息：系统约束 → 双方重算事实与当前视角断语 → 固定承接 → 历史按序 → 最新问题 */
function buildCompatCopilotMessages(args: {
  report: ReturnType<typeof composeCompatibilityReport>;
  relationType: RelationType;
  focusTags: string[];
  question: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): ModelMessage[] {
  const { report, relationType, focusTags, question, history } = args;
  const view = report.views[relationType];
  const facts = report.chartFacts;

  const personText = (label: string, info: typeof facts.self) => {
    const pillars = info.pillars.map((p) => `${p.label}${p.name}（${p.element}）`).join('、');
    const a = info.analysis;
    const analysisText = a
      ? `身强弱：${a.strength}；八字格局：${a.structure}；用神参考（子平扶抑调候口径，仅供参考）：${a.useful}（取法：${a.method}）`
      : '本地判定摘要缺失';
    return [
      `${label}（${info.name}）：日主 ${info.dayMaster}（${info.dayMasterElement}）`,
      `四柱：${pillars}`,
      `原局刑冲合害：${natalRelationsText(info.pillars)}`,
      analysisText,
      `五行分布：${info.elements.map((e) => `${e.label}${e.value}`).join('、')}`,
    ].join('\n');
  };

  const systemPrompt = [
    '你是命理顾问，精通子平八字与合盘相处分析。请严格基于提供的双方命盘事实与本地确定性判定结果回答追问，不得脱离命盘编造干支或十神。',
    '盘面中的身强弱、八字格局、原局刑冲合害与用神已经由本地算法确定，你不得重新计算或改写它们。',
    '双方用神只作参考（子平扶抑调候口径，仅供参考）。不做两人喜忌互补的判断，不使用喜神、忌神、仇神等说法，也不说一方旺另一方或克另一方。',
    '不下顺逆结论：不主动判断或断言大运、流年、关系走势的顺逆吉凶（不说走好运/坏运/吉年/凶年/大吉/大凶）。',
    '不做婚姻成败或关系结局判断：不说会不会结婚、会不会离婚、必然分开、绝配、正缘、劫缘、天生一对。',
    '语气温和、具体、可操作，优先引用双方真实的四柱、日主与身强弱事实；不提供医疗、法律、投资或用工建议。',
    `当前解读视角为「${RELATION_LABEL[relationType]}」，请围绕${RELATION_LABEL[relationType]}关系的相处语境回答，不要生硬套用其他关系视角的话术。`,
  ].join('\n');

  const factContext = [
    '【双方命盘事实（服务端重算）】',
    personText('我方', facts.self),
    personText('对方', facts.partner),
    `当前关系视角：${RELATION_LABEL[relationType]}`,
    `当前视角本地断语参考：一句话总结「${view.oneLiner}」；`,
    `我方需求参考：${view.needs.self.map((n) => `${n.text}（${n.why}）`).join('；')}`,
    `对方需求参考：${view.needs.partner.map((n) => `${n.text}（${n.why}）`).join('；')}`,
    `吸引点参考：${view.attractions.map((x) => `${x.title}——${x.detail}`).join('；')}`,
    `摩擦与应对参考：${view.frictions.map((x) => `触发「${x.trigger}」，惯性「${x.reaction}」，可做动作「${x.action}」`).join('；')}`,
    `相处节奏参考：${view.rhythm.map((r) => `${r.when}（${r.tone}）：${r.advice}`).join('；')}`,
    `本周行动参考：${view.weeklyActions.map((w) => w.text).join('；')}`,
  ].join('\n');

  const messages: ModelMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: factContext },
    { role: 'assistant', content: '已收到你们双方的命盘事实与本地判定结果，可以直接告诉我你想了解的关系问题。' },
  ];
  for (const m of history) {
    messages.push({ role: m.role, content: m.content });
  }
  messages.push({
    role: 'user',
    content: focusTags.length > 0 ? `【本轮重点关注】${focusTags.join('、')}\n\n用户问题：${question}` : question,
  });
  return messages;
}

export async function handleBaziCompatCopilot(
  req: Request,
  user: { id: string; role: string },
  rawBody: unknown
): Promise<Response> {
  let session: QuotaSession | null = null;
  let settledByStream = false;

  try {
    const parsed = CompatCopilotBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: '请求参数错误：请检查出生日期、出生时间与经纬度，以及问题或对话历史长度',
          details: parsed.error.errors.map((e) => ({ path: e.path.join('.'), message: e.message })),
        },
        { status: 400 }
      );
    }

    const { relationType, focusTags, question, history } = parsed.data;
    let report: ReturnType<typeof composeCompatibilityReport>;
    try {
      report = composeCompatibilityReport({
        self: toPersonInput(parsed.data.self, 'self'),
        partner: toPersonInput(parsed.data.partner, 'partner'),
        relationType,
        focusTags,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : '';
      return NextResponse.json(
        { error: `请检查生辰与出生日期是否有效${detail ? `（${detail.slice(0, 80)}）` : ''}` },
        { status: 400 }
      );
    }

    const config = resolveModelConfig();
    const messages = buildCompatCopilotMessages({ report, relationType, focusTags, question, history });
    // requestId 只取幂等 header 或自生成 UUID，避免 body 中的自定义 requestId 夹带生辰信息
    const requestId = getBillingRequestId(req, {});

    // 隐私约束：metadata 只记录关系类型与计数等业务枚举，绝不写入姓名、生辰、地点或干支
    session = await QuotaSession.reserve(
      {
        userId: user.id,
        requestId,
        feature: 'destiny',
        provider: config.provider,
        model: config.model,
        messages,
        maxOutputTokens: 2048,
        metadata: {
          discipline: 'bazi-compatibility',
          relationType,
          questionLength: question.length,
          focusTagCount: focusTags.length,
          historyCount: history.length,
          stream: true,
        },
      },
      user.role
    );

    const { control, wrap } = createQuotaStream({
      context: {
        requestId,
        action: 'destiny-copilot',
        endpoint: '/api/destiny/copilot',
        userId: user.id,
        feature: 'destiny',
        provider: config.provider,
        model: config.model,
        metadata: { discipline: 'bazi-compatibility', relationType, stream: true },
      },
      logLabel: 'destiny/copilot-bazi-compatibility',
    });
    control.bindSession(session);

    const sourceStream = createCompatCopilotStream({
      config,
      messages,
      control,
      onSettled: () => {
        settledByStream = true;
      },
    });
    return new Response(wrap(sourceStream), { headers: SSE_HEADERS });
  } catch (error) {
    if (session && !settledByStream) {
      settledByStream = true;
      await session.release({ reason: '合盘追问请求失败', meterType: 'tokens' });
    }
    if (error instanceof BillingError) return billingErrorResponse(error);
    if (error instanceof ModelConfigError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ error: '合盘追问失败，请稍后重试' }, { status: 500 });
  }
}

function createCompatCopilotStream(args: {
  config: ReturnType<typeof resolveModelConfig>;
  messages: ModelMessage[];
  control: QuotaStreamControl;
  onSettled: () => void;
}): ReadableStream<Uint8Array> {
  const { config, messages, control, onSettled } = args;
  const streamIterator = streamModel({
    config,
    messages,
    temperature: 0.3,
    timeoutMs: COMPAT_COPILOT_TIMEOUT_MS,
  })[Symbol.asyncIterator]();

  let usagePayload: unknown = null;

  const failAndClose = async (streamController: ReadableStreamDefaultController<Uint8Array>) => {
    streamController.enqueue(encodeChatSseEvent({ type: 'error', error: EMPTY_OUTPUT_MESSAGE }));
    streamController.enqueue(encodeChatSseEvent({ type: 'done' }));
    await control.finish({ outcome: 'failed', reason: EMPTY_OUTPUT_MESSAGE });
    onSettled();
    streamController.close();
  };

  return new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const { value: ev, done } = await streamIterator.next();
        if (done) {
          if (!control.hasOutput()) {
            await failAndClose(streamController);
            return;
          }
          await control.finish({ outcome: 'success', usage: usagePayload });
          onSettled();
          streamController.close();
          return;
        }
        if (ev.type === 'text-delta') {
          control.appendOutputText(ev.text);
          streamController.enqueue(encodeChatSseEvent({ type: 'text-delta', text: ev.text }));
        } else if (ev.type === 'done') {
          usagePayload = ev.rawUsage ?? usagePayload;
          streamController.enqueue(encodeChatSseEvent({ type: 'done' }));
        } else if (ev.type === 'error') {
          throw new ModelUpstreamError(ev.error, 502);
        }
      } catch {
        await failAndClose(streamController);
      }
    },
    cancel() {
      void streamIterator.return?.(undefined);
    },
  });
}
