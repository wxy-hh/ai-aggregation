/**
 * 保存后独立检索核验服务模块（工单 25 / ADR-0107 / ADR-0105）
 *
 * 核心保障：
 * 1. 核验仅读取并验证已保存条目，绝不重复创建 FAQ/文档，也不递增任何 FAQ 的 hitCount；
 * 2. 检索严格走 executeScopedKnowledgeRetrieval（isDebugQuery: true），严禁预先限定 documentId/documentVersion；
 * 3. 开始前原子递增 verificationEpoch 并拍摄资产快照；写回时通过事务内 CAS 校验
 *    intent.status、verificationEpoch 与资产版本/修订/启停/复核/删除态，
 *    一旦变化即丢弃过期核验结果（discardedStale: true），绝不覆盖现状；
 * 4. 独立记录 verificationDurationMs，返回知识库深链与冲突依据。
 */

import { prisma } from '@repo/db';
import type { DepositVerificationStatus, RetrievalConflictSummary } from '@repo/shared';
import { executeScopedKnowledgeRetrieval } from '@/lib/rag/scoped-retrieval-executor';
import {
  buildDepositTargetUrl,
  buildDepositVerificationQuery,
  evaluateArtifactVerificationResult,
  evaluateFaqVerificationResult,
  type DepositVerificationEvaluation,
  type DepositVerificationReasonCode,
  type ExpectedVerificationFact,
} from '@/lib/chat/deposit-verification-rules';

/** 入库意图不存在或跨用户越权错误（HTTP 404） */
export class DepositVerificationNotFoundError extends Error {
  constructor(message = '未找到对应的入库记录或无权访问') {
    super(message);
    this.name = 'DepositVerificationNotFoundError';
  }
}

/** 入库意图当前状态不允许核验错误（HTTP 409） */
export class DepositVerificationConflictError extends Error {
  constructor(
    message = '当前入库记录尚未完成保存，暂不能执行核验',
    public readonly code: 'DEPOSIT_IN_PROGRESS' | 'DEPOSIT_NOT_SAVED' = 'DEPOSIT_NOT_SAVED'
  ) {
    super(message);
    this.name = 'DepositVerificationConflictError';
  }
}

/** 核验入参 */
export interface VerifyKnowledgeDepositParams {
  userId: string;
  knowledgeBaseId: string;
  intentId: string;
  customQuery?: string;
  expectedFact?: ExpectedVerificationFact;
  conversationId?: string | null;
}

/** 核验可注入依赖 */
export interface VerifyKnowledgeDepositDeps {
  executeScopedRetrievalFn?: typeof executeScopedKnowledgeRetrieval;
}

/** 核验返回结果 */
export interface VerifyKnowledgeDepositResult {
  intentId: string;
  knowledgeBaseId: string;
  assetKind: 'faq' | 'artifact';
  status: 'saved' | 'revoked';
  revoked: boolean;
  verificationStatus: DepositVerificationStatus;
  verificationLabel: string;
  reasonCode: DepositVerificationReasonCode | 'revoked' | 'stale_discarded' | 'asset_missing';
  reason: string;
  queryUsed?: string;
  expectedFact?: ExpectedVerificationFact;
  verificationDurationMs: number;
  verificationEpoch: number;
  discardedStale: boolean;
  targetFaqId: string | null;
  targetDocumentId: string | null;
  targetUrl: string;
  matchedId?: string;
  matchedVersion?: number;
  conflictSummary?: RetrievalConflictSummary;
}

interface FaqAssetSnapshot {
  kind: 'faq';
  id: string;
  enabled: boolean;
  reviewStatus: string;
  editRevision: number;
  question: string;
  answer: string;
  sourceDocumentVersion: number | null;
}

interface ArtifactAssetSnapshot {
  kind: 'artifact';
  id: string;
  name: string;
  version: number;
  servingVersion: number | null;
  editRevision: number;
  content: string;
}

