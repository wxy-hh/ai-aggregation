/**
 * astrology-entry-home.test.tsx —— 星座寰宇入口首页最近记录卡与计算说明弹层测试（ADR-0095）
 */

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryItem } from '@/types/history';
import { useHistoryStore } from '@/stores/history-store';
import { AstrologyEntryHome } from './astrology-entry-home';

vi.mock('@/lib/astrology/history', () => ({
  restoreAstrologyFromHistory: vi.fn(() => true),
}));

function makeItem(id: string, type: string, subType: string | undefined, reportData: unknown, title: string): HistoryItem {
  return {
    id,
    type,
    subType,
    title,
    preview: title,
    date: '2026-09-01',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    model: 'local',
    formData: {},
    reportData,
    coreTone: '',
  } as unknown as HistoryItem;
}

describe('AstrologyEntryHome 最近记录卡与计算说明', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [] });
  });

  it('只展示 type=destiny 且 subType=astrology 且 reportData.schemaVersion=2 的最新一条记录', () => {
    const items = [
      makeItem('bad-subtype', 'destiny', 'bazi', { schemaVersion: 2 }, '八字星盘同名干扰卡'),
      makeItem('bad-type', 'chat', 'astrology', { schemaVersion: 2 }, '旧对话伪装星座卡'),
      makeItem('null-data', 'destiny', 'astrology', null, '空数据星座卡'),
      makeItem('v1-data', 'destiny', 'astrology', { schemaVersion: 1 }, '旧版星盘卡'),
      makeItem('no-schema', 'destiny', 'astrology', {}, '缺版本号星盘卡'),
      makeItem('good-latest', 'destiny', 'astrology', { schemaVersion: 2 }, '有效新版星盘记录'),
      makeItem('good-older', 'destiny', 'astrology', { schemaVersion: 2 }, '更早的新版星盘记录'),
    ];
    useHistoryStore.setState({ items });
    render(<AstrologyEntryHome onStart={vi.fn()} />);

    expect(screen.getByText('有效新版星盘记录')).toBeInTheDocument();
    expect(screen.queryByText('更早的新版星盘记录')).toBeNull();
    expect(screen.queryByText('八字星盘同名干扰卡')).toBeNull();
    expect(screen.queryByText('旧对话伪装星座卡')).toBeNull();
    expect(screen.queryByText('旧版星盘卡')).toBeNull();
    expect(screen.getByRole('button', { name: '继续查看' })).toBeInTheDocument();
  });

  it('没有合格 v2 星座记录（仅有非 destiny 或仅 bazi-subType）时不渲染最近记录卡', () => {
    useHistoryStore.setState({
      items: [
        makeItem('chat-astro', 'chat', 'astrology', { schemaVersion: 2 }, '非 destiny 的 astrology 项'),
        makeItem('destiny-bazi', 'destiny', 'bazi', { schemaVersion: 2 }, '非 astrology 的 destiny 项'),
      ],
    });
    render(<AstrologyEntryHome onStart={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '继续查看' })).toBeNull();
    expect(screen.queryByText('非 destiny 的 astrology 项')).toBeNull();
    expect(screen.queryByText('非 astrology 的 destiny 项')).toBeNull();
  });

  it('点击「了解计算方式」打开弹层，打开前不展示弹层正文', () => {
    useHistoryStore.setState({ items: [] });
    render(<AstrologyEntryHome onStart={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '了解计算方式' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
