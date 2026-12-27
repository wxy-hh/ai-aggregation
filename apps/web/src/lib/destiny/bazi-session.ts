import { authFetch } from '@/lib/api/client';
import { classifyDestinyResponseError } from './destiny-errors';
import {
  useDestinyWorkspaceStore,
  type BaziErrorKind,
} from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { generateUUID } from '@/lib/utils/uuid';
import {
  createDefaultBaziFormData,
  mapFormToBaziRequest,
} from '@/app/destiny/_components/bazi-mappers';
import { saveBaziHistoryRecord } from './bazi-history';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import type { DestinyReport } from '@/app/destiny/_components/types';

let latestRunId = 0;
let latestAbortController: AbortController | null = null;

function displayError(kind: BaziErrorKind, fallback?: string): string {
  if (fallback?.trim()) return fallback;
  switch (kind) {
    case 'validation':
      return '参数错误：请检查姓名、出生日期、时间及地点后重试。';
    case 'timeout':
      return '请求超时，请稍后重试。';
    default:
      return '系统异常：八字排盘失败，请稍后重试。';
  }
}

export type StartBaziSessionOptions = Record<string, never>;

/** 发起八字首屏排盘：一次请求拿服务端确定性 JSON 报告（零模型、零配额） */
async function start(
  formData: BaziFormData,
  options?: StartBaziSessionOptions
): Promise<void> {
  void options;
  const formDataSnapshot: BaziFormData = JSON.parse(JSON.stringify(formData));

  latestAbortController?.abort();
  latestRunId += 1;
  const currentRunId = latestRunId;
  const controller = new AbortController();
  latestAbortController = controller;

  const runHistoryId = generateUUID();
  useDestinyWorkspaceStore.getState().beginBaziSession(runHistoryId);

  let currentErrorKind: BaziErrorKind = 'unknown';

  try {
    const response = await authFetch('/api/destiny/report', {
      method: 'POST',
      body: JSON.stringify({ ...mapFormToBaziRequest(formDataSnapshot) }),
      signal: controller.signal,
    });

    if (currentRunId !== latestRunId) return;

    if (!response.ok) {
      currentErrorKind = classifyDestinyResponseError(response.status);
      const data = await response.json().catch(() => null);
      const message = data && typeof data.error === 'string' ? data.error : undefined;
      throw new Error(displayError(currentErrorKind, message));
    }

    const report = (await response.json()) as DestinyReport;
    if (currentRunId !== latestRunId) return;

    useDestinyWorkspaceStore.getState().applyBaziComplete(report);
    saveBaziHistoryRecord(formDataSnapshot, report, { id: runHistoryId });
  } catch (err) {
    if (currentRunId !== latestRunId) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    const rawMessage = err instanceof Error ? err.message : undefined;
    useDestinyWorkspaceStore
      .getState()
      .failBaziSession(displayError(currentErrorKind, rawMessage), currentErrorKind);
  } finally {
    if (latestAbortController === controller) {
      latestAbortController = null;
    }
  }
}

function cancel(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  useDestinyWorkspaceStore.getState().abortBaziSession();
}

function reset(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
  useDestinyWorkspaceStore.getState().resetWorkspace('bazi');
}

/** 从历史记录恢复 v2 八字报告（仅 schemaVersion===2 且 report 合法时可恢复） */
function restoreFromHistory(historyId: string): boolean {
  const historyItem = useHistoryStore.getState().getItemById(historyId);
  if (historyItem?.type !== 'destiny' || historyItem.subType !== 'bazi') {
    return false;
  }

  const reportData = historyItem.reportData as
    | { schemaVersion?: number; report?: DestinyReport }
    | null
    | undefined;
  if (!reportData || reportData.schemaVersion !== 2 || !reportData.report) {
    return false;
  }

  const savedFormData = (historyItem.formData as BaziFormData) || createDefaultBaziFormData();

  useDestinyWorkspaceStore.getState().restoreBaziWorkspace({
    historyId,
    report: reportData.report,
    formData: savedFormData,
  });

  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    if (url.searchParams.has('historyId')) {
      url.searchParams.delete('historyId');
      window.history.replaceState({}, '', url.toString());
    }
  }

  return true;
}

export function _resetBaziSessionForTest(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
}

export const baziSession = {
  start,
  cancel,
  reset,
  restoreFromHistory,
};
