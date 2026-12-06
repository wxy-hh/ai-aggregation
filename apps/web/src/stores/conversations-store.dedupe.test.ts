import { beforeEach, describe, expect, it } from 'vitest';
import {
  dedupeConversations,
  useConversationsStore,
  type Conversation,
} from './conversations-store';

const makeConv = (overrides: Partial<Conversation> & { id: string }): Conversation => ({
  title: '测试会话',
  messages: [],
  provider: 'xunfei',
  model: 'lite',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  mode: 'single',
  ...overrides,
});

describe('conversations-store 去重与水合自愈', () => {
  beforeEach(() => {
    localStorage.clear();
    useConversationsStore.setState({
      conversations: [],
      currentConversationId: null,
      mode: 'single',
      lastActiveSingleId: null,
      lastActiveCompareId: null,
      isLoaded: false,
    });
  });

  it('dedupeConversations 按 id 去重并保留 updatedAt 较新的记录', () => {
    const older = makeConv({
      id: 'conv-tc05',
      title: '旧版本',
      updatedAt: 1000,
    });
    const other = makeConv({
      id: 'conv-other',
      title: '其他会话',
      updatedAt: 1500,
    });
    const newer = makeConv({
      id: 'conv-tc05',
      title: '新版本',
      updatedAt: 2000,
    });

    const result = dedupeConversations([older, other, newer]);
    expect(result.map((c) => c.id)).toEqual(['conv-tc05', 'conv-other']);
    expect(result[0].title).toBe('新版本');
  });

  it('getGroupedConversations 在状态存在重复 id 时只返回唯一项', () => {
    const now = Date.now();
    useConversationsStore.setState({
      conversations: [
        makeConv({ id: 'conv-tc05', title: '重复 1', updatedAt: now }),
        makeConv({ id: 'conv-tc05', title: '重复 2', updatedAt: now + 10 }),
      ],
    });

    const groups = useConversationsStore.getState().getGroupedConversations();
    const ids = groups.flatMap((g) => g.items.map((item) => item.id));
    expect(ids).toEqual(['conv-tc05']);
    expect(groups[0].items[0].title).toBe('重复 2');
  });

  it('水合时自动清理 localStorage 中的重复会话 id 并写回干净数据', async () => {
    const now = Date.now();
    localStorage.setItem(
      'ai-chat-conversations',
      JSON.stringify({
        state: {
          conversations: [
            makeConv({ id: 'conv-tc05', title: '旧记录', updatedAt: now - 1000 }),
            makeConv({ id: 'conv-tc05', title: '新记录', updatedAt: now }),
          ],
          mode: 'single',
          currentConversationId: 'conv-tc05',
          lastActiveSingleId: 'conv-tc05',
          lastActiveCompareId: null,
        },
        version: 0,
      })
    );

    await useConversationsStore.persist.rehydrate();

    const state = useConversationsStore.getState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0].id).toBe('conv-tc05');
    expect(state.conversations[0].title).toBe('新记录');

    const persisted = JSON.parse(localStorage.getItem('ai-chat-conversations') || '{}');
    expect(persisted.state.conversations).toHaveLength(1);
  });
});
