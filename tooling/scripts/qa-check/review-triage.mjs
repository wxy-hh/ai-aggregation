import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { emptyEvidenceReason, formatCommand, parseRunLog, splitShellWords } from '../qa-run.mjs';
import {
  QA_DIR,
  computeQaArtifactsDigest,
  computeRequiredAxesForFeature,
  extractChangedFilesFromDiff,
  inScope,
  parseRelocationEvidence,
  scanCompletedInitialAxes,
  sha256,
  sha256FileOrNull,
  stripRelocationPrefix,
} from '../review-package.mjs';
import {
  REREVIEW_STATUS_PATTERN,
  hasNoFinding,
  parseFindingDefinitions,
  parseFindingResponses,
  parseTriageTable,
  rawHasFindingOrNoFinding,
  splitMarkdownRow,
} from '../qa-spec-review.mjs';
import {
  BASELINE_HINT,
  CHALLENGE_FILE,
  DEFAULT_FIX_PREFIXES,
  DISPOSITION_VALUES,
  REVIEW_DIR,
  STAGE_ARTIFACT_PATTERN,
  TRIAGE_VALUES,
  axisOf,
  completeRunLog,
  evidenceLocation,
  evidenceReferences,
  issue,
  markdownSection,
  startedBeforeBaseline,
  summarize,
} from './plan.mjs';
import { auditReceiptSources, currentReviewCompletedAt, readReviewChallenge, readSourceReceipt } from './provenance.mjs';
import { checkSpecCoverage } from './spec-coverage.mjs';

const RAW_EXCERPT_LIMIT = 80;

/** 解析 ## 三档分流 表格（复用 qa-spec-review.parseTriageTable 结构化 7 列格式） */
function parseTriage(reportText) {
  return parseTriageTable(reportText);
}

function triageIssues(triage) {
  if (triage === null || !triage.body.trim()) {
    return [issue('MISSING_TRIAGE', 'FAIL', 'review-report.md 缺少有效的 ## 三档分流；请给出本次修、转专项或驳回结论')];
  }
  if (!triage.rows.length) {
    return hasNoFinding(triage.body)
      ? []
      : [issue('MISSING_TRIAGE', 'FAIL', '## 三档分流 没有数据行时必须明确写出“无发现”')];
  }
  return triage.rows.flatMap((row) => TRIAGE_VALUES.has(row.tier)
    ? []
    : [issue('INVALID_TRIAGE', 'FAIL', `三档分流的档位“${row.tier || '空'}”无效，只能是本次修、转专项或驳回`)]);
}

/** 列出 review/ 下的审查原文，按轮次分组：{ round: { code, verify } } */
export async function readReviewRounds(featureDir) {
  let entries;
  try {
    entries = await readdir(path.join(featureDir, REVIEW_DIR));
  } catch {
    return new Map();
  }
  const rounds = new Map();
  for (const entry of entries) {
    const match = entry.match(/^r(\d+)-(code|verify)\.md$/);
    if (!match) continue;
    const round = Number(match[1]);
    if (!rounds.has(round)) rounds.set(round, {});
    rounds.get(round)[match[2]] = `${REVIEW_DIR}/${entry}`;
  }
  return rounds;
}

async function reviewPackageTree(featureDir) {
  try {
    const manifest = JSON.parse(await readFile(path.join(featureDir, QA_DIR, 'review-package.json'), 'utf8'));
    return typeof manifest?.treeDigest === 'string' ? manifest.treeDigest : null;
  } catch {
    return null;
  }
}

async function reusableAxis(featureDir, rounds, latest, axis, requiredIds, { allowCrossTree = false } = {}) {
  if (requiredIds.some((id) => axisOf(id) === axis)) return null;
  const tree = await reviewPackageTree(featureDir);
  if (!tree && !allowCrossTree) return null;
  for (let round = latest - 1; round >= 1; round -= 1) {
    const relative = rounds.get(round)?.[axis];
    if (!relative) continue;
    const checked = await readSourceReceipt(featureDir, relative);
    if (!allowCrossTree && checked.receipt?.treeDigest !== tree) continue;
    if (!checked.receipt) continue;
    const content = await readFile(path.join(featureDir, relative), 'utf8').catch(() => null);
    if (content === null) continue;
    if (sha256(content) !== checked.receipt.sha256) continue;
    return { relative, round, receipt: checked.receipt, allowCrossTree };
  }
  return null;
}

async function roundRaws(featureDir, files) {
  return Promise.all([files.code, files.verify].filter(Boolean).map(async (relative) => {
    const text = await readFile(path.join(featureDir, relative), 'utf8');
    return { relative, text };
  }));
}

async function rawIndex(featureDir, rounds) {
  const last = new Map();
  const firstRoundById = new Map();
  const collisions = [];
  for (const round of [...rounds.keys()].sort((a, b) => a - b)) {
    const raws = await roundRaws(featureDir, rounds.get(round));
    for (const { relative, text } of raws) {
      for (const finding of parseFindingDefinitions(text)) {
        const id = finding.id;
        const location = `${relative}:${finding.lineIndex + 1}`;
        if (!firstRoundById.has(id)) {
          firstRoundById.set(id, { round, location });
        } else if (round > firstRoundById.get(id).round && !REREVIEW_STATUS_PATTERN.test(finding.line)) {
          collisions.push({ id, firstRound: firstRoundById.get(id).round, round, location });
        }
        last.set(id, { location, line: finding.line });
      }
    }
    // 复核轮（r2+）中的非标题回应行（如 `[V1] 已修`）不构成新起号，但需刷新该编号的最后出现位置与原文摘录
    for (const { relative, text } of raws) {
      for (const response of parseFindingResponses(text)) {
        const first = firstRoundById.get(response.id);
        if (!first || round <= first.round) continue;
        last.set(response.id, { location: `${relative}:${response.lineIndex + 1}`, line: response.line });
      }
    }
  }
  return { last, collisions, firstRound: firstRoundById };
}

