/**
 * 聊天请求传输契约（评审 C4 / ADR-0050）。
 *
 * 与输出方向的 ChatStreamEvent（chat-stream-contract.ts）对称：输入方向在此定义
 * 窄消息形状（WireMessage）、白名单运行时解析与请求投影，作为前后端共享的唯一事实源。
 *
 * 解析语义（ADR-0050 决策 2/3）：
 * - 白名单静默剥离（strip）：未知字段一律丢弃，不 400 也不透传（兼容旧缓存客户端）；
 * - 布尔门控（agent/thinking）只认严格 true，其余脏值归一化为 false（B-7 计费安全，不 400）；
 * - 已知字段值非法（role/content/附件类型/provider 等）→ 拒绝并带 details 路径；
 * - 历史（非末条）消息附件缺载荷 → 自愈剥离该附件、保留消息；末条消息附件缺载荷 → 拒绝；
 * - 末条消息 content 须「非空 || 有有效附件」。
 */

// ==================== 形状 ====================

/** 线上附件：服务端 adapter 仅消费这三个载荷字段 + 可选文件名 */
export interface WireAttachment {
  type: 'image' | 'file';
  imageUrl?: string;
  fileId?: string;
  /** 可选文件名（服务端截断 255 字符），供模型上下文提示与多模态演进 */
  name?: string;
}

/** 历史来源最小定位信息（仅保留标识与版次，严禁携带引用原文 · ADR-0106） */
export interface HistorySourceLocator {
  knowledgeBaseId?: string;
  documentId?: string;
  documentVersion?: number;
  faqId?: string;
}

/** 历史消息来源凭据模式 */
export const HISTORY_SOURCE_PROOF_MODES = ['no_kb', 'kb_grounded', 'derived'] as const;
export type HistorySourceProofMode = (typeof HISTORY_SOURCE_PROOF_MODES)[number];

/** 服务端签发的可核验历史来源凭据（工单 06 / ADR-0106） */
export interface HistorySourceProof {
  messageId: string;
  mode: HistorySourceProofMode;
  sources: HistorySourceLocator[];
  faqIds?: string[];
  derivedFromMessageIds?: string[];
  /** HMAC-SHA256 签名凭据，绑定用户、会话、消息 ID 与正文哈希 */
  token: string;
}

/** 线上消息：窄化的聊天传输形状，前端快照的流式/UI 字段一律不上线 */
export interface WireMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: WireAttachment[];
  /** 稳定消息 ID，用于与服务端来源凭据及依赖记录核对 */
  messageId?: string;
  /** 服务端签发的最小来源凭据 */
  sourceProof?: HistorySourceProof;
  /** 是否存在查库/引用痕迹（旧归档无有效凭据时用于触发防绕过拦截） */
  hasKnowledgeTrace?: boolean;
}

/** 审批恢复载荷（ADR-0041 / ADR-0092）：形状由契约校验，签名与绑定由服务端验签 */
export interface ApprovalResumePayload {
  token: string;
  callId: string;
  toolName: string;
  params: Record<string, unknown>;
  /** 飞书纯文本审批用户在发前就地编辑后的正文（可选，服务端另行验签原参后安全重装） */
  editedText?: string;
}

export const CHAT_SCENES = ['single', 'compare'] as const;
export type ChatScene = (typeof CHAT_SCENES)[number];

/** 文档级知识目标（指定文档时可绑定原版次） */
export interface KnowledgeDocumentTarget {
  knowledgeBaseId: string;
  documentId: string;
  documentVersion?: number;
  documentName?: string;
}

/** 会话知识范围：auto 自动范围 / explicit 用户主动显式范围（ADR-0105） */
export interface ConversationKnowledgeScope {
  mode: 'auto' | 'explicit';
  knowledgeBaseIds: string[];
  documentTargets?: KnowledgeDocumentTarget[];
}

/** 当轮指定资料目标（仅影响本轮，不写回会话范围） */
export interface TurnKnowledgeTarget {
  knowledgeBaseIds?: string[];
  documentTargets?: KnowledgeDocumentTarget[];
  mentionedNames?: string[];
}

/** 筛选条件来源：界面显式 / 文字显式 / 系统推断 */
export const CONDITION_SOURCES = ['ui_explicit', 'text_explicit', 'system_inferred'] as const;
export type ConditionSource = (typeof CONDITION_SOURCES)[number];

/** 带来源标记的筛选条件项 */
export interface ScopedConditionItem {
  key: string;
  value: string | number | boolean | string[];
  source: ConditionSource;
  label?: string;
}

/** 范围与条件确认类型 */
export const SCOPE_CONFIRMATION_KINDS = [
  'cross_scope_once',
  'replace_invalid_scope',
  'relax_explicit_condition',
  'clarify_ambiguous_name',
  'clarify_ambiguous_condition',
] as const;
export type ScopeConfirmationKind = (typeof SCOPE_CONFIRMATION_KINDS)[number];

/** 确认操作动作 */
export const SCOPE_CONFIRMATION_ACTIONS = ['confirm', 'cancel', 'reselect'] as const;
export type ScopeConfirmationAction = (typeof SCOPE_CONFIRMATION_ACTIONS)[number];

