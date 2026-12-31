import { NextResponse } from 'next/server';
import { z } from 'zod';
import { lunarNewYearToSolarYmd } from '@repo/shared';
import {
  resolveModelConfig,
  streamModel,
  ModelConfigError,
  ModelUpstreamError,
  type ModelMessage,
  type DestinyReportRequest,
} from '@repo/shared';
import { encodeChatSseEvent, SSE_HEADERS } from '@/lib/utils/sse';
import { QuotaSession } from '@/lib/billing/quota-session';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { createQuotaStream, type QuotaStreamControl } from '../quota-stream';
import { computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import { describeZiweiDecade, detectAndAdapt } from '@repo/destiny-engine/ziwei';
import { ZiweiBirthRequestSchema } from './request-schema';

export const ZIWEI_COPILOT_TIMEOUT_MS = 100000;

export const ZiweiCopilotBodySchema = z.object({
  discipline: z.literal('ziwei'),
  question: z.string().trim().min(1, '问题不能为空').max(1000, '问题不能超过 1000 字'),
  focusPalace: z.string().trim().min(1).max(12).optional(),
  focusYear: z.number().int().min(1900).max(2200).optional(),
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
  // 生辰参数：兼容平铺（与排盘接口一致）或包在 birth 字段中
  birth: ZiweiBirthRequestSchema.optional(),
  name: z.string().trim().min(1).optional(),
  gender: z.enum(['male', 'female']).optional(),
  calendarType: z.enum(['lunar', 'solar']).optional(),
  birthDate: ZiweiBirthRequestSchema.shape.birthDate.optional(),
  birthTime: ZiweiBirthRequestSchema.shape.birthTime.optional(),
  location: ZiweiBirthRequestSchema.shape.location.optional(),
});

export function parseZiweiBirthParams(
  data: z.infer<typeof ZiweiCopilotBodySchema>
): { ok: true; input: DestinyReportRequest } | { ok: false; response: Response } {
  if (data.birth) return { ok: true, input: data.birth };
  const parsed = ZiweiBirthRequestSchema.safeParse({
    name: data.name,
    gender: data.gender,
    calendarType: data.calendarType ?? 'lunar',
    birthDate: data.birthDate,
    birthTime: data.birthTime,
    location: data.location,
  });
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: '请求参数错误',
          details: parsed.error.errors.map((e) => ({ path: ['birth', ...e.path].join('.'), message: e.message })),
        },
        { status: 400 }
      ),
    };
  }
  return { ok: true, input: parsed.data };
}

type Astrolabe = ReturnType<typeof computeZiweiAstrolabeAndChart>['astrolabe'];

type ChartData = ReturnType<typeof computeZiweiAstrolabeAndChart>['chartData'];

/** 宫名补上「宫」字；「命宫」本身已带 */
const palaceLabel = (name: string) => (name === '命宫' ? name : `${name}宫`);

