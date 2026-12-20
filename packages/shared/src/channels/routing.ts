/**
 * 飞书入站意图路由纯函数、库名模糊匹配与 15 条脏样本路由引擎 (PRD-06 / ADR-0093)
 *
 * 严禁引入任何 Node 内置模块，供 Worker 与前后端共享调用。
 */

import type { ChannelKnowledgeBaseOption } from './types';
import {
  parseNaturalSubscriptionCommand,
  type ChannelSubscriptionFeedbackAction,
  type ParsedSubscriptionCommand,
} from './subscriptions';

export type FeishuInboundMessageKind = 'text' | 'post' | 'image' | 'file' | 'merge_forward' | 'audio';

export type FeishuChatKind = 'p2p' | 'group';

export type FeishuRoutingRuleId =
  | 'R1'
  | 'R2'
  | 'R3'
  | 'R4'
  | 'R5'
  | 'R6'
  | 'R7'
  | 'R8'
  | 'R9'
  | 'R10'
  | 'R11'
  | 'R12'
  | 'R13'
  | 'R14'
  | 'R15'
  | 'R16';

export type FeishuRouteCategory =
  | 'ingest_file'
  | 'ingest_image'
  | 'ingest_url'
  | 'ingest_merge_forward'
  | 'ingest_text'
  | 'ingest_rescue_slot'
  | 'chat_with_file'
  | 'chat_with_image'
  | 'chat_with_url'
  | 'chat_with_merge_forward'
  | 'chat_natural'
  | 'correction_ingest'
  | 'shortcut_chat_result'
  | 'approval_text_decision'
  | 'briefing_text_feedback'
  | 'subscription_command'
  | 'shortcut_system'
  | 'save_recent_output'
  | 'unsupported_voice';

export type FeishuReplyAnchorType =
  | 'ingest_pending'
  | 'ingest_success'
  | 'ingest_failed'
  | 'ingest_dedup'
  | 'ingest_undone'
  | 'chat_result'
  | 'chat_partial'
  | 'chat_failed'
  | 'approval_pending'
  | 'approval_executing'
  | 'approval_executed'
  | 'approval_rejected'
  | 'approval_expired'
  | 'briefing_delivered'
  | 'briefing_feedback_done';

export interface FeishuRouteItem {
  kind: FeishuInboundMessageKind;
  text?: string;
  urls?: string[];
  fileName?: string;
  imageKeys?: string[];
}

export interface FeishuRoutingInput {
  chatType: FeishuChatKind;
  senderOpenId: string;
  bindingExternalUserId?: string | null;
  items: FeishuRouteItem[];
  combinedText: string;
  urls: string[];
  hasFile: boolean;
  imageCount: number;
  hasMergeForward: boolean;
  hasAudio: boolean;
  replyToAnchorType?: FeishuReplyAnchorType | null;
  rescueSlotActive?: boolean;
  knowledgeBases?: Pick<ChannelKnowledgeBaseOption, 'id' | 'name'>[];
}

export interface KnowledgeBaseMatchResult {
  kbId: string;
  kbName: string;
  score: number;
}

export type IngestCorrectionAction =
  | { type: 'withdraw' }
  | { type: 'move_kb'; targetKbName: string; matchedKb: KnowledgeBaseMatchResult | null }
  | { type: 'overwrite' };

export type ChatResultShortcutAction =
  | { type: 'save_to_kb'; targetKbName: string | null; matchedKb: KnowledgeBaseMatchResult | null }
  | { type: 'send_original_images' }
  | { type: 'send_plain_text' }
  | { type: 'retry_partial_image'; imageIndex: number | null; retryAllFailed: boolean }
  | { type: 'retry_failed_task' };

export type SystemShortcutAction = 'help' | 'list_kbs';

export interface OwnerGuardDecision {
  allowed: boolean;
  reason?: string;
}

export interface FeishuRouteDecision {
  rule: FeishuRoutingRuleId;
  category: FeishuRouteCategory;
  ownerGuard: OwnerGuardDecision;
  matchedKb: KnowledgeBaseMatchResult | null;
  alsoIngestInBackground: boolean;
  isInImageTextEditRequest: boolean;
  correctionAction?: IngestCorrectionAction;
  chatResultShortcut?: ChatResultShortcutAction;
  /** 引用审批卡回复文字兜底的决策动作（批准 / 拒绝） */
  approvalDecision?: 'approve' | 'reject';
  /** 引用简报卡回复文字兜底的反馈动作（有帮助 / 噪音 / 暂停订阅） */
  briefingFeedback?: ChannelSubscriptionFeedbackAction;
  /** 飞书聊天流自然语言定时简报订阅指令 */
  subscriptionCommand?: ParsedSubscriptionCommand;
  systemShortcut?: SystemShortcutAction;
  strippedText: string;
  urls: string[];
}

