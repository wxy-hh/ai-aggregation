'use client';

import React from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { DIALOG_OVERLAY_CLASSES } from './dialog-styles';

interface BatchDeleteUsersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 待删除的用户名（按删除顺序取前若干条用于预览） */
  usernames: string[];
  /** 待删除的总数量（可能是「全部匹配用户」的规模，而非已勾选数） */
  count: number;
  /** 当前处于「全选匹配」模式：展示搜索词，让用户看清删除范围 */
  searchKeyword?: string;
  /**
   * 不在当前页的已选项数量：它们保留在选择集合中，但**不参与本次删除**。
   *
   * >0 时必须显式说明——否则「预览 2 人、实际删 5 人」式的口径不一致无从察觉。
   */
  hiddenSelectedCount?: number;
  /**
   * 本次请求的预测剩余量：目标规模超出单次上限的部分。
   *
   * 由调用方按已知上限算出（而不是上一次响应的回报值），
   * >0 时提示「本次先删多少、其余多少可继续删除」。
   */
  remaining?: number;
  /** 删除进行中：确认按钮防重入 */
  deleting: boolean;
  onConfirm: () => void;
}

/**
 * 批量删除用户的二次确认弹窗。
 *
 * 形态沿用 DESIGN.md §8.7「删除确认弹窗」：展示数量、涉及范围摘要与前 3 条
 * 标题预览（超出显示「等共 N 条」）；删除不可恢复。
 *
 * 全选匹配模式额外展示搜索词——该模式下删除范围由搜索条件决定，
 * 用户必须能看清「删的是哪一批」。
 *
 * 逐条勾选模式下额外展示作用域说明：不在当前页的已选项保留在集合中但本次不删，
 * 必须写明，否则「弹窗承诺的条数」与「实际删除的条数」会静默分叉。
 */
