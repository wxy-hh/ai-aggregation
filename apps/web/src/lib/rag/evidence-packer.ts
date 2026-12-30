/**
 * 完整证据装入与消息级稳定编号登记模块（工单 10 / ADR-0106）
 *
 * 核心契约：
 * 1. 超长片段沿可定位边界（段落 / 行 / 句末 / 空白）拆分，保留原 chunkIndex 并赋予独立 subSegmentIndex 与 subSegmentCount；
 * 2. 预留来源与回答准则预算后再按完整证据块装入，超预算被裁掉的候选绝不分配编号；
 * 3. 同一 (knowledgeBaseId, documentId, documentVersion, chunkIndex, subSegmentIndex) 跨调用复用既有 [^n] 编号并追加 callId；
 *    不同 documentVersion 或不同 subSegmentIndex 绝不复用同一编号；
 * 4. 记忆片段、FAQ 及缺少有效文档标识/正整数版本的条目绝不赋予文档引用编号；
 * 5. 产出的引用字典经 sanitizeCitationAnchor 严格清理，不含任何原文副本字段。
 */

import {
  buildEvidenceCanonicalKey,
  sanitizeCitationAnchor,
  summarizeCitedDocuments,
  type CitationAnchor,
  type CitedDocumentsStats,
  type RetrievedChunk,
} from '@repo/shared';
import { formatCitationAnchorText } from './citation';

/** 拆分后的单个证据块 */
export interface SplitEvidencePart {
  /** 更新正文与锚点后的切片对象 */
  chunk: RetrievedChunk;
  /** 清理后的结构化来源锚点 */
  anchor: CitationAnchor;
  /** 该子段正文 */
  content: string;
}

/** 单次注册装入后的已编号证据条目 */
export interface PackedEvidenceEntry {
  /** 消息级稳定 1-based 引用编号 */
  index: number;
  /** 规范唯一键 */
  canonicalKey: string;
  /** 清理后的最小定位锚点（含 callIds） */
  citationAnchor: CitationAnchor;
  /** 供模型消费的完整证据块正文 */
  content: string;
  /** 是否复用既有编号 */
  reused: boolean;
}

/** 装入与注册入参 */
export interface RegisterAndPackInput {
  /** 候选检索切片 */
  chunks: RetrievedChunk[];
  /** 本次工具调用 ID */
  callId: string;
  /** 当前批次证据区域最大字符预算 */
  maxContextChars: number;
  /** 预留给来源说明、FAQ 头部与回答准则的字符预算 */
  reservedChars?: number;
  /** 单个证据块最大字符数（传入且 >0 时启用超长边界拆分） */
  maxBlockChars?: number;
}

/** 装入与注册返回结果 */
export interface RegisterAndPackResult {
  /** 实际装入模型上下文并分配稳定编号的证据条目 */
  packedEntries: PackedEvidenceEntry[];
  /** 因超出预算而被裁掉、未分配编号的候选块数 */
  droppedCount: number;
  /** 本批实际占用的字符数 */
  usedChars: number;
  /** 预留后可供证据装入的字符预算 */
  availableChars: number;
}

/** 按指定分隔正则切分超长文本，保留边界字符与原文顺序 */
function splitByBoundary(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text]; // qa-mutate-ignore: length === maxLen 时下游正则切分与合并仍返回原单段，语义等价

  // 优先级 1：空行段落边界
  const paragraphs = text.split(/(\n{2,})/);
  if (paragraphs.length > 1) {
    return mergeUnits(paragraphs, maxLen);
  }

  // 优先级 2：单换行边界
  const lines = text.split(/(\n)/);
  if (lines.length > 1) {
    return mergeUnits(lines, maxLen);
  }

  // 优先级 3：句末标点边界
  const sentences = text.split(/(?<=[。！？；;.!?])/);
  if (sentences.length > 1) {
    return mergeUnits(sentences, maxLen);
  }

  // 优先级 4：空白边界
  const words = text.split(/(\s+)/);
  if (words.length > 1) {
    return mergeUnits(words, maxLen);
  }

  // 兜底：按固定长度硬切
  const hardParts: string[] = [];
  for (let offset = 0; offset < text.length; offset += maxLen) { // qa-mutate-ignore: < 改 <= 最多追加空切片，外部由 filter(Boolean) 过滤语义等价
    hardParts.push(text.slice(offset, offset + maxLen));
  }
  return hardParts;
}

