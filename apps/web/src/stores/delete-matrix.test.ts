/**
 * delete-matrix.test.ts —— 统一删除传播矩阵测试
 *
 * 锁定的外部行为（ADR-0046 / 工单 02）：
 * 1. 侧边栏删会话：会话删除、历史删除、接力标记各一次；
 * 2. 历史页删 chat：历史删除、会话删除、接力标记各一次；
 * 3. 历史页删 voice：历史删除、音频侧删除、接力标记各一次；
 * 4. 批删与清空历史：关联数据按各自记录执行一次；
 * 5. 删非当前会话不扰动当前运行时；
 * 6. 删正在生成的会话先停止流；
 * 7. 音频库删除同时移除统一历史摘要。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// history-store 依赖 authFetch 拉取远端历史；本测试只覆盖本地删除链
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

// 服务端记忆清理失败必须以中文提示暴露给用户（ADR-0058），此处截获提示做断言
vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

import { authFetch } from '@/lib/api/client';
import { toast } from 'sonner';
import { conversationOrchestrator } from './conversation-orchestrator';
import { useConversationsStore } from './conversations-store';
import { useHistoryStore } from './history-store';
import { useAudioHistoryStore } from './audio-history-store';
import { useRelayStore } from './relay-store';
import { useChatStore } from './chat-store';
import { useComparisonStore } from './comparison-store';
import type {
  ChatHistoryItem,
  DestinyHistoryItem,
  ImageHistoryItem,
  VideoHistoryItem,
  VoiceHistoryItem,
} from '@/types/history';
import type { RelayBundle } from '@repo/shared';

const NOW = '2026-11-01T00:00:00.000Z';

const chatHistoryItem = (id: string): ChatHistoryItem => ({
  id,
  type: 'chat',
  title: `对话-${id}`,
  preview: '你好',
  date: '刚刚',
  model: 'lite',
  provider: 'xunfei',
  messages: [],
  createdAt: NOW,
  updatedAt: NOW,
});

const voiceHistoryItem = (id: string): VoiceHistoryItem => ({
  id,
  type: 'voice',
  title: `录音-${id}`,
  preview: '转写摘要',
  date: '刚刚',
  duration: '00:10',
  model: 'whisper',
  fileName: 'a.wav',
  fileSize: 1024,
  transcription: '转写正文',
  createdAt: NOW,
  updatedAt: NOW,
});

const imageHistoryItem = (id: string): ImageHistoryItem => ({
  id,
  type: 'image',
  title: `图片-${id}`,
  preview: '画面描述',
  date: '刚刚',
  model: 'agnes',
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
  prompt: '一只猫',
  createdAt: NOW,
  updatedAt: NOW,
});

const videoHistoryItem = (id: string): VideoHistoryItem => ({
  id,
  type: 'video',
  title: `视频-${id}`,
  preview: '画面描述',
  date: '刚刚',
  model: 'agnes',
  videoUrl: 'data:video/mp4;base64,',
  prompt: '一只猫',
  createdAt: NOW,
  updatedAt: NOW,
});

const destinyHistoryItem = (id: string): DestinyHistoryItem => ({
  id,
  type: 'destiny',
  subType: 'bazi',
  title: `命理-${id}`,
  preview: '命盘描述',
  date: '刚刚',
  model: 'qimen',
  formData: {},
  reportData: null,
  coreTone: '格局稳健',
  createdAt: NOW,
  updatedAt: NOW,
});

const relayBundle = (id: string, sourceId: string): RelayBundle => ({  id,
  items: [
    {
      id: `item-${id}`,
      sourceModule: 'chat',
      sourceType: 'text',
      sourceId,
      sourceTitle: `来源-${sourceId}`,
      snapshotText: '快照正文',
      createdAt: NOW,
    },
  ],
  targetModule: 'image',
  targetRole: 'context',
  createdAt: NOW,
});

const seedConversation = (id: string) => {
  useConversationsStore.setState({
    conversations: [
      {
        id,
        title: `会话-${id}`,
        messages: [{ id: `${id}-m1`, role: 'user', content: '你好' }],
        provider: 'xunfei',
        model: 'lite',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    currentConversationId: id,
    mode: 'single',
    lastActiveSingleId: id,
    lastActiveCompareId: null,
    isLoaded: true,
  });
};

/** 批量删除的输入域：一次构造多个会话，首个为当前会话 */
const seedConversations = (ids: string[]) => {
  useConversationsStore.setState({
    conversations: ids.map((id) => ({
      id,
      title: `会话-${id}`,
      messages: [{ id: `${id}-m1`, role: 'user', content: '你好' }],
      provider: 'xunfei',
      model: 'lite',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })),
    currentConversationId: ids[0] ?? null,
    mode: 'single',
    lastActiveSingleId: ids[0] ?? null,
    lastActiveCompareId: null,
    isLoaded: true,
  });
};

