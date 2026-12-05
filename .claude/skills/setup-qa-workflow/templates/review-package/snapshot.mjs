import { randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { formatPreflightReport, runPreflight } from '../qa-preflight.mjs';
import {
  SPEC_REVIEW_CHECKLIST_FILE,
  SPEC_REVIEW_CHECKLIST_V2,
  SPEC_REVIEW_SKELETON_FILE,
  axisOfFinding,
  computeQaPlanDigest,
  computeRequiredAxesFromFacts,
  extractPlanVerifySignature,
  hasPredicateInText,
  isAcceptanceGateRunLog,
  isFreshAcceptanceGateLog,
  parseRunLog,
  parseSpecReviewChecklist,
  parseTriageTable,
} from '../qa-spec-review.mjs';
import {
  ASSERTION_SLICES_FILE,
  BINARY_EXTENSIONS,
  CHALLENGE_FILE,
  CODE_PACKET_FILE,
  CONTRACT_DOCS,
  MAX_AUTO_REVIEW_ROUND,
  MAX_TEXT_SIZE,
  QA_DIR,
  REVIEW_DIR,
  ROUND_SNAPSHOTS_DIR,
  SYMBOL_INDEX_FILE,
  UNKNOWN_HASH,
  VERIFY_MACHINE_FACTS_FILE,
  computeEvidenceTreeDigest,
  computeQaArtifactsDigest,
  computeTreeDigest,
  featureRelative,
  fileExists,
  git,
  hashFile,
  hashFileOrNull,
  inScope,
  listFiles,
  markdownTableRows,
  nextReviewRound,
  normalizeRound,
  normalizeScopes,
  pathInfo,
  readScope,
  resolveFeature,
  scanCompletedInitialAxes,
  scanHistoricalFindingIds,
  sha256,
  snapshotPath,
  stripDeliverySection,
  typedError,
} from './core.mjs';
import {
  US_TRACEABILITY_FILE,
  buildAssertionSlices,
  buildCodePushPacket,
  buildSymbolIndex,
  buildVerifyMachineFacts,
  isTestCodePath,
  validateUsTraceability,
} from './context-bundle.mjs';
import { buildCodeDispatchPreview, buildDispatchBundle, buildReviewBrief, collectSpecContextRefs } from './dispatch-bundle.mjs';
import { stripRelocationPrefix, validateFixesInDelta } from './delta-hunk.mjs';

function nameSkippedReason(relative) {
  const basename = path.posix.basename(relative);
  if (basename === '.env' || (basename.startsWith('.env.') && !/\.(example|sample|template)$/i.test(basename))) {
    return '敏感配置';
  }
  if (/\.(pem|key|p12|keystore|jks)$/i.test(basename) || /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.|$)/i.test(basename)) {
    return '密钥文件';
  }
  if (BINARY_EXTENSIONS.has(path.posix.extname(basename).toLowerCase())) return '二进制文件';
  return null;
}

async function skippedReason(repo, relative) {
  const file = path.join(repo, relative);
  const info = await lstat(file);
  if (info.isSymbolicLink()) return '符号链接';
  if (!info.isFile()) return '非常规文件';
  const namedReason = nameSkippedReason(relative);
  if (namedReason) return namedReason;
  if (info.size > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  const content = await readFile(file);
  return content.includes(0) ? '二进制文件' : null;
}

function baseSkippedReason(relative, content) {
  const namedReason = nameSkippedReason(relative);
  if (namedReason) return namedReason;
  if (content.length > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  return content.includes(0) ? '二进制文件' : null;
}

function statusPaths(status) {
  const fields = status.split('\0');
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      index += 1;
      if (fields[index]) paths.push(fields[index]);
    }
  }
  return paths;
}

function isScratch(relative) {
  return relative === '.scratch' || relative.startsWith('.scratch/');
}

/**
 * v4.1 模块 3：白名单三态过滤 .scratch/ 路径（init 与 add 共用）。
 * - 当前特性 .scratch/<feature> 本身或其任意子路径 → 自动过滤并打印 1 行提示；
 * - 其他特性 .scratch/<other>/... → 不静默过滤，直接报错拒绝（守跨特性红线）；
 * - 过滤后白名单为空 → 报清晰中文错误，不抛 normalizeScopes 原生异常。
 */
function filterScratchScopes(root, feature, scopesInput) {
  const currentFeatureRel = path.relative(root, feature).split(path.sep).join('/');
  const filtered = [];
  for (const raw of scopesInput) {
    if (raw === '--') continue;
    const value = String(raw ?? '').replaceAll(path.sep, '/').replace(/^\.\//, '').replace(/\/$/, '');
    if (!isScratch(value)) {
      filtered.push(raw);
      continue;
    }
    if (value === currentFeatureRel || value.startsWith(`${currentFeatureRel}/`)) {
      console.log(`已自动过滤当前特性目录路径：${value}（特性产物由 QA 指纹与快照原生托管，不进 scope.json）`);
      continue;
    }
    throw new Error(`拒绝跨特性读取其他 .scratch/ 路径：${value}；白名单不得包含其他特性的 .scratch 目录`);
  }
  if (!filtered.length) {
    throw new Error('白名单须至少包含一个特性目录之外的源码/文档路径（当前特性 .scratch/ 路径已自动过滤）');
  }
  return filtered;
}

async function createDirtyAtInit(root, scopes, status) {
  const inScopePaths = [];
  const outOfScope = {};
  const paths = [...new Set(statusPaths(status).filter((relative) => !isScratch(relative)))].sort();
  for (const relative of paths) {
    if (inScope(relative, scopes)) inScopePaths.push(relative);
    else outOfScope[relative] = await hashFileOrNull(root, relative);
  }
  return { inScope: inScopePaths, outOfScope };
}

function plannedNewPaths(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^## 计划新建路径\s*$/.test(line));
  if (start < 0) return new Set();
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  const values = lines.slice(start + 1, end < 0 ? lines.length : end).flatMap((line) => {
    const match = line.match(/^-\s+`([^`]+)`\s*$/);
    return match ? [match[1]] : [];
  });
  return new Set(values.length ? normalizeScopes(values) : []);
}

function baseTreeFiles(root, base, scopes) {
  return git(root, ['ls-tree', '-r', '-z', '--name-only', base, '--', ...scopes]).stdout
    .split('\0')
    .filter(Boolean);
}

function baseSymlinkFiles(root, base, scopes) {
  return git(root, ['ls-tree', '-r', '-z', base, '--', ...scopes]).stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const match = entry.match(/^120000 [^\t]+\t(.+)$/);
      return match ? [match[1]] : [];
    });
}

export async function initReviewBase(repo, argument, scopesInput) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  if (await pathInfo(scopePath)) throw new Error('SCOPE_EXISTS：已有开工基线，禁止重置');
  const scopes = normalizeScopes(filterScratchScopes(root, feature, scopesInput));
  const base = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  const planPath = path.join(feature, 'qa-plan.md');
  const planText = await readFile(planPath, 'utf8').catch(() => '');
  const schema4 = /^QA Schema:\s*4\s*$/m.test(planText);
  const plannedNew = plannedNewPaths(planText);
  if (schema4) {
    const unknownPaths = [];
    for (const relative of scopes) {
      if (await pathInfo(path.join(root, relative))) continue;
      if (baseTreeFiles(root, base, [relative]).length) continue;
      if (plannedNew.has(relative)) continue;
      unknownPaths.push(relative);
    }
    if (unknownPaths.length) {
      throw new Error(`UNKNOWN_SCOPE_PATH：${unknownPaths.join('、')} 当前与 base 均不存在，且未在 ## 计划新建路径 声明`);
    }
  }
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
  const dirtyAtInit = await createDirtyAtInit(root, scopes, status);
  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const skipped = [];

  for (const relative of listFiles(root, scopes)) {
    if (!await pathInfo(path.join(root, relative)) && baseTreeFiles(root, base, [relative]).length) continue;
    const reason = await skippedReason(root, relative);
    if (reason) {
      skipped.push({ path: relative, reason, sha256: await hashFileOrNull(root, relative) });
      continue;
    }
    const destination = snapshotPath(snapshotRoot, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, relative), destination);
  }

  const prechangeRoot = path.join(feature, QA_DIR, 'prechange');
  await mkdir(prechangeRoot, { recursive: true });
  const planFrozen = await fileExists(planPath);
  if (planFrozen) await copyFile(planPath, path.join(prechangeRoot, 'qa-plan.md'));
  await writeFile(path.join(prechangeRoot, 'status.txt'), status);
  const scope = {
    version: 2,
    base,
    createdAt: new Date().toISOString(),
    scopes,
    fromBase: [],
    skipped,
    dirtyAtInit,
  };
  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  console.log(`已记录开工前基线 ${base}，快照范围 ${scopes.length} 项，跳过 ${skipped.length} 项。`);
  console.log(planFrozen ? `计划已冻结：${QA_DIR}/prechange/qa-plan.md` : '未找到 qa-plan.md，计划未冻结');
  for (const relative of dirtyAtInit.inScope) console.log(`开工时范围内已有改动：${relative}`);
  if (dirtyAtInit.inScope.length) {
    console.log('若属于本任务（如阶段 1–2 写入的 ADR/GLOSSARY、流程工具修复），请运行：');
    console.log(`node tooling/scripts/review-package.mjs add ${argument} -- <路径...>`);
  }
}

