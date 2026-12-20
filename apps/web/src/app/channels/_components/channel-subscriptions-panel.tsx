'use client';

/**
 * 飞书定时简报订阅轻量管理面板（PRD-06 场景 4 / ADR-0095）
 *
 * 设计契约（DESIGN.md）：
 * - 严格保持轻量列表 + 一句话自然语言/结构化表单新建，不做重型节点编排画布；
 * - 主容器使用 GLASS_CARD，内部列表卡片使用实底，避免玻璃套玻璃；
 * - 禁止 eyebrow 小标签，计数（N / 5、有帮助/噪音）使用 tabular-nums，全部触控控件 >= 44px。
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Loader2,
  Pause,
  Play,
  Plus,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CHANNEL_SUBSCRIPTION_MAX_PER_USER,
  type ChannelSubscriptionFrequency,
  type ChannelSubscriptionSummary,
} from '@repo/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { DIALOG_OVERLAY, GLASS_CARD } from '@/lib/constants/surface-styles';
import {
  createFeishuSubscription,
  deleteFeishuSubscription,
  runFeishuSubscriptionNow,
  updateFeishuSubscription,
} from '@/lib/api/channels';

export interface ChannelSubscriptionsPanelProps {
  subscriptions: ChannelSubscriptionSummary[];
  onSubscriptionsChange: (next: ChannelSubscriptionSummary[]) => void;
  onRefreshOverview?: () => Promise<void> | void;
}

const EXAMPLE_NATURAL_PROMPTS = [
  '每周五 17:00 汇总我本周入库的资料和工作台产出，生成一份周报图文卡片推给我',
  '每天 09:00 结合我的知识库定位，追踪竞品动态并给 3 条判断',
] as const;

const WEEKDAY_OPTIONS = [
  { value: 1, label: '每周一' },
  { value: 2, label: '每周二' },
  { value: 3, label: '每周三' },
  { value: 4, label: '每周四' },
  { value: 5, label: '每周五' },
  { value: 6, label: '每周六' },
  { value: 0, label: '每周日' },
] as const;

function formatShanghaiDateTime(iso: string | null): string {
  if (!iso) return '尚未执行';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '尚未执行';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function ChannelSubscriptionsPanel({
  subscriptions,
  onSubscriptionsChange,
  onRefreshOverview,
}: ChannelSubscriptionsPanelProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'natural' | 'structured'>('natural');
  const [naturalText, setNaturalText] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [frequency, setFrequency] = useState<ChannelSubscriptionFrequency>('daily');
  const [dayOfWeek, setDayOfWeek] = useState<number>(5);
  const [timeValue, setTimeValue] = useState('09:00');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChannelSubscriptionSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const atLimit = subscriptions.length >= CHANNEL_SUBSCRIPTION_MAX_PER_USER;

  const resetForm = () => {
    setNaturalText('');
    setTitle('');
    setPrompt('');
    setFrequency('daily');
    setDayOfWeek(5);
    setTimeValue('09:00');
    setFormError(null);
  };

  const handleOpenCreate = () => {
    resetForm();
    setCreateOpen((prev) => !prev);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (createMode === 'natural' && !naturalText.trim()) {
      setFormError('请输入定时简报的自然语言描述，例如「每天 09:00 汇总新入库资料」');
      return;
    }
    if (createMode === 'structured' && prompt.trim().length < 3) {
      setFormError('请填写简报生成指令（至少 3 个字）');
      return;
    }

    const [hhRaw, mmRaw] = timeValue.split(':');
    const hour = Number.parseInt(hhRaw || '9', 10);
    const minute = Number.parseInt(mmRaw || '0', 10);

    setSubmitting(true);
    try {
      const res = await createFeishuSubscription(
        createMode === 'natural'
          ? { naturalText: naturalText.trim() }
          : {
              ...(title.trim() ? { title: title.trim() } : {}),
              prompt: prompt.trim(),
              frequency,
              dayOfWeek: frequency === 'weekly' ? dayOfWeek : null,
              hour: Number.isFinite(hour) ? hour : 9,
              minute: Number.isFinite(minute) ? minute : 0,
            }
      );
      onSubscriptionsChange([...subscriptions, res.subscription]);
      toast.success('已创建飞书定时简报');
      setCreateOpen(false);
      resetForm();
    } catch (error) {
      const msg = error instanceof Error ? error.message : '创建定时简报失败';
      setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (sub: ChannelSubscriptionSummary) => {
    const nextStatus = sub.status === 'active' ? 'paused' : 'active';
    setBusyId(sub.id);
    try {
      const res = await updateFeishuSubscription(sub.id, { status: nextStatus });
      onSubscriptionsChange(
        subscriptions.map((item) => (item.id === sub.id ? res.subscription : item))
      );
      toast.success(nextStatus === 'paused' ? '已暂停定时简报' : '已恢复定时简报');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新订阅状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (sub: ChannelSubscriptionSummary) => {
    setRunningId(sub.id);
    try {
      const res = await runFeishuSubscriptionNow(sub.id);
      toast.success(
        res.status === 'approval_pending'
          ? '简报已触发外部写操作，请在飞书审批卡片拍板'
          : '定时简报已推送至你的飞书'
      );
      await onRefreshOverview?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '立即试跑简报失败');
      await onRefreshOverview?.();
    } finally {
      setRunningId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteFeishuSubscription(deleteTarget.id);
      onSubscriptionsChange(subscriptions.filter((item) => item.id !== deleteTarget.id));
      toast.success('已删除定时简报');
      setDeleteTarget(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除定时简报失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section
      aria-label="定时简报订阅"
      data-testid="channel-subscriptions-panel"
      className={cn(GLASS_CARD, 'p-6 sm:p-7')}
    >
      <div className="flex flex-col gap-3 border-b border-slate-900/[0.06] pb-4 dark:border-white/[0.08] sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="font-heading text-lg font-bold tracking-tight text-foreground">
              定时简报订阅
            </h2>
            <span
              data-testid="subscriptions-count-badge"
              className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold tabular-nums text-foreground"
            >
              {subscriptions.length} / {CHANNEL_SUBSCRIPTION_MAX_PER_USER}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            到点自动结合近期入库资料生成简报直达飞书（最低每天 1 次）；在飞书发「我的订阅」或直接说「每周五 17:00 汇总本周资料推给我」也能管理。
          </p>
        </div>

        <Button
          type="button"
          data-testid="create-subscription-toggle-btn"
          disabled={atLimit && !createOpen}
          onClick={handleOpenCreate}
          variant={createOpen ? 'outline' : 'default'}
          className="min-h-[44px] shrink-0 self-start px-4 sm:self-center"
        >
          <Plus className="mr-1.5 h-4 w-4" />
          {createOpen ? '收起表单' : atLimit ? '已达 5 条上限' : '新建定时简报'}
        </Button>
      </div>

      {createOpen && (
        <form
          onSubmit={(e) => void handleCreateSubmit(e)}
          data-testid="create-subscription-form"
          className="mt-4 space-y-4 rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-4 dark:border-white/[0.08] dark:bg-white/[0.03]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCreateMode('natural');
                setFormError(null);
              }}
              className={cn(
                'min-h-[44px] rounded-xl px-3.5 text-xs font-semibold transition-colors',
                createMode === 'natural'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              )}
            >
              一句话自然语言创建
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateMode('structured');
                setFormError(null);
              }}
              className={cn(
                'min-h-[44px] rounded-xl px-3.5 text-xs font-semibold transition-colors',
                createMode === 'structured'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              )}
            >
              按周期与时间配置
            </button>
          </div>

          {createMode === 'natural' ? (
            <div className="space-y-2.5">
              <label htmlFor="sub-natural-input" className="block text-xs font-medium text-foreground">
                输入周期与简报内容（最低每天 1 次，东八区时间）
              </label>
              <Input
                id="sub-natural-input"
                data-testid="subscription-natural-input"
                value={naturalText}
                onChange={(e) => setNaturalText(e.target.value)}
                placeholder="例如：每天 09:00 结合我的知识库追踪竞品动态并给 3 条判断"
                className="min-h-[44px]"
              />
              <div className="flex flex-wrap gap-2">
                {EXAMPLE_NATURAL_PROMPTS.map((example, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setNaturalText(example)}
                    className="min-h-[44px] rounded-xl border border-slate-900/[0.08] bg-background px-3 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground dark:border-white/[0.1]"
                  >
                    填入示例 {idx + 1}：{example.slice(0, 22)}…
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="sub-title-input" className="mb-1 block text-xs font-medium text-foreground">
                  简报名称（可选）
                </label>
                <Input
                  id="sub-title-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="如：周五项目复盘周报"
                  className="min-h-[44px]"
                />
              </div>

              <div>
                <label htmlFor="sub-frequency-select" className="mb-1 block text-xs font-medium text-foreground">
                  推送周期
                </label>
                <select
                  id="sub-frequency-select"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as ChannelSubscriptionFrequency)}
                  className="min-h-[44px] w-full rounded-xl border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="daily">每天 1 次</option>
                  <option value="weekdays">每个工作日（周一至周五）</option>
                  <option value="weekly">每周 1 次</option>
                </select>
              </div>

              {frequency === 'weekly' && (
                <div>
                  <label htmlFor="sub-dow-select" className="mb-1 block text-xs font-medium text-foreground">
                    每周日期
                  </label>
                  <select
                    id="sub-dow-select"
                    value={dayOfWeek}
                    onChange={(e) => setDayOfWeek(Number.parseInt(e.target.value, 10))}
                    className="min-h-[44px] w-full rounded-xl border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    {WEEKDAY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="sub-time-input" className="mb-1 block text-xs font-medium text-foreground">
                  推送时间（东八区）
                </label>
                <Input
                  id="sub-time-input"
                  type="time"
                  value={timeValue}
                  onChange={(e) => setTimeValue(e.target.value)}
                  className="min-h-[44px] tabular-nums"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="sub-prompt-input" className="mb-1 block text-xs font-medium text-foreground">
                  简报执行指令
                </label>
                <Input
                  id="sub-prompt-input"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="汇总本周入库资料与工作台产出，生成图文简报卡片"
                  className="min-h-[44px]"
                />
              </div>
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {formError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
              className="min-h-[44px]"
            >
              取消
            </Button>
            <Button
              type="submit"
              data-testid="submit-subscription-btn"
              disabled={submitting}
              className="min-h-[44px]"
            >
              {submitting ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" />
              ) : null}
              确认创建
            </Button>
          </div>
        </form>
      )}

      {subscriptions.length === 0 ? (
        <div
          data-testid="subscriptions-empty-state"
          className="mt-4 rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-5 text-sm text-muted-foreground dark:border-white/[0.08] dark:bg-white/[0.03]"
        >
          还没有开启任何定时简报。点击右上角「新建定时简报」，或直接在飞书向机器人发送周期指令（例如「每周五 17:00 汇总本周资料推给我」）。
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {subscriptions.map((sub) => {
            const isActive = sub.status === 'active';
            const isBusy = busyId === sub.id;
            const isRunning = runningId === sub.id;
            return (
              <article
                key={sub.id}
                data-testid={`subscription-item-${sub.id}`}
                className="flex flex-col gap-3 rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-4 dark:border-white/[0.08] dark:bg-white/[0.03] md:flex-row md:items-center md:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-foreground">{sub.title}</h3>
                    <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium tabular-nums text-primary">
                      <CalendarClock className="h-3 w-3" />
                      {sub.scheduleLabel}
                    </span>
                    <span
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-xs font-medium',
                        isActive
                          ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                          : 'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300'
                      )}
                    >
                      {isActive ? '运行中' : '已暂停'}
                    </span>
                  </div>

                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {sub.prompt}
                  </p>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {isActive
                        ? `下次触发：${formatShanghaiDateTime(sub.nextRunAt)}`
                        : '已暂停自动调度'}
                    </span>
                    <span>上次执行：{formatShanghaiDateTime(sub.lastRunAt)}</span>
                    <span className="inline-flex items-center gap-1">
                      <ThumbsUp className="h-3 w-3" />
                      {sub.helpfulCount}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <ThumbsDown className="h-3 w-3" />
                      {sub.noiseCount}
                    </span>
                  </div>

                  {sub.pauseReason && !isActive && (
                    <div className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{sub.pauseReason}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isRunning || isBusy}
                    onClick={() => void handleRunNow(sub)}
                    className="min-h-[44px] px-3.5"
                  >
                    {isRunning ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <Send className="mr-1.5 h-4 w-4" />
                    )}
                    立即试跑
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    disabled={isBusy || isRunning}
                    onClick={() => void handleToggleStatus(sub)}
                    className="min-h-[44px] px-3.5"
                  >
                    {isActive ? (
                      <>
                        <Pause className="mr-1.5 h-4 w-4" />
                        暂停
                      </>
                    ) : (
                      <>
                        <Play className="mr-1.5 h-4 w-4" />
                        恢复
                      </>
                    )}
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    disabled={isBusy || isRunning}
                    onClick={() => setDeleteTarget(sub)}
                    aria-label={`删除订阅 ${sub.title}`}
                    className="min-h-[44px] min-w-[44px] px-3 text-destructive hover:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 删除二次确认 Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent
          overlayClassName={DIALOG_OVERLAY}
          className="rounded-2xl border border-slate-200/80 bg-white dark:border-white/10 dark:bg-slate-900"
        >
          <DialogHeader>
            <DialogTitle className="font-heading text-lg font-bold text-foreground">
              确认删除定时简报？
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              删除「{deleteTarget?.title}」后将停止后续定时推送；已发送至飞书的简报卡片与历史会话不会被删除。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2 gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px]"
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
              className="min-h-[44px]"
            >
              {deleting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
