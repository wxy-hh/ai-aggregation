import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import {
  insertFaqWithQuestions,
  toggleFaqStatus,
  updateFaqWithQuestions,
  deleteFaq,
  searchFaqsDense,
  reserveQuota,
  settleQuota,
  recordAiUsage,
  persistMemoryTurn,
  prisma,
  replaceDocumentChunksInTransaction,
  searchDocumentChunksLexical,
} from '../../../packages/db/src/index';
import {
  parseDocument,
  extractMarkdownSections,
} from '../../../apps/worker/src/workers/rag-index/parser';
import { processRagIndexJob } from '../../../apps/worker/src/workers/rag-index/processor';
import { RecursiveCharacterTextSplitter } from '../../../apps/worker/node_modules/@langchain/textsplitters';
import { segmentForIndex, segmentForQuery } from '../../../packages/text/src/tokenizer';
import { createKnowledgeSearchTool } from '../../../apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search';
import { runToolWithPolicy } from '../../../apps/web/src/lib/agent/tool-policy';
import { projectToolResult } from '../../../apps/web/src/stores/chat-projectors';
import { collectDocumentAnchors } from '../../../apps/web/src/lib/chat/citation-anchors';
import {
  toArchivedMessages,
  toLocalSnapshot,
} from '../../../apps/web/src/lib/conversation/message-snapshots';
import { hybridRetrieval } from '../../../apps/web/src/lib/rag/hybrid-retrieval';
import { formatRetrievedChunksWithCitations } from '../../../apps/web/src/lib/rag/citation';
import { shield } from './prototype.cts';
import { documents } from './cases';

const userId = 'bench';
const kb = 'fault';
const vector = [1, ...Array(1023).fill(0)];
const mockEmbedding = async (texts) => texts.map(() => vector);
const result = {};
const output = '.scratch/kb-reliability';
async function create(id: string, name: string, extra = {}) {
  const row = {
    id,
    name,
    storageKey: 'docs/bench/' + id + '/v1/' + name,
    version: 1,
    knowledgeBaseId: kb,
    userId,
    ...extra,
  };
  await prisma.document.create({ data: row });
  return {
    documentId: id,
    fileName: name,
    knowledgeBaseId: kb,
    userId,
    version: row.version,
    storageKey: row.storageKey,
  };
}
function storage(body: string) {
  const keys = new Set<string>();
  return {
    keys,
    download: async () => Buffer.from(body),
    upload: async (key) => {
      keys.add(key);
    },
    delete: async (key) => {
      keys.delete(key);
    },
  };
}
async function state(id: string) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
  const chunks = await prisma.documentChunk.findMany({
    where: { documentId: id },
    select: { documentVersion: true },
  });
  return {
    status: doc.status,
    version: doc.version,
    deleted: !!doc.deletedAt,
    displayed: doc.chunkCount,
    stored: chunks.length,
    current: chunks.filter((c) => c.documentVersion === doc.version).length,
  };
}
async function jobs() {
  const bad = await create('bad', '损坏.docx');
  const rejected = await processRagIndexJob(bad, {
    storage: storage('不是有效的压缩文档'),
    embedTextsFn: mockEmbedding,
  });
  result.bad = { fatal: rejected.isFatal, ...(await state('bad')) };
  const url = await create('url', '外链.md', {
    sourceType: 'url',
    sourceUrl: 'https://example.org/article',
  });
  const http = await processRagIndexJob(url, {
    storage: storage(''),
    enableUrlFallback: false,
    guardedFetchFn: async () => ({ status: 503, buffer: Buffer.alloc(0), headers: {} }),
    embedTextsFn: mockEmbedding,
  });
  result.http503 = {
    resolved: true,
    success: http.success,
    fatal: http.isFatal,
    ...(await state('url')),
  };
  const late = await create('late', '延迟.md');
  const advance = (id) =>
    prisma.document.update({
      where: { id },
      data: { version: 2, status: 'pending', storageKey: 'v2.md' },
    });
  await processRagIndexJob(late, {
    storage: storage('# 旧版\n旧正文'),
    embedTextsFn: async (texts) => {
      await advance('late');
      return mockEmbedding(texts);
    },
  });
  result.staleSuccess = await state('late');
  const lateError = await create('late-error', '延迟失败.md');
  await assert.rejects(
    processRagIndexJob(lateError, {
      storage: storage('旧正文'),
      embedTextsFn: async () => {
        await advance('late-error');
        throw new Error('故障注入：旧任务超时');
      },
    }),
    /旧任务超时/
  );
  result.staleFailure = await state('late-error');
  const softDelete = (id) =>
    prisma.document.update({ where: { id }, data: { deletedAt: new Date() } });
  for (const phase of ['向量中', '事务前', '硬删除']) {
    const job = await create(phase, '表格.csv');
    const store = storage(documents[0].text);
    const outcome = await processRagIndexJob(job, {
      storage: store,
      embedTextsFn: async (texts) => {
        if (phase === '向量中') await softDelete(phase);
        if (phase === '硬删除') await prisma.document.delete({ where: { id: phase } });
        return mockEmbedding(texts);
      },
      replaceChunksFn: async (params) => {
        if (phase === '事务前') await softDelete(phase);
        return replaceDocumentChunksInTransaction(params);
      },
    });
    const visible = await searchDocumentChunksLexical({
      userId,
      knowledgeBaseId: kb,
      documentId: phase,
      query: '松港',
    });
    result[phase] = {
      success: outcome.success,
      assets: store.keys.size,
      visible: visible.length,
      ...(phase === '硬删除' ? {} : await state(phase)),
    };
  }
  // 用同一竞争时序验证版本和软删条件可以阻止过期写入。
  for (const id of ['late', '事务前']) {
    const updated = await prisma.document.updateMany({
      where: { id, version: 1, deletedAt: null },
      data: { status: 'ready' },
    });
    assert.equal(updated.count, 0);
  }
  result.guardedWrites = 0;
}

