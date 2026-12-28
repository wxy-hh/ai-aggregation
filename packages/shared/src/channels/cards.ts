/**
 * 飞书 Interactive Card JSON 2.0 统一卡片构造器 (PRD-06 §5.2 / ADR-0093)
 *
 * 所有卡片强制开启 `config.update_multi: true`，采用单卡一体交付：
 * - 短内容（≤ 350 字）直接在卡片展示完整渲染后的 Markdown；
 * - 中长内容（> 350 字）顶部展示去寒暄精炼导语 + 配图 + 可展开的 `collapsible_panel` 全文；
 * - 统一受 26 KB（飞书 30 KB 硬上限预留 4 KB 余量）UTF-8 精确字节护栏保护；
 * - 单次配图上限 3 张（1 图横铺 / 2 图 2 列 / 3 图上 1 横幅下 2 列）。
 */

import type {
  FeishuApprovalCardCallbackValue,
  FeishuIngestUndoCardCallbackValue,
} from './types';
import type {
  ChannelSubscriptionFeedbackAction,
  ChannelSubscriptionSummary,
  FeishuBriefingCardCallbackValue,
} from './subscriptions';

export const FEISHU_CARD_SUMMARY_MAX_CHARS = 180 as const;
export const FEISHU_CARD_INLINE_MAX_CHARS = 350 as const;
export const FEISHU_CARD_SAFE_MAX_BYTES = 26 * 1024;
export const FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS = 600 as const;
export const FEISHU_CARD_MAX_IMAGES = 3 as const;

const utf8Encoder = new TextEncoder();

export type FeishuCardTemplateColor =
  | 'blue'
  | 'green'
  | 'orange'
  | 'red'
  | 'yellow'
  | 'grey';

export interface FeishuCardImageItem {
  feishuImgKey: string;
  alt?: string;
}

export interface FeishuCardJson {
  schema: '2.0';
  config: {
    update_multi: true;
    wide_screen_mode?: boolean;
  };
  header: {
    template: FeishuCardTemplateColor;
    title: {
      tag: 'plain_text';
      content: string;
    };
  };
  body: {
    elements: Array<Record<string, unknown>>;
  };
}

/** 飞书 `card.action.trigger` 3 秒同步回调响应载荷 */
export interface FeishuCardCallbackResponse {
  toast?: {
    type: 'info' | 'success' | 'warning' | 'error';
    content: string;
  };
  card?: {
    type: 'raw';
    data: FeishuCardJson;
  };
}

export type IngestFailCategory =
  | 'anti_crawl'
  | 'feishu_doc_no_permission'
  | 'unsupported_or_oversize'
  | 'empty_or_scanned'
  | 'vision_quota_exceeded'
  | 'kb_capacity_exceeded';

/** 裁剪卡片摘要正文（严格封顶 180 字） */
export function truncateCardSummary(
  raw: string,
  maxChars: number = FEISHU_CARD_SUMMARY_MAX_CHARS
): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** 精确计算飞书消息体（JSON.stringify({ content: JSON.stringify(card) })）的 UTF-8 字节数 */
export function measureFeishuCardPayloadBytes(card: FeishuCardJson): number {
  return utf8Encoder.encode(JSON.stringify({ content: JSON.stringify(card) })).byteLength;
}

/** 去除常见 AI 开场寒暄与「配图已生成/以下是整理文稿」元叙述段落（保留核心正文） */
function stripLeadingAiMetaPreamble(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n').trim();
  text = text.replace(
    /^(?:好的|没问题|收到|当然|了解|为你整理如下|以下是.*?)[，,：:\n]+/u,
    ''
  ).trim();

  // 若前面存在「配图已生成…下面整理了…」这类元叙述段且后文仍有实质内容，最多剥离前 2 段
  for (let i = 0; i < 2; i += 1) {
    const sepIdx = text.indexOf('\n\n');
    if (sepIdx < 0) break;
    const firstPara = text.slice(0, sepIdx).trim();
    const rest = text.slice(sepIdx + 2).trim();
    if (!rest) break;
    const isMetaPreamble =
      /^(?:(?:一|两|二|三|\d+)[张幅组]?配图(?:均)?已(?:成功)?生成|已完成知识库检索|已为你(?:生成|整理)|下面(?:是整理好的|把|为你整理)|整理好的(?:图文|文稿|介绍)如下)/u.test(
        firstPara
      ) ||
      (firstPara.length <= 220 &&
        /(?:配图已生成|整理在右侧工作台|可直接复制转发|介绍文稿如下|题图与章节插图)/.test(
          firstPara
        ));
    if (!isMetaPreamble) break;
    text = rest;
  }

  return text;
}