/** 用户对范围或条件确认卡的回传决定 */
export interface ScopeConfirmationDecision {
  confirmationId: string;
  kind: ScopeConfirmationKind;
  action: ScopeConfirmationAction;
  decisionToken: string;
  selectedOptionId?: string;
  selectedKnowledgeBaseIds?: string[];
  clarifiedCondition?: string;
}

/** 聊天请求体（parseChatRequestBody 成功产出的归一化形状） */
export interface ChatRequestBody {
  messages: WireMessage[];
  /** 缺省 'xunfei'（契约内默认值，取代调用方逐处兜底） */
  provider: ChatWireProvider;
  /** 普通聊天或对比模式；旧客户端缺省归为 single */
  chatScene: ChatScene;
  model?: string;
  thinking: boolean;
  agent: boolean;
  capabilityPack?: string;
  disabledToolKeys?: string[];
  /** 用户通过 @ 显式点名的已挂载模型工具名，最多 3 个，仅 agent: true 保留 */
  mentionedToolNames?: string[];
  /** 原始产物上下文载荷，仅 agent 模式保留；长度与标题复核由 resolveArtifactContext 负责（ADR-0037） */
  artifactContext?: unknown;
  /** 增量补查显式标记（ADR-0104）：仅 agent: true 且严格为 true 时保留 */
  researchFollowUp?: boolean;
  approvalResume?: ApprovalResumePayload;
  /** 审批凭证绑定的会话范围（ADR-0041，与 conversationId 分离），默认 '' */
  approvalScope: string;
  conversationId?: string;
  /** 稳定轮次标识：客户端当前轮用户消息的本地 ID，用于记忆输入消息幂等（ADR-0058） */
  turnId?: string;
  requestId?: string;
  reservationId?: string;
  /** 完成后是否显式通知推送至本人飞书私聊（默认关闭，仅用户主动勾选为 true 时触发） */
  notifyFeishuOnComplete?: boolean;
  /** 会话级知识范围（旧客户端缺省视为自动范围） */
  knowledgeScope?: ConversationKnowledgeScope;
  /** 当轮临时知识目标（文字点名等，不写回会话范围） */
  turnKnowledgeTarget?: TurnKnowledgeTarget;
  /** 本轮跳过知识检索（严格 === true 时生效） */
  skipKnowledgeRetrieval?: boolean;
  /** 用户主动请求通用建议模式（严格 === true 时跳过全部私库与 FAQ 检索且不改会话范围） */
  genericAdviceMode?: boolean;
  /** 用户明确指定的筛选条件（界面/自然语言） */
  explicitConditions?: ScopedConditionItem[];
  /** 系统自行推断的筛选条件 */
  inferredConditions?: ScopedConditionItem[];
  /** 用户对范围/条件确认卡片的回传决定 */
  scopeConfirmation?: ScopeConfirmationDecision;
}

/** 解析拒绝时的结构化错误（errorId 由路由层注入请求关联标识） */
export interface ChatRequestParseError {
  /** 用户可读中文文案 */
  message: string;
  /** 机器可读错误码（INVALID_MESSAGES / INVALID_CHAT_REQUEST / INVALID_APPROVAL_RESUME） */
  code: string;
  /** 逐字段路径明细，供前端针对性映射与测试断言 */
  details: Array<{ path: string; message: string }>;
}

export type ChatRequestParseResult =
  | { ok: true; body: ChatRequestBody }
  | { ok: false; error: ChatRequestParseError };

// ==================== 常量 ====================

export const CHAT_WIRE_PROVIDERS = ['xunfei', 'doubao', 'deepseek'] as const;
export type ChatWireProvider = (typeof CHAT_WIRE_PROVIDERS)[number];

const WIRE_ROLES = ['user', 'assistant', 'system'] as const;
type WireRole = (typeof WIRE_ROLES)[number];

/** 单条 content 上限（字符）：防合规检测正则 ReDoS 与超额 token 估算 */
export const WIRE_CONTENT_MAX = 64_000;
/** 单条消息附件数上限 */
export const WIRE_ATTACHMENTS_MAX = 5;
/** imageUrl（base64 Data URL）字符串长度上限，约 10MB 图片 */
export const WIRE_IMAGE_URL_MAX = 15_000_000;
/** 附件文件名截断上限 */
export const WIRE_NAME_MAX = 255;
/** 审批范围与会话标识截断上限 */
export const WIRE_SCOPE_MAX = 200;
export const WIRE_ID_MAX = 128;
/** 批量预留模型数上限（客户端 MAX_COMPARE_MODELS=4 的一倍裕量） */
export const BATCH_MODELS_MAX = 8;
/** 单条消息通过 @ 显式点名的工具数量上限 */
const WIRE_MENTIONED_TOOLS_MAX = 3;
/** 允许的模型工具标识格式（覆盖内置、wh_、mcp__ 等安全字符） */
const WIRE_MENTIONED_TOOL_NAME_RE = /^[a-zA-Z0-9_:-]{1,128}$/;

// ==================== 附件窄化 ====================

/**
 * 把任意附件输入窄化为契约形状；缺载荷（image 无 imageUrl / file 无 fileId）返回 null。
 * 返回 null 的语义分两层：历史轮次由调用方静默剥离，当前发送轮次由调用方硬阻断（不静默吞图）。
 */
