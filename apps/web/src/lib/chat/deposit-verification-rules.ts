/**
 * 保存后核验问题构造与判定纯函数模块（工单 25 / ADR-0107 / ADR-0105）
 *
 * 设计约束：
 * 1. 纯函数、无副作用：绝不写入数据库或递增任何标准问答的命中计数；
 * 2. 问题中严禁拼入预期答案或内部资产标识；无法构造可靠事实核对问题时返回 no_reliable_question，
 *    严禁以标题充当问题或仅凭读到切片就判定「已可检索」；
 * 3. FAQ 核验复用 evidence-adjudication.ts 的 adjudicateFaqCandidates 与 adjudicateFaqWithChunks，
 *    严格区分查询失败、未命中、旧条目排前、同题未决冲突与答案不一致。
 */

import type {
  FaqEligibilityCandidate,
  RetrievalConflictSummary,
  RetrievalExecutionStatus,
  RetrievedChunk,
} from '@repo/shared';
import {
  adjudicateFaqCandidates,
  adjudicateFaqWithChunks,
} from '@/lib/chat/evidence-adjudication';

/** 可选预期核对事实（值、单位、适用条件） */
export interface ExpectedVerificationFact {
  value?: string;
  unit?: string;
  condition?: string;
}

/** 核验判定原因码 */
export type DepositVerificationReasonCode =
  | 'verified'
  | 'no_reliable_question'
  | 'invalid_custom_query'
  | 'query_failed'
  | 'not_hit'
  | 'hit_stale_or_other'
  | 'hit_wrong_version_or_name_only'
  | 'answer_mismatch'
  | 'unresolved_conflict';

/** 核验问题构造输入 */
export interface BuildDepositVerificationQueryInput {
  assetKind: 'faq' | 'artifact';
  question?: string | null;
  answer?: string | null;
  title?: string | null;
  content?: string | null;
  customQuery?: string | null;
  expectedFact?: ExpectedVerificationFact | null;
}

/** 核验问题构造结果 */
export type DepositVerificationQueryPlan =
  | {
      status: 'ready';
      query: string;
      source: 'custom' | 'faq_question' | 'table_row' | 'key_value' | 'clause' | 'code_symbol';
      expectedFact: ExpectedVerificationFact;
    }
  | {
      status: 'no_reliable_question';
      reason: string;
    }
  | {
      status: 'invalid_custom_query';
      reason: string;
    };

/** 核验结果判定输出 */
export interface DepositVerificationEvaluation {
  verificationStatus: 'verified' | 'verification_failed';
  reasonCode: DepositVerificationReasonCode;
  reason: string;
  matchedId?: string;
  matchedVersion?: number;
  conflictSummary?: RetrievalConflictSummary;
}

/** 标准问答核验判定输入 */
export interface EvaluateFaqVerificationInput {
  query: string;
  targetFaqId: string;
  expectedAnswer: string;
  expectedFact?: ExpectedVerificationFact | null;
  expectedSourceDocumentVersion?: number | null;
  overallStatus: RetrievalExecutionStatus;
  eligibleFaqs: FaqEligibilityCandidate[];
  chunks: RetrievedChunk[];
  errorReason?: string;
  faqErrorReason?: string;
}

/** 产物文档核验判定输入 */
export interface EvaluateArtifactVerificationInput {
  query: string;
  targetDocumentId: string;
  expectedVersion: number;
  expectedTitle?: string | null;
  expectedFact: ExpectedVerificationFact;
  overallStatus: RetrievalExecutionStatus;
  chunks: RetrievedChunk[];
  errorReason?: string;
  chunkErrorReason?: string;
}

/** 数值+单位识别正则 */
const UNIT_LIST = '个工作日|工作日|公里|小时|分钟|毫秒|GB|MB|KB|ms|元|块|天|日|月|年|晚|次|秒|人|份|条|倍|%|折|万';
const UNIT_VALUE_RE = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_LIST})`, 'i');
const UNIT_VALUE_GLOBAL_RE = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_LIST})`, 'gi');