/** 计算字符在字符串中出现的次数 */
function countChar(str: string, char: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === char) count += 1;
  }
  return count;
}

/** 从一段文本中提取去重后的 HTTP/HTTPS URL（遇到中文与全角标点立即截断，最多返回 5 条） */
export function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi) ?? [];
  const unique: string[] = [];
  for (const raw of matches) {
    let cleaned = raw.replace(/&amp;/gi, '&').replace(/[.,;!?]+$/u, '');
    while (cleaned.endsWith(')') && countChar(cleaned, ')') > countChar(cleaned, '(')) {
      cleaned = cleaned.slice(0, -1);
    }
    while (cleaned.endsWith(']') && countChar(cleaned, ']') > countChar(cleaned, '[')) {
      cleaned = cleaned.slice(0, -1);
    }
    cleaned = cleaned.replace(/[.,;!?]+$/u, '');
    if (!cleaned) continue;

    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }

    if (!unique.includes(cleaned)) {
      unique.push(cleaned);
    }
    if (unique.length >= 5) break;
  }
  return unique;
}

/** 判断用户文本是否明确要求直接修改原图中的局部文字 */
function hasInImageTextEditRequest(text: string): boolean {
  if (!text) return false;
  const normalized = text.trim();
  return /(?:把|将)?(?:图里|图片里|图中|原图|海报上|这张图)(?:的)?(?:文字|字|标题|文案|价格|日期).*(?:改成|改为|替换成|换成|P成|P掉|涂掉)|(?:原图|图上)(?:局部)?改字/u.test(
    normalized
  );
}