export function toWireAttachment(input: unknown): WireAttachment | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const type = raw.type;
  if (type !== 'image' && type !== 'file') return null;
  if (type === 'image') {
    if (typeof raw.imageUrl !== 'string' || !raw.imageUrl) return null;
  } else if (typeof raw.fileId !== 'string' || !raw.fileId) {
    return null;
  }
  const wire: WireAttachment = { type };
  if (type === 'image') wire.imageUrl = raw.imageUrl as string;
  else wire.fileId = raw.fileId as string;
  if (typeof raw.name === 'string' && raw.name) {
    wire.name = raw.name.slice(0, WIRE_NAME_MAX);
  }
  return wire;
}

// ==================== 消息解析 ====================

function fail(
  code: string,
  message: string,
  details: Array<{ path: string; message: string }>
): { ok: false; error: ChatRequestParseError } {
  return { ok: false, error: { code, message, details } };
}

type MessageParseResult = { ok: true; message: WireMessage } | { ok: false; error: ChatRequestParseError };

/** 白名单解析历史来源凭据，剥离未知字段；非法结构返回 null */
export function parseHistorySourceProof(raw: unknown): HistorySourceProof | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const messageId = normalizeId(r.messageId, WIRE_ID_MAX);
  if (!messageId) return null;
  if (!HISTORY_SOURCE_PROOF_MODES.includes(r.mode as HistorySourceProofMode)) return null;
  if (typeof r.token !== 'string' || !r.token.trim()) return null;
  if (!Array.isArray(r.sources)) return null;

  const sources: HistorySourceLocator[] = [];
  for (const item of r.sources) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const s = item as Record<string, unknown>;
    const locator: HistorySourceLocator = {};
    const kbId = normalizeId(s.knowledgeBaseId, WIRE_ID_MAX);
    const docId = normalizeId(s.documentId, WIRE_ID_MAX);
    const faqId = normalizeId(s.faqId, WIRE_ID_MAX);
    if (kbId) locator.knowledgeBaseId = kbId;
    if (docId) locator.documentId = docId;
    if (
      typeof s.documentVersion === 'number' &&
      Number.isInteger(s.documentVersion) &&
      s.documentVersion >= 1
    ) {
      locator.documentVersion = s.documentVersion;
    }
    if (faqId) locator.faqId = faqId;
    if (
      locator.knowledgeBaseId ||
      locator.documentId ||
      locator.faqId
    ) {
      sources.push(locator);
    }
  }

  const normalizeIdList = (input: unknown): string[] | undefined => {
    if (!Array.isArray(input)) return undefined;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of input) {
      const id = normalizeId(item, WIRE_ID_MAX);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out.length > 0 ? out : undefined;
  };

  const faqIds = normalizeIdList(r.faqIds);
  const derivedFromMessageIds = normalizeIdList(r.derivedFromMessageIds);

  const proof: HistorySourceProof = {
    messageId,
    mode: r.mode as HistorySourceProofMode,
    sources,
    token: r.token.trim(),
  };
  if (faqIds) proof.faqIds = faqIds;
  if (derivedFromMessageIds) proof.derivedFromMessageIds = derivedFromMessageIds;
  return proof;
}

/** 识别工具调用或引用字段中是否存在知识库检索痕迹 */
function detectKnowledgeTrace(m: WireHistorySource): boolean {
  if (m.hasKnowledgeTrace === true) return true;
  if (Array.isArray(m.toolCalls)) {
    for (const call of m.toolCalls) {
      if (call && typeof call === 'object') {
        const name = (call as Record<string, unknown>).name;
        if (name === 'knowledge_search') return true;
      }
    }
  }
  if (m.citations && typeof m.citations === 'object' && !Array.isArray(m.citations)) {
    if (Object.keys(m.citations as Record<string, unknown>).length > 0) return true;
  }
  return false;
}

/**
 * 解析单条线上消息。
 * isLast 为 true 时执行严格语义（末条 content 联合校验、附件缺载荷拒绝）；
 * 历史消息则自愈剥离损坏附件，保证会话不因单条历史污损而死锁（ADR-0050 决策 3）。
 */
