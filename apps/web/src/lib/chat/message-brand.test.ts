import { describe, expect, it } from 'vitest';
import { resolveMessageBrand } from './message-brand';

describe('resolveMessageBrand 消息品牌解析', () => {
  it('消息本身记录了 provider 与 model 时优先使用消息维度，不受当前会话切换影响', () => {
    const result = resolveMessageBrand(
      { provider: 'deepseek', model: 'deepseek-flash' },
      { agentModeEnabled: false, currentProvider: 'xunfei', currentModel: 'lite' }
    );

    expect(result).toEqual({
      provider: 'deepseek',
      modelName: 'deepseek-flash',
      displayLabel: 'DeepSeek Flash',
      sourceModel: 'deepseek-flash',
    });
  });

  it('消息仅记录 provider 未记录 model 时，modelName 回退为 null 且 displayLabel 回退为 AI 助手', () => {
    const result = resolveMessageBrand(
      { provider: 'doubao' },
      { agentModeEnabled: false, currentProvider: 'xunfei', currentModel: 'lite' }
    );

    expect(result).toEqual({
      provider: 'doubao',
      modelName: null,
      displayLabel: 'AI 助手',
      sourceModel: 'doubao',
    });
  });

  it('无消息 provider 且处于 Agent 模式时，即使当前会话是 xunfei 也对齐为 DeepSeek Flash', () => {
    const result = resolveMessageBrand(
      {},
      { agentModeEnabled: true, currentProvider: 'xunfei', currentModel: 'lite' }
    );

    expect(result).toEqual({
      provider: 'deepseek',
      modelName: 'deepseek-flash',
      displayLabel: 'DeepSeek Flash',
      sourceModel: 'deepseek-flash',
    });
  });

  it('历史旧消息无 provider 但带有 plan/runId/approval/toolCalls 且当前为默认 xunfei 时对齐 DeepSeek', () => {
    for (const msg of [
      { plan: { id: 'p1', title: '计划', steps: [{ id: 's1', title: '步骤1', status: 'completed' as const }] } },
      { runId: 'run-1' },
      {
        approval: {
          callId: 'c1',
          toolName: 'wh_bot',
          host: 'example.com',
          params: {},
          token: 't1',
          expiresAt: 1,
          status: 'pending' as const,
        },
      },
      {
        toolCalls: [
          {
            id: 'tc1',
            name: 'web_search',
            argsSummary: '关键词',
            status: 'success' as const,
            resultSummary: '完成',
          },
        ],
      },
    ]) {
      const result = resolveMessageBrand(msg, {
        agentModeEnabled: false,
        currentProvider: 'xunfei',
        currentModel: 'lite',
      });
      expect(result.provider).toBe('deepseek');
      expect(result.modelName).toBe('deepseek-flash');
    }
  });

  it('非 Agent 模式下历史旧消息带 toolCalls 但当前会话已明确为 doubao 时，不强行改写为 DeepSeek', () => {
    const result = resolveMessageBrand(
      {
        toolCalls: [
          {
            id: 'tc1',
            name: 'web_search',
            argsSummary: '关键词',
            status: 'success',
            resultSummary: '完成',
          },
        ],
      },
      { agentModeEnabled: false, currentProvider: 'doubao', currentModel: 'doubao-seed-evolving' }
    );

    expect(result).toEqual({
      provider: 'doubao',
      modelName: 'doubao-seed-evolving',
      displayLabel: 'Doubao Evolving（最新模型）',
      sourceModel: 'doubao-seed-evolving',
    });
  });

  it('空 toolCalls 数组且非 Agent 模式下，不误判为 Agent 历史消息', () => {
    const result = resolveMessageBrand(
      { toolCalls: [] },
      { agentModeEnabled: false, currentProvider: 'xunfei', currentModel: 'lite' }
    );

    expect(result).toEqual({
      provider: 'xunfei',
      modelName: 'lite',
      displayLabel: 'Spark Lite（免费）',
      sourceModel: 'lite',
    });
  });

  it('单聊普通旧消息回退到当前会话模型；未知 model 时 displayLabel 直接展示 model 原文', () => {
    expect(
      resolveMessageBrand(
        {},
        { agentModeEnabled: false, currentProvider: 'xunfei', currentModel: 'lite' }
      )
    ).toEqual({
      provider: 'xunfei',
      modelName: 'lite',
      displayLabel: 'Spark Lite（免费）',
      sourceModel: 'lite',
    });

    expect(
      resolveMessageBrand(
        { provider: 'deepseek', model: 'deepseek-custom' },
        { agentModeEnabled: false, currentProvider: 'xunfei' }
      )
    ).toEqual({
      provider: 'deepseek',
      modelName: 'deepseek-custom',
      displayLabel: 'deepseek-custom',
      sourceModel: 'deepseek-custom',
    });
  });
});
