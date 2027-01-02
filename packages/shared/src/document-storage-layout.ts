/**
 * 文档存储布局纯契约 (ADR-0053, C7)
 *
 * 唯一拥有四类现有物理 key 构造、SourceFormat 派生、parsedContentKey 派生
 * 与“是否需要衍生正文”的共享规则。本模块不得依赖数据库、对象存储、
 * Node SDK、Buffer 或环境变量；时间戳与随机 token 一律由调用方传入。
 */

/** 源资产格式运行时清单：类型由元组派生，新增格式只改这一处 */
export const SOURCE_FORMATS = ['pdf', 'md', 'txt', 'docx', 'xlsx', 'csv', 'unknown'] as const;

/** 允许文章配图持久化转存的扩展名与对应 MIME 映射 */
export const ALLOWED_DOCUMENT_ASSET_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif'] as const;
export type DocumentAssetExt = (typeof ALLOWED_DOCUMENT_ASSET_EXTS)[number];

/** 同源认证图片读取接口前缀 */
export const DOCUMENT_ASSET_ROUTE_PREFIX = '/api/knowledge-bases/assets?key=';

/** 源资产格式：与 Document.sourceType（来源渠道）和 RenderMode（渲染方式）相互独立 */
export type SourceFormat = (typeof SOURCE_FORMATS)[number];

/** SourceFormat 派生的最小文档事实 */
export interface DocumentSourceFormatFacts {
  /** 文档来源类型（Document.sourceType）；无法识别时按 file-like 处理 */
  sourceType: string;
  /** 对象存储定位（Document.storageKey），格式只从这里派生 */
  storageKey: string;
}

/** file 源资产 key 的构造事实 */
export interface FileStorageKeyFacts {
  userId: string;
  documentId: string;
  version: number;
  safeFileName: string;
  /** 每次写入尝试的隔离令牌（可选）；非空时插入版本目录与文件名之间，空串或不传保持原格式 */
  attemptToken?: string;
}

/** URL / Artifact 源资产 key 的构造事实；时间与随机段由调用方提供 */
export interface TimestampedStorageKeyFacts {
  userId: string;
  timestamp: number;
  randomToken: string;
}

const EXTENSION_SOURCE_FORMATS: Readonly<Record<string, SourceFormat>> = {
  '.pdf': 'pdf',
  '.md': 'md',
  // Markdown 的历史扩展名归一为 md
  '.markdown': 'md',
  '.txt': 'txt',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.csv': 'csv',
};

/** 取 key 的文件名段（不含目录） */
function basename(storageKey: string): string {
  const segments = storageKey.split('/');
  return segments[segments.length - 1] ?? '';
}

/**
 * 从 storageKey 文件名段的扩展名派生格式；大小写不敏感，无法识别时为 unknown。
 * 绝不读取 Document.name 或展示标题。
 */
function deriveFileLikeSourceFormat(storageKey: string): SourceFormat {
  const fileName = basename(storageKey);
  const lastDotIndex = fileName.lastIndexOf('.');
  if (lastDotIndex <= 0) {
    return 'unknown';
  }
  const extension = fileName.slice(lastDotIndex).toLowerCase();
  return EXTENSION_SOURCE_FORMATS[extension] ?? 'unknown';
}

/**
 * 派生源资产格式：URL 与对话产物的源资产是归一化 Markdown；
 * 其余来源按 file-like 从 storageKey 扩展名派生，不做 Markdown 默认。
 */
export function deriveSourceFormat(facts: DocumentSourceFormatFacts): SourceFormat {
  const sourceType = facts.sourceType.toLowerCase();
  if (sourceType === 'url' || sourceType === 'chat_artifact') {
    return 'md';
  }
  return deriveFileLikeSourceFormat(facts.storageKey);
}

/** 尝试令牌只允许纯字母数字，杜绝路径分隔符、点号与路径穿越 */
const ATTEMPT_TOKEN_PATTERN = /^[a-zA-Z0-9]+$/;

/**
 * 构造 file 源资产 key：
 * - 传入非空 attemptToken 时：docs/{userId}/{documentId}/v{version}/{attemptToken}/{safeFileName}
 * - 不传或空串时保持存量格式：docs/{userId}/{documentId}/v{version}/{safeFileName}
 */
export function buildFileStorageKey(facts: FileStorageKeyFacts): string {
  const { attemptToken } = facts;
  if (attemptToken) {
    if (!ATTEMPT_TOKEN_PATTERN.test(attemptToken)) {
      throw new Error(`非法 attemptToken（仅允许纯字母数字）: ${attemptToken}`);
    }
    return `docs/${facts.userId}/${facts.documentId}/v${facts.version}/${attemptToken}/${facts.safeFileName}`;
  }
  return `docs/${facts.userId}/${facts.documentId}/v${facts.version}/${facts.safeFileName}`;
}

/** 构造 URL 源资产 key：docs/{userId}/url-{timestamp}-{random}/v1/content.md */
export function buildUrlStorageKey(facts: TimestampedStorageKeyFacts): string {
  return `docs/${facts.userId}/url-${facts.timestamp}-${facts.randomToken}/v1/content.md`;
}

/** 构造 Artifact 源资产 key：docs/{userId}/artifact-{timestamp}-{random}/v1/content.md */
export function buildArtifactStorageKey(facts: TimestampedStorageKeyFacts): string {
  return `docs/${facts.userId}/artifact-${facts.timestamp}-${facts.randomToken}/v1/content.md`;
}

