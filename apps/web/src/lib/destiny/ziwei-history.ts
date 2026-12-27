import { useHistoryStore } from '@/stores/history-store';
import { createDestinyHistoryItem } from '@/lib/utils/history-helpers';
import type { DestinyHistoryItem } from '@/types/history';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import type { ZiweiReport } from '@repo/shared';

export type SaveZiweiHistoryOptions = {
  id?: string;
};

/**
 * 紫微斗数历史记录落盘薄缝（schemaVersion: 2）
 * 本地断语库报告不依赖模型，model 固定记录为 local-corpus。
 */
export function saveZiweiHistoryRecord(
  formData: BaziFormData,
  report: ZiweiReport,
  options?: SaveZiweiHistoryOptions
): DestinyHistoryItem {
  const title = `${formData.name}的紫微斗数命理报告`;
  const previewText = (report.overviewModules.personality?.summary || '紫微斗数星盘分析').slice(0, 150);
  const coreTone = report.patterns[0]?.name || report.overviewModules.personality?.title || '紫微斗数';

  const reportData = {
    schemaVersion: 2,
    report,
  };

  const item = createDestinyHistoryItem(
    'ziwei',
    { ...formData } as unknown as Record<string, unknown>,
    reportData as unknown as Record<string, unknown>,
    'local-corpus',
    {
      id: options?.id,
      title,
      preview: previewText,
      coreTone,
    }
  );

  useHistoryStore.getState().addItem(item);
  return item;
}
