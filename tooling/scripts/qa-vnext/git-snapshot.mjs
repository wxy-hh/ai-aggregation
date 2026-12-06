import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const SCHEMA_VERSION = 5;
export const QA_DIR = '_qa';
export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const MAX_TEXT_SIZE = 512 * 1024;

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.avi', '.db', '.sqlite',
]);

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function git(repo, args, { allowed = [0], encoding = 'utf8', input = undefined, env = undefined } = {}) {
  const result = spawnSync('git', args, {
    cwd: repo,
    encoding,
    input,
    maxBuffer: 32 * 1024 * 1024,
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (result.error) throw result.error;
  if (!allowed.includes(result.status)) {
    throw new Error(`Git 执行失败（${result.status}）：git ${args.join(' ')}\n${result.stderr}`);
  }
  return result;
}

export async function repoRoot(repo) {
  return realpath(git(repo, ['rev-parse', '--show-toplevel']).stdout.trim());
}

export async function resolveFeature(repo, argument) {
  const root = await repoRoot(repo);
  const requested = path.resolve(repo, argument);
  let feature;
  try {
    feature = await realpath(requested);
  } catch {
    const parent = await realpath(path.dirname(requested)).catch(() => path.dirname(requested));
    feature = path.join(parent, path.basename(requested));
  }
  const relative = path.relative(root, feature);
  if (!relative || relative.split(path.sep)[0] !== '.scratch') {
    throw new Error('特性目录必须位于当前仓库的 .scratch 内');
  }
  return { root, feature };
}

function isScratch(relative) {
  return relative === '.scratch' || relative.startsWith('.scratch/');
}

export function normalizeScopes(scopes) {
  const normalized = scopes.filter((scope) => scope !== '--').map((scope) => {
    if (!scope || path.isAbsolute(scope) || /[\0\r\n\t]/.test(scope)) {
      throw new Error(`非法审查路径：${scope}`);
    }
    const value = path.posix.normalize(scope.replaceAll(path.sep, '/').replace(/^\.\//, '').replace(/\/$/, ''));
    if (!value || value === '.' || value.startsWith('../') || value === '..') {
      throw new Error(`审查路径越界：${scope}`);
    }
    return value;
  });
  if (!normalized.length) throw new Error('必须提供至少一个审查路径白名单');
  return [...new Set(normalized)].sort();
}

export function filterScratchScopes(root, feature, scopesInput) {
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
      continue;
    }
    throw new Error(`拒绝跨特性读取其他 .scratch/ 路径：${value}；白名单不得包含其他特性的 .scratch 目录`);
  }
  if (!filtered.length) {
    throw new Error('白名单须至少包含一个特性目录之外的源码/文档路径（当前特性 .scratch/ 路径已自动过滤）');
  }
  return filtered;
}

export function inScope(relative, scopes) {
  return scopes.some((scope) => relative === scope || relative.startsWith(`${scope}/`));
}

/**
 * 非契约说明文档不影响行为证据新鲜度（codeTreeOid）；
 * CLAUDE.md、AGENTS.md、.claude/**、docs/agents/** 及源码旁 Markdown 均计入。
 */
export function isNonContractDoc(relative) {
  const value = relative.split(path.sep).join('/');
  if (!value.toLowerCase().endsWith('.md')) return false;
  if (value === 'CLAUDE.md' || value === 'AGENTS.md') return false;
  if (value.startsWith('.claude/') || value.startsWith('docs/agents/')) return false;
  return value === 'GLOSSARY.md'
    || value === 'CONTEXT.md'
    || value.split('/').pop() === 'README.md'
    || value.startsWith('docs/adr/')
    || value.startsWith('docs/features/');
}

function listFiles(repo, scopes) {
  if (!scopes.length) return [];
  const output = git(repo, [
    '-c',
    'core.quotepath=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    ...scopes,
  ]).stdout;
  return [...new Set(output.split('\0').filter(Boolean))].sort();
}

function baseTreeEntries(root, treeish, scopes = []) {
  const args = ['-c', 'core.quotepath=false', 'ls-tree', '-r', '-z', treeish];
  if (scopes.length) args.push('--', ...scopes);
  const out = git(root, args).stdout;
  const entries = [];
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    if (tabIdx < 0) continue;
    const [mode, type, oid] = record.slice(0, tabIdx).split(' ');
    const rel = record.slice(tabIdx + 1);
    if (type === 'blob') entries.push({ mode, oid, path: rel });
  }
  return entries;
}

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
  const named = nameSkippedReason(relative);
  if (named) return named;
  if (info.size > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  const content = await readFile(file);
  return content.includes(0) ? '二进制文件' : null;
}

function baseSkippedReason(relative, content, mode) {
  if (mode === '120000') return '符号链接';
  const named = nameSkippedReason(relative);
  if (named) return named;
  if (content.length > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  return content.includes(0) ? '二进制文件' : null;
}

async function hashFileOrNull(repo, relative) {
  try {
    const file = path.join(repo, relative);
    const info = await lstat(file);
    if (info.isSymbolicLink()) return sha256(`symlink:${await readlink(file)}`);
    if (!info.isFile()) return null;
    return sha256(await readFile(file));
  } catch {
    return null;
  }
}

/**
 * 使用独立临时 GIT_INDEX_FILE 将给定 blob 条目写入不可变 Git tree 对象。
 * 全程零触碰主仓 .git/index，且在 finally 中保证清理临时索引文件。
 */
export async function writeTreeFromEntries(root, entries) {
  if (!entries.length) return EMPTY_TREE_OID;
  const dedup = new Map();
  for (const entry of entries) {
    dedup.set(entry.path, entry);
  }
  const sorted = [...dedup.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const idxPath = path.join(os.tmpdir(), `qa-vnext-idx-${process.pid}-${randomUUID()}`);
  try {
    // 使用 -z 原生 NUL 分隔，完整支持含空格与中文 UTF-8 路径而不受 C-escape 影响
    const indexInfo = `${sorted.map((e) => `${e.mode} ${e.oid}\t${e.path}`).join('\0')}\0`;
    git(root, ['update-index', '-z', '--index-info'], {
      input: indexInfo,
      env: { GIT_INDEX_FILE: idxPath },
    });
    return git(root, ['write-tree'], {
      env: { GIT_INDEX_FILE: idxPath },
    }).stdout.trim();
  } finally {
    await rm(idxPath, { force: true }).catch(() => {});
  }
}

/** 将仓库内一组相对路径文件打包为不可变 40 字节 Git tree OID */
export async function captureTreeOid(root, relPaths) {
  const unique = [...new Set(relPaths.map((p) => p.split(path.sep).join('/')))].sort();
  if (!unique.length) return EMPTY_TREE_OID;

  const regularPaths = [];
  const regularModes = [];
  const entries = [];

  for (const rel of unique) {
    const abs = path.join(root, rel);
    const info = await lstat(abs).catch(() => null);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      const target = await readlink(abs);
      const oid = git(root, ['hash-object', '-w', '--stdin'], { input: target }).stdout.trim();
      entries.push({ mode: '120000', oid, path: rel });
    } else if (info.isFile()) {
      regularPaths.push(rel);
      regularModes.push((info.mode & 0o111) ? '100755' : '100644');
    }
  }

  if (regularPaths.length) {
    const simplePaths = [];
    const simpleModes = [];
    for (let i = 0; i < regularPaths.length; i += 1) {
      if (regularPaths[i].includes('\n') || regularPaths[i].includes('\r')) {
        const oid = git(root, ['hash-object', '-w', '--', path.join(root, regularPaths[i])]).stdout.trim();
        entries.push({ mode: regularModes[i], oid, path: regularPaths[i] });
      } else {
        simplePaths.push(regularPaths[i]);
        simpleModes.push(regularModes[i]);
      }
    }
    if (simplePaths.length) {
      const oids = git(root, ['hash-object', '-w', '--stdin-paths'], {
        input: `${simplePaths.join('\n')}\n`,
      }).stdout.trim().split('\n');
      for (let i = 0; i < simplePaths.length; i += 1) {
        entries.push({ mode: simpleModes[i], oid: oids[i], path: simplePaths[i] });
      }
    }
  }

  return writeTreeFromEntries(root, entries);
}

/** 按白名单计算范围树 OID（可选排除非契约说明文档，始终排除敏感/二进制/符号链接） */
export async function captureScopeTreeOid(root, scopes, { excludeNonContractDoc = false } = {}) {
  const files = listFiles(root, scopes);
  const comparable = [];
  for (const rel of files) {
    if (excludeNonContractDoc && isNonContractDoc(rel)) continue;
    const info = await lstat(path.join(root, rel)).catch(() => null);
    if (!info) continue;
    if (await skippedReason(root, rel)) continue;
    comparable.push(rel);
  }
  return captureTreeOid(root, comparable);
}

/** 行为代码树 OID（用于 qa-run 日志与代码新鲜度锚点，排除非契约说明文档） */
export async function computeCodeTreeOid(root, scopes) {
  return captureScopeTreeOid(root, scopes, { excludeNonContractDoc: true });
}

/** 全审查范围树 OID（含全部范围内可比文档，用于 init/diff） */
export async function computeReviewTreeOid(root, scopes) {
  return captureScopeTreeOid(root, scopes, { excludeNonContractDoc: false });
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * 计算特性目录受审 QA 产物树 OID：
 * - qa-plan.json 物理剔除 deliveries 段后规范序列化（阶段 7 回填日志不触发过期）
 * - 联同 scripts/ 与 screenshots/ 全部常规文件打包为单棵 40 字节 Git tree
 */
export async function computeQaTreeOid(root, featureDir) {
  const entries = [];
  const planJsonPath = path.join(featureDir, 'qa-plan.json');
  const planRaw = await readFile(planJsonPath, 'utf8').catch(() => null);
  if (planRaw !== null) {
    let parsed;
    try {
      parsed = JSON.parse(planRaw);
    } catch (error) {
      throw new Error(`INVALID_QA_PLAN_JSON：qa-plan.json 无法解析（${error.message}）`);
    }
    const { deliveries: _deliveries, ...forHash } = parsed;
    const oid = git(root, ['hash-object', '-w', '--stdin'], {
      input: canonicalJson(forHash),
    }).stdout.trim();
    entries.push({ mode: '100644', oid, path: 'qa-plan.json' });
  }

  for (const subDir of ['scripts', 'screenshots']) {
    const absDir = path.join(featureDir, subDir);
    const relEntries = await readdir(absDir, { recursive: true }).catch(() => []);
    for (const relEntry of [...relEntries].sort()) {
      const fullPath = path.join(absDir, relEntry);
      const info = await lstat(fullPath).catch(() => null);
      if (!info?.isFile()) continue;
      const oid = git(root, ['hash-object', '-w', fullPath]).stdout.trim();
      const treeRel = path.posix.join(subDir, relEntry.split(path.sep).join('/'));
      entries.push({ mode: (info.mode & 0o111) ? '100755' : '100644', oid, path: treeRel });
    }
  }

  return writeTreeFromEntries(root, entries);
}

/**
 * 单次原生 git diff-tree 差分与 Rename 折叠：
 * - 返回统一补丁 patch（-U8）、去重排序的 changedFiles 与精确 renames 列表
 */
export async function diffTreeOids(root, leftOid, rightOid, { contextLines = 8 } = {}) {
  if (leftOid === rightOid) {
    return { patch: '', changedFiles: [], renames: [] };
  }
  const patch = git(root, [
    '-c',
    'core.quotepath=false',
    'diff-tree',
    '-p',
    '-r',
    '-M',
    `-U${contextLines}`,
    leftOid,
    rightOid,
  ]).stdout;

  const statusRaw = git(root, [
    '-c',
    'core.quotepath=false',
    'diff-tree',
    '-r',
    '-M',
    '--name-status',
    '-z',
    leftOid,
    rightOid,
  ]).stdout;

  const tokens = statusRaw.split('\0').filter((tok) => tok.length > 0);
  const changedSet = new Set();
  const renames = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i];
    if (code.startsWith('R') || code.startsWith('C')) {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (from && to) {
        const similarity = Number.parseInt(code.slice(1), 10) || 0;
        if (code.startsWith('R')) {
          renames.push({ from, to, similarity, identical: similarity === 100 });
        }
        changedSet.add(to);
      }
    } else {
      const file = tokens[i + 1];
      i += 1;
      if (file) changedSet.add(file);
    }
  }

  return {
    patch,
    changedFiles: [...changedSet].sort(),
    renames,
  };
}

function statusPaths(status) {
  const fields = status.split('\0');
  const paths = [];
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      i += 1;
      if (fields[i]) paths.push(fields[i]);
    }
  }
  return paths;
}

