/**
 * history.test.ts —— 星座寰宇 v2 单次完整历史写入与恢复测试（ADR-0095 D7）
 *
 * 锁定行为：
 * - AstrologyReportPayload 为 { schemaVersion: 2, formData, chartFacts, analysis, interpretation, savedAt }，
 *   不含 revisions / 匿名 sessionStorage 分支；
 * - saveAstrologyHistoryRecord 一次写全 reportData 并返回记录 id；未登录返回空串且不写库；
 * - restoreAstrologyFromHistory 只恢复 v2 记录，一次还原 formData/chartFacts/analysis 与 ready 报告；
 * - 旧修订合并/匿名迁移函数已物理删除不再导出。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildAstrologyLogicalId,
  restoreAstrologyFromHistory,
  saveAstrologyHistoryRecord,
  type AstrologyReportPayload,
} from './history';
import * as historyModule from './history';
import {
  computeChartFactsAt,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import { mapFormToAstroProfile } from '@/app/destiny/_components/astrology/astrology-mappers';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import { useAuthStore } from '@/stores/auth-store';
import { useHistoryStore } from '@/stores/history-store';
import {
  createDefaultDestinyWorkspaceState,
  useDestinyWorkspaceStore,
} from '@/stores/destiny-workspace-store';

const formData: AstrologyFormData = {
  name: '小宇',
  birthDate: { year: 1995, month: 10, day: 8 },
  topic: 'love',
  timePrecision: 'accurate',
  birthTime: { hour: '14', minute: '30' },
  approximateSlot: '',
  location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: 'first',
};

const at = new Date('2026-09-20T00:00:00.000Z');
const profile = mapFormToAstroProfile(formData)!;
const chartFacts = computeChartFactsAt(profile, at);
const analysis = analyzeChartFacts(chartFacts);
const report = buildLocalAstrologyReport(chartFacts, analysis, { topic: 'love', at });

function loginAs(id: string | null) {
  useAuthStore.setState({
    user: id
      ? ({ id, username: 'tester', role: 'user', tokens: 1000 } as never)
      : null,
    isAuthenticated: id !== null,
  });
}

describe('星座 v2 历史记录：一次写全与完整恢复', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [], legacyCleanupNoticeCount: 0 });
    useDestinyWorkspaceStore.setState({ astrology: createDefaultDestinyWorkspaceState().astrology });
    loginAs('user-1');
  });

  it('已登录：saveAstrologyHistoryRecord 一次写入完整 v2 reportData 并返回记录 id', () => {
    const id = saveAstrologyHistoryRecord(formData, chartFacts, analysis, report);
    expect(id).toBe(buildAstrologyLogicalId(formData));
    expect(typeof id).toBe('string');
    const item = useHistoryStore.getState().getItemById(id)!;
    expect(item.subType).toBe('astrology');
    const data = item.reportData as unknown as AstrologyReportPayload;
    expect(data.schemaVersion).toBe(2);
    expect(data.formData).toEqual(formData);
    expect(data.chartFacts).toEqual(chartFacts);
    expect(data.analysis).toEqual(analysis);
    expect(data.interpretation).toEqual(report);
    expect(typeof data.savedAt).toBe('string');
    expect('revisions' in data).toBe(false);
    expect('revision' in data).toBe(false);
    expect(item.preview).toContain(report.headline!.text.slice(0, 10));
  });

  it('未登录：防御性返回空串且不写入统一历史', () => {
    loginAs(null);
    const id = saveAstrologyHistoryRecord(formData, chartFacts, analysis, report);
    expect(id).toBe('');
    expect(useHistoryStore.getState().items).toHaveLength(0);
  });

  it('restoreAstrologyFromHistory 只认 v2：完整还原 formData/chartFacts/analysis/report', () => {
    saveAstrologyHistoryRecord(formData, chartFacts, analysis, report);
    const ok = restoreAstrologyFromHistory(buildAstrologyLogicalId(formData));
    expect(ok).toBe(true);
    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.step).toBe('result');
    expect(s.hasResult).toBe(true);
    expect(s.formData).toEqual(formData);
    expect(s.chartFacts).toEqual(chartFacts);
    expect(s.analysis).toEqual(analysis);
    expect(s.interpretation).toEqual({ status: 'ready', report });
  });

  it('非 v2 记录或不存在记录拒绝恢复，不误写工作区', () => {
    useHistoryStore.getState().addItem({
      id: 'legacy-astro',
      type: 'destiny',
      subType: 'astrology',
      title: '旧',
      preview: '',
      date: '2026-01-01',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      model: 'x',
      formData: formData as unknown as Record<string, unknown>,
      reportData: { chartFacts } as unknown as Record<string, unknown>,
      coreTone: '',
    });
    expect(restoreAstrologyFromHistory('legacy-astro')).toBe(false);
    expect(restoreAstrologyFromHistory('missing-id')).toBe(false);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
  });

  it('死链路导出已删除：不再导出修订合并、匿名迁移或匿名临时 store 接口', () => {
    expect('updateAstrologyHistoryInterpretation' in historyModule).toBe(false);
    expect('migrateTempRecordToHistory' in historyModule).toBe(false);
  });
});

describe('restoreAstrologyFromHistory 载荷完整性细粒度校验', () => {
  function pushCustomItem(reportData: unknown, itemFormData: unknown = formData): string {
    const id = `custom-${Math.random().toString(36).slice(2)}`;
    useHistoryStore.getState().addItem({
      id,
      type: 'destiny',
      subType: 'astrology',
      title: '自定义',
      preview: '',
      date: '2026-01-01',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      model: 'x',
      formData: itemFormData as Record<string, unknown>,
      reportData: reportData as Record<string, unknown>,
      coreTone: '',
    });
    return id;
  }

  it('reportData 为 null / undefined 或 schemaVersion=1 但其余字段齐全时均拒绝恢复', () => {
    for (const bad of [
      null,
      undefined,
      { schemaVersion: 1, formData, chartFacts, analysis, interpretation: report },
      { schemaVersion: 2, formData, analysis, interpretation: report },
      { schemaVersion: 2, formData, chartFacts, interpretation: report },
      { schemaVersion: 2, formData, chartFacts, analysis },
    ]) {
      const id = pushCustomItem(bad);
      expect(restoreAstrologyFromHistory(id)).toBe(false);
      expect(useDestinyWorkspaceStore.getState().astrology.chartFacts).toBeNull();
    }
  });

  it('payload.formData 存在但 birthDate 缺失时回退使用记录顶层 item.formData', () => {
    const payloadFormNoDate = { ...formData, birthDate: undefined, name: '载荷内无日期名字' };
    const id = pushCustomItem(
      { schemaVersion: 2, formData: payloadFormNoDate, chartFacts, analysis, interpretation: report, savedAt: new Date().toISOString() },
      { ...formData, name: '顶层表单名字' }
    );
    expect(restoreAstrologyFromHistory(id)).toBe(true);
    expect(useDestinyWorkspaceStore.getState().astrology.formData.birthDate).toEqual(formData.birthDate);
    expect(useDestinyWorkspaceStore.getState().astrology.formData.name).toBe('顶层表单名字');
  });
});
