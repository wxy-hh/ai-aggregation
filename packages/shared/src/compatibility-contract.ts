/**
 * compatibility-contract.ts —— 八字合盘领域契约权威定义（ADR-0093）
 *
 * 核心定义：
 * - 关系视角（恋爱、婚姻、朋友、合作）；
 * - 双人命盘确定性事实（天干地支、五行分布、完整度、用神参考与合拍底分）；
 * - 视角解读产物（关系维度三档、吸引与摩擦、相处节奏与本周行动）；
 * - 完整合盘报告 v2（四个视角一次给全，首屏零 AI）。
 *
 * 前后端统一从 @repo/shared 导入，严禁服务端反向依赖前端组件目录。
 */

/** 关系类型视角 */
export type RelationType = 'romance' | 'marriage' | 'friendship' | 'partnership';

/** 合盘关系维度三档 */
export type CompatibilityDimensionLevel = 'strong' | 'steady' | 'caution';

/** 盘面资料完整度 */
export type CompatibilityCompleteness = {
  self: 'full' | 'partial-time' | 'partial-location' | 'partial';
  partner: 'full' | 'partial-time' | 'partial-location' | 'partial';
  labels: string[];
};

/** 关系需求项 */
export type CompatibilityNeedItem = {
  text: string;
  why?: string;
  /** 对应的「当前关心」标签，用于前端即时重排 */
  tag?: string;
};

/** 相互吸引点 */
export type CompatibilityAttraction = {
  title: string;
  detail: string;
  why?: string;
  tag?: string;
};

/** 潜在磨合点 */
export type CompatibilityFriction = {
  trigger: string;
  reaction: string;
  action: string;
  why?: string;
  tag?: string;
};

/** 关系六维三档条目（不打分数，附一句依据） */
export type CompatibilityDimension = {
  key: string;
  label: string;
  level: CompatibilityDimensionLevel;
  note?: string;
};

/** 相处节奏建议节点 */
export type CompatibilityRhythmNode = {
  when: string;
  tone: 'warm' | 'patience' | 'advance';
  advice: string;
};

/** 本周相处行动建议 */
export type CompatibilityWeeklyAction = {
  id: string;
  text: string;
  done?: boolean;
  tag?: string;
};

/** 视角解读有效载荷 */
export type CompatibilityViewPayload = {
  relationType: RelationType;
  oneLiner: string;
  needs: { self: CompatibilityNeedItem[]; partner: CompatibilityNeedItem[] };
  attractions: CompatibilityAttraction[];
  frictions: CompatibilityFriction[];
  dimensions: CompatibilityDimension[];
  rhythm: CompatibilityRhythmNode[];
  weeklyActions: CompatibilityWeeklyAction[];
  disclaimers: string[];
};

/** 柱面要素摘要（年柱、月柱、日柱、时柱） */
export type CompatibilityPillarSummary = {
  label: string;
  name: string;
  stem: string;
  branch: string;
  element: string;
};

/** 单人用神与身强弱参考摘要（仅供展示与追问参考，不做喜忌互补） */
export type CompatibilityPersonAnalysisSummary = {
  strength: string;
  useful: string;
  method: string;
  structure: string;
};

/** 双人八字盘面确定性事实 */
export type CompatibilityChartFacts = {
  self: {
    name: string;
    dayMaster: string;
    dayMasterElement: string;
    pillars: CompatibilityPillarSummary[];
    elements: Array<{ key: string; label: string; value: number }>;
    /** 身强弱与用神参考（子平扶抑调候口径） */
    analysis?: CompatibilityPersonAnalysisSummary;
  };
  partner: {
    name: string;
    dayMaster: string;
    dayMasterElement: string;
    pillars: CompatibilityPillarSummary[];
    elements: Array<{ key: string; label: string; value: number }>;
    hasHourPillar: boolean;
    analysis?: CompatibilityPersonAnalysisSummary;
  };
  completeness: CompatibilityCompleteness;
  /** 确定性合拍指数 0–100 */
  score: number;
  scoreBand: 'high' | 'mid' | 'low';
  scoreHints: string[];
};

/** 完整的八字合盘报告（v2：四视角齐全、纯本地断语合成） */
export type CompatibilityReport = {
  schemaVersion?: 2;
  id: string;
  relationType: RelationType;
  focusTags: string[];
  chartFacts: CompatibilityChartFacts;
  views: Record<RelationType, CompatibilityViewPayload>;
  partnerDisplayName: string;
  createdAt: string;
  sourceBaziHistoryId?: string | null;
};
