/**
 * 历史来源凭据签发与入模前核验模块（工单 06 / ADR-0106）
 *
 * 设计要点：
 * 1. 使用 HMAC-SHA256 签发与校验 HistorySourceProof.token，绑定
 *    { userId, conversationId, messageId, contentSha256, mode, sources, faqIds, derivedFromMessageIds }；
 * 2. 服务端绝不永久复制全量对话正文，仅以 SHA-256 摘要校验正文未被改写；
 * 3. 入模前核验每条助手历史消息：
 *    - 验签通过且 mode === 'no_kb' → 正常放行；
 *    - 验签失败 / 篡改 / 跨用户 / 跨会话 / 正文改写 → 入模前拦截；
 *    - 验签通过且 mode === 'kb_grounded' | 'derived' → 实时核验直接与派生依赖：
 *      - 任一来源为 deleted 或 unauthorized_or_missing → 拦截该条及同会话下游派生改写；
 *      - 任一来源为 archived / version_superseded / version_not_ready → 拦截并标记 unverifiable；
 *      - 全部来源 available → 允许作为历史上下文，注入明确系统准则要求标明「此前对话提到，本轮未核实」且不挂本轮新角标；
 *    - 无有效凭据但存在查库痕迹（hasKnowledgeTrace === true 或 DB 存在该 messageId 依赖）→
 *      可核实已删则拦截归类 invalidated，依据不明则拦截归类 unverifiable；
 *    - 无查库痕迹且无 DB 依赖的存量普通历史 → 按原规则保留。
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  evaluateConsumerSourceDependencies,
  evaluateKnowledgeSourceAvailability,
  prisma,
  type KnowledgeSourceAvailability,
} from '@repo/db';
import type {
  HistorySourceLocator,
  HistorySourceProof,
  HistorySourceProofMode,
  WireMessage,
} from '@repo/shared';

/** 注入给模型的历史陈述复述准则（ADR-0105 / ADR-0106） */
export const HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE =
  '以下历史助手消息引用了当前仍有权访问的知识库来源，本轮并未重新检索原文。若回答中复述其中的旧结论，必须明确标明「此前对话提到，本轮未核实」，且不得为其添加本轮新的引用角标。';

/** 开发与测试环境的默认兜底密钥（生产环境优先读环境变量） */
const DEV_FALLBACK_SECRET = 'ai-agg-dev-history-source-proof-secret-v1';

