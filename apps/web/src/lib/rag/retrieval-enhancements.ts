/**
 * RAG 多来源检索增强与消融对照模块（工单 21）
 *
 * 设计契约：
 * 1. 所有增强能力均通过 RetrievalEnhancementFlags 独立控制与回退，默认全部为 false 保持基线。
 * 2. extractVerificationSubTargets 支持不含「和」「分别」的多跳/多维度问题拆解，不依赖原型并列硬正则。
 * 3. supplementMissingSourcesFromFusionPool 仅从 RRF 融合候选池补入因精排挤出的缺失独立来源，
 *    强制核对地点/实体/型号一致性以拦截邻站高分干扰片；无依据时如实披露缺口，不冒充查全。
 * 4. runRetrievalAblationComparison 按题集（专项 25 / 通用 39 / 扩展盲测）与聊天模式（普通单聊 / Agent）
 *    分开统计真实分母、失败、重试、盲核差异、最近秩 P50/P95（不相加分段 P95）、实报/估算成本与独立收益裁决。
 */

import type { RetrievedChunk } from '@repo/shared';

/**
 * 可独立开关与回退的检索增强配置（全部默认 false）
 */
export interface RetrievalEnhancementFlags {
  /** 是否开启文件名与标题仅增强词法索引 */
  enableHeadingLexicalBoost: boolean;
  /** 是否开启 Cross-Encoder 语义重排 */
  enableRerank: boolean;
  /** 是否开启多来源综合题从 RRF 融合池补证 */
  enableMultiSourceSupplement: boolean;
  /** 是否开启多步子查询拆分检索 */
  enableMultiStepSubQuery: boolean;
}

/**
 * 检索增强默认配置（基线状态：全部关闭）
 */
export const DEFAULT_RETRIEVAL_ENHANCEMENTS: RetrievalEnhancementFlags = {
  enableHeadingLexicalBoost: false,
  enableRerank: false,
  enableMultiSourceSupplement: false,
  enableMultiStepSubQuery: false,
};

/**
 * 核验子目标结构
 */
export interface VerificationSubTarget {
  /** 子目标标识 */
  id: string;
  /** 子目标简要标签 */
  label: string;
  /** 子目标原始片段文本 */
  text: string;
  /** 核心检索与匹配词项 */
  keywords: string[];
  /** 强一致性约束实体（地点/车站/型号代码，冲突时拒绝放行） */
  strictEntities: string[];
}

/**
 * 单个子目标的依据覆盖状态
 */
export interface SubTargetCoverageItem {
  targetId: string;
  label: string;
  status: 'covered' | 'missing';
  matchedChunkIds: string[];
  matchedDocumentIds: string[];
  gapReason?: string;
}

/**
 * 多子目标整体覆盖报告
 */
export interface SubTargetCoverageReport {
  items: SubTargetCoverageItem[];
  coveredCount: number;
  totalCount: number;
  allCovered: boolean;
  missingTargets: string[];
}

/**
 * 多来源补证输出结果
 */
export interface MultiSourceSupplementResult {
  finalChunks: RetrievedChunk[];
  supplementedChunks: RetrievedChunk[];
  subTargetCoverage: SubTargetCoverageReport;
  interferenceChunkIds: string[];
  interferenceRate: number;
}

/** 评测题集分类 */
export type EvalSuiteKind = 'special_25' | 'general_39' | 'extended_blind';

/** 聊天模式分类 */
export type EvalChatMode = 'single_chat' | 'agent';

/** 成本来源 */
export type EvalCostSource = 'reported' | 'estimated' | 'unknown';

/**
 * 单条消融对照试次记录
 */