type AssetSnapshot = FaqAssetSnapshot | ArtifactAssetSnapshot;

function mapVerificationLabel(status: DepositVerificationStatus): string {
  if (status === 'verified') return '已可检索';
  if (status === 'verification_failed') return '核验失败';
  return '已保存，等待验证';
}

function normalizeVerificationStatus(raw: string): DepositVerificationStatus {
  if (raw === 'verified') return 'verified';
  if (raw === 'verification_failed') return 'verification_failed';
  return 'pending_verification';
}

/**
 * 在事务内通过 CAS 复查意图纪元与资产快照未发生变化后，写回核验结论。
 * 若任一字段已变更（编辑、停用、复核变更、撤销、换版、删除或有更新核验请求），
 * 则丢弃本次过期结果并返回 discardedStale: true。
 */
async function commitVerificationResultWithCas(params: {
  intentId: string;
  userId: string;
  knowledgeBaseId: string;
  myEpoch: number;
  snapshot: AssetSnapshot;
  evaluation: DepositVerificationEvaluation;
}): Promise<{
  discardedStale: boolean;
  currentStatus: 'saved' | 'revoked';
  currentVerificationStatus: DepositVerificationStatus;
  currentReason: string | null;
  currentEpoch: number;
}> {
  return prisma.$transaction(async (tx) => {
    const latestIntent = await tx.knowledgeDepositIntent.findUnique({
      where: { id: params.intentId },
      select: {
        id: true, // qa-mutate-ignore: commitVerificationResultWithCas 内未读取 latestIntent.id，仅作 select 字段占位
        userId: true,
        knowledgeBaseId: true,
        status: true,
        verificationEpoch: true,
        verificationStatus: true,
        verificationReason: true,
      },
    });

    if (
      !latestIntent ||
      latestIntent.userId !== params.userId ||
      latestIntent.knowledgeBaseId !== params.knowledgeBaseId
    ) {
      return {
        discardedStale: true,
        currentStatus: 'revoked',
        currentVerificationStatus: 'verification_failed',
        currentReason: '入库记录已不存在，已丢弃过期核验结果。',
        currentEpoch: params.myEpoch,
      };
    }

    if (latestIntent.status !== 'saved' || latestIntent.verificationEpoch !== params.myEpoch) {
      return {
        discardedStale: true,
        currentStatus: latestIntent.status === 'revoked' ? 'revoked' : 'saved',
        currentVerificationStatus: normalizeVerificationStatus(latestIntent.verificationStatus),
        currentReason:
          latestIntent.status === 'revoked'
            ? '入库记录已撤销，已丢弃过期核验结果。'
            : '已有更新的核验请求或状态变更，已丢弃过期核验结果。',
        currentEpoch: latestIntent.verificationEpoch,
      };
    }

    // 复查目标资产当前快照，任何编辑/停用/复核变更/换版/删除均丢弃旧结果
    if (params.snapshot.kind === 'faq') {
      const currentFaq = await tx.knowledgeFaq.findUnique({
        where: { id: params.snapshot.id },
        select: {
          id: true,
          userId: true,
          knowledgeBaseId: true,
          enabled: true,
          reviewStatus: true,
          editRevision: true,
          question: true,
          answer: true,
          sourceDocumentVersion: true,
        },
      });
      const unchanged =
        Boolean(currentFaq) &&
        currentFaq!.userId === params.userId &&
        currentFaq!.knowledgeBaseId === params.knowledgeBaseId &&
        currentFaq!.enabled === params.snapshot.enabled &&
        currentFaq!.reviewStatus === params.snapshot.reviewStatus &&
        currentFaq!.editRevision === params.snapshot.editRevision &&
        currentFaq!.question === params.snapshot.question &&
        currentFaq!.answer === params.snapshot.answer &&
        currentFaq!.sourceDocumentVersion === params.snapshot.sourceDocumentVersion;

      if (!unchanged) {
        return {
          discardedStale: true,
          currentStatus: 'saved',
          currentVerificationStatus: normalizeVerificationStatus(latestIntent.verificationStatus),
          currentReason: '核验期间标准问答已被编辑、停用、复核变更或删除，已丢弃过期核验结果。',
          currentEpoch: latestIntent.verificationEpoch,
        };
      }
    } else {
      const currentDoc = await tx.document.findUnique({
        where: { id: params.snapshot.id },
        select: {
          id: true,
          userId: true,
          knowledgeBaseId: true,
          deletedAt: true,
          version: true,
          servingVersion: true,
          editRevision: true,
        },
      });
      const unchanged =
        Boolean(currentDoc) &&
        currentDoc!.userId === params.userId &&
        currentDoc!.knowledgeBaseId === params.knowledgeBaseId &&
        currentDoc!.deletedAt === null &&
        currentDoc!.version === params.snapshot.version &&
        currentDoc!.servingVersion === params.snapshot.servingVersion &&
        currentDoc!.editRevision === params.snapshot.editRevision;

      if (!unchanged) {
        return {
          discardedStale: true,
          currentStatus: 'saved',
          currentVerificationStatus: normalizeVerificationStatus(latestIntent.verificationStatus),
          currentReason: '核验期间文档已换版、修订或删除，已丢弃过期核验结果。',
          currentEpoch: latestIntent.verificationEpoch,
        };
      }
    }

    const updated = await tx.knowledgeDepositIntent.update({
      where: { id: params.intentId },
      data: {
        verificationStatus: params.evaluation.verificationStatus,
        verificationReason: params.evaluation.reason,
      },
      select: {
        verificationStatus: true,
        verificationReason: true,
        verificationEpoch: true,
      },
    });

    return {
      discardedStale: false,
      currentStatus: 'saved',
      currentVerificationStatus: normalizeVerificationStatus(updated.verificationStatus),
      currentReason: updated.verificationReason,
      currentEpoch: updated.verificationEpoch,
    };
  });
}

