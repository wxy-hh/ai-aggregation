/**
 * 逐项结论与角标确定性核对模块（工单 22 / D11、D12、D28 / P01、P14）
 *
 * 目标：零额外模型成本、默认随回答生效，严格校验：
 * 1. 角标 [^n] 是否指向当轮真正进入上下文且版本一致的可见证据；
 * 2. 角标互换（所提事实不在挂载角标正文里而落在另一角标中）；
 * 3. 肯定/否定极性反转（如原文「不可退」答「可全额退」）；
 * 4. 数值、单位或代码赋值不符（如 7 天 vs 15 天、500 元 vs 500 美元、MAX_RETRY = 3 vs 5）；
 * 5. 适用对象、年份、地点/站点或明确条件不符；
 * 6. 无角标或原文找不到依据的额外断言；
 * 7. 按同一回答去重唯一角标计算支持率，无角标回答严格返回 null。
 */

import type { CitationAnchor } from '@repo/shared';

/** 单条结论未通过核验的原因编码 */
export type ClaimFailureReason =
  | 'invalid_or_missing_citation'
  | 'version_mismatch'
  | 'citation_swapped'
  | 'negation_contradiction'
  | 'numeric_or_unit_mismatch'
  | 'condition_or_scope_mismatch'
  | 'unsupported_extra_claim';

/** 硬错误原因集合：任何额外语义核验都绝不允许推翻这些结论 */
export const HARD_CLAIM_FAILURE_REASONS: ReadonlySet<ClaimFailureReason> = new Set([
  'invalid_or_missing_citation',
  'version_mismatch',
  'citation_swapped',
  'negation_contradiction',
  'numeric_or_unit_mismatch',
  'condition_or_scope_mismatch',
]);

/** 原因编码对应简体中文标签 */
const CLAIM_FAILURE_REASON_LABELS: Record<ClaimFailureReason, string> = {
  invalid_or_missing_citation: '非法角标或引用未进入当轮上下文',
  version_mismatch: '引用版本与当轮可见证据版本不符',
  citation_swapped: '角标互换或指向错误事实',
  negation_contradiction: '否定极性相反',
  numeric_or_unit_mismatch: '数值或单位不符',
  condition_or_scope_mismatch: '适用对象、年份、地点或明确条件不符',
  unsupported_extra_claim: '缺少角标或原文依据的额外断言',
};

/** 当轮真正进入上下文的可见证据条目 */
export interface VisibleEvidenceEntry {
  citationIndex: number;
  content: string;
  documentId?: string;
  documentName?: string;
  documentVersion: number;
  knowledgeBaseId?: string;
  headingPath?: string;
  pageNumber?: number;
  rowRange?: string;
  metadata?: Record<string, unknown>;
}

/** 提取到的数值与单位标记 */
export interface NumericUnitToken {
  raw: string;
  value: string;
  unit: string;
  normalizedUnit: string;
}

/** 提取到的代码赋值标记（如 MAX_RETRY = 3 或 timeout: 30） */
export interface CodeAssignmentToken {
  raw: string;
  key: string;
  value: string;
}

/** 提取到的适用范围与限定信息 */
export interface ClaimScopeTokens {
  years: string[];
  audiences: string[];
  locations: string[];
  conditions: string[];
}

/** 拆分后的单条独立结论 */
export interface DecomposedClaim {
  id: string;
  index: number;
  text: string;
  citationIndices: number[];
  numericUnits: NumericUnitToken[];
  codeAssignments: CodeAssignmentToken[];
  negationTerms: string[];
  scopes: ClaimScopeTokens;
}

/** 单条结论核验结果 */
export interface ClaimVerificationResult {
  claim: DecomposedClaim;
  status: 'supported' | 'unsupported';
  verifiedCitationIndices: number[];
  reasons: ClaimFailureReason[];
  reasonLabels: string[];
  swappedWithIndices?: number[];
  details?: string[];
}

/** 整体逐项核验状态 */
export type ClaimGroundingStatus = 'verified' | 'partial' | 'unverified' | 'no_citations';

/** 供消息模型与 CitationReferenceCard 复用的紧凑结构化核验摘要 */
export interface ClaimGroundingSummary {
  status: ClaimGroundingStatus;
  totalClaims: number;
  supportedClaimCount: number;
  unsupportedClaimCount: number;
  supportedClaims: ClaimVerificationResult[];
  unsupportedClaims: ClaimVerificationResult[];
  verifiedCitationIndices: number[];
  unverifiedCitationIndices: number[];
  uniqueCitedCount: number;
  /** 按同一回答去重唯一角标计算的支持率；无角标回答严格返回 null */
  supportedCitationRate: number | null;
  hasHardError: boolean;
  failureReasons: ClaimFailureReason[];
  missingSubQuestions: string[];
  summaryText: string;
}

/** 逐项核验入参 */
export interface VerifyAnswerClaimGroundingInput {
  answerText: string;
  visibleEvidenceMap: Record<number, VisibleEvidenceEntry> | Map<number, VisibleEvidenceEntry>;
  citations?: Record<number, CitationAnchor>;
  explicitConditions?: Array<{ key: string; value: unknown } | string>;
  requiredSubQuestions?: string[];
}

