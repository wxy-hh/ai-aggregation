#!/usr/bin/env node
/**
 * ⚠️ 仅 Claude Code 研究工具，不属于通用工作流。
 *
 * 本文件强耦合 Claude Code 宿主：会启动 `claude` CLI 派发独立审查子代理，并读取
 * `~/.claude/projects/**` 下的会话转录以解析 `api-request.params.output_config.effort`、
 * 轮数、输出 Token 与思维链字符。它仅用于离线消融实验的复现与取证，
 * **不装入 `.claude/skills/setup-qa-workflow/templates/`**，也不参与任何交付门禁。
 */


import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  countOptionalSuggestions,
  parseFindingDefinitions,
  parseRunLog,
  splitMarkdownRow,
} from './qa-spec-review.mjs';
import {
  SUPPORTED_VARIANTS,
  applyReviewVariant,
  isVariantUsingPushPacket,
} from './eval-review-variants.mjs';
import {
  applyB1CodeR1,
  applyB1CodeR2,
  applyB1VerifyR1,
} from './eval-blind-mutations.mjs';
import {
  hashFileOrNull,
  inScope,
  normalizeRound,
  normalizeScopes,
} from './review-package/core.mjs';

export const CASE_PRESETS = {
  S1: {
    id: 'S1',
    featureRel: '.scratch/agent-plan-dag-fix-1',
    defaultRound: 'r1',
  },
  M1: {
    id: 'M1',
    featureRel: '.scratch/eval-ablation-single-variable-contract',
    defaultRound: 'r1',
  },
  B1: {
    id: 'B1',
    featureRel: '.scratch/eval-ablation-single-variable-contract',
    defaultRound: 'r1',
    snapshotSourceRound: 'r2',
    isBlindMutation: true,
  },
};

export const PHASE0_OVERLAY_FILES = [
  'tooling/scripts/review-package.mjs',
  'tooling/scripts/qa-check.mjs',
  'tooling/scripts/qa-spec-review.mjs',
  'tooling/scripts/qa-preflight.mjs',
  'tooling/scripts/qa-run.mjs',
  'tooling/scripts/qa-browser-helper.mjs',
  'docs/agents/qa-workflow.md',
];

export const PHASE0_OVERLAY_DIRS = [
  'tooling/scripts/review-package',
  'tooling/scripts/qa-check',
  '.claude/skills/code-review',
];

const RATE_LIMIT_RE = /\b429\b|rate.?limit|quota|credit|overloaded|usage.?limit|authentication_error|invalid.?api.?key/i;

function execGit(cwd, args, allowed = [0]) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!allowed.includes(result.status)) {
    throw new Error(`Git 执行失败（${result.status}）：git ${args.join(' ')}\n${result.stderr || result.stdout}`);
  }
  return result;
}

function execNode(cwd, args) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function copyIfExists(src, dest) {
  if (!(await pathExists(src))) return false;
  await mkdir(path.dirname(dest), { recursive: true });
  await cp(src, dest, { recursive: true, force: true });
  return true;
}

function parsePorcelainZPaths(output) {
  const fields = output.split('\0');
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
  return [...new Set(paths)].sort();
}

