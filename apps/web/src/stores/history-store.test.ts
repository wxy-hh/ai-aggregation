/**
 * history-store.test.ts —— 统一历史 store 的身份兜底
 *
 * 锁定的外部行为（首页两个 key 警告的根因修复）：
 * - 写入不含 id / 时间戳的记录（视频链路就是这样产出的）时，store 补齐 id 与 createdAt/updatedAt，
 *   避免列表按 id 去重互相覆盖、渲染缺 key；
 * - 已有 id 的记录原样入库，不做无谓改写。
 */

import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useHistoryStore } from './history-store';
import type { HistoryItem } from '@/types/history';

function baseItem(overrides: Partial<HistoryItem> = {}) {
  return {
    type: 'video',
    title: '齐天大圣脚踩七彩祥云大闹天空',
    preview: '齐天大圣脚踩七彩祥云大闹天空',
    date: '刚刚',
    model: 'cogvideox',
    videoUrl: 'https://example.com/v.mp4',
    prompt: '齐天大圣脚踩七彩祥云大闹天空',
    ...overrides,
  } as unknown as HistoryItem;
}

describe('useHistoryStore.addItem（身份兜底）', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [], isInitialized: true });
  });

  it('无 id / 无时间戳的记录：补 id 与 createdAt、updatedAt 后入库', () => {
    useHistoryStore.getState().addItem(baseItem());

    const [stored] = useHistoryStore.getState().items;
    expect(typeof stored.id).toBe('string');
    expect(stored.id.length).toBeGreaterThan(0);
    expect(stored.createdAt).toBeTruthy();
    expect(stored.updatedAt).toBeTruthy();
  });

  it('两条无 id 的记录各自独立：不会按 id 互相覆盖', () => {
    useHistoryStore.getState().addItem(baseItem({ title: '第一条' }));
    useHistoryStore.getState().addItem(baseItem({ title: '第二条' }));

    const items = useHistoryStore.getState().items;
    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
  });

  it('已有 id 的记录：id 与时间戳保持原样（同 id 覆盖更新）', () => {
    useHistoryStore.getState().addItem(baseItem({ id: 'video-1', createdAt: '2026-01-01T00:00:00.000Z' }));
    useHistoryStore.getState().addItem(baseItem({ id: 'video-1', title: '改过标题' }));

    const items = useHistoryStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('video-1');
    expect(items[0].title).toBe('改过标题');
    expect(items[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('useHistoryStore 纯本地命理档案（US-5）', () => {
  it('fetchHistory 不发起任何 /api/history 网络请求', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await useHistoryStore.getState().fetchHistory();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('混入的非命理本地历史项不会出现在命理档案过滤结果与统计中', () => {
    useHistoryStore.setState({
      items: [
        { id: 'd1', type: 'destiny', subType: 'bazi', title: '张三的八字命理报告', preview: '日主甲木', date: '今天', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', model: 'doubao', formData: {}, reportData: null, coreTone: '甲木' },
        { id: 'c1', type: 'chat', title: '旧对话记录', date: '昨天', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ] as unknown as HistoryItem[],
      filter: { type: 'all' },
    });
    const filtered = useHistoryStore.getState().getFilteredItems();
    expect(filtered.map((i) => i.id)).toEqual(['d1']);
  });

  it('fetchHistory 清空 loading/error 并标记 isInitialized 为 true', async () => {
    useHistoryStore.setState({ isLoading: true, error: '旧错误', isInitialized: false });
    await useHistoryStore.getState().fetchHistory();
    const st = useHistoryStore.getState();
    expect(st.isLoading).toBe(false);
    expect(st.error).toBeNull();
    expect(st.isInitialized).toBe(true);
  });

  it('filter.subType 过滤只返回对应术数档案，subType=all 时不按子类排除', () => {
    useHistoryStore.setState({
      items: [
        { id: 'b1', type: 'destiny', subType: 'bazi', title: '八字A', preview: '', date: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', model: 'm', formData: {}, reportData: null, coreTone: '' },
        { id: 'q1', type: 'destiny', subType: 'qimen', title: '奇门B', preview: '', date: '', createdAt: '2026-01-02', updatedAt: '2026-01-02', model: 'm', formData: {}, reportData: null, coreTone: '' },
      ],
      filter: { type: 'all', subType: 'qimen' },
    });
    expect(useHistoryStore.getState().getFilteredItems().map((i) => i.id)).toEqual(['q1']);
    useHistoryStore.getState().setFilter({ subType: 'all' });
    expect(useHistoryStore.getState().getFilteredItems().map((i) => i.id)).toEqual(['q1', 'b1']);
  });
});

