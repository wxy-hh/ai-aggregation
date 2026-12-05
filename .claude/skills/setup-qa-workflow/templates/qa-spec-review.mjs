import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const SPEC_REVIEW_CHECKLIST_V2 = 2;
export const SPEC_REVIEW_CHECKLIST_FILE = '_qa/spec-review-checklist.json';
export const SPEC_REVIEW_SKELETON_FILE = '_qa/spec-review-skeleton.md';

export const FINDING_ID_PATTERN = /\[([CV]\d+)\]/g;
export const HAS_FINDING_ID = new RegExp(FINDING_ID_PATTERN.source);
export const NO_FINDING_AFTER_ID = /^(?:\*\*|`)?\s*[:：]?\s*无(?:新增|新)?(?:审查)?(?:发现|编号)/;
export const PLACEHOLDER_ID_EXAMPLE = /(?:仅作|后续)?(?:真实缺陷的)?编号示例/;
const FINDING_DEFINITION_PATTERNS = [
  /^\s{0,3}#{1,6}\s+(?:\*\*)?\[([CV]\d+)\](?:\*\*)?(?=\s|[:：—–-]|$)/,
  /^\s{0,3}#{1,6}\s+(?:\*\*)?([CV]\d+)(?:\*\*)?(?=\s|[:：—–-]|$)/,
];
const NO_FINDING_PREFIX_SOURCE = '(?:本轮|本次审查)';
const NO_FINDING_CORE = new RegExp(`^(?:${NO_FINDING_PREFIX_SOURCE})?无(?:新增|新)?(?:审查|阻断)?(?:发现|编号|问题)$`);
const PLACEHOLDER_NO_FINDING = new RegExp(`${NO_FINDING_PREFIX_SOURCE}无(?:新增|新)?(?:审查|阻断)?(?:发现|编号|问题)[。．]?\\s*$`);

/** 剥离文末不阻断「可选建议」段落，使其中的文字不参与阻断编号登记与响应提取 */
export function stripOptionalSuggestionsSection(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (/^##\s+可选建议/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && /^##\s/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join('\n');
}

/** 统计文末「## 可选建议」段落中的实际建议条数（跳过「无/暂无」占位项） */
export function countOptionalSuggestions(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+可选建议/.test(line));
  if (start < 0) return 0;
  let count = 0;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^##\s/.test(line)) break;
    const match = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.+)$/);
    if (!match) continue;
    const body = match[1].replace(/[*_`]+/g, '').trim();
    if (!body || /^(?:无|暂无)(?:$|[（(：:。．\s])|^[-—]+$/.test(body)) continue;
    count += 1;
  }
  return count;
}

export const CODE_BLOCKING_CATEGORIES = new Set([
  'Spec缺失',
  '行为缺陷/竞态',
  '安全/权限',
  '明显冗余/死代码',
  '规范/ADR红线',
]);
export const VERIFY_BLOCKING_CATEGORIES = new Set([
  '假绿/不可证伪',
  '证据失真/跳过',
  '缺失覆盖',
]);

const COVERAGE_HEADING = /^## 对账覆盖\s*$/;
const CASE_ASSERTION_ID = /^TC\d+-\d+$/;
const SCRIPTED_SEAMS = new Set(['browser', 'api']);
export const PREDICATE_KEYWORDS = /\b(?:check|expect|it|test|describe|strictEqual|deepStrictEqual|notEqual|toBe|toEqual|toMatch|toContain|toBeVisible|toHaveText|toHaveCount)\s*(?:\(|\.)|\bassert\s*(?:\.\s*\w+|\()|\bprocess\.exitCode\s*=(?!\s*0\b)|\bprocess\.exit\s*\((?!\s*0\b)|\bthrow\s+new\b/i;
export const REREVIEW_STATUS_PATTERN = /(?:已修|未修|修错|改档成立|改档不成立|维持)/;

/** 判断源码或测试文本中是否包含除注释与 import 外的有效断言谓词 */
export function hasPredicateInText(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:\/\/|\/\*|\*|\*\/|#)/.test(trimmed)) continue;
    if (/^import\b/.test(trimmed)) continue;
    if (PREDICATE_KEYWORDS.test(trimmed)) return true;
  }
  return false;
}

/** 只提取标题主编号（已排除文末可选建议），不把正文引用或示例登记为发现 */
export function parseFindingDefinitions(markdown) {
  const findings = [];
  const lines = stripOptionalSuggestionsSection(markdown).split(/\r?\n/);
  for (const [lineIndex, line] of lines.entries()) {
    for (const pattern of FINDING_DEFINITION_PATTERNS) {
      const match = line.match(pattern);
      if (!match) continue;
      const tail = line.slice(match[0].length);
      if (NO_FINDING_AFTER_ID.test(tail) || PLACEHOLDER_ID_EXAMPLE.test(tail)) break;
      findings.push({ id: match[1], line: line.trim(), lineIndex, index: match.index, tail });
      break;
    }
  }
  return findings;
}

/** 复审响应兼容历史方括号引用（已排除文末可选建议），但不把这些引用用于新发现登记或撞号 */
export function parseFindingResponses(markdown) {
  const cleaned = stripOptionalSuggestionsSection(markdown);
  const responses = parseFindingDefinitions(cleaned);
  const seen = new Set(responses.map((finding) => `${finding.lineIndex}:${finding.id}`));
  for (const [lineIndex, line] of cleaned.split(/\r?\n/).entries()) {
    for (const match of line.matchAll(FINDING_ID_PATTERN)) {
      if (seen.has(`${lineIndex}:${match[1]}`)) continue;
      const tail = line.slice(match.index + match[0].length);
      if (NO_FINDING_AFTER_ID.test(tail) || PLACEHOLDER_ID_EXAMPLE.test(tail)) continue;
      responses.push({ id: match[1], line: line.trim(), lineIndex, index: match.index, tail });
    }
  }
  return responses;
}

function isWholeNoFindingLine(line) {
  let normalized = String(line ?? '').trim()
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^(?:\*\*|__|`|<|>)\s*/, '')
    .replace(/(?:\*\*|__|`|>)([。．]?)$/, '$1')
    .trim();
  const hasExplicitLabel = /^(?:新发现|新增发现|本轮新发现|新增阻断发现)[:：]\s*/.test(normalized);
  if (hasExplicitLabel) {
    normalized = normalized.replace(/^(?:新发现|新增发现|本轮新发现|新增阻断发现)[:：]\s*/, '');
  } else {
    normalized = normalized.replace(/^(?:Code|Verify|规范轴|需求轴|本次审查|本轮审查|本轮)[:：]\s*/i, '');
  }
  normalized = normalized
    .replace(/^(?:\*\*|__|`|<|>)\s*/, '')
    .replace(/(?:\*\*|__|`|>)([。．]?)$/, '$1')
    .replace(/(?:\s*[（(](?![^）)\n]*(?:除|除外|部分|局部|以下|仅限|[CV]\d+))[^）)\n]*[）)])+\s*[。．]*$/, '')
    .replace(/[。．]+$/, '')
    .replace(/(?:\*\*|__|`|>`?)$/, '')
    .trim();
  if (hasExplicitLabel && normalized === '无') return true;
  return NO_FINDING_CORE.test(normalized);
}

