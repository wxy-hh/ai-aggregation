import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  computeStemTenGod,
  resolveModelConfig,
  streamModel,
  ModelConfigError,
  ModelUpstreamError,
  type ModelMessage,
  type DestinyReport,
} from '@repo/shared';
import { mergeRelations } from '@repo/shared/bazi-analysis/relations';
import { encodeChatSseEvent, SSE_HEADERS } from '@/lib/utils/sse';
import { QuotaSession } from '@/lib/billing/quota-session';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { createQuotaStream, type QuotaStreamControl } from '../quota-stream';
import {
  composeBaziReport,
  describeBaziYear,
  describeYearCycle,
  extractAskedYears,
  lunarYearBaseYear,
} from '@repo/destiny-engine/bazi';
import { BaziBirthRequestSchema } from './request-schema';
import { buildShenShaNotes } from '@repo/destiny-engine/bazi';
import { buildCorpusContext } from '@repo/destiny-engine/bazi';

const BAZI_COPILOT_TIMEOUT_MS = 100000;

const BaziCopilotBodySchema = z.object({
  discipline: z.literal('bazi').optional().default('bazi'),
  question: z.string().trim().min(1, '问题不能为空').max(1000, '问题不能超过 1000 字'),
  focusDecadeName: z.string().trim().min(1).max(8).optional(),
  focusYear: z.number().int().min(1900).max(2200).optional(),
  focusModule: z.enum(['personality', 'career', 'love', 'wealth', 'health']).optional(),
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
  // 生辰参数：平铺或包在 birth 字段中；废除前端 report 字段（忽略）
  birth: BaziBirthRequestSchema.optional(),
  name: z.string().trim().min(1).optional(),
  gender: z.enum(['male', 'female']).optional(),
  calendarType: z.enum(['lunar', 'solar']).optional(),
  birthDate: BaziBirthRequestSchema.shape.birthDate.optional(),
  birthTime: BaziBirthRequestSchema.shape.birthTime.optional(),
  location: BaziBirthRequestSchema.shape.location.optional(),
});

function parseBaziBirthParams(
  data: z.infer<typeof BaziCopilotBodySchema>
): { input: z.infer<typeof BaziBirthRequestSchema>; error?: never } | { input?: never; error: Response } {
  if (data.birth) return { input: data.birth };
  const parsed = BaziBirthRequestSchema.safeParse({
    name: data.name,
    gender: data.gender,
    calendarType: data.calendarType,
    birthDate: data.birthDate,
    birthTime: data.birthTime,
    location: data.location,
  });
  if (!parsed.success) {
    return {
      error: NextResponse.json(
        {
          error: '请求参数错误：请确认出生信息与已从城市列表选定的出生地',
          details: parsed.error.errors.map((e) => ({ path: ['birth', ...e.path].join('.'), message: e.message })),
        },
        { status: 400 }
      ),
    };
  }
  return { input: parsed.data };
}

const STRENGTH_ZH: Record<string, string> = {
  strong: '身强',
  slightlyStrong: '身偏强',
  balanced: '平和',
  slightlyWeak: '身偏弱',
  weak: '身弱',
};
const ELEMENT_ZH: Record<string, string> = { metal: '金', wood: '木', water: '水', fire: '火', earth: '土' };
const LEVEL_ZH: Record<string, string> = { strong: '较强', steady: '平稳', caution: '需留意' };
const MODULE_LABEL: Record<string, string> = { personality: '性格', career: '事业', love: '感情', wealth: '财运', health: '健康' };

/** 北京时间的当天日期，供模型理解「今年、下半年」这类相对说法 */
function beijingToday(): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'long' }).format(new Date());
}

