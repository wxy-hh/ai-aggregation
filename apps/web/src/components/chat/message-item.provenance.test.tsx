/**
 * MessageItem 来源核验状态展示测试（工单 06 / ADR-0106）
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { MessageItem } from './message-item';
import type { Message } from '@/stores/chat-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

describe('MessageItem 来源核验状态', () => {
  it('provenanceStatus=unverifiable 时展示「来源无法核验」且保留旧回答正文', () => {
    const message: Message = {
      id: 'msg-unverifiable',
      role: 'assistant',
      content: '这是旧回答的完整正文内容。',
      isStreaming: false,
      provenanceStatus: 'unverifiable',
    };

    render(<MessageItem message={message} />);
    expect(screen.getByText('这是旧回答的完整正文内容。')).toBeInTheDocument();
    expect(screen.getByText('来源无法核验')).toBeInTheDocument();
    expect(screen.queryByText(/已删除/)).not.toBeInTheDocument();
  });

  it('provenanceStatus=invalidated 时展示来源已失效提示且保留旧回答正文', () => {
    const message: Message = {
      id: 'msg-invalidated',
      role: 'assistant',
      content: '这是引用已删来源的历史回答。',
      isStreaming: false,
      provenanceStatus: 'invalidated',
    };

    render(<MessageItem message={message} />);
    expect(screen.getByText('这是引用已删来源的历史回答。')).toBeInTheDocument();
    expect(screen.getByText('引用来源已删除或失效')).toBeInTheDocument();
  });
});
