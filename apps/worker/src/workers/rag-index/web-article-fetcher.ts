/**
 * 三层高韧性网页与自媒体文章抓取引擎 (ADR-0028 / 飞书知识采集增强)
 *
 * 架构分层：
 * - Layer 1：SSRF 安全直连（guardedFetch + 站点专属解析器；微信公众号受限时自动以移动微信 UA 重试一次）
 * - Layer 2：反爬/403/空壳自动降级链（XHS-Downloader Sidecar → 自建浏览器 Sidecar / Crawl4AI → Jina Reader）
 * - Layer 3：纯图干货帖视觉 OCR 提纯（针对小红书/微信小绿书等文字较少但含干货图片的笔记）
 */

import { analyzeImageWithVision } from '@repo/providers';
import {
  assertSafePublicUrl,
  guardedFetch,
  SsrfSecurityError,
  validateUrlLiteral,
  WECHAT_MOBILE_FETCH_HEADERS,
} from '@repo/shared/server';
import {
  AntiCrawlDetectedError,
  detectAntiCrawlFromText,
  detectWebPlatform,
  extractContentFromHtml,
  type ExtractedHtmlResult,
  type WebArticlePlatform,
} from './html-extractor';
import { DocumentParseError } from './parser';

export type WebArticleFetchStrategy =
  | 'direct'
  | 'direct-wechat-mobile'
  | 'xhs-downloader'
  | 'sidecar'
  | 'jina-reader';

export interface WebArticleFetchResult extends ExtractedHtmlResult {
  strategy: WebArticleFetchStrategy;
  visionEnrichedImages?: number;
}

export interface WebArticleFetcherEnvConfig {
  enableJinaReader?: boolean;
  jinaReaderBaseUrl?: string;
  jinaApiKey?: string;
  xhsDownloaderApiUrl?: string;
  xhsDownloaderToken?: string;
  xhsCookie?: string;
  webScraperSidecarUrl?: string;
  webScraperSidecarToken?: string;
}

export interface WebArticleFetcherDeps {
  guardedFetchFn?: typeof guardedFetch;
  extractHtmlFn?: typeof extractContentFromHtml;
  fallbackFetchFn?: typeof fetch;
  analyzeVisionFn?: typeof analyzeImageWithVision;
  consumeVisionQuotaFn?: (imageCount: number) => Promise<boolean>;
  enableFallback?: boolean;
  enableVisionEnrichment?: boolean;
  env?: WebArticleFetcherEnvConfig;
}

/** 网页 HTTP 状态失败异常（保留精确状态码供上层判断可重试与失败归因） */
export class WebArticleHttpError extends Error {
  readonly status: number;
  readonly fallbackAttempted: boolean;

  constructor(status: number, fallbackAttempted = false, detail?: string) {
    super(detail ?? `抓取目标页面失败（HTTP ${status}）`);
    this.name = 'WebArticleHttpError';
    this.status = status;
    this.fallbackAttempted = fallbackAttempted;
  }
}

const DEFAULT_JINA_BASE_URL = 'https://r.jina.ai';
const MIN_EFFECTIVE_CHARS = 50;
const SHORT_IMAGE_POST_TEXT_THRESHOLD = 120;
const MAX_VISION_ENRICH_IMAGES = 4;

/** 统计去除 Markdown 图片语法与空白后的有效纯文本字数 */
function countPlainTextChars(markdown: string): number {
  return markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\s+/g, '').length;
}

/** 判断是否为需飞书内部授权的云文档链接（不送入外部公开代理） */
function isFeishuAuthDocUrl(url: string): boolean {
  return (
    /feishu\.cn\/(docx|docs|wiki|sheets|base)/i.test(url) ||
    /larksuite\.com\/(docx|docs|wiki|sheets|base)/i.test(url)
  );
}

