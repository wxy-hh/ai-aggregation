import { evaluateKnowledgeSourceAvailability } from '@repo/db';
import { logger } from '@repo/logger';
import type { CitationAnchor } from '@repo/shared';
import { createAgentResumeHandler } from '../../_lib/agent-resume';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createAgentResumeHandler({
  resolveSourceAvailability: async (userId: string, anchor: CitationAnchor) => {
    try {
      const availability = await evaluateKnowledgeSourceAvailability({
        userId,
        knowledgeBaseId: anchor.knowledgeBaseId ?? null, // qa-mutate-ignore: 非空库 ID 或 null/undefined，?? 与 || 等价
        documentId: anchor.documentId,
        documentVersion: anchor.documentVersion,
      });
      return availability === 'available';
    } catch (error) {
      logger.warn('重挂来源存活性核验失败，按安全优先策略暂不重放该引用', {
        userId,
        documentId: anchor.documentId,
        documentVersion: anchor.documentVersion,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  },
});
