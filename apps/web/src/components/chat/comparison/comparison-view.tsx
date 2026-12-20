'use client';

/**
 * 比较视图容器 — 并行对比模式的主体
 *
 * 空态与单聊/Agent 统一采用「居中轻标题 + 居中输入坞 + 对比题轻胶囊」骨架；
 * 首轮发送后输入坞落底，上方按轮次纵向堆叠「共享问题区 + 模型概览轨道 + 双列聚焦答案区」。
 */

import { memo, useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-is-mobile';
import type { ComparisonTurn } from '@/types/comparison';
import { ModelOverviewRail } from './model-overview-rail';
import { FocusAnswerPane } from './focus-answer-pane';
import { ComparisonInput } from './comparison-input';
import {
  useComparisonStore,
  useComparisonTurns,
  useActiveComparisonId,
} from '@/stores/comparison-store';

/** 并行对比模式专属空态轻胶囊 */
const COMPARE_SUGGESTIONS = [
  {
    label: '代码重构质量横评',
    dotClass: 'bg-[#4a72f5]',
    prompt:
      '请用 TypeScript 实现一个带并发上限（max=3）和失败重试的异步任务队列，并简要说明边界条件处理。',
  },
  {
    label: 'PRD 拆解能力对比',
    dotClass: 'bg-[#7360ee]',
    prompt:
      '我要给 AI 对话页设计“多模型并行对比”功能，请从交互状态、异常兜底和移动端适配三个维度给出精简方案。',
  },
  {
    label: '复杂逻辑推理测试',
    dotClass: 'bg-[#0284c7]',
    prompt:
      '一个产品同时提供单聊、并行对比、Agent 三种模式，请分析它们的状态互斥关系并给出最简数据结构设计。',
  },
] as const;

// 共享问题区：本轮唯一的用户 Prompt（浅蓝信息底）
const SharedPrompt = memo(function SharedPrompt({ prompt }: { prompt: string }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-blue-200/50 bg-gradient-to-r from-blue-500/10 to-cyan-500/10 px-4 py-3 dark:border-blue-500/20 dark:from-blue-500/15 dark:to-cyan-500/10">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/60 bg-white/70 text-blue-600 shadow-sm dark:border-white/10 dark:bg-slate-800/70 dark:text-blue-300">
        <Sparkles className="h-4 w-4" />
      </div>
      <p className="whitespace-pre-wrap pt-1 text-[15px] leading-6 text-slate-800 dark:text-slate-100">
        {prompt}
      </p>
    </div>
  );
});

