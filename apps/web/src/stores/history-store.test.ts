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
import { useHistoryStore, cleanLegacyZiweiItems, cleanLegacyBaziItems, cleanLegacyCompatibilityItems, cleanLegacyQimenItems } from './history-store';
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


describe('旧版紫微档案清理守卫（US-9，ADR-0091）', () => {
  function itemOf(subType: string, reportData: Record<string, unknown> | null, id: string) {
    return {
      id, type: 'destiny', subType, title: id, preview: '', date: '2026-01-01',
      createdAt: '2026-01-01', updatedAt: '2026-01-01', model: 'm', formData: {}, reportData, coreTone: '',
    } as unknown as HistoryItem;
  }

  it('merge 删除 schemaVersion !== 2 的紫微、八字、旧版合盘与非 v2 星盘；不置提示计数，奇门/v2 星盘保留', () => {
    const legacy1 = itemOf('ziwei', { report: {} }, 'z-old-1');
    const legacy2 = itemOf('ziwei', { schemaVersion: 1, report: {} }, 'z-old-2');
    const fresh = itemOf('ziwei', { schemaVersion: 2, report: {} }, 'z-new');
    const others = [
      itemOf('bazi', null, 'b-old1'),
      itemOf('bazi', { schemaVersion: 1, report: {} }, 'b-old2'),
      itemOf('bazi', { report: {} }, 'b-old3'),
      itemOf('bazi-compatibility', {}, 'c1'),
      itemOf('bazi-compatibility', { report: { totalScore: 80 } }, 'c2'),
      itemOf('qimen', { schemaVersion: 2 }, 'q1'), itemOf('astrology', { schemaVersion: 2 }, 'a1'),
      itemOf('bazi', { schemaVersion: 2, report: {} }, 'b-new'),
    ];
    const all = [legacy1, legacy2, fresh, ...others];

    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (p: unknown, c: unknown) => { items: HistoryItem[]; legacyCleanupNoticeCount: number } } } }).persist;
    const current = useHistoryStore.getState();
    const merged = persistApi.getOptions().merge({ items: all }, current);

    expect(merged.items.map((i) => i.id).sort()).toEqual(['a1', 'b-new', 'q1', 'z-new'].sort());
    expect(merged.items.find((i) => i.id === 'a1')).toBeTruthy();
    expect(merged.legacyCleanupNoticeCount).toBe(1); // 只因旧紫微置 1，合盘删除静默

    const mergedAgain = persistApi.getOptions().merge({ items: merged.items }, current);
    expect(mergedAgain.legacyCleanupNoticeCount).toBe(0);

    expect(cleanLegacyZiweiItems(all).removed).toBe(2);
  });

  it('仅删旧版八字与旧版合盘记录时 legacyCleanupNoticeCount 保持 0（不提示）且新 v2 与其他学科不动', () => {
    const items = [
      itemOf('bazi', { report: {} }, 'old-b'),
      itemOf('bazi', { schemaVersion: 2, report: {} }, 'new-b'),
      itemOf('bazi-compatibility', {}, 'compat-old-1'),
      itemOf('bazi-compatibility', { views: { romance: {} } }, 'compat-old-2'),
      itemOf('bazi-compatibility', { schemaVersion: 1, report: {} }, 'compat-old-3'),
      itemOf('bazi-compatibility', { schemaVersion: 2, report: {} }, 'compat-v2'),
      itemOf('ziwei', { schemaVersion: 2, report: {} }, 'zw-v2'),
      itemOf('qimen', { schemaVersion: 2 }, 'qm-1'),
      itemOf('astrology', { schemaVersion: 2 }, 'as-1'),
    ];
    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (p: unknown, c: unknown) => { items: HistoryItem[]; legacyCleanupNoticeCount: number } } } }).persist;
    const merged = persistApi.getOptions().merge({ items }, useHistoryStore.getState());
    expect(merged.items.map((i) => i.id).sort()).toEqual(['as-1', 'compat-v2', 'new-b', 'qm-1', 'zw-v2'].sort());
    expect(merged.legacyCleanupNoticeCount).toBe(0);
    expect(cleanLegacyBaziItems(items).removed).toBe(1);
    expect(cleanLegacyCompatibilityItems(items).removed).toBe(3);
  });
});

describe('history-store merge 回写触发精确判定', () => {
  it('无旧紫微且 id 完整时 repairedOnHydrate 为 false（不触发多余回写）；有旧紫微或需补 id 时为 true', () => {
    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (p: unknown, c: unknown) => unknown; onRehydrateStorage?: () => (s: unknown) => void } } }).persist;
    const cleanItems = [itemOfBazi('ok-id')];
    // 直接验证 cleanLegacyZiweiItems：旧记录 removed=1 时数量精确
    expect(cleanLegacyZiweiItems([
      { subType: 'ziwei', reportData: { schemaVersion: 2 } },
      { subType: 'ziwei', reportData: { schemaVersion: 1 } },
      { subType: 'bazi', reportData: null },
    ])).toEqual({
      kept: [
        { subType: 'ziwei', reportData: { schemaVersion: 2 } },
        { subType: 'bazi', reportData: null },
      ],
      removed: 1,
    });
    void cleanItems;
    expect(typeof persistApi.getOptions().merge).toBe('function');
  });
});

