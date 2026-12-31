'use client';

import React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { GlassCard } from './glass-card';
import {
  DestinyResultHeader,
  destinySecondaryBtnClass,
} from './destiny-result-header';
import type {
  DestinyReport,
  DestinyStreamStatus,
  PartialDestinyReport,
} from '../types';
import type { DestinyModuleKey } from './left-nav';
import { AICoPilotDrawer } from '../chat/ai-copilot-drawer';
import {
  buildDecadeFortuneAskQuestion,
  type DestinyCopilotLaunch,
} from '../chat/destiny-copilot-types';
import type { ExternalDraft } from '../chat/ai-copilot-conversation';
import { ReportRightRail } from '../reports/report-right-rail';
import { ChartCenterPanel } from '../visualization/chart-center-panel';
import { BaziShareEntry } from '../share/bazi-share-entry';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { HeartHandshake, PanelRightOpen } from 'lucide-react';
import { ProfileSubtitle } from './profile-subtitle';

export function DestinyShell({
  report,
  partialReport,
  streaming = false,
  streamStatus = null,
  streamError = null,
  activeModule = 'bazi',
  title = '命理格局精批',
  subtitleTag = '专业分析视图',
  onModuleChange,
  onRecalculate,
  onStartCompatibility,
  hasExistingCompatibility = false,
  onViewExistingCompatibility,
  existingCompatibilityLabel,
}: {
  report: DestinyReport | null;
  partialReport?: PartialDestinyReport | null;
  streaming?: boolean;
  streamStatus?: DestinyStreamStatus | null;
  streamError?: string | null;
  activeModule?: DestinyModuleKey;
  title?: string;
  subtitleTag?: string;
  onModuleChange?: (key: DestinyModuleKey) => void;
  onRecalculate?: () => void;
  /** 开启八字合盘（四柱后入口） */
  onStartCompatibility?: () => void;
  /** 是否已有合盘结果可回看 */
  hasExistingCompatibility?: boolean;
  /** 回看已有合盘结果（不重算） */
  onViewExistingCompatibility?: () => void;
  /** 顶栏「查看合盘」按钮文案（含对象名时更清晰） */
  existingCompatibilityLabel?: string;
}) {
  const displayReport = report ?? partialReport ?? null;
  const subtitle = useMemo(() => {
    if (!displayReport?.profile) return '基于真实生辰排盘与本地断语库生成';
    const { name, genderLabel, birthText, locationText } = displayReport.profile;
    const locationClean = locationText?.replace(/\(.*?\)/g, '').trim() || '';
    return `${name} · ${genderLabel} · ${birthText} · ${locationClean}`;
  }, [displayReport]);
  const [isReportDrawerOpen, setIsReportDrawerOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotLaunch, setCopilotLaunch] = useState<DestinyCopilotLaunch>({});

  // 使用 displayReport（report ?? partialReport）使 copilot 在流式传输期间也可用
  const copilotReport = displayReport;
  const canOpenCopilot = Boolean(
    copilotReport?.profile &&
      copilotReport.pillars?.length &&
      copilotReport.elements?.length
  );

  const openCopilot = useCallback((launch: DestinyCopilotLaunch = {}) => {
    setCopilotLaunch(launch);
    setCopilotOpen(true);
  }, []);

  const handleOpenCopilotGeneral = useCallback(() => {
    openCopilot({ focus: null });
  }, [openCopilot]);

  const handleAskDecadeFortune = useCallback(
    (decade: { name: string; startAge: number; endAge: number }) => {
      openCopilot({
        focus: {
          decadeName: decade.name,
          label: `${decade.name}大运 · ${decade.startAge}-${decade.endAge}岁`,
        },
        queuedQuestion: {
          id: Date.now(),
          text: buildDecadeFortuneAskQuestion(decade),
          focus: { decadeName: decade.name },
        },
      });
    },
    [openCopilot]
  );

  const handleAskModule = useCallback(
    (module: 'personality' | 'career' | 'love' | 'wealth' | 'health') => {
      const labelMap = { personality: '性格', career: '事业', love: '感情', wealth: '财运', health: '健康' } as const;
      openCopilot({
        queuedQuestion: {
          id: Date.now(),
          text: `请围绕我命盘的【${labelMap[module]}】这一方面展开，说明主要倾向和我可以多做的一件事。`,
          focus: { module },
        },
      });
    },
    [openCopilot]
  );

  const handleAskYear = useCallback(
    (year: number) => {
      openCopilot({
        queuedQuestion: {
          id: Date.now(),
          text: `请结合本命盘与该年所在的大运，讲一讲 ${year} 年的主题和安排建议。`,
          focus: { year },
        },
      });
    },
    [openCopilot]
  );

  return (
    <div className="relative h-full min-h-0 w-full">
      <div className="flex h-full min-h-0 w-full gap-3 sm:gap-4 px-3 sm:px-4 lg:gap-6 lg:px-6">
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* 整体滚动容器：标题、吸附导航、内容一起滚动，导航在滚动时吸附顶部 */}
          <div className="flex h-full min-h-0 flex-col overflow-y-auto pr-1 custom-scrollbar">
            <DestinyResultHeader
              title={title}
              moduleBadge={subtitleTag}
              tone="blue"
              subtitle={<ProfileSubtitle text={subtitle} />}
              onRecalculate={onRecalculate}
              recalculateLabel="修改生辰"
              recalculateVariant="outline"
              leadingActions={
                <>
                  {/* 分享入口：仅在完整报告就绪后可点（流式中不展示） */}
                  {report && activeModule === 'bazi' ? <BaziShareEntry report={report} /> : null}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsReportDrawerOpen(true)}
                    className={cn(destinySecondaryBtnClass, 'lg:hidden')}
                  >
                    <PanelRightOpen className="mr-2 h-4 w-4" />
                    深度报告
                  </Button>
                </>
              }
              trailingActions={
                activeModule === 'bazi' &&
                hasExistingCompatibility &&
                onViewExistingCompatibility ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onViewExistingCompatibility}
                    className={cn(
                      destinySecondaryBtnClass,
                      'gap-1.5 text-blue-600 dark:text-blue-400'
                    )}
                  >
                    <HeartHandshake className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="sm:hidden">合盘</span>
                    <span className="hidden sm:inline">
                      {existingCompatibilityLabel?.trim() || '查看合盘'}
                    </span>
                  </Button>
                ) : null
              }
            />

            {displayReport ? (
              <>
                {/* 
                  锚点导航（区块跳转）暂时禁用：
                  你觉得放在当前吸顶位置不协调，先注释掉，后续需要再打开。
                */}
                {/*
                <ChartSectionNav
                  report={displayReport}
                  className={cn(
                    'sticky top-0 z-10 shrink-0 mb-2 -mx-1 rounded-2xl border px-2 py-2',
                    'border-slate-200/70 bg-white/75 shadow-[0_4px_20px_-12px_rgba(15,23,42,0.25)] backdrop-blur-xl',
                    'dark:border-white/10 dark:bg-slate-950/70 dark:shadow-[0_8px_24px_-16px_rgba(2,6,23,0.6)]'
                  )}
                />
                */}
                <ChartCenterPanel
                  report={displayReport}
                  streaming={streaming}
                  onAskDecadeFortune={handleAskDecadeFortune}
                  onStartCompatibility={
                    activeModule === 'bazi' ? onStartCompatibility : undefined
                  }
                  hasExistingCompatibility={
                    activeModule === 'bazi' ? hasExistingCompatibility : false
                  }
                  onViewExistingCompatibility={
                    activeModule === 'bazi' ? onViewExistingCompatibility : undefined
                  }
                  className="mt-3 sm:mt-4"
                />
              </>
            ) : (
              <GlassCard className="flex min-h-[320px] flex-1 items-center justify-center p-8">
                <div className="text-center">
                  <div className="font-heading text-xl font-bold text-slate-900 dark:text-slate-100">
                    等待开始测算
                  </div>
                  <p className="mt-2 text-sm text-slate-500 dark:text-slate-300">
                    请先填写生辰信息，本地排盘与断语库将为你生成完整命理解读。
                  </p>
                </div>
              </GlassCard>
            )}
          </div>
        </section>

        <aside
          data-testid="destiny-right-rail"
          aria-hidden={copilotOpen ? true : undefined}
          inert={copilotOpen}
          className={cn(
            'hidden min-h-0 w-[380px] shrink-0 transition-opacity duration-200 lg:flex',
            copilotOpen && 'invisible pointer-events-none opacity-0'
          )}
        >
          <GlassCard className="h-full w-full p-4">
            {displayReport ? (
              <ReportRightRail
                report={displayReport}
                streaming={streaming}
                streamError={streamError}
                onOpenCopilot={handleOpenCopilotGeneral}
                onAskModule={handleAskModule}
                onAskYear={handleAskYear}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-300">
                完成测算后可查看深度报告
              </div>
            )}
          </GlassCard>
        </aside>
      </div>

      <Dialog open={isReportDrawerOpen} onOpenChange={setIsReportDrawerOpen}>
        <DialogContent
          className={cn(
            'inset-x-0 bottom-0 top-auto w-full max-w-none translate-x-0 translate-y-0',
            'rounded-t-[24px] sm:rounded-t-[32px] rounded-b-none border border-white/60 p-0 pb-[env(safe-area-inset-bottom)]',
            'bg-white/80 backdrop-blur-2xl backdrop-saturate-150',
            'shadow-[0_30px_60px_-20px_rgba(15,23,42,0.25),0_10px_30px_-15px_rgba(59,130,246,0.15),inset_0_1px_0_0_rgba(255,255,255,0.1)]',
            'data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom',
            'dark:border-white/10 dark:bg-slate-900/85'
          )}
        >
          <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/30 dark:bg-white/10" aria-hidden />
          <div className="border-b border-slate-200/50 px-4 py-4 sm:px-6 dark:border-white/10">
            <DialogTitle className="text-left font-heading text-base font-semibold text-slate-900 dark:text-white">
              深度报告
            </DialogTitle>
            <DialogDescription className="mt-2 text-left text-sm text-slate-500 dark:text-slate-400">
              查看测算报告、流年趋势和 AI 追问
            </DialogDescription>
          </div>
          <div className="max-h-[78vh] overflow-y-auto custom-scrollbar px-3 sm:px-4 py-3 sm:py-4">
            <GlassCard variant="compact" className="w-full p-3 sm:p-4">
              {displayReport ? (
                <ReportRightRail
                  report={displayReport}
                  streaming={streaming}
                  streamError={streamError}
                  onOpenCopilot={handleOpenCopilotGeneral}
                  onAskModule={handleAskModule}
                  onAskYear={handleAskYear}
                />
              ) : (
                <div className="flex min-h-48 items-center justify-center text-sm text-slate-500 dark:text-slate-300">
                  完成测算后可查看深度报告
                </div>
              )}
            </GlassCard>
          </div>
        </DialogContent>
      </Dialog>

      {canOpenCopilot && copilotReport ? (
        <AICoPilotDrawer
          open={copilotOpen}
          onOpenChange={(nextOpen) => {
            setCopilotOpen(nextOpen);
            if (!nextOpen) setCopilotLaunch({});
          }}
          report={copilotReport as DestinyReport}
          focusDecade={copilotLaunch.focus ?? null}
          queuedQuestion={copilotLaunch.queuedQuestion ?? null}
          onQueuedQuestionHandled={() => {
            setCopilotLaunch((current) => ({ ...current, queuedQuestion: null }));
          }}
          externalDraft={copilotLaunch.externalDraft ?? null}
          onExternalDraftHandled={(id) => {
            setCopilotLaunch((current) =>
              current.externalDraft?.id === id ? { ...current, externalDraft: null } : current
            );
          }}
        />
      ) : null}
    </div>
  );
}