const audioItem = (id: string) => ({
  id,
  fileName: 'a.wav',
  fileSize: 1024,
  fileMimeType: 'audio/wav',
  uploadTime: new Date(NOW),
  processingStatus: 'completed' as const,
  tags: [],
  title: `录音-${id}`,
  createdAt: new Date(NOW),
  updatedAt: new Date(NOW),
});

// zustand 每次 set 都会创建新 state 对象，spy 会随 Object.assign 被复制到新对象；
// 每个用例开始前把 action 复位为原始实现，避免上一用例的 spy 计数累积。
const ORIGINAL_ACTIONS = {
  historyDeleteItem: useHistoryStore.getState().deleteItem,
  historyDeleteItems: useHistoryStore.getState().deleteItems,
  historyClearHistory: useHistoryStore.getState().clearHistory,
  audioDeleteItemOnly: useAudioHistoryStore.getState().deleteAudioItemOnly,
  audioDeleteItem: useAudioHistoryStore.getState().deleteItem,
  chatStop: useChatStore.getState().stop,
};

const restoreOriginalActions = () => {
  useHistoryStore.setState({
    deleteItem: ORIGINAL_ACTIONS.historyDeleteItem,
    deleteItems: ORIGINAL_ACTIONS.historyDeleteItems,
    clearHistory: ORIGINAL_ACTIONS.historyClearHistory,
  });
  useAudioHistoryStore.setState({
    deleteAudioItemOnly: ORIGINAL_ACTIONS.audioDeleteItemOnly,
    deleteItem: ORIGINAL_ACTIONS.audioDeleteItem,
  });
  useChatStore.setState({ stop: ORIGINAL_ACTIONS.chatStop });
};

const authFetchMock = vi.mocked(authFetch);
const toastErrorMock = vi.mocked(toast.error);

/** 取出服务端记忆清理请求携带的会话 id，按请求批次分组 */
const purgedIdBatches = (): string[][] =>
  authFetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes('/api/conversations'))
    .map((url) =>
      (new URL(url, 'http://localhost').searchParams.get('ids') ?? '')
        .split(',')
        .filter(Boolean)
    );