export async function addReviewScopes(repo, argument, scopesInput) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  const scope = await readScope(feature);
  if (scope.version !== 2) throw new Error('add 需要 version 2 基线，请用当前版本 init 重新建立');
  const addedScopes = normalizeScopes(filterScratchScopes(root, feature, scopesInput));
  const previousScopes = new Set(scope.scopes);
  const files = new Set();
  const baseFiles = new Set();
  const baseSymlinks = new Set();
  for (const added of addedScopes) {
    for (const relative of baseTreeFiles(root, scope.base, [added])) {
      files.add(relative);
      baseFiles.add(relative);
    }
    for (const relative of baseSymlinkFiles(root, scope.base, [added])) baseSymlinks.add(relative);
    for (const relative of listFiles(root, [added])) files.add(relative);
  }

  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const skipped = new Map((scope.skipped ?? []).map((item) => [item.path, item]));
  for (const relative of [...files].sort()) {
    const baseContent = baseFiles.has(relative)
      ? git(root, ['show', `${scope.base}:${relative}`], [0], null).stdout
      : null;
    const currentPresent = Boolean(await pathInfo(path.join(root, relative)));
    const currentReason = currentPresent ? await skippedReason(root, relative) : null;
    const baseIsSymlink = baseSymlinks.has(relative);
    const baseReason = baseContent === null ? null : baseIsSymlink ? '符号链接' : baseSkippedReason(relative, baseContent);
    const reason = currentReason ?? baseReason;
    const destination = snapshotPath(snapshotRoot, relative);
    if (reason) {
      await rm(destination, { force: true });
      skipped.set(relative, {
        path: relative,
        reason,
        sha256: baseContent === null ? null : baseIsSymlink ? sha256(`symlink:${baseContent.toString()}`) : sha256(baseContent),
      });
      continue;
    }
    skipped.delete(relative);
    if (baseContent === null) {
      await rm(destination, { force: true });
    } else {
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, baseContent);
    }
  }

  scope.scopes = normalizeScopes([...scope.scopes, ...addedScopes]);
  scope.fromBase = normalizeScopes([...(scope.fromBase ?? []), ...addedScopes]);
  scope.skipped = [...skipped.values()].sort((left, right) => left.path.localeCompare(right.path));
  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  const newScopes = addedScopes.filter((added) => !previousScopes.has(added));
  const newFiles = [...files].filter((relative) => !baseFiles.has(relative)).length;
  console.log(`新增范围：${newScopes.join(', ') || '无'}；处理 ${files.size} 个文件，其中 base 不存在的新文件 ${newFiles} 个。`);
}

async function snapshotFiles(snapshotRoot) {
  if (!(await pathInfo(snapshotRoot))) return [];
  const entries = await readdir(snapshotRoot, { recursive: true });
  const files = [];
  for (const entry of entries) {
    if (await fileExists(path.join(snapshotRoot, entry))) files.push(entry.split(path.sep).join('/'));
  }
  return files.sort();
}

/** 将 git diff --no-index 生成的绝对路径头部规范化为标准仓库相对路径 */
function normalizeNoIndexPatch(patch, fromRel, toRel) {
  if (!patch) return patch;
  const lines = String(patch).split(/\r?\n/);
  const leftLabel = fromRel ?? toRel;
  const rightLabel = toRel ?? fromRel;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('@@')) break;
    if (line.startsWith('diff --git ') && leftLabel && rightLabel) {
      lines[i] = `diff --git a/${leftLabel} b/${rightLabel}`;
    } else if (line.startsWith('--- ')) {
      lines[i] = fromRel ? `--- a/${fromRel}` : '--- /dev/null';
    } else if (line.startsWith('+++ ')) {
      lines[i] = toRel ? `+++ b/${toRel}` : '+++ /dev/null';
    }
  }
  return lines.join('\n');
}

function diffNoIndex(repo, left, right) {
  return git(repo, ['diff', '--no-index', '-U8', '--', left, right], [0, 1]).stdout;
}

async function collectOutOfScope(root, scope, expectedScopes) {
  if (!scope.dirtyAtInit) return [];
  const outOfScope = new Map();
  const initial = scope.dirtyAtInit.outOfScope ?? {};
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
  const currentPaths = [...new Set(statusPaths(status))].sort();
  for (const relative of currentPaths) {
    if (isScratch(relative) || inScope(relative, expectedScopes)) continue;
    const currentHash = await hashFileOrNull(root, relative);
    if (!Object.prototype.hasOwnProperty.call(initial, relative)) {
      outOfScope.set(relative, { path: relative, reason: '开工后新增改动' });
    } else if (initial[relative] !== currentHash) {
      outOfScope.set(relative, { path: relative, reason: '开工后继续修改' });
    }
  }

  const committed = git(root, ['diff', '--name-only', '-z', scope.base, 'HEAD']).stdout
    .split('\0')
    .filter(Boolean);
  for (const relative of committed) {
    if (!inScope(relative, expectedScopes) && !outOfScope.has(relative)) {
      outOfScope.set(relative, { path: relative, reason: '开工后已提交' });
    }
  }
  return [...outOfScope.values()];
}

/** 按开始时间、结束时间与自然文件名升序比较两条门禁日志，确保末尾即为最新一条 */
function compareGateLogs(left, right) {
  const timeOf = (value) => {
    const ms = Date.parse(value ?? '');
    return Number.isFinite(ms) ? ms : -Infinity;
  };
  const startedDiff = timeOf(left.log.started) - timeOf(right.log.started);
  if (startedDiff !== 0) return startedDiff;
  const finishedDiff = timeOf(left.log.finished) - timeOf(right.log.finished);
  if (finishedDiff !== 0) return finishedDiff;
  return left.name.localeCompare(right.name, 'en', { numeric: true });
}