export interface AblationTrialRecord {
  /** 对照臂标识：baseline 或单个增强开关名 */
  arm: string;
  /** 题集类别 */
  suiteKind: EvalSuiteKind;
  /** 聊天模式 */
  chatMode: EvalChatMode;
  /** 题目唯一 ID */
  questionId: string;
  /** 是否通过 */
  passed: boolean;
  /** 失败原因（仅未通过时填写） */
  failedReason?: string;
  /** 实际重试次数 */
  retries: number;
  /** 盲核与自动判定是否存在差异 */
  blindAuditDiff: boolean;
  /** 端到端总耗时（毫秒） */
  totalLatencyMs: number;
  /** 各分段耗时（毫秒，仅供诊断展示，绝不相加分段 P95 充当总 P95） */
  stageLatenciesMs?: Record<string, number>;
  /** 本次成本（元） */
  costRmb: number | null;
  /** 成本来源 */
  costSource: EvalCostSource;
  /** 干扰片进入率（0~1） */
  interferenceRate: number;
}

/**
 * 消融对照分桶统计结果
 */
export interface AblationBucketSummary {
  arm: string;
  suiteKind: EvalSuiteKind;
  chatMode: EvalChatMode;
  denominator: number;
  passedCount: number;
  passRate: number;
  failedItems: Array<{ questionId: string; reason: string }>;
  totalRetries: number;
  blindAuditDiffCount: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  reportedCostRmb: number;
  estimatedCostRmb: number;
  unknownCostCount: number;
  avgInterferenceRate: number;
}

/**
 * 增强臂相对基线的独立收益裁决
 */
export interface AblationDecision {
  arm: string;
  suiteKind: EvalSuiteKind;
  chatMode: EvalChatMode;
  recommendation: 'adopt_candidate' | 'keep_baseline';
  passRateDelta: number;
  p95LatencyIncreaseRatio: number | null;
  costIncreaseRatio: number | null;
  interferenceRateDelta: number;
  reason: string;
}

/**
 * 消融对照综合报告
 */
export interface RetrievalAblationReport {
  buckets: AblationBucketSummary[];
  decisions: AblationDecision[];
}

/** 常见无区分度停用词 */
const STOP_WORDS = new Set([
  '请问',
  '请核对',
  '核对',
  '查询',
  '再查',
  '同时',
  '确认',
  '以及',
  '如何',
  '是多少',
  '什么',
  '需要',
  '预留',
  '多少',
  '关于',
  '一下',
  '怎么',
  '是否',
  '可以',
  '我们',
  '当前',
  '这个',
  '那个',
  '如果',
  '叠加',
  '后的',
]);

/**
 * 提取强一致性约束实体（车站/机场/城市后缀地名、字母数字型号代码）
 */
function extractStrictEntities(text: string): string[] {
  const entities = new Set<string>();

  // 车站/机场/站点名称（如 北京南站、上海虹桥站、杭州东站）
  const stationMatches = text.match(/[\u4e00-\u9fa5]{2,6}(?:南站|北站|东站|西站|虹桥站|虹桥|站|机场)/g);
  if (stationMatches) {
    for (const m of stationMatches) {
      const cleaned = m.replace(/^(?:请核对|核对|查询|再查|同时确认|确认|从|至|到|在)/, '');
      if (cleaned.length >= 2) entities.add(cleaned);
    }
  }

  // 型号或规则编号（如 A-200、ADR-0008、ZX94）
  const modelMatches = text.match(/\b[A-Z]{1,4}[-_]?\d{2,5}\b/g);
  if (modelMatches) {
    for (const m of modelMatches) entities.add(m);
  }

  return Array.from(entities);
}

/**
 * 从子目标文本中提取可用于匹配切片的核心词项（兼顾中文词块与型号数字）
 */
