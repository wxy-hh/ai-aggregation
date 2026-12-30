/**
 * 聊天引用跳转返回位置状态测试（工单 08 / ADR-0106）
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearCitationReturnState,
  consumeCitationReturnState,
  readCitationReturnState,
  saveCitationReturnState,
} from './citation-return-state';

describe('citation-return-state', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('保存并读取会话、消息与滚动位置，consume 后自动清理', () => {
    saveCitationReturnState({
      conversationId: 'conv-123',
      messageId: 'msg-456',
      scrollTop: 842,
    });

    expect(readCitationReturnState()).toMatchObject({
      conversationId: 'conv-123',
      messageId: 'msg-456',
      scrollTop: 842,
    });

    const consumed = consumeCitationReturnState();
    expect(consumed).toMatchObject({
      conversationId: 'conv-123',
      messageId: 'msg-456',
      scrollTop: 842,
    });
    expect(readCitationReturnState()).toBeNull();
  });

  it('损坏数据或缺失 conversationId 时安全返回 null', () => {
    window.sessionStorage.setItem('ai-agg:citation-return-state:v1', '{bad-json');
    expect(readCitationReturnState()).toBeNull();

    window.sessionStorage.setItem(
      'ai-agg:citation-return-state:v1',
      JSON.stringify({ conversationId: '', scrollTop: 100 })
    );
    expect(readCitationReturnState()).toBeNull();

    clearCitationReturnState();
    expect(readCitationReturnState()).toBeNull();

    // 存储中 scrollTop 为非数字字符串或负数时读取必须归一化为 0
    window.sessionStorage.setItem(
      'ai-agg:citation-return-state:v1',
      JSON.stringify({ conversationId: 'conv-str', scrollTop: '123' })
    );
    expect(readCitationReturnState()?.scrollTop).toBe(0);

    window.sessionStorage.setItem(
      'ai-agg:citation-return-state:v1',
      JSON.stringify({ conversationId: 'conv-neg', scrollTop: -5 })
    );
    expect(readCitationReturnState()?.scrollTop).toBe(0);
  });

  it('空白 conversationId 不保存，异常或非正 scrollTop 归一化为 0，且 savedAt=0 原样保留', () => {
    saveCitationReturnState({
      conversationId: '   ',
      scrollTop: 500,
    });
    expect(window.sessionStorage.getItem('ai-agg:citation-return-state:v1')).toBeNull();

    saveCitationReturnState({
      conversationId: 'conv-edge',
      scrollTop: -10,
      savedAt: 0,
    });
    const raw = JSON.parse(window.sessionStorage.getItem('ai-agg:citation-return-state:v1') || '{}');
    expect(raw.scrollTop).toBe(0);
    expect(raw.savedAt).toBe(0);
    expect(readCitationReturnState()).toEqual({
      conversationId: 'conv-edge',
      scrollTop: 0,
      savedAt: 0,
    });

    saveCitationReturnState({
      conversationId: 'conv-zero',
      scrollTop: Number.NaN,
      savedAt: 123,
    });
    expect(readCitationReturnState()?.scrollTop).toBe(0);
  });
});
