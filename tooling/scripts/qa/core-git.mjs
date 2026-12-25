/**
 * QA 工作流（Schema 7 · vNext³）Git 树基线、双树 OID、状态持久化与事件流底层原语。
 * 全程零污染主仓 .git/index，且不包含任何宿主仓特定标识。
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const QA_DIR = '_qa';
export const STATE_FILE = '_qa/state.json';
const MAX_TEXT_BYTES = 512 * 1024;
const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf', '.zip', '.tar', '.gz',
  '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.webm', '.mov', '.sqlite', '.db', '.wasm', '.otf',
]);
const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.css', '.scss',
  '.html', '.yml', '.yaml', '.txt', '.sh', '.sql', '.prisma', '.svg', '.gitignore',
]);
const DOC_TOP_FILES = new Set(['DESIGN.md', 'GLOSSARY.md', 'CLAUDE.md', 'AGENTS.md', 'CONTEXT.md', 'README.md']);

/** 计算字符串或 Buffer 的 SHA-256 十六进制摘要 */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** 同步执行 Git 命令并在非零退出时抛出中文诊断 */
export function git(root, args, { input, env, allowFail = false } = {}) {
  try {
    const stdout = execFileSync('git', args, {
      cwd: root,
      input,
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
      env: env ? { ...process.env, ...env } : process.env,
    });
    return { status: 0, stdout };
  } catch (err) {
    if (allowFail) return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    const detail = (err.stderr || err.stdout || err.message || '').toString().trim();
    throw new Error(`git ${args.join(' ')} 执行失败：${detail}`);
  }
}

/** 解析当前 Git 仓库根目录 */
export function resolveRepoRoot(cwd = process.cwd()) {
  return path.resolve(git(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());
}

function trimEdges(text) {
  let s = String(text ?? '').trim().replaceAll('\\', '/');
  if (s.startsWith('./')) s = s.slice(2);
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

/** 解析特性目录路径，并限制在仓库 .scratch/ 之下 */
export function resolveFeatureDir(root, featureArg) {
  const raw = trimEdges(featureArg);
  if (!raw) throw new Error('缺少特性目录参数 <featureDir>');
  const rel = raw.startsWith('.scratch/') ? raw : path.posix.join('.scratch', raw);
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error(`特性目录越界：${featureArg}`);
  return { abs, rel };
}

/** 规范化作用域路径列表，自动剔除 .scratch 与越界路径 */
export function normalizeScopes(scopes) {
  const seen = new Set();
  for (const item of scopes ?? []) {
    const clean = trimEdges(item);
    if (!clean || clean === '.' || clean === '..' || path.posix.isAbsolute(clean) || clean.startsWith('../')) continue;
    if (clean === '.scratch' || clean.startsWith('.scratch/')) continue;
    seen.add(clean);
  }
  return [...seen].sort();
}

/** 统一文件分类器：取代分散的测试/文档/样式/非运行时判断 */
export function classifyFile(relPath, plugin = null) {
  const rel = trimEdges(relPath);
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel) || rel.includes('__tests__')) return 'test';
  if (rel.endsWith('.md') || DOC_TOP_FILES.has(path.posix.basename(rel)) || rel.startsWith('docs/')) return 'doc';
  if (['.css', '.scss', '.less'].some((ext) => rel.endsWith(ext))) return 'style';
  if (plugin?.isNonRuntimeFile?.(rel) || rel.startsWith('tooling/')) return 'tooling';
  return 'runtime';
}

function isSensitiveOrBinaryName(relPath) {
  const base = path.posix.basename(relPath);
  if (base === '.env' || (base.startsWith('.env.') && !/\.(example|sample|template)$/i.test(base))) return true;
  if (/\.(pem|key|p12|keystore|jks)$/i.test(base) || /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.|$)/i.test(base)) return true;
  return BINARY_EXTS.has(path.posix.extname(base).toLowerCase());
}

/** 列出作用域内受跟踪与未忽略的工作区文件 */
export function listScopeFiles(root, scopes) {
  const clean = normalizeScopes(scopes);
  if (!clean.length) return [];
  const out = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...clean]).stdout;
  return [...new Set(out.split('\0').filter(Boolean))].sort();
}

async function writeTempTree(root, entries) {
  if (!entries.length) return EMPTY_TREE_OID;
  const idxPath = path.join(os.tmpdir(), `qa-idx-${process.pid}-${randomUUID()}`);
  try {
    const info = `${entries.map((e) => `${e.mode} ${e.oid}\t${e.path}`).join('\0')}\0`;
    git(root, ['update-index', '-z', '--index-info'], { input: info, env: { GIT_INDEX_FILE: idxPath } });
    return git(root, ['write-tree'], { env: { GIT_INDEX_FILE: idxPath } }).stdout.trim();
  } finally {
    await rm(idxPath, { force: true }).catch(() => {});
  }
}