/** 解析 Jina Reader 返回头与 Markdown 正文，并提取文章内嵌配图 */
function parseJinaReaderMarkdown(
  rawText: string,
  targetUrl: string,
  platform: WebArticlePlatform
): ExtractedHtmlResult | null {
  if (!rawText || !rawText.trim()) return null;

  const titleMatch = rawText.match(/^Title:\s*(.+)$/m);
  const title =
    titleMatch?.[1]?.trim() ||
    (platform === 'zhihu'
      ? '知乎文章'
      : platform === 'xiaohongshu'
        ? '小红书笔记'
        : platform === 'wechat'
          ? '微信公众号文章'
          : '网页文章');

  const mdContentMatch = rawText.match(/^Markdown Content:\s*\r?\n([\s\S]+)$/m);
  const bodyMarkdown = (mdContentMatch?.[1] ?? rawText).trim();

  const antiCrawlReason = detectAntiCrawlFromText(`${title}\n${bodyMarkdown}`, targetUrl);
  if (antiCrawlReason) {
    return null;
  }

  const imageUrls: string[] = [];
  for (const match of bodyMarkdown.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gi)) {
    const imgUrl = match[1];
    if (!imgUrl) continue;
    const lower = imgUrl.toLowerCase();
    if (
      lower.endsWith('.gif') ||
      lower.endsWith('.svg') ||
      lower.includes('avatar') ||
      lower.includes('emoji')
    ) {
      continue;
    }
    if (!imageUrls.includes(imgUrl) && imageUrls.length < 8) {
      imageUrls.push(imgUrl);
    }
  }

  const plainLen = countPlainTextChars(bodyMarkdown);
  const allowShortImagePost =
    (platform === 'xiaohongshu' || platform === 'wechat') && imageUrls.length > 0;
  if (plainLen < MIN_EFFECTIVE_CHARS && !allowShortImagePost) {
    return null;
  }

  return {
    title: title.replace(/[\r\n\t]+/g, ' ').trim(),
    markdown: bodyMarkdown,
    contentLength: plainLen,
    ...(imageUrls.length > 0 ? { imageUrls } : {}),
    platform,
  };
}

/** 解析环境与注入配置 */
function resolveEnvConfig(override?: WebArticleFetcherEnvConfig): Required<WebArticleFetcherEnvConfig> {
  const enableJinaFromEnv =
    (process.env.ENABLE_JINA_READER_FALLBACK ?? 'true').trim().toLowerCase() !== 'false';
  return {
    enableJinaReader: override?.enableJinaReader ?? enableJinaFromEnv,
    jinaReaderBaseUrl:
      override?.jinaReaderBaseUrl ?? (process.env.JINA_READER_BASE_URL || DEFAULT_JINA_BASE_URL),
    jinaApiKey: override?.jinaApiKey ?? (process.env.JINA_API_KEY || ''),
    xhsDownloaderApiUrl:
      override?.xhsDownloaderApiUrl ?? (process.env.XHS_DOWNLOADER_API_URL || ''),
    xhsDownloaderToken:
      override?.xhsDownloaderToken ?? (process.env.XHS_DOWNLOADER_TOKEN || ''),
    xhsCookie: override?.xhsCookie ?? (process.env.XHS_COOKIE || ''),
    webScraperSidecarUrl:
      override?.webScraperSidecarUrl ?? (process.env.WEB_SCRAPER_SIDECAR_URL || ''),
    webScraperSidecarToken:
      override?.webScraperSidecarToken ?? (process.env.WEB_SCRAPER_SIDECAR_TOKEN || ''),
  };
}