/** 规范化库名，去掉常见的「库 / 知识库 / 《》」包装与全部空白字符 */
function normalizeKbToken(raw: string): string {
  return raw
    .trim()
    .replace(/[《》「」"'`]/gu, '')
    .replace(/(?:知识库|资料库|库)$/u, '')
    .replace(/\s+/gu, '')
    .trim()
    .toLowerCase();
}

/** 计算两个规范化字符串的二元字符集 Dice 相似度（0~1） */
function computeBigramSimilarity(a: string, b: string): number {
  const left = normalizeKbToken(a);
  const right = normalizeKbToken(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length >= 2 && right.length >= 2 && (left.includes(right) || right.includes(left))) {
    const minLen = Math.min(left.length, right.length);
    const maxLen = Math.max(left.length, right.length);
    return Math.max(0.85, minLen / maxLen);
  }

  if (left.length === 1 || right.length === 1) {
    return left === right ? 1 : 0;
  }

  const leftBigrams = new Map<string, number>();
  for (let i = 0; i < left.length - 1; i++) {
    const bg = left.slice(i, i + 2);
    leftBigrams.set(bg, (leftBigrams.get(bg) ?? 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < right.length - 1; i++) {
    const bg = right.slice(i, i + 2);
    const count = leftBigrams.get(bg) ?? 0;
    if (count > 0) {
      intersection++;
      leftBigrams.set(bg, count - 1);
    }
  }

  return (2 * intersection) / (left.length - 1 + (right.length - 1));
}

/** 按指定阈值（默认 0.8）从候选文本中模糊匹配用户知识库 */
export function matchKnowledgeBaseByName(
  rawHint: string,
  knowledgeBases: Array<Pick<ChannelKnowledgeBaseOption, 'id' | 'name'>>,
  threshold = 0.8
): KnowledgeBaseMatchResult | null {
  const hint = normalizeKbToken(rawHint);
  if (!hint || knowledgeBases.length === 0) return null;

  let best: KnowledgeBaseMatchResult | null = null;
  for (const kb of knowledgeBases) {
    const kbNormalized = normalizeKbToken(kb.name);
    if (!kbNormalized) continue;
    let score = 0;
    if (hint === kbNormalized || hint.includes(kbNormalized)) {
      score = 1;
    } else {
      score = computeBigramSimilarity(hint, kbNormalized);
    }

    if (score >= threshold && (!best || score > best.score)) {
      best = { kbId: kb.id, kbName: kb.name, score };
    }
  }
  return best;
}

/** 从入库/迁移提示语中抽取潜在的目标库名 */
function extractTargetKbHintFromText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const moveOrSaveMatch = trimmed.match(
    /(?:存到|存入|归入|放到|移到|改存到|移动到|存进)《?([^\n，。！？,.!?《》]{1,24})》?/u
  );
  if (moveOrSaveMatch?.[1]) {
    return moveOrSaveMatch[1].trim();
  }

  return trimmed;
}

/** R9 显式入库指令匹配 */
function parseExplicitIngestCommand(text: string): { matched: boolean; stripped: string } {
  const trimmed = text.trim();
  const prefixMatch = trimmed.match(/^(?:存|入库|记一下)[:：\s]+([\s\S]+)$/u);
  if (prefixMatch?.[1]) {
    return { matched: true, stripped: prefixMatch[1].trim() };
  }
  const suffixMatch = trimmed.match(/^([\s\S]+?)(?:，|,|\s)*(?:存进知识库|存入知识库|帮我存进知识库|帮我存入知识库)$/u);
  if (suffixMatch?.[1]) {
    return { matched: true, stripped: suffixMatch[1].trim() };
  }
  return { matched: false, stripped: trimmed };
}

/** 判断文本是否只是「存进某库/备注」而无提问/创作/提炼动词（用于 R1/R3/R5/R7 区分） */
function isPureIngestOrMetaNote(
  text: string,
  knowledgeBases: Array<Pick<ChannelKnowledgeBaseOption, 'id' | 'name'>>
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length > 60) return false;
  if (hasActionIntent(trimmed)) return false;

  if (/^(?:仅入库|存一下|存入|存到|归入|放到|帮我存)/u.test(trimmed)) {
    return true;
  }

  if (matchKnowledgeBaseByName(trimmed, knowledgeBases, 0.8)) {
    return true;
  }

  // 短备注（不含问号与行动词）视为入库备注
  return !/[?？]/u.test(trimmed);
}

/** 判断文本是否带有提问、创作、总结、提炼、翻译、生图、对比或改图动作词 */
function hasActionIntent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[?？]/u.test(trimmed)) return true;
  if (hasInImageTextEditRequest(trimmed)) return true;
  return /(?:总结|提炼|提取|梳理|归纳|分析|对比|评价|翻译|改写|扩写|浓缩|压缩|润色|解释|说明|回答|怎么|为什么|如何|什么|哪些|几|写一|起草|生成|画|重绘|配图|海报|头图|插画|参考|风格|改成|改为|换成|做成|待办|纪要|要点|金句)/u.test(
    trimmed
  );
}

/** 判断 5 分钟反爬补救槽接收的超长文本是否明显属于显式对话指令，防止长文章正文被高频词误杀 */
function hasRescueSlotChatDirective(text: string): boolean {
  const head = text.trim().slice(0, 24);
  if (
    /^(?:帮我|请帮我|麻烦帮|请问|请问一下|你能|你可以|为什么|怎么把|怎么去|总结一下|归纳一下|概括一下|翻译一下|改写一下|扩写一下|润色一下|画一张|生成一张|写一篇|写一份)/u.test(
      head
    )
  ) {
    return true;
  }
  const hasExplicitQuestionHead = /^(?:怎么|如何|什么|哪些|谁|哪位|几|多少)/u.test(head);
  return hasExplicitQuestionHead && /[?？]\s*$/u.test(text.trim()) && !text.includes('\n');
}

/** 判断引用入库失败红卡的文本是否属于短单行追问（如「为什么失败？」），避免误入补救入库 */
function isShortSingleLineQuestion(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length <= 40 && /[?？]\s*$/u.test(trimmed) && !trimmed.includes('\n');
}

/** 判断复合对话/提炼请求中是否显式附带同步入库意图（R4/R6/R8） */
function hasExplicitBackgroundIngestCue(text: string): boolean {
  return /(?:并存进知识库|并存入知识库|并存进|并存入|并存到|并入库|同时入库|同步入库|顺便入库|顺便存(?:进|入|到|一下)?|存进知识库|存入知识库)/u.test(
    text
  );
}