/** 计算给定路径集或 scopes 的工作区不可变 Git Tree OID，绝不污染主仓索引 */
export async function computeCodeTreeOid(root, scopes) {
  const files = listScopeFiles(root, scopes);
  if (!files.length) return EMPTY_TREE_OID;
  const entries = [];
  const regPaths = [];
  const regModes = [];
  for (const rel of files) {
    if (isSensitiveOrBinaryName(rel)) continue;
    const info = await lstat(path.join(root, rel)).catch(() => null);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      const oid = git(root, ['hash-object', '-w', '--stdin'], { input: await readlink(path.join(root, rel)) }).stdout.trim();
      entries.push({ mode: '120000', oid, path: rel });
    } else if (info.isFile() && info.size <= MAX_TEXT_BYTES) {
      const buf = await readFile(path.join(root, rel));
      if (buf.includes(0)) continue;
      regPaths.push(rel);
      regModes.push((info.mode & 0o111) ? '100755' : '100644');
    }
  }
  if (regPaths.length) {
    const oids = git(root, ['hash-object', '-w', '--stdin-paths'], { input: `${regPaths.join('\n')}\n` }).stdout.trim().split('\n');
    for (let i = 0; i < regPaths.length; i += 1) entries.push({ mode: regModes[i], oid: oids[i], path: regPaths[i] });
  }
  return writeTempTree(root, entries);
}

/** 计算双树 OID 中的「运行时 + 跨包依赖」树 OID（排除 doc、排除无关 3D 并发文件） */
export async function computeRuntimeDepsOid(root, scopes, extraDeps = [], plugin = null) {
  const scopeFiles = listScopeFiles(root, scopes).filter((f) => classifyFile(f, plugin) !== 'doc');
  const depFiles = (extraDeps ?? []).map(trimEdges).filter((f) => f && classifyFile(f, plugin) !== 'doc');
  const union = [...new Set([...scopeFiles, ...depFiles])].sort();
  return union.length ? computeCodeTreeOid(root, union) : EMPTY_TREE_OID;
}

/** 从 commit 捕获作用域基线树 OID */
export async function computeBaseTreeOid(root, baseCommit, scopes) {
  const clean = normalizeScopes(scopes);
  if (!clean.length) return EMPTY_TREE_OID;
  const out = git(root, ['ls-tree', '-r', '-z', baseCommit, '--', ...clean], { allowFail: true });
  if (out.status !== 0 || !out.stdout) return EMPTY_TREE_OID;
  const candidates = [];
  for (const rec of out.stdout.split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t');
    const [mode, type, oid] = rec.slice(0, tab).split(' ');
    const rel = rec.slice(tab + 1);
    if (type !== 'blob' || isSensitiveOrBinaryName(rel)) continue;
    candidates.push({ mode, oid, path: rel });
  }
  if (!candidates.length) return EMPTY_TREE_OID;
  const sizes = new Map();
  for (const line of git(root, ['cat-file', '--batch-check=%(objectsize) %(objectname)'], { input: `${candidates.map((c) => c.oid).join('\n')}\n` }).stdout.split('\n').filter(Boolean)) {
    const sp = line.indexOf(' ');
    if (sp > 0) sizes.set(line.slice(sp + 1).trim(), Number(line.slice(0, sp)));
  }
  const entries = [];
  for (const c of candidates) {
    const sz = sizes.get(c.oid);
    if (!Number.isFinite(sz) || sz > MAX_TEXT_BYTES) continue;
    const ext = path.posix.extname(path.posix.basename(c.path)).toLowerCase();
    if (!TEXT_EXTS.has(ext) && c.mode !== '120000') {
      if (execFileSync('git', ['cat-file', 'blob', c.oid], { cwd: root, maxBuffer: MAX_TEXT_BYTES + 1024 }).includes(0)) continue;
    }
    entries.push(c);
  }
  return writeTempTree(root, entries);
}

async function mergeTreeOids(root, treeA, treeB) {
  if (treeA === EMPTY_TREE_OID) return treeB;
  if (treeB === EMPTY_TREE_OID) return treeA;
  const idxPath = path.join(os.tmpdir(), `qa-merge-idx-${process.pid}-${randomUUID()}`);
  try {
    git(root, ['read-tree', treeA], { env: { GIT_INDEX_FILE: idxPath } });
    const out = git(root, ['ls-tree', '-r', '-z', treeB]).stdout;
    if (out) {
      const entries = out.split('\0').filter(Boolean).map((rec) => {
        const tab = rec.indexOf('\t');
        const [mode, type, oid] = rec.slice(0, tab).split(' ');
        return type === 'blob' ? `${mode} ${oid}\t${rec.slice(tab + 1)}` : null;
      }).filter(Boolean);
      if (entries.length) git(root, ['update-index', '-z', '--index-info'], { input: `${entries.join('\0')}\0`, env: { GIT_INDEX_FILE: idxPath } });
    }
    return git(root, ['write-tree'], { env: { GIT_INDEX_FILE: idxPath } }).stdout.trim();
  } finally {
    await rm(idxPath, { force: true }).catch(() => {});
  }
}