/** 轻量可封存性预检：2 秒内只读核对摘要与最新同树验收门禁，提前拦下缺失/失鲜产物或无谓词候选，归为 PACKAGE_INVALID */
async function checkSealability(root, featureDir, scope) {
  const planRaw = await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8').catch(() => '');
  const coverageDeclared = /^QA Review Coverage:\s*2\s*$/m.test(planRaw);
  const checklistPath = path.join(featureDir, SPEC_REVIEW_CHECKLIST_FILE);
  const hasChecklist = await fileExists(checklistPath);
  if (!hasChecklist) {
    if (coverageDeclared) {
      throw typedError(
        'PACKAGE_INVALID',
        '计划声明了 QA Review Coverage，但缺少 _qa/spec-review-checklist.json；请先运行 qa-check acceptance 再 collect',
      );
    }
    return;
  }
  let checklist;
  try {
    checklist = parseSpecReviewChecklist(await readFile(checklistPath, 'utf8'));
  } catch (error) {
    throw typedError('PACKAGE_INVALID', `Spec 审查清单不可用，collect 已阻断：${error.message}`);
  }

  // 只读新鲜度预检：校验清单中的 evidenceTree、qaPlanDigest 与最新一条同树 gate-acceptance-*.log
  const expectedEvidenceTree = scope ? await computeEvidenceTreeDigest(root, scope.scopes) : null;
  const expectedPlanDigest = computeQaPlanDigest(planRaw);
  if (!checklist.evidenceTree || !checklist.qaPlanDigest) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单缺少新鲜度摘要（evidenceTree / qaPlanDigest）；请先重跑 qa-check acceptance 再 collect',
    );
  }
  if (expectedEvidenceTree && checklist.evidenceTree !== expectedEvidenceTree) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单的 evidenceTree 与当前代码不一致；请先重跑 qa-check acceptance 再 collect',
    );
  }
  if (checklist.qaPlanDigest !== expectedPlanDigest) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单的 qaPlanDigest 与当前 qa-plan.md（非交付验证段）不一致；请先重跑 qa-check acceptance 再 collect',
    );
  }
  const evidenceEntries = await readdir(path.join(featureDir, 'evidence')).catch(() => []);
  const gateFiles = evidenceEntries.filter((name) => /^gate-acceptance-.*\.log$/.test(name));
  const checkTree = expectedEvidenceTree || checklist.evidenceTree;
  const acceptanceLogs = [];
  for (const name of gateFiles) {
    const logText = await readFile(path.join(featureDir, 'evidence', name), 'utf8').catch(() => '');
    const parsedLog = parseRunLog(logText);
    if (isAcceptanceGateRunLog(parsedLog)) {
      acceptanceLogs.push({ name, log: parsedLog });
    }
  }
  acceptanceLogs.sort(compareGateLogs);
  const latestGate = acceptanceLogs.at(-1)?.log ?? null;
  if (!latestGate || !isFreshAcceptanceGateLog(latestGate, checkTree)) {
    throw typedError(
      'PACKAGE_INVALID',
      '最新 gate-acceptance-*.log 缺失、已过期或验收未通过；请先重新运行 qa-check acceptance 再 collect',
    );
  }

  // 若已生成对账表，预检 qa-plan 执行记录、对账表与审查清单状态是否同步，提前拦下失鲜产物
  const recPath = path.join(featureDir, QA_DIR, 'reconciliation.md');
  if (await fileExists(recPath)) {
    const planText = stripDeliverySection(await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8').catch(() => ''));
    const recText = await readFile(recPath, 'utf8');
    const planMap = new Map();
    for (const cells of markdownTableRows(planText, /^## 执行记录\s*$/, ['用例'])) {
      if (cells.length >= 3) planMap.set(`${cells[0]}-${cells[1]}`, cells[2]);
    }
    const recMap = new Map();
    for (const cells of markdownTableRows(recText, /^# (?:验收)?对账表/, ['断言', '用例-断言'])) {
      if (cells.length >= 2) recMap.set(cells[0], cells[1]);
    }
    const stale = checklist.rows.length !== planMap.size
      || checklist.rows.length !== recMap.size
      || checklist.rows.some((row) => planMap.get(row.id) !== row.status || recMap.get(row.id) !== row.status);
    if (stale) {
      throw typedError(
        'PACKAGE_INVALID',
        '关键 QA 产物（qa-plan 执行记录 / _qa/reconciliation.md / _qa/spec-review-checklist.json）已失鲜，请先重跑 qa-check acceptance 再 collect',
      );
    }
  }

  const cache = new Map();
  for (const row of checklist.rows) {
    if (row.seam === 'static' || row.status !== 'PASS') continue;
    if (!row.required) continue;
    if (!row.sourceCandidates.length) {
      throw typedError(
        'PACKAGE_INVALID',
        `${row.id}（${row.seam}）缺少 sourceCandidates 候选源码，必然无法通过 seal，请先补齐绑定或过程脚本`,
      );
    }
    const base = row.seam === 'browser' || row.seam === 'api' ? featureDir : root;
    let hasPredicateCandidate = false;
    for (const candidate of row.sourceCandidates) {
      const candidatePath = path.resolve(base, candidate);
      if (!await fileExists(candidatePath)) continue;
      if (!cache.has(candidatePath)) {
        cache.set(candidatePath, await readFile(candidatePath, 'utf8'));
      }
      if (hasPredicateInText(cache.get(candidatePath))) {
        hasPredicateCandidate = true;
        break;
      }
    }
    if (!hasPredicateCandidate) {
      throw typedError(
        'PACKAGE_INVALID',
        `${row.id}（${row.seam}）的候选源码 ${row.sourceCandidates.join('、')} 不存在或不含有效断言谓词；请先修复脚本/绑定再 collect，否则必然 seal 失败`,
      );
    }
  }
}

/** 标准化行集用于跨目录重命名配对 */
function nonEmptyLines(text) {
  return String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** 基于行集合计算两份文本的 Jaccard-like 相似度（0~1） */
function lineSimilarity(textA, textB) {
  const linesA = nonEmptyLines(textA);
  const linesB = nonEmptyLines(textB);
  if (!linesA.length && !linesB.length) return 1;
  if (!linesA.length || !linesB.length) return 0;
  const countsB = new Map();
  for (const line of linesB) countsB.set(line, (countsB.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of linesA) {
    const remaining = countsB.get(line) ?? 0;
    if (remaining > 0) {
      matched += 1;
      countsB.set(line, remaining - 1);
    }
  }
  return (2 * matched) / (linesA.length + linesB.length);
}

/** 从 git diff --no-index 输出中剥离路径头只保留 @@ 差异 hunk */
function formatRenamePatch(fromRel, toRel, similarityPct, rawPatch) {
  const lines = [
    `diff --git a/${fromRel} b/${toRel}`,
    `similarity index ${similarityPct}%`,
    `rename from ${fromRel}`,
    `rename to ${toRel}`,
  ];
  if (rawPatch) {
    const rawLines = rawPatch.split(/\r?\n/);
    const hunkStart = rawLines.findIndex((line) => line.startsWith('@@'));
    if (hunkStart >= 0) {
      lines.push(`--- a/${fromRel}`, `+++ b/${toRel}`, ...rawLines.slice(hunkStart));
    }
  }
  return lines.join('\n');
}

/** 对两组可比文件列表生成 diff 与 rename 折叠结果，避免同内容迁移撑爆 Diff */
async function buildTreeDiff({ repo, leftDir, leftFiles, rightDir, rightFiles }) {
  const patches = [];
  const changedFiles = [];
  const renames = [];
  const leftSet = new Set(leftFiles);
  const rightSet = new Set(rightFiles);
  const removed = [];
  const added = [];

  for (const relative of [...new Set([...leftFiles, ...rightFiles])].sort()) {
    const inLeft = leftSet.has(relative);
    const inRight = rightSet.has(relative);
    if (inLeft && !inRight) {
      removed.push(relative);
      continue;
    }
    if (!inLeft && inRight) {
      added.push(relative);
      continue;
    }
    const leftAbs = path.join(leftDir, relative);
    const rightAbs = path.join(rightDir, relative);
    const leftBuf = await readFile(leftAbs);
    const rightBuf = await readFile(rightAbs);
    if (leftBuf.equals(rightBuf)) continue;
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, leftAbs, rightAbs), relative, relative);
    if (patch) {
      patches.push(patch);
      changedFiles.push(relative);
    }
  }

  // 先做高频纯重命名 / 高相似迁移配对（同文件名优先，其次高行相似度）
  const usedAdded = new Set();
  const unmatchedRemoved = [];
  const removedTexts = new Map();
  const addedTexts = new Map();
  for (const rel of removed) removedTexts.set(rel, await readFile(path.join(leftDir, rel), 'utf8').catch(() => ''));
  for (const rel of added) addedTexts.set(rel, await readFile(path.join(rightDir, rel), 'utf8').catch(() => ''));

  for (const oldRel of removed) {
    const oldText = removedTexts.get(oldRel);
    const oldBase = path.posix.basename(oldRel);
    let best = null;
    for (const newRel of added) {
      if (usedAdded.has(newRel)) continue;
      const newText = addedTexts.get(newRel);
      const sim = oldText === newText ? 1 : lineSimilarity(oldText, newText);
      const bonus = path.posix.basename(newRel) === oldBase ? 0.05 : 0;
      if (sim >= 0.55 && (!best || sim + bonus > best.score)) {
        best = { newRel, sim, score: sim + bonus };
      }
    }
    if (best) {
      usedAdded.add(best.newRel);
      const rawPatch = best.sim === 1
        ? ''
        : diffNoIndex(repo, path.join(leftDir, oldRel), path.join(rightDir, best.newRel));
      const pct = Math.round(best.sim * 100);
      patches.push(formatRenamePatch(oldRel, best.newRel, pct, rawPatch));
      changedFiles.push(best.newRel);
      renames.push({ from: oldRel, to: best.newRel, similarity: pct, identical: best.sim === 1 });
    } else {
      unmatchedRemoved.push(oldRel);
    }
  }

  for (const oldRel of unmatchedRemoved) {
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, path.join(leftDir, oldRel), devNull), oldRel, null);
    if (patch) {
      patches.push(patch);
      changedFiles.push(oldRel);
    }
  }
  for (const newRel of added) {
    if (usedAdded.has(newRel)) continue;
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, devNull, path.join(rightDir, newRel)), null, newRel);
    if (patch) {
      patches.push(patch);
      changedFiles.push(newRel);
    }
  }

  return { patches, changedFiles: [...new Set(changedFiles)].sort(), renames };
}