/** 单位归一化映射表（严格区分币种与量纲，绝不把「元」与「美元」混同） */
const UNIT_NORMALIZATION_MAP: Record<string, string> = {
  '￥': '元',
  '¥': '元',
  人民币: '元',
  rmb: '元',
  usd: '美元',
  eur: '欧元',
  hkd: '港元',
  jpy: '日元',
  '％': '%',
  日: '天',
  s: '秒',
  sec: '秒',
  min: '分钟',
  hr: '小时',
  h: '小时',
  公斤: '千克',
  kg: '千克',
  g: '克',
  km: '公里',
  cm: '厘米',
  mm: '毫米',
  m: '米',
  gb: 'gb',
  mb: 'mb',
  kb: 'kb',
  tb: 'tb',
  ms: 'ms',
};

/** 数值+单位识别正则（长单位优先，避免把「美元」误截为「元」或把「万元」误截为「万」） */
const NUMERIC_UNIT_PATTERN =
  /(?<![A-Za-z0-9_.^])(\d+(?:\.\d+)?)\s*(美元|欧元|港元|日元|人民币|万元|亿元|小时|分钟|千克|公斤|厘米|毫米|公里|RMB|USD|EUR|HKD|JPY|GB|MB|KB|TB|ms|sec|min|hr|kg|km|cm|mm|Hz|℃|元|￥|¥|天|日|秒|周|月|年|倍|次|个|名|人|份|张|条|家|米|克|吨|度|%|％|s|h|g|m|V|W)(?![A-Za-z])/gi;

/** 代码赋值识别正则（支持 KEY = VAL 与 key: val，要求键含英文字母或下划线） */
const CODE_ASSIGNMENT_PATTERN =
  /\b([A-Za-z_][A-Za-z0-9_.-]{1,40})\s*(?:=|:|：)\s*(['"`]?[A-Za-z0-9_./:-]+['"`]?)(?=$|[\s，。；、,;!！?？)）\]】])/g;

/** 年份识别正则 */
const YEAR_PATTERN = /(20\d{2})\s*年?/g;

/** 常见否定极性词（长词优先） */
const NEGATION_TERMS = [
  '不支持',
  '不适用',
  '不允许',
  '不包含',
  '不低于',
  '不高于',
  '不超过',
  '不予以',
  '不可',
  '不能',
  '不得',
  '不予',
  '不含',
  '不足',
  '不再',
  '不退',
  '禁止',
  '严禁',
  '取消',
  '废止',
  '暂停',
  '无效',
  '拒绝',
  '无权',
  '除外',
  '无需',
  '不需要',
  '未',
  '非',
];

/** 常见适用对象关键词表 */
const KNOWN_AUDIENCES = [
  '正式员工',
  '试用期员工',
  '实习生',
  '外包人员',
  '企业客户',
  '个人客户',
  '普通用户',
  'VIP用户',
  'VIP客户',
  '新用户',
  '老用户',
  '管理员',
  '高管',
  '总监',
  '经理',
  '员工',
  '学生',
  '教师',
  'VIP',
];

/** 常见地点与站点关键词表 */
const KNOWN_LOCATIONS = [
  '北京站点',
  '上海站点',
  '广州站点',
  '深圳站点',
  '杭州站点',
  '南京站点',
  '成都站点',
  '武汉站点',
  '西安站点',
  '重庆站点',
  '天津站点',
  '苏州站点',
  '厦门站点',
  '北京站',
  '上海站',
  '广州站',
  '深圳站',
  '杭州站',
  '北京',
  '上海',
  '广州',
  '深圳',
  '杭州',
  '南京',
  '成都',
  '武汉',
  '西安',
  '重庆',
  '天津',
  '苏州',
  '厦门',
  '香港',
  '澳门',
  '台湾',
  '华东',
  '华南',
  '华北',
  '西南',
  '西北',
  '东北',
  '海外',
  '国内',
  '境内',
  '境外',
  '总部',
  '分部',
  '主站',
  '分站',
  'A站',
  'B站',
  '线上',
  '线下',
];

/** 互斥条件对（用于检测明确条件或场景冲突） */
const MUTUALLY_EXCLUSIVE_CONDITIONS: Array<[string, string]> = [
  ['工作日', '节假日'],
  ['国内', '国际'],
  ['境内', '境外'],
  ['线上', '线下'],
  ['免费', '收费'],
  ['含税', '不含税'],
];

/** 直接反义动词/状态对（用于检测肯定/否定极性反转） */
const ANTONYM_POLARITY_PAIRS: Array<[string[], string[]]> = [
  [
    ['不可退', '不能退', '不予退', '不支持退', '不退', '不可退款', '不能退款', '不予退款', '不退费'],
    ['可退', '可以退', '可全额退', '可全额退款', '支持退', '支持退款', '允许退', '允许退款', '退还'],
  ],
  [
    ['不可修改', '不能修改', '不得修改', '不支持修改', '不允许修改'],
    ['可修改', '可以修改', '支持修改', '允许修改'],
  ],
  [
    ['不可转让', '不能转让', '不得转让', '不允许转让'],
    ['可转让', '可以转让', '允许转让'],
  ],
  [
    ['不可报销', '不能报销', '不予报销', '不得报销'],
    ['可报销', '可以报销', '允许报销', '予以报销'],
  ],
  [
    ['不适用', '不适用于'],
    ['适用', '适用于'],
  ],
  [
    ['不包含', '不含'],
    ['包含', '含'],
  ],
  [
    ['禁止', '严禁', '不允许', '不得'],
    ['允许', '可以', '可'],
  ],
  [
    ['免费'],
    ['收费', '付费', '收取'],
  ],
  [
    ['无效', '失效', '废止', '取消', '暂停', '停用', '禁用'],
    ['有效', '生效', '启用', '开启', '继续适用'],
  ],
  [
    ['无需', '不需要', '不必'],
    ['必须', '需要', '强制'],
  ],
];

/** 纯过渡/拒答/缺口声明句特征：无事实且无角标时不误判为额外断言 */
const NON_ASSERTIVE_NOTICE_PATTERN =
  /^(?:综上|总而言之|综上所述|以下是|以下为|如上所述|如需帮助|希望对您有帮助|请提供|请补充|本轮未找到|未找到相关|暂无法核实|无法核实|抱歉|注：|说明：)/;

/** 常见中文停用词，用于计算关键词与子问题覆盖 */
const STOP_WORDS = new Set([
  '的',
  '了',
  '在',
  '是',
  '为',
  '和',
  '与',
  '及',
  '或',
  '对',
  '由',
  '将',
  '按',
  '据',
  '根据',
  '规定',
  '说明',
  '标准',
  '可以',
  '支持',
  '提供',
  '进行',
  '情况',
  '下',
  '中',
  '上',
  '等',
  '均',
  '可',
  '每',
  '个',
  '之',
  '并',
  '且',
  '而',
  '但',
  '若',
  '如',
  '如果',
  '当',
  '时',
  '后',
  '前',
  '其',
  '该',
  '此',
  '本',
]);

function normalizeUnit(unit: string): string {
  const lower = unit.toLowerCase();
  return UNIT_NORMALIZATION_MAP[unit] ?? UNIT_NORMALIZATION_MAP[lower] ?? lower;
}

function normalizeTextForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[\^\d+\]/g, '')
    .replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）[\]{}<>《》\-—·]/g, '');
}

