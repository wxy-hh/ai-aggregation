'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface ChatBatchDeleteDialogProps {
  open: boolean;
  /** 待删除的会话标题（按删除顺序取前若干条用于预览） */
  titles: string[];
  /** 待删除的会话总数 */
  count: number;
  /** 删除进行中：确认按钮防重入 */
  deleting: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * 侧边栏批量删除的二次确认弹窗。
 *
 * 与 /knowledge 的文档删除确认弹窗共用同一套 Dialog 原语与文案口径：
 * 单条标题直接展示，多条展示前若干条预览并给出总数，删除不可恢复。
 */
export function ChatBatchDeleteDialog({
  open,
  titles,
  count,
  deleting,
  onOpenChange,
  onConfirm,
}: ChatBatchDeleteDialogProps) {
  const previewTitles = titles.slice(0, 3);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md rounded-2xl" data-testid="batch-delete-conversations-dialog">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">
            {count > 1 ? `确认批量删除 ${count} 条对话` : `确认删除 ${count} 条对话`}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            删除后将同步移除对应历史记录与服务端记忆，且无法恢复。
          </DialogDescription>
        </DialogHeader>

        {previewTitles.length > 0 && (
          <div className="min-w-0 space-y-3 py-1">
            {previewTitles.length === 1 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-900 break-all dark:border-white/10 dark:bg-[#121826] dark:text-slate-100">
                {previewTitles[0]}
              </div>
            ) : (
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-white/10 dark:bg-[#121826]">
                <ul className="space-y-1 text-xs font-medium text-slate-900 dark:text-slate-100">
                  {previewTitles.map((title, index) => (
                    <li key={`${title}-${index}`} className="truncate" title={title}>
                      · {title}
                    </li>
                  ))}
                </ul>
                {count > previewTitles.length && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">等共 {count} 条对话</p>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 pt-1 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={deleting}
            data-testid="cancel-batch-delete-conversations"
            className="min-h-[44px] rounded-xl text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={deleting}
            data-testid="confirm-batch-delete-conversations"
            className="min-h-[44px] rounded-xl text-xs font-semibold"
          >
            {deleting ? '删除中...' : `删除${count > 1 ? ` ${count} 条对话` : ''}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