// 单轮：概览轨道 + 聚焦答案
const TurnSection = memo(function TurnSection({
  turn,
  isMobile,
}: {
  turn: ComparisonTurn;
  isMobile: boolean;
}) {
  const setFocus = useComparisonStore((s) => s.setFocus);
  const retryModel = useComparisonStore((s) => s.retryModel);
  const stopModel = useComparisonStore((s) => s.stopModel);

  const runs = Object.values(turn.runs);
  const leftRun = turn.runs[turn.focusSlots.left];
  const rightRun = turn.runs[turn.focusSlots.right];
  const focusedCount = new Set([turn.focusSlots.left, turn.focusSlots.right]).size;

  return (
    <div className="flex flex-col gap-3">
      <SharedPrompt prompt={turn.prompt} />

      <ModelOverviewRail turn={turn} onReplace={(slot, key) => setFocus(turn.id, slot, key)} />

      {isMobile ? (
        // 移动端：模型 Tab
        <div>
          <p className="mb-1.5 px-1 text-[11px] text-slate-400">
            正在比较 {focusedCount}/{runs.length}，左右切换查看全部
          </p>
          <Tabs defaultValue={turn.focusSlots.left}>
            <TabsList className="mb-2 h-auto w-full justify-start gap-1 overflow-x-auto hide-scrollbar bg-white/50 p-1 dark:bg-slate-800/50">
              {runs.map((run) => (
                <TabsTrigger
                  key={run.modelKey}
                  value={run.modelKey}
                  className="shrink-0 rounded-lg px-3 py-1.5 text-xs data-[state=active]:bg-blue-500 data-[state=active]:text-white"
                >
                  {run.label.split(' · ')[1] ?? run.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {runs.map((run) => (
              <TabsContent key={run.modelKey} value={run.modelKey} className="mt-0 h-[52vh]">
                <FocusAnswerPane
                  run={run}
                  turnId={turn.id}
                  onRetry={retryModel}
                  onStop={stopModel}
                />
              </TabsContent>
            ))}
          </Tabs>
        </div>
      ) : (
        // 桌面：双列聚焦
        <div className="grid grid-cols-2 gap-4">
          {leftRun && (
            <div className="h-[58vh] min-h-0">
              <FocusAnswerPane run={leftRun} turnId={turn.id} onRetry={retryModel} onStop={stopModel} />
            </div>
          )}
          {rightRun && (
            <div className="h-[58vh] min-h-0">
              <FocusAnswerPane run={rightRun} turnId={turn.id} onRetry={retryModel} onStop={stopModel} />
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export interface ComparisonViewProps {
  headerHeight?: number;
}

export const ComparisonView = memo(function ComparisonView({
  headerHeight,
}: ComparisonViewProps = {}) {
  const isMobile = useIsMobile();
  const turns = useComparisonTurns();
  const activeComparisonId = useActiveComparisonId();
  const loadComparison = useComparisonStore((s) => s.loadComparison);
  const setInput = useComparisonStore((s) => s.setInput);

  // 挂载时恢复持久化的当前比较会话（刷新后 turns 为空但会话 id 仍在）
  useEffect(() => {
    if (activeComparisonId && turns.length === 0) {
      loadComparison(activeComparisonId);
    }
  }, [activeComparisonId, turns.length, loadComparison]);

  const topPadding = headerHeight ? `${headerHeight + 16}px` : undefined;

  if (turns.length === 0) {
    return (
      <div
        style={{ paddingTop: topPadding }}
        className="custom-scrollbar h-full min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] pt-[116px] sm:px-6 sm:pt-[124px]"
      >
        <div className="mx-auto flex min-h-full w-full max-w-[740px] flex-col items-center justify-center gap-5 py-4 sm:gap-6">
          <div className="text-center">
            <h2 className="text-[22px] sm:text-[30px] font-extrabold tracking-[-0.03em] text-slate-900 dark:text-slate-50">
              同题横评，一次看清模型差异
            </h2>
            <p className="mt-2 text-[13px] sm:text-[13.5px] text-day-muted dark:text-night-muted">
              左上角勾选 2–4 个模型，发送后同屏多列流式对比输出
            </p>
          </div>

          <ComparisonInput isEmptyCentered />

          {/* 对比题轻胶囊：移动端单行横滑，桌面端居中折行 */}
          <div className="hide-scrollbar flex w-full flex-nowrap items-center justify-start gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:justify-center sm:overflow-visible">
            {COMPARE_SUGGESTIONS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => setInput(item.prompt)}
                className="inline-flex min-h-[44px] sm:min-h-[36px] shrink-0 items-center gap-2 rounded-full border border-slate-900/[0.08] bg-white/90 px-3.5 py-2 text-[12.5px] font-medium text-slate-700 shadow-[0_2px_8px_rgba(15,23,42,0.03)] select-none transition-[transform,border-color,color,box-shadow] duration-[150ms] ease-out-expo active:scale-[0.97] dark:border-white/10 dark:bg-slate-800/75 dark:text-slate-200 [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#5e84fb]/35 [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white"
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${item.dotClass}`} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div
        style={{ paddingTop: topPadding }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2 pt-[116px] sm:px-5 sm:pt-[124px] custom-scrollbar"
      >
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
          {turns.map((turn) => (
            <TurnSection key={turn.id} turn={turn} isMobile={isMobile} />
          ))}
        </div>
      </div>

      {/* 底部固定比较输入区（安全区适配） */}
      <div className="shrink-0 px-3 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] pt-1 sm:px-5">
        <ComparisonInput />
      </div>
    </div>
  );
});
