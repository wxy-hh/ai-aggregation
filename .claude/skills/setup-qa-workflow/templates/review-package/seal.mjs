import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  REREVIEW_STATUS_PATTERN,
  SPEC_REVIEW_CHECKLIST_FILE,
  SPEC_REVIEW_CHECKLIST_V2,
  countOptionalSuggestions,
  normalizeCoverageVerdict,
  parseFindingDefinitions,
  parseSpecReviewChecklist,
  parseSpecReviewCoverage,
  validateReviewReportForSeal,
} from '../qa-spec-review.mjs';
import {
  CHALLENGE_FILE,
  FINDING_PREFIXES,
  QA_DIR,
  RECEIPT_SUFFIX,
  REVIEW_DIR,
  REVIEWER_EDITABLE_CODES,
  SUPPORTED_REVIEW_AXES,
  computeTreeDigest,
  computeWallClockMs,
  featureRelative,
  fileExists,
  formatReceiptLine,
  normalizeRound,
  observabilityErrorClass,
  pathInfo,
  readChallenge,
  readScope,
  resolveFeature,
  reviewReportFileName,
  scanHistoricalFindingIds,
  sha256,
  typedError,
  writeAxisMetrics,
} from './core.mjs';

/** seal 的命名参数；--dry-run 为无值布尔开关，不接受位置参数 */
export function parseSealFlags(args) {
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) throw new Error(`seal 不接受位置参数：${arg}`);
    const name = arg.slice(2);
    if (name === 'dry-run') {
      flags['dry-run'] = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`seal 参数 ${arg} 缺少值`);
    flags[name] = value;
    index += 1;
  }
  return flags;
}

export function normalizePendingIds(value) {
  // 保留子代理实际收到的顺序，只做去空与去重
  return [...new Set(String(value).split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean))];
}

/** 瞬时校验当轮 requiredAxes 是否均已完成匹配 nonce 的 seal，未齐备则抛 AXES_NOT_READY */
export async function assertRequiredAxesReady(feature, { expectedRound = null } = {}) {
  let challenge;
  try {
    challenge = await readChallenge(feature);
  } catch (error) {
    throw typedError('AXES_NOT_READY', `缺少有效 ${QA_DIR}/${CHALLENGE_FILE}：${error.message}`);
  }
  const round = normalizeRound(challenge.round);
  if (expectedRound !== null && expectedRound !== undefined) {
    const requestedRound = normalizeRound(expectedRound);
    if (requestedRound !== round) {
      throw typedError('AXES_NOT_READY', `请求校验轮次 ${requestedRound} 与当前 challenge 轮次 ${round} 不一致。`);
    }
  }
  const requiredAxes = Array.isArray(challenge.requiredAxes) && challenge.requiredAxes.length
    ? challenge.requiredAxes
    : ['code', 'verify'];
  const roundNum = Number(round.slice(1));
  const pending = [];
  for (const axis of requiredAxes) {
    const receiptRel = `${REVIEW_DIR}/${reviewReportFileName(roundNum, axis).replace(/\.md$/, RECEIPT_SUFFIX)}`;
    const absReceipt = path.join(feature, receiptRel);
    const raw = await readFile(absReceipt, 'utf8').catch(() => null);
    if (raw === null) {
      pending.push(`${axis}（缺少凭据 ${receiptRel}）`);
      continue;
    }
    let receipt = null;
    try {
      receipt = JSON.parse(raw);
    } catch {
      pending.push(`${axis}（凭据 JSON 解析失败）`);
      continue;
    }
    if (!receipt || receipt.nonce !== challenge.nonce || receipt.round !== challenge.round || receipt.axis !== axis) {
      pending.push(`${axis}（凭据 nonce/轮次与当前 challenge 不匹配）`);
    }
  }
  if (pending.length) {
    throw typedError('AXES_NOT_READY', `尚有必审轴未完成有效封存：${pending.join('；')}。`);
  }
  return { round: challenge.round, requiredAxes };
}

/** 校验请求的审查轴是否属于当前 challenge 的必审轴（requiredAxes） */
function assertAxisRequired(challenge, axis, actionLabel) {
  const requiredAxes = Array.isArray(challenge?.requiredAxes) && challenge.requiredAxes.length
    ? challenge.requiredAxes
    : ['code', 'verify'];
  if (!requiredAxes.includes(axis)) {
    throw typedError(
      'AXIS_NOT_REQUIRED',
      `${actionLabel} 拒绝非必审轴 ${axis}：当前 ${challenge.round} 的 requiredAxes 仅为 ${requiredAxes.join('、')}。`,
    );
  }
}

