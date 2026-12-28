import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useKnowledgeLifecycle,
  type KnowledgeApiClient,
} from './use-knowledge-lifecycle';
import type { KnowledgeBaseItem, DocumentItem } from './knowledge-lifecycle-rules';

describe('useKnowledgeLifecycle (TC02, TC03, TC04)', () => {
  const mockKb1: KnowledgeBaseItem = {
    id: 'kb-1',
    name: '知识库 1',
    description: '描述 1',
    status: 'ready',
    documentCount: 2,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockKb2: KnowledgeBaseItem = {
    id: 'kb-2',
    name: '知识库 2',
    description: '描述 2',
    status: 'ready',
    documentCount: 1,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockKb3: KnowledgeBaseItem = {
    id: 'kb-3',
    name: '知识库 3',
    description: '描述 3',
    status: 'ready',
    documentCount: 0,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockDocReady: DocumentItem = {
    id: 'doc-ready',
    name: '就绪文档.pdf',
    status: 'ready',
    version: 1,
    chunkCount: 10,
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockDocProcessing: DocumentItem = {
    id: 'doc-processing',
    name: '处理中文档.docx',
    status: 'processing',
    version: 1,
    chunkCount: 0,
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('TC02: 生命周期 Hook 状态与请求竞态阻断', () => {
    it('挂载时自动获取知识库列表并自愈选中第一项', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      expect(result.current.loading).toBe(true);

      await act(async () => {
        await Promise.resolve();
      });

      expect(client.fetchKnowledgeBases).toHaveBeenCalledTimes(1);
      expect(result.current.loading).toBe(false);
      expect(result.current.selectedKbId).toBe('kb-1');
      expect(result.current.selectedKb).toEqual(mockKb1);
    });

    it('切换知识库时触发新知识库的文档加载', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockImplementation((kbId) => {
          if (kbId === 'kb-1') return Promise.resolve([mockDocReady]);
          if (kbId === 'kb-2') return Promise.resolve([mockDocProcessing]);
          return Promise.resolve([]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-1');
      expect(result.current.documents).toEqual([mockDocReady]);

      await act(async () => {
        result.current.setSelectedKbId('kb-2');
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-2');
      expect(client.fetchDocuments).toHaveBeenCalledWith('kb-2');
      expect(result.current.documents).toEqual([mockDocProcessing]);
    });

    it('慢速迟到响应被阻断丢弃，杜绝串库覆盖', async () => {
      let resolveKb1Docs!: (docs: DocumentItem[]) => void;
      const kb1DocsPromise = new Promise<DocumentItem[]>((resolve) => {
        resolveKb1Docs = resolve;
      });

      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockImplementation((kbId) => {
          if (kbId === 'kb-1') return kb1DocsPromise; // 慢速返回
          if (kbId === 'kb-2') return Promise.resolve([mockDocProcessing]); // 快速返回
          return Promise.resolve([]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      // 初次挂载加载 kb-1，此时请求处于 pending
      await act(async () => {
        await Promise.resolve();
      });

      // 用户立即切换到 kb-2
      await act(async () => {
        result.current.setSelectedKbId('kb-2');
        await Promise.resolve();
      });

      // kb-2 已就绪并展示
      expect(result.current.selectedKbId).toBe('kb-2');
      expect(result.current.documents).toEqual([mockDocProcessing]);

      // 此时 kb-1 的慢速响应终于到达
      await act(async () => {
        resolveKb1Docs([mockDocReady]);
        await Promise.resolve();
      });

      // 必须严格阻断：documents 仍然是 kb-2 的数据，不能被 kb-1 覆盖！
      expect(result.current.selectedKbId).toBe('kb-2');
      expect(result.current.documents).toEqual([mockDocProcessing]);
    });

    it('连续快速切换仅最终选中的知识库文档生效', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2, mockKb3]),
        fetchDocuments: vi.fn().mockImplementation((kbId) => {
          return Promise.resolve([{ ...mockDocReady, id: `doc-${kbId}` }]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        result.current.setSelectedKbId('kb-1');
        result.current.setSelectedKbId('kb-2');
        result.current.setSelectedKbId('kb-3');
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-3');
      expect(result.current.documents[0].id).toBe('doc-kb-3');
    });

    it('文档加载异常安全隔离，保持当前选区', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockRejectedValue(new Error('网络超时')),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-1');
      expect(result.current.docsLoading).toBe(false);
      expect(result.current.documents).toEqual([]);
    });
  });

  describe('TC03: 生命周期 Hook 定时轮询与受控终止', () => {
    it('存在处理中文档时 3 秒轮询拉取文档', async () => {
      let callCount = 0;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(() => {
          callCount++;
          return Promise.resolve([mockDocProcessing]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(callCount).toBe(1);
      expect(result.current.isPolling).toBe(true);

      // 推进 3000ms
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });

      expect(callCount).toBe(2);
      expect(result.current.isPolling).toBe(true);
    });

    it('文档进入全终态后自动终止轮询定时器', async () => {
      let callCount = 0;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(() => {
          callCount++;
          if (callCount === 1) return Promise.resolve([mockDocProcessing]);
          return Promise.resolve([mockDocReady]); // 第 2 次变为终态
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(callCount).toBe(1);
      expect(result.current.isPolling).toBe(true);

      // 推进 3000ms 触发第 2 次
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });

      expect(callCount).toBe(2);
      expect(result.current.isPolling).toBe(false);

      // 再次推进 3000ms，轮询已停止，不应发起第 3 次
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });

      expect(callCount).toBe(2);
    });

    it('离开文档管理 Tab 立即销毁轮询定时器', async () => {
      let callCount = 0;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(() => {
          callCount++;
          return Promise.resolve([mockDocProcessing]);
        }),
      };

      const { result, rerender } = renderHook(
        ({ activeTab }) => useKnowledgeLifecycle({ activeTab, client }),
        { initialProps: { activeTab: 'documents' } }
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(callCount).toBe(1);
      expect(result.current.isPolling).toBe(true);

      // 切换 Tab 为 debugger
      rerender({ activeTab: 'debugger' });

      expect(result.current.isPolling).toBe(false);

      // 推进时间，不产生新请求
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });

      expect(callCount).toBe(1);
    });

    it('切回文档管理 Tab 时按需重新激活轮询', async () => {
      let callCount = 0;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(() => {
          callCount++;
          return Promise.resolve([mockDocProcessing]);
        }),
      };

      const { result, rerender } = renderHook(
        ({ activeTab }) => useKnowledgeLifecycle({ activeTab, client }),
        { initialProps: { activeTab: 'debugger' } }
      );

      await act(async () => {
        await Promise.resolve();
      });

      // 在 debugger Tab 不轮询
      expect(result.current.isPolling).toBe(false);

      // 切回 documents Tab
      rerender({ activeTab: 'documents' });

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.isPolling).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });

      expect(callCount).toBeGreaterThanOrEqual(2);
    });

    it('切换到无未完结文档知识库时立即停止轮询', async () => {
      let callCount = 0;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockImplementation((kbId) => {
          callCount++;
          if (kbId === 'kb-1') return Promise.resolve([mockDocProcessing]);
          return Promise.resolve([mockDocReady]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.isPolling).toBe(true);

      // 切换到 kb-2（无未完结文档）
      await act(async () => {
        result.current.setSelectedKbId('kb-2');
        await Promise.resolve();
      });

      expect(result.current.isPolling).toBe(false);
    });
  });

  describe('TC04: 操作触发后的定向刷新与局部 Patch', () => {
    it('上传成功触发文档列表与知识库列表双重刷新', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([{ ...mockKb1, documentCount: 3 }]);
      client.fetchDocuments = vi.fn().mockResolvedValue([mockDocReady, mockDocProcessing]);

      await act(async () => {
        await result.current.handleFileUploadSuccess();
      });

      expect(client.fetchDocuments).toHaveBeenCalled();
      expect(client.fetchKnowledgeBases).toHaveBeenCalled();
      expect(result.current.selectedKb?.documentCount).toBe(3);
      expect(result.current.documents.length).toBe(2);
    });

    it('网页导入成功触发双重刷新', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([{ ...mockKb1, documentCount: 3 }]);
      client.fetchDocuments = vi.fn().mockResolvedValue([mockDocReady, mockDocProcessing]);

      await act(async () => {
        await result.current.handleUrlImportSuccess();
      });

      expect(client.fetchDocuments).toHaveBeenCalled();
      expect(client.fetchKnowledgeBases).toHaveBeenCalled();
    });

    it('元数据修改仅前端局部更新且不发 HTTP 请求', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      const kbCallsBefore = (client.fetchKnowledgeBases as ReturnType<typeof vi.fn>).mock.calls.length;
      const docCallsBefore = (client.fetchDocuments as ReturnType<typeof vi.fn>).mock.calls.length;

      act(() => {
        result.current.handleMetadataSuccess({
          id: 'doc-ready',
          tags: ['新标签', '技术文档'],
        });
      });

      expect((client.fetchKnowledgeBases as ReturnType<typeof vi.fn>).mock.calls.length).toBe(kbCallsBefore);
      expect((client.fetchDocuments as ReturnType<typeof vi.fn>).mock.calls.length).toBe(docCallsBefore);
      expect(result.current.documents[0].tags).toEqual(['新标签', '技术文档']);
    });

    it('新建知识库成功重载列表并自动选中新项', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      const newKb: KnowledgeBaseItem = {
        id: 'new-kb-id',
        name: '新建知识库',
        description: null,
        status: 'ready',
        documentCount: 0,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      };

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([mockKb1, newKb]);
      client.fetchDocuments = vi.fn().mockResolvedValue([]);

      await act(async () => {
        await result.current.handleCreateKbSuccess('new-kb-id');
      });

      expect(result.current.selectedKbId).toBe('new-kb-id');
      expect(result.current.selectedKb?.name).toBe('新建知识库');
    });

    it('全局刷新重载知识库与选中文档', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([mockKb1]);
      client.fetchDocuments = vi.fn().mockResolvedValue([mockDocReady]);

      await act(async () => {
        await result.current.refreshAll();
      });

      expect(client.fetchKnowledgeBases).toHaveBeenCalledTimes(1);
      expect(client.fetchDocuments).toHaveBeenCalledTimes(1);
    });

    it('局部刷新仅重载当前知识库文档', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      const kbCallsBefore = (client.fetchKnowledgeBases as ReturnType<typeof vi.fn>).mock.calls.length;

      await act(async () => {
        await result.current.refreshCurrentDocs();
      });

      expect((client.fetchKnowledgeBases as ReturnType<typeof vi.fn>).mock.calls.length).toBe(kbCallsBefore);
      expect(client.fetchDocuments).toHaveBeenCalledWith('kb-1');
    });

    it('文档删除成功触发知识库列表与文档列表双重刷新', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([{ ...mockKb1, documentCount: 1 }]);
      client.fetchDocuments = vi.fn().mockResolvedValue([]);

      await act(async () => {
        await result.current.handleDocumentDeleteSuccess();
      });

      expect(client.fetchKnowledgeBases).toHaveBeenCalledTimes(1);
      expect(client.fetchDocuments).toHaveBeenCalledWith('kb-1');
      expect(result.current.selectedKb?.documentCount).toBe(1);
      expect(result.current.documents).toEqual([]);
    });

    it('删除知识库成功：重载列表、不重载已删库文档并清空文档内存态', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-1');

      // 删除 kb-1 后列表只剩 kb-2
      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([mockKb2]);
      client.fetchDocuments = vi.fn().mockResolvedValue([mockDocProcessing]);

      await act(async () => {
        await result.current.handleKbDeleteSuccess();
      });

      expect(client.fetchKnowledgeBases).toHaveBeenCalledTimes(1);
      // 不得再拉取已删库的文档
      expect(client.fetchDocuments).not.toHaveBeenCalledWith('kb-1');
      // 选中项自愈到仍存在的知识库，并加载它的文档
      expect(result.current.selectedKbId).toBe('kb-2');
      expect(result.current.documents).toEqual([mockDocProcessing]);
    });

    it('删除知识库后立即清空已删库的文档（不等新库文档加载完成）', async () => {
      // 新知识库的文档请求保持 pending，用于观察「删除完成到新库文档到达」之间的中间态
      let resolveNewDocs: (docs: DocumentItem[]) => void = () => {};
      const pendingDocs = new Promise<DocumentItem[]>((resolve) => {
        resolveNewDocs = resolve;
      });

      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation((kbId: string) =>
          kbId === 'kb-1' ? Promise.resolve([mockDocReady]) : pendingDocs
        ),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.documents).toEqual([mockDocReady]);

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([mockKb2]);

      await act(async () => {
        await result.current.handleKbDeleteSuccess();
      });

      // 已删库的文档必须立即消失，不得在新库文档到达前继续显示
      expect(result.current.documents).toEqual([]);
      expect(result.current.selectedKbId).toBe('kb-2');

      resolveNewDocs([mockDocProcessing]);
    });

    it('删除最后一个知识库后回到空态且不再持有任何文档', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.documents).toEqual([mockDocReady]);

      client.fetchKnowledgeBases = vi.fn().mockResolvedValue([]);
      client.fetchDocuments = vi.fn().mockResolvedValue([]);

      await act(async () => {
        await result.current.handleKbDeleteSuccess();
      });

      expect(result.current.selectedKbId).toBeNull();
      expect(result.current.documents).toEqual([]);
      expect(client.fetchDocuments).not.toHaveBeenCalledWith('kb-1');
    });

    it('删除知识库时作废在途文档请求，迟到响应不会回写已删库文档或重启轮询且清除加载态', async () => {
      let resolveStaleDocs: (docs: DocumentItem[]) => void = () => {};
      const pendingStaleDocs = new Promise<DocumentItem[]>((resolve) => {
        resolveStaleDocs = resolve;
      });
      let docCallIndex = 0;

      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockImplementation((kbId: string) => {
          docCallIndex += 1;
          // 首次挂载返回正常文档；第二次 refreshCurrentDocs 挂起模拟在途请求
          if (kbId === 'kb-1' && docCallIndex === 1) {
            return Promise.resolve([mockDocReady]);
          }
          if (kbId === 'kb-1') {
            return pendingStaleDocs;
          }
          return Promise.resolve([]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(result.current.documents).toEqual([mockDocReady]);

      // 发起刷新 kb-1 文档请求并使其保持在途状态（docsLoading === true）
      let refreshPromise!: Promise<void>;
      await act(async () => {
        refreshPromise = result.current.refreshCurrentDocs();
        await Promise.resolve();
      });
      expect(result.current.docsLoading).toBe(true);

      // 删除 kb-1：令列表重载暂时挂起，以构造删除后尚未切换 selectedKbId 的竞态窗口
      let resolveKbReload: (kbs: KnowledgeBaseItem[]) => void = () => {};
      const pendingKbReload = new Promise<KnowledgeBaseItem[]>((resolve) => {
        resolveKbReload = resolve;
      });
      client.fetchKnowledgeBases = vi.fn().mockReturnValue(pendingKbReload);

      let deletePromise!: Promise<void>;
      await act(async () => {
        deletePromise = result.current.handleKbDeleteSuccess();
        await Promise.resolve();
      });

      // 删除 plan 生效瞬间：已删库文档清空且加载态立即复位为 false
      expect(result.current.documents).toEqual([]);
      expect(result.current.docsLoading).toBe(false);

      // 在途的旧库文档（含 processing）迟到返回：必须被递增后的请求序号丢弃，不回写也不重启轮询
      await act(async () => {
        resolveStaleDocs([mockDocProcessing]);
        await refreshPromise;
        await Promise.resolve();
      });
      expect(result.current.documents).toEqual([]);
      expect(result.current.isPolling).toBe(false);

      // 最后列表重载完成，正常切换到 kb-2
      await act(async () => {
        resolveKbReload([mockKb2]);
        await deletePromise;
      });
      expect(result.current.selectedKbId).toBe('kb-2');
    });

    it('传入 initialKbId 时首屏优先选中指定目标知识库（跨端深链），切为空字符串时回退首项', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result, rerender } = renderHook(
        ({ initialKbId }: { initialKbId?: string | null }) =>
          useKnowledgeLifecycle({ activeTab: 'documents', initialKbId, client }),
        { initialProps: { initialKbId: 'kb-2' as string | null } }
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.selectedKbId).toBe('kb-2');

      // 从 kb-2 切为空字符串 '' 时应传 '' 而非 undefined，从而触发 resolveSelectedKbId 回落至第一项 kb-1
      rerender({ initialKbId: '' });
      await act(async () => {
        await Promise.resolve();
      });
      expect(result.current.selectedKbId).toBe('kb-1');
    });

    it('首屏选库与加载文档之间不存在 loading=false 且 docsLoading=false 的空窗帧（防止深链提前消费），非文档页签及同库刷新不误设', async () => {
      let resolveDocs!: (docs: DocumentItem[]) => void;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(
          () =>
            new Promise<DocumentItem[]>((resolve) => {
              resolveDocs = resolve;
            })
        ),
      };

      const snapshots: Array<{
        loading: boolean;
        docsLoading: boolean;
        selectedKbId: string | null;
      }> = [];

      const { result } = renderHook(() => {
        const res = useKnowledgeLifecycle({ activeTab: 'documents', client });
        snapshots.push({
          loading: res.loading,
          docsLoading: res.docsLoading,
          selectedKbId: res.selectedKbId,
        });
        return res;
      });

      // 等待 fetchKnowledgeBases resolve，此时 fetchDocuments 尚未 resolve
      await act(async () => {
        await Promise.resolve();
      });

      // 不应出现 selectedKbId='kb-1' 且 loading=false 但 docsLoading=false 的空窗帧
      const gapFrame = snapshots.find(
        (s) => s.selectedKbId === 'kb-1' && !s.loading && !s.docsLoading
      );
      expect(gapFrame).toBeUndefined();
      expect(result.current.docsLoading).toBe(true);

      // 解决文档请求后正确落位为 docsLoading=false
      await act(async () => {
        resolveDocs([mockDocReady]);
        await Promise.resolve();
      });
      expect(result.current.docsLoading).toBe(false);

      // 同一知识库刷新列表时（nextSelectedId === selectedKbId，如 kb_delete_success 仅重载库列表），不误置 docsLoading=true 卡死
      await act(async () => {
        await result.current.handleKbDeleteSuccess();
      });
      expect(result.current.docsLoading).toBe(false);

      // activeTab='retrieval' 时，选中知识库后不会将 docsLoading 误置为 true
      const retrievalClient: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([]),
      };
      const { result: retrievalResult } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'retrieval', client: retrievalClient })
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(retrievalResult.current.selectedKbId).toBe('kb-1');
      expect(retrievalResult.current.docsLoading).toBe(false);
    });
  });

  describe('TC05: 串行轮询、切回刷新、最近成功刷新时间与切库隔离', () => {
    it('串行 setTimeout 轮询：前一次慢请求未结束时不并发叠发下一次请求', async () => {
      let callCount = 0;
      let resolveSecond!: (docs: DocumentItem[]) => void;

      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockImplementation(() => {
          callCount += 1;
          if (callCount === 1) {
            return Promise.resolve([{ ...mockDocProcessing, deliveryStage: 'queued' as const }]);
          }
          return new Promise<DocumentItem[]>((resolve) => {
            resolveSecond = resolve;
          });
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', pollingIntervalMs: 3000, client })
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(callCount).toBe(1);
      expect(typeof result.current.lastSyncedAt).toBe('number');

      // 推进 3000ms，发起第 2 次慢请求（暂不 resolve）
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });
      expect(callCount).toBe(2);

      // 再次推进 9000ms，因为第 2 次请求未结束，绝不允许重叠发起第 3 次
      await act(async () => {
        vi.advanceTimersByTime(9000);
        await Promise.resolve();
      });
      expect(callCount).toBe(2);

      // 慢请求完成后，再推进 3000ms 才会调度第 3 次
      await act(async () => {
        resolveSecond([{ ...mockDocProcessing, deliveryStage: 'processing' }]);
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });
      expect(callCount).toBe(3);
    });

    it('页面切回可见且处于 documents 视图时立即刷新并更新 lastSyncedAt', async () => {
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1]),
        fetchDocuments: vi.fn().mockResolvedValue([mockDocReady]),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(client.fetchDocuments).toHaveBeenCalledTimes(1);
      const firstSyncedAt = result.current.lastSyncedAt;
      expect(firstSyncedAt).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(5000);
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });

      expect(client.fetchDocuments).toHaveBeenCalledTimes(2);
      expect((result.current.lastSyncedAt ?? 0) >= (firstSyncedAt ?? 0)).toBe(true);
    });

    it('切换知识库取消旧定时器并拦截旧库迟到响应', async () => {
      let resolveOld!: (docs: DocumentItem[]) => void;
      const client: KnowledgeApiClient = {
        fetchKnowledgeBases: vi.fn().mockResolvedValue([mockKb1, mockKb2]),
        fetchDocuments: vi.fn().mockImplementation((kbId) => {
          if (kbId === 'kb-1') {
            return new Promise<DocumentItem[]>((resolve) => {
              resolveOld = resolve;
            });
          }
          return Promise.resolve([{ ...mockDocReady, id: 'doc-kb2', name: '新库文档.md' }]);
        }),
      };

      const { result } = renderHook(() =>
        useKnowledgeLifecycle({ activeTab: 'documents', client })
      );

      await act(async () => {
        await Promise.resolve();
      });

      // 立刻切到 kb-2
      await act(async () => {
        result.current.setSelectedKbId('kb-2');
        await Promise.resolve();
      });
      expect(result.current.documents.map((d) => d.id)).toEqual(['doc-kb2']);

      // 旧库迟到返回，不得混入当前库列表
      await act(async () => {
        resolveOld([{ ...mockDocProcessing, id: 'doc-kb1-stale', name: '旧库文档.md' }]);
        await Promise.resolve();
      });
      expect(result.current.documents.map((d) => d.id)).toEqual(['doc-kb2']);
    });
  });
});