/** 规范化卡片内 Markdown 文本：去除前导寒暄、降级过深标题并收紧空行 */
export function normalizeFeishuCardMarkdown(raw: string): string {
  let text = stripLeadingAiMetaPreamble(raw);
  // 飞书 Card 2.0 对 5/6 级标题渲染支持有限，转为加粗小节更易读
  text = text.replace(/^#{5,6}\s+(.+)$/gmu, '**$1**');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim() || raw.trim();
}

/**
 * 清洗为适合飞书/微信直接复制转发的干净纯文本：
 * 去除寒暄、引用脚标与参考来源尾段，并把 Markdown 语法转为纯文本排版。
 */
export function formatFeishuPlainCopyText(raw: string, maxChars = 36000): string {
  let text = stripLeadingAiMetaPreamble(raw);
  // 去除行内脚标与文末参考来源段落
  text = text.replace(/\[\d+\]/g, '');
  text = text.replace(/\n+(?:参考来源|引用来源|信息来源)[:：][\s\S]*$/u, '');
  // 移除 Markdown 图片与转换超链接
  text = text.replace(/!\[[^\]]*]\([^)]*\)/g, '');
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
    label.trim() === url.trim() ? url.trim() : `${label.trim()}（${url.trim()}）`
  );
  // 移除代码块围栏与行内反引号，保留代码正文
  text = text.replace(/```[^\n]*\n([\s\S]*?)```/g, '$1');
  text = text.replace(/```[a-zA-Z0-9_-]*/g, '');
  text = text.replace(/`([^`\n]+)`/g, '$1');
  // 逐行转换表格行并过滤分隔行
  text = text
    .split('\n')
    .filter((line) => !/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/u.test(line))
    .map((line) => {
      if (/^\s*\|.+\|\s*$/u.test(line)) {
        return line
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' · ');
      }
      return line;
    })
    .join('\n');
  // 标题与引用块转为纯文本可读符号
  text = text.replace(/^#{1,2}\s+(.+)$/gmu, '【$1】');
  text = text.replace(/^#{3,6}\s+(.+)$/gmu, '▸ $1');
  text = text.replace(/^>\s?/gmu, '');
  text = text.replace(/^[ \t]*[-*+]\s+/gmu, '• ');
  // 去掉加粗/删除线/成对星号斜体符号（避免误删参数中的连字符与下划线）
  text = text.replace(/(\*\*|__)(.+?)\1/gu, '$2');
  text = text.replace(/~~(.+?)~~/gu, '$1');
  text = text.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/gu, '$1');
  // 清理水平分割线并压紧空行
  text = text.replace(/^\s*(?:---+|===+|\*\*\*+)\s*$/gmu, '');
  text = text.replace(/\n{3,}/g, '\n\n');

  const cleaned = text.trim() || raw.trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxChars).trimEnd()}…\n\n（完整长文请点击卡片「去工作台精修」查看）`;
}

/** 提纯卡片顶部导语摘要（去寒暄、去 Markdown 符号并限制 180 字） */
export function extractCardLeadSummary(
  raw: string,
  maxChars: number = FEISHU_CARD_SUMMARY_MAX_CHARS
): string {
  const normalized = normalizeFeishuCardMarkdown(raw);
  const plain = formatFeishuPlainCopyText(normalized);
  return truncateCardSummary(plain, maxChars);
}

/** 安全切分字符串末尾，避免从 UTF-16 代理对（emoji 等）中间断开 */
function safeSliceEnd(text: string, end: number): string {
  if (end <= 0) return '';
  let clamped = Math.min(end, text.length);
  const code = text.charCodeAt(clamped - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    clamped -= 1;
  }
  return text.slice(0, clamped);
}

/** 优先在段落/换行边界安全截断折叠正文，并补齐未闭合的代码围栏 */
function clipPanelMarkdownAtBoundary(text: string, maxLen: number, totalCharCount: number): string {
  let prefix = safeSliceEnd(text, maxLen);
  if (prefix.length < text.length) {
    const minKeep = Math.floor(prefix.length * 0.6);
    const paraBreak = prefix.lastIndexOf('\n\n');
    if (paraBreak >= minKeep) {
      prefix = prefix.slice(0, paraBreak);
    } else {
      const lineBreak = prefix.lastIndexOf('\n');
      if (lineBreak >= minKeep) {
        prefix = prefix.slice(0, lineBreak);
      }
    }
  }
  prefix = prefix.trimEnd();
  // 若截断位置落入未闭合代码块，自动补齐围栏避免卡片后半段样式错乱
  const fenceCount = (prefix.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    prefix += '\n```';
  }
  const notice =
    `\n\n---\n\n> 全文较长（共 ${totalCharCount} 字），已按飞书单卡体积上限展示前部内容；点击下方「去工作台精修」查看完整版，或引用本卡回复「发纯文本」获取完整纯文本。`;
  return `${prefix}${notice}`;
}

/** 在卡片超 26 KB 安全上限时对目标 Markdown 节点二分裁剪，确保绝不触发飞书 230025 体积超限 */
function fitCardWithinByteBudget(
  card: FeishuCardJson,
  targetMarkdownNode: Record<string, unknown>,
  fullMarkdown: string,
  totalCharCount: number
): FeishuCardJson {
  targetMarkdownNode.content = fullMarkdown;
  if (measureFeishuCardPayloadBytes(card) <= FEISHU_CARD_SAFE_MAX_BYTES) {
    return card;
  }

  let low = 0;
  let high = fullMarkdown.length;
  let bestContent = clipPanelMarkdownAtBoundary(fullMarkdown, 0, totalCharCount);

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = clipPanelMarkdownAtBoundary(fullMarkdown, mid, totalCharCount);
    targetMarkdownNode.content = candidate;
    if (measureFeishuCardPayloadBytes(card) <= FEISHU_CARD_SAFE_MAX_BYTES) {
      bestContent = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  targetMarkdownNode.content = bestContent;
  return card;
}

/** 构造统一图文正文区块（短文直出渲染全文，中长文精炼导语 + 配图 + 折叠全文面板） */
function buildChatContentSection(input: {
  copyText: string;
  images: FeishuCardImageItem[];
}): {
  charCount: number;
  elements: Array<Record<string, unknown>>;
  panelMarkdownNode: Record<string, unknown>;
  fullMarkdown: string;
} {
  const fullMarkdown = normalizeFeishuCardMarkdown(input.copyText);
  const charCount = input.copyText.replace(/\s+/g, '').length;
  const imageElements = buildCardImageElements(input.images);

  if (charCount <= FEISHU_CARD_INLINE_MAX_CHARS) {
    const inlineNode = makeMarkdownElement(fullMarkdown);
    return {
      charCount,
      elements: [inlineNode, ...imageElements],
      panelMarkdownNode: inlineNode,
      fullMarkdown,
    };
  }

  const leadNode = makeMarkdownElement(
    extractCardLeadSummary(input.copyText, FEISHU_CARD_SUMMARY_MAX_CHARS)
  );
  const panelMarkdownNode = makeMarkdownElement(fullMarkdown);
  const collapsiblePanel: Record<string, unknown> = {
    tag: 'collapsible_panel',
    expanded: false,
    background_color: 'grey',
    header: {
      title: {
        tag: 'markdown',
        content: `**📄 展开完整图文正文（${charCount} 字）**`,
      },
    },
    elements: [panelMarkdownNode],
  };

  return {
    charCount,
    elements: [leadNode, ...imageElements, collapsiblePanel],
    panelMarkdownNode,
    fullMarkdown,
  };
}

/** 构造跨端知识库深链（支持绝对基址与相对路径） */
function buildCrossEndKnowledgeUrl(
  kbId: string,
  docId: string,
  publicBaseUrl?: string | null
): string {
  const path = `/knowledge?kbId=${encodeURIComponent(kbId)}&docId=${encodeURIComponent(docId)}`;
  return joinPublicUrl(path, publicBaseUrl);
}

/** 构造跨端对话工作台深链（支持绝对基址与相对路径） */
function buildCrossEndChatUrl(
  conversationId: string,
  publicBaseUrl?: string | null
): string {
  const path = `/chat?historyId=${encodeURIComponent(conversationId)}`;
  return joinPublicUrl(path, publicBaseUrl);
}

function joinPublicUrl(path: string, publicBaseUrl?: string | null): string {
  const base = publicBaseUrl?.trim().replace(/\/+$/, '');
  if (!base) return path;
  return `${base}${path}`;
}

function makeMarkdownElement(content: string): Record<string, unknown> {
  return { tag: 'markdown', content };
}

function makeGreyNoteElement(content: string): Record<string, unknown> {
  return {
    tag: 'markdown',
    content: `<font color="grey">${content}</font>`,
  };
}

function makeActionLinkButton(text: string, url: string): Record<string, unknown> {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: text },
    type: 'primary_text',
    behaviors: [
      {
        type: 'open_url',
        default_url: url,
        pc_url: url,
        ios_url: url,
        android_url: url,
      },
    ],
  };
}