function rereviewTarget(row, indexFirstRound) {
  const revMatch = String(row.reviewRound ?? '').match(/^r(\d+)$/);
  if (revMatch) {
    const following = !row.final;
    return { round: Number(revMatch[1]), following };
  }
  const foundMatch = String(row.foundRound ?? '').match(/^r(\d+)$/);
  const foundNum = foundMatch ? Number(foundMatch[1]) : indexFirstRound;
  return foundNum ? { round: foundNum, following: true } : null;
}

async function rereviewMissing(featureDir, rounds, index, rows) {
  const missing = [];
  for (const row of rows) {
    if (!index.last.has(row.id)) continue;
    const target = rereviewTarget(row, index.firstRound.get(row.id)?.round);
    if (!target) {
      missing.push(`${row.id}（未指明复审发现轮与复核轮）`);
      continue;
    }
    const next = [...rounds.keys()]
      .filter((round) => target.following ? round > target.round : round >= target.round)
      .sort((a, b) => a - b)[0];
    if (next === undefined || !rounds.has(next)) {
      missing.push(`${row.id}（尚无复审轮）`);
      continue;
    }
    const relative = rounds.get(next)[axisOf(row.id)];
    const text = relative ? await readFile(path.join(featureDir, relative), 'utf8') : '';
    const responseIds = new Set(parseFindingResponses(text).map((finding) => finding.id));
    if (!responseIds.has(row.id)) {
      const label = { code: 'Code', verify: 'Verify' }[axisOf(row.id)] ?? axisOf(row.id);
      missing.push(`${row.id}（r${next} ${label} 原文未出现）`);
    }
  }
  return missing;
}

function lastRawLines(index, rows) {
  return rows.map((row) => {
    const found = index.last.get(row.id);
    const excerpt = found && found.line.length > RAW_EXCERPT_LIMIT
      ? `${found.line.slice(0, RAW_EXCERPT_LIMIT)}…（截断）`
      : found?.line ?? '';
    return { id: row.id, disposition: row.final || '未填', location: found?.location ?? '（原文未出现）', excerpt };
  });
}

