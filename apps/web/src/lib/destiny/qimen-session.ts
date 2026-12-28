import { authFetch } from '@/lib/api/client';
import { classifyDestinyResponseError } from './destiny-errors';
import {
  useDestinyWorkspaceStore,
  type QimenErrorKind,
  type RestoreQimenWorkspacePayload,
} from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { generateUUID } from '@/lib/utils/uuid';
import { mapFormToQimenRequest } from '@/app/destiny/_components/qimen-mappers';
import { saveQimenHistoryRecord } from './qimen-history';
import type {
  QimenAnalysisBaseResult,
  QimenAnalysisStartResponse,
  QimenAsyncSections,
  QimenFormData,
} from '@/app/destiny/_components/qimen-types';

let latestRunId = 0;
let latestAbortController: AbortController | null = null;

function toDisplayError(kind: QimenErrorKind, fallback?: string): string {
  if (fallback?.trim()) return fallback;
  switch (kind) {
    case 'validation':
      return '参数错误：请检查起局时间、城市地点及问题描述后重试。';
    case 'timeout':
      return '请求超时，请稍后重试。';
    default:
      return '起局失败，请稍后重试。';
  }
}

async function readErrorMessage(response: Response): Promise<string | undefined> {
  try {
    const json = (await response.json()) as { error?: string };
    return json.error;
  } catch {
    return undefined;
  }
}

/**
 * 发起奇门推演会话（ADR-0094 首屏零 AI 同步模式）：
 * 单次 POST 同步返回完整盘面与三分区，无分区轮询、无模型等待动画、0 Token。
 */
async function start(formData: QimenFormData): Promise<void> {
  const formDataSnapshot: QimenFormData = JSON.parse(JSON.stringify(formData));

  latestAbortController?.abort();
  latestRunId += 1;
  const currentRunId = latestRunId;
  const controller = new AbortController();
  latestAbortController = controller;
  const signal = controller.signal;
  const runHistoryId = generateUUID();

  useDestinyWorkspaceStore.getState().beginQimenSession();

  try {
    const response = await authFetch('/api/destiny/qimen/analyze/start', {
      method: 'POST',
      body: JSON.stringify(mapFormToQimenRequest(formDataSnapshot)),
      signal,
    });

    if (currentRunId !== latestRunId) return;

    if (!response.ok) {
      const kind = classifyDestinyResponseError(response.status);
      const rawMessage = await readErrorMessage(response);
      useDestinyWorkspaceStore.getState().failQimenSession(toDisplayError(kind, rawMessage), kind);
      return;
    }

    const json = (await response.json()) as QimenAnalysisStartResponse;
    if (currentRunId !== latestRunId) return;

    if (!json.success || !json.baseResult || !json.sections) {
      useDestinyWorkspaceStore.getState().failQimenSession('排盘返回内容不完整，请稍后重试。', 'unknown');
      return;
    }

    const sections: QimenAsyncSections = {
      strategyOverview: json.sections.strategyOverview,
      timingWindows: json.sections.timingWindows,
      chartSummary: json.sections.chartSummary,
    };

    useDestinyWorkspaceStore.getState().applyQimenSyncResult({
      baseResult: json.baseResult,
      sections,
    });

    saveQimenHistoryRecord(formDataSnapshot, json.baseResult, sections, {
      id: runHistoryId,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') return;
    if (currentRunId !== latestRunId) return;
    const rawMessage = err instanceof Error ? err.message : undefined;
    useDestinyWorkspaceStore.getState().failQimenSession(toDisplayError('unknown', rawMessage), 'unknown');
  }
}

function cancel(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  useDestinyWorkspaceStore.getState().abortQimenSession();
}

function reset(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
  useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
}

/** 从历史记录恢复新版（schemaVersion 2）奇门工作区；旧版已被水合清理或在此拒绝 */
function restoreFromHistory(historyId: string): boolean {
  const item = useHistoryStore.getState().getItemById(historyId);
  if (!item || item.type !== 'destiny' || item.subType !== 'qimen') {
    return false;
  }
  const savedData = item.reportData as Record<string, unknown> | null;
  if (!savedData || savedData.schemaVersion !== 2 || !savedData.baseResult || !savedData.sections) {
    return false;
  }

  const payload: RestoreQimenWorkspacePayload = {
      baseResult: savedData.baseResult as QimenAnalysisBaseResult,
    sections: savedData.sections as QimenAsyncSections,
    formData: (savedData.formData as QimenFormData) || (item.formData as QimenFormData),
  };

  useDestinyWorkspaceStore.getState().restoreQimenWorkspace(payload);

  if (typeof window !== 'undefined' && window.location) {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('historyId')) {
        url.searchParams.delete('historyId');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // 忽略非标准测试环境
    }
  }
  return true;
}

export function _resetQimenSessionForTest(): void {
  latestAbortController?.abort();
  latestAbortController = null;
  latestRunId += 1;
}

export const qimenSession = {
  start,
  cancel,
  reset,
  restoreFromHistory,
};
