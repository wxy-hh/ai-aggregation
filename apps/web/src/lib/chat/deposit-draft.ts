/**
 * 主动沉淀草稿与中断提炼领域规则（工单 24 / ADR-0107）
 *
 * 在不修改 @repo/shared 的前提下，本地扩展提炼接口 Schema，并提供：
 * 1. 从来源消息/产物推导未完成、部分有据、双限并存与最小来源约束；
 * 2. 提取缺失子问题关键词并同步收窄过滤相似问；
 * 3. 提交确认前的完整性确认与范围收窄联合校验；
 * 4. 生成稳定的防重操作键（同一草稿重试复用，显式另存时换新键）。
 */

import { z } from 'zod';
import {
  distillFaqRequestSchema,
  distillFaqResponseSchema,
  type Artifact,
  type HistorySourceProofMode,
} from '@repo/shared';
import type { Message, MessageDeliveryState } from '@/types/chat-message';

/** 来源交付状态枚举 Schema */
const draftDeliveryStateSchema = z.enum([
  'complete',
  'incomplete',
  'stop_requested',
  'stopped',
]);

/** 本地扩展的 FAQ 提炼请求 Schema */
export const distillFaqDraftRequestSchema = distillFaqRequestSchema.extend({
  sourceDeliveryState: draftDeliveryStateSchema.optional(),
  evidenceGap: z
    .object({
      partial: z.boolean(),
      missingSummary: z.string().max(500).optional(),
    })
    .optional(),
  missingTopics: z.array(z.string().min(1).max(100)).max(20).optional(),
});

export type DistillFaqDraftRequestInput = z.infer<typeof distillFaqDraftRequestSchema>;

/** 本地扩展的 FAQ 提炼响应 Schema */
export const distillFaqDraftResponseSchema = distillFaqResponseSchema.extend({
  fallbackReferenceOnly: z.boolean().optional(),
  referenceOriginalQuery: z.string().max(2000).optional(),
  referenceOriginalAnswer: z.string().max(10000).optional(),
  requiresCompletenessConfirmation: z.boolean().optional(),
  requiresScopeNarrowing: z.boolean().optional(),
  removedSimilarQuestions: z.array(z.string()).max(10).optional(),
});

export type DistillFaqDraftResponseData = z.infer<typeof distillFaqDraftResponseSchema>;

/** 最小来源定位条目（修改草稿不会解除该来源约束） */
export interface DraftProvenanceSource {
  knowledgeBaseId?: string;
  documentId?: string;
  documentName?: string;
  documentVersion?: number;
  faqId?: string;
}

/** 草稿继承的来源约束快照 */
export interface DraftProvenanceSnapshot {
  mode: HistorySourceProofMode;
  sources: DraftProvenanceSource[];
  faqIds: string[];
  sourceProofToken?: string;
  derivedFromMessageIds?: string[];
  hasBoundSources: boolean;
}

/** 消息草稿限制推导结果 */
export interface MessageDraftRestrictions {
  isIncomplete: boolean;
  hasEvidenceGap: boolean;
  bothRestricted: boolean;
  sourceDeliveryState: MessageDeliveryState;
  missingSummary?: string;
  missingTopics: string[];
  provenance: DraftProvenanceSnapshot;
}

/** 产物草稿限制推导结果 */
export interface ArtifactDraftRestrictions {
  isIncomplete: boolean;
  status: Artifact['status'];
  reason?: string;
}

/** 相似问清洗结果 */
export interface NarrowedSimilarQuestionsResult {
  kept: string[];
  removed: string[];
}

/** 草稿确认前校验输入 */
export interface ValidateDepositDraftInput {
  targetKbId: string;
  question: string;
  answer: string;
  similarQuestions: string[];
  isIncomplete: boolean;
  completenessConfirmed: boolean;
  hasEvidenceGap: boolean;
  missingTopics: string[];
}

/** 草稿确认前校验结果 */
export interface ValidateDepositDraftResult {
  valid: boolean;
  errors: string[];
  fieldErrors: {
    kb?: string;
    question?: string;
    answer?: string;
    completeness?: string;
    similarQuestions?: string[];
  };
}

/** 已有入库条目展示形状（对齐工单 23 的 409 ALREADY_DEPOSITED 返回） */
export interface ExistingDepositItem {
  id?: string;
  title?: string;
  question?: string;
  knowledgeBaseId?: string;
  knowledgeBaseName?: string;
  version?: number | string;
  updatedAt?: string;
  status?: string;
}