function parseWireMessage(raw: unknown, index: number, isLast: boolean): MessageParseResult {
  const base = `messages.${index}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('INVALID_CHAT_REQUEST', '消息格式不合法', [
      { path: base, message: '消息必须是对象' },
    ]);
  }
  const m = raw as Record<string, unknown>;

  if (!WIRE_ROLES.includes(m.role as WireRole)) {
    return fail('INVALID_CHAT_REQUEST', '消息格式不合法', [
      { path: `${base}.role`, message: '不支持的消息角色' },
    ]);
  }
  if (typeof m.content !== 'string') {
    return fail('INVALID_CHAT_REQUEST', '消息格式不合法', [
      { path: `${base}.content`, message: '消息内容必须是字符串' },
    ]);
  }
  if (m.content.length > WIRE_CONTENT_MAX) {
    return fail('INVALID_CHAT_REQUEST', '消息内容超出最大长度限制', [
      { path: `${base}.content`, message: `单条消息内容不能超过 ${WIRE_CONTENT_MAX} 字符` },
    ]);
  }

  let attachments: WireAttachment[] | undefined;
  if (m.attachments !== undefined) {
    if (!Array.isArray(m.attachments)) {
      return fail('INVALID_CHAT_REQUEST', '附件列表格式不合法', [
        { path: `${base}.attachments`, message: '附件必须是数组' },
      ]);
    }
    if (m.attachments.length > WIRE_ATTACHMENTS_MAX) {
      return fail('INVALID_CHAT_REQUEST', '附件数量超出上限', [
        { path: `${base}.attachments`, message: `单条消息附件不能超过 ${WIRE_ATTACHMENTS_MAX} 个` },
      ]);
    }
    const wires: WireAttachment[] = [];
    for (let i = 0; i < m.attachments.length; i++) {
      const raw = m.attachments[i];
      const rawType =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>).type
          : undefined;
      // 已知字段值非法（type 不在枚举内）→ 一律 400，不按缺载荷自愈（评审 r1 P-W1）
      if (rawType !== 'image' && rawType !== 'file') {
        return fail('INVALID_CHAT_REQUEST', '附件类型不合法', [
          { path: `${base}.attachments.${i}`, message: "附件 type 必须是 'image' 或 'file'" },
        ]);
      }
      const wire = toWireAttachment(raw);
      if (!wire) {
        if (isLast) {
          return fail('INVALID_CHAT_REQUEST', '附件数据不完整，请重新上传', [
            { path: `${base}.attachments.${i}`, message: '附件缺少有效载荷' },
          ]);
        }
        // 历史自愈：静默剥离损坏附件，保留消息文本
        continue;
      }
      if (wire.imageUrl && wire.imageUrl.length > WIRE_IMAGE_URL_MAX) {
        return fail('INVALID_CHAT_REQUEST', '附件数据超出最大体积', [
          { path: `${base}.attachments.${i}`, message: '图片附件超出体积上限' },
        ]);
      }
      wires.push(wire);
    }
    if (wires.length > 0) attachments = wires;
  }

  if (isLast && !m.content.trim() && (!attachments || attachments.length === 0)) {
    return fail('INVALID_CHAT_REQUEST', '消息内容不能为空', [
      { path: `${base}.content`, message: '末条消息无正文且无有效附件' },
    ]);
  }

  const message: WireMessage = { role: m.role as WireRole, content: m.content };
  if (attachments) message.attachments = attachments;
  const messageId = normalizeId(m.messageId, WIRE_ID_MAX);
  if (messageId) message.messageId = messageId;
  if (m.sourceProof !== undefined) {
    const proof = parseHistorySourceProof(m.sourceProof);
    if (proof) {
      message.sourceProof = proof;
    } else {
      // 传入了非法/损坏的 sourceProof 时强制标记查库痕迹，防止客户端篡改绕过核验
      message.hasKnowledgeTrace = true;
    }
  }
  if (m.hasKnowledgeTrace === true) {
    message.hasKnowledgeTrace = true;
  }
  return { ok: true, message };
}

// ==================== 顶层解析 ====================

function parseOptionalString(
  raw: Record<string, unknown>,
  key: 'model' | 'requestId' | 'reservationId' | 'turnId'
): { ok: true; value?: string } | { ok: false; error: ChatRequestParseError } {
  const value = raw[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    return fail('INVALID_CHAT_REQUEST', '请求参数格式不合法', [
      { path: key, message: '必须是字符串' },
    ]);
  }
  return { ok: true, value };
}

/** 归一化截断类标识字段：非字符串视为缺省（undefined），空串归零 */
function normalizeId(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

/**
 * 解析聊天请求体为 ChatRequestBody（唯一入口，两段式：形状校验 + 不变量归一化）。
 * 布尔门控脏值（agent: 1 等）归一化为 false（B-7，不 400）；
 * 非 agent 模式剥离 capabilityPack / disabledToolKeys / artifactContext / approvalResume。
 */
export function parseChatRequestBody(input: unknown): ChatRequestParseResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return fail('INVALID_MESSAGES', '请求体格式不合法', [
      { path: 'body', message: '请求体必须是 JSON 对象' },
    ]);
  }
  const raw = input as Record<string, unknown>;

  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    return fail('INVALID_MESSAGES', '消息列表不能为空', [
      { path: 'messages', message: '消息列表不能为空' },
    ]);
  }

  const messages: WireMessage[] = [];
  for (let i = 0; i < raw.messages.length; i++) {
    const parsed = parseWireMessage(raw.messages[i], i, i === raw.messages.length - 1);
    if (!parsed.ok) return parsed;
    messages.push(parsed.message);
  }
  if (!messages.some((m) => m.role === 'user')) {
    return fail('INVALID_MESSAGES', '至少需要一条用户消息', [
      { path: 'messages', message: '消息列表中必须至少存在一条用户消息' },
    ]);
  }

  // provider 枚举校验：已知字段值非法 → 拒绝（取代现状「静默落 GenericAdapter」）
  let provider: ChatWireProvider = 'xunfei';
  if (raw.provider !== undefined) {
    if (!CHAT_WIRE_PROVIDERS.includes(raw.provider as ChatWireProvider)) {
      return fail('INVALID_CHAT_REQUEST', '不支持的模型供应方', [
        { path: 'provider', message: `provider 必须是 ${CHAT_WIRE_PROVIDERS.join(' / ')} 之一` },
      ]);
    }
    provider = raw.provider as ChatWireProvider;
  }

  const model = parseOptionalString(raw, 'model');
  if (!model.ok) return model;
  const requestId = parseOptionalString(raw, 'requestId');
  if (!requestId.ok) return requestId;
  const reservationId = parseOptionalString(raw, 'reservationId');
  if (!reservationId.ok) return reservationId;
  const turnId = parseOptionalString(raw, 'turnId');
  if (!turnId.ok) return turnId;

  let chatScene: ChatScene = 'single';
  if (raw.chatScene !== undefined) {
    if (!CHAT_SCENES.includes(raw.chatScene as ChatScene)) {
      return fail('INVALID_CHAT_REQUEST', '聊天场景不合法', [
        { path: 'chatScene', message: `chatScene 必须是 ${CHAT_SCENES.join(' / ')} 之一` },
      ]);
    }
    chatScene = raw.chatScene as ChatScene;
  }

  // 布尔门控：只认严格 true，其余脏值归一化为 false（B-7 计费安全语义）
  const agent = raw.agent === true;
  const thinking = raw.thinking === true;

  // agent 门控字段：非 agent 模式一律剥离；agent 模式按现状语义宽容归一（非法值忽略而非拒绝）
  let capabilityPack: string | undefined;
  let disabledToolKeys: string[] | undefined;
  let mentionedToolNames: string[] | undefined;
  let artifactContext: unknown;
  let approvalResume: ApprovalResumePayload | undefined;
  let researchFollowUp: boolean | undefined;
  if (agent) {
    if (raw.researchFollowUp === true) researchFollowUp = true;
    if (typeof raw.capabilityPack === 'string' && raw.capabilityPack.trim()) {
      capabilityPack = raw.capabilityPack.trim();
    }
    if (Array.isArray(raw.disabledToolKeys)) {
      const keys = raw.disabledToolKeys.filter(
        (k): k is string => typeof k === 'string' && Boolean(k.trim())
      );
      if (keys.length > 0) disabledToolKeys = keys;
    }
    if (Array.isArray(raw.mentionedToolNames)) {
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const item of raw.mentionedToolNames) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!WIRE_MENTIONED_TOOL_NAME_RE.test(trimmed)) continue;
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        deduped.push(trimmed);
        if (deduped.length >= WIRE_MENTIONED_TOOLS_MAX) break;
      }
      if (deduped.length > 0) mentionedToolNames = deduped;
    }
    if (raw.approvalResume !== undefined) {
      const resume = parseApprovalResume(raw.approvalResume);
      if (!resume) {
        return fail('INVALID_APPROVAL_RESUME', '审批恢复请求格式不正确，请重新提出需求', [
          { path: 'approvalResume', message: '审批恢复请求必须包含 token、callId、toolName 与 params' },
        ]);
      }
      approvalResume = resume;
    }
    if (raw.artifactContext !== undefined) artifactContext = raw.artifactContext;
  }

  const body: ChatRequestBody = {
    messages,
    provider,
    chatScene,
    agent,
    thinking,
    approvalScope:
      typeof raw.approvalScope === 'string' ? raw.approvalScope.trim().slice(0, WIRE_SCOPE_MAX) : '',
  };
  // model 归一：trim 且空串归 undefined，避免全空白字符串绕过默认模型回退（评审 r1 S-J1）
  const trimmedModel = model.value?.trim();
  if (trimmedModel) body.model = trimmedModel;
  if (requestId.value) body.requestId = normalizeId(requestId.value, WIRE_ID_MAX);
  if (reservationId.value) body.reservationId = normalizeId(reservationId.value, WIRE_ID_MAX);
  if (turnId.value) {
    const normalizedTurnId = normalizeId(turnId.value, WIRE_ID_MAX);
    if (normalizedTurnId) body.turnId = normalizedTurnId;
  }
  const conversationId = normalizeId(raw.conversationId, WIRE_ID_MAX);
  if (conversationId) body.conversationId = conversationId;
  if (capabilityPack) body.capabilityPack = capabilityPack;
  if (disabledToolKeys) body.disabledToolKeys = disabledToolKeys;
  if (mentionedToolNames) body.mentionedToolNames = mentionedToolNames;
  if (artifactContext !== undefined) body.artifactContext = artifactContext;
  if (approvalResume) body.approvalResume = approvalResume;
  if (researchFollowUp) body.researchFollowUp = true;
  if (raw.notifyFeishuOnComplete === true) body.notifyFeishuOnComplete = true;
  if (raw.skipKnowledgeRetrieval === true) body.skipKnowledgeRetrieval = true;
  if (raw.genericAdviceMode === true) body.genericAdviceMode = true;

  if (raw.knowledgeScope !== undefined) {
    const scope = parseConversationKnowledgeScope(raw.knowledgeScope);
    if (!scope) {
      return fail('INVALID_KNOWLEDGE_SCOPE', '会话知识范围格式不合法', [
        { path: 'knowledgeScope', message: '知识范围必须是合法的 auto 或 explicit 对象' },
      ]);
    }
    body.knowledgeScope = scope;
  }

  if (raw.turnKnowledgeTarget !== undefined) {
    const target = parseTurnKnowledgeTarget(raw.turnKnowledgeTarget);
    if (!target) {
      return fail('INVALID_KNOWLEDGE_SCOPE', '当轮指定资料格式不合法', [
        { path: 'turnKnowledgeTarget', message: '当轮目标字段格式不正确' },
      ]);
    }
    body.turnKnowledgeTarget = target;
  }

  if (raw.explicitConditions !== undefined) {
    const conds = parseScopedConditions(raw.explicitConditions, 'explicit');
    if (!conds) {
      return fail('INVALID_KNOWLEDGE_SCOPE', '明确筛选条件格式不合法', [
        { path: 'explicitConditions', message: '明确条件必须是来源为 ui_explicit 或 text_explicit 的数组' },
      ]);
    }
    body.explicitConditions = conds;
  }

  if (raw.inferredConditions !== undefined) {
    const conds = parseScopedConditions(raw.inferredConditions, 'inferred');
    if (!conds) {
      return fail('INVALID_KNOWLEDGE_SCOPE', '推断筛选条件格式不合法', [
        { path: 'inferredConditions', message: '推断条件必须是来源为 system_inferred 的数组' },
      ]);
    }
    body.inferredConditions = conds;
  }

  if (raw.scopeConfirmation !== undefined) {
    const confirmation = parseScopeConfirmationDecision(raw.scopeConfirmation);
    if (!confirmation) {
      return fail('INVALID_KNOWLEDGE_SCOPE', '范围确认决定格式不合法', [
        { path: 'scopeConfirmation', message: '确认对象必须包含合法的 confirmationId、kind、action 与 decisionToken' },
      ]);
    }
    body.scopeConfirmation = confirmation;
  }

  return { ok: true, body };
}

/** 解析非空 ID 数组并去重；非法项返回 null（拒绝而非静默丢弃限制） */
function parseStrictIdArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!trimmed) return null;
    const id = trimmed.slice(0, WIRE_ID_MAX);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 解析文档目标列表；任一项非法返回 null */
function parseDocumentTargets(raw: unknown): KnowledgeDocumentTarget[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: KnowledgeDocumentTarget[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    if (typeof obj.knowledgeBaseId !== 'string' || !obj.knowledgeBaseId.trim()) return null;
    if (typeof obj.documentId !== 'string' || !obj.documentId.trim()) return null;
    const knowledgeBaseId = obj.knowledgeBaseId.trim().slice(0, WIRE_ID_MAX);
    const documentId = obj.documentId.trim().slice(0, WIRE_ID_MAX);
    let documentVersion: number | undefined;
    if (obj.documentVersion !== undefined) {
      if (
        typeof obj.documentVersion !== 'number' ||
        !Number.isInteger(obj.documentVersion) ||
        obj.documentVersion < 1
      ) {
        return null;
      }
      documentVersion = obj.documentVersion;
    }
    let documentName: string | undefined;
    if (obj.documentName !== undefined) {
      if (typeof obj.documentName !== 'string') return null;
      const trimmed = obj.documentName.trim();
      if (trimmed) documentName = trimmed.slice(0, WIRE_NAME_MAX);
    }
    const key = `${knowledgeBaseId}|${documentId}|${documentVersion ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      knowledgeBaseId,
      documentId,
      ...(documentVersion !== undefined ? { documentVersion } : {}),
      ...(documentName !== undefined ? { documentName } : {}),
    });
  }
  return out;
}

