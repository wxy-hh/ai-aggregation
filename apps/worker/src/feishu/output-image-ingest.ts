/**
 * 飞书产出配图入库（ADR-0097）
 *
 * 取图只走飞书消息资源接口（卡片消息 ID + image_key）：与用户在卡片上看到的图同源，
 * 卡片还在、图就取得回来，不依赖上游链接寿命（ADR-0097 决策 2）。
 *
 * 图注取生图提示词，不调用视觉模型（ADR-0097 决策 1）：提示词文本随正文进入切片，
 * 因而参与纯文本检索；资源上限沿用文章转存常量（ADR-0097 决策 5）。
 */

import { createHash } from 'node:crypto';
import {
  buildDocumentAssetApiUrl,
  buildDocumentImageAssetKey,
  type FeishuImageMeta,
} from '@repo/shared';
import type { StorageProvider } from '@repo/storage';
import type { FeishuBotApi } from './types';

/** 单篇最多入库的配图张数 */
const MAX_OUTPUT_IMAGES_PER_DOC = 12;
/** 单张配图体积上限（超出即跳过该张，不得静默入库半截文件） */
const MAX_OUTPUT_IMAGE_BYTES = 2 * 1024 * 1024;
/** 单篇配图总体积上限 */
const MAX_TOTAL_OUTPUT_IMAGE_BYTES = 8 * 1024 * 1024;
/** 取图并发数 */
const OUTPUT_IMAGE_CONCURRENCY = 3;
/** 单张取图超时 */
const OUTPUT_IMAGE_FETCH_TIMEOUT_MS = 15_000;
/** 单张取图最多尝试次数（首次 + 1 次重试） */
const OUTPUT_IMAGE_FETCH_ATTEMPTS = 2;
/** 小于该字节数的图片视为截断或错误页，不入库 */
const MIN_OUTPUT_IMAGE_BYTES = 256;
/** 图注最多保留的提示词字数 */
const MAX_OUTPUT_IMAGE_CAPTION_CHARS = 200;

export type OutputImageFormat = 'png' | 'jpg' | 'gif' | 'webp';

export interface FetchedOutputImage {
  image: FeishuImageMeta;
  buffer: Buffer;
  format: OutputImageFormat;
}

export interface StoreOutputImagesResult {
  /** 追加到正文末尾的配图小节（无配图时为空串） */
  markdownSection: string;
  /** 已写入对象存储的配图资产键 */
  storedAssetKeys: string[];
}

/** 仅凭魔数识别图片格式；不认 Content-Type 声明，避免把错误页当成图片入库 */
function detectOutputImageFormat(buffer: Buffer): OutputImageFormat | null {
  if (!buffer || buffer.length < MIN_OUTPUT_IMAGE_BYTES) return null;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'gif';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/** 取回单张配图字节；适配器无 signal，超时用竞态兜住 */
async function downloadImageBytes(
  api: FeishuBotApi,
  messageId: string,
  fileKey: string,
  timeoutMs: number
): Promise<Buffer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      api.downloadMessageResource(messageId, fileKey, 'image'),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('配图取回超时')), timeoutMs);
      }),
    ]);
    return result.buffer;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 取回产出配图字节（只落内存，不上传）
 *
 * 单张失败（接口报错、超时、非图片字节、超体积上限）跳过该张，其余照取。
 */
export async function fetchOutputImages(input: {
  images: FeishuImageMeta[];
  cardMessageId: string;
  api: FeishuBotApi;
  maxImages?: number;
  maxBytesPerImage?: number;
  timeoutMs?: number;
}): Promise<FetchedOutputImage[]> {
  const {
    images,
    cardMessageId,
    api,
    maxImages = MAX_OUTPUT_IMAGES_PER_DOC,
    maxBytesPerImage = MAX_OUTPUT_IMAGE_BYTES,
    timeoutMs = OUTPUT_IMAGE_FETCH_TIMEOUT_MS,
  } = input;

  const candidates = images
    .filter((image) => image.status === 'succeeded' && Boolean(image.feishuImgKey))
    .slice(0, maxImages);

  const fetched: FetchedOutputImage[] = [];
  for (let start = 0; start < candidates.length; start += OUTPUT_IMAGE_CONCURRENCY) {
    const batch = candidates.slice(start, start + OUTPUT_IMAGE_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (image): Promise<FetchedOutputImage | null> => {
        for (let attempt = 1; attempt <= OUTPUT_IMAGE_FETCH_ATTEMPTS; attempt += 1) {
          try {
            const buffer = await downloadImageBytes(api, cardMessageId, image.feishuImgKey!, timeoutMs);
            if (buffer.length > maxBytesPerImage) return null;
            const format = detectOutputImageFormat(buffer);
            if (!format) return null;
            return { image, buffer, format };
          } catch {
            if (attempt >= OUTPUT_IMAGE_FETCH_ATTEMPTS) return null;
          }
        }
        return null;
      })
    );
    for (const item of results) {
      if (item) fetched.push(item);
    }
  }
  return fetched;
}

/** 图注：生图提示词压成单行并截断 */
function buildOutputImageCaption(prompt: string): string {
  const flattened = (prompt ?? '').replace(/\s+/g, ' ').trim();
  if (flattened.length <= MAX_OUTPUT_IMAGE_CAPTION_CHARS) return flattened;
  return `${flattened.slice(0, MAX_OUTPUT_IMAGE_CAPTION_CHARS - 1)}…`;
}

/**
 * 把取回的配图转存到对象存储，并生成文末「配图」小节
 *
 * 资产键由文档主键派生（`<文档目录>/assets/img-<序号>-<哈希>.<扩展名>`），
 * 因此预览与撤回回收都复用既有的文档资产规则。
 */
export async function storeOutputImages(input: {
  fetched: FetchedOutputImage[];
  storageKey: string;
  storage: Pick<StorageProvider, 'upload'>;
  maxTotalBytes?: number;
}): Promise<StoreOutputImagesResult> {
  const { fetched, storageKey, storage, maxTotalBytes = MAX_TOTAL_OUTPUT_IMAGE_BYTES } = input;

  const storedAssetKeys: string[] = [];
  const lines: string[] = [];
  let totalBytes = 0;

  for (const item of fetched) {
    if (totalBytes + item.buffer.length > maxTotalBytes) continue;
    const hashPrefix = createHash('sha256').update(item.buffer).digest('hex').slice(0, 8);
    const fileName = `img-${storedAssetKeys.length + 1}-${hashPrefix}.${item.format}`;
    const assetKey = buildDocumentImageAssetKey(storageKey, fileName);
    try {
      await storage.upload(assetKey, item.buffer, `image/${item.format}`);
    } catch {
      continue;
    }
    storedAssetKeys.push(assetKey);
    totalBytes += item.buffer.length;
    lines.push(
      `![配图 ${storedAssetKeys.length}](${buildDocumentAssetApiUrl(assetKey)})`,
      `> 生图提示词：${buildOutputImageCaption(item.image.prompt ?? '')}`,
      ''
    );
  }

  if (storedAssetKeys.length === 0) {
    return { markdownSection: '', storedAssetKeys: [] };
  }
  return { markdownSection: `## 配图\n\n${lines.join('\n').trimEnd()}`, storedAssetKeys };
}