/** OwnerOnlyGroupGuard：群聊严格仅绑定者本人可触发；未完成私聊激活绑定时拒绝放行（ADR-0093） */
export function checkOwnerOnlyGroupGuard(
  chatType: FeishuChatKind,
  senderOpenId: string,
  bindingExternalUserId?: string | null
): OwnerGuardDecision {
  if (chatType === 'p2p') {
    return { allowed: true };
  }
  if (!bindingExternalUserId) {
    return {
      allowed: false,
      reason:
        '当前飞书应用尚未激活属主身份，请绑定者在飞书私聊向机器人发送「帮助」完成绑定后，再在群内调用。',
    };
  }
  if (senderOpenId === bindingExternalUserId) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: '当前飞书应用已开启群聊属主独占保护，仅绑定账号本人可在群内调用机器人。',
  };
}

/** 判断文本是否命中系统速查指令 R13 */
function parseSystemShortcut(text: string): SystemShortcutAction | null {
  const normalized = text.trim().replace(/[。.!！?？]/gu, '');
  if (/^(?:帮助|指令|help|怎么用|菜单)$/iu.test(normalized)) {
    return 'help';
  }
  if (/^(?:知识库|查看库|查看知识库|库列表|我的知识库)$/u.test(normalized)) {
    return 'list_kbs';
  }
  return null;
}

/** 判断引用入库卡的纠错动作 R11 */
function parseIngestCorrection(
  text: string,
  anchorType: FeishuReplyAnchorType,
  knowledgeBases: Array<Pick<ChannelKnowledgeBaseOption, 'id' | 'name'>>
): IngestCorrectionAction | null {
  const trimmed = text.trim();
  if (anchorType === 'ingest_dedup' && /(?:覆盖更新|覆盖|替换旧版|更新版本)/u.test(trimmed)) {
    return { type: 'overwrite' };
  }
  if (anchorType === 'ingest_success' || anchorType === 'ingest_dedup') {
    if (/^(?:撤回|删除|删掉|撤回入库|删除入库)$/u.test(trimmed)) {
      return { type: 'withdraw' };
    }
    const moveMatch = trimmed.match(/^(?:移到|改存到|移动到|换到|改到)《?([^\n，。！？,.!?《》]{1,30})》?$/u);
    if (moveMatch?.[1]) {
      const targetKbName = moveMatch[1].trim();
      const matchedKb = matchKnowledgeBaseByName(targetKbName, knowledgeBases, 0.8);
      return { type: 'move_kb', targetKbName, matchedKb };
    }
  }
  return null;
}

/** 存库裸指令的填充词：指代、礼貌与语气修饰，均不含实质内容 */
const BARE_SAVE_FILLERS = [
  '麻烦', '帮我', '它们', '刚才', '刚刚', '上面', '上一条', '上一版',
  '这条', '那条', '这篇', '那篇', '这个', '那个', '结果', '内容', '正文', '产出',
  '一下', '下来', '起来', '进去', '把', '将', '给', '请', '它', '的', '了', '下',
  '吧', '呢', '啊', '呗', '哦', '呀',
];

/** 存库动词（按最长优先匹配，「保存」不得被拆成「存」） */
const BARE_SAVE_VERBS = ['保存', '入库', '归档', '存'];

/** 泛指目的地：未点名具体知识库，走默认库 */
const BARE_SAVE_GENERIC_KB = new Set(['知识', '资料', '默认', '我的']);

const BARE_SAVE_FILLER_RE = new RegExp(
  BARE_SAVE_FILLERS.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'gu'
);

/** 判断一段文本是否完全由填充词构成（剥离后无残留） */
function isOnlyBareSaveFillers(text: string): boolean {
  return text.replace(BARE_SAVE_FILLER_RE, '').trim() === '';
}

export interface BareSaveCommand {
  /** 用户点名的目标库名；null 表示未点名目的地（走默认库） */
  targetKbName: string | null;
}

/**
 * 解析「存上一条产出」裸指令：只认由存库动词 + 填充词 + 可选目的地构成、不含实质内容的句子。
 * 带实质内容的句子（如「存 这个需求文档：……」）一律不认，仍由 R9 把用户原话入库。
 */