/** 通道 2A：调用自托管 JoeanAmier/XHS-Downloader API 解析小红书作品详情 */
async function tryFetchViaXhsDownloader(
  rawUrl: string,
  config: Required<WebArticleFetcherEnvConfig>,
  fetchFn: typeof fetch
): Promise<WebArticleFetchResult | null> {
  const base = config.xhsDownloaderApiUrl.trim();
  if (!base) return null;

  const normalizedBase = base.replace(/\/+$/, '');
  const endpoint = normalizedBase.endsWith('/xhs/detail')
    ? normalizedBase
    : `${normalizedBase}/xhs/detail`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.xhsDownloaderToken.trim()) {
    headers.Authorization = `Bearer ${config.xhsDownloaderToken.trim()}`;
  }

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: rawUrl,
        download: false,
        ...(config.xhsCookie.trim() ? { cookie: config.xhsCookie.trim() } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) return null;
    const data = (
      json.data && typeof json.data === 'object' ? json.data : json
    ) as Record<string, unknown>;

    const title = String(
      data.title || data.note_title || data['作品标题'] || '小红书笔记'
    ).trim();
    const desc = String(
      data.desc || data.description || data.note_desc || data['作品描述'] || ''
    ).trim();
    const userObj = (data.user ?? data.author) as Record<string, unknown> | undefined;
    const author = String(
      userObj?.nickname || data['作者昵称'] || data.author_name || ''
    ).trim();

    const rawImages = data.image_list ?? data.imageList ?? data.images ?? data['下载地址'];
    const imageUrls: string[] = [];
    if (Array.isArray(rawImages)) {
      for (const item of rawImages) {
        let candidate = '';
        if (typeof item === 'string') {
          candidate = item;
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          candidate = String(rec.url_default || rec.urlDefault || rec.url || rec.link || '');
        }
        candidate = candidate.trim();
        if (!/^https?:\/\//i.test(candidate)) continue;
        if (candidate.startsWith('http://')) {
          candidate = `https://${candidate.slice('http://'.length)}`;
        }
        if (!imageUrls.includes(candidate) && imageUrls.length < 8) {
          imageUrls.push(candidate);
        }
      }
    }

    const parts: string[] = [`# ${title}`];
    if (author) parts.push(`作者：${author}`);
    if (desc) parts.push(desc);
    if (imageUrls.length > 0) {
      parts.push(imageUrls.map((u, idx) => `![小红书配图 ${idx + 1}](${u})`).join('\n'));
    }

    const markdown = parts.join('\n\n').trim();
    const plainLen = countPlainTextChars(markdown);
    if (plainLen < MIN_EFFECTIVE_CHARS && imageUrls.length === 0) {
      return null;
    }

    return {
      title: title || '小红书笔记',
      markdown,
      contentLength: plainLen,
      imageUrls,
      platform: 'xiaohongshu',
      strategy: 'xhs-downloader',
    };
  } catch {
    return null;
  }
}