async function createDirtyAtInit(root, scopes, status) {
  const inScopePaths = [];
  const outOfScope = {};
  const paths = [...new Set(statusPaths(status).filter((rel) => !isScratch(rel)))].sort();
  for (const rel of paths) {
    if (inScope(rel, scopes)) inScopePaths.push(rel);
    else outOfScope[rel] = await hashFileOrNull(root, rel);
  }
  return { inScope: inScopePaths, outOfScope };
}

async function readPlannedNewPaths(featureDir) {
  const raw = await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8').catch(() => null);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.plannedNewPaths) && parsed.plannedNewPaths.length) {
      return new Set(normalizeScopes(parsed.plannedNewPaths));
    }
  } catch {
    // 忽略无法解析的 qa-plan.json，交由后续校验报错
  }
  return new Set();
}

export async function readScope(featureDir) {
  return JSON.parse(await readFile(path.join(featureDir, QA_DIR, 'scope.json'), 'utf8'));
}

/** 初始化 Schema 5 开工基线：仅写 _qa/scope.json（40 字节 baseTreeOid），不拷贝 prechange/files/ */
export async function initScope(repo, featureArg, scopesInput, { fromBase = false, acceptDirty = false } = {}) {
  const { root, feature } = await resolveFeature(repo, featureArg);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  if (await lstat(scopePath).catch(() => null)) {
    throw new Error('SCOPE_EXISTS：已有开工基线，禁止重置');
  }

  const scopes = normalizeScopes(filterScratchScopes(root, feature, scopesInput));
  const baseCommit = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  const plannedNew = await readPlannedNewPaths(feature);

  const unknownPaths = [];
  for (const rel of scopes) {
    if (await lstat(path.join(root, rel)).catch(() => null)) continue;
    if (baseTreeEntries(root, baseCommit, [rel]).length) continue;
    if (plannedNew.has(rel)) continue;
    unknownPaths.push(rel);
  }
  if (unknownPaths.length) {
    throw new Error(`UNKNOWN_SCOPE_PATH：${unknownPaths.join('、')} 当前与 base 均不存在，且未在 qa-plan.json plannedNewPaths 声明`);
  }

  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
  const dirtyAtInit = await createDirtyAtInit(root, scopes, status);

  const comparable = [];
  const skipped = [];
  const skippedSet = new Set();
  for (const rel of listFiles(root, scopes)) {
    const info = await lstat(path.join(root, rel)).catch(() => null);
    if (!info) continue;
    const reason = await skippedReason(root, rel);
    if (reason) {
      skipped.push({ path: rel, reason, sha256: await hashFileOrNull(root, rel) });
      skippedSet.add(rel);
      continue;
    }
    comparable.push(rel);
  }

  const dirtyComparableInScope = dirtyAtInit.inScope.filter((rel) => !skippedSet.has(rel));
  if (dirtyComparableInScope.length > 0 && !fromBase && !acceptDirty) {
    throw new Error(
      `DIRTY_IN_SCOPE_AT_INIT：白名单内存在未提交改动（${dirtyComparableInScope.join('、')}）；若这些改动属于本特性请加 --from-base 以 baseCommit 为基线，若为无关前置改动请加 --accept-dirty 显式豁免`,
    );
  }

  let baseTreeOid;
  if (fromBase) {
    const baseEntries = [];
    for (const entry of baseTreeEntries(root, baseCommit, scopes)) {
      if (skippedSet.has(entry.path)) continue;
      const buf = git(root, ['cat-file', 'blob', entry.oid], { encoding: null }).stdout;
      if (baseSkippedReason(entry.path, buf, entry.mode)) continue;
      baseEntries.push(entry);
    }
    baseTreeOid = await writeTreeFromEntries(root, baseEntries);
  } else {
    baseTreeOid = await captureTreeOid(root, comparable);
  }

  const scope = {
    schemaVersion: SCHEMA_VERSION,
    baseCommit,
    baseTreeOid,
    baselineMode: fromBase ? 'baseCommit' : (dirtyComparableInScope.length > 0 ? 'workspace-accept-dirty' : 'workspace'),
    createdAt: new Date().toISOString(),
    scopes,
    fromBase: fromBase ? [...scopes] : [],
    skipped: skipped.sort((a, b) => a.path.localeCompare(b.path)),
    dirtyAtInit,
  };

  await mkdir(path.join(feature, QA_DIR), { recursive: true });
  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  return { root, feature, scope };
}