function extractKeywords(text: string): string[] {
  const keywords = new Set<string>();

  // 提取字母数字标识符
  const alnum = text.match(/[A-Za-z0-9][A-Za-z0-9_-]{1,15}/g);
  if (alnum) {
    for (const token of alnum) {
      if (!STOP_WORDS.has(token)) keywords.add(token);
    }
  }

  // 提取高价值中文业务词根与 2~4 字片段
  const chineseBlocks = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? []; // qa-mutate-ignore: match() 仅返回匹配数组或 null，?? 与 || 语义等价
  const domainTerms = [
    '票价',
    '二等座',
    '一等座',
    '退票',
    '手续费',
    '扣费',
    '比例',
    '发票',
    '抬头',
    '餐车',
    '套餐',
    '价格',
    '冷却',
    '时长',
    '熔断',
    '高温',
    '双机',
    '热备',
    '切换',
    '退款',
    '配额',
    '超时',
    ' SLA',
  ];

  for (const term of domainTerms) {
    const t = term.trim();
    if (text.includes(t)) {
      keywords.add(t);
    }
  }

  for (const block of chineseBlocks) {
    const trimmed = block.trim();
    if (trimmed.length >= 2 && trimmed.length <= 6 && !STOP_WORDS.has(trimmed)) {
      keywords.add(trimmed);
    } else if (trimmed.length > 6) {
      // 对长中文子句抽取关键实体与常见 2 字/3 字语义片
      for (const ent of extractStrictEntities(trimmed)) {
        keywords.add(ent);
      }
      // 保留前中后少量实词片段以避免整句无法命中
      const tail = trimmed.slice(-4);
      const mid = trimmed.slice(Math.floor(trimmed.length / 2) - 2, Math.floor(trimmed.length / 2) + 2);
      if (tail.length >= 2 && !STOP_WORDS.has(tail)) keywords.add(tail);
      if (mid.length >= 2 && !STOP_WORDS.has(mid)) keywords.add(mid);
    }
  }

  return Array.from(keywords).filter((k) => k.length >= 2);
}

/**
 * 拆解多跳/多维度问题的核验子目标
 * 支持不含「和」「分别」的问题（通过分号、问号、逗号连接词及条件递进拆分）
 */
export function extractVerificationSubTargets(query: string): VerificationSubTarget[] {
  const normalized = (query || '').trim();
  if (!normalized) return [];

  // 先按强分隔符与常见多步衔接词拆分为候选子句
  const rawParts = normalized
    .split(/(?:[；;。？?！!]+|\s*(?:再查|同时确认|同时|并确认|并且|另外|以及|若叠加|然后|再核对)\s*|[，,](?=.{4,}))/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);

  const uniqueParts = rawParts.length > 0 ? rawParts : [normalized];
  const targets: VerificationSubTarget[] = [];

  for (let i = 0; i < uniqueParts.length; i++) {
    const text = uniqueParts[i]!;
    const keywords = extractKeywords(text);
    const strictEntities = extractStrictEntities(text);
    if (keywords.length === 0 && strictEntities.length === 0) continue;

    // 去重并生成紧凑标签
    const label = text.length > 24 ? `${text.slice(0, 24)}…` : text;
    targets.push({
      id: `sub_${targets.length + 1}`,
      label,
      text,
      keywords: Array.from(new Set([...strictEntities, ...keywords])),
      strictEntities,
    });
  }

  if (targets.length === 0) {
    return [
      {
        id: 'sub_1',
        label: normalized.length > 24 ? `${normalized.slice(0, 24)}…` : normalized,
        text: normalized,
        keywords: extractKeywords(normalized),
        strictEntities: extractStrictEntities(normalized),
      },
    ];
  }

  return targets;
}

/**
 * 判断候选切片是否与子目标存在强实体（地点/车站）冲突
 * 例如：子目标要求「北京南站至上海虹桥」，而候选切片写的是「杭州东站至上海虹桥」且不含「北京南站」
 */
function hasStrictEntityConflict(target: VerificationSubTarget, chunkText: string): boolean {
  if (target.strictEntities.length === 0) return false;

  const chunkStations = extractStrictEntities(chunkText).filter((e) =>
    /(?:站|机场)$/.test(e)
  );
  const targetStations = target.strictEntities.filter((e) => /(?:站|机场)$/.test(e));

  if (targetStations.length > 0 && chunkStations.length > 0) {
    // 任一目标车站未在切片出现，且切片出现其他车站 → 视为邻站/跨地点冲突
    const missingStations = targetStations.filter((st) => !chunkText.includes(st));
    const foreignStations = chunkStations.filter(
      (cs) => !targetStations.some((ts) => ts.includes(cs) || cs.includes(ts))
    );
    if (missingStations.length > 0 && foreignStations.length > 0) {
      return true;
    }
  }

  // 检查非车站类的型号冲突
  const targetModels = target.strictEntities.filter((e) => /^[A-Z]{1,4}[-_]?\d{2,5}$/.test(e));
  const chunkModels = extractStrictEntities(chunkText).filter((e) => /^[A-Z]{1,4}[-_]?\d{2,5}$/.test(e));
  if (targetModels.length > 0 && chunkModels.length > 0) {
    const missingModels = targetModels.filter((m) => !chunkText.includes(m));
    const foreignModels = chunkModels.filter((cm) => !targetModels.includes(cm));
    if (missingModels.length > 0 && foreignModels.length > 0) {
      return true;
    }
  }

  return false;
}