/** 构造飞书 Card JSON 2.0 回调按钮（触发 `card.action.trigger` 事件） */
function makeCallbackButton(input: {
  elementId: string;
  text: string;
  type: 'primary' | 'danger' | 'default';
  value:
    | FeishuApprovalCardCallbackValue
    | FeishuBriefingCardCallbackValue
    | FeishuIngestUndoCardCallbackValue;
}): Record<string, unknown> {
  return {
    tag: 'button',
    element_id: input.elementId,
    text: { tag: 'plain_text', content: input.text },
    type: input.type,
    behaviors: [
      {
        type: 'callback',
        value: input.value as unknown as Record<string, unknown>,
      },
    ],
  };
}

/**
 * 构造配图网格元素（上限 3 张）：
 * - 1 张：横铺 fit_horizontal
 * - 2 张：2 列 column_set
 * - 3 张：上 1 横铺 + 下 2 列 column_set
 */
export function buildCardImageElements(
  images: FeishuCardImageItem[]
): Array<Record<string, unknown>> {
  const valid = images
    .filter((img) => Boolean(img.feishuImgKey))
    .slice(0, FEISHU_CARD_MAX_IMAGES);
  if (valid.length === 0) return [];

  const toImg = (item: FeishuCardImageItem, idx: number, mode: 'fit_horizontal' | 'crop_center') => ({
    tag: 'img',
    img_key: item.feishuImgKey,
    alt: { tag: 'plain_text', content: item.alt || `配图 ${idx + 1}` },
    mode,
    preview: true,
  });

  if (valid.length === 1) {
    return [toImg(valid[0]!, 0, 'fit_horizontal')];
  }

  if (valid.length === 2) {
    return [
      {
        tag: 'column_set',
        flex_mode: 'none',
        horizontal_spacing: '8px',
        columns: [
          { tag: 'column', width: 'weighted', weight: 1, elements: [toImg(valid[0]!, 0, 'crop_center')] },
          { tag: 'column', width: 'weighted', weight: 1, elements: [toImg(valid[1]!, 1, 'crop_center')] },
        ],
      },
    ];
  }

  return [
    toImg(valid[0]!, 0, 'fit_horizontal'),
    {
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: '8px',
      columns: [
        { tag: 'column', width: 'weighted', weight: 1, elements: [toImg(valid[1]!, 1, 'crop_center')] },
        { tag: 'column', width: 'weighted', weight: 1, elements: [toImg(valid[2]!, 2, 'crop_center')] },
      ],
    },
  ];
}

function createCard(
  template: FeishuCardTemplateColor,
  title: string,
  elements: Array<Record<string, unknown>>
): FeishuCardJson {
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      wide_screen_mode: true,
    },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: title,
      },
    },
    body: {
      elements,
    },
  };
}

// ==================== 场景 1：入库四态与纠错卡片 ====================

export function buildFeishuIngestPendingCard(input: {
  kbName: string;
  objectLabel: string;
  /** 本次入库会带上配图；取图与上传耗时更长，预估耗时随之放宽 */
  hasImages?: boolean;
  /** 当前仍在提供检索的旧版本号（构建新版期间明确告知旧版可用） */
  servingVersion?: number | null;
  /** 本次正在构建的目标版本号 */
  latestVersion?: number | null;
}): FeishuCardJson {
  const estimate = input.hasImages ? '10～30' : '3～10';
  const versionNotice =
    typeof input.servingVersion === 'number' && input.servingVersion >= 1
      ? `当前仍在使用 v${input.servingVersion}，正在构建 v${
          typeof input.latestVersion === 'number' && input.latestVersion >= 1
            ? input.latestVersion
            : input.servingVersion + 1
        }…\n\n`
      : '';
  return createCard('blue', `⏳ 正在入库 · ${input.kbName}`, [
    makeMarkdownElement(
      `${versionNotice}正在处理 **${input.objectLabel}**，预计耗时 ${estimate} 秒，完成后将在此卡片原位更新结果。`
    ),
  ]);
}