async function retrieval() {
  const job = await create('filter', '样本.txt');
  await processRagIndexJob(job, { storage: storage('接驳运行时刻'), embedTextsFn: mockEmbedding });
  const args = { knowledgeBaseId: kb, userId, query: '接驳', topK: 5, enableRerank: false };
  const relaxed = await hybridRetrieval(
    { ...args, filter: { tags: ['不存在'] } },
    { embedQueryFn: async () => vector }
  );
  const empty = await hybridRetrieval(
    { ...args, documentId: 'missing' },
    { embedQueryFn: async () => vector }
  );
  const broken = await hybridRetrieval(args, {
    embedQueryFn: async () => {
      throw new Error('断网');
    },
    segmentQueryFn: () => null,
  });
  result.filters = {
    relaxed: relaxed.isFilterRelaxed,
    returned: relaxed.chunks.length,
    missingDocument: empty.chunks.length,
    bothDown: broken.chunks.length,
    degraded: broken.isDegraded,
  };
  const ctx = { userId, signal: new AbortController().signal };
  const search = async (fn, params = {}) =>
    runToolWithPolicy(
      createKnowledgeSearchTool({
        hybridRetrievalFn: fn,
        findKnowledgeBasesFn: async () => [{ id: kb, name: kb }],
        disableRerank: true,
        matchFaqFn: async () => ({ kind: 'no-match', reason: 'no-candidate' }),
      }),
      { query: '接驳', ...params },
      ctx
    );
  const zero = await search(async () => empty);
  const down = await search(async () => {
    throw new Error('数据库不可用');
  });
  result.emptyVsError = [zero, down].map((x) => [x.ok, x.summaryForDisplay]);
  const many = Array.from({ length: 20 }, (_, i) => ({
    ...relaxed.chunks[0],
    chunkId: String(i),
    content: '材料'.repeat(380),
    citationAnchor: { ...relaxed.chunks[0].citationAnchor, chunkIndex: i },
  }));
  const long = await search(async () => ({ chunks: many }), { topK: 20 });
  const packed = [];
  for (const c of many) {
    if (formatRetrievedChunksWithCitations([...packed, c], '接驳').length > 8000) break;
    packed.push(c);
  }
  result.context = {
    anchors: Object.keys(long.citations).length,
    markers: long.contentForModel.match(/来源：/g)?.length,
    footer: long.contentForModel.includes('事实引用与回答指令'),
    packed: packed.length,
    packedFooter: formatRetrievedChunksWithCitations(packed, '接驳').includes('事实引用与回答指令'),
  };
  const messages = [{ id: 'a', role: 'assistant', content: '证据[^1]' }];
  function merge(offset: boolean) {
    let list = messages;
    for (const i of [1, 2]) {
      const anchor = {
        ...many[0].citationAnchor,
        documentVersion: i,
        headingPath: '第' + i + '版',
      };
      list = projectToolResult(list, 'a', {
        callId: String(i),
        name: 'knowledge_search',
        status: 'success',
        summary: '',
        citations: { [offset ? i : 1]: anchor },
      }).messages;
    }
    return list;
  }
  const collisions = merge(false),
    fixed = merge(true);
  result.citations = {
    calls: 2,
    remaining: Object.keys(collisions[0].citations).length,
    firstNow: collisions[0].citations[1].documentVersion,
    unique: Object.keys(fixed[0].citations).length,
    clickedV2Shows: collectDocumentAnchors(fixed, fixed[0].citations[2])[0].headingPath,
    local: !!toLocalSnapshot(fixed)[0].citations,
    archive: !!toArchivedMessages(fixed)[0].citations,
  };
}