/** 归一化去重键 */
function buildSourceDedupKey(src: DraftProvenanceSource): string {
  return [
    src.knowledgeBaseId ?? '', // qa-mutate-ignore: ID 字段为字符串或空值，join('|') 中空串与缺省等价
    src.documentId ?? '', // qa-mutate-ignore: ID 字段为字符串或空值，join('|') 中空串与缺省等价
    src.documentVersion ?? '',
    src.faqId ?? '', // qa-mutate-ignore: ID 字段为字符串或空值，join('|') 中空串与缺省等价
  ].join('|');
}

/** 从消息中提取最小来源约束快照 */
function extractDraftProvenance(message?: Message | null): DraftProvenanceSnapshot {
  if (!message) {
    return { mode: 'no_kb', sources: [], faqIds: [], hasBoundSources: false };
  }

  const sourceMap = new Map<string, DraftProvenanceSource>();
  const faqIdSet = new Set<string>();

  const registerSource = (raw: DraftProvenanceSource) => {
    if (!raw.documentId && !raw.faqId) return;
    const key = buildSourceDedupKey(raw);
    const existing = sourceMap.get(key);
    if (existing) {
      if (!existing.documentName && raw.documentName) {
        existing.documentName = raw.documentName;
      }
      if (!existing.knowledgeBaseId && raw.knowledgeBaseId) { // qa-mutate-ignore: knowledgeBaseId 参与去重键，同一键下不可能出现空值被非空值补齐
        existing.knowledgeBaseId = raw.knowledgeBaseId;
      }
      return;
    }
    sourceMap.set(key, {
      ...(raw.knowledgeBaseId ? { knowledgeBaseId: raw.knowledgeBaseId } : {}),
      ...(raw.documentId ? { documentId: raw.documentId } : {}),
      ...(raw.documentName ? { documentName: raw.documentName } : {}),
      ...(raw.documentVersion !== undefined ? { documentVersion: raw.documentVersion } : {}),
      ...(raw.faqId ? { faqId: raw.faqId } : {}),
    });
  };

  if (message.sourceProof) {
    for (const s of message.sourceProof.sources ?? []) { // qa-mutate-ignore: sources 仅可能为数组或 undefined，?? 与 || 语义等价
      registerSource({
        knowledgeBaseId: s.knowledgeBaseId,
        documentId: s.documentId,
        documentVersion: s.documentVersion,
        faqId: s.faqId,
      });
    }
    for (const faqId of message.sourceProof.faqIds ?? []) { // qa-mutate-ignore: faqIds 仅可能为数组或 undefined，?? 与 || 语义等价
      if (faqId.trim()) faqIdSet.add(faqId.trim());
    }
  }

  if (message.citations) {
    for (const anchor of Object.values(message.citations)) {
      if (!anchor || !anchor.documentId) continue;
      registerSource({
        knowledgeBaseId: anchor.knowledgeBaseId,
        documentId: anchor.documentId,
        documentName: anchor.documentName || undefined,
        documentVersion: anchor.documentVersion > 0 ? anchor.documentVersion : undefined,
      });
    }
  }

  for (const adopted of message.retrievalResult?.adoptedFaqs ?? []) {
    if (adopted.faqId?.trim()) faqIdSet.add(adopted.faqId.trim());
  }

  const sources = Array.from(sourceMap.values());
  const faqIds = Array.from(faqIdSet);
  const mode: HistorySourceProofMode =
    message.sourceProof?.mode ?? (sources.length > 0 || faqIds.length > 0 ? 'kb_grounded' : 'no_kb');

  return {
    mode,
    sources,
    faqIds,
    ...(message.sourceProof?.token ? { sourceProofToken: message.sourceProof.token } : {}),
    ...(message.sourceProof?.derivedFromMessageIds?.length
      ? { derivedFromMessageIds: [...message.sourceProof.derivedFromMessageIds] }
      : {}),
    hasBoundSources: sources.length > 0 || faqIds.length > 0 || mode === 'kb_grounded',
  };
}

/** 通用噪音词集合（过滤后避免误伤正常子问题） */
const GENERIC_TOPIC_STOP_WORDS = new Set([
  '缺少',
  '缺失',
  '未查到',
  '暂无',
  '数据',
  '信息',
  '内容',
  '相关',
  '依据',
  '部分',
  '资料',
  '说明',
  '文档',
  '问题',
  '证据',
  '佐证',
  '正文',
  '结果',
  '详情',
  '记录',
]);