export function buildFeishuIngestSuccessCard(input: {
  title: string;
  kbId: string;
  kbName: string;
  docId: string;
  chunkCount: number;
  summary: string;
  /** 当前已发布生效的版本号 */
  version?: number;
  kbFallbackNotice?: string | null;
  /** 已随正文入库的配图张数；大于 0 时在卡片上写明「配图 N 张」 */
  storedImageCount?: number;
  /** 本应入库但没入库的配图张数；大于 0 时在卡片上明示，不得静默丢内容 */
  omittedImageCount?: number;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const shortTitle = input.title.length > 24 ? `${input.title.slice(0, 23)}…` : input.title;
  const versionText =
    typeof input.version === 'number' && input.version >= 1
      ? ` · **版本**：v${input.version}`
      : '';
  const storedImages =
    typeof input.storedImageCount === 'number' && input.storedImageCount > 0
      ? ` · **配图**：${input.storedImageCount} 张`
      : '';
  const hasStoredImages =
    typeof input.storedImageCount === 'number' && input.storedImageCount > 0;
  const omittedImages =
    typeof input.omittedImageCount === 'number' && input.omittedImageCount > 0
      ? hasStoredImages
        ? `\n⚠️ 另有 ${input.omittedImageCount} 张配图未入库`
        : `\n⚠️ 本次仅存入文字（${input.omittedImageCount} 张配图未入库）`
      : '';
  const elements: Array<Record<string, unknown>> = [
    makeMarkdownElement(
      `**归属库**：《${input.kbName}》${versionText} · **有效切片**：${input.chunkCount} 条${storedImages}${
        input.kbFallbackNotice ? `\n${input.kbFallbackNotice}` : ''
      }${omittedImages}\n\n${truncateCardSummary(input.summary, 100)}`
    ),
    makeGreyNoteElement('长按本卡 → 回复「撤回」或「移到某库」可立即调整。'),
    makeCallbackButton({
      elementId: 'ingest_undo',
      text: '撤回',
      type: 'danger',
      value: { v: 1, kind: 'ingest_undo' },
    }),
    makeActionLinkButton('去知识库查看', buildCrossEndKnowledgeUrl(input.kbId, input.docId, input.publicBaseUrl)),
  ];
  return createCard('green', `✅ 已入库 · ${shortTitle}`, elements);
}

export function buildFeishuIngestFailedCard(input: {
  category: IngestFailCategory;
  reasonDetail: string;
  kbName?: string;
  /** 当前仍在提供检索的旧版本号（构建新版失败但旧版可用时透出） */
  servingVersion?: number | null;
  /** 本次构建失败的目标版本号 */
  latestVersion?: number | null;
}): FeishuCardJson {
  let title = '❌ 入库未成功';
  let guidance = '';

  switch (input.category) {
    case 'anti_crawl':
      title = '❌ 网页抓取受阻（已开启 5 分钟补救槽）';
      guidance = `原因：${input.reasonDetail}\n\n**补救方式**：直接把文章正文（≥ 150 字，无需加前缀）粘贴发给我，5 分钟内将自动归入《${input.kbName ?? '默认知识库'}》并保留原链接；也可以在浏览器另存为 PDF 后转发给我。`;
      break;
    case 'feishu_doc_no_permission':
      title = '❌ 飞书云文档暂无读取权限';
      guidance = `原因：${input.reasonDetail}\n\n**补救方式**：机器人当前暂无权限访问该飞书云文档，请导出为 PDF/Markdown 文件转发给我，或复制正文直接发我。`;
      break;
    case 'unsupported_or_oversize':
      title = '❌ 文件格式或体积暂不支持';
      guidance = `原因：${input.reasonDetail}\n\n**支持格式**：PDF、DOCX、MD、TXT、XLSX、CSV（单文件不超过 20MB），或常见图片截图（PNG/JPG/WEBP）。`;
      break;
    case 'empty_or_scanned':
      title = '❌ 未能从文档提取有效文本';
      guidance = `原因：${input.reasonDetail}\n\n**补救方式**：若文档为纯扫描件或加密图片 PDF，可将关键页截图直接发我，系统会通过视觉理解提取内容入库。`;
      break;
    case 'vision_quota_exceeded':
      title = '❌ 今日图片视觉提纯额度已达上限';
      guidance = `原因：${input.reasonDetail}\n\n可明日再试，或改为直接发送文字/文档（PDF/DOCX/MD）继续入库。`;
      break;
    case 'kb_capacity_exceeded':
      title = '❌ 知识库容量已达上限';
      guidance = `原因：${input.reasonDetail}\n\n请引用其他卡片回复「移到」整理或前往 Web 端知识库清理后再入库。`;
      break;
  }

  const servingNotice =
    typeof input.servingVersion === 'number' && input.servingVersion >= 1
      ? `\n\n**当前可用版本**：${
          typeof input.latestVersion === 'number' && input.latestVersion >= 1
            ? `v${input.latestVersion} 构建未完成`
            : '新版构建未完成'
        }，当前仍继续使用 v${input.servingVersion} 提供检索。`
      : '';

  return createCard('red', title, [makeMarkdownElement(`${guidance}${servingNotice}`)]);
}

export function buildFeishuIngestDedupCard(input: {
  title: string;
  kbName: string;
  kbId: string;
  docId: string;
  daysAgoLabel: string;
  /** 最新提交版本号 */
  version?: number;
  /** 当前检索有效版本号 */
  servingVersion?: number | null;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const effectiveVersion =
    typeof input.servingVersion === 'number' && input.servingVersion >= 1
      ? input.servingVersion
      : typeof input.version === 'number' && input.version >= 1
        ? input.version
        : null;
  const versionLabel = effectiveVersion !== null ? `（当前有效版本：v${effectiveVersion}）` : '';
  return createCard('yellow', `ℹ️ 检测到重复资料 · ${input.title}`, [
    makeMarkdownElement(
      `《${input.title}》${versionLabel}已于 **${input.daysAgoLabel}** 存入《${input.kbName}》，已跳过重复切片避免污染召回。`
    ),
    makeGreyNoteElement('长按本卡 → 回复「覆盖更新」即可按当前版本替换旧版索引。'),
    makeActionLinkButton('去知识库查看', buildCrossEndKnowledgeUrl(input.kbId, input.docId, input.publicBaseUrl)),
  ]);
}

export function buildFeishuIngestUndoneCard(input: { title: string; kbName: string }): FeishuCardJson {
  return createCard('grey', `↩️ 已撤回入库 · ${input.title}`, [
    makeMarkdownElement(`已从《${input.kbName}》移除《${input.title}》，后续检索将不再召回该内容。`),
  ]);
}

/** 判重拦下时的收尾卡：待处理卡原位改灰，如实告知已存过（不谎报成入库成功） */
export function buildFeishuIngestDuplicateSkippedCard(input: { kbName: string }): FeishuCardJson {
  return createCard('grey', 'ℹ️ 已存过 · 未重复入库', [
    makeMarkdownElement(`这条已经存进《${input.kbName}》了，不重复存。`),
  ]);
}

// ==================== 场景 2 & 3：图文生成分阶段卡片 ====================

export function buildFeishuChatPendingCard(input: {
  shortTitle: string;
  versionLabel?: string;
}): FeishuCardJson {
  const versionPrefix = input.versionLabel ? `${input.versionLabel} · ` : '';
  return createCard('blue', `⏳ 正在处理 · ${versionPrefix}${input.shortTitle}`, [
    makeMarkdownElement('步骤 1/3：正在检索知识库并构思内容方案…'),
  ]);
}

export function buildFeishuChatCopyReadyCard(input: {
  shortTitle: string;
  copyText: string;
  expectedImageCount: number;
  versionLabel?: string;
}): FeishuCardJson {
  const versionPrefix = input.versionLabel ? `${input.versionLabel} · ` : '';
  const elements: Array<Record<string, unknown>> = [
    makeMarkdownElement(truncateCardSummary(input.copyText)),
  ];
  if (input.expectedImageCount > 0) {
    elements.push(
      makeGreyNoteElement(
        `🎨 文案已就绪，正在绘制 ${Math.min(input.expectedImageCount, FEISHU_CARD_MAX_IMAGES)} 张配图（预计 15～30 秒）…`
      )
    );
  }
  return createCard('blue', `🎨 文案已就绪 · ${versionPrefix}${input.shortTitle}`, elements);
}

export function buildFeishuChatSuccessCard(input: {
  shortTitle: string;
  copyText: string;
  images: FeishuCardImageItem[];
  citations?: string[];
  conversationId: string;
  versionLabel?: string;
  saveToKbHint?: boolean;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const versionPrefix = input.versionLabel ? `${input.versionLabel} · ` : '';
  const imgCount = Math.min(input.images.length, FEISHU_CARD_MAX_IMAGES);
  const section = buildChatContentSection({
    copyText: input.copyText,
    images: input.images,
  });
  const headerSuffix =
    imgCount > 0 ? `（${imgCount} 图 + ${section.charCount} 字）` : `（${section.charCount} 字）`;

  const elements: Array<Record<string, unknown>> = [...section.elements];

  if (input.citations && input.citations.length > 0) {
    elements.push(
      makeGreyNoteElement(`引用来源：${input.citations.slice(0, 3).join(' · ')}`)
    );
  }

  elements.push(
    makeGreyNoteElement(
      input.saveToKbHint
        ? '提示：引用本卡回复「发纯文本」「发原图」「存一下」或「存到某库」，也可直接引用提修改意见。'
        : '引用本卡回复「发纯文本」「发原图」「存一下」或直接提修改意见。'
    )
  );

  elements.push(
    makeActionLinkButton('去工作台精修', buildCrossEndChatUrl(input.conversationId, input.publicBaseUrl))
  );

  const card = createCard(
    'green',
    `✅ 图文已就绪 · ${versionPrefix}${input.shortTitle}${headerSuffix}`,
    elements
  );
  return fitCardWithinByteBudget(
    card,
    section.panelMarkdownNode,
    section.fullMarkdown,
    section.charCount
  );
}

export function buildFeishuChatPartialCard(input: {
  shortTitle: string;
  copyText: string;
  succeededImages: FeishuCardImageItem[];
  failedImages: Array<{ index: number; reason: string }>;
  conversationId: string;
  versionLabel?: string;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const versionPrefix = input.versionLabel ? `${input.versionLabel} · ` : '';
  const section = buildChatContentSection({
    copyText: input.copyText,
    images: input.succeededImages,
  });
  const elements: Array<Record<string, unknown>> = [...section.elements];

  const failureNotes = input.failedImages
    .map((f) => `第 ${f.index} 张失败（${f.reason}）`)
    .join('；');
  const retryHint =
    input.succeededImages.length > 0
      ? `引用本卡回复「补画第 ${input.failedImages[0]?.index ?? 1} 张」即可单独重绘，不会覆盖文案与已成功配图。`
      : '引用本卡回复「重新配图」即可按原描述重试绘制。';

  elements.push(
    makeGreyNoteElement(
      `⚠️ 部分配图未成功：${failureNotes}。\n${retryHint}（也可回复「发纯文本」获取完整文字）`
    )
  );
  elements.push(
    makeActionLinkButton('去工作台精修', buildCrossEndChatUrl(input.conversationId, input.publicBaseUrl))
  );

  const card = createCard(
    'orange',
    `⚠️ 图文部分就绪 · ${versionPrefix}${input.shortTitle}`,
    elements
  );
  return fitCardWithinByteBudget(
    card,
    section.panelMarkdownNode,
    section.fullMarkdown,
    section.charCount
  );
}

export function buildFeishuChatFailedCard(input: {
  shortTitle: string;
  reason: string;
  guidance?: string;
}): FeishuCardJson {
  const bodyText = `**失败原因**：${input.reason}\n\n${
    input.guidance ?? '可引用本卡回复「重试」再次尝试，或前往 Web 工作台查看账户配额状态。'
  }`;
  return createCard('red', `❌ 执行未完成 · ${input.shortTitle}`, [makeMarkdownElement(bodyText)]);
}

// ==================== 速查、测试与语音兜底 ====================

export function buildFeishuHelpCard(): FeishuCardJson {
  return createCard('blue', '📘 飞书 AI 工作助手 · 4 步速查', [
    makeMarkdownElement(
      '1. **随手入库**：直接转发文件、图片截图、链接或合并转发（3.5s 内多图自动合并）即可存入默认知识库；\n' +
        '2. **图文与外部工具**：直接提需求，或调用你在工作台配置并启用的 Webhook / MCP 工具，外部写操作会弹出审批卡片等你拍板；\n' +
        '3. **聊天流轻改与回执**：引用卡片回复修改意见产出 `v2` 新卡，也可回复「发纯文本 / 发原图 / 存一下 / 移到某库 / 撤回」或对审批卡回复「批准 / 拒绝」；\n' +
        '4. **速查与定时订阅**：发送「知识库」查看库列表，「我的订阅」管理简报；也可直接说「每周五 17:00 汇总本周资料推给我」创建周期简报。'
    ),
  ]);
}

// ==================== 场景 5：飞书远程审批五态卡片（ADR-0094） ====================

/** 格式化审批过期时间（固定东八区 HH:mm，便于移动端直观判断有效期） */
function formatApprovalExpiresAt(expiresAt: number): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return '10 分钟内有效';
  const hhmm = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
  return `${hhmm}（东八区）前有效`;
}

/** 转义代码块围栏，避免参数正文内含三个反引号时破坏卡片 Markdown 渲染 */
function formatApprovalParamsBlock(params: Record<string, unknown>): {
  text: string;
  charCount: number;
} {
  const rawJson = JSON.stringify(params ?? {}, null, 2);
  const safeJson = rawJson.replace(/```/g, '` ` `');
  return {
    text: `\`\`\`json\n${safeJson}\n\`\`\``,
    charCount: rawJson.length,
  };
}

/**
 * 构造待审批确认卡片（JSON 2.0 按钮回调 + 完整参数硬字节校验）：
 * - 严格禁止将 HMAC token 放入按钮回调载荷；
 * - 严格完整展示调用参数（ADR-0064 §3），超过 26 KB 安全上限直接返回 { ok: false } 阻断审批。
 */
export function buildFeishuApprovalPendingCard(input: {
  callId: string;
  toolName: string;
  toolDisplayName?: string;
  serverName?: string;
  host: string;
  params: Record<string, unknown>;
  expiresAt: number;
  retryNotice?: string | null;
}): { ok: true; card: FeishuCardJson } | { ok: false; reason: string } {
  const toolLabel = input.toolDisplayName?.trim() || input.toolName;
  const sourceLabel = input.serverName?.trim()
    ? `MCP 服务 · ${input.serverName.trim()}`
    : '自定义 Webhook';
  const paramsBlock = formatApprovalParamsBlock(input.params);
  const expiresLabel = formatApprovalExpiresAt(input.expiresAt);

  const elements: Array<Record<string, unknown>> = [];
  if (input.retryNotice?.trim()) {
    elements.push(makeMarkdownElement(`⚠️ **上次执行未完成**：${input.retryNotice.trim()}`));
  }

  elements.push(
    makeMarkdownElement(
      `**即将调用**：${toolLabel}（\`${input.toolName}\`）\n` +
        `**工具来源**：${sourceLabel}\n` +
        `**目标域名**：\`${input.host}\`\n` +
        `**有效期限**：${expiresLabel}`
    )
  );

  if (paramsBlock.charCount <= 600) {
    elements.push(makeMarkdownElement(`**调用参数**：\n${paramsBlock.text}`));
  } else {
    elements.push({
      tag: 'collapsible_panel',
      expanded: false,
      background_color: 'grey',
      header: {
        title: {
          tag: 'markdown',
          content: `**📋 展开查看完整调用参数（${paramsBlock.charCount} 字符）**`,
        },
      },
      elements: [makeMarkdownElement(paramsBlock.text)],
    });
  }

  elements.push(
    makeMarkdownElement('⚠️ **风险提示**：批准后将向外部服务真实发送上述参数并产生副作用，请确认无误后操作。')
  );

  elements.push({
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: '12px',
    columns: [
      {
        tag: 'column',
        width: 'weighted',
        weight: 1,
        elements: [
          makeCallbackButton({
            elementId: 'approval_approve',
            text: '✅ 批准执行',
            type: 'primary',
            value: {
              v: 1,
              kind: 'approval',
              decision: 'approve',
              callId: input.callId,
            },
          }),
        ],
      },
      {
        tag: 'column',
        width: 'weighted',
        weight: 1,
        elements: [
          makeCallbackButton({
            elementId: 'approval_reject',
            text: '拒绝',
            type: 'danger',
            value: {
              v: 1,
              kind: 'approval',
              decision: 'reject',
              callId: input.callId,
            },
          }),
        ],
      },
    ],
  });

  elements.push(
    makeGreyNoteElement(
      '如点击按钮无响应，可在 Web「消息渠道」点重新授权开启卡片按钮，或引用本卡回复「批准」/「拒绝」。'
    )
  );

  const card = createCard('yellow', `🔐 等待确认执行 · ${toolLabel}`, elements);
  // ADR-0064 §3：完整展示参数，严禁静默截断后批准；超出 26 KB 硬上限直接拒发审批卡
  if (measureFeishuCardPayloadBytes(card) > FEISHU_CARD_SAFE_MAX_BYTES) {
    return {
      ok: false,
      reason: '审批参数过大，超出飞书单卡 26 KB 安全限制，已阻止发起审批；请精简参数后重试。',
    };
  }

  return { ok: true, card };
}

/** 构造审批执行中蓝卡（去除交互按钮防重复提交） */
export function buildFeishuApprovalExecutingCard(input: {
  toolDisplayName: string;
  host: string;
  serverName?: string;
}): FeishuCardJson {
  const sourceLabel = input.serverName?.trim() ? `（${input.serverName.trim()}）` : '';
  return createCard('blue', `⏳ 正在执行 · ${input.toolDisplayName}`, [
    makeMarkdownElement(
      `已收到批准指令，正在调用 **${input.toolDisplayName}**${sourceLabel}（目标域名 \`${input.host}\`），请稍候查看执行回执…`
    ),
  ]);
}

/** 构造审批执行完成绿/红卡（无回调按钮，可选携带工作台深链） */
export function buildFeishuApprovalExecutedCard(input: {
  toolDisplayName: string;
  host?: string;
  serverName?: string;
  status: 'success' | 'failed';
  summary: string;
  durationMs?: number;
  conversationId?: string | null;
  publicBaseUrl?: string | null;
  followUpNotice?: string | null;
}): FeishuCardJson {
  const isSuccess = input.status === 'success';
  const durationNote =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? `（耗时 ${(input.durationMs / 1000).toFixed(1)} 秒）`
      : '';
  const targetMeta = [
    input.serverName?.trim() ? `MCP · ${input.serverName.trim()}` : null,
    input.host?.trim() ? `\`${input.host.trim()}\`` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const elements: Array<Record<string, unknown>> = [
    makeMarkdownElement(
      `**执行状态**：${isSuccess ? '已成功执行' : '执行未成功'}${durationNote}${
        targetMeta ? `\n**目标服务**：${targetMeta}` : ''
      }\n\n**结果回执**：${input.summary || (isSuccess ? '已完成外部调用' : '调用返回异常')}`
    ),
  ];

  if (input.followUpNotice?.trim()) {
    elements.push(makeGreyNoteElement(input.followUpNotice.trim()));
  }

  if (input.conversationId) {
    elements.push(
      makeActionLinkButton(
        '去工作台查看',
        buildCrossEndChatUrl(input.conversationId, input.publicBaseUrl)
      )
    );
  }

  return createCard(
    isSuccess ? 'green' : 'red',
    `${isSuccess ? '✅ 已执行' : '❌ 执行失败'} · ${input.toolDisplayName}`,
    elements
  );
}

/** 构造审批已拒绝灰卡（零模型、零额度） */
export function buildFeishuApprovalRejectedCard(input: {
  toolDisplayName: string;
  host: string;
  serverName?: string;
}): FeishuCardJson {
  const sourceLabel = input.serverName?.trim() ? `（${input.serverName.trim()}）` : '';
  return createCard('grey', `🚫 已拒绝执行 · ${input.toolDisplayName}`, [
    makeMarkdownElement(
      `已取消调用 **${input.toolDisplayName}**${sourceLabel}（目标域名 \`${input.host}\`），本次未产生任何外部写入，且未消耗模型额度。`
    ),
  ]);
}

/** 构造审批已过期/失效灰卡 */
export function buildFeishuApprovalExpiredCard(input: {
  toolDisplayName: string;
  host: string;
  reason: string;
}): FeishuCardJson {
  return createCard('grey', `⌛ 审批已失效 · ${input.toolDisplayName}`, [
    makeMarkdownElement(
      `目标工具 **${input.toolDisplayName}**（\`${input.host}\`）的确认请求已失效：${input.reason}\n\n如需继续，请在飞书重新发送指令发起新任务。`
    ),
  ]);
}

export function buildFeishuKbListCard(input: {
  knowledgeBases: Array<{ id: string; name: string; documentCount: number }>;
  defaultKbId: string | null;
}): FeishuCardJson {
  if (input.knowledgeBases.length === 0) {
    return createCard('blue', '📚 我的知识库（暂无）', [
      makeMarkdownElement('当前名下暂无知识库。直接发送文档、链接或截图给我，系统会自动为你创建「飞书收件箱」并入库。'),
    ]);
  }
  const lines = input.knowledgeBases.map((kb, idx) => {
    const isDefault = kb.id === input.defaultKbId ? '（默认入库）' : '';
    return `${idx + 1}. **《${kb.name}》**${isDefault} — ${kb.documentCount} 篇`;
  });
  return createCard('blue', `📚 我的知识库（${input.knowledgeBases.length} 个）`, [
    makeMarkdownElement(lines.join('\n')),
    makeGreyNoteElement('转发资料后直接补充「存到 + 库名」即可归入指定知识库。'),
  ]);
}

export const FEISHU_VOICE_FALLBACK_TEXT =
  '暂不支持直接处理语音消息，请使用飞书自带的「语音转文字」发送，我就能立刻为你入库或生成图文啦。';

// ==================== 场景 4：订阅式定时简报卡片（ADR-0095） ====================

/** 格式化东八区简报时间展示（MM-DD HH:mm） */
function formatBriefingTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '待调度';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 构造定时简报交付卡片（含「有帮助 / 噪音 / 暂停订阅」三按钮回调与反馈完成态替换） */
export function buildFeishuBriefingCard(input: {
  subscriptionId: string;
  subscriptionTitle: string;
  scheduleLabel: string;
  copyText: string;
  images: FeishuCardImageItem[];
  citations?: string[];
  conversationId?: string | null;
  publicBaseUrl?: string | null;
  outcome?: 'success' | 'partial';
  feedbackState?: 'helpful' | 'noise' | 'paused' | null;
}): FeishuCardJson {
  const section = buildChatContentSection({
    copyText: input.copyText,
    images: input.images,
  });

  const elements: Array<Record<string, unknown>> = [
    makeGreyNoteElement(`⏰ 定时简报 · ${input.scheduleLabel}`),
    ...section.elements,
  ];

  if (input.citations && input.citations.length > 0) {
    elements.push(makeGreyNoteElement(`引用来源：${input.citations.slice(0, 3).join(' · ')}`));
  }

  if (input.feedbackState === 'helpful') {
    elements.push(makeGreyNoteElement('👍 已记录反馈：有帮助，后续将继续按你的偏好为你精炼。'));
  } else if (input.feedbackState === 'noise') {
    elements.push(
      makeGreyNoteElement('👎 已记录反馈：偏向噪音，可在「我的订阅」或 Web 渠道页调整简报要求。')
    );
  } else if (input.feedbackState === 'paused') {
    elements.push(
      makeGreyNoteElement('⏸️ 已暂停该定时订阅，发送「恢复订阅」或前往 Web「消息渠道」可随时重启。')
    );
  } else {
    elements.push({
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: '8px',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            makeCallbackButton({
              elementId: 'briefing_helpful',
              text: '👍 有帮助',
              type: 'primary',
              value: {
                v: 1,
                kind: 'briefing',
                action: 'helpful',
                subscriptionId: input.subscriptionId,
              },
            }),
          ],
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            makeCallbackButton({
              elementId: 'briefing_noise',
              text: '👎 噪音',
              type: 'default',
              value: {
                v: 1,
                kind: 'briefing',
                action: 'noise',
                subscriptionId: input.subscriptionId,
              },
            }),
          ],
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            makeCallbackButton({
              elementId: 'briefing_pause',
              text: '⏸️ 暂停订阅',
              type: 'danger',
              value: {
                v: 1,
                kind: 'briefing',
                action: 'pause',
                subscriptionId: input.subscriptionId,
              },
            }),
          ],
        },
      ],
    });
    elements.push(
      makeGreyNoteElement('如按钮未响应，可引用本卡回复「有帮助」「噪音」或「暂停订阅」。')
    );
  }

  if (input.conversationId) {
    elements.push(
      makeActionLinkButton(
        '去工作台精修',
        buildCrossEndChatUrl(input.conversationId, input.publicBaseUrl)
      )
    );
  }

  const card = createCard(
    input.outcome === 'partial' ? 'orange' : 'green',
    `📬 定时简报 · ${input.subscriptionTitle}`,
    elements
  );
  return fitCardWithinByteBudget(
    card,
    section.panelMarkdownNode,
    section.fullMarkdown,
    section.charCount
  );
}