export function BatchDeleteUsersDialog({
  open,
  onOpenChange,
  usernames,
  count,
  searchKeyword,
  hiddenSelectedCount = 0,
  remaining = 0,
  deleting,
  onConfirm,
}: BatchDeleteUsersDialogProps) {
  const previewUsernames = usernames.slice(0, 3);
  const isSelectAllMode = Boolean(searchKeyword);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        overlayClassName={DIALOG_OVERLAY_CLASSES}
        className="flex max-h-[min(88vh,560px)] w-[calc(100vw-1rem)] max-w-[520px] flex-col gap-0 overflow-hidden rounded-[24px] border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(180deg,rgba(255,255,255,0.82),rgba(255,255,255,0.48),transparent)] p-3 shadow-[0_20px_56px_-16px_rgba(59,130,246,0.14)] backdrop-blur-[24px] sm:rounded-[28px] sm:p-6 dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.92),rgba(15,23,42,0.78))]"
        data-testid="admin-batch-delete-dialog"
      >
        <div className="pointer-events-none absolute inset-0 rounded-[24px] [mask-image:linear-gradient(to_bottom,black_35%,transparent_100%)] sm:rounded-[28px]" />
        <div className="pointer-events-none absolute top-0 inset-x-8 h-px bg-gradient-to-r from-transparent via-white/90 to-transparent opacity-85 dark:via-white/20" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/[0.26] via-white/[0.08] to-transparent dark:from-white/[0.06] dark:via-transparent" />

        <DialogClose className="absolute right-4 top-4 inline-flex h-11 w-11 items-center justify-center rounded-[12px] border border-[rgba(255,255,255,0.65)] bg-white/[0.76] text-slate-500 shadow-[0_8px_20px_rgba(76,95,154,0.10)] transition-colors hover:bg-white hover:text-slate-700 focus:outline-none focus:ring-2 focus:ring-[rgba(59,130,246,0.20)] dark:border-white/10 dark:bg-slate-900/[0.72] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100">
          <span className="text-[18px] leading-none">&times;</span>
          <span className="sr-only">关闭</span>
        </DialogClose>

        <DialogHeader className="shrink-0 space-y-1.5 pr-10">
          <DialogTitle className="text-[22px] font-bold tracking-[-0.02em] text-[var(--home-color-text-primary)] dark:text-white sm:text-[24px]">
            确认批量删除 {count} 个用户
          </DialogTitle>
          <DialogDescription className="text-[14px] leading-[1.5] text-slate-500 dark:text-slate-400">
            此操作不可撤销，将级联删除这些用户的所有关联数据。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 min-h-0 flex-1 space-y-3">
          {isSelectAllMode && (
            <div className="rounded-[18px] border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(90deg,rgba(255,255,255,0.82),rgba(255,255,255,0.64),rgba(255,255,255,0.56))] px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_14px_28px_-24px_rgba(59,130,246,0.18)] backdrop-blur-[18px] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.78),rgba(15,23,42,0.62))]">
              <p className="text-[13px] font-medium text-slate-500 dark:text-slate-400">删除范围</p>
              <p className="mt-1 text-[15px] font-semibold text-slate-950 dark:text-white">
                全部匹配「{searchKeyword}」的用户
              </p>
              <p className="mt-1 text-[13px] leading-[1.5] text-slate-500 dark:text-slate-400">
                该范围内的用户会随删除进度逐批清理，管理员账号不在其中。
              </p>
            </div>
          )}

          {previewUsernames.length > 0 && (
            <div className="rounded-[18px] border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(180deg,rgba(255,255,255,0.82),rgba(255,255,255,0.58),rgba(255,255,255,0.38))] px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_16px_28px_-24px_rgba(59,130,246,0.14)] backdrop-blur-[18px] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.76),rgba(15,23,42,0.60))]">
              <ul className="space-y-1 text-[14px] font-medium text-slate-950 dark:text-white">
                {previewUsernames.map((name, index) => (
                  <li key={`${name}-${index}`} className="truncate" title={name}>
                    · {name}
                  </li>
                ))}
              </ul>
              {count > previewUsernames.length && (
                <p className="mt-1.5 text-[13px] text-slate-500 dark:text-slate-400">
                  等共 {count} 个用户
                </p>
              )}
            </div>
          )}

          {/* 作用域说明：不在当前页的已选项保留在集合中，但本次不删除 */}
          {hiddenSelectedCount > 0 && (
            <p
              data-testid="admin-batch-delete-hidden-scope"
              className="text-[13px] leading-[1.5] text-slate-500 dark:text-slate-400"
            >
              另有 {hiddenSelectedCount} 个勾选不在当前页，本次不删除。
            </p>
          )}

          {remaining > 0 && (
            <div className="rounded-[18px] border border-amber-200/80 bg-amber-50/80 px-4 py-3 text-[14px] leading-[1.5] text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300">
              单次删除有数量上限，本次将先删除 {count - remaining} 个，其余 {remaining}{' '}
              个可继续删除。
            </div>
          )}

          <div
            className={cn(
              'flex items-start gap-3 rounded-[18px] border border-rose-200/80 bg-[linear-gradient(180deg,rgba(255,255,255,0.82),rgba(255,255,255,0.58),rgba(255,255,255,0.38))] px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.86),0_16px_28px_-24px_rgba(59,130,246,0.14)] backdrop-blur-[18px] dark:border-rose-500/20 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.76),rgba(15,23,42,0.6))]'
            )}
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] border border-rose-200/80 bg-rose-50/90 text-rose-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_10px_20px_-18px_rgba(233,70,86,0.18)] dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[15px] font-semibold text-slate-950 dark:text-white">危险操作</p>
              <p className="mt-1 text-[13px] leading-[1.5] text-slate-500 dark:text-slate-400">
                删除后将清空这些用户的聊天记录、AI 生成内容和系统操作日志，且无法恢复。
              </p>
            </div>
          </div>
        </div>

        <DialogFooter className="mt-4 shrink-0 flex-col-reverse gap-3 border-t border-[rgba(255,255,255,0.60)] pt-4 sm:flex-row sm:justify-end sm:space-x-0 dark:border-white/10">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={deleting}
            data-testid="admin-batch-delete-cancel"
            className="h-11 w-full rounded-[12px] border-white/65 bg-white/70 text-[14px] shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_12px_24px_-18px_rgba(90,128,198,0.22)] sm:w-auto sm:min-w-[112px]"
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={deleting}
            data-testid="admin-batch-delete-confirm"
            className="h-11 w-full rounded-[12px] text-[14px] sm:w-auto sm:min-w-[132px]"
          >
            <Trash2 className="mr-1.5 h-4 w-4" />
            {deleting ? '删除中...' : `删除 ${count} 个用户`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