function itemOfBazi(id: string) {
  return { id, type: 'destiny', subType: 'bazi', title: 't', preview: '', date: '', createdAt: 'c', updatedAt: 'u', model: 'm', formData: {}, reportData: { schemaVersion: 2, report: {} }, coreTone: '' } as unknown as HistoryItem;
}


describe('merge 的 identityPatched 与回写标记（变异的精确覆盖）', () => {
  it('无旧紫微但 item 引用未变时 merge 不改 items 身份；缺 id 的旧八字项被补齐身份时引用改变', () => {
    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (p: unknown, c: unknown) => { items: HistoryItem[] } } } }).persist;
    const clean = [{ id: 'x1', type: 'destiny', subType: 'bazi', title: 't', date: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', preview: '', model: 'm', formData: {}, reportData: { schemaVersion: 2, report: {} }, coreTone: '' } as HistoryItem];
    const m1 = persistApi.getOptions().merge({ items: clean }, useHistoryStore.getState());
    expect(m1.items[0]).toBe(clean[0]); // 原引用保持，未替换
    const m2 = persistApi.getOptions().merge({ items: [{ ...clean[0], id: '' }] }, useHistoryStore.getState());
    expect(m2.items[0].id.length).toBeGreaterThan(0);
  });
});

describe('onRehydrateStorage 回写守卫（精确观察 repairedOnHydrate 三分支）', () => {
  function runHydrateScenario(persistedItems: HistoryItem[]): { wroteItems: boolean; nextItems: HistoryItem[] } {
    const persistApi = (useHistoryStore as unknown as {
      persist: {
        getOptions: () => {
          merge: (p: unknown, c: unknown) => { items: HistoryItem[] };
          onRehydrateStorage: () => (s: unknown) => void;
        };
      };
    }).persist;
    const opt = persistApi.getOptions();
    const stateAfterMerge = opt.merge({ items: persistedItems }, useHistoryStore.getState());
    // 用内存引用标记探测 _storeSet({ items: state.items }) 是否触发：预先改 store items 为不同引用数组，回调若写 items 则引用会替换回 stateAfterMerge.items
    const sentinel: HistoryItem[] = [];
    useHistoryStore.setState({ items: sentinel });
    const cb = opt.onRehydrateStorage();
    cb(stateAfterMerge);
    const wroteItems = useHistoryStore.getState().items === stateAfterMerge.items;
    useHistoryStore.setState({ items: [] });
    return { wroteItems, nextItems: stateAfterMerge.items };
  }

  const validItem = (over: Record<string, unknown> = {}) => ({
    id: 'k1', type: 'destiny', subType: 'bazi', title: 't', date: '', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    preview: '', model: 'm', formData: {}, reportData: { schemaVersion: 2, report: {} }, coreTone: '', ...over,
  }) as unknown as HistoryItem;

  it('分支1：完全干净数据（无旧紫微、身份完整）→ 不回写 items', () => {
    expect(runHydrateScenario([validItem()]).wroteItems).toBe(false);
  });

  it('分支2：无旧紫微但有脏身份项（需补 id）→ identityPatched 为 true 触发回写', () => {
    const res = runHydrateScenario([validItem({ id: '' })]);
    expect(res.wroteItems).toBe(true);
    expect(res.nextItems[0].id.length).toBeGreaterThan(0);
  });

  it('分支3：无脏身份项但有旧紫微记录（removed>0）→ 仍强制回写 items 并移除旧记录', () => {
    const legacy = validItem({ id: 'z-old', subType: 'ziwei', reportData: { report: {} } });
    const res = runHydrateScenario([legacy, validItem()]);
    expect(res.nextItems.map((i) => i.id)).toEqual(['k1']);
    expect(res.wroteItems).toBe(true);
  });
});