async function reviewRawIssues(featureDir, triage, { manifest = null, context = null } = {}) {
  const issues = [];
  const notes = [];
  const rounds = await readReviewRounds(featureDir);
  const latest = rounds.size ? Math.max(...rounds.keys()) : null;
  const latestFiles = latest === null ? null : rounds.get(latest);
  const currentRound = latest ?? 1;
  if (latest !== null && latest > 2) {
    notes.push(`审查轮次已达 r${latest}，超出自动复审 1 轮上限（r1 首审 + r2 增量复审）；应停止自动修复并交人工裁决（WAITING_HUMAN）。`);
  }
  const index = await rawIndex(featureDir, rounds);
  const rows = triage?.rows ?? [];
  const requiredIds = rows.filter((row) => {
    if (row.tier !== '本次修' && !DEFAULT_FIX_PREFIXES.some((prefix) => row.id.startsWith(prefix))) return false;
    const target = rereviewTarget(row, index.firstRound.get(row.id)?.round);
    if (!target) return false;
    const next = [...rounds.keys()]
      .filter((round) => (target.following ? round > target.round : round >= target.round))
      .sort((left, right) => left - right)[0];
    return next === currentRound;
  }).map((row) => row.id);

  const pairNames = ['code', 'verify'];
  let expectedRequiredAxes = null;
  const initialMissingAxes = new Set();
  if (latest !== null && latest > 1) {
    const completedBeforeLatest = await scanCompletedInitialAxes(featureDir, { upToRound: latest });
    for (const axis of pairNames) {
      if (!completedBeforeLatest.has(axis)) initialMissingAxes.add(axis);
    }
    const prevSnapRoot = path.join(featureDir, QA_DIR, 'round-snapshots', `r${latest - 1}`);
    const hasPrevSnap = (await stat(path.join(prevSnapRoot, 'repo')).catch(() => null))?.isDirectory();
    if (hasPrevSnap && context?.root) {
      const deltaText = await readFile(path.join(featureDir, QA_DIR, 'review-package-delta.diff'), 'utf8').catch(() => '');
      const deltaFiles = extractChangedFilesFromDiff(deltaText, context.root, [path.join(prevSnapRoot, 'repo')]);
      const computed = await computeRequiredAxesForFeature({
        root: context.root,
        feature: featureDir,
        roundNum: latest,
        prevSnapRootDir: prevSnapRoot,
        deltaChangedFiles: deltaFiles,
        triage,
      });
      expectedRequiredAxes = new Set([...computed.requiredAxes, ...initialMissingAxes]);
    } else if (Array.isArray(manifest?.requiredAxes)) {
      expectedRequiredAxes = new Set([...manifest.requiredAxes, ...initialMissingAxes]);
    } else if (initialMissingAxes.size) {
      expectedRequiredAxes = new Set(initialMissingAxes);
    }
  }

  const effectiveFiles = latestFiles ? { ...latestFiles } : null;
  const reused = [];
  if (latest !== null && latest > 1) {
    for (const axis of pairNames) {
      if (effectiveFiles?.[axis]) continue;
      if (expectedRequiredAxes && expectedRequiredAxes.has(axis)) continue;
      const allowCrossTree = Boolean(expectedRequiredAxes && !expectedRequiredAxes.has(axis));
      const candidate = await reusableAxis(featureDir, rounds, latest, axis, requiredIds, { allowCrossTree });
      if (!candidate) continue;
      effectiveFiles[axis] = candidate.relative;
      reused.push({ axis, ...candidate });
    }
  }
  const rawHint = `在最新审查包（collect）之后用 Skill 工具调用 code-review 重新审查，由独立审查者自写原文并运行 review-package seal 生成 .source.json 到 ${REVIEW_DIR}/；不要用 Agent 工具自行派审查子代理，也不要由主 Agent 代写或改写原文。`;
  if (!effectiveFiles?.[pairNames[0]] || !effectiveFiles?.[pairNames[1]]) {
    const missing = latest === null
      ? `${REVIEW_DIR}/ 下没有审查原文`
      : `第 r${latest} 轮缺少 ${pairNames.filter((name) => !effectiveFiles?.[name]).join('、')} 原文，且该轴不满足自动沿用条件`;
    issues.push(issue('REVIEW_RAW_MISSING', 'BLOCKED', `${missing}。`, rawHint));
  }
  if (latest !== null && latest > 1 && initialMissingAxes.size && manifest) {
    const declaredInitial = new Set(Array.isArray(manifest.initialReviewAxes) ? manifest.initialReviewAxes : []);
    const bypassed = [...initialMissingAxes].filter((axis) => effectiveFiles?.[axis] && !declaredInitial.has(axis));
    if (bypassed.length) {
      issues.push(issue(
        'INITIAL_REVIEW_MISSING',
        'BLOCKED',
        `以下轴此前从未完成有效首审封存，但第 r${latest} 轮审查包未按全量首审（initialReviewAxes）派发：${bypassed.join('、')}。`,
        '请重新运行 review-package.mjs collect 生成带全量基线 diff 与首审派发包的审查包后完成独立首审。',
      ));
    }
  }

  if (latestFiles) {
    const unnumbered = [];
    for (const { relative, text } of await roundRaws(featureDir, latestFiles)) {
      if (!rawHasFindingOrNoFinding(text)) unnumbered.push(relative);
    }
    if (unnumbered.length) {
      issues.push(issue(
        'REVIEW_RAW_UNNUMBERED',
        'FAIL',
        `最新一轮审查原文没有规范编号，也没有写「无发现」：${unnumbered.join('、')}。`,
        '编号格式与落盘规则只在 code-review 技能内；collect 后用 Skill 工具调用 code-review 重新审查，不要用 Agent 工具自行派审查子代理。',
      ));
    }
  }

  if (index.collisions.length) {
    issues.push(issue(
      'FINDING_ID_COLLISION',
      'FAIL',
      `跨轮次存在重复起号冲突：${index.collisions.map((c) => `${c.id}@${c.location}（首次于 r${c.firstRound}）`).join('、')}。`,
      '历史已登记编号不得在后续轮次作为新发现复用；复核请写明「[编号] 已修/未修/修错」，新发现须使用 review-challenge.nextIds 分配的新编号。',
    ));
  }
  const unknown = rows.filter((row) => !index.last.has(row.id)).map((row) => row.id);
  if (unknown.length) {
    issues.push(issue(
      'REVIEW_TRIAGE_UNKNOWN',
      'FAIL',
      `分流表中的编号在任何审查原文中都不存在：${unknown.join('、')}。`,
      '删除无原文依据的分流行；确需补充发现须以新轮次由独立审查者重新产出原文并封存，不得自行补写原文或编号。',
    ));
  }
  const unexplained = rows
    .filter((row) => DEFAULT_FIX_PREFIXES.some((prefix) => row.id.startsWith(prefix)) && row.tier !== '本次修' && !row.reason)
    .map((row) => row.id);
  if (unexplained.length) {
    issues.push(issue(
      'DEFAULT_FIX_WITHOUT_REASON',
      'FAIL',
      `阻断发现默认本次修，以下编号改档但理由为空：${unexplained.join('、')}。`,
      '改为本次修，或在理由列写明转专项或驳回的依据（驳回须引 ADR 或契约）。',
    ));
  }
  const invalid = rows
    .filter((row) => !DISPOSITION_VALUES.has(row.final))
    .map((row) => `${row.id}（${row.final}）`);
  if (invalid.length) {
    issues.push(issue(
      'INVALID_DISPOSITION',
      'FAIL',
      `分流表处置状态不在允许值内：${invalid.join('、')}。`,
      `处置状态只能是 ${[...DISPOSITION_VALUES].filter(Boolean).join('、')} 之一或留空；部分修复写未修，残留说明写进理由列。`,
    ));
  }
  const missing = await rereviewMissing(featureDir, rounds, index, rows.filter((row) => row.tier === '本次修'
    || (DEFAULT_FIX_PREFIXES.some((prefix) => row.id.startsWith(prefix)) && row.tier !== '本次修')));
  if (missing.length) {
    issues.push(issue(
      'FINDING_NOT_REREVIEWED',
      'BLOCKED',
      `以下待复审编号没有出现在对应轴其后一轮的审查原文中：${missing.join('、')}。`,
      'collect 后用 Skill 工具调用 code-review 做增量复审，复审输入须列出这些编号，由对应轴独立复核。',
    ));
  }
  const unreviewedFixRows = latest === null
    ? []
    : rows.filter((row) => /^已修/.test(row.final) && index.firstRound.get(row.id)?.round === latest);
  if (unreviewedFixRows.length) {
    issues.push(issue(
      'UNREVIEWED_FIX_CLAIM',
      'BLOCKED',
      `最新轮次（r${latest}）首次提出且未经后续独立复审的发现不得标为「已修」：${unreviewedFixRows.map((row) => row.id).join('、')}。`,
      '在 WAITING_HUMAN 收口或待复审状态保持未修并交人工裁决，或按人工授权开启新轮次由独立审查者复核后再标已修。',
    ));
  }
  const baseUnresolvedRows = rows
    .filter((row) => (row.tier === '本次修' && (!row.final || row.final === '—' || row.final === '待修')) || /^(未修|修错|改档不成立)$/.test(row.final));
  const seenUnresolved = new Set(baseUnresolvedRows.map((row) => row.id));
  const unresolvedRows = [
    ...baseUnresolvedRows,
    ...unreviewedFixRows.filter((row) => !seenUnresolved.has(row.id)),
  ];
  const unresolved = unresolvedRows.map((row) => `${row.id}（${row.final && row.final !== '—' ? row.final : '未填'}）`);
  if (unresolved.length) {
    issues.push(issue(
      'UNRESOLVED_FINDINGS',
      'BLOCKED',
      `以下条目未经复审确认解决：${unresolved.join('、')}。`,
      '自动复审最多 1 轮（r1 首审 + r2 增量）；用尽后停止自动修复，按分流表清单交人工裁决（WAITING_HUMAN）：人工在理由列写明接受现状，或显式传 --allow-manual-round --human-approval "<授权摘要>" 授权追加修复轮；机器结果保持 BLOCKED，提交由人工明确要求后执行。',
    ));
  }
  return {
    issues,
    notes,
    latest: effectiveFiles,
    latestRoundNum: latest,
    currentRound,
    requiredIds,
    reused,
    rawLines: lastRawLines(index, rows),
    rows,
    unresolvedRows,
    index,
  };
}