function stripCitationMarkers(text: string): string {
  return text.replace(/\[\^\d+\]/g, '').trim();
}

function extractCitationIndicesFromText(text: string): number[] {
  const result = new Set<number>();
  const re = /\[\^(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const idx = Number.parseInt(match[1] ?? '', 10); // qa-mutate-ignore: 正则捕获组 (\d+) 匹配成功时必为非空字符串
    if (Number.isInteger(idx) && idx > 0) {
      result.add(idx);
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}

function extractCodeAssignments(text: string): CodeAssignmentToken[] {
  const tokens: CodeAssignmentToken[] = [];
  const seen = new Set<string>();
  const cleaned = stripCitationMarkers(text);
  const re = new RegExp(CODE_ASSIGNMENT_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    const key = (match[1] ?? '').trim(); // qa-mutate-ignore: 正则捕获组匹配成功时必为非空字符串
    const rawVal = (match[2] ?? '').trim().replace(/^['"`]|['"`]$/g, ''); // qa-mutate-ignore: 正则捕获组匹配成功时必为非空字符串
    if (!key || !rawVal) continue; // qa-mutate-ignore: CODE_ASSIGNMENT_PATTERN 要求键与值至少含 1 个非引号字符，不可达空值
    // 跳过常见协议或时间格式（如 http: // 或 12:30）
    if (/^https?$/i.test(key)) continue;
    const dedupKey = `${key.toLowerCase()}=${rawVal.toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    tokens.push({ raw: match[0].trim(), key, value: rawVal });
  }
  return tokens;
}

function extractNumericUnits(text: string): NumericUnitToken[] {
  const tokens: NumericUnitToken[] = [];
  const seen = new Set<string>();
  const cleaned = stripCitationMarkers(text);
  const re = new RegExp(NUMERIC_UNIT_PATTERN.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    const value = match[1] ?? ''; // qa-mutate-ignore: 正则捕获组 (\d+(?:\.\d+)?) 匹配成功时必为非空字符串
    const unit = match[2] ?? ''; // qa-mutate-ignore: 正则捕获组匹配成功时必为非空单位字符串
    if (!value || !unit) continue; // qa-mutate-ignore: NUMERIC_UNIT_PATTERN 双捕获组匹配成功时均非空
    // 年份单独归入 scopes.years，避免与一般量纲重复
    if (/^20\d{2}$/.test(value) && unit === '年') continue;
    const normalizedUnit = normalizeUnit(unit);
    const dedupKey = `${value}|${normalizedUnit}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    tokens.push({
      raw: match[0].trim(),
      value,
      unit,
      normalizedUnit,
    });
  }
  return tokens;
}

function extractNegationTerms(text: string): string[] {
  const cleaned = stripCitationMarkers(text);
  const found = new Set<string>();
  for (const term of NEGATION_TERMS) {
    if (cleaned.includes(term)) {
      found.add(term);
    }
  }
  // 补充检测孤立的「不+单字/双字」但排除「不同」「不仅」「不错」「不管」等中性词
  const neutralBuMatches = cleaned.match(/不(?:同|仅|错|管|论|少|久|断|过)/g) ?? [];
  let stripped = cleaned;
  for (const neutral of neutralBuMatches) {
    stripped = stripped.replaceAll(neutral, '');
  }
  if (found.size === 0 && /不[\u4e00-\u9fa5]/.test(stripped)) {
    found.add('不');
  }
  return Array.from(found);
}

function extractScopes(text: string): ClaimScopeTokens {
  const cleaned = stripCitationMarkers(text);

  const years = new Set<string>();
  const yearRe = new RegExp(YEAR_PATTERN.source, 'g');
  let yearMatch: RegExpExecArray | null;
  while ((yearMatch = yearRe.exec(cleaned)) !== null) {
    if (yearMatch[1]) years.add(yearMatch[1]);
  }

  const audiences = new Set<string>();
  for (const role of KNOWN_AUDIENCES) {
    if (cleaned.includes(role)) {
      audiences.add(role);
    }
  }
  const audiencePhraseRe = /(?:面向|适用于|仅限|针对)([^，。；：、]{1,10}?)(?=[的之]|站点?|在|差旅|报销|享受|可|不可|必须|$)/g;
  let audMatch: RegExpExecArray | null;
  while ((audMatch = audiencePhraseRe.exec(cleaned)) !== null) {
    const phrase = audMatch[1]?.trim();
    if (phrase) {
      // 只收录与已知角色相关的短语或较短明确对象，避免把整句误当对象名
      const matchedKnown = KNOWN_AUDIENCES.find((role) => phrase.includes(role));
      if (matchedKnown) {
        audiences.add(matchedKnown);
      } else if (phrase.length <= 6 && !/\d/.test(phrase)) {
        audiences.add(phrase);
      }
    }
  }

  const locations = new Set<string>();
  for (const loc of KNOWN_LOCATIONS) {
    if (cleaned.includes(loc)) {
      locations.add(loc);
    }
  }
  // 归一化：「上海站点」包含「上海站」和「上海」时保留较短城市名用于互斥判断
  const dedupedLocations = Array.from(locations).filter((loc, _idx, arr) => {
    if (loc.endsWith('站点') || loc.endsWith('站')) {
      const base = loc.replace(/站点?$/, '');
      if (base && arr.includes(base)) return false;
    }
    return true;
  });

  const conditions = new Set<string>();
  for (const [a, b] of MUTUALLY_EXCLUSIVE_CONDITIONS) {
    if (cleaned.includes(a)) conditions.add(a);
    if (cleaned.includes(b)) conditions.add(b);
  }
  const condPhraseRe = /(?:仅在|只有在|若|如果|当|满|超过|低于|未满)([^，。；、]{2,14})/g;
  let condMatch: RegExpExecArray | null;
  while ((condMatch = condPhraseRe.exec(cleaned)) !== null) {
    const val = condMatch[0].trim();
    if (val) conditions.add(val);
  }

  return {
    years: Array.from(years),
    audiences: Array.from(audiences),
    locations: dedupedLocations,
    conditions: Array.from(conditions),
  };
}

/**
 * 提取中文 2-gram 与英文/数字词元，用于衡量事实与子问题重叠度
 */
function extractContentBigrams(text: string): Set<string> {
  const cleaned = stripCitationMarkers(text).toLowerCase();
  const tokens = new Set<string>();

  // 英文标识符或单词
  const words = cleaned.match(/[a-z_][a-z0-9_]{1,}/g) ?? [];
  for (const w of words) {
    tokens.add(w);
  }

  // 连续中文片段做 2-gram（跳过纯停用词对）
  const cjkSegments = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const seg of cjkSegments) {
    for (let i = 0; i <= seg.length - 2; i += 1) {
      const gram = seg.slice(i, i + 2);
      if (STOP_WORDS.has(gram[0]!) && STOP_WORDS.has(gram[1]!)) continue;
      tokens.add(gram);
    }
  }
  return tokens;
}

function computeOverlapRatio(sourceTokens: Set<string>, targetTokens: Set<string>): number {
  if (sourceTokens.size === 0) return 0;
  let hit = 0;
  for (const token of sourceTokens) {
    if (targetTokens.has(token)) hit += 1;
  }
  return hit / sourceTokens.size;
}

/** 将回答文本按句末标点与换行列表项拆分为独立结论项 */
export function decomposeAnswerClaims(answerText: string): DecomposedClaim[] {
  if (!answerText || !answerText.trim()) return [];

  // 先按换行分段，再在行内按中文/英文句末标点切分（保护小数点与代码）
  const lines = answerText.split(/\r?\n+/);
  const rawSegments: string[] = [];

  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    // 跳过纯 Markdown 分隔线或围栏标记
    if (/^[-*_=]{3,}$/.test(trimmedLine) || /^```/.test(trimmedLine)) continue;
    // 去除常见列表编号前缀（如 "1. "、"- "、"* "）
    const withoutBullet = trimmedLine
      .replace(/^(?:\d+[.)、]|[-*•])\s+/, '')
      .replace(/^#+\s+/, '')
      .trim();
    if (!withoutBullet) continue;

    // 按句号、分号、感叹号、问号切分；若句末紧跟角标 [^n] 则连同角标保留在同一结论内
    const parts = withoutBullet.split(/(?<=[。；;！!？?])(?:\s*(?=\[\^\d+\]))?|(?<=[。；;！!？?])/);
    for (let i = 0; i < parts.length; i += 1) {
      let part = parts[i]?.trim() ?? '';
      if (!part) continue;
      // 若下一个片段仅由角标或标点组成，并入前一条结论
      while (i + 1 < parts.length) {
        const next = parts[i + 1]?.trim() ?? '';
        if (/^(?:\[\^\d+\]\s*)+[。；;！!？?]?$/.test(next)) {
          part = `${part} ${next}`.trim();
          i += 1;
        } else {
          break;
        }
      }
      rawSegments.push(part);
    }
  }

  const claims: DecomposedClaim[] = [];
  for (const segment of rawSegments) {
    const textWithoutCites = stripCitationMarkers(segment);
    if (!textWithoutCites || textWithoutCites.length < 2) continue;
    // 跳过纯标题标签且无角标、无数字、无代码赋值的短句（如「参考资料：」）
    const citationIndices = extractCitationIndicesFromText(segment);
    const numericUnits = extractNumericUnits(segment);
    const codeAssignments = extractCodeAssignments(segment);
    if (
      citationIndices.length === 0 &&
      numericUnits.length === 0 &&
      codeAssignments.length === 0 &&
      textWithoutCites.endsWith('：') &&
      textWithoutCites.length <= 10
    ) {
      continue;
    }

    const index = claims.length;
    claims.push({
      id: `claim-${index + 1}`,
      index,
      text: segment,
      citationIndices,
      numericUnits,
      codeAssignments,
      negationTerms: extractNegationTerms(segment),
      scopes: extractScopes(segment),
    });
  }

  return claims;
}

function toEvidenceRecord(
  input: Record<number, VisibleEvidenceEntry> | Map<number, VisibleEvidenceEntry>
): Record<number, VisibleEvidenceEntry> {
  if (input instanceof Map) {
    const out: Record<number, VisibleEvidenceEntry> = {};
    for (const [k, v] of input.entries()) {
      out[k] = v;
    }
    return out;
  }
  return input;
}

function hasNegationContradiction(claimText: string, evidenceText: string): string | null {
  const claimClean = stripCitationMarkers(claimText);
  const evidenceClean = stripCitationMarkers(evidenceText);

  // 1. 直接检测预置反义极性对
  for (const [negTerms, posTerms] of ANTONYM_POLARITY_PAIRS) {
    const claimHasNeg = negTerms.some((t) => claimClean.includes(t));
    const claimHasPos = !claimHasNeg && posTerms.some((t) => claimClean.includes(t));
    const evHasNeg = negTerms.some((t) => evidenceClean.includes(t));
    const evHasPos = !evHasNeg && posTerms.some((t) => evidenceClean.includes(t));

    if (claimHasPos && evHasNeg) {
      const negHit = negTerms.find((t) => evidenceClean.includes(t)) ?? '否定';
      const posHit = posTerms.find((t) => claimClean.includes(t)) ?? '肯定';
      return `原文表达「${negHit}」，回答改为「${posHit}」`;
    }
    if (claimHasNeg && evHasPos) {
      const posHit = posTerms.find((t) => evidenceClean.includes(t)) ?? '肯定';
      const negHit = negTerms.find((t) => claimClean.includes(t)) ?? '否定';
      return `原文表达「${posHit}」，回答改为「${negHit}」`;
    }
  }

  // 2. 通用「不/未/无/禁止 + 动作」与肯定动作对称检查
  const negPrefixRe = /(?:不可|不能|不得|不允许|不支持|不予|不|禁止)([\u4e00-\u9fa5]{1,3})/g;
  let match: RegExpExecArray | null;
  while ((match = negPrefixRe.exec(evidenceClean)) !== null) {
    const action = match[1];
    if (!action || action.length < 1) continue;
    // 排除中性常用词
    if (/^(?:同|仅|错|管|论|少|久|断|过)/.test(action)) continue;
    if (
      claimClean.includes(action) &&
      !claimClean.includes(match[0]) &&
      !claimClean.includes(`不${action}`) &&
      !claimClean.includes(`不可${action}`) &&
      !claimClean.includes(`不能${action}`) &&
      !claimClean.includes(`禁止${action}`)
    ) {
      // 要求结论出现明显的肯定允许前缀，避免误伤名词本身
      if (new RegExp(`(?:可|可以|允许|支持|予以|全部|全额)[^，。；]{0,3}${action}`).test(claimClean)) {
        return `原文「${match[0]}」与回答肯定表达冲突`;
      }
    }
  }

  return null;
}

function checkCodeAndNumericMismatch(
  claim: DecomposedClaim,
  evidenceText: string
): { mismatched: boolean; missingInEvidence: boolean; details: string[] } {
  const details: string[] = [];
  let mismatched = false;
  let missingInEvidence = false;

  const evAssignments = extractCodeAssignments(evidenceText);
  const evAssignMap = new Map<string, CodeAssignmentToken[]>();
  for (const item of evAssignments) {
    const k = item.key.toLowerCase();
    const list = evAssignMap.get(k) ?? [];
    list.push(item);
    evAssignMap.set(k, list);
  }

  for (const ca of claim.codeAssignments) {
    const candidates = evAssignMap.get(ca.key.toLowerCase());
    if (!candidates || candidates.length === 0) {
      missingInEvidence = true;
      continue;
    }
    const matched = candidates.some((c) => c.value.toLowerCase() === ca.value.toLowerCase());
    if (!matched) {
      mismatched = true;
      details.push(
        `代码赋值不符：回答为 ${ca.key}=${ca.value}，原文为 ${candidates.map((c) => `${c.key}=${c.value}`).join(' / ')}`
      );
    }
  }

  const evNumericUnits = extractNumericUnits(evidenceText);
  const evNormRaw = normalizeTextForMatch(evidenceText);

  for (const nu of claim.numericUnits) {
    // 1. 若存在值与归一化单位完全一致的证据数值，视为匹配
    const exactHit = evNumericUnits.some(
      (ev) => ev.value === nu.value && ev.normalizedUnit === nu.normalizedUnit
    );
    if (exactHit) continue;

    // 2. 同值不同单位（如 500 元 vs 500 美元）
    const sameValueDiffUnit = evNumericUnits.find(
      (ev) => ev.value === nu.value && ev.normalizedUnit !== nu.normalizedUnit
    );
    if (sameValueDiffUnit) {
      mismatched = true;
      details.push(`单位不符：回答为 ${nu.raw}，原文为 ${sameValueDiffUnit.raw}`);
      continue;
    }

    // 3. 同单位不同值（如 15 天 vs 7 天）
    const sameUnitDiffValue = evNumericUnits.find(
      (ev) => ev.normalizedUnit === nu.normalizedUnit && ev.value !== nu.value
    );
    if (sameUnitDiffValue) {
      mismatched = true;
      details.push(`数值不符：回答为 ${nu.raw}，原文为 ${sameUnitDiffValue.raw}`);
      continue;
    }

    // 4. 既不同值也不同单位时检查规范化原文中是否直接包含
    if (!evNormRaw.includes(`${nu.value}${nu.unit.toLowerCase()}`)) {
      missingInEvidence = true;
    }
  }

  return { mismatched, missingInEvidence, details };
}

function checkConditionAndScopeMismatch(
  claim: DecomposedClaim,
  evidenceText: string,
  explicitConditions?: Array<{ key: string; value: unknown } | string>
): string[] {
  const details: string[] = [];
  const evScopes = extractScopes(evidenceText);
  const evLower = stripCitationMarkers(evidenceText).toLowerCase();

  // 1. 年份冲突
  if (claim.scopes.years.length > 0 && evScopes.years.length > 0) {
    for (const year of claim.scopes.years) {
      if (!evScopes.years.includes(year)) {
        details.push(`年份不符：回答限定 ${year} 年，原文为 ${evScopes.years.join(' / ')} 年`);
      }
    }
  }

  // 2. 适用对象冲突
  if (claim.scopes.audiences.length > 0 && evScopes.audiences.length > 0) {
    for (const aud of claim.scopes.audiences) {
      if (!evScopes.audiences.includes(aud) && !evLower.includes(aud.toLowerCase())) {
        details.push(`适用对象不符：回答针对「${aud}」，原文针对「${evScopes.audiences.join(' / ')}」`);
      }
    }
  }

  // 3. 地点或站点冲突
  if (claim.scopes.locations.length > 0 && evScopes.locations.length > 0) {
    for (const loc of claim.scopes.locations) {
      if (!evScopes.locations.includes(loc) && !evLower.includes(loc.toLowerCase())) {
        details.push(`地点/站点不符：回答为「${loc}」，原文为「${evScopes.locations.join(' / ')}」`);
      }
    }
  }

  // 4. 互斥条件冲突（工作日/节假日、国内/国际等）
  for (const [a, b] of MUTUALLY_EXCLUSIVE_CONDITIONS) {
    if (claim.text.includes(a) && evidenceText.includes(b) && !evidenceText.includes(a)) {
      details.push(`限定条件不符：回答为「${a}」，原文为「${b}」`);
    }
    if (claim.text.includes(b) && evidenceText.includes(a) && !evidenceText.includes(b)) {
      details.push(`限定条件不符：回答为「${b}」，原文为「${a}」`);
    }
  }

  // 5. 调用方显式条件核对
  if (explicitConditions && explicitConditions.length > 0) {
    for (const cond of explicitConditions) {
      if (typeof cond === 'string') {
        const trimmed = cond.trim();
        if (trimmed && !evLower.includes(trimmed.toLowerCase())) {
          details.push(`未满足明确条件「${trimmed}」`);
        }
        continue;
      }
      const key = cond.key?.trim().toLowerCase() ?? '';
      const rawVal = cond.value;
      if (rawVal === undefined || rawVal === null) continue;
      const valStr = String(rawVal).trim();
      if (!valStr) continue;

      if (key === 'year' && /^\d{4}$/.test(valStr)) {
        if (evScopes.years.length > 0 && !evScopes.years.includes(valStr)) {
          details.push(`未满足明确年份条件 ${valStr} 年（原文为 ${evScopes.years.join(' / ')} 年）`);
        }
      } else if (
        (key === 'location' || key === 'region' || key === 'site') &&
        evScopes.locations.length > 0 &&
        !evLower.includes(valStr.toLowerCase())
      ) {
        details.push(`未满足明确地点条件「${valStr}」（原文为 ${evScopes.locations.join(' / ')}）`);
      } else if (
        (key === 'audience' || key === 'role' || key === 'object') &&
        evScopes.audiences.length > 0 &&
        !evLower.includes(valStr.toLowerCase())
      ) {
        details.push(`未满足明确对象条件「${valStr}」（原文为 ${evScopes.audiences.join(' / ')}）`);
      } else if (!evLower.includes(valStr.toLowerCase())) {
        // 若原文存在明显不同范围，则同样拒判已核验
        if (evScopes.years.length > 0 || evScopes.locations.length > 0 || evScopes.audiences.length > 0) {
          details.push(`原文未体现明确条件 ${cond.key}=${valStr}`);
        }
      }
    }
  }

  return details;
}

/** 扫描非挂载角标，判断是否出现角标互换 */
function detectSwappedCitationTargets(
  claim: DecomposedClaim,
  mountedIndices: ReadonlySet<number>,
  evidenceRecord: Record<number, VisibleEvidenceEntry>,
  mountedOverlap: number
): number[] {
  const claimBigrams = extractContentBigrams(claim.text);
  const matchedOtherIndices: number[] = [];

  for (const [key, entry] of Object.entries(evidenceRecord)) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx <= 0 || mountedIndices.has(idx)) continue;
    if (!entry?.content?.trim()) continue;

    const otherCodeAndNum = checkCodeAndNumericMismatch(claim, entry.content);
    const otherNeg = hasNegationContradiction(claim.text, entry.content);
    const otherOverlap = computeOverlapRatio(claimBigrams, extractContentBigrams(entry.content));

    const claimHasExactFacts = claim.numericUnits.length > 0 || claim.codeAssignments.length > 0;
    const otherMatchesExactFacts =
      claimHasExactFacts && !otherCodeAndNum.mismatched && !otherCodeAndNum.missingInEvidence;

    if (
      (otherMatchesExactFacts && !otherNeg && otherOverlap >= 0.25) ||
      (!otherNeg && otherOverlap >= 0.55 && otherOverlap - mountedOverlap >= 0.2)
    ) {
      matchedOtherIndices.push(idx);
    }
  }

  return matchedOtherIndices.sort((a, b) => a - b);
}

function formatSummaryText(params: {
  status: ClaimGroundingStatus;
  supportedClaimCount: number;
  unsupportedClaimCount: number;
  supportedCitationRate: number | null;
  missingSubQuestions: string[];
}): string {
  const rateText =
    params.supportedCitationRate !== null
      ? `去重角标支持率 ${Math.round(params.supportedCitationRate * 100)}%`
      : '无角标（支持率不适用）';

  if (params.status === 'verified') {
    return `全部 ${params.supportedClaimCount} 条结论已核验 · ${rateText}`;
  }
  if (params.status === 'partial') {
    const missingText =
      params.missingSubQuestions.length > 0
        ? ` · 缺失 ${params.missingSubQuestions.length} 项子问题`
        : '';
    return `有据 ${params.supportedClaimCount} 条 / 未支持 ${params.unsupportedClaimCount} 条${missingText} · ${rateText}`;
  }
  if (params.status === 'no_citations') {
    return `本条回答未包含文档角标 · ${rateText}`;
  }
  return `核验未通过：${params.unsupportedClaimCount} 条结论存在缺证或错误 · ${rateText}`;
}

/**
 * 执行确定性逐项结论与角标核验（默认生效、零模型成本）
 */
export function verifyAnswerClaimGrounding(
  input: VerifyAnswerClaimGroundingInput
): ClaimGroundingSummary {
  const evidenceRecord = toEvidenceRecord(input.visibleEvidenceMap);
  const claims = decomposeAnswerClaims(input.answerText);

  const supportedClaims: ClaimVerificationResult[] = [];
  const unsupportedClaims: ClaimVerificationResult[] = [];
  const allUniqueCitedIndices = new Set<number>();
  const hardErrorCitedIndices = new Set<number>();
  const validSupportedCitedIndices = new Set<number>();
  const allFailureReasons = new Set<ClaimFailureReason>();

  for (const claim of claims) {
    for (const idx of claim.citationIndices) {
      allUniqueCitedIndices.add(idx);
    }

    // 情况 A：无角标结论
    if (claim.citationIndices.length === 0) {
      const cleanedText = stripCitationMarkers(claim.text);
      const isNonAssertive =
        NON_ASSERTIVE_NOTICE_PATTERN.test(cleanedText) &&
        claim.numericUnits.length === 0 &&
        claim.codeAssignments.length === 0;
      if (isNonAssertive) {
        continue;
      }

      const reason: ClaimFailureReason = 'unsupported_extra_claim';
      allFailureReasons.add(reason);
      unsupportedClaims.push({
        claim,
        status: 'unsupported',
        verifiedCitationIndices: [],
        reasons: [reason],
        reasonLabels: [CLAIM_FAILURE_REASON_LABELS[reason]],
        details: ['该结论未挂载任何当轮可见证据角标'],
      });
      continue;
    }

    // 情况 B：有角标结论，先校验可见性与版本一致性
    const reasons = new Set<ClaimFailureReason>();
    const details: string[] = [];
    const usableEvidenceEntries: VisibleEvidenceEntry[] = [];
    const validCitationIndicesForClaim: number[] = [];

    for (const idx of claim.citationIndices) {
      const evidence = evidenceRecord[idx];
      if (!evidence || !evidence.content?.trim()) {
        reasons.add('invalid_or_missing_citation');
        hardErrorCitedIndices.add(idx);
        details.push(`角标 [^${idx}] 未进入当轮可见上下文或缺少正文`);
        continue;
      }

      const anchor = input.citations?.[idx];
      if (input.citations) {
        if (!anchor || anchor.locatorStatus === 'unverifiable') {
          reasons.add('invalid_or_missing_citation');
          hardErrorCitedIndices.add(idx);
          details.push(`角标 [^${idx}] 缺少有效定位锚点`);
          continue;
        }
        if (
          anchor.documentVersion !== evidence.documentVersion ||
          (anchor.documentId && evidence.documentId && anchor.documentId !== evidence.documentId)
        ) {
          reasons.add('version_mismatch');
          hardErrorCitedIndices.add(idx);
          details.push(
            `角标 [^${idx}] 锚点版本 (v${anchor.documentVersion}) 与当轮可见证据版本 (v${evidence.documentVersion}) 不一致`
          );
          continue;
        }
      }

      usableEvidenceEntries.push(evidence);
      validCitationIndicesForClaim.push(idx);
    }

    // 对所有可用且同版的挂载证据做事实核对
    let swappedWithIndices: number[] | undefined;
    if (usableEvidenceEntries.length > 0) {
      const combinedEvidenceText = usableEvidenceEntries.map((e) => e.content).join('\n');
      const claimBigrams = extractContentBigrams(claim.text);
      const mountedOverlap = computeOverlapRatio(
        claimBigrams,
        extractContentBigrams(combinedEvidenceText)
      );

      // 1. 否定极性反转检查
      const negDetail = hasNegationContradiction(claim.text, combinedEvidenceText);
      if (negDetail) {
        reasons.add('negation_contradiction');
        details.push(negDetail);
      }

      // 2. 数值、单位与代码赋值核对
      const numCheck = checkCodeAndNumericMismatch(claim, combinedEvidenceText);
      if (numCheck.mismatched) {
        reasons.add('numeric_or_unit_mismatch');
        details.push(...numCheck.details);
      }

      // 3. 适用对象、年份、地点/站点与明确条件核对
      const scopeDetails = checkConditionAndScopeMismatch(
        claim,
        combinedEvidenceText,
        input.explicitConditions
      );
      if (scopeDetails.length > 0) {
        reasons.add('condition_or_scope_mismatch');
        details.push(...scopeDetails);
      }

      // 4. 角标互换检查（当挂载证据未命中关键事实或重叠度较低时扫描其他角标）
      if (numCheck.missingInEvidence || mountedOverlap < 0.45) {
        const mountedSet = new Set(claim.citationIndices);
        const swappedTargets = detectSwappedCitationTargets(
          claim,
          mountedSet,
          evidenceRecord,
          mountedOverlap
        );
        if (swappedTargets.length > 0) {
          reasons.add('citation_swapped');
          swappedWithIndices = swappedTargets;
          details.push(
            `所提事实在挂载角标中不匹配，疑似与 ${swappedTargets.map((i) => `[^${i}]`).join('、')} 互换`
          );
        } else if (numCheck.missingInEvidence) {
          reasons.add('numeric_or_unit_mismatch');
          details.push('回答中的数值或代码参数在挂载证据中未找到对应依据');
        } else if (reasons.size === 0 && mountedOverlap < 0.3) {
          reasons.add('unsupported_extra_claim');
          details.push('挂载证据未覆盖该结论核心内容');
        }
      }
    }

    const reasonList = Array.from(reasons);
    if (reasonList.length > 0) {
      for (const r of reasonList) {
        allFailureReasons.add(r);
        if (HARD_CLAIM_FAILURE_REASONS.has(r)) {
          for (const idx of claim.citationIndices) {
            hardErrorCitedIndices.add(idx);
          }
        }
      }
      unsupportedClaims.push({
        claim,
        status: 'unsupported',
        verifiedCitationIndices: [],
        reasons: reasonList,
        reasonLabels: reasonList.map((r) => CLAIM_FAILURE_REASON_LABELS[r]),
        ...(swappedWithIndices ? { swappedWithIndices } : {}),
        ...(details.length > 0 ? { details } : {}),
      });
    } else {
      for (const idx of validCitationIndicesForClaim) {
        validSupportedCitedIndices.add(idx);
      }
      supportedClaims.push({
        claim,
        status: 'supported',
        verifiedCitationIndices: validCitationIndicesForClaim,
        reasons: [],
        reasonLabels: [],
      });
    }
  }

  // 计算缺失子问题（未在任何 supported 结论中覆盖）
  const missingSubQuestions: string[] = [];
  const supportedJoinedText = supportedClaims.map((item) => item.claim.text).join('\n');
  const supportedBigrams = extractContentBigrams(supportedJoinedText);
  for (const subQ of input.requiredSubQuestions ?? []) {
    const trimmed = subQ.trim();
    if (!trimmed) continue;
    const subBigrams = extractContentBigrams(trimmed);
    const covered =
      supportedJoinedText.includes(trimmed) ||
      (subBigrams.size > 0 && computeOverlapRatio(subBigrams, supportedBigrams) >= 0.5);
    if (!covered) {
      missingSubQuestions.push(trimmed);
    }
  }

  // 计算去重唯一角标核验结果：存在任何硬错误的角标绝不标为已核验
  const uniqueCitedList = Array.from(allUniqueCitedIndices).sort((a, b) => a - b);
  const verifiedCitationIndices = uniqueCitedList.filter(
    (idx) => validSupportedCitedIndices.has(idx) && !hardErrorCitedIndices.has(idx)
  );
  const unverifiedCitationIndices = uniqueCitedList.filter(
    (idx) => !verifiedCitationIndices.includes(idx)
  );

  // 无角标回答支持率严格返回 null，绝不用无角标回答抬高支持率
  const supportedCitationRate =
    uniqueCitedList.length === 0
      ? null
      : Math.round((verifiedCitationIndices.length / uniqueCitedList.length) * 10000) / 10000;

  const failureReasons = Array.from(allFailureReasons);
  const hasHardError = failureReasons.some((r) => HARD_CLAIM_FAILURE_REASONS.has(r));

  let status: ClaimGroundingStatus;
  if (uniqueCitedList.length === 0 && unsupportedClaims.length === 0 && missingSubQuestions.length === 0) {
    status = 'no_citations';
  } else if (
    supportedClaims.length > 0 &&
    unsupportedClaims.length === 0 &&
    missingSubQuestions.length === 0 &&
    !hasHardError &&
    verifiedCitationIndices.length > 0
  ) {
    status = 'verified';
  } else if (supportedClaims.length > 0) {
    status = 'partial';
  } else {
    status = 'unverified';
  }

  return {
    status,
    totalClaims: supportedClaims.length + unsupportedClaims.length,
    supportedClaimCount: supportedClaims.length,
    unsupportedClaimCount: unsupportedClaims.length,
    supportedClaims,
    unsupportedClaims,
    verifiedCitationIndices,
    unverifiedCitationIndices,
    uniqueCitedCount: uniqueCitedList.length,
    supportedCitationRate,
    hasHardError,
    failureReasons,
    missingSubQuestions,
    summaryText: formatSummaryText({
      status,
      supportedClaimCount: supportedClaims.length,
      unsupportedClaimCount: unsupportedClaims.length,
      supportedCitationRate,
      missingSubQuestions,
    }),
  };
}
