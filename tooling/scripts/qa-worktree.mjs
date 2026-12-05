#!/usr/bin/env node
/**
 * QA 工作流 v4.1 · Worktree-First 治理工具（US-3 / TC03）。
 *
 * 两个子命令：
 *   create <feature> [--link-env <relPath>]  建独立 worktree + 可选环境文件软链，不装依赖、不销毁遗留 worktree
 *   finish <feature> [--apply]              只读预演 / ff-only 归档收口（写操作仅在显式 --apply 且预检全真时发生）
 *
 * 设计红线（对齐 spec 决策 2.1 与 TC03 冻结断言）：
 * - finish 不带 --apply 一律零 git 写：只打印将合入分支、ff 判定、影响面、branch -d 合法性、归档路径。
 * - --apply 前置只读预检三项（可 ff / worktree 干净 / branch -d 合法性）任一为假即零写停下，
 *   打印 git diff --stat 摘要与 3 条人工收口命令，绝不自动 rebase、绝不自动清理。
 * - 预检全真只做确定性链：merge --ff-only → 归档 .scratch/<feature>/ → worktree remove → 小写 branch -d。
 * - ff-only 零源码改动时凭 evidenceTree + qaArtifactsDigest 双指纹未变 + 既有 exit 0 交付日志放行，
 *   不重跑全量交付命令、不重跑阶段 6。当前 evidenceTree 取自 _qa/spec-review-checklist.json
 *   （与 qa-run 日志 # tree: 同为 computeEvidenceTreeDigest 口径），历史双指纹取自 qa-run 落盘的
 *   # tree: 与 # qa-artifacts:，绝不拿 review-package.json 的 treeDigest（computeTreeDigest，含非契约文档）
 *   冒充行为证据树，也不从当前快照反查历史指纹造成恒等自证。
 * - --apply 在合入前对已配置 origin 的仓库刷新远端跟踪 ref；只读预演（不带 --apply）绝不写。
 * - .scratch/ 被 .gitignore 忽略，git status 看不见 ignored 文件；预检显式扫描其他特性的
 *   .scratch/<other>/ 目录，避免 git worktree remove 静默删除其 QA 产物。
 * - 不提供 --confirm-word；「对话二次确认」由「不带 --apply 零写预演 / 带 --apply 才写」对照承担。
 *
 * 本模块只用 node: 内置模块与相对 import（零外部依赖），并与安装模板逐字节同步。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, symlinkSync, mkdirSync, cpSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SPEC_REVIEW_CHECKLIST_FILE } from './qa-spec-review.mjs';

export const WORKTREE_USAGE = [
  '用法: node tooling/scripts/qa-worktree.mjs <create|finish> <feature> [选项]',
  '',
  '  create <feature> [--link-env <relPath>]',
  '      建 feat/<feature> 的独立 worktree；--link-env 指向主仓内存在的文件时生成同名软链，',
  '      不存在则跳过且不报错。不执行任何依赖安装，不销毁既有 worktree。',
  '',
  '  finish <feature> [--apply]',
  '      不带 --apply 为只读预演（零 git 写）；带 --apply 且三项只读预检全真才执行',
  '      ff-only 合入 → .scratch 归档 → worktree remove → branch -d。',
  '      不提供交互确认参数；请先跑预演、人工确认后再加 --apply。',
].join('\n');

/** 解析 argv；未知选项（含 --confirm-word）一律报错，不静默接受。 */
export function parseWorktreeArgs(argv) {
  const [cmd, feature, ...rest] = argv;
  const result = { cmd, feature: feature ?? null, linkEnv: null, apply: false, error: null };
  if (!cmd || !['create', 'finish'].includes(cmd)) {
    result.error = `未知或缺少子命令：${cmd ?? '(空)'}（仅支持 create / finish）`;
    return result;
  }
  if (!feature) {
    result.error = '缺少 <feature> 参数';
    return result;
  }
  const known = cmd === 'create' ? ['--link-env'] : ['--apply'];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--apply' && cmd === 'finish') {
      result.apply = true;
      continue;
    }
    if (arg === '--link-env' && cmd === 'create') {
      result.linkEnv = rest[i + 1] ?? null;
      i += 1;
      if (!result.linkEnv) result.error = '--link-env 缺少 <relPath> 参数';
      continue;
    }
    result.error = `未知选项：${arg}（${cmd} 仅支持 ${known.join(' / ')}）`;
    return result;
  }
  return result;
}

