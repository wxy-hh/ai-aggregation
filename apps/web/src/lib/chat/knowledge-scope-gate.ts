/**
 * 会话知识范围前置核验与零浪费额度确认门控（工单 15 / ADR-0105）
 *
 * 设计约束：
 * 1. 所有可在请求开始前识别的范围确认（跨范围单次授权、部分/全部失效替换、
 *    同名歧义澄清、含糊条件澄清、放宽明确条件）必须在 QuotaSession.reserve 之前完成，
 *    避免提前占用生成额度或发起待授权外部检索；
 * 2. decisionToken 使用 HMAC-SHA256 绑定 { userId, conversationId, questionHash,
 *    originalScopeHash, kind, targetHash }，杜绝跨用户/跨会话/改问重放；
 * 3. 确认决定幂等缓存：重复点击同一 confirmationId + decisionToken 复用决定；
 *    条件、范围或权限变化后拒绝复用并重新判断；
 * 4. 校验超时或瞬态异常绝不认定资料失效或改写会话范围；
 * 5. 跨用户失权或不存在时仅提示失效数量，绝不披露无权资料的名称或详情。
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '@repo/db';
import {
  encodeChatStreamEvent,
  matchKnowledgeBaseByName,
  type ChatScene,
  type ChatStreamScopeConfirmationRequiredEvent,
  type ChatStreamScopeStatusEvent,
  type ChatStreamTerminalEvent,
  type ConversationKnowledgeScope,
  type KnowledgeDocumentTarget,
  type ScopeConfirmationAction,
  type ScopeConfirmationDecision,
  type ScopeConfirmationKind,
  type ScopedConditionItem,
  type TurnKnowledgeTarget,
} from '@repo/shared';

/** 开发与测试环境兜底签名密钥（生产环境优先读环境变量） */
const DEV_FALLBACK_SECRET = 'ai-agg-dev-scope-confirmation-secret-v1';

/** 确认幂等记录缓存上限与有效期（30 分钟） */
const CONFIRMATION_CACHE_MAX = 2000;
const CONFIRMATION_CACHE_TTL_MS = 30 * 60 * 1000;

/** 含糊时间/条件表达模式（无法可靠解析时先澄清，绝不降为系统推断） */
const AMBIGUOUS_CONDITION_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /去年下半年/, label: '去年下半年' },
  { re: /去年上半年/, label: '去年上半年' },
  { re: /前年下半年/, label: '前年下半年' },
  { re: /前年上半年/, label: '前年上半年' },
  { re: /大概前几年|前几年|前些年/, label: '前几年' },
  { re: /最近一段时间|前一阵|前阵子|近期大概/, label: '最近一段时间' },
];

/** 知识库摘要记录 */
export interface ScopeKnowledgeBaseSummary {
  id: string;
  name: string;
  status: string;
}

/** 知识库完整核验记录 */
export interface ScopeKnowledgeBaseRecord extends ScopeKnowledgeBaseSummary {
  userId: string;
}

/** 文档核验记录 */
export interface ScopeDocumentRecord {
  id: string;
  userId: string;
  knowledgeBaseId: string;
  name: string;
  deletedAt: Date | null;
  servingVersion: number | null;
  latestVersion: number;
}

/** 可注入的数据库依赖（测试隔离真实 PostgreSQL） */
export interface KnowledgeScopeGateDeps {
  listUserKnowledgeBases?: (userId: string) => Promise<ScopeKnowledgeBaseSummary[]>;
  findKnowledgeBaseById?: (id: string) => Promise<ScopeKnowledgeBaseRecord | null>;
  findDocumentById?: (id: string) => Promise<ScopeDocumentRecord | null>;
}

/** 范围预检输入 */
export interface EvaluateKnowledgeScopeInput {
  userId: string;
  conversationId?: string;
  chatScene: ChatScene;
  query: string;
  knowledgeScope?: ConversationKnowledgeScope;
  turnKnowledgeTarget?: TurnKnowledgeTarget;
  skipKnowledgeRetrieval?: boolean;
  explicitConditions?: ScopedConditionItem[];
  inferredConditions?: ScopedConditionItem[];
  scopeConfirmation?: ScopeConfirmationDecision;
}

/** 范围预检结果判别联合 */
export type KnowledgeScopePreFlightResult =
  | {
      status: 'skip_retrieval';
      statusEvent: ChatStreamScopeStatusEvent;
    }
  | {
      status: 'cancelled';
      message: string;
      statusEvent: ChatStreamScopeStatusEvent;
    }
  | {
      status: 'reselect_required';
      message: string;
      statusEvent: ChatStreamScopeStatusEvent;
    }
  | {
      status: 'confirm_required';
      event: ChatStreamScopeConfirmationRequiredEvent;
    }
  | {
      status: 'proceed';
      skipPrivateKnowledge: boolean;
      effectiveScope?: ConversationKnowledgeScope;
      turnTarget?: TurnKnowledgeTarget;
      statusEvent?: ChatStreamScopeStatusEvent;
      /** 是否已由用户单独确认放宽明确筛选条件（仅放宽明确条件，绝不扩大库/文档边界） */
      relaxedExplicitConditions?: boolean;
      /** 无法被底层检索引擎遵守的明确条件提示（存在时禁止静默丢弃或扩大范围） */
      cannotComplyNotice?: string;
      transientErrors: string[];
    };