/** 通道 2B：调用自建浏览器渲染/反爬 Sidecar（兼容 Crawl4AI 与通用 JSON 响应） */
async function tryFetchViaScraperSidecar(
  rawUrl: string,
  platform: WebArticlePlatform,
  config: Required<WebArticleFetcherEnvConfig>,
  fetchFn: typeof fetch
): Promise<WebArticleFetchResult | null> {
  const endpoint = config.webScraperSidecarUrl.trim();
  if (!endpoint) return null;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.webScraperSidecarToken.trim()) {
    headers.Authorization = `Bearer ${config.webScraperSidecarToken.trim()}`;
  }

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: rawUrl, urls: [rawUrl] }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return null;

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) return null;

    const firstCrawlResult =
      Array.isArray(json.results) && json.results[0] && typeof json.results[0] === 'object'
        ? (json.results[0] as Record<string, unknown>)
        : json;

    const rawMarkdownField = firstCrawlResult.markdown;
    let markdown =
      typeof rawMarkdownField === 'string'
        ? rawMarkdownField.trim()
        : rawMarkdownField &&
            typeof rawMarkdownField === 'object' &&
            typeof (rawMarkdownField as Record<string, unknown>).raw_markdown === 'string'
          ? String((rawMarkdownField as Record<string, unknown>).raw_markdown).trim()
          : typeof firstCrawlResult.content === 'string'
            ? firstCrawlResult.content.trim()
            : '';

    const html =
      (typeof firstCrawlResult.cleaned_html === 'string' && firstCrawlResult.cleaned_html) ||
      (typeof firstCrawlResult.html === 'string' && firstCrawlResult.html) ||
      '';

    if ((!markdown || countPlainTextChars(markdown) < MIN_EFFECTIVE_CHARS) && html) {
      try {
        const extracted = extractContentFromHtml(html, rawUrl, {
          allowImageHeavyShortText: true,
        });
        return {
          ...extracted,
          strategy: 'sidecar',
        };
      } catch {
        // HTML 提取失败时继续看其余字段
      }
    }

    if (!markdown) return null;
    if (detectAntiCrawlFromText(markdown, rawUrl)) return null;

    const title =
      (typeof firstCrawlResult.title === 'string' && firstCrawlResult.title.trim()) ||
      (typeof (firstCrawlResult.metadata as Record<string, unknown> | undefined)?.title === 'string'
        ? String((firstCrawlResult.metadata as Record<string, unknown>).title).trim()
        : '') ||
      '网页文章';

    const imageUrls: string[] = [];
    const candidateImages = firstCrawlResult.images;
    if (Array.isArray(candidateImages)) {
      for (const img of candidateImages) {
        if (typeof img === 'string' && /^https?:\/\//i.test(img) && !imageUrls.includes(img)) {
          imageUrls.push(img);
        }
        if (imageUrls.length >= 8) break;
      }
    }

    const plainLen = countPlainTextChars(markdown);
    const allowShort = (platform === 'xiaohongshu' || platform === 'wechat') && imageUrls.length > 0;
    if (plainLen < MIN_EFFECTIVE_CHARS && !allowShort) {
      return null;
    }

    return {
      title,
      markdown,
      contentLength: plainLen,
      ...(imageUrls.length > 0 ? { imageUrls } : {}),
      platform,
      strategy: 'sidecar',
    };
  } catch {
    return null;
  }
}

