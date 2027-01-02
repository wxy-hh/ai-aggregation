'use client';

/**
 * 知识库工作区组件 (KnowledgeWorkspace)
 *
 * 核心设计契约：
 * 1. 森雾 (Quiet Green) 双栏工作台：
 *    - 桌面端（lg+）：左侧悬浮玻璃目录栏（知识库列表 + 森雾索引概览卡）+ 右侧主工作区
 *    - 移动端（< lg）：单列自然流式布局，顶部知识库横向切换条，最小触控区域 >= 44px，无嵌套双滚动
 * 2. 详情视图三 Tab（对齐 QA-003）：
 *    - role="tab" text="文档管理"：默认打开，支持关键词搜索、状态筛选、列表/卡片视图切换、上传与网页导入
 *    - role="tab" text="检索调试"：加载 RetrievalDebugger 组件
 *    - role="tab" text="问答对 (FAQ)"：加载 FaqManagementPanel 组件
 * 3. 完整保留 QA-002 / QA-017 / TC05 契约与全部 data-testid 钩子
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import '@/styles/knowledge-surface.css';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toast } from 'sonner';
import { fetchWithAuth } from '@/lib/api/client';
import { fetchChannelsOverview } from '@/lib/api/channels';
import { RetrievalDebugger } from './_components/retrieval-debugger';
import { DocumentPreviewDrawer } from './_components/document-preview-drawer';
import { FaqManagementPanel } from './_components/faq-management-panel';
import { UrlImportDialog } from './_components/url-import-dialog';
import { DocumentMetadataDialog } from './_components/document-metadata-dialog';
import { useKnowledgeLifecycle } from './_lib/use-knowledge-lifecycle';
import {
  type KnowledgeBaseItem,
  type DocumentItem,
} from './_lib/knowledge-lifecycle-rules';
import {
  deriveDocumentDeliveryStage,
  formatDocumentDeliveryLabel,
  formatDocumentVersionSummary,
} from '@repo/shared';
import {
  BookOpen,
  ArrowLeft,
  Plus,
  FileText,
  Search,
  Upload,
  RefreshCw,
  Eye,
  HelpCircle,
  Globe,
  Tag,
  List,
  LayoutGrid,
  AlertCircle,
  X,
  Trash2,
  MoreHorizontal,
  Smartphone,
} from 'lucide-react';

const FeishuConnectModal = dynamic(
  () =>
    import('@/app/channels/_components/feishu-connect-modal').then(
      (mod) => mod.FeishuConnectModal
    ),
  { ssr: false } // qa-mutate-ignore: 客户端动态分包选项，单测环境无 SSR 差异
);

export type { KnowledgeBaseItem, DocumentItem };

type StatusFilter = 'all' | 'ready' | 'failed' | 'processing';
type DocViewMode = 'list' | 'grid';

function getDocumentFormatMeta(doc: DocumentItem): {
  label: string;
  badgeClass: string;
} {
  const lowerName = doc.name.toLowerCase();
  if (doc.sourceType === 'chat_artifact') {
    return {
      label: '来自对话',
      badgeClass:
        'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20',
    };
  }
  if (doc.sourceType === 'url') {
    return {
      label: '网页',
      badgeClass:
        'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
    };
  }
  if (lowerName.endsWith('.docx')) {
    return {
      label: 'Word',
      badgeClass:
        'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20',
    };
  }
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.csv')) {
    return {
      label: '表格',
      badgeClass:
        'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
    };
  }
  if (lowerName.endsWith('.pdf')) {
    return {
      label: 'PDF',
      badgeClass:
        'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20',
    };
  }
  return {
    label: '文本',
    badgeClass:
      'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20',
  };
}

export function KnowledgeWorkspace() {
  const [activeTab, setActiveTab] = React.useState('documents');
  const [docSearch, setDocSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all');
  const [viewMode, setViewMode] = React.useState<DocViewMode>('list');
  const [feishuModalOpen, setFeishuModalOpen] = React.useState(false);

  // 解析跨端深链入口 ?kbId=&docId=&tab=faqs&faqId=&fromChat=1&conversationId=...，首屏消费后清理深链参数防止刷新重复弹窗
  const deepLinkTargetRef = React.useRef<{
    kbId: string | null;
    docId: string | null;
    tab: string | null;
    faqId: string | null;
    consumed: boolean;
  }>({ kbId: null, docId: null, tab: null, faqId: null, consumed: false }); // qa-mutate-ignore: initialKbId 非空时在下方 useMemo 同步重置 consumed，空时因条件提前返回

  const [returnToChatHref, setReturnToChatHref] = React.useState<string | null>(null);
  const [highlightedFaqId, setHighlightedFaqId] = React.useState<string | null>(null);

  const initialKbId = React.useMemo(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const kbId = params.get('kbId');
    const docId = params.get('docId');
    const tab = params.get('tab');
    const faqId = params.get('faqId');
    if (kbId || docId || tab || faqId) {
      deepLinkTargetRef.current = { kbId, docId, tab, faqId, consumed: false };
    }
    return kbId;
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('fromChat') === '1') {
      const convId = params.get('conversationId')?.trim();
      const targetHref = convId
        ? `/chat?conversationId=${encodeURIComponent(convId)}&restoreScroll=1`
        : '/chat?restoreScroll=1';
      setReturnToChatHref(targetHref);
    } else {
      setReturnToChatHref(null);
    }
  }, []);

  const {
    knowledgeBases,
    selectedKbId,
    selectedKb,
    documents,
    loading,
    docsLoading,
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
  } = useKnowledgeLifecycle({ activeTab, initialKbId });

  const handleOpenFeishuGuide = React.useCallback(async () => {
    try {
      const overview = await fetchChannelsOverview();
      if (overview.feishu.status === 'connected') {
        toast.success(
          `飞书机器人已在线，直接转发文档、链接或截图到飞书即可自动归入《${
            selectedKb?.name || '默认知识库'
          }》`
        );
        return;
      }
    } catch {
      // 未绑定或请求失败时原位唤起扫码绑定弹层
    }
    setFeishuModalOpen(true);
  }, [selectedKb?.name]);

  // 多选与删除确认弹窗状态
  const [selectedDocIds, setSelectedDocIds] = React.useState<Set<string>>(() => new Set());
  const [deleteConfirmDocs, setDeleteConfirmDocs] = React.useState<DocumentItem[]>([]);
  const [deleteSubmitting, setDeleteSubmitting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // 切换知识库时清空文档筛选条件与勾选态
  React.useEffect(() => {
    setDocSearch('');
    setStatusFilter('all');
    setSelectedDocIds(new Set());
  }, [selectedKbId]);

  // 跨端深链自动定位 docId 或切换至 FAQ Tab 并透传 highlightFaqId，同时清理 URL 参数防刷新重复弹出
  React.useEffect(() => {
    const target = deepLinkTargetRef.current;
    if (target.consumed || loading || docsLoading) return;
    if (!target.kbId && !target.docId && !target.tab && !target.faqId) return;

    const cleanDeepLinkUrl = () => {
      if (typeof window === 'undefined') return;
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('kbId');
      nextUrl.searchParams.delete('docId');
      nextUrl.searchParams.delete('tab');
      nextUrl.searchParams.delete('faqId');
      window.history.replaceState(null, '', `${nextUrl.pathname}${nextUrl.search}`);
    };

    if (target.kbId && selectedKbId !== target.kbId) {
      if (knowledgeBases.length > 0 && !knowledgeBases.some((k) => k.id === target.kbId)) {
        target.consumed = true;
        cleanDeepLinkUrl();
      }
      return;
    }

    if (target.tab === 'faqs' || target.faqId) {
      target.consumed = true;
      setActiveTab('faqs');
      if (target.faqId) {
        setHighlightedFaqId(target.faqId);
      }
      cleanDeepLinkUrl();
      return;
    }

    if (!target.docId) {
      target.consumed = true;
      cleanDeepLinkUrl();
      return;
    }

    const matched = documents.find((d) => d.id === target.docId);
    if (matched) {
      target.consumed = true;
      cleanDeepLinkUrl();
      setPreviewState({
        isOpen: true,
        documentId: matched.id,
        documentName: matched.name,
        documentVersion: matched.version,
        initialStatus: matched.status,
        initialErrorMessage: matched.errorMessage,
        sourceUrl: matched.sourceUrl,
      });
    } else if (!docsLoading && selectedKbId) {
      target.consumed = true;
      cleanDeepLinkUrl();
    }
  }, [loading, docsLoading, selectedKbId, knowledgeBases, documents]);

  // 搜索词或状态筛选变化时清空勾选态，避免误删不可见文档
  React.useEffect(() => {
    setSelectedDocIds(new Set());
  }, [docSearch, statusFilter]);

  // 文档列表刷新后自动剔除已不存在的勾选 ID
  React.useEffect(() => {
    const validIds = new Set(documents.map((d) => d.id));
    setSelectedDocIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [documents]);

  // 新建知识库弹窗状态
  const [isCreateOpen, setIsCreateOpen] = React.useState(false);
  const [newKbName, setNewKbName] = React.useState('');
  const [newKbDesc, setNewKbDesc] = React.useState('');
  const [createSubmitting, setCreateSubmitting] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  // 网页外链导入弹窗状态 (ADR-0028)
  const [isUrlImportOpen, setIsUrlImportOpen] = React.useState(false);

  // 知识库「更多」菜单与删除确认弹窗状态 (ADR-0090)
  const [isKbMenuOpen, setIsKbMenuOpen] = React.useState(false);
  const [isKbDeleteOpen, setIsKbDeleteOpen] = React.useState(false);
  const [kbDeleteImpact, setKbDeleteImpact] = React.useState<{
    documentCount: number | string;
    chunkCount: number | string;
    faqCount: number | string;
  } | null>(null);
  const [kbDeleteSubmitting, setKbDeleteSubmitting] = React.useState(false);
  const [kbDeleteError, setKbDeleteError] = React.useState<string | null>(null);
  // 影响面明细请求序号：用于丢弃过期响应（切换知识库 / 关闭重开弹窗）
  const kbDetailRequestIdRef = React.useRef(0);

  // 文件上传状态与引用 (ADR-0029)
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);
  // 同名上传确认弹框状态：首次 409 同名冲突时暂存文件与同一 requestId，确认后复用重传
  const [pendingReupload, setPendingReupload] = React.useState<{
    file: File;
    requestId: string;
    existing: {
      id: string;
      name: string;
      currentVersion: number;
      servingVersion?: number | null;
    };
  } | null>(null);

  // 文档预览抽屉状态
  const [previewState, setPreviewState] = React.useState<{
    isOpen: boolean;
    documentId: string | null;
    documentName?: string;
    documentVersion?: number;
    initialStatus?: 'pending' | 'processing' | 'ready' | 'failed';
    initialErrorMessage?: string | null;
    sourceUrl?: string | null;
  }>({
    isOpen: false,
    documentId: null,
  });

  // 文档多维标签与元数据编辑弹窗状态 (ADR-0032 / KB-META-FILTER)
  const [metadataTargetDoc, setMetadataTargetDoc] = React.useState<DocumentItem | null>(null);

  // 当前知识库文档统计（供左侧森雾概览卡与筛选胶囊展示）
  const docStats = React.useMemo(() => {
    let totalChunks = 0;
    let readyCount = 0;
    let failedCount = 0;
    let processingCount = 0;

    for (const doc of documents) {
      totalChunks += doc.chunkCount || 0;
      const stage = deriveDocumentDeliveryStage(doc.status, doc.deliveryStage);
      if (stage === 'ready') readyCount += 1;
      else if (stage === 'failed') failedCount += 1;
      else processingCount += 1;
    }

    const readyRate =
      documents.length > 0
        ? `${Math.round((readyCount / documents.length) * 1000) / 10}%`
        : '—';

    return {
      totalChunks,
      readyCount,
      failedCount,
      processingCount,
      readyRate,
    };
  }, [documents]);

  // 文档关键词与状态过滤
  const filteredDocuments = React.useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return documents.filter((doc) => {
      if (statusFilter === 'ready' && doc.status !== 'ready') return false;
      if (statusFilter === 'failed' && doc.status !== 'failed') return false;
      if (
        statusFilter === 'processing' &&
        doc.status !== 'pending' &&
        doc.status !== 'processing'
      ) {
        return false;
      }
      if (!q) return true;
      const { label } = getDocumentFormatMeta(doc);
      return (
        doc.name.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q) ||
        (doc.tags?.some((tag) => tag.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [documents, docSearch, statusFilter]);

  const visibleDocIds = React.useMemo(
    () => filteredDocuments.map((doc) => doc.id),
    [filteredDocuments]
  );

  const selectedVisibleDocs = React.useMemo(
    () => filteredDocuments.filter((doc) => selectedDocIds.has(doc.id)),
    [filteredDocuments, selectedDocIds]
  );

  const allVisibleSelected =
    visibleDocIds.length > 0 && visibleDocIds.every((id) => selectedDocIds.has(id));
  const someVisibleSelected =
    visibleDocIds.some((id) => selectedDocIds.has(id)) && !allVisibleSelected;

  const listSelectAllRef = React.useRef<HTMLInputElement>(null);
  const barSelectAllRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (listSelectAllRef.current) {
      listSelectAllRef.current.indeterminate = someVisibleSelected;
    }
    if (barSelectAllRef.current) {
      barSelectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleSelectDoc = React.useCallback((docId: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);

  const toggleSelectAllVisible = React.useCallback(() => {
    setSelectedDocIds((prev) => {
      if (visibleDocIds.length === 0) return prev;
      const isAllSelected = visibleDocIds.every((id) => prev.has(id));
      if (isAllSelected) {
        return new Set();
      }
      return new Set(visibleDocIds);
    });
  }, [visibleDocIds]);

  const clearSelection = React.useCallback(() => {
    setSelectedDocIds(new Set());
  }, []);

  const requestDeleteDocs = React.useCallback((targets: DocumentItem[]) => {
    if (targets.length === 0) return;
    setDeleteError(null);
    setDeleteConfirmDocs(targets);
  }, []);

  const handleConfirmDelete = React.useCallback(async () => {
    if (!selectedKbId || deleteConfirmDocs.length === 0 || deleteSubmitting) return;

    setDeleteSubmitting(true);
    setDeleteError(null);

    try {
      const targetIds = deleteConfirmDocs.map((doc) => doc.id);
      const isBatch = targetIds.length > 1;

      const res = isBatch
        ? await fetchWithAuth(`/api/knowledge-bases/${selectedKbId}/documents`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ documentIds: targetIds }),
          })
        : await fetchWithAuth(
            `/api/knowledge-bases/${selectedKbId}/documents/${targetIds[0]}`,
            {
              method: 'DELETE',
            }
          );

      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '删除文档失败，请稍后重试');
      }

      const deletedIdSet = new Set(targetIds);
      setDeleteConfirmDocs([]);
      setSelectedDocIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        deletedIdSet.forEach((id) => next.delete(id));
        return next;
      });

      setPreviewState((prev) =>
        prev.isOpen && prev.documentId && deletedIdSet.has(prev.documentId)
          ? { isOpen: false, documentId: null }
          : prev
      );

      await handleDocumentDeleteSuccess();

      if (isBatch) {
        const deletedCount =
          typeof json.data?.deletedCount === 'number'
            ? json.data.deletedCount
            : targetIds.length;
        toast.success(`已删除 ${deletedCount} 篇文档`);
      } else {
        toast.success(`已删除文档「${deleteConfirmDocs[0].name}」`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除文档失败，请稍后重试';
      console.error('[knowledge] 删除文档失败:', err);
      setDeleteError(msg);
      toast.error(msg);
    } finally {
      setDeleteSubmitting(false);
    }
  }, [selectedKbId, deleteConfirmDocs, deleteSubmitting, handleDocumentDeleteSuccess]);

  // 打开知识库删除确认弹窗，并行拉取删除影响面明细 (ADR-0090)
  const handleOpenKbDeleteDialog = React.useCallback(async () => {
    if (!selectedKbId) return;

    // 「更多」菜单的收起由 Popover 的 onOpenChange 统一驱动（Radix 在浮层外交互时请求关闭）
    setKbDeleteError(null);
    setKbDeleteImpact(null);
    setIsKbDeleteOpen(true);

    // 请求序号：过期响应必须丢弃，避免把上一个库的明细写进当前库的弹窗
    const requestId = ++kbDetailRequestIdRef.current;

    try {
      const res = await fetchWithAuth(`/api/knowledge-bases/${selectedKbId}`);
      const json = await res.json().catch(() => ({}));
      if (kbDetailRequestIdRef.current !== requestId) return;
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '加载知识库信息失败');
      }
      const kb = json.data?.knowledgeBase;
      setKbDeleteImpact({
        // 缺字段时显示占位符；真实计数 0 必须如实显示 0
        documentCount: kb?.documentCount ?? '—',
        chunkCount: kb?.chunkCount ?? '—',
        faqCount: kb?.faqCount ?? '—',
      });
    } catch (err: unknown) {
      if (kbDetailRequestIdRef.current !== requestId) return;
      const msg = err instanceof Error ? err.message : '加载知识库信息失败';
      console.error('[knowledge] 加载知识库影响面失败:', err);
      setKbDeleteError(msg);
    }
  }, [selectedKbId]);

  // 确认删除知识库：物理级联删除，不可逆
  const handleConfirmKbDelete = React.useCallback(async () => {
    if (!selectedKbId || kbDeleteSubmitting) return;

    setKbDeleteSubmitting(true);
    setKbDeleteError(null);

    try {
      const res = await fetchWithAuth(`/api/knowledge-bases/${selectedKbId}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '删除知识库失败，请稍后重试');
      }

      const residualObjects =
        typeof json.data?.residualObjects === 'number' ? json.data.residualObjects : 0;

      setIsKbDeleteOpen(false);
      setKbDeleteImpact(null);
      toast.success('知识库已删除');
      if (residualObjects > 0) {
        toast.warning(`知识库已删除，但有 ${residualObjects} 个存储对象未能回收`);
      }

      await handleKbDeleteSuccess();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除知识库失败，请稍后重试';
      console.error('[knowledge] 删除知识库失败:', err);
      setKbDeleteError(msg);
      toast.error(msg);
    } finally {
      setKbDeleteSubmitting(false);
    }
  }, [selectedKbId, kbDeleteSubmitting, handleKbDeleteSuccess]);

  const openDocumentPreview = React.useCallback((doc: DocumentItem) => {
    setPreviewState({
      isOpen: true,
      documentId: doc.id,
      documentName: doc.name,
      documentVersion: doc.servingVersion ?? doc.version,
      initialStatus: doc.servingVersion != null ? 'ready' : doc.status,
      initialErrorMessage: doc.servingVersion != null ? null : doc.errorMessage,
      sourceUrl: doc.sourceUrl,
    });
  }, []);

  /**
   * 执行一次文件上传请求。
   * - 成功：调用 handleFileUploadSuccess 刷新列表并返回 success
   * - 命中同名首次确认（409 且附带 existingDocument）：返回 confirm，不报错也不重传
   * - 其余失败（含版本冲突 409）：返回 error 供调用方关闭弹框并提示，避免重弹同名确认框死循环
   */
  const uploadFile = async (
    file: File,
    extra?: { documentId: string; expectedVersion: number },
    requestId?: string
  ): Promise<
    | { kind: 'success' }
    | {
        kind: 'confirm';
        existing: {
          id: string;
          name: string;
          currentVersion: number;
          servingVersion?: number | null;
        };
      }
    | { kind: 'error'; message: string }
  > => {
    if (!selectedKbId) {
      return { kind: 'error', message: '请先选择知识库' };
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (requestId) {
        formData.append('requestId', requestId);
      }
      if (extra) {
        formData.append('documentId', extra.documentId);
        formData.append('expectedVersion', String(extra.expectedVersion));
      }

      const res = await fetchWithAuth(`/api/knowledge-bases/${selectedKbId}/documents`, {
        method: 'POST',
        body: formData,
      });

      const json = await res.json().catch(() => ({}));
      // createErrorResponse 将第 4 个参数序列化在 details 字段下；兼容顶层字段兜底
      const existingCandidate =
        json?.details?.existingDocument ?? json?.existingDocument ?? null;

      if (
        res.status === 409 &&
        existingCandidate &&
        typeof existingCandidate.id === 'string' &&
        typeof existingCandidate.currentVersion === 'number'
      ) {
        return { kind: 'confirm', existing: existingCandidate };
      }

      if (!res.ok || !json.success) {
        const currentVersion = json?.details?.currentVersion;
        const isVersionConflict =
          res.status === 409 && typeof currentVersion === 'number';
        const message = isVersionConflict
          ? `文档已被更新（当前最新提交版本 v${currentVersion}），请刷新后重试`
          : json.error || '上传文档失败';
        return { kind: 'error', message };
      }

      await handleFileUploadSuccess();
      return { kind: 'success' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '上传失败，请重试';
      console.error('[knowledge] 上传文档异常:', err);
      return { kind: 'error', message: msg };
    } finally {
      setUploading(false);
    }
  };

  // 处理文档本地文件上传：单次文件选择生成一个 requestId，确认重传与幂等重试复用同一 requestId
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedKbId) return;

    e.target.value = '';

    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.doc') || lowerName.endsWith('.xls')) {
      toast.error('暂不支持老旧的 .doc/.xls 格式，请在 Office 或 WPS 中另存为 .docx/.xlsx 后重新上传');
      return;
    }

    const requestId =
      globalThis.crypto?.randomUUID?.() ??
      `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const result = await uploadFile(file, undefined, requestId);
    if (result.kind === 'confirm') {
      setPendingReupload({ file, requestId, existing: result.existing });
    } else if (result.kind === 'error') {
      toast.error(result.message);
    }
  };

  // 确认更新同名文档：携带目标 documentId 与看到的 expectedVersion 重传；若间隙内版本被推进则关闭弹框并提示冲突
  const handleConfirmReupload = async () => {
    if (!pendingReupload || uploading) return;

    const target = pendingReupload;
    const result = await uploadFile(
      target.file,
      {
        documentId: target.existing.id,
        expectedVersion: target.existing.currentVersion,
      },
      target.requestId
    );

    if (result.kind === 'success') {
      setPendingReupload(null);
      return;
    }

    // 普通版本冲突或其他失败一律关闭确认弹框，绝不重开同名确认框造成死循环
    setPendingReupload(null);
    if (result.kind === 'error') {
      toast.error(result.message);
    } else {
      toast.error('文档版本状态已变化，请刷新列表后重新上传');
    }
  };

  // 创建知识库提交
  const handleCreateKnowledgeBase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKbName.trim()) {
      setCreateError('知识库名称不能为空');
      return;
    }

    setCreateSubmitting(true);
    setCreateError(null);

    try {
      const res = await fetchWithAuth('/api/knowledge-bases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKbName.trim(),
          description: newKbDesc.trim() || undefined,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '创建知识库失败');
      }

      setIsCreateOpen(false);
      setNewKbName('');
      setNewKbDesc('');
      if (json.data?.knowledgeBase?.id) {
        await handleCreateKbSuccess(json.data.knowledgeBase.id);
      } else {
        await refreshAll();
      }
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : '创建失败，请重试');
    } finally {
      setCreateSubmitting(false);
    }
  };

  /** 格式化下次重试时间或最近成功刷新时间（本地时分秒） */
  const formatClockTime = (value: string | number | null | undefined) => {
    if (value == null) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  };

  /** 渲染五态文档投递状态胶囊（严格区分已接收等待投递、已排队/等待重试、处理中、已可检索、失败/文件异常） */
  const renderStatusPill = (doc: DocumentItem) => {
    const stage = deriveDocumentDeliveryStage(doc.status, doc.deliveryStage);
    const label = formatDocumentDeliveryLabel(stage, {
      isFatal: doc.isFatal,
      attemptCount: doc.attemptCount,
      maxAttempts: doc.maxAttempts,
      nextRetryAt: doc.nextRetryAt,
    });
    if (stage === 'ready') {
      return (
        <span className="kb-status-ready inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>{label}</span>
        </span>
      );
    }
    if (stage === 'failed') {
      return (
        <span className="kb-status-failed inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0">
          <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
          <span>{label}</span>
        </span>
      );
    }
    return (
      <span className="kb-status-processing inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0">
        <span
          className={`h-1.5 w-1.5 rounded-full bg-amber-500 ${
            stage === 'processing' ? 'animate-pulse' : ''
          }`}
        />
        <span>{label}</span>
      </span>
    );
  };

  /** 渲染投递重试时间提示（不依赖 hover，移动端自动换行） */
  const renderRetryHint = (doc: DocumentItem) => {
    const stage = deriveDocumentDeliveryStage(doc.status, doc.deliveryStage);
    if (stage !== 'queued' || !doc.nextRetryAt) return null;
    const retryClock = formatClockTime(doc.nextRetryAt);
    if (!retryClock) return null;
    return (
      <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
        下次重试 {retryClock}（第 {(doc.attemptCount ?? 0) + 1}/{doc.maxAttempts ?? 3} 次）
      </p>
    );
  };

  /** 渲染双版本状态提示（当存在构建中或失败的新版且旧版仍可检索时显式告知，不依赖 hover） */
  const renderVersionHint = (doc: DocumentItem) => {
    const latestVersion = doc.latestVersion ?? doc.version;
    const servingVersion = doc.servingVersion;
    if (servingVersion == null || servingVersion === latestVersion) return null;
    const stage = deriveDocumentDeliveryStage(doc.status, doc.deliveryStage);
    const summary =
      doc.versionSummary ||
      formatDocumentVersionSummary({
        latestVersion,
        servingVersion,
        deliveryStage: stage,
        isFatal: doc.isFatal,
      });
    return (
      <p className="mt-1 text-[11px] leading-snug tabular-nums text-muted-foreground">
        {summary}
      </p>
    );
  };

  /** 渲染错误信息：新版失败且旧版仍可用时标明具体新版版本号 */
  const getDisplayErrorText = (doc: DocumentItem): string | null => {
    const latestVersion = doc.latestVersion ?? doc.version;
    if (doc.servingVersion != null && doc.servingVersion !== latestVersion && doc.latestVersionError) {
      return `v${latestVersion}：${doc.latestVersionError}`;
    }
    return doc.errorMessage;
  };

  return (
    <div className="kb-surface-shell relative flex w-full flex-1 flex-col min-h-0 lg:h-full lg:overflow-hidden">
      {/* 森雾极光背景 */}
      <div className="kb-ambient-bg" aria-hidden="true" />

      {/* 双栏工作台主体（桌面双栏独立滚动，移动端单列自然流式滚动） */}
      <div className="relative z-10 flex flex-1 flex-col gap-3.5 px-3 py-3 sm:px-4 sm:py-4 lg:grid lg:h-full lg:min-h-0 lg:grid-cols-[268px_minmax(0,1fr)] lg:gap-4 lg:py-4 lg:pr-5 lg:pl-2 xl:grid-cols-[280px_minmax(0,1fr)]">
        {/* 左栏：知识库目录与森雾索引概览 */}
        <aside
          aria-label="知识库列表"
          className="kb-glass-panel flex flex-col gap-3 rounded-[24px] p-3.5 sm:p-4 lg:h-full lg:min-h-0 lg:overflow-hidden"
        >
          {returnToChatHref && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              asChild
              className="min-h-[44px] min-w-[44px] w-full justify-start gap-2 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] px-3 text-xs font-medium text-foreground"
            >
              <a href={returnToChatHref} data-testid="return-to-chat-link">
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>返回原对话</span>
              </a>
            </Button>
          )}
          <div className="flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--kb-accent-soft)] text-[var(--kb-accent)]">
                <BookOpen className="h-4 w-4" />
              </div>
              <span className="truncate text-[15px] font-extrabold tracking-tight text-foreground">
                知识库中心
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={refreshAll}
                aria-label="刷新"
                title="刷新知识库列表"
                className="min-h-[44px] h-11 w-11 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] p-0 text-muted-foreground hover:text-foreground lg:min-h-[36px] lg:h-9 lg:w-9"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span className="sr-only">刷新</span>
              </Button>

              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setCreateError(null);
                  setIsCreateOpen(true);
                }}
                className="kb-cta-btn min-h-[44px] h-11 rounded-xl border-0 px-3 text-xs font-semibold lg:min-h-[36px] lg:h-9 lg:rounded-full lg:px-3"
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                <span>新建知识库</span>
              </Button>
            </div>
          </div>

          {/* 骨架加载态 */}
          {loading && knowledgeBases.length === 0 && (
            <div className="space-y-2.5 py-1" aria-busy="true" aria-label="正在加载知识库">
              <div className="h-14 animate-pulse rounded-2xl bg-muted/60" />
              <div className="h-14 animate-pulse rounded-2xl bg-muted/45" />
            </div>
          )}

          {/* 知识库列表：移动端横向滑动，桌面端纵向独立滚动 */}
          {knowledgeBases.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none lg:flex-1 lg:flex-col lg:gap-1.5 lg:overflow-x-hidden lg:overflow-y-auto lg:pr-0.5 lg:pb-0 custom-scrollbar">
              {knowledgeBases.map((kb) => {
                const isSelected = kb.id === selectedKbId;
                return (
                  <button
                    key={kb.id}
                    type="button"
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => setSelectedKbId(kb.id)}
                    className="kb-nav-item flex min-h-[44px] min-w-[200px] shrink-0 flex-col gap-1 rounded-2xl px-3.5 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kb-accent)] lg:min-w-0 lg:w-full"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-bold text-foreground">
                        {kb.name}
                      </span>
                      <span className="shrink-0 rounded-full bg-[var(--kb-accent-soft)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--kb-accent)]">
                        {kb.documentCount} 篇
                      </span>
                    </div>
                    <p className="line-clamp-1 text-[11.5px] text-muted-foreground">
                      {kb.description || '支持向量与全文双路混合检索及 RRF 融合'}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {/* 左侧底部森雾索引概览卡（桌面端展示，移动端折叠节省首屏空间） */}
          {selectedKb && (
            <div className="kb-summary-card hidden rounded-[20px] p-4 lg:block">
              <div className="flex items-center justify-between text-xs font-bold text-[#164e35] dark:text-[#8ee0b5]">
                <span>双路混合索引 · RRF</span>
                <span className="text-[11px] font-medium opacity-85">
                  {docStats.processingCount > 0
                    ? `${docStats.processingCount} 篇索引中`
                    : docStats.failedCount > 0
                    ? `${docStats.failedCount} 篇异常`
                    : '运行正常'}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div>
                  <span className="block text-lg font-extrabold tabular-nums text-[#0f291e] dark:text-slate-100">
                    {docStats.totalChunks.toLocaleString()}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[#0f291e]/70 dark:text-[#93aca3]">
                    活跃切片总数
                  </span>
                </div>
                <div>
                  <span className="block text-lg font-extrabold tabular-nums text-[#0f291e] dark:text-slate-100">
                    {docStats.readyRate}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[#0f291e]/70 dark:text-[#93aca3]">
                    索引就绪率
                  </span>
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* 右栏：开放主工作区 */}
        <section className="kb-glass-panel flex flex-1 flex-col rounded-[26px] min-h-0 lg:h-full lg:overflow-hidden">
          {/* 无任何知识库时的空状态 */}
          {!loading && knowledgeBases.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--kb-accent-soft)] text-[var(--kb-accent)]">
                <BookOpen className="h-7 w-7" />
              </div>
              <h2 className="mt-4 text-base font-bold text-foreground">暂无知识库</h2>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">
                创建您的首个知识库并上传 Markdown、PDF、Word 或表格文档，开启私有知识双路混合检索增强
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  type="button"
                  onClick={() => {
                    setCreateError(null);
                    setIsCreateOpen(true);
                  }}
                  className="kb-cta-btn min-h-[44px] rounded-xl border-0 px-5 text-xs font-semibold"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  <span>新建知识库</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-testid="knowledge-feishu-guide-btn"
                  onClick={() => void handleOpenFeishuGuide()}
                  className="min-h-[44px] rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] px-4 text-xs font-semibold text-foreground hover:border-[var(--kb-accent-border)]"
                >
                  <Smartphone className="mr-1.5 h-4 w-4" />
                  <span>在飞书随手转发入库</span>
                </Button>
              </div>
            </div>
          ) : selectedKb ? (
            <Tabs
              value={activeTab}
              onValueChange={setActiveTab}
              className="flex flex-1 flex-col min-h-0 lg:h-full"
            >
              {/* 主区顶栏：标题 + 核心入库操作 + 紧凑左对齐 Tab + 搜索筛选工具栏 */}
              <header className="shrink-0 space-y-3.5 border-b border-[var(--kb-border)] px-4 py-4 sm:px-6 sm:pt-5 sm:pb-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h1 className="truncate text-lg font-extrabold tracking-tight text-foreground sm:text-xl">
                      {selectedKb.name}
                    </h1>
                    <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                      {selectedKb.description ||
                        '管理专属技术知识库，支持向量与全文双路混合检索及 RRF 融合调试'}
                    </p>
                  </div>

                  {/* 隐藏文件选择框 + 主操作按钮组 */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleFileSelect}
                      accept=".pdf,.md,.markdown,.txt,.docx,.xlsx,.csv"
                      className="hidden"
                      data-testid="document-file-input"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={refreshCurrentDocs}
                      className="min-h-[44px] h-11 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] px-3 text-xs font-medium text-muted-foreground hover:text-foreground sm:min-h-[40px] sm:h-10"
                    >
                      <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                      <span>刷新状态</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="knowledge-feishu-guide-btn"
                      onClick={() => void handleOpenFeishuGuide()}
                      className="min-h-[44px] rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] px-3.5 text-xs font-semibold text-foreground hover:border-[var(--kb-accent-border)]"
                    >
                      <Smartphone className="mr-1.5 h-3.5 w-3.5" />
                      <span>在飞书随手转发入库</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setIsUrlImportOpen(true)}
                      className="min-h-[44px] h-11 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] px-3.5 text-xs font-semibold text-foreground hover:border-[var(--kb-accent-border)] sm:min-h-[40px] sm:h-10"
                    >
                      <Globe className="mr-1.5 h-3.5 w-3.5" />
                      <span>导入网页</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading}
                      data-testid="upload-document-button"
                      className="kb-cta-btn min-h-[44px] h-11 rounded-xl border-0 px-4 text-xs font-semibold sm:min-h-[40px] sm:h-10"
                    >
                      {uploading ? (
                        <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      <span>{uploading ? '上传中...' : '上传文档'}</span>
                    </Button>

                    {/* 知识库更多操作菜单（删除知识库入口，ADR-0090 决策 4） */}
                    <Popover open={isKbMenuOpen} onOpenChange={setIsKbMenuOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label="更多操作"
                          title="更多操作"
                          data-testid="kb-more-button"
                          className="min-h-[44px] h-11 w-11 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] p-0 text-muted-foreground hover:text-foreground sm:min-h-[40px] sm:h-10 sm:w-10"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                          <span className="sr-only">更多</span>
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        sideOffset={8}
                        className="w-60 rounded-2xl p-1.5"
                        data-testid="kb-more-menu"
                      >
                        <button
                          type="button"
                          onClick={handleOpenKbDeleteDialog}
                          data-testid="kb-delete-menu-item"
                          className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" />
                          <span className="shrink-0">删除知识库</span>
                          <span className="truncate text-[11px] font-normal text-muted-foreground">
                            {selectedKb?.name ?? ''}
                          </span>
                        </button>
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>

                {/* 第二行：分段 Tab 与文档工具栏 */}
                <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
                  <TabsList className="grid w-full grid-cols-3 min-h-[44px] h-11 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] p-1 sm:inline-flex sm:w-auto sm:min-h-[40px] sm:h-10">
                    <TabsTrigger
                      value="documents"
                      className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold data-[state=active]:bg-[var(--kb-card)] data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:min-h-[32px] sm:px-3.5"
                    >
                      <FileText className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">文档管理</span>
                    </TabsTrigger>
                    <TabsTrigger
                      value="debugger"
                      className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold data-[state=active]:bg-[var(--kb-card)] data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:min-h-[32px] sm:px-3.5"
                    >
                      <Search className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">检索调试</span>
                    </TabsTrigger>
                    <TabsTrigger
                      value="faqs"
                      className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold data-[state=active]:bg-[var(--kb-card)] data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:min-h-[32px] sm:px-3.5"
                    >
                      <HelpCircle className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">问答对 (FAQ)</span>
                    </TabsTrigger>
                  </TabsList>

                  {/* 仅在「文档管理」Tab 下展示搜索、状态筛选与视图切换 */}
                  {activeTab === 'documents' && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                      {/* 搜索框 */}
                      <div className="relative flex-1 sm:w-52 sm:flex-initial">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          type="search"
                          value={docSearch}
                          onChange={(e) => setDocSearch(e.target.value)}
                          placeholder="搜索文件名或标签..."
                          aria-label="搜索文档"
                          className="min-h-[44px] h-11 rounded-xl border-[var(--kb-border)] bg-[var(--kb-card)] pl-9 pr-8 text-xs sm:min-h-[36px] sm:h-9"
                        />
                        {docSearch && (
                          <button
                            type="button"
                            onClick={() => setDocSearch('')}
                            aria-label="清空搜索"
                            className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 sm:justify-start">
                        {/* 状态筛选胶囊 */}
                        <div
                          className="flex items-center gap-1 overflow-x-auto scrollbar-none"
                          role="group"
                          aria-label="按索引状态筛选"
                        >
                          {(
                            [
                              { key: 'all', label: `全部 ${documents.length}` },
                              { key: 'ready', label: `就绪 ${docStats.readyCount}` },
                              ...(docStats.processingCount > 0
                                ? [
                                    {
                                      key: 'processing' as const,
                                      label: `索引中 ${docStats.processingCount}`,
                                    },
                                  ]
                                : []),
                              { key: 'failed', label: `失败 ${docStats.failedCount}` },
                            ] as Array<{ key: StatusFilter; label: string }>
                          ).map((pill) => (
                            <button
                              key={pill.key}
                              type="button"
                              data-active={statusFilter === pill.key ? 'true' : 'false'}
                              onClick={() => setStatusFilter(pill.key)}
                              className="kb-filter-pill min-h-[40px] sm:min-h-[34px] shrink-0 rounded-full border border-[var(--kb-border)] bg-[var(--kb-card)] px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                            >
                              {pill.label}
                            </button>
                          ))}
                        </div>

                        {lastSyncedAt && (
                          <span className="text-[11px] tabular-nums text-muted-foreground shrink-0">
                            最近刷新 {formatClockTime(lastSyncedAt)}
                          </span>
                        )}

                        {/* 列表 / 卡片视图切换（中大屏展示，移动端统一自适应卡片流） */}
                        <div
                          className="hidden items-center rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] p-0.5 md:inline-flex"
                          role="group"
                          aria-label="文档视图模式"
                        >
                          <button
                            type="button"
                            onClick={() => setViewMode('list')}
                            title="列表视图"
                            aria-label="列表视图"
                            aria-pressed={viewMode === 'list'}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                              viewMode === 'list'
                                ? 'bg-[var(--kb-card)] text-foreground shadow-sm'
                                : 'text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            <List className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setViewMode('grid')}
                            title="卡片视图"
                            aria-label="卡片视图"
                            aria-pressed={viewMode === 'grid'}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                              viewMode === 'grid'
                                ? 'bg-[var(--kb-card)] text-foreground shadow-sm'
                                : 'text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            <LayoutGrid className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </header>

              {/* 主内容滚动区 */}
              <div className="flex-1 px-4 py-4 sm:px-6 sm:py-5 lg:min-h-0 lg:overflow-y-auto custom-scrollbar">
                {/* 文档管理 Tab */}
                <TabsContent value="documents" className="mt-0 space-y-3">
                  {docsLoading ? (
                    <div className="space-y-2.5 py-2" aria-busy="true">
                      {[0, 1, 2, 3].map((i) => (
                        <div
                          key={i}
                          className="h-16 animate-pulse rounded-2xl bg-muted/50"
                        />
                      ))}
                    </div>
                  ) : documents.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--kb-border)] bg-[var(--kb-card)]/60 px-6 py-12 text-center">
                      <p className="text-xs text-muted-foreground">
                        当前知识库暂无文档，请点击右上角「上传文档」或「导入网页」进行知识入库
                      </p>
                    </div>
                  ) : filteredDocuments.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--kb-border)] bg-[var(--kb-card)]/60 px-6 py-12 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">
                        没有符合当前筛选条件的文档
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setDocSearch('');
                          setStatusFilter('all');
                        }}
                        className="min-h-[40px] rounded-xl text-xs"
                      >
                        重置筛选条件
                      </Button>
                    </div>
                  ) : (
                    <>
                      {/* 勾选 >= 1 篇时浮出的批量操作栏 */}
                      {selectedVisibleDocs.length > 0 && (
                        <div
                          data-testid="batch-action-bar"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--kb-accent-border)] bg-[var(--kb-accent-soft)] px-3.5 py-2 sm:px-4"
                        >
                          <div className="flex items-center gap-2.5">
                            <label className="inline-flex min-h-[44px] sm:min-h-[32px] cursor-pointer items-center gap-2 text-xs font-semibold text-foreground select-none">
                              <input
                                ref={barSelectAllRef}
                                type="checkbox"
                                checked={allVisibleSelected}
                                onChange={toggleSelectAllVisible}
                                aria-label="全选当前筛选文档"
                                className="h-4 w-4 rounded border-[var(--kb-border)] accent-[var(--kb-accent)] cursor-pointer"
                              />
                              <span>
                                已选 <span className="tabular-nums">{selectedVisibleDocs.length}</span> 篇
                              </span>
                            </label>
                            <span className="text-[11px] text-muted-foreground hidden sm:inline">
                              共 {filteredDocuments.length} 篇可见
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={clearSelection}
                              disabled={deleteSubmitting}
                              className="min-h-[44px] sm:min-h-[34px] sm:h-8 rounded-xl px-3 text-xs text-muted-foreground hover:text-foreground"
                            >
                              取消选择
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              data-testid="batch-delete-button"
                              onClick={() => requestDeleteDocs(selectedVisibleDocs)}
                              disabled={deleteSubmitting}
                              className="min-h-[44px] sm:min-h-[34px] sm:h-8 rounded-xl px-3.5 text-xs font-semibold"
                            >
                              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                              <span>批量删除 ({selectedVisibleDocs.length})</span>
                            </Button>
                          </div>
                        </div>
                      )}

                      {viewMode === 'list' ? (
                        <div className="space-y-2">
                          {/* 桌面端表头（含全选勾选框） */}
                          <div className="hidden grid-cols-[32px_minmax(0,1fr)_120px_88px_196px] items-center gap-3 px-4 pb-1 text-[11px] font-semibold text-muted-foreground md:grid">
                            <label className="flex h-6 w-6 cursor-pointer items-center justify-center">
                              <input
                                ref={listSelectAllRef}
                                type="checkbox"
                                checked={allVisibleSelected}
                                onChange={toggleSelectAllVisible}
                                aria-label="全选文档"
                                data-testid="select-all-docs-checkbox"
                                className="h-4 w-4 rounded border-[var(--kb-border)] accent-[var(--kb-accent)] cursor-pointer"
                              />
                            </label>
                            <span>文档名称</span>
                            <span>版本 / 切片</span>
                            <span>索引状态</span>
                            <span className="text-right">操作</span>
                          </div>

                          {filteredDocuments.map((doc) => {
                            const fmt = getDocumentFormatMeta(doc);
                            const isSelected = selectedDocIds.has(doc.id);
                            return (
                              <div
                                key={doc.id}
                                data-testid={`doc-card-${doc.id}`}
                                data-selected={isSelected ? 'true' : 'false'}
                                className="kb-doc-surface flex flex-col gap-2.5 rounded-2xl p-3.5 md:grid md:grid-cols-[32px_minmax(0,1fr)_120px_88px_196px] md:items-center md:gap-3 md:px-4 md:py-3"
                              >
                                {/* 桌面端独立勾选列 */}
                                <label className="hidden md:flex h-8 w-8 cursor-pointer items-center justify-center">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleSelectDoc(doc.id)}
                                    aria-label={`选择文档 ${doc.name}`}
                                    data-testid={`select-doc-${doc.id}`}
                                    className="h-4 w-4 rounded border-[var(--kb-border)] accent-[var(--kb-accent)] cursor-pointer"
                                  />
                                </label>

                                {/* 列 1：移动端勾选 + 格式标签 + 文件名 + 标签 / 单行错误摘要 */}
                                <div className="flex items-start justify-between gap-2 min-w-0 md:items-center">
                                  <div className="flex items-start gap-2.5 min-w-0 flex-1 md:items-center">
                                    <label className="md:hidden -ml-2 -mt-2 flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center">
                                      <input
                                        type="checkbox"
                                        checked={isSelected}
                                        onChange={() => toggleSelectDoc(doc.id)}
                                        aria-label={`选择文档 ${doc.name}`}
                                        className="h-4 w-4 rounded border-[var(--kb-border)] accent-[var(--kb-accent)] cursor-pointer"
                                      />
                                    </label>
                                    <Badge
                                      variant="outline"
                                      data-testid={
                                        doc.sourceType === 'chat_artifact'
                                          ? 'doc-source-chat-badge'
                                          : undefined
                                      }
                                      className={`shrink-0 rounded-lg border px-2 py-0.5 text-[10.5px] font-semibold ${fmt.badgeClass}`}
                                    >
                                      {fmt.label}
                                    </Badge>
                                    <div className="min-w-0 flex-1">
                                      <div
                                        className="truncate text-[13px] font-semibold text-foreground"
                                        title={doc.name}
                                      >
                                        {doc.name}
                                      </div>
                                      {doc.tags && doc.tags.length > 0 && (
                                        <div
                                          className="mt-1 flex flex-wrap items-center gap-1"
                                          data-testid={`doc-tags-list-${doc.id}`}
                                        >
                                          {doc.tags.slice(0, 3).map((tag) => (
                                            <span
                                              key={tag}
                                              className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                            >
                                              #{tag}
                                            </span>
                                          ))}
                                          {doc.tags.length > 3 && (
                                            <span className="text-[10px] text-muted-foreground/75">
                                              +{doc.tags.length - 3}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      {renderVersionHint(doc)}
                                      {renderRetryHint(doc)}
                                      {getDisplayErrorText(doc) && (
                                        <button
                                          type="button"
                                          onClick={() => openDocumentPreview(doc)}
                                          className="mt-1 flex max-w-full items-center gap-1 text-left text-[11px] text-destructive hover:underline"
                                          title={getDisplayErrorText(doc) ?? undefined}
                                        >
                                          <AlertCircle className="h-3 w-3 shrink-0" />
                                          <span className="truncate">{getDisplayErrorText(doc)}</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {/* 移动端右上角状态胶囊 */}
                                  <div className="md:hidden shrink-0">
                                    {renderStatusPill(doc)}
                                  </div>
                                </div>

                                {/* 列 2：版本与切片（桌面端独立列，优先展示当前服务版本） */}
                                <div className="hidden text-xs tabular-nums text-muted-foreground md:block">
                                  v{doc.servingVersion ?? doc.version} · {doc.servingChunkCount ?? doc.chunkCount} 切片
                                </div>

                                {/* 列 3：状态胶囊（桌面端独立列） */}
                                <div className="hidden md:block">
                                  {renderStatusPill(doc)}
                                </div>

                                {/* 列 4：移动端底部元信息 + 触区 >= 44px 操作按钮 */}
                                <div className="flex items-center justify-between border-t border-[var(--kb-border)] pt-2 md:justify-end md:border-t-0 md:pt-0">
                                  <span className="text-[11.5px] tabular-nums text-muted-foreground md:hidden">
                                    版本: v{doc.servingVersion ?? doc.version} · 切片: {doc.servingChunkCount ?? doc.chunkCount} 个
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setMetadataTargetDoc(doc)}
                                      data-testid={`edit-tags-button-${doc.id}`}
                                      className="min-h-[44px] rounded-xl px-2.5 text-xs text-muted-foreground hover:bg-[var(--kb-subtle)] hover:text-foreground md:min-h-[34px] md:h-8"
                                    >
                                      <Tag className="mr-1 h-3.5 w-3.5" />
                                      <span>标签</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      data-testid={`preview-doc-${doc.id}`}
                                      onClick={() => openDocumentPreview(doc)}
                                      className="min-h-[44px] rounded-xl px-2.5 text-xs font-semibold text-[var(--kb-accent)] hover:bg-[var(--kb-accent-soft)] hover:text-[var(--kb-accent)] md:min-h-[34px] md:h-8"
                                    >
                                      <Eye className="mr-1 h-3.5 w-3.5" />
                                      <span>{doc.status === 'failed' ? '诊断' : '预览'}</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="ghost"
                                      data-testid={`delete-doc-${doc.id}`}
                                      aria-label={`删除文档 ${doc.name}`}
                                      title="删除文档"
                                      onClick={() => requestDeleteDocs([doc])}
                                      className="min-h-[44px] min-w-[44px] rounded-xl text-muted-foreground hover:bg-destructive/10 hover:text-destructive md:min-h-[34px] md:h-8 md:w-8 md:min-w-0"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        /* 卡片网格视图：严格等高，错误单行折叠不撑爆行高 */
                        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                          {filteredDocuments.map((doc) => {
                            const fmt = getDocumentFormatMeta(doc);
                            const isSelected = selectedDocIds.has(doc.id);
                            return (
                              <div
                                key={doc.id}
                                data-testid={`doc-card-${doc.id}`}
                                data-selected={isSelected ? 'true' : 'false'}
                                className="kb-doc-surface flex min-h-[144px] flex-col justify-between gap-3 rounded-[18px] p-4"
                              >
                                <div className="space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <label className="-ml-1.5 flex min-h-[44px] min-w-[44px] sm:min-h-[28px] sm:min-w-[28px] shrink-0 cursor-pointer items-center justify-center">
                                        <input
                                          type="checkbox"
                                          checked={isSelected}
                                          onChange={() => toggleSelectDoc(doc.id)}
                                          aria-label={`选择文档 ${doc.name}`}
                                          data-testid={`select-doc-${doc.id}`}
                                          className="h-4 w-4 rounded border-[var(--kb-border)] accent-[var(--kb-accent)] cursor-pointer"
                                        />
                                      </label>
                                      <Badge
                                        variant="outline"
                                        data-testid={
                                          doc.sourceType === 'chat_artifact'
                                            ? 'doc-source-chat-badge'
                                            : undefined
                                        }
                                        className={`rounded-lg border px-2 py-0.5 text-[10.5px] font-semibold ${fmt.badgeClass}`}
                                      >
                                        {fmt.label}
                                      </Badge>
                                    </div>
                                    {renderStatusPill(doc)}
                                  </div>

                                  <div
                                    className="truncate text-[13px] font-semibold text-foreground"
                                    title={doc.name}
                                  >
                                    {doc.name}
                                  </div>

                                  {renderVersionHint(doc)}
                                  {renderRetryHint(doc)}

                                  {getDisplayErrorText(doc) ? (
                                    <button
                                      type="button"
                                      onClick={() => openDocumentPreview(doc)}
                                      className="flex max-w-full items-center gap-1 text-left text-[11px] text-destructive hover:underline"
                                      title={getDisplayErrorText(doc) ?? undefined}
                                    >
                                      <AlertCircle className="h-3 w-3 shrink-0" />
                                      <span className="truncate">{getDisplayErrorText(doc)}</span>
                                    </button>
                                  ) : doc.tags && doc.tags.length > 0 ? (
                                    <div
                                      className="flex flex-wrap items-center gap-1"
                                      data-testid={`doc-tags-list-${doc.id}`}
                                    >
                                      {doc.tags.slice(0, 3).map((tag) => (
                                        <span
                                          key={tag}
                                          className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                        >
                                          #{tag}
                                        </span>
                                      ))}
                                      {doc.tags.length > 3 && (
                                        <span className="text-[10px] text-muted-foreground/75">
                                          +{doc.tags.length - 3}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <p className="text-[11px] text-muted-foreground">
                                      {doc.status === 'ready'
                                        ? '已完成双路向量与全文索引'
                                        : '正在解析文档并生成语义切片...'}
                                    </p>
                                  )}
                                </div>

                                <div className="flex items-center justify-between border-t border-[var(--kb-border)] pt-2.5">
                                  <span className="text-[11.5px] tabular-nums text-muted-foreground">
                                    v{doc.servingVersion ?? doc.version} · {doc.servingChunkCount ?? doc.chunkCount} 切片
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setMetadataTargetDoc(doc)}
                                      data-testid={`edit-tags-button-${doc.id}`}
                                      className="min-h-[44px] sm:min-h-[34px] sm:h-8 rounded-xl px-2.5 text-xs text-muted-foreground hover:bg-[var(--kb-subtle)] hover:text-foreground"
                                    >
                                      <Tag className="mr-1 h-3.5 w-3.5" />
                                      <span>标签</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      data-testid={`preview-doc-${doc.id}`}
                                      onClick={() => openDocumentPreview(doc)}
                                      className="min-h-[44px] sm:min-h-[34px] sm:h-8 rounded-xl px-2.5 text-xs font-semibold text-[var(--kb-accent)] hover:bg-[var(--kb-accent-soft)] hover:text-[var(--kb-accent)]"
                                    >
                                      <Eye className="mr-1 h-3.5 w-3.5" />
                                      <span>{doc.status === 'failed' ? '诊断' : '预览'}</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="ghost"
                                      data-testid={`delete-doc-${doc.id}`}
                                      aria-label={`删除文档 ${doc.name}`}
                                      title="删除文档"
                                      onClick={() => requestDeleteDocs([doc])}
                                      className="min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:h-8 sm:w-8 sm:min-w-0 rounded-xl text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </TabsContent>

                {/* 检索调试 Tab */}
                <TabsContent value="debugger" className="mt-0 space-y-6">
                  <RetrievalDebugger knowledgeBaseId={selectedKb.id} />
                </TabsContent>

                {/* 问答对 (FAQ) Tab */}
                <TabsContent value="faqs" className="mt-0 space-y-4">
                  <FaqManagementPanel
                    knowledgeBaseId={selectedKb.id}
                    highlightFaqId={highlightedFaqId}
                  />
                </TabsContent>
              </div>
            </Tabs>
          ) : null}
        </section>
      </div>

      {/* 新建知识库弹窗（触区 >= 44px，对齐 QA-002） */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">新建知识库</DialogTitle>
          </DialogHeader>

          <form onSubmit={handleCreateKnowledgeBase} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                知识库名称 <span className="text-destructive">*</span>
              </label>
              <Input
                placeholder="知识库名称"
                value={newKbName}
                onChange={(e) => setNewKbName(e.target.value)}
                className="min-h-[44px] rounded-xl text-sm"
                disabled={createSubmitting}
                autoFocus
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">知识库描述（可选）</label>
              <Input
                placeholder="简短描述知识库用途..."
                value={newKbDesc}
                onChange={(e) => setNewKbDesc(e.target.value)}
                className="min-h-[44px] rounded-xl text-sm"
                disabled={createSubmitting}
              />
            </div>

            {createError && (
              <p className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                {createError}
              </p>
            )}

            <DialogFooter className="gap-2 pt-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsCreateOpen(false)}
                disabled={createSubmitting}
                className="min-h-[44px] rounded-xl text-xs"
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={createSubmitting || !newKbName.trim()}
                className="kb-cta-btn min-h-[44px] rounded-xl border-0 text-xs font-medium"
              >
                {createSubmitting ? '创建中...' : '确认创建'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 导入网页弹窗 (ADR-0028) */}
      {selectedKb && (
        <UrlImportDialog
          open={isUrlImportOpen}
          onOpenChange={setIsUrlImportOpen}
          knowledgeBaseId={selectedKb.id}
          onSuccess={handleUrlImportSuccess}
        />
      )}

      {/* 文档多维标签与元数据编辑弹窗 (ADR-0032 / KB-META-FILTER) */}
      {selectedKb && (
        <DocumentMetadataDialog
          open={!!metadataTargetDoc}
          onOpenChange={(open) => {
            if (!open) setMetadataTargetDoc(null);
          }}
          knowledgeBaseId={selectedKb.id}
          document={metadataTargetDoc}
          onSuccess={handleMetadataSuccess}
        />
      )}

      {/* 文档预览抽屉 */}
      <DocumentPreviewDrawer
        open={previewState.isOpen}
        onOpenChange={(open) => setPreviewState((prev) => ({ ...prev, isOpen: open }))}
        knowledgeBaseId={selectedKbId}
        documentId={previewState.documentId}
        documentName={previewState.documentName}
        documentVersion={previewState.documentVersion}
        initialStatus={previewState.initialStatus}
        initialErrorMessage={previewState.initialErrorMessage}
        sourceUrl={previewState.sourceUrl}
        onDelete={(docId) => {
          const target = documents.find((d) => d.id === docId);
          if (target) {
            requestDeleteDocs([target]);
          }
        }}
      />

      {/* 同名上传更新确认弹窗（工单 03：首次同名 409 先确认再更新，取消零写入） */}
      <Dialog
        open={Boolean(pendingReupload)}
        onOpenChange={(open) => {
          if (!open && !uploading) {
            setPendingReupload(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">更新同名文档</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
              {pendingReupload
                ? `将把《${pendingReupload.existing.name}》从 v${pendingReupload.existing.currentVersion} 更新为 v${pendingReupload.existing.currentVersion + 1}。新版本索引发布前仍使用当前版本，发布后旧版正文不再提供检索。`
                : ''}
            </DialogDescription>
          </DialogHeader>

          {pendingReupload && (
            <div className="min-w-0 space-y-1.5 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-3.5 py-2.5 text-xs text-foreground">
              <p className="font-medium break-all">{pendingReupload.existing.name}</p>
              <p className="text-muted-foreground break-words">
                当前最新提交版本 v{pendingReupload.existing.currentVersion}
                {pendingReupload.existing.servingVersion != null
                  ? ` · 当前检索版本 v${pendingReupload.existing.servingVersion}`
                  : ''}
              </p>
            </div>
          )}

          <DialogFooter className="gap-2 pt-1 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              data-testid="reupload-confirm-cancel"
              onClick={() => setPendingReupload(null)}
              disabled={uploading}
              className="min-h-[44px] rounded-xl text-xs"
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="reupload-confirm-update"
              onClick={handleConfirmReupload}
              disabled={uploading}
              className="min-h-[44px] rounded-xl text-xs font-semibold"
            >
              {uploading ? '更新中...' : '更新'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 文档删除二次确认弹窗（单删与批量删共用） */}
      <Dialog
        open={deleteConfirmDocs.length > 0}
        onOpenChange={(open) => {
          if (!open && !deleteSubmitting) {
            setDeleteConfirmDocs([]);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md rounded-2xl"
          data-testid="delete-doc-confirm-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              {deleteConfirmDocs.length > 1
                ? `确认批量删除 ${deleteConfirmDocs.length} 篇文档`
                : '确认删除文档'}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
              删除后文档将立即退出知识库检索，且暂不支持在页面恢复。此前已生成的旧回答正文仍可能含有原事实。
            </DialogDescription>
          </DialogHeader>

          <div className="min-w-0 space-y-3 py-1">
            {deleteConfirmDocs.length === 1 ? (
              <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-3.5 py-2.5 text-xs font-medium text-foreground break-all">
                {deleteConfirmDocs[0].name}
              </div>
            ) : deleteConfirmDocs.length > 1 ? (
              <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-3.5 py-2.5 space-y-1.5">
                <ul className="space-y-1 text-xs font-medium text-foreground">
                  {deleteConfirmDocs.slice(0, 3).map((doc) => (
                    <li key={doc.id} className="truncate" title={doc.name}>
                      · {doc.name}
                    </li>
                  ))}
                </ul>
                {deleteConfirmDocs.length > 3 && (
                  <p className="text-[11px] text-muted-foreground">
                    等共 {deleteConfirmDocs.length} 篇文档
                  </p>
                )}
              </div>
            ) : null}

            {deleteError && (
              <p className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                {deleteError}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 pt-1 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeleteConfirmDocs([]);
                setDeleteError(null);
              }}
              disabled={deleteSubmitting}
              className="min-h-[44px] rounded-xl text-xs"
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-delete-doc-button"
              onClick={handleConfirmDelete}
              disabled={deleteSubmitting}
              className="min-h-[44px] rounded-xl text-xs font-semibold"
            >
              {deleteSubmitting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* 知识库删除二次确认弹窗（ADR-0090：影响面明细 + 不可逆警示） */}
      <Dialog
        open={isKbDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !kbDeleteSubmitting) {
            setIsKbDeleteOpen(false);
            setKbDeleteImpact(null);
            setKbDeleteError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md rounded-2xl"
          data-testid="kb-delete-confirm-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">确认删除知识库</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
              删除后该知识库的文档、切片与问答对将立即退出检索，且无法恢复。此前已生成的旧回答正文仍可能含有原事实。
            </DialogDescription>
          </DialogHeader>

          <div className="min-w-0 space-y-3 py-1">
            <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-3.5 py-2.5 text-xs font-medium text-foreground break-all">
              {selectedKb?.name ?? ''}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-2 py-2 text-center">
                <span
                  className="block text-base font-extrabold tabular-nums text-foreground"
                  data-testid="kb-delete-impact-documents"
                >
                  {kbDeleteImpact ? kbDeleteImpact.documentCount : '—'}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">文档</span>
              </div>
              <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-2 py-2 text-center">
                <span
                  className="block text-base font-extrabold tabular-nums text-foreground"
                  data-testid="kb-delete-impact-chunks"
                >
                  {kbDeleteImpact ? kbDeleteImpact.chunkCount : '—'}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">切片</span>
              </div>
              <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-subtle)] px-2 py-2 text-center">
                <span
                  className="block text-base font-extrabold tabular-nums text-foreground"
                  data-testid="kb-delete-impact-faqs"
                >
                  {kbDeleteImpact ? kbDeleteImpact.faqCount : '—'}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">问答对</span>
              </div>
            </div>

            {kbDeleteError && (
              <p className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                {kbDeleteError}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 pt-1 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsKbDeleteOpen(false);
                setKbDeleteImpact(null);
                setKbDeleteError(null);
              }}
              disabled={kbDeleteSubmitting}
              data-testid="cancel-delete-kb-button"
              className="min-h-[44px] rounded-xl text-xs"
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-delete-kb-button"
              onClick={handleConfirmKbDelete}
              disabled={kbDeleteSubmitting}
              className="min-h-[44px] rounded-xl text-xs font-semibold"
            >
              {kbDeleteSubmitting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 原位飞书扫码接入弹层（未绑定时点击「在飞书随手转发入库」不跳页打开） */}
      {feishuModalOpen && (
        <FeishuConnectModal
          open={feishuModalOpen}
          onOpenChange={setFeishuModalOpen}
          knowledgeBases={knowledgeBases.map((kb) => ({
            id: kb.id,
            name: kb.name,
            documentCount: kb.documentCount ?? 0,
          }))}
          onConnected={() => {
            setFeishuModalOpen(false);
            toast.success('飞书绑定成功，现在可在飞书直接转发文档或截图入库');
          }}
        />
      )}
    </div>
  );
}