async function fixEvidenceProblem(featureDir, reference, raisedAt) {
  const location = evidenceLocation(featureDir, reference);
  if (!location || !/^(?:evidence|screenshots)\//.test(location.relative)) return `${reference} 不在特性目录 evidence/ 或 screenshots/ 下`;
  let info;
  try {
    info = await stat(location.absolute);
  } catch {
    return `${location.relative} 不存在`;
  }
  if (!info.isFile() || info.size === 0) return `${location.relative} 为空`;
  if (location.relative.startsWith('evidence/') && path.posix.extname(location.relative).toLowerCase() === '.log') {
    const log = parseRunLog(await readFile(location.absolute, 'utf8'));
    if (!completeRunLog(log)) return `${location.relative} 不是完整 qa-run 日志`;
    if (log.exit !== 0) return `${location.relative} 退出码为 ${log.exit}`;
    const started = Date.parse(log.started ?? '');
    if (raisedAt !== undefined && Number.isFinite(started) && started <= raisedAt) {
      return `${location.relative} 的 started 早于缺陷审查返回`;
    }
  }
  return null;
}

async function fixVerificationIssues(featureDir, rows, evidenceColumn, findingTimes) {
  const fixed = rows.filter((row) => /^已修/.test(row.final));
  if (!fixed.length) return [];
  const hint = '「已修」行在验证证据列写修复后针对该点运行的证据（反引号包裹的 evidence/ 或 screenshots/ 路径；qa-run 日志须 exit 0，事件时间可核验时 started 须晚于缺陷审查返回），不涉及行为的修复写「静态：<理由>」。';
  if (!evidenceColumn) {
    return [issue('FIX_UNVERIFIED', 'FAIL', `## 三档分流 有已修条目但没有「验证证据」列：${fixed.map((row) => row.id).join('、')}。`, hint)];
  }
  const problems = [];
  for (const row of fixed) {
    const text = stripRelocationPrefix(row.evidence.trim());
    const staticReason = text.match(/^静态[：:]\s*(.*)$/);
    if (staticReason) {
      if (!staticReason[1].trim()) problems.push(`${row.id}（静态理由为空）`);
      continue;
    }
    const pathsToCheck = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
    if (!pathsToCheck.length) {
      problems.push(`${row.id}（${text ? '验证证据不是反引号文件路径' : '验证证据为空'}）`);
      continue;
    }
    for (const reference of pathsToCheck) {
      const problem = await fixEvidenceProblem(featureDir, reference, findingTimes.get(row.id));
      if (problem) problems.push(`${row.id}（${problem}）`);
    }
  }
  return problems.length
    ? [issue('FIX_UNVERIFIED', 'FAIL', `已修条目缺少有效的修复后验证证据：${problems.join('、')}。`, hint)]
    : [];
}

function declaredReviewHost(reportText) {
  const method = reportText.split(/\r?\n/).find((line) => /^审查方式[：:]/.test(line)) ?? '';
  const name = method.match(/宿主=([^；;]*)/)?.[1]?.trim();
  if (!name) return null;
  return { name, claude: /^claude code$/i.test(name) };
}

/** 解析 review-report.md 中的 ## 双轴分歧对照 表格，供人工决策包并列呈现 */
function parseAxisConflicts(reportText) {
  const body = markdownSection(reportText, /^## 双轴分歧对照\s*$/);
  if (!body || !body.trim()) return [];
  const lines = body.split(/\r?\n/);
  const items = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes('|')) continue;
    const headers = splitMarkdownRow(lines[index]);
    const topicIndex = headers.findIndex((cell) => /编号|议题/.test(cell));
    const codeIndex = headers.findIndex((cell) => /Code/i.test(cell));
    const verifyIndex = headers.findIndex((cell) => /Verify/i.test(cell));
    if (topicIndex < 0 || codeIndex < 0 || verifyIndex < 0) continue;
    const questionIndex = headers.findIndex((cell) => /裁决|问题/.test(cell));
    for (let rowIndex = index + 1; rowIndex < lines.length && lines[rowIndex].includes('|'); rowIndex += 1) {
      const cells = splitMarkdownRow(lines[rowIndex]);
      if (cells.every((cell) => /^:?-{3,}:?$/.test(cell.replaceAll(' ', '')))) continue;
      const cell = (pos) => (pos >= 0 ? cells[pos]?.trim() ?? '' : '');
      const topic = cell(topicIndex);
      if (!topic) continue;
      items.push({
        topic,
        code: cell(codeIndex),
        verify: cell(verifyIndex),
        question: cell(questionIndex),
      });
    }
    break;
  }
  return items;
}

