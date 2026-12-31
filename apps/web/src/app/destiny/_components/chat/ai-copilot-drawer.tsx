'use client';

import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import type { DestinyReport } from '../types';
import { Button } from '@/components/ui/button';
import { DestinyCopilotDrawer } from '@/components/destiny/destiny-copilot-drawer';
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
    { key: 'career', label: `${year}年事业`, question: `结合本命盘与该年所在的大运，${year}年我的事业和工作重点适合怎么安排？`, focus: { year } },
    { key: 'love', label: '感情相处', question: '结合我的日支与十神特点，我在亲密关系里容易怎样相处，可以多做哪些具体的事？' },
    { key: 'wealth', label: '收支规划', question: '结合我的财星与比劫特点，我在日常收支、储蓄和人情开销上要注意什么？' },
    { key: 'health', label: '作息精力', question: '结合我的五行偏性与身强弱，我平时怎样安排作息和节奏更容易保持精力？' },
  ];
}

export function reportSessionKey(report: DestinyReport) {
  const pillars = report.pillars.map((p) => `${p.label}:${p.stem}${p.branch}`).join('|');
  const elements = report.elements.map((e) => `${e.key}:${e.value}`).join('|');
  const lifeDimensions =
    report.lifeDimensions?.map((item) => `${item.key}:${item.level}`).join('|') || '';
  const tenGodDomains =
    report.tenGodDomains?.map((item) => `${item.key}:${item.value}`).join('|') || '';
  return `${report.profile.genderLabel}|${report.profile.birthText}|${report.profile.locationText}|${pillars}|${elements}|${lifeDimensions}|${tenGodDomains}|bazi-local-v2`;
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
  // 年份跟随报告的首个流年（农历年），公历跨年后与报告仍一致
  const reportYear = report?.timeline?.[0]?.year;
  const quickAsks = useMemo<Array<{ key: string; label: string; question: string; focus?: QueuedQuestion['focus'] }>>(
    () =>
      compatRelationType
        ? buildCompatQuickAsks(compatRelationType)
        : buildQuickAsks(typeof reportYear === 'number' ? reportYear : new Date().getFullYear()),
    [compatRelationType, reportYear]
  );

  const contextBadges = useMemo(() => {
    if (compatConfig) {
      const tags: string[] = [];
      if (compatConfig.relationType) tags.push(`关系类型：${compatConfig.relationType}`);
      for (const t of compatConfig.focusTags) {
        const trimmedTag = (t || '').trim();
        if (trimmedTag.length !== 0) tags.push(trimmedTag);
      }
      return tags;
    }
    if (!report) return [];
    const badges: string[] = [];
    const gender = report.profile ? report.profile.genderLabel : '';
    if (gender) badges.push(gender);
    for (const p of report.pillars) {
      const stem = (p.stem || '').trim();
      const branch = (p.branch || '').trim();
      const gz = `${stem}${branch}`.trim();
      if (gz.length !== 0) badges.push(`${p.label} ${gz}`.trim());
    }
    if (focusDecade) {
      if (focusDecade.label) badges.push(focusDecade.label);
    }
    return badges.filter((b) => b.trim().length !== 0);
  }, [compatConfig, report, focusDecade]);

  const contextSummaryText = contextBadges.length !== 0 || summary.length !== 0 ? briefSummary : '';

  return (
    <DestinyCopilotDrawer
      open={open}
      onOpenChange={onOpenChange}
      testId="destiny-copilot-drawer"
      closeLabel="关闭追问抽屉"
      title="命理顾问追问"
      subtitle={!contextSummaryText ? '已结合当前报告，可针对盘面直接提问' : undefined}
      contextSummary={contextSummaryText}
      contextBadges={contextBadges}
      contextDetailText={summary}
      contextExtra={focusDecade ? (
        <div className="mt-2 inline-flex max-w-full items-center gap-1 rounded-full border border-[#5D7CFA]/25 bg-[#5D7CFA]/10 px-2 py-0.5 text-xs font-semibold text-[#5D7CFA] dark:text-[#9BADFF]">
          <span className="shrink-0">聚焦</span>
          <span className="truncate">{focusDecade.label}</span>
        </div>
      ) : null}
      toolbar={
        <div className="mt-1 flex flex-wrap gap-2">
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
                  focus: item.focus,
                })
              }
              className={cn(
                'h-11 min-h-[44px] rounded-full px-3 text-xs font-semibold',
                'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50',
                'dark:border-white/10 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              )}
            >
              {item.label}
            </Button>
          ))}
        </div>
      }
    >
      <AICoPilotConversation
        report={report}
        sessionKey={sessionKey}
        compatConfig={compatConfig}
        focusDecadeName={focusDecade?.decadeName}
        queuedQuestion={queuedQuestion}
        onQueuedQuestionHandled={(id) => {
          onQueuedQuestionHandled?.(id);
          setLocalQueuedQuestion(null);
        }}
        externalDraft={externalDraft}
        onExternalDraftHandled={onExternalDraftHandled}
        onExternalDraftSent={onExternalDraftSent}
        onSendingChange={setSending}
        className="min-h-0 flex-1"
      />
    </DestinyCopilotDrawer>
  );
}
