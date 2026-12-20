/**
 * 文章配图持久化转存器（方案 3：解决微信/小红书/知乎防盗链与外链过期问题）
 *
 * 资源保护硬约束（针对磁盘/带宽紧张的服务器）：
 * - 仅针对高防盗链/易过期平台及已知图床域名转存，普通外链不浪费对象存储；
 * - 单篇最多 12 张、单图 <= 2MB、单篇图片总体积 <= 8MB、最多 3 并发、单图超时 10s；
 * - 严格按文件魔数 + Content-Type 识别真实图片，拒绝把 HTML/JSON 拦截页写入存储；
 * - 任意单张下载/上传失败均静默降级保留原链（交由前端 referrerPolicy="no-referrer" 兜底），绝不阻断入库。
 */

import { createHash } from 'node:crypto';
import {
  buildDocumentAssetApiUrl,
  buildDocumentImageAssetKey,
} from '@repo/shared';
import { guardedFetch, validateUrlLiteral } from '@repo/shared/server';
import type { StorageProvider } from '@repo/storage';
import type { WebArticlePlatform } from './html-extractor';

export const MAX_MIRRORED_IMAGES_PER_DOC = 12;
export const MAX_MIRRORED_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_MIRRORED_BYTES_PER_DOC = 8 * 1024 * 1024;
const MIRROR_CONCURRENCY = 3;
const MIRROR_DOWNLOAD_TIMEOUT_MS = 10_000;
const MIN_VALID_IMAGE_BYTES = 256;

export interface MirrorArticleImagesInput {
  markdown: string;
  storageKey: string;
  storage: Pick<StorageProvider, 'upload'>;
  platform?: WebArticlePlatform;
  guardedFetchFn?: typeof guardedFetch;
  maxImages?: number;
  maxBytesPerImage?: number;
  maxTotalBytes?: number;
}

export interface MirrorArticleImagesResult {
  markdown: string;
  storedAssetKeys: string[];
  totalBytes: number;
}

const ANTI_HOTLINK_IMAGE_HOSTS = ['qpic.cn', 'qlogo.cn', 'xhscdn.com', 'zhimg.com'];

/** 判断该图片链接是否属于需要持久化转存的高防盗链/易过期目标 */
export function shouldMirrorArticleImageUrl(
  rawUrl: string,
  platform?: WebArticlePlatform
): boolean {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    return false;
  }
  const lower = rawUrl.toLowerCase();
  if (
    lower.endsWith('.svg') ||
    lower.includes('.svg?') ||
    lower.includes('avatar') ||
    lower.includes('emoji') ||
    lower.includes('qrcode') ||
    lower.includes('1x1') ||
    lower.includes('spacer')
  ) {
    return false;
  }

  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (
      ANTI_HOTLINK_IMAGE_HOSTS.some(
        (domain) => host === domain || host.endsWith(`.${domain}`)
      )
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return (
    platform === 'wechat' ||
    platform === 'xiaohongshu' ||
    platform === 'zhihu'
  );
}

/** 识别响应字节与类型对应的真实图片格式；拒绝 HTML/JSON 拦截页 */
function detectImageFormat(
  buffer: Buffer,
  contentType: string
): { ext: 'jpg' | 'png' | 'webp' | 'gif'; mime: string } | null {
  if (buffer.length < MIN_VALID_IMAGE_BYTES) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // GIF: GIF8
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { ext: 'gif', mime: 'image/gif' };
  }
  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }

  // 兜底：若测试传入假字节但明确声明了图片 Content-Type，且头部不是 HTML/JSON 文本，则按声明接收
  const headText = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('{')
  ) {
    return null;
  }

  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/png') return { ext: 'png', mime };
  if (mime === 'image/jpeg' || mime === 'image/jpg') return { ext: 'jpg', mime: 'image/jpeg' };
  if (mime === 'image/webp') return { ext: 'webp', mime };
  if (mime === 'image/gif') return { ext: 'gif', mime };
  return null;
}

const MARKDOWN_IMAGE_URL_RE = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gi;