/** 某一时点的流年事实：流年命宫、流年四化与所处大限，当前年与指定年共用 */
function yearlyFactsText(chartData: ChartData, astrolabe: Astrolabe, solarDate: string): { ganZhi: string; facts: string } {
  const h = astrolabe.horoscope(solarDate);
  const lifeBranch = h.yearly.earthlyBranch;
  // 十二宫地支各不相同且齐全，流年地支必能对上一个本命宫
  const natal = chartData.palaces.find((p) => p.earthlyBranch === lifeBranch)!;
  const mainStarText = (palace: ChartData['palaces'][number]) => palace.majorStars.map((s) => s.name).join('、') || '空宫';
  // 四化星限于主星与昌曲辅弼，本命盘上必定能找到
  const palaceIndexOf = (star: string) =>
    astrolabe.palaces.findIndex((p) => [...p.majorStars, ...p.minorStars].some((s) => s.name === star));
  const transformations = h.yearly.mutagen
    .map((star, i) => `${star}化${'禄权科忌'[i]}（落流年${palaceLabel(h.yearly.palaceNames[palaceIndexOf(star)])}）`)
    .join('、');

  const decade = describeZiweiDecade(astrolabe, h);
  let decadeText = decade.kind === 'childhood' ? '尚未起运（童限），不要按任何大限解读' : '已超出十二步大限';
  if (decade.kind === 'decade') {
    // 大限命宫与大限四化都按本命宫名陈述
    const life = chartData.palaces[decade.palaceIndex];
    const decadal = h.decadal.mutagen
      .map((star, i) => `${star}化${'禄权科忌'[i]}（在本命${palaceLabel(astrolabe.palaces[palaceIndexOf(star)].name)}）`)
      .join('、');
    decadeText = `所处大限为${decade.stemBranch}大限（虚岁${decade.startAge}–${decade.endAge}岁），大限命宫在本命${palaceLabel(life.name)}（宫内主星 ${mainStarText(life)}），大限四化：${decadal}`;
  }

  return {
    ganZhi: `${h.yearly.heavenlyStem}${h.yearly.earthlyBranch}`,
    facts: `流年命宫在${lifeBranch}（落本命${palaceLabel(natal.name)}，宫内主星 ${mainStarText(natal)}），${decadeText}。流年四化：${transformations}。`,
  };
}

/**
 * 当前时间锚点：公历日期（按中国时区）、当前流年干支与当年流年事实，让「今年 / 明年」这类说法有明确指向。
 * 只放进最新一条用户消息，不进 system 与盘面事实消息，保持前缀稳定（ADR-0091 的前缀缓存约定）。
 */
function currentTimeAnchor(chartData: ChartData, astrolabe: Astrolabe): string {
  const solarDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const { ganZhi, facts } = yearlyFactsText(chartData, astrolabe, solarDate);
  return `【时间锚点】当前公历日期 ${solarDate}；当前流年干支 ${ganZhi}。用户所说的「今年」即指该流年。\n【当前流年事实】${facts}`;
}

