/**
 * 命理档案类型定义（HistoryType 已纯化为 destiny，仅保留本地 IndexedDB 存储）
 */

export type HistoryType = 'destiny';

export type DestinySubType = 'bazi' | 'ziwei' | 'qimen' | 'astrology' | 'bazi-compatibility';

export interface DestinyHistoryItem {
  id: string;
  type: 'destiny';
  subType: DestinySubType;
  title: string;
  date: string;
  createdAt: string;
  updatedAt: string;
  preview: string;
  model: string;
  formData: Record<string, unknown>;
  reportData: Record<string, unknown> | null;
  profileSummary?: {
    name: string;
    gender: string;
    birthDate: string;
  };
  coreTone: string;
}

export type HistoryItem = DestinyHistoryItem;

export interface HistoryFilter {
  type?: HistoryType | 'all';
  subType?: DestinySubType | 'all';
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface HistoryStats {
  total: number;
  destiny: number;
}
