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

/** 飞书自定义机器人 Webhook 请求体硬上限（UTF-8 字节数：20 KB） */
export const FEISHU_WEBHOOK_MAX_BODY_BYTES = 20 * 1024;

/** 飞书推送标题单条字符上限：防止异常长标题挤占摘要正文字节 */
export const FEISHU_MAX_TITLE_CHARS = 120;

/** 飞书受控双模：允许模型原话直通审批预览的短文本字符上限（ADR-0100 决策 3） */
export const FEISHU_DIRECT_SHORT_TEXT_MAX_CHARS = 500;

/** 飞书短文本直通被拒绝的原因分类 */
export type FeishuDirectShortTextRejectionReason =
  | 'empty'
  | 'too_long'
  | 'placeholder'
  | 'sender_side_term'
  | 'dangling_media';

/** 极简无信息占位文本集合（忽略大小写与首尾标点后整句匹配） */
const MINIMAL_PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  '占位',
  '占位符',
  '摘要',
  '自动摘要',
  '自动生成',
  '见上文',
  '见正文',
  '正文',
  '待补充',
  '无',
  'placeholder',
  'summary',
  'digest',
  'tbd',
  'none',
  'null',
  'n/a',
  'content',
  'text',
]);

/** 剥除首尾空白、常见标点与括注符号，供占位词精确判别 */
const EDGE_PUNCTUATION_RE = /^[\s.,;:!?。，；：！？\-_—~()（）[\]【】{}<>《》"'`]+|[\s.,;:!?。，；：！？\-_—~()（）[\]【】{}<>《》"'`]+$/g;

/** Prompt 主题提炼默认标题上限：避免截在长句数字或词语中间 */
const PROMPT_TITLE_MAX_CHARS = 36;

/** 无信息量通用 Markdown 标题集合：仅作为文档结构占位符，不适合做推送标题 */
const GENERIC_HEADING_TITLES = new Set(['目录', '引言', '前言', '概要', '摘要', '总结', '结语', '概览', '简介', '背景']);

/** 悬空配图开头模式：纯文本飞书消息不附带图片，提到配图会让群成员误解 */
const DANGLING_MEDIA_LEAD_RE =
  /^(?:配图|插图|附图|图片|上图|下图|图示|封面图|生成的图(?:片|像)?)(?:中|里|采用|把|以|展示|描绘|呈现|为|是|风格|画面|内容|如下|部分)?/;

/** 悬空配图文中指向语模式 */
const DANGLING_MEDIA_PHRASE_RE =
  /(?:如图所示|见上图|见下图|如上图|如下图|附(?:上)?(?:配图|插图|图片)|已生成(?:一张)?(?:配图|插图|图片))/;

/** 飞书工具参数载体形态：msg_type + content（JSON 字符串）或纯 text 文本字段 */
export type FeishuPayloadMode = 'msg_type_content' | 'plain_text';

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

/** 判断是否属于纯文本飞书消息中的悬空配图/画面描述句 */
function isDanglingMediaBullet(line: string): boolean {
  const trimmed = line.trim();
  return DANGLING_MEDIA_LEAD_RE.test(trimmed) || DANGLING_MEDIA_PHRASE_RE.test(trimmed);
}

/** 判断多行文本中是否包含悬空配图/画面描述语 */
export function isDanglingMediaText(text: string): boolean {
  return text.split('\n').some((line) => isDanglingMediaBullet(line.trim()));
}

/** 判断文本是否属于极简占位符（空/过短/纯标点/常见占位词） */
export function isMinimalFeishuPlaceholder(text: string): boolean {
  const compact = text.trim();
  if (compact.length < 2) return true;
  if (!/[\p{L}\p{N}]/u.test(compact)) return true;
  const stripped = compact.replace(EDGE_PUNCTUATION_RE, '').trim().toLowerCase();
  return MINIMAL_PLACEHOLDER_WORDS.has(stripped);
}

/**
 * 按飞书载体形态从工具参数中提取候选纯文本（用于双模短文本守卫判定）：
 * - `plain_text`：直接读取 `params.text`；
 * - `msg_type_content`：读取 `params.content`，若为包含 string `text` 的 JSON 对象则自动解包。
 */
export function extractFeishuCandidateText(
  params: Record<string, unknown>,
  mode: FeishuPayloadMode
): string | null {
  if (mode === 'plain_text') {
    if (typeof params.text !== 'string') return null;
    const trimmed = params.text.trim();
    return trimmed ? trimmed : null;
  }

  if (typeof params.content !== 'string') return null;
  const trimmed = params.content.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.text === 'string') {
        const inner = parsed.text.trim();
        return inner ? inner : null;
      }
    } catch {
      // 非 JSON 对象字符串按纯文本候选处理
    }
  }
  return trimmed;
}

/**
 * 评估飞书短文本是否满足受控直通审批预览条件（ADR-0100 决策 3 · 局部修订 ADR-0088）。
 * 通过条件：非空、<= 500 字、非极简占位符、不含发送方内部词、不含悬空配图语。
 */
