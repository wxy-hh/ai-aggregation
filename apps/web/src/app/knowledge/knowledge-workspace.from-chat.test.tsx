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
  FaqManagementPanel: () => null,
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
});
