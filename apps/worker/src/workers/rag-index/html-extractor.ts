/**
 * 网页与平台文章正文提纯与结构化 Markdown 转换器 (ADR-0028 / 飞书知识采集增强)
 *
 * 核心设计契约：
 * 1. 微信公众号：识别「环境异常/验证码」风控页；优先提取 #activity-name + #js_content，不足时补全小绿书 content_noencode / picture_page_info_list / OG 描述；
 * 2. 小红书：不执行动态脚本，安全提取并解析 window.__INITIAL_STATE__ 笔记标题、正文、标签与无水印配图；
 * 3. 知乎：优先解析 #js-initialData 专栏/问答 JSON，其次提取 .Post-RichText / .RichContent-inner，遇 40362/异常提示抛 AntiCrawlDetectedError；
 * 4. 通用网页：基于 Mozilla Readability 与 Turndown GFM 输出结构化 Markdown。
 */

import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import TurndownService from 'turndown';
// @ts-expect-error turndown-plugin-gfm 缺少显式声明文件
import { gfm } from 'turndown-plugin-gfm';
import { DocumentParseError } from './parser';

export type WebArticlePlatform = 'wechat' | 'xiaohongshu' | 'zhihu' | 'generic';

export interface ExtractedHtmlResult {
  title: string;
  markdown: string;
  contentLength: number;
  imageUrls?: string[];
  platform?: WebArticlePlatform;
}

export interface ExtractHtmlOptions {
  /** 允许小红书/微信纯图干货帖在正文不足 50 字但含多图时先放行给上层视觉提纯 */
  allowImageHeavyShortText?: boolean;
}

/** 明确命中平台反爬/登录墙/人机验证页时抛出的致命异常 */
export class AntiCrawlDetectedError extends DocumentParseError {
  readonly isAntiCrawl = true;

  constructor(message: string) {
    super(message, true);
    this.name = 'AntiCrawlDetectedError';
  }
}

/** 最小有效正文字符数 */
const MIN_CONTENT_CHAR_COUNT = 50;

/** 识别目标 URL 所属内容平台 */
export function detectWebPlatform(url: string): WebArticlePlatform {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'mp.weixin.qq.com' || host.endsWith('.weixin.qq.com')) {
      return 'wechat';
    }
    if (
      host === 'xiaohongshu.com' ||
      host.endsWith('.xiaohongshu.com') ||
      host === 'xhslink.com' ||
      host.endsWith('.xhslink.com') ||
      host === 'rednote.com' ||
      host.endsWith('.rednote.com')
    ) {
      return 'xiaohongshu';
    }
    if (host === 'zhihu.com' || host.endsWith('.zhihu.com')) {
      return 'zhihu';
    }
    return 'generic';
  } catch {
    return 'generic';
  }
}

/** 检测抓取结果或降级文本是否仍停留在反爬验证/登录拦截页 */
export function detectAntiCrawlFromText(text: string, url?: string): string | null {
  if (!text || !text.trim()) {
    return '页面返回内容为空';
  }
  const compact = text.replace(/\s+/g, '');
  const platform = url ? detectWebPlatform(url) : 'generic';

  if (
    platform === 'wechat' ||
    text.includes('wappoc_appmsgcaptcha') ||
    text.includes('mp.weixin.qq.com')
  ) {
    if (
      text.includes('wappoc_appmsgcaptcha') ||
      (compact.includes('环境异常') &&
        (compact.includes('去验证') ||
          compact.includes('完成验证') ||
          compact.includes('当前环境异常')))
    ) {
      return '微信公众号触发环境异常验证，需人工完成验证或通过备用通道读取';
    }
    if (
      compact.includes('访问过于频繁') ||
      compact.includes('该内容因违规无法查看') ||
      compact.includes('此内容因违规无法查看')
    ) {
      return '微信公众号限制当前访问或文章不可见';
    }
  }

  if (
    platform === 'zhihu' ||
    text.includes('zhihu.com') ||
    text.includes('40362')
  ) {
    if (
      text.includes('"code":40362') ||
      text.includes('"code": 40362') ||
      compact.includes('您当前请求存在异常') ||
      compact.includes('暂时限制本次访问') ||
      text.includes('zhihu.com/account/unhuman')
    ) {
      return '知乎触发访问频率/异常请求风控（40362）';
    }
    if (compact.length < 700 && (compact.includes('安全验证') || compact.includes('登录即可查看'))) {
      return '知乎要求安全验证或登录查看';
    }
  }

  if (platform === 'xiaohongshu') {
    if (url && /xiaohongshu\.com\/login/i.test(url)) {
      return '小红书被重定向至登录页';
    }
    if (
      compact.length < 800 &&
      (compact.includes('请登录后查看') ||
        compact.includes('登录探索更多内容') ||
        compact.includes('扫码登录') ||
        compact.includes('当前笔记暂时无法浏览') ||
        compact.includes('页面不见了'))
    ) {
      return '小红书触发登录墙或风控限制';
    }
  }

  if (compact.length < 500) {
    if (
      text.includes('Just a moment...') ||
      text.includes('Enable JavaScript and cookies to continue') ||
      text.includes('Attention Required! | Cloudflare') ||
      /Access Denied/i.test(text)
    ) {
      return '目标站点触发浏览器验证盾或访问拒绝';
    }
  }

  return null;
}