function reviewReportIssues(reportText, triage) {
  const issues = [];
  const method = reportText.split(/\r?\n/).find((line) => /^审查方式[：:]/.test(line));
  if (!method || !method.replace(/^审查方式[：:]/, '').trim()) {
    issues.push(issue('MISSING_REVIEW_METHOD', 'FAIL', 'review-report.md 缺少“审查方式：”行；请写明独立审查者或审查会话'));
  } else if (method.includes('自查')) {
    issues.push(issue(
      'SELF_REVIEW',
      'BLOCKED',
      '审查方式为自查。',
      '中大型改动需要独立于实现者的 Code 与 Verify 审查（子代理、独立会话或人工）；无法提供时保持 BLOCKED，由人工决定。',
    ));
  }
  issues.push(...triageIssues(triage));
  return issues;
}

async function gateEvidenceIssues(featureDir, context) {
  const issues = [];
  for (const phase of ['plan', 'acceptance']) {
    const entries = await readdir(path.join(featureDir, 'evidence')).catch(() => []);
    const logs = [];
    for (const entry of entries.filter((name) => name.startsWith(`gate-${phase}-`) && name.endsWith('.log'))) {
      const log = parseRunLog(await readFile(path.join(featureDir, 'evidence', entry), 'utf8'));
      if (!log?.complete || !log.argv) continue;
      if (path.basename(log.argv[0]) !== 'node' || path.basename(log.argv[1] ?? '') !== 'qa-check.mjs' || log.argv[2] !== phase) continue;
      logs.push(log);
    }
    const valid = phase === 'plan'
      ? logs.some((log) => log.exit === 0)
      : logs.some((log) => log.tree === context.evidenceTree);
    if (!valid) {
      issues.push(issue(
        'GATE_EVIDENCE_MISSING',
        'BLOCKED',
        phase === 'plan'
          ? '缺少 exit 0 的 gate-plan-* 门禁日志。'
          : '缺少当前行为树上的完整 gate-acceptance-* 门禁日志。',
        `经 qa-run 运行 qa-check ${phase}，标签使用 gate-${phase}-*；不要手写门禁输出。`,
      ));
    }
  }
  return issues;
}

/**
 * v4.1 · TC03 断言 6：交付验证失败（VERIFICATION_FAILED）时，若开工后范围外出现未提交改动，
 * 打印中文脏树诊断提示（含收口指引）。仅供提示，不新增阻断码、不改变既有门禁结论。
 * 纯函数：输入 context（或仅 { outOfScope }），干净树返回空串。
 */
export function verificationDirtyTreeNote(context) {
  const outOfScope = Array.isArray(context?.outOfScope) ? context.outOfScope : [];
  const paths = outOfScope.map((item) => (typeof item === 'string' ? item : item?.path)).filter(Boolean);
  if (!paths.length) return '';
  return [
    '脏树诊断：git status 显示范围外未提交改动（',
    paths.join('、'),
    '）；交付验证失败可能与此有关。',
    '请运行 git status --porcelain 核对；属于本任务的文件用 node tooling/scripts/review-package.mjs add .scratch/<特性> -- <路径> 纳入范围，',
    '不属于本任务的在 review-report 的 ## 范围说明 逐个写明来源。',
  ].join('');
}