/** 贪婪合并切分单元，遇到单个仍超长的单元时递归降级切分 */
function mergeUnits(units: string[], maxLen: number): string[] {
  const result: string[] = [];
  let current = '';

  for (const unit of units) {
    if (!unit) continue;
    if (unit.length > maxLen) { // qa-mutate-ignore: unit.length === maxLen 时递归 splitByBoundary 直接在 length <= maxLen 返回原段，语义等价
      if (current) {
        result.push(current);
        current = '';
      }
      result.push(...splitByBoundary(unit, maxLen));
      continue;
    }
    if (current.length + unit.length <= maxLen) {
      current += unit;
    } else {
      if (current) {
        result.push(current);
      }
      current = unit;
    }
  }

  if (current) {
    result.push(current);
  }
  return result;
}

/**
 * 拆分超长证据切片：沿段落/行/句末边界拆分，保留 chunkIndex 并赋予独立 subSegmentIndex 与 subSegmentCount
 */
export function splitOversizedEvidenceChunk(
  chunk: RetrievedChunk,
  maxBlockChars: number
): SplitEvidencePart[] {
  const rawContent = chunk.content ?? ''; // qa-mutate-ignore: 字符串或 null/undefined，'' ?? '' 与 '' || '' 语义等价
  if (!Number.isFinite(maxBlockChars) || maxBlockChars <= 0 || rawContent.length <= maxBlockChars) {
    return [
      {
        chunk,
        anchor: chunk.citationAnchor,
        content: rawContent,
      },
    ];
  }

  const segments = splitByBoundary(rawContent, maxBlockChars).map((seg) => seg.trim()).filter(Boolean);
  if (segments.length <= 1) {
    return [
      {
        chunk,
        anchor: chunk.citationAnchor,
        content: rawContent,
      },
    ];
  }

  const count = segments.length;
  return segments.map((segmentContent, subIdx) => {
    const subAnchor: CitationAnchor = {
      ...chunk.citationAnchor,
      chunkIndex: chunk.citationAnchor.chunkIndex,
      subSegmentIndex: subIdx,
      subSegmentCount: count,
    };
    return {
      chunk: {
        ...chunk,
        content: segmentContent,
        citationAnchor: subAnchor,
      },
      anchor: subAnchor,
      content: segmentContent,
    };
  });
}

/** 判断候选切片是否为合法可引用的知识库文档证据（排除 FAQ、记忆与无效占位） */
function isValidDocumentChunk(chunk: RetrievedChunk): boolean {
  const maybeTyped = chunk as RetrievedChunk & { sourceType?: string };
  if (maybeTyped.sourceType === 'faq' || maybeTyped.sourceType === 'memory') {
    return false;
  }
  const anchor = chunk.citationAnchor;
  if (!anchor || typeof anchor !== 'object') return false;
  if (anchor.locatorStatus === 'unverifiable') return false;
  if (!anchor.documentId || !anchor.documentId.trim()) return false;
  if (
    typeof anchor.documentVersion !== 'number' ||
    !Number.isInteger(anchor.documentVersion) ||
    anchor.documentVersion <= 0
  ) {
    return false;
  }
  return true;
}

/** 计算单个完整证据块装入模型上下文的大致字符占用 */
function estimateBlockChars(anchor: CitationAnchor, content: string): number {
  const header = `[^1] 来源：${formatCitationAnchorText(anchor)}\n`;
  return header.length + content.trim().length;
}

/**
 * 消息级稳定证据编号登记表
 * 单次 Agent 运行或单条消息内共享同一个实例，确保模型、流事件与前端角标同源。
 */
export class MessageEvidenceRegistry {
  private nextIndex = 1;
  private readonly keyToIndex = new Map<string, number>();
  private readonly entries = new Map<
    number,
    {
      canonicalKey: string;
      anchor: CitationAnchor;
      content: string;
      callIds: string[];
    }
  >();

  /** 已分配的唯一有效文档证据数量 */
  get size(): number {
    return this.entries.size;
  }

