import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { cases, documents, percentile } from './cases';
import { parseVariant } from './prototype.cts';
import { parseDocument } from '../../../apps/worker/src/workers/rag-index/parser';

const root = '.scratch/kb-reliability/';
const read = (name) => JSON.parse(readFileSync(root + name + '.json', 'utf8'));
const normalize = (text) =>
  text.toLowerCase().replace(/\s/g, '').replace(/公斤/g, 'kg').replace(/：/g, ':');
const mean = (numbers) => Math.round(numbers.reduce((a, b) => a + b, 0) / numbers.length);

// 用文档、版本和实际分块定位金标，答案必须出现相应值。占位符也进分母。
async function grade(batch) {
  const docs = new Map();
  for (const source of documents) {
    const format = source.name.split('.').pop();
    const parsed = ['补证', '约束', '无示例'].includes(batch[0].mode)
      ? await parseVariant(source, format)
      : await parseDocument(Buffer.from(source.text), source.name, format);
    for (const c of parsed)
      docs.set(source.name + '@' + (source.version ?? 1) + '#' + c.chunkIndex, c.content);
  }
  const grades = [];
  assert.equal(new Set(batch.map((r) => r.id)).size, 25);
  assert.equal(batch.length, 25);
  for (const r of batch) {
    const { facts } = cases[r.id - 1];
    const ids = [...new Set(Array.from(r.answer.matchAll(/\[\^([^\]]+)\]/g), (m) => m[1]))];
    const body = normalize(r.answer.replace(/\[\^[^\]]+\]/g, ''));
    const present = facts.map(([, , value]) => body.includes(normalize(value)));
    const supports = (i, ref) => {
      const [name, marker] = facts[i];
      const key = r.anchors[Number(ref) - 1];
      const version = documents.find((d) => d.name === name)?.version ?? 1;
      return (
        present[i] && key?.startsWith(name + '@' + version + '#') && docs.get(key)?.includes(marker)
      );
    };
    const valid = ids.filter((ref) => facts.some((f, i) => supports(i, ref))).length;
    const covered = facts.filter((f, i) => ids.some((ref) => supports(i, ref))).length;
    const refusal = body.replace(/[。.!！^-]/g, '') === '资料不足';
    grades.push({
      ...r,
      needed: facts.length,
      links: ids.length,
      supported: valid,
      covered,
      correct: !!facts.length && present.every(Boolean),
      fullyCited: !!facts.length && covered === facts.length && valid === ids.length,
      abstained: refusal,
      cleanRefusal: refusal && !ids.length,
    });
  }
  const sum = (k) => grades.reduce((n, r) => n + r[k], 0);
  const count = (predicate) => grades.filter(predicate).length;
  const metric = (fn) => {
    const seq = grades.map(fn);
    return { mean: mean(seq), p95: percentile(seq) };
  };
  const stats = {
    mode: batch[0].mode,
    questions: batch.length,
    gold: sum('gold'),
    dense: sum('dense'),
    lexical: sum('lexical'),
    rrf: sum('rrf'),
    pool: sum('pool'),
    beforePack: grades.reduce((n, r) => n + (r.prePack ?? r.ranked), 0),
    context: sum('context'),
    completeContext: count((r) => r.gold && r.context === r.gold),
    fullAnswers: count((r) => r.correct),
    fullCited: count((r) => r.fullyCited),
    legacyPerfect: count((r) => r.valid === 1),
    links: sum('links'),
    supported: sum('supported'),
    covered: sum('covered'),
    abstained: count((r) => !r.gold && r.abstained),
    clean: count((r) => !r.gold && r.cleanRefusal),
    falseAbstain: count((r) => r.gold && r.abstained),
    misses: grades.filter((r) => r.gold && !r.fullyCited).map((r) => r.id),
    micro: Object.fromEntries(
      [...new Set(grades.map((r) => r.group))].map((group) => [
        group,
        count((r) => r.group === group && (r.gold ? r.fullyCited : r.cleanRefusal)),
      ])
    ),
    metrics: Object.fromEntries(
      [
        'queryMs',
        'sqlMs',
        'rrMs',
        'retrievalMs',
        'ttftMs',
        'input',
        'output',
        'embedTokens',
        'rrEstimated',
      ].map((k) => [k, metric((r) => r[k])])
    ),
    chatTokens: metric((r) => r.input + r.output),
    missingRerankUsage: count((r) => r.rrCalls && r.rerankTokens == null),
  };
  console.log(JSON.stringify(stats));
  return { stats, grades };
}
async function main() {
  const live = read('live'),
    variant = read('prototype');
  const rows = live.rows.concat(variant.rows);
  if (process.argv.includes('--policy'))
    rows.push(...read('policy').rows, ...read('no-example').rows);
  const outcomes = [];
  for (const mode of new Set(rows.map((row) => row.mode)))
    outcomes.push(await grade(rows.filter((r) => r.mode === mode)));
  const evidence = {
    policyFailures: process.argv.includes('--policy')
      ? [...read('policy').failures, ...read('no-example').failures]
      : [],
    model: live.model,
    indexes: live.indexes.concat(variant.indexes),
    failures: [...live.failures, ...variant.failures],
    outcomes,
  };
  writeFileSync(root + 'scored.json', JSON.stringify(evidence, null, 2));
}
main();
