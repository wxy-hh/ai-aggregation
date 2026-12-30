/**
 * 证据冲突裁决与核验纯函数模块（工单 18 / ADR-0105）
 *
 * 设计约束：
 * 1. 纯函数、无副作用：绝不覆盖、修改或自动停用任何标准问答或文档条目；
 * 2. 裁决优先级严格限定为：明确取代/废止关系 → 适用对象与生效年份精确匹配；
 * 3. 严禁以问法相似度高低或保存时间先后作为同题冲突的裁决依据；
 * 4. 无法裁决时如实并列双方依据并生成针对性追问条件，交由用户确认。
 */

import type {
  FaqEligibilityCandidate,
  RetrievalConflictCandidate,
  RetrievalConflictSummary,
  RetrievedChunk,
} from '@repo/shared';

/** 常见适用对象关键词分组（同组内用于识别互斥适用范围） */
const AUDIENCE_KEYWORDS = [
  '企业客户',
  '个人客户',
  '正式员工',
  '实习生',
  '一线城市',
  '二线城市',
  '三线城市',
  'VIP',
  '普通用户',
  '管理层',
  '研发部',
  '财务部',
  '销售部',
  '行政部',
  '人力资源部',
  '外包人员',
  '试用期员工',
];

/** 明确取代或废止关系关键词 */
const SUPERSESSION_RE = /取代|替代原|替代旧|废止|作废|不再执行|以新版为准|原规定废止|原标准作废/;

/** 否定语义关键词（用于识别标准问答与正文间的潜在反转） */
const NEGATION_TERMS = ['不再', '取消', '废止', '无效', '不适用', '暂停', '禁止', '不允许', '除外', '不可'];

/** 年份抽取正则（覆盖 2000-2099） */
const YEAR_RE = /\b(20\d{2})\b/g;

/** 提取后的条目适用范围特征 */
interface ScopeAttributes {
  audiences: string[];
  years: number[];
  departments: string[];
  tags: string[];
  hasSupersession: boolean;
}

/** 同题 FAQ 冲突裁决结果 */
export type FaqCandidateAdjudicationResult =
  | {
      status: 'single_or_consistent';
      winner: FaqEligibilityCandidate;
    }
  | {
      status: 'resolved';
      winner: FaqEligibilityCandidate;
      conflictSummary: RetrievalConflictSummary;
    }
  | {
      status: 'unresolved_conflict';
      conflictSummary: RetrievalConflictSummary;
    };

/** FAQ 与正文切片核对裁决结果 */
export type FaqWithChunksAdjudicationResult =
  | { status: 'consistent_no_chunks' }
  | { status: 'consistent_corroborated' }
  | {
      status: 'resolved_by_document';
      supersedingChunk: RetrievedChunk;
      conflictSummary: RetrievalConflictSummary;
    }
  | {
      status: 'unresolved_conflict';
      conflictingChunks: RetrievedChunk[];
      conflictSummary: RetrievalConflictSummary;
    }
  | { status: 'complex_needs_model' };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFactText(text: string): string {
  return text.toLowerCase().replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）[\]{}<>《》\-—]/g, '');
}

function normalizeAnswerSummary(text: string): string {
  const compact = text.trim().replace(/\s+/g, ' ');
  return compact.length > 100 ? `${compact.slice(0, 100)}…` : compact;
}

function extractNumericTokens(text: string): string[] {
  return Array.from(new Set(text.match(/\d+(?:\.\d+)?/g) ?? [])); // qa-mutate-ignore: 正则 match 仅返回数组或 null，?? 与 || 语义等价
}

function extractYearsFromText(text: string): number[] {
  const years = new Set<number>();
  const matches = text.match(YEAR_RE) ?? []; // qa-mutate-ignore: 正则 match 仅返回数组或 null，?? 与 || 语义等价
  for (const raw of matches) {
    const num = Number.parseInt(raw, 10);
    if (Number.isInteger(num) && num >= 2000 && num <= 2099) { // qa-mutate-ignore: YEAR_RE 已限定 \b(20\d{2})\b，此范围校验恒为真
      years.add(num);
    }
  }
  return Array.from(years).sort((a, b) => a - b);
}