async function verificationIssues(featureDir, plan, context, { enforceOrder = false, reviewCompletedAt = null, manifestOutOfScope = null } = {}) {
  const issues = [];
  const notes = [];
  for (const declaration of plan.delivery) {
    const references = evidenceReferences(declaration.evidence);
    if (!references.paths.length) {
      issues.push(issue('MISSING_VERIFICATION', 'BLOCKED', `交付验证 ${declaration.command} 没有证据日志；请在最终代码上通过 node tooling/scripts/qa-run.mjs 真实执行`));
      continue;
    }
    const location = evidenceLocation(featureDir, references.paths[0]);
    if (!location) {
      issues.push(issue('EVIDENCE_OUT_OF_SCOPE', 'FAIL', `交付验证 ${declaration.command} 的证据越出特性目录`));
      continue;
    }
    try {
      const info = await stat(location.absolute);
      if (!info.isFile() || info.size === 0) {
        issues.push(issue('INVALID_RUN_LOG', 'FAIL', `交付验证 ${declaration.command} 的证据不是完整 qa-run 日志：${location.relative}`));
        continue;
      }
    } catch {
      issues.push(issue('MISSING_EVIDENCE', 'FAIL', `交付验证 ${declaration.command} 的证据不存在：${location.relative}`));
      continue;
    }
    const log = parseRunLog(await readFile(location.absolute, 'utf8'));
    if (path.posix.extname(location.relative).toLowerCase() !== '.log' || !completeRunLog(log)) {
      issues.push(issue('INVALID_RUN_LOG', 'FAIL', `交付验证 ${declaration.command} 的证据不是完整 qa-run 日志：${location.relative}`));
      continue;
    }
    if (startedBeforeBaseline(log, context.scope)) {
      issues.push(issue(
        'EVIDENCE_BEFORE_BASELINE',
        'FAIL',
        `交付验证 ${declaration.command} 的日志开始时间 ${log.started} 早于开工基线 ${context.scope.createdAt}。`,
        BASELINE_HINT,
      ));
    }
    const started = Date.parse(log.started ?? '');
    if (enforceOrder && Number.isFinite(reviewCompletedAt) && Number.isFinite(started) && started < reviewCompletedAt) {
      issues.push(issue(
        'VERIFICATION_BEFORE_REVIEW',
        'FAIL',
        `交付验证 ${declaration.command} 的开始时间 ${log.started} 早于当前双轴最晚完成时间 ${new Date(reviewCompletedAt).toISOString()}。`,
        '在当前独立审查与修复复审完成后，用新标签重跑全部交付命令；不要修改日志时间。',
      ));
    }
    let expectedArgv = null;
    try {
      expectedArgv = splitShellWords(declaration.command);
    } catch {
      expectedArgv = null;
    }
    if (JSON.stringify(log.argv) !== JSON.stringify(expectedArgv)) {
      issues.push(issue(
        'VERIFICATION_COMMAND_MISMATCH',
        'FAIL',
        `交付验证声明的命令是 ${declaration.command}，日志实际执行的是 ${formatCommand(log.argv)}。`,
        '请按声明的命令重新运行；需要改命令时先在 ## 计划变更 说明。',
      ));
    }
    if (log.exit !== 0) {
      issues.push(issue('VERIFICATION_FAILED', 'FAIL', `交付验证 ${declaration.command} 的日志退出码为 ${log.exit}；请修复失败后重新运行（交付命令非零退出不设任何既有失败豁免）`));
      // v4.1 · TC03 断言 6：失败时若「开工后」范围外有未提交改动，附一条只读脏树诊断提示。
      // 数据源必须是 collectOutOfScope 写入的 manifest.outOfScope（开工后新增/继续修改/已提交），
      // 不是 scope.dirtyAtInit.outOfScope（那是开工前既有脏文件， spec 决策 2.1 要求诊断指向
      // 开工后疑似成因）。仅当审查包缺失、无 manifest 时才回退旧清单以免完全无提示。
      const outOfScope = manifestOutOfScope !== null
        ? manifestOutOfScope
        : (context.scope?.dirtyAtInit?.outOfScope ?? null);
      const dirtyNote = verificationDirtyTreeNote({
        outOfScope: Array.isArray(outOfScope) ? outOfScope : Object.keys(outOfScope ?? {}),
      });
      if (dirtyNote) notes.push(dirtyNote);
    } else if (emptyEvidenceReason(log.body)) {
      issues.push(issue('EMPTY_VERIFICATION', 'FAIL', `交付验证 ${declaration.command} 虽 exit 0，但${emptyEvidenceReason(log.body)}`));
    }
    if (!context.evidenceTree || log.tree === 'none' || log.tree !== context.evidenceTree) {
      issues.push(issue(
        'STALE_VERIFICATION',
        'BLOCKED',
        `交付验证 ${declaration.command} 的日志生成后代码又有改动，或未绑定 tree。`,
        '请在最终代码上用 qa-run 重新运行该命令并更新证据路径。',
      ));
    }
  }
  return { issues, notes };
}