/** 组装紫微追问消息：系统约束与盘面事实在前保持不变 → 历史按序追加 → 最新用户消息内嵌聚焦展开 */
export function buildZiweiCopilotMessages(args: {
  chartData: ReturnType<typeof computeZiweiAstrolabeAndChart>['chartData'];
  astrolabe: Astrolabe;
  question: string;
  focusPalace?: string;
  focusYear?: number;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}): ModelMessage[] {
  const { chartData, astrolabe } = args;
  const palaceSummary = chartData.palaces
    .map((p) => {
      const stars = p.majorStars.map((s) => `${s.name}${s.brightness ? `[${s.brightness}]` : ''}`).join('、') || '空宫（借对宫主星）';
      const minorNames = p.minorStars.map((s) => s.name).filter(Boolean);
      const minorSuffix = minorNames.length > 0 ? `（辅煞：${minorNames.join('、')}）` : '';
      return `${p.name}(${p.heavenlyStem}${p.earthlyBranch})${p.isBodyPalace ? '[身宫]' : ''}：${stars}${minorSuffix}`;
    })
    .join('；');

  const sihuaText = `本命四化：${chartData.sihua.lu}化禄、${chartData.sihua.quan}化权、${chartData.sihua.ke}化科、${chartData.sihua.ji}化忌`;
  const adapted = detectAndAdapt(astrolabe);
  const patternText = adapted.patterns.length > 0
    ? `命盘吉格（本地算法判定）：${adapted.patterns.map((p) => `${p.name}（${p.level === 'excellent' ? '上格' : '吉格'}，关联${(p.palaces ?? []).join('、')}；留意：${p.breakHint}）`).join('；')}`
    : '命盘吉格（本地算法判定）：未命中明显古籍正格（按本命星曜与四化综合解读）';
  const cautionText = adapted.cautions.length > 0
    ? `\n需留意格局提示：${adapted.cautions.map((c) => `${c.palaces.join('、')}：${c.text}`).join('；')}`
    : '';

  const messages: ModelMessage[] = [
    {
      role: 'system',
      content:
        '你是专业的紫微斗数命理顾问。请严格基于下方提供的本命盘事实与本地算法判定的命盘格局（已按出生地真太阳时排定）回答用户追问，不得脱离命盘编造星曜、四化或格局，也不要引用未提供的他派口径。回答语气温暖、具体、可操作，优先结合命中格局及用户所问宫位或流年的主星、辅煞星与四化展开，避免绝对化断语、医疗或投资承诺。回答控制在 400–600 字，先给一句结论，再用 2–3 个短要点展开，少用大标题。本对话仅发生在当前页面会话内。',
    },
    {
      role: 'user',
      content: `【本命盘事实（服务端重算）】\n性别${astrolabe.gender}\n出生信息：${chartData.solarDate}（农历 ${chartData.lunarDate}）${chartData.time}（${chartData.timeRange}），生肖${chartData.zodiac}，五行局${chartData.fiveElementsClass}\n四柱：${chartData.chineseDate}\n命主/身主：${chartData.soul}/${chartData.body}；命宫地支${chartData.soulPalaceBranch}，身宫地支${chartData.bodyPalaceBranch}\n${sihuaText}\n${patternText}${cautionText}\n十二宫：${palaceSummary}\n时间修正：${chartData.solarCorrection || '按原始时间'}`,
    },
    { role: 'assistant', content: '已收到你的紫微命盘事实与格局判定。请告诉我你想了解的方向，我会围绕本命星曜、格局与四化为你具体分析。' },
  ];

  for (const m of args.history ?? []) { // qa-mutate-ignore: history 为数组（truthy）或 undefined/null；仅在后三种 nullish 情况下触发 ?? 回退，|| 回退结果同为 []
    messages.push({ role: m.role, content: m.content });
  }

  const focusBlocks: string[] = [];
  if (args.focusPalace) {
    const rawTarget = args.focusPalace.trim();
    const aliasMap: Record<string, string> = { 交友: '仆役', 交友宫: '仆役', 奴仆: '仆役', 奴仆宫: '仆役' };
    const shortTarget = aliasMap[rawTarget] ?? (rawTarget === '命宫' ? '命宫' : rawTarget.replace(/宫$/, '')); // qa-mutate-ignore: aliasMap 的值均为非空字符串 '仆役'，未命中时为 undefined 取右侧非空字符串，?? 与 || 结果恒等
    const p = chartData.palaces.find((x) => x.name === rawTarget) ?? chartData.palaces.find((x) => x.name === shortTarget); // qa-mutate-ignore: Array.find 返回对象或 undefined，左侧为 undefined 时 ?? 与 || 取值恒等
    if (p) {
      const oppName = OPP_NAME[p.name] ?? ''; // qa-mutate-ignore: OPP_NAME 键完整覆盖全部十二宫名，p 已来自 palaces 标准宫位，缺键仅得 undefined 且此处恒非空串，?? 与 || 结果相同
      const opp = chartData.palaces.find((x) => x.name === oppName);
      const sihuaInPalace = (['lu', 'quan', 'ke', 'ji'] as const)
        .filter((k) => [...p.majorStars, ...p.minorStars].some((s) => s.name === chartData.sihua[k]))
        .map((k) => `${chartData.sihua[k]}化${k === 'lu' ? '禄' : k === 'quan' ? '权' : k === 'ke' ? '科' : '忌'}`);
      focusBlocks.push(
        `【用户本轮聚焦宫位】${p.name}（${p.heavenlyStem}${p.earthlyBranch}${p.isBodyPalace ? '，身宫所在' : ''}，大限虚岁${p.stageRange[0]}–${p.stageRange[1]}岁）：主星为${p.majorStars.map((s) => `${s.name}${s.brightness ? `（${s.brightness}）` : ''}`).join('、') || '空宫（借对宫' + oppName + '的' + (opp?.majorStars.map((s) => s.name).join('、') || '') + '）'}；辅煞星：${[...p.minorStars, ...p.adjectiveStars].map((s) => s.name).join('、') || '无'}。${sihuaInPalace.length ? `本宫引动本命四化：${sihuaInPalace.join('、')}。` : '本宫未直接坐生年四化。'}对宫为${oppName}。请围绕这一宫的重点展开回答。`
      );
    }
  }

  if (args.focusYear) {
    // 若 focusYear 落在当月之后（阳历年份），按该农历年的正月初一取流年；iztro 按农历正月初一切换
    const { ganZhi, facts } = yearlyFactsText(chartData, astrolabe, lunarNewYearToSolarYmd(args.focusYear));
    focusBlocks.push(
      `【用户本轮聚焦流年】${args.focusYear}农历年（干支 ${ganZhi}）：${facts}请结合本命与流年四化互动展开回答。`
    );
  }

  const timeAnchor = currentTimeAnchor(chartData, astrolabe);
  messages.push({
    role: 'user',
    content:
      focusBlocks.length > 0
        ? `${timeAnchor}\n${focusBlocks.join('\n')}\n\n用户问题：${args.question}`
        : `${timeAnchor}\n\n用户问题：${args.question}`,
  });

  return messages;
}

