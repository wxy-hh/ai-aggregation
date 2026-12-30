import * as React from 'react';
import { fetchWithAuth } from '@/lib/api/client';
import {
  resolveSelectedKbId,
  shouldPollDocuments,
  resolveRefreshScope,
  type KnowledgeBaseItem,
  type DocumentItem,
  type RefreshScopePlan,
} from './knowledge-lifecycle-rules';

export interface KnowledgeApiClient {
  fetchKnowledgeBases: () => Promise<KnowledgeBaseItem[]>;
  fetchDocuments: (kbId: string) => Promise<DocumentItem[]>;
}

const defaultApiClient: KnowledgeApiClient = {
  fetchKnowledgeBases: async () => {
    const res = await fetchWithAuth('/api/knowledge-bases');
    const json = await res.json();
    if (res.ok && json.success) {
      return json.data?.knowledgeBases || [];
    }
    throw new Error(json.error || json.message || '加载知识库列表失败');
  },
  fetchDocuments: async (kbId: string) => {
    const res = await fetchWithAuth(`/api/knowledge-bases/${kbId}/documents`);
    const json = await res.json();
    if (res.ok && json.success) {
      return json.data?.documents || [];
    }
    throw new Error(json.error || json.message || '加载文档列表失败');
  },
};

export interface UseKnowledgeLifecycleOptions {
  activeTab: string;
  pollingIntervalMs?: number;
  client?: KnowledgeApiClient;
  /** 可选首屏目标知识库 ID（如从飞书深链 ?kbId=&docId= 进入时优先选中） */
  initialKbId?: string | null;
}

export interface UseKnowledgeLifecycleResult {
  knowledgeBases: KnowledgeBaseItem[];
  selectedKbId: string | null;
  selectedKb: KnowledgeBaseItem | undefined;
  documents: DocumentItem[];
  loading: boolean;
  docsLoading: boolean;
  isPolling: boolean;
  /** 最近一次成功刷新文档列表的时间戳（毫秒） */
  lastSyncedAt: number | null;

  setSelectedKbId: (id: string | null) => void;
  refreshAll: () => Promise<void>;
  refreshCurrentDocs: () => Promise<void>;
  handleFileUploadSuccess: () => Promise<void>;
  handleUrlImportSuccess: () => Promise<void>;
  handleMetadataSuccess: (patch: { id: string; tags: string[] }) => void;
  handleCreateKbSuccess: (newKbId: string) => Promise<void>;
  handleDocumentDeleteSuccess: () => Promise<void>;
  handleKbDeleteSuccess: () => Promise<void>;
}