/** review 阶段完整门禁：校验范围基线、不可变快照、单轨 challenge 来源、分流与交付时序 */
export async function checkReview(featureDir, plan, context, earlier) {
  const issues = [...earlier.issues];
  const notes = [...earlier.notes];
  if (!context.scope) {
    issues.push(issue('MISSING_BASELINE', 'BLOCKED', `缺少 ${QA_DIR}/scope.json；请在改代码前用 review-package init 建立开工基线`));
  }
  const dirtyAtInit = context.scope?.dirtyAtInit;
  const dirtyPaths = [
    ...(dirtyAtInit?.inScope ?? []),
    ...Object.keys(dirtyAtInit?.outOfScope ?? {}).filter((relative) => inScope(relative, context.scope.scopes)),
  ];
  const dirtyNonArtifacts = [...new Set(dirtyPaths)]
    .filter((relative) => !STAGE_ARTIFACT_PATTERN.test(relative))
    .sort();
  if (dirtyNonArtifacts.length) {
    notes.push(`开工前范围内已有改动：${dirtyNonArtifacts.join('、')}；若基线建得晚，请在 review-report 的 ## 范围说明 解释这些改动的来源。`);
  }

  let manifest = null;
  let currentQaDigest = null;
  try {
    manifest = JSON.parse(await readFile(path.join(featureDir, QA_DIR, 'review-package.json'), 'utf8'));
  } catch {
    issues.push(issue('MISSING_REVIEW_PACKAGE', 'BLOCKED', `缺少 ${QA_DIR}/review-package.json；请先用 node tooling/scripts/review-package.mjs collect 收集审查包`));
  }
  let snapshotRoot = null;
  if (manifest) {
    if (Array.isArray(manifest.unreviewed) && manifest.unreviewed.length) {
      issues.push(issue('UNREVIEWED_FILES', 'FAIL', `存在未审查文件：${manifest.unreviewed.map((item) => item.path || item).join(', ')}；请补充审查或说明`));
    }
    if (Array.isArray(manifest.changedFiles) && manifest.changedFiles.length) {
      try {
        const patch = await readFile(path.join(featureDir, QA_DIR, 'review-package.diff'), 'utf8');
        if (!patch.trim()) issues.push(issue('EMPTY_REVIEW_DIFF', 'FAIL', `存在代码变更但 ${QA_DIR}/review-package.diff 为空；请重新 collect`));
      } catch {
        issues.push(issue('MISSING_REVIEW_DIFF', 'FAIL', `存在代码变更但缺少 ${QA_DIR}/review-package.diff；请重新 collect`));
      }
    }
    if (context.tree && manifest.treeDigest !== context.tree) {
      issues.push(issue('STALE_REVIEW_PACKAGE', 'BLOCKED', `${QA_DIR}/review-package.json 的 treeDigest 与当前代码不一致；请在最终代码上重新 collect 并增量复审`));
    }
    if (typeof manifest.qaArtifactsDigest === 'string') {
      currentQaDigest = await computeQaArtifactsDigest(featureDir);
      if (manifest.qaArtifactsDigest !== currentQaDigest) {
        issues.push(issue(
          'STALE_QA_ARTIFACTS',
          'BLOCKED',
          `${QA_DIR}/review-package.json 的 qaArtifactsDigest 与当前 QA 产物（scripts/screenshots/qa-plan）不一致。`,
          '请先重跑 qa-check acceptance 并重新 collect 审查包，确保审查对象包含最新测试产物。',
        ));
      }
    }
    if (manifest.snapshotDir && (await stat(path.join(featureDir, manifest.snapshotDir)).catch(() => null))?.isDirectory()) {
      snapshotRoot = path.join(featureDir, manifest.snapshotDir);
    }
    if (manifest.snapshotManifest) {
      const snapManifest = await readFile(path.join(featureDir, manifest.snapshotManifest), 'utf8').then(JSON.parse, () => null);
      if (!snapManifest) {
        issues.push(issue('SUPERSEDED', 'BLOCKED', `缺少当轮不可变快照清单 ${manifest.snapshotManifest}，当轮审查结果已作废；请重新 collect。`));
      } else {
        const reasons = [];
        if (context.tree && snapManifest.treeDigest && snapManifest.treeDigest !== context.tree) {
          reasons.push('范围内代码树已变化');
        }
        const liveQaDigest = currentQaDigest ?? await computeQaArtifactsDigest(featureDir);
        if (snapManifest.qaArtifactsDigest && snapManifest.qaArtifactsDigest !== liveQaDigest) {
          reasons.push('QA 产物或计划已变化');
        }
        const liveSpecHash = await sha256FileOrNull(path.join(featureDir, 'spec.md'));
        if (snapManifest.specSha256 && liveSpecHash !== snapManifest.specSha256) {
          reasons.push('spec.md 在 collect 后被修改');
        }
        if (context.root && snapManifest.files) {
          for (const [rel, snapHash] of Object.entries(snapManifest.files)) {
            const liveHash = await sha256FileOrNull(path.join(context.root, rel));
            if (liveHash !== snapHash) {
              reasons.push(`${rel} 与快照不一致`);
              break;
            }
          }
        }
        if (reasons.length) {
          issues.push(issue(
            'SUPERSEDED',
            'BLOCKED',
            `当轮审查快照（${snapManifest.round ?? ''}）已失效：${reasons.join('、')}；请基于最新代码重新 collect 并增量复审。`,
          ));
        }
      }
    }
    if (Array.isArray(manifest.preexisting) && manifest.preexisting.length) {
      notes.push(`开工时范围内已有改动，未进入审查包：${manifest.preexisting.join('、')}`);
    }
  }

  let reportText = '';
  try {
    reportText = await readFile(path.join(featureDir, 'review-report.md'), 'utf8');
  } catch {
    issues.push(issue('MISSING_REVIEW_REPORT', 'BLOCKED', `缺少 review-report.md；请先 collect 并调用 code-review，待两轴原文落盘到 ${REVIEW_DIR}/ 后再写审查方式、三档分流与范围说明`));
  }
  const infraPause = await readFile(path.join(featureDir, QA_DIR, 'infra-pause.json'), 'utf8').then(JSON.parse, () => null);
  const infraMethodLine = reportText.match(/^审查方式[：:][^\n]*INFRA_UNAVAILABLE[^\n]*/m)?.[0] ?? null;
  if (infraPause?.code === 'INFRA_UNAVAILABLE' || infraMethodLine) {
    issues.push(issue(
      'INFRA_UNAVAILABLE',
      'BLOCKED',
      infraPause?.reason || `基础设施或子代理不可用（${infraMethodLine}），已暂停并保持待独立审查。`,
      '保留已落盘内容，勿自动换模型或重派，由用户恢复环境后手动继续。',
    ));
  }
  const triage = reportText ? parseTriage(reportText) : null;
  if (reportText) issues.push(...reviewReportIssues(reportText, triage));
  const raw = await reviewRawIssues(featureDir, triage, { manifest, context });
  issues.push(...raw.issues);
  notes.push(...(raw.notes ?? []));

  const specCoverage = await checkSpecCoverage(context, featureDir, plan, manifest, raw, snapshotRoot);
  issues.push(...specCoverage.issues);
  notes.push(...specCoverage.notes);

  let findingTimes = new Map();
  const host = reportText ? declaredReviewHost(reportText) : null;
  const requiredIds = raw.requiredIds;
  const challengeInfo = await readReviewChallenge(featureDir);
  if (challengeInfo.challenge && raw.latest) {
    const provenance = await auditReceiptSources(
      context.root,
      raw.latest,
      featureDir,
      challengeInfo.challenge,
      requiredIds,
      raw.rows,
      host,
      manifest,
      raw.reused,
    );
    issues.push(...provenance.issues);
    notes.push(...provenance.notes);
    findingTimes = provenance.findingTimes;
  } else {
    if (!challengeInfo.challenge && (challengeInfo.problem || raw.latest || manifest)) {
      issues.push(issue(
        'MISSING_REVIEW_CHALLENGE',
        'BLOCKED',
        challengeInfo.problem
          ? `审查 challenge 无效（${challengeInfo.problem}）；请重新 collect 生成 challenge 并由独立审查者重新审查封存。`
          : `缺少 ${QA_DIR}/${CHALLENGE_FILE}；无 challenge 旧双轨已日落，请重新 collect 生成 challenge 并由独立审查者自写原文后 seal 封存。`,
        '运行 node tooling/scripts/review-package.mjs collect .scratch/<特性> 生成 challenge，再通过 code-review 完成独立双轴审查并 seal；不得手写或绕过 challenge。',
      ));
    }
    notes.push('来源核验：未核验（人工）');
  }
  issues.push(...await fixVerificationIssues(featureDir, raw.rows, triage?.evidenceColumn, findingTimes));

  // OPT-8：对分流表与 manifest 记录的锚点移位项强制在 qa-check 输出 [移位核对] 高亮提示
  const relocById = new Map();
  for (const item of manifest?.relocations ?? []) {
    if (item?.id && item?.newAnchor) relocById.set(item.id, item);
  }
  for (const row of raw.rows ?? []) {
    const parsedReloc = parseRelocationEvidence(row.evidence);
    if (parsedReloc && !relocById.has(row.id)) {
      relocById.set(row.id, {
        id: row.id,
        oldAnchor: null,
        newAnchor: `${parsedReloc.path}:${parsedReloc.line}`,
        reason: parsedReloc.reason,
      });
    }
  }
  for (const item of relocById.values()) {
    notes.push(`[移位核对] ${item.id} 声明锚点移位（${item.oldAnchor ? `原位 ${item.oldAnchor} → ` : ''}${item.newAnchor}，原因：${item.reason}）；请复审员与人工终审重点核对原位是否真修。`);
  }

  const hasChecklist = Boolean(manifest?.specReviewChecklist);
  const dualDigestUnchanged = Boolean(
    currentQaDigest !== null
    && context.tree
    && manifest.treeDigest === context.tree
    && manifest.qaArtifactsDigest === currentQaDigest,
  );
  // 双指纹（treeDigest + qaArtifactsDigest）均未变时免除 VERIFICATION_BEFORE_REVIEW；gateEvidence 与人工时序提示在有清单时仍正常执行
  const enforceOrder = hasChecklist && !dualDigestUnchanged;
  const reviewCompletedAt = hasChecklist ? await currentReviewCompletedAt(featureDir, raw.latest) : null;
  if (hasChecklist) {
    if (!Number.isFinite(reviewCompletedAt)) {
      notes.push('交付时序：当前有效双轴缺少可用 completedAt，最终命令与审查的先后交人工核对。');
    }
    issues.push(...await gateEvidenceIssues(featureDir, context));
  }

  const outOfScope = Array.isArray(manifest?.outOfScope) ? manifest.outOfScope : [];
  if (outOfScope.length) {
    const scopeExplanation = reportText ? markdownSection(reportText, /^## 范围说明\s*$/) ?? '' : '';
    const unexplained = outOfScope.map((item) => item.path || item).filter((relative) => !scopeExplanation.includes(relative));
    if (unexplained.length) {
      issues.push(issue(
        'OUT_OF_SCOPE_CHANGES',
        'BLOCKED',
        `开工后范围外出现改动：${unexplained.join('、')}。`,
        `属于本任务的文件运行 node tooling/scripts/review-package.mjs add .scratch/<特性> -- <路径> 后重新 collect；不属于本任务的，在 review-report 的 ## 范围说明 逐个写明来源。不要修改 ${QA_DIR}/scope.json。`,
      ));
    }
  }
  const deliveryVerify = await verificationIssues(featureDir, plan, context, {
    enforceOrder,
    reviewCompletedAt,
    manifestOutOfScope: Array.isArray(manifest?.outOfScope) ? manifest.outOfScope : null,
  });
  issues.push(...deliveryVerify.issues);
  notes.push(...deliveryVerify.notes);
  const res = summarize(issues, notes);

  let pauseState = null;
  let decisionPack = null;
  if (res.status !== 'PASS') {
    const issueCodes = new Set(issues.map((item) => item.code));
    if (issueCodes.has('INFRA_UNAVAILABLE')) {
      pauseState = 'WAITING_INFRA';
    } else if (issueCodes.has('REVIEW_SUPERSEDED')) {
      pauseState = 'SUPERSEDED';
    } else if (
      raw.latestRoundNum !== null && raw.latestRoundNum >= 2
      && (issueCodes.has('UNRESOLVED_FINDINGS')
        || issueCodes.has('FINDING_NOT_REREVIEWED')
        || issueCodes.has('UNREVIEWED_FIX_CLAIM')
        || raw.latestRoundNum > 2)
    ) {
      const resolvedFeatureDir = await realpath(featureDir).catch(() => path.resolve(featureDir));
      const featureRel = context.root
        ? path.relative(context.root, resolvedFeatureDir).split(path.sep).join('/')
        : `.scratch/${path.basename(featureDir)}`;
      const conflicts = reportText ? parseAxisConflicts(reportText) : [];
      pauseState = 'WAITING_HUMAN';
      decisionPack = {
        round: `r${raw.latestRoundNum}`,
        unresolved: raw.unresolvedRows.map((row) => {
          const loc = raw.index?.last.get(row.id)?.location;
          const trace = `${row.foundRound || '?'}${row.reviewRound && row.reviewRound !== '—' ? `→${row.reviewRound}` : ''}`;
          return `${row.id}（${row.tier || '未定档'} / ${row.final || '未填'} / ${trace}${loc ? ` @ ${loc}` : ''}）`;
        }),
        ...(conflicts.length ? { conflicts } : {}),
        nextCommand: `node tooling/scripts/review-package.mjs collect ${featureRel} --allow-manual-round --human-approval "<人工授权摘要>"`,
      };
    } else if (
      issueCodes.has('MISSING_REVIEW_PACKAGE')
      || issueCodes.has('MISSING_REVIEW_CHALLENGE')
      || issueCodes.has('STALE_REVIEW_PACKAGE')
      || issueCodes.has('STALE_QA_ARTIFACTS')
      || issueCodes.has('SUPERSEDED')
      || issueCodes.has('SPEC_REVIEW_CHECKLIST_STALE')
      || issueCodes.has('RECONCILIATION_STALE')
      || issueCodes.has('INITIAL_REVIEW_MISSING')
    ) {
      pauseState = 'PACKAGE_INVALID';
    }
  }

  return {
    ...res,
    rawLines: raw.rawLines,
    ...(pauseState ? { pauseState } : {}),
    ...(decisionPack ? { decisionPack } : {}),
  };
}