/**
 * 执行一次保存后独立检索核验（支持补充问题重试，0 资产写入、0 hitCount 递增）
 */
export async function verifyKnowledgeDepositIntent(
  params: VerifyKnowledgeDepositParams,
  deps: VerifyKnowledgeDepositDeps = {}
): Promise<VerifyKnowledgeDepositResult> {
  const executeScoped = deps.executeScopedRetrievalFn ?? executeScopedKnowledgeRetrieval;

  // 1. 校验入库意图归属与基础状态
  const initialIntent = await prisma.knowledgeDepositIntent.findUnique({
    where: { id: params.intentId },
  });

  if (
    !initialIntent ||
    initialIntent.userId !== params.userId ||
    initialIntent.knowledgeBaseId !== params.knowledgeBaseId
  ) {
    throw new DepositVerificationNotFoundError();
  }

  const assetKind: 'faq' | 'artifact' = initialIntent.assetKind === 'artifact' ? 'artifact' : 'faq';
  const targetUrl = buildDepositTargetUrl({
    assetKind,
    knowledgeBaseId: initialIntent.knowledgeBaseId,
    targetFaqId: initialIntent.targetFaqId,
    targetDocumentId: initialIntent.targetDocumentId,
    conversationId: params.conversationId ?? initialIntent.sourceSessionId,
  });

  // 已撤销记录直接返回已撤销状态，绝不发起检索也不覆盖现状
  if (initialIntent.status === 'revoked') {
    const verificationStatus = normalizeVerificationStatus(initialIntent.verificationStatus);
    return {
      intentId: initialIntent.id,
      knowledgeBaseId: initialIntent.knowledgeBaseId,
      assetKind,
      status: 'revoked',
      revoked: true,
      verificationStatus,
      verificationLabel: '已撤销',
      reasonCode: 'revoked',
      reason: '该入库记录已撤销，不再执行核验。',
      verificationDurationMs: 0,
      verificationEpoch: initialIntent.verificationEpoch,
      discardedStale: false,
      targetFaqId: initialIntent.targetFaqId,
      targetDocumentId: initialIntent.targetDocumentId,
      targetUrl,
    };
  }

  if (initialIntent.status === 'processing' || initialIntent.status === 'pending') {
    throw new DepositVerificationConflictError(
      '该入库记录仍在处理中，请完成后再执行核验。',
      'DEPOSIT_IN_PROGRESS'
    );
  }

  if (initialIntent.status !== 'saved') {
    throw new DepositVerificationConflictError(
      '该入库记录尚未成功保存，无法执行核验。',
      'DEPOSIT_NOT_SAVED'
    );
  }

  // 2. 原子递增 verificationEpoch 并拍摄资产快照
  const epochResult = await prisma.$transaction(async (tx) => {
    const current = await tx.knowledgeDepositIntent.findUnique({
      where: { id: params.intentId },
    });
    if (
      !current ||
      current.userId !== params.userId ||
      current.knowledgeBaseId !== params.knowledgeBaseId
    ) {
      return { kind: 'not_found' as const };
    }
    if (current.status === 'revoked') {
      return { kind: 'revoked' as const, intent: current };
    }
    if (current.status !== 'saved') {
      return { kind: 'not_saved' as const, status: current.status };
    }

    const bumped = await tx.knowledgeDepositIntent.update({
      where: { id: current.id },
      data: { verificationEpoch: { increment: 1 } },
      select: { verificationEpoch: true },
    });

    if (assetKind === 'faq') {
      if (!current.targetFaqId) {
        return { kind: 'asset_missing' as const, myEpoch: bumped.verificationEpoch };
      }
      const faq = await tx.knowledgeFaq.findUnique({
        where: { id: current.targetFaqId },
        select: {
          id: true,
          userId: true,
          knowledgeBaseId: true,
          enabled: true,
          reviewStatus: true,
          editRevision: true,
          question: true,
          answer: true,
          sourceDocumentVersion: true,
        },
      });
      if (!faq || faq.userId !== params.userId || faq.knowledgeBaseId !== params.knowledgeBaseId) {
        return { kind: 'asset_missing' as const, myEpoch: bumped.verificationEpoch };
      }
      const snapshot: FaqAssetSnapshot = {
        kind: 'faq',
        id: faq.id,
        enabled: faq.enabled,
        reviewStatus: faq.reviewStatus,
        editRevision: faq.editRevision,
        question: faq.question,
        answer: faq.answer,
        sourceDocumentVersion: faq.sourceDocumentVersion,
      };
      return { kind: 'ready' as const, myEpoch: bumped.verificationEpoch, snapshot };
    }

    if (!current.targetDocumentId) {
      return { kind: 'asset_missing' as const, myEpoch: bumped.verificationEpoch };
    }
    const doc = await tx.document.findUnique({
      where: { id: current.targetDocumentId },
      select: {
        id: true,
        userId: true,
        knowledgeBaseId: true,
        name: true,
        version: true,
        servingVersion: true,
        editRevision: true,
        deletedAt: true,
      },
    });
    if (
      !doc ||
      doc.deletedAt !== null ||
      doc.userId !== params.userId ||
      doc.knowledgeBaseId !== params.knowledgeBaseId
    ) {
      return { kind: 'asset_missing' as const, myEpoch: bumped.verificationEpoch };
    }

    const expectedChunkVersion = doc.servingVersion ?? doc.version;
    const chunks = await tx.documentChunk.findMany({
      where: {
        documentId: doc.id,
        documentVersion: expectedChunkVersion,
      },
      orderBy: { chunkIndex: 'asc' },
      take: 20,
      select: { content: true },
    });

    const snapshot: ArtifactAssetSnapshot = {
      kind: 'artifact',
      id: doc.id,
      name: doc.name,
      version: doc.version,
      servingVersion: doc.servingVersion,
      editRevision: doc.editRevision,
      content: chunks.map((c) => c.content).join('\n'),
    };
    return { kind: 'ready' as const, myEpoch: bumped.verificationEpoch, snapshot };
  });

  if (epochResult.kind === 'not_found') {
    throw new DepositVerificationNotFoundError();
  }
  if (epochResult.kind === 'revoked') {
    return {
      intentId: epochResult.intent.id,
      knowledgeBaseId: epochResult.intent.knowledgeBaseId,
      assetKind,
      status: 'revoked',
      revoked: true,
      verificationStatus: normalizeVerificationStatus(epochResult.intent.verificationStatus),
      verificationLabel: '已撤销',
      reasonCode: 'revoked',
      reason: '该入库记录已撤销，不再执行核验。',
      verificationDurationMs: 0,
      verificationEpoch: epochResult.intent.verificationEpoch,
      discardedStale: false,
      targetFaqId: epochResult.intent.targetFaqId,
      targetDocumentId: epochResult.intent.targetDocumentId,
      targetUrl,
    };
  }
  if (epochResult.kind === 'not_saved') {
    throw new DepositVerificationConflictError(
      '该入库记录当前状态不允许核验。',
      epochResult.status === 'processing' ? 'DEPOSIT_IN_PROGRESS' : 'DEPOSIT_NOT_SAVED'
    );
  }
  if (epochResult.kind === 'asset_missing') {
    return {
      intentId: initialIntent.id,
      knowledgeBaseId: initialIntent.knowledgeBaseId,
      assetKind,
      status: 'saved',
      revoked: false,
      verificationStatus: 'verification_failed',
      verificationLabel: '核验失败',
      reasonCode: 'asset_missing',
      reason: '对应的知识库条目已删除或不存在，无法继续核验。',
      verificationDurationMs: 0,
      verificationEpoch: epochResult.myEpoch,
      discardedStale: false,
      targetFaqId: initialIntent.targetFaqId,
      targetDocumentId: initialIntent.targetDocumentId,
      targetUrl,
    };
  }

  const { myEpoch, snapshot } = epochResult;

  // 3. 构造不含预期答案的可核对问题
  const queryPlan =
    snapshot.kind === 'faq'
      ? buildDepositVerificationQuery({
          assetKind: 'faq',
          question: snapshot.question,
          answer: snapshot.answer,
          customQuery: params.customQuery,
          expectedFact: params.expectedFact,
        })
      : buildDepositVerificationQuery({
          assetKind: 'artifact',
          title: snapshot.name,
          content: snapshot.content,
          customQuery: params.customQuery,
          expectedFact: params.expectedFact,
        });

  if (queryPlan.status !== 'ready') {
    const failedEvaluation: DepositVerificationEvaluation = {
      verificationStatus: 'verification_failed',
      reasonCode: queryPlan.status,
      reason: queryPlan.reason,
    };
    const cas = await commitVerificationResultWithCas({
      intentId: initialIntent.id,
      userId: params.userId,
      knowledgeBaseId: initialIntent.knowledgeBaseId,
      myEpoch,
      snapshot,
      evaluation: failedEvaluation,
    });
    return {
      intentId: initialIntent.id,
      knowledgeBaseId: initialIntent.knowledgeBaseId,
      assetKind,
      status: cas.currentStatus,
      revoked: cas.currentStatus === 'revoked',
      verificationStatus: cas.currentVerificationStatus,
      verificationLabel: cas.discardedStale
        ? '结果已过期'
        : mapVerificationLabel(cas.currentVerificationStatus),
      reasonCode: cas.discardedStale ? 'stale_discarded' : failedEvaluation.reasonCode,
      reason: cas.discardedStale ? cas.currentReason || '过期核验结果已丢弃。' : failedEvaluation.reason,
      verificationDurationMs: 0,
      verificationEpoch: cas.currentEpoch,
      discardedStale: cas.discardedStale,
      targetFaqId: initialIntent.targetFaqId,
      targetDocumentId: initialIntent.targetDocumentId,
      targetUrl,
    };
  }

  // 4. 调用统一分库检索（严禁传 documentId/documentVersion，固定 isDebugQuery: true）
  const verifyStart = performance.now();
  let evaluation: DepositVerificationEvaluation;
  try {
    const retrieval = await executeScoped({
      userId: params.userId,
      knowledgeBaseIds: [initialIntent.knowledgeBaseId],
      query: queryPlan.query,
      topK: 8,
      includeFaqs: true,
      isDebugQuery: true,
    });
    const kbFact = retrieval.perKnowledgeBase[0];

    if (snapshot.kind === 'faq') {
      evaluation = evaluateFaqVerificationResult({
        query: queryPlan.query,
        targetFaqId: snapshot.id,
        expectedAnswer: snapshot.answer,
        expectedFact: queryPlan.expectedFact,
        expectedSourceDocumentVersion: snapshot.sourceDocumentVersion,
        overallStatus: retrieval.overallStatus,
        eligibleFaqs: retrieval.eligibleFaqs,
        chunks: retrieval.chunks,
        errorReason: kbFact?.errorReason,
        faqErrorReason: kbFact?.faqErrorReason,
      });
    } else {
      const expectedVersion = snapshot.servingVersion ?? snapshot.version;
      evaluation = evaluateArtifactVerificationResult({
        query: queryPlan.query,
        targetDocumentId: snapshot.id,
        expectedVersion,
        expectedTitle: snapshot.name,
        expectedFact: queryPlan.expectedFact,
        overallStatus: retrieval.overallStatus,
        chunks: retrieval.chunks,
        errorReason: kbFact?.errorReason,
        chunkErrorReason: kbFact?.chunkErrorReason,
      });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '检索服务异常';
    evaluation = {
      verificationStatus: 'verification_failed',
      reasonCode: 'query_failed',
      reason: `核验查询失败（${msg}），已保存条目仍保留，请稍后重试核验。`,
    };
  }
  const verificationDurationMs = Math.max(0, Math.round(performance.now() - verifyStart));

  // 5. CAS 防过期写回
  const cas = await commitVerificationResultWithCas({
    intentId: initialIntent.id,
    userId: params.userId,
    knowledgeBaseId: initialIntent.knowledgeBaseId,
    myEpoch,
    snapshot,
    evaluation,
  });

  return {
    intentId: initialIntent.id,
    knowledgeBaseId: initialIntent.knowledgeBaseId,
    assetKind,
    status: cas.currentStatus,
    revoked: cas.currentStatus === 'revoked',
    verificationStatus: cas.currentVerificationStatus,
    verificationLabel: cas.discardedStale
      ? '结果已过期'
      : mapVerificationLabel(cas.currentVerificationStatus),
    reasonCode: cas.discardedStale ? 'stale_discarded' : evaluation.reasonCode,
    reason: cas.discardedStale ? cas.currentReason || '过期核验结果已丢弃。' : evaluation.reason,
    queryUsed: queryPlan.query,
    expectedFact: queryPlan.expectedFact,
    verificationDurationMs,
    verificationEpoch: cas.currentEpoch,
    discardedStale: cas.discardedStale,
    targetFaqId: initialIntent.targetFaqId,
    targetDocumentId: initialIntent.targetDocumentId,
    targetUrl,
    ...(evaluation.matchedId ? { matchedId: evaluation.matchedId } : {}),
    ...(evaluation.matchedVersion !== undefined
      ? { matchedVersion: evaluation.matchedVersion }
      : {}),
    ...(evaluation.conflictSummary ? { conflictSummary: evaluation.conflictSummary } : {}),
  };
}