export function evaluateFeishuDirectShortText(
  text: string | null | undefined
):
  | { ok: true; text: string }
  | { ok: false; reason: FeishuDirectShortTextRejectionReason } {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }
  if (trimmed.length > FEISHU_DIRECT_SHORT_TEXT_MAX_CHARS) {
    return { ok: false, reason: 'too_long' };
  }
  if (isMinimalFeishuPlaceholder(trimmed)) {
    return { ok: false, reason: 'placeholder' };
  }
  if (findSenderSideTerms(trimmed).length > 0) {
    return { ok: false, reason: 'sender_side_term' };
  }
  if (isDanglingMediaText(trimmed)) {
    return { ok: false, reason: 'dangling_media' };
  }
  return { ok: true, text: trimmed };
}

/** 要点结构闸：内部词、标题回声（【…】）、引言行（以冒号结尾）与悬空配图句都不是有效结论 */
function isRecipientSafeBullet(line: string): boolean {
  if (findSenderSideTerms(line).length > 0) return false;
  if (isDanglingMediaBullet(line)) return false;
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

/** 将飞书推送标题规整为合法长度（超出截断并附省略号） */
export function clampFeishuTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim() || '消息推送';
  return trimmed.length > FEISHU_MAX_TITLE_CHARS
    ? `${trimmed.slice(0, FEISHU_MAX_TITLE_CHARS)}…`
    : trimmed;
}

/**
 * 组装飞书交互式卡片 bodyTemplate 正文（Header 已承载 title，此处不再重复【标题】）。
 */
export function renderFeishuCardDigestText(digest: string): string {
  const cleanDigest = digest.trim();
  const lines: string[] = [];
  if (cleanDigest) {
    lines.push(cleanDigest, '');
  }
  lines.push(RECIPIENT_SCOPE_NOTE, RECIPIENT_FOOTER);
  return lines.join('\n');
}

/**
 * 组装飞书收件人纯文本正文：标题（超长截断）+ 要点 + 范围说明 + 落款。
 * 标题不做内部词校验——它是作者自己的产物名（例如「工作台使用调研」）。
 */
export function renderFeishuDigestText(input: FeishuDigestInput): string {
  const title = clampFeishuTitle(input.title);
  const digest = input.digest.trim();
  const lines: string[] = [`【${title}】`, ''];
  if (digest) {
    lines.push(digest, '');
  }
  lines.push(RECIPIENT_SCOPE_NOTE, RECIPIENT_FOOTER);
  return lines.join('\n');
}

/**
 * 把要点渲染成飞书 `msg_type + content` 结构化负载。
 */
export function renderFeishuDigest(input: FeishuDigestInput): FeishuDigestResult {
  // 飞书 Webhook text 消息的 content 是 { "text": "..." } 的 JSON 字符串
  return { msg_type: 'text', content: JSON.stringify({ text: renderFeishuDigestText(input) }) };
}

/**
 * 按参数载体形态渲染飞书推送参数补丁：
 * - `msg_type_content`: `{ msg_type: 'text', content: JSON.stringify({ text }) }`
 * - `plain_text`: `{ text }`
 */
export function renderFeishuPayload(
  input: FeishuDigestInput,
  mode: FeishuPayloadMode = 'msg_type_content'
): Record<string, unknown> {
  if (mode === 'plain_text') {
    return { text: renderFeishuDigestText(input) };
  }
  return { ...renderFeishuDigest(input) };
}

/**
 * 基于用户手动编辑或已渲染好的纯文本，按载体形态重建飞书请求参数（保留其余非冲突字段）。
 */
export function buildFeishuTextPayload(
  baseParams: Record<string, unknown>,
  text: string,
  mode: FeishuPayloadMode
): Record<string, unknown> {
  if (mode === 'plain_text') {
    return { ...baseParams, text };
  }
  return { ...baseParams, msg_type: 'text', content: JSON.stringify({ text }) };
}

