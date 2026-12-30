import { parseDocument } from '../../../apps/worker/src/workers/rag-index/parser';

// 仅处理本组 Markdown 中的围栏，仍经生产切片器；标题扫描时屏蔽围栏内的井号。
export function shield(text: string) {
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const token = line.match(/^\s*(~{3,}|\x60{3,})/)?.[1];
      if (token && !fence) fence = token;
      else if (token && token[0] === fence[0] && token.length >= fence.length) fence = '';
      return fence ? line.replace(/^#/, '\uE000') : line;
    })
    .join('\n');
}

// 隔离实验只处理无引号、无转义的矩形 CSV。每个分区保留首列作为关联键。
export async function parseVariant(source, format) {
  let blocks = [source.text];
  if (format === 'csv') {
    if (source.text.includes('"')) throw new Error('本对照只支持无引号的表格样本');
    const rows = source.text.split('\n').map((row) => row.split(','));
    if (rows.some((r) => r.length !== rows[0].length)) throw new Error('行列不齐');
    blocks = [];
    for (let start = 1; start < rows[0].length; start += 14) {
      blocks.push(
        rows.map((row) => [row[0], ...row.slice(start, start + 14)].join(',')).join('\n')
      );
    }
  }
  const chunks = [];
  for (const block of blocks) {
    const parsed = await parseDocument(
      Buffer.from(format === 'md' ? shield(block) : block),
      source.name,
      format
    );
    for (const chunk of parsed)
      chunks.push({
        ...chunk,
        chunkIndex: chunks.length,
        content: chunk.content.replaceAll('\uE000', '#'),
      });
  }
  return chunks;
}

// 只在出现并列子问题线索时给不同文档各保留一个候选；优先保留精排首项。
export function packDiverse(query, ranked, pool) {
  if (!/分别|各是|和|[？?].+[？?]/.test(query)) return ranked;
  const selected = ranked.slice(0, 1);
  for (const chunk of pool.slice(0, 5)) {
    if (!selected.some((c) => c.documentId === chunk.documentId)) selected.push(chunk);
    if (selected.length === 3) break;
  }
  for (const chunk of ranked) {
    if (!selected.some((c) => c.chunkId === chunk.chunkId)) selected.push(chunk);
  }
  return selected.slice(0, 5);
}
