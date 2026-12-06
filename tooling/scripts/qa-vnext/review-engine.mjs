import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  QA_DIR,
  SCHEMA_VERSION,
  computeCodeTreeOid,
  computeQaTreeOid,
  computeReviewTreeOid,
  diffTreeOids,
  readScope,
  sha256,
} from './git-snapshot.mjs';
import {
  axisOfFinding,
  parseSpecDeliveryCommands,
  sealReviewJson,
  validateQaPlan,
  validateTriage,
} from './qa-state.mjs';
import { hasAstPredicateNearLine, loadHostTypeScript, runAstLint } from './ts-ast-lint.mjs';
import { parseRunLogV5 } from './verify-dag.mjs';

export const MAX_AUTO_REVIEW_ROUND = 2;
export const ROUND_STATE_FILE = path.posix.join(QA_DIR, 'round-state.json');

function isTestCodePath(rel) {
  return /(?:^|\/)(?:__tests__\/|.*\.(?:test|spec)\.[cm]?[jt]sx?$)/.test(rel);
}

function stripTestFilesFromDiff(fullPatch) {
  if (!fullPatch) return '';
  const sections = fullPatch.split(/(?=^diff --git )/m).filter(Boolean);
  return sections
    .filter((sec) => {
      const m = sec.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/m);
      if (!m) return true;
      return !isTestCodePath(m[1]) && !isTestCodePath(m[2]);
    })
    .join('');
}

async function readRoundStateOrNull(featureDir) {
  return readFile(path.join(featureDir, ROUND_STATE_FILE), 'utf8').then(JSON.parse, () => null);
}

