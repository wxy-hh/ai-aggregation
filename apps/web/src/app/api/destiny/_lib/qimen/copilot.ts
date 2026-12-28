import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  buildLocalQimenReport,
  computeQimenCoreChart,
  computeQimenStance,
  describeQimenPattern,
  findYongShenPalace,
  PALACE_NAME,
  CATEGORY_LABEL,
  CATEGORY_YONG_SHEN_LABEL,
  QIMEN_GOD_BRIEF,
  resolveModelConfig,
  streamModel,
  ModelConfigError,
  ModelUpstreamError,
  qimenContextSchema,
  type ModelMessage,
} from '@repo/shared';
import { computeZhuKeRelation } from '@repo/shared';
import { encodeChatSseEvent, SSE_HEADERS } from '@/lib/utils/sse';
import { QuotaSession } from '@/lib/billing/quota-session';
import { BillingError, billingErrorResponse } from '@/lib/billing/billing-errors';
import { getBillingRequestId } from '@/lib/billing/request-id';
import { createQuotaStream, type QuotaStreamControl } from '../quota-stream';

const QIMEN_COPILOT_TIMEOUT_MS = 100_000;

const QimenCopilotBodySchema = z.object({
  discipline: z.literal('qimen'),
  qimenContext: qimenContextSchema,
  category: z.enum(['career', 'wealth', 'love', 'health', 'decision', 'study', 'other']),
  question: z.string().trim().min(1, '问题不能为空').max(1000, '问题不能超过 1000 字'),
  focusPalace: z.number().int('宫位必须为整数').min(1, '宫位范围为 1–9').max(9, '宫位范围为 1–9').optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(4000, '单条历史不能超过 4000 字'),
      })
    )
    .max(20, '对话历史不能超过 20 条')
    .optional()
    .default([]),
});

