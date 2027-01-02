import { describe, expect, it, vi } from 'vitest';
import type { ChatScene, WireMessage } from '@repo/shared';
import {
  createKnowledgeFaqMatchPolicy,
  type FaqCandidateFact,
  type FaqMatchFacts,
  type KnowledgeFaqPolicyDeps,
} from './faq-match-policy';

const KB_A = {
  id: 'kb-a',
  updatedAt: new Date('2026-01-03T00:00:00.000Z'),
  status: 'active' as const,
};

function candidate(overrides: Partial<FaqCandidateFact> = {}): FaqCandidateFact {
  return {
    faqId: 'faq-1',
    knowledgeBaseId: 'kb-a',
    userId: 'user-1',
    question: '如何申请退款？',
    answer: '在订单中心申请退款即可。',
    matchedQuestionText: '如何申请退款？',
    similarity: 0.95,
    enabled: true,
    knowledgeBaseUpdatedAt: KB_A.updatedAt,
    ...overrides,
  };
}

function createHarness(overrides: Partial<KnowledgeFaqPolicyDeps> = {}) {
  const deps: KnowledgeFaqPolicyDeps = {
    findActiveKnowledgeBases: vi.fn(async () => [KB_A]),
    validateKnowledgeBase: vi.fn(async () => true),
    embedQuery: vi.fn(async () => [1, 0]),
    findCandidates: vi.fn(async () => [candidate()]),
    incrementHitCount: vi.fn(async () => {}),
    warn: vi.fn(),
    ...overrides,
  };
  return { policy: createKnowledgeFaqMatchPolicy(deps), deps };
}

function userMessage(content: string, attachments?: WireMessage['attachments']): WireMessage {
  return attachments ? { role: 'user', content, attachments } : { role: 'user', content };
}

/** 直出形态事实：普通聊天侧的唯一事实入口 */
function directFacts(overrides: Partial<Extract<FaqMatchFacts, { form: 'direct-answer' }>> = {}) {
  const {
    userId = 'user-1',
    query = '如何申请退款？',
    agent = false,
    chatScene = 'single' as ChatScene,
    hasReservation = false,
    currentMessage = userMessage(query),
    knowledgeBaseId,
  } = overrides;
  return {
    form: 'direct-answer',
    userId,
    query,
    agent,
    chatScene,
    hasReservation,
    currentMessage,
    ...(knowledgeBaseId ? { knowledgeBaseId } : {}),
  } as Extract<FaqMatchFacts, { form: 'direct-answer' }>;
}

/** 口径注入形态事实：Agent 检索侧的唯一事实入口 */
function injectionFacts(
  overrides: Partial<Extract<FaqMatchFacts, { form: 'context-injection' }>> = {}
) {
  const { userId = 'user-1', query = '如何申请退款？', knowledgeBaseId } = overrides;
  return {
    form: 'context-injection',
    userId,
    query,
    ...(knowledgeBaseId ? { knowledgeBaseId } : {}),
  } as Extract<FaqMatchFacts, { form: 'context-injection' }>;
}

