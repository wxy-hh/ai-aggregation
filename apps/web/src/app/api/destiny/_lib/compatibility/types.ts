import type {
  CompatibilityAttraction,
  CompatibilityChartFacts,
  CompatibilityFriction,
  CompatibilityNeedItem,
  CompatibilityRhythmNode,
  CompatibilityWeeklyAction,
  RelationType,
} from '@repo/shared';

/** 合盘六维档位：较强 / 平稳 / 需留意 */
export type CompatDimensionLevel = 'strong' | 'steady' | 'caution';

/** 合盘六维条目（替代旧版数值 value，只给三档 + 一句依据） */
export type CompatDimension = {
  key: string;
  label: string;
  level: CompatDimensionLevel;
  note: string;
};

/** 合盘单个关系视角载荷（v2 服务端本地合成） */
export type CompatViewPayload = {
  relationType: RelationType;
  oneLiner: string;
  needs: { self: CompatibilityNeedItem[]; partner: CompatibilityNeedItem[] };
  attractions: CompatibilityAttraction[];
  frictions: CompatibilityFriction[];
  dimensions: CompatDimension[];
  rhythm: CompatibilityRhythmNode[];
  weeklyActions: CompatibilityWeeklyAction[];
  disclaimers: string[];
};

/** 合盘完整报告 v2：一次给全四个关系视角 */
export type CompatReport = {
  schemaVersion: 2;
  id: string;
  relationType: RelationType;
  focusTags: string[];
  chartFacts: CompatibilityChartFacts;
  views: Record<RelationType, CompatViewPayload>;
  partnerDisplayName: string;
  createdAt: string;
  sourceBaziHistoryId?: string | null;
};