function buildQimenCopilotMessages(args: {
  datetime: string;
  longitude: number;
  timezone?: string;
  isStandardTime?: boolean;
  juMethod: 'chaibu' | 'zhirun' | 'maoshan';
  category: z.infer<typeof QimenCopilotBodySchema>['category'];
  question: string;
  focusPalace?: number;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): ModelMessage[] {
  const core = computeQimenCoreChart({
    datetime: args.datetime,
    longitude: args.longitude,
    timezone: args.timezone,
    isStandardTime: args.isStandardTime,
    juMethod: args.juMethod,
  });
  const stance = computeQimenStance(core, args.category);
  const yongShenLuoshu = findYongShenPalace(core, args.category);
  const zhuke = computeZhuKeRelation(core);
  const local = buildLocalQimenReport({
    datetime: args.datetime,
    longitude: args.longitude,
    timezone: args.timezone,
    isStandardTime: args.isStandardTime,
    juMethod: args.juMethod,
    category: args.category,
    outputLength: 'detailed',
  });

  const palaceLines = core.palaces.map((p) => {
    if (p.luoshu === 5) {
      return `${p.name}：中五宫统摄，天禽寄坤二（中五地盘干${p.earthStem}），不单列门神`;
    }
    const tags = [
      p.isValueSymbol ? '值符宫' : '',
      p.isValueDoor ? '值使宫' : '',
      p.isVoid ? '时空(空)' : '',
      p.isDayVoid ? '日空' : '',
      p.isHorse ? '马星' : '',
      p.isPunishment ? '击刑' : '',
      p.isGrave ? '入墓(十二长生)' : '',
      p.isDoorPressure ? '门迫' : '',
    ]
      .filter(Boolean)
      .join('、');
    return `${p.name}（${p.direction}属${p.wuxing}）：星${p.star}、门${p.door}、天八神${p.god}、地八神${p.earthGod}、天盘干${p.heavenStem}、地盘干${p.earthStem}、暗干${p.hiddenStem}${p.jiGanStem ? `、寄干${p.jiGanStem}` : ''}｜克应：${p.tenStemPattern ? `${p.tenStemPattern.name}(${p.tenStemPattern.type})` : '无'}${p.jiTenStemPattern ? `；寄干克应：${p.jiTenStemPattern.name}` : ''}${p.patterns.length ? `｜格局：${p.patterns.join('、')}` : ''}${tags ? `｜标记：${tags}` : ''}`;
  });

  const systemPrompt = [
    '你是专业的奇门遁甲「一事一断」决策顾问。',
    '下方提供的盘局事实已由服务端算法按定局双时钟与所选起局法精确计算并锁定（含阴阳遁局数、四柱、值符值使、各宫门星神、暗干、地八神、寄干、十干克应、白名单格局、十二长生入墓/击刑/门迫、时空与日空及三档态势），严禁重排盘或更改任何门星神干的位置。',
    '请紧扣用户填写的具体现实背景与条件做权衡：以本局主用神宫、日干（主）与时干（客）的生克为主线，结合十干克应、八门九星八神（含暗干与地八神提示的隐性变量）、白名单格局与刑墓迫空展开，给出克制、具体、可执行的决策权衡与风险提示。',
    '回答应与首屏三档态势定调保持一致；若你认为某些细节需要补充条件才能推进，应讲明成立条件，不得无解释地与三档态势硬冲突。',
    '保持克制、尊重现实：不做宿命论断言、不承诺必然成败、不提供医疗诊断或投资建议承诺。回答语气自然清晰，建议分点列出，篇幅适中。',
  ].join('\n');

  const yongShenCell = core.palaces.find((p) => p.luoshu === yongShenLuoshu)!;
  const factContent = [
    '【奇门盘局事实（服务端实时重算）】',
    `起局参数：原始时间 ${args.datetime}，经度 ${args.longitude}，${args.isStandardTime ? '所填已是标准时间' : '按城市时区自动判定夏令时'}；起局法 ${args.juMethod}（${core.ju.dun === 'yang' ? '阳遁' : '阴遁'}${core.ju.juNumber}局，${core.ju.yuan}）。`,
    `四柱：${core.pillars.year}年 ${core.pillars.month}月 ${core.pillars.day}日 ${core.pillars.hour}时（北京标准时 ${core.clock.beijing.year}-${core.clock.beijing.month}-${core.clock.beijing.day} ${core.clock.beijing.hour}:${String(core.clock.beijing.minute).padStart(2, '0')} 判节气，真太阳时定日时柱，子初 23:00 换日）`,
    `节气：天文节气${core.ju.solarTerm}，定局节气${core.ju.effectiveTerm}；旬首${core.xunShou}（遁${core.xunYi}）；值符${core.zhiFuStar}、值使${core.zhiShiDoor}；时空（时柱旬空）${core.timeKongWang}、日空（日柱旬空）${core.dayKongWang}；马星在${core.horseBranch}。`,
    `伏反吟状态：${core.isStarFuyin || core.isDoorFuyin ? `伏吟（星伏吟=${core.isStarFuyin ? '是' : '否'}，门伏吟=${core.isDoorFuyin ? '是' : '否'}）` : '非伏吟'}；${core.isStarFanyin || core.isDoorFanyin ? `反吟（星反吟=${core.isStarFanyin ? '是' : '否'}，门反吟=${core.isDoorFanyin ? '是' : '否'}）` : '非反吟'}${core.isWuBuYuShi ? '；本局为五不遇时' : ''}。`,
    `问事分类：${CATEGORY_LABEL[args.category]}；主用神：${CATEGORY_YONG_SHEN_LABEL[args.category]}，落${yongShenCell.name}（${yongShenCell.door}、${yongShenCell.star}、${yongShenCell.god}）。`,
    `主客关系：${zhuke.summary}。`,
    `首屏三档态势定调：「${stance.label}」（${stance.level}），三条硬依据：${stance.reasons.join('；')}。`,
    `首屏本地总评（供你保持一致性参考）：${local.strategyOverview.overallAssessment}`,
    '九宫完备事实：',
    ...palaceLines,
  ].join('\n');

  const messages: ModelMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: factContent },
    { role: 'assistant', content: '已收到服务端重算的奇门盘局事实与三档定调。请告诉我你想结合哪些具体细节权衡，我会围绕主用神宫与主客生克为你分析。' },
  ];

  for (const h of args.history) {
    messages.push({ role: h.role, content: h.content });
  }

  let lastUser = args.question;
  const extraBlocks: string[] = [];
  if (args.focusPalace != null) {
    const targetLuoshu = args.focusPalace === 5 ? 2 : args.focusPalace;
    const focusCell = core.palaces.find((p) => p.luoshu === targetLuoshu)!;
    const mappingNote = args.focusPalace === 5 ? '（用户点击中五宫 5，按奇门中五寄坤二规则映射到坤二宫 2）' : '';
    extraBlocks.push(
      [
        `【本轮聚焦宫位】${focusCell.name}（洛书 ${focusCell.luoshu}，${focusCell.direction}，五行属${focusCell.wuxing}）${mappingNote}`,
        `门：${focusCell.door}；九星：${focusCell.star}；天八神：${focusCell.god}（${QIMEN_GOD_BRIEF[focusCell.god] ?? ''}）；地八神：${focusCell.earthGod}；天盘干：${focusCell.heavenStem}；地盘干：${focusCell.earthStem}；暗干：${focusCell.hiddenStem}${focusCell.jiGanStem ? `；随天芮寄干：${focusCell.jiGanStem}（寄干克应：${focusCell.jiTenStemPattern?.name ?? '-'}）` : ''}。`,
        focusCell.tenStemPattern ? `十干克应：「${focusCell.tenStemPattern.name}」（${focusCell.tenStemPattern.type}）— ${focusCell.tenStemPattern.text}` : '',
        focusCell.patterns.length ? `本宫白名单格局：${focusCell.patterns.map((n) => `${n}（${describeQimenPattern(n)}）`).join('；')}` : '本宫未命中白名单格局。',
        `本宫标记：${[focusCell.isVoid ? '时空' : '', focusCell.isDayVoid ? '日空' : '', focusCell.isGrave ? '入墓' : '', focusCell.isPunishment ? '击刑' : '', focusCell.isDoorPressure ? '门迫' : '', focusCell.isHorse ? '马星' : ''].filter(Boolean).join('、') || '无明显凶性标记'}。请围绕这一宫位的要素与全局主客生克展开分析。`,
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  if (extraBlocks.length > 0) {
    lastUser = `${extraBlocks.join('\n')}\n\n用户问题：${args.question}`;
  } else {
    lastUser = `用户问题：${args.question}`;
  }
  void PALACE_NAME;

  messages.push({ role: 'user', content: lastUser });
  return messages;
}

export async function handleQimenCopilot(
  req: Request,
  user: { id: string; role: string },
  rawBody: unknown
): Promise<Response> {
  let session: QuotaSession | null = null;
  try {
    const parsed = QimenCopilotBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: '请求参数错误',
          details: parsed.error.errors.map((item) => ({ path: item.path.join('.'), message: item.message })),
        },
        { status: 400 }
      );
    }

    const ctx = parsed.data.qimenContext;
    const messages = buildQimenCopilotMessages({
      datetime: ctx.datetime,
      longitude: ctx.longitude,
      timezone: ctx.timezone,
      isStandardTime: ctx.isStandardTime,
      juMethod: ctx.juMethod,
      category: parsed.data.category,
      question: parsed.data.question,
      focusPalace: parsed.data.focusPalace,
      history: parsed.data.history,
    });

    const config = resolveModelConfig();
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
          discipline: 'qimen',
          questionLength: parsed.data.question.length,
          focusPalace: parsed.data.focusPalace === 5 ? 2 : parsed.data.focusPalace,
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
        metadata: { discipline: 'qimen', questionLength: parsed.data.question.length, stream: true },
      },
      logLabel: 'destiny/copilot-qimen',
    });
    control.bindSession(session);

    const sourceStream = createQimenCopilotStream({ config, messages, control });
    return new Response(wrap(sourceStream), { headers: SSE_HEADERS });
  } catch (error) {
    if (session) {
      await session.release({ reason: '奇门追问请求失败', meterType: 'tokens' });
    }
    if (error instanceof BillingError) return billingErrorResponse(error);
    if (error instanceof ModelConfigError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : '奇门追问失败，请稍后重试' }, { status: 500 });
  }
}

function createQimenCopilotStream(args: {
  config: ReturnType<typeof resolveModelConfig>;
  messages: ModelMessage[];
  control: QuotaStreamControl;
}): ReadableStream<Uint8Array> {
  const { config, messages, control } = args;
  const streamIterator = streamModel({
    config,
    messages,
    temperature: 0.3,
    timeoutMs: QIMEN_COPILOT_TIMEOUT_MS,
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
        try {
          await control.finish({ outcome: 'failed', usage: usagePayload, reason });
        } catch {
          // 结算失败不再覆盖原始错误帧
        }
        streamController.close();
      }
    },
    async cancel() {
      try {
        await streamIterator.return?.(undefined);
      } catch {
        // 上游流已关闭时忽略
      }
    },
  });
}