describe('统一删除传播矩阵', () => {
  beforeEach(async () => {
    // 等待 persist 水合完成，避免 rehydrate 覆盖预置状态
    await Promise.resolve();

    restoreOriginalActions();
    // 服务端记忆清理默认成功；失败分支由用例单独覆写
    authFetchMock.mockReset();
    authFetchMock.mockResolvedValue({ ok: true, json: async () => ({ deleted: 0 }) } as never);
    toastErrorMock.mockReset();
    useChatStore.getState().reset();

    useConversationsStore.setState({
      conversations: [],
      currentConversationId: null,
      mode: 'single',
      lastActiveSingleId: null,
      lastActiveCompareId: null,
      isLoaded: true,
    });

    useHistoryStore.setState({
      items: [],
      isLoading: false,
      error: null,
      isInitialized: true,
      filter: { type: 'all' },
    });

    useAudioHistoryStore.setState({
      items: [],
      currentItem: null,
      selectedIds: [],
      stats: null,
      isInitialized: true,
      service: null,
    });

    useRelayStore.setState({ bundles: {}, isInitialized: true });
  });

  it('侧边栏删会话：会话删除、历史删除、接力标记各恰好一次', () => {
    seedConversation('conv-1');
    useHistoryStore.setState({ items: [chatHistoryItem('conv-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'conv-1') } });

    const historyDeleteSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItem');

    conversationOrchestrator.deleteConversation('conv-1');

    expect(historyDeleteSpy).toHaveBeenCalledTimes(1);
    expect(historyDeleteSpy).toHaveBeenCalledWith('conv-1');
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-1')
    ).toBeUndefined();
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
  });

  it('历史页删 chat：历史删除、会话删除、接力标记各恰好一次', async () => {
    seedConversation('conv-1');
    useHistoryStore.setState({ items: [chatHistoryItem('conv-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'conv-1') } });

    const historyDeleteSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItem');

    await conversationOrchestrator.deleteHistoryItem('conv-1');

    expect(historyDeleteSpy).toHaveBeenCalledTimes(1);
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-1')
    ).toBeUndefined();
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
  });

  it('历史页删 voice：历史删除、音频侧删除、接力标记各恰好一次', async () => {
    useHistoryStore.setState({ items: [voiceHistoryItem('voice-1')] });
    useAudioHistoryStore.setState({ items: [audioItem('voice-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'voice-1') } });

    const historyDeleteSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItem');
    const audioDeleteSpy = vi
      .spyOn(useAudioHistoryStore.getState(), 'deleteAudioItemOnly')
      .mockResolvedValue(undefined);

    await conversationOrchestrator.deleteHistoryItem('voice-1');

    expect(historyDeleteSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledWith('voice-1');
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
  });

  it('历史页批删 chat 与 voice：两类关联删除全部按记录执行一次', async () => {
    seedConversation('conv-1');
    useHistoryStore.setState({
      items: [chatHistoryItem('conv-1'), voiceHistoryItem('voice-1')],
    });
    useAudioHistoryStore.setState({ items: [audioItem('voice-1')] });
    useRelayStore.setState({
      bundles: {
        b1: relayBundle('b1', 'conv-1'),
        b2: relayBundle('b2', 'voice-1'),
      },
    });

    const historyDeleteItemsSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItems');
    const audioDeleteSpy = vi
      .spyOn(useAudioHistoryStore.getState(), 'deleteAudioItemOnly')
      .mockResolvedValue(undefined);

    await conversationOrchestrator.deleteHistoryItems(['conv-1', 'voice-1']);

    expect(historyDeleteItemsSpy).toHaveBeenCalledTimes(1);
    expect(historyDeleteItemsSpy).toHaveBeenCalledWith(['conv-1', 'voice-1']);
    expect(audioDeleteSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledWith('voice-1');
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-1')
    ).toBeUndefined();
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
    expect(useRelayStore.getState().bundles.b2.items[0].sourceId).toBe('');
  });

  it('清空历史：所有会话、音频与接力标记按各自记录执行一次', async () => {
    seedConversation('conv-1');
    useHistoryStore.setState({
      items: [chatHistoryItem('conv-1'), voiceHistoryItem('voice-1')],
    });
    useAudioHistoryStore.setState({ items: [audioItem('voice-1')] });
    useRelayStore.setState({
      bundles: {
        b1: relayBundle('b1', 'conv-1'),
        b2: relayBundle('b2', 'voice-1'),
      },
    });

    const historyClearSpy = vi.spyOn(useHistoryStore.getState(), 'clearHistory');
    const audioDeleteSpy = vi
      .spyOn(useAudioHistoryStore.getState(), 'deleteAudioItemOnly')
      .mockResolvedValue(undefined);

    await conversationOrchestrator.clearHistory();

    expect(historyClearSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledWith('voice-1');
    // 当前会话被删且无同模式候选：自动转入新建草稿，原会话不残留
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-1')
    ).toBeUndefined();
    expect(useConversationsStore.getState().currentConversationId).not.toBeNull();
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
    expect(useRelayStore.getState().bundles.b2.items[0].sourceId).toBe('');
  });

  it('删除非当前会话：当前会话指针与运行时消息保持不变', () => {
    const store = useConversationsStore.getState();
    const keepId = store.createConversation('xunfei', 'lite');
    const removeId = store.createConversation('xunfei', 'lite');

    useChatStore.setState({
      activeConversationId: keepId,
      messages: [{ id: 'm1', role: 'user', content: '保留消息' }],
      isLoading: false,
    });
    useConversationsStore.setState({ currentConversationId: keepId });

    conversationOrchestrator.deleteConversation(removeId);

    expect(useConversationsStore.getState().currentConversationId).toBe(keepId);
    expect(useChatStore.getState().activeConversationId).toBe(keepId);
    expect(useChatStore.getState().messages[0]?.content).toBe('保留消息');
  });

  it('删除正在生成回复的会话：先停止流收尾，再执行删除', () => {
    seedConversation('conv-1');
    useChatStore.setState({ activeConversationId: 'conv-1', isLoading: true });

    const order: string[] = [];
    const stopSpy = vi
      .spyOn(useChatStore.getState(), 'stop')
      .mockImplementation(() => void order.push('stop'));
    const historyDeleteSpy = vi
      .spyOn(useHistoryStore.getState(), 'deleteItem')
      .mockImplementation(() => void order.push('delete'));

    conversationOrchestrator.deleteConversation('conv-1');

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['stop', 'delete']);
  });

  it('删除正在生成回复的会话：真实中止后不再向该会话回写任何消息内容', () => {
    seedConversation('conv-1');
    const runtimeMessages = [
      { id: 'm1', role: 'user' as const, content: '原始提问', timestamp: Date.now() },
    ];
    useChatStore.setState({ activeConversationId: 'conv-1', isLoading: true, messages: runtimeMessages });

    // 保留真实中止行为，同时观测调用次数（若未调用中止，下面的 isLoading 断言同样会失败）
    const originalStop = useChatStore.getState().stop;
    const stopSpy = vi
      .spyOn(useChatStore.getState(), 'stop')
      .mockImplementation(() => {
        originalStop();
      });

    conversationOrchestrator.deleteConversation('conv-1');

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().isLoading).toBe(false);
    // 删除后运行时切走，已删会话的流内容没有被写回
    expect(useChatStore.getState().activeConversationId).not.toBe('conv-1');
    expect(useChatStore.getState().messages.map((message) => message.content)).not.toContain(
      '原始提问'
    );
    expect(
      useConversationsStore.getState().conversations.some((c) => c.id === 'conv-1')
    ).toBe(false);

    stopSpy.mockRestore();
  });

  it('音频库删一条语音：音频详情与统一历史摘要同步删除', async () => {
    const serviceDeleteSpy = vi.fn().mockResolvedValue(undefined);
    useAudioHistoryStore.setState({
      items: [audioItem('voice-1')],
      service: {
        deleteItem: serviceDeleteSpy,
        getStatistics: vi.fn().mockResolvedValue(null),
      } as never,
      isInitialized: true,
    });
    useHistoryStore.setState({ items: [voiceHistoryItem('voice-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'voice-1') } });

    const historyDeleteSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItem');

    await conversationOrchestrator.deleteAudioItems(['voice-1']);

    expect(serviceDeleteSpy).toHaveBeenCalledTimes(1);
    expect(historyDeleteSpy).toHaveBeenCalledTimes(1);
    expect(useHistoryStore.getState().items.find((item) => item.id === 'voice-1')).toBeUndefined();
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
  });

  it('对已删除的会话重复调用删除命令：可观察状态不产生第二次变化（幂等）', () => {
    seedConversation('conv-1');
    useHistoryStore.setState({ items: [chatHistoryItem('conv-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'conv-1') } });

    conversationOrchestrator.deleteConversation('conv-1');
    const afterFirstDelete = {
      conversations: useConversationsStore.getState().conversations,
      historyItems: useHistoryStore.getState().items,
      sourceId: useRelayStore.getState().bundles.b1.items[0].sourceId,
    };
    expect(afterFirstDelete.conversations.some((item) => item.id === 'conv-1')).toBe(false);
    expect(afterFirstDelete.historyItems).toHaveLength(0);
    expect(afterFirstDelete.sourceId).toBe('');

    // 再次删除同一 id：会话、历史与接力包均不应出现新的删除/标记副作用
    conversationOrchestrator.deleteConversation('conv-1');

    expect(useConversationsStore.getState().conversations).toEqual(afterFirstDelete.conversations);
    expect(useHistoryStore.getState().items).toEqual(afterFirstDelete.historyItems);
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe(afterFirstDelete.sourceId);
  });

  it('deleteConversations 批量删除会话：会话本体、历史归档与接力来源同步清理，服务端清理请求携带全部会话 id', async () => {
    seedConversations(['conv-1', 'conv-2']);
    useHistoryStore.setState({ items: [chatHistoryItem('conv-1'), chatHistoryItem('conv-2')] });
    useRelayStore.setState({
      bundles: { b1: relayBundle('b1', 'conv-1'), b2: relayBundle('b2', 'conv-2') },
    });

    await conversationOrchestrator.deleteConversations(['conv-1', 'conv-2']);

    expect(
      useConversationsStore.getState().conversations.some(
        (conversation) => conversation.id === 'conv-1' || conversation.id === 'conv-2'
      )
    ).toBe(false);
    expect(useHistoryStore.getState().items).toHaveLength(0);
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
    expect(useRelayStore.getState().bundles.b2.items[0].sourceId).toBe('');
    expect(purgedIdBatches()).toEqual([['conv-1', 'conv-2']]);

    // 删空后自动新建一张空白草稿会话，指向它而非被删 id 或 null
    const after = useConversationsStore.getState();
    expect(after.currentConversationId).not.toBeNull();
    expect(after.currentConversationId).not.toBe('conv-1');
    expect(after.currentConversationId).not.toBe('conv-2');
    const draft = after.conversations.find((c) => c.id === after.currentConversationId);
    expect(draft?.messages ?? []).toHaveLength(0);
  });

  it('deleteConversations 删除当前会话：切到剩余的同模式会话，不新建多余草稿', async () => {
    seedConversations(['conv-1', 'conv-2']);
    const createSpy = vi.spyOn(useConversationsStore.getState(), 'createConversation');

    await conversationOrchestrator.deleteConversations(['conv-1']);

    expect(useConversationsStore.getState().currentConversationId).toBe('conv-2');
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('deleteConversations 混入未知 id：已知会话仍被删除，未知 id 不产生额外副作用与服务端请求', async () => {
    seedConversations(['conv-1']);

    await conversationOrchestrator.deleteConversations(['conv-1', 'conv-unknown']);

    expect(
      useConversationsStore.getState().conversations.some(
        (conversation) => conversation.id === 'conv-1'
      )
    ).toBe(false);
    expect(purgedIdBatches()).toEqual([['conv-1']]);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('deleteHistoryItems 批删含投影会话：只存在于会话列表的会话同样被移除并触发服务端记忆清理', async () => {
    seedConversations(['conv-archived', 'conv-projected']);
    useHistoryStore.setState({ items: [chatHistoryItem('conv-archived')] });

    await conversationOrchestrator.deleteHistoryItems(['conv-archived', 'conv-projected']);

    expect(
      useConversationsStore.getState().conversations.some(
        (conversation) =>
          conversation.id === 'conv-archived' || conversation.id === 'conv-projected'
      )
    ).toBe(false);
    expect(useHistoryStore.getState().items).toHaveLength(0);
    expect(purgedIdBatches().flat().sort()).toEqual(['conv-archived', 'conv-projected']);
  });

  it('deleteHistoryItems 批删混合类型：对话与投影会话走会话侧、语音走音频侧、图片只动历史归档', async () => {
    seedConversations(['conv-archived', 'conv-projected']);
    useHistoryStore.setState({
      items: [
        chatHistoryItem('conv-archived'),
        voiceHistoryItem('voice-1'),
        imageHistoryItem('image-1'),
        videoHistoryItem('video-1'),
        destinyHistoryItem('destiny-1'),
      ],
    });
    useAudioHistoryStore.setState({ items: [audioItem('voice-1')] });
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'conv-archived') } });
    // 音频侧的 Dexie 写入由替身代劳，但替身必须同样移除可见记录，才能观测到「音频侧消失」
    const audioDeleteSpy = vi
      .spyOn(useAudioHistoryStore.getState(), 'deleteAudioItemOnly')
      .mockImplementation(async (id: string) => {
        useAudioHistoryStore.setState((state) => ({
          items: state.items.filter((item) => item.id !== id),
        }));
      });

    await conversationOrchestrator.deleteHistoryItems([
      'conv-archived',
      'conv-projected',
      'voice-1',
      'image-1',
      'video-1',
      'destiny-1',
      'conv-unknown',
    ]);

    expect(audioDeleteSpy).toHaveBeenCalledTimes(1);
    expect(audioDeleteSpy).toHaveBeenCalledWith('voice-1');
    // 音频侧记录确实消失
    expect(useAudioHistoryStore.getState().items.map((item) => item.id)).not.toContain('voice-1');
    expect(
      useConversationsStore.getState().conversations.some(
        (conversation) =>
          conversation.id === 'conv-archived' || conversation.id === 'conv-projected'
      )
    ).toBe(false);
    // 语音/图片/视频/命理/未知 id 不会让任何会话被误删；残留只能是自动新建的空白草稿
    expect(
      useConversationsStore.getState().conversations.filter((c) => c.messages.length > 0)
    ).toHaveLength(0);
    expect(purgedIdBatches().flat().sort()).toEqual(['conv-archived', 'conv-projected']);
    // 语音与图片只清各自的归档侧，不进入会话侧传播
    expect(purgedIdBatches().flat()).not.toContain('voice-1');
    expect(purgedIdBatches().flat()).not.toContain('image-1');
    expect(purgedIdBatches().flat()).not.toContain('video-1');
    expect(purgedIdBatches().flat()).not.toContain('destiny-1');
    // 未知 id 不产生任何请求
    expect(purgedIdBatches().flat()).not.toContain('conv-unknown');
    expect(useHistoryStore.getState().items).toHaveLength(0);
    // 对话类 id 的接力来源被标记失效
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
  });

  it('只删媒体类记录：会话数与音频侧不变、零服务端请求，媒体来源的接力包按语义失效', async () => {
    seedConversations(['conv-1']);
    useHistoryStore.setState({
      items: [imageHistoryItem('image-1'), videoHistoryItem('video-1'), destinyHistoryItem('destiny-1')],
    });
    useAudioHistoryStore.setState({ items: [audioItem('voice-1')] });
    useRelayStore.setState({
      bundles: {
        media: relayBundle('media', 'image-1'),
        chat: relayBundle('chat', 'conv-1'),
      },
    });

    await conversationOrchestrator.deleteHistoryItems(['image-1', 'video-1', 'destiny-1']);

    // 会话与音频侧不受影响
    expect(useConversationsStore.getState().conversations.map((c) => c.id)).toEqual(['conv-1']);
    expect(useAudioHistoryStore.getState().items.map((item) => item.id)).toEqual(['voice-1']);
    // 媒体记录没有服务端记忆，不产生任何清理请求
    expect(purgedIdBatches()).toEqual([]);
    // 媒体来源的接力包按「来源已删除」语义失效；无关的对话来源不被牵连
    expect(useRelayStore.getState().bundles.media.items[0].sourceId).toBe('');
    expect(useRelayStore.getState().bundles.chat.items[0].sourceId).toBe('conv-1');
  });

  it('服务端记忆清理恰好 100 条时只发 1 个请求，且请求恰好包含全部 100 个 id', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `conv-${index}`);
    seedConversations(ids);

    await conversationOrchestrator.deleteConversations(ids);

    const batches = purgedIdBatches();
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(100);
    expect([...batches[0]].sort()).toEqual([...ids].sort());
  });

  it('批量删除的副作用顺序与次数：停流 → 删除历史 → 标记接力失效 → 清服务端记忆，各发生一次', async () => {
    const order: string[] = [];
    // 留一条 conv-3 不删：删除后重绑到它，可观测「整批只重绑一次」
    seedConversations(['conv-1', 'conv-2', 'conv-3']);
    useHistoryStore.setState({
      items: [chatHistoryItem('conv-1'), chatHistoryItem('conv-2'), chatHistoryItem('conv-3')],
    });
    // b1 以「消息 id」为来源：只有先收集到会话内消息 id，接力包才会被标记失效
    useRelayStore.setState({ bundles: { b1: relayBundle('b1', 'conv-1-m1') } });
    // conv-1 正在生成回复：停流只对运行中的当前会话发生一次
    useChatStore.setState({ activeConversationId: 'conv-1', isLoading: true });
    const switchSpy = vi
      .spyOn(conversationOrchestrator, 'switchConversation')
      .mockImplementation(() => undefined);

    const stopSpy = vi.spyOn(useChatStore.getState(), 'stop').mockImplementation(() => {
      order.push('stop');
    });
    const historyDeleteSpy = vi
      .spyOn(useHistoryStore.getState(), 'deleteItems')
      .mockImplementation(() => {
        order.push('history');
      });
    // 保留原实现：标记副作用既要可观测顺序，也必须真的清掉来源 id
    const originalMarkSourceInvalid = useRelayStore.getState().markSourceInvalid;
    const relaySpy = vi
      .spyOn(useRelayStore.getState(), 'markSourceInvalid')
      .mockImplementation((bundleId: string) => {
        order.push('relay');
        originalMarkSourceInvalid(bundleId);
      });
    authFetchMock.mockImplementation(async () => {
      order.push('purge');
      return { ok: true, json: async () => ({ deleted: 2 }) } as never;
    });

    await conversationOrchestrator.deleteConversations(['conv-1', 'conv-2']);

    expect(order).toEqual(['stop', 'history', 'relay', 'purge']);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(historyDeleteSpy).toHaveBeenCalledTimes(1);
    expect(relaySpy).toHaveBeenCalledTimes(1);
    // 消息级接力来源在会话被移除前已被收集，接力包被标记失效
    expect(useRelayStore.getState().bundles.b1.items[0].sourceId).toBe('');
    // 整批只重绑一次：不会连续切多次会话，且只切到剩下的那一条
    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(useConversationsStore.getState().conversations.map((c) => c.id)).toEqual(['conv-3']);

    stopSpy.mockRestore();
    historyDeleteSpy.mockRestore();
    relaySpy.mockRestore();
    switchSpy.mockRestore();
  });

  it('服务端记忆清理按 100 条分片：101 条切成 2 批，每批不超过 100，全部 id 不重不漏', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `conv-${index}`);
    seedConversations(ids);

    await conversationOrchestrator.deleteConversations(ids);

    const batches = purgedIdBatches();
    expect(batches).toHaveLength(2);
    expect(batches.every((batch) => batch.length <= 100)).toBe(true);
    expect(batches.flat().sort()).toEqual([...ids].sort());
    // 分片全部成功：不得出现服务端清理失败提示
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('服务端记忆某批清理失败：其余批次仍发出、本地删除已生效，并出现可分辨的中文失败提示', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `conv-${index}`);
    seedConversations(ids);
    authFetchMock.mockReset();
    authFetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ deleted: 100 }) } as never)
      .mockRejectedValueOnce(new Error('服务端记忆清理失败，请重试'));

    await conversationOrchestrator.deleteConversations(ids);

    expect(purgedIdBatches()).toHaveLength(2);
    expect(
      useConversationsStore
        .getState()
        .conversations.some((conversation) => ids.includes(conversation.id))
    ).toBe(false);
    expect(toastErrorMock).toHaveBeenCalledWith('服务端记忆清理失败，请重试');

    // 幂等：对同一批 id 再次发起清理不再产生请求与副作用
    const requestsAfterFirst = authFetchMock.mock.calls.length;
    await conversationOrchestrator.deleteConversations(ids);
    expect(authFetchMock.mock.calls.length).toBe(requestsAfterFirst);
    expect(
      useConversationsStore.getState().conversations.some((c) => ids.includes(c.id))
    ).toBe(false);
  });

  it('删除正在对比生成的对比会话：对比模型流被中止、对比运行时指针被清空且不回写轮次', async () => {
    useConversationsStore.setState({
      conversations: [
        {
          id: 'compare-1',
          title: '对比会话',
          messages: [],
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          mode: 'compare',
        },
      ],
      currentConversationId: 'compare-1',
      mode: 'compare',
      lastActiveSingleId: null,
      lastActiveCompareId: 'compare-1',
      isLoaded: true,
    });
    useComparisonStore.setState({
      activeComparisonId: 'compare-1',
      turns: [
        {
          id: 'turn-1',
          prompt: '对比问题',
          createdAt: NOW,
          runs: {
            'doubao:seed': {
              status: 'streaming',
              branchMessages: [],
              startedAt: NOW,
            },
          },
        },
      ],
    } as never);

    await conversationOrchestrator.deleteConversations(['compare-1']);

    // 真实路径：移除会话时对比运行时被重置（activeComparisonId 清空、轮次清空），不回写已删会话
    const comparison = useComparisonStore.getState();
    expect(comparison.activeComparisonId).toBeNull();
    expect(comparison.turns).toHaveLength(0);
    expect(
      useConversationsStore.getState().conversations.some((c) => c.id === 'compare-1')
    ).toBe(false);
  });
});