const OPP_NAME: Record<string, string> = {
  命宫: '迁移', 兄弟: '仆役', 夫妻: '官禄', 子女: '田宅', 财帛: '福德', 疾厄: '父母',
  迁移: '命宫', 仆役: '兄弟', 官禄: '夫妻', 田宅: '子女', 福德: '财帛', 父母: '疾厄',
};

export async function handleZiweiCopilot(
  req: Request,
  user: { id: string; role: string },
  rawBody: unknown
): Promise<Response> {
  let session: QuotaSession | null = null;

  try {
    const parsed = ZiweiCopilotBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: '请求参数错误',
          details: parsed.error.errors.map((item) => ({ path: item.path.join('.'), message: item.message })),
        },
        { status: 400 }
      );
    }

    const birthParsed = parseZiweiBirthParams(parsed.data);
    if (!birthParsed.ok) return birthParsed.response;

    let chartData: ReturnType<typeof computeZiweiAstrolabeAndChart>['chartData'];
    let astrolabe: Astrolabe;
    try {
      const computed = computeZiweiAstrolabeAndChart(birthParsed.input);
      chartData = computed.chartData;
      astrolabe = computed.astrolabe;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '请检查生辰';
      return NextResponse.json({ error: msg.includes('请检查生辰') ? msg : `排盘失败：${msg}` }, { status: 400 });
    }

    const config = resolveModelConfig();
    const messages = buildZiweiCopilotMessages({
      chartData,
      astrolabe,
      question: parsed.data.question,
      focusPalace: parsed.data.focusPalace,
      focusYear: parsed.data.focusYear,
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
          discipline: 'ziwei',
          questionLength: parsed.data.question.length,
          focusPalace: parsed.data.focusPalace,
          focusYear: parsed.data.focusYear,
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
        metadata: { discipline: 'ziwei', questionLength: parsed.data.question.length, stream: true },
      },
      logLabel: 'destiny/copilot-ziwei',
    });
    control.bindSession(session);

    const sourceStream = createZiweiCopilotStream({ config, messages, control });
    return new Response(wrap(sourceStream), { headers: SSE_HEADERS });
  } catch (error) {
    if (session) {
      await session.release({ reason: '紫微追问请求失败', meterType: 'tokens' });
    }
    if (error instanceof BillingError) return billingErrorResponse(error);
    if (error instanceof ModelConfigError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '紫微追问失败，请稍后重试' },
      { status: 500 }
    );
  }
}

function createZiweiCopilotStream(args: {
  config: ReturnType<typeof resolveModelConfig>;
  messages: ModelMessage[];
  control: QuotaStreamControl;
}): ReadableStream<Uint8Array> {
  const { config, messages, control } = args;
  const streamIterator = streamModel({
    config,
    messages,
    temperature: 0.3,
    timeoutMs: ZIWEI_COPILOT_TIMEOUT_MS,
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
        const reason =
          error instanceof Error && error.name === 'AbortError'
            ? '追问超时，请稍后重试'
            : '模型服务暂时不可用，请稍后重试';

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