/** 通道 2C：通过 Jina Reader（https://r.jina.ai/<url>）免无头浏览器降级获取干净 Markdown */
async function tryFetchViaJinaReader(
  rawUrl: string,
  platform: WebArticlePlatform,
  config: Required<WebArticleFetcherEnvConfig>,
  fetchFn: typeof fetch
): Promise<WebArticleFetchResult | null> {
  if (!config.enableJinaReader) return null;

  const base = config.jinaReaderBaseUrl.trim().replace(/\/+$/, '') || DEFAULT_JINA_BASE_URL;
  const target = `${base}/${rawUrl}`;
  const headers: Record<string, string> = {
    Accept: 'text/markdown, text/plain;q=0.9',
    'X-Return-Format': 'markdown',
    'X-No-Cache': 'true',
  };
  if (config.jinaApiKey.trim()) {
    headers.Authorization = `Bearer ${config.jinaApiKey.trim()}`;
  }

  try {
    const res = await fetchFn(target, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const rawText = await res.text();
    const parsed = parseJinaReaderMarkdown(rawText, rawUrl, platform);
    if (!parsed) return null;
    return {
      ...parsed,
      strategy: 'jina-reader',
    };
  } catch {
    return null;
  }
}

/** Layer 3：针对纯图干货帖（小红书/微信小绿书），自动抽图调用多模态视觉提纯图片文字 */
async function enrichShortPostWithVision(
  result: WebArticleFetchResult,
  deps: {
    fetchFn: typeof guardedFetch;
    analyzeVisionFn: typeof analyzeImageWithVision;
    consumeVisionQuotaFn?: (imageCount: number) => Promise<boolean>;
  }
): Promise<WebArticleFetchResult> {
  const platform = result.platform ?? 'generic';
  const imageUrls = result.imageUrls ?? [];
  const plainLen = countPlainTextChars(result.markdown);

  if (
    plainLen >= SHORT_IMAGE_POST_TEXT_THRESHOLD ||
    imageUrls.length === 0 ||
    (platform !== 'xiaohongshu' && platform !== 'wechat')
  ) {
    return result;
  }

  const candidates = imageUrls
    .filter((imgUrl) => validateUrlLiteral(imgUrl).ok)
    .slice(0, MAX_VISION_ENRICH_IMAGES);
  if (candidates.length === 0) {
    return result;
  }

  if (deps.consumeVisionQuotaFn) {
    const allowed = await deps.consumeVisionQuotaFn(candidates.length).catch(() => false);
    if (!allowed) {
      return result;
    }
  }

  const sections: string[] = [];
  let enrichedCount = 0;

  for (let i = 0; i < candidates.length; i++) {
    const imgUrl = candidates[i]!;
    try {
      const imgRes = await deps.fetchFn(imgUrl);
      if (imgRes.status < 200 || imgRes.status >= 300 || !imgRes.buffer?.length) {
        continue;
      }
      const mimeType = imgRes.contentType?.split(';')[0]?.trim() || 'image/jpeg';
      const vision = await deps.analyzeVisionFn({
        imageBuffer: imgRes.buffer,
        mimeType,
      });
      const summary = vision.summary?.trim();
      if (!summary) continue;
      enrichedCount += 1;
      sections.push(`- **图 ${i + 1}**：${summary}`);
    } catch {
      // 单张配图提纯失败不阻断整体入库
    }
  }

  if (sections.length === 0) {
    return result;
  }

  const mergedMarkdown = `${result.markdown}\n\n## 图片内容视觉提纯\n\n${sections.join('\n')}`.trim();
  return {
    ...result,
    markdown: mergedMarkdown,
    contentLength: countPlainTextChars(mergedMarkdown),
    visionEnrichedImages: enrichedCount,
  };
}

/** 执行 Layer 1 → Layer 2 → Layer 3 统一抓取与提纯流程 */
export async function fetchAndExtractWebArticle(
  rawUrl: string,
  deps: WebArticleFetcherDeps = {}
): Promise<WebArticleFetchResult> {
  const literalGuard = validateUrlLiteral(rawUrl);
  if (!literalGuard.ok) {
    throw new SsrfSecurityError(literalGuard.reason);
  }

  const hasCustomGuardedFetch = Boolean(deps.guardedFetchFn);
  const fetchFn = deps.guardedFetchFn ?? guardedFetch;
  const extractHtmlFn = deps.extractHtmlFn ?? extractContentFromHtml;
  const shouldAllowShortImage = extractHtmlFn === extractContentFromHtml;
  const fallbackFetchFn = deps.fallbackFetchFn ?? fetch;
  const shouldFallback =
    deps.enableFallback ?? (!hasCustomGuardedFetch || Boolean(deps.fallbackFetchFn));
  const platform = detectWebPlatform(rawUrl);

  const runExtract = (html: string, targetUrl: string): ExtractedHtmlResult =>
    shouldAllowShortImage
      ? extractContentFromHtml(html, targetUrl, { allowImageHeavyShortText: true })
      : extractHtmlFn(html, targetUrl);

  let resolvedResult: WebArticleFetchResult | null = null;
  let layer1Error: unknown = null;
  let layer1HttpStatus: number | null = null;

  // Layer 1A：标准桌面浏览器 SSRF 安全直连（单参调用保持兼容契约）
  try {
    const response = await fetchFn(rawUrl);
    if (response.status >= 400) {
      layer1HttpStatus = response.status;
    } else {
      const extracted = runExtract(response.text, response.finalUrl || rawUrl);
      resolvedResult = {
        ...extracted,
        platform: extracted.platform ?? platform,
        strategy: 'direct',
      };
    }
  } catch (err) {
    if (err instanceof SsrfSecurityError) {
      throw err;
    }
    layer1Error = err;
  }

  // Layer 1B：微信公众号直连遇风控或返回异常时，自动以微信移动端 UA 再直连试探一次
  if (!resolvedResult && platform === 'wechat' && !hasCustomGuardedFetch) {
    try {
      const mobileRes = await guardedFetch(rawUrl, { headers: WECHAT_MOBILE_FETCH_HEADERS });
      if (mobileRes.status < 400) {
        const extracted = runExtract(mobileRes.text, mobileRes.finalUrl || rawUrl);
        resolvedResult = {
          ...extracted,
          platform: 'wechat',
          strategy: 'direct-wechat-mobile',
        };
      } else if (layer1HttpStatus === null) {
        layer1HttpStatus = mobileRes.status;
      }
    } catch (err) {
      if (err instanceof SsrfSecurityError) {
        throw err;
      }
      if (!layer1Error) layer1Error = err;
    }
  }

  // Layer 2：直连遇到 403/429/反爬验证页/提取失败时，触发公网安全降级链
  const shouldTriggerFallback =
    !resolvedResult &&
    shouldFallback &&
    !isFeishuAuthDocUrl(rawUrl) &&
    (layer1Error instanceof AntiCrawlDetectedError ||
      layer1Error instanceof DocumentParseError ||
      (layer1HttpStatus !== null &&
        (layer1HttpStatus === 401 ||
          layer1HttpStatus === 403 ||
          layer1HttpStatus === 429 ||
          layer1HttpStatus >= 500 ||
          (layer1HttpStatus === 404 &&
            (platform === 'zhihu' || platform === 'xiaohongshu')))));

  let fallbackAttempted = false;
  if (shouldTriggerFallback) {
    fallbackAttempted = true;
    const envCfg = resolveEnvConfig(deps.env);

    // 转发给外部服务前再过一遍完整 DNS 公网校验；若注入了离线 mock fallbackFetchFn 且未走公网则仅需字面量校验
    if (!deps.fallbackFetchFn) {
      await assertSafePublicUrl(rawUrl);
    }

    if (platform === 'xiaohongshu' && envCfg.xhsDownloaderApiUrl.trim()) {
      resolvedResult = await tryFetchViaXhsDownloader(rawUrl, envCfg, fallbackFetchFn);
    }
    if (!resolvedResult && envCfg.webScraperSidecarUrl.trim()) {
      resolvedResult = await tryFetchViaScraperSidecar(rawUrl, platform, envCfg, fallbackFetchFn);
    }
    if (!resolvedResult && envCfg.enableJinaReader) {
      resolvedResult = await tryFetchViaJinaReader(rawUrl, platform, envCfg, fallbackFetchFn);
    }
  }

  // Layer 3：对纯图干货帖（小红书/微信小绿书）补齐视觉 OCR 文字提纯
  if (resolvedResult) {
    const hasVisionEnv = Boolean(
      process.env.ARK_API_KEY ||
        process.env.ZHIPU_API_KEY ||
        process.env.SILICONFLOW_API_KEY ||
        process.env.VISION_MODEL
    );
    const visionEnabled =
      deps.enableVisionEnrichment ??
      (Boolean(deps.analyzeVisionFn) || (shouldFallback && hasVisionEnv));

    if (visionEnabled) {
      resolvedResult = await enrichShortPostWithVision(resolvedResult, {
        fetchFn,
        analyzeVisionFn: deps.analyzeVisionFn ?? analyzeImageWithVision,
        consumeVisionQuotaFn: deps.consumeVisionQuotaFn,
      });
    }

    if ((shouldAllowShortImage || resolvedResult.strategy !== 'direct') && resolvedResult.contentLength < MIN_EFFECTIVE_CHARS) {
      throw new DocumentParseError(
        `网页正文提取失败或内容过短（有效字数：${resolvedResult.contentLength}，需 >= ${MIN_EFFECTIVE_CHARS} 字），请检查目标页面是否需要登录或受到防爬拦截`,
        true
      );
    }

    return resolvedResult;
  }

  if (layer1HttpStatus !== null) {
    throw new WebArticleHttpError(layer1HttpStatus, fallbackAttempted);
  }
  if (layer1Error) {
    throw layer1Error;
  }

  throw new DocumentParseError('网页正文提取失败，请确认链接可直接访问或复制正文发给我。', true);
}
