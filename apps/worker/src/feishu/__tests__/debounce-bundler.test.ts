import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeishuDebounceBundler } from '../debounce-bundler';
import type { FeishuMessageBundle, NormalizedFeishuMessage } from '../types';

function makeMsg(overrides: Partial<NormalizedFeishuMessage>): NormalizedFeishuMessage {
  return {
    eventId: `evt_${Math.random()}`,
    messageId: `om_${Math.random()}`,
    parentId: null,
    chatId: 'oc_chat_1',
    chatType: 'p2p',
    senderOpenId: 'ou_owner',
    msgType: 'text',
    text: '',
    urls: [],
    imageKeys: [],
    createdAtMs: Date.now(),
    ...overrides,
  };
}

describe('FeishuDebounceBundler 3.5 秒短窗聚合', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('连发 3 张裸图每次立即贴 👀，并在 3.5 秒满窗后合并为单个 Bundle', async () => {
    const acked: string[] = [];
    const flushed: FeishuMessageBundle[] = [];

    const bundler = new FeishuDebounceBundler({
      windowMs: 3500,
      onAckMedia: (m) => {
        acked.push(m.messageId);
      },
      onFlush: (b) => {
        flushed.push(b);
      },
    });

    await bundler.push(makeMsg({ messageId: 'om_1', msgType: 'image', imageKeys: ['k1'] }));
    await vi.advanceTimersByTimeAsync(1000);
    await bundler.push(makeMsg({ messageId: 'om_2', msgType: 'image', imageKeys: ['k2'] }));
    await vi.advanceTimersByTimeAsync(1000);
    await bundler.push(makeMsg({ messageId: 'om_3', msgType: 'image', imageKeys: ['k3'] }));

    expect(acked).toEqual(['om_1', 'om_2', 'om_3']);
    expect(flushed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(3400);
    expect(flushed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(200);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.imageMessages.map((i) => i.imageKey)).toEqual(['k1', 'k2', 'k3']);
  });

  it('裸图后紧跟 ≤120 字配对说明时提前合并 Flush，带 parentId 引用零延迟直达', async () => {
    const flushed: FeishuMessageBundle[] = [];
    const bundler = new FeishuDebounceBundler({
      windowMs: 3500,
      onFlush: (b) => {
        flushed.push(b);
      },
    });

    await bundler.push(makeMsg({ messageId: 'om_img', msgType: 'image', imageKeys: ['k_poster'] }));
    await vi.advanceTimersByTimeAsync(800);
    await bundler.push(
      makeMsg({ messageId: 'om_txt', msgType: 'text', text: '照这个构图画两张极简风头图' })
    );

    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.imageMessages).toHaveLength(1);
    expect(flushed[0]?.combinedText).toBe('照这个构图画两张极简风头图');

    // 引用回复零延迟直达
    await bundler.push(
      makeMsg({
        messageId: 'om_reply',
        parentId: 'om_card_old',
        msgType: 'text',
        text: '移到竞品库',
      })
    );
    expect(flushed).toHaveLength(2);
    expect(flushed[1]?.parentId).toBe('om_card_old');
  });
});
