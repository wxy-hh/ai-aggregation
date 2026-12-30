/**
 * MessageItem 来源核验状态展示测试（工单 06 / ADR-0106）
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MessageItem } from './message-item';
import type { Message } from '@/stores/chat-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('./distill-faq-dialog', () => ({
  DistillFaqDialog: ({ onDepositSaved }: { onDepositSaved?: (record: Record<string, unknown>) => void }) => (
    <div data-testid="mock-distill-dialog">
      <button
        type="button"
        data-testid="mock-distill-save-1"
        onClick={() =>
          onDepositSaved?.({
            intentId: 'int-msg-1',
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '库A',
            assetKind: 'faq',
            title: '标题1',
            targetFaqId: 'faq-1',
            status: 'saved',
          })
        }
      >
        保存1
      </button>
      <button
        type="button"
        data-testid="mock-distill-save-1-update"
        onClick={() =>
          onDepositSaved?.({
            intentId: 'int-msg-1',
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '库A',
            assetKind: 'faq',
            title: '标题1-更新',
            targetFaqId: 'faq-1',
            status: 'saved',
          })
        }
      >
        更新1
      </button>
      <button
        type="button"
        data-testid="mock-distill-save-2"
        onClick={() =>
          onDepositSaved?.({
            intentId: 'int-msg-2',
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '库A',
            assetKind: 'faq',
            title: '标题2',
            targetFaqId: 'faq-2',
            status: 'saved',
          })
        }
      >
        保存2
      </button>
    </div>
  ),
}));

vi.mock('./deposit-result-panel', () => ({
  DepositResultPanel: ({
    record,
    onRecordChange,
  }: {
    record: { intentId: string; title?: string; status?: string };
    onRecordChange?: (next: Record<string, unknown>) => void;
  }) => (
    <div data-testid={`mock-deposit-panel-${record.intentId}`}>
      <span>{record.title}</span>
      <span>{record.status ?? 'saved'}</span>
      <button
        type="button"
        data-testid={`mock-deposit-revoke-${record.intentId}`}
        onClick={() => onRecordChange?.({ ...record, status: 'revoked' })}
      >
        撤销
      </button>
    </div>
  ),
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

  it('同 intentId 保存原位更新不重复追加，状态变更仅影响匹配项，确认重新生成后关闭弹窗并触发回调', () => {
    const onRegenerate = vi.fn();
    const message: Message = {
      id: 'msg-deposit-ops',
      role: 'assistant',
      content: '完整回答正文',
      isStreaming: false,
      deliveryState: 'incomplete',
      runUnavailable: true,
    };

    render(<MessageItem message={message} onRegenerate={onRegenerate} />);

    // 入库记录：保存 1、更新 1、保存 2 -> 应仅存在 2 条且 1 为更新标题
    fireEvent.click(screen.getByTestId('mock-distill-save-1'));
    fireEvent.click(screen.getByTestId('mock-distill-save-1-update'));
    fireEvent.click(screen.getByTestId('mock-distill-save-2'));
    expect(screen.getByTestId('mock-deposit-panel-int-msg-1')).toHaveTextContent('标题1-更新');
    expect(screen.getByTestId('mock-deposit-panel-int-msg-2')).toHaveTextContent('标题2');

    // 仅撤销 int-msg-1，int-msg-2 保持 saved
    fireEvent.click(screen.getByTestId('mock-deposit-revoke-int-msg-1'));
    expect(screen.getByTestId('mock-deposit-panel-int-msg-1')).toHaveTextContent('revoked');
    expect(screen.getByTestId('mock-deposit-panel-int-msg-2')).toHaveTextContent('saved');

    // 确认重新生成后关闭弹窗并触发 onRegenerate
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    fireEvent.click(screen.getByRole('button', { name: '确认重新生成' }));
    expect(onRegenerate).toHaveBeenCalledWith('msg-deposit-ops');
    expect(screen.queryByText('重新生成回答')).not.toBeInTheDocument();
  });
});