/** 白名单解析会话知识范围（供请求解析与流事件解析共用） */
export function parseConversationKnowledgeScope(raw: unknown): ConversationKnowledgeScope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.mode !== 'auto' && obj.mode !== 'explicit') return null;
  const knowledgeBaseIds = parseStrictIdArray(obj.knowledgeBaseIds);
  if (!knowledgeBaseIds) return null;
  let documentTargets: KnowledgeDocumentTarget[] | undefined;
  if (obj.documentTargets !== undefined) {
    const parsedTargets = parseDocumentTargets(obj.documentTargets);
    if (!parsedTargets) return null;
    if (parsedTargets.length > 0) documentTargets = parsedTargets;
  }
  return {
    mode: obj.mode,
    knowledgeBaseIds,
    ...(documentTargets ? { documentTargets } : {}),
  };
}

function parseTurnKnowledgeTarget(raw: unknown): TurnKnowledgeTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: TurnKnowledgeTarget = {};
  if (obj.knowledgeBaseIds !== undefined) {
    const ids = parseStrictIdArray(obj.knowledgeBaseIds);
    if (!ids) return null;
    if (ids.length > 0) out.knowledgeBaseIds = ids;
  }
  if (obj.documentTargets !== undefined) {
    const targets = parseDocumentTargets(obj.documentTargets);
    if (!targets) return null;
    if (targets.length > 0) out.documentTargets = targets;
  }
  if (obj.mentionedNames !== undefined) {
    const names = parseStrictIdArray(obj.mentionedNames);
    if (!names) return null;
    if (names.length > 0) out.mentionedNames = names;
  }
  return out;
}

