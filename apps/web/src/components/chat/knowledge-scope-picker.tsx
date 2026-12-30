'use client';

/**
 * 聊天输入区知识库与文档范围选择器（工单 15 / US-4 / ADR-0105）
 *
 * 交互与设计纪律：
 * 1. 仅在打开弹层时懒加载知识库列表，展开某库时按需加载文档列表（守住零浪费请求原则）；
 * 2. 全部可点击按钮与复选框标签最小热区 ≥ 44×44；
 * 3. 仅使用 DESIGN.md §2.1 语义令牌，兼容浅/深色模式与 390px 窄屏；
 * 4. 仅展示活跃知识库与已可检索文档（servingVersion 非空或 status === 'ready'）；
 * 5. 不绑定全局 Esc 监听，由 Radix Dialog 自身管理关闭。
 */

import * as React from 'react';
import { BookOpen, ChevronDown, ChevronRight, FileText, Loader2, X } from 'lucide-react';
import type { ConversationKnowledgeScope, KnowledgeDocumentTarget } from '@repo/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { fetchWithAuth } from '@/lib/api/client';
import { cn } from '@/lib/utils';

interface PickerKnowledgeBaseItem {
  id: string;
  name: string;
  status: string;
  documentCount?: number;
}

interface PickerDocumentItem {
  id: string;
  name: string;
  status: string;
  version: number;
  servingVersion?: number | null;
}

export interface KnowledgeScopePickerProps {
  /** 当前会话知识范围（null 或 auto 表示自动范围） */
  knowledgeScope: ConversationKnowledgeScope | null;
  /** 范围变更回调 */
  onChange: (scope: ConversationKnowledgeScope | null) => void;
  /** 是否禁用触发按钮（如流式生成期间） */
  disabled?: boolean;
  className?: string;
}

/** 判断文档是否已可检索（允许在范围选择器中被指定） */
function isDocSelectable(doc: PickerDocumentItem): boolean {
  return doc.servingVersion != null || doc.status === 'ready';
}