/** 初始化 Turndown 转换器单例 */
function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  });

  service.use(gfm);
  service.remove(['script', 'style', 'noscript', 'iframe', 'canvas']);
  return service;
}

/** 判断是否为微信公众号文章链接 */
export function isWechatArticle(url: string): boolean {
  return detectWebPlatform(url) === 'wechat';
}

/** 规范化并过滤正文内有价值的配图 URL（排除小图标、头像与跟踪像素） */
function normalizeArticleImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let cleaned = rawUrl.trim().replace(/&amp;/gi, '&');
  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  }
  if (!/^https?:\/\//i.test(cleaned)) {
    return null;
  }
  const lower = cleaned.toLowerCase();
  if (
    lower.endsWith('.gif') ||
    lower.includes('wx_fmt=gif') ||
    lower.endsWith('.svg') ||
    lower.includes('avatar') ||
    lower.includes('emoji') ||
    lower.includes('qrcode') ||
    lower.includes('1x1')
  ) {
    return null;
  }
  return cleaned;
}

/** 收集 DOM 容器及附加候选列表中的去重图片链接（最多 8 张） */
function collectUniqueImageUrls(
  container: Element | null,
  extraUrls: Array<string | null | undefined> = []
): string[] {
  const seen = new Set<string>();
  const add = (candidate: string | null | undefined) => {
    const normalized = normalizeArticleImageUrl(candidate);
    if (normalized && !seen.has(normalized) && seen.size < 8) {
      seen.add(normalized);
    }
  };

  if (container) {
    container.querySelectorAll('img').forEach((img) => {
      add(
        img.getAttribute('data-src') ||
          img.getAttribute('data-original') ||
          img.getAttribute('src')
      );
    });
  }
  for (const extra of extraUrls) {
    add(extra);
  }
  return [...seen];
}

/** 从字符串指定 `{` 下标起按括号层级安全切片完整 JSON 对象 */
function extractBalancedObjectLiteral(source: string, openBraceIdx: number): string | null {
  if (openBraceIdx < 0 || source[openBraceIdx] !== '{') return null;
  let depth = 0;
  let inString: '"' | "'" | null = null;
  let escaped = false;

  for (let i = openBraceIdx; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIdx, i + 1);
      }
    }
  }
  return null;
}

/** 解码微信脚本变量中常见的 JsDecode / 十六进制与 HTML 转义文本 */
function decodeWechatJsText(raw: string): string {
  return raw
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\\t/g, '  ')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