/** 判断审查原文是否表达「无发现」及其常见中文否定变体 */
export function hasNoFinding(text) {
  const cleaned = stripOptionalSuggestionsSection(text);
  if (parseFindingDefinitions(cleaned).length > 0) return false;
  return cleaned.split(/\r?\n/).some((line) => {
    const trimmed = line.trim();
    return isWholeNoFindingLine(trimmed)
      || (PLACEHOLDER_ID_EXAMPLE.test(trimmed) && PLACEHOLDER_NO_FINDING.test(trimmed));
  });
}

/** 校验原文是否含规范编号或「无发现」语义 */
export function rawHasFindingOrNoFinding(markdown) {
  return parseFindingResponses(markdown).length > 0 || hasNoFinding(markdown);
}

/** 根据编号前缀推断所属审查轴 */
export function axisOfFinding(id) {
  if (/^C\d+$/.test(id)) return 'code';
  if (/^V\d+$/.test(id)) return 'verify';
  return null;
}

/** 宽容剥离对账结论后的括号备注（如「已核实（见 V1）」→「已核实」） */
export function normalizeCoverageVerdict(raw) {
  return String(raw ?? '').trim().replace(/[（(][^）)]*[）)]\s*$/, '').trim();
}

/** 剥离路径前缀并统一为 POSIX 风格：移除前导 ./ 与特性目录前缀 */
export function normalizeCitationPath(rawPath, featureRelDir = '') {
  let normalized = path.posix.normalize(String(rawPath ?? '').trim().replaceAll('\\', '/'));
  normalized = normalized.replace(/^\.\//, '');
  const cleanFeature = path.posix.normalize(String(featureRelDir ?? '').trim().replaceAll('\\', '/')).replace(/^\.\//, '').replace(/\/$/, '');
  if (cleanFeature && cleanFeature !== '.' && normalized.startsWith(`${cleanFeature}/`)) {
    normalized = normalized.slice(cleanFeature.length + 1);
  }
  return normalized;
}

/** 判断一条断言在 v2 协议下是否属于必审（required）行 */
export function isRequiredSpecRow(row) {
  return Boolean(
    row?.changed
    || SCRIPTED_SEAMS.has(row?.seam)
    || row?.status !== 'PASS'
    || String(row?.priority ?? '').toUpperCase() === 'P0',
  );
}

const UNIT_STATUS_VALUES = new Set(['required', 'sampled', 'inherited']);

/** 从 qa-plan.md 中剔除 ## 交付验证 段落，避免阶段 7 回填日志路径自触发过期 */
export function stripDeliverySection(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^## 交付验证\s*$/.test(line));
  if (start < 0) return String(markdown ?? '');
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  const kept = [...lines.slice(0, start), ...(end < 0 ? [] : lines.slice(end))];
  return kept.join('\n');
}

/** 计算剔除 ## 交付验证 后的 qa-plan.md SHA-256 摘要 */
export function computeQaPlanDigest(markdown) {
  return createHash('sha256').update(stripDeliverySection(markdown), 'utf8').digest('hex');
}

/**
 * 读取 spec 的 `## 交付命令`：取该段第一个围栏代码块中的非空行作为命令，跳过 `#` 注释行。
 * 标题与代码块之间允许有说明文字；qa-check 与 qa-preflight 共用这一条解析规则，避免两处判定分叉。
 */
export function parseSpecCommands(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const heading = lines.findIndex((line) => /^## 交付命令\s*$/.test(line));
  if (heading < 0) return null;
  const sectionEnd = lines.findIndex((line, index) => index > heading && /^##\s/.test(line));
  const body = lines.slice(heading + 1, sectionEnd < 0 ? lines.length : sectionEnd);
  const start = body.findIndex((line) => /^\s*(?:```|~~~)/.test(line));
  if (start < 0) return null;
  const fence = body[start].trim().slice(0, 3);
  const commands = [];
  for (const line of body.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith(fence)) break;
    if (trimmed && !trimmed.startsWith('#')) commands.push(trimmed);
  }
  return commands.length ? commands : null;
}

/** 解析 qa-run v1 日志文件头尾字段与命令输出正文 */
export function parseRunLog(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[0] !== '# qa-run v1') return null;
  const fields = {};
  let headerEnd = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === '# ---') {
      headerEnd = index;
      break;
    }
    const match = lines[index].match(/^# ([A-Za-z][A-Za-z0-9]*): (.*)$/);
    if (match) fields[match[1]] = match[2];
  }

  let argv = null;
  try {
    const parsed = JSON.parse(fields.argv ?? '');
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) argv = parsed;
  } catch {
    argv = null;
  }

  let end = lines.length;
  while (end > 0 && lines[end - 1] === '') end -= 1;
  let tailStart = -1;
  for (let index = end - 1; index > headerEnd; index -= 1) {
    if (lines[index] === '# ---') {
      tailStart = index;
      break;
    }
  }
  const tail = {};
  if (tailStart > headerEnd) {
    for (const line of lines.slice(tailStart + 1, end)) {
      const match = line.match(/^# ([A-Za-z][A-Za-z0-9]*): (.*)$/);
      if (match) tail[match[1]] = match[2];
    }
  }
  const finished = tail.finished ?? null;
  const exit = tail.exit === undefined ? null : /^\d+$/.test(tail.exit) ? Number(tail.exit) : tail.exit;
  const complete = headerEnd > 0 && argv !== null && finished !== null && exit !== null;
  const durationMs = Number(tail.durationMs);
  const repairAndWaitMs = Number(tail.repairAndWaitMs);
  return {
    label: fields.label ?? null,
    command: fields.command ?? null,
    argv,
    executor: fields.executor ?? null,
    script: fields.script ?? null,
    cwd: fields.cwd ?? null,
    head: fields.head ?? null,
    node: fields.node ?? null,
    tree: fields.tree ?? null,
    nonce: fields.challengeNonceAtRun ?? fields.nonce ?? null,
    round: fields.challengeRoundAtRun ?? fields.round ?? null,
    axis: fields.axis ?? null,
    snapshotHash: fields.challengeSnapshotHashAtRun ?? fields.snapshotHash ?? null,
    started: fields.started ?? null,
    finished,
    dispatchedAt: null,
    terminalState: tail.terminalState ?? null,
    errorClass: tail.errorClass === 'none' ? null : tail.errorClass ?? null,
    durationMs: Number.isInteger(durationMs) && durationMs >= 0 ? durationMs : null,
    repairAndWaitMs: Number.isInteger(repairAndWaitMs) && repairAndWaitMs >= 0 ? repairAndWaitMs : null,
    exit,
    complete,
    // 命令输出正文（不含头尾），供断言标记核对
    body: lines.slice(headerEnd > 0 ? headerEnd + 1 : lines.length, tailStart > headerEnd ? tailStart : end).join('\n'),
  };
}

/** 从 qa-run 日志正文提取 Node Test Runner 或 Vitest/Jest 测试计数（忽略 ANSI 控制符） */
export function summarizeLogTestCounts(logBody) {
  const escRe = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');
  const body = String(logBody ?? '').replace(escRe, '');
  const nodePass = body.match(/^\s*[ℹ#]\s*pass\s+(\d+)\s*$/m);
  const nodeFail = body.match(/^\s*[ℹ#]\s*fail\s+(\d+)\s*$/m);
  const nodeSkip = body.match(/^\s*[ℹ#]\s*skipped\s+(\d+)\s*$/m);
  if (nodePass || nodeFail) {
    const pass = Number(nodePass?.[1] ?? 0);
    const fail = Number(nodeFail?.[1] ?? 0);
    const skip = Number(nodeSkip?.[1] ?? 0);
    return skip > 0 ? `pass ${pass} / fail ${fail} / skipped ${skip}` : `pass ${pass} / fail ${fail}`;
  }
  const vitestMatch = body.match(/\bTests\s+(\d+)\s+passed(?:\s*\((\d+)\))?/);
  if (vitestMatch) {
    const failMatch = body.match(/\b(\d+)\s+failed\b/);
    const fail = Number(failMatch?.[1] ?? 0);
    return `pass ${vitestMatch[1]} / fail ${fail}`;
  }
  const vitestFailOnly = body.match(/\bTests\s+(\d+)\s+failed(?:\s*\((\d+)\))?/);
  if (vitestFailOnly) {
    return `pass 0 / fail ${vitestFailOnly[1]}`;
  }
  return null;
}

/** 判断日志是否为完整的 qa-check acceptance 门禁日志 */
export function isAcceptanceGateRunLog(log) {
  return Boolean(
    log?.complete
    && Array.isArray(log.argv)
    && log.argv.length >= 3
    && path.basename(log.argv[0]) === 'node'
    && path.basename(log.argv[1] ?? '') === 'qa-check.mjs'
    && log.argv[2] === 'acceptance',
  );
}

/** 校验 gate-acceptance-* 日志是否完整、匹配当前行为树，并判定 PASS 或合法 ASSERTION_BLOCKED */
export function isFreshAcceptanceGateLog(log, expectedTree, { allowAssertionBlocked = true } = {}) {
  if (!isAcceptanceGateRunLog(log)) return false;
  if (typeof expectedTree !== 'string' || !expectedTree || log.tree !== expectedTree) return false;
  const body = String(log.body ?? '');
  const resultMatch = body.match(/^结果:\s*(\S+)\s*$/m);
  if (log.exit === 0) return !resultMatch || resultMatch[1] === 'PASS';
  if (!allowAssertionBlocked || resultMatch?.[1] !== 'BLOCKED') return false;
  const reasonMatch = body.match(/^阻塞原因[：:]\s*(.+)$/m);
  const codes = reasonMatch ? reasonMatch[1].split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean) : [];
  return codes.length > 0 && codes.every((code) => code === 'ASSERTION_BLOCKED');
}

/** 由对账表内部行生成稳定、可移植的 Spec 审查清单（单轨 Coverage v2，附分组 reviewUnits 与新鲜度摘要） */
export function specReviewChecklistDocument(
  table,
  { version = SPEC_REVIEW_CHECKLIST_V2, reviewUnits, evidenceTree, qaPlanDigest, screenshots } = {},
) {
  if (version !== SPEC_REVIEW_CHECKLIST_V2) {
    throw new Error(`不支持的 Spec 审查清单版本：${version}；当前仅支持 v2`);
  }
  const rows = table.map((row) => ({
    id: row.id,
    status: row.status,
    assertion: row.assertion,
    actual: row.actual,
    seam: row.seam,
    sourceCandidates: [...(row.sourceCandidates ?? [])],
    changed: Boolean(row.changed),
    priority: String(row.priority ?? 'P1'),
    required: typeof row.required === 'boolean' ? row.required : isRequiredSpecRow(row),
    ...(row.samplingReason ? { samplingReason: String(row.samplingReason) } : {}),
  }));
  const hasScreenshots = screenshots && typeof screenshots === 'object' && Object.keys(screenshots).length > 0;
  const payload = {
    version,
    ...(typeof evidenceTree === 'string' && evidenceTree ? { evidenceTree } : {}),
    ...(typeof qaPlanDigest === 'string' && qaPlanDigest ? { qaPlanDigest } : {}),
    ...(hasScreenshots ? { screenshots } : {}),
    rows,
    ...(Array.isArray(reviewUnits) ? { reviewUnits } : {}),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** 生成 v2 预填 Markdown 骨架，按 reviewUnits 与 changed 分组必审行并拆分抽检与继承项 */
export function specReviewSkeletonDocument(checklist) {
  const rowMap = new Map(checklist.rows.map((row) => [row.id, row]));
  const units = Array.isArray(checklist.reviewUnits) && checklist.reviewUnits.length ? checklist.reviewUnits : null;
  const requiredUnits = units
    ? units.filter((unit) => unit.verificationStatus === 'required')
    : checklist.rows
        .filter((row) => (checklist.version === SPEC_REVIEW_CHECKLIST_V2 ? row.required : true))
        .map((row) => ({
          rowIds: [row.id],
          sourceCandidates: row.sourceCandidates,
          changed: row.changed,
        }));
  const inheritedUnits = units ? units.filter((unit) => unit.verificationStatus === 'inherited') : [];
  const sampledIds = units
    ? new Set(units.filter((unit) => unit.verificationStatus === 'sampled').flatMap((unit) => unit.rowIds))
    : new Set(checklist.rows.filter((row) => checklist.version === SPEC_REVIEW_CHECKLIST_V2 && !row.required).map((row) => row.id));
  const optionalRows = checklist.rows.filter((row) => sampledIds.has(row.id));
  const lines = [
    '# Verify 审查对账骨架（由 acceptance 预生成）',
    '',
    '请把以下 `## 对账覆盖` 段落与（如有）`## 抽检范围` 复制进 `review/r<n>-verify.md`，直接核实机器预锚源码位置并写一句话反证结论（允许在「已核实/未核实」后附简短括号备注）。',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
  ];
  for (const unit of requiredUnits) {
    const groups = [
      { changed: true, rowIds: unit.rowIds.filter((id) => rowMap.get(id)?.changed) },
      { changed: false, rowIds: unit.rowIds.filter((id) => !rowMap.get(id)?.changed) },
    ].filter((group) => group.rowIds.length > 0);
    for (const group of groups) {
      const unitRows = group.rowIds.map((id) => rowMap.get(id)).filter(Boolean);
      const sourceCandidates = unit.sourceCandidates?.length
        ? unit.sourceCandidates
        : [...new Set(unitRows.flatMap((row) => row.sourceCandidates))];
      const sourceHint = unit.anchor
        ? `\`${unit.anchor}\` 一句话反证`
        : sourceCandidates.length ? `\`${sourceCandidates[0]}:<行号>\` 待核对真实谓词` : '待填写源码位置与谓词摘要';
      const changeHint = group.changed ? '待判（变更成立/变更不成立）' : '不适用';
      lines.push(`| ${group.rowIds.join('、')} | 待判（已核实/未核实） | ${sourceHint} | ${changeHint} |`);
    }
  }
  if (optionalRows.length) {
    const files = [...new Set(optionalRows.flatMap((row) => row.sourceCandidates))];
    lines.push(
      '',
      '## 抽检范围',
      `- 本轮共 ${optionalRows.length} 条常规或未改动存量通过项无需逐行填表：${optionalRows.map((row) => row.id).join('、')}`,
      `- 候选文件：${files.length ? files.map((file) => `\`${file}\``).join('、') : '按执行记录抽检对应测试文件'}`,
      '- 抽检结果：<请写出实际抽检的文件、用例及发现；无异常写无发现>',
    );
  }
  if (inheritedUnits.length) {
    lines.push('', '## 继承未变单元（无需重填，自动沿用上轮已核实结论）');
    for (const unit of inheritedUnits) {
      lines.push(`- ${unit.rowIds.join('、')}（沿用 ${unit.inheritedFrom ?? '上轮已核实基线'}）`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function parseSpecReviewChecklist(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('无效 Spec 审查清单：不是有效 JSON');
  }
  if (value?.version !== SPEC_REVIEW_CHECKLIST_V2 || !Array.isArray(value.rows)) {
    throw new Error('无效 Spec 审查清单：version 必须为 2 且 rows 必须为数组');
  }
  if (value.evidenceTree !== undefined && (typeof value.evidenceTree !== 'string' || !value.evidenceTree.trim())) {
    throw new Error('无效 Spec 审查清单：evidenceTree 必须为非空字符串');
  }
  if (value.qaPlanDigest !== undefined && (typeof value.qaPlanDigest !== 'string' || !value.qaPlanDigest.trim())) {
    throw new Error('无效 Spec 审查清单：qaPlanDigest 必须为非空字符串');
  }
  if (value.screenshots !== undefined && (!value.screenshots || typeof value.screenshots !== 'object' || Array.isArray(value.screenshots))) {
    throw new Error('无效 Spec 审查清单：screenshots 必须为对象');
  }
  for (const row of value.rows) {
    if (!row || !CASE_ASSERTION_ID.test(row.id) || typeof row.actual !== 'string'
      || typeof row.assertion !== 'string' || typeof row.seam !== 'string'
      || !Array.isArray(row.sourceCandidates) || row.sourceCandidates.some((item) => typeof item !== 'string')
      || typeof row.changed !== 'boolean') {
      throw new Error(`无效 Spec 审查清单行：${row?.id ?? '未知 ID'}`);
    }
    if (typeof row.required !== 'boolean') {
      throw new Error(`无效 v2 Spec 审查清单行（缺少布尔字段 required）：${row?.id ?? '未知 ID'}`);
    }
  }
  if (value.reviewUnits !== undefined) {
    if (!Array.isArray(value.reviewUnits)) {
      throw new Error('无效 Spec 审查清单：reviewUnits 必须为数组');
    }
    for (const unit of value.reviewUnits) {
      if (!unit || typeof unit.unitId !== 'string' || !Array.isArray(unit.rowIds) || !unit.rowIds.length
        || unit.rowIds.some((id) => !CASE_ASSERTION_ID.test(id))
        || !Array.isArray(unit.sourceCandidates)
        || !UNIT_STATUS_VALUES.has(unit.verificationStatus)) {
        throw new Error(`无效 Spec 审查单元：${unit?.unitId ?? '未知 unitId'}`);
      }
      if (unit.closureHash !== undefined && unit.closureHash !== null
        && (typeof unit.closureHash !== 'string' || !unit.closureHash.trim())) {
        throw new Error(`无效 Spec 审查单元 closureHash：${unit.unitId}`);
      }
      if (unit.closureInvalidationReasons !== undefined
        && (!Array.isArray(unit.closureInvalidationReasons)
          || unit.closureInvalidationReasons.some((item) => typeof item !== 'string'))) {
        throw new Error(`无效 Spec 审查单元 closureInvalidationReasons：${unit.unitId}`);
      }
      if (unit.anchor !== undefined && unit.anchor !== null
        && (typeof unit.anchor !== 'string' || !unit.anchor.trim())) {
        throw new Error(`无效 Spec 审查单元 anchor：${unit.unitId}`);
      }
    }
  }
  return value;
}

/** Markdown 表格行拆列：只转义管道符 \|，其他反斜杠原样保留，兼容可选首尾管道符 */
export function splitMarkdownRow(line) {
  let input = line.trim();
  if (input.startsWith('|')) input = input.slice(1);
  const cells = [];
  let value = '';
  let escaped = false;
  for (const character of input) {
    if (escaped) {
      value += character === '|' ? '|' : `\\${character}`;
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === '|') {
      cells.push(value.trim());
      value = '';
    } else {
      value += character;
    }
  }
  if (escaped) value += '\\';
  value = value.trim();
  // 行尾为未转义管道符时末尾空段是表格边界而非多余列；若行尾为 \| 则仍计入末列内容
  const endsWithUnescapedPipe = /(?:^|[^\\])(?:\\\\)*\|$/.test(input);
  if (value || !endsWithUnescapedPipe) cells.push(value);
  return cells;
}

/** 对账覆盖行拆分：要求必须以管道符开头 */
function splitCoverageRow(line) {
  if (!line.trim().startsWith('|')) return null;
  return splitMarkdownRow(line);
}

function coverageSection(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => COVERAGE_HEADING.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end);
}

/** 提取 ## 抽检范围 段落内的非空行，防止空标题绕过检查 */
function samplingSection(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^## 抽检范围\s*$/.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end).filter((line) => line.trim().length > 0);
}

/** 解析 Verify 轴原文的结构化四列对账覆盖响应 */
export function parseSpecReviewCoverage(markdown, { version = SPEC_REVIEW_CHECKLIST_V2 } = {}) {
  if (version !== SPEC_REVIEW_CHECKLIST_V2) {
    throw new Error(`不支持的对账覆盖版本：${version}；仅支持 v2 四列表`);
  }
  const rows = [];
  for (const line of coverageSection(markdown)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = splitCoverageRow(line);
    if (!cells?.length || cells[0] === '审查项' || cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    if (cells.length !== 4) {
      throw new Error('v2 对账覆盖表必须恰好为四列');
    }
    const ids = cells[0].split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean);
    if (!ids.length || ids.some((id) => !CASE_ASSERTION_ID.test(id))) {
      throw new Error(`对账覆盖表含非法 TC-断言 ID：${cells[0]}`);
    }
    rows.push({ ids, actual: '', verdict: cells[1], source: cells[2], change: cells[3] });
  }
  return { rows };
}

export function coverageCitations(source) {
  return [...String(source ?? '').matchAll(/`([^`\n]+):(\d+)`/g)].map((match) => ({
    path: match[1],
    line: Number(match[2]),
  }));
}

function windowCodeLines(lines, targetLine, { excludeImports = false } = {}) {
  const start = Math.max(0, targetLine - 6);
  const end = Math.min(lines.length, targetLine + 5);
  return lines.slice(start, end).filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (/^(?:\/\/|\/\*|\*|\*\/|#)/.test(trimmed)) return false;
    if (excludeImports && /^import\b/.test(trimmed)) return false;
    return true;
  });
}

function hasEffectiveCodeInWindow(lines, targetLine) {
  return windowCodeLines(lines, targetLine).length > 0;
}

function hasPredicateInWindow(lines, targetLine, seam) {
  if (seam === 'static') return hasEffectiveCodeInWindow(lines, targetLine);
  // 禁止以文件第 1 行敷衍引用并借下文 ±5 行窗口蒙混过关（单行文件或第 1 行本身含谓词的除外）
  if (targetLine === 1 && lines.length > 1) {
    const first = (lines[0] ?? '').trim();
    if (!first || /^(?:\/\/|\/\*|\*|\*\/|#)/.test(first) || /^import\b/.test(first)) return false;
    return PREDICATE_KEYWORDS.test(first);
  }
  // 排除 import 声明与纯注释行，避免文件名第一行引包声明绕过 :1 谓词检查
  return PREDICATE_KEYWORDS.test(windowCodeLines(lines, targetLine, { excludeImports: true }).join('\n'));
}

/** 校验源码引用路径是否存在，且目标行前后 ±5 行窗口内命中真实测试或断言谓词；有快照时严格仅校验快照文件 */
export async function citationIsValid(root, featureDir, row, citation, cache, { snapshotRoot = null } = {}) {
  const featureRel = root ? path.relative(root, featureDir).split(path.sep).join('/') : '';
  const normalizedCitation = normalizeCitationPath(citation.path, featureRel);
  const hasCandidates = row.sourceCandidates.length > 0;
  if (hasCandidates) {
    const normalizedCandidates = new Set(row.sourceCandidates.map((item) => normalizeCitationPath(item, featureRel)));
    if (!row.sourceCandidates.includes(citation.path) && !normalizedCandidates.has(normalizedCitation)) {
      return false;
    }
  }
  const candidateRelatives = [...new Set([normalizedCitation, citation.path].filter(Boolean))];
  const snapshotBases = snapshotRoot
    ? (hasCandidates
        ? [path.join(snapshotRoot, SCRIPTED_SEAMS.has(row.seam) ? 'feature' : 'repo')]
        : [path.join(snapshotRoot, 'feature'), path.join(snapshotRoot, 'repo')])
    : null;
  const bases = snapshotBases ?? (hasCandidates
    ? [SCRIPTED_SEAMS.has(row.seam) ? featureDir : root]
    : [featureDir, root]);

  for (const base of bases) {
    if (!base || !Number.isInteger(citation.line) || citation.line < 1) continue;
    for (const candidateRel of candidateRelatives) {
      const absolute = path.resolve(base, candidateRel);
      const relative = path.relative(base, absolute);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      try {
        if (!(await stat(absolute)).isFile()) continue;
        if (!cache.has(absolute)) {
          cache.set(absolute, (await readFile(absolute, 'utf8')).split(/\r?\n/));
        }
        const lines = cache.get(absolute);
        if (citation.line <= lines.length && hasPredicateInWindow(lines, citation.line, row.seam)) {
          return true;
        }
        // 快照文件存在但校验未通过时，严禁回退到工作区活文件
        if (snapshotBases) return false;
      } catch {
        // 尝试下一个允许的来源根目录或路径形式
      }
    }
  }
  return false;
}

function makeIssue(code, level, message, hint = '') {
  return hint ? { code, level, message, hint } : { code, level, message };
}

/** 核对 Spec 审查原文对账覆盖完整性、谓词窗口引用真实性与抽检范围 */
export async function specReviewCoverageIssues(root, featureDir, checklist, markdown, { snapshotRoot = null } = {}) {
  const version = checklist.version;
  const issues = [];
  let coverage;
  try {
    coverage = parseSpecReviewCoverage(markdown, { version });
  } catch (error) {
    return [makeIssue('SPEC_REVIEW_COVERAGE_INVALID', 'FAIL', `对账覆盖表无法解析：${error.message}`)];
  }
  const expected = new Map(checklist.rows.map((row) => [row.id, row]));
  const definedVerifyIds = new Set(
    parseFindingDefinitions(markdown)
      .filter((item) => /^V\d+$/.test(item.id))
      .map((item) => item.id),
  );
  const seen = new Set();
  const cache = new Map();

  for (const response of coverage.rows) {
    const coreVerdict = normalizeCoverageVerdict(response.verdict);
    const coreChange = normalizeCoverageVerdict(response.change);
    if (!['已核实', '未核实'].includes(coreVerdict)) {
      issues.push(makeIssue('SPEC_REVIEW_COVERAGE_INVALID', 'FAIL', `${response.ids.join('、')} 的结论只能是已核实或未核实（允许末尾附括号备注）`));
    }
    if (!['不适用', '变更成立', '变更不成立'].includes(coreChange)) {
      issues.push(makeIssue('SPEC_PLAN_CHANGE_REVIEW_MISSING', 'BLOCKED', `${response.ids.join('、')} 的计划变更复核值无效：${response.change || '空'}`));
    }
    const verdictRefs = [...String(response.verdict ?? '').matchAll(/(?<![A-Za-z0-9_])(V\d+)(?![A-Za-z0-9_])/g)].map((m) => m[1]);
    const sourceRefs = [...String(response.source ?? '').matchAll(/(?:见|参见|对应|详见|\[)\s*(V\d+)\b/g)].map((m) => m[1]);
    const referencedVerifyIds = [...new Set([...verdictRefs, ...sourceRefs])];
    const hasDefinedVerifyFinding = referencedVerifyIds.some((vid) => definedVerifyIds.has(vid));
    const citations = coverageCitations(response.source);
    for (const id of response.ids) {
      const row = expected.get(id);
      if (!row) {
        issues.push(makeIssue('SPEC_REVIEW_COVERAGE_UNKNOWN', 'FAIL', `对账覆盖表包含清单外 ID：${id}`));
        continue;
      }
      if (seen.has(id)) {
        issues.push(makeIssue('SPEC_REVIEW_COVERAGE_DUPLICATE', 'FAIL', `对账覆盖表重复响应 ${id}`));
        continue;
      }
      seen.add(id);
      if (coreVerdict === '未核实' && !hasDefinedVerifyFinding) {
        issues.push(makeIssue('SPEC_REVIEW_INCOMPLETE', 'BLOCKED', `${id} 仍标记为未核实；须核实或按规则形成 V<n> 阻断项`));
      }
      if (row.changed) {
        if (coreChange === '变更不成立') {
          issues.push(makeIssue('SPEC_PLAN_CHANGE_REJECTED', 'FAIL', `${id} 的计划变更被审查者判为不成立；恢复原断言或重新验收`));
        } else if (coreChange !== '变更成立') {
          issues.push(makeIssue('SPEC_PLAN_CHANGE_REVIEW_MISSING', 'BLOCKED', `${id} 的冻结断言已变化，必须判变更成立或变更不成立`));
        }
      } else if (coreChange !== '不适用') {
        issues.push(makeIssue('SPEC_PLAN_CHANGE_REVIEW_MISSING', 'BLOCKED', `${id} 未发生计划变更，复核列必须写不适用`));
      }
      let sourceValid = response.source.replace(/`[^`\n]+:\d+`/g, '').trim().length > 0;
      if (sourceValid) {
        sourceValid = false;
        for (const citation of citations) {
          if (await citationIsValid(root, featureDir, row, citation, cache, { snapshotRoot })) {
            sourceValid = true;
            break;
          }
        }
      }
      if (!sourceValid) {
        issues.push(makeIssue(
          'SPEC_REVIEW_SOURCE_INVALID',
          'FAIL',
          `${id} 没有与接缝匹配、行号存在且命中断言谓词的源码引用`,
          row.sourceCandidates.length
            ? `允许的来源：${row.sourceCandidates.join('、')}（需指向真实测试或断言 ±5 行内，禁止 :1 敷衍）`
            : '引用特性证据或仓库源码的 path:line（命中测试/断言谓词），并填写谓词摘要',
        ));
      }
    }
  }

  const units = Array.isArray(checklist.reviewUnits) && checklist.reviewUnits.length ? checklist.reviewUnits : null;
  const inheritedIds = new Set(units ? units.filter((u) => u.verificationStatus === 'inherited').flatMap((u) => u.rowIds) : []);
  const sampledIds = new Set(units ? units.filter((u) => u.verificationStatus === 'sampled').flatMap((u) => u.rowIds) : []);

  const requiredRows = checklist.rows.filter((row) => (
    units
      ? !inheritedIds.has(row.id) && !sampledIds.has(row.id) && row.required
      : row.required
  ));
  const missing = requiredRows.map((row) => row.id).filter((id) => !seen.has(id));
  if (missing.length) {
    issues.push(makeIssue('SPEC_REVIEW_COVERAGE_MISSING', 'BLOCKED', `Spec 原文缺少必审项对账覆盖：${missing.join('、')}`));
  }

  const optionalRows = checklist.rows.filter((row) => (
    units
      ? sampledIds.has(row.id)
      : !row.required
  ));
  const uncoveredOptionalRows = optionalRows.filter((row) => !seen.has(row.id));
  if (uncoveredOptionalRows.length) {
    const hasSamplingHeading = /^## 抽检范围\s*$/m.test(markdown);
    const optionalFiles = [...new Set(uncoveredOptionalRows.flatMap((row) => row.sourceCandidates.map((item) => path.posix.basename(item))))];
    const samplingLines = samplingSection(markdown);
    const samplingText = samplingLines.join('\n');
    const hasValidSamplingHeading = hasSamplingHeading
      && samplingLines.length > 0
      && !/<请写出/.test(samplingText)
      && (!optionalFiles.length || optionalFiles.some((name) => samplingText.includes(name)));
    const mentionsSampling = /抽检/.test(markdown)
      && !/<请写出/.test(markdown)
      && (!optionalFiles.length || optionalFiles.some((name) => markdown.includes(name)));
    if (!hasValidSamplingHeading && !mentionsSampling) {
      issues.push(makeIssue(
        'SPEC_REVIEW_SAMPLING_MISSING',
        'BLOCKED',
        `v2 清单含 ${uncoveredOptionalRows.length} 条常规通过项，但 Spec 原文缺少有效 ## 抽检范围 或未说明实际抽检结果`,
        '在 Spec 审查原文补充 ## 抽检范围 填写抽检文件范围及结果，不得留空或保留骨架 <请写出...> 占位符',
      ));
    }
  }

  return issues;
}

function cleanFieldValue(raw) {
  return String(raw ?? '').trim().replace(/^[*_`]+|[*_`]+$/g, '').trim();
}

/** 仅按反引号与圆括号之外的顶层分隔符截取首段定位，防止括号内中文分号误截断 */
function splitFirstTopLevelSegment(raw) {
  const input = String(raw ?? '');
  let parenDepth = 0;
  let inBacktick = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (inBacktick) continue;
    if (ch === '(' || ch === '（') {
      parenDepth += 1;
      continue;
    }
    if ((ch === ')' || ch === '）') && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (parenDepth === 0 && (ch === ',' || ch === '，' || ch === ';' || ch === '；')) {
      return input.slice(0, i).trim();
    }
  }
  return input.trim();
}

/** 解析单个定位主锚点：支持 <path>:<line>（可带范围尾缀与含反引号/嵌套括号的后置说明）与 <path>（缺失/新建，兼容冒号说明），禁止裸行号与粘连非法字符 */
export function parsePrimaryLocationAnchor(locationRaw) {
  const head = splitFirstTopLevelSegment(locationRaw);
  if (!head) return null;

  const missingMatch = head.match(/^`?([^`:\s（(]+)`?\s*[（(](?:缺失\/新建|缺失|新建)(?:[：:][^）)]*)?[）)]`?/);
  if (missingMatch) {
    const filePath = path.posix.normalize(missingMatch[1].replaceAll('\\', '/')).replace(/^\.\//, '');
    if (!filePath || filePath.startsWith(':') || (!filePath.includes('/') && !filePath.includes('.'))) return null;
    return { kind: 'missing', path: filePath, line: null, raw: `${filePath}（缺失/新建）` };
  }

  const lineMatch = head.match(/^`?([^`:\s]+):(\d+)(?:-\d+)?`?(?:\s*[（(][^\n]*|\s+[^\n]*)?$/);
  if (lineMatch) {
    const filePath = path.posix.normalize(lineMatch[1].replaceAll('\\', '/')).replace(/^\.\//, '');
    const lineNum = Number(lineMatch[2]);
    if (!filePath || filePath.startsWith(':') || (!filePath.includes('/') && !filePath.includes('.')) || !Number.isInteger(lineNum) || lineNum < 1) {
      return null;
    }
    return { kind: 'line', path: filePath, line: lineNum, raw: `${filePath}:${lineNum}` };
  }
  return null;
}

/** 解析审查原文中的结构化新发现列表（传入历史已登记编号集合 knownIds 时按编号集合排除复审回应；未传时兼容按标题状态词过滤） */
export function parseStructuredFindings(markdown, { knownIds = null } = {}) {
  const cleaned = stripOptionalSuggestionsSection(markdown);
  const lines = cleaned.split(/\r?\n/);
  const knownSet = knownIds !== null && knownIds !== undefined
    ? (knownIds instanceof Set ? knownIds : new Set(knownIds))
    : null;
  const defs = parseFindingDefinitions(cleaned).filter((def) => (
    knownSet ? !knownSet.has(def.id) : !REREVIEW_STATUS_PATTERN.test(def.line)
  ));
  const items = [];
  for (const def of defs) {
    let endIndex = lines.length;
    for (let idx = def.lineIndex + 1; idx < lines.length; idx += 1) {
      if (/^\s{0,3}#{1,6}\s/.test(lines[idx])) {
        endIndex = idx;
        break;
      }
    }
    let category = null;
    let locationRaw = null;
    for (const bodyLine of lines.slice(def.lineIndex + 1, endIndex)) {
      const catMatch = bodyLine.match(/^\s*(?:[-*+]\s+)?(?:\*\*)?阻断类别(?:\*\*)?\s*[:：]\s*(.+)$/);
      if (catMatch && category === null) category = cleanFieldValue(catMatch[1]);
      const locMatch = bodyLine.match(/^\s*(?:[-*+]\s+)?(?:\*\*)?定位(?:\*\*)?\s*[:：]\s*(.+)$/);
      if (locMatch && locationRaw === null) locationRaw = locMatch[1].trim();
    }
    items.push({
      id: def.id,
      lineIndex: def.lineIndex,
      category,
      locationRaw,
      anchor: parsePrimaryLocationAnchor(locationRaw),
    });
  }
  return items;
}

/** OPT-7 精准结构化校验：仅校验阻断类别枚举合法性与定位锚点合法性，绝不做自由文本正则评判 */
export function validateStructuredFindings(markdown, axis, { knownIds = null } = {}) {
  const allowedCategories = axis === 'code'
    ? CODE_BLOCKING_CATEGORIES
    : axis === 'verify'
      ? VERIFY_BLOCKING_CATEGORIES
      : null;
  if (!allowedCategories) return [];
  const issues = [];
  const allowedText = [...allowedCategories].join(' / ');
  for (const item of parseStructuredFindings(markdown, { knownIds })) {
    if (!item.category || !allowedCategories.has(item.category)) {
      issues.push(makeIssue(
        'FINDING_CATEGORY_INVALID',
        'FAIL',
        `${item.id} 缺少合法「阻断类别」（收到：${item.category ?? '空'}），只允许：${allowedText}。`,
        `补充合法「- 阻断类别：<枚举>」；不属实阻断请移至文末「## 可选建议（不阻断）」且不要编号。`,
      ));
    }
    if (!item.anchor) {
      issues.push(makeIssue(
        'FINDING_LOCATION_INVALID',
        'FAIL',
        `${item.id} 缺少合法「定位」主锚点（收到：${item.locationRaw ?? '空'}）。`,
        '补充「- 定位：`<relative/path>:<line>`」或对缺失类写「- 定位：`<relative/path>（缺失/新建）`」，禁止裸行号。',
      ));
    }
  }
  return issues;
}

/** seal 前与 qa-check 共用的审查原文校验唯一入口：任一不通过即阻断生成 .source.json */
export async function validateReviewReportForSeal({
  root,
  featureDir,
  axis,
  markdown,
  pendingIds = [],
  reservedIds = null,
  checklist = null,
  snapshotRoot = null,
}) {
  const issues = [];
  if (!rawHasFindingOrNoFinding(markdown)) {
    issues.push(makeIssue(
      'REVIEW_RAW_UNNUMBERED',
      'FAIL',
      '审查原文没有规范编号（[C<n>] / [V<n>]），也没有写「无发现」。',
      '补充规范编号或写明「无发现」/「无新增审查发现」后再封存。',
    ));
  }

  const knownIds = new Set([...(reservedIds ?? []), ...(pendingIds ?? [])]);
  issues.push(...validateStructuredFindings(markdown, axis, { knownIds }));

  // v4.1 模块 4：把 code-axis.md:28 已有规范「无发现须简要列出实际核对文件/范围」下沉为机检。
  // 仅 code 轴（verify 轴已有强制对账表）；剥离标题与文末可选建议后，正文须含反引号路径或非空核对范围说明。
  if (axis === 'code' && hasNoFinding(markdown)) {
    const body = stripOptionalSuggestionsSection(markdown)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^#{1,6}\s/.test(line))
      .join('\n');
    const hasScope = /`[^`]+`/.test(body)
      || /(?:核对范围|实际核对|已核对|核对文件|核查范围)[:：]?\s*\S/.test(body);
    if (!hasScope) {
      issues.push(makeIssue(
        'CODE_NO_FINDING_NO_SCOPE',
        'FAIL',
        'Code 轴审查原文写「无发现」但未列出实际核对文件/范围。',
        '按 code-axis.md:28 补一句实际核对范围（如「已核对 `path/to/file` 与交付命令解析路径」）后再封存，禁止只交「无发现」3 个字。',
      ));
    }
  }

  const axisPendingIds = pendingIds.filter((id) => {
    const owner = axisOfFinding(id);
    return owner === null || owner === axis;
  });
  const responseIds = new Set(parseFindingResponses(markdown).map((finding) => finding.id));
  const missingPending = axisPendingIds.filter((id) => !responseIds.has(id));
  if (missingPending.length) {
    issues.push(makeIssue(
      'FINDING_NOT_REREVIEWED',
      'BLOCKED',
      `复审原文缺少 --pending-ids 声明的待复核编号：${missingPending.join('、')}。`,
      '按 code-review 复审规则逐条写出 [编号] 已修/未修/修错 或 改档成立/改档不成立 后再封存。',
    ));
  }

  if (axis === 'verify' && checklist) {
    issues.push(...await specReviewCoverageIssues(root, featureDir, checklist, markdown, { snapshotRoot }));
  }

  return { ok: issues.length === 0, issues };
}

/** 从 qa-plan.md 提取 Verify 轴增量语义签名：TC 元数据、断言文本、状态、绑定与截图（忽略纯重跑换名 .log） */
export function extractPlanVerifySignature(planText) {
  const cleaned = stripDeliverySection(planText ?? '');
  const lines = cleaned.split(/\r?\n/);
  const tcLines = [];
  const execSig = [];
  const changeLines = [];
  let inExec = false;
  let inChanges = false;
  for (const line of lines) {
    if (/^## 执行记录\s*$/.test(line)) {
      inExec = true;
      inChanges = false;
      continue;
    }
    if (/^## 计划变更\s*$/.test(line)) {
      inExec = false;
      inChanges = true;
      continue;
    }
    if (/^##\s/.test(line)) {
      inExec = false;
      inChanges = false;
      continue;
    }
    if (inExec) {
      if (!line.includes('|')) continue;
      const cells = splitMarkdownRow(line);
      if (!cells.length || cells[0] === '用例' || cells.every((c) => /^:?-{3,}:?$/.test(c.replaceAll(' ', '')))) continue;
      const images = [...String(cells[3] ?? '').matchAll(/`([^`]+)`/g)]
        .map((m) => m[1].trim())
        .filter((rel) => /\.(?:png|jpe?g|webp|gif)$/i.test(rel))
        .sort();
      const note = String(cells[5] ?? '').trim();
      execSig.push([cells[0], cells[1], cells[2], cells[4] ?? '', images.join(','), note].join('\0'));
    } else if (inChanges) {
      if (line.trim()) changeLines.push(line.trim());
    } else if (line.trim()) {
      tcLines.push(line.trim());
    }
  }
  return createHash('sha256')
    .update([...tcLines, '---EXEC---', ...execSig.sort(), '---CHANGES---', ...changeLines].join('\n'), 'utf8')
    .digest('hex');
}