/**
 * 计算切片对指定子目标的有效支撑得分（冲突时直接返回 -1）
 */
function scoreChunkForTarget(target: VerificationSubTarget, chunk: RetrievedChunk): number {
  const combined = `${chunk.documentName}\n${chunk.content}`;
  if (hasStrictEntityConflict(target, combined)) {
    return -1;
  }

  let matchedCount = 0;
  let coreTopicMatched = false;

  // 去除纯地点实体后的主题关键词
  const topicKeywords = target.keywords.filter((kw) => !target.strictEntities.includes(kw));
  for (const kw of topicKeywords) {
    if (combined.includes(kw)) {
      matchedCount += 1;
      coreTopicMatched = true;
    }
  }

  // 如果存在主题词但一个都未命中，不足以支撑该子目标
  if (topicKeywords.length > 0 && !coreTopicMatched) {
    return 0;
  }

  for (const ent of target.strictEntities) {
    if (combined.includes(ent)) {
      matchedCount += 1.5;
    }
  }

  return matchedCount;
}

/**
 * 综合题补证：从 RRF 融合候选池补回因精排被挤出的缺失独立来源文档切片
 * 同时拦截地点/型号不符的高分干扰片，并逐项输出已找到依据与缺口报告
 */
export function supplementMissingSourcesFromFusionPool(params: {
  query: string;
  rerankedChunks: RetrievedChunk[];
  fusionPool: RetrievedChunk[];
  maxFinalChunks?: number;
}): MultiSourceSupplementResult {
  const { query, rerankedChunks, fusionPool, maxFinalChunks = 20 } = params;
  const targets = extractVerificationSubTargets(query);

  const finalChunks = [...rerankedChunks];
  const existingChunkIds = new Set(finalChunks.map((c) => c.chunkId));
  const usedDocIds = new Set(finalChunks.map((c) => c.documentId));
  const supplementedChunks: RetrievedChunk[] = [];
  const interferenceChunkIds = new Set<string>();

  // 检测既有精排结果中是否存在明显实体冲突的干扰片
  for (const chunk of finalChunks) {
    const scores = targets.map((t) => scoreChunkForTarget(t, chunk));
    const hasPositive = scores.some((s) => s > 0);
    const hasConflict = scores.some((s) => s < 0);
    if (!hasPositive && hasConflict) {
      interferenceChunkIds.add(chunk.chunkId);
    }
  }

  // 逐个子目标检查覆盖与缺失，必要时从融合候选池补充独立来源文档
  const coverageItems: SubTargetCoverageItem[] = [];

  for (const target of targets) {
    let matched = finalChunks.filter((c) => scoreChunkForTarget(target, c) > 0);

    if (matched.length === 0 && finalChunks.length < maxFinalChunks) {
      // 优先选择未出现在既有结果中的独立来源文档切片
      const rankedCandidates = fusionPool
        .filter((c) => !existingChunkIds.has(c.chunkId))
        .map((c) => ({
          chunk: c,
          supportScore: scoreChunkForTarget(target, c),
          isNewDoc: !usedDocIds.has(c.documentId),
        }))
        .filter((entry) => entry.supportScore > 0)
        .sort((a, b) => {
          if (a.isNewDoc !== b.isNewDoc) return a.isNewDoc ? -1 : 1;
          if (b.supportScore !== a.supportScore) return b.supportScore - a.supportScore;
          return (b.chunk.rrfScore ?? b.chunk.score) - (a.chunk.rrfScore ?? a.chunk.score);
        });

      const best = rankedCandidates[0];
      if (best) {
        finalChunks.push(best.chunk);
        supplementedChunks.push(best.chunk);
        existingChunkIds.add(best.chunk.chunkId);
        usedDocIds.add(best.chunk.documentId);
        matched = [best.chunk];
      }
    }

    if (matched.length > 0) {
      coverageItems.push({
        targetId: target.id,
        label: target.label,
        status: 'covered',
        matchedChunkIds: matched.map((c) => c.chunkId),
        matchedDocumentIds: Array.from(new Set(matched.map((c) => c.documentId))),
      });
    } else {
      coverageItems.push({
        targetId: target.id,
        label: target.label,
        status: 'missing',
        matchedChunkIds: [],
        matchedDocumentIds: [],
        gapReason: '融合候选池中未找到与实体/地点一致的可核验依据',
      });
    }
  }

  const coveredCount = coverageItems.filter((item) => item.status === 'covered').length;
  const missingTargets = coverageItems
    .filter((item) => item.status === 'missing')
    .map((item) => item.label);

  const interferenceRate =
    finalChunks.length > 0
      ? Number((interferenceChunkIds.size / finalChunks.length).toFixed(4))
      : 0;

  return {
    finalChunks,
    supplementedChunks,
    subTargetCoverage: {
      items: coverageItems,
      coveredCount,
      totalCount: coverageItems.length,
      allCovered: coverageItems.length > 0 && coveredCount === coverageItems.length,
      missingTargets,
    },
    interferenceChunkIds: Array.from(interferenceChunkIds),
    interferenceRate,
  };
}