/** 否定语义关键词（防止「允许」与「不允许」等反转通过核验） */
const NEGATION_TERMS = [
  '不允许',
  '不得',
  '不再',
  '不适用',
  '不可',
  '不能',
  '不支持',
  '取消',
  '废止',
  '无效',
  '暂停',
  '禁止',
  '除外',
];

/** 常见过短或无主语的笼统问法集合 */
const VAGUE_QUESTIONS = new Set([
  '怎么办',
  '怎么弄',
  '怎么样',
  '为什么',
  '是什么',
  '多少钱',
  '多少',
  '多久',
  '可以吗',
  '好不好',
  '如何处理',
  '怎么处理',
  '测试',
  '你好',
  '您好',
]);

/** 表格/键值中的占位空值 */
const PLACEHOLDER_VALUES = new Set(['-', '--', '—', 'N/A', 'n/a', '待定', '暂无', '无', '空']);

/** 键值提取时忽略的泛化标题/备注键名 */
const GENERIC_KEY_NAMES = new Set(['说明', '备注', '标题', '注', '提示', '示例', '摘要', '背景']);

/** 构造知识库条目深链（严格遵循跨线约定） */
export function buildDepositTargetUrl(params: {
  assetKind: 'faq' | 'artifact' | 'document';
  knowledgeBaseId: string;
  targetFaqId?: string | null;
  targetDocumentId?: string | null;
  conversationId?: string | null;
}): string {
  const sp = new URLSearchParams();
  sp.set('kbId', params.knowledgeBaseId);
  if (params.assetKind === 'faq') {
    sp.set('tab', 'faqs');
    if (params.targetFaqId) sp.set('faqId', params.targetFaqId);
  } else if (params.targetDocumentId) {
    sp.set('docId', params.targetDocumentId);
  }
  sp.set('fromChat', '1');
  if (params.conversationId?.trim()) {
    sp.set('conversationId', params.conversationId.trim());
  }
  return `/knowledge?${sp.toString()}`;
}