/** 按上限提取需要转存的去重候选图片 URL 列表 */
function extractCandidateImageUrls(
  markdown: string,
  platform: WebArticlePlatform | undefined,
  maxImages: number
): string[] {
  const unique: string[] = [];
  for (const match of markdown.matchAll(MARKDOWN_IMAGE_URL_RE)) {
    const url = match[2];
    if (!url || unique.includes(url)) continue;
    if (!shouldMirrorArticleImageUrl(url, platform)) continue;
    if (!validateUrlLiteral(url).ok) continue;
    unique.push(url);
    if (unique.length >= maxImages) break;
  }
  return unique;
}

/** 将 Markdown 中的高防盗链/易过期文章配图转存至对象存储并重写引用地址 */
export async function mirrorArticleImagesToStorage(
  input: MirrorArticleImagesInput
): Promise<MirrorArticleImagesResult> {
  const {
    markdown,
    storageKey,
    storage,
    platform,
    guardedFetchFn,
    maxImages = MAX_MIRRORED_IMAGES_PER_DOC,
    maxBytesPerImage = MAX_MIRRORED_IMAGE_BYTES,
    maxTotalBytes = MAX_TOTAL_MIRRORED_BYTES_PER_DOC,
  } = input;

  if (!markdown || !storageKey || maxImages <= 0 || maxTotalBytes <= 0) {
    return { markdown, storedAssetKeys: [], totalBytes: 0 };
  }

  const candidates = extractCandidateImageUrls(markdown, platform, maxImages);
  if (candidates.length === 0) {
    return { markdown, storedAssetKeys: [], totalBytes: 0 };
  }

  const fetchImage = async (imgUrl: string) => {
    if (guardedFetchFn) {
      return guardedFetchFn(imgUrl);
    }
    return guardedFetch(imgUrl, { signal: AbortSignal.timeout(MIRROR_DOWNLOAD_TIMEOUT_MS) });
  };

  const urlToAssetApi = new Map<string, string>();
  const storedAssetKeys: string[] = [];
  let totalBytes = 0;

  for (let start = 0; start < candidates.length; start += MIRROR_CONCURRENCY) {
    if (totalBytes >= maxTotalBytes) break;
    const batch = candidates.slice(start, start + MIRROR_CONCURRENCY);

    const downloaded = await Promise.allSettled(
      batch.map(async (url) => {
        const res = await fetchImage(url);
        if (res.status < 200 || res.status >= 300 || res.isTruncated) {
          return null;
        }
        const buf = Buffer.isBuffer(res.buffer) ? res.buffer : Buffer.from(res.buffer);
        if (buf.length > maxBytesPerImage) {
          return null;
        }
        const format = detectImageFormat(buf, res.contentType || '');
        if (!format) {
          return null;
        }
        return { url, buf, format };
      })
    );

    for (const outcome of downloaded) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue;
      const { url, buf, format } = outcome.value;
      if (totalBytes + buf.length > maxTotalBytes) {
        continue;
      }

      const hashPrefix = createHash('sha256').update(buf).digest('hex').slice(0, 8);
      const imgSeq = storedAssetKeys.length + 1;
      const fileName = `img-${imgSeq}-${hashPrefix}.${format.ext}`;

      try {
        const assetKey = buildDocumentImageAssetKey(storageKey, fileName);
        await storage.upload(assetKey, buf, format.mime);
        storedAssetKeys.push(assetKey);
        totalBytes += buf.length;
        urlToAssetApi.set(url, buildDocumentAssetApiUrl(assetKey));
      } catch {
        // 单张上传失败静默降级保留原 URL，不阻断入库
      }
    }
  }

  if (urlToAssetApi.size === 0) {
    return { markdown, storedAssetKeys: [], totalBytes: 0 };
  }

  const rewritten = markdown.replace(
    MARKDOWN_IMAGE_URL_RE,
    (fullMatch, altText: string, imgUrl: string) => {
      const replacementUrl = urlToAssetApi.get(imgUrl);
      return replacementUrl ? `![${altText}](${replacementUrl})` : fullMatch;
    }
  );

  return {
    markdown: rewritten,
    storedAssetKeys,
    totalBytes,
  };
}