function parseScopedConditions(
  raw: unknown,
  expectedGroup: 'explicit' | 'inferred'
): ScopedConditionItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ScopedConditionItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    if (typeof obj.key !== 'string' || !obj.key.trim()) return null;
    if (!CONDITION_SOURCES.includes(obj.source as ConditionSource)) return null;
    const source = obj.source as ConditionSource;
    if (expectedGroup === 'explicit' && source === 'system_inferred') return null;
    if (expectedGroup === 'inferred' && source !== 'system_inferred') return null;

    let value: ScopedConditionItem['value'];
    if (
      typeof obj.value === 'string' ||
      (typeof obj.value === 'number' && Number.isFinite(obj.value)) ||
      typeof obj.value === 'boolean'
    ) {
      value = obj.value;
    } else if (Array.isArray(obj.value) && obj.value.every((v) => typeof v === 'string')) {
      value = obj.value.map((v) => v.trim()).filter(Boolean);
    } else {
      return null;
    }

    let label: string | undefined;
    if (obj.label !== undefined) {
      if (typeof obj.label !== 'string') return null;
      const trimmed = obj.label.trim();
      if (trimmed) label = trimmed.slice(0, WIRE_NAME_MAX);
    }

    out.push({
      key: obj.key.trim().slice(0, WIRE_ID_MAX),
      value,
      source,
      ...(label !== undefined ? { label } : {}),
    });
  }
  return out;
}