export function KnowledgeScopePicker({
  knowledgeScope,
  onChange,
  disabled = false,
  className,
}: KnowledgeScopePickerProps) {
  const [open, setOpen] = React.useState(false);
  const [loadingKbs, setLoadingKbs] = React.useState(false); // qa-mutate-ignore: 打开弹窗时立即置为 true，初始值无外部可观测差异
  const [kbError, setKbError] = React.useState<string | null>(null);
  const [knowledgeBases, setKnowledgeBases] = React.useState<PickerKnowledgeBaseItem[]>([]);

  const [expandedKbIds, setExpandedKbIds] = React.useState<Record<string, boolean>>({});
  const [docsByKb, setDocsByKb] = React.useState<Record<string, PickerDocumentItem[]>>({});
  const [loadingDocsByKb, setLoadingDocsByKb] = React.useState<Record<string, boolean>>({});
  const [docErrorByKb, setDocErrorByKb] = React.useState<Record<string, string>>({});

  const [draftKbIds, setDraftKbIds] = React.useState<string[]>([]);
  const [draftDocs, setDraftDocs] = React.useState<KnowledgeDocumentTarget[]>([]);

  const hasExplicitScope = knowledgeScope?.mode === 'explicit';

  const loadKnowledgeBases = React.useCallback(async () => {
    setLoadingKbs(true);
    setKbError(null);
    try {
      const res = await fetchWithAuth('/api/knowledge-bases');
      const json = await res.json();
      if (!res.ok || !json.success) {
        setKbError(json.error || json.message || '加载知识库列表失败，请稍后重试');
        setKnowledgeBases([]);
        return;
      }
      const list = Array.isArray(json.data?.knowledgeBases)
        ? (json.data.knowledgeBases as PickerKnowledgeBaseItem[])
        : [];
      setKnowledgeBases(list.filter((kb) => kb.status === 'active'));
    } catch {
      setKbError('网络异常，无法加载知识库列表');
      setKnowledgeBases([]);
    } finally {
      setLoadingKbs(false);
    }
  }, []);

  const loadDocumentsForKb = React.useCallback(async (kbId: string) => {
    setLoadingDocsByKb((prev) => ({ ...prev, [kbId]: true }));
    setDocErrorByKb((prev) => {
      const next = { ...prev };
      delete next[kbId];
      return next;
    });
    try {
      const res = await fetchWithAuth(`/api/knowledge-bases/${kbId}/documents`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        setDocErrorByKb((prev) => ({
          ...prev,
          [kbId]: json.error || json.message || '加载文档列表失败',
        }));
        return;
      }
      const docs = Array.isArray(json.data?.documents)
        ? (json.data.documents as PickerDocumentItem[])
        : [];
      setDocsByKb((prev) => ({ ...prev, [kbId]: docs }));
    } catch {
      setDocErrorByKb((prev) => ({ ...prev, [kbId]: '网络异常，无法加载文档列表' }));
    } finally {
      setLoadingDocsByKb((prev) => ({ ...prev, [kbId]: false }));
    }
  }, []);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) {
        if (knowledgeScope?.mode === 'explicit') {
          setDraftKbIds([...knowledgeScope.knowledgeBaseIds]);
          setDraftDocs(knowledgeScope.documentTargets ? [...knowledgeScope.documentTargets] : []);
        } else {
          setDraftKbIds([]);
          setDraftDocs([]);
        }
        void loadKnowledgeBases();
      }
    },
    [knowledgeScope, loadKnowledgeBases]
  );

  const handleToggleKb = (kbId: string) => {
    setDraftKbIds((prev) => {
      if (prev.includes(kbId)) {
        // 取消勾选知识库时联动清理其下已选文档
        setDraftDocs((docs) => docs.filter((d) => d.knowledgeBaseId !== kbId));
        return prev.filter((id) => id !== kbId);
      }
      return [...prev, kbId];
    });
  };

  const handleToggleExpandKb = (kbId: string) => {
    setExpandedKbIds((prev) => {
      const nextExpanded = !prev[kbId];
      if (nextExpanded && !docsByKb[kbId] && !loadingDocsByKb[kbId]) {
        void loadDocumentsForKb(kbId);
      }
      return { ...prev, [kbId]: nextExpanded };
    });
  };

  const handleToggleDoc = (kbId: string, doc: PickerDocumentItem) => {
    const version = doc.servingVersion ?? doc.version;
    setDraftDocs((prev) => {
      const exists = prev.some(
        (item) => item.knowledgeBaseId === kbId && item.documentId === doc.id
      );
      if (exists) {
        return prev.filter(
          (item) => !(item.knowledgeBaseId === kbId && item.documentId === doc.id)
        );
      }
      // 勾选文档时确保所属知识库也位于显式范围中
      setDraftKbIds((kbIds) => (kbIds.includes(kbId) ? kbIds : [...kbIds, kbId]));
      return [
        ...prev,
        {
          knowledgeBaseId: kbId,
          documentId: doc.id,
          documentVersion: version,
          documentName: doc.name,
        },
      ];
    });
  };

  const handleResetAuto = () => {
    onChange(null);
    setOpen(false);
  };

  const handleApply = () => {
    if (draftKbIds.length === 0 && draftDocs.length === 0) {
      onChange(null);
    } else {
      onChange({
        mode: 'explicit',
        knowledgeBaseIds: draftKbIds,
        ...(draftDocs.length > 0 ? { documentTargets: draftDocs } : {}),
      });
    }
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        data-testid="knowledge-scope-picker-btn"
        aria-label="选择知识库资料"
        disabled={disabled}
        onClick={() => handleOpenChange(true)}
        title={hasExplicitScope ? '调整当前会话指定的知识库与文档' : '选择本会话查阅的知识库与文档'}
        className={cn(
          'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-medium select-none',
          'transition-[color,background-color,border-color,transform] duration-[160ms] ease-out-expo active:scale-[0.97] disabled:opacity-50',
          hasExplicitScope
            ? 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
            : 'border-border bg-card text-foreground hover:bg-muted',
          className
        )}
      >
        <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{hasExplicitScope ? '已选资料' : '选资料'}</span>
      </button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          showClose={false}
          data-testid="knowledge-scope-picker-dialog"
          className="flex max-h-[82vh] w-[calc(100vw-2rem)] max-w-lg flex-col gap-3 rounded-2xl border-border bg-card p-4 text-foreground pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] sm:p-5"
        >
          <DialogHeader className="flex flex-row items-start justify-between gap-2 space-y-0 text-left">
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-base font-semibold text-foreground">
                选择知识库资料
              </DialogTitle>
              <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
                勾选后本会话每轮都会优先查阅选定资料；展开知识库可精确指定已就绪文档。
              </DialogDescription>
            </div>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            {loadingKbs && (
              <div className="flex min-h-[88px] items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在加载知识库…</span>
              </div>
            )}

            {!loadingKbs && kbError && (
              <div
                role="alert"
                data-testid="knowledge-scope-picker-error"
                className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
              >
                {kbError}
              </div>
            )}

            {!loadingKbs && !kbError && knowledgeBases.length === 0 && (
              <div className="rounded-xl border border-border bg-muted/40 px-3 py-6 text-center text-xs text-muted-foreground">
                暂无可用的活跃知识库，请先前往知识库创建并上传文档。
              </div>
            )}

            {!loadingKbs &&
              !kbError &&
              knowledgeBases.map((kb) => {
                const kbChecked = draftKbIds.includes(kb.id);
                const isExpanded = Boolean(expandedKbIds[kb.id]);
                const docs = docsByKb[kb.id] ?? [];
                const loadingDocs = Boolean(loadingDocsByKb[kb.id]);
                const docError = docErrorByKb[kb.id];

                return (
                  <div
                    key={kb.id}
                    data-testid={`scope-picker-kb-${kb.id}`}
                    className="rounded-xl border border-border bg-background/60"
                  >
                    <div className="flex items-center gap-1 px-2 py-1">
                      <label className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2">
                        <input
                          type="checkbox"
                          checked={kbChecked}
                          onChange={() => handleToggleKb(kb.id)}
                          aria-label={`选择知识库 ${kb.name}`}
                          className="relative h-4 w-4 shrink-0 rounded border-border accent-primary after:absolute after:-inset-3 after:content-['']"
                        />
                        <span className="truncate text-sm font-medium text-foreground">
                          {kb.name}
                        </span>
                      </label>
                      <button
                        type="button"
                        data-testid={`expand-kb-docs-${kb.id}`}
                        aria-label={`展开文档列表 ${kb.name}`}
                        aria-expanded={isExpanded}
                        onClick={() => handleToggleExpandKb(kb.id)}
                        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="space-y-1 border-t border-border px-3 py-2">
                        {loadingDocs && (
                          <div className="flex min-h-[44px] items-center gap-2 text-xs text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>正在加载文档…</span>
                          </div>
                        )}

                        {!loadingDocs && docError && (
                          <div
                            role="alert"
                            className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
                          >
                            {docError}
                          </div>
                        )}

                        {!loadingDocs && !docError && docs.length === 0 && (
                          <p className="py-2 text-xs text-muted-foreground">该知识库暂无文档。</p>
                        )}

                        {!loadingDocs &&
                          !docError &&
                          docs.map((doc) => {
                            const selectable = isDocSelectable(doc);
                            const docChecked = draftDocs.some(
                              (item) =>
                                item.knowledgeBaseId === kb.id && item.documentId === doc.id
                            );
                            const displayVersion = doc.servingVersion ?? doc.version;

                            return (
                              <label
                                key={doc.id}
                                className={cn(
                                  'flex min-h-[44px] items-center gap-2.5 rounded-lg px-2 text-xs',
                                  selectable
                                    ? 'cursor-pointer hover:bg-muted/60'
                                    : 'cursor-not-allowed opacity-60'
                                )}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!selectable}
                                  checked={docChecked}
                                  onChange={() => handleToggleDoc(kb.id, doc)}
                                  aria-label={`选择文档 ${doc.name}`}
                                  className="relative h-4 w-4 shrink-0 rounded border-border accent-primary after:absolute after:-inset-3 after:content-['']"
                                />
                                <FileText
                                  className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span className="min-w-0 flex-1 truncate text-foreground">
                                  {doc.name}
                                </span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                  v{displayVersion}
                                </span>
                                {!selectable && (
                                  <span className="shrink-0 text-[11px] text-muted-foreground">
                                    未就绪
                                  </span>
                                )}
                              </label>
                            );
                          })}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>

          <DialogFooter className="flex flex-col-reverse gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleResetAuto}
              className="min-h-[44px] min-w-[44px] rounded-xl text-xs text-muted-foreground hover:text-foreground"
            >
              恢复自动
            </Button>
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOpen(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl text-xs"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="knowledge-scope-picker-apply"
                onClick={handleApply}
                className="min-h-[44px] min-w-[44px] rounded-xl text-xs"
              >
                应用范围
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
