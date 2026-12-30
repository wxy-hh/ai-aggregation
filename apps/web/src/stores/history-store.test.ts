/**
 * history-store.test.ts —— 统一历史 store 的身份兜底
 *
 * 锁定的外部行为（首页两个 key 警告的根因修复）：
 * - 写入不含 id / 时间戳的记录（视频链路就是这样产出的）时，store 补齐 id 与 createdAt/updatedAt，
 *   避免列表按 id 去重互相覆盖、渲染缺 key；
 * - 已有 id 的记录原样入库，不做无谓改写。
 */

import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it } from 'vitest';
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

  it('不支持的历史类型（如已下线的 destiny）：写入时直接忽略，不进入 items', () => {
    useHistoryStore.getState().addItem(
      baseItem({ id: 'destiny-legacy-1', type: 'destiny' } as unknown as Partial<HistoryItem>)
    );

    expect(useHistoryStore.getState().items).toEqual([]);
  });
});

describe('useHistoryStore 持久化水合清洗', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [], isInitialized: true });
  });

  it('merge 剔除遗留 destiny 与 null 脏数据，并补齐合法条目的身份字段', () => {
    const merge = useHistoryStore.persist.getOptions().merge;
    expect(merge).toBeTypeOf('function');

    const legacyDestiny = {
      id: 'destiny-1',
      type: 'destiny',
      title: '遗留命理记录',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const validMissingId = baseItem({ title: '合法视频记录' });
    const currentState = useHistoryStore.getState();

    const merged = merge!(
      { items: [legacyDestiny, null, validMissingId] } as unknown,
      currentState
    );

    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].type).toBe('video');
    expect(merged.items[0].title).toBe('合法视频记录');
    expect(merged.items[0].id).toBeTruthy();
    expect(merged.items[0].createdAt).toBeTruthy();
    expect(merged.items[0].updatedAt).toBeTruthy();
  });
});