/** 评估当前轮次全部必审轴封存后是否已零阻断收敛 */
export async function evaluateReviewConvergence(feature) {
  let challenge;
  try {
    challenge = await readChallenge(feature);
  } catch {
    return { converged: false, round: null, unresolvedIds: [] };
  }
  const round = normalizeRound(challenge.round);
  const roundNum = Number(round.slice(1));
  const historical = await scanHistoricalFindingIds(feature, { upToRound: roundNum + 1 });
  const unresolvedIds = [];
  for (const record of historical.records.values()) {
    if (record.firstRound >= roundNum) {
      unresolvedIds.push(record.id);
      continue;
    }
    const priorRevs = record.occurrences.filter((occ) => occ.round > record.firstRound && occ.round <= roundNum);
    const latestRevRound = priorRevs.length ? Math.max(...priorRevs.map((occ) => occ.round)) : 0;
    const latestRevs = latestRevRound ? priorRevs.filter((occ) => occ.round === latestRevRound) : [];
    const settled = latestRevs.some((occ) => {
      const plainLine = String(occ.line ?? '').replace(/[*_`]+/g, '');
      return /(?:^|\s|\])(?:已修|改档成立)(?=$|[\s：:，,。.;；(（)）])/.test(plainLine);
    }) && !latestRevs.some((occ) => {
      const plainLine = String(occ.line ?? '').replace(/[*_`]+/g, '');
      return /(?:^|\s|\])(?:未修|修错|改档不成立)(?=$|[\s：:，,。.;；(（)）])/.test(plainLine);
    });
    if (!settled) unresolvedIds.push(record.id);
  }
  return { converged: unresolvedIds.length === 0, round, unresolvedIds };
}

/** CLI check-ready 入口：全部 requiredAxes 封存就绪返回 0，否则以非零退出 */
export async function checkReady(repo, argument, args = []) {
  const { feature } = await resolveFeature(repo, argument);
  const flags = parseSealFlags(args);
  const { round, requiredAxes } = await assertRequiredAxesReady(feature, {
    expectedRound: flags.round ?? null,
  });
  console.log(`AXES_READY：${round} 必审轴（${requiredAxes.join('、')}）均已完成封存。`);
  const convergence = await evaluateReviewConvergence(feature);
  if (convergence.converged) {
    console.log(`REVIEW_CONVERGED：${round} 必审轴均已封存且零未决阻断项；冻结代码直进阶段 7 交付验证（可选建议仅归档交付摘要）。`);
  }
}

/** CLI record-dispatch 入口：记录某轴派发尝试并标记前序未闭环尝试为 superseded */
export async function recordDispatch(repo, argument, args) {
  const { feature } = await resolveFeature(repo, argument);
  const flags = parseSealFlags(args);
  const axis = flags.axis;
  if (!SUPPORTED_REVIEW_AXES.has(axis)) {
    throw typedError('PACKAGE_INVALID', `record-dispatch 的 --axis 只能是 code 或 verify，当前为 ${axis ?? '空'}`);
  }
  const [challenge, manifest] = await Promise.all([
    readChallenge(feature),
    readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8').then(JSON.parse, () => null),
  ]);
  if (!manifest) throw typedError('PACKAGE_INVALID', `缺少 ${QA_DIR}/review-package.json；请先运行 collect`);
  assertAxisRequired(challenge, axis, 'record-dispatch');
  if (flags.round && normalizeRound(flags.round) !== challenge.round) {
    throw typedError('PACKAGE_INVALID', `record-dispatch 的轮次 ${flags.round} 与当前 challenge（${challenge.round}）不一致`);
  }
  const now = new Date().toISOString();
  const existing = challenge.axes?.[axis] ?? {};
  const priorAttempts = Array.isArray(existing.attempts) ? existing.attempts : [];
  const attempts = priorAttempts.map((item) => (
    item && item.terminalState == null
      ? { ...item, terminalState: 'superseded', supersededAt: now }
      : item
  ));
  attempts.push({ dispatchedAt: now, terminalState: null });
  await writeAxisMetrics(feature, challenge, manifest, axis, {
    dispatchedAt: existing.dispatchedAt ?? now,
    lastDispatchedAt: now,
    attempts,
  });
  console.log(`已记录派发：${challenge.round}/${axis}（第 ${attempts.length} 次尝试，${now}）。`);
}