/** 构造我的定时订阅列表卡片 */
export function buildFeishuSubscriptionListCard(input: {
  subscriptions: ChannelSubscriptionSummary[];
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const manageUrl = joinPublicUrl('/channels', input.publicBaseUrl);
  if (input.subscriptions.length === 0) {
    return createCard('blue', '⏰ 我的定时简报（暂无）', [
      makeMarkdownElement(
        '当前还没有配置定时简报。\n\n你可以直接在聊天发一句话创建，例如：\n• `每周五 17:00 汇总我本周入库的资料和工作台产出推给我`\n• `每天 09:00 结合知识库追踪竞品动态并给 3 条判断`'
      ),
      makeActionLinkButton('去消息渠道配置', manageUrl),
    ]);
  }

  const lines = input.subscriptions.map((sub, idx) => {
    const statusLabel = sub.status === 'active' ? '运行中' : '已暂停';
    const nextLabel =
      sub.status === 'active' ? ` · 下次 ${formatBriefingTimeLabel(sub.nextRunAt)}` : '';
    const feedbackNote =
      sub.helpfulCount + sub.noiseCount > 0
        ? ` · 👍${sub.helpfulCount}/👎${sub.noiseCount}`
        : '';
    return `${idx + 1}. **${sub.title}**（${sub.scheduleLabel} · ${statusLabel}${nextLabel}${feedbackNote}）`;
  });

  return createCard('blue', `⏰ 我的定时简报（${input.subscriptions.length}/5）`, [
    makeMarkdownElement(lines.join('\n')),
    makeGreyNoteElement(
      '快捷指令：发送「暂停订阅 第1个」「恢复订阅 第1个」「立即执行订阅 第1个」或「删除订阅 第1个」。'
    ),
    makeActionLinkButton('去消息渠道管理', manageUrl),
  ]);
}

/** 构造新订阅创建成功确认卡片 */
export function buildFeishuSubscriptionCreatedCard(input: {
  subscription: ChannelSubscriptionSummary;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const manageUrl = joinPublicUrl('/channels', input.publicBaseUrl);
  return createCard('green', `✅ 已开启定时简报 · ${input.subscription.title}`, [
    makeMarkdownElement(
      `**推送周期**：${input.subscription.scheduleLabel}（东八区）\n` +
        `**下次触达**：${formatBriefingTimeLabel(input.subscription.nextRunAt)}\n` +
        `**任务指令**：${truncateCardSummary(input.subscription.prompt, 120)}`
    ),
    makeGreyNoteElement('发送「我的订阅」可随时查看列表、暂停或立即试跑。'),
    makeActionLinkButton('去消息渠道管理', manageUrl),
  ]);
}

/** 构造连续失败 3 次自动暂停告警橙卡 */
export function buildFeishuSubscriptionAutoPausedCard(input: {
  title: string;
  reason: string;
  publicBaseUrl?: string | null;
}): FeishuCardJson {
  const manageUrl = joinPublicUrl('/channels', input.publicBaseUrl);
  return createCard('orange', `⏸️ 定时简报已自动暂停 · ${input.title}`, [
    makeMarkdownElement(
      `该订阅已连续 **3 次** 执行失败，为避免重复消耗额度或打扰，系统已自动暂停推送。\n\n**最近原因**：${input.reason}\n\n确认问题解决后，可在飞书发送「恢复订阅 ${input.title}」或前往 Web「消息渠道」重新开启。`
    ),
    makeActionLinkButton('前往消息渠道恢复', manageUrl),
  ]);
}