export function useKnowledgeLifecycle(
  options: UseKnowledgeLifecycleOptions
): UseKnowledgeLifecycleResult {
  const { activeTab, pollingIntervalMs = 3000, client = defaultApiClient, initialKbId } = options;

  const [knowledgeBases, setKnowledgeBases] = React.useState<KnowledgeBaseItem[]>([]);
  const [selectedKbId, setSelectedKbIdState] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [documents, setDocuments] = React.useState<DocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = React.useState(false);
  const [lastSyncedAt, setLastSyncedAt] = React.useState<number | null>(null);

  // 竞态保护与同步引用
  const selectedKbIdRef = React.useRef<string | null>(selectedKbId);
  selectedKbIdRef.current = selectedKbId;

  const activeTabRef = React.useRef(activeTab);
  activeTabRef.current = activeTab;

  const docRequestIdRef = React.useRef(0);
  const pollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // 清理在途轮询定时器
  const clearPollTimer = React.useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // 安全切换选中知识库：递增请求序号并取消旧库轮询定时器，彻底隔离迟到响应
  const setSelectedKbId = React.useCallback(
    (id: string | null) => {
      if (selectedKbIdRef.current !== id) {
        docRequestIdRef.current += 1;
        clearPollTimer();
      }
      selectedKbIdRef.current = id;
      setSelectedKbIdState(id);
    },
    [clearPollTimer]
  );

  // 加载文档列表（具备请求序号、竞态阻断与最近成功刷新时间记录）
  const loadDocuments = React.useCallback(
    async (kbId: string, options?: { silent?: boolean }) => {
      const requestId = ++docRequestIdRef.current;
      if (!options?.silent) {
        setDocsLoading(true);
      }
      try {
        const docs = await client.fetchDocuments(kbId);
        // 竞态检查：若当前请求并非最新请求，或知识库已切换，静默丢弃
        if (docRequestIdRef.current !== requestId || selectedKbIdRef.current !== kbId) {
          return;
        }
        setDocuments(docs);
        setLastSyncedAt(Date.now());
      } catch (err) {
        if (docRequestIdRef.current !== requestId || selectedKbIdRef.current !== kbId) {
          return;
        }
        console.error('[knowledge-lifecycle] 加载文档列表失败:', err);
      } finally {
        if (docRequestIdRef.current === requestId && selectedKbIdRef.current === kbId) {
          if (!options?.silent) {
            setDocsLoading(false);
          }
        }
      }
    },
    [client]
  );

  // 加载知识库列表并自愈选择
  const loadKnowledgeBases = React.useCallback(
    async (preferredSelectId?: string) => {
      try {
        setLoading(true);
        const list = await client.fetchKnowledgeBases();
        setKnowledgeBases(list);

        // 自愈裁决当前选区
        const nextSelectedId = resolveSelectedKbId(
          preferredSelectId ?? selectedKbIdRef.current,
          list
        );
        // 切换/首屏选中有效库且处于文档视图时，提前将 docsLoading 置为 true，
        // 避免 loading=false 与下一轮 useEffect 触发 loadDocuments 之间出现一帧无保护空窗导致深链提前消费。
        if (
          nextSelectedId &&
          activeTabRef.current === 'documents' &&
          nextSelectedId !== selectedKbIdRef.current
        ) {
          setDocsLoading(true);
        }
        setSelectedKbId(nextSelectedId);
      } catch (err) {
        console.error('[knowledge-lifecycle] 加载知识库列表失败:', err);
      } finally {
        setLoading(false);
      }
    },
    [client, setSelectedKbId]
  );

  // 首屏自动加载知识库列表
  React.useEffect(() => {
    loadKnowledgeBases(initialKbId ?? undefined);
  }, [loadKnowledgeBases, initialKbId]);

  // 当选中知识库或活跃 Tab 变化时加载文档
  React.useEffect(() => {
    if (selectedKbId && activeTab === 'documents') {
      loadDocuments(selectedKbId);
    } else if (!selectedKbId) {
      setDocuments([]);
    }
  }, [selectedKbId, activeTab, loadDocuments]);

  // 受控串行轮询判定与调度：前一次请求结束后才调度下一次 setTimeout，杜绝并发叠发
  const isPolling = shouldPollDocuments({
    selectedKbId,
    activeTab,
    documents,
  });

  React.useEffect(() => {
    if (!isPolling || !selectedKbId) {
      clearPollTimer();
      return;
    }

    let cancelled = false;
    const currentKbId = selectedKbId;

    const scheduleNext = () => {
      if (cancelled) return;
      clearPollTimer();
      pollTimerRef.current = setTimeout(async () => {
        if (cancelled) return;
        await loadDocuments(currentKbId, { silent: true });
        if (!cancelled && selectedKbIdRef.current === currentKbId && activeTabRef.current === 'documents') { // qa-mutate-ignore: cleanup 已前置置 cancelled=true，ref 比对为双重防御
          scheduleNext();
        }
      }, pollingIntervalMs);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      clearPollTimer();
    };
  }, [isPolling, selectedKbId, pollingIntervalMs, loadDocuments, clearPollTimer]);

  // 页面从后台切回可见且处于文档管理视图时，立即静默刷新一次文档列表
  React.useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        activeTabRef.current === 'documents' &&
        selectedKbIdRef.current
      ) {
        void loadDocuments(selectedKbIdRef.current, { silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadDocuments]);

  // 统一由纯规则规划器 (KnowledgeRefreshScope) 驱动定向刷新执行
  const applyRefreshPlan = React.useCallback(
    async (plan: RefreshScopePlan) => {
      const promises: Promise<unknown>[] = [];
      const targetId = plan.targetKbId ?? selectedKbIdRef.current;

      if (plan.reloadKnowledgeBases) {
        promises.push(loadKnowledgeBases(targetId ?? undefined));
      }
      if (plan.reloadDocuments && targetId) {
        promises.push(loadDocuments(targetId));
      }
      if (plan.clearLocalDocuments === true) {
        // 知识库已被删除：递增请求序号作废所有在途文档请求，并立即抹掉内存文档与加载态，
        // 避免已删库的在途响应回写 documents 或重启 3 秒轮询。
        // 显式与 true 比较（而非真值判断）：让该分支可被变异门禁覆盖，
        // 由「删除后立即清空文档」与「在途文档请求丢弃」回归测试承担击杀。
        docRequestIdRef.current += 1;
        setDocuments([]);
        setDocsLoading(false);
      }
      if (plan.patchLocalDocument) {
        const { id, tags } = plan.patchLocalDocument;
        if (tags) {
          setDocuments((prev) =>
            prev.map((d) => (d.id === id ? { ...d, tags } : d))
          );
        }
      }

      if (promises.length > 0) {
        await Promise.all(promises);
      }
    },
    [loadKnowledgeBases, loadDocuments]
  );

  // 定向刷新动作
  const handleFileUploadSuccess = React.useCallback(async () => {
    const plan = resolveRefreshScope('file_upload_success', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  const handleUrlImportSuccess = React.useCallback(async () => {
    const plan = resolveRefreshScope('url_import_success', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  const handleMetadataSuccess = React.useCallback(
    (patch: { id: string; tags: string[] }) => {
      const plan = resolveRefreshScope('metadata_update_success', {
        currentSelectedKbId: selectedKbIdRef.current,
        metadataPatch: patch,
      });
      applyRefreshPlan(plan);
    },
    [applyRefreshPlan]
  );

  const handleCreateKbSuccess = React.useCallback(
    async (newKbId: string) => {
      const plan = resolveRefreshScope('kb_create_success', {
        currentSelectedKbId: selectedKbIdRef.current,
        newKbId,
      });
      await applyRefreshPlan(plan);
    },
    [applyRefreshPlan]
  );

  const handleDocumentDeleteSuccess = React.useCallback(async () => {
    const plan = resolveRefreshScope('doc_delete_success', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  // 知识库删除成功：只重载知识库列表，选中项自愈由列表重载完成
  const handleKbDeleteSuccess = React.useCallback(async () => {
    const plan = resolveRefreshScope('kb_delete_success', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  const refreshAll = React.useCallback(async () => {
    const plan = resolveRefreshScope('top_refresh_click', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  const refreshCurrentDocs = React.useCallback(async () => {
    const plan = resolveRefreshScope('tab_doc_refresh_click', {
      currentSelectedKbId: selectedKbIdRef.current,
    });
    await applyRefreshPlan(plan);
  }, [applyRefreshPlan]);

  const selectedKb = React.useMemo(() => {
    return knowledgeBases.find((kb) => kb.id === selectedKbId);
  }, [knowledgeBases, selectedKbId]);

  return {
    knowledgeBases,
    selectedKbId,
    selectedKb,
    documents,
    loading,
    docsLoading,
    isPolling,
    lastSyncedAt,

    setSelectedKbId,
    refreshAll,
    refreshCurrentDocs,
    handleFileUploadSuccess,
    handleUrlImportSuccess,
    handleMetadataSuccess,
    handleCreateKbSuccess,
    handleDocumentDeleteSuccess,
    handleKbDeleteSuccess,
  };
}