/** 构造飞书产出 Markdown 源资产 key：docs/{userId}/feishu-md-{timestamp}-{random}/v1/content.md */
export function buildFeishuMarkdownStorageKey(facts: TimestampedStorageKeyFacts): string {
  return `docs/${facts.userId}/feishu-md-${facts.timestamp}-${facts.randomToken}/v1/content.md`;
}

/**
 * 该 SourceFormat 是否需要额外写入衍生 Markdown 正文。
 * 当前只有 DOCX/XLSX/CSV 为真；MD/TXT 的 parsedContentKey 仍无条件派生，
 * 但它只是缓存位置，不表示需要或存在衍生对象。
 * 用完整记录承载策略：新增 SourceFormat 时漏写条目会直接编译失败。
 */
const REQUIRES_DERIVED_CONTENT: Readonly<Record<SourceFormat, boolean>> = {
  pdf: false,
  md: false,
  txt: false,
  docx: true,
  xlsx: true,
  csv: true,
  unknown: false,
};

export function requiresDerivedContent(sourceFormat: SourceFormat): boolean {
  return REQUIRES_DERIVED_CONTENT[sourceFormat];
}

/**
 * 由存储定位派生提纯内容键（去掉尾段文件名，固定替换为 content.md）。
 * 该键只表示衍生缓存位置，不承诺对象存在，也不表示该格式应读取衍生件。
 */
export function deriveParsedContentKey(storageKey: string): string {
  return storageKey.replace(/\/[^/]+$/, '/content.md');
}

/** 由文档主存储键派生配图资源目录前缀（尾段替换为 assets/） */
export function deriveAssetDirPrefix(storageKey: string): string {
  if (!storageKey || !storageKey.includes('/')) {
    return 'assets/';
  }
  return storageKey.replace(/\/[^/]+$/, '/assets/');
}

/** 构造文档内转存配图的对象存储键：{docDir}/assets/{safeFileName} */
export function buildDocumentImageAssetKey(storageKey: string, fileName: string): string {
  if (!/^[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(fileName) || fileName.includes('..')) {
    throw new Error(`非法文档配图文件名: ${fileName}`);
  }
  return `${deriveAssetDirPrefix(storageKey)}${fileName}`;
}

/** 构造受认证保护的同源图片访问地址 */
export function buildDocumentAssetApiUrl(assetKey: string): string {
  return `${DOCUMENT_ASSET_ROUTE_PREFIX}${encodeURIComponent(assetKey)}`;
}

/** 校验并解析前端传入的文档配图资产 key，防止跨用户越权与路径穿越 */
export function parseOwnedDocumentAssetKey(
  rawKey: string | null | undefined,
  expectedUserId: string
): { ok: true; key: string; ext: DocumentAssetExt } | { ok: false } {
  if (!rawKey || !expectedUserId) {
    return { ok: false };
  }
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) {
    return { ok: false };
  }
  const match = trimmed.match(
    /^docs\/([^/]+)\/([^/]+)\/v\d+\/(?:[a-zA-Z0-9]+\/)?assets\/([a-zA-Z0-9_.-]+\.(jpg|jpeg|png|webp|gif))$/i
  );
  if (!match) {
    return { ok: false };
  }
  const ownerId = match[1];
  const extRaw = match[4]?.toLowerCase() as DocumentAssetExt | undefined;
  if (!ownerId || ownerId !== expectedUserId || !extRaw) {
    return { ok: false };
  }
  return {
    ok: true,
    key: trimmed,
    ext: extRaw,
  };
}

/** 从 Document.metadata 中安全提取受当前用户归属约束的所有派生资产键 */
export function extractDocumentAssetKeysFromMetadata(
  metadata: unknown,
  expectedUserId?: string
): string[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return [];
  }
  const record = metadata as Record<string, unknown>;
  const candidates: string[] = [];

  if (Array.isArray(record.storedAssetKeys)) {
    for (const item of record.storedAssetKeys) {
      if (typeof item === 'string') {
        candidates.push(item);
      }
    }
  }
  if (typeof record.originalImageStorageKey === 'string') {
    candidates.push(record.originalImageStorageKey);
  }

  const keys: string[] = [];
  const requiredPrefix = expectedUserId ? `docs/${expectedUserId}/` : 'docs/';
  for (const raw of candidates) {
    const key = raw.trim();
    if (!key || key.includes('..') || key.includes('\\')) continue;
    if (!key.startsWith(requiredPrefix)) continue;
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

/** 统一收集单篇文档待清理的对象存储全量键（源资产 + 衍生正文 + 转存配图） */
export function collectDocumentStorageKeys(doc: {
  userId?: string;
  sourceType: string;
  storageKey: string;
  metadata?: unknown;
}): string[] {
  const keys = new Set<string>();
  const primaryKey = typeof doc.storageKey === 'string' ? doc.storageKey.trim() : '';
  if (primaryKey) {
    keys.add(primaryKey);
    const sourceFormat = deriveSourceFormat({
      sourceType: doc.sourceType,
      storageKey: primaryKey,
    });
    if (requiresDerivedContent(sourceFormat)) {
      keys.add(deriveParsedContentKey(primaryKey));
    }
  }

  for (const assetKey of extractDocumentAssetKeysFromMetadata(doc.metadata, doc.userId)) {
    keys.add(assetKey);
  }

  return [...keys];
}
