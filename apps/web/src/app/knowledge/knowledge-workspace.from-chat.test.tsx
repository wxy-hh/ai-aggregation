/**
 * KnowledgeWorkspace 「返回原对话」入口测试（工单 08 / ADR-0106）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { KnowledgeWorkspace } from './knowledge-workspace';
import * as lifecycleModule from './_lib/use-knowledge-lifecycle';

vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: [] }) }),
}));

vi.mock('@/lib/api/channels', () => ({
  fetchChannelsOverview: vi.fn().mockResolvedValue({ feishu: { connected: false } }),
}));

vi.mock('./_components/retrieval-debugger', () => ({
  RetrievalDebugger: () => <div data-testid="mock-retrieval-debugger" />,
}));
vi.mock('./_components/document-preview-drawer', () => ({
  DocumentPreviewDrawer: () => null,
}));
vi.mock('./_components/faq-management-panel', () => ({
  FaqManagementPanel: ({
    knowledgeBaseId,
    highlightFaqId,
  }: {
    knowledgeBaseId: string;
    highlightFaqId?: string | null;
  }) => (
    <div
      data-testid="mock-faq-panel"
      data-kb-id={knowledgeBaseId}
      data-highlight-faq-id={highlightFaqId ?? ''}
    />
  ),
}));
vi.mock('./_components/url-import-dialog', () => ({
  UrlImportDialog: () => null,
}));
vi.mock('./_components/document-metadata-dialog', () => ({
  DocumentMetadataDialog: () => null,
}));
vi.mock('@/app/channels/_components/feishu-connect-modal', () => ({
  FeishuConnectModal: () => null,
}));

describe('KnowledgeWorkspace 从聊天跳转返回入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(lifecycleModule, 'useKnowledgeLifecycle').mockReturnValue({
      knowledgeBases: [{ id: 'kb-1', name: '默认库', description: '', documentCount: 0, status: 'active' } as any],
      selectedKbId: 'kb-1',
      selectedKb: { id: 'kb-1', name: '默认库', description: '', documentCount: 0, status: 'active' } as any,
      documents: [],
      loading: false,
      docsLoading: false,
      kbActionBusy: false,
      error: null,
      docsError: null,
      lastDocsUpdatedAt: null,
      setSelectedKbId: vi.fn(),
      refreshAll: vi.fn(),
      refreshDocuments: vi.fn(),
      createKnowledgeBase: vi.fn(),
      renameKnowledgeBase: vi.fn(),
      deleteKnowledgeBase: vi.fn(),
      archiveKnowledgeBase: vi.fn(),
      restoreKnowledgeBase: vi.fn(),
      uploadFiles: vi.fn(),
      reuploadDocument: vi.fn(),
      deleteDocument: vi.fn(),
      batchDeleteDocuments: vi.fn(),
      updateDocumentMetadata: vi.fn(),
      retryDocument: vi.fn(),
      pollNow: vi.fn(),
    } as any);
  });

  it('URL 包含 fromChat=1 时展示 >=44x44 的「返回原对话」入口', () => {
    window.history.replaceState(null, '', '/knowledge?kbId=kb-1&docId=doc-1&fromChat=1&conversationId=conv-9');
    render(<KnowledgeWorkspace />);

    const link = screen.getByRole('link', { name: /返回原对话/ });
    expect(link).toBeInTheDocument();
    expect(link.getAttribute('href')).toBe('/chat?conversationId=conv-9&restoreScroll=1');
    expect(link.className).toContain('min-h-[44px]');
    expect(link.className).toContain('min-w-[44px]');
  });

  it('URL 不含 fromChat=1 时不渲染「返回原对话」入口', () => {
    window.history.replaceState(null, '', '/knowledge');
    render(<KnowledgeWorkspace />);

    expect(screen.queryByRole('link', { name: /返回原对话/ })).not.toBeInTheDocument();
  });

  it('工单 26: URL 包含 tab=faqs&faqId=faq-42 时切换至 FAQ Tab 并透传 highlightFaqId，同时清理深链参数', () => {
    window.history.replaceState(
      null,
      '',
      '/knowledge?kbId=kb-1&tab=faqs&faqId=faq-42&fromChat=1&conversationId=conv-9'
    );
    render(<KnowledgeWorkspace />);

    const faqPanel = screen.getByTestId('mock-faq-panel');
    expect(faqPanel).toBeInTheDocument();
    expect(faqPanel).toHaveAttribute('data-kb-id', 'kb-1');
    expect(faqPanel).toHaveAttribute('data-highlight-faq-id', 'faq-42');
    expect(window.location.search).toBe('?fromChat=1&conversationId=conv-9');
  });

  it('仅含 faqId 参数（无 tab=faqs）时同样自动切至 FAQ Tab 并清理参数，且不重复消费', async () => {
    window.history.replaceState(null, '', '/knowledge?faqId=faq-only-9');
    const view = render(<KnowledgeWorkspace />);

    const faqPanel = screen.getByTestId('mock-faq-panel');
    expect(faqPanel).toBeInTheDocument();
    expect(faqPanel).toHaveAttribute('data-highlight-faq-id', 'faq-only-9');
    expect(window.location.search).toBe('');

    // 深链消费一次后，切换到文档管理 Tab 并触发一次依赖变更（重渲染），不应再被强制拉回 FAQ Tab
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /文档管理/ }));
    expect(screen.queryByTestId('mock-faq-panel')).not.toBeInTheDocument();

    vi.spyOn(lifecycleModule, 'useKnowledgeLifecycle').mockReturnValue({
      knowledgeBases: [{ id: 'kb-1', name: '默认库', description: '', documentCount: 1, status: 'active' } as any],
      selectedKbId: 'kb-1',
      selectedKb: { id: 'kb-1', name: '默认库', description: '', documentCount: 1, status: 'active' } as any,
      documents: [],
      loading: false,
      docsLoading: false,
      kbActionBusy: false,
      error: null,
      docsError: null,
      lastDocsUpdatedAt: null,
      setSelectedKbId: vi.fn(),
      refreshAll: vi.fn(),
      refreshDocuments: vi.fn(),
      createKnowledgeBase: vi.fn(),
      renameKnowledgeBase: vi.fn(),
      deleteKnowledgeBase: vi.fn(),
      archiveKnowledgeBase: vi.fn(),
      restoreKnowledgeBase: vi.fn(),
      uploadFiles: vi.fn(),
      reuploadDocument: vi.fn(),
      deleteDocument: vi.fn(),
      batchDeleteDocuments: vi.fn(),
      updateDocumentMetadata: vi.fn(),
      retryDocument: vi.fn(),
      pollNow: vi.fn(),
    } as any);
    view.rerender(<KnowledgeWorkspace />);
    expect(screen.queryByTestId('mock-faq-panel')).not.toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});