describe('TC01 决策矩阵 · direct-answer 支的资格与阈值', () => {
  it('TC01-1: 普通单聊资格齐备且 0.95 -> short-circuit', async () => {
    const { policy } = createHarness();
    await expect(policy.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-1', answer: '在订单中心申请退款即可。' },
    });
  });

  it('TC01-2: 0.919 不直出，恰好 0.92 直出', async () => {
    const { policy: below } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.919 })]),
    });
    await expect(below.match(directFacts())).resolves.toMatchObject({ kind: 'no-match' });

    const { policy: atThreshold } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.92 })]),
    });
    await expect(atThreshold.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
    });
  });

  it('TC01-3: 0.78 不注入权威口径（普通聊天无 ground-truth）', async () => {
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.78 })]),
    });
    const decision = await policy.match(directFacts());
    expect(decision.kind).toBe('no-match');
    expect(decision.kind).not.toBe('ground-truth');
  });

  it('TC01-4: 对比场景不直出，改回单聊即直出', async () => {
    const { policy: compare } = createHarness();
    await expect(
      compare.match(directFacts({ chatScene: 'compare' }))
    ).resolves.toMatchObject({ kind: 'no-match' });

    const { policy: single } = createHarness();
    await expect(
      single.match(directFacts({ chatScene: 'single' }))
    ).resolves.toMatchObject({ kind: 'short-circuit' });
  });

  it('TC01-5: 携带预留号（旧客户端）不直出，去掉预留号即直出', async () => {
    const { policy: reserved } = createHarness();
    await expect(
      reserved.match(directFacts({ hasReservation: true }))
    ).resolves.toMatchObject({ kind: 'no-match' });

    const { policy: plain } = createHarness();
    await expect(plain.match(directFacts({ hasReservation: false }))).resolves.toMatchObject({
      kind: 'short-circuit',
    });
  });

  it('TC01-6: 恰好 500 字符直出，501 字符不直出', async () => {
    const { policy: atLimit } = createHarness();
    await expect(
      atLimit.match(directFacts({ query: 'a'.repeat(500), currentMessage: userMessage('a'.repeat(500)) }))
    ).resolves.toMatchObject({ kind: 'short-circuit' });

    const { policy: overLimit } = createHarness();
    await expect(
      overLimit.match(
        directFacts({ query: 'b'.repeat(501), currentMessage: userMessage('b'.repeat(501)) })
      )
    ).resolves.toMatchObject({ kind: 'no-match' });
  });

  it('TC01-7: 当前问题携带附件不直出，去掉附件即直出', async () => {
    const { policy: withAttachment } = createHarness();
    await expect(
      withAttachment.match(
        directFacts({
          currentMessage: userMessage('如何申请退款？', [
            { type: 'image', imageUrl: 'data:image/png;base64,AAA' },
          ]),
        })
      )
    ).resolves.toMatchObject({ kind: 'no-match' });

    const { policy: withoutAttachment } = createHarness();
    await expect(withoutAttachment.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
    });
  });

  it('TC01-8: 无当前问题（末条非用户消息）不直出，改为末条用户消息即直出', async () => {
    const { policy: noCurrent } = createHarness();
    await expect(
      noCurrent.match(directFacts({ currentMessage: null }))
    ).resolves.toMatchObject({ kind: 'no-match' });

    const { policy: withCurrent } = createHarness();
    await expect(withCurrent.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
    });
  });

  it('TC01-9: 政策事实只含当前问题，历史消息不在匹配输入面内', async () => {
    // FaqMatchFacts 只携带 currentMessage（当前问题），历史消息序列不在政策事实面内；
    // 因此「历史消息曾含附件不影响当前问题独立匹配」（ADR-0055 §47）由契约结构保证：
    // 政策 module 无从读取历史消息，无法据其阻断。断言当前问题无附件时仍直出。
    const facts = directFacts({ currentMessage: userMessage('如何申请退款？') });
    expect(Object.keys(facts)).not.toContain('messages');
    expect(Object.keys(facts)).not.toContain('history');

    const { policy } = createHarness();
    await expect(policy.match(facts)).resolves.toMatchObject({ kind: 'short-circuit' });
  });
});

describe('TC02 决策矩阵 · context-injection 支与 agent 早退', () => {
  it('TC02-1: 0.78 注入权威口径，0.779 不注入', async () => {
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.78 })]),
    });
    await expect(policy.match(injectionFacts())).resolves.toMatchObject({
      kind: 'ground-truth',
    });

    const { policy: below } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.779 })]),
    });
    await expect(below.match(injectionFacts())).resolves.toMatchObject({ kind: 'no-match' });
  });

  it('TC02-2: 0.93 仍为 ground-truth 而非 short-circuit', async () => {
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.93 })]),
    });
    const decision = await policy.match(injectionFacts());
    expect(decision.kind).toBe('ground-truth');
    expect(decision.kind).not.toBe('short-circuit');
  });

  it('TC02-3: 显式选库只查该库，跨用户库拒绝且不查询候选', async () => {
    const validateKnowledgeBase = vi.fn(async () => true);
    const findCandidates = vi.fn(async () => [candidate()]);
    const { policy } = createHarness({ validateKnowledgeBase, findCandidates });
    await policy.match(injectionFacts({ knowledgeBaseId: 'kb-explicit' }));
    expect(validateKnowledgeBase).toHaveBeenCalledWith('user-1', 'kb-explicit');
    expect(findCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBaseIds: ['kb-explicit'] })
    );

    const deniedCandidates = vi.fn(async () => [candidate()]);
    const { policy: denied } = createHarness({
      validateKnowledgeBase: vi.fn(async () => false),
      findCandidates: deniedCandidates,
    });
    await expect(
      denied.match(injectionFacts({ knowledgeBaseId: 'kb-foreign' }))
    ).resolves.toMatchObject({ kind: 'no-match' });
    expect(deniedCandidates).not.toHaveBeenCalled();
  });

  it('TC02-4: agent 请求在 embedding 与候选查询之前早退', async () => {
    const embedQuery = vi.fn(async () => [1, 0]);
    const findCandidates = vi.fn(async () => [candidate()]);
    const { policy } = createHarness({ embedQuery, findCandidates });
    await expect(
      policy.match(directFacts({ agent: true }))
    ).resolves.toMatchObject({ kind: 'no-match' });
    expect(embedQuery).not.toHaveBeenCalled();
    expect(findCandidates).not.toHaveBeenCalled();
  });

  it('TC02-5: agent 早退不虚增命中计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({ incrementHitCount });
    await policy.match(directFacts({ agent: true }));
    expect(incrementHitCount).not.toHaveBeenCalled();
  });
});