async function writeRoundState(featureDir, state) {
  const target = path.join(featureDir, ROUND_STATE_FILE);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(state, null, 2)}\n`);
}

/** 计算 Verify 轴增量语义签名（忽略纯重跑换名 evidenceLogs 与 deliveries，捕捉断言/绑定/脚本/截图变化） */
async function computeVerifySignature(featureDir) {
  const parts = [];
  const plan = await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8').then(JSON.parse, () => null);
  if (plan) {
    const strippedExecs = (plan.executions ?? []).map(({ evidenceLogs: _logs, ...rest }) => rest);
    const { deliveries: _deliv, executions: _ex, ...restPlan } = plan;
    parts.push(`plan:${JSON.stringify({ ...restPlan, executions: strippedExecs })}`);
  }
  for (const subDir of ['scripts', 'screenshots']) {
    const absDir = path.join(featureDir, subDir);
    const entries = (await readdir(absDir, { recursive: true }).catch(() => [])).sort();
    for (const rel of entries) {
      const buf = await readFile(path.join(absDir, rel)).catch(() => null);
      if (buf) parts.push(`${subDir}/${rel}:${sha256(buf)}`);
    }
  }
  return sha256(parts.join('\n'));
}

async function scanCompletedAxes(featureDir, upToRound) {
  const reviewDir = path.join(featureDir, 'review');
  const entries = await readdir(reviewDir).catch(() => []);
  const completed = new Set();
  for (const name of entries) {
    const m = name.match(/^r(\d+)-(code|verify)\.source\.json$/);
    if (!m) continue;
    const r = Number(m[1]);
    if (r >= upToRound) continue;
    const receipt = await readFile(path.join(reviewDir, name), 'utf8').then(JSON.parse, () => null);
    if (!receipt || typeof receipt.sha256 !== 'string') continue;
    const jsonName = `r${r}-${m[2]}.json`;
    const raw = await readFile(path.join(reviewDir, jsonName), 'utf8').catch(() => null);
    if (raw !== null && sha256(raw) === receipt.sha256) {
      completed.add(m[2]);
    }
  }
  return completed;
}

async function scanHistoricalFindings(featureDir, upToRound) {
  const reviewDir = path.join(featureDir, 'review');
  const entries = (await readdir(reviewDir).catch(() => []))
    .filter((f) => /^r\d+-(?:code|verify)\.json$/.test(f))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const allIds = [];
  const seen = new Set();
  const maxNum = { C: 0, V: 0 };
  const latestStatus = new Map(); // id -> { status, round }

  for (const name of entries) {
    const m = name.match(/^r(\d+)-(code|verify)\.json$/);
    const roundNum = Number(m[1]);
    if (roundNum >= upToRound) continue;
    const doc = await readFile(path.join(reviewDir, name), 'utf8').then(JSON.parse, () => null);
    if (!doc) continue;
    const definedInThisDoc = new Set();
    for (const f of doc.findings ?? []) {
      const id = f?.id;
      if (!id) continue;
      definedInThisDoc.add(id);
      if (!seen.has(id)) {
        seen.add(id);
        allIds.push(id);
      }
      const pm = id.match(/^([CV])(\d+)$/);
      if (pm) maxNum[pm[1]] = Math.max(maxNum[pm[1]], Number(pm[2]));
      if (!latestStatus.has(id)) latestStatus.set(id, { status: '待修', round: roundNum, foundRound: roundNum });
    }
    // 禁止同轮自证：仅允许更新此前更早轮次已定义编号的状态
    for (const r of doc.rereviews ?? []) {
      if (!r?.id || definedInThisDoc.has(r.id)) continue;
      const prev = latestStatus.get(r.id);
      if (prev && prev.foundRound < roundNum) {
        latestStatus.set(r.id, { ...prev, status: r.status, round: roundNum });
      }
    }
  }

  return {
    allIds,
    latestStatus,
    nextIds: { C: `C${maxNum.C + 1}`, V: `V${maxNum.V + 1}` },
  };
}

/** 检查某轮次中哪些必审轴已具备匹配 nonce 与 sha256 的有效封存凭据 */
async function getValidSealedAxes(featureDir, state) {
  const sealed = [];
  const missing = [];
  for (const axis of state?.requiredAxes ?? []) {
    const receiptPath = path.join(featureDir, 'review', `${state.round}-${axis}.source.json`);
    const jsonPath = path.join(featureDir, 'review', `${state.round}-${axis}.json`);
    const receipt = await readFile(receiptPath, 'utf8').then(JSON.parse, () => null);
    const rawJson = await readFile(jsonPath, 'utf8').catch(() => null);
    const ok = Boolean(
      receipt
      && rawJson !== null
      && receipt.round === state.round
      && receipt.axis === axis
      && receipt.nonce === state.nonce
      && sha256(rawJson) === receipt.sha256,
    );
    if (ok) sealed.push(axis);
    else missing.push(axis);
  }
  return { sealed, missing };
}

/** 阶段 5→6 串行硬前置校验（决策 4-B）：禁止在阶段 5 失败或证据过期时抢跑 collect */
async function assertStage5Ready(featureDir, codeTreeOid) {
  const planRaw = await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8').catch(() => null);
  if (!planRaw) {
    throw new Error('PACKAGE_INVALID：缺少 qa-plan.json，阶段 5 尚未完成');
  }
  const plan = JSON.parse(planRaw);
  const checked = validateQaPlan(plan);
  if (!checked.ok) {
    throw new Error(`PACKAGE_INVALID：qa-plan.json 校验失败（${checked.issues.map((i) => i.code).join('、')}）`);
  }

  for (const ex of plan.executions) {
    if (ex.status === 'FAIL') {
      throw new Error(`PACKAGE_INVALID：阶段 5 存在 FAIL 断言（${ex.id}），严禁抢跑进入阶段 6`);
    }
    if (ex.status === 'PASS') {
      if (!ex.evidenceLogs?.length) {
        throw new Error(`PACKAGE_INVALID：${ex.id} 标为 PASS 但缺少证据日志`);
      }
      for (const logRel of ex.evidenceLogs) {
        const text = await readFile(path.join(featureDir, logRel), 'utf8').catch(() => null);
        const parsed = parseRunLogV5(text);
        if (!parsed?.complete || parsed.exit !== 0) {
          throw new Error(`PACKAGE_INVALID：${ex.id} 证据日志 ${logRel} 缺失、不完整或非 0 退出`);
        }
        // noRerunReason 仅豁免 codeTreeOid 过期，不得跳过日志存在性与 exit=0 校验
        if (!ex.noRerunReason && parsed.codeTreeOid !== codeTreeOid) {
          throw new Error(`PACKAGE_INVALID：${ex.id} 证据日志 ${logRel} 已过期（STALE_EVIDENCE）`);
        }
      }
    }
  }
  return plan;
}

/**
 * 阶段 6 打包：生成 40 字节双 OID 状态 _qa/round-state.json、全量/delta diff 与 Code-only Diff；
 * 严格执行阶段 5 门禁（4-B）、r2 自动上限与按轴增量路由。
 */
export async function collectRound(
  root,
  featureDir,
  { roundInput = null, skipLint = false, allowManualRound = false, humanApproval = '' } = {},
) {
  const prevState = await readRoundStateOrNull(featureDir);
  const scope = await readScope(featureDir);
  const [codeTreeOid, qaTreeOid, liveReviewOid] = await Promise.all([
    computeCodeTreeOid(root, scope.scopes),
    computeQaTreeOid(root, featureDir),
    computeReviewTreeOid(root, scope.scopes),
  ]);

  // 防轮次预算烧毁与同轮重跑死锁（S1-2）
  const prevSealed = prevState ? await getValidSealedAxes(featureDir, prevState) : { sealed: [], missing: [] };
  const normalizedInput = roundInput ? (roundInput.startsWith('r') ? roundInput : `r${roundInput}`) : null;
  let round;
  if (normalizedInput) {
    round = normalizedInput;
  } else if (!prevState) {
    round = 'r1';
  } else if (prevSealed.missing.length === 0) {
    round = `r${Number(prevState.round.slice(1)) + 1}`;
  } else if (prevSealed.sealed.length === 0) {
    // 当前轮次尚未产生任何封存凭据：同轮幂等重建，不烧毁下一轮预算
    round = prevState.round;
  } else {
    throw new Error(`PREV_ROUND_INCOMPLETE：轮次 ${prevState.round} 已有轴封存（${prevSealed.sealed.join('、')}）但尚未齐备（缺失：${prevSealed.missing.join('、')}），禁止自增推进或覆写`);
  }

  const roundNum = Number(round.slice(1));
  if (!Number.isInteger(roundNum) || roundNum < 1) throw new Error(`INVALID_ROUND：${round}`);

  // 同轮已封存时的幂等保护：未漂移直接复用原 state/nonce，已漂移拒绝覆写
  if (prevState && round === prevState.round && prevSealed.sealed.length > 0) {
    if (codeTreeOid === prevState.codeTreeOid && qaTreeOid === prevState.qaTreeOid) {
      const baseDiff = await diffTreeOids(root, scope.baseTreeOid, liveReviewOid);
      const deltaDiff = prevState.prevCodeTreeOid ? await diffTreeOids(root, prevState.prevCodeTreeOid, codeTreeOid) : null;
      return { state: prevState, baseDiff, deltaDiff, reused: true };
    }
    throw new Error(`ROUND_ALREADY_SEALED：轮次 ${round} 已有有效封存凭据且工作区已漂移，禁止同轮重封，请推进至下一轮`);
  }

  if (roundNum > MAX_AUTO_REVIEW_ROUND && !allowManualRound) {
    throw new Error(`WAITING_HUMAN：轮次 ${round} 超过自动复审上限（r${MAX_AUTO_REVIEW_ROUND}），请由人工裁决或传 --allow-manual-round --human-approval`);
  }
  if (roundNum > MAX_AUTO_REVIEW_ROUND && allowManualRound && !String(humanApproval ?? '').trim()) {
    throw new Error('HUMAN_APPROVAL_REQUIRED：追加人工复审轮次必须提供非空 --human-approval');
  }

  // 严守阶段 5→6 冻结屏障（决策 4-B）
  await assertStage5Ready(featureDir, codeTreeOid);

  const baseDiff = await diffTreeOids(root, scope.baseTreeOid, liveReviewOid);
  const prodFiles = baseDiff.changedFiles.filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !isTestCodePath(f));
  const testFiles = baseDiff.changedFiles.filter((f) => /\.[cm]?[jt]sx?$/.test(f) && isTestCodePath(f));

  if (!skipLint) {
    const lintRes = await runAstLint(root, featureDir, { prodFiles, testFiles });
    if (!lintRes.ok) {
      throw new Error(`LINT_FAILED：静态预检命中 ${lintRes.errors.length} 项 ERROR（${lintRes.errors.map((e) => e.code).join('、')}）`);
    }
  }

  const hist = await scanHistoricalFindings(featureDir, roundNum);
  const completedAxes = await scanCompletedAxes(featureDir, roundNum);
  const initialReviewAxes = roundNum === 1
    ? ['code', 'verify']
    : ['code', 'verify'].filter((a) => !completedAxes.has(a));

  const pendingIds = { code: [], verify: [] };
  for (const id of hist.allIds) {
    const st = hist.latestStatus.get(id)?.status;
    if (st === '已修' || st === '改档成立') continue;
    const ax = axisOfFinding(id);
    if (ax) pendingIds[ax].push(id);
  }

  // r2+ 打包前校验历史阻断发现均已完成分流登记（INCOMPLETE_TRIAGE）
  if (roundNum > 1 && hist.allIds.length > 0) {
    const triage = await readFile(path.join(featureDir, 'triage.json'), 'utf8').then(JSON.parse, () => null);
    const triageCheck = validateTriage(triage, { expectedFindingIds: hist.allIds });
    if (!triageCheck.ok) {
      throw new Error(`INCOMPLETE_TRIAGE：${triageCheck.issues.map((i) => `${i.code}: ${i.message}`).join('；')}`);
    }
  }

  const verifySignature = await computeVerifySignature(featureDir);
  let deltaDiff = null;
  let requiredAxes = ['code', 'verify'];
  if (roundNum > 1 && prevState?.codeTreeOid) {
    deltaDiff = await diffTreeOids(root, prevState.codeTreeOid, codeTreeOid);
    const hasCodeDelta = deltaDiff.changedFiles.some((f) => !isTestCodePath(f));
    const verifyArtifactsChanged = Boolean(prevState.verifySignature && prevState.verifySignature !== verifySignature);
    const hasVerifyDelta = deltaDiff.changedFiles.some((f) => isTestCodePath(f)) || verifyArtifactsChanged;
    const axes = new Set(initialReviewAxes);
    if (pendingIds.code.length > 0 || hasCodeDelta) axes.add('code');
    if (pendingIds.verify.length > 0 || hasVerifyDelta) axes.add('verify');
    requiredAxes = ['code', 'verify'].filter((a) => axes.has(a));
    if (!requiredAxes.length) requiredAxes = ['code', 'verify'];
  }

  const qaDir = path.join(featureDir, QA_DIR);
  await mkdir(qaDir, { recursive: true });
  await writeFile(path.join(qaDir, 'review-package.diff'), baseDiff.patch);
  await writeFile(path.join(qaDir, 'code-only.diff'), stripTestFilesFromDiff(baseDiff.patch));
  if (deltaDiff) {
    await writeFile(path.join(qaDir, 'review-package-delta.diff'), deltaDiff.patch);
  }

  // R-1：同轮未封存且双 OID 未漂移时复用原 nonce 与 axes，避免在途子代理因 nonce 失配无法封存
  const canReuseNonce = Boolean(
    prevState
    && round === prevState.round
    && prevSealed.sealed.length === 0
    && codeTreeOid === prevState.codeTreeOid
    && qaTreeOid === prevState.qaTreeOid
    && typeof prevState.nonce === 'string'
    && prevState.nonce.length > 0,
  );
  const state = {
    schemaVersion: SCHEMA_VERSION,
    feature: path.relative(root, featureDir).split(path.sep).join('/'),
    round,
    nonce: canReuseNonce ? prevState.nonce : randomUUID(),
    codeTreeOid,
    qaTreeOid,
    verifySignature,
    prevCodeTreeOid: prevState?.codeTreeOid ?? null,
    packagedAt: canReuseNonce ? prevState.packagedAt : new Date().toISOString(),
    requiredAxes,
    initialReviewAxes,
    pendingIds,
    reservedIds: hist.allIds,
    nextIds: hist.nextIds,
    ...(roundNum > MAX_AUTO_REVIEW_ROUND
      ? { manualRoundApproval: { reason: String(humanApproval).trim(), recordedAt: new Date().toISOString() } }
      : {}),
    axes: canReuseNonce ? (prevState.axes ?? {}) : {},
  };
  await writeRoundState(featureDir, state);
  return { state, baseDiff, deltaDiff, reused: canReuseNonce };
}

/** 派发前记录真实尝试时间并硬拦截非必审轴及已封存终态 */
export async function recordDispatch(featureDir, axis) {
  const state = await readRoundStateOrNull(featureDir);
  if (!state) throw new Error('MISSING_ROUND_STATE：请先运行 collect');
  if (!state.requiredAxes.includes(axis)) {
    throw new Error(`AXIS_NOT_REQUIRED：本轮（${state.round}）必审轴为 [${state.requiredAxes.join(', ')}]，禁止派发 ${axis}`);
  }
  const prev = state.axes[axis] ?? { sealAttempts: 0, resumeCount: 0 };
  if (prev.terminalState === 'returned') {
    throw new Error(`AXIS_ALREADY_RETURNED：${axis} 轴在 ${state.round} 已完成封存终态，禁止重复派发重置`);
  }
  state.axes[axis] = {
    ...prev,
    dispatchedAt: new Date().toISOString(),
    terminalState: 'dispatched',
    errorClass: null,
    liveDriftDetected: false,
  };
  await writeRoundState(featureDir, state);
  return state.axes[axis];
}

/** 受控单次续传（ADR-0070）：必须先 dispatch、硬上限 1 次，排除 INFRA_UNAVAILABLE 与已终态 */
export async function recordResume(featureDir, axis) {
  const state = await readRoundStateOrNull(featureDir);
  if (!state) throw new Error('MISSING_ROUND_STATE：请先运行 collect');
  if (!state.requiredAxes.includes(axis)) {
    throw new Error(`AXIS_NOT_REQUIRED：本轮（${state.round}）禁止续传非必审轴 ${axis}`);
  }
  const cur = state.axes[axis];
  if (!cur?.dispatchedAt) {
    throw new Error(`AXIS_NOT_DISPATCHED：${axis} 轴在 ${state.round} 尚未派发，禁止直接续传`);
  }
  if (cur.terminalState === 'returned') {
    throw new Error(`AXIS_ALREADY_RETURNED：${axis} 轴在 ${state.round} 已完成封存终态，禁止续传`);
  }
  if (cur.errorClass === 'INFRA_UNAVAILABLE') {
    throw new Error('WAITING_INFRA：基础设施错误禁止自动续传');
  }
  if ((cur.resumeCount ?? 0) >= 1) {
    throw new Error(`RESUME_LIMIT_EXCEEDED：${axis} 轴在 ${state.round} 已用尽 1 次受控续传上限`);
  }
  state.axes[axis] = {
    ...cur,
    resumeCount: (cur.resumeCount ?? 0) + 1,
    resumedAt: new Date().toISOString(),
  };
  await writeRoundState(featureDir, state);
  return state.axes[axis];
}

/** 带轮次状态联动与 AST 谓词校验的正式封存入口（CLI review seal 使用） */
export async function sealRoundAxis(
  root,
  featureDir,
  { axis, round, nonce, host = 'unknown', reviewerKind = 'subagent', fileRel },
) {
  const state = await readRoundStateOrNull(featureDir);
  if (!state) {
    return sealReviewJson(featureDir, { axis, round, nonce, host, reviewerKind, fileRel });
  }
  if (!state.requiredAxes.includes(axis)) {
    throw new Error(`AXIS_NOT_REQUIRED：本轮（${state.round}）禁止封存非必审轴 ${axis}`);
  }
  if (round !== state.round) {
    throw new Error(`ROUND_MISMATCH：--round（${round}）与当前 _qa/round-state.json 轮次（${state.round}）不一致`);
  }
  const expectedFileRel = `review/${state.round}-${axis}.json`;
  const normalizedFileRel = path.posix.normalize(String(fileRel ?? '').replaceAll('\\', '/'));
  if (normalizedFileRel !== expectedFileRel) {
    throw new Error(`INVALID_REVIEW_FILE_FOR_ROUND：--file 必须为 ${expectedFileRel}，收到：${fileRel}`);
  }
  if (nonce !== state.nonce) {
    throw new Error('NONCE_MISMATCH：--nonce 与当前 _qa/round-state.json 不匹配');
  }

  const cur = state.axes[axis] ?? { sealAttempts: 0, resumeCount: 0 };
  const attempts = (cur.sealAttempts ?? 0) + 1;

  try {
    // S1-3：Verify 轴首次完整审查时，必须 100% 覆盖 qa-plan.json 全部断言单元
    let requiredUnitRowIds = null;
    if (axis === 'verify' && (state.initialReviewAxes ?? []).includes('verify')) {
      const plan = await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8').then(JSON.parse, () => null);
      if (plan && Array.isArray(plan.executions)) {
        requiredUnitRowIds = plan.executions.map((e) => e.id).filter(Boolean);
      }
    }

    if (axis === 'verify' && root) {
      const ts = loadHostTypeScript(root);
      if (ts) {
        const doc = JSON.parse(await readFile(path.resolve(featureDir, normalizedFileRel), 'utf8'));
        for (const u of doc?.coverage?.units ?? []) {
          const cit = u?.citation;
          if (!cit?.path || !Number.isInteger(cit.line)) continue;
          const abs = cit.path.startsWith('scripts/')
            ? path.resolve(featureDir, cit.path)
            : path.resolve(root, cit.path);
          const src = await readFile(abs, 'utf8').catch(() => null);
          if (src === null || !hasAstPredicateNearLine(ts, cit.path, src, cit.line)) {
            throw new Error(`REVIEWER_EDITABLE：SPEC_REVIEW_SOURCE_INVALID: ${cit.path}:${cit.line} 未命中 AST 断言谓词（禁止 :1 敷衍）`);
          }
        }
      }
    }

    const sealed = await sealReviewJson(featureDir, {
      axis,
      round,
      nonce,
      host,
      reviewerKind,
      fileRel: normalizedFileRel,
      knownIds: state.reservedIds ?? [],
      pendingIds: state.pendingIds?.[axis] ?? [],
      nextIds: state.nextIds ?? null,
      requiredUnitRowIds,
      codeTreeOid: state.codeTreeOid,
      qaTreeOid: state.qaTreeOid,
    });

    const scope = await readScope(featureDir).catch(() => null);
    const liveCodeOid = scope && root ? await computeCodeTreeOid(root, scope.scopes) : state.codeTreeOid;
    const liveQaOid = root ? await computeQaTreeOid(root, featureDir) : state.qaTreeOid;
    const dispatchedMs = Date.parse(cur.dispatchedAt ?? state.packagedAt);
    const completedMs = Date.parse(sealed.receipt.completedAt);
    state.axes[axis] = {
      ...cur,
      sealAttempts: attempts,
      completedAt: sealed.receipt.completedAt,
      wallClockMs: Number.isFinite(dispatchedMs) && Number.isFinite(completedMs) ? Math.max(0, completedMs - dispatchedMs) : 0,
      terminalState: 'returned',
      errorClass: null,
      liveDriftDetected: liveCodeOid !== state.codeTreeOid || liveQaOid !== state.qaTreeOid,
    };
    await writeRoundState(featureDir, state);
    return sealed;
  } catch (error) {
    const msg = String(error?.message ?? '');
    state.axes[axis] = {
      ...cur,
      sealAttempts: attempts,
      terminalState: 'failed',
      errorClass: msg.startsWith('REVIEWER_EDITABLE') ? 'REVIEWER_EDITABLE' : 'PACKAGE_INVALID',
    };
    await writeRoundState(featureDir, state).catch(() => {});
    throw error;
  }
}

/** 双轴终态屏障检查：校验全部必审轴已有效封存、无工作区漂移，并判定是否 REVIEW_CONVERGED */
export async function checkReady(root, featureDir) {
  const state = await readRoundStateOrNull(featureDir);
  if (!state) throw new Error('MISSING_ROUND_STATE：缺少 _qa/round-state.json');

  const scope = await readScope(featureDir);
  const [liveCodeOid, liveQaOid] = await Promise.all([
    computeCodeTreeOid(root, scope.scopes),
    computeQaTreeOid(root, featureDir),
  ]);
  if (liveCodeOid !== state.codeTreeOid || liveQaOid !== state.qaTreeOid) {
    throw new Error('REVIEW_SUPERSEDED：审查期间工作区或 QA 产物发生漂移，当轮审查已作废');
  }

  const { missing } = await getValidSealedAxes(featureDir, state);
  if (missing.length) {
    throw new Error(`AXES_NOT_READY：必审轴尚未全部完成有效封存（缺失：${missing.join('、')}），禁止提前改码`);
  }

  let unresolvedNewFindings = 0;
  let unresolvedRereviews = 0;
  for (const axis of state.requiredAxes) {
    const jsonPath = path.join(featureDir, 'review', `${state.round}-${axis}.json`);
    const doc = JSON.parse(await readFile(jsonPath, 'utf8'));
    unresolvedNewFindings += (doc.findings ?? []).length;
    unresolvedRereviews += (doc.rereviews ?? []).filter((r) => !['已修', '改档成立'].includes(r.status)).length;
  }

  const converged = unresolvedNewFindings === 0 && unresolvedRereviews === 0;
  return {
    ready: true,
    converged,
    signal: converged ? 'REVIEW_CONVERGED' : 'NEEDS_TRIAGE',
    unresolvedCount: unresolvedNewFindings + unresolvedRereviews,
  };
}

/** 阶段 7 最终交付门禁：核对审查封存凭据、交付日志、双 OID 新鲜度与分流闭环 */
export async function checkReviewGate(root, featureDir) {
  const issues = [];
  const state = await readRoundStateOrNull(featureDir);
  const scope = await readScope(featureDir).catch(() => null);
  const plan = await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8').then(JSON.parse, () => null);

  if (!state || !scope || !plan) {
    return { status: 'BLOCKED', issues: [{ code: 'MISSING_STATE', level: 'BLOCKED', message: '缺少 scope / round-state / qa-plan.json' }] };
  }

  const [liveCodeOid, liveQaOid] = await Promise.all([
    computeCodeTreeOid(root, scope.scopes),
    computeQaTreeOid(root, featureDir),
  ]);
  if (liveCodeOid !== state.codeTreeOid) {
    issues.push({ code: 'STALE_REVIEW_PACKAGE', level: 'BLOCKED', message: '代码 tree 已变化，审查包已过期' });
  }
  if (liveQaOid !== state.qaTreeOid) {
    issues.push({ code: 'STALE_QA_ARTIFACTS', level: 'BLOCKED', message: 'QA 产物 tree 已变化，请重新验收与 collect' });
  }

  // S1-1 & 抗篡改：requiredAxes 不可为空，r1 必须含双轴，且历史累计必须覆盖双轴
  const roundNumForGate = Number(String(state.round ?? '').slice(1));
  const reqAxes = Array.isArray(state.requiredAxes) ? state.requiredAxes : [];
  const validAxisNames = reqAxes.filter((a) => a === 'code' || a === 'verify');
  if (validAxisNames.length === 0 || (roundNumForGate === 1 && (!validAxisNames.includes('code') || !validAxisNames.includes('verify')))) {
    issues.push({
      code: 'INVALID_ROUND_STATE',
      level: 'BLOCKED',
      message: `_qa/round-state.json 的 requiredAxes 非法（${JSON.stringify(state.requiredAxes)}），禁止绕过双轴审查`,
    });
  } else {
    const { missing: missingAxes } = await getValidSealedAxes(featureDir, state);
    if (missingAxes.length) {
      issues.push({
        code: 'AXES_NOT_READY',
        level: 'BLOCKED',
        message: `阶段 6 必审轴尚未全部完成有效封存（缺失：${missingAxes.join('、')}），禁止通过阶段 7 门禁`,
      });
    }
    const completedEver = await scanCompletedAxes(featureDir, roundNumForGate + 1);
    const missingEver = ['code', 'verify'].filter((a) => !completedEver.has(a));
    if (missingEver.length) {
      issues.push({
        code: 'AXES_NOT_READY',
        level: 'BLOCKED',
        message: `阶段 6 缺少完整正交双轴历史封存（缺失：${missingEver.join('、')}）`,
      });
    }
  }

  // 校验阶段 7 交付命令日志全部同 tree 且 exit 0（零既有失败豁免）
  const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => null);
  const parsedSpec = specText ? parseSpecDeliveryCommands(specText) : null;
  const planCheck = validateQaPlan(plan, {
    specCommands: parsedSpec?.commands ?? null,
    buildExemption: parsedSpec?.buildExemption ?? null,
    requireBuild: Boolean(parsedSpec && parsedSpec.commands.length > 0),
  });
  if (!planCheck.ok) issues.push(...planCheck.issues);

  for (const d of plan.deliveries ?? []) {
    if (!d.log) {
      issues.push({ code: 'MISSING_VERIFICATION', level: 'BLOCKED', message: `交付命令尚未落盘证据：${d.command}` });
      continue;
    }
    const logText = await readFile(path.join(featureDir, d.log), 'utf8').catch(() => null);
    const parsed = parseRunLogV5(logText);
    if (!parsed?.complete || parsed.exit !== 0) {
      issues.push({ code: 'VERIFICATION_FAILED', level: 'FAIL', message: `交付命令失败或日志不完整：${d.log}` });
    } else if (parsed.codeTreeOid !== liveCodeOid) {
      issues.push({ code: 'STALE_VERIFICATION', level: 'BLOCKED', message: `交付日志已过期（tree 不匹配）：${d.log}` });
    }
  }

  // 校验分流闭环（禁止未经过后续独立复审就自标已修/改档成立）
  const roundNum = Number(state.round.slice(1));
  const hist = await scanHistoricalFindings(featureDir, roundNum + 1);
  if (hist.allIds.length) {
    const triage = await readFile(path.join(featureDir, 'triage.json'), 'utf8').then(JSON.parse, () => null);
    const triageCheck = validateTriage(triage, { expectedFindingIds: hist.allIds });
    if (!triageCheck.ok) issues.push(...triageCheck.issues);
    for (const item of triage?.items ?? []) {
      if (!['已修', '改档成立', '人工接受'].includes(item.status)) {
        issues.push({ code: 'UNRESOLVED_FINDINGS', level: 'BLOCKED', message: `${item.id} 尚未闭环（状态：${item.status}）` });
        continue;
      }
      if (item.status === '已修' || item.status === '改档成立') {
        const latest = hist.latestStatus.get(item.id);
        if (!latest || latest.status !== item.status || latest.round <= latest.foundRound) {
          issues.push({
            code: 'UNREVIEWED_FIX_CLAIM',
            level: 'BLOCKED',
            message: `${item.id} 标为「${item.status}」但缺少后续独立轮次复审确认`,
          });
        }
      }
    }
  }

  const hasFail = issues.some((i) => i.level === 'FAIL');
  const hasBlocked = issues.some((i) => i.level === 'BLOCKED');
  return {
    status: hasFail ? 'FAIL' : hasBlocked ? 'BLOCKED' : 'PASS',
    issues,
  };
}
