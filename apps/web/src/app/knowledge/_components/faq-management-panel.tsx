'use client';

/**
 * 知识库问答对 (FAQ) 管理面板 (FaqManagementPanel)
 *
 * 核心设计契约：
 * 1. 列表浏览与搜索：支持实时搜索标准问题、答案和相似问；支持启用状态快速切换；
 * 2. 增删改操作流：点击新建打开 FaqEditDialog，保存后秒级就绪；支持单条编辑与删除二次确认；
 * 3. 批量 CSV 导入导出：集成 FaqImportModal 与 /api/knowledge-bases/[id]/faqs/export 端点；
 * 4. 移动端热区与无障碍：所有 Switch 开关、按钮热区严格保持 >= 44x44px，窄屏自适应无横向溢出。
 */

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import {
  Plus,
  Search,
  Upload,
  Download,
  HelpCircle,
  Edit2,
  Trash2,
  Loader2,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import { fetchWithAuth } from '@/lib/api/client';
import { FaqEditDialog } from './faq-edit-dialog';
import { FaqImportModal } from './faq-import-modal';
import { type KnowledgeFaqItem } from '@repo/shared';

export interface FaqManagementPanelProps {
  knowledgeBaseId: string;
  /** 从原对话深链跳转需要高亮定位的 FAQ ID */
  highlightFaqId?: string | null;
}

export function FaqManagementPanel({ knowledgeBaseId, highlightFaqId }: FaqManagementPanelProps) {
  const [faqs, setFaqs] = React.useState<KnowledgeFaqItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [search, setSearch] = React.useState('');
  const [filterEnabled, setFilterEnabled] = React.useState<string>('all'); // 启用状态筛选：全部 | 已启用 | 已停用
  const cardRefs = React.useRef<Record<string, HTMLDivElement | null>>({});

  // 弹窗状态
  const [isEditOpen, setIsEditOpen] = React.useState(false);
  const [editingFaq, setEditingFaq] = React.useState<KnowledgeFaqItem | null>(null);
  const [isImportOpen, setIsImportOpen] = React.useState(false);
  const [deleteTargetFaq, setDeleteTargetFaq] = React.useState<KnowledgeFaqItem | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [reviewingFaqId, setReviewingFaqId] = React.useState<string | null>(null);

  // 1. 获取 FAQ 列表
  const loadFaqs = React.useCallback(async () => {
    if (!knowledgeBaseId) return;
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (filterEnabled === 'enabled') params.set('enabled', 'true');
      if (filterEnabled === 'disabled') params.set('enabled', 'false');

      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs?${params.toString()}`
      );
      const json = await res.json();
      if (json.success && json.data?.faqs) {
        setFaqs(json.data.faqs);
      }
    } catch (err) {
      console.error('[faq-panel] 加载问答对失败:', err);
    } finally {
      setLoading(false);
    }
  }, [knowledgeBaseId, search, filterEnabled]);

  React.useEffect(() => {
    loadFaqs();
  }, [loadFaqs]);

  // 深链高亮定位：列表加载完成后尝试将目标问答卡滚动至视口中央
  React.useEffect(() => {
    if (loading || !highlightFaqId) return; // qa-mutate-ignore: loading 为 true 时列表卡片尚未挂载 cardRefs 为空，不产生 scrollIntoView 副作用
    const targetNode = cardRefs.current[highlightFaqId];
    targetNode?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [loading, highlightFaqId, faqs]);

  // 2. 状态切换
  const handleToggle = async (faq: KnowledgeFaqItem) => {
    const nextStatus = !faq.enabled;
    // 乐观更新
    setFaqs((prev) =>
      prev.map((f) => (f.id === faq.id ? { ...f, enabled: nextStatus } : f))
    );

    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs/${faq.id}/toggle`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: nextStatus }),
        }
      );
      const json = await res.json();
      if (!json.success) {
        // 回滚
        setFaqs((prev) =>
          prev.map((f) => (f.id === faq.id ? { ...f, enabled: faq.enabled } : f))
        );
      }
    } catch {
      setFaqs((prev) =>
        prev.map((f) => (f.id === faq.id ? { ...f, enabled: faq.enabled } : f))
      );
    }
  };

  // 2.5 确认独立使用（保留原启停开关状态，绝不覆盖用户手动停用）
  const handleConfirmIndependent = async (faq: KnowledgeFaqItem) => {
    if (reviewingFaqId) return;
    setReviewingFaqId(faq.id);
    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs/${faq.id}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'confirm_independent',
            ...(typeof faq.editRevision === 'number'
              ? { expectedEditRevision: faq.editRevision }
              : {}),
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (res.status === 409) {
        toast.error(json.error || '条目已被其他操作修改，请刷新后重试');
        await loadFaqs();
        return;
      }
      if (!res.ok || !json.success || !json.data?.faq) {
        throw new Error(json.error || '确认独立使用失败，请稍后重试');
      }
      setFaqs((prev) =>
        prev.map((f) => (f.id === faq.id ? json.data.faq : f))
      );
      toast.success('已确认独立使用');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '确认独立使用失败，请稍后重试';
      console.error('[faq-panel] 确认独立使用失败:', err);
      toast.error(msg);
    } finally {
      setReviewingFaqId(null);
    }
  };

  // 3. 删除确认与执行
  const requestDeleteFaq = (faq: KnowledgeFaqItem) => {
    setDeleteError(null);
    setDeleteTargetFaq(faq);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetFaq || deleteSubmitting) return;

    setDeleteSubmitting(true);
    setDeleteError(null);

    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs/${deleteTargetFaq.id}`,
        {
          method: 'DELETE',
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '删除问答对失败，请稍后重试');
      }

      setFaqs((prev) => prev.filter((f) => f.id !== deleteTargetFaq.id));
      setDeleteTargetFaq(null);
      toast.success('已删除问答对');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除问答对失败，请稍后重试';
      console.error('[faq-panel] 删除失败:', err);
      setDeleteError(msg);
      toast.error(msg);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  // 4. 保存（新建/修改）
  const handleSaveFaq = async (data: {
    question: string;
    answer: string;
    similarQuestions: string[];
  }) => {
    if (editingFaq) {
      // 更新
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs/${editingFaq.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      );
      const json = await res.json();
      if (!json.success) {
        throw new Error(json.error || '更新失败');
      }
      setFaqs((prev) =>
        prev.map((f) => (f.id === editingFaq.id ? json.data.faq : f))
      );
    } else {
      // 创建
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/faqs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      );
      const json = await res.json();
      if (!json.success) {
        throw new Error(json.error || '创建失败');
      }
      setFaqs((prev) => [json.data.faq, ...prev]);
    }
  };

  // 5. CSV 批量导入
  const handleImportCsv = async (csvText: string) => {
    const res = await fetchWithAuth(
      `/api/knowledge-bases/${knowledgeBaseId}/faqs/import`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: csvText }),
      }
    );
    const json = await res.json();
    if (!json.success) {
      throw new Error(json.error || '导入失败');
    }
    await loadFaqs();
    return json.data;
  };

  // 6. CSV 导出（走认证传输通道下载 Blob，避免裸 window.open 缺失 Bearer 必返 401）
  const handleExportCsv = async () => {
    try {
      const res = await fetchWithAuth(`/api/knowledge-bases/${knowledgeBaseId}/faqs/export`);
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || `导出失败（HTTP ${res.status}）`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const matched = disposition.match(/filename="?([^"]+)"?/i);
      const filename = matched?.[1] || `kb-${knowledgeBaseId}-faq-export.csv`;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出失败，请稍后重试');
    }
  };

  return (
    <div className="space-y-4">
      {/* 顶部操作工具栏 */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        {/* 搜索框与状态筛选 */}
        <div className="flex flex-1 items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="搜索标准问题、答案或相似问..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-11"
            />
          </div>

          <Button
            variant="outline"
            size="icon"
            onClick={loadFaqs}
            disabled={loading}
            title="刷新问答对列表"
            className="min-h-[44px] min-w-[44px] shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {/* 动作按钮组 */}
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => setIsImportOpen(true)}
            className="min-h-[44px] min-w-[44px] px-3.5 flex-1 sm:flex-none"
          >
            <Upload className="w-4 h-4 mr-1.5" />
            导入 CSV
          </Button>

          <Button
            variant="outline"
            onClick={handleExportCsv}
            disabled={faqs.length === 0}
            className="min-h-[44px] min-w-[44px] px-3.5 flex-1 sm:flex-none"
          >
            <Download className="w-4 h-4 mr-1.5" />
            导出 CSV
          </Button>

          <Button
            onClick={() => {
              setEditingFaq(null);
              setIsEditOpen(true);
            }}
            className="min-h-[44px] min-w-[44px] px-4 flex-1 sm:flex-none"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            新建问答
          </Button>
        </div>
      </div>

      {/* 问答列表容器 */}
      {loading ? (
        <div className="py-16 text-center text-muted-foreground flex flex-col items-center justify-center gap-2">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <p className="text-sm">正在加载问答对...</p>
        </div>
      ) : faqs.length === 0 ? (
        <Card className="border-dashed bg-muted/10">
          <CardContent className="py-14 text-center space-y-3">
            <div className="p-3 bg-muted/60 rounded-full w-12 h-12 mx-auto flex items-center justify-center text-muted-foreground">
              <HelpCircle className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h3 className="font-medium text-base">暂无问答对 (FAQ)</h3>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                FAQ 问答对作为知识库精度压舱石，支持极高置信度秒级短路与官方口径强约束。
              </p>
            </div>
            <div className="pt-2 flex items-center justify-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsImportOpen(true)}
                className="min-h-[44px] min-w-[44px]"
              >
                <Upload className="w-4 h-4 mr-1.5" />
                批量导入
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setEditingFaq(null);
                  setIsEditOpen(true);
                }}
                className="min-h-[44px] min-w-[44px]"
              >
                <Plus className="w-4 h-4 mr-1.5" />
                立即新建
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          <div className="text-xs text-muted-foreground flex items-center justify-between px-1">
            <span>共收录 {faqs.length} 条标准问答</span>
            <span className="text-muted-foreground/80">修改或启用后即时生效</span>
          </div>

          <div className="grid gap-3">
            {faqs.map((faq) => {
              const isHighlighted = Boolean(highlightFaqId && faq.id === highlightFaqId);
              return (
                <Card
                  key={faq.id}
                  ref={(node) => {
                    cardRefs.current[faq.id] = node;
                  }}
                  data-testid={`faq-card-${faq.id}`}
                  data-highlighted={isHighlighted ? 'true' : 'false'}
                  className={`transition-colors border ${
                    isHighlighted
                      ? 'border-primary bg-primary/5 ring-2 ring-primary/40'
                      : faq.enabled
                        ? 'bg-card'
                        : 'bg-muted/20 opacity-80'
                  }`}
                >
                  <CardContent className="p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    {/* 左侧内容区 */}
                    <div className="space-y-2 flex-1 min-w-0 w-full">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-semibold text-sm sm:text-base text-foreground break-all">
                          {faq.question}
                        </h4>
                        {isHighlighted && (
                          <Badge
                            variant="outline"
                            className="text-[10px] py-0 px-1.5 border-primary/40 bg-primary/10 text-primary"
                          >
                            来自对话
                          </Badge>
                        )}
                        <Badge
                          variant={faq.enabled ? 'default' : 'secondary'}
                          className="text-[10px] py-0 px-1.5"
                        >
                          {faq.enabled ? '已启用' : '已停用'}
                        </Badge>
                      {faq.reviewStatus === 'pending_review' && (
                        <Badge
                          variant="outline"
                          className="text-[10px] py-0 px-1.5 border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                        >
                          待复核
                        </Badge>
                      )}
                      {faq.hitCount > 0 && (
                        <span className="text-[11px] text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded">
                          命中 {faq.hitCount} 次
                        </span>
                      )}
                    </div>

                    {/* 待复核来源原因与独立使用确认 */}
                    {faq.reviewStatus === 'pending_review' && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
                          <span className="break-words leading-relaxed">
                            {faq.reviewReason || '来源已变更或删除，请复核后确认可独立使用或删除该条目'}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleConfirmIndependent(faq)}
                          disabled={reviewingFaqId === faq.id}
                          className="min-h-[44px] min-w-[44px] shrink-0 px-3 text-xs border-amber-500/40 bg-background/80 hover:bg-background"
                        >
                          {reviewingFaqId === faq.id ? (
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                          )}
                          确认独立使用
                        </Button>
                      </div>
                    )}

                    {/* 答案预览 */}
                    <p className="text-xs sm:text-sm text-muted-foreground line-clamp-2 break-all">
                      {faq.answer}
                    </p>

                    {/* 相似问徽标 */}
                    {faq.similarQuestions && faq.similarQuestions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] text-muted-foreground">相似问：</span>
                        {faq.similarQuestions.map((sim, idx) => (
                          <Badge
                            key={idx}
                            variant="outline"
                            className="text-[11px] font-normal py-0 px-1.5 bg-muted/40"
                          >
                            {sim}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 右侧操作区 */}
                  <div className="flex items-center gap-3 shrink-0 self-end sm:self-center border-t sm:border-t-0 pt-2 sm:pt-0 w-full sm:w-auto justify-between sm:justify-end">
                    {/* 启停 Switch 开关（符合 >=44px 交互边界） */}
                    <div className="flex items-center gap-2 min-h-[44px] min-w-[44px] px-1">
                      <span className="text-xs text-muted-foreground hidden sm:inline">
                        {faq.enabled ? '启用' : '停用'}
                      </span>
                      <Switch
                        checked={faq.enabled}
                        onCheckedChange={() => handleToggle(faq)}
                        aria-label={`切换问答“${faq.question}”的启用状态`}
                      />
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          setEditingFaq(faq);
                          setIsEditOpen(true);
                        }}
                        title="编辑问答对"
                        className="min-h-[44px] min-w-[44px] text-muted-foreground hover:text-foreground"
                      >
                        <Edit2 className="w-4 h-4" />
                      </Button>

                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => requestDeleteFaq(faq)}
                        aria-label={`删除问答「${faq.question}」`}
                        title="删除问答对"
                        data-testid={`delete-faq-${faq.id}`}
                        className="min-h-[44px] min-w-[44px] text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* 新建/编辑弹窗 */}
      <FaqEditDialog
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        faq={editingFaq}
        onSave={handleSaveFaq}
      />

      {/* 批量 CSV 导入模态框 */}
      <FaqImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onImport={handleImportCsv}
      />

      {/* 问答对删除二次确认弹窗（与文档删除弹窗视觉统一） */}
      <Dialog
        open={!!deleteTargetFaq}
        onOpenChange={(open) => {
          if (!open && !deleteSubmitting) {
            setDeleteTargetFaq(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md rounded-2xl"
          data-testid="delete-faq-confirm-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">确认删除问答对</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
              删除后该问答对及其相似问将立即失效，且无法恢复。
            </DialogDescription>
          </DialogHeader>

          {deleteTargetFaq && (
            <div className="space-y-3 py-1">
              <div className="rounded-xl border border-[var(--kb-border,hsl(var(--border)))] bg-[var(--kb-subtle,hsl(var(--muted)/0.4))] px-3.5 py-2.5 text-xs font-medium text-foreground break-all">
                {deleteTargetFaq.question}
              </div>

              {deleteError && (
                <p className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                  {deleteError}
                </p>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 pt-1 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeleteTargetFaq(null);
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
              data-testid="confirm-delete-faq-button"
              onClick={handleConfirmDelete}
              disabled={deleteSubmitting}
              className="min-h-[44px] rounded-xl text-xs font-semibold"
            >
              {deleteSubmitting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
