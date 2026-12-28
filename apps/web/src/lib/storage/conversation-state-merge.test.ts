import { describe, it, expect } from 'vitest';
import {
  mergeConversationPayload,
  pickNewerConversation,
  TOMBSTONE_TTL_MS,
  type ConversationPersistPayload,
  type Tombstone,
} from './conversation-state-merge';

/** 测试用最小会话结构：保留 merge 需要的字段，另带一个业务字段验证透传 */
interface TestConversation {
  id: string;
  title: string;
  updatedAt: number;
  messages: Array<{ role: string; content: string }>;
  mode?: 'single' | 'compare';
}

function conv(
  id: string,
  updatedAt: number,
  patch: Partial<TestConversation> = {}
): TestConversation {
  return {
    id,
    title: patch.title ?? id,
    updatedAt,
    messages: patch.messages ?? [{ role: 'user', content: `${id}-内容` }],
    mode: patch.mode,
  };
}

function payload(
  conversations: TestConversation[],
  state: Partial<NonNullable<ConversationPersistPayload<TestConversation>['state']>> = {}
): ConversationPersistPayload<TestConversation> {
  return {
    state: { conversations, ...state },
    version: 0,
  };
}

function idsOf(result: ConversationPersistPayload<TestConversation>): string[] {
  return (result.state?.conversations ?? []).map((c) => c.id);
}

const NOW = 1_700_000_000_000;