/** 绑定签名字段 */
interface TokenBinding {
  userId: string;
  conversationId: string;
  questionHash: string;
  originalScopeHash: string;
  kind: ScopeConfirmationKind;
  targetHash: string;
}

/** 幂等决定记录 */
interface CachedConfirmationRecord {
  bindingDigest: string;
  action: ScopeConfirmationAction;
  selectedOptionId?: string;
  selectedKnowledgeBaseIds?: string[];
  clarifiedCondition?: string;
  createdAt: number;
}

/** 进程内确认幂等表（键为 confirmationId） */
const confirmationStore = new Map<string, CachedConfirmationRecord>();

/** 测试隔离：清空进程内确认幂等表 */
export function resetScopeConfirmationStore(): void {
  confirmationStore.clear();
}

function getScopeTokenSecret(): string | null {
  const configured =
    process.env.SCOPE_CONFIRMATION_SECRET ||
    process.env.APPROVAL_TOKEN_SECRET ||
    process.env.HISTORY_PROOF_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    process.env.AUTH_SECRET;
  if (configured && configured.trim().length > 0) { // qa-mutate-ignore: 下游 if (!secret) 将空串与 null 同等视为失败关闭
    return configured.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return DEV_FALLBACK_SECRET;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalizeScope(scope?: ConversationKnowledgeScope): string {
  if (!scope) return JSON.stringify({ mode: 'auto', knowledgeBaseIds: [], documentTargets: [] });
  const kbIds = [...new Set(scope.knowledgeBaseIds)].sort((a, b) => a.localeCompare(b));
  const docs = (scope.documentTargets ?? []) // qa-mutate-ignore: documentTargets 为数组或 undefined，?? 与 || 语义等价
    .map((d) => ({
      knowledgeBaseId: d.knowledgeBaseId,
      documentId: d.documentId,
      documentVersion: d.documentVersion ?? null, // qa-mutate-ignore: 正整数或 undefined，?? 与 || 等价
    }))
    .sort((a, b) => {
      const sa = `${a.knowledgeBaseId}|${a.documentId}|${a.documentVersion ?? ''}`; // qa-mutate-ignore: 正整数或 null，?? 与 || 等价
      const sb = `${b.knowledgeBaseId}|${b.documentId}|${b.documentVersion ?? ''}`;
      return sa.localeCompare(sb);
    });
  return JSON.stringify({ mode: scope.mode, knowledgeBaseIds: kbIds, documentTargets: docs });
}

function canonicalizeConditions(conditions?: ScopedConditionItem[]): string {
  if (!conditions || conditions.length === 0) return '[]';
  const normalized = conditions
    .map((c) => ({
      key: c.key,
      value: Array.isArray(c.value) ? [...c.value].sort() : c.value,
      source: c.source,
    }))
    .sort((a, b) => `${a.key}|${a.source}`.localeCompare(`${b.key}|${b.source}`));
  return JSON.stringify(normalized);
}

function computeBindingDigest(binding: TokenBinding): string {
  return sha256Hex(JSON.stringify(binding));
}

/** 签发绑定上下文的 HMAC-SHA256 decisionToken */
function signScopeDecisionToken(binding: TokenBinding): string {
  const secret = getScopeTokenSecret();
  if (!secret) {
    throw new Error('范围确认令牌签名密钥未配置，无法签发确认凭证');
  }
  const payload = JSON.stringify({
    v: 1,
    userId: binding.userId,
    conversationId: binding.conversationId,
    questionHash: binding.questionHash,
    originalScopeHash: binding.originalScopeHash,
    kind: binding.kind,
    targetHash: binding.targetHash,
  });
  return createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
}

/** 恒定时间校验 decisionToken */
function verifyScopeDecisionToken(token: string, binding: TokenBinding): boolean {
  const secret = getScopeTokenSecret();
  if (!secret || !token.trim()) return false; // qa-mutate-ignore: secret 缺失时下游 signScopeDecisionToken 同样失败关闭，双保险
  const expected = signScopeDecisionToken(binding);
  const actualBuf = Buffer.from(token.trim(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

function buildConfirmationId(binding: TokenBinding): string {
  return `scope-${sha256Hex(JSON.stringify(binding)).slice(0, 16)}`;
}

function pruneConfirmationStore(now: number): void {
  for (const [id, record] of confirmationStore.entries()) {
    if (now - record.createdAt > CONFIRMATION_CACHE_TTL_MS) {
      confirmationStore.delete(id);
    }
  }
  if (confirmationStore.size <= CONFIRMATION_CACHE_MAX) return;
  const sorted = [...confirmationStore.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
  const overflow = sorted.length - CONFIRMATION_CACHE_MAX;
  for (let i = 0; i < overflow; i++) {
    confirmationStore.delete(sorted[i]![0]);
  }
}

function readOrRecordDecision(
  decision: ScopeConfirmationDecision,
  binding: TokenBinding
): CachedConfirmationRecord | null {
  if (!verifyScopeDecisionToken(decision.decisionToken, binding)) {
    return null;
  }
  const expectedConfirmationId = buildConfirmationId(binding);
  if (decision.confirmationId !== expectedConfirmationId) {
    return null;
  }
  const now = Date.now();
  pruneConfirmationStore(now);
  const bindingDigest = computeBindingDigest(binding);
  const existing = confirmationStore.get(decision.confirmationId);
  if (existing) {
    // 绑定上下文发生变化则拒绝复用旧决定，强制重新判断
    if (existing.bindingDigest !== bindingDigest) {
      return null;
    }
    return existing;
  }
  const created: CachedConfirmationRecord = {
    bindingDigest,
    action: decision.action,
    selectedOptionId: decision.selectedOptionId,
    selectedKnowledgeBaseIds: decision.selectedKnowledgeBaseIds,
    clarifiedCondition: decision.clarifiedCondition,
    createdAt: now,
  };
  confirmationStore.set(decision.confirmationId, created);
  return created;
}

/** 归一化名称用于同名检测（去空白与书名号等标点） */
function normalizeKbName(name: string): string {
  return name.trim().replace(/[\s《》「」"'`·\-_]/g, '').toLowerCase();
}

/** 从提问文本中抽取书名号或常见点名片段（用于库名歧义与越界识别） */
function extractMentionedHints(query: string, explicitNames?: string[]): string[] {
  const hints: string[] = [];
  if (explicitNames && explicitNames.length > 0) {
    for (const name of explicitNames) {
      const trimmed = name.trim();
      if (trimmed) hints.push(trimmed);
    }
  }
  const bookTitleRegex = /《([^《》\n]{1,40})》/g;
  let match: RegExpExecArray | null;
  while ((match = bookTitleRegex.exec(query)) !== null) {
    const inner = match[1]?.trim();
    if (inner) hints.push(inner);
  }
  // 无显式书名号时也用整句交给 matchKnowledgeBaseByName 探测
  if (hints.length === 0 && query.trim()) {
    hints.push(query.trim());
  }
  return [...new Set(hints)];
}

/** 不被底层检索引擎支持的明确条件运算符（命中时拒绝静默丢弃或降级） */
const UNSUPPORTED_EXPLICIT_OPERATORS = new Set(['$regex', '$ne', '$not', '$exists', '$nin']);

/** 校验明确条件列表是否含不可执行或含糊值 */
function detectInvalidExplicitCondition(conditions?: ScopedConditionItem[]): {
  kind: 'ambiguous' | 'unsupported';
  label: string;
} | null {
  if (!conditions || conditions.length === 0) return null;
  for (const item of conditions) {
    if (!item.key || !item.key.trim()) {
      return { kind: 'unsupported', label: '空筛选键名' };
    }
    const val = item.value;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) {
        return { kind: 'unsupported', label: `「${item.key}」的空值` };
      }
      const ambiguous = detectAmbiguousCondition(trimmed);
      if (ambiguous) {
        return { kind: 'ambiguous', label: ambiguous };
      }
    } else if (Array.isArray(val)) {
      if (val.length === 0) {
        return { kind: 'unsupported', label: `「${item.key}」的空列表` };
      }
      for (const elem of val) {
        if (typeof elem === 'string') {
          if (!elem.trim()) {
            return { kind: 'unsupported', label: `「${item.key}」含空字符串值` };
          }
          const ambiguous = detectAmbiguousCondition(elem);
          if (ambiguous) {
            return { kind: 'ambiguous', label: ambiguous };
          }
        }
      }
    } else if (val && typeof val === 'object') {
      for (const op of Object.keys(val as Record<string, unknown>)) {
        if (UNSUPPORTED_EXPLICIT_OPERATORS.has(op)) {
          return { kind: 'unsupported', label: `不支持的运算符 ${op}` };
        }
      }
    }
  }
  return null;
}

/** 识别含糊时间/条件表达 */
function detectAmbiguousCondition(query: string): string | null {
  for (const item of AMBIGUOUS_CONDITION_PATTERNS) {
    if (item.re.test(query)) return item.label;
  }
  return null;
}

/** 判断两个库集合是否存在超出基线的库 ID */
function getOutOfScopeKbIds(targetIds: string[], baseIds: string[]): string[] {
  const baseSet = new Set(baseIds);
  return targetIds.filter((id) => !baseSet.has(id));
}

function defaultListUserKnowledgeBases(userId: string): Promise<ScopeKnowledgeBaseSummary[]> {
  return prisma.knowledgeBase.findMany({
    where: { userId },
    select: { id: true, name: true, status: true },
  });
}

function defaultFindKnowledgeBaseById(id: string): Promise<ScopeKnowledgeBaseRecord | null> {
  return prisma.knowledgeBase.findUnique({
    where: { id },
    select: { id: true, userId: true, name: true, status: true },
  });
}

async function defaultFindDocumentById(id: string): Promise<ScopeDocumentRecord | null> {
  const doc = await prisma.document.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      knowledgeBaseId: true,
      name: true,
      deletedAt: true,
      servingVersion: true,
      version: true,
    },
  });
  if (!doc) return null;
  return {
    id: doc.id,
    userId: doc.userId,
    knowledgeBaseId: doc.knowledgeBaseId,
    name: doc.name,
    deletedAt: doc.deletedAt,
    servingVersion: doc.servingVersion,
    latestVersion: doc.version,
  };
}

/** 识别是否为可重试的超时/瞬态异常（绝不把超时误判为资料失效） */
function isTransientError(error: unknown): boolean {
  if (!error) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return /timeout|timed?\s*out|超时|econnreset|econnrefused|etimedout|503|network/i.test(msg);
}

/** 构建单个确认事件及签发凭证 */
function buildConfirmationEvent(params: {
  binding: TokenBinding;
  title: string;
  message: string;
  invalidCount?: number;
  remainingScope?: ConversationKnowledgeScope;
  options: ChatStreamScopeConfirmationRequiredEvent['options'];
}): ChatStreamScopeConfirmationRequiredEvent {
  return {
    type: 'scope_confirmation_required',
    confirmationId: buildConfirmationId(params.binding),
    kind: params.binding.kind,
    title: params.title,
    message: params.message,
    decisionToken: signScopeDecisionToken(params.binding),
    ...(params.invalidCount !== undefined ? { invalidCount: params.invalidCount } : {}),
    ...(params.remainingScope ? { remainingScope: params.remainingScope } : {}),
    options: params.options,
  };
}

/**
 * 核验单个显式知识库与文档列表的有效性。
 * - 超时或瞬态异常写入 transientErrors，绝不计入 invalidCount；
 * - 跨用户失权/已删除/归档/版本失效均计入 invalidCount，绝不泄露无权资料名称或详情。
 */
async function verifyExplicitScope(params: {
  userId: string;
  scope: ConversationKnowledgeScope;
  findKb: (id: string) => Promise<ScopeKnowledgeBaseRecord | null>;
  findDoc: (id: string) => Promise<ScopeDocumentRecord | null>;
}): Promise<{
  validKbIds: string[];
  validDocs: KnowledgeDocumentTarget[];
  invalidCount: number;
  transientErrors: string[];
  archivedCount: number;
}> {
  const validKbIds: string[] = [];
  const validDocs: KnowledgeDocumentTarget[] = [];
  const transientErrors: string[] = [];
  let invalidCount = 0;
  let archivedCount = 0;

  for (const kbId of params.scope.knowledgeBaseIds) {
    try {
      const kb = await params.findKb(kbId);
      if (!kb || kb.userId !== params.userId) {
        invalidCount += 1;
        continue;
      }
      if (kb.status === 'archived') {
        archivedCount += 1;
        invalidCount += 1;
        continue;
      }
      if (kb.status !== 'active') {
        invalidCount += 1;
        continue;
      }
      validKbIds.push(kb.id);
    } catch (err) {
      if (isTransientError(err)) {
        transientErrors.push(kbId);
        // 瞬态故障保留原选择，交由检索层按部分失败如实呈现
        validKbIds.push(kbId);
      } else {
        transientErrors.push(kbId);
        validKbIds.push(kbId);
      }
    }
  }

  for (const docTarget of params.scope.documentTargets ?? []) {
    try {
      const doc = await params.findDoc(docTarget.documentId);
      if (
        !doc ||
        doc.userId !== params.userId ||
        doc.knowledgeBaseId !== docTarget.knowledgeBaseId ||
        doc.deletedAt !== null
      ) {
        invalidCount += 1;
        continue;
      }
      if (
        docTarget.documentVersion !== undefined &&
        doc.servingVersion !== null &&
        doc.servingVersion !== docTarget.documentVersion
      ) {
        invalidCount += 1;
        continue;
      }
      if (doc.servingVersion === null) {
        invalidCount += 1;
        continue;
      }
      validDocs.push(docTarget);
    } catch {
      transientErrors.push(docTarget.documentId);
      validDocs.push(docTarget);
    }
  }

  return { validKbIds, validDocs, invalidCount, transientErrors, archivedCount };
}

/** 匹配用户库名，识别同名歧义或高分并列候选 */
function resolveNameMentions(
  hints: string[],
  userKbs: ScopeKnowledgeBaseSummary[]
): {
  ambiguousCandidates: ScopeKnowledgeBaseSummary[];
  matchedIds: string[];
} {
  const activeKbs = userKbs.filter((kb) => kb.status === 'active');
  const ambiguous = new Map<string, ScopeKnowledgeBaseSummary>();
  const matched = new Set<string>();

  for (const hint of hints) {
    const normalizedHint = normalizeKbName(hint);
    if (!normalizedHint) continue;

    // 优先检测同名/完全包含的多个库（避免 matchKnowledgeBaseByName 只返回首个）
    const exactOrContained = activeKbs.filter((kb) => {
      const nk = normalizeKbName(kb.name);
      return nk.length > 0 && (nk === normalizedHint || normalizedHint.includes(nk));
    });
    if (exactOrContained.length > 1) {
      for (const kb of exactOrContained) ambiguous.set(kb.id, kb);
      continue;
    }
    if (exactOrContained.length === 1) {
      matched.add(exactOrContained[0]!.id);
      continue;
    }

    // 复用共享包模糊匹配能力（ADR-0098）
    const fuzzyHit = matchKnowledgeBaseByName(hint, activeKbs, 0.8);
    if (fuzzyHit) {
      const sameScore = activeKbs.filter((kb) => {
        const hit = matchKnowledgeBaseByName(hint, [kb], 0.8);
        return hit && Math.abs(hit.score - fuzzyHit.score) < 0.001;
      });
      if (sameScore.length > 1) {
        for (const kb of sameScore) ambiguous.set(kb.id, kb);
      } else {
        matched.add(fuzzyHit.kbId);
      }
    }
  }

  return {
    ambiguousCandidates: [...ambiguous.values()],
    matchedIds: [...matched],
  };
}

/** 校验确认决定并映射取消/重选终态；返回 null 表示继续放行 */
function resolveNonConfirmOutcome(
  cached: CachedConfirmationRecord
): KnowledgeScopePreFlightResult | null {
  if (cached.action === 'cancel') {
    return {
      status: 'cancelled',
      message: '已取消本次待授权查询，原会话范围未改变。',
      statusEvent: { type: 'scope_status', label: '已取消待授权查询' },
    };
  }
  if (cached.action === 'reselect') {
    return {
      status: 'reselect_required',
      message: '请重新选择要查询的知识库或文档范围。',
      statusEvent: { type: 'scope_status', label: '请重新选择资料范围' },
    };
  }
  return null;
}

/**
 * 在 QuotaSession.reserve 之前执行会话范围前置核验。
 */
export async function evaluateKnowledgeScopePreFlight(
  input: EvaluateKnowledgeScopeInput,
  deps: KnowledgeScopeGateDeps = {}
): Promise<KnowledgeScopePreFlightResult> {
  // 1. 本轮不查：同时跳过 FAQ 与正文检索，不消费跨范围确认、不改会话范围
  if (input.skipKnowledgeRetrieval === true) {
    return {
      status: 'skip_retrieval',
      statusEvent: {
        type: 'scope_status',
        skipped: true,
        label: '本轮未检索',
      },
    };
  }

  // 2. 对比模式：不使用已选资料与 FAQ，切回后保留会话选择
  if (input.chatScene === 'compare') {
    return {
      status: 'proceed',
      skipPrivateKnowledge: true,
      transientErrors: [],
    };
  }

  const listKbs = deps.listUserKnowledgeBases ?? defaultListUserKnowledgeBases;
  const findKb = deps.findKnowledgeBaseById ?? defaultFindKnowledgeBaseById;
  const findDoc = deps.findDocumentById ?? defaultFindDocumentById;

  const conversationId = input.conversationId?.trim() ?? '';
  const questionHash = sha256Hex(input.query.trim());
  const originalScopeHash = sha256Hex(
    `${canonicalizeScope(input.knowledgeScope)}|${canonicalizeConditions(input.explicitConditions)}`
  );

  // 3. 含糊条件澄清（例如「去年下半年」「大概前几年」）与不可执行明确条件拦截
  const explicitCheck = detectInvalidExplicitCondition(input.explicitConditions);
  if (explicitCheck?.kind === 'unsupported') {
    return {
      status: 'proceed',
      skipPrivateKnowledge: false,
      effectiveScope: input.knowledgeScope,
      cannotComplyNotice: `无法遵守明确筛选条件（${explicitCheck.label}），已停止检索且未扩大范围。请调整筛选条件后重试。`,
      statusEvent: {
        type: 'scope_status',
        label: '筛选条件无法执行，未扩大检索范围',
      },
      transientErrors: [],
    };
  }
  const ambiguousConditionLabel =
    (explicitCheck?.kind === 'ambiguous' ? explicitCheck.label : null) ??
    detectAmbiguousCondition(input.query);
  if (ambiguousConditionLabel) {
    const binding: TokenBinding = {
      userId: input.userId,
      conversationId,
      questionHash,
      originalScopeHash,
      kind: 'clarify_ambiguous_condition',
      targetHash: sha256Hex(ambiguousConditionLabel),
    };
    if (
      input.scopeConfirmation &&
      input.scopeConfirmation.kind === 'clarify_ambiguous_condition'
    ) {
      const cached = readOrRecordDecision(input.scopeConfirmation, binding);
      if (cached) {
        const stopOutcome = resolveNonConfirmOutcome(cached);
        if (stopOutcome) return stopOutcome;
        return {
          status: 'proceed',
          skipPrivateKnowledge: false,
          effectiveScope: input.knowledgeScope,
          statusEvent: { type: 'scope_status', label: '已按澄清后的条件继续查询' },
          transientErrors: [],
        };
      }
    }
    return {
      status: 'confirm_required',
      event: buildConfirmationEvent({
        binding,
        title: '需要澄清查询条件',
        message: `提问中的「${ambiguousConditionLabel}」时间范围不够明确，请先补充具体起止时间后再查询，以免带入错误年份的资料。`,
        options: [
          { id: 'reselect', label: '补充明确时间', action: 'reselect', updatesSessionScope: false },
          { id: 'cancel', label: '取消', action: 'cancel', updatesSessionScope: false },
        ],
      }),
    };
  }

  // 4. 放宽明确条件需单独确认（不扩大库或文档边界）
  let relaxedExplicitConditions = false;
  if (input.scopeConfirmation?.kind === 'relax_explicit_condition') {
    const binding: TokenBinding = {
      userId: input.userId,
      conversationId,
      questionHash,
      originalScopeHash,
      kind: 'relax_explicit_condition',
      targetHash: sha256Hex(canonicalizeConditions(input.explicitConditions)),
    };
    const cached = readOrRecordDecision(input.scopeConfirmation, binding);
    if (!cached) {
      return {
        status: 'confirm_required',
        event: buildConfirmationEvent({
          binding,
          title: '需要重新确认放宽条件',
          message: '查询条件或会话范围已变化，请重新确认是否放宽明确限制条件。',
          options: [
            {
              id: 'confirm_relax',
              label: '仅本次放宽明确条件',
              action: 'confirm',
              updatesSessionScope: false,
            },
            { id: 'cancel', label: '取消', action: 'cancel', updatesSessionScope: false },
          ],
        }),
      };
    }
    const stopOutcome = resolveNonConfirmOutcome(cached);
    if (stopOutcome) return stopOutcome;
    relaxedExplicitConditions = true;
  }

  let effectiveScope = input.knowledgeScope;
  let statusEvent: ChatStreamScopeStatusEvent | undefined;
  const transientErrors: string[] = [];

  // 5. 显式范围有效性逐项核验（失效暂停、超时不改写、失权不披露详情）
  if (input.knowledgeScope?.mode === 'explicit') {
    const verification = await verifyExplicitScope({
      userId: input.userId,
      scope: input.knowledgeScope,
      findKb,
      findDoc,
    });
    transientErrors.push(...verification.transientErrors);

    if (verification.invalidCount > 0) {
      const hasRemaining =
        verification.validKbIds.length > 0 || verification.validDocs.length > 0;
      const remainingScope: ConversationKnowledgeScope | undefined = hasRemaining
        ? {
            mode: 'explicit',
            knowledgeBaseIds: verification.validKbIds,
            ...(verification.validDocs.length > 0
              ? { documentTargets: verification.validDocs }
              : {}),
          }
        : undefined;

      const binding: TokenBinding = {
        userId: input.userId,
        conversationId,
        questionHash,
        originalScopeHash,
        kind: 'replace_invalid_scope',
        targetHash: sha256Hex(
          `${verification.invalidCount}|${remainingScope ? canonicalizeScope(remainingScope) : 'none'}`
        ),
      };

      if (
        input.scopeConfirmation &&
        input.scopeConfirmation.kind === 'replace_invalid_scope'
      ) {
        const cached = readOrRecordDecision(input.scopeConfirmation, binding);
        if (cached) {
          const stopOutcome = resolveNonConfirmOutcome(cached);
          if (stopOutcome) return stopOutcome;
          if (!hasRemaining || !remainingScope) {
            return {
              status: 'reselect_required',
              message: '当前已选资料全部不可用，请重新选择知识库或文档。',
              statusEvent: { type: 'scope_status', label: '请重新选择资料范围' },
            };
          }
          // 确认使用剩余资料后再次实时核对权限与活跃态，绝不绕过实时校验
          const recheck = await verifyExplicitScope({
            userId: input.userId,
            scope: remainingScope,
            findKb,
            findDoc,
          });
          transientErrors.push(...recheck.transientErrors);
          if (recheck.invalidCount > 0) {
            return {
              status: 'reselect_required',
              message: '剩余资料状态已发生变化，请重新选择查询范围。',
              statusEvent: { type: 'scope_status', label: '剩余资料已变更，请重新选择' },
            };
          }
          effectiveScope = remainingScope;
          statusEvent = {
            type: 'scope_status',
            label: `已更新会话范围（剩余 ${remainingScope.knowledgeBaseIds.length} 个知识库）`,
            updatedSessionScope: remainingScope,
          };
        } else {
          // 绑定不一致 → 拒绝复用旧确认，返回最新确认卡片
          return {
            status: 'confirm_required',
            event: buildInvalidScopeEvent(binding, verification.invalidCount, remainingScope, verification.archivedCount),
          };
        }
      } else {
        return {
          status: 'confirm_required',
          event: buildInvalidScopeEvent(binding, verification.invalidCount, remainingScope, verification.archivedCount),
        };
      }
    }
  }

  // 6. 自然语言库名点名、同名歧义与越界单次授权（仅影响当轮，绝不写回会话范围）
  const hints = extractMentionedHints(input.query, input.turnKnowledgeTarget?.mentionedNames);
  const explicitTargetKbIds = input.turnKnowledgeTarget?.knowledgeBaseIds ?? [];
  let userKbs: ScopeKnowledgeBaseSummary[] = [];
  if (hints.length > 0 && effectiveScope?.mode === 'explicit') {
    try {
      userKbs = await listKbs(input.userId);
    } catch {
      // 列库瞬态失败不误判失效，放行由检索层处理
      userKbs = [];
    }
  }

  const nameMatch =
    userKbs.length > 0 ? resolveNameMentions(hints, userKbs) : { ambiguousCandidates: [], matchedIds: [] };

  // 6a. 同名歧义先澄清
  if (nameMatch.ambiguousCandidates.length > 1) {
    const binding: TokenBinding = {
      userId: input.userId,
      conversationId,
      questionHash,
      originalScopeHash,
      kind: 'clarify_ambiguous_name',
      targetHash: sha256Hex(
        nameMatch.ambiguousCandidates
          .map((c) => c.id)
          .sort()
          .join(',')
      ),
    };
    if (
      input.scopeConfirmation &&
      input.scopeConfirmation.kind === 'clarify_ambiguous_name'
    ) {
      const cached = readOrRecordDecision(input.scopeConfirmation, binding);
      if (cached) {
        const stopOutcome = resolveNonConfirmOutcome(cached);
        if (stopOutcome) return stopOutcome;
        const allowedCandidateIds = new Set(nameMatch.ambiguousCandidates.map((c) => c.id));
        const rawSelected =
          cached.selectedKnowledgeBaseIds && cached.selectedKnowledgeBaseIds.length > 0
            ? cached.selectedKnowledgeBaseIds
            : cached.selectedOptionId?.startsWith('pick:')
              ? [cached.selectedOptionId.slice('pick:'.length)]
              : [];
        const selected = [...new Set(rawSelected)].filter((id) => allowedCandidateIds.has(id));
        if (selected.length > 0) {
          // 确认同名候选库后重新逐项核对访问权与活跃态，绝不写回会话范围
          const recheck = await verifyExplicitScope({
            userId: input.userId,
            scope: { mode: 'explicit', knowledgeBaseIds: selected },
            findKb,
            findDoc,
          });
          transientErrors.push(...recheck.transientErrors);
          if (recheck.invalidCount > 0) {
            return {
              status: 'reselect_required',
              message: `有 ${recheck.invalidCount} 个待查资料已失效或无访问权限，未发起查询。`,
              statusEvent: { type: 'scope_status', label: '待查资料不可用' },
            };
          }
          return {
            status: 'proceed',
            skipPrivateKnowledge: false,
            effectiveScope,
            turnTarget: { knowledgeBaseIds: recheck.validKbIds },
            statusEvent,
            transientErrors,
          };
        }
      }
    }
    return {
      status: 'confirm_required',
      event: buildConfirmationEvent({
        binding,
        title: '发现同名知识库，请先确认',
        message: `提问中点名的资料匹配到 ${nameMatch.ambiguousCandidates.length} 个同名知识库，请先明确要查询哪一个。`,
        options: [
          ...nameMatch.ambiguousCandidates.map((kb) => ({
            id: `pick:${kb.id}`,
            label: `仅查「${kb.name}」`,
            action: 'confirm' as const,
            updatesSessionScope: false,
          })),
          { id: 'cancel', label: '取消', action: 'cancel' as const, updatesSessionScope: false },
        ],
      }),
    };
  }

  // 6b. 显式范围外点名需 cross_scope_once 确认
  const candidateTurnKbIds = [...new Set([...explicitTargetKbIds, ...nameMatch.matchedIds])];
  if (effectiveScope?.mode === 'explicit' && candidateTurnKbIds.length > 0) {
    const outOfScopeIds = getOutOfScopeKbIds(candidateTurnKbIds, effectiveScope.knowledgeBaseIds);
    if (outOfScopeIds.length > 0) {
      const binding: TokenBinding = {
        userId: input.userId,
        conversationId,
        questionHash,
        originalScopeHash,
        kind: 'cross_scope_once',
        targetHash: sha256Hex([...outOfScopeIds].sort().join(',')),
      };

      if (input.scopeConfirmation && input.scopeConfirmation.kind === 'cross_scope_once') {
        const cached = readOrRecordDecision(input.scopeConfirmation, binding);
        if (cached) {
          const stopOutcome = resolveNonConfirmOutcome(cached);
          if (stopOutcome) return stopOutcome;

          // 确认「仅本次查询」后重新逐项核对访问权与活跃态
          const recheck = await verifyExplicitScope({
            userId: input.userId,
            scope: { mode: 'explicit', knowledgeBaseIds: outOfScopeIds },
            findKb,
            findDoc,
          });
          transientErrors.push(...recheck.transientErrors);
          if (recheck.invalidCount > 0) {
            return {
              status: 'reselect_required',
              message: `有 ${recheck.invalidCount} 个待查资料已失效或无访问权限，未发起跨范围查询。`,
              statusEvent: { type: 'scope_status', label: '跨范围资料不可用' },
            };
          }
          // 绝不写回会话范围，仅通过 turnTarget 返回当轮授权
          return {
            status: 'proceed',
            skipPrivateKnowledge: false,
            effectiveScope,
            turnTarget: { knowledgeBaseIds: recheck.validKbIds },
            ...(relaxedExplicitConditions ? { relaxedExplicitConditions: true } : {}),
            statusEvent: statusEvent ?? {
              type: 'scope_status',
              label: '仅本次跨范围查询已授权（不改变会话范围）',
            },
            transientErrors,
          };
        }
      }

      return {
        status: 'confirm_required',
        event: buildConfirmationEvent({
          binding,
          title: '需要确认临时跨范围查询',
          message: `本轮点名的资料超出当前会话范围（涉及 ${outOfScopeIds.length} 个知识库）。确认后仅用于本轮查询，不会修改后续会话范围。`,
          options: [
            {
              id: 'once',
              label: '仅本次查询',
              action: 'confirm',
              updatesSessionScope: false,
            },
            { id: 'cancel', label: '取消', action: 'cancel', updatesSessionScope: false },
          ],
        }),
      };
    }
  }

  return {
    status: 'proceed',
    skipPrivateKnowledge: false,
    effectiveScope,
    ...(candidateTurnKbIds.length > 0 ? { turnTarget: { knowledgeBaseIds: candidateTurnKbIds } } : {}),
    ...(relaxedExplicitConditions ? { relaxedExplicitConditions: true } : {}),
    ...(statusEvent ? { statusEvent } : {}),
    transientErrors,
  };
}

function buildInvalidScopeEvent(
  binding: TokenBinding,
  invalidCount: number,
  remainingScope: ConversationKnowledgeScope | undefined,
  archivedCount: number
): ChatStreamScopeConfirmationRequiredEvent {
  const archivedHint =
    archivedCount > 0 ? `（含 ${archivedCount} 个已归档暂停查询的知识库）` : '';
  if (remainingScope) {
    const remainingCount =
      remainingScope.knowledgeBaseIds.length + (remainingScope.documentTargets?.length ?? 0);
    return buildConfirmationEvent({
      binding,
      title: '部分已选资料已失效',
      message: `有 ${invalidCount} 项已选资料已删除、无权访问或暂不可用${archivedHint}。确认后将使用剩余 ${remainingCount} 项并更新当前会话范围。`,
      invalidCount,
      remainingScope,
      options: [
        {
          id: 'use_remaining',
          label: `使用剩余 ${remainingScope.knowledgeBaseIds.length || remainingCount} 个库并更新会话范围`,
          action: 'confirm',
          updatesSessionScope: true,
        },
        {
          id: 'reselect',
          label: '重新选择',
          action: 'reselect',
          updatesSessionScope: false,
        },
        {
          id: 'cancel',
          label: '取消',
          action: 'cancel',
          updatesSessionScope: false,
        },
      ],
    });
  }

  return buildConfirmationEvent({
    binding,
    title: '已选资料全部不可用',
    message: `当前已选的 ${invalidCount} 项资料已删除、无权访问或暂不可用${archivedHint}。不会自动改查其他库，请重新选择查询范围。`,
    invalidCount,
    options: [
      {
        id: 'reselect',
        label: '重新选择',
        action: 'reselect',
        updatesSessionScope: false,
      },
      {
        id: 'cancel',
        label: '取消',
        action: 'cancel',
        updatesSessionScope: false,
      },
    ],
  });
}

/** 构造免预留、免计费的范围确认 SSE 流（携带唯一 stream_end） */
export function createScopeGateSseStream(
  events: Array<ChatStreamScopeConfirmationRequiredEvent | ChatStreamScopeStatusEvent>,
  terminal: ChatStreamTerminalEvent
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(encoder.encode(encodeChatStreamEvent(ev)));
      }
      controller.enqueue(encoder.encode(encodeChatStreamEvent(terminal)));
      controller.close();
    },
  });
}

/** 在既有流首部前置插入一条 scope_status 事件帧 */
function prependScopeStatusToStream(
  source: ReadableStream<Uint8Array>,
  statusEvent: ChatStreamScopeStatusEvent
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(encodeChatStreamEvent(statusEvent));
  const reader = source.getReader();
  let prefixSent = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!prefixSent) {
        prefixSent = true;
        controller.enqueue(prefix);
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