function normalizeCompactText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）[\]{}<>《》\-—`|]/g, '');
}

function stripPunctuation(text: string): string {
  return text.replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）[\]{}<>《》\-—]/g, '');
}

/** 从一段答案/单元格文本中拆出预期值、单位与括号适用条件 */
function extractExpectedFactFromText(rawText: string): ExpectedVerificationFact {
  const trimmed = rawText.trim();
  if (!trimmed) return {};

  let condition: string | undefined;
  const parenMatch = trimmed.match(/[（(]([^()（）]{2,40})[）)]/);
  if (parenMatch?.[1]) {
    condition = parenMatch[1].trim();
  }

  const unitMatch = trimmed.match(UNIT_VALUE_RE);
  if (unitMatch) {
    return {
      value: unitMatch[1],
      unit: unitMatch[2],
      ...(condition ? { condition } : {}),
    };
  }

  const strippedCondition = trimmed
    .replace(/[（(][^()（）]{2,40}[）)]/g, '')
    .replace(/[。；;，,！!]+$/g, '')
    .trim();

  if (strippedCondition && !PLACEHOLDER_VALUES.has(strippedCondition)) {
    return {
      value: strippedCondition.slice(0, 60),
      ...(condition ? { condition } : {}),
    };
  }

  return condition ? { condition } : {};
}

function sanitizeExpectedFact(
  fact?: ExpectedVerificationFact | null
): ExpectedVerificationFact | null {
  if (!fact) return null;
  const value = fact.value?.trim();
  const unit = fact.unit?.trim();
  const condition = fact.condition?.trim();
  if (!value && !unit && !condition) return null;
  return {
    ...(value ? { value } : {}),
    ...(unit ? { unit } : {}),
    ...(condition ? { condition } : {}),
  };
}

/** 检查自定义问题是否把预期答案泄露进了问题文本 */
function customQueryLeaksAnswer(params: {
  customQuery: string;
  baseQuestion?: string | null;
  answerText?: string | null;
  expectedFact?: ExpectedVerificationFact | null;
}): boolean {
  const normQuery = normalizeCompactText(params.customQuery);
  const normBaseQuestion = normalizeCompactText(params.baseQuestion ?? ''); // qa-mutate-ignore: 空值兜底为空串，?? 与 || 语义等价

  if (params.expectedFact?.value) {
    const valNorm = normalizeCompactText(params.expectedFact.value);
    const unitNorm = normalizeCompactText(params.expectedFact.unit ?? ''); // qa-mutate-ignore: 空值兜底为空串，?? 与 || 语义等价
    const pairNorm = unitNorm ? `${valNorm}${unitNorm}` : '';
    if (pairNorm && normQuery.includes(pairNorm) && !normBaseQuestion.includes(pairNorm)) {
      return true;
    }
    if (valNorm.length >= 2 && normQuery.includes(valNorm) && !normBaseQuestion.includes(valNorm)) {
      return true;
    }
    if (
      valNorm.length === 1 &&
      /\d/.test(valNorm) &&
      unitNorm &&
      normQuery.includes(`${valNorm}${unitNorm}`) &&
      !normBaseQuestion.includes(`${valNorm}${unitNorm}`)
    ) {
      return true;
    }
  }

  if (params.answerText) {
    const normAnswer = normalizeCompactText(params.answerText);
    if (
      normAnswer.length >= 2 &&
      normAnswer.length <= 40 &&
      normQuery.includes(normAnswer) &&
      !normBaseQuestion.includes(normAnswer)
    ) {
      return true;
    }
    const unitMatch = params.answerText.match(UNIT_VALUE_RE);
    if (unitMatch) {
      const pairNorm = normalizeCompactText(unitMatch[0]);
      if (pairNorm && normQuery.includes(pairNorm) && !normBaseQuestion.includes(pairNorm)) {
        return true;
      }
    }
  }

  return false;
}

/** 判断问题是否包含任何泄露的预期事实值 */
function queryContainsFactValue(query: string, fact: ExpectedVerificationFact): boolean {
  if (!fact.value) return false;
  const valTrim = fact.value.trim();
  if (!valTrim) return false;
  if (/^\d+(?:\.\d+)?$/.test(valTrim)) {
    const escaped = valTrim.replace('.', '\\.');
    return new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(query);
  }
  return normalizeCompactText(query).includes(normalizeCompactText(valTrim));
}

function parseMarkdownTableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const withoutEdge = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = withoutEdge.split('|').map((c) => c.trim());
  return cells.length >= 2 ? cells : null;
}

function isMarkdownSeparatorRow(cells: string[]): boolean {
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/** 从 Markdown 表格中抽取「行标识 + 列名」核对问题（绝不包含单元格答案） */
function extractFromMarkdownTable(
  content: string
): Extract<DepositVerificationQueryPlan, { status: 'ready' }> | null {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length - 2; i += 1) {
    const headers = parseMarkdownTableCells(lines[i] ?? '');
    const sep = parseMarkdownTableCells(lines[i + 1] ?? '');
    if (!headers || !sep || !isMarkdownSeparatorRow(sep)) continue;

    for (let r = i + 2; r < lines.length; r += 1) {
      const row = parseMarkdownTableCells(lines[r] ?? '');
      if (!row) break;
      const rowId = (row[0] ?? '').replace(/[*_`]/g, '').trim();
      if (!rowId || PLACEHOLDER_VALUES.has(rowId)) continue;

      // 优先挑选带数值+单位或简短明确事实的列
      let best: { colName: string; cell: string; fact: ExpectedVerificationFact; hasUnit: boolean } | null =
        null;
      for (let c = 1; c < Math.min(headers.length, row.length); c += 1) {
        const colName = (headers[c] ?? '').replace(/[*_`]/g, '').trim();
        const cell = (row[c] ?? '').trim();
        if (!colName || !cell || PLACEHOLDER_VALUES.has(cell)) continue;
        const fact = extractExpectedFactFromText(cell);
        if (!fact.value) continue;
        const query = `「${rowId}」的${colName}是什么？`;
        if (queryContainsFactValue(query, fact)) continue;
        const hasUnit = Boolean(fact.unit);
        if (!best || (hasUnit && !best.hasUnit)) {
          best = { colName, cell, fact, hasUnit };
        }
      }

      if (best) {
        return {
          status: 'ready',
          query: `「${rowId}」的${best.colName}是什么？`,
          source: 'table_row',
          expectedFact: best.fact,
        };
      }
    }
  }
  return null;
}

/** 从结构化键值行或条款中抽取不含答案的核对问题 */
function extractFromKeyValueLines(
  content: string
): Extract<DepositVerificationQueryPlan, { status: 'ready' }> | null {
  const lines = content.split(/\r?\n/);
  let inCodeFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed || trimmed.startsWith('#') || trimmed.startsWith('|')) {
      continue;
    }

    const cleaned = trimmed
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+(?:\.\d+)*[.、)]\s*/, '')
      .replace(/\*\*/g, '')
      .trim();

    const kvMatch = cleaned.match(/^([^：:]{2,24})[：:]\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1]!.trim();
    const rawVal = kvMatch[2]!.trim();
    if (!key || !rawVal || GENERIC_KEY_NAMES.has(key) || PLACEHOLDER_VALUES.has(rawVal)) {
      continue;
    }
    const fact = extractExpectedFactFromText(rawVal);
    if (!fact.value) continue;
    const suffix = /^\d/.test(fact.value) ? '是多少？' : '是什么？';
    const query = `${key}${suffix}`;
    if (queryContainsFactValue(query, fact)) continue;

    return {
      status: 'ready',
      query,
      source: 'key_value',
      expectedFact: fact,
    };
  }
  return null;
}

/** 从代码常量/配置定义中抽取不含字面值的核对问题 */
function extractFromCodeDefinitions(
  content: string
): Extract<DepositVerificationQueryPlan, { status: 'ready' }> | null {
  const patterns: RegExp[] = [
    /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_][A-Za-z0-9_]{2,40})\s*(?::[^=]+)?=\s*(['"`]?[A-Za-z0-9_./:-]{1,40}['"`]?)\s*[;,\n]?/,
    /^([A-Z][A-Z0-9_]{2,40})\s*=\s*(['"]?[A-Za-z0-9_./:-]{1,40}['"]?)\s*$/m,
  ];
  for (const re of patterns) {
    const match = content.match(re);
    if (!match?.[1] || !match?.[2]) continue;
    const symbol = match[1].trim();
    const rawLiteral = match[2].trim().replace(/^['"`]|['"`]$/g, '');
    if (!symbol || !rawLiteral || PLACEHOLDER_VALUES.has(rawLiteral)) continue;
    const fact: ExpectedVerificationFact = { value: rawLiteral };
    const query = `代码配置 ${symbol} 的取值是什么？`;
    if (queryContainsFactValue(query, fact)) continue;
    return {
      status: 'ready',
      query,
      source: 'code_symbol',
      expectedFact: fact,
    };
  }
  return null;
}

/**
 * 构造保存后核验问题与预期核对事实（纯函数）
 */
export function buildDepositVerificationQuery(
  input: BuildDepositVerificationQueryInput
): DepositVerificationQueryPlan {
  const explicitFact = sanitizeExpectedFact(input.expectedFact);

  // 1. 若用户主动补充了核验问题，先校验非空与未泄露预期答案
  if (input.customQuery !== undefined && input.customQuery !== null) {
    const trimmedCustom = input.customQuery.trim();
    if (!trimmedCustom) {
      return {
        status: 'invalid_custom_query',
        reason: '补充核验问题不能为空，请输入不包含答案的业务提问。',
      };
    }
    if (stripPunctuation(trimmedCustom).length < 2) {
      return {
        status: 'invalid_custom_query',
        reason: '补充核验问题过短，无法进行可靠核验。',
      };
    }

    const fallbackFact =
      explicitFact ??
      (input.assetKind === 'faq'
        ? extractExpectedFactFromText(input.answer ?? '')
        : (() => {
            const auto =
              extractFromMarkdownTable(input.content ?? '') ??
              extractFromKeyValueLines(input.content ?? '') ??
              extractFromCodeDefinitions(input.content ?? '');
            return auto?.status === 'ready' ? auto.expectedFact : {};
          })());

    if (
      customQueryLeaksAnswer({
        customQuery: trimmedCustom,
        baseQuestion: input.question,
        answerText: input.assetKind === 'faq' ? input.answer : null,
        expectedFact: fallbackFact,
      })
    ) {
      return {
        status: 'invalid_custom_query',
        reason: '核验问题不能包含预期答案或目标数值，请改为普通业务提问后重试。',
      };
    }

    if (
      input.assetKind === 'artifact' &&
      !fallbackFact.value &&
      !fallbackFact.unit &&
      !fallbackFact.condition
    ) {
      return {
        status: 'no_reliable_question',
        reason: '未能确定可核对的预期事实，请补充明确值、单位或适用条件后再核验。',
      };
    }

    return {
      status: 'ready',
      query: trimmedCustom,
      source: 'custom',
      expectedFact: fallbackFact,
    };
  }

  // 2. FAQ 自动取标准问题（绝不拼入答案）
  if (input.assetKind === 'faq') {
    const rawQuestion = (input.question ?? '').trim();
    const meaningful = stripPunctuation(rawQuestion);
    if (meaningful.length < 4 || VAGUE_QUESTIONS.has(meaningful)) {
      return {
        status: 'no_reliable_question',
        reason: '标准问题过短或语义过于宽泛，无法自动完成可靠核验，请补充核验问题后重试。',
      };
    }
    const expectedFact = explicitFact ?? extractExpectedFactFromText(input.answer ?? '');
    return {
      status: 'ready',
      query: rawQuestion,
      source: 'faq_question',
      expectedFact,
    };
  }

  // 3. 产物文档严格从表格、键值/条款或代码定义抽取（严禁使用标题充当问题）
  const content = input.content ?? '';
  const fromTable = extractFromMarkdownTable(content);
  if (fromTable) {
    return {
      ...fromTable,
      expectedFact: explicitFact ?? fromTable.expectedFact,
    };
  }
  const fromKv = extractFromKeyValueLines(content);
  if (fromKv) {
    return {
      ...fromKv,
      expectedFact: explicitFact ?? fromKv.expectedFact,
    };
  }
  const fromCode = extractFromCodeDefinitions(content);
  if (fromCode) {
    return {
      ...fromCode,
      expectedFact: explicitFact ?? fromCode.expectedFact,
    };
  }

  return {
    status: 'no_reliable_question',
    reason: '无法从产物正文中抽取明确可核对的事实与问题（不会仅凭标题或读到切片放行），请补充核验问题后再重试。',
  };
}

function extractUnitNumberPairs(text: string): Array<{ num: string; unit: string }> {
  const matches = text.match(UNIT_VALUE_GLOBAL_RE) ?? [];
  return matches.map((raw) => {
    const num = raw.match(/\d+(?:\.\d+)?/)?.[0] ?? '';
    const unit = raw.replace(num, '').replace(/\s+/g, '').toLowerCase();
    return { num, unit };
  });
}

function hasNegationMismatch(expectedText: string, actualText: string): boolean {
  const expNeg = NEGATION_TERMS.filter((term) => expectedText.includes(term));
  const actNeg = NEGATION_TERMS.filter((term) => actualText.includes(term));
  const expSet = new Set(expNeg);
  const actSet = new Set(actNeg);
  if (expSet.size === 0 && actSet.size === 0) return false;
  // 若任一方含否定词而另一方完全不含，判定存在否定语义反转
  if (expSet.size === 0 || actSet.size === 0) return true;
  return false;
}

function textMatchesExpectedFact(
  actualText: string,
  expectedFact: ExpectedVerificationFact,
  expectedFullAnswer?: string
): { ok: boolean; reason?: string } {
  const hasAnyFact = Boolean(
    expectedFact.value?.trim() || expectedFact.unit?.trim() || expectedFact.condition?.trim()
  );

  if (expectedFullAnswer) {
    if (hasNegationMismatch(expectedFullAnswer, actualText)) {
      return { ok: false, reason: '返回内容与预期答案存在否定语义冲突。' };
    }
    const expPairs = extractUnitNumberPairs(expectedFullAnswer);
    const actPairs = extractUnitNumberPairs(actualText);
    for (const ep of expPairs) {
      const matched = actPairs.some((ap) => ap.num === ep.num && ap.unit === ep.unit);
      if (!matched) {
        return {
          ok: false,
          reason: `返回内容缺少或偏离预期数值与单位（预期 ${ep.num}${ep.unit}）。`,
        };
      }
    }
    const normExp = normalizeCompactText(expectedFullAnswer);
    const normAct = normalizeCompactText(actualText);
    if (normExp && normAct && normExp !== normAct && !normAct.includes(normExp)) {
      return { ok: false, reason: '命中内容与本次保存的标准答案不一致。' };
    }
  }

  if (hasAnyFact) {
    const val = expectedFact.value?.trim();
    const unit = expectedFact.unit?.trim();
    const condition = expectedFact.condition?.trim();

    if (val && unit) {
      const pairRe = new RegExp(
        `(?<!\\d)${val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*${unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        'i'
      );
      if (!pairRe.test(actualText)) {
        return {
          ok: false,
          reason: `命中切片未包含预期值与单位（预期「${val}${unit}」）。`,
        };
      }
    } else if (val) {
      const normAct = normalizeCompactText(actualText);
      const normVal = normalizeCompactText(val);
      if (/^\d+(?:\.\d+)?$/.test(val)) {
        const numRe = new RegExp(`(?<!\\d)${val.replace('.', '\\.')}(?!\\d)`);
        if (!numRe.test(actualText)) {
          return { ok: false, reason: `命中切片未包含预期值（预期「${val}」）。` };
        }
      } else if (!normAct.includes(normVal)) {
        return { ok: false, reason: `命中切片未包含预期值（预期「${val}」）。` };
      }
    } else if (unit) {
      if (!actualText.toLowerCase().includes(unit.toLowerCase())) {
        return { ok: false, reason: `命中切片缺少预期单位（预期「${unit}」）。` };
      }
    }

    if (condition) {
      const normAct = normalizeCompactText(actualText);
      const normCond = normalizeCompactText(condition);
      if (normCond && !normAct.includes(normCond)) {
        return {
          ok: false,
          reason: `命中切片缺少预期适用条件（预期包含「${condition}」）。`,
        };
      }
    }
  }

  return { ok: true };
}

/**
 * 判定标准问答（FAQ）保存后核验结果
 */
export function evaluateFaqVerificationResult(
  input: EvaluateFaqVerificationInput
): DepositVerificationEvaluation {
  // 1. 查询故障判定
  if (
    input.overallStatus === 'all_failed' ||
    input.overallStatus === 'scope_invalid' ||
    Boolean(input.faqErrorReason)
  ) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'query_failed',
      reason: `核验查询失败（${input.faqErrorReason || input.errorReason || '检索服务异常'}），已保存条目仍保留，请稍后重试核验。`,
    };
  }

  // 2. 零命中判定
  if (input.eligibleFaqs.length === 0) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'not_hit',
      reason: '按目标库普通检索规则暂未命中本次保存的标准问答，已保存条目仍保留，可补充核验问题后重试。',
    };
  }

  // 3. 复用证据裁决模块检测同题未决冲突（仅命中其他一致条目不误报冲突）
  const adjudication = adjudicateFaqCandidates(input.query, input.eligibleFaqs);
  if (adjudication.status === 'unresolved_conflict') {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'unresolved_conflict',
      reason:
        '该问题存在同题标准问答未决冲突，暂不自动直出；已并列保留双方依据及本次保存条目，请在知识库核对适用条件。',
      conflictSummary: adjudication.conflictSummary,
    };
  }

  // 4. 校验正常排序首位/胜出项确为本次保存的 FAQ
  const winner = adjudication.winner;
  if (winner.faqId !== input.targetFaqId) {
    const targetHitLater = input.eligibleFaqs.some((f) => f.faqId === input.targetFaqId);
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'hit_stale_or_other',
      reason: targetHitLater
        ? '普通检索首位被其他或旧标准问答占据，未优先命中本次保存条目；已保存条目仍保留。'
        : '普通检索命中了其他标准问答，未召回本次保存条目；已保存条目仍保留。',
      matchedId: winner.faqId,
    };
  }

  // 5. 核对来源文档版本一致性
  if (
    input.expectedSourceDocumentVersion !== null &&
    input.expectedSourceDocumentVersion !== undefined &&
    winner.sourceDocumentVersion !== input.expectedSourceDocumentVersion
  ) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'answer_mismatch',
      reason: `命中条目的来源文档版本（v${winner.sourceDocumentVersion ?? '未知'}）与入库时版本（v${input.expectedSourceDocumentVersion}）不一致；已保存条目仍保留。`,
      matchedId: winner.faqId,
    };
  }

  // 6. 核对答案值、单位、否定词与适用条件
  const factCheck = textMatchesExpectedFact(
    winner.answer,
    input.expectedFact ?? {},
    input.expectedAnswer
  );
  if (!factCheck.ok) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'answer_mismatch',
      reason: `${factCheck.reason || '命中答案与预期不一致。'}已保存条目仍保留。`,
      matchedId: winner.faqId,
    };
  }

  // 7. 若同时返回正文切片，排除与有效正文之间的未决冲突
  if (input.chunks.length > 0) {
    const docAdj = adjudicateFaqWithChunks(input.query, winner, input.chunks);
    if (docAdj.status === 'unresolved_conflict' || docAdj.status === 'resolved_by_document') {
      return {
        verificationStatus: 'verification_failed',
        reasonCode: 'unresolved_conflict',
        reason:
          '本次标准问答与目标库正文切片存在矛盾或被新规正文取代，暂不自动直出；已保存条目仍保留，请在知识库核对。',
        matchedId: winner.faqId,
        conflictSummary: docAdj.conflictSummary,
      };
    }
  }

  return {
    verificationStatus: 'verified',
    reasonCode: 'verified',
    reason: '已按目标库普通检索规则命中本次保存的标准问答，且答案值、单位与适用条件一致。',
    matchedId: winner.faqId,
  };
}

/**
 * 判定产物文档保存后核验结果
 */
export function evaluateArtifactVerificationResult(
  input: EvaluateArtifactVerificationInput
): DepositVerificationEvaluation {
  // 1. 查询故障判定
  if (
    input.overallStatus === 'all_failed' ||
    input.overallStatus === 'scope_invalid' ||
    Boolean(input.chunkErrorReason)
  ) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'query_failed',
      reason: `核验查询失败（${input.chunkErrorReason || input.errorReason || '检索服务异常'}），已保存文档仍保留，请稍后重试核验。`,
    };
  }

  // 2. 零命中判定
  if (input.chunks.length === 0) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'not_hit',
      reason: '按目标库普通检索规则暂未命中本次保存的文档切片，已保存文档仍保留，可补充核验问题后重试。',
    };
  }

  // 3. 必须要求前排首位命中目标文档与对应版本
  const topChunk = input.chunks[0]!;
  if (topChunk.documentId === input.targetDocumentId && topChunk.documentVersion !== input.expectedVersion) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'hit_wrong_version_or_name_only',
      reason: `命中了该文档的其他版本（v${topChunk.documentVersion}），未命中本次保存版本（v${input.expectedVersion}）；已保存文档仍保留。`,
      matchedId: topChunk.documentId,
      matchedVersion: topChunk.documentVersion,
    };
  }

  if (topChunk.documentId !== input.targetDocumentId) {
    const cleanExpectedTitle = input.expectedTitle?.trim();
    if (cleanExpectedTitle && topChunk.documentName.trim() === cleanExpectedTitle) {
      return {
        verificationStatus: 'verification_failed',
        reasonCode: 'hit_wrong_version_or_name_only',
        reason: '仅命中同名其他文档，未命中本次保存的文档条目；已保存文档仍保留。',
        matchedId: topChunk.documentId,
        matchedVersion: topChunk.documentVersion,
      };
    }

    const wrongVersionHit = input.chunks.find(
      (c) => c.documentId === input.targetDocumentId && c.documentVersion !== input.expectedVersion
    );
    if (wrongVersionHit) {
      return {
        verificationStatus: 'verification_failed',
        reasonCode: 'hit_wrong_version_or_name_only',
        reason: `仅命中了该文档的旧版本或错误版本（v${wrongVersionHit.documentVersion}），预期 v${input.expectedVersion}；已保存文档仍保留。`,
        matchedId: wrongVersionHit.documentId,
        matchedVersion: wrongVersionHit.documentVersion,
      };
    }

    const buriedTarget = input.chunks.find(
      (c) => c.documentId === input.targetDocumentId && c.documentVersion === input.expectedVersion
    );
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'hit_stale_or_other',
      reason: buriedTarget
        ? '本次保存的文档版本被其他或旧文档压在后排，未能稳定命中首位；已保存文档仍保留。'
        : '普通检索前排命中其他文档，未命中本次保存的文档条目；已保存文档仍保留。',
      matchedId: topChunk.documentId,
      matchedVersion: topChunk.documentVersion,
    };
  }

  // 4. 校验必须存在可核对的事实条件（严禁仅读到切片放行）
  const hasFact = Boolean(
    input.expectedFact.value?.trim() ||
      input.expectedFact.unit?.trim() ||
      input.expectedFact.condition?.trim()
  );
  if (!hasFact) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'no_reliable_question',
      reason: '缺少可核对的预期值、单位或适用条件，不会仅凭读到切片判定已可检索；已保存文档仍保留。',
      matchedId: topChunk.documentId,
      matchedVersion: topChunk.documentVersion,
    };
  }

  // 5. 校验命中切片内容真实包含预期值、单位与适用条件
  const factCheck = textMatchesExpectedFact(topChunk.content, input.expectedFact);
  if (!factCheck.ok) {
    return {
      verificationStatus: 'verification_failed',
      reasonCode: 'answer_mismatch',
      reason: `${factCheck.reason || '命中切片与预期核对事实不符。'}已保存文档仍保留。`,
      matchedId: topChunk.documentId,
      matchedVersion: topChunk.documentVersion,
    };
  }

  return {
    verificationStatus: 'verified',
    reasonCode: 'verified',
    reason: `已按目标库普通检索规则命中本次保存文档（v${input.expectedVersion}），且值、单位与适用条件一致。`,
    matchedId: topChunk.documentId,
    matchedVersion: topChunk.documentVersion,
  };
}
