import { authFetch } from '@/lib/api/client';
import {
  useDestinyWorkspaceStore,
  type ZiweiErrorKind,
} from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { generateUUID } from '@/lib/utils/uuid';
import { createDefaultBaziFormData, mapFormToBaziRequest } from '@/app/destiny/_components/bazi-mappers';
import { saveZiweiHistoryRecord } from './ziwei-history';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import type { ZiweiReport } from '@repo/shared';

let latestRunId = 0;
let latestAbortController: AbortController | null = null;

function displayError(kind: ZiweiErrorKind, fallback?: string): string {
  if (fallback?.trim()) return fallback;
  if (kind === 'validation') return '参数错误：请检查姓名、出生日期、时间及地点后重试。';
  return '系统异常：紫微排盘失败，请稍后重试。';
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string };
    return data?.error || '';
  } catch {
    return '';
  }
}

/**
 * 发起紫微斗数本地排盘（ADR-0091：接口一次返回完整 JSON，不经 SSE 流式分区块）
 */
async function start(formData: BaziFormData): Promise<void> {
  const formDataSnapshot: BaziFormData = JSON.parse(JSON.stringify(formData));
  latestAbortController?.abort();

  latestRunId += 1;
  const currentRunId = latestRunId;
  const controller = new AbortController();
  latestAbortController = controller;
  const runHistoryId = generateUUID();

  useDestinyWorkspaceStore.getState().beginZiweiSession();

  try {
    const response = await authFetch('/api/destiny/ziwei-report', {
      method: 'POST',
      body: JSON.stringify(mapFormToBaziRequest(formDataSnapshot)),
      signal: controller.signal,
    });

    if (currentRunId !== latestRunId) return;

    if (!response.ok) {
      const serverMsg = await readErrorMessage(response);
      throw new Error(displayError(response.status === 400 ? 'validation' : 'unknown', serverMsg));
    }

    const report = (await response.json()) as ZiweiReport;
    if (currentRunId !== latestRunId) return;

    useDestinyWorkspaceStore.getState().applyZiweiReport(report);
    saveZiweiHistoryRecord(formDataSnapshot, report, { id: runHistoryId });
  } catch (err) {
    if (currentRunId !== latestRunId) return;
    if (err instanceof Error && err.name === 'AbortError') return;

    const rawMessage = err instanceof Error ? err.message : undefined;
    const kind: ZiweiErrorKind = rawMessage?.includes('参数') ? 'validation' : 'unknown';
    useDestinyWorkspaceStore.getState().failZiweiSession(displayError(kind, rawMessage), kind);
  } finally {
    if (latestAbortController === controller) latestAbortController = null;
  }
}

function cancel(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  useDestinyWorkspaceStore.getState().abortZiweiSession();
}

function reset(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
  useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
}

/** 从结果页回到表单修改生辰：中止在途请求，保留已填生辰，丢弃当前报告 */
function backToForm(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
  useDestinyWorkspaceStore.getState().returnZiweiToForm();
}

/**
 * 从历史档案恢复紫微工作区。
 * 只接受 schemaVersion === 2 的新版记录；旧版或不存在记录返回 false，由调用方回到表单并清 URL。
 */
function restoreFromHistory(historyId: string): boolean {
  const historyItem = useHistoryStore.getState().getItemById(historyId);
  if (historyItem?.type !== 'destiny' || historyItem.subType !== 'ziwei') {
    clearUrlHistoryParam();
    return false;
  }
  const saved = historyItem.reportData as { schemaVersion?: number; report?: ZiweiReport } | null;
  if (saved?.schemaVersion !== 2 || !saved.report) {
    clearUrlHistoryParam();
    return false;
  }
  const savedFormData = (historyItem.formData as BaziFormData) || createDefaultBaziFormData();
  useDestinyWorkspaceStore.getState().restoreZiweiWorkspace({
    report: saved.report,
    formData: savedFormData,
  });
  clearUrlHistoryParam();
  return true;
}

function clearUrlHistoryParam(): void {
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    if (url.searchParams.has('historyId')) {
      url.searchParams.delete('historyId');
      window.history.replaceState({}, '', url.toString());
    }
  }
}

export function _resetZiweiSessionForTest(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
}

export const ziweiSession = {
  start,
  cancel,
  reset,
  backToForm,
  restoreFromHistory,
};