/** 为当轮审查生成不可变轻量快照目录 _qa/round-snapshots/r<n>/ */
async function createRoundSnapshot({ root, feature, round, expectedScopes, treeDigest, qaArtifactsDigest, extraFeatureFiles = [] }) {
  const snapshotDirRel = path.posix.join(QA_DIR, ROUND_SNAPSHOTS_DIR, round);
  const snapshotAbs = path.join(feature, snapshotDirRel);
  await rm(snapshotAbs, { recursive: true, force: true });
  await mkdir(path.join(snapshotAbs, 'repo'), { recursive: true });
  await mkdir(path.join(snapshotAbs, 'feature'), { recursive: true });

  const files = {};
  const checklistCandidates = [];
  const checklistRaw = await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8').catch(() => null);
  if (checklistRaw) {
    try {
      const parsedChecklist = parseSpecReviewChecklist(checklistRaw);
      for (const row of parsedChecklist.rows) {
        if (row.seam === 'browser' || row.seam === 'api') continue;
        for (const cand of row.sourceCandidates) checklistCandidates.push(cand);
      }
    } catch {
      // 清单解析失败交由后续校验阶段报错，快照仍继续采集范围内文件
    }
  }
  const repoPaths = [...new Set([...listFiles(root, expectedScopes), ...CONTRACT_DOCS, ...checklistCandidates])].sort();
  for (const relative of repoPaths) {
    const source = path.join(root, relative);
    const info = await pathInfo(source);
    if (!info?.isFile()) continue;
    const dest = snapshotPath(path.join(snapshotAbs, 'repo'), relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
    files[relative] = sha256(await readFile(source));
  }

  const featureFiles = {};
  const directFeatureFiles = [
    'spec.md',
    'qa-plan.md',
    US_TRACEABILITY_FILE,
    SPEC_REVIEW_CHECKLIST_FILE,
    SPEC_REVIEW_SKELETON_FILE,
    ASSERTION_SLICES_FILE,
    SYMBOL_INDEX_FILE,
    VERIFY_MACHINE_FACTS_FILE,
    CODE_PACKET_FILE,
    ...extraFeatureFiles,
  ];
  for (const relative of [...new Set(directFeatureFiles)]) {
    const source = path.join(feature, relative);
    if (!await fileExists(source)) continue;
    const dest = snapshotPath(path.join(snapshotAbs, 'feature'), relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
    featureFiles[relative] = sha256(await readFile(source));
  }
  for (const subDir of ['scripts', 'screenshots']) {
    const absDir = path.join(feature, subDir);
    const entries = await readdir(absDir, { recursive: true }).catch(() => []);
    for (const entry of [...entries].sort()) {
      const source = path.join(absDir, entry);
      if (!await fileExists(source)) continue;
      const rel = path.posix.join(subDir, entry.split(path.sep).join('/'));
      const dest = snapshotPath(path.join(snapshotAbs, 'feature'), rel);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(source, dest);
      featureFiles[rel] = sha256(await readFile(source));
    }
  }

  const manifestData = {
    schemaVersion: 1,
    round,
    createdAt: new Date().toISOString(),
    treeDigest,
    qaArtifactsDigest,
    specSha256: await hashFileOrNull(feature, 'spec.md'),
    files,
    featureFiles,
  };
  const manifestRel = path.posix.join(snapshotDirRel, 'manifest.json');
  const serialized = `${JSON.stringify(manifestData, null, 2)}\n`;
  await writeFile(path.join(feature, manifestRel), serialized);
  return { snapshotDirRel, manifestRel, manifestData, snapshotHash: sha256(serialized) };
}

/** 比对当前特性目录的验证产物（scripts/、screenshots/ 及剔除日志名的 qa-plan 语义）是否相对上一轮快照发生变化 */
export async function inspectVerifyArtifactsChanged(feature, prevSnapRootDir) {
  if (!prevSnapRootDir) return true;
  const prevFeatureDir = path.join(prevSnapRootDir, 'feature');
  const prevPlanText = await readFile(path.join(prevFeatureDir, 'qa-plan.md'), 'utf8').catch(() => '');
  const currPlanText = await readFile(path.join(feature, 'qa-plan.md'), 'utf8').catch(() => '');
  if (extractPlanVerifySignature(prevPlanText) !== extractPlanVerifySignature(currPlanText)) {
    return true;
  }
  const dirHashes = async (baseDir) => {
    const map = new Map();
    for (const subDir of ['scripts', 'screenshots']) {
      const absDir = path.join(baseDir, subDir);
      const entries = await readdir(absDir, { recursive: true }).catch(() => []);
      for (const entry of [...entries].sort()) {
        const full = path.join(absDir, entry);
        if (!await fileExists(full)) continue;
        const rel = path.posix.join(subDir, entry.split(path.sep).join('/'));
        map.set(rel, sha256(await readFile(full)));
      }
    }
    return map;
  };
  const [prevMap, currMap] = await Promise.all([dirHashes(prevFeatureDir), dirHashes(feature)]);
  if (prevMap.size !== currMap.size) return true;
  for (const [rel, digest] of currMap.entries()) {
    if (prevMap.get(rel) !== digest) return true;
  }
  return false;
}

/** 从历史记录与分流表计算指定目标轮次需要执行的审查轴（r2+ 精确单轴/双轴路由，供 collect 与 review 共用） */
export async function computeRequiredAxesForFeature({
  feature,
  roundNum,
  prevSnapRootDir = null,
  deltaChangedFiles = [],
  triage = null,
  historical = null,
}) {
  if (roundNum <= 1 || !prevSnapRootDir) {
    return {
      requiredAxes: ['code', 'verify'],
      initialReviewAxes: ['code', 'verify'],
      pendingCodeIds: [],
      pendingVerifyIds: [],
      hasCodeDelta: true,
      hasVerifyDelta: true,
    };
  }
  const completedInitial = await scanCompletedInitialAxes(feature, { upToRound: roundNum });
  const initialReviewAxes = ['code', 'verify'].filter((axis) => !completedInitial.has(axis));
  const hist = historical ?? await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  const triageText = triage ? null : await readFile(path.join(feature, 'review-report.md'), 'utf8').catch(() => '');
  const parsedTriage = triage ?? (triageText ? parseTriageTable(triageText) : null);
  const rowById = new Map((parsedTriage?.rows ?? []).map((row) => [row.id, row]));

  const pendingCodeIds = [];
  const pendingVerifyIds = [];
  for (const record of hist.records.values()) {
    if (record.firstRound >= roundNum) continue;
    const row = rowById.get(record.id);
    // 已被历史更高轮（< roundNum）最新复审轮确认已修/改档成立且同轮无反悔/未修的条目不再触发复审
    const priorRevs = record.occurrences.filter((occ) => occ.round > record.firstRound && occ.round < roundNum);
    const latestRevRound = priorRevs.length ? Math.max(...priorRevs.map((occ) => occ.round)) : 0;
    const latestRevs = latestRevRound ? priorRevs.filter((occ) => occ.round === latestRevRound) : [];
    const settledBefore = latestRevs.some((occ) => {
      const plainLine = String(occ.line ?? '').replace(/[*_`]+/g, '');
      return /(?:^|\s|\])(?:已修|改档成立)(?=$|[\s：:，,。.;；(（)）])/.test(plainLine);
    }) && !latestRevs.some((occ) => {
      const plainLine = String(occ.line ?? '').replace(/[*_`]+/g, '');
      return /(?:^|\s|\])(?:未修|修错|改档不成立)(?=$|[\s：:，,。.;；(（)）])/.test(plainLine);
    });
    if (settledBefore && (!row || /^(?:已修|改档成立|转专项|驳回)$/.test(row.final))) continue;
    const needsCheck = !row
      || row.tier === '本次修'
      || row.final === '改档不成立'
      || !row.reviewRound
      || row.reviewRound === '—'
      || row.reviewRound === `r${roundNum}`;
    if (!needsCheck) continue;
    const axis = axisOfFinding(record.id);
    if (axis === 'code') pendingCodeIds.push(record.id);
    else if (axis === 'verify') pendingVerifyIds.push(record.id);
  }

  const prevSnapManifest = await readFile(path.join(prevSnapRootDir, 'manifest.json'), 'utf8').then(JSON.parse, () => null);
  const currSpecHash = await hashFileOrNull(feature, 'spec.md');
  const specChanged = Boolean(prevSnapManifest?.specSha256 && currSpecHash && prevSnapManifest.specSha256 !== currSpecHash);
  const hasCodeDelta = deltaChangedFiles.some((rel) => !isTestCodePath(rel)) || specChanged;
  const hasVerifyDelta = deltaChangedFiles.some((rel) => isTestCodePath(rel))
    || await inspectVerifyArtifactsChanged(feature, prevSnapRootDir);

  const computedAxes = computeRequiredAxesFromFacts({
    roundNum,
    pendingCodeIds,
    pendingVerifyIds,
    hasCodeDelta,
    hasVerifyDelta,
  });
  const requiredSet = new Set([...computedAxes, ...initialReviewAxes]);
  const requiredAxes = ['code', 'verify'].filter((axis) => requiredSet.has(axis));

  return {
    requiredAxes,
    initialReviewAxes,
    pendingCodeIds,
    pendingVerifyIds,
    hasCodeDelta,
    hasVerifyDelta,
  };
}

/** r2+ collect 打包前校验 v3 结构化分流表：拦截未填修复证据的「本次修」或缺少理由依据的「转专项/驳回」 */
async function validatePreviousTriageForCollect(feature, roundNum, historical) {
  if (roundNum <= 1) return;
  const entries = await readdir(path.join(feature, REVIEW_DIR)).catch(() => []);
  const hasV3Files = entries.some((name) => /^r\d+-(?:code|verify)\.md$/.test(name));
  const hasCVIds = [...historical.records.keys()].some((id) => /^[CV]\d+$/.test(id));
  const reportText = await readFile(path.join(feature, 'review-report.md'), 'utf8').catch(() => null);
  const triage = reportText ? parseTriageTable(reportText) : null;
  if (!hasV3Files && !hasCVIds && !triage?.structured) return;

  const priorCVIds = [...historical.records.keys()].filter((id) => /^[CV]\d+$/.test(id));
  if (priorCVIds.length && (!triage || !triage.rows.length)) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `上一轮存在阻断发现（${priorCVIds.join('、')}），但缺少有效的 ## 三档分流 表；请先完成全部「本次修」修复与分流填报再 collect`,
    );
  }
  if (!triage) return;

  const presentIds = new Set(triage.rows.map((r) => r.id));
  const missingFromTable = priorCVIds.filter((id) => !presentIds.has(id));
  if (missingFromTable.length) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `## 三档分流 缺少历史阻断编号：${missingFromTable.join('、')}；请补齐处理结论后再 collect`,
    );
  }

  const problems = [];
  for (const row of triage.rows) {
    if (!['本次修', '转专项', '驳回'].includes(row.tier)) {
      problems.push(`${row.id || '未知'}（档位“${row.tier || '空'}”无效）`);
      continue;
    }
    if (row.tier === '本次修') {
      if (!row.final || ['—', '待修', '未修', '修错', '改档不成立'].includes(row.final)) {
        problems.push(`${row.id}（档位为本次修，但当前状态仍为“${row.final || '空'}”）`);
        continue;
      }
      const ev = String(row.evidence ?? '').trim();
      const restEv = stripRelocationPrefix(ev);
      const isStatic = /^静态[：:]\s*\S+/.test(restEv);
      const tokens = [...restEv.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
      const evidenceRefs = tokens.filter((item) => (
        /^(?:evidence|screenshots)\//.test(item.replaceAll('\\', '/'))
        || /(?:^|\/)\.\.(?:\/|$)/.test(item.replaceAll('\\', '/'))
        || /\.(?:log|png|jpe?g|webp)$/i.test(item)
      ));
      if (!isStatic && !evidenceRefs.length) {
        problems.push(`${row.id}（本次修已标“${row.final}”，但缺少有效验证证据路径或「静态：<理由>」）`);
        continue;
      }
      for (const ref of evidenceRefs) {
        const normalized = path.posix.normalize(ref.replaceAll('\\', '/'));
        if (!/^(?:evidence|screenshots)\//.test(normalized) || normalized.startsWith('..')) {
          problems.push(`${row.id}（验证证据越出 evidence/ 或 screenshots/：${ref}）`);
          break;
        }
        const abs = path.join(feature, normalized);
        const info = await pathInfo(abs);
        if (!info?.isFile() || info.size === 0) {
          problems.push(`${row.id}（验证证据不存在或为空：${normalized}）`);
          break;
        }
        if (normalized.endsWith('.log')) {
          const parsed = parseRunLog(await readFile(abs, 'utf8').catch(() => ''));
          if (!parsed?.complete || parsed.exit !== 0) {
            problems.push(`${row.id}（验证日志无效或退出码非 0：${normalized}）`);
            break;
          }
        }
      }
    } else {
      const reason = String(row.reason ?? '').trim();
      if (!reason || /^[-—无暂无]+$/.test(reason)) {
        problems.push(`${row.id}（${row.tier} 缺少依据与理由说明）`);
      }
    }
  }
  if (problems.length) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `r${roundNum} 打包前发现未闭环的分流项，已拒绝送审：\n- ${problems.join('\n- ')}`,
    );
  }
  return triage;
}

