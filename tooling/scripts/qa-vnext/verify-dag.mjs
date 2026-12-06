import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  QA_DIR,
  computeCodeTreeOid,
  computeQaTreeOid,
  readScope,
} from './git-snapshot.mjs';

const RUN_CACHE_FILE = path.posix.join(QA_DIR, 'run-cache.json');
const SIDE_EFFECT_CMD_RE = /\b(?:build|ego-browser|playwright|next\s+build)\b|scripts\/[^\s]+\.mjs/;
const PARALLEL_SAFE_CMD_RE = /\b(?:typecheck|tsc|lint|eslint|vitest|test)\b|--test\b/;

function isSafeLabel(label) {
  return typeof label === 'string' && /^[A-Za-z0-9._-]+$/.test(label);
}

function isCacheableCommand(argv) {
  const joined = argv.join(' ');
  return !SIDE_EFFECT_CMD_RE.test(joined);
}

function isParallelSafe(task) {
  if (typeof task.parallel === 'boolean') return task.parallel;
  const joined = (task.argv ?? []).join(' ');
  if (SIDE_EFFECT_CMD_RE.test(joined)) return false;
  return PARALLEL_SAFE_CMD_RE.test(joined);
}

function cacheKey(argv, codeTreeOid) {
  return `${JSON.stringify(argv)}@@${codeTreeOid}`;
}

async function readRunCache(featureDir) {
  const raw = await readFile(path.join(featureDir, RUN_CACHE_FILE), 'utf8').catch(() => null);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeRunCache(featureDir, cache) {
  const target = path.join(featureDir, RUN_CACHE_FILE);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(cache, null, 2)}\n`);
}

function spawnAsync(argv, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        exit: code ?? 1,
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

/** 解析 # qa-run v5 证据日志头尾元数据与正文 */
export function parseRunLogV5(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[0] !== '# qa-run v5') return null;
  const head = {};
  let headerEnd = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '# ---') {
      headerEnd = i;
      break;
    }
    const m = lines[i].match(/^# ([A-Za-z][A-Za-z0-9]*): (.*)$/);
    if (m) head[m[1]] = m[2];
  }

  let end = lines.length;
  while (end > 0 && lines[end - 1] === '') end -= 1;
  let tailStart = -1;
  for (let i = end - 1; i > headerEnd; i -= 1) {
    if (lines[i] === '# ---') {
      tailStart = i;
      break;
    }
  }
  const tail = {};
  if (tailStart > headerEnd) {
    for (const line of lines.slice(tailStart + 1, end)) {
      const m = line.match(/^# ([A-Za-z][A-Za-z0-9]*): (.*)$/);
      if (m) tail[m[1]] = m[2];
    }
  }

  let argv = null;
  try {
    const parsed = JSON.parse(head.argv ?? '');
    if (Array.isArray(parsed)) argv = parsed;
  } catch {
    argv = null;
  }
  const exit = tail.exit !== undefined && /^\d+$/.test(tail.exit) ? Number(tail.exit) : null;
  const durationMs = tail.durationMs !== undefined && /^\d+$/.test(tail.durationMs) ? Number(tail.durationMs) : null;
  return {
    label: head.label ?? null,
    command: head.command ?? null,
    argv,
    codeTreeOid: head.codeTreeOid ?? null,
    qaTreeOid: head.qaTreeOid ?? null,
    started: head.started ?? null,
    finished: tail.finished ?? null,
    durationMs,
    exit,
    complete: headerEnd > 0 && argv !== null && tail.finished !== undefined && exit !== null,
    body: lines.slice(headerEnd > 0 ? headerEnd + 1 : lines.length, tailStart > headerEnd ? tailStart : end).join('\n'),
  };
}

/**
 * 执行单条命令并落盘不可覆盖的 evidence/<label>.log；
 * 同一 codeTreeOid 下已 exit 0 的无副作用命令直接命中内容寻址缓存。
 */
export async function runCommandWithEvidence(
  root,
  featureDir,
  { label, argv, cwdRel = '.', useCache = true, deferCacheWrite = false } = {},
) {
  if (!isSafeLabel(label)) throw new Error(`INVALID_LABEL：非法日志标签 ${label}`);
  if (!Array.isArray(argv) || !argv.length) throw new Error('EMPTY_COMMAND：缺少可执行命令');

  const scope = await readScope(featureDir).catch(() => null);
  const codeTreeOid = scope ? await computeCodeTreeOid(root, scope.scopes) : 'none';
  const qaTreeOid = await computeQaTreeOid(root, featureDir).catch(() => 'none');
  const cacheable = useCache && codeTreeOid !== 'none' && isCacheableCommand(argv);

  if (cacheable) {
    const cache = await readRunCache(featureDir);
    const hit = cache[cacheKey(argv, codeTreeOid)];
    if (hit && hit.exit === 0 && await lstat(path.join(featureDir, hit.logRel)).catch(() => null)) {
      return {
        label,
        logRel: hit.logRel,
        exit: 0,
        durationMs: 0,
        cached: true,
        codeTreeOid,
        qaTreeOid,
      };
    }
  }

  const logRel = path.posix.join('evidence', `${label}.log`);
  const logAbs = path.join(featureDir, logRel);
  if (await lstat(logAbs).catch(() => null)) {
    throw new Error(`LOG_EXISTS：证据日志已存在且不可覆盖（${logRel}），请换用新标签`);
  }

  const started = new Date().toISOString();
  const t0 = performance.now();
  const runCwd = path.resolve(root, cwdRel);
  const { exit, output } = await spawnAsync(argv, runCwd);
  const durationMs = Math.max(0, Math.round(performance.now() - t0));
  const finished = new Date().toISOString();

  const logText = [
    '# qa-run v5',
    `# label: ${label}`,
    `# command: ${argv.join(' ')}`,
    `# argv: ${JSON.stringify(argv)}`,
    `# cwd: ${cwdRel}`,
    `# codeTreeOid: ${codeTreeOid}`,
    `# qaTreeOid: ${qaTreeOid}`,
    `# started: ${started}`,
    '# ---',
    output.trimEnd(),
    '# ---',
    `# finished: ${finished}`,
    `# durationMs: ${durationMs}`,
    `# exit: ${exit}`,
    '',
  ].join('\n');

  await mkdir(path.dirname(logAbs), { recursive: true });
  await writeFile(logAbs, logText);

  const cacheEntry = cacheable && exit === 0
    ? { key: cacheKey(argv, codeTreeOid), value: { logRel, exit: 0, codeTreeOid, recordedAt: finished } }
    : null;
  if (cacheEntry && !deferCacheWrite) {
    const cache = await readRunCache(featureDir);
    cache[cacheEntry.key] = cacheEntry.value;
    await writeRunCache(featureDir, cache);
  }

  return {
    label,
    logRel,
    exit,
    durationMs,
    cached: false,
    codeTreeOid,
    qaTreeOid,
    ...(cacheEntry ? { _cacheEntry: cacheEntry } : {}),
  };
}