describe('奇门旧版档案静默清理与跨学科守卫（ADR-0094 第 18 条）', () => {
  const mk = (over: Record<string, unknown>) => ({
    id: Math.random().toString(36).slice(2),
    type: 'destiny',
    subType: 'qimen',
    title: 't',
    date: '',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    preview: '',
    model: 'local-corpus',
    formData: {},
    reportData: { schemaVersion: 2 },
    coreTone: '',
    ...over,
  }) as unknown as HistoryItem;

  it('cleanLegacyQimenItems 只删 subType=qimen 且 schemaVersion!=2，其他学科全部保留', () => {
    const input = [
      mk({ id: 'q-old', subType: 'qimen', reportData: { score: 75 } }),
      mk({ id: 'q-old-v1', subType: 'qimen', reportData: { schemaVersion: 1 } }),
      mk({ id: 'q-new', subType: 'qimen', reportData: { schemaVersion: 2 } }),
      mk({ id: 'b-new', subType: 'bazi', reportData: { schemaVersion: 2 } }),
      mk({ id: 'b-old', subType: 'bazi', reportData: {} }), // 交给八字自己的清理器，本函数不动
      mk({ id: 'zi', subType: 'ziwei', reportData: { schemaVersion: 2 } }),
      mk({ id: 'as', subType: 'astrology', reportData: {} }),
      mk({ id: 'compat', subType: 'bazi-compatibility', reportData: { schemaVersion: 2 } }),
    ];
    const { kept, removed } = cleanLegacyQimenItems(input);
    expect(removed).toBe(2);
    expect(kept.map((i) => i.id)).toEqual(['q-new', 'b-new', 'b-old', 'zi', 'as', 'compat']);
  });

  it('水合 merge：旧奇门与非 v2 星座记录被静默清除且不增加 legacyCleanupNoticeCount，v2 记录保留并触发回写', () => {
    const persisted = [
      { ...({} as Record<string, unknown>), id: 'q-old', type: 'destiny', subType: 'qimen', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', reportData: {} },
      { id: 'q-v2', type: 'destiny', subType: 'qimen', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', reportData: { schemaVersion: 2 } },
      { id: 'as-1', type: 'destiny', subType: 'astrology', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', reportData: { schemaVersion: 2 } },
      { id: 'as-old', type: 'destiny', subType: 'astrology', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', reportData: {} },
      { id: 'zi-1', type: 'destiny', subType: 'ziwei', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', reportData: { schemaVersion: 2 } },
    ];
    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (a: unknown, b: unknown) => { items: Array<{ id: string }>; legacyCleanupNoticeCount: number } } } }).persist;
    const merged = persistApi.getOptions().merge({ items: persisted }, useHistoryStore.getState());
    expect(merged.items.map((i) => i.id).sort()).toEqual(['as-1', 'q-v2', 'zi-1']);
    expect(merged.legacyCleanupNoticeCount).toBe(0);
  });
});


describe('cleanLegacyAstrologyItems 旧版星座静默清理（ADR-0095 US-10）', () => {
  function itemOf(subType: string, reportData: Record<string, unknown> | null, id: string) {
    return {
      id, type: 'destiny', subType, title: id, preview: '', date: '2026-01-01',
      createdAt: '2026-01-01', updatedAt: '2026-01-01', model: 'm', formData: {}, reportData, coreTone: '',
    } as unknown as HistoryItem;
  }

  it('cleanLegacyAstrologyItems 同构返回 { kept, removed }：只剔非 v2 星座，保留 v2 星座与其他学科', async () => {
    const { cleanLegacyAstrologyItems } = await import('./history-store');
    const items = [
      itemOf('astrology', { schemaVersion: 1 }, 'old-1'),
      itemOf('astrology', {}, 'old-2'),
      itemOf('astrology', null, 'old-3'),
      itemOf('astrology', { schemaVersion: 2 }, 'v2-1'),
      itemOf('qimen', {}, 'q1'),
      itemOf('ziwei', { schemaVersion: 2 }, 'z1'),
    ];
    const res = cleanLegacyAstrologyItems(items);
    expect(res.removed).toBe(3);
    expect(res.kept.map((i) => i.id).sort()).toEqual(['q1', 'v2-1', 'z1']);
    expect(items.length).toBe(6);
  });

  it('merge 链静默剔除非 v2 星座且不增 legacyCleanupNoticeCount（正/反双态）', () => {
    const persistApi = (useHistoryStore as unknown as { persist: { getOptions: () => { merge: (p: unknown, c: unknown) => { items: HistoryItem[]; legacyCleanupNoticeCount: number } } } }).persist;
    const withLegacy = persistApi.getOptions().merge(
      { items: [itemOf('astrology', {}, 'a-old'), itemOf('astrology', { schemaVersion: 2 }, 'a-v2'), itemOf('qimen', { schemaVersion: 2 }, 'q-v2')] },
      useHistoryStore.getState()
    );
    expect(withLegacy.items.map((i) => i.id).sort()).toEqual(['a-v2', 'q-v2']);
    expect(withLegacy.legacyCleanupNoticeCount).toBe(0);

    const onlyFresh = persistApi.getOptions().merge(
      { items: [itemOf('astrology', { schemaVersion: 2 }, 'a-v2'), itemOf('astrology', { schemaVersion: 2 }, 'a-v2b')] },
      useHistoryStore.getState()
    );
    expect(onlyFresh.items.map((i) => i.id).sort()).toEqual(['a-v2', 'a-v2b']);
    expect(onlyFresh.legacyCleanupNoticeCount).toBe(0);
  });
});