/** 组装八字追问消息：系统约束 + 盘面事实（固定不变）→ 历史按序 → 最新用户消息内嵌聚焦内容 */
function buildBaziCopilotMessages(args: {
  report: DestinyReport;
  currentYear: number;
  question: string;
  focusDecadeName?: string;
  focusYear?: number;
  focusModule?: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): ModelMessage[] {
  const { report, currentYear } = args;
  const basis = report.baziBasis!;
  const a = basis.analysis!;
  const pillarsText = basis.pillars
    .map((p) => `${p.label}${p.name}（天干${p.stem}${p.label === '日柱' ? '日主' : p.stemTenGod}，纳音${p.sound}，藏干${p.hiddenStems.map((h) => `${h.stem}${h.tenGod}`).join('/')}）`)
    .join('；');
  const relationText = a.relations.length
    ? mergeRelations(a.relations)
        .map((r) => `${r.text}（${r.positionGroups.join('、')}）`)
        .join('、')
    : '原局四柱之间无明显刑冲合害';
  const shenShaNotes = buildShenShaNotes(buildCorpusContext({ ...basis, analysis: a }, currentYear));
  const shenShaText = shenShaNotes.length
    ? shenShaNotes.map((n) => `${n.name}（温和表述「${n.title}」：${n.body}；可做的事：${n.action}）`).join('\n')
    : '无常用神煞';
  const decades = basis.decadeFortunes
    .map((d) => `${d.name}（${d.startAge}-${d.endAge}岁，${d.startYear}-${d.endYear}年${d.active ? '，当前所处' : ''}）`)
    .join('；');
  const insights = (basis.decadeFortuneInsights || [])
    .map((i) => `${i.name}：总述「${i.summary}」；前五年「${i.stemPhase}」；后五年「${i.branchPhase}」`)
    .join('\n');
  const timelineText = report.timeline
    .map((t) => `${t.year}年（${describeYearCycle(basis.dayMaster.stem, t.year)}）「${t.title}」：${t.summary}`)
    .join('\n');

  const systemPrompt = [
    '你是命理报告解读助手，精通子平八字。请严格基于提供的本命盘事实与本地确定性判定结果回答追问，不得脱离命盘编造干支、十神或格局。',
    '盘面中的身强弱、八字格局、用神、刑冲合害、神煞已经由本地算法确定，你不得重新计算或改写它们。',
    '用神只作参考（子平扶抑调候口径，仅供参考）。不下顺逆结论：不主动判断或断言大运、流年、事业的顺逆吉凶（不说走好运/坏运/吉年/凶年），只讲主题、节奏与可做的事。',
    '不写颜色、方位或具体行业的建议，不使用喜神、忌神、仇神等说法，不做医疗或投资承诺，不预测具体灾祸。',
    '流年的干支、十神与所在大运只用材料里给出的内容；「今年、明年」等说法按材料里的今天日期对应。材料没有给出某一年的干支时，请用户写明四位年份。',
    '语气温和、具体、可操作，优先引用本命盘的四柱、十神、身强弱与大运流年事实。',
  ].join('\n');

  const factContext = [
    `【本命盘事实（服务端重算，非前端传入）】`,
    `命主：${report.profile.name}；出生信息：${report.profile.genderLabel}，${report.profile.birthText}，出生地${report.profile.locationText}，${report.profile.lunarText}，真太阳时 ${basis.solarTime.corrected.text}`,
    `四柱：${pillarsText}`,
    `日主：${basis.dayMaster.stem}（${ELEMENT_ZH[basis.dayMaster.element]}）`,
    `【本地判定结果】身强弱：${STRENGTH_ZH[a.strength.level] || a.strength.level}；八字格局：${a.structure.name}；用神（参考）：${ELEMENT_ZH[a.useful.element]}（取法：${a.useful.method}）`,
    `刑冲合害：${relationText}`,
    `神煞：${shenShaText}；旬空：${a.voidBranches.join('、')}；日主十二长生（年月日时）：${a.dayMasterStages.join('、')}`,
    `人生五维三档：${(report.lifeDimensions || []).map((d) => `${d.label}${LEVEL_ZH[d.level] || d.level}（${d.summary}）`).join('；')}`,
    `六步大运：${decades}`,
    `首步大运交运时刻：${basis.childLimit.endTime.text}（北京时间），此后每十年换一步。大运与流年的年份按农历年标注，换运那一年的具体日期以交运时刻为准。`,
    `今天：${beijingToday()}（北京时间）`,
    `六步大运主题解读：\n${insights}`,
    `未来三年流年参考（基准农历年 ${currentYear}）：\n${timelineText}`,
  ].join('\n');

  const messages: ModelMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: factContext },
    { role: 'assistant', content: '已收到你的本命盘事实与本地判定结果。你想了解性格、事业、感情、财务、健康还是某步大运、某一年，都可以直接问我。' },
  ];

  for (const m of args.history) {
    messages.push({ role: m.role, content: m.content });
  }

  const focusBlocks: string[] = [];
  if (args.focusDecadeName) {
    const idx = basis.decadeFortunes.findIndex((d) => d.name === args.focusDecadeName);
    if (idx >= 0) {
      const d = basis.decadeFortunes[idx];
      const ins = basis.decadeFortuneInsights?.find((x) => x.name === d.name);
      focusBlocks.push(
        `【本轮聚焦大运：${d.name}（${d.startAge}-${d.endAge}岁，${d.startYear}-${d.endYear}年）】天干十神参考${computeStemTenGod(basis.dayMaster.stem, d.name[0]) || '未知'}。` +
          (ins ? `本地断语参考：总述「${ins.summary}」；前五年「${ins.stemPhase}」；后五年「${ins.branchPhase}」。` : '') +
          '默认围绕这一步；用户问到其他年份时，按那一年所在的大运回答。不要下顺逆结论。'
      );
    }
  }
  if (args.focusYear) {
    const t = report.timeline.find((item) => item.year === args.focusYear);
    focusBlocks.push(
      t
        ? `【本轮聚焦流年：${args.focusYear}年】${t.title}。本地流年参考：${t.summary}（机会：${t.detail.opportunities.join('、')}；需留意：${t.detail.risks.join('、')}；可做的事：${t.detail.actions.join('、')}）。请重点回答这一年。`
        : `【本轮聚焦流年：${args.focusYear}年】请结合本命盘与该年所在的大运，围绕 ${args.focusYear} 年的主题与可做的事展开（不下吉凶顺逆结论）。`
    );
  }
  const askedYears = [...new Set([...(args.focusYear ? [args.focusYear] : []), ...extractAskedYears(args.question)])];
  if (askedYears.length > 0) {
    focusBlocks.push(`【所问年份】（本地排盘给出）\n${askedYears.map((year) => describeBaziYear(basis, year)).join('\n')}`);
  }
  if (args.focusModule) {
    const m = report.modules[args.focusModule as keyof DestinyReport['modules']];
    if (m) {
      focusBlocks.push(
        `【本轮聚焦模块：${MODULE_LABEL[args.focusModule] ?? args.focusModule}】${m.title}——${m.summary}（优势：${(m.advantages ?? []).join('；')}；建议：${(m.suggestions ?? []).join('；')}）。请重点围绕这一方面展开。`
      );
    }
  }

  messages.push({
    role: 'user',
    content: focusBlocks.length > 0 ? `${focusBlocks.join('\n')}\n\n用户问题：${args.question}` : args.question,
  });

  return messages;
}