/** 解析结构化 7 列（编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由）三档分流表 */
export function parseTriageTable(reportText) {
  const lines = String(reportText ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^## 三档分流\s*$/.test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const sectionLines = lines.slice(start + 1, end);
  const body = sectionLines.join('\n');
  const rows = [];
  let structured = false;
  let evidenceColumn = false;

  for (let index = 0; index < sectionLines.length; index += 1) {
    if (!sectionLines[index].includes('|')) continue;
    const headers = splitMarkdownRow(sectionLines[index]);
    const column = (name) => headers.findIndex((cell) => cell.includes(name));
    const tierIndex = column('档位');
    if (tierIndex < 0) continue;
    const idIndex = column('编号');
    const axisIndex = headers.findIndex((cell) => cell.trim() === '轴');
    const foundRoundIndex = column('发现轮');
    const statusIndex = headers.findIndex((cell) => cell.trim() === '状态');
    const finalIndex = statusIndex >= 0
      ? statusIndex
      : headers.findIndex((cell) => cell.includes('处置状态') || cell.includes('最终状态'));
    const reviewRoundIndex = column('复核轮');
    const reasonOrEvidenceIndex = column('证据与理由');

    if (axisIndex >= 0 && foundRoundIndex >= 0 && reviewRoundIndex >= 0 && reasonOrEvidenceIndex >= 0) {
      structured = true;
    }
    if (reasonOrEvidenceIndex >= 0) evidenceColumn = true;

    let rowIndex = index + 1;
    for (; rowIndex < sectionLines.length && sectionLines[rowIndex].includes('|'); rowIndex += 1) {
      const cells = splitMarkdownRow(sectionLines[rowIndex]);
      if (cells.every((cell) => /^:?-{3,}:?$/.test(cell.replaceAll(' ', '')))) continue;
      const cell = (pos) => (pos >= 0 ? cells[pos]?.trim() ?? '' : '');
      const id = cell(idIndex).replace(/^\[|\]$/g, '');
      const rawAxis = cell(axisIndex).toLowerCase();
      rows.push({
        id,
        structured,
        axis: rawAxis || axisOfFinding(id) || '',
        foundRound: cell(foundRoundIndex),
        tier: cell(tierIndex),
        final: cell(finalIndex),
        reviewRound: cell(reviewRoundIndex),
        reason: cell(reasonOrEvidenceIndex),
        evidence: cell(reasonOrEvidenceIndex),
        line: start + 1 + rowIndex + 1,
      });
    }
    index = rowIndex - 1;
  }
  return { body, rows, structured, evidenceColumn };
}

/** 根据生产/验证改动面与待复核编号确定性计算本轮 requiredAxes */
export function computeRequiredAxesFromFacts({
  roundNum,
  pendingCodeIds = [],
  pendingVerifyIds = [],
  hasCodeDelta = false,
  hasVerifyDelta = false,
} = {}) {
  if (!Number.isInteger(roundNum) || roundNum <= 1) return ['code', 'verify'];
  const axes = [];
  if (pendingCodeIds.length > 0 || hasCodeDelta) axes.push('code');
  if (pendingVerifyIds.length > 0 || hasVerifyDelta) axes.push('verify');
  return axes.length ? axes : ['code', 'verify'];
}

// ===== v4.1 · 凭据正则与脱敏单源（模块 1：检测与脱敏共用同一份口径）=====

/**
 * 凭据/敏感值检测正则常量。供 qa-check/script-scan.mjs 做证据日志检测、
 * qa-browser-helper.mjs 做诊断文本脱敏共用；严禁两处各写一份口径。
 * 每项含 label 与 pattern，pattern 必须可复用（不带 g 以避免 lastIndex 副作用）。
 */
export const CREDENTIAL_PATTERNS = [
  // 只取 Set-Cookie: 后首个属性值 token（到空白、; 或 Markdown 反引号前），不吞掉同行后续诊断或闭合反引号
  { label: 'Set-Cookie 响应头', pattern: /Set-Cookie:\s*[^\s;\r\n`]+/i },
  { label: 'refresh_token 明文', pattern: /refresh_token\s*=\s*[A-Za-z0-9._-]{8,}/i },
  { label: 'Bearer 令牌', pattern: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}/i },
  { label: 'access_token 高熵赋值', pattern: /access_token\s*[:=]\s*['"]?[A-Za-z0-9._-]{20,}/i },
  { label: 'password 高熵赋值', pattern: /password\s*[:=]\s*['"]?[A-Za-z0-9._-]{20,}/i },
  // 通用会话/令牌赋值：覆盖 Set-Cookie 第二个及之后属性里的真凭据，不靠吞多属性实现
  { label: '会话或令牌赋值', pattern: /\b(?:session|sid|token|auth|jwt)\s*=\s*['"]?[A-Za-z0-9._-]{12,}/i },
];

/** 脱敏占位符：匹配片段本身是这些字面量时不视为凭据泄露、也不做掩码 */
export const CREDENTIAL_PLACEHOLDERS = ['***', 'REDACTED', 'mock-token'];

/** 判定单个匹配片段是否为占位符（不对整行/整段做 includes，避免混合行漏报） */
function isCredentialPlaceholderMatch(match) {
  const value = match.trim();
  // 取最后一个赋值/冒号之后的值片段，如 `Set-Cookie: REDACTED` → `REDACTED`
  const tail = value.split(/[=:]/).pop()?.trim().replace(/^['"]|['"]$/g, '') ?? '';
  return CREDENTIAL_PLACEHOLDERS.some((placeholder) => tail === placeholder
    || value === `Set-Cookie: ${placeholder}`);
}

/**
 * 对整段文本（含 URL、响应体、堆栈）统一执行凭据掩码，只掩码不阻断。
 * 检测与脱敏共用 CREDENTIAL_PATTERNS，保证口径锁死在同一份实现；
 * 逐匹配片段判定占位符，混合行中的真实凭据仍被掩码，非敏感诊断信息不被吞掉。
 */
export function redactSensitiveText(text) {
  let output = String(text ?? '');
  for (const { pattern } of CREDENTIAL_PATTERNS) {
    output = output.replace(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'), (match) => {
      if (isCredentialPlaceholderMatch(match)) return match;
      return '[REDACTED]';
    });
  }
  return output;
}

/** 检测单个文本是否含需报泄露的凭据片段（供 script-scan 复用，与脱敏同口径） */
export function hasCredentialLeak(text) {
  const source = String(text ?? '');
  return CREDENTIAL_PATTERNS.some(({ pattern }) => {
    const matches = source.match(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g')) ?? [];
    return matches.some((match) => !isCredentialPlaceholderMatch(match));
  });
}

/**
 * 解析 spec 的 `## 交付命令` 段落内、首个围栏代码块之外的正文行
 * `构建豁免：<理由>`。只匹配该段，spec 其他段落的解释性文本不触发豁免。
 * 返回理由字符串；无豁免或段落不存在时返回 null。
 */
export function parseBuildExemption(specText) {
  const lines = String(specText ?? '').split(/\r?\n/);
  const heading = lines.findIndex((line) => /^## 交付命令\s*$/.test(line));
  if (heading < 0) return null;
  const sectionEnd = lines.findIndex((line, index) => index > heading && /^##\s/.test(line));
  const body = lines.slice(heading + 1, sectionEnd < 0 ? lines.length : sectionEnd);
  const fenceStart = body.findIndex((line) => /^\s*(?:```|~~~)/.test(line));
  const fenceEnd = fenceStart < 0 ? -1 : body.findIndex((line, index) => index > fenceStart
    && line.trim().startsWith(body[fenceStart].trim().slice(0, 3)));
  for (const [index, line] of body.entries()) {
    if (fenceStart >= 0 && index >= fenceStart && (fenceEnd < 0 || index <= fenceEnd)) continue;
    const match = line.match(/^\s*构建豁免[：:]\s*(.+?)\s*$/);
    if (match && match[1]) return match[1].trim();
  }
  return null;
}

/**
 * 从 qa-plan.md 提取所有显式引用的 evidence/*.log 路径，返回排序去重数组。
 * 作为 context-bundle.mjs 与 eval-review-variants.mjs 两处的共享单源：
 * 交付验证段内的证据路径同样是真实活跃引用，故不剥离该段，保持与两处原实现一致。
 */
export function extractReferencedEvidenceLogs(planText) {
  const refs = new Set();
  for (const match of String(planText ?? '').matchAll(/`?(evidence\/[A-Za-z0-9._/-]+\.log)`?/g)) {
    refs.add(match[1]);
  }
  return [...refs].sort();
}