/** 清洗单个候选缺失主题片段 */
function normalizeMissingTopicCandidate(raw: string): string {
  let text = raw
    .trim()
    .replace(/^[“"'《(（[]+|[”"'》)）\]。；;，,！？!?：:]+$/g, '')
    .replace(
      /^(?:目前|当前|暂时|暂|均|仍|尚)?(?:缺少|缺失|未查到|没有查到|未检索到|未找到|暂无|缺乏|未提供|未包含|不包括|不涵盖)(?:关于|有关)?\s*/g,
      ''
    )
    .replace(/\s*(?:等相关|相关)?(?:数据|信息|内容|资料|依据|证据|部分)$/g, '')
    .trim();

  // 若清理后过长，仅保留首段有效子句
  if (text.length > 32) {
    text = text.slice(0, 32).trim();
  }
  if (text.length < 2 || GENERIC_TOPIC_STOP_WORDS.has(text)) {
    return '';
  }
  return text;
}

/** 从缺口摘要和回答正文中提取缺失子问题关键词 */
export function extractMissingTopics(missingSummary?: string, aiResponse?: string): string[] {
  const seenLower = new Set<string>();
  const topics: string[] = [];

  const pushTopic = (candidate: string) => {
    const cleaned = normalizeMissingTopicCandidate(candidate);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    topics.push(cleaned);
  };

  if (missingSummary?.trim()) {
    const stripped = missingSummary
      .trim()
      .replace(
        /^(?:目前|当前|暂时|暂|均|仍|尚)?(?:缺少|缺失|未查到|没有查到|未检索到|未找到|暂无|缺乏|未提供|未包含|不包括|不涵盖)(?:关于|有关)?\s*/g,
        ''
      )
      .replace(/\s*(?:等相关|相关)?(?:数据|信息|内容|资料|依据|证据|部分)$/g, '');
    const segments = stripped.split(/[、，,。；;／/\n]|(?:\s+(?:和|与|及)\s+)|(?:以及|并且)/);
    for (const seg of segments) {
      // 对中文短语中的“和/与”再做温和切分，避免拆断含英文空格的年份季度短语
      if (seg.includes('和') || seg.includes('与')) {
        const subParts = seg.split(/[和与]/);
        for (const sub of subParts) pushTopic(sub);
      } else {
        pushTopic(seg);
      }
    }
  }

  if (aiResponse?.trim()) {
    const gapPattern =
      /(?:暂未查到|未查到|未检索到|未找到|缺少|暂无|缺乏)(?:关于|有关)?([^，,。；;！？!?\n]{2,24})/g;
    let match: RegExpExecArray | null;
    while ((match = gapPattern.exec(aiResponse)) !== null) {
      const captured = match[1]?.replace(/(?:的)?(?:具体|详细)?(?:说明|内容|数据|信息|依据|资料|记录)$/, '');
      if (captured) pushTopic(captured);
    }
  }

  return topics;
}

/** 从来源消息推导未完成、部分有据、双限并存与最小来源约束 */
export function deriveMessageDraftRestrictions(message?: Message | null): MessageDraftRestrictions {
  if (!message) {
    return {
      isIncomplete: false,
      hasEvidenceGap: false,
      bothRestricted: false,
      sourceDeliveryState: 'complete',
      missingTopics: [],
      provenance: extractDraftProvenance(null),
    };
  }

  const sourceDeliveryState: MessageDeliveryState =
    message.deliveryState ??
    (message.stopped
      ? message.stopUnconfirmed
        ? 'stop_requested'
        : 'stopped'
      : message.failed || message.runUnavailable
        ? 'incomplete'
        : 'complete');

  const isIncomplete =
    sourceDeliveryState === 'incomplete' ||
    sourceDeliveryState === 'stop_requested' ||
    sourceDeliveryState === 'stopped' ||
    Boolean(message.stopped) ||
    Boolean(message.failed);

  const retrievalStatus = message.retrievalResult?.overallStatus;
  const faqVerificationStatus = message.retrievalResult?.faqVerificationStatus;
  const hasEvidenceGap =
    Boolean(message.evidenceGap?.partial) ||
    retrievalStatus === 'partial_failed' ||
    retrievalStatus === 'empty' ||
    faqVerificationStatus === 'verification_incomplete';

  const summaryParts: string[] = [];
  if (message.evidenceGap?.missingSummary?.trim()) {
    summaryParts.push(message.evidenceGap.missingSummary.trim());
  } else if (faqVerificationStatus === 'verification_incomplete' && message.retrievalResult?.faqVerificationReason?.trim()) {
    summaryParts.push(message.retrievalResult.faqVerificationReason.trim());
  } else if ((retrievalStatus === 'partial_failed' || retrievalStatus === 'empty') && message.retrievalResult?.statusLabel?.trim()) {
    summaryParts.push(message.retrievalResult.statusLabel.trim());
  }
  const missingSummary = summaryParts.length > 0 ? summaryParts.join('；') : undefined;
  const missingTopics = hasEvidenceGap
    ? extractMissingTopics(missingSummary, message.content)
    : [];

  return {
    isIncomplete,
    hasEvidenceGap,
    bothRestricted: isIncomplete && hasEvidenceGap,
    sourceDeliveryState,
    missingSummary,
    missingTopics,
    provenance: extractDraftProvenance(message),
  };
}

/** 从产物实体推导未完成状态 */
export function deriveArtifactDraftRestrictions(artifact?: Artifact | null): ArtifactDraftRestrictions {
  if (!artifact) {
    return { isIncomplete: false, status: 'complete' };
  }
  if (artifact.status === 'streaming') {
    return {
      isIncomplete: true,
      status: artifact.status,
      reason: '该产物仍在生成中，内容可能尚未完整。',
    };
  }
  if (artifact.status === 'error') {
    return {
      isIncomplete: true,
      status: artifact.status,
      reason: '该产物上次生成发生中断或错误，可能存在内容缺失。',
    };
  }
  return { isIncomplete: false, status: artifact.status };
}

/** 查找文本命中的缺失主题（忽略大小写） */
export function findMissingTopicHits(text: string, missingTopics: string[]): string[] {
  const haystack = text.trim().toLowerCase();
  if (!haystack || missingTopics.length === 0) return [];
  return missingTopics.filter((topic) => {
    const needle = topic.trim().toLowerCase();
    return needle.length >= 2 && haystack.includes(needle);
  });
}

/** 对相似问进行二次收窄清洗，剔除包含缺失子问题关键词的条目 */
export function sanitizeNarrowedSimilarQuestions(
  similarQuestions: string[],
  missingTopics: string[]
): NarrowedSimilarQuestionsResult {
  const kept: string[] = [];
  const removed: string[] = [];

  for (const item of similarQuestions) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const hits = findMissingTopicHits(trimmed, missingTopics);
    if (hits.length > 0) {
      removed.push(trimmed);
    } else {
      kept.push(trimmed);
    }
  }

  return { kept, removed };
}

/** 确认入库前的联合校验：中断确认与缺口收窄同时生效，互不掩盖 */
export function validateDepositDraftBeforeConfirm(
  draft: ValidateDepositDraftInput
): ValidateDepositDraftResult {
  const errors: string[] = [];
  const fieldErrors: ValidateDepositDraftResult['fieldErrors'] = {};

  if (!draft.targetKbId.trim()) {
    const msg = '请选择要存入的目标知识库';
    fieldErrors.kb = msg;
    errors.push(msg);
  }

  const cleanQuestion = draft.question.trim();
  if (!cleanQuestion) {
    const msg = '标准问题不能为空';
    fieldErrors.question = msg;
    errors.push(msg);
  }

  if (!draft.answer.trim()) {
    const msg = '标准答案不能为空';
    fieldErrors.answer = msg;
    errors.push(msg);
  }

  if (draft.isIncomplete && !draft.completenessConfirmed) {
    const msg = '该回答尚未完成或曾被中断，请先核对并勾选完整性确认';
    fieldErrors.completeness = msg;
    errors.push(msg);
  }

  if (draft.hasEvidenceGap && draft.missingTopics.length > 0) {
    const questionHits = cleanQuestion
      ? findMissingTopicHits(cleanQuestion, draft.missingTopics)
      : [];
    if (questionHits.length > 0) {
      const msg = `标准问题仍包含未查到或缺失的主题（${questionHits.join('、')}），请同步收窄后再保存`;
      fieldErrors.question = msg;
      errors.push(msg);
    }

    const offendingSimilars = draft.similarQuestions
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && findMissingTopicHits(s, draft.missingTopics).length > 0);
    if (offendingSimilars.length > 0) {
      fieldErrors.similarQuestions = offendingSimilars;
      errors.push(
        `以下相似问仍包含未解决的缺口主题，请移除或修改后再保存：${offendingSimilars.join('；')}`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
  };
}

/** 清理操作键片段中的非法字符 */
function sanitizeKeySegment(raw: string, maxLen: number): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return (cleaned || 'na').slice(0, maxLen);
}

/** 生成稳定防重操作键（同一打开草稿复用同键，显式另存时换新 nonce） */
export function createDraftOperationKey(
  kind: 'faq' | 'artifact',
  sourceId: string,
  nonce: string
): string {
  const safeSource = sanitizeKeySegment(sourceId, 56);
  const safeNonce = sanitizeKeySegment(nonce, 56);
  return `deposit_${kind}_${safeSource}_${safeNonce}`.slice(0, 128);
}

/** 生成一次草稿会话的随机 nonce */
export function createDraftNonce(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** 从 409 ALREADY_DEPOSITED 响应中安全提取已有条目列表 */
export function extractExistingDepositItems(json: unknown): ExistingDepositItem[] {
  if (!json || typeof json !== 'object') return [];
  const root = json as {
    details?: { existingItems?: unknown };
    data?: { existingItems?: unknown };
  };
  const list = root.details?.existingItems ?? root.data?.existingItems;
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is ExistingDepositItem => Boolean(item && typeof item === 'object'));
}
