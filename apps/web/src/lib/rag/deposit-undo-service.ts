/**
 * 确认入库原子撤销编排服务（工单 26 / ADR-0107）
 *
 * 职责：
 * 1. 调用数据库事务原语 undoKnowledgeDepositIntent 执行原子条件校验与撤销；
 * 2. 文档撤销后安全触发持久化存储回收队列（失败仅记录退避日志，绝不阻断或恢复可见性）；
 * 3. 为人工修改或换版受阻场景构造规范的知识库深链 manageUrl，供原对话直接跳转处理。
 */

import { undoKnowledgeDepositIntent, type DepositAssetKind } from '@repo/db';
import { drainPendingReclaimTasksSafe } from '@/lib/rag/storage-reclaim';

/** 受阻时的资产变更详情（严格对齐跨线共享 HTTP 契约） */
export interface DepositUndoModifiedDetails {
  assetKind: DepositAssetKind;
  knowledgeBaseId: string;
  targetFaqId: string | null;
  targetDocumentId: string | null;
  initialVersion: number;
  currentVersion: number | null;
  initialEditRevision: number;
  currentEditRevision: number | null;
  manageUrl: string;
}

/** 入库记录不存在或跨用户越权错误（HTTP 404） */
export class DepositUndoNotFoundError extends Error {
  constructor(message = '未找到可撤销的入库记录') {
    super(message);
    this.name = 'DepositUndoNotFoundError';
  }
}

/** 入库资产已被人工修改或换版错误（HTTP 409） */
export class DepositUndoModifiedError extends Error {
  public readonly code = 'DEPOSIT_ASSET_MODIFIED' as const;

  constructor(
    message: string,
    public readonly details: DepositUndoModifiedDetails
  ) {
    super(message);
    this.name = 'DepositUndoModifiedError';
  }
}

/** 入库操作仍在处理中错误（HTTP 409） */
export class DepositUndoInProgressError extends Error {
  public readonly code = 'DEPOSIT_IN_PROGRESS' as const;

  constructor(message = '该入库操作仍在处理中，请稍后再试') {
    super(message);
    this.name = 'DepositUndoInProgressError';
  }
}

/** 入库记录尚未保存完成错误（HTTP 409） */
export class DepositUndoNotSavedError extends Error {
  public readonly code = 'DEPOSIT_NOT_SAVED' as const;

  constructor(message = '该入库记录尚未完成保存，无法撤销') {
    super(message);
    this.name = 'DepositUndoNotSavedError';
  }
}

/** 构造知识库资产管理深链 */
export function buildDepositManageUrl(params: {
  assetKind: DepositAssetKind;
  knowledgeBaseId: string;
  targetFaqId: string | null;
  targetDocumentId: string | null;
  conversationId?: string | null;
}): string {
  const query = new URLSearchParams();
  query.set('kbId', params.knowledgeBaseId);

  if (params.assetKind === 'faq') {
    query.set('tab', 'faqs');
    if (params.targetFaqId) {
      query.set('faqId', params.targetFaqId);
    }
  } else if (params.targetDocumentId) {
    query.set('docId', params.targetDocumentId);
  }

  query.set('fromChat', '1');

  const trimmedConvId = params.conversationId?.trim();
  if (trimmedConvId) {
    query.set('conversationId', trimmedConvId);
  }

  return `/knowledge?${query.toString()}`;
}

export interface UndoKnowledgeDepositParams {
  userId: string;
  knowledgeBaseId: string;
  intentId: string;
  conversationId?: string | null;
  nowFn?: () => Date;
}

export interface UndoKnowledgeDepositOutput {
  message: string;
  data: {
    outcome: 'revoked' | 'already_revoked' | 'already_deleted';
    alreadyRevoked: boolean;
    assetKind: DepositAssetKind;
    intentId: string;
    knowledgeBaseId: string;
    targetFaqId: string | null;
    targetDocumentId: string | null;
    revokedAt: string | null;
  };
}

/**
 * 执行入库原子撤销并按需触发存储回收。
 */
export async function undoKnowledgeDeposit(
  params: UndoKnowledgeDepositParams
): Promise<UndoKnowledgeDepositOutput> {
  const result = await undoKnowledgeDepositIntent({
    intentId: params.intentId,
    userId: params.userId,
    knowledgeBaseId: params.knowledgeBaseId,
    now: params.nowFn?.(),
  });

  if (result.status === 'not_found') {
    throw new DepositUndoNotFoundError();
  }

  if (result.status === 'in_progress') {
    throw new DepositUndoInProgressError();
  }

  if (result.status === 'not_saved') {
    throw new DepositUndoNotSavedError();
  }

  if (result.status === 'modified') {
    const manageUrl = buildDepositManageUrl({
      assetKind: result.assetKind,
      knowledgeBaseId: result.knowledgeBaseId,
      targetFaqId: result.targetFaqId,
      targetDocumentId: result.targetDocumentId,
      conversationId: params.conversationId,
    });
    throw new DepositUndoModifiedError(result.reason, {
      assetKind: result.assetKind,
      knowledgeBaseId: result.knowledgeBaseId,
      targetFaqId: result.targetFaqId,
      targetDocumentId: result.targetDocumentId,
      initialVersion: result.initialVersion,
      currentVersion: result.currentVersion,
      initialEditRevision: result.initialEditRevision,
      currentEditRevision: result.currentEditRevision,
      manageUrl,
    });
  }

  if (result.status === 'revoked' && result.reclaimTaskIds.length > 0) {
    await drainPendingReclaimTasksSafe({
      userId: params.userId,
      taskIds: result.reclaimTaskIds,
      logTag: 'deposit-undo-service',
    });
  }

  const assetKind = result.intent.assetKind === 'artifact' ? 'artifact' : 'faq';
  const assetLabel = assetKind === 'faq' ? '问答对' : '文档';
  let message = `已撤销本次入库，该${assetLabel}已退出检索`;
  if (result.status === 'already_revoked') {
    message = `该入库记录已撤销，无需重复操作`;
  } else if (result.status === 'already_deleted') {
    message = `目标${assetLabel}已不存在，本次入库记录已标记为撤销`;
  }

  return {
    message,
    data: {
      outcome: result.status,
      alreadyRevoked: result.status === 'already_revoked',
      assetKind,
      intentId: result.intent.id,
      knowledgeBaseId: result.intent.knowledgeBaseId,
      targetFaqId: result.intent.targetFaqId,
      targetDocumentId: result.intent.targetDocumentId,
      revokedAt: result.intent.revokedAt ? result.intent.revokedAt.toISOString() : null,
    },
  };
}
