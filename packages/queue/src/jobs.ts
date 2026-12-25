import type { QimenAnalyzeRequest, QimenSectionKey } from '@repo/shared';

export interface QimenBaseJobData {
  analysisId: string;
  userId?: string;
  input: QimenAnalyzeRequest;
  precomputedChart?: boolean;
  provider?: 'doubao' | 'deepseek';
}

export interface QimenSectionJobData {
  analysisId: string;
  userId?: string;
  /** 非管理员请求的额度幂等键；管理员任务不传该字段。 */
  billingRequestId?: string;
  sectionKey: QimenSectionKey;
  input: QimenAnalyzeRequest;
  provider?: 'doubao' | 'deepseek';
}
