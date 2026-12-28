/**
 * 历史来源凭据与入模核验单元测试（工单 06 / ADR-0106）
 *
 * 覆盖：
 * 1. HMAC 签发与验签（正常、篡改正文、篡改模式、跨用户、跨会话、错配 messageId）；
 * 2. no_kb 验签通过正常放行；
 * 3. kb_grounded / derived 来源全部 available → 放行并注入「此前对话提到，本轮未核实」系统准则；
 * 4. 任一来源 deleted 或 unauthorized_or_missing → 入模前拦截该条及下游派生改写；
 * 5. 无有效凭据但有查库痕迹（hasKnowledgeTrace 或 DB 依赖记录）→ 拦截并归类 unverifiable / invalidated；
 * 6. 客户端删掉 sourceProof 且删掉 hasKnowledgeTrace 但 DB 存在依赖 → 仍被服务端拦截；
 * 7. 无查库痕迹且无 DB 依赖的存量普通历史 → 按原规则保留。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE,
  auditHistoryForModelPrompt,
  signHistorySourceProof,
  verifyHistorySourceProof,
} from './history-provenance';

const mockEvaluateAvailability = vi.fn();
const mockEvaluateDependencies = vi.fn();

vi.mock('@repo/db', () => ({
  prisma: {},
  evaluateKnowledgeSourceAvailability: (...args: unknown[]) => mockEvaluateAvailability(...args),
  evaluateConsumerSourceDependencies: (...args: unknown[]) => mockEvaluateDependencies(...args),
}));

describe('history-provenance 历史来源凭据签发与核验', () => {
  const userId = 'user-1';
  const conversationId = 'conv-1';

  beforeEach(() => {
    vi.clearAllMocks();
    mockEvaluateAvailability.mockResolvedValue('available');
    mockEvaluateDependencies.mockResolvedValue({
      hasDependencies: false,
      hasDeletedSource: false,
      hasArchivedSource: false,
      hasVersionChangedSource: false,
      items: [],
    });
  });

  it('HMAC 签发与验签绑定用户、会话、消息 ID 与正文哈希', () => {
    const proof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-1',
      content: '根据《制度A》，报销上限为 500 元。',
      mode: 'kb_grounded',
      sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2 }],
    });

    expect(
      verifyHistorySourceProof({
        userId,
        conversationId,
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 500 元。',
        proof,
      })
    ).toBe(true);

    // 篡改正文
    expect(
      verifyHistorySourceProof({
        userId,
        conversationId,
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 5000 元。',
        proof,
      })
    ).toBe(false);

    // 跨用户
    expect(
      verifyHistorySourceProof({
        userId: 'user-2',
        conversationId,
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 500 元。',
        proof,
      })
    ).toBe(false);

    // 跨会话
    expect(
      verifyHistorySourceProof({
        userId,
        conversationId: 'conv-2',
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 500 元。',
        proof,
      })
    ).toBe(false);

    // 篡改 mode
    expect(
      verifyHistorySourceProof({
        userId,
        conversationId,
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 500 元。',
        proof: { ...proof, mode: 'no_kb' },
      })
    ).toBe(false);

    // 篡改 sources
    expect(
      verifyHistorySourceProof({
        userId,
        conversationId,
        messageId: 'msg-1',
        content: '根据《制度A》，报销上限为 500 元。',
        proof: { ...proof, sources: [] },
      })
    ).toBe(false);
  });

  it('no_kb 凭据验签通过正常放行且不注入历史陈述准则', async () => {
    const content = '你好，请问有什么需要帮助？';
    const proof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-no-kb',
      content,
      mode: 'no_kb',
    });

    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '你好' },
        { role: 'assistant', content, messageId: 'msg-no-kb', sourceProof: proof },
        { role: 'user', content: '继续' },
      ],
    });

    expect(result.blockedCount).toBe(0);
    expect(result.hasHistoricalStatements).toBe(false);
    expect(result.systemDirective).toBeUndefined();
    expect(result.messages).toHaveLength(3);
    expect(mockEvaluateAvailability).not.toHaveBeenCalled();
  });

  it('验签失败或被篡改的历史消息在入模前被拦截', async () => {
    const proof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-tampered',
      content: '原始内容',
      mode: 'no_kb',
    });

    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '问' },
        { role: 'assistant', content: '被改写的内容', messageId: 'msg-tampered', sourceProof: proof },
        { role: 'user', content: '追问' },
      ],
    });

    expect(result.blockedCount).toBe(1);
    expect(result.invalidatedMessageIds).toContain('msg-tampered');
    expect(result.messages.some((m) => m.content === '被改写的内容')).toBe(false);
  });

  it('kb_grounded 全部来源 available 时放行并注入「此前对话提到，本轮未核实」系统准则', async () => {
    const content = '此前资料提到上限 500 元。';
    const proof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-kb-ok',
      content,
      mode: 'kb_grounded',
      sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 1 }],
    });

    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '报销上限' },
        { role: 'assistant', content, messageId: 'msg-kb-ok', sourceProof: proof },
        { role: 'user', content: '重复一遍' },
      ],
    });

    expect(result.blockedCount).toBe(0);
    expect(result.hasHistoricalStatements).toBe(true);
    expect(result.historicalMessageIds).toEqual(['msg-kb-ok']);
    expect(result.systemDirective).toBe(HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE);
    expect(result.systemDirective).toContain('此前对话提到，本轮未核实');
    expect(result.messages[0]).toEqual({
      role: 'system',
      content: HISTORICAL_STATEMENT_SYSTEM_DIRECTIVE,
    });
    expect(result.messages.some((m) => m.content === content)).toBe(true);
  });

  it('来源已删除或失权时拦截原回答及下游派生改写', async () => {
    const origContent = '根据资料 A，审批时限为 2 天。';
    const origProof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-orig',
      content: origContent,
      mode: 'kb_grounded',
      sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-A', documentVersion: 1 }],
    });
    const derivedContent = '公告：审批时限为 2 天。';
    const derivedProof = signHistorySourceProof({
      userId,
      conversationId,
      messageId: 'msg-derived',
      content: derivedContent,
      mode: 'derived',
      sources: [],
      derivedFromMessageIds: ['msg-orig'],
    });

    mockEvaluateAvailability.mockImplementation(async (params: { documentId?: string }) => {
      if (params.documentId === 'doc-A') return 'deleted';
      return 'available';
    });

    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '审批时限多久？' },
        { role: 'assistant', content: origContent, messageId: 'msg-orig', sourceProof: origProof },
        { role: 'user', content: '本轮不查，改写成公告' },
        {
          role: 'assistant',
          content: derivedContent,
          messageId: 'msg-derived',
          sourceProof: derivedProof,
        },
        { role: 'user', content: '再总结一次' },
      ],
    });

    expect(result.blockedCount).toBe(2);
    expect(result.invalidatedMessageIds).toEqual(expect.arrayContaining(['msg-orig', 'msg-derived']));
    expect(result.messages.some((m) => m.content === origContent)).toBe(false);
    expect(result.messages.some((m) => m.content === derivedContent)).toBe(false);
    expect(result.hasHistoricalStatements).toBe(false);
  });

  it('无有效凭据但有 hasKnowledgeTrace 时拦截并归类 unverifiable', async () => {
    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '查制度' },
        { role: 'assistant', content: '旧归档回答', hasKnowledgeTrace: true },
        { role: 'user', content: '继续' },
      ],
    });

    expect(result.blockedCount).toBe(1);
    expect(result.entries[1]?.status).toBe('unverifiable');
    expect(result.messages.some((m) => m.content === '旧归档回答')).toBe(false);
  });

  it('客户端剥离 sourceProof 与 hasKnowledgeTrace 但 DB 存在已删依赖时仍拦截', async () => {
    mockEvaluateDependencies.mockImplementation(
      async (params: { consumerId: string; consumerType: string }) => {
        if (params.consumerId === 'msg-stripped' && params.consumerType === 'chat_message') {
          return {
            hasDependencies: true,
            hasDeletedSource: true,
            hasArchivedSource: false,
            hasVersionChangedSource: false,
            items: [],
          };
        }
        return {
          hasDependencies: false,
          hasDeletedSource: false,
          hasArchivedSource: false,
          hasVersionChangedSource: false,
          items: [],
        };
      }
    );

    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '问' },
        { role: 'assistant', content: '被客户端剥离凭据的回答', messageId: 'msg-stripped' },
        { role: 'user', content: '再问' },
      ],
    });

    expect(result.blockedCount).toBe(1);
    expect(result.invalidatedMessageIds).toContain('msg-stripped');
    expect(result.messages.some((m) => m.content === '被客户端剥离凭据的回答')).toBe(false);
  });

  it('无查库痕迹且无 DB 依赖的存量普通历史按原规则保留', async () => {
    const result = await auditHistoryForModelPrompt({
      userId,
      conversationId,
      messages: [
        { role: 'user', content: '帮我写诗' },
        { role: 'assistant', content: '床前明月光，疑是地上霜。' },
        { role: 'user', content: '写下一句' },
      ],
    });

    expect(result.blockedCount).toBe(0);
    expect(result.hasHistoricalStatements).toBe(false);
    expect(result.messages).toHaveLength(3);
  });
});