/** 从正文首个有效 Markdown 标题提炼主题 */
function extractHeadingTitle(content: string): string | null {
  for (const rawLine of content.split('\n')) {
    const match = /^\s*#{1,3}\s+(.+)$/.exec(rawLine);
    if (!match) continue;
    const cleaned = match[1].replace(/[*_`~#]/g, '').trim();
    if (cleaned.length < 2 || cleaned.length > PROMPT_TITLE_MAX_CHARS) continue;
    if (GENERIC_HEADING_TITLES.has(cleaned)) continue;
    return cleaned;
  }
  return null;
}

/** 从用户首条复合 Prompt 中清洗核心主题词，避免按字数暴力截断在词句或数字中间 */
function cleanPromptAsTitle(rawPrompt: string): string {
  const firstLine = rawPrompt.trim().split('\n')[0]?.trim() || '';
  if (!firstLine) return '消息推送';

  // 先提取首段主题：遇到句读或「并生成/然后/最后/推送到」等后续动作连接处即止
  const clause =
    firstLine
      .split(/[，,。；;！？!?]|(?:\s*(?:并且|并生成|并把|并将|然后|最后|再把|再将|推送到|发送到))/)[0]
      ?.trim() || firstLine;

  // 去掉开头礼貌/动作引导词（如「请简短调研」「帮我分析一下」）
  const stripped = clause
    .replace(
      /^(?:请你?|麻烦(?:你)?|帮我|请帮我|能否|可以)?\s*(?:简短|简要|简单|详细|深入|深度|快速|帮忙)?\s*(?:调研|调查|研究|介绍|总结|分析|整理|撰写|编写|写一篇|生成|查询|查看|对比|解释|说明|梳理)(?:一下|关于)?\s*/,
      ''
    )
    .trim();

  const candidate = stripped || clause;
  // 若包含书名号/片名号（如《大闹天宫》）且前缀/后缀较啰嗦或超长，优先保留完整专名主题
  const quoted = /《([^《》]{1,28})》/.exec(candidate);
  if (quoted && (candidate.length > 20 || quoted[0].length >= candidate.length - 6)) {
    return `${quoted[0]}要点摘要`;
  }

  if (candidate.length <= PROMPT_TITLE_MAX_CHARS) {
    return candidate || '消息推送';
  }
  // 超长时按词边界（空格/标点）截断，避免把数字或专名腰斩
  const sliced = candidate.slice(0, PROMPT_TITLE_MAX_CHARS);
  const safeSlice = sliced.replace(/[\s\-_、，,]+[^\s\-_、，,]*$/, '').trim();
  return `${safeSlice || sliced}…`;
}

/**
 * 确定飞书推送卡片标题：产物标题 > 目录标题 > 正文首个有效标题 > 用户 Prompt 核心主题提炼。
 */
export function resolveFeishuPushTitle(params: {
  focusTitle?: string;
  directoryTitle?: string;
  content: string;
  firstUserPrompt?: string;
}): string {
  const focus = params.focusTitle?.trim();
  if (focus) return focus;
  const directory = params.directoryTitle?.trim();
  if (directory) return directory;
  const heading = extractHeadingTitle(params.content);
  if (heading) return heading;
  if (params.firstUserPrompt?.trim()) {
    return cleanPromptAsTitle(params.firstUserPrompt);
  }
  return '消息推送';
}

/** 飞书自定义机器人业务错误码中文映射 */
const FEISHU_BUSINESS_ERROR_MAP: Record<number, string> = {
  19001: '飞书机器人请求参数或消息格式不合法，请检查请求体模板与参数值',
  19002: '飞书机器人缺少必填消息字段（如 msg_type 或 content）',
  19024: '飞书机器人安全设置「自定义关键词」未命中，请确保推送内容包含群机器人关键词',
  19021: '飞书机器人签名校验失败，请检查机器人安全配置',
  19022: '服务器出口 IP 不在飞书机器人白名单中',
  11232: '飞书机器人触发频率限制（上限 100 次/分钟），请稍后重试',
  9499: '飞书拒绝了该请求（消息体可能超出 20 KB 或格式不合法）',
};

/**
 * 解析飞书自定义机器人响应体中的业务错误码（飞书常以 HTTP 200 返回 `{ code !== 0 }` / `{ StatusCode !== 0 }`）。
 * 仅对飞书域名生效；成功或非 JSON 响应返回 null。
 */
export function parseFeishuWebhookBusinessError(
  hostname: string,
  rawText: string
): { code: number; rawMsg: string; friendlyReason: string } | null {
  if (!isFeishuWebhookHost(hostname)) return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawCode =
      typeof parsed.code === 'number'
        ? parsed.code
        : typeof parsed.StatusCode === 'number'
          ? parsed.StatusCode
          : null;
    if (rawCode === null || rawCode === 0) return null;
    const rawMsg =
      typeof parsed.msg === 'string'
        ? parsed.msg.trim()
        : typeof parsed.StatusMessage === 'string'
          ? parsed.StatusMessage.trim()
          : '';
    const mapped = FEISHU_BUSINESS_ERROR_MAP[rawCode];
    const friendlyReason =
      mapped ?? `飞书返回业务错误（错误码 ${rawCode}${rawMsg ? `：${rawMsg}` : ''}）`;
    return { code: rawCode, rawMsg, friendlyReason };
  } catch {
    return null;
  }
}

/**
 * 校验飞书 Webhook POST 请求体是否超过官方 20 KB（UTF-8）硬上限。
 * 必须按 UTF-8 字节计数，不可用字符串长度 `.length` 替代。
 */
export function checkFeishuPayloadByteLimit(
  body: string
): { ok: true; bytes: number } | { ok: false; bytes: number; limitBytes: number } {
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes <= FEISHU_WEBHOOK_MAX_BODY_BYTES) {
    return { ok: true, bytes };
  }
  return {
    ok: false,
    bytes,
    limitBytes: FEISHU_WEBHOOK_MAX_BODY_BYTES,
  };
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
  '纯文本消息不会附带图片，不得提及「配图」「插图」「上图」「下图」或描述画面构图；',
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
