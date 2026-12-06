'use client';

/**
 * 比较视图容器 — 并行对比模式的主体
 *
 * 自上而下：各轮「共享问题区 + 模型概览轨道 + 双列聚焦答案区」纵向堆叠；底部固定比较输入区。
 * 桌面双列；<768px 改模型 Tab。挂载时若存在持久化的当前比较会话且 turns 为空，自动恢复。
 */

import { memo, useEffect } from 'react';
import { Sparkles, GitCompareArrows } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-is-mobile';
import type { ComparisonTurn, SelectedModel } from '@/types/comparison';
import { ModelOverviewRail } from './model-overview-rail';
import { FocusAnswerPane } from './focus-answer-pane';
import { ComparisonInput } from './comparison-input';
import {
  useComparisonStore,
  useComparisonTurns,
  useActiveComparisonId,
  useSelectedModels,
} from '@/stores/comparison-store';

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

import { ModelBrandIcon } from '@/components/chat/model-brand-icon';

// 空状态：同源三档材质 Hero + Spark VS DeepSeek Lobe Icons 轻雾玻璃对比块 + 选中模型槽位卡
const EmptyState = memo(function EmptyState({ models }: { models: SelectedModel[] }) {
  const firstModel = models[0];
  const secondModel = models[1];

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-4 px-4 py-6 sm:px-6">
      <section className="chat-hero-surface flex flex-col items-start justify-between gap-5 px-6 py-6 sm:flex-row sm:items-center sm:px-7">
        <div className="relative z-10 text-left">
          <span className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/90 bg-white/75 px-3 py-1 text-[11px] font-bold tracking-[0.02em] text-[#2f55d4] backdrop-blur-md dark:border-white/15 dark:bg-white/10 dark:text-[#dbeafe]">
            Parallel Compare · 并行对比
          </span>
          <h2 className="text-[22px] font-extrabold tracking-[-0.02em] text-slate-900 dark:text-slate-50">
            一题多问，横向比对
          </h2>
          <p className="mt-1.5 max-w-[48ch] text-[13px] leading-[1.55] text-slate-900/75 dark:text-[#a6aed2]">
            已选 {models.length} 个模型。同题并发调用多个大模型，直观比对推理深度、响应耗时与 Token 成本。
          </p>
        </div>

        <div
          aria-hidden="true"
          className="relative z-10 inline-flex shrink-0 items-center gap-2 rounded-[20px] border border-white/90 bg-white/65 p-1.5 shadow-[0_10px_26px_-14px_rgba(74,114,245,0.28),inset_0_1px_0_rgba(255,255,255,0.92)] backdrop-blur-md dark:border-slate-400/20 dark:bg-slate-900/55 dark:shadow-[0_12px_26px_-12px_rgba(0,0,0,0.55)]"
        >
          <div className="flex h-[42px] w-[42px] items-center justify-center rounded-[14px] border border-slate-900/[0.06] bg-[linear-gradient(145deg,rgba(255,255,255,0.96),rgba(244,248,255,0.9))] dark:border-slate-400/15 dark:bg-[linear-gradient(145deg,rgba(30,41,59,0.92),rgba(15,23,42,0.88))]">
            <ModelBrandIcon
              provider={firstModel?.provider ?? 'xunfei'}
              modelName={firstModel?.label ?? 'Spark'}
              size={22}
            />
          </div>
          <span className="select-none px-1 text-[10.5px] font-bold tracking-[0.06em] text-[#4a72f5] dark:text-[#7d98ff]">
            VS
          </span>
          <div className="flex h-[42px] w-[42px] items-center justify-center rounded-[14px] border border-slate-900/[0.06] bg-[linear-gradient(145deg,rgba(255,255,255,0.96),rgba(244,248,255,0.9))] dark:border-slate-400/15 dark:bg-[linear-gradient(145deg,rgba(30,41,59,0.92),rgba(15,23,42,0.88))]">
            <ModelBrandIcon
              provider={secondModel?.provider ?? 'deepseek'}
              modelName={secondModel?.label ?? 'DeepSeek'}
              size={22}
            />
          </div>
        </div>
      </section>

      {models.length > 0 && (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          {models.slice(0, 2).map((m, idx) => (
            <div
              key={`${m.provider}:${m.model}`}
              className={cn(
                'chat-gs-card flex items-center justify-between gap-3 p-[18px] text-left',
                idx === 0 ? 'chat-gs-blue' : 'chat-gs-violet'
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-900/[0.06] bg-white/90 dark:border-white/10 dark:bg-slate-800/80">
                  <ModelBrandIcon provider={m.provider} modelName={m.label} size={20} />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[14.5px] font-bold text-slate-900 dark:text-slate-100">
                    {m.label}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {idx === 0 ? '主对比模型 · 独立上下文' : '对照模型 · 并发响应'}
                  </div>
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-slate-900/[0.08] bg-slate-50/85 px-2.5 py-0.5 text-[11px] font-semibold text-slate-500 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-400">
                {idx === 0 ? '左列' : '右列'}
              </span>
            </div>
          ))}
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
  const selectedModels = useSelectedModels();
  const activeComparisonId = useActiveComparisonId();
  const loadComparison = useComparisonStore((s) => s.loadComparison);

  // 挂载时恢复持久化的当前比较会话（刷新后 turns 为空但会话 id 仍在），仅执行一次
  useEffect(() => {
    if (activeComparisonId && turns.length === 0) {
      loadComparison(activeComparisonId);
    }
    // 故意只在挂载时执行一次：恢复逻辑不随 turns/activeComparisonId 变化重跑
  }, [activeComparisonId, turns.length, loadComparison]);

  const topPadding = headerHeight ? `${headerHeight + 16}px` : undefined;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {turns.length === 0 ? (
        <div
          style={{ paddingTop: topPadding }}
          className="flex flex-1 flex-col justify-center pt-[116px] sm:pt-[124px]"
        >
          <EmptyState models={selectedModels} />
        </div>
      ) : (
        <div
          style={{ paddingTop: topPadding }}
          className="min-h-0 flex-1 overflow-y-auto px-1 py-2 pt-[116px] sm:pt-[124px] custom-scrollbar"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-6">
            {turns.map((turn) => (
              <TurnSection key={turn.id} turn={turn} isMobile={isMobile} />
            ))}
          </div>
        </div>
      )}

      {/* 底部固定比较输入区（安全区适配） */}
      <div className="shrink-0 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1">
        <ComparisonInput />
      </div>
    </div>
  );
});
