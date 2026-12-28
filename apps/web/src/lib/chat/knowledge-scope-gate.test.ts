import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateKnowledgeScopePreFlight,
  resetScopeConfirmationStore,
  type KnowledgeScopeGateDeps,
} from './knowledge-scope-gate';

function createDeps(overrides: Partial<KnowledgeScopeGateDeps> = {}): KnowledgeScopeGateDeps {
  const kbs = [
    { id: 'kb-1', userId: 'u-1', name: '报销制度库', status: 'active' },
    { id: 'kb-2', userId: 'u-1', name: '人事手册库', status: 'active' },
    { id: 'kb-3', userId: 'u-1', name: '最新政策库', status: 'active' },
  ];
  return {
    listUserKnowledgeBases: vi.fn(async (userId: string) =>
      kbs.filter((kb) => kb.userId === userId).map(({ id, name, status }) => ({ id, name, status }))
    ),
    findKnowledgeBaseById: vi.fn(async (id: string) => {
      return kbs.find((kb) => kb.id === id) ?? null;
    }),
    findDocumentById: vi.fn(async (id: string) => {
      if (id === 'doc-1') {
        return {
          id: 'doc-1',
          userId: 'u-1',
          knowledgeBaseId: 'kb-1',
          name: '2026差旅报销.pdf',
          deletedAt: null,
          servingVersion: 2,
          latestVersion: 2,
        };
      }
      return null;
    }),
    ...overrides,
  };
}