/** 扩大范围：新增路径一律从 scope.baseCommit 取前值并合并重建 baseTreeOid（不被脏工作区污染） */
export async function addScope(repo, featureArg, scopesInput) {
  const { root, feature } = await resolveFeature(repo, featureArg);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  const scope = await readScope(feature);
  if (scope.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`add 需要 Schema ${SCHEMA_VERSION} 基线`);
  }
  git(root, ['cat-file', '-e', `${scope.baseCommit}^{commit}`]);

  const addedScopes = normalizeScopes(filterScratchScopes(root, feature, scopesInput));
  const entriesMap = new Map(baseTreeEntries(root, scope.baseTreeOid).map((e) => [e.path, e]));
  const baseAddedEntries = new Map(baseTreeEntries(root, scope.baseCommit, addedScopes).map((e) => [e.path, e]));
  const liveAddedFiles = listFiles(root, addedScopes);
  const allAddedPaths = [...new Set([...baseAddedEntries.keys(), ...liveAddedFiles])].sort();
  const skippedMap = new Map((scope.skipped ?? []).map((item) => [item.path, item]));

  for (const rel of allAddedPaths) {
    const baseEntry = baseAddedEntries.get(rel) ?? null;
    const liveInfo = await lstat(path.join(root, rel)).catch(() => null);
    const liveReason = liveInfo ? await skippedReason(root, rel) : null;
    const baseBuf = baseEntry
      ? git(root, ['cat-file', 'blob', baseEntry.oid], { encoding: null }).stdout
      : null;
    const baseReason = baseEntry ? baseSkippedReason(rel, baseBuf, baseEntry.mode) : null;
    const reason = liveReason ?? baseReason;

    if (reason) {
      entriesMap.delete(rel);
      skippedMap.set(rel, {
        path: rel,
        reason,
        sha256: baseBuf === null ? null : baseEntry.mode === '120000' ? sha256(`symlink:${baseBuf.toString()}`) : sha256(baseBuf),
      });
      continue;
    }

    skippedMap.delete(rel);
    if (baseEntry) {
      entriesMap.set(rel, baseEntry);
    } else {
      entriesMap.delete(rel);
    }
  }

  scope.baseTreeOid = await writeTreeFromEntries(root, [...entriesMap.values()]);
  scope.scopes = normalizeScopes([...scope.scopes, ...addedScopes]);
  scope.fromBase = normalizeScopes([...(scope.fromBase ?? []), ...addedScopes]);
  scope.skipped = [...skippedMap.values()].sort((a, b) => a.path.localeCompare(b.path));

  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  return { root, feature, scope };
}
