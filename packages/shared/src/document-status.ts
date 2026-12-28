/**
 * 文档生命周期状态与投递阶段纯契约 (ADR-0053, C7 / ADR-0108)
 *
 * 1. 保留 Document.status 四态向后兼容（pending / processing / ready / failed）；
 * 2. 新增 DocumentDeliveryStage 五态投递阶段（received / queued / processing / ready / failed），
 *    区分「已接收，等待投递」与「已排队」，确保确认入队前不显示「已排队」、构建完成前不显示「已可检索」。
 */

/** 文档生命周期四态，顺序与状态机推进一致 */
export const DOCUMENT_STATUSES = ['pending', 'processing', 'ready', 'failed'] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** 运行时收窄：只有四态字符串才进入领域逻辑 */
export function isDocumentStatus(value: unknown): value is DocumentStatus {
  return typeof value === 'string' && (DOCUMENT_STATUSES as readonly string[]).includes(value);
}

/** 文档投递阶段五态，顺序与接收 -> 排队 -> 处理 -> 就绪/失败一致 */
export const DOCUMENT_DELIVERY_STAGES = [
  'received',
  'queued',
  'processing',
  'ready',
  'failed',
] as const;

export type DocumentDeliveryStage = (typeof DOCUMENT_DELIVERY_STAGES)[number];

/** 运行时收窄：只有五态投递阶段字符串才被视为合法 */
export function isDocumentDeliveryStage(value: unknown): value is DocumentDeliveryStage {
  return (
    typeof value === 'string' &&
    (DOCUMENT_DELIVERY_STAGES as readonly string[]).includes(value)
  );
}

/**
 * 综合 Document.status 与关联投递意图阶段，派生对外展示与判断使用的投递阶段。
 * 规则：若提供了合法的 intentStage 则以其为准；否则按旧四态向后兼容映射，未知值回退为 received。
 */
export function deriveDocumentDeliveryStage(
  status: string,
  intentStage?: string | null
): DocumentDeliveryStage {
  if (isDocumentDeliveryStage(intentStage)) {
    return intentStage;
  }
  switch (status) {
    case 'ready':
      return 'ready';
    case 'processing':
      return 'processing';
    case 'failed':
      return 'failed';
    case 'pending':
    default:
      return 'received';
  }
}

/** 仅当投递阶段为 ready 时才允许对外声明「已可检索」 */
export function isDocumentSearchable(stage: DocumentDeliveryStage): boolean {
  return stage === 'ready';
}

/** 是否为需要持续轮询的非终态在途阶段 */
export function isDocumentInFlightStage(stage: DocumentDeliveryStage): boolean {
  return stage === 'received' || stage === 'queued' || stage === 'processing';
}

export interface DocumentDeliveryLabelOptions {
  /** 是否为不可重试的致命文件错误（坏文件、不支持格式、空内容等） */
  isFatal?: boolean;
  /** 已经历的尝试次数 */
  attemptCount?: number;
  /** 最大尝试次数 */
  maxAttempts?: number;
  /** 下一次计划重试时间（ISO 字符串或 Date） */
  nextRetryAt?: string | Date | null;
}

/**
 * 格式化文档投递阶段的简体中文用户文案。
 */
export function formatDocumentDeliveryLabel(
  stage: DocumentDeliveryStage,
  opts?: DocumentDeliveryLabelOptions
): string {
  switch (stage) {
    case 'received':
      return '已接收，等待投递';
    case 'queued':
      if (opts?.nextRetryAt && (opts.attemptCount ?? 0) > 0) {
        return '等待重试';
      }
      return '已排队';
    case 'processing':
      return '处理中';
    case 'ready':
      return '已可检索';
    case 'failed':
      return opts?.isFatal ? '文件异常，请修复' : '处理失败';
  }
}

/** 文档版本生命周期五态（ADR-0108：独立跟踪每一版的构建、服务与替代状态） */
export const DOCUMENT_VERSION_STATUSES = [
  'pending',
  'processing',
  'ready',
  'failed',
  'superseded',
] as const;

export type DocumentVersionStatus = (typeof DOCUMENT_VERSION_STATUSES)[number];

/** 运行时收窄：仅五态版本状态字符串为合法值 */
export function isDocumentVersionStatus(value: unknown): value is DocumentVersionStatus {
  return (
    typeof value === 'string' &&
    (DOCUMENT_VERSION_STATUSES as readonly string[]).includes(value)
  );
}

export interface DocumentVersionSummaryOptions {
  /** 最新提交版本（LatestDocumentVersion） */
  latestVersion: number;
  /** 当前检索版本（ServingDocumentVersion），首次构建完成前为 null */
  servingVersion: number | null;
  /** 最新版本的投递阶段 */
  deliveryStage: DocumentDeliveryStage;
  /** 是否为不可重试的致命文件错误 */
  isFatal?: boolean;
}

/**
 * 生成面向用户的双版本状态简体中文摘要，清晰区分首次构建、单版就绪与新版处理中/失败。
 */
export function formatDocumentVersionSummary(
  opts: DocumentVersionSummaryOptions
): string {
  const stageLabel = formatDocumentDeliveryLabel(opts.deliveryStage, {
    isFatal: opts.isFatal,
  });
  if (opts.servingVersion === null) {
    return `最新提交 v${opts.latestVersion}（${stageLabel}）`;
  }
  if (opts.servingVersion === opts.latestVersion) {
    return `当前检索 v${opts.servingVersion}`;
  }
  return `当前检索 v${opts.servingVersion} · 最新提交 v${opts.latestVersion}（${stageLabel}）`;
}