async function realDocs() {
  const smoke = readFileSync('apps/web/src/eval/datasets/rag-smoke.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
    .filter((c) => c.goldenAnchors.length);
  const names = [...new Set(smoke.flatMap((c) => c.goldenAnchors.map((a) => a.documentName)))];
  const files = execFileSync('git', ['ls-files', 'docs'], { encoding: 'utf8' }).split('\n');
  const corpus = names.map((name) => ({
    name,
    text: readFileSync(
      files.find((f) => basename(f) === name),
      'utf8'
    ),
  }));
  const code = documents.find((d) => d.name === '接入.md').text;
  result.code = {
    baseline: extractMarkdownSections(code).map((c) => c.headingPath),
    guarded: extractMarkdownSections(shield(code)).map((c) => c.headingPath),
  };
  result.local = [];
  for (const mode of ['800', '400', '800+标题', '800+围栏']) {
    await prisma.knowledgeBase.create({ data: { id: mode, userId, name: mode } });
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: 400,
      chunkOverlap: 40,
      separators: ['\n\n', '\n', '。', '！', '？', '；', ' ', ''],
    });
    let total = 0;
    for (const { name, text } of corpus) {
      const id = mode + name;
      await prisma.document.create({
        data: { id, userId, knowledgeBaseId: mode, name, storageKey: id },
      });
      let parsed = await parseDocument(
        Buffer.from(mode === '800+围栏' ? shield(text) : text),
        name,
        'md'
      );
      if (mode === '400') {
        parsed = [];
        for (const section of extractMarkdownSections(text)) {
          for (const content of await splitter.splitText(section.text))
            parsed.push({ content, headingPath: section.headingPath });
        }
      }
      const chunks = parsed.map((c, i) => {
        const content =
          (mode === '800+标题' ? name + ' ' + (c.headingPath ?? '') + '\n' : '') +
          c.content.replaceAll('\uE000', '#');
        return {
          documentId: id,
          userId,
          knowledgeBaseId: mode,
          documentVersion: 1,
          chunkIndex: i,
          content,
          contentSegmented: segmentForIndex(content),
          headingPath: c.headingPath,
          tokenCount: 0,
          embedding: vector,
        };
      });
      total += chunks.length;
      await replaceDocumentChunksInTransaction({ documentId: id, version: 1, chunks });
    }
    let found = 0,
      all = 0,
      gold = 0;
    for (const sample of smoke) {
      const top = await searchDocumentChunksLexical({
        userId,
        knowledgeBaseId: mode,
        query: segmentForQuery(sample.question),
        topK: 5,
      });
      const expected = [...new Set(sample.goldenAnchors.map((a) => a.documentName))];
      const hits = expected.filter((name) => top.some((r) => r.documentName === name)).length;
      found += hits;
      gold += expected.length;
      all += Number(hits === expected.length);
    }
    result.local.push({
      mode,
      docs: names.length,
      chunks: total,
      questions: smoke.length,
      gold,
      found,
      all,
    });
  }
}
async function feedbackAndSettlement() {
  const input = {
    userId,
    knowledgeBaseId: kb,
    question: '分区代号是什么',
    answer: '甲',
    embedFn: async () => vector,
  };
  const matches = () => searchFaqsDense({ userId, knowledgeBaseIds: [kb], queryVector: vector });
  const faq = await insertFaqWithQuestions(input);
  const initial = (await matches()).length;
  const duplicate = await insertFaqWithQuestions(input);
  const repeated = (await matches()).length;
  await deleteFaq(userId, duplicate.id);
  await updateFaqWithQuestions({ userId, faqId: faq.id, answer: '乙', embedFn: input.embedFn });
  const edited = (await matches())[0]?.answer;
  await toggleFaqStatus(userId, faq.id, false);
  const disabled = (await matches()).length;
  await deleteFaq(userId, faq.id);
  result.faq = { initial, repeated, edited, disabled, deleted: (await matches()).length };
  await prisma.quotaAccount.create({ data: { userId, grantedUnits: 100, availableUnits: 100 } });
  const requestId = 'one-turn';
  const request = { userId, feature: 'chat', requestId, estimatedUnits: 30 };
  const a = await reserveQuota(request),
    b = await reserveQuota(request);
  assert(a.success && b.success && a.reservation.id === b.reservation.id);
  const reservationId = a.reservation.id;
  const settlement = { reservationId, measurement: { quotaUnits: 12, meterType: 'tokens' } };
  await Promise.all([settleQuota(settlement), settleQuota(settlement)]);
  const usage = {
    userId,
    feature: 'chat',
    requestId,
    reservationId,
    action: 'chat-stream',
    usage: { totalTokens: 12, inputTokens: 9, outputTokens: 3, taskCount: 1 },
  };
  await recordAiUsage(usage);
  await recordAiUsage(usage);
  const memory = {
    userId,
    sessionId: 'session',
    turnId: 'turn',
    requestId,
    userContent: '询问',
    assistantContent: '答复',
  };
  await persistMemoryTurn(memory);
  await persistMemoryTurn(memory);
  const account = await prisma.quotaAccount.findUniqueOrThrow({ where: { userId } });
  result.billing = {
    available: account.availableUnits,
    reserved: account.reservedUnits,
    settled: account.settledUnits,
    settleRows: await prisma.quotaLedgerEntry.count({ where: { eventType: 'settle' } }),
    usageRows: await prisma.aIUsageRecord.count(),
    messages: await prisma.message.count(),
  };
}