export async function handleBaziCopilot(
  req: Request,
  user: { id: string; role: string },
  rawBody: unknown
): Promise<Response> {
  let session: QuotaSession | null = null;

  try {
    const parsed = BaziCopilotBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: '请求参数错误',
          details: parsed.error.errors.map((item) => ({ path: item.path.join('.'), message: item.message })),
        },
        { status: 400 }
      );
    }

    const birthParsed = parseBaziBirthParams(parsed.data);
    if (birthParsed.error) return birthParsed.error;

    let report: DestinyReport;
    let currentYear: number;
    try {
      report = composeBaziReport({ input: birthParsed.input as z.infer<typeof BaziBirthRequestSchema> });
      currentYear = lunarYearBaseYear(new Date());
    } catch (err) {
      const msg = err instanceof Error ? err.message : '请检查生辰';
      return NextResponse.json({ error: msg.includes('请检查生辰') ? msg : `排盘失败：${msg}` }, { status: 400 });
    }

    const config = resolveModelConfig();
    const messages = buildBaziCopilotMessages({
      report,
      currentYear,
      question: parsed.data.question,
      focusDecadeName: parsed.data.focusDecadeName,
      focusYear: parsed.data.focusYear,
      focusModule: parsed.data.focusModule,
      history: parsed.data.history,
    });

    const requestId = getBillingRequestId(req, (rawBody ?? {}) as Record<string, unknown>);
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
          discipline: 'bazi',
          questionLength: parsed.data.question.length,
          focusDecadeName: parsed.data.focusDecadeName,
          focusYear: parsed.data.focusYear,
          focusModule: parsed.data.focusModule,
          historyCount: parsed.data.history.length,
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
        metadata: { discipline: 'bazi', questionLength: parsed.data.question.length, stream: true },
      },
      logLabel: 'destiny/copilot-bazi',
    });
    control.bindSession(session);

    const sourceStream = createBaziCopilotStream({ config, messages, control });
    return new Response(wrap(sourceStream), { headers: SSE_HEADERS });
  } catch (error) {
    if (session) {
      await session.release({ reason: '八字追问请求失败', meterType: 'tokens' });
    }
    if (error instanceof BillingError) return billingErrorResponse(error);
    if (error instanceof ModelConfigError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '八字追问失败，请稍后重试' },
      { status: 500 }
    );
  }
}

function createBaziCopilotStream(args: {
  config: ReturnType<typeof resolveModelConfig>;
  messages: ModelMessage[];
  control: QuotaStreamControl;
}): ReadableStream<Uint8Array> {
  const { config, messages, control } = args;
  const streamIterator = streamModel({
    config,
    messages,
    temperature: 0.3,
    timeoutMs: BAZI_COPILOT_TIMEOUT_MS,
  })[Symbol.asyncIterator]();

  let usagePayload: unknown = null;

  return new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const { value: ev, done } = await streamIterator.next();
        if (done) {
          await control.finish({ outcome: 'success', usage: usagePayload });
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
      } catch (error) {
        const reason = error instanceof Error && error.name === 'AbortError' ? '追问超时，请稍后重试' : '模型服务暂时不可用，请稍后重试';
        streamController.enqueue(encodeChatSseEvent({ type: 'error', error: reason }));
        streamController.enqueue(encodeChatSseEvent({ type: 'done' }));
        await control.finish({ outcome: 'failed', reason });
        streamController.close();
      }
    },
    cancel() {
      void streamIterator.return?.(undefined);
    },
  });
}