/** 读取 HMAC 签名密钥；生产环境缺失密钥时返回 null 以触发失败关闭 */
function getHistoryProofSecret(): string | null {
  const configured =
    process.env.HISTORY_PROOF_SECRET ||
    process.env.APPROVAL_TOKEN_SECRET ||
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

/** 计算正文 UTF-8 SHA-256 十六进制摘要（绝不持久化正文副本） */
function computeContentSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** 规范化并去重排序来源定位数组，确保签名可复现 */
function canonicalizeSources(sources: HistorySourceLocator[] | undefined): HistorySourceLocator[] {
  if (!sources || sources.length === 0) return [];
  const seen = new Set<string>();
  const list: HistorySourceLocator[] = [];
  for (const s of sources) {
    const item: HistorySourceLocator = {};
    if (s.knowledgeBaseId?.trim()) item.knowledgeBaseId = s.knowledgeBaseId.trim();
    if (s.documentId?.trim()) item.documentId = s.documentId.trim();
    if (
      typeof s.documentVersion === 'number' &&
      Number.isInteger(s.documentVersion) &&
      s.documentVersion >= 1
    ) {
      item.documentVersion = s.documentVersion;
    }
    if (s.faqId?.trim()) item.faqId = s.faqId.trim();
    if (!item.knowledgeBaseId && !item.documentId && !item.faqId) continue;
    const sig = `${item.knowledgeBaseId ?? ''}|${item.documentId ?? ''}|${item.documentVersion ?? ''}|${item.faqId ?? ''}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    list.push(item);
  }
  return list.sort((a, b) => {
    const sa = `${a.knowledgeBaseId ?? ''}|${a.documentId ?? ''}|${a.documentVersion ?? ''}|${a.faqId ?? ''}`;
    const sb = `${b.knowledgeBaseId ?? ''}|${b.documentId ?? ''}|${b.documentVersion ?? ''}|${b.faqId ?? ''}`;
    return sa.localeCompare(sb);
  });
}

/** 规范化并去重排序 ID 列表 */
function canonicalizeIds(ids: string[] | undefined): string[] | undefined {
  if (!ids || ids.length === 0) return undefined;
  const set = new Set<string>();
  for (const id of ids) {
    const trimmed = id?.trim();
    if (trimmed) set.add(trimmed);
  }
  if (set.size === 0) return undefined;
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** 计算签发/验签共用的 HMAC-SHA256 base64url 摘要 */
function computeProofSignature(params: {
  secret: string;
  userId: string;
  conversationId: string;
  messageId: string;
  contentSha256: string;
  mode: HistorySourceProofMode;
  sources: HistorySourceLocator[];
  faqIds?: string[];
  derivedFromMessageIds?: string[];
}): string {
  const payload = JSON.stringify({
    v: 1,
    userId: params.userId,
    conversationId: params.conversationId,
    messageId: params.messageId,
    contentSha256: params.contentSha256,
    mode: params.mode,
    sources: params.sources,
    faqIds: params.faqIds ?? [],
    derivedFromMessageIds: params.derivedFromMessageIds ?? [],
  });
  return createHmac('sha256', params.secret).update(payload, 'utf8').digest('base64url');
}

export interface SignHistorySourceProofInput {
  userId: string;
  conversationId?: string | null;
  messageId: string;
  content: string;
  mode: HistorySourceProofMode;
  sources?: HistorySourceLocator[];
  faqIds?: string[];
  derivedFromMessageIds?: string[];
}

/** 为新生成的助手回答签发最小历史来源凭据 */
export function signHistorySourceProof(input: SignHistorySourceProofInput): HistorySourceProof {
  const secret = getHistoryProofSecret();
  const sources = canonicalizeSources(input.sources);
  const faqIds = canonicalizeIds(input.faqIds);
  const derivedFromMessageIds = canonicalizeIds(input.derivedFromMessageIds);
  const contentSha256 = computeContentSha256(input.content);
  const conversationId = input.conversationId?.trim() ?? '';

  if (!secret) {
    throw new Error('历史来源凭据签名密钥未配置，无法签发凭据');
  }

  const token = computeProofSignature({
    secret,
    userId: input.userId,
    conversationId,
    messageId: input.messageId,
    contentSha256,
    mode: input.mode,
    sources,
    faqIds,
    derivedFromMessageIds,
  });

  const proof: HistorySourceProof = {
    messageId: input.messageId,
    mode: input.mode,
    sources,
    token,
  };
  if (faqIds) proof.faqIds = faqIds;
  if (derivedFromMessageIds) proof.derivedFromMessageIds = derivedFromMessageIds;
  return proof;
}

export interface VerifyHistorySourceProofInput {
  userId: string;
  conversationId?: string | null;
  messageId?: string;
  content: string;
  proof: HistorySourceProof;
}

/** 校验客户端回传的历史来源凭据是否完整、未被篡改且绑定当前用户/会话/消息/正文 */
export function verifyHistorySourceProof(input: VerifyHistorySourceProofInput): boolean {
  const secret = getHistoryProofSecret();
  if (!secret) return false;
  const { proof } = input;
  if (!proof || !proof.messageId || !proof.token) return false;
  if (input.messageId && input.messageId !== proof.messageId) return false;

  const sources = canonicalizeSources(proof.sources);
  const faqIds = canonicalizeIds(proof.faqIds);
  const derivedFromMessageIds = canonicalizeIds(proof.derivedFromMessageIds);
  const expectedToken = computeProofSignature({
    secret,
    userId: input.userId,
    conversationId: input.conversationId?.trim() ?? '',
    messageId: proof.messageId,
    contentSha256: computeContentSha256(input.content),
    mode: proof.mode,
    sources,
    faqIds,
    derivedFromMessageIds,
  });

  const actualBuf = Buffer.from(proof.token, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export type HistoryAuditReason =
  | 'proof_invalid'
  | 'source_deleted_or_unauthorized'
  | 'dependency_deleted'
  | 'derived_from_blocked'
  | 'source_unavailable'
  | 'missing_proof_with_trace';

export interface HistoryMessageAuditEntry {
  index: number;
  messageId?: string;
  status: 'verified' | 'unverifiable' | 'invalidated' | 'legacy_ordinary';
  action: 'allow' | 'allow_as_historical' | 'block';
  reason?: HistoryAuditReason;
}

export interface AuditHistoryForModelPromptInput {
  userId: string;
  conversationId?: string | null;
  messages: WireMessage[];
  db?: Parameters<typeof evaluateKnowledgeSourceAvailability>[1];
}

export interface AuditHistoryForModelPromptResult {
  messages: WireMessage[];
  blockedCount: number;
  blockedMessageIds: string[];
  unverifiableMessageIds: string[];
  invalidatedMessageIds: string[];
  historicalMessageIds: string[];
  hasHistoricalStatements: boolean;
  systemDirective?: string;
  entries: HistoryMessageAuditEntry[];
}

/** 判定一组来源可用性状态：任一删除/越权优先触发 invalidated，否则归档/换版归类 unavailable */
function classifyAvailabilities(
  list: KnowledgeSourceAvailability[]
): 'all_available' | 'deleted_or_unauthorized' | 'unavailable' {
  let hasUnavailable = false;
  for (const status of list) {
    if (status === 'deleted' || status === 'unauthorized_or_missing') {
      return 'deleted_or_unauthorized';
    }
    if (status !== 'available') {
      hasUnavailable = true;
    }
  }
  return hasUnavailable ? 'unavailable' : 'all_available';
}

/**
 * 入模前审计会话历史消息，净化掉已删、失权、被篡改及依据不明的旧回答
 */
export async function auditHistoryForModelPrompt(
  input: AuditHistoryForModelPromptInput
): Promise<AuditHistoryForModelPromptResult> {
  const { userId, messages } = input;
  const conversationId = input.conversationId?.trim() ?? '';
  const db = input.db ?? prisma;

  const entries: HistoryMessageAuditEntry[] = [];
  const keptMessages: WireMessage[] = [];
  const blockedIdSet = new Set<string>();
  const unverifiableMessageIds: string[] = [];
  const invalidatedMessageIds: string[] = [];
  const historicalMessageIds: string[] = [];

  const markBlocked = (msgId: string | undefined, kind: 'invalidated' | 'unverifiable') => {
    if (msgId) {
      blockedIdSet.add(msgId);
      if (kind === 'invalidated' && !invalidatedMessageIds.includes(msgId)) {
        invalidatedMessageIds.push(msgId);
      } else if (kind === 'unverifiable' && !unverifiableMessageIds.includes(msgId)) {
        unverifiableMessageIds.push(msgId);
      }
    }
  };

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== 'assistant') {
      keptMessages.push(msg);
      entries.push({
        index: i,
        messageId: msg.messageId,
        status: 'legacy_ordinary',
        action: 'allow',
      });
      continue;
    }

    const msgId = msg.messageId ?? msg.sourceProof?.messageId;

    // 情况一：携带来源凭据
    if (msg.sourceProof) {
      const validSig = verifyHistorySourceProof({
        userId,
        conversationId,
        messageId: msg.messageId,
        content: msg.content,
        proof: msg.sourceProof,
      });

      if (!validSig) {
        markBlocked(msgId, 'invalidated');
        if (msg.sourceProof.messageId) blockedIdSet.add(msg.sourceProof.messageId);
        entries.push({
          index: i,
          messageId: msgId,
          status: 'invalidated',
          action: 'block',
          reason: 'proof_invalid',
        });
        continue;
      }

      if (msg.sourceProof.mode === 'no_kb') {
        keptMessages.push(msg);
        entries.push({
          index: i,
          messageId: msgId,
          status: 'verified',
          action: 'allow',
        });
        continue;
      }

      // kb_grounded 或 derived：先拦截引用了上游被拦截消息的下游派生改写
      const parentIds = msg.sourceProof.derivedFromMessageIds ?? [];
      if (parentIds.some((pid) => blockedIdSet.has(pid))) {
        markBlocked(msgId, 'invalidated');
        entries.push({
          index: i,
          messageId: msgId,
          status: 'invalidated',
          action: 'block',
          reason: 'derived_from_blocked',
        });
        continue;
      }

      // 实时核验所有直接来源与 FAQ
      const availabilities: KnowledgeSourceAvailability[] = [];
      for (const source of msg.sourceProof.sources) {
        availabilities.push(
          await evaluateKnowledgeSourceAvailability(
            {
              userId,
              knowledgeBaseId: source.knowledgeBaseId ?? null,
              documentId: source.documentId ?? null,
              documentVersion: source.documentVersion ?? null,
              faqId: source.faqId ?? null,
            },
            db
          )
        );
      }
      for (const faqId of msg.sourceProof.faqIds ?? []) {
        availabilities.push(
          await evaluateKnowledgeSourceAvailability(
            { userId, faqId },
            db
          )
        );
      }

      // 核验数据库登记的直接及派生父链依赖
      const depEval = await evaluateConsumerSourceDependencies(
        {
          userId,
          consumerType: msg.sourceProof.mode === 'derived' ? 'derived_message' : 'chat_message',
          consumerId: msg.sourceProof.messageId,
        },
        db
      );

      let parentDepDeleted = false;
      let parentDepUnavailable = false;
      if (msg.sourceProof.mode === 'derived') {
        for (const parentId of parentIds) {
          const pEval = await evaluateConsumerSourceDependencies(
            { userId, consumerType: 'chat_message', consumerId: parentId },
            db
          );
          if (pEval.hasDeletedSource) {
            parentDepDeleted = true;
            break;
          }
          if (pEval.hasArchivedSource || pEval.hasVersionChangedSource) {
            parentDepUnavailable = true;
          }
          const pdEval = await evaluateConsumerSourceDependencies(
            { userId, consumerType: 'derived_message', consumerId: parentId },
            db
          );
          if (pdEval.hasDeletedSource) {
            parentDepDeleted = true;
            break;
          }
          if (pdEval.hasArchivedSource || pdEval.hasVersionChangedSource) {
            parentDepUnavailable = true;
          }
        }
      }

      const sourceState = classifyAvailabilities(availabilities);
      if (
        sourceState === 'deleted_or_unauthorized' ||
        depEval.hasDeletedSource ||
        parentDepDeleted
      ) {
        markBlocked(msgId, 'invalidated');
        entries.push({
          index: i,
          messageId: msgId,
          status: 'invalidated',
          action: 'block',
          reason:
            sourceState === 'deleted_or_unauthorized'
              ? 'source_deleted_or_unauthorized'
              : 'dependency_deleted',
        });
        continue;
      }

      if (
        sourceState === 'unavailable' ||
        depEval.hasArchivedSource ||
        depEval.hasVersionChangedSource ||
        parentDepUnavailable
      ) {
        markBlocked(msgId, 'unverifiable');
        entries.push({
          index: i,
          messageId: msgId,
          status: 'unverifiable',
          action: 'block',
          reason: 'source_unavailable',
        });
        continue;
      }

      // 全部来源均可用：作为历史陈述放行，稍后统一注入系统提示词约束
      keptMessages.push(msg);
      if (msgId && !historicalMessageIds.includes(msgId)) {
        historicalMessageIds.push(msgId);
      }
      entries.push({
        index: i,
        messageId: msgId,
        status: 'verified',
        action: 'allow_as_historical',
      });
      continue;
    }

    // 情况二：无来源凭据 —— 核查 DB 是否存在依赖记录（防止客户端剥离 sourceProof）
    let dbHasDependencies = false;
    let dbHasDeleted = false;
    if (msgId) {
      const chatDep = await evaluateConsumerSourceDependencies(
        { userId, consumerType: 'chat_message', consumerId: msgId },
        db
      );
      const derivedDep = await evaluateConsumerSourceDependencies(
        { userId, consumerType: 'derived_message', consumerId: msgId },
        db
      );
      dbHasDependencies = chatDep.hasDependencies || derivedDep.hasDependencies;
      dbHasDeleted = chatDep.hasDeletedSource || derivedDep.hasDeletedSource;
    }

    if (dbHasDeleted) {
      markBlocked(msgId, 'invalidated');
      entries.push({
        index: i,
        messageId: msgId,
        status: 'invalidated',
        action: 'block',
        reason: 'dependency_deleted',
      });
      continue;
    }

    if (msg.hasKnowledgeTrace === true || dbHasDependencies) {
      markBlocked(msgId, 'unverifiable');
      entries.push({
        index: i,
        messageId: msgId,
        status: 'unverifiable',
        action: 'block',
        reason: 'missing_proof_with_trace',
      });
      continue;
    }

    // 情况三：无查库痕迹且无 DB 依赖的存量普通历史 → 原规则保留
    keptMessages.push(msg);
    entries.push({
      index: i,
      messageId: msgId,
      status: 'legacy_ordinary',
      action: 'allow',
    });
  }

  const hasHistoricalStatements = historicalMessageIds.length > 0;
  const finalMessages = hasHistoricalStatements
    ? [{ role: 'system' as const, content: HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE }, ...keptMessages]
    : keptMessages;

  return {
    messages: finalMessages,
    blockedCount: entries.filter((e) => e.action === 'block').length,
    blockedMessageIds: [...blockedIdSet],
    unverifiableMessageIds,
    invalidatedMessageIds,
    historicalMessageIds,
    hasHistoricalStatements,
    ...(hasHistoricalStatements ? { systemDirective: HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE } : {}),
    entries,
  };
}
