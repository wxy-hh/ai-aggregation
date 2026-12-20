import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDeleteServerConversations } = vi.hoisted(() => ({
  mockDeleteServerConversations: vi.fn(async () => 0),
}));

vi.mock('@/lib/api/conversations', () => ({
  deleteConversations: mockDeleteServerConversations,
}));

import { conversationOrchestrator } from './conversation-orchestrator';
import { useChatStore } from './chat-store';
import { useConversationsStore } from './conversations-store';

describe('conversationOrchestrator 跨端 ChannelConversation 按需导入', () => {
  beforeEach(() => {
    useConversationsStore.setState({
      conversations: [],
      currentConversationId: null,
      mode: 'single',
      lastActiveSingleId: null,
      lastActiveCompareId: null,
      isLoaded: true,
    });
    useChatStore.getState().reset();
  });

  it('本地缺失时按需从服务端导入 ChannelConversation（含配图附件），并在版本更新时增量刷新', async () => {
    const v1Imported = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-remote-1',
      async () => ({
        conversation: {
          id: 'conv-remote-1',
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '飞书海报创作',
          version: 1,
          lastCompletedAt: '2026-12-16T08:00:00Z',
          createdAt: '2026-12-16T07:50:00Z',
          updatedAt: '2026-12-16T08:00:00Z',
        },
        messages: [
          {
            id: 'm-user',
            role: 'user',
            content: '生成发布会海报',
            versionNumber: null,
            attachments: [],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T07:55:00Z',
          },
          {
            id: 'm-ai-1',
            role: 'assistant',
            content: '第一版图文内容',
            versionNumber: 1,
            attachments: [{ url: 'https://cdn.example.com/1.png', status: 'succeeded' }],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T08:00:00Z',
          },
        ],
      })
    );

    expect(v1Imported).toBe(true);
    expect(useConversationsStore.getState().currentConversationId).toBe('conv-remote-1');
    expect(useChatStore.getState().messages).toHaveLength(2);
    expect(useChatStore.getState().messages[1]?.attachments?.[0]?.imageUrl).toBe(
      'https://cdn.example.com/1.png'
    );

    // 服务端存在更高版本 v2 时同步增量更新
    const v2Updated = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-remote-1',
      async () => ({
        conversation: {
          id: 'conv-remote-1',
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '飞书海报创作',
          version: 2,
          lastCompletedAt: '2026-12-16T08:05:00Z',
          createdAt: '2026-12-16T07:50:00Z',
          updatedAt: '2026-12-16T08:05:00Z',
        },
        messages: [
          {
            id: 'm-user',
            role: 'user',
            content: '生成发布会海报',
            versionNumber: null,
            attachments: [],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T07:55:00Z',
          },
          {
            id: 'm-ai-2',
            role: 'assistant',
            content: '第二版精简文案',
            versionNumber: 2,
            attachments: [],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T08:05:00Z',
          },
        ],
      })
    );

    expect(v2Updated).toBe(true);
    expect(useChatStore.getState().messages[1]?.content).toBe('第二版精简文案');
  });

  it('远端请求异常或 404 时静默安全降级不崩溃', async () => {
    const failed = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-missing',
      vi.fn(async () => {
        throw new Error('Not found');
      })
    );
    expect(failed).toBe(false);
    expect(useConversationsStore.getState().conversations).toHaveLength(0);
  });

  it('覆盖非 conv- 前缀跳过、版本未更新跳过、空消息强制导入及 failed/空url 附件过滤', async () => {
    const fetchSpy = vi.fn();
    expect(await conversationOrchestrator.syncRemoteChannelConversation('', fetchSpy)).toBe(false);
    expect(await conversationOrchestrator.syncRemoteChannelConversation('chat-1', fetchSpy)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 先写入本地版本 2 且已有 1 条消息 -> 远端返回 version 2 应跳过；若 messages 为空则仍导入
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-same',
          title: '本地原标题',
          messages: [{ id: 'm-local', role: 'user', content: 'hi' }],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 2,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const skipped = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-same',
      async () => ({
        conversation: {
          id: 'conv-same',
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '',
          version: 2,
          lastCompletedAt: null,
          createdAt: '2026-12-16T07:50:00Z',
          updatedAt: '2026-12-16T08:00:00Z',
        },
        messages: [],
      })
    );
    expect(skipped).toBe(false);

    // 本地为空消息且版本号升级（1 -> 2）+ 空标题保留旧标题 + 附件过滤 failed/无 url
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-empty-local',
          title: '已有自定义标题',
          messages: [],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const imported = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-empty-local',
      async () => ({
        conversation: {
          id: 'conv-empty-local',
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '',
          version: 2,
          lastCompletedAt: null,
          createdAt: '2026-12-16T07:50:00Z',
          updatedAt: '2026-12-16T08:00:00Z',
        },
        messages: [
          {
            id: 'm-mix',
            role: 'assistant',
            content: '保留有效附件',
            versionNumber: 2,
            attachments: [
              { url: '', status: 'succeeded' },
              { url: 'https://cdn/bad.png', status: 'failed' },
              { url: 'https://cdn/good.png', status: 'succeeded' },
            ],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T08:00:00Z',
          },
        ],
      })
    );
    expect(imported).toBe(true);
    const updatedConv = useConversationsStore
      .getState()
      .conversations.find((c) => c.id === 'conv-empty-local');
    expect(updatedConv?.title).toBe('飞书协作会话');
    expect(useChatStore.getState().messages[0]?.attachments).toHaveLength(1);
    expect(useChatStore.getState().messages[0]?.attachments?.[0]?.imageUrl).toBe(
      'https://cdn/good.png'
    );

    // 直接调用 upsertRemoteChannelConversation 时若 incoming.title 为空则保留已有自定义标题
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-keep-title',
          title: '已有自定义标题',
          messages: [],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useConversationsStore.getState().upsertRemoteChannelConversation({
      id: 'conv-keep-title',
      title: '',
      messages: [],
      mode: 'single',
      provider: 'deepseek',
      model: 'deepseek-flash',
      remoteVersion: 2,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-keep-title')?.title
    ).toBe('已有自定义标题');

    // 同版本但本地 messages 为空时 syncRemoteChannelConversation 仍返回 true（不提前命中跳过）
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-zero-msgs',
          title: '空消息占位',
          messages: [],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const enteredSync = await conversationOrchestrator.syncRemoteChannelConversation(
      'conv-zero-msgs',
      async () => ({
        conversation: {
          id: 'conv-zero-msgs',
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '新标题',
          version: 1,
          lastCompletedAt: null,
          createdAt: '2026-12-16T07:50:00Z',
          updatedAt: '2026-12-16T08:00:00Z',
        },
        messages: [],
      })
    );
    expect(enteredSync).toBe(true);

    // 边界：本地 remoteVersion=0 且有消息，远端 version=0 时不重新覆盖；直接同版本 upsert 不覆写标题；incoming.remoteVersion=0 不覆盖 existingVer=1
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-v0',
          title: '零版本本地',
          messages: [{ id: 'm0', role: 'user', content: 'hi' }],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const fetchV0 = vi.fn(async () => ({
      conversation: {
        id: 'conv-v0',
        channelType: 'feishu' as const,
        externalChatId: 'oc_1',
        chatType: 'p2p' as const,
        title: '改写后',
        version: 0,
        lastCompletedAt: null,
        createdAt: '2026-12-16T07:50:00Z',
        updatedAt: '2026-12-16T08:00:00Z',
      },
      messages: [],
    }));
    expect(await conversationOrchestrator.syncRemoteChannelConversation('conv-v0', fetchV0)).toBe(
      false
    );

    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-ver-guard',
          title: '原版标题',
          messages: [],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: undefined,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    // existingVer = undefined -> 0, incomingVer = 0 -> <= 触发忽略，标题保持原样
    useConversationsStore.getState().upsertRemoteChannelConversation({
      id: 'conv-ver-guard',
      title: '不应覆盖标题A',
      messages: [],
      mode: 'single',
      provider: 'deepseek',
      model: 'deepseek-flash',
      remoteVersion: 0,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-ver-guard')?.title
    ).toBe('原版标题');

    // 再切为 remoteVersion=1，同版本 1 也忽略
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-ver-eq',
          title: '锁定标题',
          messages: [],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          remoteVersion: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useConversationsStore.getState().upsertRemoteChannelConversation({
      id: 'conv-ver-eq',
      title: '不应覆盖标题B',
      messages: [],
      mode: 'single',
      provider: 'deepseek',
      model: 'deepseek-flash',
      remoteVersion: 1,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(
      useConversationsStore.getState().conversations.find((c) => c.id === 'conv-ver-eq')?.title
    ).toBe('锁定标题');
  });

  it('还原 ChannelMessage.artifacts 到会话与 message.artifactIds，并支持静默批量同步近期会话', async () => {
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-current-local',
          title: '桌面端当前会话',
          messages: [{ id: 'm-local-cur', role: 'user', content: '正在聊的问题' }],
          mode: 'single',
          provider: 'deepseek',
          model: 'deepseek-flash',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
      currentConversationId: 'conv-current-local',
      mode: 'single',
    });
    useChatStore.getState().loadConversation(
      'conv-current-local',
      [{ id: 'm-local-cur', role: 'user', content: '正在聊的问题' }],
      'deepseek',
      'deepseek-flash'
    );

    const syncedCount = await conversationOrchestrator.syncRecentChannelConversations(
      async () => ({
        conversations: [
          {
            id: 'conv-feishu-new',
            channelType: 'feishu',
            externalChatId: 'oc_1',
            chatType: 'p2p',
            title: '飞书最新图文会话',
            version: 1,
            lastCompletedAt: '2026-12-16T09:00:00Z',
            createdAt: '2026-12-16T09:00:00Z',
            updatedAt: '2026-12-16T09:00:00Z',
          },
        ],
      }),
      async (id) => ({
        conversation: {
          id,
          channelType: 'feishu',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          title: '飞书最新图文会话',
          version: 1,
          lastCompletedAt: '2026-12-16T09:00:00Z',
          createdAt: '2026-12-16T09:00:00Z',
          updatedAt: '2026-12-16T09:00:00Z',
        },
        messages: [
          {
            id: 'cm-user-1',
            role: 'user',
            content: '查知识库并配图',
            versionNumber: null,
            attachments: [],
            artifacts: [],
            citations: [],
            createdAt: '2026-12-16T09:00:00Z',
          },
          {
            id: 'cm-ai-1',
            role: 'assistant',
            content: '已为你生成《土豆姐技巧》，可在右侧工作台查看与精修。',
            versionNumber: 1,
            attachments: [{ url: 'https://cdn.example.com/pic1.png', status: 'succeeded' }],
            artifacts: [
              {
                id: 'art-feishu-1',
                type: 'markdown',
                title: '土豆姐技巧',
                content: '### 核心技巧\n1. 先审计再重构。',
                status: 'complete',
              },
            ],
            citations: [],
            createdAt: '2026-12-16T09:00:05Z',
          },
        ],
      })
    );

    expect(syncedCount).toBe(1);
    // 静默同步不抢占桌面当前会话焦点
    expect(useConversationsStore.getState().currentConversationId).toBe('conv-current-local');

    const imported = useConversationsStore
      .getState()
      .conversations.find((c) => c.id === 'conv-feishu-new');
    expect(imported?.artifacts).toHaveLength(1);
    expect(imported?.artifacts?.[0]?.id).toBe('art-feishu-1');
    expect(imported?.messages[1]?.artifactIds).toEqual(['art-feishu-1']);

    // 切换过去后右侧工作台直接加载该会话的 artifacts
    conversationOrchestrator.switchConversation('conv-feishu-new');
    expect(useChatStore.getState().artifacts).toHaveLength(1);
    expect(useChatStore.getState().artifacts[0]?.content).toContain('先审计再重构');
  });

  it('在途同步拉取与删除并发时丢弃旧响应，且跳过正在删除中的会话', async () => {
    mockDeleteServerConversations.mockReset();

    let resolveDelete!: (val: number) => void;
    const pendingDeletePromise = new Promise<number>((resolve) => {
      resolveDelete = resolve;
    });
    mockDeleteServerConversations.mockReturnValueOnce(pendingDeletePromise);

    let resolveFetch!: (val: {
      conversation: {
        id: string;
        channelType: 'feishu';
        externalChatId: string;
        chatType: 'p2p';
        title: string;
        version: number;
        lastCompletedAt: string;
        createdAt: string;
        updatedAt: string;
      };
      messages: [];
    }) => void;
    const deferredFetch = new Promise<Parameters<typeof resolveFetch>[0]>((resolve) => {
      resolveFetch = resolve;
    });

    // 1. 先发起远程拉取，在途未返回时触发删除
    const syncPromise = conversationOrchestrator.syncRemoteChannelConversation(
      'conv-race-del',
      () => deferredFetch,
      { switchTo: false }
    );
    conversationOrchestrator.deleteConversation('conv-race-del');

    // 2. 删除请求尚在途时，批量静默同步必须跳过该会话，不重新发起 detail 拉取
    const detailSpy = vi.fn();
    const batchSynced = await conversationOrchestrator.syncRecentChannelConversations(
      async () => ({
        conversations: [
          {
            id: 'conv-race-del',
            channelType: 'feishu',
            externalChatId: 'oc_1',
            chatType: 'p2p',
            title: '不应被拉回的会话',
            version: 2,
            lastCompletedAt: '2026-12-16T10:00:00Z',
            createdAt: '2026-12-16T09:50:00Z',
            updatedAt: '2026-12-16T10:00:00Z',
          },
        ],
      }),
      detailSpy
    );
    expect(batchSynced).toBe(0);
    expect(detailSpy).not.toHaveBeenCalled();

    // 3. 完成删除与迟到的 fetch 响应：由于 epoch 已递增，必须丢弃旧响应
    resolveDelete(1);
    await Promise.resolve();
    resolveFetch({
      conversation: {
        id: 'conv-race-del',
        channelType: 'feishu',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        title: '迟到的幽灵会话',
        version: 1,
        lastCompletedAt: '2026-12-16T09:55:00Z',
        createdAt: '2026-12-16T09:50:00Z',
        updatedAt: '2026-12-16T09:55:00Z',
      },
      messages: [],
    });

    const synced = await syncPromise;
    expect(synced).toBe(false);
    expect(
      useConversationsStore.getState().conversations.some((c) => c.id === 'conv-race-del')
    ).toBe(false);
  });
});
