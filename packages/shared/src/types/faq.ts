/**
 * 知识库标准问答对 (FAQ) 领域契约与类型定义 (ADR-0027 / 工单 07)
 */

export type KnowledgeFaqReviewStatus = 'approved' | 'pending_review';

export interface KnowledgeFaqQuestionItem {
  id: string;
  faqId: string;
  questionText: string;
  isPrimary: boolean;
  createdAt: string;
}

export interface KnowledgeFaqItem {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  question: string;
  answer: string;
  enabled: boolean;
  hitCount: number;
  similarQuestions?: string[];
  reviewStatus?: KnowledgeFaqReviewStatus;
  reviewReason?: string | null;
  isIndependent?: boolean;
  sourceDocumentId?: string | null;
  sourceDocumentVersion?: number | null;
  sourceKnowledgeBaseId?: string | null;
  editRevision?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateFaqInput {
  question: string;
  answer: string;
  similarQuestions?: string[];
  enabled?: boolean;
}

export interface UpdateFaqInput {
  question?: string;
  answer?: string;
  similarQuestions?: string[];
  enabled?: boolean;
}

export interface FaqImportResult {
  total: number;
  successCount: number;
  failureCount: number;
  errors: Array<{ line: number; message: string }>;
}
