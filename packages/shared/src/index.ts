// ============================================
// 客户端 + 服务端通用模块
// ============================================
export * from './types';
export * from './schemas';
export * from './constants';
export * from './file-validation';
export * from './chat-stream-contract';
export * from './chat-wire-contract';
export * from './artifact-stream-extractor';
export * from './artifact-version-engine';
export * from './artifact-context';
export * from './agent-tools';
export * from './agent-plan';
export * from './capability-pack';
export * from './usage-normalize';
export * from './token-estimate';
export * from './model-json';
export * from './rag-config';
export * from './rag-cutover-policy';
// DocumentStorageLayout 纯契约；deriveParsedContentKey 与 C1 转出口为同一定义
export {
  ALLOWED_DOCUMENT_ASSET_EXTS,
  buildArtifactStorageKey,
  buildDocumentAssetApiUrl,
  buildDocumentImageAssetKey,
  buildFeishuMarkdownStorageKey,
  buildFileStorageKey,
  buildUrlStorageKey,
  collectDocumentStorageKeys,
  deriveAssetDirPrefix,
  deriveParsedContentKey,
  deriveSourceFormat,
  DOCUMENT_ASSET_ROUTE_PREFIX,
  extractDocumentAssetKeysFromMetadata,
  parseOwnedDocumentAssetKey,
  requiresDerivedContent,
  SOURCE_FORMATS,
  type DocumentAssetExt,
  type DocumentSourceFormatFacts,
  type FileStorageKeyFacts,
  type SourceFormat,
  type TimestampedStorageKeyFacts,
} from './document-storage-layout';
// 文档生命周期状态与投递阶段纯契约：四态兼容、五态投递阶段、双版本状态与边界守卫
export {
  DOCUMENT_STATUSES,
  DOCUMENT_DELIVERY_STAGES,
  DOCUMENT_VERSION_STATUSES,
  isDocumentStatus,
  isDocumentDeliveryStage,
  isDocumentVersionStatus,
  deriveDocumentDeliveryStage,
  isDocumentSearchable,
  isDocumentInFlightStage,
  formatDocumentDeliveryLabel,
  formatDocumentVersionSummary,
  type DocumentStatus,
  type DocumentDeliveryStage,
  type DocumentVersionStatus,
  type DocumentDeliveryLabelOptions,
  type DocumentVersionSummaryOptions,
} from './document-status';
export * from './rag-outline';
export * from './rag-retrieval';
export * from './rag-scoped-retrieval';
export * from './rag-chunk-metadata';
export * from './security/url-guard';
export * from './channels';

// ============================================
// 注意: 仅以下模块依赖 Node.js / ioredis，只限服务端使用
// 请从 '@repo/shared/server' 导入
// ============================================
// - rate-limit (纯契约类：RateLimiter / QuotaManager，构造注入 Redis)
// - redis-config (连接选项解析)
//
// 有状态 Redis 运行时已迁至 '@repo/redis'（单例连接 / 限流工厂 / 心跳）