function parseScopeConfirmationDecision(raw: unknown): ScopeConfirmationDecision | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.confirmationId !== 'string' || !obj.confirmationId.trim()) return null;
  if (!SCOPE_CONFIRMATION_KINDS.includes(obj.kind as ScopeConfirmationKind)) return null;
  if (!SCOPE_CONFIRMATION_ACTIONS.includes(obj.action as ScopeConfirmationAction)) return null;
  if (typeof obj.decisionToken !== 'string' || !obj.decisionToken.trim()) return null;

  const out: ScopeConfirmationDecision = {
    confirmationId: obj.confirmationId.trim().slice(0, WIRE_ID_MAX),
    kind: obj.kind as ScopeConfirmationKind,
    action: obj.action as ScopeConfirmationAction,
    decisionToken: obj.decisionToken.trim(),
  };

  if (obj.selectedOptionId !== undefined) {
    if (typeof obj.selectedOptionId !== 'string' || !obj.selectedOptionId.trim()) return null;
    out.selectedOptionId = obj.selectedOptionId.trim().slice(0, WIRE_ID_MAX);
  }
  if (obj.selectedKnowledgeBaseIds !== undefined) {
    const ids = parseStrictIdArray(obj.selectedKnowledgeBaseIds);
    if (!ids) return null;
    if (ids.length > 0) out.selectedKnowledgeBaseIds = ids;
  }
  if (obj.clarifiedCondition !== undefined) {
    if (typeof obj.clarifiedCondition !== 'string') return null;
    const trimmed = obj.clarifiedCondition.trim();
    if (trimmed) out.clarifiedCondition = trimmed.slice(0, WIRE_NAME_MAX);
  }
  return out;
}

function parseApprovalResume(raw: unknown): ApprovalResumePayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { token, callId, toolName, params, editedText } = raw as Record<string, unknown>;
  if (typeof token !== 'string' || !token) return null;
  if (typeof callId !== 'string' || !callId) return null;
  if (typeof toolName !== 'string' || !toolName) return null;
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  if (editedText !== undefined) {
    if (typeof editedText !== 'string' || !editedText.trim()) return null;
  }
  return {
    token,
    callId,
    toolName,
    params: params as Record<string, unknown>,
    ...(typeof editedText === 'string' ? { editedText } : {}),
  };
}

// ==================== 请求投影 ====================

/** projectWireHistory 的窄鸭子类型入参：不依赖前端 Store 的完整 Message 类型（Q1 红线） */
export interface WireHistorySource {
  role: string;
  content: string;
  attachments?: unknown;
  /** 审批卡片展示态（只读 status/toolName；凭证等其余字段一律不进入投影输出） */
  approval?: unknown;
  /** 可选稳定消息 ID */
  messageId?: unknown;
  /** 可选服务端来源凭据 */
  sourceProof?: unknown;
  /** 是否存在查库/引用痕迹 */
  hasKnowledgeTrace?: unknown;
  /** 仅用于本地检测 knowledge_search 痕迹，绝不透传至输出 */
  toolCalls?: unknown;
  /** 仅用于本地检测引用痕迹，绝不透传至输出 */
  citations?: unknown;
}

interface NormalizedApproval {
  status: string;
  toolName: string;
}

function normalizeApproval(raw: unknown): NormalizedApproval | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  if (typeof a.status !== 'string' || typeof a.toolName !== 'string') return null;
  return { status: a.status, toolName: a.toolName };
}

function narrowAttachments(raw: unknown): { attachments?: WireAttachment[] } {
  if (!Array.isArray(raw)) return {};
  const wires = raw
    .map((item) => toWireAttachment(item))
    .filter((w): w is WireAttachment => w !== null);
  return wires.length > 0 ? { attachments: wires } : {};
}

function buildProvenanceFields(m: WireHistorySource): Pick<
  WireMessage,
  'messageId' | 'sourceProof' | 'hasKnowledgeTrace'
> {
  const out: Pick<WireMessage, 'messageId' | 'sourceProof' | 'hasKnowledgeTrace'> = {};
  const proof = m.sourceProof !== undefined ? parseHistorySourceProof(m.sourceProof) : null;
  const messageId = normalizeId(m.messageId, WIRE_ID_MAX) ?? proof?.messageId;
  if (messageId) out.messageId = messageId;
  if (proof) {
    out.sourceProof = proof;
  } else if (m.sourceProof !== undefined) {
    // 非法 sourceProof 标记查库痕迹，交服务端拦截核验
    out.hasKnowledgeTrace = true;
  }
  if (detectKnowledgeTrace(m)) {
    out.hasKnowledgeTrace = true;
  }
  return out;
}