/** CLI record-resume 入口：单轴每轮硬上限 1 次受控续传并指向固定续传模板 */
export async function recordResume(repo, argument, args) {
  const { feature } = await resolveFeature(repo, argument);
  const flags = parseSealFlags(args);
  const axis = flags.axis;
  if (!SUPPORTED_REVIEW_AXES.has(axis)) {
    throw typedError('PACKAGE_INVALID', `record-resume 的 --axis 只能是 code 或 verify，当前为 ${axis ?? '空'}`);
  }
  const [challenge, manifest] = await Promise.all([
    readChallenge(feature),
    readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8').then(JSON.parse, () => null),
  ]);
  if (!manifest) throw typedError('PACKAGE_INVALID', `缺少 ${QA_DIR}/review-package.json；请先运行 collect`);
  assertAxisRequired(challenge, axis, 'record-resume');
  if (flags.round && normalizeRound(flags.round) !== challenge.round) {
    throw typedError('PACKAGE_INVALID', `record-resume 的轮次 ${flags.round} 与当前 challenge（${challenge.round}）不一致`);
  }
  const roundNum = Number(challenge.round.slice(1));
  const receiptRel = `${REVIEW_DIR}/${reviewReportFileName(roundNum, axis).replace(/\.md$/, RECEIPT_SUFFIX)}`;
  const existingReceipt = await readFile(path.join(feature, receiptRel), 'utf8').then(JSON.parse, () => null);
  if (existingReceipt && existingReceipt.nonce === challenge.nonce) {
    throw typedError('PACKAGE_INVALID', `该轴（${challenge.round}/${axis}）已完成匹配 nonce 的封存，无需续传`);
  }
  const existing = challenge.axes?.[axis] ?? {};
  if ((existing.resumeCount ?? 0) >= 1 || Boolean(existing.resumedAt)) {
    throw typedError('RESUME_LIMIT_EXCEEDED', `单轴每轮最多受控续传 1 次（${challenge.round}/${axis} 已达上限）`);
  }
  const now = new Date().toISOString();
  await writeAxisMetrics(feature, challenge, manifest, axis, {
    resumedAt: now,
    resumeCount: 1,
  });
  const templateRel = `${QA_DIR}/review-dispatch/${challenge.round}-${axis}-resume.md`;
  console.log(`已记录受控续传：${challenge.round}/${axis}（${now}）；请发送固定模板 ${templateRel}。`);
}

export async function recordSealFailure(feature, args, error) {
  if (args.includes('--dry-run')) return;
  let flags;
  let axis;
  try {
    flags = parseSealFlags(args);
    axis = flags.axis;
  } catch {
    return;
  }
  if (!SUPPORTED_REVIEW_AXES.has(axis)) return;
  const [challenge, manifest] = await Promise.all([
    readFile(path.join(feature, QA_DIR, CHALLENGE_FILE), 'utf8').then(JSON.parse, () => null),
    readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8').then(JSON.parse, () => null),
  ]);
  if (!challenge || !manifest) return;
  if (challenge.axes?.[axis]?.terminalState === 'returned') return;
  const round = normalizeRound(flags.round);
  const fileName = reviewReportFileName(Number(round.slice(1)), axis);
  const receipt = path.join(feature, REVIEW_DIR, fileName.replace(/\.md$/, RECEIPT_SUFFIX));
  if (await fileExists(receipt)) return;
  const completedAt = new Date().toISOString();
  const axisEntry = challenge.axes?.[axis] ?? {};
  const dispatchedAt = axisEntry.dispatchedAt ?? challenge.dispatchedAt ?? challenge.packagedAt;
  const lastDispatchedAt = axisEntry.lastDispatchedAt ?? dispatchedAt;
  const wallClockMs = computeWallClockMs(dispatchedAt, completedAt);
  const effectiveWallClockMs = computeWallClockMs(lastDispatchedAt, completedAt);
  const patch = {
    startedAt: axisEntry.startedAt ?? completedAt,
    completedAt,
    wallClockMs,
    effectiveWallClockMs,
    terminalState: 'failed',
    errorClass: observabilityErrorClass(error),
  };
  if (Array.isArray(axisEntry.attempts) && axisEntry.attempts.length) {
    const attempts = [...axisEntry.attempts];
    const lastIdx = attempts.findLastIndex((item) => item && item.terminalState == null);
    if (lastIdx >= 0) {
      attempts[lastIdx] = { ...attempts[lastIdx], terminalState: 'failed', completedAt };
    }
    patch.attempts = attempts;
  }
  await writeAxisMetrics(feature, challenge, manifest, axis, patch);
}