/** 计算两棵 Git Tree OID 之间的差异文件清单与 patch */
export function diffTreeOids(root, baseOid, headOid, { unified = 8, paths } = {}) {
  if (baseOid === headOid) return { files: [], patch: '' };
  const pathArgs = paths?.length ? ['--', ...paths] : [];
  const tokens = git(root, ['diff-tree', '-r', '-M', '-z', '--name-status', baseOid, headOid, ...pathArgs]).stdout.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (status.startsWith('R') || status.startsWith('C')) {
      files.push({ status: status[0], oldPath: tokens[i + 1], path: tokens[i + 2] });
      i += 2;
    } else {
      files.push({ status, path: tokens[i + 1] });
      i += 1;
    }
  }
  const patch = git(root, ['diff-tree', '-p', '-r', '-M', `-U${unified}`, baseOid, headOid, ...pathArgs]).stdout;
  return { files, patch };
}

/** 提取两棵 Git Tree 之间的新增/修改精确行号集合 */
export function getChangedLineMap(root, baseOid, headOid) {
  const map = new Map();
  if (baseOid === headOid) return map;
  let currentFile = null;
  for (const line of git(root, ['diff-tree', '-p', '-r', '-M', '-U0', baseOid, headOid]).stdout.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6).trim();
      if (!map.has(currentFile)) map.set(currentFile, new Set());
    } else if (line.startsWith('+++ /dev/null')) currentFile = null;
    else if (currentFile && line.startsWith('@@ ')) {
      const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      const set = map.get(currentFile);
      for (let ln = start; ln < start + count; ln += 1) set.add(ln);
    }
  }
  return map;
}

/** 计算当前 Git 工作树稳定隔离 ID（区分主仓与各 worktree） */
export function getWorktreeId(root) {
  return sha256(path.resolve(root, git(root, ['rev-parse', '--git-dir']).stdout.trim())).slice(0, 12);
}