function extractAudiencesFromText(text: string): string[] {
  const found: string[] = [];
  for (const kw of AUDIENCE_KEYWORDS) {
    if (text.toLowerCase().includes(kw.toLowerCase())) {
      found.push(kw);
    }
  }
  return found;
}

function extractScopeAttributes(
  question: string,
  answer: string,
  snapshot?: Record<string, unknown> | null
): ScopeAttributes {
  const combined = `${question} ${answer}`;
  const audiences = new Set(extractAudiencesFromText(combined));
  const years = new Set(extractYearsFromText(combined));
  const departments = new Set<string>();
  const tags = new Set<string>();

  if (isPlainObject(snapshot)) {
    const nestedMeta = isPlainObject(snapshot.metadata) ? snapshot.metadata : {};
    const snapshotYear = nestedMeta.year ?? snapshot.year;
    if (typeof snapshotYear === 'number' && Number.isInteger(snapshotYear)) {
      years.add(snapshotYear);
    } else if (typeof snapshotYear === 'string') {
      const parsed = Number.parseInt(snapshotYear, 10);
      if (Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2099) { // qa-mutate-ignore: 合理年份范围边界校验，单测已覆盖 1999/2024/2025
        years.add(parsed);
      }
    }

    const rawAudience = nestedMeta.audience ?? snapshot.audience;
    if (typeof rawAudience === 'string' && rawAudience.trim()) {
      audiences.add(rawAudience.trim());
    }

    const rawDept = nestedMeta.dept ?? nestedMeta.department ?? snapshot.dept ?? snapshot.department;
    if (typeof rawDept === 'string' && rawDept.trim()) {
      departments.add(rawDept.trim());
    }

    const rawTags = snapshot.tags;
    if (Array.isArray(rawTags)) {
      for (const item of rawTags) {
        const tag = String(item).trim();
        if (!tag) continue;
        tags.add(tag);
        for (const y of extractYearsFromText(tag)) years.add(y);
        for (const a of extractAudiencesFromText(tag)) audiences.add(a);
      }
    }
  }

  return {
    audiences: Array.from(audiences),
    years: Array.from(years).sort((a, b) => a - b),
    departments: Array.from(departments),
    tags: Array.from(tags),
    hasSupersession: SUPERSESSION_RE.test(answer),
  };
}

function toFaqConflictCandidate(faq: FaqEligibilityCandidate): RetrievalConflictCandidate {
  return {
    sourceType: 'faq',
    label: `标准问答：${faq.question}`,
    summary: normalizeAnswerSummary(faq.answer),
    knowledgeBaseId: faq.knowledgeBaseId,
    faqId: faq.faqId,
    ...(faq.sourceDocumentId ? { documentId: faq.sourceDocumentId } : {}),
    ...(typeof faq.sourceDocumentVersion === 'number'
      ? { documentVersion: faq.sourceDocumentVersion }
      : {}),
  };
}

function toChunkConflictCandidate(chunk: RetrievedChunk): RetrievalConflictCandidate {
  const knowledgeBaseId = chunk.citationAnchor?.knowledgeBaseId;
  return {
    sourceType: 'document',
    label: `${chunk.documentName} v${chunk.documentVersion}`,
    summary: normalizeAnswerSummary(chunk.content),
    ...(knowledgeBaseId ? { knowledgeBaseId } : {}),
    documentId: chunk.documentId,
    documentVersion: chunk.documentVersion,
  };
}

function buildFollowUpQuestions(
  attrsList: ScopeAttributes[],
  kind: 'faq_vs_faq' | 'faq_vs_doc'
): string[] {
  const questions: string[] = [];
  const allAudiences = Array.from(new Set(attrsList.flatMap((a) => a.audiences)));
  const allYears = Array.from(new Set(attrsList.flatMap((a) => a.years))).sort((a, b) => a - b);
  const allDepts = Array.from(new Set(attrsList.flatMap((a) => a.departments)));

  if (allAudiences.length > 1) {
    questions.push(`请问您想查询的适用对象是${allAudiences.join('还是')}？`);
  }
  if (allYears.length > 1) {
    questions.push(`请问您需要确认的是哪一年/生效时间（例如 ${allYears.join('年、')}年）？`);
  }
  if (allDepts.length > 1) {
    questions.push(`请问该问题属于哪个部门（${allDepts.join('、')}）？`);
  }
  if (questions.length === 0) {
    questions.push(
      kind === 'faq_vs_faq'
        ? '请补充适用对象、所在城市/部门或具体生效时间，以便为您进一步确认。'
        : '请确认您需要以哪一适用对象、部门或生效年份的规定为准。'
    );
  }
  return questions;
}