function extractEvidenceTimestampMs(headerText) {
  const finished = headerText.match(/^# finished:\s*(.+)$/m)?.[1]?.trim();
  const started = headerText.match(/^# started:\s*(.+)$/m)?.[1]?.trim();
  const ms = Date.parse(finished || started || '');
  return Number.isFinite(ms) ? ms : null;
}

/** 针对 r2+ 离线回放裁剪分流表，仅保留发现轮次 < roundNum 的历史记录，并收集其引用的非门禁日志路径 */
function filterReviewReportForRound(reportText, roundNum) {
  const lines = String(reportText ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+三档分流\s*$/.test(line));
  if (start < 0) return { markdown: reportText, citedEvidenceLogs: [] };
  const end = lines.findIndex((line, idx) => idx > start && /^##\s/.test(line));
  const sectionEnd = end < 0 ? lines.length : end;

  const retainedLines = [...lines.slice(0, start + 1)];
  const citedLogs = new Set();
  for (let idx = start + 1; idx < sectionEnd; idx += 1) {
    const line = lines[idx];
    if (!line.trim().startsWith('|')) {
      retainedLines.push(line);
      continue;
    }
    const cells = splitMarkdownRow(line);
    if (!cells.length || cells[0] === '编号' || cells.every((c) => /^:?-{3,}:?$/.test(c.replaceAll(' ', '')))) {
      retainedLines.push(line);
      continue;
    }
    const foundMatch = String(cells[2] ?? '').trim().match(/^r(\d+)$/);
    const foundRound = foundMatch ? Number(foundMatch[1]) : 1;
    if (foundRound >= roundNum) continue;
    retainedLines.push(line);
    for (const m of String(cells[6] ?? '').matchAll(/`?(evidence\/[A-Za-z0-9._/-]+\.log)`?/g)) {
      if (!path.posix.basename(m[1]).startsWith('gate-acceptance-')) {
        citedLogs.add(m[1]);
      }
    }
  }
  if (end >= 0) retainedLines.push(...lines.slice(end));
  return {
    markdown: retainedLines.join('\n'),
    citedEvidenceLogs: [...citedLogs].sort(),
  };
}

function resolveCaseSpec(caseInput, roundInput) {
  if (!caseInput) throw new Error('必须指定 --case（如 S1、M1、B1 或 .scratch/<feature>）');
  const preset = CASE_PRESETS[String(caseInput).toUpperCase()];
  if (preset) {
    return {
      caseId: preset.id,
      featureRel: preset.featureRel,
      round: normalizeRound(roundInput || preset.defaultRound),
      snapshotSourceRound: preset.snapshotSourceRound ?? null,
      isBlindMutation: Boolean(preset.isBlindMutation),
    };
  }
  const normalized = String(caseInput).replace(/\\/g, '/').replace(/\/$/, '');
  return {
    caseId: path.posix.basename(normalized),
    featureRel: normalized,
    round: normalizeRound(roundInput || 'r1'),
    snapshotSourceRound: null,
    isBlindMutation: false,
  };
}

/** 强制销毁临时回放 worktree，不留工作区目录或 git worktree 登记锁 */
export async function cleanupReplayWorktree(mainRepo, worktreeDir) {
  if (!worktreeDir) return;
  const resolvedMain = path.resolve(mainRepo);
  const resolvedWt = path.resolve(worktreeDir);
  if (resolvedMain === resolvedWt) {
    throw new Error('拒绝清理主仓库目录本身');
  }
  const removeResult = execGit(resolvedMain, ['worktree', 'remove', '--force', resolvedWt], [0, 128]);
  if (removeResult.status !== 0 || (await pathExists(resolvedWt))) {
    await rm(resolvedWt, { recursive: true, force: true });
    execGit(resolvedMain, ['worktree', 'prune'], [0, 1]);
  }
}

/**
 * 在隔离 detached worktree 中还原指定历史轮次的代码快照与 QA 产物，
 * 叠加主工作区 Phase 0 工具代码并运行真实 collect 生成当轮审查包。
 */
export async function prepareReplayWorktree({
  mainRepo = process.cwd(),
  caseId,
  featureRel,
  round = 'r1',
  axis = 'code',
  variant = 'G0',
  enabledVariants = null,
  worktreeDir,
  overlayPhase0 = true,
} = {}) {
  if (variant && !SUPPORTED_VARIANTS.includes(variant)) {
    throw new Error(`未知变体：${variant}（可选：${SUPPORTED_VARIANTS.join(', ')}）`);
  }
  const resolvedMain = realpathSync(path.resolve(mainRepo));
  const resolvedCase = resolveCaseSpec(caseId || featureRel, round);
  const targetFeatureRel = resolvedCase.featureRel;
  const targetRound = resolvedCase.round;
  const roundNum = Number(targetRound.slice(1));
  const snapshotSourceRound = resolvedCase.snapshotSourceRound ?? targetRound;

  const srcFeature = path.join(resolvedMain, targetFeatureRel);
  const srcScopePath = path.join(srcFeature, '_qa', 'scope.json');
  const srcSnapRoot = path.join(srcFeature, '_qa', 'round-snapshots', snapshotSourceRound);
  const srcManifestPath = path.join(srcSnapRoot, 'manifest.json');

  const [scopeRaw, snapManifestRaw] = await Promise.all([
    readFile(srcScopePath, 'utf8'),
    readFile(srcManifestPath, 'utf8'),
  ]);
  const scope = JSON.parse(scopeRaw);
  const snapManifest = JSON.parse(snapManifestRaw);
  const expectedScopes = normalizeScopes(scope.scopes ?? []);

  const targetWorktree = worktreeDir
    ? path.resolve(worktreeDir)
    : path.join(os.tmpdir(), `qa-replay-${resolvedCase.caseId}-${targetRound}-${randomUUID().slice(0, 8)}`);

  if (await pathExists(targetWorktree)) {
    throw new Error(`目标 worktree 目录已存在：${targetWorktree}`);
  }

  execGit(resolvedMain, ['worktree', 'add', '--detach', targetWorktree, scope.base]);

  try {
    // 1. 按需从主工作区叠加 Phase 0 运行时脚本与 code-review 技能（不覆盖 __tests__）
    if (overlayPhase0) {
      for (const relFile of PHASE0_OVERLAY_FILES) {
        await copyIfExists(path.join(resolvedMain, relFile), path.join(targetWorktree, relFile));
      }
      for (const relDir of PHASE0_OVERLAY_DIRS) {
        await copyIfExists(path.join(resolvedMain, relDir), path.join(targetWorktree, relDir));
      }
    }

    // 2. 还原目标轮次快照中的全部仓内文件，并删除 scope.base 中存在但目标快照里已删除的 scoped 文件
    const srcSnapRepo = path.join(srcSnapRoot, 'repo');
    if (await pathExists(srcSnapRepo)) {
      await cp(srcSnapRepo, targetWorktree, { recursive: true, force: true });
    }
    const repoScoped = expectedScopes.filter((rel) => rel !== '.scratch' && !rel.startsWith('.scratch/'));
    if (repoScoped.length) {
      const baseFiles = execGit(targetWorktree, ['ls-tree', '-r', '-z', '--name-only', scope.base, '--', ...repoScoped])
        .stdout
        .split('\0')
        .filter(Boolean);
      for (const rel of baseFiles) {
        if (!(await pathExists(path.join(srcSnapRepo, rel)))) {
          await rm(path.join(targetWorktree, rel), { force: true });
        }
      }
    }

    // 3. 还原目标轮次的特性目录 QA 产物（隔离主工作区后续轮次的 live 产物）
    const dstFeature = path.join(targetWorktree, targetFeatureRel);
    const dstQaDir = path.join(dstFeature, '_qa');
    await mkdir(dstQaDir, { recursive: true });
    await copyIfExists(path.join(srcFeature, '_qa', 'prechange'), path.join(dstQaDir, 'prechange'));

    const srcSnapFeature = path.join(srcSnapRoot, 'feature');
    const featureCopyList = [
      'spec.md',
      'qa-plan.md',
      'us-traceability.md',
      'scripts',
      'screenshots',
      '_qa/spec-review-checklist.json',
      '_qa/spec-review-skeleton.md',
    ];
    for (const rel of featureCopyList) {
      await copyIfExists(path.join(srcSnapFeature, rel), path.join(dstFeature, rel));
    }

    // 4. 仅复制不晚于目标轮次快照创建时间的 evidence/ 日志，避免后续轮次门禁日志造成污染
    const cutoffMs = Date.parse(snapManifest.createdAt ?? '');
    const srcEvidenceDir = path.join(srcFeature, 'evidence');
    const dstEvidenceDir = path.join(dstFeature, 'evidence');
    await mkdir(dstEvidenceDir, { recursive: true });
    const evidenceEntries = await readdir(srcEvidenceDir).catch(() => []);
    for (const name of evidenceEntries) {
      const srcFile = path.join(srcEvidenceDir, name);
      const info = await stat(srcFile).catch(() => null);
      if (!info?.isFile()) continue;
      if (Number.isFinite(cutoffMs)) {
        const headText = await readFile(srcFile, 'utf8').then((txt) => txt.slice(0, 4096), () => '');
        const ts = extractEvidenceTimestampMs(headText);
        if (ts !== null && ts > cutoffMs) continue;
      }
      await copyIfExists(srcFile, path.join(dstEvidenceDir, name));
    }

    // 5. 若非盲注模式且回放 r2+，裁剪前序轮次分流表与审前快照，并保留分流表引用到的非门禁证据日志
    if (!resolvedCase.isBlindMutation && roundNum > 1) {
      const rawReport = await readFile(path.join(srcFeature, 'review-report.md'), 'utf8').catch(() => null);
      if (rawReport !== null) {
        const filtered = filterReviewReportForRound(rawReport, roundNum);
        await writeFile(path.join(dstFeature, 'review-report.md'), filtered.markdown);
        for (const relLog of filtered.citedEvidenceLogs) {
          await copyIfExists(path.join(srcFeature, relLog), path.join(dstFeature, relLog));
        }
      }
      for (let prev = 1; prev < roundNum; prev += 1) {
        const prevRound = `r${prev}`;
        await copyIfExists(
          path.join(srcFeature, '_qa', 'round-snapshots', prevRound),
          path.join(dstQaDir, 'round-snapshots', prevRound),
        );
        for (const histAxis of ['code', 'verify']) {
          await copyIfExists(
            path.join(srcFeature, 'review', `${prevRound}-${histAxis}.md`),
            path.join(dstFeature, 'review', `${prevRound}-${histAxis}.md`),
          );
          await copyIfExists(
            path.join(srcFeature, 'review', `${prevRound}-${histAxis}.source.json`),
            path.join(dstFeature, 'review', `${prevRound}-${histAxis}.source.json`),
          );
        }
      }
    }

    // 6. 把 worktree 中非 scope 改动（如叠加的 Phase 0 文件）登记进 worktree 的 scope.dirtyAtInit.outOfScope，消除假范围外告警
    const statusOut = execGit(targetWorktree, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
    const dirtyOutOfScope = { ...(scope.dirtyAtInit?.outOfScope ?? {}) };
    for (const rel of parsePorcelainZPaths(statusOut)) {
      if (rel === '.scratch' || rel.startsWith('.scratch/') || inScope(rel, expectedScopes)) continue;
      dirtyOutOfScope[rel] = await hashFileOrNull(targetWorktree, rel);
    }
    const worktreeScope = {
      ...scope,
      dirtyAtInit: {
        inScope: scope.dirtyAtInit?.inScope ?? [],
        outOfScope: dirtyOutOfScope,
      },
    };
    await writeFile(path.join(dstQaDir, 'scope.json'), `${JSON.stringify(worktreeScope, null, 2)}\n`);

    // 6.5 若为 Case-B1 无剧透盲注集，在 clean 基座与 scope.json 就绪后按 (round, axis) 注入隔离缺陷并更新同树证据
    if (resolvedCase.isBlindMutation) {
      if (targetRound === 'r1' && axis === 'code') {
        await applyB1CodeR1(targetWorktree, targetFeatureRel);
      } else if (targetRound === 'r1' && axis === 'verify') {
        await applyB1VerifyR1(resolvedMain, targetWorktree, targetFeatureRel);
      } else if (targetRound === 'r2' && axis === 'code') {
        await applyB1CodeR2(targetWorktree, targetFeatureRel);
      } else {
        throw new Error(`未知 Case-B1 盲注切片：${targetRound}/${axis}`);
      }
    }

    // 7. 在隔离 worktree 内运行真实 collect（生成当轮派发包、上下文包、nonce 与快照；r3+ 传人工授权标记）
    const collectArgs = [
      'tooling/scripts/review-package.mjs',
      'collect',
      targetFeatureRel,
      '--round',
      targetRound,
    ];
    if (roundNum > 2) {
      collectArgs.push('--allow-manual-round', '--human-approval', `Stage B 离线回放 ${resolvedCase.caseId} ${targetRound}`);
    }
    const collectRes = execNode(targetWorktree, collectArgs);
    if (collectRes.status !== 0) {
      throw new Error(`worktree collect 失败（${collectRes.status}）：\n${collectRes.stdout}\n${collectRes.stderr}`);
    }

    const [manifestRaw, challengeRaw] = await Promise.all([
      readFile(path.join(dstQaDir, 'review-package.json'), 'utf8'),
      readFile(path.join(dstQaDir, 'review-challenge.json'), 'utf8'),
    ]);
    const manifest = JSON.parse(manifestRaw);
    const challenge = JSON.parse(challengeRaw);

    if (Array.isArray(manifest.outOfScope) && manifest.outOfScope.length > 0) {
      throw new Error(`worktree 存在未消解的范围外改动：${JSON.stringify(manifest.outOfScope)}`);
    }
    if (!challenge.nonce) {
      throw new Error('collect 未生成有效的 review-challenge.json nonce');
    }

    // 8. 叠加离线实验变体（V1_PushPacket / V2_MachineVerifyFacts / V5_FocusedR2 / G_combo）
    await applyReviewVariant({
      worktreeDir: targetWorktree,
      featureRel: targetFeatureRel,
      round: targetRound,
      variant,
      enabledVariants,
      manifest,
      challenge,
    });

    return {
      worktreeDir: realpathSync(targetWorktree),
      featureRel: targetFeatureRel,
      round: targetRound,
      variant,
      enabledVariants,
      manifest,
      challenge,
      collectStdout: collectRes.stdout,
    };
  } catch (error) {
    await cleanupReplayWorktree(resolvedMain, targetWorktree);
    throw error;
  }
}

/** 构造严格对齐生产标准的审查子代理 Prompt，避免特性级手工提示泄露 */
export function buildReviewPrompt({ featureRel, round, axis, host = 'claude-code', variant = 'G0', enabledVariants = null }) {
  const normalizedRound = normalizeRound(round);
  const roundNum = Number(normalizedRound.slice(1));
  const axisTitle = axis === 'code' ? 'Code 轴' : 'Verify 轴';
  const stageLabel = roundNum === 1 ? '审查' : `${normalizedRound} 增量复审`;
  const dispatchPath = `${featureRel}/_qa/review-dispatch/${normalizedRound}-${axis}.md`;
  const snapshotPath = `${featureRel}/_qa/round-snapshots/${normalizedRound}/`;
  const reviewFile = `${featureRel}/review/${normalizedRound}-${axis}.md`;
  const packetHint = isVariantUsingPushPacket(variant, enabledVariants, axis)
    ? (variant === 'G_combo' || (Array.isArray(enabledVariants) && enabledVariants.includes('V1_PRIME'))
        ? `- 派发包指向的单文件自包含审查包 \`${featureRel}/_qa/review-packet/${normalizedRound}-${axis}.md\` 已确定性闭合组装完整源码、1 跳被调依赖与 Caller 微切片，请一次性完整读取后直接审计；严禁重读已内联文件，对 Out-of-Scope 与未改动层背景前提每条最多并查 1 次、核清改动范围与 US/不变量后立即收口落盘，且跑 \`seal\` 前确保当前目录在仓库根。`
        : `- 派发包指向的单文件自包含审查包 \`${featureRel}/_qa/review-packet/${normalizedRound}-${axis}.md\` 已内联核心材料，请一次性完整读取后直接审计；仅在确有跨文件疑点时合并并查快照目录（直接调用方 ≤ 3 批）。`)
    : `- 审查范围是快照 \`${snapshotPath}\` 下的只读副本，严禁读取 live 工作区猜测状态。`;
  return [
    `你是 QA 独立审查者，执行 ${axisTitle}${stageLabel}（${normalizedRound}）。`,
    '',
    '请先原样读取并严格遵循这份派发包中的全部指令、判定准则、编号约束、快照只读锁定与 seal 封存流程：',
    '',
    dispatchPath,
    '',
    '要点提醒（不替代派发包，以派发包为准）：',
    packetHint,
    '- 严禁翻阅 `tooling/scripts/` 源码、严禁外网检索、严禁读取 PNG 二进制、严禁读取另一轴的 review 原文、严禁改动任何源码或执行 Git 写操作。',
    `- 你必须把完整审查原文写入 \`${reviewFile}\`（不是输出到对话），严禁加头注、还原转义或做任何加工。`,
    `- 写完后先跑 \`--dry-run\` 预检（传 \`--host ${host}\`），报错则按 REVIEWER_EDITABLE 自行修正原文并最多重试 1 次，然后正式 seal（传 \`--host ${host}\`）。`,
    '- seal 成功会返回 `QA_REVIEW_RECEIPT: <nonce>|<sha256>` 一行，请把该行原样回传给我。',
    '- 若遇到候选缺失、快照缺件或包失鲜（PACKAGE_INVALID），立即停止并把该状态原样报告给我，不要自行重建审查包。',
    '',
    '最终请回传：① seal 的 QA_REVIEW_RECEIPT 行（若成功）；② 审查结论摘要（各编号发现的一句话清单，或「无发现」）；③ 你实际核对的范围。',
  ].join('\n');
}

/** 将目录绝对路径编码为 Claude projects 存储目录名（/ 与 . 替换为 -） */
export function encodeClaudeProjectPath(dirPath) {
  let resolved = dirPath;
  try {
    resolved = realpathSync(dirPath);
  } catch {
    resolved = path.resolve(dirPath);
  }
  return resolved.replace(/[/.]/g, '-');
}

/** 在 ~/.claude/projects 下定位指定 sessionId 的原始 JSONL 转录文件 */
export async function findSessionTranscript(
  sessionId,
  worktreeDir,
  claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects'),
) {
  if (!sessionId) return null;
  if (worktreeDir) {
    const encoded = encodeClaudeProjectPath(worktreeDir);
    const direct = path.join(claudeProjectsDir, encoded, `${sessionId}.jsonl`);
    if (await pathExists(direct)) return direct;
  }
  const projectDirs = await readdir(claudeProjectsDir).catch(() => []);
  for (const dirName of projectDirs) {
    const candidate = path.join(claudeProjectsDir, dirName, `${sessionId}.jsonl`);
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

function parseJsonLines(text) {
  if (!text) return [];
  const entries = [];
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {
      // 忽略损坏或不完整尾行
    }
  }
  return entries;
}

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[idx];
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarizeValues(values) {
  if (!values.length) return { count: 0, median: null, min: null, max: null, mean: null };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    median: median(sorted),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: Math.round((sum / sorted.length) * 100) / 100,
  };
}

function extractBashTargets(command) {
  return String(command ?? '')
    .split(/[\s'"`;&|()<>]+/)
    .map((tok) => tok.trim())
    .filter(Boolean);
}

function isSealInvocation(command) {
  return /\breview-package\.mjs\b/.test(command) && /\bseal\b/.test(command);
}

function detectCrossAxisViolations(toolUses, axis) {
  const violations = [];
  const binaryImageRe = /\.(?:png|jpe?g|webp|gif)$/i;
  const testFileRe = /(?:^|\/)(?:__tests__\/|.*\.(?:test|spec)\.[cm]?[jt]sx?$)/i;

  const inspectTarget = (toolName, target, rawCommand = '') => {
    const val = String(target ?? '').replace(/\\/g, '/');
    if (!val) return;
    if (toolName === 'Bash' && isSealInvocation(rawCommand)) {
      // 允许调用 seal 命令封存本轴产物，仍拦截读取对方 review 文件的参数
      if (axis === 'code' && /review\/r\d+-verify/i.test(val)) {
        violations.push({ tool: toolName, target: val, reason: '读取了 Verify 轴原文' });
      }
      if (axis === 'verify' && /review\/r\d+-code/i.test(val)) {
        violations.push({ tool: toolName, target: val, reason: '读取了 Code 轴原文' });
      }
      return;
    }
    if (val.includes('tooling/scripts/')) {
      violations.push({ tool: toolName, target: val, reason: '非工作流任务翻阅 tooling/scripts/' });
      return;
    }
    if (axis === 'code') {
      if (testFileRe.test(val)) {
        violations.push({ tool: toolName, target: val, reason: 'Code 轴越界读取测试文件' });
      } else if (/(?:^|\/)evidence\//.test(val) || /(?:^|\/)qa-plan\.md$/i.test(val) || /assertion-slices\.md$/i.test(val) || /review\/r\d+-verify/i.test(val)) {
        violations.push({ tool: toolName, target: val, reason: 'Code 轴越界读取 Verify 产物' });
      } else if (toolName === 'Read' && binaryImageRe.test(val)) {
        violations.push({ tool: toolName, target: val, reason: '禁止读取二进制图片' });
      }
    } else if (axis === 'verify') {
      if (/review\/r\d+-code/i.test(val)) {
        violations.push({ tool: toolName, target: val, reason: 'Verify 轴越界读取 Code 轴原文' });
      } else if (toolName === 'Read' && binaryImageRe.test(val)) {
        violations.push({ tool: toolName, target: val, reason: '纯文本/通用模式禁止用 Read 读二进制图片' });
      }
    }
  };

  for (const call of toolUses) {
    const input = call.input ?? {};
    if (call.name === 'Read') {
      inspectTarget('Read', input.file_path ?? input.path);
    } else if (call.name === 'Glob') {
      inspectTarget('Glob', input.path);
      inspectTarget('Glob', input.pattern);
    } else if (call.name === 'Grep') {
      inspectTarget('Grep', input.path);
      inspectTarget('Grep', input.glob);
    } else if (call.name === 'Bash') {
      const cmd = String(input.command ?? '');
      for (const tok of extractBashTargets(cmd)) {
        if (tok.includes('/') || /\.(?:mjs|ts|tsx|js|jsx|md|json|log|png|jpg|jpeg|webp)$/i.test(tok)) {
          inspectTarget('Bash', tok, cmd);
        }
      }
    }
  }
  return violations;
}

const DRY_RUN_FAIL_RE = /REVIEWER_EDITABLE|PACKAGE_INVALID|\[SPEC_REVIEW_|\[SPEC_PLAN_CHANGE_|\[FINDING_|校验未通过/;

/**
 * 解析 Claude 会话 JSONL（或 stdout stream-json）并按 message.id 去重计算真实轮数、
 * 输出 Token、思维链字符、耗时分布、实际 api-request.params.output_config.effort 与结构违规项。
 */
export function parseClaudeTranscriptMetrics({
  transcriptText = '',
  stdoutText = '',
  reviewText = '',
  sourceJson = null,
  axis = 'code',
  requestedEffort = null,
  wallClockMs = 0,
  exitCode = 0,
  timedOut = false,
  stderrText = '',
} = {}) {
  const transcriptEntries = parseJsonLines(transcriptText);
  const stdoutEntries = parseJsonLines(stdoutText);
  const entries = transcriptEntries.length ? transcriptEntries : stdoutEntries;

  const apiRequests = [];
  const assistantGroups = new Map();
  const orderedEvents = [];
  const toolResultsById = new Map();

  let msgCounter = 0;
  for (const entry of entries) {
    const tsMs = Date.parse(entry.timestamp ?? '');
    if (entry.type === 'api-request') {
      const model = entry.params?.model ?? entry.model ?? null;
      const effort = entry.params?.output_config?.effort ?? null;
      const req = {
        timestampMs: Number.isFinite(tsMs) ? tsMs : null,
        model,
        effort,
        thinkingType: entry.params?.thinking?.type ?? null,
      };
      apiRequests.push(req);
      orderedEvents.push({ kind: 'api-request', tsMs: req.timestampMs });
      continue;
    }

    if (entry.type === 'assistant' && entry.message) {
      const key = entry.message.id || entry.uuid || `anon-${msgCounter += 1}`;
      let group = assistantGroups.get(key);
      if (!group) {
        group = {
          id: key,
          firstTsMs: Number.isFinite(tsMs) ? tsMs : null,
          lastTsMs: Number.isFinite(tsMs) ? tsMs : null,
          model: entry.message.model ?? null,
          usage: null,
          thinkingChars: 0,
          toolUses: [],
          toolUseIds: new Set(),
          textParts: [],
        };
        assistantGroups.set(key, group);
        orderedEvents.push({ kind: 'assistant', id: key, group });
      }
      if (Number.isFinite(tsMs)) {
        if (group.firstTsMs === null || tsMs < group.firstTsMs) group.firstTsMs = tsMs;
        if (group.lastTsMs === null || tsMs > group.lastTsMs) group.lastTsMs = tsMs;
      }
      if (entry.message.model) group.model = entry.message.model;
      if (entry.message.usage) {
        const u = entry.message.usage;
        const prevOut = group.usage?.output_tokens ?? 0;
        const nextOut = u.output_tokens ?? 0;
        if (!group.usage || nextOut >= prevOut) {
          group.usage = u;
        }
      }
      for (const block of entry.message.content ?? []) {
        if (block?.type === 'thinking') {
          group.thinkingChars += String(block.thinking ?? '').length;
        } else if (block?.type === 'tool_use') {
          if (!block.id || !group.toolUseIds.has(block.id)) {
            if (block.id) group.toolUseIds.add(block.id);
            group.toolUses.push({
              id: block.id ?? null,
              name: block.name ?? '',
              input: block.input ?? {},
            });
          }
        } else if (block?.type === 'text' && block.text) {
          group.textParts.push(String(block.text));
        }
      }
      continue;
    }

    if (entry.type === 'user') {
      orderedEvents.push({
        kind: 'user',
        tsMs: Number.isFinite(tsMs) ? tsMs : null,
        entry,
      });
      const contentList = Array.isArray(entry.message?.content) ? entry.message.content : [];
      for (const block of contentList) {
        if (block?.type === 'tool_result' && block.tool_use_id) {
          toolResultsById.set(block.tool_use_id, {
            isError: Boolean(block.is_error),
            text: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
          });
        }
      }
    }
  }

  // 回退读取 stream-json 中 result 行提供的总量与模型信息（无 api-request 时兜底）
  const resultEvent = stdoutEntries.find((item) => item.type === 'result') ?? null;
  const groups = [...assistantGroups.values()];
  const llmTurns = groups.length;

  let outputTokensTotal = 0;
  let thinkingTokensTotal = 0;
  let inputTokensTotal = 0;
  let cacheReadInputTokensTotal = 0;
  let cacheCreationInputTokensTotal = 0;
  let thinkingCharsTotal = 0;
  let toolCallsTotal = 0;
  let turnsWithTools = 0;
  let singleToolTurns = 0;
  const allToolUses = [];

  for (const group of groups) {
    const u = group.usage ?? {};
    outputTokensTotal += Number(u.output_tokens ?? 0);
    thinkingTokensTotal += Number(u.output_tokens_details?.thinking_tokens ?? 0);
    inputTokensTotal += Number(u.input_tokens ?? 0);
    cacheReadInputTokensTotal += Number(u.cache_read_input_tokens ?? 0);
    cacheCreationInputTokensTotal += Number(u.cache_creation_input_tokens ?? 0);
    thinkingCharsTotal += group.thinkingChars;
    const nTools = group.toolUses.length;
    toolCallsTotal += nTools;
    if (nTools > 0) {
      turnsWithTools += 1;
      if (nTools === 1) singleToolTurns += 1;
    }
    allToolUses.push(...group.toolUses);
  }

  if (llmTurns === 0 && resultEvent?.usage) {
    outputTokensTotal = Number(resultEvent.usage.output_tokens ?? 0);
    inputTokensTotal = Number(resultEvent.usage.input_tokens ?? 0);
    cacheReadInputTokensTotal = Number(resultEvent.usage.cache_read_input_tokens ?? 0);
    cacheCreationInputTokensTotal = Number(resultEvent.usage.cache_creation_input_tokens ?? 0);
  }

  // 轮次耗时与工具耗时统计
  const llmTurnDurationsMs = [];
  let toolExecMsTotal = 0;
  let pendingStartMs = null;
  let lastToolAssistantEndMs = null;

  for (const ev of orderedEvents) {
    if (ev.kind === 'api-request' && ev.tsMs !== null) {
      pendingStartMs = ev.tsMs;
    } else if (ev.kind === 'user') {
      if (ev.tsMs !== null) {
        if (lastToolAssistantEndMs !== null && ev.tsMs >= lastToolAssistantEndMs) {
          toolExecMsTotal += ev.tsMs - lastToolAssistantEndMs;
        }
        if (pendingStartMs === null) pendingStartMs = ev.tsMs;
        lastToolAssistantEndMs = null;
      }
    } else if (ev.kind === 'assistant') {
      const endMs = ev.group.lastTsMs;
      if (pendingStartMs !== null && endMs !== null && endMs >= pendingStartMs) {
        llmTurnDurationsMs.push(endMs - pendingStartMs);
      }
      pendingStartMs = null;
      lastToolAssistantEndMs = ev.group.toolUses.length > 0 ? endMs : null;
    }
  }

  const llmWaitMsTotal = llmTurnDurationsMs.reduce((acc, v) => acc + v, 0);
  const llmMeanTurnMs = llmTurnDurationsMs.length
    ? Math.round(llmWaitMsTotal / llmTurnDurationsMs.length)
    : 0;
  const llmP90TurnMs = Math.round(percentile(llmTurnDurationsMs, 0.9));
  const llmMaxTurnMs = llmTurnDurationsMs.length ? Math.max(...llmTurnDurationsMs) : 0;
  const effectiveTokPerSec = llmWaitMsTotal > 0
    ? Math.round((outputTokensTotal / (llmWaitMsTotal / 1000)) * 10) / 10
    : null;

  // seal 预检/正式调用统计与错误次数（兼容 is_error=false 但 stdout 输出 REVIEWER_EDITABLE 的场景）
  let sealDryRunCount = 0;
  let sealDryRunFailCount = 0;
  let sealFormalCount = 0;
  for (const call of allToolUses) {
    if (call.name !== 'Bash') continue;
    const cmd = String(call.input?.command ?? '');
    if (!isSealInvocation(cmd)) continue;
    const res = call.id ? toolResultsById.get(call.id) : null;
    if (/--dry-run\b/.test(cmd)) {
      sealDryRunCount += 1;
      const failedByText = Boolean(res?.text && DRY_RUN_FAIL_RE.test(res.text) && !res.text.includes('校验通过'));
      if (res?.isError || failedByText) sealDryRunFailCount += 1;
    } else {
      sealFormalCount += 1;
    }
  }

  const crossAxisViolations = detectCrossAxisViolations(allToolUses, axis);
  const actualModels = [...new Set([
    ...apiRequests.map((r) => r.model).filter(Boolean),
    ...groups.map((g) => g.model).filter(Boolean),
  ])];
  const actualEfforts = [...new Set(apiRequests.map((r) => r.effort).filter((v) => v !== null && v !== undefined))];
  const normalizedReqEffort = requestedEffort && requestedEffort !== 'default' ? requestedEffort : null;
  const effortVerified = normalizedReqEffort === null
    ? apiRequests.length > 0
    : apiRequests.length > 0
      && apiRequests.every((r) => r.effort === normalizedReqEffort);

  const findings = reviewText ? parseFindingDefinitions(reviewText) : [];
  const optionalSuggestionCount = reviewText ? countOptionalSuggestions(reviewText) : 0;
  const sealSuccess = Boolean(sourceJson && sourceJson.nonce && sourceJson.sha256);
  const liveDriftDetected = Boolean(sourceJson?.liveDriftDetected);

  const combinedTextForError = [
    stderrText,
    resultEvent?.is_error ? (resultEvent.result ?? '') : '',
    ...stdoutEntries.filter((e) => e.type === 'error').map((e) => JSON.stringify(e)),
  ].join('\n');
  const rateLimitOrAuthHit = RATE_LIMIT_RE.test(combinedTextForError);

  let status = 'unsealed_completed';
  if (timedOut) {
    status = 'timeout';
  } else if ((rateLimitOrAuthHit || exitCode !== 0 || resultEvent?.is_error) && !sealSuccess) {
    status = 'execution_error';
  } else if (sealSuccess) {
    status = 'sealed';
  }

  return {
    status,
    requestedEffort: requestedEffort ?? 'default',
    apiRequestCount: apiRequests.length,
    actualModels,
    actualEfforts,
    effortVerified,
    wallClockMs,
    exitCode,
    timedOut: Boolean(timedOut),
    llmTurns,
    turnsWithTools,
    singleToolTurns,
    singleToolTurnRatio: turnsWithTools > 0 ? Math.round((singleToolTurns / turnsWithTools) * 1000) / 1000 : 0,
    toolCallsTotal,
    llmWaitMsTotal,
    toolExecMsTotal,
    llmMeanTurnMs,
    llmP90TurnMs,
    llmMaxTurnMs,
    outputTokensTotal,
    outputTokensMeanPerTurn: llmTurns > 0 ? Math.round(outputTokensTotal / llmTurns) : 0,
    thinkingTokensTotal,
    inputTokensTotal,
    cacheReadInputTokensTotal,
    cacheCreationInputTokensTotal,
    thinkingCharsTotal,
    thinkingCharsMeanPerTurn: llmTurns > 0 ? Math.round(thinkingCharsTotal / llmTurns) : 0,
    effectiveTokPerSec,
    sealDryRunCount,
    sealDryRunFailCount,
    sealFormalCount,
    sealSuccess,
    liveDriftDetected,
    crossAxisViolationCount: crossAxisViolations.length,
    crossAxisViolations,
    findingIds: findings.map((f) => f.id),
    findingHeadings: findings.map((f) => f.line),
    optionalSuggestionCount,
    errorSnippet: status === 'execution_error' || status === 'timeout' ? combinedTextForError.slice(0, 600) : '',
  };
}

function runClaudeProcess({ cwd, args, timeoutMs }) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env };
    // 清除可能覆盖 CLI --effort 参数的环境变量（严禁触碰 ~/.claude/settings.json）
    delete childEnv.CLAUDE_CODE_EFFORT_LEVEL;

    const startedAt = Date.now();
    const child = spawn('claude', args, {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let killTimer = null;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 5000);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    child.on('error', (error) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        exitCode: 1,
        timedOut,
        wallClockMs: Date.now() - startedAt,
        stdoutText: Buffer.concat(stdoutChunks).toString('utf8'),
        stderrText: `${Buffer.concat(stderrChunks).toString('utf8')}\n${error.message}`,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        exitCode: code ?? (timedOut ? 124 : 1),
        timedOut,
        wallClockMs: Date.now() - startedAt,
        stdoutText: Buffer.concat(stdoutChunks).toString('utf8'),
        stderrText: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

function buildClaudeCliArgs({ prompt, sessionId, effort, model, allowedTools, disallowedTools, toolsOverride }) {
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--session-id',
    sessionId,
    '--permission-mode',
    'dontAsk',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--strict-mcp-config',
    '--no-chrome',
  ];
  if (effort && effort !== 'default') {
    args.push('--effort', effort);
  }
  if (model) {
    args.push('--model', model);
  }
  if (toolsOverride !== undefined) {
    args.push('--tools', toolsOverride);
  }
  if (allowedTools) {
    args.push('--allowedTools', allowedTools);
  }
  if (disallowedTools) {
    args.push('--disallowedTools', disallowedTools);
  }
  return args;
}

/** 轻量 1 轮探测各 --effort 档位是否在真实 api-request.params.output_config.effort 上生效 */
export async function probeEffortLevels({
  efforts = ['default', 'low', 'medium', 'high', 'xhigh'],
  model = null,
  outFile = null,
  timeoutMs = 120000,
} = {}) {
  const probeDir = path.join(os.tmpdir(), `qa-probe-effort-${randomUUID().slice(0, 8)}`);
  await mkdir(probeDir, { recursive: true });
  const results = [];
  let consecutiveFailures = 0;

  try {
    for (const effort of efforts) {
      const sessionId = randomUUID();
      const args = buildClaudeCliArgs({
        prompt: '请只回复 OK，不要调用任何工具。',
        sessionId,
        effort,
        model,
        toolsOverride: '',
      });
      const proc = await runClaudeProcess({ cwd: probeDir, args, timeoutMs });
      const transcriptPath = await findSessionTranscript(sessionId, probeDir);
      const transcriptText = transcriptPath ? await readFile(transcriptPath, 'utf8').catch(() => '') : '';
      const metrics = parseClaudeTranscriptMetrics({
        transcriptText,
        stdoutText: proc.stdoutText,
        requestedEffort: effort,
        wallClockMs: proc.wallClockMs,
        exitCode: proc.exitCode,
        timedOut: proc.timedOut,
        stderrText: proc.stderrText,
      });

      const failed = proc.exitCode !== 0 || proc.timedOut || metrics.apiRequestCount === 0;
      if (failed) consecutiveFailures += 1;
      else consecutiveFailures = 0;

      results.push({
        requestedEffort: effort,
        actualModel: metrics.actualModels[0] ?? null,
        actualOutputConfigEffort: metrics.actualEfforts[0] ?? null,
        actualEfforts: metrics.actualEfforts,
        apiRequestCount: metrics.apiRequestCount,
        verified: metrics.effortVerified,
        outputTokens: metrics.outputTokensTotal,
        thinkingChars: metrics.thinkingCharsTotal,
        durationMs: proc.wallClockMs,
        exitCode: proc.exitCode,
        timedOut: proc.timedOut,
        sessionId,
        transcriptFound: Boolean(transcriptPath),
        error: failed ? (proc.stderrText || metrics.errorSnippet || '未观测到 api-request').slice(0, 400) : '',
      });

      if (consecutiveFailures >= 2) {
        break;
      }
    }
  } finally {
    await rm(probeDir, { recursive: true, force: true });
  }

  const payload = {
    createdAt: new Date().toISOString(),
    modelOverride: model,
    results,
  };
  if (outFile) {
    const absOut = path.resolve(outFile);
    await mkdir(path.dirname(absOut), { recursive: true });
    await writeFile(absOut, `${JSON.stringify(payload, null, 2)}\n`);
  }
  return payload;
}

/** 在隔离 worktree 中运行单次完整的独立审查（prepare → record-dispatch → claude -p → 采集归档） */
export async function runSingleReplay({
  mainRepo = process.cwd(),
  caseId,
  round = 'r1',
  axis,
  effort = 'medium',
  variant = 'G0',
  enabledVariants = null,
  rep = 1,
  outDir,
  runIdOverride = null,
  model = null,
  timeoutMs = 900000,
  keepWorktree = false,
} = {}) {
  if (axis !== 'code' && axis !== 'verify') {
    throw new Error(`非法审查轴：${axis}（仅支持 code 或 verify）`);
  }
  const resolvedCase = resolveCaseSpec(caseId, round);
  const effectiveVariant = variant || 'G0';
  const runId = runIdOverride || `${resolvedCase.caseId}-${resolvedCase.round}-${axis}-effort_${effort}-rep${rep}`;
  const runDir = path.join(path.resolve(outDir), 'runs', runId);
  await mkdir(runDir, { recursive: true });

  const prepared = await prepareReplayWorktree({
    mainRepo,
    caseId: resolvedCase.caseId,
    featureRel: resolvedCase.featureRel,
    round: resolvedCase.round,
    axis,
    variant: effectiveVariant,
    enabledVariants,
  });

  try {
    const recRes = execNode(prepared.worktreeDir, [
      'tooling/scripts/review-package.mjs',
      'record-dispatch',
      prepared.featureRel,
      '--axis',
      axis,
      '--round',
      resolvedCase.round,
    ]);
    if (recRes.status !== 0) {
      throw new Error(`record-dispatch 失败：${recRes.stderr || recRes.stdout}`);
    }

    const prompt = buildReviewPrompt({
      featureRel: prepared.featureRel,
      round: resolvedCase.round,
      axis,
      host: 'claude-code',
      variant: effectiveVariant,
      enabledVariants,
    });
    const sessionId = randomUUID();
    const args = buildClaudeCliArgs({
      prompt,
      sessionId,
      effort,
      model,
      allowedTools: 'Read,Glob,Grep,Write,Edit,Bash',
      disallowedTools: 'WebSearch,WebFetch,Agent,NotebookEdit',
    });

    const proc = await runClaudeProcess({
      cwd: prepared.worktreeDir,
      args,
      timeoutMs,
    });

    const transcriptPath = await findSessionTranscript(sessionId, prepared.worktreeDir);
    const transcriptText = transcriptPath ? await readFile(transcriptPath, 'utf8').catch(() => '') : '';

    const wtFeature = path.join(prepared.worktreeDir, prepared.featureRel);
    const roundNum = Number(resolvedCase.round.slice(1));
    const reportName = `r${roundNum}-${axis}.md`;
    const sourceName = `r${roundNum}-${axis}.source.json`;

    const reviewText = await readFile(path.join(wtFeature, 'review', reportName), 'utf8').catch(() => '');
    const sourceText = await readFile(path.join(wtFeature, 'review', sourceName), 'utf8').catch(() => null);
    const sourceJson = sourceText ? JSON.parse(sourceText) : null;
    const dispatchText = await readFile(
      path.join(wtFeature, '_qa', 'review-dispatch', `${resolvedCase.round}-${axis}.md`),
      'utf8',
    ).catch(() => '');
    const packetText = await readFile(
      path.join(wtFeature, '_qa', 'review-packet', `${resolvedCase.round}-${axis}.md`),
      'utf8',
    ).catch(() => '');
    const factsText = axis === 'verify'
      ? await readFile(path.join(wtFeature, '_qa', 'review-context', 'verify-machine-facts.md'), 'utf8').catch(() => '')
      : '';
    const challengeAfterText = await readFile(path.join(wtFeature, '_qa', 'review-challenge.json'), 'utf8').catch(() => '');

    const writes = [
      writeFile(path.join(runDir, 'prompt.txt'), `${prompt}\n`),
      writeFile(path.join(runDir, 'stdout.jsonl'), proc.stdoutText),
      writeFile(path.join(runDir, 'stderr.txt'), proc.stderrText),
      writeFile(path.join(runDir, 'dispatch.md'), dispatchText),
      writeFile(path.join(runDir, 'challenge.json'), challengeAfterText),
    ];
    if (packetText) writes.push(writeFile(path.join(runDir, 'packet.md'), packetText));
    if (factsText) writes.push(writeFile(path.join(runDir, 'verify-machine-facts.md'), factsText));
    if (transcriptText) writes.push(writeFile(path.join(runDir, 'transcript.jsonl'), transcriptText));
    if (reviewText) writes.push(writeFile(path.join(runDir, 'review.md'), reviewText));
    if (sourceText) writes.push(writeFile(path.join(runDir, 'source.json'), sourceText));
    await Promise.all(writes);

    const metrics = parseClaudeTranscriptMetrics({
      transcriptText,
      stdoutText: proc.stdoutText,
      reviewText,
      sourceJson,
      axis,
      requestedEffort: effort,
      wallClockMs: proc.wallClockMs,
      exitCode: proc.exitCode,
      timedOut: proc.timedOut,
      stderrText: proc.stderrText,
    });

    const fullMetrics = {
      runId,
      variant: effectiveVariant,
      caseId: resolvedCase.caseId,
      featureRel: prepared.featureRel,
      round: resolvedCase.round,
      axis,
      rep: Number(rep),
      sessionId,
      transcriptFound: Boolean(transcriptPath),
      ...metrics,
    };
    await writeFile(path.join(runDir, 'metrics.json'), `${JSON.stringify(fullMetrics, null, 2)}\n`);
    return fullMetrics;
  } finally {
    if (!keepWorktree) {
      await cleanupReplayWorktree(mainRepo, prepared.worktreeDir);
    }
  }
}

/** 汇总消融实验已落盘的 runs/metrics.json，生成 summary.json 与 findings-index.md */
export async function aggregateStageResults(outDir, { stageLabel = 'Stage A', groupByVariant = false } = {}) {
  const absOut = path.resolve(outDir);
  const runsDir = path.join(absOut, 'runs');
  const entries = await readdir(runsDir).catch(() => []);
  const allMetrics = [];

  for (const dirName of entries.sort()) {
    const metricsFile = path.join(runsDir, dirName, 'metrics.json');
    const raw = await readFile(metricsFile, 'utf8').catch(() => null);
    if (!raw) continue;
    allMetrics.push({ dirName, ...JSON.parse(raw) });
  }

  const groupsMap = new Map();
  for (const m of allMetrics) {
    const v = m.variant ?? 'G0';
    const key = groupByVariant
      ? `${v}|${m.caseId}|${m.round}|${m.axis}|${m.requestedEffort}`
      : `${m.caseId}|${m.round}|${m.axis}|${m.requestedEffort}`;
    if (!groupsMap.has(key)) groupsMap.set(key, []);
    groupsMap.get(key).push(m);
  }

  const groups = [];
  for (const [key, items] of groupsMap.entries()) {
    const scored = items.filter((item) => item.status !== 'execution_error' && item.status !== 'timeout');
    const sealed = items.filter((item) => item.status === 'sealed');
    groups.push({
      key,
      variant: items[0].variant ?? 'G0',
      caseId: items[0].caseId,
      round: items[0].round,
      axis: items[0].axis,
      requestedEffort: items[0].requestedEffort,
      actualEfforts: [...new Set(items.flatMap((i) => i.actualEfforts ?? []))],
      actualModels: [...new Set(items.flatMap((i) => i.actualModels ?? []))],
      totalRuns: items.length,
      sealedRuns: sealed.length,
      executionErrors: items.filter((i) => i.status === 'execution_error' || i.status === 'timeout').length,
      effortVerifiedAll: items.every((i) => i.effortVerified),
      llmTurns: summarizeValues(scored.map((i) => i.llmTurns)),
      outputTokensTotal: summarizeValues(scored.map((i) => i.outputTokensTotal)),
      outputTokensMeanPerTurn: summarizeValues(scored.map((i) => i.outputTokensMeanPerTurn)),
      thinkingCharsTotal: summarizeValues(scored.map((i) => i.thinkingCharsTotal)),
      thinkingCharsMeanPerTurn: summarizeValues(scored.map((i) => i.thinkingCharsMeanPerTurn)),
      singleToolTurnRatio: summarizeValues(scored.map((i) => i.singleToolTurnRatio)),
      wallClockMs: summarizeValues(scored.map((i) => i.wallClockMs)),
      sealDryRunFailTotal: scored.reduce((s, i) => s + (i.sealDryRunFailCount ?? 0), 0),
      crossAxisViolationTotal: scored.reduce((s, i) => s + (i.crossAxisViolationCount ?? 0), 0),
      optionalOver3Count: scored.filter((i) => (i.optionalSuggestionCount ?? 0) > 3).length,
    });
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    stage: stageLabel,
    totalRuns: allMetrics.length,
    groups,
    runs: allMetrics,
  };
  await mkdir(absOut, { recursive: true });
  await writeFile(path.join(absOut, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

  const indexLines = [
    `# ${stageLabel} 逐次审查发现索引（供人工/逐条召回基准核对）`,
    '',
    `生成时间：${summary.generatedAt} | 总运行数：${allMetrics.length}`,
    '',
  ];
  for (const m of allMetrics) {
    indexLines.push(`## ${m.runId}`);
    indexLines.push(
      `- 变体：\`${m.variant ?? 'G0'}\` | 状态：\`${m.status}\` | 实发模型：\`${(m.actualModels ?? []).join(', ') || '无'}\` | 实发 effort：\`${(m.actualEfforts ?? []).join(', ') || '无'}\`（verified=${m.effortVerified}）`,
    );
    indexLines.push(
      `- 轮数 N：${m.llmTurns} | 总输出 Token：${m.outputTokensTotal}（均值 ${m.outputTokensMeanPerTurn}/轮）| 思维链字符：${m.thinkingCharsTotal} | 单工具占比：${Math.round((m.singleToolTurnRatio ?? 0) * 100)}% | sealDryRunFail=${m.sealDryRunFailCount} | crossAxis=${m.crossAxisViolationCount} | 可选建议=${m.optionalSuggestionCount} | 墙钟：${Math.round((m.wallClockMs ?? 0) / 1000)}s`,
    );
    if (m.findingHeadings?.length) {
      indexLines.push('- 阻断发现标题：');
      for (const h of m.findingHeadings) indexLines.push(`  - ${h}`);
    } else {
      indexLines.push('- 阻断发现标题：无');
    }
    if (m.errorSnippet) {
      indexLines.push(`- 错误摘要：\`${m.errorSnippet.replace(/\s+/g, ' ').slice(0, 200)}\``);
    }
    indexLines.push('');
  }
  await writeFile(path.join(absOut, 'findings-index.md'), `${indexLines.join('\n')}\n`);
  return summary;
}

export async function aggregateStageAResults(outDir) {
  return aggregateStageResults(outDir, { stageLabel: 'Stage A', groupByVariant: false });
}

export const STAGE_B_BATCHES = {
  b1: [
    { variant: 'G1', caseId: 'S1', round: 'r1', axis: 'code' },
    { variant: 'G1', caseId: 'S1', round: 'r1', axis: 'verify' },
    { variant: 'G1', caseId: 'M1', round: 'r1', axis: 'code' },
    { variant: 'G1', caseId: 'M1', round: 'r1', axis: 'verify' },
    { variant: 'G2', caseId: 'S1', round: 'r1', axis: 'verify' },
    { variant: 'G2', caseId: 'M1', round: 'r1', axis: 'verify' },
    { variant: 'G2', caseId: 'M1', round: 'r2', axis: 'verify' },
    { variant: 'G2', caseId: 'S1', round: 'r1', axis: 'code' },
  ],
  b2: [
    { variant: 'G0', caseId: 'S1', round: 'r1', axis: 'code' },
    { variant: 'G0', caseId: 'M1', round: 'r1', axis: 'code' },
    { variant: 'G0', caseId: 'S1', round: 'r2', axis: 'code' },
    { variant: 'G0', caseId: 'S1', round: 'r2', axis: 'verify' },
    { variant: 'G0', caseId: 'M1', round: 'r2', axis: 'code' },
    { variant: 'G0', caseId: 'M1', round: 'r2', axis: 'verify' },
    { variant: 'G0', caseId: 'M1', round: 'r3', axis: 'verify' },
    { variant: 'G5', caseId: 'S1', round: 'r2', axis: 'code' },
    { variant: 'G5', caseId: 'S1', round: 'r2', axis: 'verify' },
    { variant: 'G5', caseId: 'M1', round: 'r2', axis: 'code' },
    { variant: 'G5', caseId: 'M1', round: 'r2', axis: 'verify' },
    { variant: 'G5', caseId: 'M1', round: 'r3', axis: 'code' },
    { variant: 'G5', caseId: 'M1', round: 'r3', axis: 'verify' },
  ],
  b2_focused: [
    { variant: 'G1v2', caseId: 'S1', round: 'r1', axis: 'code' },
    { variant: 'G2v2', caseId: 'S1', round: 'r1', axis: 'verify' },
    { variant: 'G5', caseId: 'S1', round: 'r2', axis: 'code' },
    { variant: 'G5', caseId: 'S1', round: 'r2', axis: 'verify' },
    { variant: 'G5', caseId: 'M1', round: 'r2', axis: 'code' },
    { variant: 'G5', caseId: 'M1', round: 'r3', axis: 'code' },
    { variant: 'G5', caseId: 'M1', round: 'r3', axis: 'verify' },
  ],
};

export const STAGE_C_BATCHES = {
  c1_compact: [
    { variant: 'G_combo', caseId: 'S1', round: 'r1', axis: 'code' },
    { variant: 'G_combo', caseId: 'S1', round: 'r1', axis: 'verify' },
    { variant: 'G_combo', caseId: 'M1', round: 'r1', axis: 'code' },
    { variant: 'G_combo', caseId: 'M1', round: 'r3', axis: 'code' },
    { variant: 'G_combo', caseId: 'B1', round: 'r1', axis: 'code' },
    { variant: 'G_combo', caseId: 'B1', round: 'r1', axis: 'verify' },
    { variant: 'G_combo', caseId: 'B1', round: 'r2', axis: 'code' },
  ],
  c2_reverify: [
    { variant: 'G_combo', caseId: 'B1', round: 'r1', axis: 'code' },
    { variant: 'G_combo', caseId: 'S1', round: 'r1', axis: 'code' },
  ],
  c3_s1_guardrail: [
    { variant: 'G_combo', caseId: 'S1', round: 'r1', axis: 'code' },
  ],
};

/** 通用批量消融矩阵调度器（供 Stage B 与 Stage C 共用） */
async function executeBatchReplayMatrix({
  stageLabel,
  batches,
  mainRepo = process.cwd(),
  outDir,
  batch,
  effort = 'low',
  repeats = 1,
  concurrency = 2,
  model = null,
  resume = true,
  timeoutMs = 1500000,
}) {
  const specs = batches[batch];
  if (!specs) throw new Error(`未知 ${stageLabel} 批次：${batch}（可选：${Object.keys(batches).join(', ')}）`);

  const absOut = path.resolve(outDir);
  await mkdir(path.join(absOut, 'runs'), { recursive: true });

  const tasks = [];
  for (let rep = 1; rep <= repeats; rep += 1) {
    for (const s of specs) {
      const runId = `${s.variant}-${s.caseId}-${s.round}-${s.axis}-effort_${effort}-rep${rep}`;
      tasks.push({ ...s, effort, rep, runId });
    }
  }

  let abortedForQuota = false;
  const queue = [];
  for (const task of tasks) {
    if (resume) {
      const existing = await readFile(path.join(absOut, 'runs', task.runId, 'metrics.json'), 'utf8')
        .then(JSON.parse, () => null);
      if (existing?.status === 'sealed') {
        console.log(`[SKIP] ${task.runId} 已完成 sealed，跳过`);
        continue;
      }
    }
    queue.push(task);
  }

  console.log(`${stageLabel} [${batch}] 待执行任务：${queue.length} / 总计划 ${tasks.length}（并发=${concurrency}，effort=${effort}）`);

  let nextIdx = 0;
  const worker = async () => {
    while (!abortedForQuota) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= queue.length) return;
      const task = queue[idx];
      console.log(`[START] (${idx + 1}/${queue.length}) ${task.runId}`);
      const res = await runSingleReplay({
        mainRepo,
        caseId: task.caseId,
        round: task.round,
        axis: task.axis,
        effort: task.effort,
        variant: task.variant,
        rep: task.rep,
        outDir: absOut,
        runIdOverride: task.runId,
        model,
        timeoutMs,
      });
      console.log(
        `[DONE] ${task.runId} status=${res.status} effort=${res.actualEfforts.join(',') || 'none'} turns=${res.llmTurns} outTok=${res.outputTokensTotal} crossAxis=${res.crossAxisViolationCount} dryFail=${res.sealDryRunFailCount} sec=${Math.round(res.wallClockMs / 1000)}`,
      );
      if (res.status === 'execution_error' && RATE_LIMIT_RE.test(res.errorSnippet ?? '')) {
        abortedForQuota = true;
        console.error(`[ABORT] ${task.runId} 触发限流/配额熔断：${res.errorSnippet}`);
        return;
      }
    }
  };

  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, queue.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const summary = await aggregateStageResults(absOut, { stageLabel, groupByVariant: true });
  return { abortedForQuota, summary };
}

/** 批量运行 Stage B 三变量结构消融（支持 batch b1/b2/b2_focused、--resume、并发控制与 429 熔断） */
export async function runStageBMatrix({
  mainRepo = process.cwd(),
  outDir,
  batch = 'b1',
  effort = 'low',
  repeats = 1,
  concurrency = 2,
  model = null,
  resume = true,
  timeoutMs = 1500000,
} = {}) {
  return executeBatchReplayMatrix({
    stageLabel: 'Stage B',
    batches: STAGE_B_BATCHES,
    mainRepo,
    outDir,
    batch,
    effort,
    repeats,
    concurrency,
    model,
    resume,
    timeoutMs,
  });
}

/** 批量运行精简 Stage C 确认与 Case-B1 盲注验收矩阵 */
export async function runStageCMatrix({
  mainRepo = process.cwd(),
  outDir,
  batch = 'c1_compact',
  effort = 'low',
  repeats = 1,
  concurrency = 2,
  model = null,
  resume = true,
  timeoutMs = 1800000,
} = {}) {
  return executeBatchReplayMatrix({
    stageLabel: 'Stage C',
    batches: STAGE_C_BATCHES,
    mainRepo,
    outDir,
    batch,
    effort,
    repeats,
    concurrency,
    model,
    resume,
    timeoutMs,
  });
}

/** 批量运行 Stage A 消融矩阵（支持 --resume、并发控制与 429 熔断） */
export async function runStageAMatrix({
  mainRepo = process.cwd(),
  outDir,
  efforts = ['low', 'medium', 'high'],
  cases = ['S1', 'M1'],
  axes = ['code', 'verify'],
  repeats = 2,
  concurrency = 2,
  model = null,
  resume = true,
  timeoutMs = 900000,
} = {}) {
  const absOut = path.resolve(outDir);
  await mkdir(path.join(absOut, 'runs'), { recursive: true });

  const tasks = [];
  for (let rep = 1; rep <= repeats; rep += 1) {
    for (const effort of efforts) {
      for (const caseId of cases) {
        const resolved = resolveCaseSpec(caseId, null);
        for (const axis of axes) {
          const runId = `${resolved.caseId}-${resolved.round}-${axis}-effort_${effort}-rep${rep}`;
          tasks.push({ caseId: resolved.caseId, round: resolved.round, axis, effort, rep, runId });
        }
      }
    }
  }

  let abortedForQuota = false;
  const queue = [];

  for (const task of tasks) {
    if (resume) {
      const existing = await readFile(path.join(absOut, 'runs', task.runId, 'metrics.json'), 'utf8')
        .then(JSON.parse, () => null);
      if (existing?.status === 'sealed') {
        console.log(`[SKIP] ${task.runId} 已完成 sealed，跳过`);
        continue;
      }
    }
    queue.push(task);
  }

  console.log(`Stage A 待执行任务：${queue.length} / 总计划 ${tasks.length}（并发=${concurrency}）`);

  let nextIdx = 0;
  const worker = async () => {
    while (!abortedForQuota) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= queue.length) return;
      const task = queue[idx];
      console.log(`[START] (${idx + 1}/${queue.length}) ${task.runId}`);
      const res = await runSingleReplay({
        mainRepo,
        caseId: task.caseId,
        round: task.round,
        axis: task.axis,
        effort: task.effort,
        rep: task.rep,
        outDir: absOut,
        model,
        timeoutMs,
      });
      console.log(
        `[DONE] ${task.runId} status=${res.status} effort=${res.actualEfforts.join(',') || 'none'} turns=${res.llmTurns} outTok=${res.outputTokensTotal} sec=${Math.round(res.wallClockMs / 1000)}`,
      );
      if (res.status === 'execution_error' && RATE_LIMIT_RE.test(res.errorSnippet ?? '')) {
        abortedForQuota = true;
        console.error(`[ABORT] ${task.runId} 触发限流/配额熔断：${res.errorSnippet}`);
        return;
      }
    }
  };

  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, queue.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const summary = await aggregateStageAResults(absOut);
  return { abortedForQuota, summary };
}

function parseCliFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!tok.startsWith('--')) throw new Error(`未知位置参数：${tok}`);
    const name = tok.slice(2);
    if (name === 'resume' || name === 'keep-worktree' || name === 'no-overlay') {
      flags[name] = true;
      continue;
    }
    const val = args[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error(`参数 --${name} 缺少值`);
    flags[name] = val;
    i += 1;
  }
  return flags;
}

async function runCli() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    console.log([
      '用法：node tooling/scripts/eval-review-replay.mjs <prepare|probe-effort|run-single|run-stage-a|run-stage-b|run-stage-c|summarize|summarize-stage-b|summarize-stage-c> [参数]',
      '  prepare --case <S1|M1|B1> [--round r1] [--axis code|verify] [--variant G0|G1|G2|G5|G_combo] [--dir <path>] [--no-overlay]',
      '  probe-effort [--efforts default,low,medium,high,xhigh] [--model <model>] [--out <file>]',
      '  run-single --case <S1|M1|B1> --axis <code|verify> --out-dir <dir> [--round r1] [--variant G0] [--effort medium] [--rep 1] [--model <model>] [--timeout-ms 900000]',
      '  run-stage-a --out-dir <dir> [--efforts low,medium,high] [--cases S1,M1] [--axes code,verify] [--repeats 2] [--concurrency 2] [--model <model>] [--resume]',
      '  run-stage-b --out-dir <dir> [--batch b1|b2|b2_focused] [--effort low] [--repeats 1] [--concurrency 2] [--model <model>] [--timeout-ms 1500000] [--resume]',
      '  run-stage-c --out-dir <dir> [--batch c1_compact|c2_reverify|c3_s1_guardrail] [--effort low] [--repeats 1] [--concurrency 2] [--model <model>] [--timeout-ms 1800000] [--resume]',
      '  summarize --out-dir <dir>',
      '  summarize-stage-b --out-dir <dir>',
      '  summarize-stage-c --out-dir <dir>',
    ].join('\n'));
    return;
  }

  const flags = parseCliFlags(rest);
  if (subcommand === 'prepare') {
    const res = await prepareReplayWorktree({
      mainRepo: process.cwd(),
      caseId: flags.case,
      round: flags.round,
      axis: flags.axis ?? 'code',
      variant: flags.variant ?? 'G0',
      worktreeDir: flags.dir,
      overlayPhase0: !flags['no-overlay'],
    });
    console.log(JSON.stringify({
      worktreeDir: res.worktreeDir,
      featureRel: res.featureRel,
      round: res.round,
      variant: res.variant,
      nonce: res.challenge.nonce,
      requiredAxes: res.manifest.requiredAxes,
      changedFiles: res.manifest.changedFiles.length,
      outOfScope: res.manifest.outOfScope.length,
    }, null, 2));
    return;
  }

  if (subcommand === 'probe-effort') {
    const efforts = String(flags.efforts ?? 'default,low,medium,high,xhigh').split(',').map((s) => s.trim()).filter(Boolean);
    const payload = await probeEffortLevels({
      efforts,
      model: flags.model ?? null,
      outFile: flags.out ?? null,
      timeoutMs: Number(flags['timeout-ms'] ?? 120000),
    });
    console.log('| 请求档位 | 实发模型 | 实发 `output_config.effort` | verified | 输出 Token | 思维链字符 | 耗时(ms) | exitCode |');
    console.log('| --- | --- | --- | :---: | ---: | ---: | ---: | ---: |');
    for (const r of payload.results) {
      console.log(`| ${r.requestedEffort} | ${r.actualModel ?? '—'} | ${r.actualOutputConfigEffort ?? '—'} | ${r.verified ? 'YES' : 'NO'} | ${r.outputTokens} | ${r.thinkingChars} | ${r.durationMs} | ${r.exitCode} |`);
    }
    return;
  }

  if (subcommand === 'run-single') {
    const metrics = await runSingleReplay({
      mainRepo: process.cwd(),
      caseId: flags.case,
      round: flags.round ?? 'r1',
      axis: flags.axis,
      variant: flags.variant ?? 'G0',
      effort: flags.effort ?? 'medium',
      rep: Number(flags.rep ?? 1),
      outDir: flags['out-dir'],
      model: flags.model ?? null,
      timeoutMs: Number(flags['timeout-ms'] ?? 900000),
      keepWorktree: Boolean(flags['keep-worktree']),
    });
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  if (subcommand === 'run-stage-a') {
    const efforts = String(flags.efforts ?? 'low,medium,high').split(',').map((s) => s.trim()).filter(Boolean);
    const cases = String(flags.cases ?? 'S1,M1').split(',').map((s) => s.trim()).filter(Boolean);
    const axes = String(flags.axes ?? 'code,verify').split(',').map((s) => s.trim()).filter(Boolean);
    const out = await runStageAMatrix({
      mainRepo: process.cwd(),
      outDir: flags['out-dir'],
      efforts,
      cases,
      axes,
      repeats: Number(flags.repeats ?? 2),
      concurrency: Number(flags.concurrency ?? 2),
      model: flags.model ?? null,
      resume: Boolean(flags.resume),
      timeoutMs: Number(flags['timeout-ms'] ?? 900000),
    });
    console.log(JSON.stringify({ abortedForQuota: out.abortedForQuota, totalRuns: out.summary.totalRuns }, null, 2));
    return;
  }

  if (subcommand === 'run-stage-b') {
    const out = await runStageBMatrix({
      mainRepo: process.cwd(),
      outDir: flags['out-dir'],
      batch: flags.batch ?? 'b1',
      effort: flags.effort ?? 'low',
      repeats: Number(flags.repeats ?? 1),
      concurrency: Number(flags.concurrency ?? 2),
      model: flags.model ?? null,
      resume: Boolean(flags.resume),
      timeoutMs: Number(flags['timeout-ms'] ?? 1500000),
    });
    console.log(JSON.stringify({ abortedForQuota: out.abortedForQuota, totalRuns: out.summary.totalRuns }, null, 2));
    return;
  }

  if (subcommand === 'run-stage-c') {
    const out = await runStageCMatrix({
      mainRepo: process.cwd(),
      outDir: flags['out-dir'],
      batch: flags.batch ?? 'c1_compact',
      effort: flags.effort ?? 'low',
      repeats: Number(flags.repeats ?? 1),
      concurrency: Number(flags.concurrency ?? 2),
      model: flags.model ?? null,
      resume: Boolean(flags.resume),
      timeoutMs: Number(flags['timeout-ms'] ?? 1800000),
    });
    console.log(JSON.stringify({ abortedForQuota: out.abortedForQuota, totalRuns: out.summary.totalRuns }, null, 2));
    return;
  }

  if (subcommand === 'summarize') {
    const summary = await aggregateStageAResults(flags['out-dir']);
    console.log(JSON.stringify({ totalRuns: summary.totalRuns, groups: summary.groups }, null, 2));
    return;
  }

  if (subcommand === 'summarize-stage-b') {
    const summary = await aggregateStageResults(flags['out-dir'], { stageLabel: 'Stage B', groupByVariant: true });
    console.log(JSON.stringify({ totalRuns: summary.totalRuns, groups: summary.groups }, null, 2));
    return;
  }

  if (subcommand === 'summarize-stage-c') {
    const summary = await aggregateStageResults(flags['out-dir'], { stageLabel: 'Stage C', groupByVariant: true });
    console.log(JSON.stringify({ totalRuns: summary.totalRuns, groups: summary.groups }, null, 2));
    return;
  }

  throw new Error(`未知子命令：${subcommand}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().catch((error) => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