/**
 * 内容寻址并行验证 DAG：
 * - 无副作用独立检查（typecheck / lint / unit_test）按 concurrency 上限并发执行；
 * - 有副作用任务（build / 浏览器脚本）串行排队执行。
 */
export async function runVerificationBatch(root, featureDir, tasks, { useCache = true, concurrency = 4 } = {}) {
  const parallelTasks = tasks.filter(isParallelSafe);
  const serialTasks = tasks.filter((t) => !isParallelSafe(t));
  const limit = Number.isInteger(concurrency) && concurrency >= 1 ? concurrency : 4;

  const t0 = performance.now();
  // 并发任务按 limit 限流执行并延迟合并写入 run-cache.json，彻底消除并发写覆盖竞态
  const parallelResults = new Array(parallelTasks.length);
  if (parallelTasks.length) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, parallelTasks.length) }, async () => {
      while (cursor < parallelTasks.length) {
        const idx = cursor;
        cursor += 1;
        parallelResults[idx] = await runCommandWithEvidence(root, featureDir, {
          ...parallelTasks[idx],
          useCache,
          deferCacheWrite: true,
        });
      }
    });
    await Promise.all(workers);
  }
  const pendingCacheEntries = parallelResults.map((r) => r._cacheEntry).filter(Boolean);
  if (pendingCacheEntries.length) {
    const cache = await readRunCache(featureDir);
    for (const entry of pendingCacheEntries) cache[entry.key] = entry.value;
    await writeRunCache(featureDir, cache);
  }

  const serialResults = [];
  for (const t of serialTasks) {
    serialResults.push(await runCommandWithEvidence(root, featureDir, { ...t, useCache }));
  }
  const wallClockMs = Math.max(0, Math.round(performance.now() - t0));

  const results = [...parallelResults, ...serialResults];
  const sumDurationMs = results.reduce((sum, r) => sum + r.durationMs, 0);
  const parallelSavedMs = Math.max(0, sumDurationMs - wallClockMs);
  const cacheHits = results.filter((r) => r.cached).length;

  return {
    ok: results.every((r) => r.exit === 0),
    results,
    cacheHits,
    wallClockMs,
    parallelSavedMs,
  };
}