/** 在临时隔离 git worktree 中执行回调，并在 finally 中强制清理 */
export async function withIsolatedWorktree(root, refOrTreeOid, fn) {
  const wtDir = path.join(os.tmpdir(), `qa-wt-${process.pid}-${randomUUID().slice(0, 8)}`);
  const type = git(root, ['cat-file', '-t', refOrTreeOid]).stdout.trim();
  const targetCommit = type === 'tree'
    ? git(root, ['commit-tree', refOrTreeOid, '-m', 'qa-isolated-snapshot']).stdout.trim()
    : refOrTreeOid;
  try {
    git(root, ['worktree', 'add', '--detach', wtDir, targetCommit]);
    return await fn(wtDir);
  } finally {
    git(root, ['worktree', 'remove', '--force', wtDir], { allowFail: true });
    await rm(wtDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 列出工作区未提交变更或未跟踪文件路径（自动排除 .scratch 产物） */
export function listDirtyFiles(root, pathspecs = []) {
  const out = git(root, ['status', '--porcelain', '-z', '--untracked-files=all', ...(pathspecs.length ? ['--', ...pathspecs] : [])], { allowFail: true });
  if (out.status !== 0 || !out.stdout) return [];
  const tokens = out.stdout.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const p = trimEdges(tokens[i].slice(3));
    if (p && p !== '.scratch' && !p.startsWith('.scratch/')) files.push(p);
    if (tokens[i].slice(0, 2).includes('R') || tokens[i].slice(0, 2).includes('C')) i += 1;
  }
  return [...new Set(files)].sort();
}

/** 判别路径是否落在白名单作用域内 */
export function isPathInScopes(relPath, scopes) {
  const clean = trimEdges(relPath);
  return normalizeScopes(scopes).some((s) => clean === s || clean.startsWith(`${s}/`));
}

/** 分离作用域外脏文件为「本特性直接关联越界」与「无关并发改动」 */
export function findRelatedDirtyOutsideScopes(root, scopes, relatedFiles) {
  const relatedSet = new Set((relatedFiles ?? []).map(trimEdges).filter(Boolean));
  const relatedOutside = [];
  const unrelatedOutside = [];
  for (const f of listDirtyFiles(root)) {
    if (isPathInScopes(f, scopes)) continue;
    if (relatedSet.has(f)) relatedOutside.push(f);
    else unrelatedOutside.push(f);
  }
  return { relatedOutside, unrelatedOutside };
}

export async function readState(featureDir) {
  const raw = await readFile(path.join(featureDir, STATE_FILE), 'utf8').catch(() => null);
  return raw ? JSON.parse(raw) : null;
}

export async function writeState(featureDir, state) {
  const target = path.join(featureDir, STATE_FILE);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

/** 追加单行 JSON 事件到 _qa/events.jsonl */
export async function appendEvent(featureDir, event) {
  const target = path.join(featureDir, QA_DIR, 'events.jsonl');
  await mkdir(path.dirname(target), { recursive: true });
  await appendFile(target, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, 'utf8');
}

/** 并发安全的读取-修改-写入，保护磁盘已封存 review 与更新的命令证据 */
export async function writeStateMerged(featureDir, mutator) {
  const disk = await readState(featureDir);
  const base = disk ? structuredClone(disk) : {};
  const draft = typeof mutator === 'function' ? await mutator(structuredClone(base)) : { ...base, ...mutator };
  if (disk?.review?.sealedAt && !draft.review?.sealedAt) draft.review = disk.review;
  if (disk?.commands) {
    draft.commands = { ...(draft.commands ?? {}) };
    for (const [lbl, entry] of Object.entries(disk.commands)) {
      const cur = draft.commands[lbl];
      if (!cur) { draft.commands[lbl] = entry; continue; }
      if (entry?.firstFail && !cur.firstFail) cur.firstFail = entry.firstFail;
      if (entry?.latest?.at && (!cur.latest?.at || entry.latest.at > cur.latest.at)) cur.latest = entry.latest;
    }
  }
  await writeState(featureDir, draft);
  return draft;
}

/** 初始化或扩展作用域基线：--add 默认从 baseCommit 合并（除非显式 --absorb-dirty-add），根治新增代码被吞噬 */
export async function initFeatureState(root, featureDir, scopes, { fromBase, acceptDirty = false, absorbDirtyAdd = false, add = false } = {}) {
  const existing = await readState(featureDir);
  const cleanScopes = normalizeScopes(scopes);
  if (!cleanScopes.length) throw new Error('请至少提供一个有效的代码作用域路径');
  if (add) {
    if (!existing) throw new Error('尚未初始化 _qa/state.json，请先运行 init');
    const merged = normalizeScopes([...existing.scopes, ...cleanScopes]);
    const addedScopes = merged.filter((s) => !existing.scopes.includes(s));
    let baseTreeOid = existing.baseTreeOid;
    if (addedScopes.length) {
      const addedOid = absorbDirtyAdd
        ? await computeCodeTreeOid(root, addedScopes)
        : await computeBaseTreeOid(root, existing.baseCommit, addedScopes);
      baseTreeOid = await mergeTreeOids(root, existing.baseTreeOid, addedOid);
    }
    const dirtyBaselineFiles = absorbDirtyAdd
      ? [...new Set([...(existing.dirtyBaselineFiles ?? []), ...listDirtyFiles(root, addedScopes)])].sort()
      : existing.dirtyBaselineFiles;
    const updated = { ...existing, scopes: merged, baseTreeOid, ...(dirtyBaselineFiles ? { dirtyBaselineFiles } : {}) };
    await writeState(featureDir, updated);
    await appendEvent(featureDir, { type: 'init_add', addedScopes, absorbDirtyAdd });
    return updated;
  }
  if (existing && !acceptDirty) {
    throw new Error('特性已存在 _qa/state.json；如需扩大作用域请加 --add');
  }
  const baseCommit = git(root, ['rev-parse', fromBase || 'HEAD']).stdout.trim();
  const dirty = git(root, ['status', '--porcelain', '--', ...cleanScopes]).stdout.trim();
  if (dirty && !acceptDirty && !fromBase) {
    throw new Error(`作用域存在未提交改动，请在干净状态 init 或显式传入 --accept-dirty：\n${dirty}`);
  }
  const baseTreeOid = acceptDirty
    ? await computeCodeTreeOid(root, cleanScopes)
    : await computeBaseTreeOid(root, baseCommit, cleanScopes);
  const state = {
    schemaVersion: 7,
    baseCommit,
    baseTreeOid,
    acceptDirty: Boolean(acceptDirty),
    ...(acceptDirty ? { dirtyBaselineFiles: listDirtyFiles(root, cleanScopes) } : {}),
    worktreeId: getWorktreeId(root),
    scopes: cleanScopes,
    commands: {},
    lastCheck: null,
    review: null,
  };
  await writeState(featureDir, state);
  await appendEvent(featureDir, { type: 'init', scopes: cleanScopes, acceptDirty });
  return state;
}