  /**
   * 预留预算后按完整证据块装入候选，分配或复用稳定 [^n] 编号。
   * 超出预算被裁掉的候选绝不会写入登记表或分配编号。
   */
  registerAndPack(input: RegisterAndPackInput): RegisterAndPackResult {
    const reserved = Math.max(0, input.reservedChars ?? 0);
    const availableChars = Math.max(0, input.maxContextChars - reserved);
    const normalizedCallId = input.callId.trim();

    const expandedParts: SplitEvidencePart[] = [];
    for (const chunk of input.chunks) {
      if (!isValidDocumentChunk(chunk)) {
        continue;
      }
      if (input.maxBlockChars && input.maxBlockChars > 0) {
        expandedParts.push(...splitOversizedEvidenceChunk(chunk, input.maxBlockChars));
      } else {
        expandedParts.push({
          chunk,
          anchor: chunk.citationAnchor,
          content: chunk.content ?? '',
        });
      }
    }

    const packedEntries: PackedEvidenceEntry[] = [];
    let usedChars = 0;
    let droppedCount = 0;

    for (const part of expandedParts) {
      const content = part.content.trim();
      if (!content) continue;
      const blockChars = estimateBlockChars(part.anchor, content);
      if (usedChars + blockChars > availableChars) {
        droppedCount += 1;
        continue;
      }

      const canonicalKey = buildEvidenceCanonicalKey(part.anchor);
      const existingIndex = this.keyToIndex.get(canonicalKey);

      if (existingIndex !== undefined) {
        const existing = this.entries.get(existingIndex)!;
        if (normalizedCallId && !existing.callIds.includes(normalizedCallId)) {
          existing.callIds.push(normalizedCallId);
          existing.anchor = sanitizeCitationAnchor({
            ...existing.anchor,
            callIds: existing.callIds,
          });
        }
        usedChars += blockChars;
        packedEntries.push({
          index: existingIndex,
          canonicalKey,
          citationAnchor: existing.anchor,
          content: existing.content,
          reused: true,
        });
        continue;
      }

      const index = this.nextIndex++;
      const callIds = normalizedCallId ? [normalizedCallId] : [];
      const sanitizedAnchor = sanitizeCitationAnchor({
        ...part.anchor,
        ...(callIds.length > 0 ? { callIds } : {}),
      });

      this.keyToIndex.set(canonicalKey, index);
      this.entries.set(index, {
        canonicalKey,
        anchor: sanitizedAnchor,
        content,
        callIds,
      });

      usedChars += blockChars;
      packedEntries.push({
        index,
        canonicalKey,
        citationAnchor: sanitizedAnchor,
        content,
        reused: false,
      });
    }

    return {
      packedEntries,
      droppedCount,
      usedChars,
      availableChars,
    };
  }

  /** 返回所有已分配编号的清理后引用字典（不含任何原文副本字段） */
  getCitations(): Record<number, CitationAnchor> {
    const result: Record<number, CitationAnchor> = {};
    for (const [index, entry] of this.entries.entries()) {
      result[index] = sanitizeCitationAnchor({
        ...entry.anchor,
        ...(entry.callIds.length > 0 ? { callIds: [...entry.callIds] } : {}),
      });
    }
    return result;
  }

  /** 返回所有已分配编号到清理后锚点的 Map 视图 */
  getAnchorMap(): Map<number, CitationAnchor> {
    const map = new Map<number, CitationAnchor>();
    for (const [index, entry] of this.entries.entries()) {
      map.set(
        index,
        sanitizeCitationAnchor({
          ...entry.anchor,
          ...(entry.callIds.length > 0 ? { callIds: [...entry.callIds] } : {}),
        })
      );
    }
    return map;
  }

  /** 返回可供提示词模板消费的完整条目数组 */
  getEntries(): Array<{ index: number; citationAnchor: CitationAnchor; content: string }> {
    return Array.from(this.entries.entries()).map(([index, entry]) => ({
      index,
      citationAnchor: sanitizeCitationAnchor({
        ...entry.anchor,
        ...(entry.callIds.length > 0 ? { callIds: [...entry.callIds] } : {}),
      }),
      content: entry.content,
    }));
  }

  /** 统计去重后的实际引用文档篇数与版本清单 */
  getCitedDocuments(text?: string): CitedDocumentsStats {
    return summarizeCitedDocuments(this.getCitations(), text);
  }
}