/** 提取微信公众号小绿书/图片图文扩展字段（content_noencode、picture_page_info_list、OG 标签） */
function extractWechatExtraPayload(document: Document, rawHtml: string): {
  title: string;
  bodyText: string;
  imageUrls: string[];
} {
  const ogTitle =
    document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || '';
  const ogDesc =
    document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim() ||
    document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
    '';

  let noencodeText = '';
  const contentPatterns = [
    /content_noencode\s*[:=]\s*JsDecode\(\s*'([\s\S]*?)'\s*\)/,
    /content_noencode\s*[:=]\s*'([\s\S]*?)'/,
    /content_noencode\s*[:=]\s*"([\s\S]*?)"/,
  ];
  for (const re of contentPatterns) {
    const match = rawHtml.match(re);
    if (match?.[1]) {
      noencodeText = decodeWechatJsText(match[1]);
      break;
    }
  }

  const extraImages: string[] = [];
  const picListIdx = rawHtml.indexOf('picture_page_info_list');
  if (picListIdx >= 0) {
    const slice = rawHtml.slice(picListIdx, picListIdx + 24_000);
    const cdnMatches = slice.matchAll(/cdn_url\s*[:=]\s*(?:JsDecode\(\s*)?['"]([^'"]+)['"]/g);
    for (const m of cdnMatches) {
      if (m[1]) {
        extraImages.push(decodeWechatJsText(m[1]));
      }
    }
  }
  const ogImage = document
    .querySelector('meta[property="og:image"]')
    ?.getAttribute('content')
    ?.trim();
  if (ogImage && extraImages.length === 0) {
    extraImages.push(ogImage);
  }

  const bodyText = noencodeText.length >= ogDesc.length ? noencodeText : ogDesc;
  return {
    title: ogTitle,
    bodyText,
    imageUrls: extraImages,
  };
}

/** 从小红书 HTML 的 window.__INITIAL_STATE__ 中安全解析笔记内容（不使用 eval/Function） */
function extractXiaohongshuFromHtml(
  document: Document,
  rawHtml: string
): ExtractedHtmlResult | null {
  let stateScript = '';
  document.querySelectorAll('script').forEach((script) => {
    const txt = script.textContent || '';
    if (!stateScript && txt.includes('__INITIAL_STATE__')) {
      stateScript = txt;
    }
  });
  const source = stateScript || rawHtml;
  const assignMatch = source.match(/window\.__INITIAL_STATE__\s*=\s*\{/);
  if (!assignMatch || assignMatch.index === undefined) {
    return null;
  }

  const openIdx = source.indexOf('{', assignMatch.index);
  const literal = extractBalancedObjectLiteral(source, openIdx);
  if (!literal) return null;

  const cleanedJson = literal.replace(
    /([:[,]\s*)(?:undefined|void\s+0)(?=\s*[,}\]])/g,
    '$1null'
  );

  let state: Record<string, unknown>;
  try {
    state = JSON.parse(cleanedJson) as Record<string, unknown>;
  } catch {
    return null;
  }

  const pickNoteFromMap = (mapObj: unknown): Record<string, unknown> | null => {
    if (!mapObj || typeof mapObj !== 'object') return null;
    for (const entry of Object.values(mapObj as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const noteCandidate = (e.note && typeof e.note === 'object' ? e.note : e) as Record<
        string,
        unknown
      >;
      if (
        typeof noteCandidate.title === 'string' ||
        typeof noteCandidate.desc === 'string' ||
        Array.isArray(noteCandidate.imageList)
      ) {
        return noteCandidate;
      }
    }
    return null;
  };

  const noteScope = state.note as Record<string, unknown> | undefined;
  const noteDataOuter = state.noteData as Record<string, unknown> | undefined;
  const noteDataInner = noteDataOuter?.data as Record<string, unknown> | undefined;
  const note =
    pickNoteFromMap(noteScope?.noteDetailMap) ||
    pickNoteFromMap(state.noteDetailMap) ||
    (noteDataInner?.noteData as Record<string, unknown> | undefined) ||
    noteDataOuter ||
    null;

  if (!note) return null;

  const noteTitle =
    (typeof note.title === 'string' ? note.title.trim() : '') ||
    document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() ||
    document.title?.trim() ||
    '小红书笔记';
  const desc = typeof note.desc === 'string' ? note.desc.trim() : '';
  const userObj = (note.user ?? note.author) as Record<string, unknown> | undefined;
  const nickname = typeof userObj?.nickname === 'string' ? userObj.nickname.trim() : '';

  const tags: string[] = [];
  if (Array.isArray(note.tagList)) {
    for (const t of note.tagList) {
      if (t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string') {
        const name = (t as { name: string }).name.trim();
        if (name && !tags.includes(name)) tags.push(name);
      }
    }
  }

  const rawImgUrls: string[] = [];
  if (Array.isArray(note.imageList)) {
    for (const imgItem of note.imageList) {
      if (!imgItem || typeof imgItem !== 'object') continue;
      const rec = imgItem as Record<string, unknown>;
      const infoList = Array.isArray(rec.infoList)
        ? (rec.infoList as Array<Record<string, unknown>>)
        : [];
      const candidate =
        (typeof rec.urlDefault === 'string' && rec.urlDefault) ||
        (typeof rec.urlPre === 'string' && rec.urlPre) ||
        (typeof rec.url === 'string' && rec.url) ||
        (typeof infoList[0]?.url === 'string' ? infoList[0].url : '');
      if (candidate) {
        const httpsUrl = candidate.startsWith('http://')
          ? `https://${candidate.slice('http://'.length)}`
          : candidate;
        rawImgUrls.push(httpsUrl);
      }
    }
  }

  const imageUrls = collectUniqueImageUrls(null, rawImgUrls);
  const parts: string[] = [`# ${noteTitle}`];
  const meta: string[] = [];
  if (nickname) meta.push(`作者：${nickname}`);
  if (tags.length > 0) meta.push(`话题：${tags.map((t) => `#${t}`).join(' ')}`);
  if (meta.length > 0) parts.push(meta.join(' | '));
  if (desc) parts.push(desc);
  if (imageUrls.length > 0) {
    parts.push(
      imageUrls.map((imgUrl, idx) => `![小红书配图 ${idx + 1}](${imgUrl})`).join('\n')
    );
  }

  const markdown = parts.join('\n\n').trim();
  const cleanTextLength = markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\s+/g, '').length;
  return {
    title: noteTitle.replace(/[\r\n\t]+/g, ' ').trim() || '小红书笔记',
    markdown,
    contentLength: cleanTextLength,
    imageUrls,
    platform: 'xiaohongshu',
  };
}

/** 从知乎 HTML 中提取专栏/问答正文（优先 #js-initialData，其次富文本 DOM） */
function extractZhihuFromDom(document: Document): {
  title: string;
  contentHtml: string;
} | null {
  const initialScript = document.querySelector('script#js-initialData');
  if (initialScript?.textContent) {
    try {
      const parsed = JSON.parse(initialScript.textContent) as {
        initialState?: {
          entities?: {
            articles?: Record<string, { title?: string; content?: string }>;
            answers?: Record<string, { content?: string; question?: { id?: string | number } }>;
            questions?: Record<string, { title?: string }>;
          };
        };
      };
      const entities = parsed.initialState?.entities;
      const articles = entities?.articles ? Object.values(entities.articles) : [];
      const firstArticle = articles.find((a) => a?.content && a.content.trim().length > 20);
      if (firstArticle?.content) {
        return {
          title: firstArticle.title?.trim() || document.title?.trim() || '知乎专栏文章',
          contentHtml: firstArticle.content,
        };
      }

      const answers = entities?.answers ? Object.values(entities.answers) : [];
      const firstAnswer = answers.find((a) => a?.content && a.content.trim().length > 20);
      if (firstAnswer?.content) {
        const qid = firstAnswer.question?.id ? String(firstAnswer.question.id) : '';
        const qTitle = (qid && entities?.questions?.[qid]?.title) || document.title || '知乎问答';
        return {
          title: qTitle.trim(),
          contentHtml: firstAnswer.content,
        };
      }
    } catch {
      // JSON 解析失败时继续走 DOM 提取
    }
  }

  const postEl =
    document.querySelector('.Post-RichTextContainer .RichText') ||
    document.querySelector('.Post-RichText') ||
    document.querySelector('.RichContent-inner');
  if (postEl && (postEl.textContent?.trim().length ?? 0) >= 30) {
    const heading =
      document.querySelector('h1.Post-Title')?.textContent?.trim() ||
      document.querySelector('h1.QuestionHeader-title')?.textContent?.trim() ||
      document.title?.trim() ||
      '知乎文章';
    return {
      title: heading,
      contentHtml: postEl.innerHTML,
    };
  }

  return null;
}

/** 从 HTML 中提取清洗正文并转换为 Markdown */
export function extractContentFromHtml(
  rawHtml: string,
  url: string,
  options: ExtractHtmlOptions = {}
): ExtractedHtmlResult {
  if (!rawHtml || !rawHtml.trim()) {
    throw new DocumentParseError('目标网页返回内容为空', true);
  }

  const platform = detectWebPlatform(url);
  const dom = new JSDOM(rawHtml, { url });
  const document = dom.window.document;

  // 1. 优先识别小红书 SSR 状态树
  if (platform === 'xiaohongshu') {
    const xhsResult = extractXiaohongshuFromHtml(document, rawHtml);
    if (xhsResult) {
      const canReturnImagePost =
        Boolean(options.allowImageHeavyShortText) && (xhsResult.imageUrls?.length ?? 0) > 0;
      if (xhsResult.contentLength >= MIN_CONTENT_CHAR_COUNT || canReturnImagePost) {
        return xhsResult;
      }
    }
    const antiCrawlMsg = detectAntiCrawlFromText(document.body?.textContent || rawHtml, url);
    if (antiCrawlMsg) {
      throw new AntiCrawlDetectedError(antiCrawlMsg);
    }
  }

  let title = '';
  let contentHtml = '';
  let imageUrls: string[] = [];

  // 2. 微信公众号专属提取逻辑（含长文章 #js_content 与小绿书兜底）
  if (platform === 'wechat') {
    const titleEl = document.querySelector('#activity-name');
    title = titleEl?.textContent?.trim() || document.title?.trim() || '微信公众号文章';

    const contentEl = document.querySelector('#js_content');
    if (contentEl) {
      contentEl.querySelectorAll('#js_profile_qrcode, script, style').forEach((el) => el.remove());
      contentEl.querySelectorAll('img').forEach((img) => {
        const dataSrc = img.getAttribute('data-src') || img.getAttribute('data-original');
        if (dataSrc && !img.getAttribute('src')) {
          img.setAttribute('src', dataSrc);
        }
      });
      contentHtml = contentEl.innerHTML;
      imageUrls = collectUniqueImageUrls(contentEl);
    }

    const wechatPlainLen = contentEl?.textContent?.replace(/\s+/g, '').length ?? 0;
    if (!contentHtml || wechatPlainLen < MIN_CONTENT_CHAR_COUNT) {
      const extra = extractWechatExtraPayload(document, rawHtml);
      if (extra.title && (!title || title === '微信公众号文章')) {
        title = extra.title;
      }
      if (extra.imageUrls.length > 0) {
        imageUrls = collectUniqueImageUrls(contentEl, extra.imageUrls);
      }
      if (extra.bodyText || imageUrls.length > 0) {
        const turndown = createTurndown();
        const existingMd = contentHtml ? turndown.turndown(contentHtml).trim() : '';
        const mergedParts: string[] = [];
        if (existingMd.length >= extra.bodyText.replace(/\s+/g, '').length && existingMd) {
          mergedParts.push(existingMd);
        } else if (extra.bodyText) {
          mergedParts.push(extra.bodyText);
        }
        if (imageUrls.length > 0 && !existingMd.includes(imageUrls[0]!)) {
          mergedParts.push(imageUrls.map((u, idx) => `![微信图文 ${idx + 1}](${u})`).join('\n'));
        }
        const combinedMd = mergedParts.join('\n\n').trim();
        const plainLen = combinedMd.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\s+/g, '').length;
        if (
          plainLen >= MIN_CONTENT_CHAR_COUNT ||
          (Boolean(options.allowImageHeavyShortText) && imageUrls.length > 0)
        ) {
          return {
            title: title.replace(/[\r\n\t]+/g, ' ').trim() || '微信公众号文章',
            markdown: combinedMd,
            contentLength: plainLen,
            imageUrls,
            platform: 'wechat',
          };
        }
      }
    }
  }

  // 3. 知乎专栏/问答提取
  if (platform === 'zhihu' && !contentHtml) {
    const zhihu = extractZhihuFromDom(document);
    if (zhihu) {
      title = zhihu.title;
      contentHtml = zhihu.contentHtml;
    }
  }

  // 4. 在走通用 Readability 前先检测是否命中小红书/微信/知乎显式反爬验证页
  const bodyOrRaw = `${document.body?.textContent || ''} ${rawHtml.includes('wappoc_appmsgcaptcha') ? 'wappoc_appmsgcaptcha' : ''}`;
  const earlyAntiCrawl = detectAntiCrawlFromText(bodyOrRaw, url);
  if (earlyAntiCrawl && !contentHtml.trim()) {
    throw new AntiCrawlDetectedError(earlyAntiCrawl);
  }

  // 5. 若站点专属未命中，走通用 Readability
  if (!contentHtml) {
    document.querySelectorAll('script, style, noscript').forEach((el) => el.remove());

    const reader = new Readability(document);
    const article = reader.parse();

    if (article) {
      title = title || article.title?.trim() || document.title?.trim() || '未命名网页';
      contentHtml = article.content || '';
    } else {
      title = title || document.title?.trim() || '未命名网页';
      const body = document.querySelector('body');
      contentHtml = body?.innerHTML || '';
    }

    if (!imageUrls.length) {
      imageUrls = collectUniqueImageUrls(document.body);
    }
  }

  title = title.replace(/[\r\n\t]+/g, ' ').trim() || '未命名网页';

  // 6. 转换为结构化 Markdown
  const turndown = createTurndown();
  const markdown = turndown.turndown(contentHtml).trim();
  const cleanTextLength = markdown.replace(/\s+/g, '').length;

  if (cleanTextLength < MIN_CONTENT_CHAR_COUNT) {
    const postAntiCrawl = detectAntiCrawlFromText(`${markdown}\n${rawHtml}`, url);
    if (postAntiCrawl) {
      throw new AntiCrawlDetectedError(postAntiCrawl);
    }
    throw new DocumentParseError(
      `网页正文提取失败或内容过短（有效字数：${cleanTextLength}，需 >= ${MIN_CONTENT_CHAR_COUNT} 字），请检查目标页面是否需要登录或受到防爬拦截`,
      true
    );
  }

  return {
    title,
    markdown,
    contentLength: cleanTextLength,
    ...(imageUrls.length > 0 ? { imageUrls } : {}),
    platform,
  };
}
