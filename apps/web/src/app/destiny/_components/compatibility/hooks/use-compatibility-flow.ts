'use client';

import { useCallback, useRef } from 'react';
import { authFetch } from '@/lib/api/client';
import { createDestinyHistoryItem } from '@/lib/utils/history-helpers';
import { useHistoryStore } from '@/stores/history-store';
import type { CompatibilityReport, PartnerProfileForm, RelationType } from '../types';
import type { BaziFormData } from '../../bazi-types';

function mapSelf(form: BaziFormData) {
  return {
    name: form.name,
    gender: form.gender,
    calendarType: form.calendarType,
    birthDate: form.birthDate,
    birthTime: form.birthTime,
    location: form.location,
  };
}

function mapPartner(form: PartnerProfileForm) {
  return {
    name: form.displayName.trim() || 'TA',
    gender: form.gender === 'unspecified' ? null : form.gender,
    calendarType: form.calendarType,
    birthDate: form.birthDate,
    birthTime: form.birthTime,
    location: form.location
      ? {
          name: form.location.name,
          lat: form.location.lat,
          lon: form.location.lon,
          timezone: form.location.timezone || undefined,
        }
      : null,
  };
}

/** 从本地档案 reportData 中还原 v2 合盘报告（仅接受 schemaVersion === 2） */
export function unwrapCompatibilityReport(
  reportData: unknown
): CompatibilityReport | null {
  if (!reportData || typeof reportData !== 'object') return null;
  const wrapper = reportData as { schemaVersion?: unknown; report?: unknown };
  if (wrapper.schemaVersion !== 2 || !wrapper.report || typeof wrapper.report !== 'object') {
    return null;
  }
  const report = wrapper.report as CompatibilityReport;
  if (!report.views || !report.chartFacts) return null;
  return report;
}

export function useCompatibilityFlow() {
  const abortRef = useRef<AbortController | null>(null);

  /** 发起合盘：一次请求拿四视角完整 JSON（零模型、零配额）并写入本地命理档案 */
  const generate = useCallback(
    async (args: {
      selfForm: BaziFormData;
      partnerForm: PartnerProfileForm;
      relationType: RelationType;
      sourceBaziHistoryId?: string | null;
      onReport: (report: CompatibilityReport) => void;
      onError: (message: string) => void;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const response = await authFetch('/api/destiny/compatibility-report', {
          method: 'POST',
          body: JSON.stringify({
            self: mapSelf(args.selfForm),
            partner: mapPartner(args.partnerForm),
            relationType: args.relationType,
            focusTags: args.partnerForm.focusTags,
            consentConfirmed: true,
            sourceBaziHistoryId: args.sourceBaziHistoryId ?? null,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const err = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          const message =
            (typeof err.error === 'string' && err.error) ||
            (typeof err.message === 'string' && err.message) ||
            '合盘生成失败';
          throw new Error(message);
        }

        const report = (await response.json()) as CompatibilityReport;
        if (controller.signal.aborted) return;
        args.onReport(report);

        const partnerName = report.partnerDisplayName || 'TA';
        const historyId = report.id || crypto.randomUUID();
        const formPayload = {
          self: mapSelf(args.selfForm),
          partner: mapPartner(args.partnerForm),
          relationType: args.relationType,
          focusTags: args.partnerForm.focusTags,
        };
        const linkedReport: CompatibilityReport = {
          ...report,
          sourceBaziHistoryId: report.sourceBaziHistoryId ?? args.sourceBaziHistoryId ?? null,
        };
        const reportData = {
          schemaVersion: 2 as const,
          report: { ...linkedReport, schemaVersion: 2 as const },
        };
        const historyItem = createDestinyHistoryItem(
          'bazi-compatibility',
          formPayload,
          reportData as unknown as Record<string, unknown>,
          'local-corpus',
          {
            id: historyId,
            title: `${args.selfForm.name || '我'} × ${partnerName} · 合盘`,
            preview:
              report.views[args.relationType]?.oneLiner ||
              report.views[report.relationType]?.oneLiner ||
              '八字合盘报告',
            coreTone: '八字合盘',
          }
        );

        const store = useHistoryStore.getState();
        if (store.getItemById(historyId)) {
          store.updateItem(historyId, historyItem);
        } else {
          store.addItem(historyItem);
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        args.onError(error instanceof Error ? error.message : '合盘生成失败');
      }
    },
    []
  );

  const abort = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return { generate, abort };
}