describe('TC03 决策矩阵 · 选库、仲裁、计数与降级', () => {
  it('TC03-1: 未显式选库取最近更新的最多三个活跃库', async () => {
    const findCandidates = vi.fn(
      async (_input: {
        userId: string;
        knowledgeBaseIds: string[];
        queryVector: number[];
        limit: number;
      }) => [candidate()]
    );
    const { policy } = createHarness({
      findActiveKnowledgeBases: vi.fn(async () => [
        { id: 'kb-1', updatedAt: new Date('2026-01-01T00:00:00.000Z'), status: 'active' },
        { id: 'kb-2', updatedAt: new Date('2026-01-04T00:00:00.000Z'), status: 'active' },
        { id: 'kb-3', updatedAt: new Date('2026-01-03T00:00:00.000Z'), status: 'active' },
        { id: 'kb-4', updatedAt: new Date('2026-01-02T00:00:00.000Z'), status: 'active' },
      ]),
      findCandidates,
    });
    await policy.match(directFacts());
    const call = findCandidates.mock.calls[0]?.[0] as unknown as {
      knowledgeBaseIds: string[];
    };
    // 按 updatedAt 降序取前三：kb-2(01-04)、kb-3(01-03)、kb-4(01-02)，最旧的 kb-1(01-01) 被淘汰
    expect(call.knowledgeBaseIds).toEqual(['kb-2', 'kb-3', 'kb-4']);
  });

  it('TC03-2: 全局相似度最高者胜出，与知识库新旧无关', async () => {
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-old-high', similarity: 0.95, knowledgeBaseUpdatedAt: new Date('2026-01-01') }),
        candidate({ faqId: 'faq-new-low', similarity: 0.80, knowledgeBaseUpdatedAt: new Date('2026-01-05') }),
      ]),
    });
    await expect(policy.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-old-high' },
    });
  });

  it('TC03-3: 相似度与库更新时间相同时，稳定标识字典序较小者胜出', async () => {
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-b' }),
        candidate({ faqId: 'faq-a' }),
      ]),
    });
    await expect(policy.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-a' },
    });
  });

  it('TC03-4: 采用决策各计数一次，未命中不计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({ incrementHitCount });
    await policy.match(directFacts());
    expect(incrementHitCount).toHaveBeenCalledTimes(1);
    expect(incrementHitCount).toHaveBeenCalledWith('faq-1');

    const belowIncrement = vi.fn(async () => {});
    const { policy: below } = createHarness({
      incrementHitCount: belowIncrement,
      findCandidates: vi.fn(async () => [candidate({ similarity: 0.5 })]),
    });
    await below.match(directFacts());
    expect(belowIncrement).not.toHaveBeenCalled();
  });

  it('TC03-5: 同一请求两次采用分别计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({ incrementHitCount });
    await policy.match(directFacts());
    await policy.match(directFacts());
    expect(incrementHitCount).toHaveBeenCalledTimes(2);
  });

  it('TC03-6: 候选查询异常降级为未命中并告警，不计数', async () => {
    const warn = vi.fn();
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => {
        throw new Error('db down');
      }),
      warn,
      incrementHitCount,
    });
    await expect(policy.match(directFacts())).resolves.toMatchObject({
      kind: 'no-match',
      reason: 'lookup-failed',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(incrementHitCount).not.toHaveBeenCalled();

    const recovered = createHarness();
    await expect(recovered.policy.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
    });
  });

  it('TC03-7: 归属或活跃拒绝不走可降级告警路径', async () => {
    const warn = vi.fn();
    const { policy } = createHarness({
      validateKnowledgeBase: vi.fn(async () => false),
      warn,
    });
    await expect(
      policy.match(directFacts({ knowledgeBaseId: 'kb-foreign' }))
    ).resolves.toMatchObject({ kind: 'no-match' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('工单 07: reviewStatus 非 approved（如 pending_review）在直出与口径注入两条路径均被拦截且不计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({
          faqId: 'faq-pending',
          similarity: 0.99,
          reviewStatus: 'pending_review',
          reviewReason: '来源文档已删除，请复核后确认可独立使用或删除该条目',
        }),
      ]),
      incrementHitCount,
    });

    await expect(policy.match(directFacts())).resolves.toMatchObject({
      kind: 'no-match',
      reason: 'no-candidate',
    });
    await expect(policy.match(injectionFacts())).resolves.toMatchObject({
      kind: 'no-match',
      reason: 'no-candidate',
    });
    expect(incrementHitCount).not.toHaveBeenCalled();
  });

  it('工单 07: 缺省 reviewStatus（兼容存量调用方）或 approved 仍可正常匹配', async () => {
    const { policy: approvedPolicy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-approved', similarity: 0.95, reviewStatus: 'approved' }),
      ]),
    });
    await expect(approvedPolicy.match(directFacts())).resolves.toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-approved' },
    });
  });

  it('工单 16: 指定 documentId/documentVersion 与 explicitFilter 时拦截不符合资格的 FAQ 且不计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({
          faqId: 'faq-independent',
          similarity: 0.99,
          isIndependent: true,
          sourceDocumentId: null,
          sourceDocumentVersion: null,
        }),
        candidate({
          faqId: 'faq-wrong-ver',
          similarity: 0.97,
          isIndependent: false,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 1,
          sourceMetadataSnapshot: { tags: ['财务'], metadata: { year: 2026 } },
        }),
        candidate({
          faqId: 'faq-wrong-year',
          similarity: 0.96,
          isIndependent: false,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 2,
          sourceMetadataSnapshot: { tags: ['财务'], metadata: { year: 2025 } },
        }),
        candidate({
          faqId: 'faq-ok',
          similarity: 0.93,
          isIndependent: false,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 2,
          sourceMetadataSnapshot: { tags: ['财务', '2026'], metadata: { year: 2026 } },
        }),
      ]),
      incrementHitCount,
    });

    const decision = await policy.match({
      ...directFacts(),
      documentId: 'doc-1',
      documentVersion: 2,
      explicitFilter: { year: 2026, tags: ['财务'] },
    } as FaqMatchFacts);

    expect(decision).toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-ok' },
    });
    expect(incrementHitCount).toHaveBeenCalledTimes(1);
    expect(incrementHitCount).toHaveBeenCalledWith('faq-ok');
  });

  it('工单 16: 存在冲突同题合格候选时暂停直出，并在口径注入中保留全部冲突候选；recordHit=false 不计数', async () => {
    const incrementHitCount = vi.fn(async () => {});
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-7d', question: '退款期限？', answer: '7 天内', similarity: 0.96 }),
        candidate({ faqId: 'faq-14d', question: '退款期限？', answer: '14 天内', similarity: 0.94 }),
      ]),
      incrementHitCount,
    });

    const directDecision = await policy.match(directFacts());
    expect(directDecision).toMatchObject({
      kind: 'no-match',
      reason: 'competing-conflict',
    });
    expect((directDecision as { competingFaqs?: Array<{ faqId: string }> }).competingFaqs?.map((f) => f.faqId)).toEqual([
      'faq-7d',
      'faq-14d',
    ]);
    expect(incrementHitCount).not.toHaveBeenCalled();

    const injectionDecision = await policy.match({
      ...injectionFacts(),
      recordHit: false,
    } as FaqMatchFacts);
    expect(injectionDecision).toMatchObject({
      kind: 'ground-truth',
      faq: { faqId: 'faq-7d' },
    });
    expect((injectionDecision as { competingFaqs?: Array<{ faqId: string }> }).competingFaqs?.map((f) => f.faqId)).toEqual([
      'faq-7d',
      'faq-14d',
    ]);
    expect(incrementHitCount).not.toHaveBeenCalled();
  });

  it('工单 18: 冲突候选可按适用对象或取代关系消解时仅采用胜出者并仅对其计数；无法消解时附带 conflictSummary', async () => {
    const resolvedInc = vi.fn(async () => {});
    const { policy: resolvedPolicy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({
          faqId: 'faq-personal',
          question: '个人客户退款时效？',
          answer: '个人客户 1 个工作日到账。',
          similarity: 0.98,
        }),
        candidate({
          faqId: 'faq-enterprise',
          question: '企业客户退款时效？',
          answer: '企业客户 7 个工作日到账。',
          similarity: 0.92,
        }),
      ]),
      incrementHitCount: resolvedInc,
    });

    const resolved = await resolvedPolicy.match(directFacts({ query: '企业客户退款几天到账？' }));
    expect(resolved).toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-enterprise' },
    });
    expect(resolvedInc).toHaveBeenCalledTimes(1);
    expect(resolvedInc).toHaveBeenCalledWith('faq-enterprise');

    const unresolvedInc = vi.fn(async () => {});
    const { policy: unresolvedPolicy } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-a', question: '远程补贴多少？', answer: '每月 300 元。', similarity: 0.99 }),
        candidate({ faqId: 'faq-b', question: '远程补贴标准？', answer: '每月 500 元。', similarity: 0.92 }),
      ]),
      incrementHitCount: unresolvedInc,
    });

    const unresolved = await unresolvedPolicy.match(directFacts({ query: '远程补贴多少？' }));
    expect(unresolved.kind).toBe('no-match');
    if (unresolved.kind === 'no-match') {
      expect(unresolved.reason).toBe('competing-conflict');
      expect(unresolved.conflictSummary?.status).toBe('unresolved');
      expect(unresolved.conflictSummary?.followUpQuestions.length).toBeGreaterThan(0);
    }
    expect(unresolvedInc).not.toHaveBeenCalled();
  });

  it('过滤跨用户与非允许库候选；缺省 isIndependent 且绑定来源文档时按非独立 FAQ 匹配', async () => {
    const inc = vi.fn(async () => {});
    const { policy } = createHarness({
      findCandidates: vi.fn(async () => [
        // 跨用户但库与来源文档相同 -> 必须跳过
        candidate({
          faqId: 'faq-wrong-user',
          userId: 'other-user',
          similarity: 0.99,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 1,
        }),
        // 用户与来源文档相同但非允许库 -> 必须跳过
        candidate({
          faqId: 'faq-wrong-kb',
          knowledgeBaseId: 'kb-forbidden',
          similarity: 0.98,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 1,
        }),
        // 缺省 isIndependent 且带来源文档 -> 必须匹配 documentId
        candidate({
          faqId: 'faq-bound-default',
          similarity: 0.95,
          isIndependent: undefined,
          sourceDocumentId: 'doc-1',
          sourceDocumentVersion: 1,
        }),
      ]),
      incrementHitCount: inc,
    });

    const decision = await policy.match({
      ...directFacts(),
      documentId: 'doc-1',
      documentVersion: 1,
    });
    expect(decision).toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-bound-default' },
    });
    expect(inc).toHaveBeenCalledTimes(1);
    expect(inc).toHaveBeenCalledWith('faq-bound-default');

    // 无候选且无被跳过 FAQ 时，返回对象不应包含 skippedFaqs 字段
    const { policy: emptyPolicy } = createHarness({
      findActiveKnowledgeBases: vi.fn(async () => [KB_A]),
      findCandidates: vi.fn(async () => []),
    });
    const emptyDecision = await emptyPolicy.match(directFacts());
    expect(emptyDecision.kind).toBe('no-match');
    expect('skippedFaqs' in emptyDecision).toBe(false);
    expect('queriedKnowledgeBases' in emptyDecision).toBe(true);

    // 全部候选低于阈值且无被跳过 FAQ 时，below-threshold 返回对象不应包含 skippedFaqs 键
    const { policy: belowPolicy } = createHarness({
      findActiveKnowledgeBases: vi.fn(async () => [KB_A]),
      findCandidates: vi.fn(async () => [candidate({ faqId: 'faq-low', similarity: 0.4 })]),
    });
    const belowDecision = await belowPolicy.match(directFacts());
    expect(belowDecision.kind).toBe('no-match');
    if (belowDecision.kind === 'no-match') {
      expect(belowDecision.reason).toBe('below-threshold');
    }
    expect('skippedFaqs' in belowDecision).toBe(false);
  });

  it('F4: 口径注入形态（默认未关闭 recordHit）遇未决冲突时绝不递增 hitCount，且按需附带 skippedFaqs', async () => {
    const incNoSkipped = vi.fn(async () => {});
    const { policy: policyNoSkipped } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-7d', question: '退款期限？', answer: '7 天内', similarity: 0.96 }),
        candidate({ faqId: 'faq-14d', question: '退款期限？', answer: '14 天内', similarity: 0.94 }),
      ]),
      incrementHitCount: incNoSkipped,
    });

    const decisionNoSkipped = await policyNoSkipped.match(injectionFacts());
    expect(decisionNoSkipped.kind).toBe('ground-truth');
    if (decisionNoSkipped.kind === 'ground-truth') {
      expect(decisionNoSkipped.faq.faqId).toBe('faq-7d');
      expect(decisionNoSkipped.competingFaqs?.map((f) => f.faqId)).toEqual(['faq-7d', 'faq-14d']);
      expect(decisionNoSkipped.conflictSummary?.status).toBe('unresolved');
      expect('skippedFaqs' in decisionNoSkipped).toBe(false);
    }
    expect(incNoSkipped).not.toHaveBeenCalled();

    const incWithSkipped = vi.fn(async () => {});
    const { policy: policyWithSkipped } = createHarness({
      findCandidates: vi.fn(async () => [
        candidate({ faqId: 'faq-7d', question: '退款期限？', answer: '7 天内', similarity: 0.96 }),
        candidate({ faqId: 'faq-14d', question: '退款期限？', answer: '14 天内', similarity: 0.94 }),
        candidate({ faqId: 'faq-disabled', question: '退款期限？', answer: '已停用', similarity: 0.99, enabled: false }),
      ]),
      incrementHitCount: incWithSkipped,
    });

    const decisionWithSkipped = await policyWithSkipped.match(injectionFacts());
    expect(decisionWithSkipped.kind).toBe('ground-truth');
    if (decisionWithSkipped.kind === 'ground-truth') {
      expect(decisionWithSkipped.skippedFaqs).toHaveLength(1);
    }
    expect(incWithSkipped).not.toHaveBeenCalled();

    // 非冲突单命中路径下显式传 recordHit: false 时同样不得递增 hitCount（杀 line 335 false->true 变异）
    const incDisabled = vi.fn(async () => {});
    const { policy: policySingle } = createHarness({
      findCandidates: vi.fn(async () => [candidate({ faqId: 'faq-single', similarity: 0.96 })]),
      incrementHitCount: incDisabled,
    });
    const noHitDecision = await policySingle.match({
      ...directFacts(),
      recordHit: false,
    });
    expect(noHitDecision).toMatchObject({
      kind: 'short-circuit',
      faq: { faqId: 'faq-single' },
    });
    expect(incDisabled).not.toHaveBeenCalled();
  });
});

describe('FAQ 匹配向量调用计数 hook（US-5）', () => {
  it('实际调用向量函数前触发 onEmbedQuery；未走到向量化提前返回时不触发', async () => {
    const { policy } = createHarness();
    const onEmbedQuery = vi.fn();

    await policy.match(injectionFacts(), { hooks: { onEmbedQuery } });
    expect(onEmbedQuery).toHaveBeenCalledTimes(1);

    // 直出形态资格不合格提前返回（agent-ineligible）不触发向量调用
    onEmbedQuery.mockClear();
    await policy.match(directFacts({ agent: true }), { hooks: { onEmbedQuery } });
    expect(onEmbedQuery).not.toHaveBeenCalled();
  });
});
