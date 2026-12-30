import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { sanitizeTraceData } from '../runner';
import { prisma, replaceDocumentChunksInTransaction } from '../../../packages/db/src/index';
import { segmentForIndex } from '../../../packages/text/src/tokenizer';
import {
  parseDocument,
  estimateTokenCount,
} from '../../../apps/worker/src/workers/rag-index/parser';
import { hybridRetrieval } from '../../../apps/web/src/lib/rag/hybrid-retrieval';
import { applyCrossEncoderRerank } from '../../../apps/web/src/lib/rag/rerank-policy';
import {
  formatRetrievedChunksWithCitations,
  extractCitationIndices,
} from '../../../apps/web/src/lib/rag/citation';
import {
  calculateCitationAccuracy,
  isRejectionResponse,
} from '../../../apps/web/src/eval/rag/metrics';
import { DEFAULT_TOOL_POLICY, truncate } from '../../../apps/web/src/lib/agent/tool-policy';
import { cases, documents, matches, percentile } from './cases';
import { parseVariant, packDiverse } from './prototype.cts';
import { embed, generate, measuredProvider, model } from './model.mts';

const userId = 'bench';
const root = '.scratch/kb-reliability';
const noExample = process.argv.includes('--no-example');
const policy = noExample || process.argv.includes('--policy');
const experimental = policy || process.argv.includes('--prototype');
const modes = policy
  ? [noExample ? '无示例' : '约束']
  : experimental
    ? ['补证']
    : ['原始', '标题', '免重排'];
const path = process.argv.includes('--smoke')
  ? 'smoke'
  : noExample
    ? 'no-example'
    : policy
      ? 'policy'
      : experimental
        ? 'prototype'
        : 'live';
const items = path === 'smoke' ? cases.slice(0, 1) : cases;
const rows = [];
const failures = [];
const indexes = [];
const keyFor = (c) =>
  c.documentName + '@' + c.documentVersion + '#' + (c.chunkIndex ?? c.citationAnchor.chunkIndex);

async function buildIndex(mode: string) {
  await prisma.knowledgeBase.create({ data: { id: mode, name: mode, userId } });
  const parts = [];
  for (const source of documents) {
    const id = mode + source.name;
    const version = source.version ?? 1;
    const format = source.name.split('.').pop();
    const parsed = experimental
      ? await parseVariant(source, format)
      : await parseDocument(Buffer.from(source.text), source.name, format);
    const doc = await prisma.document.create({
      data: { id, userId, knowledgeBaseId: mode, name: source.name, version, storageKey: id },
    });
    for (const chunk of parsed) {
      const prefix =
        mode === '标题' ? [source.name, chunk.headingPath].filter(Boolean).join(' / ') + '\n' : '';
      const content = prefix + chunk.content;
      parts.push({
        ...chunk,
        userId,
        knowledgeBaseId: mode,
        documentId: id,
        documentName: source.name,
        documentVersion: version,
        content,
        contentSegmented: segmentForIndex(content),
        storageKey: doc.storageKey,
      });
    }
  }
  const result = await embed(parts.map((c) => c.content));
  const inputs = parts.map((c, index) => ({ ...c, embedding: result.vectors[index] }));
  for (const source of documents) {
    const chunks = inputs.filter((c) => c.documentName === source.name);
    const { documentId, documentVersion, storageKey } = chunks[0];
    await replaceDocumentChunksInTransaction({
      documentId,
      version: documentVersion,
      chunks,
      inheritance: { sourceType: 'file', name: source.name, storageKey, tags: [], metadata: {} },
    });
  }
  indexes.push({
    mode,
    count: parts.length,
    tokens: result.tokens,
    ms: result.ms,
    facts: cases.flatMap((item) => item.facts).filter((f) => parts.some((c) => matches(f, c)))
      .length,
  });
}