/** 子代理自写原文后封存：校验 challenge 并把最小凭据写到同名 .source.json */
export async function sealReview(repo, argument, args) {
  const { root, feature } = await resolveFeature(repo, argument);
  const flags = parseSealFlags(args);
  const dryRun = Boolean(flags['dry-run']);
  const round = normalizeRound(flags.round);
  const roundNum = Number(round.slice(1));
  const axis = flags.axis;
  if (!SUPPORTED_REVIEW_AXES.has(axis)) {
    throw typedError('PACKAGE_INVALID', `seal 的 --axis 只能是 code 或 verify，当前为 ${axis ?? '空'}`);
  }
  const fileName = reviewReportFileName(roundNum, axis);
  const requested = path.posix.normalize(String(flags.file ?? '').replaceAll(path.sep, '/'));
  const reportPath = `${REVIEW_DIR}/${fileName}`;
  if (requested !== reportPath) {
    throw typedError('PACKAGE_INVALID', `seal 只接受本轮本轴原文路径：${reportPath}（收到 ${flags.file ?? '空'}）`);
  }
  const reviewerKind = flags['reviewer-kind'];
  if (reviewerKind !== 'subagent' && reviewerKind !== 'external-session') {
    throw typedError('PACKAGE_INVALID', 'seal 的 --reviewer-kind 只能是 subagent 或 external-session');
  }
  if (!flags.host?.trim()) throw typedError('PACKAGE_INVALID', 'seal 需要非空的 --host');

  const report = path.join(feature, reportPath);
  const info = await pathInfo(report);
  if (!info?.isFile() || info.size === 0) {
    throw typedError('REVIEWER_EDITABLE', `原文不存在或为空：${reportPath}；请先写入完整审查内容再 seal`);
  }
  let challenge;
  try {
    challenge = await readChallenge(feature);
  } catch (error) {
    throw typedError('PACKAGE_INVALID', error.message);
  }
  if (challenge.round !== round) {
    throw typedError('PACKAGE_INVALID', `challenge 的轮次是 ${challenge.round}，与 seal 的 ${round} 不一致；请用当前轮次或重新 collect`);
  }
  assertAxisRequired(challenge, axis, 'seal');
  const requestedNonce = String(flags.nonce ?? '').trim();
  if (!requestedNonce) {
    throw typedError('PACKAGE_INVALID', 'seal 必须提供 --nonce 参数，请从派发包或 _qa/review-challenge.json 复制当前 nonce');
  }
  if (requestedNonce !== challenge.nonce) {
    throw typedError('PACKAGE_INVALID', `seal 的 --nonce（${requestedNonce}）与当前 challenge nonce（${challenge.nonce}）不一致；请按最新审查包派发指令重新封存`);
  }
  if (challenge.feature !== featureRelative(root, feature)) {
    throw typedError('PACKAGE_INVALID', `challenge 的特性路径 ${challenge.feature} 与当前特性不一致；请重新 collect`);
  }
  // challenge 必须与当前审查包 manifest 绑定，防止手改或跨轮次复用
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8'));
  } catch {
    throw typedError('PACKAGE_INVALID', `缺少 ${QA_DIR}/review-package.json；请先运行 collect`);
  }
  if (challenge.treeDigest !== manifest.treeDigest) {
    throw typedError('PACKAGE_INVALID', 'challenge 的 treeDigest 与当前审查包不一致；请重新 collect');
  }
  if (challenge.packagedAt !== manifest.packagedAt) {
    throw typedError('PACKAGE_INVALID', 'challenge 的 packagedAt 与当前审查包不一致；请重新 collect');
  }

  const receiptPath = `${REVIEW_DIR}/${fileName.replace(/\.md$/, RECEIPT_SUFFIX)}`;
  const absoluteReceipt = path.join(feature, receiptPath);
  if (await fileExists(absoluteReceipt)) {
    const existing = await readFile(absoluteReceipt, 'utf8').then(JSON.parse, () => null);
    const nonceNote = existing?.nonce && existing.nonce !== challenge.nonce ? '，且 nonce 与当前 challenge 不一致' : '';
    throw typedError('PACKAGE_INVALID', `凭据已存在：${receiptPath}${nonceNote}；seal 拒绝覆盖，需要修正请按新轮次重新审查`);
  }

  const startedAt = new Date().toISOString();
  const attempt = dryRun
    ? {
        dispatchedAt: challenge.dispatchedAt ?? challenge.packagedAt,
        startedAt,
        sealAttempts: 0,
        ...(challenge.axes?.[axis] ?? {}),
      }
    : await writeAxisMetrics(feature, challenge, manifest, axis, {
        startedAt: challenge.axes?.[axis]?.startedAt ?? startedAt,
        terminalState: 'sealing',
        errorClass: null,
        sealAttempts: (challenge.axes?.[axis]?.sealAttempts ?? 0) + 1,
      });

  const content = await readFile(report);
  const markdownText = content.toString('utf8');
  const hash = sha256(content);
  const pendingIds = flags['pending-ids'] ? normalizePendingIds(flags['pending-ids']) : [];

  // 检查跨轮次编号碰撞：历史轮次已登记的编号不能在后续轮次作为新发现重新起号
  const historical = await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  const collisions = [];
  for (const finding of parseFindingDefinitions(markdownText)) {
    if (historical.records.has(finding.id) && !REREVIEW_STATUS_PATTERN.test(finding.line)) {
      collisions.push(`${finding.id}（首次出现于 r${historical.records.get(finding.id).firstRound}）`);
    }
  }
  if (collisions.length) {
    const suggested = FINDING_PREFIXES.map((p) => `${p}→${challenge.nextIds?.[p] ?? historical.nextIds[p]}`).join('、');
    throw typedError(
      'REVIEWER_EDITABLE',
      `[FINDING_ID_COLLISION] 原文复用了历史轮次已登记编号且未标明复审状态：${[...new Set(collisions)].join('、')}；可用新起号起点：${suggested}`,
    );
  }

  // 解析当轮快照根目录（存在时 seal 仅针对快照核对源码谓词）
  const snapshotRel = challenge.snapshotDir ?? manifest.snapshotDir;
  const snapshotRoot = snapshotRel && (await pathInfo(path.join(feature, snapshotRel)))?.isDirectory()
    ? path.join(feature, snapshotRel)
    : null;

  let checklist = null;
  if (axis === 'verify' && manifest.specReviewChecklist) {
    try {
      const snapshotChecklistPath = snapshotRoot
        ? path.join(snapshotRoot, 'feature', SPEC_REVIEW_CHECKLIST_FILE)
        : null;
      const checklistRaw = snapshotChecklistPath && await fileExists(snapshotChecklistPath)
        ? await readFile(snapshotChecklistPath, 'utf8')
        : await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8');
      checklist = parseSpecReviewChecklist(checklistRaw);
    } catch (error) {
      throw typedError('PACKAGE_INVALID', `封存前无法读取 Spec 审查清单：${error.message}`);
    }
  }
  const validation = await validateReviewReportForSeal({
    root,
    featureDir: feature,
    axis,
    markdown: markdownText,
    pendingIds,
    reservedIds: historical.allIds,
    checklist,
    snapshotRoot,
  });
  if (!validation.ok) {
    const hasPackageIssue = validation.issues.some((item) => !REVIEWER_EDITABLE_CODES.has(item.code));
    const category = hasPackageIssue ? 'PACKAGE_INVALID' : 'REVIEWER_EDITABLE';
    const details = validation.issues
      .map((item) => `[${item.code}] ${item.message}${item.hint ? `（建议：${item.hint}）` : ''}`)
      .join('\n');
    throw typedError(
      category,
      `封存前审查原文校验未通过，拒绝生成 ${receiptPath}（可直接修正 ${reportPath} 后重新 seal）：\n${details}`,
    );
  }
  const optionalSuggestionCount = countOptionalSuggestions(markdownText);
  if (optionalSuggestionCount > 3) {
    console.error(`[WARN][OPTIONAL_SUGGESTIONS_LIMIT] ${reportPath} 的「## 可选建议（不阻断）」包含 ${optionalSuggestionCount} 条，超过上限 3 条（不阻断封存，建议精简至 ≤3 条）。`);
  }
  if (dryRun) {
    console.log(`[dry-run] 校验通过：${reportPath}（未写入凭据，未变更 sealAttempts）。`);
    return;
  }

  let reviewUnits = manifest.reviewUnits ?? { total: 0, inherited: 0, verified: 0 };
  if (axis === 'verify' && checklist?.reviewUnits) {
    const coverage = parseSpecReviewCoverage(markdownText, { version: SPEC_REVIEW_CHECKLIST_V2 });
    const verifiedIds = new Set(
      coverage.rows.filter((item) => normalizeCoverageVerdict(item.verdict) === '已核实' && normalizeCoverageVerdict(item.change) !== '变更不成立').flatMap((item) => item.ids),
    );
    const inherited = checklist.reviewUnits.filter((unit) => unit.verificationStatus === 'inherited').length;
    const verified = checklist.reviewUnits.filter((unit) =>
      unit.verificationStatus === 'inherited' || (unit.rowIds ?? []).every((id) => verifiedIds.has(id)),
    ).length;
    reviewUnits = { total: checklist.reviewUnits.length, inherited, verified };
  }

  // 检测封存时 live 工作区是否相对当轮快照发生漂移
  const scope = await readScope(feature).catch(() => null);
  const liveTree = scope ? await computeTreeDigest(root, scope.scopes) : null;
  const liveDriftDetected = Boolean(liveTree && liveTree !== challenge.treeDigest);
  if (liveDriftDetected) {
    console.error('[WARN][SUPERSEDED] 封存期间 live 工作区相对当轮快照已发生漂移（liveDriftDetected=true）。');
  }

  const completedAt = new Date().toISOString();
  const wallClockMs = computeWallClockMs(attempt.dispatchedAt, completedAt);
  const effectiveWallClockMs = computeWallClockMs(attempt.lastDispatchedAt ?? attempt.dispatchedAt, completedAt);
  const receipt = {
    schemaVersion: 1,
    feature: featureRelative(root, feature),
    round,
    axis,
    nonce: challenge.nonce,
    reviewerKind,
    host: flags.host.trim(),
    reportPath,
    sha256: hash,
    // 该轴审查时的审查包摘要；供 qa-check 判断另一轴能否沿用同一 tree 的旧轮次
    treeDigest: challenge.treeDigest,
    snapshotHash: challenge.snapshotHash ?? manifest.snapshotHash,
    dispatchedAt: attempt.dispatchedAt,
    startedAt: attempt.startedAt,
    completedAt,
    wallClockMs,
    effectiveWallClockMs,
    liveDriftDetected,
    terminalState: 'returned',
    errorClass: null,
    sealAttempts: attempt.sealAttempts,
    diffBytes: manifest.diffBytes ?? 0,
    reviewUnits,
    repairAndWaitMs: manifest.repairAndWaitMs ?? 0,
  };
  if (typeof attempt.resumedAt === 'string') {
    receipt.resumedAt = attempt.resumedAt;
    receipt.resumeCount = attempt.resumeCount ?? 1;
  }
  if (pendingIds.length) receipt.pendingIds = pendingIds;
  await writeFile(absoluteReceipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });

  const metricsPatch = {
    completedAt,
    wallClockMs,
    effectiveWallClockMs,
    liveDriftDetected,
    terminalState: 'returned',
    errorClass: null,
  };
  if (Array.isArray(attempt.attempts) && attempt.attempts.length) {
    const attempts = [...attempt.attempts];
    const lastIdx = attempts.findLastIndex((item) => item && item.terminalState == null);
    if (lastIdx >= 0) {
      attempts[lastIdx] = { ...attempts[lastIdx], terminalState: 'returned', completedAt, effectiveWallClockMs };
    }
    metricsPatch.attempts = attempts;
  }
  await writeAxisMetrics(feature, challenge, manifest, axis, metricsPatch, reviewUnits);
  console.log(formatReceiptLine(challenge.nonce, hash));
}