function git(repo, args) {
  return spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function gitOk(repo, args) {
  const r = git(repo, args);
  return r.status === 0;
}

function gitOut(repo, args) {
  const r = git(repo, args);
  return r.status === 0 ? r.stdout.trim() : '';
}

/** 从 git worktree list --porcelain 找 feat/<feature> 对应的 worktree 绝对路径。 */
function findWorktree(repo, branch) {
  const out = git(repo, ['worktree', 'list', '--porcelain']);
  if (out.status !== 0) return null;
  const blocks = out.stdout.split(/\n\n+/);
  for (const block of blocks) {
    const wt = block.match(/^worktree (.+)$/m);
    const br = block.match(/^branch refs\/heads\/(.+)$/m);
    if (wt && br && br[1] === branch) return wt[1].trim();
  }
  return null;
}

/**
 * 主干分支名：取主仓「当前检出的分支」。
 *
 * US-3 / TC03 要求预演、只读预检与 `git merge --ff-only` 实际执行落在同一 ref 上。
 * `git merge` 在 repo 的 cwd 里只会推进当前 HEAD，无法作用于另一个未检出的分支；
 * 因此不能按 main/master 的「名字」猜主干（当 master 存在但 HEAD 在其它分支时，
 * 预检用的 master 与 merge 实际推进的 HEAD 会错配，ff 结论对真实目标失效）。
 * 统一取 `rev-parse --abbrev-ref HEAD`，让预检/打印/合入天然指向同一 ref；
 * detached HEAD 无分支名，退化为 'HEAD'（此时预检的 ff 判定仍以该 ref 为准）。
 */
function mainBranch(repo) {
  const head = gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return head && head !== 'HEAD' ? head : 'HEAD';
}

/**
 * worktree 是否「干净」：git status --porcelain --untracked-files=all 仅放行当前特性的 .scratch/<feature>/ 产物。
 * 严禁放行其他特性的 .scratch/<other>/ 未跟踪文件，避免 merge --ff-only 改写主干后 worktree remove 失败形成半成品态。
 */
function worktreeClean(wtPath, feature = null) {
  const out = git(wtPath, ['status', '--porcelain', '--untracked-files=all']);
  if (out.status !== 0) return false;
  const lines = out.stdout.split('\n').filter(Boolean);
  const allowedPrefix = feature ? `.scratch/${feature}/` : '.scratch/';
  const allowedExact = feature ? `.scratch/${feature}` : '.scratch';
  return lines.every((line) => {
    const p = line.slice(3).trim().replace(/^"|"$/g, '');
    return p === allowedExact || p.startsWith(allowedPrefix);
  });
}

/**
 * ff-only 零源码改动「沿用既有绿灯」判定（纯函数，供直测真/假双态）。
 *
 * 语义对齐 spec.md:61 / qa-plan.md TC03-5：仅当历史双指纹（qa-run 日志封存的
 * # tree: + # qa-artifacts:）与当前双指纹（spec-review-checklist.json 的 evidenceTree +
 * review-package.json 的 qaArtifactsDigest）逐字相等、且存在同 tree 的 exit 0 交付日志时才放行；
 * 任一改动或缺失即不放行。
 * 「不放行」只影响放行声明，不改变确定性 ff-only 链本身（--apply 从不重跑交付命令）。
 */
export function ffOnlyReuseDecision({
  priorEvidenceTree, priorQaArtifactsDigest, evidenceTree, qaArtifactsDigest, greenDeliveryLog,
}) {
  const values = [priorEvidenceTree, priorQaArtifactsDigest, evidenceTree, qaArtifactsDigest];
  const allPresent = values.every((v) => typeof v === 'string' && v.length > 0);
  if (!allPresent) {
    return { reuse: false, reason: '缺少历史或当前指纹记录，无可沿用的同 tree 绿灯证据' };
  }
  if (priorEvidenceTree !== evidenceTree || priorQaArtifactsDigest !== qaArtifactsDigest) {
    return { reuse: false, reason: '双指纹已变（evidenceTree 或 qaArtifactsDigest 不再一致），不沿用既有绿灯放行' };
  }
  if (!greenDeliveryLog) {
    return { reuse: false, reason: '未发现同 tree 的 exit 0 交付日志，不沿用既有绿灯放行' };
  }
  return { reuse: true, reason: '双指纹未变且有同 tree exit 0 交付日志，沿用既有绿灯放行' };
}

/**
 * 只读采集放行判定所需的历史/当前指纹与绿灯日志。
 * - 当前 evidenceTree：.scratch/<feature>/_qa/spec-review-checklist.json 的 evidenceTree
 *   （acceptance 落盘，口径为 computeEvidenceTreeDigest，与 qa-run 日志 # tree: 同源）；
 * - 当前 qaArtifactsDigest：_qa/review-package.json 的 qaArtifactsDigest（computeQaArtifactsDigest）；
 * - 历史双指纹：qa-run 落盘的 evidence/*.log 中 exit 0 日志的 `# tree:` 与 `# qa-artifacts:`。
 *   v4.1 起 qa-run 正式写这两个头字段，二者缺任一即视为无有效历史指纹，不放行；
 *   绝不从当前快照 manifest 反查 qaArtifactsDigest（那只是当前值的恒等自证）。
 * 优先匹配与当前 evidenceTree 一致的绿灯日志，避免早期旧日志遮蔽最终交付日志。
 * 缺文件不抛错，返回 null 字段交由纯函数判为不放行。
 */
function readReuseFingerprints(repo, feature) {
  const result = {
    priorEvidenceTree: null, priorQaArtifactsDigest: null,
    evidenceTree: null, qaArtifactsDigest: null, greenDeliveryLog: false,
  };
  const featureRoot = path.join(repo, '.scratch', feature);
  const artifactDir = path.join(featureRoot, '_qa');
  const checklist = path.join(featureRoot, SPEC_REVIEW_CHECKLIST_FILE);
  const manifest = path.join(artifactDir, 'review-package.json');
  if (existsSync(checklist)) {
    try {
      const data = JSON.parse(readFileSync(checklist, 'utf8'));
      if (typeof data.evidenceTree === 'string' && data.evidenceTree) result.evidenceTree = data.evidenceTree;
    } catch { /* 清单不可解析视为缺字段 */ }
  }
  if (existsSync(manifest)) {
    try {
      const data = JSON.parse(readFileSync(manifest, 'utf8'));
      if (typeof data.qaArtifactsDigest === 'string' && data.qaArtifactsDigest) {
        result.qaArtifactsDigest = data.qaArtifactsDigest;
      }
    } catch { /* 产物不可解析视为缺字段 */ }
  }
  const evidenceDir = path.join(featureRoot, 'evidence');
  if (existsSync(evidenceDir)) {
    let fallback = null;
    for (const name of readdirSync(evidenceDir).sort()) {
      if (!name.endsWith('.log')) continue;
      let text = '';
      try { text = readFileSync(path.join(evidenceDir, name), 'utf8'); } catch { continue; }
      if (!/^# exit: 0\s*$/m.test(text)) continue;
      const tree = text.match(/^# tree:\s*(\S+)\s*$/m)?.[1] ?? null;
      const artifacts = text.match(/^# qa-artifacts:\s*(\S+)\s*$/m)?.[1] ?? null;
      // 两个头字段必须同时存在：缺任一说明不是 v4.1 真实 qa-run 日志（或日志被手造/截断），不放行。
      if (!tree || !artifacts) continue;
      const candidate = { priorEvidenceTree: tree, priorQaArtifactsDigest: artifacts, greenDeliveryLog: true };
      if (result.evidenceTree && tree === result.evidenceTree) {
        return { ...result, ...candidate };
      }
      if (!fallback) fallback = candidate;
    }
    if (fallback) return { ...result, ...fallback };
  }
  return result;
}

/**
 * 扫描 worktree 内其他特性的 .scratch/<other>/ 目录。
 * .scratch/ 在 .gitignore 中，git status --porcelain --untracked-files=all 看不见 ignored 文件；
 * 若放行，git worktree remove 会连同这些目录静默删除（数据丢失）。只统计「目录名 !== 当前特性」的
 * 目录项，忽略 .scratch/.gitignore 之类文件，避免正常收口被误拦。
 */
function foreignScratchDirs(wtPath, feature) {
  const scratch = path.join(wtPath, '.scratch');
  if (!existsSync(scratch) || !feature) return [];
  try {
    return readdirSync(scratch, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== feature)
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * finish 只读预检（供预演与 --apply 共用，绝不写）。
 * 四项：可 ff（含分支已合入主干、或 PR 已合入 origin/<主干> 且本地主干可 ff 到远端）、
 * worktree 干净（仅放行当前特性 .scratch/<feature>/）、无其他特性 ignored .scratch/<other>/、
 * branch -d 合法性。
 */
export function finishPreflight({ repoRoot, wtPath, branch, main, feature = null }) {
  const resolvedFeature = feature ?? (branch.startsWith('feat/') ? branch.slice(5) : null);
  const alreadyMerged = gitOk(repoRoot, ['merge-base', '--is-ancestor', branch, main]);
  const ffPossible = gitOk(repoRoot, ['merge-base', '--is-ancestor', main, branch]);
  // 远端主干 ref 不能硬拼 `origin/<当前检出分支>`：本仓可能出现当前分支名（master_newjob）
  // 与远端主干名（master）不同。优先解析 origin/HEAD 符号引用拿到真正的远端主干，
  // 无 origin/HEAD 时退回 origin/<main>；两者都需 rev-parse --verify 确认存在。
  const headRef = gitOut(repoRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const remoteCandidates = [...new Set([headRef, main !== 'HEAD' ? `origin/${main}` : null].filter(Boolean))];
  const remoteRef = remoteCandidates.find((ref) => gitOk(repoRoot, ['rev-parse', '--verify', `refs/remotes/${ref}`])) ?? null;
  const prMergedRemote = Boolean(remoteRef)
    && gitOk(repoRoot, ['merge-base', '--is-ancestor', branch, remoteRef])
    && gitOk(repoRoot, ['merge-base', '--is-ancestor', main, remoteRef]);
  const canMerge = ffPossible || alreadyMerged || prMergedRemote;
  const clean = worktreeClean(wtPath, resolvedFeature);
  const foreignScratch = foreignScratchDirs(wtPath, resolvedFeature);
  const branchDeletable = canMerge && clean && foreignScratch.length === 0;
  const diffStat = gitOut(repoRoot, ['diff', `${main}..${branch}`, '--stat']);
  return {
    ok: canMerge && clean && foreignScratch.length === 0 && branchDeletable,
    foreignScratch,
    ffPossible: canMerge,
    alreadyMerged,
    prMergedRemote,
    remoteRef: prMergedRemote ? remoteRef : null,
    clean,
    branchDeletable,
    diffStat,
    archiveFrom: path.join(wtPath, '.scratch'),
    archiveTo: path.join(repoRoot, '.scratch'),
  };
}

/** 3 条人工收口命令（预检失败时打印，不自动执行）。 */
function manualCloseout(branch, main) {
  return [
    `1) git -C <主仓> merge --ff-only ${branch}  # 或人工 rebase 后再合入`,
    `2) node tooling/scripts/qa-run.mjs .scratch/<feature> <标签> -- <交付命令>  # 重跑交付验证`,
    `3) node tooling/scripts/qa-worktree.mjs finish <feature> --apply  # 预检全真后再收口`,
  ];
}

function printPlan({ feature, branch, main, preflight }) {
  const lines = [
    `[finish 预演] 特性：${feature}`,
    `将合入分支：${branch} → 主干 ${main}`,
    `ff 判定：${preflight.ffPossible ? '可快进（主干是特性分支的祖先）' : '不可快进（主干已领先，需人工 rebase）'}`,
    `worktree 干净：${preflight.clean ? '是' : '否（存在范围外未提交改动）'}`,
    `其他特性 .scratch 目录：${preflight.foreignScratch.length ? `有（${preflight.foreignScratch.join('、')}；ignored、git status 不可见，remove 会静默删除）` : '无'}`,
    `branch -d 合法性：${preflight.branchDeletable ? '合法（小写 -d 可删）' : '不合法（未完全合入或 worktree 未清理）'}`,
    `影响面（git diff ${main}..${branch} --stat）：`,
    preflight.diffStat || '  （无改动）',
    `归档路径：${preflight.archiveFrom}/${feature}/ → ${preflight.archiveTo}/${feature}/`,
    '',
    '以上为只读预演，未执行任何 git 写操作。请人工对话二次确认后加 --apply 才进入合入链。',
  ];
  return lines.join('\n');
}

function createWorktree(repo, args) {
  const branch = `feat/${args.feature}`;
  if (!gitOk(repo, ['rev-parse', '--verify', branch])) {
    return { code: 1, out: '', err: `分支 ${branch} 不存在；请先创建该特性分支。` };
  }
  // 固定 worktree 目录：主仓同级 <basename>-wt-<feature>
  const wtPath = path.join(path.dirname(repo), `${path.basename(repo)}-wt-${args.feature}`);
  if (existsSync(wtPath)) {
    return { code: 1, out: '', err: `worktree 目录已存在：${wtPath}；请先人工确认，不自动销毁。` };
  }
  const added = git(repo, ['worktree', 'add', wtPath, branch]);
  if (added.status !== 0) {
    return { code: 1, out: added.stdout, err: `git worktree add 失败：${added.stderr.trim()}` };
  }
  const notes = [`[create] 已建独立 worktree：${wtPath}（分支 ${branch}）`];
  // 只读提醒遗留 worktree（不销毁）：区分「未合入（勿删）」与「已合入（可人工清理）」。
  // 必须同时排除新建的 wtPath 与主仓自身，否则干净仓每次 create 都会把主仓算作遗留 worktree。
  const main = mainBranch(repo);
  const selfPaths = new Set([path.resolve(wtPath), path.resolve(repo)]);
  const others = gitOut(repo, ['worktree', 'list', '--porcelain'])
    .split(/\n\n+/)
    .map((block) => ({
      path: block.match(/^worktree (.+)$/m)?.[1]?.trim(),
      branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1]?.trim() ?? null,
    }))
    .filter((w) => w.path && !selfPaths.has(path.resolve(w.path)));
  if (others.length) {
    notes.push(`[create] 提醒：当前仍有 ${others.length} 个其他 worktree，本命令不销毁任何遗留 worktree。`);
    for (const w of others) {
      // detached / bare worktree 无 branch 行，未合入判定无法进行，降级为人工确认
      if (!w.branch) {
        notes.push(`  - ${w.path}：detached/bare 无分支名，未合入判定无法进行，请人工确认后再清理。`);
        continue;
      }
      const count = git(repo, ['rev-list', '--count', `${main}..${w.branch}`]);
      if (count.status !== 0) {
        notes.push(`  - ${w.branch}（${w.path}）：git rev-list 退出 ${count.status}，未合入判定无法进行，请人工确认后再清理。`);
        continue;
      }
      const ahead = Number.parseInt(count.stdout.trim(), 10);
      notes.push(Number.isFinite(ahead) && ahead > 0
        ? `  - ${w.branch}（${w.path}）：未合入 ${ahead} 个提交（勿删）`
        : `  - ${w.branch}（${w.path}）：已合入主干、可人工清理`);
    }
  }
  // --link-env：存在则软链，不存在则跳过且不报错
  if (args.linkEnv) {
    const src = path.join(repo, args.linkEnv);
    if (existsSync(src)) {
      const dest = path.join(wtPath, args.linkEnv);
      mkdirSync(path.dirname(dest), { recursive: true });
      if (!existsSync(dest)) symlinkSync(path.resolve(src), dest);
      notes.push(`[create] 已软链环境文件：${args.linkEnv}`);
    } else {
      notes.push(`[create] --link-env 指向的路径不存在，跳过软链：${args.linkEnv}`);
    }
  }
  notes.push('[create] 未执行任何依赖安装。');
  return { code: 0, out: notes.join('\n'), err: '' };
}

function archiveScratch(wtPath, repo, feature) {
  const from = path.join(wtPath, '.scratch', feature);
  if (!existsSync(from)) return false;
  const to = path.join(repo, '.scratch', feature);
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, force: true });
  return true;
}

function finishWorktree(repo, args) {
  const branch = `feat/${args.feature}`;
  const main = mainBranch(repo);
  const wtPath = findWorktree(repo, branch);
  if (!wtPath) {
    return { code: 1, out: '', err: `未找到分支 ${branch} 对应的 worktree；请先用 create 建立，或人工核对 git worktree list。` };
  }

  // 先做零写预检：只读预演与预检失败都必须在任何 git 写（含 fetch 改 refs/remotes）之前返回，
  // 保证「零写停下」时连远端跟踪 ref 都没动。
  const initial = finishPreflight({ repoRoot: repo, wtPath, branch, main, feature: args.feature });

  // 不带 --apply：只读预演，零 git 写
  if (!args.apply) {
    return { code: 0, out: printPlan({ feature: args.feature, branch, main, preflight: initial }), err: '' };
  }

  // --apply 预检任一为假：零写停下并返回非零退出码 + diff 摘要 + 3 条收口命令
  if (!initial.ok) {
    const reasons = [];
    if (!initial.ffPossible) reasons.push('主干已领先、无法 ff（需人工 rebase 后重试，本命令不自动 rebase）');
    if (!initial.clean) reasons.push('worktree 含范围外未提交改动');
    if (initial.foreignScratch.length) {
      reasons.push(`worktree 含其他特性 .scratch/<other>/（${initial.foreignScratch.join('、')}；ignored、git status 不可见，git worktree remove 会静默删除其 QA 产物）`);
    }
    if (!initial.branchDeletable) reasons.push('小写 branch -d 合法性不足（分支未完全合入或 worktree 未清理）');
    const lines = [
      `[finish --apply] 只读预检未通过，已在零写状态停下（worktree 未删、.scratch/ 未移、branch -d 未执行）。`,
      `预检失败原因：${reasons.join('；')}`,
      `只读影响面（git diff ${main}..${branch} --stat）：`,
      initial.diffStat || '  （无改动）',
      '',
      '人工收口命令（本命令不自动执行）：',
      ...manualCloseout(branch, main),
    ];
    return { code: 1, out: lines.join('\n'), err: '' };
  }

  // 仅当预检全真、尚未本地合入、且远端已配置时刷新远端跟踪 ref（PR 已合入 origin/<主干> 的场景）。
  // 用全量 `git fetch origin` 而非 `git fetch origin <main>`：本仓可能出现「当前检出分支名（main=master_newjob）
  // 与远端主干名（master）不同」，按当前分支名取 ref 会因找不到同名远端分支误杀；全量 fetch 只刷新
  // refs/remotes/*，不动工作树、本地分支与 .scratch/。失败返回非零，不在过期 ref 上继续合入链。
  let fetchNote = '';
  let preflight = initial;
  if (!initial.alreadyMerged && main !== 'HEAD' && gitOk(repo, ['config', '--get', 'remote.origin.url'])) {
    const fetched = git(repo, ['fetch', 'origin']);
    if (fetched.status !== 0) {
      return { code: 1, out: '', err: `git fetch origin 失败，已在零写状态停下：${fetched.stderr.trim()}` };
    }
    fetchNote = 'git fetch origin（刷新远端跟踪 ref）';
    // fetch 后重算预检，让 prMergedRemote / remoteRef 用刷新后的远端 ref 判定
    preflight = finishPreflight({ repoRoot: repo, wtPath, branch, main, feature: args.feature });
  }

  // 预检全真：确定性 ff-only 链（命令序列中不出现 rebase）
  const steps = [];
  if (fetchNote) steps.push(fetchNote);
  const mergeTarget = preflight.prMergedRemote && !preflight.alreadyMerged ? preflight.remoteRef : branch;
  if (!preflight.alreadyMerged) {
    const merged = git(repo, ['merge', '--ff-only', mergeTarget]);
    if (merged.status !== 0) {
      return {
        code: 1,
        out: '',
        err: `merge --ff-only ${mergeTarget} 失败，已在零写状态停下（不自动 rebase）：${merged.stderr.trim()}\n${manualCloseout(branch, main).join('\n')}`,
      };
    }
    steps.push(`merge --ff-only ${mergeTarget}`);
  } else {
    steps.push(`${branch} 已合入主干 ${main}，跳过 merge --ff-only`);
  }

  const archived = archiveScratch(wtPath, repo, args.feature);
  steps.push(archived ? `归档 ${wtPath}/.scratch/${args.feature}/ → ${repo}/.scratch/${args.feature}/` : `归档 .scratch/${args.feature}/（无产物，跳过）`);
  // 归档完成后清理 worktree 内已复制的 QA 产物，使 git worktree remove（不带 --force）可干净执行；
  // 仅清理本特性 .scratch 产物，不触碰任何源码或用户文件。
  const scratchFrom = path.join(wtPath, '.scratch', args.feature);
  if (existsSync(scratchFrom)) rmSync(scratchFrom, { recursive: true, force: true });
  steps.push('清理 worktree 内已归档的 .scratch/<feature>/');

  const removed = git(repo, ['worktree', 'remove', wtPath]);
  if (removed.status !== 0) {
    return { code: 1, out: '', err: `worktree remove 失败：${removed.stderr.trim()}` };
  }
  steps.push('git worktree remove');

  const deleted = git(repo, ['branch', '-d', branch]);
  if (deleted.status !== 0) {
    return { code: 1, out: '', err: `git branch -d ${branch} 失败：${deleted.stderr.trim()}` };
  }
  steps.push('git branch -d（小写 -d）');

  // 放行声明由真实指纹判定驱动（不再是空实现的常量文案）：合入后读取主仓产物，
  // 当前 evidenceTree 取 spec-review-checklist.json（行为证据树口径），历史取 qa-run 日志双头字段。
  const reuse = ffOnlyReuseDecision(readReuseFingerprints(repo, args.feature));
  const lines = [
    `[finish --apply] 确定性 ff-only 链已执行（命令序列仅含 ff-only 合入、归档、worktree remove、branch -d）：`,
    ...steps.map((s, i) => `  ${i + 1}. ${s}`),
    '',
    reuse.reuse
      ? `ff-only 零源码改动：evidenceTree + qaArtifactsDigest 双指纹未变，沿用既有同 tree、exit 0 交付日志放行；`
      : `ff-only 零源码改动：${reuse.reason}；本次仅做确定性 ff-only 合入，不声明沿用既有绿灯。`,
    '不重跑全量交付命令、不重跑已封存阶段 6 独立审查。',
  ];
  return { code: 0, out: lines.join('\n'), err: '' };
}

/** CLI 主入口：返回 {code, out, err}，由调用方决定打印与退出码。 */
export function runWorktree(argv, repo = process.cwd()) {
  const args = parseWorktreeArgs(argv);
  if (args.error) return { code: 2, out: '', err: `${args.error}\n\n${WORKTREE_USAGE}` };
  if (argv[0] === '--help' || argv[0] === '-h') return { code: 0, out: WORKTREE_USAGE, err: '' };
  return args.cmd === 'create' ? createWorktree(repo, args) : finishWorktree(repo, args);
}

// 仅当作为 CLI 直接运行时打印输出并设置退出码；被 import 时保持纯净。
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(`${WORKTREE_USAGE}\n`);
    process.exit(0);
  }
  const r = runWorktree(argv);
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