async function measure(item, mode, queryVector) {
  const { id, query, group, facts } = item;
  const start = performance.now();
  const r = await hybridRetrieval(
    {
      userId,
      knowledgeBaseId: mode === '免重排' ? '原始' : mode,
      query,
      topK: 20,
      enableRerank: false,
    },
    { embedQueryFn: async () => queryVector.vectors[0] }
  );
  const sqlMs = Math.round(performance.now() - start);
  const { provider, stats } = measuredProvider();
  const ranked = await applyCrossEncoderRerank({
    query,
    candidates: r.chunks,
    topK: 5,
    enableRerank: mode !== '免重排',
    rerankProvider: provider,
  });
  const retrievalMs = queryVector.ms + Math.round(performance.now() - start);
  if (mode !== '免重排' && (!ranked.isReranked || ranked.isDegraded))
    throw new Error('真实重排不可用，停止以免将降级结果计入精排');
  const chunks = experimental ? packDiverse(query, ranked.chunks, r.chunks) : ranked.chunks;
  const context = truncate(
    formatRetrievedChunksWithCitations(chunks, query),
    DEFAULT_TOOL_POLICY.maxContentChars
  );
  // 独立对照：相同分块和候选，空证据直接退出，非空移除示例并改用逐事实提示。
  const prompt = policy ? context.split('【事实引用与回答指令】')[0] : context;
  const generated =
    policy && chunks.length === 0
      ? { answer: '资料不足', firstMs: 0, input: 0, output: 0 }
      : await generate(query, prompt, noExample ? 'noExample' : policy);
  const { answer, firstMs } = generated;
  const count = (list) => facts.filter((f) => list.some((c) => matches(f, c))).length;
  const refs = extractCitationIndices(answer);
  const hits = refs.filter((n) => chunks[n - 1] && facts.some((f) => matches(f, chunks[n - 1])));
  const hasFact = facts.map((f) => chunks.some((c) => matches(f, c)) && context.includes(f[1]));
  const row = {
    id,
    mode,
    group,
    gold: facts.length,
    dense: count(r.denseMatches.slice(0, 5)),
    lexical: count(r.lexicalMatches.slice(0, 5)),
    rrf: count(r.chunks.slice(0, 5)),
    pool: count(r.chunks),
    ranked: count(chunks),
    context: hasFact.filter(Boolean).length,
    prePack: count(ranked.chunks),
    count: chunks.length,
    refs: refs.length,
    hits: hits.length,
    valid: calculateCitationAccuracy(answer, chunks.length),
    refusal:
      answer.trim().replace(/[。！.]+$/, '') === '资料不足' ||
      (isRejectionResponse(answer) && !refs.length && !/\d/.test(answer)),
    queryMs: queryVector.ms,
    sqlMs,
    rrMs: ranked.rerankDurationMs,
    retrievalMs,
    ttftMs: retrievalMs + firstMs,
    denseMs: r.stats.denseDurationMs,
    lexicalMs: r.stats.lexicalDurationMs,
    embedTokens: queryVector.tokens,
    rerankTokens: stats.tokens,
    rrCalls: stats.count,
    rrEstimated: stats.count
      ? r.chunks.reduce(
          (sum, c) => sum + estimateTokenCount(c.content) + estimateTokenCount(query),
          0
        )
      : 0,
    ...generated,
    anchors: chunks.map(keyFor),
    scores: chunks.map((c) => Number(c.score.toFixed(4))),
    poolRanks: facts.map((f) => r.chunks.findIndex((c) => matches(f, c)) + 1),
  };
  // 旧运行器的深层清洗无法遍历 null，保留缺失计量为空，避免记成零。
  const clean = sanitizeTraceData(
    Object.fromEntries(Object.entries(row).filter(([, value]) => value != null))
  );
  rows.push({ input: null, output: null, rerankTokens: null, embedTokens: null, ...clean });
  save();
  console.log(mode, id, row.ranked + '/' + row.gold, retrievalMs, row.ttftMs);
}

function summary(mode) {
  const group = rows.filter((row) => row.mode === mode);
  const counts = ['gold', 'dense', 'lexical', 'rrf', 'pool', 'ranked', 'context', 'refs', 'hits'];
  const times = [
    'queryMs',
    'sqlMs',
    'rrMs',
    'retrievalMs',
    'firstMs',
    'ttftMs',
    'input',
    'output',
    'embedTokens',
    'rerankTokens',
  ];
  return {
    mode,
    n: group.length,
    full: group.filter((r) => r.gold && r.ranked === r.gold).length,
    refused: group.filter((r) => r.refusal && !r.gold).length,
    overRefused: group.filter((r) => r.refusal && r.gold).length,
    ...Object.fromEntries(counts.map((k) => [k, group.reduce((sum, row) => sum + row[k], 0)])),
    p95: Object.fromEntries(
      times.map((k) => [k, percentile(group.map((r) => r[k]).filter(Number.isFinite))])
    ),
  };
}

const target = root + '/' + path + '.json';
function save() {
  writeFileSync(target, JSON.stringify({ model, indexes, rows, failures }, null, 2));
}
async function attempt(item, mode, fn) {
  for (let retry = 0; retry < 3; retry++) {
    try {
      return await fn();
    } catch (err) {
      failures.push({ id: item.id, mode, error: err.name, reason: err.message.slice(0, 90) });
      save();
      if (retry === 2) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500 * (retry + 1)));
    }
  }
}
async function main() {
  if (!process.argv.includes('--live') || !process.env.KB_AUDIT_SOCKET)
    throw new Error('必须从 sandbox.mjs 指定 --live 运行');
  const [db] = await prisma.$queryRawUnsafe(
    "SELECT current_setting('unix_socket_directories') AS socket"
  );
  if (db.socket !== process.env.KB_AUDIT_SOCKET) throw new Error('隔离数据库不匹配');
  mkdirSync(root, { recursive: true });
  await prisma.user.create({ data: { id: userId, username: 'bench' } });
  for (const mode of modes.slice(0, 2)) await buildIndex(mode);
  if (process.argv.includes('--resume') && existsSync(target)) {
    const previous = JSON.parse(readFileSync(target, 'utf8'));
    if (previous.model !== model) throw new Error('模型不匹配');
    rows.push(...previous.rows);
    failures.push(...(previous.failures ?? []));
  }
  for (const item of items) {
    const pending = modes.filter(
      (mode) => !rows.some((row) => row.id === item.id && row.mode === mode)
    );
    if (!pending.length) continue;
    // 同题复用查询向量，交错执行两臂；TTFT 含完整的一次查询向量耗时。
    const queryVector = await attempt(item, '查询向量', () => embed([item.query]));
    const offset = item.id % modes.length;
    for (const mode of [...modes.slice(offset), ...modes.slice(0, offset)]) {
      if (pending.includes(mode)) await attempt(item, mode, () => measure(item, mode, queryVector));
    }
  }
  console.log(JSON.stringify({ indexes, summary: modes.map(summary) }));
}
main()
  .catch((error) => {
    console.error(
      '评测中止',
      error.name,
      error.message.slice(0, 150),
      error.stack
        ?.split('\n')
        .filter((line) => line.includes(' at '))
        .slice(0, 5)
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