/**
 * 把会话快照消息投影为线上消息历史（ADR-0041 审批剥离规则与 ADR-0106 来源凭据投影的跨端唯一事实源）：
 * - 审批卡片与其凭证绝不进历史；content 为空的审批消息整跳（不发送）；
 * - 已拒绝的卡片追加一句系统提示，让模型下一轮可见；
 * - 历史残缺附件经 toWireAttachment 自愈剥离；
 * - 仅投影最小来源凭据与查库痕迹标记，绝不透传工具详情或引用原文。
 */
export function projectWireHistory(messages: WireHistorySource[]): WireMessage[] {
  const history: WireMessage[] = [];
  for (const m of messages) {
    const approval = normalizeApproval(m.approval);
    if (approval) {
      if (typeof m.content === 'string' && m.content) {
        history.push({
          role: m.role as WireRole,
          content: m.content,
          ...narrowAttachments(m.attachments),
          ...buildProvenanceFields(m),
        });
      }
      if (approval.status === 'rejected') {
        history.push({ role: 'system', content: `用户拒绝了执行 ${approval.toolName}` });
      }
      continue;
    }
    if (typeof m.content !== 'string') continue;
    history.push({
      role: m.role as WireRole,
      content: m.content,
      ...narrowAttachments(m.attachments),
      ...buildProvenanceFields(m),
    });
  }
  return history;
}

// ==================== 批量预留 ====================

/** 批量预留单个模型输入 */
export interface BatchModelInput {
  provider: ChatWireProvider;
  model: string;
}

export interface BatchReserveRequestBody {
  messages: WireMessage[];
  models: BatchModelInput[];
}

export type BatchReserveParseResult =
  | { ok: true; body: BatchReserveRequestBody }
  | { ok: false; error: ChatRequestParseError };

/**
 * 解析批量预留请求体：复用 WireMessage 校验与 provider 枚举，保留独立批量语义
 * （独立形状、服务端生成 requestId、不合并进 parseChatRequestBody）。
 */
export function parseBatchReserveBody(input: unknown): BatchReserveParseResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return fail('INVALID_MESSAGES', '请求体格式不合法', [
      { path: 'body', message: '请求体必须是 JSON 对象' },
    ]);
  }
  const raw = input as Record<string, unknown>;

  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    return fail('INVALID_MESSAGES', '消息列表不能为空', [
      { path: 'messages', message: '消息列表不能为空' },
    ]);
  }
  const messages: WireMessage[] = [];
  for (let i = 0; i < raw.messages.length; i++) {
    const parsed = parseWireMessage(raw.messages[i], i, i === raw.messages.length - 1);
    if (!parsed.ok) return parsed;
    messages.push(parsed.message);
  }
  // 与单聊解析器同一安全门控：messages 至少含一条 user 消息（评审 r1 P-M2）
  if (!messages.some((m) => m.role === 'user')) {
    return fail('INVALID_MESSAGES', '至少需要一条用户消息', [
      { path: 'messages', message: '消息列表中必须至少存在一条用户消息' },
    ]);
  }

  if (!Array.isArray(raw.models)) {
    return fail('INVALID_CHAT_REQUEST', '模型列表不能为空', [
      { path: 'models', message: '模型列表必须是数组' },
    ]);
  }
  if (raw.models.length === 0) {
    return fail('INVALID_CHAT_REQUEST', '模型列表不能为空', [
      { path: 'models', message: '模型列表不能为空' },
    ]);
  }
  if (raw.models.length > BATCH_MODELS_MAX) {
    return fail('INVALID_CHAT_REQUEST', '模型列表超出上限', [
      { path: 'models', message: `单次批量预留模型数不能超过 ${BATCH_MODELS_MAX} 个` },
    ]);
  }
  const models: BatchModelInput[] = [];
  for (let i = 0; i < raw.models.length; i++) {
    const base = `models.${i}`;
    const item = raw.models[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return fail('INVALID_CHAT_REQUEST', '模型列表格式不合法', [
        { path: base, message: '模型输入必须是对象' },
      ]);
    }
    const m = item as Record<string, unknown>;
    if (!CHAT_WIRE_PROVIDERS.includes(m.provider as ChatWireProvider)) {
      return fail('INVALID_CHAT_REQUEST', '不支持的模型供应方', [
        { path: `${base}.provider`, message: `provider 必须是 ${CHAT_WIRE_PROVIDERS.join(' / ')} 之一` },
      ]);
    }
    if (typeof m.model !== 'string' || !m.model.trim()) {
      return fail('INVALID_CHAT_REQUEST', '模型名称不能为空', [
        { path: `${base}.model`, message: '模型名称必须是非空字符串' },
      ]);
    }
    models.push({ provider: m.provider as ChatWireProvider, model: m.model.trim().slice(0, 100) });
  }

  return { ok: true, body: { messages, models } };
}

/** 批量预留响应体（双向契约：客户端断言以其为准） */
export interface BatchReservationItem {
  provider: ChatWireProvider;
  model: string;
  requestId: string;
  reservationId: string;
}

export interface BatchReserveResponseBody {
  reservations: BatchReservationItem[];
}
