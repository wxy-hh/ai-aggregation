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

  it('密钥回退链生效且生产环境空白密钥失败关闭；documentVersion=0 与缺省在签名摘要中不混淆', async () => {
    const prevScope = process.env.SCOPE_CONFIRMATION_SECRET;
    const prevApproval = process.env.APPROVAL_TOKEN_SECRET;
    const prevHistory = process.env.HISTORY_PROOF_SECRET;
    const prevNextAuth = process.env.NEXTAUTH_SECRET;
    const prevAuth = process.env.AUTH_SECRET;
    const prevNodeEnv = process.env.NODE_ENV;
    const deps = createDeps();

    try {
      delete process.env.SCOPE_CONFIRMATION_SECRET;
      delete process.env.APPROVAL_TOKEN_SECRET;
      delete process.env.HISTORY_PROOF_SECRET;
      delete process.env.NEXTAUTH_SECRET;
      delete process.env.AUTH_SECRET;

      // 仅配置主密钥签发 token 后，无任何环境变量时必须验签失败（不得回退同一 DEV_FALLBACK_SECRET）
      process.env.SCOPE_CONFIRMATION_SECRET = 'scope-secret-1';
      const rPrimary = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        },
        deps
      );
      expect(rPrimary.status).toBe('confirm_required');
      if (rPrimary.status !== 'confirm_required') return;

      delete process.env.SCOPE_CONFIRMATION_SECRET;
      const rFallbackVerify = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          scopeConfirmation: {
            confirmationId: rPrimary.event.confirmationId,
            kind: 'cross_scope_once',
            action: 'confirm',
            decisionToken: rPrimary.event.decisionToken,
            selectedOptionId: 'once',
          },
        },
        deps
      );
      expect(rFallbackVerify.status).toBe('confirm_required');

      // 使用含失效库与 documentVersion=0 的范围签发 token，验证将 0 改为缺省时必须拒用旧 token（杀 ?? -> ||）
      process.env.SCOPE_CONFIRMATION_SECRET = 'scope-secret-1';
      const r1 = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: {
            mode: 'explicit',
            knowledgeBaseIds: ['kb-1', 'kb-missing'],
            documentTargets: [
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 0 },
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1' },
            ],
          },
        },
        deps
      );
      expect(r1.status).toBe('confirm_required');
      if (r1.status !== 'confirm_required') return;

      // 变更 documentVersion=0 为 undefined（保留 kb-missing 确保走 token 校验分支）：
      // ?? 下 0 !== null 必须拒用旧 token 返回 confirm_required
      resetScopeConfirmationStore();
      const confirmOptionId = r1.event.options.find((o) => o.action === 'confirm')?.id ?? 'use_remaining';
      const rDiffVer = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: {
            mode: 'explicit',
            knowledgeBaseIds: ['kb-1', 'kb-missing'],
            documentTargets: [
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1' },
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1' },
            ],
          },
          scopeConfirmation: {
            confirmationId: r1.event.confirmationId,
            kind: r1.event.kind,
            action: 'confirm',
            decisionToken: r1.event.decisionToken,
            selectedOptionId: confirmOptionId,
          },
        },
        deps
      );
      expect(rDiffVer.status).toBe('confirm_required');

      // 保持相同 documentTargets（仅调整顺序）应通过验签进入 proceed
      resetScopeConfirmationStore();
      const rSameVer = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: {
            mode: 'explicit',
            knowledgeBaseIds: ['kb-1', 'kb-missing'],
            documentTargets: [
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1' },
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 0 },
            ],
          },
          scopeConfirmation: {
            confirmationId: r1.event.confirmationId,
            kind: r1.event.kind,
            action: 'confirm',
            decisionToken: r1.event.decisionToken,
            selectedOptionId: confirmOptionId,
          },
        },
        deps
      );
      expect(rSameVer.status).toBe('proceed');

      // 空白 decisionToken 必须拒绝验签并重新要求确认
      resetScopeConfirmationStore();
      const rBlankToken = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: {
            mode: 'explicit',
            knowledgeBaseIds: ['kb-1', 'kb-missing'],
            documentTargets: [
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 0 },
              { knowledgeBaseId: 'kb-1', documentId: 'doc-1' },
            ],
          },
          scopeConfirmation: {
            confirmationId: r1.event.confirmationId,
            kind: r1.event.kind,
            action: 'confirm',
            decisionToken: '   ',
            selectedOptionId: confirmOptionId,
          },
        },
        deps
      );
      expect(rBlankToken.status).toBe('confirm_required');

      // explicitConditions 发生变化必须拒用旧 token 并重新要求确认
      const rWithCond = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-missing'] },
          explicitConditions: [{ key: 'year', value: 2026, source: 'ui_explicit' }],
        },
        deps
      );
      expect(rWithCond.status).toBe('confirm_required');
      if (rWithCond.status !== 'confirm_required') return;
      const rCondChanged = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '报销标准是多少？',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-missing'] },
          explicitConditions: [{ key: 'year', value: 2025, source: 'ui_explicit' }],
          scopeConfirmation: {
            confirmationId: rWithCond.event.confirmationId,
            kind: rWithCond.event.kind,
            action: 'confirm',
            decisionToken: rWithCond.event.decisionToken,
            selectedOptionId: rWithCond.event.options.find((o) => o.action === 'confirm')?.id ?? 'use_remaining',
          },
        },
        deps
      );
      expect(rCondChanged.status).toBe('confirm_required');

      // 换用次级密钥签发的 token 在新密钥下验签应失败并重新要求确认
      delete process.env.SCOPE_CONFIRMATION_SECRET;
      process.env.APPROVAL_TOKEN_SECRET = 'scope-secret-2';
      const r2 = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-1',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          scopeConfirmation: {
            confirmationId: r1.event.confirmationId,
            kind: 'cross_scope_once',
            action: 'confirm',
            decisionToken: r1.event.decisionToken,
            selectedOptionId: 'once',
          },
        },
        deps
      );
      expect(r2.status).toBe('confirm_required');

      // 分别验证 NEXTAUTH_SECRET 与 AUTH_SECRET 回退链（确保任意 || -> && 必挂）
      for (const envKey of ['APPROVAL_TOKEN_SECRET', 'HISTORY_PROOF_SECRET', 'NEXTAUTH_SECRET', 'AUTH_SECRET'] as const) {
        delete process.env.SCOPE_CONFIRMATION_SECRET;
        delete process.env.APPROVAL_TOKEN_SECRET;
        delete process.env.HISTORY_PROOF_SECRET;
        delete process.env.NEXTAUTH_SECRET;
        delete process.env.AUTH_SECRET;
        process.env[envKey] = `secret-for-${envKey}`;
        resetScopeConfirmationStore();
        const issued = await evaluateKnowledgeScopePreFlight(
          {
            userId: 'u-1',
            conversationId: 'conv-1',
            chatScene: 'single',
            query: '参考《最新政策库》',
            knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          },
          deps
        );
        expect(issued.status).toBe('confirm_required');
        if (issued.status !== 'confirm_required') return;

        // 清空环境变量后用 DEV_FALLBACK_SECRET 验签必须失败（若 || 变 && 则 issued 也走了 DEV_FALLBACK_SECRET 导致误通过）
        delete process.env[envKey];
        resetScopeConfirmationStore();
        const mismatch = await evaluateKnowledgeScopePreFlight(
          {
            userId: 'u-1',
            conversationId: 'conv-1',
            chatScene: 'single',
            query: '参考《最新政策库》',
            knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
            scopeConfirmation: {
              confirmationId: issued.event.confirmationId,
              kind: 'cross_scope_once',
              action: 'confirm',
              decisionToken: issued.event.decisionToken,
              selectedOptionId: 'once',
            },
          },
          deps
        );
        expect(mismatch.status).toBe('confirm_required');
      }

      // 生产环境空白密钥应抛出配置错误或失败关闭（不通过验签）
      process.env.SCOPE_CONFIRMATION_SECRET = '   ';
      delete process.env.APPROVAL_TOKEN_SECRET;
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      await expect(
        evaluateKnowledgeScopePreFlight(
          {
            userId: 'u-1',
            conversationId: 'conv-1',
            chatScene: 'single',
            query: '参考《最新政策库》',
            knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          },
          deps
        )
      ).rejects.toThrow();
    } finally {
      if (prevScope === undefined) delete process.env.SCOPE_CONFIRMATION_SECRET;
      else process.env.SCOPE_CONFIRMATION_SECRET = prevScope;
      if (prevApproval === undefined) delete process.env.APPROVAL_TOKEN_SECRET;
      else process.env.APPROVAL_TOKEN_SECRET = prevApproval;
      if (prevHistory === undefined) delete process.env.HISTORY_PROOF_SECRET;
      else process.env.HISTORY_PROOF_SECRET = prevHistory;
      if (prevNextAuth === undefined) delete process.env.NEXTAUTH_SECRET;
      else process.env.NEXTAUTH_SECRET = prevNextAuth;
      if (prevAuth === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevAuth;
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });

  it('拒绝长度不匹配的短非法 decisionToken，且在 TTL 整点边界仍复用已缓存确认决定', async () => {
    vi.useFakeTimers();
    try {
      const baseTime = new Date('2026-12-29T12:00:00.000Z').getTime();
      vi.setSystemTime(baseTime);

      const deps = createDeps();
      const issued = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-ttl',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        },
        deps
      );
      expect(issued.status).toBe('confirm_required');
      if (issued.status !== 'confirm_required') return;

      // 携带合法 confirmationId 与长度不匹配的短非法 decisionToken 必须拒绝
      const shortTokenRejected = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-ttl',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          scopeConfirmation: {
            confirmationId: issued.event.confirmationId,
            kind: 'cross_scope_once',
            action: 'confirm',
            decisionToken: 'short-token',
            selectedOptionId: 'once',
          },
        },
        deps
      );
      expect(shortTokenRejected.status).toBe('confirm_required');

      // 在 t0 记录取消决定
      const cancelled = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-ttl',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          scopeConfirmation: {
            confirmationId: issued.event.confirmationId,
            kind: 'cross_scope_once',
            action: 'cancel',
            decisionToken: issued.event.decisionToken,
            selectedOptionId: 'cancel',
          },
        },
        deps
      );
      expect(cancelled.status).toBe('cancelled');

      // 恰好到达 createdAt + 30 分钟（TTL 整点边界）时决定仍未过期，必须继续复用 cancelled
      vi.setSystemTime(baseTime + 30 * 60 * 1000);
      const atBoundary = await evaluateKnowledgeScopePreFlight(
        {
          userId: 'u-1',
          conversationId: 'conv-ttl',
          chatScene: 'single',
          query: '参考《最新政策库》',
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
          scopeConfirmation: {
            confirmationId: issued.event.confirmationId,
            kind: 'cross_scope_once',
            action: 'confirm',
            decisionToken: issued.event.decisionToken,
            selectedOptionId: 'once',
          },
        },
        deps
      );
      expect(atBoundary.status).toBe('cancelled');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('F2: 同名知识库歧义澄清确认闭环', () => {
    function createDuplicateNameDeps(overrides: Partial<KnowledgeScopeGateDeps> = {}) {
      const kbs = [
        { id: 'kb-1', userId: 'u-1', name: '报销制度库', status: 'active' },
        { id: 'kb-dup-a', userId: 'u-1', name: '报销库', status: 'active' },
        { id: 'kb-dup-b', userId: 'u-1', name: '报销库', status: 'active' },
        { id: 'kb-forged', userId: 'u-1', name: '无关库', status: 'active' },
      ];
      return createDeps({
        listUserKnowledgeBases: vi.fn(async (userId: string) =>
          kbs.filter((kb) => kb.userId === userId).map(({ id, name, status }) => ({ id, name, status }))
        ),
        findKnowledgeBaseById: vi.fn(async (id: string) => kbs.find((kb) => kb.id === id) ?? null),
        ...overrides,
      });
    }

    const baseInput = {
      userId: 'u-1',
      conversationId: 'conv-dup',
      chatScene: 'single' as const,
      query: '参考《报销库》最新标准',
      knowledgeScope: { mode: 'explicit' as const, knowledgeBaseIds: ['kb-1'] },
    };

    it('首次触发 clarify_ambiguous_name 时候选选项 action 为 confirm 且不更新会话范围', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);

      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;
      expect(first.event.kind).toBe('clarify_ambiguous_name');

      const pickOptions = first.event.options.filter((opt) => opt.id.startsWith('pick:'));
      expect(pickOptions.length).toBe(2);
      for (const opt of pickOptions) {
        expect(opt.action).toBe('confirm');
        expect(opt.updatesSessionScope).toBe(false);
      }
      expect(first.event.options.some((opt) => opt.id === 'cancel' && opt.action === 'cancel')).toBe(
        true
      );
    });

    it('客户端发送 selectedOptionId=pick:kb-dup-b 时放行当轮查询且不改写会话范围', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const confirmed = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            selectedOptionId: 'pick:kb-dup-b',
          },
        },
        deps
      );

      expect(confirmed.status).toBe('proceed');
      if (confirmed.status !== 'proceed') return;
      expect(confirmed.skipPrivateKnowledge).toBe(false);
      expect(confirmed.turnTarget).toEqual({ knowledgeBaseIds: ['kb-dup-b'] });
      expect(confirmed.effectiveScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
      expect(confirmed.transientErrors).toEqual([]);
    });

    it('selectedKnowledgeBaseIds 为空数组时回退至 selectedOptionId 放行', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const confirmed = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            selectedKnowledgeBaseIds: [],
            selectedOptionId: 'pick:kb-dup-b',
          },
        },
        deps
      );

      expect(confirmed.status).toBe('proceed');
      if (confirmed.status !== 'proceed') return;
      expect(confirmed.turnTarget).toEqual({ knowledgeBaseIds: ['kb-dup-b'] });
    });

    it('直接传 selectedKnowledgeBaseIds 时优先使用该字段放行（忽略不同 selectedOptionId）', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const confirmed = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            selectedKnowledgeBaseIds: ['kb-dup-a'],
            selectedOptionId: 'pick:kb-dup-b',
          },
        },
        deps
      );

      expect(confirmed.status).toBe('proceed');
      if (confirmed.status !== 'proceed') return;
      expect(confirmed.turnTarget).toEqual({ knowledgeBaseIds: ['kb-dup-a'] });
    });

    it.each([
      { label: '伪造 pick ID', payload: { selectedOptionId: 'pick:kb-forged' } },
      { label: '非 pick 前缀', payload: { selectedOptionId: 'other:kb-dup-a' } },
      { label: '伪造 selectedKnowledgeBaseIds', payload: { selectedKnowledgeBaseIds: ['kb-forged'] } },
    ])('拒绝 $label 并重新要求确认', async ({ payload }) => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const rejected = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            ...payload,
          },
        },
        deps
      );

      expect(rejected.status).toBe('confirm_required');
    });

    it.each([
      { label: '已归档', record: { id: 'kb-dup-b', userId: 'u-1', name: '报销库', status: 'archived' } },
      { label: '已删除/不存在', record: null },
    ])('确认时复核发现候选库$label返回 reselect_required', async ({ record }) => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const recheckDeps = createDuplicateNameDeps({
        findKnowledgeBaseById: vi.fn(async (id: string) => {
          if (id === 'kb-dup-b') return record;
          if (id === 'kb-1') return { id: 'kb-1', userId: 'u-1', name: '报销制度库', status: 'active' };
          return { id, userId: 'u-1', name: '报销库', status: 'active' };
        }),
      });

      const result = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            selectedOptionId: 'pick:kb-dup-b',
          },
        },
        recheckDeps
      );

      expect(result.status).toBe('reselect_required');
      if (result.status !== 'reselect_required') return;
      expect(result.message).toContain('已失效或无访问权限');
      expect(result.statusEvent.label).toBe('待查资料不可用');
    });

    it('确认复核遭遇瞬态超时时仍放行并保留 transientErrors', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const transientDeps = createDuplicateNameDeps({
        findKnowledgeBaseById: vi.fn(async (id: string) => {
          if (id === 'kb-dup-b') throw new Error('timeout');
          return { id: 'kb-1', userId: 'u-1', name: '报销制度库', status: 'active' };
        }),
      });

      const result = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'confirm',
            decisionToken: first.event.decisionToken,
            selectedOptionId: 'pick:kb-dup-b',
          },
        },
        transientDeps
      );

      expect(result.status).toBe('proceed');
      if (result.status !== 'proceed') return;
      expect(result.turnTarget).toEqual({ knowledgeBaseIds: ['kb-dup-b'] });
      expect(result.transientErrors).toContain('kb-dup-b');
    });

    it('取消动作返回 cancelled', async () => {
      const deps = createDuplicateNameDeps();
      const first = await evaluateKnowledgeScopePreFlight(baseInput, deps);
      expect(first.status).toBe('confirm_required');
      if (first.status !== 'confirm_required') return;

      const cancelled = await evaluateKnowledgeScopePreFlight(
        {
          ...baseInput,
          scopeConfirmation: {
            confirmationId: first.event.confirmationId,
            kind: 'clarify_ambiguous_name',
            action: 'cancel',
            decisionToken: first.event.decisionToken,
            selectedOptionId: 'cancel',
          },
        },
        deps
      );

      expect(cancelled.status).toBe('cancelled');
    });
  });
});
