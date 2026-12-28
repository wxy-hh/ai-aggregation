'use client';

/**
 * astrology-qa.tsx —— AI 星语问答（ADR-0095 D9：追问才调用 DeepSeek，按次扣费）
 *
 * - 仅在报告完成后出现（结果页洞察轨内）；对话状态留在入口层，开合面板不丢消息。
 * - 次数只受账号可用额度约束：徽章上的「还可问 N 次」由可用额度折算；额度不足由服务端 402 + 全局弹框提示。
 * - 面板内常驻 3 条按本盘结构分析与关注主题动态生成的追问芯片：未点击前绝不发起任何模型请求；
 *   点击芯片立即发送（问答进行中也可点击重发，底层接缝自动中止旧流并让位最新令牌）；
 *   手动输入发送在回答进行中暂时锁定输入框与发送钮。
 * - 多轮上下文只上传经 buildAstrologyQaHistory 清洗的 user/assistant 文本（剔除 blocked 安全话术与空白），
 *   不上传盘面 JSON；服务端按原始生辰实时重算盘面作为唯一事实源。
 * - 引用片可点击：模块引用定位生活模块；ref（angle/point/ruler/pattern）优先平滑定位 [data-ref-key] 对应卡，
 *   找不到对应卡再回退星盘轮星体高亮（移动端先关抽屉再定位）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { MessageCircleQuestion, SendHorizontal, Square, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { AstrologyChartFacts, PlanetBody } from '@/lib/astrology/chart-facts';
import { analyzeChartFacts, type AstrologyChartAnalysis } from '@/lib/astrology/chart-analysis';
import type { ModuleId, ModuleReading } from '@/lib/astrology/interpretation';
import { buildAstrologyGuideQuestions } from '@/lib/astrology/qa-suggestions';
import type { QaCitation } from '@/lib/astrology/qa-events';
import {
  abortAstrologyQaRequest,
  AstrologyQaRequestError,
  astrologyQaErrorMessage,
  buildAstrologyQaHistory,
  requestAstrologyAnswer,
} from '@/lib/astrology/qa-request';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { ASTROLOGY_CTA_GRADIENT_CLASS, AstrologyCtaButton } from './astrology-cta-button';
import { useAstrologyQaQuestionCapacity } from './astrology-qa-capacity';

/** 提问能力口径：次数只由账号可用额度决定 */
type QaCapacity = {
  /** 本报告已提问数（仅用于徽章配色） */
  asked: number;
  /** 可用额度还能问几次；null = 额度未知或管理员免预留（仍按次记录用量，不宣称不限次数） */
  remaining: number | null;
};

/** 徽章文案：额度够就报次数、额度未知或管理员免预留统一说「按次计费」、不够一次就说额度不足（不承诺不限次数） */
function questionBadgeText({ remaining }: QaCapacity): string {
  if (remaining === null) return '按次计费';
  if (remaining <= 0) return '额度不足';
  return `还可问 ${remaining} 次`;
}

/** 徽章配色：额度不足橙色告警，已开问用暖色，未开问用靛蓝 */
function questionBadgeClass({ asked, remaining }: QaCapacity): string {
  if (remaining !== null && remaining <= 0) {
    return 'bg-amber-100/80 text-amber-700 dark:bg-amber-400/[0.15] dark:text-amber-300';
  }
  if (asked > 0) {
    return 'bg-amber-100/80 text-amber-700 dark:bg-amber-400/[0.15] dark:text-amber-300';
  }
  return 'bg-indigo-100/80 text-indigo-600 dark:bg-indigo-400/[0.12] dark:text-indigo-300';
}

interface QaMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  kind?: 'answer' | 'blocked';
  citations?: QaCitation[];
}

/** 是否桌面宽度（≥1280px，对应 xl 断点；决定内联面板还是底部抽屉） */
function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return isDesktop;
}

export type AstrologyQaEntryProps = {
  facts: AstrologyChartFacts;
  analysis?: AstrologyChartAnalysis | null;
  modules: ModuleReading[];
  onLocateBody: (body: PlanetBody | null) => void;
  onLocateModule: (id: ModuleId) => void;
};

