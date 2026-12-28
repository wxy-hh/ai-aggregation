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

  it('首层仅统计正文中实际引用的有效文档篇数与版本（工单 10）', () => {
    const message: Message = {
      id: 'msg-cited-docs',
      role: 'assistant',
      content: '根据协议 [^1] 的要求执行。',
      isStreaming: false,
      citations: {
        1: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-a',
          documentName: '文档A',
          documentVersion: 2,
          chunkIndex: 0,
          pageNumber: 1,
          headingPath: '1. 总则',
          subSegmentIndex: 1,
          subSegmentCount: 3,
        },
        2: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-unused',
          documentName: '未引用候选',
          documentVersion: 1,
          chunkIndex: 0,
          pageNumber: 1,
          headingPath: null,
        },
        3: {
          documentId: '',
          documentName: '记忆占位',
          documentVersion: 0,
          chunkIndex: -1,
          pageNumber: null,
          headingPath: null,
          locatorStatus: 'unverifiable',
        },
      },
    };

    render(<MessageItem message={message} />);
    const card = screen.getByTestId('citation-reference-card');
    expect(card).toHaveTextContent('实际引用 1 篇文档');
    expect(card).toHaveTextContent('《文档A》(v2)');
    expect(card).not.toHaveTextContent('未引用候选');
    expect(card).not.toHaveTextContent('记忆占位');
  });

  it('success 携带 evidenceGap 时仅展示缺证限制，绝不误标回答未完成（工单 12）', () => {
    const message: Message = {
      id: 'msg-gap-complete',
      role: 'assistant',
      content: '这是基于已有证据的完整回答。',
      isStreaming: false,
      deliveryState: 'complete',
      evidenceGap: { partial: true, missingSummary: '缺少 2026 Q4 数据' },
    };

    render(<MessageItem message={message} />);
    expect(screen.getByTestId('evidence-gap-notice')).toHaveTextContent('部分缺证');
    expect(screen.getByTestId('evidence-gap-notice')).toHaveTextContent('缺少 2026 Q4 数据');
    expect(screen.queryByText('回答未完成')).not.toBeInTheDocument();
  });

  it('410 不可恢复或 partial 同时存在 evidenceGap 时两项限制同时可见（工单 12）', () => {
    const message: Message = {
      id: 'msg-both-limits',
      role: 'assistant',
      content: '已接收的部分正文。',
      isStreaming: false,
      deliveryState: 'incomplete',
      runUnavailable: true,
      evidenceGap: { partial: true, missingSummary: '缺少补充协议' },
    };

    render(<MessageItem message={message} />);
    expect(screen.getByText('原任务不可恢复')).toBeInTheDocument();
    expect(screen.getByText('回答未完成')).toBeInTheDocument();
    expect(screen.getByTestId('evidence-gap-notice')).toHaveTextContent('缺少补充协议');
  });
});
