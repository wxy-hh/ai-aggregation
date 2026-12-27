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
  const reduceMotion = useReducedMotion();

  const summary = useMemo(
    () => (compatConfig ? buildCompatDrawerSummary(compatConfig) : report ? buildCopilotContext(report) : ''),
    [compatConfig, report]
  );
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
                className="absolute inset-0 bg-slate-900/[0.22]"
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
                  'absolute inset-y-0 right-0 flex w-[min(560px,calc(100vw-2rem))] max-w-[560px] flex-col',
                  'border-l border-slate-200/80 bg-[#f8fafc] shadow-[-24px_0_64px_-36px_rgba(15,23,42,0.38)]',
                  'dark:border-white/10 dark:bg-slate-950',
                  'transform-gpu will-change-transform'
                )}
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={panelTransition}
              >
                <div className="flex h-full min-h-0 flex-col overflow-hidden">
                  <div className="border-b border-slate-200/60 bg-[#f8fafc] px-4 py-4 dark:border-white/10 dark:bg-slate-950">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div
                          id="copilot-drawer-title"
                          className="text-sm font-extrabold text-slate-900 dark:text-slate-100"
                        >
                          命理顾问追问
                        </div>
                        <div className="mt-1 break-words pr-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                          {summary}
                        </div>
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
