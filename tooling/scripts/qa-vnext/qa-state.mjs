import {
  lstat,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { SCHEMA_VERSION, sha256 } from './git-snapshot.mjs';

export const CODE_CATEGORIES = new Set([
  'Spec缺失',
  '行为缺陷/竞态',
  '安全/权限',
  '明显冗余/死代码',
  '规范/ADR红线',
]);

export const VERIFY_CATEGORIES = new Set([
  '假绿/不可证伪',
  '证据失真/跳过',
  '缺失覆盖',
]);

export const REREVIEW_STATUSES = new Set(['已修', '未修', '修错', '改档成立', '改档不成立']);
export const COVERAGE_VERDICTS = new Set(['已核实', '未核实']);
export const CHANGE_REVIEWS = new Set(['不适用', '变更成立', '变更不成立']);
export const TRIAGE_TIERS = new Set(['本次修', '转专项', '驳回']);
export const TRIAGE_STATUSES = new Set(['待修', '已修', '未修', '修错', '改档成立', '改档不成立', '人工接受']);
export const SEAMS = new Set(['browser', 'api', 'integration', 'unit', 'static']);
export const PRIORITIES = new Set(['P0', 'P1', 'P2']);
export const EXECUTION_STATUSES = new Set(['PASS', 'FAIL', 'BLOCKED']);

function makeIssue(code, level, message) {
  return { code, level, message };
}

function isNonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function isSafeRelative(rel, prefix) {
  if (!isNonEmptyStr(rel)) return false;
  const norm = path.posix.normalize(rel.replaceAll('\\', '/'));
  if (norm.startsWith('..') || path.posix.isAbsolute(norm)) return false;
  return prefix ? norm.startsWith(prefix) : true;
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replaceAll('\r\n', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('|', '\\|')
    .trim();
}

export function axisOfFinding(id) {
  if (/^C\d+$/.test(String(id ?? ''))) return 'code';
  if (/^V\d+$/.test(String(id ?? ''))) return 'verify';
  return null;
}

/**
 * 唯一保留的轻量 Markdown 读操作：从 spec.md 提取 ## 交付命令 首个围栏代码块内的命令，
 * 以及代码块外正文行「构建豁免：<理由>」。
 */
export function parseSpecDeliveryCommands(specMarkdown) {
  const lines = String(specMarkdown ?? '').split(/\r?\n/);
  const heading = lines.findIndex((line) => /^## 交付命令\s*$/.test(line));
  if (heading < 0) return { commands: [], buildExemption: null };
  const sectionEnd = lines.findIndex((line, idx) => idx > heading && /^##\s/.test(line));
  const body = lines.slice(heading + 1, sectionEnd < 0 ? lines.length : sectionEnd);

  const fenceStart = body.findIndex((line) => /^\s*(?:```|~~~)/.test(line));
  let fenceEnd = -1;
  const commands = [];
  if (fenceStart >= 0) {
    const fence = body[fenceStart].trim().slice(0, 3);
    for (let i = fenceStart + 1; i < body.length; i += 1) {
      const trimmed = body[i].trim();
      if (trimmed.startsWith(fence)) {
        fenceEnd = i;
        break;
      }
      if (trimmed && !trimmed.startsWith('#')) commands.push(trimmed);
    }
  }

  let buildExemption = null;
  for (let i = 0; i < body.length; i += 1) {
    if (fenceStart >= 0 && i >= fenceStart && (fenceEnd < 0 || i <= fenceEnd)) continue;
    const match = body[i].match(/^\s*构建豁免[：:]\s*(.+?)\s*$/);
    if (match?.[1]) {
      buildExemption = match[1].trim();
      break;
    }
  }

  return { commands, buildExemption };
}

const BUILD_COMMAND_RE = /\b(?:build|tsc|compile|next\s+build|vite\s+build|webpack|rspack|turbo\s+[^\n]*build)\b/i;

/** 校验 Schema 5 qa-plan.json 完整性与不变量 */
export function validateQaPlan(plan, { specCommands = null, buildExemption = null, requireBuild = false } = {}) {
  const issues = [];
  if (!plan || typeof plan !== 'object') {
    return { ok: false, issues: [makeIssue('INVALID_QA_PLAN', 'FAIL', 'qa-plan.json 必须为对象')] };
  }
  if (plan.schemaVersion !== SCHEMA_VERSION) {
    issues.push(makeIssue('UNSUPPORTED_SCHEMA', 'FAIL', `schemaVersion 必须为 ${SCHEMA_VERSION}`));
  }
  if (!['inline', 'independent'].includes(plan.mode)) {
    issues.push(makeIssue('INVALID_PLAN_MODE', 'FAIL', `无效 mode：${plan.mode}`));
  }
  if (!['feature', 'fix'].includes(plan.kind)) {
    issues.push(makeIssue('INVALID_PLAN_KIND', 'FAIL', `无效 kind：${plan.kind}`));
  }
  if (!Array.isArray(plan.cases)) {
    issues.push(makeIssue('INVALID_CASES', 'FAIL', 'cases 必须为数组'));
    return { ok: false, issues };
  }

  const expectedExecIds = new Map(); // id -> { seam, priority }
  const seenCaseIds = new Set();

  for (const tc of plan.cases) {
    if (!tc || !/^TC\d{2,}$/.test(tc.id ?? '')) {
      issues.push(makeIssue('INVALID_CASE_ID', 'FAIL', `非法用例 ID：${tc?.id}`));
      continue;
    }
    if (seenCaseIds.has(tc.id)) {
      issues.push(makeIssue('DUPLICATE_CASE_ID', 'FAIL', `重复用例 ID：${tc.id}`));
    }
    seenCaseIds.add(tc.id);
    if (!PRIORITIES.has(tc.priority)) {
      issues.push(makeIssue('INVALID_PRIORITY', 'FAIL', `${tc.id} 优先级非法：${tc.priority}`));
    }
    if (!SEAMS.has(tc.seam)) {
      issues.push(makeIssue('INVALID_SEAM', 'FAIL', `${tc.id} seam 非法：${tc.seam}`));
    }
    if (plan.kind === 'fix' && !isSafeRelative(tc.reproductionLog, 'evidence/')) {
      issues.push(makeIssue('MISSING_REPRODUCTION', 'FAIL', `${tc.id}（kind=fix）缺少合法 reproductionLog`));
    }
    if (!Array.isArray(tc.assertions) || !tc.assertions.length) {
      issues.push(makeIssue('EMPTY_ASSERTIONS', 'FAIL', `${tc.id} 缺少断言`));
      continue;
    }
    const seenNums = new Set();
    for (const a of tc.assertions) {
      if (!Number.isInteger(a?.num) || a.num < 1 || seenNums.has(a.num)) {
        issues.push(makeIssue('INVALID_ASSERTION_NUM', 'FAIL', `${tc.id} 断言序号非法或重复：${a?.num}`));
        continue;
      }
      seenNums.add(a.num);
      if (!isNonEmptyStr(a.text)) {
        issues.push(makeIssue('EMPTY_ASSERTION_TEXT', 'FAIL', `${tc.id}-${a.num} 断言正文为空`));
      }
      if (a.frozenText !== undefined && a.text !== a.frozenText && !isNonEmptyStr(a.changeReason)) {
        issues.push(makeIssue('UNDECLARED_PLAN_CHANGE', 'FAIL', `${tc.id}-${a.num} 修改了冻结断言但缺少 changeReason`));
      }
      expectedExecIds.set(`${tc.id}-${a.num}`, { seam: tc.seam, priority: tc.priority });
    }
  }

  if (!Array.isArray(plan.executions)) {
    issues.push(makeIssue('INVALID_EXECUTIONS', 'FAIL', 'executions 必须为数组'));
  } else {
    const seenExecs = new Set();
    for (const ex of plan.executions) {
      const meta = expectedExecIds.get(ex?.id);
      if (!meta) {
        issues.push(makeIssue('UNKNOWN_EXECUTION_ID', 'FAIL', `executions 包含未定义断言 ID：${ex?.id}`));
        continue;
      }
      if (seenExecs.has(ex.id)) {
        issues.push(makeIssue('DUPLICATE_EXECUTION_ID', 'FAIL', `executions 重复 ID：${ex.id}`));
        continue;
      }
      seenExecs.add(ex.id);
      if (!EXECUTION_STATUSES.has(ex.status)) {
        issues.push(makeIssue('INVALID_EXECUTION_STATUS', 'FAIL', `${ex.id} 状态非法：${ex.status}`));
      }
      if (!Array.isArray(ex.evidenceLogs)) {
        issues.push(makeIssue('INVALID_EVIDENCE_LOGS', 'FAIL', `${ex.id} evidenceLogs 必须为数组`));
      } else {
        for (const logRel of ex.evidenceLogs) {
          if (!isSafeRelative(logRel, 'evidence/') || !logRel.endsWith('.log')) {
            issues.push(makeIssue('INVALID_EVIDENCE_PATH', 'FAIL', `${ex.id} 证据路径越界或非 .log：${logRel}`));
          }
        }
      }
      for (const shot of ex.screenshots ?? []) {
        if (!isSafeRelative(shot, 'screenshots/')) {
          issues.push(makeIssue('INVALID_SCREENSHOT_PATH', 'FAIL', `${ex.id} 截图路径越界：${shot}`));
        }
      }
      if (ex.status === 'PASS') {
        if ((meta.seam === 'unit' || meta.seam === 'integration') && (!isNonEmptyStr(ex.binding?.file) || !isNonEmptyStr(ex.binding?.title))) {
          issues.push(makeIssue('MISSING_BINDING', 'FAIL', `${ex.id}（${meta.seam} PASS）缺少 binding.{file,title}`));
        }
        if ((meta.seam === 'browser' || meta.seam === 'api') && (!isSafeRelative(ex.script, 'scripts/') || !isNonEmptyStr(ex.observed))) {
          issues.push(makeIssue('MISSING_SCRIPT_OR_OBSERVED', 'FAIL', `${ex.id}（${meta.seam} PASS）缺少 script 或 observed`));
        }
      }
    }
    for (const expectedId of expectedExecIds.keys()) {
      if (!seenExecs.has(expectedId)) {
        issues.push(makeIssue('MISSING_EXECUTION_ROW', 'FAIL', `executions 缺少断言行：${expectedId}`));
      }
    }
  }

  if (!Array.isArray(plan.deliveries)) {
    issues.push(makeIssue('INVALID_DELIVERIES', 'FAIL', 'deliveries 必须为数组'));
  } else {
    const planCmds = plan.deliveries.map((d) => String(d?.command ?? '').trim());
    if (Array.isArray(specCommands) && specCommands.length) {
      for (const cmd of specCommands) {
        if (!planCmds.includes(cmd)) {
          issues.push(makeIssue('DELIVERY_COMMAND_MISMATCH', 'FAIL', `qa-plan.json deliveries 缺少 spec 交付命令：${cmd}`));
        }
      }
    }
    if (requireBuild && !isNonEmptyStr(buildExemption)) {
      const hasBuild = planCmds.some((cmd) => BUILD_COMMAND_RE.test(cmd));
      if (!hasBuild) {
        issues.push(makeIssue('MISSING_BUILD_COMMAND', 'FAIL', 'deliveries 缺少真实构建步骤，且 spec.md 未声明「构建豁免：<理由>」'));
      }
    }
  }

  return { ok: issues.every((i) => i.level === 'WARN'), issues };
}

/** 校验 Schema 5 review/r<n>-{code,verify}.json（seal 同步阻断唯一入口） */
export function validateReviewReport(
  doc,
  expectedAxis,
  { knownIds = [], pendingIds = [], nextIds = null, requiredUnitRowIds = null, hasSampledUnits = false } = {},
) {
  const issues = [];
  if (!doc || typeof doc !== 'object') {
    return { ok: false, issues: [makeIssue('INVALID_REVIEW_JSON', 'FAIL', '审查报告必须为 JSON 对象')] };
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    issues.push(makeIssue('UNSUPPORTED_SCHEMA', 'FAIL', `schemaVersion 必须为 ${SCHEMA_VERSION}`));
  }
  if (!/^r[1-9]\d*$/.test(doc.round ?? '')) {
    issues.push(makeIssue('INVALID_ROUND', 'FAIL', `非法轮次：${doc.round}`));
  }
  if (doc.axis !== expectedAxis) {
    issues.push(makeIssue('AXIS_MISMATCH', 'FAIL', `axis 必须为 ${expectedAxis}，收到：${doc.axis}`));
  }

  const allowedCats = expectedAxis === 'code' ? CODE_CATEGORIES : VERIFY_CATEGORIES;
  const knownSet = new Set(knownIds);
  const pendingSet = new Set(pendingIds);
  const definedIds = new Set();
  const prefix = expectedAxis === 'code' ? 'C' : 'V';
  const expectedStartStr = nextIds?.[prefix];
  let expectedSeqNum = typeof expectedStartStr === 'string' && /^[CV]\d+$/.test(expectedStartStr)
    ? Number(expectedStartStr.slice(1))
    : null;

  if (!Array.isArray(doc.findings)) {
    issues.push(makeIssue('INVALID_FINDINGS', 'FAIL', 'findings 必须为数组'));
  } else {
    for (const f of doc.findings) {
      const id = f?.id;
      if (axisOfFinding(id) !== expectedAxis) {
        issues.push(makeIssue('INVALID_FINDING_ID', 'FAIL', `编号 ${id} 与轴 ${expectedAxis} 不匹配`));
        continue;
      }
      if (knownSet.has(id)) {
        issues.push(makeIssue('FINDING_ID_COLLISION', 'FAIL', `编号 ${id} 与历史已占用编号冲突`));
      }
      if (definedIds.has(id)) {
        issues.push(makeIssue('DUPLICATE_FINDING_ID', 'FAIL', `本轮重复定义编号：${id}`));
      }
      if (expectedSeqNum !== null) {
        const expectedId = `${prefix}${expectedSeqNum}`;
        if (id !== expectedId) {
          issues.push(makeIssue('FINDING_ID_SEQUENCE_INVALID', 'FAIL', `编号 ${id} 未按 nextIds 严格递增（期望 ${expectedId}）`));
        }
        expectedSeqNum += 1;
      }
      definedIds.add(id);
      if (!allowedCats.has(f.category)) {
        issues.push(makeIssue('FINDING_CATEGORY_INVALID', 'FAIL', `${id} 阻断类别非法：${f.category}`));
      }
      const loc = f.location;
      const validLineLoc = loc?.kind === 'line' && isSafeRelative(loc.path) && Number.isInteger(loc.line) && loc.line >= 1;
      const validMissingLoc = loc?.kind === 'missing' && isSafeRelative(loc.path);
      if (!validLineLoc && !validMissingLoc) {
        issues.push(makeIssue('FINDING_LOCATION_INVALID', 'FAIL', `${id} location 锚点非法`));
      }
      if (!isNonEmptyStr(f.title) || !isNonEmptyStr(f.invariant) || !isNonEmptyStr(f.evidence)) {
        issues.push(makeIssue('FINDING_FIELDS_MISSING', 'FAIL', `${id} 缺少 title / invariant / evidence`));
      }
    }
  }

  const reviewedIds = new Set();
  if (!Array.isArray(doc.rereviews)) {
    issues.push(makeIssue('INVALID_REREVIEWS', 'FAIL', 'rereviews 必须为数组'));
  } else {
    for (const r of doc.rereviews) {
      if (!isNonEmptyStr(r?.id) || !REREVIEW_STATUSES.has(r.status)) {
        issues.push(makeIssue('INVALID_REREVIEW_ENTRY', 'FAIL', `复审回应非法：${r?.id} -> ${r?.status}`));
        continue;
      }
      if (definedIds.has(r.id)) {
        issues.push(makeIssue('SELF_CERTIFIED_REREVIEW', 'FAIL', `禁止在同一份报告内定义并自证复审编号：${r.id}`));
        continue;
      }
      if (!pendingSet.has(r.id)) {
        issues.push(makeIssue('UNEXPECTED_REREVIEW_ID', 'FAIL', `复审编号 ${r.id} 不在当前待复核清单内`));
        continue;
      }
      reviewedIds.add(r.id);
    }
  }

  for (const pid of pendingIds) {
    const owner = axisOfFinding(pid);
    if ((owner === null || owner === expectedAxis) && !reviewedIds.has(pid)) {
      issues.push(makeIssue('FINDING_NOT_REREVIEWED', 'BLOCKED', `缺少待复核编号回应：${pid}`));
    }
  }

  if (expectedAxis === 'code' && (doc.findings?.length ?? 0) === 0 && (doc.rereviews?.length ?? 0) === 0) {
    const validScope = Array.isArray(doc.checkedScope) && doc.checkedScope.some(isNonEmptyStr);
    if (!validScope) {
      issues.push(makeIssue('CODE_NO_FINDING_NO_SCOPE', 'FAIL', 'Code 轴无发现时必须填写非空 checkedScope'));
    }
  }

  if (expectedAxis === 'verify') {
    if (!doc.coverage || !Array.isArray(doc.coverage.units)) {
      issues.push(makeIssue('VERIFY_COVERAGE_MISSING', 'FAIL', 'Verify 轴必须提供 coverage.units'));
    } else {
      const seenCovIds = new Set();
      for (const u of doc.coverage.units) {
        if (!Array.isArray(u?.ids) || !u.ids.length || u.ids.some((id) => !/^TC\d{2,}-\d+$/.test(id))) {
          issues.push(makeIssue('SPEC_REVIEW_COVERAGE_INVALID', 'FAIL', `coverage.units 含非法 TC-断言 ID：${u?.ids}`));
          continue;
        }
        for (const id of u.ids) {
          if (seenCovIds.has(id)) {
            issues.push(makeIssue('SPEC_REVIEW_COVERAGE_DUPLICATE', 'FAIL', `对账覆盖重复响应：${id}`));
          }
          seenCovIds.add(id);
        }
        if (!COVERAGE_VERDICTS.has(u.verdict)) {
          issues.push(makeIssue('SPEC_REVIEW_COVERAGE_INVALID', 'FAIL', `${u.ids.join('、')} verdict 非法：${u.verdict}`));
        }
        if (!CHANGE_REVIEWS.has(u.changeReview)) {
          issues.push(makeIssue('SPEC_PLAN_CHANGE_REVIEW_MISSING', 'BLOCKED', `${u.ids.join('、')} changeReview 非法：${u.changeReview}`));
        }
        if (!isSafeRelative(u.citation?.path) || !Number.isInteger(u.citation?.line) || u.citation.line < 1) {
          issues.push(makeIssue('SPEC_REVIEW_SOURCE_INVALID', 'FAIL', `${u.ids.join('、')} citation.{path,line} 非法`));
        }
        if (!isNonEmptyStr(u.summary)) {
          issues.push(makeIssue('SPEC_REVIEW_SOURCE_INVALID', 'FAIL', `${u.ids.join('、')} 缺少谓词摘要 summary`));
        }
        if (u.verdict === '未核实' && (!isNonEmptyStr(u.linkedFindingId) || !definedIds.has(u.linkedFindingId))) {
          issues.push(makeIssue('UNVERIFIED_WITHOUT_FINDING', 'BLOCKED', `${u.ids.join('、')} 标为未核实但未关联本轮 V<n> 阻断发现`));
        }
      }
      if (Array.isArray(requiredUnitRowIds) && requiredUnitRowIds.length > 0) {
        // r1 全量对账：必审单元必须 100% 被 coverage.units 覆盖
        const missing = requiredUnitRowIds.filter((id) => !seenCovIds.has(id));
        if (missing.length) {
          issues.push(makeIssue('SPEC_REVIEW_COVERAGE_MISSING', 'BLOCKED', `缺少必审项对账覆盖：${missing.join('、')}`));
        }
      } else if (doc.coverage.units.length === 0) {
        // R-5：r2+ 增量轮次下必审单元集合未知，但 coverage.units 恒不可为空——
        // 空 coverage 意味着未对任何断言单元做过对账核验，属 Verify 轴职责缺失；
        // 不得因本轮恰好报出了 findings 就放行（否则「零覆盖 + 报问题」可绕过覆盖度要求）。
        issues.push(makeIssue('SPEC_REVIEW_COVERAGE_MISSING', 'BLOCKED', 'Verify 轴 coverage.units 不可为空：必须至少对账覆盖一个断言单元'));
      }
      if (hasSampledUnits) {
        const s = doc.coverage.sampled;
        const okSampled = s && Array.isArray(s.files) && s.files.some(isNonEmptyStr)
          && isNonEmptyStr(s.summary) && !/<请写出/.test(s.summary);
        if (!okSampled) {
          issues.push(makeIssue('SPEC_REVIEW_SAMPLING_MISSING', 'BLOCKED', '存在 sampled 单元时必须填写有效 coverage.sampled'));
        }
      }
    }
  }

  if (Array.isArray(doc.optionalSuggestions) && doc.optionalSuggestions.length > 3) {
    issues.push(makeIssue('OPTIONAL_SUGGESTIONS_LIMIT', 'WARN', `可选建议超过 3 条上限（当前 ${doc.optionalSuggestions.length} 条）`));
  }

  return { ok: issues.every((i) => i.level === 'WARN'), issues };
}

/** 校验 Schema 5 triage.json */
export function validateTriage(doc, { expectedFindingIds = null } = {}) {
  const issues = [];
  if (!doc || typeof doc !== 'object') {
    return { ok: false, issues: [makeIssue('INVALID_TRIAGE', 'FAIL', 'triage.json 必须为对象')] };
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    issues.push(makeIssue('UNSUPPORTED_SCHEMA', 'FAIL', `schemaVersion 必须为 ${SCHEMA_VERSION}`));
  }
  if (!isNonEmptyStr(doc.host)) {
    issues.push(makeIssue('MISSING_HOST', 'FAIL', 'triage.json 缺少 host'));
  }
  if (!['subagent', 'external-session', 'manual'].includes(doc.mode)) {
    issues.push(makeIssue('INVALID_TRIAGE_MODE', 'FAIL', `无效 mode：${doc.mode}`));
  }
  if (!Array.isArray(doc.items)) {
    issues.push(makeIssue('INVALID_TRIAGE_ITEMS', 'FAIL', 'items 必须为数组'));
    return { ok: false, issues };
  }

  const seenIds = new Set();
  for (const item of doc.items) {
    const expectedAxis = axisOfFinding(item?.id);
    if (!expectedAxis || item.axis !== expectedAxis) {
      issues.push(makeIssue('INVALID_TRIAGE_ITEM_ID', 'FAIL', `分流项 ID/轴不匹配：${item?.id} / ${item?.axis}`));
      continue;
    }
    if (seenIds.has(item.id)) {
      issues.push(makeIssue('DUPLICATE_TRIAGE_ID', 'FAIL', `分流表重复编号：${item.id}`));
    }
    seenIds.add(item.id);
    if (!TRIAGE_TIERS.has(item.tier)) {
      issues.push(makeIssue('INVALID_TRIAGE_TIER', 'FAIL', `${item.id} 档位非法：${item.tier}`));
    }
    if (!TRIAGE_STATUSES.has(item.status)) {
      issues.push(makeIssue('INVALID_TRIAGE_STATUS', 'FAIL', `${item.id} 状态非法：${item.status}`));
    }
    if ((item.tier === '转专项' || item.tier === '驳回' || item.status === '人工接受') && !isNonEmptyStr(item.reason)) {
      issues.push(makeIssue('TRIAGE_REASON_MISSING', 'FAIL', `${item.id}（${item.tier}/${item.status}）缺少 reason 依据`));
    }
    for (const ev of item.evidenceLogs ?? []) {
      if (!isSafeRelative(ev, 'evidence/') && !isSafeRelative(ev, 'screenshots/')) {
        issues.push(makeIssue('INVALID_TRIAGE_EVIDENCE_PATH', 'FAIL', `${item.id} 证据路径越界：${ev}`));
      }
    }
    if (item.relocation) {
      const reloc = item.relocation;
      if (!isSafeRelative(reloc.path) || !Number.isInteger(reloc.line) || reloc.line < 1 || !isNonEmptyStr(reloc.reason)) {
        issues.push(makeIssue('INVALID_RELOCATION', 'FAIL', `${item.id} relocation 字段非法`));
      }
    }
  }

  if (Array.isArray(expectedFindingIds)) {
    const missing = expectedFindingIds.filter((id) => !seenIds.has(id));
    if (missing.length) {
      issues.push(makeIssue('INCOMPLETE_TRIAGE', 'BLOCKED', `分流表缺少历史编号：${missing.join('、')}`));
    }
  }

  return { ok: issues.every((i) => i.level === 'WARN'), issues };
}

/** 单向渲染只读 qa-plan.md */
export function renderQaPlanMd(plan) {
  const lines = [
    '<!-- GENERATED VIEW: DO NOT EDIT; SOT = qa-plan.json -->',
    `# QA 验收计划（${plan.feature}）`,
    '',
    `QA Schema: ${plan.schemaVersion}`,
    `QA Mode: ${plan.mode}`,
    `QA Kind: ${plan.kind}`,
    '',
  ];
  if (plan.plannedNewPaths?.length) {
    lines.push('## 计划新建路径', ...plan.plannedNewPaths.map((p) => `- \`${p}\``), '');
  }
  for (const tc of plan.cases ?? []) {
    lines.push(
      `### ${tc.id}: ${tc.title}`,
      `- Priority: ${tc.priority}`,
      `- Covers: ${(tc.covers ?? []).join(', ')}`,
      `- Seam: ${tc.seam}`,
    );
    if (tc.visualTarget) {
      lines.push(`- VisualTarget: ${tc.visualTarget.region}（\`${tc.visualTarget.locator}\`）`);
    }
    if (tc.reproductionLog) {
      lines.push(`- 修复前复现: \`${tc.reproductionLog}\``);
    }
    lines.push('', '#### 验证断言');
    for (const a of tc.assertions ?? []) {
      const changedNote = a.frozenText && a.frozenText !== a.text ? `（已变更：${a.changeReason ?? ''}）` : '';
      lines.push(`${a.num}. ${a.text}${changedNote}`);
    }
    lines.push('');
  }
  lines.push(
    '## 执行记录',
    '| 用例-断言 | 状态 | 证据 | 绑定/脚本 | 备注 |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const ex of plan.executions ?? []) {
    const ev = [...(ex.evidenceLogs ?? []), ...(ex.screenshots ?? [])].map((p) => `\`${p}\``).join('、') || '尚未执行';
    const bind = ex.binding ? `\`${ex.binding.file}\` › ${ex.binding.title}` : ex.script ? `\`${ex.script}\`` : '';
    const note = [ex.observed, ex.noRerunReason ? `不重跑：${ex.noRerunReason}` : '', ...(ex.flags ?? [])].filter(Boolean).join('；');
    lines.push(`| ${escapeMdCell(ex.id)} | ${escapeMdCell(ex.status)} | ${escapeMdCell(ev)} | ${escapeMdCell(bind)} | ${escapeMdCell(note)} |`);
  }
  lines.push('', '## 交付验证', '| 命令 | 证据 |', '| --- | --- |');
  for (const d of plan.deliveries ?? []) {
    lines.push(`| \`${escapeMdCell(d.command)}\` | ${d.log ? `\`${escapeMdCell(d.log)}\`` : '待执行'} |`);
  }
  lines.push('');
  return lines.join('\n');
}

/** 单向渲染只读 review/r<n>-{code,verify}.md */
export function renderReviewMd(doc) {
  const titleAxis = doc.axis === 'code' ? 'Code' : 'Verify';
  const lines = [
    `<!-- GENERATED VIEW: DO NOT EDIT; SOT = review/${doc.round}-${doc.axis}.json -->`,
    `# ${titleAxis} 轴审查报告（${doc.round}）`,
    '',
  ];
  if (!doc.findings?.length && !doc.rereviews?.length) {
    lines.push('无发现。', '');
  }
  if (doc.checkedScope?.length) {
    lines.push(`已核对范围：${doc.checkedScope.map((p) => `\`${p}\``).join('、')}`, '');
  }
  if (doc.rereviews?.length) {
    lines.push('## 复审回应');
    for (const r of doc.rereviews) {
      lines.push(`- [${r.id}] ${r.status}：${r.note ?? ''}`);
    }
    lines.push('');
  }
  for (const f of doc.findings ?? []) {
    const loc = f.location.kind === 'missing'
      ? `\`${f.location.path}（缺失/新建${f.location.reason ? `：${f.location.reason}` : ''}）\``
      : `\`${f.location.path}:${f.location.line}${f.location.endLine ? `-${f.location.endLine}` : ''}\``;
    lines.push(
      `## [${f.id}] ${f.title}`,
      `- 阻断类别：${f.category}`,
      `- 定位：${loc}`,
      ...(f.source ? [`- 来源：${f.source}`] : []),
      `- 不变量：${f.invariant}`,
      `- 证据：${f.evidence}`,
      '',
    );
  }
  if (doc.coverage?.units?.length) {
    lines.push(
      '## 对账覆盖',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
    );
    for (const u of doc.coverage.units) {
      const verdictText = u.linkedFindingId
        ? `${u.verdict}（见 ${u.linkedFindingId}）`
        : u.note ? `${u.verdict}（${u.note}）` : u.verdict;
      const src = `\`${u.citation.path}:${u.citation.line}\` ${u.summary}`;
      lines.push(`| ${escapeMdCell(u.ids.join('、'))} | ${escapeMdCell(verdictText)} | ${escapeMdCell(src)} | ${escapeMdCell(u.changeReview)} |`);
    }
    lines.push('');
  }
  if (doc.coverage?.sampled) {
    lines.push(
      '## 抽检范围',
      `- 抽检文件：${doc.coverage.sampled.files.map((f) => `\`${f}\``).join('、')}`,
      `- 抽检结果：${doc.coverage.sampled.summary}`,
      '',
    );
  }
  lines.push('## 可选建议（不阻断）');
  if (doc.optionalSuggestions?.length) {
    for (const s of doc.optionalSuggestions.slice(0, 3)) lines.push(`- ${s}`);
  } else {
    lines.push('- 无');
  }
  lines.push('');
  return lines.join('\n');
}

/** 单向渲染只读 review-report.md */
export function renderTriageReportMd(triage) {
  const lines = [
    '<!-- GENERATED VIEW: DO NOT EDIT; SOT = triage.json -->',
    `审查方式：宿主=${triage.host}；模式=${triage.mode}`,
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const item of triage.items ?? []) {
    const parts = [];
    if (item.relocation) parts.push(`移位：\`${item.relocation.path}:${item.relocation.line}\`（${item.relocation.reason}）`);
    if (item.evidenceLogs?.length) parts.push(item.evidenceLogs.map((p) => `\`${p}\``).join('、'));
    if (item.staticReason) parts.push(`静态：${item.staticReason}`);
    if (item.mutationCheck) parts.push(`变异验证：${item.mutationCheck}`);
    if (item.reason) parts.push(item.reason);
    lines.push(
      `| ${escapeMdCell(item.id)} | ${escapeMdCell(item.axis)} | ${escapeMdCell(item.foundRound)} | ${escapeMdCell(item.tier)} | ${escapeMdCell(item.status)} | ${escapeMdCell(item.reviewRound ?? '—')} | ${escapeMdCell(parts.join('；') || '—')} |`,
    );
  }
  if (triage.divergences?.length) {
    lines.push('', '## 双轴分歧对照', '| 议题 | Code 轴立场 | Verify 轴立场 | 裁决 |', '| --- | --- | --- | --- |');
    for (const d of triage.divergences) {
      lines.push(`| ${escapeMdCell(d.topic)} | ${escapeMdCell(d.codePosition)} | ${escapeMdCell(d.verifyPosition)} | ${escapeMdCell(d.resolution ?? '待人工裁决')} |`);
    }
  }
  lines.push('', '## 范围说明');
  if (triage.scopeNotes?.length) {
    for (const note of triage.scopeNotes) lines.push(`- ${note}`);
  } else {
    lines.push('- 无范围外改动');
  }
  lines.push('');
  return lines.join('\n');
}

/** 冻结 qa-plan.json 全部断言并单向渲染 qa-plan.md */
export async function freezeQaPlan(featureDir) {
  const planPath = path.join(featureDir, 'qa-plan.json');
  const plan = JSON.parse(await readFile(planPath, 'utf8'));
  const checked = validateQaPlan(plan);
  if (!checked.ok) {
    throw new Error(`QA_PLAN_INVALID：${checked.issues.map((i) => `${i.code}: ${i.message}`).join('；')}`);
  }
  for (const tc of plan.cases) {
    for (const a of tc.assertions) {
      if (a.frozenText === undefined) a.frozenText = a.text;
    }
  }
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  await writeFile(path.join(featureDir, 'qa-plan.md'), renderQaPlanMd(plan));
  return plan;
}

/** 更新 qa-plan.json 单条执行记录并自动重渲染 qa-plan.md */
export async function recordExecution(featureDir, execPatch) {
  const planPath = path.join(featureDir, 'qa-plan.json');
  const plan = JSON.parse(await readFile(planPath, 'utf8'));
  const idx = plan.executions.findIndex((e) => e.id === execPatch.id);
  if (idx >= 0) {
    plan.executions[idx] = { ...plan.executions[idx], ...execPatch };
  } else {
    plan.executions.push(execPatch);
  }
  const checked = validateQaPlan(plan);
  if (!checked.ok) {
    throw new Error(`QA_PLAN_INVALID：${checked.issues.map((i) => `${i.code}: ${i.message}`).join('；')}`);
  }
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  await writeFile(path.join(featureDir, 'qa-plan.md'), renderQaPlanMd(plan));
  return plan;
}

/** 校验并封存 review/r<n>-{code,verify}.json，生成 .source.json 与只读 .md */
export async function sealReviewJson(
  featureDir,
  {
    axis,
    round,
    nonce,
    host,
    reviewerKind = 'subagent',
    fileRel,
    knownIds = [],
    pendingIds = [],
    nextIds = null,
    requiredUnitRowIds = null,
    hasSampledUnits = false,
    codeTreeOid = null,
    qaTreeOid = null,
  },
) {
  if (!isNonEmptyStr(nonce)) throw new Error('MISSING_NONCE：seal 必须提供 --nonce');
  if (!isSafeRelative(fileRel, 'review/') || !fileRel.endsWith('.json')) {
    throw new Error(`INVALID_REVIEW_FILE：--file 必须指向 review/*.json，收到：${fileRel}`);
  }
  const absJson = path.resolve(featureDir, fileRel);
  const receiptRel = fileRel.replace(/\.json$/, '.source.json');
  const absReceipt = path.resolve(featureDir, receiptRel);
  if (await lstat(absReceipt).catch(() => null)) {
    throw new Error(`RECEIPT_EXISTS：已存在封存凭据 ${receiptRel}，禁止覆盖`);
  }

  const rawText = await readFile(absJson, 'utf8');
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch (error) {
    throw new Error(`REVIEWER_EDITABLE：JSON 解析失败（${error.message}）`);
  }
  if (doc.round !== round) {
    throw new Error(`REVIEWER_EDITABLE：JSON 内 round（${doc.round}）与 --round（${round}）不一致`);
  }

  const checked = validateReviewReport(doc, axis, { knownIds, pendingIds, nextIds, requiredUnitRowIds, hasSampledUnits });
  if (!checked.ok) {
    throw new Error(`REVIEWER_EDITABLE：${checked.issues.map((i) => `${i.code}: ${i.message}`).join('；')}`);
  }

  const digest = sha256(rawText);
  const completedAt = new Date().toISOString();
  const receipt = {
    schemaVersion: SCHEMA_VERSION,
    round,
    axis,
    nonce,
    host,
    reviewerKind,
    reportPath: fileRel,
    sha256: digest,
    codeTreeOid,
    qaTreeOid,
    completedAt,
  };
  await writeFile(absReceipt, `${JSON.stringify(receipt, null, 2)}\n`);
  const mdRel = fileRel.replace(/\.json$/, '.md');
  await writeFile(path.resolve(featureDir, mdRel), renderReviewMd(doc));
  return {
    receipt,
    receiptLine: `QA_REVIEW_RECEIPT: ${nonce}|${digest}`,
  };
}

/** 从 review/r<n>-{code,verify}.json 扫描并合并生成 triage.json 与只读 review-report.md */
export async function scaffoldTriage(featureDir, { host = 'unknown', mode = 'subagent' } = {}) {
  const reviewDir = path.join(featureDir, 'review');
  const entries = (await readdir(reviewDir).catch(() => []))
    .filter((f) => /^r\d+-(?:code|verify)\.json$/.test(f))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const triagePath = path.join(featureDir, 'triage.json');
  const existing = await readFile(triagePath, 'utf8').then(JSON.parse, () => null);
  const itemMap = new Map((existing?.items ?? []).map((item) => [item.id, item]));

  for (const name of entries) {
    const doc = JSON.parse(await readFile(path.join(reviewDir, name), 'utf8'));
    for (const f of doc.findings ?? []) {
      if (!itemMap.has(f.id)) {
        itemMap.set(f.id, {
          id: f.id,
          axis: doc.axis,
          foundRound: doc.round,
          tier: '本次修',
          status: '待修',
          reviewRound: null,
          evidenceLogs: [],
        });
      }
    }
    for (const r of doc.rereviews ?? []) {
      const target = itemMap.get(r.id);
      if (target && target.status !== '人工接受') {
        target.status = r.status;
        target.reviewRound = doc.round;
      }
    }
  }

  const triage = {
    schemaVersion: SCHEMA_VERSION,
    host: existing?.host ?? host,
    mode: existing?.mode ?? mode,
    items: [...itemMap.values()],
    divergences: existing?.divergences ?? [],
    scopeNotes: existing?.scopeNotes ?? [],
    repairAttempts: existing?.repairAttempts ?? [],
  };

  await mkdir(featureDir, { recursive: true });
  await writeFile(triagePath, `${JSON.stringify(triage, null, 2)}\n`);
  await writeFile(path.join(featureDir, 'review-report.md'), renderTriageReportMd(triage));
  return triage;
}

/** 1 行 CLI 更新单条分流裁决并自动重渲染 review-report.md */
export async function decideTriage(featureDir, id, patch) {
  const triagePath = path.join(featureDir, 'triage.json');
  const triage = JSON.parse(await readFile(triagePath, 'utf8'));
  const target = triage.items.find((item) => item.id === id);
  if (!target) throw new Error(`TRIAGE_ID_NOT_FOUND：未找到分流编号 ${id}`);

  if (patch.tier !== undefined) target.tier = patch.tier;
  if (patch.status !== undefined) target.status = patch.status;
  if (patch.reason !== undefined) target.reason = patch.reason;
  if (patch.reviewRound !== undefined) target.reviewRound = patch.reviewRound;
  if (patch.evidenceLogs !== undefined) target.evidenceLogs = patch.evidenceLogs;
  if (patch.staticReason !== undefined) target.staticReason = patch.staticReason;
  if (patch.relocation !== undefined) target.relocation = patch.relocation;
  if (patch.mutationCheck !== undefined) target.mutationCheck = patch.mutationCheck;

  const checked = validateTriage(triage);
  if (!checked.ok) {
    throw new Error(`TRIAGE_INVALID：${checked.issues.map((i) => `${i.code}: ${i.message}`).join('；')}`);
  }
  await writeFile(triagePath, `${JSON.stringify(triage, null, 2)}\n`);
  await writeFile(path.join(featureDir, 'review-report.md'), renderTriageReportMd(triage));
  return triage;
}
