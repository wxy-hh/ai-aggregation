'use client';

import { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DestinyReport } from '../types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  AICoPilotConversation,
  buildCopilotContext,
  type ExternalDraft,
  type QueuedQuestion,
} from './ai-copilot-conversation';
import type { DestinyCopilotDecadeFocus } from './destiny-copilot-types';
import {
  buildCompatDrawerSummary,
  buildCompatQuickAsks,
  buildCompatSessionKey,
  type CompatibilityCopilotConfig,
} from './compat-copilot-config';

function buildQuickAsks(year: number) {
  return [
    { key: 'overview', label: '性格底色', question: '结合我的四柱和身强弱，我的性格里最核心的优势和容易卡住自己的地方是什么？' },
    { key: 'career', label: `${year}年事业`, question: `结合本命盘与当前大运，${year}年我的事业和工作重点适合怎么安排？` },
    { key: 'love', label: '感情相处', question: '结合我的日支与十神特点，我在亲密关系里容易怎样相处，可以多做哪些具体的事？' },
    { key: 'wealth', label: '收支规划', question: '结合我的财星与比劫特点，我在日常收支、储蓄和人情开销上要注意什么？' },
    { key: 'health', label: '作息精力', question: '结合我的五行偏性与身强弱，我平时怎样安排作息和节奏更容易保持精力？' },
  ];
}

const PANEL_EASE = [0.32, 0.72, 0, 1] as const;

function reportSessionKey(report: DestinyReport) {
  const pillars = report.pillars.map((p) => `${p.label}:${p.stem}${p.branch}`).join('|');
  const elements = report.elements.map((e) => `${e.key}:${e.value}`).join('|');
  const lifeDimensions =
    report.lifeDimensions?.map((item) => `${item.key}:${item.level}`).join('|') || '';
  const tenGodDomains =
    report.tenGodDomains?.map((item) => `${item.key}:${item.value}`).join('|') || '';
  return `${report.profile.birthText}|${report.profile.locationText}|${pillars}|${elements}|${lifeDimensions}|${tenGodDomains}|bazi-local-v2`;
}

