/**
 * 飞书收件人正文渲染器（RecipientBody / ADR-0088）
 *
 * 职责：把要推送到飞书群的内容渲染成零上下文收件人也能独立读懂的正文——
 * 标题 + 3～5 条要点 + 范围说明 + 落款。
 *
 * 不变量：
 * 1. 正文骨架由代码固定，模型只产出「要点」，且要点逐行过契约闸；
 * 2. 正文不含任何回跳链接（会话与产物只存在于发送者浏览器，深链对收件人恒不可达）；
 * 3. 渲染不出合格要点时返回 `{ ok: false, reason }`，由调用方显式阻止推送，绝不静默透传模型原文。
 *
 * 纯函数：不读环境、不发请求、不写产物；摘要源文本由调用方传入。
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

/**
 * 发送方内部词：只存在于发送者的工作台语境，收件人零上下文读不懂。
 * 命中任一词的要点整行丢弃，不做替换——替换会留下半句残话。
 */
export const SENDER_SIDE_TERMS: readonly string[] = Object.freeze([
  '工作台',
  '产物',
  'identifier',
  '右侧',
  '本次对话',
  '这次回答',
  '本会话',
]);

/** 单条要点字符上限：超出截断并以省略号收尾，保证手机一屏可扫读 */
export const MAX_BULLET_CHARS = 60;

/** 收件人可见范围说明：第一档不随消息发送完整内容，必须说清收件人拿到的是什么 */
export const RECIPIENT_SCOPE_NOTE = '以上为要点摘要，完整内容未随本消息发送。';

/** 落款：只写平台，不写用户名（对外披露身份需用户显式选择，ADR-0088 D7） */
export const RECIPIENT_FOOTER = '—— 由 AI 聚合平台推送';

/** 返回文本中命中的发送方内部词（大小写不敏感；无命中返回空数组） */
export function findSenderSideTerms(text: string): string[] {
  const normalized = text.toLowerCase();
  return SENDER_SIDE_TERMS.filter((term) => normalized.includes(term.toLowerCase()));
}

/** 要点结构闸：内部词、标题回声（【…】）与引言行（以冒号结尾）都不是结论 */
function isRecipientSafeBullet(line: string): boolean {
  if (findSenderSideTerms(line).length > 0) return false;
  if (line.startsWith('【') || line.endsWith('】')) return false;
  if (/[：:]$/.test(line)) return false;
  return true;
}

/** 截断到上限并以省略号收尾 */
function clampBullet(line: string): string {
  return line.length > MAX_BULLET_CHARS ? `${line.slice(0, MAX_BULLET_CHARS)}…` : line;
}

/** 把模型输出规整为要点数组：去序号、丢空行、过结构闸、截断 */
function normalizeBullets(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '').trim())
    .filter((line) => line.length > 0)
    .filter(isRecipientSafeBullet)
    .map(clampBullet);
}

/** 要点数组渲染为带序号的正文块 */
function formatBullets(bullets: readonly string[]): string {
  return bullets.map((bullet, index) => `${index + 1}. ${bullet}`).join('\n');
}

/** 渲染输入：标题 + 已通过契约闸的要点 */
export interface FeishuDigestInput {
  title: string;
  digest: string;
}

/** 渲染结果：飞书 Webhook 原生 text 消息的 content（JSON 字符串） */
export interface FeishuDigestResult {
  msg_type: 'text';
  content: string;
}

/**
 * 把要点渲染成收件人正文。
 * 标题不做内部词校验——它是作者自己的产物名（例如「工作台使用调研」）。
 */
export function renderFeishuDigest(input: FeishuDigestInput): FeishuDigestResult {
  const title = input.title.trim() || '消息推送';
  const digest = input.digest.trim();
  const lines: string[] = [`【${title}】`, ''];
  if (digest) {
    lines.push(digest, '');
  }
  lines.push(RECIPIENT_SCOPE_NOTE, RECIPIENT_FOOTER);
  // 飞书 Webhook text 消息的 content 是 { "text": "..." } 的 JSON 字符串
  return { msg_type: 'text', content: JSON.stringify({ text: lines.join('\n') }) };
}

/** 摘要生成的最小模型接口（由调用方注入真实的 generateText，便于测试与降级） */
export type DigestGenerateText = (args: {
  system: string;
  prompt: string;
  maxOutputTokens: number;
  signal?: AbortSignal;
}) => Promise<{ text: string }>;

/** 摘要结果：可用则带要点，不可用则带用户可读原因（调用方据此阻止推送） */
export type FeishuDigestOutcome =
  | { ok: true; digest: string }
  | { ok: false; reason: string };

const DIGEST_SYSTEM_PROMPT = [
  '你是推送摘要助手。阅读用户给出的报告正文，提炼 3～5 条能让群成员不打开网页就能理解的独立核心结论。',
  `要求：仅输出结论本身，每条一行，以「1. 」「2. 」等序号开头；每条不超过 ${MAX_BULLET_CHARS} 字；`,
  '不要输出标题、引言、总结语或 Markdown 代码块；',
  `不得出现只有发送方看得懂的内部说法（${SENDER_SIDE_TERMS.join('、')}）；`,
  '不得编造正文没有的事实。',
].join('\n');

/** 确定性摘要降级：从 Markdown 标题与段落行取要点，同样过结构闸；质量低于模型但零成本、可重复 */
export function extractDeterministicDigest(content: string, maxBullets = 5): string[] {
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
    const cleaned = candidate.replace(/[*_`>]/g, '').trim();
    if (!cleaned || !isRecipientSafeBullet(cleaned)) continue;
    picks.push(clampBullet(cleaned));
    if (picks.length >= maxBullets) break;
  }
  return picks;
}

/**
 * 生成收件人要点：模型提炼 → 契约闸 → 确定性提取 → 不可用。
 * 任何一步产不出合规要点都返回 `{ ok: false }`，绝不把模型原文交给调用方。
 */
export async function generateFeishuDigest(params: {
  title: string;
  content: string;
  generateText: DigestGenerateText;
  signal?: AbortSignal;
}): Promise<FeishuDigestOutcome> {
  const source = params.content.trim();
  if (!source) {
    return { ok: false, reason: '当前会话没有可推送的内容' };
  }

  try {
    const result = await params.generateText({
      system: DIGEST_SYSTEM_PROMPT,
      prompt: `报告标题：${params.title}\n\n报告正文：\n${source.slice(0, 30_000)}`,
      maxOutputTokens: 512,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const bullets = normalizeBullets(result.text ?? '').slice(0, 5);
    if (bullets.length > 0) {
      return { ok: true, digest: formatBullets(bullets) };
    }
  } catch {
    // 模型失败/超时：降级到确定性提取，不阻断
  }

  const fallback = extractDeterministicDigest(source);
  if (fallback.length > 0) {
    return { ok: true, digest: formatBullets(fallback) };
  }

  return {
    ok: false,
    reason: '内容里没有能发给收件人的要点（只剩工作台、产物等内部说法）',
  };
}
