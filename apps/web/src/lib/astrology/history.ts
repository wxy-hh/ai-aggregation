/**
 * history.ts —— 星座寰宇 × 统一历史记录（ADR-0095 D7 v2 一次写全）
 *
 * 落点说明：当前统一历史的真值层是客户端 IndexedDB（`history-store`），
 * 本模块按现有规范写入 DestinyHistoryItem（subType='astrology'），
 * 恢复口径与其他学科一致（historyId → workspace 结果页）。
 *
 * 关键规则：
 * - 首屏单次 JSON 返回完整 { chartFacts, analysis, report } 后一次性写入 v2 `reportData`；
 * - 旧版（`schemaVersion !== 2`）星座档案已由 `cleanLegacyAstrologyItems` 在水合时静默清理，永不恢复；
 * - 不保留匿名 sessionStorage 临时记录与迁移确认流程（首屏接口需登录）；
 * - 仅已登录用户写统一历史；防御性判断未登录时直接返回空串。
 */

import { useAuthStore } from '@/stores/auth-store';
import { useHistoryStore } from '@/stores/history-store';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { createDestinyHistoryItem } from '@/lib/utils/history-helpers';
import type { DestinyHistoryItem } from '@/types/history';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import type { AstrologyChartFacts } from '@repo/destiny-engine/astrology';
import type { AstrologyChartAnalysis } from '@repo/destiny-engine/astrology';
import type { AstrologyInterpretationReport } from '@repo/destiny-engine/astrology';
import { ZODIAC_CN } from '@repo/destiny-engine/astrology';

/** 历史记录 model 字段：本地星历 + 断语库确定性生成（不调用模型） */
const ASTROLOGY_HISTORY_MODEL = 'astro-local-v2';

/** v2 reportData 负载：一次写全，永不修订叠加 */
export interface AstrologyReportPayload {
  schemaVersion: 2;
  formData: AstrologyFormData;
  chartFacts: AstrologyChartFacts;
  analysis: AstrologyChartAnalysis;
  interpretation: AstrologyInterpretationReport;
  savedAt: string;
}

/** 稳定短哈希（djb2）：用于把出生城市编入逻辑记录 id，无需引入新依赖 */
function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/**
 * 逻辑记录 id：由出生日期 + 城市（名称+经纬度+时区）决定。
 * 改时间精度或出生时刻 → 更新同一记录；改日期或城市 → 新 id（新记录）。
 */
export function buildAstrologyLogicalId(formData: AstrologyFormData): string {
  const date = formData.birthDate;
  const dateKey = date
    ? `${date.year}${String(date.month).padStart(2, '0')}${String(date.day).padStart(2, '0')}`
    : 'nodate';
  const loc = formData.location;
  const cityKey = hashText(`${loc.name}|${loc.lat}|${loc.lon}|${loc.timezone}`);
  return `astrology-${dateKey}-${cityKey}`;
}

/** 低敏摘要与标题：标题含昵称，摘要取主轴一句话（缺失时回退日月星座） */
function buildTitleAndPreview(
  formData: AstrologyFormData,
  facts: AstrologyChartFacts,
  headlineText?: string | null
) {
  const name = formData.name.trim() || '星盘主人';
  const title = `星座寰宇 · ${name}的本命星盘`;
  const signOf = (body: 'sun' | 'moon') => facts.planets.find((p) => p.body === body)?.sign ?? null;
  const sunSign = signOf('sun');
  const moonSign = signOf('moon');
  const coreTone =
    sunSign && moonSign
      ? `太阳${ZODIAC_CN[sunSign].slice(0, -1)}·月亮${ZODIAC_CN[moonSign].slice(0, -1)}`
      : '本命星盘';
  const fallbackPreview =
    sunSign && moonSign ? `太阳${ZODIAC_CN[sunSign]} · 月亮${ZODIAC_CN[moonSign]}` : '本命星盘结果';
  const preview = (headlineText || fallbackPreview).slice(0, 150);
  return { title, preview, coreTone };
}

/**
 * 一次写全 v2 历史记录并返回记录 id。
 * 已登录用户写入 `history-store`（与命理档案库共享存储）；未登录返回空串不存任何临时记录。
 */
export function saveAstrologyHistoryRecord(
  formData: AstrologyFormData,
  chartFacts: AstrologyChartFacts,
  analysis: AstrologyChartAnalysis,
  report: AstrologyInterpretationReport
): string {
  if (!useAuthStore.getState().user) return '';
  const id = buildAstrologyLogicalId(formData);
  const existing = useHistoryStore.getState().getItemById(id);
  const payload: AstrologyReportPayload = {
    schemaVersion: 2,
    formData,
    chartFacts,
    analysis,
    interpretation: report,
    savedAt: new Date().toISOString(),
  };
  const { title, preview, coreTone } = buildTitleAndPreview(formData, chartFacts, report.headline?.text);
  const item: DestinyHistoryItem = createDestinyHistoryItem(
    'astrology',
    formData as unknown as Record<string, unknown>,
    payload as unknown as Record<string, unknown>,
    ASTROLOGY_HISTORY_MODEL,
    { id, title, preview, coreTone }
  );
  if (existing) item.createdAt = existing.createdAt;
  useHistoryStore.getState().addItem(item);
  return id;
}

/**
 * 从统一历史恢复 v2 记录：
 * 校验 `schemaVersion === 2` 与完整载荷后，一次还原表单、星盘事实、规则分析与 ready 报告。
 */
export function restoreAstrologyFromHistory(historyId: string): boolean {
  const item = useHistoryStore.getState().getItemById(historyId);
  if (item?.type !== 'destiny' || item.subType !== 'astrology') return false;
  const payload = item.reportData as unknown as AstrologyReportPayload | null;
  if (
    !payload ||
    payload.schemaVersion !== 2 ||
    !payload.chartFacts ||
    !payload.analysis ||
    !payload.interpretation
  ) {
    return false;
  }
  const formData =
    payload.formData && payload.formData.birthDate
      ? payload.formData
      : (item.formData as unknown as AstrologyFormData);
  useDestinyWorkspaceStore.getState().restoreAstrologyWorkspace({
    formData,
    chartFacts: payload.chartFacts,
    analysis: payload.analysis,
    interpretation: payload.interpretation,
  });
  return true;
}
