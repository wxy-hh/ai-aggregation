/**
 * 飞书交付渲染器（FeishuWebhookDigest / ADR-0082 共享底座）
 *
 * 职责：把工作台产物的摘要渲染成飞书收件人可独立消费的三段式正文——
 * 标题与元信息 + 3～5 条核心结论 + 工作台深链。
 *
 * 纯函数：不读环境、不发请求、不写产物；摘要由调用方生成后传入。
 * 非飞书 Webhook 不经过本模块，保持原样透传。
 */

/** 会被渲染的飞书 Webhook 目标域名白名单（仅 hostname，不含路径与凭证） */
export const FEISHU_WEBHOOK_HOSTS: readonly string[] = Object.freeze([
  'open.feishu.cn',
  'open.larksuite.com',
]);

/** 判断是否飞书群机器人 Webhook（按目标域名，不按工具名——工具名可被用户自定义） */
export function isFeishuWebhookHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return FEISHU_WEBHOOK_HOSTS.some((host) => normalized === host || normalized.endsWith(`.${host}`));
}

/** 渲染输入：产物元信息 + 已生成的摘要 + 深链所需标识 */
export interface FeishuDigestInput {
  title: string;
  digest: string;
  conversationId?: string;
  artifactId?: string;
  /** 站点根地址，如 https://app.example.com；为空时深链退化为相对路径 */
  origin?: string;
}

/** 渲染结果：飞书 Webhook 原生 text 消息的 content（JSON 字符串） */
export interface FeishuDigestResult {
  msg_type: 'text';
  content: string;
}

/** 构造回跳工作台的深链（未登录时由前端 middleware 保留参数重定向到登录） */
export function buildWorkspaceDeepLink(input: {
  conversationId?: string;
  artifactId?: string;
  origin?: string;
}): string {
  const path = '/chat';
  const params = new URLSearchParams();
  if (input.conversationId) params.set('historyId', input.conversationId);
  if (input.artifactId) params.set('artifactId', input.artifactId);
  const suffix = params.toString();
  const relative = `${path}${suffix ? `?${suffix}` : ''}`;
  const origin = input.origin?.trim().replace(/\/+$/, '');
  return origin ? `${origin}${relative}` : relative;
}

/**
 * 把摘要渲染成飞书三段式正文。
 * 摘要为空时降级为仅标题与深链，仍然是收件人可读、可点回的内容。
 */
export function renderFeishuDigest(input: FeishuDigestInput): FeishuDigestResult {
  const title = input.title.trim() || '工作台产物';
  const digest = input.digest.trim();
  const link = buildWorkspaceDeepLink(input);
  const lines: string[] = [`【${title}】`, ''];
  if (digest) {
    lines.push(digest, '');
  }
  lines.push(`在工作台查看完整产物：${link}`);
  // 飞书 Webhook text 消息的 content 是 { "text": "..." } 的 JSON 字符串
  return { msg_type: 'text', content: JSON.stringify({ text: lines.join('\n') }) };
}

/**
 * 摘要生成的最小模型接口（由调用方注入真实的 generateText，便于测试与降级）。
 * 模型失败、超时或返回空文本时降级到确定性提取，绝不阻断推送。
 */
export type DigestGenerateText = (args: {
  system: string;
  prompt: string;
  maxOutputTokens: number;
}) => Promise<{ text: string }>;

const DIGEST_SYSTEM_PROMPT = [
  '你是推送摘要助手。阅读用户给出的报告正文，提炼 3～5 条能让群成员不打开网页就能理解的独立核心结论。',
  '要求：仅输出结论本身，每条一行，以「1. 」「2. 」等序号开头；总字数控制在 200～300 字；不要输出标题、引言、总结语或 Markdown 代码块；不得编造正文没有的事实。',
].join('\n');

/** 确定性摘要降级：从 Markdown 标题与段落首句提取，质量低于模型但零成本、可重复 */
export function extractDeterministicDigest(content: string, maxChars = 300): string {
  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const picks: string[] = [];
  for (const line of lines) {
    // 标题行优先作为候选要点；没有标题时取段落行
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    const candidate = heading ? heading[1] : line;
    if (!candidate || candidate.length < 2) continue;
    // 标题太短（如「标题一」）时保留，段落太短则跳过
    if (!heading && candidate.length < 8) continue;
    picks.push(candidate.replace(/[*_`>]/g, '').slice(0, 120));
    if (picks.length >= 5) break;
  }
  return picks.map((p, i) => `${i + 1}. ${p}`).join('\n').slice(0, maxChars);
}

/** 用轻量模型生成摘要；任何异常降级为确定性提取 */
export async function generateFeishuDigest(params: {
  title: string;
  content: string;
  generateText: DigestGenerateText;
  signal?: AbortSignal;
}): Promise<string> {
  try {
    const result = await params.generateText({
      system: DIGEST_SYSTEM_PROMPT,
      prompt: `报告标题：${params.title}\n\n报告正文：\n${params.content.slice(0, 30_000)}`,
      maxOutputTokens: 512,
    });
    const text = (result.text ?? '').trim();
    if (text) return text.slice(0, 300);
  } catch {
    // 模型失败/超时：降级，不阻断推送
  }
  return extractDeterministicDigest(params.content);
}