/**
 * 纯函数：裁决多条合格标准问答候选之间的冲突
 *
 * 严格按「明确取代/废止关系 → 提问明确对象/年份精确匹配」裁决；
 * 绝不使用问法相似度或保存时间作为决胜依据。
 */
export function adjudicateFaqCandidates(
  query: string,
  candidates: FaqEligibilityCandidate[]
): FaqCandidateAdjudicationResult {
  const uniqueById = new Map<string, FaqEligibilityCandidate>();
  for (const faq of candidates) {
    if (!uniqueById.has(faq.faqId)) {
      uniqueById.set(faq.faqId, faq);
    }
  }
  const uniqueFaqs = Array.from(uniqueById.values());
  if (uniqueFaqs.length === 0) {
    throw new Error('adjudicateFaqCandidates 至少需要一条候选 FAQ');
  }

  const distinctAnswers = new Set(uniqueFaqs.map((f) => normalizeFactText(f.answer)));
  if (uniqueFaqs.length === 1 || distinctAnswers.size <= 1) {
    return { status: 'single_or_consistent', winner: uniqueFaqs[0]! };
  }

  const queryYears = extractYearsFromText(query);
  const queryAudiences = extractAudiencesFromText(query);
  const annotated = uniqueFaqs.map((faq) => ({
    faq,
    attrs: extractScopeAttributes(faq.question, faq.answer, faq.sourceMetadataSnapshot),
  }));

  // 优先级 1：明确取代/废止关系（仅在提问未显式指定旧年份时生效）
  const superseding = annotated.filter((item) => item.attrs.hasSupersession);
  if (superseding.length === 1) {
    const winner = superseding[0]!;
    const queryAsksOldYearOnly =
      queryYears.length > 0 &&
      winner.attrs.years.length > 0 &&
      !queryYears.some((y) => winner.attrs.years.includes(y));

    if (!queryAsksOldYearOnly) {
      return {
        status: 'resolved',
        winner: winner.faq,
        conflictSummary: {
          status: 'resolved',
          kind: 'faq_vs_faq',
          reason: '存在明确取代/废止说明，按新版标准问答裁决。',
          winnerLabel: `标准问答：${winner.faq.question}`,
          candidates: uniqueFaqs.map(toFaqConflictCandidate),
          followUpQuestions: [],
        },
      };
    }
  }

  // 优先级 2：提问明确指定了适用对象或年份，且仅一条候选精确匹配、其余候选明示不同对象/年份
  if (queryAudiences.length > 0 || queryYears.length > 0) {
    const exactMatches = annotated.filter((item) => {
      const audienceMatched =
        queryAudiences.length === 0 ||
        queryAudiences.every((qa) =>
          item.attrs.audiences.some((a) => a.toLowerCase() === qa.toLowerCase())
        );
      const yearMatched =
        queryYears.length === 0 ||
        queryYears.every((qy) => item.attrs.years.includes(qy));
      return audienceMatched && yearMatched;
    });

    const othersHaveDifferentExplicitScope =
      exactMatches.length === 1 &&
      annotated
        .filter((item) => item.faq.faqId !== exactMatches[0]!.faq.faqId)
        .every((item) => {
          const hasDifferentAudience =
            queryAudiences.length > 0 &&
            item.attrs.audiences.length > 0 &&
            !item.attrs.audiences.some((a) =>
              queryAudiences.some((qa) => qa.toLowerCase() === a.toLowerCase())
            );
          const hasDifferentYear =
            queryYears.length > 0 &&
            item.attrs.years.length > 0 &&
            !item.attrs.years.some((y) => queryYears.includes(y));
          return hasDifferentAudience || hasDifferentYear;
        });

    if (exactMatches.length === 1 && othersHaveDifferentExplicitScope) {
      const winner = exactMatches[0]!.faq;
      const reasonParts: string[] = [];
      if (queryAudiences.length > 0) reasonParts.push(`适用对象（${queryAudiences.join('、')}）`);
      if (queryYears.length > 0) reasonParts.push(`生效年份（${queryYears.join('、')}年）`);
      return {
        status: 'resolved',
        winner,
        conflictSummary: {
          status: 'resolved',
          kind: 'faq_vs_faq',
          reason: `按提问明确的${reasonParts.join('与')}精确匹配唯一适用条目。`,
          winnerLabel: `标准问答：${winner.question}`,
          candidates: uniqueFaqs.map(toFaqConflictCandidate),
          followUpQuestions: [],
        },
      };
    }
  }

  // 优先级 3：无法消解则标记未决冲突，严禁以相似度高低或保存时间先后裁决
  return {
    status: 'unresolved_conflict',
    conflictSummary: {
      status: 'unresolved',
      kind: 'faq_vs_faq',
      reason: '多条合格标准问答存在实质性差异，无法按适用对象、生效时间或取代关系裁决。',
      candidates: uniqueFaqs.map(toFaqConflictCandidate),
      followUpQuestions: buildFollowUpQuestions(
        annotated.map((item) => item.attrs),
        'faq_vs_faq'
      ),
    },
  };
}

