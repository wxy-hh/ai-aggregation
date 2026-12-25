import { describe, expect, it } from 'vitest';
import {
  encodeChatStreamEvent,
  parseChatStreamEvent,
  type ChatStreamEvent,
} from '../chat-stream-contract';

describe('chat-stream-contract 文本流契约（供命理顾问复用）', () => {
  it('支持 text-delta、done、error、warning、reasoning-delta 的编解码往返', () => {
    const events: ChatStreamEvent[] = [
      { type: 'text-delta', text: '紫微' },
      { type: 'reasoning-delta', text: '思考' },
      { type: 'warning', warning: '部分降级' },
      { type: 'done', usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } },
      { type: 'error', error: '模型超时' },
    ];
    for (const ev of events) {
      const parsed = parseChatStreamEvent(JSON.parse(encodeChatStreamEvent(ev).replace(/^data:\s*/, '').trim()));
      expect(parsed).toMatchObject({ type: ev.type });
    }
  });

  it('Agent/产物事件类型不再作为合法流事件通过校验', () => {
    expect(parseChatStreamEvent({ type: 'tool_call', call: { id: '1', name: 'x', args: {} } })).toBeNull();
    expect(parseChatStreamEvent({ type: 'artifact_start', artifact: { id: 'a', title: 't', type: 'code' } })).toBeNull();
    expect(parseChatStreamEvent({ type: 'plan_created', plan: { goal: 'g' } })).toBeNull();
  });
});
