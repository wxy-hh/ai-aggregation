import { useHistoryStore } from '@/stores/history-store';
import { createDestinyHistoryItem } from '@/lib/utils/history-helpers';
import type { DestinyHistoryItem } from '@/types/history';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import type { DestinyReport } from '@/app/destiny/_components/types';

export type SaveBaziHistoryOptions = {
  id?: string;
};

/** 八字 v2 档案落盘：reportData = { schemaVersion: 2, report }，model 记为 local-corpus */
export function saveBaziHistoryRecord(
  formData: BaziFormData,
  report: DestinyReport,
  options?: SaveBaziHistoryOptions
): DestinyHistoryItem {
  const headline = report?.coreTone?.headline?.trim();
  const description = report?.coreTone?.description?.trim();
  const rawPreview = headline || description || '八字格局精批';
  const previewText = rawPreview.length > 150 ? rawPreview.slice(0, 150) : rawPreview; // qa-mutate-ignore: length 恰好 150 时 slice(0,150) 与原串完全相等，> 与 >= 为等价变异
  const title = `${formData.name}的八字命理报告`;
  const coreTone = report?.coreTone?.tag?.trim() || '八字命理';

  const reportData = {
    schemaVersion: 2,
    report: { ...report, schemaVersion: 2 },
  };

  const item = createDestinyHistoryItem(
    'bazi',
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
