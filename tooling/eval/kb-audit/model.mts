import { readFileSync, existsSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { SiliconFlowRerankProvider } from '../../../packages/providers/src/rerank';

// 外部实验仅发送 cases.ts 的虚构材料和格式化后的提示，固定官方域名。
const path = 'apps/web/.env.local';
const apiKey =
  process.env.SILICONFLOW_API_KEY ||
  (existsSync(path) && parseEnv(readFileSync(path, 'utf8')).SILICONFLOW_API_KEY);
const base = 'https://api.siliconflow.cn/v1/';
export const model = 'Qwen/Qwen2.5-7B-Instruct';
async function request(endpoint: string, body: unknown) {
  if (!apiKey || !process.argv.includes('--live'))
    throw new Error('需配置模型凭据并显式指定 --live');
  const response = await fetch(base + endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey.trim() },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(endpoint + ' HTTP ' + response.status);
  return response;
}

export async function embed(input: string[]) {
  const start = performance.now();
  const result = await (await request('embeddings', { model: 'BAAI/bge-m3', input })).json();
  const vectors = result.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
  if (vectors.length !== input.length || vectors.some((v) => v.length !== 1024))
    throw new Error('向量形状错误');
  return {
    vectors,
    ms: Math.round(performance.now() - start),
    tokens: result.usage?.total_tokens ?? null,
  };
}

export function measuredProvider() {
  const stats = { tokens: null as number | null, count: 0 };
  const provider = new SiliconFlowRerankProvider({
    apiKey: apiKey || '',
    fetchFn: async (url, init) => {
      if (String(url) !== base + 'rerank' || !process.argv.includes('--live'))
        throw new Error('重排目标异常');
      stats.count++;
      const response = await fetch(url, { ...init, redirect: 'error' });
      if (response.ok) stats.tokens = (await response.clone().json()).usage?.total_tokens ?? null;
      return response;
    },
    logger: { info() {}, error() {}, warn() {}, debug() {} },
  });
  return { provider, stats };
}

export async function generate(
  query: string,
  context: string,
  constrained: boolean | 'noExample' = false
) {
  const start = performance.now();
  const response = await request('chat/completions', {
    model,
    temperature: 0,
    max_tokens: 180,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      {
        role: 'system',
        content: constrained
          ? '只根据材料逐项作答。先核对地点、主体、字段与生效时间，现行问题排除废止规则。代码以变量赋值为准。每行只写一个有原文支持的事实和该事实对应的数字角标' +
            (constrained === 'noExample' ? '。' : '，如“答案 [^2]”。') +
            '不要复述示例。无证据只输出资料不足四个字，不加角标。'
          : '根据给出的检索材料简洁回答，只引用材料中有明确证据的事实。每个结论单独一行，保留原始数字和单位，句末标注 [^n]。无依据请只答“资料不足”。',
      },
      { role: 'user', content: context + '\n\n用户问题：' + query },
    ],
  });
  let firstMs: number | null = null;
  let answer = '';
  let usage = null;
  let finish = null;
  let buffer = '';
  let ended = false;
  for await (const bytes of response.body!.pipeThrough(new TextDecoderStream())) {
    buffer += bytes;
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        ended = true;
        continue;
      }
      const frame = JSON.parse(payload);
      const delta = frame.choices?.[0]?.delta?.content;
      if (delta) {
        firstMs ??= Math.round(performance.now() - start);
        answer += delta;
      }
      usage = frame.usage ?? usage;
      finish = frame.choices?.[0]?.finish_reason ?? finish;
    }
  }
  if (!ended || !answer || finish !== 'stop') throw new Error('生成流缺失终态或未完整输出');
  return {
    answer,
    firstMs,
    input: usage?.prompt_tokens ?? null,
    output: usage?.completion_tokens ?? null,
  };
}