describe('knowledge-scope-gate 范围预检与零浪费额度确认门控', () => {
  beforeEach(() => {
    resetScopeConfirmationStore();
    vi.clearAllMocks();
  });

  it('skipKnowledgeRetrieval=true 返回本轮未检索，不改会话范围且不查询知识库', async () => {
    const deps = createDeps();
    const result = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '把上一条改写一下',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        skipKnowledgeRetrieval: true,
        turnKnowledgeTarget: { knowledgeBaseIds: ['kb-3'] },
      },
      deps
    );
    expect(result.status).toBe('skip_retrieval');
    if (result.status !== 'skip_retrieval') return;
    expect(result.statusEvent).toEqual({
      type: 'scope_status',
      skipped: true,
      label: '本轮未检索',
    });
    expect(deps.findKnowledgeBaseById).not.toHaveBeenCalled();
    expect(deps.listUserKnowledgeBases).not.toHaveBeenCalled();
  });

  it('chatScene=compare 跳过私库与 FAQ 校验且不改会话选择', async () => {
    const deps = createDeps();
    const result = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'compare',
        query: '对比一下报销规则',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      deps
    );
    expect(result.status).toBe('proceed');
    if (result.status !== 'proceed') return;
    expect(result.skipPrivateKnowledge).toBe(true);
    expect(result.statusEvent).toBeUndefined();
    expect(deps.findKnowledgeBaseById).not.toHaveBeenCalled();
  });

  it('部分显式范围失效（含跨用户失权）：不披露无权资料名称，确认使用剩余资料后才返回 updatedSessionScope', async () => {
    const deps = createDeps({
      findKnowledgeBaseById: vi.fn(async (id: string) => {
        if (id === 'kb-1') return { id: 'kb-1', userId: 'u-1', name: '报销制度库', status: 'active' };
        if (id === 'kb-secret') {
          return { id: 'kb-secret', userId: 'u-other', name: '他人的绝密薪资库', status: 'active' };
        }
        return null;
      }),
    });

    const first = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '差旅标准是多少？',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-secret'] },
      },
      deps
    );

    expect(first.status).toBe('confirm_required');
    if (first.status !== 'confirm_required') return;
    expect(first.event.kind).toBe('replace_invalid_scope');
    expect(first.event.invalidCount).toBe(1);
    expect(first.event.remainingScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
    // 绝不披露无权资料名称或 ID 详情
    expect(JSON.stringify(first.event)).not.toContain('绝密薪资库');
    expect(JSON.stringify(first.event)).not.toContain('kb-secret');
    expect(first.event.options.some((o) => o.updatesSessionScope === true)).toBe(true);

    const confirmed = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '差旅标准是多少？',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-secret'] },
        scopeConfirmation: {
          confirmationId: first.event.confirmationId,
          kind: 'replace_invalid_scope',
          action: 'confirm',
          decisionToken: first.event.decisionToken,
          selectedOptionId: 'use_remaining',
        },
      },
      deps
    );

    expect(confirmed.status).toBe('proceed');
    if (confirmed.status !== 'proceed') return;
    expect(confirmed.effectiveScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
    expect(confirmed.statusEvent?.updatedSessionScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb-1'],
    });
  });

  it('全部显式范围失效时仅提示重新选择，绝不自动扩搜或回退自动', async () => {
    const deps = createDeps({
      findKnowledgeBaseById: vi.fn(async () => null),
    });

    const result = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '报销流程是什么？',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-deleted'] },
      },
      deps
    );

    expect(result.status).toBe('confirm_required');
    if (result.status !== 'confirm_required') return;
    expect(result.event.kind).toBe('replace_invalid_scope');
    expect(result.event.invalidCount).toBe(1);
    expect(result.event.remainingScope).toBeUndefined();
    expect(result.event.options.every((o) => o.action !== 'confirm')).toBe(true);
    expect(result.event.options.some((o) => o.action === 'reselect')).toBe(true);
  });

  it('校验超时或瞬态异常绝不认定资料失效或改写会话范围', async () => {
    const deps = createDeps({
      findKnowledgeBaseById: vi.fn(async () => {
        throw new Error('query timeout after 3000ms');
      }),
    });

    const result = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '报销流程是什么？',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      deps
    );

    expect(result.status).toBe('proceed');
    if (result.status !== 'proceed') return;
    expect(result.effectiveScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
    expect(result.transientErrors).toContain('kb-1');
    expect(result.statusEvent?.updatedSessionScope).toBeUndefined();
  });

  it('自然语言库名同名歧义先返回 clarify_ambiguous_name', async () => {
    const deps = createDeps({
      listUserKnowledgeBases: vi.fn(async () => [
        { id: 'kb-a', name: '报销规范', status: 'active' },
        { id: 'kb-b', name: '报销规范', status: 'active' },
      ]),
      findKnowledgeBaseById: vi.fn(async (id: string) => {
        if (id === 'kb-a' || id === 'kb-b') {
          return { id, userId: 'u-1', name: '报销规范', status: 'active' };
        }
        return null;
      }),
    });

    const result = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '查一下《报销规范》里的住宿标准',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-a'] },
      },
      deps
    );

    expect(result.status).toBe('confirm_required');
    if (result.status !== 'confirm_required') return;
    expect(result.event.kind).toBe('clarify_ambiguous_name');
  });

  it('文字点名超出显式范围需 cross_scope_once 确认，确认后重核权限且绝不写回会话范围', async () => {
    const deps = createDeps();
    const first = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '请参考《最新政策库》里的补贴标准',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      deps
    );

    expect(first.status).toBe('confirm_required');
    if (first.status !== 'confirm_required') return;
    expect(first.event.kind).toBe('cross_scope_once');
    expect(first.event.options.find((o) => o.action === 'confirm')?.updatesSessionScope).toBe(false);

    const confirmed = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '请参考《最新政策库》里的补贴标准',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        scopeConfirmation: {
          confirmationId: first.event.confirmationId,
          kind: 'cross_scope_once',
          action: 'confirm',
          decisionToken: first.event.decisionToken,
          selectedOptionId: 'once',
        },
      },
      deps
    );

    expect(confirmed.status).toBe('proceed');
    if (confirmed.status !== 'proceed') return;
    expect(confirmed.effectiveScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
    expect(confirmed.turnTarget?.knowledgeBaseIds).toEqual(['kb-3']);
    expect(confirmed.statusEvent?.updatedSessionScope).toBeUndefined();
    expect(deps.findKnowledgeBaseById).toHaveBeenCalledWith('kb-3');
  });

  it('重复提交相同确认幂等复用决定；cancel 不发起待授权查询；条件或范围变化则重判', async () => {
    const deps = createDeps();
    const first = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '参考《最新政策库》',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      deps
    );
    expect(first.status).toBe('confirm_required');
    if (first.status !== 'confirm_required') return;

    // 取消：不发起跨库查询、不改范围
    const cancelled = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '参考《最新政策库》',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        scopeConfirmation: {
          confirmationId: first.event.confirmationId,
          kind: 'cross_scope_once',
          action: 'cancel',
          decisionToken: first.event.decisionToken,
          selectedOptionId: 'cancel',
        },
      },
      deps
    );
    expect(cancelled.status).toBe('cancelled');

    // 重复点击同一取消决定：幂等复用 cancelled
    const replayedCancel = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '参考《最新政策库》',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        scopeConfirmation: {
          confirmationId: first.event.confirmationId,
          kind: 'cross_scope_once',
          action: 'confirm',
          decisionToken: first.event.decisionToken,
          selectedOptionId: 'once',
        },
      },
      deps
    );
    expect(replayedCancel.status).toBe('cancelled');

    // 问题变化导致绑定的 questionHash 不一致 → 拒绝复用并重判
    const mutated = await evaluateKnowledgeScopePreFlight(
      {
        userId: 'u-1',
        conversationId: 'conv-1',
        chatScene: 'single',
        query: '改问另一个问题，参考《最新政策库》',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        scopeConfirmation: {
          confirmationId: first.event.confirmationId,
          kind: 'cross_scope_once',
          action: 'confirm',
          decisionToken: first.event.decisionToken,
          selectedOptionId: 'once',
        },
      },
      deps
    );
    expect(mutated.status).toBe('confirm_required');
  });

  it('含糊条件（「去年下半年」「大概前几年」）返回 clarify_ambiguous_condition', async () => {
    const deps = createDeps();
    for (const q of ['只查去年下半年的差旅政策', '大概前几年的年假制度']) {
      const result = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: q,
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        },
        deps
      );
      expect(result.status).toBe('confirm_required');
      if (result.status !== 'confirm_required') return;
      expect(result.event.kind).toBe('clarify_ambiguous_condition');
    }
  });
});