function parseBareSaveCommand(rawText: string): BareSaveCommand | null {
  const raw = rawText.trim();
  if (!raw || raw.length > 20) return null;
  // 疑问句不是存库指令：必须在剥句末标点之前判定，否则「存一下？」会被当成肯定句而真的写库
  if (hasActionIntent(raw)) return null;

  // 只剥句末句号与语气标点，问号一律保留在上面已被判定为疑问句
  const trimmed = raw.replace(/[。.!！~～]+$/u, '');
  if (!trimmed) return null;

  // 取最靠前的存库动词；同等位置取更长动词
  let verbIndex = -1;
  let verbLength = 0;
  for (const verb of BARE_SAVE_VERBS) {
    const index = trimmed.indexOf(verb);
    if (index >= 0 && verbIndex < 0) {
      verbIndex = index;
      verbLength = verb.length;
    } else if (index >= 0 && index === verbIndex && verb.length > verbLength) {
      verbLength = verb.length;
    }
  }
  if (verbIndex < 0) return null;

  if (!isOnlyBareSaveFillers(trimmed.slice(0, verbIndex))) return null;

  // 去掉句尾语气词后解析「可选补语 + 可选目的地」
  const suffix = trimmed
    .slice(verbIndex + verbLength)
    .replace(/(?:吧|呢|啊|呗|哦|呀|了|的)+$/u, '');
  let targetKbName: string | null = null;
  const destinationMatch = suffix.match(
    /^(?:到|进|入|至)\s*《?([^《》\n，。！？,.!?]{1,30})》?/u
  );
  if (destinationMatch?.[1]) {
    targetKbName = destinationMatch[1].trim();
    if (!isOnlyBareSaveFillers(suffix.slice(destinationMatch[0].length))) return null;
  } else if (!isOnlyBareSaveFillers(suffix)) {
    return null;
  }

  // 泛指目的地（「存入知识库」「存到默认库」）视为未点名，走默认库
  if (targetKbName) {
    const token = normalizeKbToken(targetKbName);
    if (!token || BARE_SAVE_GENERIC_KB.has(token)) targetKbName = null;
  }

  return { targetKbName };
}

/** 解析引用图文结果卡或半成功橙卡的快捷动作 R12 / 局部补画 / 重试 */
function parseChatResultShortcut(
  text: string,
  anchorType: FeishuReplyAnchorType,
  knowledgeBases: Array<Pick<ChannelKnowledgeBaseOption, 'id' | 'name'>>
): ChatResultShortcutAction | null {
  const trimmed = text.trim();
  if (anchorType === 'chat_partial') {
    const numMatch = trimmed.match(/(?:补画|重绘|重画)第?\s*(\d+)\s*张/u);
    if (numMatch?.[1]) {
      const idx = Number.parseInt(numMatch[1], 10);
      if (Number.isInteger(idx) && idx >= 1 && idx <= 3) {
        return { type: 'retry_partial_image', imageIndex: idx, retryAllFailed: false };
      }
    }
    if (/^(?:重新配图|补画|全部补画|补画失败图)$/u.test(trimmed)) {
      return { type: 'retry_partial_image', imageIndex: null, retryAllFailed: true };
    }
  }

  if (anchorType === 'chat_failed' && /^(?:重试|重新生成|再试一次)$/u.test(trimmed)) {
    return { type: 'retry_failed_task' };
  }

  if (anchorType === 'chat_result' || anchorType === 'chat_partial') {
    if (/^(?:发原图|发图片|导出原图|原图)$/u.test(trimmed)) {
      return { type: 'send_original_images' };
    }
    if (/^(?:发纯文本|纯文本|复制版|发文字|导出纯文本)$/u.test(trimmed)) {
      return { type: 'send_plain_text' };
    }
    if (/^(?:存一下|入库|存入默认库|保存到知识库)$/u.test(trimmed)) {
      return { type: 'save_to_kb', targetKbName: null, matchedKb: null };
    }
    const saveToMatch = trimmed.match(/^(?:存到|存入|保存到|归入)《?([^\n，。！？,.!?《》]{1,30})》?$/u);
    if (saveToMatch?.[1]) {
      const targetKbName = saveToMatch[1].trim();
      const matchedKb = matchKnowledgeBaseByName(targetKbName, knowledgeBases, 0.8);
      return { type: 'save_to_kb', targetKbName, matchedKb };
    }
  }

  return null;
}