export async function collectReviewPackage(
  repo,
  argument,
  scopesInput,
  roundInput,
  { skipPreflight = false, allowManualRound = false, humanApproval = '' } = {},
) {
  const { root, feature } = await resolveFeature(repo, argument);
  const round = roundInput ? normalizeRound(roundInput) : await nextReviewRound(feature);
  const roundNum = Number(round.slice(1));
  const approvalReason = String(humanApproval ?? '').trim();
  if (roundNum > MAX_AUTO_REVIEW_ROUND && !allowManualRound) {
    throw typedError(
      'WAITING_HUMAN',
      `当前推导出或请求的轮次为 ${round}，已超过自动复审上限（r1 首审 + r2 增量复审，上限 ${MAX_AUTO_REVIEW_ROUND} 轮）；已停止自动循环，等待人工裁决。若人工明确授权追加轮次，请传 --allow-manual-round --human-approval "<用户授权摘要>"。`,
    );
  }
  if (roundNum > MAX_AUTO_REVIEW_ROUND && allowManualRound && !approvalReason) {
    throw typedError(
      'HUMAN_APPROVAL_REQUIRED',
      `追加人工复审轮次 ${round} 必须同时提供非空 --human-approval "<用户授权摘要>"，严禁代理擅自开启追加轮次。`,
    );
  }
  const scope = await readScope(feature);
  if (scope.version !== 2) throw new Error('collect 需要 version 2 基线，请用当前版本 init 重新建立');
  if (skipPreflight) {
    console.log('[qa-preflight] 已通过 --skip-preflight 跳过静态预检（应急模式，请人工确认）。');
  } else {
    const preflight = await runPreflight(root, feature);
    if (preflight.warns.length || !preflight.ok) {
      console.log(formatPreflightReport(preflight));
    }
    if (!preflight.ok) {
      throw new Error('PREFLIGHT_FAILED：静态预检命中 ERROR，collect 已阻断；请先修复或按需传入 --skip-preflight 应急跳过。');
    }
  }
  // 可封存性 2 秒只读预检始终运行，避免打包出旧验收或必然在 seal 失败的审查包
  await checkSealability(root, feature, scope);

  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const beforeFiles = await snapshotFiles(snapshotRoot);
  const skipped = new Map((scope.skipped ?? []).map((item) => [item.path, item]));
  const narrowed = [...new Set([...beforeFiles, ...skipped.keys()])]
    .filter((relative) => !inScope(relative, scope.scopes));
  if (narrowed.length) {
    throw new Error(`SCOPE_NARROWED：审查范围被收窄：${narrowed.join(', ')}；不要修改 ${QA_DIR}/scope.json；扩大范围请用 add`);
  }

  const expectedScopes = normalizeScopes(scope.scopes);
  const requestedScopes = scopesInput.filter((item) => item !== '--');
  if (requestedScopes.length && normalizeScopes(requestedScopes).join('\n') !== expectedScopes.join('\n')) {
    throw new Error('SCOPE_MISMATCH：审查范围不得在执行中静默扩大');
  }

  git(root, ['cat-file', '-e', `${scope.base}^{commit}`]);
  if (git(root, ['merge-base', 'HEAD', scope.base]).stdout.trim() !== scope.base) {
    throw new Error('BASE_NOT_ANCESTOR：review-base 已不是当前 HEAD 的祖先');
  }

  const currentFiles = listFiles(root, expectedScopes);
  const allFiles = [...new Set([...beforeFiles, ...currentFiles, ...skipped.keys()])].sort();
  const unreviewed = [];
  const comparableBefore = [];
  const comparableCurrent = [];

  for (const relative of allFiles) {
    const before = snapshotPath(snapshotRoot, relative);
    const currentInfo = await pathInfo(path.join(root, relative));
    const currentReason = currentInfo ? await skippedReason(root, relative) : null;
    const skippedItem = skipped.get(relative);
    if (currentReason || skippedItem) {
      const beforeHash = skippedItem && Object.prototype.hasOwnProperty.call(skippedItem, 'sha256')
        ? skippedItem.sha256
        : UNKNOWN_HASH;
      const currentHash = currentInfo && (currentInfo.isFile() || currentInfo.isSymbolicLink())
        ? await hashFile(root, relative)
        : null;
      if (beforeHash !== UNKNOWN_HASH && beforeHash === currentHash) continue;
      unreviewed.push({
        path: relative,
        reason: currentReason ?? skippedItem?.reason ?? '无法比较的文件',
      });
      continue;
    }

    if (await fileExists(before)) comparableBefore.push(relative);
    if (currentInfo?.isFile()) comparableCurrent.push(relative);
  }

  const diffResult = await buildTreeDiff({
    repo: root,
    leftDir: snapshotRoot,
    leftFiles: comparableBefore,
    rightDir: root,
    rightFiles: comparableCurrent,
  });
  const changedFiles = diffResult.changedFiles;
  const patches = diffResult.patches;
  const renames = diffResult.renames;

  const outOfScope = await collectOutOfScope(root, scope, expectedScopes);
  const fromBase = scope.fromBase ?? [];
  const preexisting = (scope.dirtyAtInit?.inScope ?? []).filter((relative) => !inScope(relative, fromBase));
  const treeDigest = await computeTreeDigest(root, expectedScopes);
  const qaArtifactsDigest = await computeQaArtifactsDigest(feature);
  const manifestPath = path.join(feature, QA_DIR, 'review-package.json');
  const previous = await readFile(manifestPath, 'utf8').then(JSON.parse, () => null);
  // 双指纹（代码 tree 与 QA 产物摘要）均未变时沿用首次打包时间，重复 collect 不会让已有原文过期
  const packagedAt = previous?.treeDigest === treeDigest
    && previous?.qaArtifactsDigest === qaArtifactsDigest
    && typeof previous.packagedAt === 'string'
    ? previous.packagedAt
    : new Date().toISOString();
  // 白名单内被开工后的提交改过的文件，diff 里可能混有他人改动，在包头标注供审查者识别
  const committedInScope = git(root, ['diff', '--name-only', '-z', scope.base, 'HEAD']).stdout
    .split('\0')
    .filter((relative) => relative && changedFiles.includes(relative));
  const header = committedInScope.length
    ? `# 以下文件含开工后的提交（来源见 git log ${scope.base.slice(0, 7)}..HEAD），其中的改动可能不属于本任务：${committedInScope.join('、')}\n`
    : '';
  await mkdir(path.join(feature, QA_DIR), { recursive: true });
  const diffText = header + patches.join('\n');
  await writeFile(path.join(feature, QA_DIR, 'review-package.diff'), diffText);

  // 若存在上一轮快照且轮次 >= 2，先行校验漏修分流并计算相邻快照 delta.diff 与 requiredAxes
  const historical = await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  const previousTriage = await validatePreviousTriageForCollect(feature, roundNum, historical);

  let deltaDiffRel = null;
  let deltaDiffText = '';
  let deltaChangedFiles = [];
  let prevSnapRootDir = null;
  if (roundNum > 1) {
    for (let prevRound = roundNum - 1; prevRound >= 1; prevRound -= 1) {
      const candidate = path.join(feature, QA_DIR, ROUND_SNAPSHOTS_DIR, `r${prevRound}`, 'repo');
      if ((await pathInfo(candidate))?.isDirectory()) {
        prevSnapRootDir = path.join(feature, QA_DIR, ROUND_SNAPSHOTS_DIR, `r${prevRound}`);
        const prevSnapFiles = (await snapshotFiles(candidate)).filter((rel) => inScope(rel, expectedScopes));
        const deltaResult = await buildTreeDiff({
          repo: root,
          leftDir: candidate,
          leftFiles: prevSnapFiles,
          rightDir: root,
          rightFiles: comparableCurrent,
        });
        deltaDiffRel = `${QA_DIR}/review-package-delta.diff`;
        deltaDiffText = deltaResult.patches.join('\n');
        deltaChangedFiles = deltaResult.changedFiles;
        await writeFile(path.join(feature, deltaDiffRel), deltaDiffText);
        break;
      }
    }
  }

  const planText = await readFile(path.join(feature, 'qa-plan.md'), 'utf8').catch(() => '');
  const checklistRaw = await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8').catch(() => null);
  let parsedChecklist = null;
  if (checklistRaw) {
    try {
      parsedChecklist = parseSpecReviewChecklist(checklistRaw);
    } catch {
      parsedChecklist = null;
    }
  }

  const beforeSet = new Set(comparableBefore);
  const newFiles = new Set(changedFiles.filter((rel) => !beforeSet.has(rel)));
  const axesPlan = await computeRequiredAxesForFeature({
    feature,
    roundNum,
    prevSnapRootDir,
    deltaChangedFiles,
    historical,
  });
  const nonce = randomUUID();
  const snapshotDirRel = path.posix.join(QA_DIR, ROUND_SNAPSHOTS_DIR, round);
  const featureRel = featureRelative(root, feature);

  // OPT-11：首轮打包前轻校验特性根目录 us-traceability.md（US 全覆盖与文件存在），r2+ 免锁行号
  await validateUsTraceability({ root, feature, roundNum });

  // 在生成当轮不可变快照前构建上下文数据包与派发包，使其哈希自动锁定进快照 manifest
  const assertionSlicesRel = await buildAssertionSlices({
    root,
    feature,
    checklist: parsedChecklist,
    planText,
    roundNum,
    newFiles,
  });
  const symbolIndexRel = await buildSymbolIndex({
    root,
    feature,
    diffText: deltaDiffText || diffText,
    deltaChangedFiles: deltaChangedFiles.length ? deltaChangedFiles : changedFiles,
  });
  const verifyMachineFactsRel = await buildVerifyMachineFacts({
    root,
    feature,
    round,
    treeDigest,
    evidenceTree: await computeEvidenceTreeDigest(root, expectedScopes),
    qaArtifactsDigest,
    checklist: parsedChecklist,
    planText,
  });
  let featureScriptsDiffText = '';
  if (roundNum > 1 && prevSnapRootDir && previousTriage?.rows?.length) {
    const prevFeatureDir = path.join(prevSnapRootDir, 'feature');
    const contractRelCandidates = ['qa-plan.md', 'spec.md', 'us-traceability.md'];
    const prevContracts = [];
    const currContracts = [];
    for (const rel of contractRelCandidates) {
      if (await fileExists(path.join(prevFeatureDir, rel))) prevContracts.push(rel);
      if (await fileExists(path.join(feature, rel))) currContracts.push(rel);
    }
    const prevScripts = (await snapshotFiles(path.join(prevFeatureDir, 'scripts')).catch(() => []))
      .map((rel) => path.posix.join('scripts', rel));
    const currScripts = (await snapshotFiles(path.join(feature, 'scripts')).catch(() => []))
      .map((rel) => path.posix.join('scripts', rel));
    const leftFeatureFiles = [...new Set([...prevScripts, ...prevContracts])].sort();
    const rightFeatureFiles = [...new Set([...currScripts, ...currContracts])].sort();
    if (leftFeatureFiles.length || rightFeatureFiles.length) {
      const scriptsDelta = await buildTreeDiff({
        repo: root,
        leftDir: prevFeatureDir,
        leftFiles: leftFeatureFiles,
        rightDir: feature,
        rightFiles: rightFeatureFiles,
      });
      featureScriptsDiffText = scriptsDelta.patches.join('\n');
    }
  }
  const deltaCheck = roundNum > 1 && previousTriage?.rows?.length
    ? await validateFixesInDelta({
        root,
        feature,
        roundNum,
        triageRows: previousTriage.rows,
        deltaDiffText: [deltaDiffText, featureScriptsDiffText].filter(Boolean).join('\n'),
        pendingIds: [...axesPlan.pendingCodeIds, ...axesPlan.pendingVerifyIds],
      })
    : { ok: true, problems: [], relocations: [] };
  if (!deltaCheck.ok) {
    throw typedError(
      'FIX_NOT_IN_DELTA',
      `r${roundNum} 打包前检测到未在相邻快照 delta.diff 对应旧侧窗口改动的修复项：\n- ${deltaCheck.problems.join('\n- ')}`,
    );
  }

  const specRefs = await collectSpecContextRefs(root, feature);
  const units = parsedChecklist?.reviewUnits ?? [];
  const inheritedUnits = units.filter((unit) => unit.verificationStatus === 'inherited').length;
  const reviewUnits = { total: units.length, inherited: inheritedUnits, verified: inheritedUnits };
  const dispatchedAt = new Date().toISOString();
  const previousCompleted = Object.values(previous?.axes ?? {})
    .map((item) => Date.parse(item?.completedAt ?? ''))
    .filter(Number.isFinite);
  const repairAndWaitMs = previous?.round === round && Number.isInteger(previous.repairAndWaitMs)
    ? previous.repairAndWaitMs
    : previousCompleted.length
      ? Math.max(0, Date.parse(packagedAt) - Math.max(...previousCompleted))
      : 0;
  const manifest = {
    version: 2,
    base: scope.base,
    scope: expectedScopes,
    fromBase,
    changedFiles,
    renames,
    unreviewed,
    outOfScope,
    preexisting,
    treeDigest,
    qaArtifactsDigest,
    packagedAt,
    package: `${QA_DIR}/review-package.diff`,
    ...(deltaDiffRel ? { deltaPackage: deltaDiffRel } : {}),
    ...(deltaCheck.relocations.length ? { relocations: deltaCheck.relocations } : {}),
    requiredAxes: axesPlan.requiredAxes,
    initialReviewAxes: axesPlan.initialReviewAxes,
    pendingCodeIds: axesPlan.pendingCodeIds,
    pendingVerifyIds: axesPlan.pendingVerifyIds,
    contextBundle: {
      assertionSlices: assertionSlicesRel,
      symbolIndex: symbolIndexRel,
      verifyMachineFacts: verifyMachineFactsRel,
      codePacket: CODE_PACKET_FILE,
    },
    dispatchBundle: null,
    snapshotDir: snapshotDirRel,
    snapshotManifest: path.posix.join(snapshotDirRel, 'manifest.json'),
    nonce,
    round,
    snapshotHash: null,
    dispatchedAt,
    diffBytes: Buffer.byteLength(diffText),
    reviewUnits,
    repairAndWaitMs,
    ...(roundNum > MAX_AUTO_REVIEW_ROUND && approvalReason
      ? { manualRoundApproval: { reason: approvalReason, recordedAt: packagedAt } }
      : {}),
    terminalState: 'collected',
    errorClass: null,
    axes: {},
  };
  const coverageMatch = planText.match(/^QA Review Coverage:\s*2\s*$/m);
  if (coverageMatch) {
    if (!await fileExists(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE))) {
      throw new Error(`MISSING_SPEC_REVIEW_CHECKLIST：计划声明 QA Review Coverage: 2，但缺少 ${SPEC_REVIEW_CHECKLIST_FILE}；请先经 qa-check acceptance 生成`);
    }
    manifest.specReviewChecklist = {
      version: SPEC_REVIEW_CHECKLIST_V2,
      path: SPEC_REVIEW_CHECKLIST_FILE,
      skeleton: SPEC_REVIEW_SKELETON_FILE,
    };
  }

  const briefText = buildReviewBrief({
    round,
    treeDigest,
    manifest,
    deltaDiffRel,
    reservedIds: historical.allIds,
    specRefs,
  });
  await writeFile(path.join(feature, QA_DIR, 'review-brief.md'), briefText);

  const [specText, traceText, symbolIndexText] = await Promise.all([
    readFile(path.join(feature, 'spec.md'), 'utf8').catch(() => ''),
    readFile(path.join(feature, US_TRACEABILITY_FILE), 'utf8').catch(() => ''),
    readFile(path.join(feature, symbolIndexRel), 'utf8').catch(() => ''),
  ]);
  const codeInitialReview = axesPlan.initialReviewAxes.includes('code');
  const codePreview = buildCodeDispatchPreview({
    featureRel,
    round,
    nonce,
    treeDigest,
    snapshotDirRel,
    deltaDiffRel,
    required: axesPlan.requiredAxes.includes('code'),
    isInitialReview: codeInitialReview,
    pendingIds: axesPlan.pendingCodeIds,
    nextId: historical.nextIds.C,
    reservedIds: historical.allIds,
    specRefs,
    relocations: deltaCheck.relocations,
  });
  const codePacket = await buildCodePushPacket({
    root,
    feature,
    round,
    roundNum,
    isInitialReview: codeInitialReview,
    briefText,
    specText,
    traceText,
    symbolIndexText,
    codeSkeletonText: codePreview.codeSkeletonText,
    fullDiffText: diffText,
    deltaDiffText,
    dispatchMeta: codePreview.dispatchMeta,
    specRefs,
    pendingCodeIds: axesPlan.pendingCodeIds,
  });

  const dispatchBundle = await buildDispatchBundle({
    root,
    feature,
    featureRel,
    round,
    nonce,
    treeDigest,
    snapshotDirRel,
    deltaDiffRel,
    requiredAxes: axesPlan.requiredAxes,
    initialReviewAxes: axesPlan.initialReviewAxes,
    pendingCodeIds: axesPlan.pendingCodeIds,
    pendingVerifyIds: axesPlan.pendingVerifyIds,
    nextIds: historical.nextIds,
    reservedIds: historical.allIds,
    checklist: parsedChecklist,
    specRefs,
    relocations: deltaCheck.relocations,
    codePacketRel: codePacket.packetRel,
    verifyFactsRel: verifyMachineFactsRel,
    codeClosureSummaryLines: codePacket.closureSummaryLines,
  });

  // 生成当轮不可变快照（覆盖代码、全套数据包、派发包与骨架）
  const snapshot = await createRoundSnapshot({
    root,
    feature,
    round,
    expectedScopes,
    treeDigest,
    qaArtifactsDigest,
    extraFeatureFiles: dispatchBundle.files,
  });

  manifest.dispatchBundle = {
    dispatchDir: dispatchBundle.dispatchDir,
    codeDispatch: dispatchBundle.codeDispatch,
    verifyDispatch: dispatchBundle.verifyDispatch,
    codeResume: dispatchBundle.codeResume,
    verifyResume: dispatchBundle.verifyResume,
    codeSkeleton: dispatchBundle.codeSkeleton,
    verifySkeleton: dispatchBundle.verifySkeleton,
  };
  manifest.snapshotDir = snapshot.snapshotDirRel;
  manifest.snapshotManifest = snapshot.manifestRel;
  manifest.snapshotHash = snapshot.snapshotHash;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const challenge = {
    schemaVersion: 1,
    feature: featureRelative(root, feature),
    round,
    nonce,
    treeDigest,
    qaArtifactsDigest,
    packagedAt,
    snapshotDir: snapshot.snapshotDirRel,
    snapshotHash: snapshot.snapshotHash,
    dispatchedAt,
    diffBytes: manifest.diffBytes,
    requiredAxes: axesPlan.requiredAxes,
    initialReviewAxes: axesPlan.initialReviewAxes,
    reviewUnits,
    repairAndWaitMs,
    ...(roundNum > MAX_AUTO_REVIEW_ROUND && approvalReason
      ? { manualRoundApproval: { reason: approvalReason, recordedAt: packagedAt } }
      : {}),
    axes: {},
    reservedIds: historical.allIds,
    nextIds: historical.nextIds,
  };
  await writeFile(path.join(feature, QA_DIR, CHALLENGE_FILE), `${JSON.stringify(challenge, null, 2)}\n`);

  console.log(`审查包已生成：${changedFiles.length} 个变更文件（Rename 折叠 ${renames.length} 个），${unreviewed.length} 个未审查文件，${outOfScope.length} 个范围外改动，${preexisting.length} 个开工前已有改动；tree ${treeDigest.slice(0, 12)}。`);
  console.log(`审查 challenge 已生成：${round}，nonce ${challenge.nonce}；快照 ${snapshot.snapshotDirRel}；子代理写原文后用 review-package seal 封存。`);
  for (const item of outOfScope) console.log(`范围外改动：${item.path}（${item.reason}）`);
  if (outOfScope.length) {
    console.log(`属于本任务 → add 后重新 collect；不属于本任务（用户或其他进程的改动）→ 在 review-report 的 ## 范围说明 逐个写明来源；不要修改 ${QA_DIR}/scope.json`);
  }
  for (const item of unreviewed) console.log(`未审查文件：${item.path}（${item.reason}）`);
  for (const relative of preexisting) console.log(`开工时范围内已有改动且未 add：${relative}`);
}
