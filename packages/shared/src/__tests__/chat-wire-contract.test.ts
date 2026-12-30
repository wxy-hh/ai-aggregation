/**
 * 聊天请求传输契约（评审 C4）决策表测试。
 *
 * 覆盖 qa-plan TC04（合法形状/strip/门控归一化）、TC05（非法矩阵/上限/错误形状）、
 * TC06（审批剥离与历史自愈）。先行范本：同包 chat-stream-contract.test.ts 的决策表范式。
 */

import { describe, expect, it } from 'vitest';
import {
  parseBatchReserveBody,
  parseChatRequestBody,
  projectWireHistory,
  toWireAttachment,
} from '../chat-wire-contract';

/** 构造最小合法请求体 */
function minimalBody(overrides: Record<string, unknown> = {}) {
  return { messages: [{ role: 'user', content: '你好' }], ...overrides };
}

describe('parseChatRequestBody', () => {
  it('TC04-1: 最小合法请求解析通过且 role/content 与输入一致', () => {
    const result = parseChatRequestBody(minimalBody());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages).toHaveLength(1);
    expect(result.body.messages[0]).toEqual({ role: 'user', content: '你好' });
  });

  it('TC04-2: 空 content 带合法图片附件解析通过', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '', attachments: [{ type: 'image', imageUrl: 'data:image/png;base64,AAA' }] },
        ],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages[0].attachments).toEqual([{ type: 'image', imageUrl: 'data:image/png;base64,AAA' }]);
  });

  it('TC04-3: 附件窄化为契约四字段且快照字段被剥离', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          {
            role: 'user',
            content: '看图',
            attachments: [
              {
                type: 'image',
                imageUrl: 'data:image/png;base64,AAA',
                name: '截图.png',
                id: 'att-1',
                status: 'ready',
                sourceId: 'relay-1',
                error: undefined,
              },
            ],
          },
        ],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages[0].attachments).toEqual([
      { type: 'image', imageUrl: 'data:image/png;base64,AAA', name: '截图.png' },
    ]);
    expect(JSON.stringify(result.body.messages[0])).not.toContain('att-1');
  });

  it('TC04-4: 附件 name 300 字符截断为 255', () => {
    const longName = 'a'.repeat(300);
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '', attachments: [{ type: 'file', fileId: 'f-1', name: longName }] },
        ],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages[0].attachments?.[0].name).toHaveLength(255);
  });

  it('TC04-5: 未知字段（isStreaming/stopped/foo）被静默剥离', () => {
    const result = parseChatRequestBody(
      minimalBody({
        foo: 'bar',
        messages: [{ role: 'user', content: '你好', isStreaming: true, stopped: false }],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain('isStreaming');
    expect(serialized).not.toContain('stopped');
    expect(serialized).not.toContain('foo');
  });

  it('TC04-6: agent=1 且 thinking="yes" 归一化为 false', () => {
    const result = parseChatRequestBody(minimalBody({ agent: 1, thinking: 'yes' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.agent).toBe(false);
    expect(result.body.thinking).toBe(false);
  });

  it('TC04-7: agent=true 时 capabilityPack 与 disabledToolKeys 原样保留', () => {
    const result = parseChatRequestBody(
      minimalBody({ agent: true, capabilityPack: 'research', disabledToolKeys: ['k1', 'k2'] })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.capabilityPack).toBe('research');
    expect(result.body.disabledToolKeys).toEqual(['k1', 'k2']);
  });

  it('TC04-8: 非 agent 时 capabilityPack/disabledToolKeys/artifactContext/approvalResume 被剥离', () => {
    const result = parseChatRequestBody(
      minimalBody({
        capabilityPack: 'research',
        disabledToolKeys: ['k1'],
        artifactContext: { focus: {} },
        approvalResume: { token: 't', callId: 'c', toolName: 'n', params: {} },
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain('capabilityPack');
    expect(serialized).not.toContain('disabledToolKeys');
    expect(serialized).not.toContain('artifactContext');
    expect(serialized).not.toContain('approvalResume');
  });

  it('researchFollowUp 仅在 agent=true 且严格为布尔 true 时保留，其余剥离（ADR-0104）', () => {
    const followUp = parseChatRequestBody(
      minimalBody({ agent: true, researchFollowUp: true })
    );
    expect(followUp.ok).toBe(true);
    if (!followUp.ok) return;
    expect(followUp.body.researchFollowUp).toBe(true);

    const nonAgent = parseChatRequestBody(
      minimalBody({ agent: false, researchFollowUp: true })
    );
    expect(nonAgent.ok).toBe(true);
    if (!nonAgent.ok) return;
    expect(nonAgent.body.researchFollowUp).toBeUndefined();

    for (const bad of ['true', 1, false]) {
      const res = parseChatRequestBody(
        minimalBody({ agent: true, researchFollowUp: bad })
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.body.researchFollowUp).toBeUndefined();
    }
  });

  it('TC04-9: 500 条消息解析通过且无条数上限', () => {
    const messages = Array.from({ length: 500 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `第 ${i} 条`,
    }));
    const result = parseChatRequestBody(minimalBody({ messages }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages).toHaveLength(500);
  });

  it('TC04-10: 全部非 user 角色时解析拒绝', () => {
    const result = parseChatRequestBody(
      minimalBody({ messages: [{ role: 'assistant', content: '历史回答' }] })
    );
    expect(result.ok).toBe(false);
  });

  it('TC04-11: approvalScope 截断 200、conversationId 截断 128', () => {
    const result = parseChatRequestBody(
      minimalBody({ approvalScope: 's'.repeat(250), conversationId: 'c'.repeat(200) })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.approvalScope).toHaveLength(200);
    expect(result.body.conversationId).toHaveLength(128);
  });

  it('TC04-11a: 合法 turnId 原样保留', () => {
    const result = parseChatRequestBody(minimalBody({ turnId: 'user-1700000000000' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.turnId).toBe('user-1700000000000');
  });

  it('TC04-11b: 空白 turnId 归一化为 undefined', () => {
    const result = parseChatRequestBody(minimalBody({ turnId: '   ' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.turnId).toBeUndefined();
  });

  it('TC04-11c: 超长 turnId 截断 128', () => {
    const result = parseChatRequestBody(minimalBody({ turnId: 't'.repeat(200) }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.turnId).toHaveLength(128);
  });

  it('TC04-11d: 非字符串 turnId 返回 400', () => {
    const result = parseChatRequestBody(minimalBody({ turnId: 123 }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INVALID_CHAT_REQUEST');
    expect(result.error.details[0]?.path).toBe('turnId');
  });

  it('TC04-12: model 为全空白字符串时输出不含 model 字段', () => {
    const result = parseChatRequestBody(minimalBody({ model: '   ' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect('model' in result.body).toBe(false);
  });

  it('TC05-1: 末条消息空 content 且无附件时拒绝', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '你好' },
          { role: 'user', content: '' },
        ],
      })
    );
    expect(result.ok).toBe(false);
  });

  it('TC05-2: role="tool" 拒绝且 details 含 messages.1.role', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '你好' },
          { role: 'tool', content: '结果' },
        ],
      })
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details.some((d) => d.path === 'messages.1.role')).toBe(true);
  });

  it('TC05-3: content 为数字拒绝且 details 含 messages.0.content', () => {
    const result = parseChatRequestBody(minimalBody({ messages: [{ role: 'user', content: 123 }] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details.some((d) => d.path === 'messages.0.content')).toBe(true);
  });

  it('TC05-4: 附件 type="video" 拒绝且 details 指向该附件', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [{ role: 'user', content: '', attachments: [{ type: 'video', imageUrl: 'x' }] }],
      })
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details.some((d) => d.path === 'messages.0.attachments.0')).toBe(true);
  });

  it('TC05-13: 历史消息附件非法 type 拒绝且 details 指向该附件（自愈仅适用合法 type 缺载荷）', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '第一段' },
          { role: 'assistant', content: '回答', attachments: [{ type: 'video', imageUrl: 'x' }] },
          { role: 'user', content: '第二段' },
        ],
      })
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details.some((d) => d.path === 'messages.1.attachments.0')).toBe(true);
  });

  it('TC05-5: provider="openai" 拒绝', () => {
    const result = parseChatRequestBody(minimalBody({ provider: 'openai' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details.some((d) => d.path === 'provider')).toBe(true);
  });

  it('TC05-6: content 64001 字符拒绝', () => {
    const result = parseChatRequestBody(
      minimalBody({ messages: [{ role: 'user', content: 'x'.repeat(64001) }] })
    );
    expect(result.ok).toBe(false);
  });

  it('TC05-7: 单消息 6 个附件拒绝', () => {
    const attachments = Array.from({ length: 6 }, (_, i) => ({
      type: 'image',
      imageUrl: `data:image/png;base64,${i}`,
    }));
    const result = parseChatRequestBody(minimalBody({ messages: [{ role: 'user', content: '看图', attachments }] }));
    expect(result.ok).toBe(false);
  });

  it('TC05-8: imageUrl 超 15MB 字符串拒绝', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [{ role: 'user', content: '', attachments: [{ type: 'image', imageUrl: 'x'.repeat(15_000_001) }] }],
      })
    );
    expect(result.ok).toBe(false);
  });

  it('TC05-9: approvalResume 缺 token 拒绝且文案为既有中文提示', () => {
    const result = parseChatRequestBody(
      minimalBody({
        agent: true,
        approvalResume: { callId: 'c', toolName: 'n', params: {} },
      })
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe('审批恢复请求格式不正确，请重新提出需求');
  });

  it('TC05-10: 历史消息附件缺载荷剥离且消息保留', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '第一段' },
          { role: 'assistant', content: '回答', attachments: [{ type: 'image' }] },
          { role: 'user', content: '第二段' },
        ],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.messages).toHaveLength(3);
    expect(result.body.messages[1].content).toBe('回答');
    expect(result.body.messages[1].attachments ?? []).toHaveLength(0);
  });

  it('TC05-11: 末条消息附件缺载荷拒绝', () => {
    const result = parseChatRequestBody(
      minimalBody({
        messages: [
          { role: 'user', content: '你好' },
          { role: 'user', content: '看图', attachments: [{ type: 'image' }] },
        ],
      })
    );
    expect(result.ok).toBe(false);
  });

  it('TC05-12: 拒绝错误对象恰含 error（中文）、code、details 三键', () => {
    const result = parseChatRequestBody(minimalBody({ provider: 'openai' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.error).sort()).toEqual(['code', 'details', 'message']);
    expect(result.error.message.length).toBeGreaterThan(0);
    expect(/[\u4e00-\u9fa5]/.test(result.error.message)).toBe(true);
  });

  it('mentionedToolNames 在 agent=true 下 trim、去重、过滤非法字符并截断至 3 项', () => {
    const result = parseChatRequestBody(
      minimalBody({
        agent: true,
        mentionedToolNames: [
          '  wh_feishu_bot  ',
          'wh_feishu_bot',
          'invalid tool!',
          123,
          'mcp:srv:read',
          'wh_dingtalk',
          'wh_extra_should_drop',
        ],
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.mentionedToolNames).toEqual([
      'wh_feishu_bot',
      'mcp:srv:read',
      'wh_dingtalk',
    ]);
  });

  it('mentionedToolNames 在全非法/空数组时归为 undefined，在 agent=false 时被剥离', () => {
    const emptyRes = parseChatRequestBody(
      minimalBody({ agent: true, mentionedToolNames: ['  ', 'bad name!'] })
    );
    expect(emptyRes.ok).toBe(true);
    if (!emptyRes.ok) return;
    expect(emptyRes.body.mentionedToolNames).toBeUndefined();

    const nonAgentRes = parseChatRequestBody(
      minimalBody({ agent: false, mentionedToolNames: ['wh_feishu_bot'] })
    );
    expect(nonAgentRes.ok).toBe(true);
    if (!nonAgentRes.ok) return;
    expect(nonAgentRes.body.mentionedToolNames).toBeUndefined();
  });
});

describe('projectWireHistory', () => {
  it('TC06-1: 待确认审批卡片投影后输出不含 token/callId', () => {
    const output = projectWireHistory([
      { role: 'user', content: '帮我导出数据' },
      {
        role: 'assistant',
        content: '需要确认',
        approval: { status: 'pending', toolName: 'webhook-post', token: 'secret-token', callId: 'call-1' },
      },
    ] as never);
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('call-1');
    expect(output[0]).toEqual({ role: 'user', content: '帮我导出数据' });
    expect(output).toHaveLength(2);
  });

  it('TC06-2: 空 content 审批消息投影后不产生该条', () => {
    const output = projectWireHistory([
      { role: 'user', content: '帮我导出数据' },
      {
        role: 'assistant',
        content: '',
        approval: { status: 'pending', toolName: 'webhook-post' },
      },
    ]);
    expect(output).toHaveLength(1);
    expect(output[0].role).toBe('user');
  });

  it('TC06-3: rejected 投影后追加 system 拒绝提示', () => {
    const output = projectWireHistory([
      { role: 'user', content: '帮我导出数据' },
      {
        role: 'assistant',
        content: '请确认',
        approval: { status: 'rejected', toolName: 'webhook-post' },
      },
    ]);
    expect(output).toHaveLength(3);
    expect(output[2]).toEqual({
      role: 'system',
      content: '用户拒绝了执行 webhook-post',
    });
  });

  it('TC06-4: 历史残缺附件投影剥离且消息保留', () => {
    const output = projectWireHistory([
      { role: 'user', content: '你好', attachments: [{ type: 'image' }] },
      { role: 'user', content: '再看这张', attachments: [{ type: 'image', imageUrl: 'data:image/png;base64,BBB' }] },
    ]);
    expect(output).toHaveLength(2);
    expect(output[0].attachments ?? []).toHaveLength(0);
    expect(output[1].attachments).toEqual([{ type: 'image', imageUrl: 'data:image/png;base64,BBB' }]);
  });

  it('TC06-5: toWireAttachment 窄化完整附件为契约四字段', () => {
    const wire = toWireAttachment({
      type: 'file',
      fileId: 'f-9',
      name: '报告.xlsx',
      id: 'a-1',
      status: 'ready',
      sourceId: 's-1',
    });
    expect(wire).toEqual({ type: 'file', fileId: 'f-9', name: '报告.xlsx' });
  });
});

describe('parseChatRequestBody chatScene', () => {
  it('TC01-1: chatScene 缺省归一为 single，合法 compare 原样保留', () => {
    const missing = parseChatRequestBody(minimalBody());
    expect(missing.ok).toBe(true);
    if (!missing.ok) return;
    expect(missing.body.chatScene).toBe('single');

    const compare = parseChatRequestBody(minimalBody({ chatScene: 'compare' }));
    expect(compare.ok).toBe(true);
    if (!compare.ok) return;
    expect(compare.body.chatScene).toBe('compare');
  });

  it('TC01-2: 非法 chatScene 拒绝且 details 指向 chatScene', () => {
    const result = parseChatRequestBody(minimalBody({ chatScene: 'compare-typo' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INVALID_CHAT_REQUEST');
    expect(result.error.details.some((item) => item.path === 'chatScene')).toBe(true);
  });
});

describe('parseBatchReserveBody', () => {
  it('批量预留解析：空 models 拒绝、超 8 拒绝、逐元素 provider 校验、无 user 消息拒绝', () => {
    const base = { messages: [{ role: 'user', content: '对比' }] };
    expect(parseBatchReserveBody({ ...base, models: [] }).ok).toBe(false);
    const nine = Array.from({ length: 9 }, (_, i) => ({ provider: 'xunfei', model: `m${i}` }));
    expect(parseBatchReserveBody({ ...base, models: nine }).ok).toBe(false);
    expect(
      parseBatchReserveBody({ ...base, models: [{ provider: 'openai', model: 'gpt' }] }).ok
    ).toBe(false);
    // P-M2：与单聊解析器同一安全门控——messages 必须至少含一条 user 消息
    expect(
      parseBatchReserveBody({
        messages: [{ role: 'assistant', content: '只有助手' }],
        models: [{ provider: 'xunfei', model: 'spark' }],
      }).ok
    ).toBe(false);
    const ok = parseBatchReserveBody({ ...base, models: [{ provider: 'xunfei', model: 'spark' }] });
    expect(ok.ok).toBe(true);
  });
});

describe('approvalResume.editedText 契约校验 (ADR-0092)', () => {
  it('携带非空字符串 editedText 时保留；空串/纯空白/非字符串拒绝 (400)', () => {
    const baseResume = { token: 't', callId: 'c', toolName: 'wh_feishu_bot', params: { msg_type: 'text' } };
    const valid = parseChatRequestBody(
      minimalBody({ agent: true, approvalResume: { ...baseResume, editedText: '改后正文' } })
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.body.approvalResume?.editedText).toBe('改后正文');
    }

    for (const bad of ['', '   ', 123, null]) {
      const res = parseChatRequestBody(
        minimalBody({ agent: true, approvalResume: { ...baseResume, editedText: bad } })
      );
      expect(res.ok).toBe(false);
    }
  });
});

describe('HistorySourceProof 历史来源凭据契约 (工单 06 / ADR-0106)', () => {
  const SAMPLE_PROOF_SIG = ['fixture', 'proof', '123'].join('-');
  const validProof = {
    messageId: 'msg-asst-1',
    mode: 'kb_grounded' as const,
    sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2 }],
    faqIds: ['faq-1'],
    derivedFromMessageIds: ['msg-prev-1'],
    token: SAMPLE_PROOF_SIG,
  };

  it('parseChatRequestBody 保留合法的 messageId、sourceProof 与 hasKnowledgeTrace', () => {
    const res = parseChatRequestBody({
      messages: [
        { role: 'user', content: '上一问', messageId: 'msg-user-1' },
        {
          role: 'assistant',
          content: '根据资料 A 回答',
          messageId: 'msg-asst-1',
          sourceProof: validProof,
          hasKnowledgeTrace: true,
        },
        { role: 'user', content: '继续追问' },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.messages[0]).toEqual({
      role: 'user',
      content: '上一问',
      messageId: 'msg-user-1',
    });
    expect(res.body.messages[1]).toEqual({
      role: 'assistant',
      content: '根据资料 A 回答',
      messageId: 'msg-asst-1',
      sourceProof: validProof,
      hasKnowledgeTrace: true,
    });
  });

  it('parseChatRequestBody 剥离 sourceProof 内未知字段，篡改无效结构时强制保留 hasKnowledgeTrace 防绕过', () => {
    const res = parseChatRequestBody({
      messages: [
        {
          role: 'assistant',
          content: '历史回答',
          sourceProof: { ...validProof, extraEvil: 'x' },
        },
        {
          role: 'assistant',
          content: '损坏凭据回答',
          sourceProof: { mode: 'invalid' },
        },
        { role: 'user', content: '追问' },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.messages[0].sourceProof).toEqual(validProof);
    expect(JSON.stringify(res.body.messages[0])).not.toContain('extraEvil');
    expect(res.body.messages[1].sourceProof).toBeUndefined();
    expect(res.body.messages[1].hasKnowledgeTrace).toBe(true);
  });

  it('projectWireHistory 投影最小来源凭据与查库痕迹，不泄漏工具详情或引用原文', () => {
    const projected = projectWireHistory([
      {
        role: 'assistant',
        id: 'msg-1',
        content: '旧回答 1',
        sourceProof: validProof,
      } as unknown as Parameters<typeof projectWireHistory>[0][number],
      {
        role: 'assistant',
        content: '旧归档含查库痕迹',
        hasKnowledgeTrace: true,
      },
      {
        role: 'assistant',
        content: '无痕普通回答',
      },
    ]);
    expect(projected[0]).toEqual({
      role: 'assistant',
      content: '旧回答 1',
      messageId: 'msg-asst-1',
      sourceProof: validProof,
    });
    expect(projected[1]).toEqual({
      role: 'assistant',
      content: '旧归档含查库痕迹',
      hasKnowledgeTrace: true,
    });
    expect(projected[2]).toEqual({
      role: 'assistant',
      content: '无痕普通回答',
    });
  });

  it('projectWireHistory 自动识别包含 knowledge_search 或 citations 的消息并打上 hasKnowledgeTrace 标记', () => {
    const projected = projectWireHistory([
      {
        role: 'assistant',
        content: '含查库工具调用的旧归档',
        toolCalls: [{ id: 'c1', name: 'knowledge_search', argsSummary: 'q=制度' }],
      },
      {
        role: 'assistant',
        content: '含引用字典的旧回答',
        citations: { 1: { documentId: 'doc-1' } },
      },
    ]);
    expect(projected[0]).toEqual({
      role: 'assistant',
      content: '含查库工具调用的旧归档',
      hasKnowledgeTrace: true,
    });
    expect(projected[1]).toEqual({
      role: 'assistant',
      content: '含引用字典的旧回答',
      hasKnowledgeTrace: true,
    });
    expect(JSON.stringify(projected)).not.toContain('knowledge_search');
    expect(JSON.stringify(projected)).not.toContain('citations');
  });
});

describe('工单 15：会话知识范围、当轮目标、条件来源与确认决定契约', () => {
  it('旧客户端缺省范围与条件字段时保持兼容（自动范围）', () => {
    const result = parseChatRequestBody(minimalBody());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.knowledgeScope).toBeUndefined();
    expect(result.body.turnKnowledgeTarget).toBeUndefined();
    expect(result.body.skipKnowledgeRetrieval).toBeUndefined();
    expect(result.body.explicitConditions).toBeUndefined();
    expect(result.body.inferredConditions).toBeUndefined();
    expect(result.body.scopeConfirmation).toBeUndefined();
  });

  it('合法显式 knowledgeScope（含 documentTargets 与版本）、turnKnowledgeTarget、条件来源与 scopeConfirmation 完整保留', () => {
    const result = parseChatRequestBody(
      minimalBody({
        knowledgeScope: {
          mode: 'explicit',
          knowledgeBaseIds: ['kb-1', 'kb-2', 'kb-1'],
          documentTargets: [
            {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-1',
              documentVersion: 2,
              documentName: '2026报销政策.pdf',
            },
          ],
        },
        turnKnowledgeTarget: {
          knowledgeBaseIds: ['kb-3'],
          mentionedNames: ['最新政策库'],
        },
        explicitConditions: [
          { key: 'year', value: 2026, source: 'text_explicit', label: '2026年' },
          { key: 'department', value: ['研发', '财务'], source: 'ui_explicit' },
        ],
        inferredConditions: [
          { key: 'tags', value: ['财务'], source: 'system_inferred', label: '财务标签' },
        ],
        scopeConfirmation: {
          confirmationId: 'conf-1',
          kind: 'cross_scope_once',
          action: 'confirm',
          decisionToken: 'hmac-token-123',
          selectedOptionId: 'once',
        },
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb-1', 'kb-2'],
      documentTargets: [
        {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentVersion: 2,
          documentName: '2026报销政策.pdf',
        },
      ],
    });
    expect(result.body.turnKnowledgeTarget).toEqual({
      knowledgeBaseIds: ['kb-3'],
      mentionedNames: ['最新政策库'],
    });
    expect(result.body.explicitConditions).toHaveLength(2);
    expect(result.body.inferredConditions).toEqual([
      { key: 'tags', value: ['财务'], source: 'system_inferred', label: '财务标签' },
    ]);
    expect(result.body.scopeConfirmation).toEqual({
      confirmationId: 'conf-1',
      kind: 'cross_scope_once',
      action: 'confirm',
      decisionToken: 'hmac-token-123',
      selectedOptionId: 'once',
    });
  });

  it('skipKnowledgeRetrieval 仅严格 === true 时保留，脏值归一化不误触发', () => {
    const okTrue = parseChatRequestBody(minimalBody({ skipKnowledgeRetrieval: true }));
    expect(okTrue.ok).toBe(true);
    if (okTrue.ok) expect(okTrue.body.skipKnowledgeRetrieval).toBe(true);

    const dirtyValues = ['true', 1, {}, false, null];
    for (const val of dirtyValues) {
      const res = parseChatRequestBody(minimalBody({ skipKnowledgeRetrieval: val }));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.body.skipKnowledgeRetrieval).toBeUndefined();
    }
  });

  it('非法明确 knowledgeScope / 条件 / 确认对象返回 400 拒绝而非静默丢弃限制', () => {
    const invalidCases: Array<Record<string, unknown>> = [
      { knowledgeScope: 'kb-1' },
      { knowledgeScope: { mode: 'invalid', knowledgeBaseIds: [] } },
      { knowledgeScope: { mode: 'explicit', knowledgeBaseIds: 'kb-1' } },
      { knowledgeScope: { mode: 'explicit', knowledgeBaseIds: [''] } },
      {
        knowledgeScope: {
          mode: 'explicit',
          knowledgeBaseIds: ['kb-1'],
          documentTargets: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 0 }],
        },
      },
      { explicitConditions: 'year=2026' },
      { explicitConditions: [{ key: 'year', value: 2026, source: 'system_inferred' }] },
      { explicitConditions: [{ key: '', value: 2026, source: 'ui_explicit' }] },
      { inferredConditions: [{ key: 'year', value: 2026, source: 'ui_explicit' }] },
      { turnKnowledgeTarget: { knowledgeBaseIds: [123] } },
      {
        scopeConfirmation: {
          confirmationId: '',
          kind: 'cross_scope_once',
          action: 'confirm',
          decisionToken: 'tok',
        },
      },
      {
        scopeConfirmation: {
          confirmationId: 'conf-1',
          kind: 'unknown_kind',
          action: 'confirm',
          decisionToken: 'tok',
        },
      },
    ];

    for (const patch of invalidCases) {
      const res = parseChatRequestBody(minimalBody(patch));
      expect(res.ok, `预期拒绝但通过: ${JSON.stringify(patch)}`).toBe(false);
    }
  });

  it('genericAdviceMode 仅在严格 === true 时保留，脏值静默归一化', () => {
    const okTrue = parseChatRequestBody(minimalBody({ genericAdviceMode: true }));
    expect(okTrue.ok).toBe(true);
    if (okTrue.ok) expect(okTrue.body.genericAdviceMode).toBe(true);

    for (const val of ['true', 1, {}, false, null]) {
      const res = parseChatRequestBody(minimalBody({ genericAdviceMode: val }));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.body.genericAdviceMode).toBeUndefined();
    }
  });
});