const APPROVAL_ANCHOR_TYPES = new Set<FeishuReplyAnchorType>([
  'approval_pending',
  'approval_executing',
  'approval_executed',
  'approval_rejected',
  'approval_expired',
]);

/** 解析引用审批卡片的文字兜底指令（批准 / 拒绝），用于兼容未启用卡片按钮回调的旧应用 */
export function parseApprovalTextDecision(
  text: string,
  anchorType: FeishuReplyAnchorType
): 'approve' | 'reject' | null {
  if (!APPROVAL_ANCHOR_TYPES.has(anchorType)) {
    return null;
  }
  const normalized = text.trim().replace(/[。.!！?？\s]+$/gu, '');
  if (!normalized) return null;
  if (/^(?:批准|批准执行|确认|确认执行|同意|同意执行|通过|允许|执行)$/u.test(normalized)) {
    return 'approve';
  }
  if (/^(?:拒绝|拒绝执行|取消|取消执行|不同意|不执行|驳回)$/u.test(normalized)) {
    return 'reject';
  }
  return null;
}

const BRIEFING_ANCHOR_TYPES = new Set<FeishuReplyAnchorType>([
  'briefing_delivered',
  'briefing_feedback_done',
]);

/** 解析引用定时简报卡片的文字兜底反馈动作（有帮助 / 噪音 / 暂停订阅） */
export function parseBriefingTextFeedback(
  text: string,
  anchorType: FeishuReplyAnchorType
): ChannelSubscriptionFeedbackAction | null {
  if (!BRIEFING_ANCHOR_TYPES.has(anchorType)) {
    return null;
  }
  const normalized = text.trim().replace(/[。.!！?？\s]+$/gu, '');
  if (!normalized) return null;
  if (/^(?:有帮助|有用|不错|挺好|好|赞|👍)$/u.test(normalized)) {
    return 'helpful';
  }
  if (/^(?:噪音|没用|无用|不需要|打扰|👎)$/u.test(normalized)) {
    return 'noise';
  }
  if (/^(?:暂停订阅|停止订阅|取消订阅|别发了|停发|暂停)$/u.test(normalized)) {
    return 'pause';
  }
  return null;
}

/** 从带 URL 的消息中剥离 URL 后的其余提示语（兼容 HTML 实体版与已截断链接） */
function stripUrlsFromText(text: string, urls: string[]): string {
  let result = text;
  for (const url of urls) {
    result = result.split(url).join(' ');
    const htmlEncoded = url.replace(/&/g, '&amp;');
    if (htmlEncoded !== url) {
      result = result.split(htmlEncoded).join(' ');
    }
  }
  return result.replace(/\s+/g, ' ').trim();
}

/**
 * 飞书入站 Bundle 确定性路由器（R1–R15，PRD-06 §5.1）
 */