export function AICoPilotDrawer({
  open,
  onOpenChange,
  report,
  focusDecade = null,
  queuedQuestion: queuedQuestionProp = null,
  onQueuedQuestionHandled,
  externalDraft = null,
  onExternalDraftHandled,
  onExternalDraftSent,
  compatConfig = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: DestinyReport | null;
  /** 从十年大运弹层进入时，展示聚焦步运 */
  focusDecade?: DestinyCopilotDecadeFocus | null;
  queuedQuestion?: QueuedQuestion | null;
  onQueuedQuestionHandled?: (id: number) => void;
  /** 外部预填草稿：仅入输入框，绝不自动发送 */
  externalDraft?: ExternalDraft | null;
  onExternalDraftHandled?: (id: string) => void;
  /** 外部预填草稿内容发送成功后触发 */
  onExternalDraftSent?: (id: string) => void;
  compatConfig?: CompatibilityCopilotConfig | null;
}) {
  const [localQueuedQuestion, setLocalQueuedQuestion] = useState<QueuedQuestion | null>(null);
  const queuedQuestion = queuedQuestionProp ?? localQueuedQuestion;
  const [sending, setSending] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const reduceMotion = useReducedMotion();

  const summary = useMemo(
    () => (compatConfig ? buildCompatDrawerSummary(compatConfig) : report ? buildCopilotContext(report) : ''),
    [compatConfig, report]
  );
  const briefSummary = useMemo(() => {
    if (compatConfig) return summary;
    if (report?.pillars?.length) {
      const gz = report.pillars.map((p) => `${p.stem}${p.branch}`).join(' ');
      return `已带入：${report.profile.genderLabel} · ${gz}`;
    }
    return compatConfig ? '已带入：双方合盘信息' : '已结合当前报告';
  }, [report, compatConfig, summary]);
  const sessionKey = useMemo(
    () => (compatConfig ? buildCompatSessionKey(compatConfig) : report ? reportSessionKey(report) : 'empty'),
    [compatConfig, report]
  );
  const compatRelationType = compatConfig?.relationType;
  const quickAsks = useMemo(
    () =>
      compatRelationType
        ? buildCompatQuickAsks(compatRelationType)
        : buildQuickAsks(new Date().getFullYear()),
    [compatRelationType]
  );

  const overlayTransition = reduceMotion
    ? { duration: 0.01 }
    : { duration: 0.28, ease: PANEL_EASE };

  const panelTransition = reduceMotion
    ? { duration: 0.01 }
    : { type: 'spring' as const, damping: 36, stiffness: 420, mass: 0.82, restDelta: 0.001 };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        forceMount
        showClose={false}
        hideOverlay
        contentAnimation="none"
        className={cn(
          'fixed inset-0 z-50 max-w-none translate-x-0 translate-y-0',
          'border-0 bg-transparent p-0 shadow-none',
          'grid-cols-1 gap-0 rounded-none',
          'pointer-events-none data-[state=open]:pointer-events-auto'
        )}
      >
        <DialogTitle className="sr-only">命理顾问追问</DialogTitle>
        <DialogDescription className="sr-only">根据当前测算报告进行多轮追问。</DialogDescription>

        <AnimatePresence>
          {open ? (
            <div key="copilot-layer" className="pointer-events-auto fixed inset-0 z-50">
              <motion.button
                type="button"
                aria-label="关闭追问面板"
                className="absolute inset-0 bg-slate-950/50 backdrop-blur-md"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={overlayTransition}
                onClick={() => onOpenChange(false)}
              />

              <motion.div
                role="dialog"
                data-testid="destiny-copilot-drawer"
                aria-modal="true"
                aria-labelledby="copilot-drawer-title"
                className={cn(
                  // <lg 底部上滑抽屉（对齐 DESIGN §8.4）；lg: 起右侧抽屉
                  'flex flex-col bg-white/95 dark:bg-[#0D1226]/95',
                  'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:!top-auto max-lg:h-[85dvh] max-lg:max-h-[85dvh] max-lg:w-full max-lg:max-w-none max-lg:rounded-t-[28px] max-lg:rounded-b-none max-lg:border-t max-lg:border-slate-200/80 max-lg:pb-[env(safe-area-inset-bottom)] max-lg:shadow-[0_-24px_64px_-36px_rgba(15,23,42,0.38)]',
                  'lg:absolute lg:inset-y-0 lg:bottom-auto lg:left-auto lg:right-0 lg:h-full lg:w-[min(560px,calc(100vw-2rem))] lg:max-w-[560px] lg:rounded-none lg:rounded-l-[24px] lg:border-l lg:border-slate-200/80 lg:dark:border-white/10',
                  'transform-gpu will-change-transform'
                )}
                initial={{ opacity: 0, y: reduceMotion ? 0 : 32 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduceMotion ? 0 : 32 }}
                transition={panelTransition}
              >
                <div className="flex h-full min-h-0 flex-col overflow-hidden">
                  <div className="border-b border-slate-200/60 bg-white/80 px-4 py-4 dark:border-white/10 dark:bg-[#0D1226]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div
                          id="copilot-drawer-title"
                          className="text-sm font-extrabold text-slate-900 dark:text-slate-100"
                        >
                          命理顾问追问
                        </div>
                        {summary ? (
                          <div className="mt-1 pr-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="min-w-0 flex-1 truncate" data-testid="copilot-brief-summary">
                                {briefSummary}
                              </span>
                              <button
                                type="button"
                                aria-expanded={summaryOpen}
                                onClick={() => setSummaryOpen((v) => !v)}
                                className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-[#4969E9] hover:bg-indigo-50 dark:text-[#9BADFF] dark:hover:bg-white/10"
                              >
                                {summaryOpen ? '收起详情' : '详情'}
                                <span aria-hidden>{summaryOpen ? '▴' : '▾'}</span>
                              </button>
                            </div>
                            {summaryOpen ? (
                              <p className="mt-1 break-words rounded-xl bg-slate-50 p-2 text-xs leading-relaxed text-slate-600 dark:bg-white/[0.04] dark:text-slate-300">
                                {summary}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <div className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                            已结合当前报告，可针对盘面直接提问
                          </div>
                        )}
                        {focusDecade ? (
                          <div className="mt-2 inline-flex max-w-full items-center gap-1 rounded-full border border-[#5D7CFA]/25 bg-[#5D7CFA]/10 px-2 py-0.5 text-[10px] font-bold text-[#5D7CFA] dark:text-[#9BADFF]">
                            <span className="shrink-0">聚焦</span>
                            <span className="truncate">{focusDecade.label}</span>
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label="关闭追问抽屉"
                        onClick={() => onOpenChange(false)}
                        className={cn(
                          'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400/90 transition-colors duration-200',
                          'hover:bg-slate-100/80 hover:text-slate-600',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4969E9]/25',
                          'dark:hover:bg-slate-800/80 dark:hover:text-slate-200'
                        )}
                      >
                        <X className="h-5 w-5" />
                        <span className="sr-only">关闭</span>
                      </button>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2">
                      {quickAsks.map((item, idx) => (
                        <Button
                          key={item.key}
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={sending}
                          onClick={() =>
                            setLocalQueuedQuestion({
                              id: Date.now() + idx,
                              text: item.question,
                            })
                          }
                          className={cn(
                            'h-11 min-h-[44px] rounded-full px-3 text-xs font-bold',
                            'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50',
                            'dark:border-white/10 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                          )}
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <AICoPilotConversation
                    report={report}
                    sessionKey={sessionKey}
                    compatConfig={compatConfig}
                    focusDecadeName={focusDecade?.decadeName}
                    queuedQuestion={queuedQuestion}
                    onQueuedQuestionHandled={(id) => {
                      onQueuedQuestionHandled?.(id);
                      setLocalQueuedQuestion((current) => (current?.id === id ? null : current));
                    }}
                    externalDraft={externalDraft}
                    onExternalDraftHandled={onExternalDraftHandled}
                    onExternalDraftSent={onExternalDraftSent}
                    onSendingChange={setSending}
                    className="min-h-0 flex-1"
                  />
                </div>
              </motion.div>
            </div>
          ) : null}
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}