describe('mergeConversationPayload 写入前合并', () => {
  it('会话库为空时接收本页全部会话', () => {
    const result = mergeConversationPayload({
      stored: null,
      incoming: payload([conv('a', 1), conv('b', 2)]),
      tombstones: [],
      lastWrittenIds: new Set(),
      now: NOW,
    });

    expect(idsOf(result.payload)).toEqual(['a', 'b']);
    expect(result.changed).toBe(true);
    expect(result.deletedIds).toEqual([]);
  });

  it('另一标签页新增、本页未见过时不被误判为删除（并集）', () => {
    // 本页上次写入只见过 a；另一标签页新增了 b；本页这次仍只带 a
    const result = mergeConversationPayload({
      stored: payload([conv('a', 1), conv('b', 2)]),
      incoming: payload([conv('a', 1)]),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    expect(idsOf(result.payload).sort()).toEqual(['a', 'b']);
    expect(result.deletedIds).toEqual([]);
    expect(result.tombstones).toEqual([]);
  });

  it('同 id 冲突时 updatedAt 新者胜，旧载荷不覆盖新数据', () => {
    const result = mergeConversationPayload({
      stored: payload([conv('a', 100, { title: '存储侧新' })]),
      incoming: payload([conv('a', 50, { title: '本页旧' })]),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    const merged = result.payload.state?.conversations?.[0];
    expect(merged?.title).toBe('存储侧新');
    expect(merged?.updatedAt).toBe(100);
  });

  it('同 id 且 updatedAt 相同时保留消息更多的一条', () => {
    const result = mergeConversationPayload({
      stored: payload([
        conv('a', 100, {
          messages: [
            { role: 'user', content: '1' },
            { role: 'assistant', content: '2' },
          ],
        }),
      ]),
      incoming: payload([conv('a', 100, { messages: [{ role: 'user', content: '1' }] })]),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    expect(result.payload.state?.conversations?.[0].messages).toHaveLength(2);
  });

  it('本页删除（上次见过、本次没带）生成墓碑并从结果移除', () => {
    const result = mergeConversationPayload({
      stored: payload([conv('a', 1), conv('b', 2)]),
      incoming: payload([conv('a', 1)]),
      tombstones: [],
      lastWrittenIds: new Set(['a', 'b']),
      now: NOW,
    });

    expect(idsOf(result.payload)).toEqual(['a']);
    expect(result.deletedIds).toEqual(['b']);
    expect(result.tombstones).toEqual([{ id: 'b', deletedAt: NOW }]);
  });

  it('墓碑阻止旧载荷复活删除的会话', () => {
    // 另一标签页仍持有含 b 的旧载荷，写入时不得复活 b
    const result = mergeConversationPayload({
      stored: payload([conv('a', 1)]),
      incoming: payload([conv('a', 1), conv('b', 2)]),
      tombstones: [{ id: 'b', deletedAt: NOW }],
      lastWrittenIds: new Set(['a', 'b']),
      now: NOW,
    });

    expect(idsOf(result.payload)).toEqual(['a']);
  });

  it('墓碑之后重新导入、updatedAt 更新的会话可恢复', () => {
    const result = mergeConversationPayload({
      stored: null,
      incoming: payload([conv('b', NOW + 1)]),
      tombstones: [{ id: 'b', deletedAt: NOW }],
      lastWrittenIds: new Set(),
      now: NOW + 10,
    });

    expect(idsOf(result.payload)).toEqual(['b']);
    expect(result.tombstones).toEqual([]);
  });

  it('超过 30 天的墓碑被清理，不再参与合并', () => {
    const old: Tombstone = { id: 'b', deletedAt: NOW - TOMBSTONE_TTL_MS - 1 };
    const result = mergeConversationPayload({
      stored: null,
      incoming: payload([conv('a', 1)]),
      tombstones: [old],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    expect(result.tombstones).toEqual([]);
  });

  it('当前会话被远端删除后回退到存储侧有效指针', () => {
    const result = mergeConversationPayload({
      stored: payload([conv('a', 1), conv('b', 2)], {
        currentConversationId: 'b',
        lastActiveSingleId: 'b',
      }),
      incoming: payload([conv('a', 1)], {
        currentConversationId: 'b',
        lastActiveSingleId: 'b',
      }),
      tombstones: [{ id: 'b', deletedAt: NOW }],
      lastWrittenIds: new Set(['a', 'b']),
      now: NOW,
    });

    const state = result.payload.state;
    expect(state?.conversations?.some((c) => c.id === 'b')).toBe(false);
    expect(state?.currentConversationId).toBe('a');
    expect(state?.lastActiveSingleId).toBe('a');
  });

  it('无任何可回退指针时回到第一个单聊会话，再退到 null', () => {
    const withSingle = mergeConversationPayload({
      stored: null,
      incoming: payload([
        conv('cmp', 2, { mode: 'compare' }),
        conv('s1', 1, { mode: 'single' }),
      ]),
      tombstones: [],
      lastWrittenIds: new Set(),
      now: NOW,
    });
    expect(withSingle.payload.state?.currentConversationId).toBe('s1');

    const empty = mergeConversationPayload({
      stored: null,
      incoming: payload([]),
      tombstones: [],
      lastWrittenIds: new Set(),
      now: NOW,
    });
    expect(empty.payload.state?.currentConversationId).toBeNull();
  });

  it('远端只新增会话时本页当前会话与 mode 不被抢占', () => {
    const result = mergeConversationPayload({
      stored: payload([conv('a', 1), conv('remote', 9)], {
        currentConversationId: 'remote',
        mode: 'compare',
      }),
      incoming: payload([conv('a', 1)], {
        currentConversationId: 'a',
        mode: 'single',
      }),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    const state = result.payload.state;
    expect(state?.currentConversationId).toBe('a');
    expect(state?.mode).toBe('single');
    expect(idsOf(result.payload).sort()).toEqual(['a', 'remote']);
  });

  it('合并结果与存储完全一致时 changed 为 false（跳过写库与广播）', () => {
    const input = {
      stored: payload([conv('a', 1)], {
        currentConversationId: 'a',
        mode: 'single' as const,
      }),
      incoming: payload([conv('a', 1)], {
        currentConversationId: 'a',
        mode: 'single' as const,
      }),
      tombstones: [] as Tombstone[],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    };

    expect(mergeConversationPayload(input).changed).toBe(false);
  });

  it('保留 state 中的非会话字段与本页未涉及的顶层字段', () => {
    const stored: ConversationPersistPayload<TestConversation> = {
      state: {
        conversations: [conv('a', 1), conv('cmp-1', 1, { mode: 'compare' })],
        lastActiveCompareId: 'cmp-1',
        extraStateField: 'keep-me',
      },
      version: 0,
      extraTopField: 'keep-top',
    };

    const result = mergeConversationPayload({
      stored,
      incoming: payload([conv('b', 2)]),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    expect(result.payload.extraTopField).toBe('keep-top');
    expect(result.payload.state?.extraStateField).toBe('keep-me');
    expect(result.payload.state?.lastActiveCompareId).toBe('cmp-1');
  });
});

describe('pickNewerConversation 同 id 取舍规则', () => {
  it('updatedAt 新者胜', () => {
    expect(pickNewerConversation(conv('a', 1), conv('a', 2)).updatedAt).toBe(2);
  });

  it('updatedAt 相同时消息更多者胜', () => {
    const shorter = conv('a', 1, { messages: [{ role: 'user', content: 'x' }] });
    const longer = conv('a', 1, {
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: 'y' },
      ],
    });
    expect(pickNewerConversation(shorter, longer)).toBe(longer);
    expect(pickNewerConversation(longer, shorter)).toBe(longer);
  });

  it('updatedAt 与消息数都相同时保留既有记录', () => {
    const existing = conv('a', 1);
    const incoming = conv('a', 1);
    expect(pickNewerConversation(existing, incoming)).toBe(existing);
  });
});

describe('工单 15：conversation-state-merge 持久化 knowledgeScope', () => {
  it('合并与变更检测保留会话 knowledgeScope 字段（刷新与跨标签页恢复）', () => {
    const scope = {
      mode: 'explicit' as const,
      knowledgeBaseIds: ['kb-1', 'kb-2'],
      documentTargets: [
        { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2, documentName: '手册.pdf' },
      ],
    };
    const storedConv = { ...conv('a', 10), knowledgeScope: undefined };
    const incomingConv = { ...conv('a', 20), knowledgeScope: scope };

    const result = mergeConversationPayload({
      stored: payload([storedConv as unknown as TestConversation]),
      incoming: payload([incomingConv as unknown as TestConversation]),
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });

    expect(result.changed).toBe(true);
    const merged = result.payload.state?.conversations?.[0] as TestConversation & {
      knowledgeScope?: typeof scope;
    };
    expect(merged.knowledgeScope).toEqual(scope);

    // 无变化时 changed 为 false
    const noop = mergeConversationPayload({
      stored: result.payload,
      incoming: result.payload,
      tombstones: [],
      lastWrittenIds: new Set(['a']),
      now: NOW,
    });
    expect(noop.changed).toBe(false);
  });
});
