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
import type { HistoryItem } from '@/types/history';

/** 各类型的中文名，用于批量删除时说明删除范围 */
const TYPE_LABELS: Record<HistoryItem['type'], string> = {
  chat: '对话',
  voice: '语音',
  image: '图片',
  video: '视频',
  destiny: '命理',
  agent: '智能体',
};

interface HistoryDeleteDialogProps {
  /** 待删除的记录；为空表示弹窗关闭 */
  items: HistoryItem[];
  /** 删除进行中：确认按钮防重入 */
  deleting?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * 历史记录删除的二次确认弹窗：单删与批量删共用同一个组件。
 * 批量删额外展示类型摘要与前若干条标题预览。
 */
export function HistoryDeleteDialog({
  items,
  deleting = false,
  onOpenChange,
  onConfirm,
}: HistoryDeleteDialogProps) {
  const count = items.length;
  const isBatch = count > 1;
  const previewTitles = items.slice(0, 3).map((item) => item.title);

  // 类型摘要：按类型统计条数，只列出涉及的类型
  const typeSummary = Array.from(
    items.reduce((counter, item) => counter.set(item.type, (counter.get(item.type) ?? 0) + 1), new Map<HistoryItem['type'], number>())
  )
    .map(([type, total]) => `${total} 条${TYPE_LABELS[type]}`)
    .join('、');

  return (
    <Dialog open={count > 0} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md rounded-2xl" data-testid="history-delete-confirm-dialog">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">
            {isBatch ? `确认批量删除 ${count} 条记录` : `确认删除 ${count} 条记录`}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            删除后将同步移除关联的对话会话/音频记录与服务端记忆，且无法恢复。
          </DialogDescription>
        </DialogHeader>

        {count > 0 && (
          <div className="min-w-0 space-y-3 py-1">
            {isBatch && typeSummary && (
              <p className="text-xs text-muted-foreground" data-testid="history-delete-type-summary">
                含 {typeSummary}
              </p>
            )}
            {count === 1 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-900 break-all dark:border-white/10 dark:bg-[#121826] dark:text-slate-100">
                {items[0].title}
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
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">等共 {count} 条记录</p>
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
            data-testid="cancel-history-delete"
            className="min-h-[44px] rounded-xl text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={deleting}
            data-testid="confirm-history-delete"
            className="min-h-[44px] rounded-xl text-xs font-semibold"
          >
            {deleting ? '删除中...' : `删除${isBatch ? ` ${count} 条记录` : ''}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
