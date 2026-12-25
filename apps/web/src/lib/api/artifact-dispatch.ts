/**
 * Artifact 一键直发客户端 API 封装（T4 / ADR-0100 决策 5）
 */

import { authFetch } from './client';
import type { ArtifactDispatchInput } from '@/schemas/artifact-dispatch.schema';

export interface ArtifactDispatchResponseData {
  targetKind: 'webhook' | 'connector';
  targetId: string;
  targetName: string;
  summary: string;
  statusCode: number | null;
  truncated: boolean;
  url?: string;
  warnings?: string[];
}

/** 发起无状态 Artifact 一键直发 */
export async function dispatchArtifactToTool(
  dto: ArtifactDispatchInput
): Promise<ArtifactDispatchResponseData> {
  const response = await authFetch('/api/artifacts/dispatch', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
  if (response.status === 429) {
    throw new Error('发送过于频繁，请稍后再试');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const fieldErrors = payload?.details?.errors as Record<string, string[]> | undefined;
    const firstFieldMsg = fieldErrors
      ? Object.values(fieldErrors)
          .flat()
          .find((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined;
    throw new Error(firstFieldMsg || payload?.error || '发送产物失败，请稍后重试');
  }
  return payload.data;
}