export function AstrologyQaEntry({
  facts,
  analysis: analysisProp,
  modules,
  onLocateBody,
  onLocateModule,
}: AstrologyQaEntryProps) {
  const [open, setOpen] = useState(false);
  const isDesktop = useIsDesktop();
  const entryRef = useRef<HTMLButtonElement>(null);
  const topic = useDestinyWorkspaceStore((s) => s.astrology.formData.topic || null);

  /** 结构分析兜底：store / props 均未给时本地同步重算（纯函数、不发起网络） */
  const analysis = useMemo(
    () => analysisProp || analyzeChartFacts(facts),
    [analysisProp, facts]
  );
  /** 3 条动态追问芯片：基于本盘结构、关注主题与本周行运确定性生成 */
  const guideQuestions = useMemo(
    () => buildAstrologyGuideQuestions(facts, analysis, topic),
    [facts, analysis, topic]
  );

  const [messages, setMessages] = useState<QaMessage[]>([]);
  const [pending, setPending] = useState(false);
  /** 流式正文（等待气泡内逐字浮现）：终帧到达即被完整回答替换 */
  const [streaming, setStreaming] = useState('');
  const idRef = useRef(0);
  /** 本地单调递增序号：配合组件级 latest 判定，被取代的旧请求即使随后 reject 也不会覆盖新提问 */
  const seqRef = useRef(0);
  const latestSeqRef = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      abortAstrologyQaRequest();
    };
  }, []);

  /** 镜像最新消息列表，供同步点击瞬间（React 尚未 flush 重渲染）计算干净 history */
  const messagesRef = useRef<QaMessage[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const asked = messages.filter((m) => m.role === 'user').length;
  const capacity: QaCapacity = { asked, remaining: useAstrologyQaQuestionCapacity(asked) };

  /** 发送提问：fromGuide=true（芯片）允许在 pending 中重发并取代旧请求；手动输入仅在非 pending 时发出 */
  const send = (text: string, fromGuide = false) => { // qa-mutate-ignore: 所有调用点均显式传入 fromGuide 布尔值，默认参数不会被读取
    const q = text.trim();
    if (!q || (!fromGuide && pending)) return; // qa-mutate-ignore: QaConversation.sendDraft 已在调用侧拦截空白输入与 pending，本行为防御性双保险
    const history = buildAstrologyQaHistory(messagesRef.current);
    const userMsg: QaMessage = { id: ++idRef.current, role: 'user', text: q };
    const nextMessages = [...messagesRef.current, userMsg];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    setPending(true);
    setStreaming('');
    const seq = ++seqRef.current;
    latestSeqRef.current = seq;

    requestAstrologyAnswer(q, history, {
      onDelta: (delta) => {
        if (!aliveRef.current || seq !== latestSeqRef.current) return;
        setStreaming((prev) => prev + delta);
      },
    })
      .then((answer) => {
        if (!aliveRef.current || seq !== latestSeqRef.current) return;
        const next = [
          ...messagesRef.current,
          { id: ++idRef.current, role: 'assistant' as const, text: answer.text, kind: answer.kind, citations: answer.citations },
        ];
        messagesRef.current = next;
        setMessages(next);
        setPending(false);
        setStreaming('');
      })
      .catch((error) => {
        if (!aliveRef.current || seq !== latestSeqRef.current) return;
        // 失败也要解开输入锁；被新提问取代的 aborted 不另插错误气泡
        if (!(error instanceof AstrologyQaRequestError && error.kind === 'aborted')) {
          const next = [...messagesRef.current, { id: ++idRef.current, role: 'assistant' as const, text: astrologyQaErrorMessage(error) }];
          messagesRef.current = next;
          setMessages(next);
        }
        setPending(false);
        setStreaming('');
      });
  };

  /** 关闭内联面板后焦点返回触发按钮（抽屉由 Dialog 自带焦点归还） */
  const closeInline = () => {
    setOpen(false);
    entryRef.current?.focus();
  };

  /** 停止当前流式回答：保留已输出文字为普通回答，清理流式缓冲并中止底层请求，不弹错误气泡 */
  const stop = () => {
    const partial = streaming;
    if (partial.trim()) {
      const next = [...messagesRef.current, { id: ++idRef.current, role: 'assistant' as const, text: partial, kind: 'answer' as const }];
      messagesRef.current = next;
      setMessages(next);
    }
    setStreaming('');
    // 主动递增序号使随后 abort 引起的迟到 reject/resolve 被忽略；同时立即解锁 pending（兼容挂起的流）
    latestSeqRef.current = seqRef.current + 1;
    seqRef.current = latestSeqRef.current;
    setPending(false);
    abortAstrologyQaRequest();
  };

  const conversationProps = {
    messages,
    pending,
    streaming,
    capacity,
    guideQuestions,
    onSend: send,
    onLocateBody,
    onLocateModule,
    onStop: stop,
  };

  return (
    <section
      data-testid="astrology-qa-section"
      aria-label="AI 星语问答"
      className={cn(
        'relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs transition-all duration-300 dark:border-white/10 dark:bg-[#0D1226] dark:shadow-[inset_0_1px_0_rgba(196,181,253,0.10)]',
        open && isDesktop ? 'p-0' : 'p-5',
        open && isDesktop && 'xl:h-[540px] xl:max-h-[calc(100dvh-140px)] xl:flex xl:flex-col xl:flex-none'
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-6 top-0 hidden h-px bg-gradient-to-r from-transparent via-indigo-300/40 to-transparent dark:block"
      />

      {open && isDesktop ? (
        <div id="astro-qa-conversation" className="flex min-h-0 flex-1 flex-col">
          <QaConversation {...conversationProps} onRequestClose={closeInline} />
        </div>
      ) : (
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageCircleQuestion
                className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-300 dark:drop-shadow-[0_0_6px_rgba(165,180,252,0.55)]"
                strokeWidth={1.9}
              />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">AI 星语问答</h3>
            </div>
            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold', questionBadgeClass(capacity))}>
              {questionBadgeText(capacity)}
            </span>
          </div>
          <p className="mt-2.5 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
            带着你的星盘提问，回答只引用盘面已确认事实，每次提问消耗一次问答额度。
          </p>
          <button
            ref={entryRef}
            type="button"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls={open ? 'astro-qa-conversation' : undefined}
            aria-haspopup={isDesktop ? undefined : 'dialog'}
            className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-indigo-300/60 text-sm font-semibold text-indigo-600 transition-colors hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent dark:border-indigo-300/30 dark:text-indigo-200 dark:hover:bg-indigo-400/10"
          >
            {asked > 0 ? '继续提问' : '开始提问'}
          </button>
        </div>
      )}

      {!isDesktop && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            contentAnimation="none"
            overlayClassName="bg-slate-950/50 backdrop-blur-md"
            className={cn(
              'inset-x-0 bottom-0 top-auto flex max-h-[82vh] w-full max-w-none translate-x-0 translate-y-0 flex-col',
              'rounded-t-[28px] border border-white/60 p-0 pb-[env(safe-area-inset-bottom)]',
              'bg-white/95 backdrop-blur-2xl backdrop-saturate-150 dark:border-white/10 dark:bg-[#0D1226]/[0.92]',
              'data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom'
            )}
          >
            <DialogTitle className="sr-only">AI 星语问答</DialogTitle>
            <DialogDescription className="sr-only">
              围绕当前星盘报告提问，回答只引用已确认事实，每次提问按账号额度计费。
            </DialogDescription>
            <div id="astro-qa-conversation" className="min-h-0 flex-1">
              <QaConversation {...conversationProps} onRequestClose={() => setOpen(false)} />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

/* ---------- 对话体（桌面内联与移动抽屉共用；状态由入口层托管） ---------- */

function QaConversation({
  messages,
  pending,
  streaming,
  capacity,
  guideQuestions,
  onSend,
  onLocateBody,
  onLocateModule,
  onRequestClose,
  onStop,
}: {
  messages: QaMessage[];
  pending: boolean;
  streaming: string;
  capacity: QaCapacity;
  guideQuestions: string[];
  onSend: (text: string, fromGuide?: boolean) => void;
  onLocateBody: (body: PlanetBody | null) => void;
  onLocateModule: (id: ModuleId) => void;
  onRequestClose: () => void;
  onStop: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'end' });
  }, [messages, pending, streaming, reduceMotion]);

  const sendDraft = () => {
    if (!draft.trim() || pending) return;
    onSend(draft, false);
    setDraft('');
  };

  /** 引用片点击：moduleId → 模块卡；ref 优先定位 [data-ref-key] 结构卡，找不到再回退星盘轮星体 */
  const followCitation = (c: QaCitation) => {
    const refKey = c.ref ?? (c.refKey && !c.refKey.startsWith('module:') ? c.refKey : undefined);
    if (!c.moduleId && !refKey && (c.body === undefined || c.body === null)) return;
    onRequestClose();
    setTimeout(() => {
      if (c.moduleId) {
        onLocateModule(c.moduleId);
        return;
      }
      if (refKey) {
        // 排除主轴下方的「依据」小胶囊按钮（data-ref-chip），只认详情卡/正文锚点，避免滚回首屏顶部胶囊
        const candidates = Array.from(
          document.querySelectorAll<HTMLElement>(`[data-ref-key="${CSS.escape(refKey)}"]`)
        ).filter((el) => el.getAttribute('data-ref-chip') !== 'true' && !(el.tagName === 'BUTTON' && el.classList.contains('rounded-full')));
        const target = candidates[0];
        if (target) {
          target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
          return;
        }
      }
      if (c.body !== undefined && c.body !== null) {
        onLocateBody(c.body);
      }
    }, 80);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.08]">
        <div className="flex items-center gap-2">
          <MessageCircleQuestion
            className="h-4 w-4 text-indigo-500 dark:text-indigo-300 dark:drop-shadow-[0_0_6px_rgba(165,180,252,0.55)]"
            strokeWidth={1.9}
          />
          <p className="text-sm font-bold text-slate-900 dark:text-white">AI 星语问答</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold', questionBadgeClass(capacity))}>
            {questionBadgeText(capacity)}
          </span>
          <button
            type="button"
            onClick={onRequestClose}
            aria-label="收起星语问答"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-day-muted transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent dark:text-night-faint dark:hover:bg-white/[0.08] dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>
      </div>

      <div
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-label="问答消息"
        className="flex-1 min-h-0 space-y-3 overflow-y-auto px-4 py-3 custom-scrollbar"
      >
        {messages.length === 0 && (
          <p className="text-xs leading-relaxed text-day-muted dark:text-night-faint">
            你的出生资料与盘面事实已在服务端备好，点下方任一问题或直接输入即可开始。每次提问会消耗一次问答额度。
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
                m.role === 'user'
                  ? cn('text-white', ASTROLOGY_CTA_GRADIENT_CLASS)
                  : m.kind === 'blocked'
                    ? 'border border-amber-300/50 bg-amber-50/80 text-amber-800 dark:border-amber-300/25 dark:bg-amber-400/[0.08] dark:text-amber-100'
                    : 'bg-slate-100/90 text-slate-700 dark:bg-white/[0.06] dark:text-slate-200'
              )}
            >
              {m.text.split('\n').map((line, i) => (
                <p key={i} className={i > 0 ? 'mt-1.5' : undefined}>
                  {line}
                </p>
              ))}
              {m.citations && m.citations.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {m.citations.map((c, i) => {
                    const hasRef = Boolean(c.ref || c.refKey);
                    const clickable = c.moduleId !== undefined || hasRef || (c.body !== undefined && c.body !== null);
                    const cls = 'inline-flex items-center rounded-full border px-2.5 text-xs font-medium';
                    return clickable ? (
                      <button
                        key={i}
                        type="button"
                        onClick={() => followCitation(c)}
                        className={cn(
                          cls,
                          'min-h-11 min-w-11 justify-center',
                          m.kind === 'blocked'
                            ? 'border-amber-300/60 text-amber-700 hover:bg-amber-100/70 dark:border-amber-300/30 dark:text-amber-200 dark:hover:bg-amber-400/10'
                            : 'border-indigo-300/50 text-indigo-600 hover:bg-indigo-50 dark:border-indigo-300/25 dark:text-indigo-200 dark:hover:bg-indigo-400/10',
                          'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent'
                        )}
                      >
                        {c.label}
                      </button>
                    ) : (
                      <span
                        key={i}
                        className={cn(cls, 'border-slate-300/50 text-day-muted dark:border-white/[0.12] dark:text-night-faint')}
                      >
                        {c.label}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ))}
        {pending && (
          <div className="flex justify-start">
            <div
              aria-live={streaming ? 'off' : undefined}
              className={cn(
                'max-w-[88%] rounded-2xl px-3.5 py-2.5',
                streaming
                  ? 'bg-slate-100/90 text-sm leading-relaxed text-slate-700 dark:bg-white/[0.06] dark:text-slate-200'
                  : 'flex items-center gap-2 text-xs text-day-muted dark:text-night-faint'
              )}
            >
              {streaming ? (
                streaming.split('\n').map((line, i) => (
                  <p key={i} className={i > 0 ? 'mt-1.5' : undefined}>
                    {line}
                  </p>
                ))
              ) : (
                <>
                  <span aria-hidden className="flex items-center gap-1">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="acw-thinking-dot h-1.5 w-1.5 rounded-full bg-indigo-400 dark:bg-indigo-300/80"
                        style={{ animationDelay: `${i * 0.16}s` }}
                      />
                    ))}
                  </span>
                  星语问答思考中…
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 常驻动态追问芯片：3 条基于本盘与主题生成，问答进行中也可点击重发 */}
      {guideQuestions.length > 0 && (
        <div className="flex flex-col gap-1.5 px-4 pb-3">
          <p className="text-[11px] font-medium text-day-muted dark:text-night-faint">结合这张盘，你可以这样问：</p>
          <div className="flex flex-wrap gap-1.5">
            {guideQuestions.slice(0, 3).map((q) => (
              <button
                key={q}
                type="button"
                data-testid="qa-guide-chip"
                onClick={() => onSend(q, true)}
                className="inline-flex min-h-11 min-w-11 max-w-full items-center rounded-xl border border-indigo-100/80 bg-indigo-50/40 px-3 py-2 text-left text-xs leading-relaxed text-indigo-700 transition-colors hover:bg-indigo-100/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent dark:border-indigo-300/20 dark:bg-white/[0.04] dark:text-indigo-200 dark:hover:bg-indigo-400/10"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}

      <form
        className="flex shrink-0 items-center gap-2 border-t border-slate-100 px-3 py-2.5 dark:border-white/[0.08]"
        onSubmit={(e) => {
          e.preventDefault();
          sendDraft();
        }}
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="问一个关于你星盘的问题…"
          aria-label="星语问答输入框"
          maxLength={200}
          disabled={pending}
          className="h-11 min-w-0 flex-1 rounded-full border border-slate-200/90 bg-white/70 px-4 text-base text-slate-800 placeholder:text-day-muted focus:outline-none focus:ring-2 focus:ring-indigo-400/40 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm dark:border-white/[0.12] dark:bg-white/[0.05] dark:text-slate-100 dark:placeholder:text-night-faint"
        />
        {pending ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="停止星语问答"
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40 dark:border-white/25 dark:bg-white/10 dark:text-white"
          >
            <Square className="h-3.5 w-3.5" />
            停止
          </button>
        ) : (
          <AstrologyCtaButton
            type="submit"
            size="icon"
            disabled={!draft.trim()}
            aria-label="发送问题"
            className="h-11 min-h-11 w-11 min-w-11 shrink-0"
          >
            <SendHorizontal className="h-4 w-4" strokeWidth={2.2} />
          </AstrologyCtaButton>
        )}
      </form>
    </div>
  );
}