export function routeFeishuInboundBundle(input: FeishuRoutingInput): FeishuRouteDecision {
  const knowledgeBases = input.knowledgeBases ?? [];
  const trimmedText = input.combinedText.trim();
  const ownerGuard = checkOwnerOnlyGroupGuard(
    input.chatType,
    input.senderOpenId,
    input.bindingExternalUserId
  );

  // 群聊非绑定者本人直接拦截（R15 作为兜底占位）
  if (!ownerGuard.allowed) {
    return {
      rule: 'R15',
      category: 'chat_natural',
      ownerGuard,
      matchedKb: null,
      alsoIngestInBackground: false,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: input.urls,
    };
  }

  // R14：语音消息友好兜底
  if (input.hasAudio) {
    return {
      rule: 'R14',
      category: 'unsupported_voice',
      ownerGuard,
      matchedKb: null,
      alsoIngestInBackground: false,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: input.urls,
    };
  }

  const kbHint = extractTargetKbHintFromText(trimmedText);
  const matchedKb = kbHint ? matchKnowledgeBaseByName(kbHint, knowledgeBases, 0.8) : null;

  // R11 / R12：引用历史卡片时的确定性快捷指令优先
  if (input.replyToAnchorType) {
    const approvalDecision = parseApprovalTextDecision(trimmedText, input.replyToAnchorType);
    if (approvalDecision) {
      return {
        rule: 'R12',
        category: 'approval_text_decision',
        ownerGuard,
        matchedKb: null,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        approvalDecision,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }

    const correction = parseIngestCorrection(trimmedText, input.replyToAnchorType, knowledgeBases);
    if (correction) {
      return {
        rule: 'R11',
        category: 'correction_ingest',
        ownerGuard,
        matchedKb: correction.type === 'move_kb' ? correction.matchedKb : matchedKb,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        correctionAction: correction,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }

    const resultShortcut = parseChatResultShortcut(trimmedText, input.replyToAnchorType, knowledgeBases);
    if (resultShortcut) {
      return {
        rule: 'R12',
        category: 'shortcut_chat_result',
        ownerGuard,
        matchedKb: resultShortcut.type === 'save_to_kb' ? resultShortcut.matchedKb : null,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        chatResultShortcut: resultShortcut,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }

    const briefingFeedback = parseBriefingTextFeedback(trimmedText, input.replyToAnchorType);
    if (briefingFeedback) {
      return {
        rule: 'R12',
        category: 'briefing_text_feedback',
        ownerGuard,
        matchedKb: null,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        briefingFeedback,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }
  }

  // R13：无媒体纯文本系统速查与自然语言定时简报订阅指令
  if (!input.hasFile && input.imageCount === 0 && !input.hasMergeForward && input.urls.length === 0) {
    const sysShortcut = parseSystemShortcut(trimmedText);
    if (sysShortcut) {
      return {
        rule: 'R13',
        category: 'shortcut_system',
        ownerGuard,
        matchedKb: null,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        systemShortcut: sysShortcut,
        strippedText: trimmedText,
        urls: [],
      };
    }

    if (!input.replyToAnchorType) {
      const subscriptionCommand = parseNaturalSubscriptionCommand(trimmedText);
      if (subscriptionCommand) {
        return {
          rule: 'R13',
          category: 'subscription_command',
          ownerGuard,
          matchedKb: null,
          alsoIngestInBackground: false,
          isInImageTextEditRequest: false,
          subscriptionCommand,
          strippedText: trimmedText,
          urls: [],
        };
      }
    }

    // R10（显式引用「入库失败红卡」补救）：允许任意长度粘贴正文（排除短单行追问与句首对话指令）
    if (
      input.replyToAnchorType === 'ingest_failed' &&
      trimmedText.length > 0 &&
      !hasRescueSlotChatDirective(trimmedText) &&
      !isShortSingleLineQuestion(trimmedText)
    ) {
      const explicitInReply = parseExplicitIngestCommand(trimmedText);
      return {
        rule: 'R10',
        category: 'ingest_rescue_slot',
        ownerGuard,
        matchedKb: null,
        alsoIngestInBackground: true,
        isInImageTextEditRequest: false,
        strippedText: explicitInReply.matched ? explicitInReply.stripped : trimmedText,
        urls: [],
      };
    }
  }

  // R1 / R2：含文件
  if (input.hasFile) {
    if (hasActionIntent(trimmedText) && !isPureIngestOrMetaNote(trimmedText, knowledgeBases)) {
      return {
        rule: 'R2',
        category: 'chat_with_file',
        ownerGuard,
        matchedKb,
        alsoIngestInBackground: true,
        isInImageTextEditRequest: false,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }
    return {
      rule: 'R1',
      category: 'ingest_file',
      ownerGuard,
      matchedKb,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: input.urls,
    };
  }

  // R7 / R8：合并转发
  if (input.hasMergeForward) {
    const explicitSaveWithChat =
      hasExplicitBackgroundIngestCue(trimmedText) ||
      /(?:存到)《?[^\n，。！？,.!?《》]{1,24}》?/u.test(trimmedText);
    if (hasActionIntent(trimmedText) && !isPureIngestOrMetaNote(trimmedText, knowledgeBases)) {
      return {
        rule: 'R8',
        category: 'chat_with_merge_forward',
        ownerGuard,
        matchedKb,
        alsoIngestInBackground: explicitSaveWithChat,
        isInImageTextEditRequest: false,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }
    return {
      rule: 'R7',
      category: 'ingest_merge_forward',
      ownerGuard,
      matchedKb,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: input.urls,
    };
  }

  // R3 / R4：含图片
  if (input.imageCount > 0) {
    const editTextBoundary = hasInImageTextEditRequest(trimmedText);
    const explicitSaveImage =
      hasExplicitBackgroundIngestCue(trimmedText) ||
      /(?:存到)《?[^\n，。！？,.!?《》]{1,24}》?/u.test(trimmedText);
    if (hasActionIntent(trimmedText) && !isPureIngestOrMetaNote(trimmedText, knowledgeBases)) {
      return {
        rule: 'R4',
        category: 'chat_with_image',
        ownerGuard,
        matchedKb,
        alsoIngestInBackground: explicitSaveImage,
        isInImageTextEditRequest: editTextBoundary,
        strippedText: trimmedText,
        urls: input.urls,
      };
    }
    return {
      rule: 'R3',
      category: 'ingest_image',
      ownerGuard,
      matchedKb,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: input.urls,
    };
  }

  // R5 / R6：含网页链接（1~3 条为主）
  if (input.urls.length > 0) {
    const textWithoutUrls = stripUrlsFromText(trimmedText, input.urls);
    const explicitAlsoSave =
      hasExplicitBackgroundIngestCue(textWithoutUrls) ||
      /(?:存到)《?[^\n，。！？,.!?《》]{1,24}》?/u.test(textWithoutUrls);
    const hintAfterUrls = textWithoutUrls ? extractTargetKbHintFromText(textWithoutUrls) : null;
    const kbFromUrlMsg = hintAfterUrls
      ? matchKnowledgeBaseByName(hintAfterUrls, knowledgeBases, 0.8)
      : matchedKb;
    if (
      textWithoutUrls &&
      hasActionIntent(textWithoutUrls) &&
      !isPureIngestOrMetaNote(textWithoutUrls, knowledgeBases)
    ) {
      return {
        rule: 'R6',
        category: 'chat_with_url',
        ownerGuard,
        matchedKb: kbFromUrlMsg,
        alsoIngestInBackground: explicitAlsoSave,
        isInImageTextEditRequest: false,
        strippedText: textWithoutUrls,
        urls: input.urls,
      };
    }
    return {
      rule: 'R5',
      category: 'ingest_url',
      ownerGuard,
      matchedKb: kbFromUrlMsg,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: textWithoutUrls,
      urls: input.urls,
    };
  }

  // R16：私聊纯文本裸指令 → 存最近一条产出（不回复卡片也能存）
  // 必须排在 R9 之前，否则「存 一下」（带空格）会被 R9 当正文入库成一篇垃圾文档
  if (
    input.chatType === 'p2p' &&
    !input.replyToAnchorType &&
    !input.hasFile &&
    input.imageCount === 0 &&
    !input.hasMergeForward &&
    input.urls.length === 0 &&
    !input.hasAudio
  ) {
    const bareSave = parseBareSaveCommand(trimmedText);
    if (bareSave) {
      const matchedKb = bareSave.targetKbName
        ? matchKnowledgeBaseByName(bareSave.targetKbName, knowledgeBases, 0.8)
        : null;
      return {
        rule: 'R16',
        category: 'save_recent_output',
        ownerGuard,
        matchedKb,
        alsoIngestInBackground: false,
        isInImageTextEditRequest: false,
        chatResultShortcut: {
          type: 'save_to_kb',
          targetKbName: bareSave.targetKbName,
          matchedKb,
        },
        strippedText: trimmedText,
        urls: [],
      };
    }
  }

  // R9：纯文本显式入库指令
  const explicitCmd = parseExplicitIngestCommand(trimmedText);
  if (explicitCmd.matched) {
    return {
      rule: 'R9',
      category: 'ingest_text',
      ownerGuard,
      matchedKb,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: explicitCmd.stripped,
      urls: [],
    };
  }

  // R10：5 分钟反爬补救槽（>= 150 字 + 无引用 + 非句首显式对话指令）
  if (
    input.rescueSlotActive &&
    !input.replyToAnchorType &&
    trimmedText.length >= 150 &&
    !hasRescueSlotChatDirective(trimmedText)
  ) {
    return {
      rule: 'R10',
      category: 'ingest_rescue_slot',
      ownerGuard,
      matchedKb: null,
      alsoIngestInBackground: true,
      isInImageTextEditRequest: false,
      strippedText: trimmedText,
      urls: [],
    };
  }

  // R15：自然语言问答 / 图文创作 / 微调指令
  return {
    rule: 'R15',
    category: 'chat_natural',
    ownerGuard,
    matchedKb: null,
    alsoIngestInBackground: false,
    isInImageTextEditRequest: hasInImageTextEditRequest(trimmedText),
    strippedText: trimmedText,
    urls: [],
  };
}