/**
 * 最近秩百分位数计算（空样本返回 null，避免伪造 0ms）
 */
function nearestRank(values: number[], percentile: number): number | null {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((percentile / 100) * sorted.length));
  return sorted[Math.min(rank - 1, sorted.length - 1)]!;
}

/**
 * 按题集（special_25 / general_39 / extended_blind）与聊天模式（single_chat / agent）
 * 对照统计各检索增强臂与基线，并逐臂给出可独立回退的收益裁决
 */
export function runRetrievalAblationComparison(
  records: AblationTrialRecord[],
  thresholds: {
    maxP95LatencyIncreaseRatio?: number;
    maxCostIncreaseRatio?: number;
  } = {}
): RetrievalAblationReport {
  const maxP95Ratio = thresholds.maxP95LatencyIncreaseRatio ?? 0.5;
  const maxCostRatio = thresholds.maxCostIncreaseRatio ?? 0.5;

  const groupMap = new Map<string, AblationTrialRecord[]>();
  for (const rec of records) {
    const key = `${rec.arm}__${rec.suiteKind}__${rec.chatMode}`;
    const list = groupMap.get(key) ?? [];
    list.push(rec);
    groupMap.set(key, list);
  }

  const buckets: AblationBucketSummary[] = [];
  for (const group of groupMap.values()) {
    const first = group[0]!;
    const denominator = group.length;
    const passedCount = group.filter((r) => r.passed).length;
    const failedItems = group
      .filter((r) => !r.passed)
      .map((r) => ({
        questionId: r.questionId,
        reason: r.failedReason ?? '未通过断言',
      }));
    const totalRetries = group.reduce((sum, r) => sum + r.retries, 0);
    const blindAuditDiffCount = group.filter((r) => r.blindAuditDiff).length;
    const latencies = group.map((r) => r.totalLatencyMs);

    let reportedCostRmb = 0;
    let estimatedCostRmb = 0;
    let unknownCostCount = 0;
    for (const r of group) {
      if (r.costSource === 'reported' && typeof r.costRmb === 'number') {
        reportedCostRmb += r.costRmb;
      } else if (r.costSource === 'estimated' && typeof r.costRmb === 'number') {
        estimatedCostRmb += r.costRmb;
      } else {
        unknownCostCount += 1;
      }
    }

    const avgInterferenceRate =
      denominator > 0
        ? Number(
            (group.reduce((sum, r) => sum + r.interferenceRate, 0) / denominator).toFixed(4)
          )
        : 0;

    buckets.push({
      arm: first.arm,
      suiteKind: first.suiteKind,
      chatMode: first.chatMode,
      denominator,
      passedCount,
      passRate: denominator > 0 ? Number((passedCount / denominator).toFixed(4)) : 0,
      failedItems,
      totalRetries,
      blindAuditDiffCount,
      p50LatencyMs: nearestRank(latencies, 50),
      p95LatencyMs: nearestRank(latencies, 95),
      reportedCostRmb: Number(reportedCostRmb.toFixed(6)),
      estimatedCostRmb: Number(estimatedCostRmb.toFixed(6)),
      unknownCostCount,
      avgInterferenceRate,
    });
  }

  const baselineMap = new Map<string, AblationBucketSummary>();
  for (const b of buckets) {
    if (b.arm === 'baseline') {
      baselineMap.set(`${b.suiteKind}__${b.chatMode}`, b);
    }
  }

  const decisions: AblationDecision[] = [];
  for (const b of buckets) {
    if (b.arm === 'baseline') continue;
    const base = baselineMap.get(`${b.suiteKind}__${b.chatMode}`);
    if (!base) {
      decisions.push({
        arm: b.arm,
        suiteKind: b.suiteKind,
        chatMode: b.chatMode,
        recommendation: 'keep_baseline',
        passRateDelta: 0,
        p95LatencyIncreaseRatio: null,
        costIncreaseRatio: null,
        interferenceRateDelta: 0,
        reason: '缺少同题集同模式的基线样本，无法证明独立收益，保持基线',
      });
      continue;
    }

    const passRateDelta = Number((b.passRate - base.passRate).toFixed(4));
    const interferenceRateDelta = Number(
      (b.avgInterferenceRate - base.avgInterferenceRate).toFixed(4)
    );
    const p95LatencyIncreaseRatio =
      base.p95LatencyMs && base.p95LatencyMs > 0 && b.p95LatencyMs !== null
        ? Number(((b.p95LatencyMs - base.p95LatencyMs) / base.p95LatencyMs).toFixed(4))
        : null;
    const baseTotalCost = base.reportedCostRmb + base.estimatedCostRmb;
    const candTotalCost = b.reportedCostRmb + b.estimatedCostRmb;
    const costIncreaseRatio =
      baseTotalCost > 0
        ? Number(((candTotalCost - baseTotalCost) / baseTotalCost).toFixed(4))
        : null;

    const latencyAcceptable =
      p95LatencyIncreaseRatio === null || p95LatencyIncreaseRatio <= maxP95Ratio;
    const costAcceptable =
      costIncreaseRatio === null || costIncreaseRatio <= maxCostRatio;

    if (passRateDelta > 0 && latencyAcceptable && costAcceptable && interferenceRateDelta <= 0) {
      decisions.push({
        arm: b.arm,
        suiteKind: b.suiteKind,
        chatMode: b.chatMode,
        recommendation: 'adopt_candidate',
        passRateDelta,
        p95LatencyIncreaseRatio,
        costIncreaseRatio,
        interferenceRateDelta,
        reason: `通过率提升 ${(passRateDelta * 100).toFixed(1)}%，干扰片率未升高且等待/成本在阈值内，可保留为独立候选增强`,
      });
    } else {
      const rejectReasons: string[] = [];
      if (passRateDelta <= 0) rejectReasons.push('未证明独立通过率收益');
      if (!latencyAcceptable) rejectReasons.push('P95 等待增幅超阈值');
      if (!costAcceptable) rejectReasons.push('成本增幅超阈值');
      if (interferenceRateDelta > 0) rejectReasons.push('干扰片率上升');

      decisions.push({
        arm: b.arm,
        suiteKind: b.suiteKind,
        chatMode: b.chatMode,
        recommendation: 'keep_baseline',
        passRateDelta,
        p95LatencyIncreaseRatio,
        costIncreaseRatio,
        interferenceRateDelta,
        reason: `${rejectReasons.join('；')}，保持基线`,
      });
    }
  }

  return { buckets, decisions };
}
