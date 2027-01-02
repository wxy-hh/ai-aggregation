/**
 * 补查通道模式与目标库纯函数规划（ADR-0105：仅重试失败库或失败的正文查询）
 *
 * 前端 store 与诊断面板共用，避免「是否只补查正文」的判断两处漂移。
 */

import type { ChatStreamRetrievalResultEvent } from '@repo/shared';

export interface RetryChannelPlan {
  canRetry: boolean;
  retryMode: 'failed_kbs' | 'chunks_only';
  targetKbIds: string[];
}

/** 判断单个库是否存在正文通道失败 */
function hasChunkFailure(kb: ChatStreamRetrievalResultEvent['perKnowledgeBase'][number]): boolean {
  return (
    Boolean(kb.chunkErrorReason) ||
    kb.status === 'all_failed' ||
    kb.status === 'partial_failed'
  );
}



export function resolveRetryChannelPlan(
  retrievalResult: ChatStreamRetrievalResultEvent,
  overrideMode?: 'failed_kbs' | 'chunks_only'
): RetryChannelPlan {
  const failedKbs = retrievalResult.perKnowledgeBase.filter(
    (kb) => hasChunkFailure(kb) || Boolean(kb.faqErrorReason) || kb.status === 'scope_invalid'
  );
  const failedKbIds = Array.from(new Set(failedKbs.map((kb) => kb.knowledgeBaseId)));
  const isVerificationIncomplete =
    retrievalResult.faqVerificationStatus === 'verification_incomplete';

  if (failedKbIds.length === 0 && !isVerificationIncomplete) {
    return { canRetry: false, retryMode: 'failed_kbs', targetKbIds: [] };
  }

  let retryMode: 'failed_kbs' | 'chunks_only';
  if (overrideMode) {
    retryMode = overrideMode;
  } else if (failedKbIds.length > 0) {
    // 所有失败库都仅正文通道失败时才默认只补查正文；否则按库补查
    retryMode = failedKbs.every(
        (kb) =>
          Boolean(kb.chunkErrorReason) && !kb.faqErrorReason && kb.status !== 'all_failed' && kb.status !== 'scope_invalid'
      )
      ? 'chunks_only'
      : 'failed_kbs';
  } else {
    retryMode = 'chunks_only';
  }

  let targetKbIds: string[];
  if (failedKbIds.length > 0) {
    targetKbIds = failedKbIds;
  } else {
    targetKbIds = Array.from(
      new Set([
        ...retrievalResult.actualKnowledgeBases.map((kb) => kb.id),
        ...retrievalResult.requestedKnowledgeBaseIds,
      ])
    );
  }

  return {
    canRetry: targetKbIds.length > 0,
    retryMode,
    targetKbIds,
  };
}