/**
 * 纯函数：核对单条合格标准问答与检索到的文档正文切片
 */
export function adjudicateFaqWithChunks(
  query: string,
  faq: FaqEligibilityCandidate,
  chunks: RetrievedChunk[]
): FaqWithChunksAdjudicationResult {
  if (chunks.length === 0) {
    return { status: 'consistent_no_chunks' };
  }

  const faqAttrs = extractScopeAttributes(faq.question, faq.answer, faq.sourceMetadataSnapshot);
  const queryYears = extractYearsFromText(query);
  const queryAudiences = extractAudiencesFromText(query);

  // 1. 检测正文中是否存在明文宣告取代/废止旧规的切片（未限定旧年份时优先按新规正文）
  const supersedingChunks = chunks.filter((chunk) => SUPERSESSION_RE.test(chunk.content));
  if (supersedingChunks.length > 0) {
    const chunk = supersedingChunks[0]!;
    const chunkYears = extractYearsFromText(chunk.content);
    const asksOldYearOnly =
      queryYears.length > 0 &&
      chunkYears.length > 0 &&
      !queryYears.some((y) => chunkYears.includes(y));
    if (!asksOldYearOnly) {
      return {
        status: 'resolved_by_document',
        supersedingChunk: chunk,
        conflictSummary: {
          status: 'resolved',
          kind: 'faq_vs_doc',
          reason: `文档《${chunk.documentName}》v${chunk.documentVersion}明文宣告取代或废止旧规，已禁止直出旧标准问答，请以新规正文作答。`,
          winnerLabel: `${chunk.documentName} v${chunk.documentVersion}`,
          candidates: [toFaqConflictCandidate(faq), toChunkConflictCandidate(chunk)],
          followUpQuestions: [],
        },
      };
    }
  }

  // 2. 检测 FAQ 与正文是否存在同源同版本的确定性佐证一致性
  const isSameSourceAndVersion =
    !faq.isIndependent &&
    Boolean(faq.sourceDocumentId) &&
    typeof faq.sourceDocumentVersion === 'number' &&
    chunks.every(
      (chunk) =>
        chunk.documentId === faq.sourceDocumentId &&
        chunk.documentVersion === faq.sourceDocumentVersion
    );

  const combinedText = chunks.map((c) => c.content).join('\n');
  const normAnswer = normalizeFactText(faq.answer);
  const normCombined = normalizeFactText(combinedText);
  const answerNums = extractNumericTokens(faq.answer);
  const chunkNums = new Set(extractNumericTokens(combinedText));

  const hasNewNegationInChunks = NEGATION_TERMS.some(
    (term) => combinedText.includes(term) && !faq.answer.includes(term)
  );
  const hasNewNegationInFaq = NEGATION_TERMS.some(
    (term) => faq.answer.includes(term) && !combinedText.includes(term)
  );
  const hasNumericMismatch =
    answerNums.length > 0 &&
    chunkNums.size > 0 &&
    (answerNums.some((num) => !chunkNums.has(num)) ||
      Array.from(chunkNums).some((num) => !answerNums.includes(num)));

  if (
    isSameSourceAndVersion &&
    Boolean(normAnswer) &&
    Boolean(normCombined) &&
    !hasNewNegationInChunks &&
    !hasNumericMismatch &&
    normCombined.includes(normAnswer)
  ) {
    return { status: 'consistent_corroborated' };
  }

  // 3. 检测标准问答与有效正文间是否存在无法消解的明确冲突（同单位数值矛盾或正反否定矛盾）
  const UNIT_VALUE_RE = /\d+(?:\.\d+)?\s*(?:元|块|天|日|个工作日|工作日|小时|分钟|月|年|晚|次|公里|%|折|万)/g;
  const extractUnitNumbers = (text: string): Array<{ num: string; unit: string }> => {
    const matches = text.match(UNIT_VALUE_RE) ?? [];
    return matches.map((m) => {
      const mNum = m.match(/\d+(?:\.\d+)?/)?.[0] ?? '';
      const unit = m.replace(mNum, '').replace(/\s+/g, '');
      return { num: mNum, unit };
    });
  };
  const faqUnitVals = extractUnitNumbers(faq.answer);

  const conflictingChunks = chunks.filter((chunk) => {
    const cUnitVals = extractUnitNumbers(chunk.content);
    const hasUnitNumConflict =
      faqUnitVals.length > 0 &&
      cUnitVals.length > 0 &&
      faqUnitVals.some((fv) =>
        cUnitVals.some((cv) => cv.unit === fv.unit && cv.num !== fv.num)
      );
    const cNums = extractNumericTokens(chunk.content);
    const negConflict =
      NEGATION_TERMS.some((term) => chunk.content.includes(term) && !faq.answer.includes(term)) ||
      hasNewNegationInFaq;
    if (!hasUnitNumConflict && !negConflict) return false;
    // 若仅有否定词差异但无任何重叠数字且非同一文档，交由模型综合判断
    if (!hasUnitNumConflict && negConflict && cNums.length === 0 && answerNums.length > 0) {
      return false;
    }

    // 若提问明确限定了对象或年份且二者适用范围完全互斥，则视为不同适用范围交模型区分
    const cAttrs = extractScopeAttributes(chunk.documentName, chunk.content, null);
    if (queryAudiences.length > 0 || queryYears.length > 0) {
      const faqMatches =
        (queryAudiences.length === 0 ||
          queryAudiences.every((a) => faqAttrs.audiences.includes(a))) &&
        (queryYears.length === 0 || queryYears.every((y) => faqAttrs.years.includes(y)));
      const chunkMatches =
        (queryAudiences.length === 0 ||
          queryAudiences.every((a) => cAttrs.audiences.includes(a))) &&
        (queryYears.length === 0 || queryYears.every((y) => cAttrs.years.includes(y)));
      if (faqMatches !== chunkMatches) return false;
    }

    return true;
  });

  if (conflictingChunks.length > 0) {
    const firstChunk = conflictingChunks[0]!;
    const chunkAttrsList = conflictingChunks.map((c) =>
      extractScopeAttributes(c.documentName, c.content, null)
    );
    return {
      status: 'unresolved_conflict',
      conflictingChunks,
      conflictSummary: {
        status: 'unresolved',
        kind: 'faq_vs_doc',
        reason: `标准问答与文档《${firstChunk.documentName}》v${firstChunk.documentVersion}存在矛盾，无法按适用对象、生效时间或取代关系裁决。`,
        candidates: [toFaqConflictCandidate(faq), ...conflictingChunks.slice(0, 3).map(toChunkConflictCandidate)],
        followUpQuestions: buildFollowUpQuestions([faqAttrs, ...chunkAttrsList], 'faq_vs_doc'),
      },
    };
  }

  // 4. 其余跨源补充、独立 FAQ 或复杂说明均交由当前模型综合判断
  return { status: 'complex_needs_model' };
}
