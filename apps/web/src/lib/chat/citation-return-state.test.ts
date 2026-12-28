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
  });
});
