/**
 * 工具流投影适配器单测（tool-projector.test.ts）
 *
 * 接缝策略（ADR-0009）：
 * - 本测试位于 lib 层，零框架级 mock，直接构造 fake 流（AsyncIterable）与 toolCalls；
 * - 验证各种模型流输出下的事件映射（tool_call / tool_result 成对下发）、
 *   查询词提取兜底、以及归一化的步骤动作契约（StepAction）。
 */

import { describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from 'ai';
import {
  projectDecisionStream,
  type StepAction,
  type ProjectorOutcome,
} from './tool-projector';

/** 构造模拟的异步流 */
async function* makeFakeStream(parts: Array<Record<string, unknown>>) {
  for (const part of parts) {
    yield part;
  }
}

describe('ToolStreamProjector 工具流投影适配器', () => {
  it('服务端工具执行并产出最终文本：正确映射成对事件与提取查询词，规约为 deliver_answer', async () => {
    const events: Array<{ type: string; [key: string]: unknown }> = [];
    const stream = makeFakeStream([
      {
        type: 'tool-call',
        toolCallId: 'call_ws_1',
        toolName: 'web_search',
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'call_ws_1',
        toolName: 'web_search',
        providerExecuted: true,
        output: { action: { query: '2026年诺贝尔奖' } },
      },
      {
        type: 'text-delta',
        text: '根据搜索结果，今年的获奖者是...',
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_ws_1',
        toolName: 'web_search',
        input: {},
        providerExecuted: true,
      },
    ];

    const outcome: ProjectorOutcome = await projectDecisionStream(
      stream,
      rawToolCalls,
      {
        onEvent: (ev) => events.push(ev as { type: string; [key: string]: unknown }),
      }
    );

    // 验证事件成对下发
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      type: 'tool_call',
      call: { id: 'call_ws_1', name: 'web_search', argsSummary: '' },
    });
    expect(events[1]).toEqual({
      type: 'tool_result',
      callId: 'call_ws_1',
      name: 'web_search',
      status: 'success',
      summary: '查询词：2026年诺贝尔奖',
    });

    // 验证计费观测计数
    expect(outcome.searchCallsIncrement).toBe(1);
    expect(outcome.hadIncompleteToolCall).toBe(false);

    // 验证动作规约
    expect(outcome.action).toEqual({
      type: 'deliver_answer',
      text: '根据搜索结果，今年的获奖者是...',
    });
  });

  it('查询词结构缺失时：正确兜底为「搜索完成」且不报错', async () => {
    const events: Array<{ type: string; [key: string]: unknown }> = [];
    const stream = makeFakeStream([
      {
        type: 'tool-call',
        toolCallId: 'call_ws_2',
        toolName: 'web_search',
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'call_ws_2',
        toolName: 'web_search',
        providerExecuted: true,
        output: null,
      },
      {
        type: 'text-delta',
        text: '搜索完成后的回答',
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_ws_2',
        toolName: 'web_search',
        input: {},
        providerExecuted: true,
      },
    ];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev as { type: string; [key: string]: unknown }),
    });

    expect(events[1]).toMatchObject({
      type: 'tool_result',
      status: 'success',
      summary: '搜索完成',
    });
    expect(outcome.action.type).toBe('deliver_answer');
  });

  it('仅有服务端工具执行且无文本（被截断）：动作规约为 nudge_continue 引导语续跑一轮', async () => {
    const events: Array<unknown> = [];
    const stream = makeFakeStream([
      {
        type: 'tool-call',
        toolCallId: 'call_ws_3',
        toolName: 'web_search',
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'call_ws_3',
        toolName: 'web_search',
        providerExecuted: true,
        output: { action: { query: '量子计算突破' } },
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_ws_3',
        toolName: 'web_search',
        input: {},
        providerExecuted: true,
      },
    ];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev),
    });

    expect(outcome.searchCallsIncrement).toBe(1);
    expect(outcome.action).toEqual({
      type: 'nudge_continue',
      nudgeMessage: {
        role: 'user',
        content: '（系统提示：搜索已完成，请基于搜索结果直接给出回答，不要再调用工具）',
      },
    });
  });

  it('仅有本地自有工具调用（带文本旁白）：规约为 execute_local_tools 并携带 noteText', async () => {
    const events: Array<unknown> = [];
    const stream = makeFakeStream([
      {
        type: 'text-delta',
        text: '我需要先抓取网页内容...',
      },
      {
        type: 'tool-call',
        toolCallId: 'call_local_1',
        toolName: 'web_fetch',
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_local_1',
        toolName: 'web_fetch',
        input: { url: 'https://example.com' },
      },
    ];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev),
    });

    // 本地工具不在流式适配器中下发事件（由 runner 执行时下发）
    expect(events).toHaveLength(0);
    expect(outcome.searchCallsIncrement).toBe(0);
    expect(outcome.action).toEqual({
      type: 'execute_local_tools',
      noteText: '我需要先抓取网页内容...',
      localCalls: [
        {
          toolCallId: 'call_local_1',
          toolName: 'web_fetch',
          input: { url: 'https://example.com' },
        },
      ],
    });
  });

  it('服务端工具与本地工具混合调用：服务端工具直透事件，仅保留本地工具交由 execute_local_tools', async () => {
    const events: Array<{ type: string; [key: string]: unknown }> = [];
    const stream = makeFakeStream([
      {
        type: 'tool-call',
        toolCallId: 'call_ws_4',
        toolName: 'web_search',
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'call_ws_4',
        toolName: 'web_search',
        providerExecuted: true,
        output: { action: { query: '设计图' } },
      },
      {
        type: 'tool-call',
        toolCallId: 'call_img_1',
        toolName: 'image_generate',
      },
      {
        type: 'text-delta',
        text: '正在综合搜索结果绘图...',
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_ws_4',
        toolName: 'web_search',
        input: {},
        providerExecuted: true,
      },
      {
        toolCallId: 'call_img_1',
        toolName: 'image_generate',
        input: { prompt: '星空' },
      },
    ];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev as { type: string; [key: string]: unknown }),
    });

    // 服务端工具下发了 tool_call 和 tool_result
    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('tool_call');
    expect(events[1].type).toBe('tool_result');

    // 本地工具列表已剥离服务端工具
    expect(outcome.action).toEqual({
      type: 'execute_local_tools',
      noteText: '正在综合搜索结果绘图...',
      localCalls: [
        {
          toolCallId: 'call_img_1',
          toolName: 'image_generate',
          input: { prompt: '星空' },
        },
      ],
    });
    expect(outcome.searchCallsIncrement).toBe(1);
  });

  it('空决策（无工具、无文本、无服务端执行）：规约为 empty_finish', async () => {
    const events: Array<unknown> = [];
    const stream = makeFakeStream([]);
    const rawToolCalls: Array<any> = [];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev),
    });

    expect(events).toHaveLength(0);
    expect(outcome.searchCallsIncrement).toBe(0);
    expect(outcome.action).toEqual({
      type: 'empty_finish',
    });
  });

  it('无工具但有文本：直接规约为 deliver_answer', async () => {
    const events: Array<unknown> = [];
    const stream = makeFakeStream([
      {
        type: 'text-delta',
        text: '你好！有什么我可以帮你的？',
      },
    ]);
    const rawToolCalls: Array<any> = [];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev),
    });

    expect(events).toHaveLength(0);
    expect(outcome.searchCallsIncrement).toBe(0);
    expect(outcome.action).toEqual({
      type: 'deliver_answer',
      text: '你好！有什么我可以帮你的？',
    });
  });

  it('非 web_search 的其它服务端工具（如将来扩展）：不计入 searchCallsIncrement 但正确投影事件', async () => {
    const events: Array<{ type: string; [key: string]: unknown }> = [];
    const stream = makeFakeStream([
      {
        type: 'tool-call',
        toolCallId: 'call_other_1',
        toolName: 'other_server_tool',
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'call_other_1',
        toolName: 'other_server_tool',
        providerExecuted: true,
        output: { result: 'ok' },
      },
      {
        type: 'text-delta',
        text: '完成处理',
      },
    ]);

    const rawToolCalls = [
      {
        toolCallId: 'call_other_1',
        toolName: 'other_server_tool',
        input: {},
        providerExecuted: true,
      },
    ];

    const outcome = await projectDecisionStream(stream, rawToolCalls, {
      onEvent: (ev) => events.push(ev as { type: string; [key: string]: unknown }),
    });

    expect(events).toHaveLength(2);
    // 非 web_search 不累加 searchCalls
    expect(outcome.searchCallsIncrement).toBe(0);
    expect(outcome.hadIncompleteToolCall).toBe(false);
    expect(outcome.action).toEqual({
      type: 'deliver_answer',
      text: '完成处理',
    });
  });

  it('存在未闭合的 tool-input-start / delta（含混合闭合调用、id/toolCallId 回退与非字符串 id）→ 精准判定 hadIncompleteToolCall', async () => {
    const withTextStream = makeFakeStream([
      { type: 'text-delta', text: '我现在把报告推送到飞书。' },
      { type: 'tool-input-start', id: 'call_cut_1', toolName: 'wh_feishu_bot' },
      { type: 'tool-input-delta', id: 'call_cut_1', delta: '{"content":"很长但未闭合' },
    ]);
    const withTextOutcome = await projectDecisionStream(withTextStream, []);
    expect(withTextOutcome.action).toEqual({
      type: 'deliver_answer',
      text: '我现在把报告推送到飞书。',
    });
    expect(withTextOutcome.hadIncompleteToolCall).toBe(true);

    // 同一轮中一个工具完整闭合（call_ok），另一个（经空 id 回退 toolCallId=call_cut_2）未闭合 → 仍检出未闭合碎片
    const mixedStream = makeFakeStream([
      { type: 'tool-input-start', id: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-call', toolCallId: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-input-start', id: '', toolCallId: 'call_cut_2', toolName: 'wh_feishu_bot' },
    ]);
    const mixedOutcome = await projectDecisionStream(mixedStream, [
      { toolCallId: 'call_ok', toolName: 'web_fetch', input: {} },
    ]);
    expect(mixedOutcome.hadIncompleteToolCall).toBe(true);

    // 同一轮中一个工具完整闭合，另一个仅传 id（无 toolCallId）未闭合 → 必须检出未闭合碎片（防止 || 退化为 &&）
    const mixedIdOnlyStream = makeFakeStream([
      { type: 'tool-input-start', id: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-call', toolCallId: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-input-start', id: 'call_cut_3', toolName: 'wh_feishu_bot' },
    ]);
    const mixedIdOnlyOutcome = await projectDecisionStream(mixedIdOnlyStream, [
      { toolCallId: 'call_ok', toolName: 'web_fetch', input: {} },
    ]);
    expect(mixedIdOnlyOutcome.hadIncompleteToolCall).toBe(true);

    // 闭合工具调用旁若混入非字符串 id 噪声事件，不误判为未闭合字符串 toolCallId
    const nonStringIdStream = makeFakeStream([
      { type: 'tool-input-start', id: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-call', toolCallId: 'call_ok', toolName: 'web_fetch' },
      { type: 'tool-input-delta', id: 123 as unknown as string, delta: 'noise' },
    ]);
    const nonStringOutcome = await projectDecisionStream(nonStringIdStream, [
      { toolCallId: 'call_ok', toolName: 'web_fetch', input: {} },
    ]);
    expect(nonStringOutcome.hadIncompleteToolCall).toBe(false);

    // 无 id 裸 delta 且 rawToolCalls 为空时同样检出
    const noIdStream = makeFakeStream([
      { type: 'tool-input-delta', delta: '{"text":"cut' },
    ]);
    const noIdOutcome = await projectDecisionStream(noIdStream, []);
    expect(noIdOutcome.action).toEqual({ type: 'empty_finish' });
    expect(noIdOutcome.hadIncompleteToolCall).toBe(true);
  });

  it('正常闭合工具调用或 providerExecuted 工具输入碎片 → hadIncompleteToolCall 为 false', async () => {
    const closedStream = makeFakeStream([
      { type: 'tool-input-start', toolCallId: 'call_ok_1', toolName: 'wh_feishu_bot' },
      { type: 'tool-input-delta', toolCallId: 'call_ok_1', delta: '{}' },
      { type: 'tool-call', toolCallId: 'call_ok_1', toolName: 'wh_feishu_bot' },
    ]);
    const closedOutcome = await projectDecisionStream(closedStream, [
      { toolCallId: 'call_ok_1', toolName: 'wh_feishu_bot', input: {} },
    ]);
    expect(closedOutcome.hadIncompleteToolCall).toBe(false);
    expect(closedOutcome.action.type).toBe('execute_local_tools');

    const providerStream = makeFakeStream([
      { type: 'tool-input-start', id: 'ws_1', toolName: 'web_search', providerExecuted: true },
      { type: 'text-delta', text: '直接作答' },
    ]);
    const providerOutcome = await projectDecisionStream(providerStream, []);
    expect(providerOutcome.hadIncompleteToolCall).toBe(false);
  });
});