async function deliveryPrototype() {
  // 事务写出待投递任务。模拟队列宕机、写成功但确认丢失、继而正常补发。
  const requestId = 'dispatch-1';
  await prisma.$transaction(async (tx) => {
    const doc = await tx.document.create({
      data: {
        userId,
        knowledgeBaseId: kb,
        name: '投递.md',
        storageKey: 'demo/v1',
        status: 'pending',
      },
    });
    await tx.task.create({
      data: {
        userId,
        requestId,
        type: 'rag:document_upload',
        status: 'pending',
        input: { documentId: doc.id, version: 1 },
      },
    });
  });
  const queue = new Set();
  const states = [];
  for (const fault of ['宕机', '丢确认', '正常', '重复扫描']) {
    const pending = await prisma.task.findFirst({
      where: { userId, requestId, status: 'pending' },
    });
    if (pending && fault !== '宕机') {
      const input = pending.input;
      queue.add(input.documentId + '-' + input.version);
      if (fault !== '丢确认')
        await prisma.task.update({ where: { id: pending.id }, data: { status: 'completed' } });
    }
    states.push({
      fault,
      queued: queue.size,
      pending: await prisma.task.count({ where: { requestId, status: 'pending' } }),
    });
  }
  const byId = await prisma.document.findFirstOrThrow({ where: { name: '投递.md' } });
  const advance = () =>
    prisma.document.updateMany({
      where: { id: byId.id, deletedAt: null, version: 1 },
      data: { version: { increment: 1 } },
    });
  result.outbox = {
    states,
    won: (await Promise.all([advance(), advance()])).map((r) => r.count).sort(),
  };
}

async function main() {
  const [db] = await prisma.$queryRawUnsafe(
    "SELECT current_setting('unix_socket_directories') AS socket"
  );
  assert(process.env.KB_AUDIT_SOCKET && db.socket === process.env.KB_AUDIT_SOCKET);
  await prisma.user.create({ data: { id: userId, username: 'bench' } });
  await prisma.knowledgeBase.create({ data: { id: kb, userId, name: kb } });
  await jobs();
  await retrieval();
  await deliveryPrototype();
  await feedbackAndSettlement();
  await realDocs();
  mkdirSync(output, { recursive: true });
  writeFileSync(output + '/faults.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}
main().finally(() => prisma.$disconnect());
