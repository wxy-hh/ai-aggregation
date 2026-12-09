'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { adminApi } from '@/lib/api/admin-api';
import { toast } from 'sonner';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { ADMIN_BATCH_DELETE_MAX_IDS } from '@/lib/constants/admin-batch';
import { useAuthStore } from '@/stores/auth-store';
import { DeleteUserDialog } from './delete-user-dialog';
import { EditUserDialog, type AdminUserRecord } from './edit-user-dialog';
import { CreateUserDialog } from './create-user-dialog';
import { BatchDeleteUsersDialog } from './batch-delete-users-dialog';

/** 与 admin-api.ts 中的 AdminUser 保持一致 */
interface AdminUser {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  role: string;
  status: string;
  tokens: number;
  createdAt: string;
}

/**
 * 批量删除的目标集合：两种模式互斥（ADR-0079 决策 3），不做并集。
 *
 * 由调用方显式指定，而不是在执行时读取当前模式状态——「继续删除剩余」
 * 必须沿用上一次截断时的目标，而不是当下的模式。
 */
type BatchDeleteTarget =
  | { mode: 'search'; search: string }
  | { mode: 'ids'; ids: string[] };

const GLASS_PANEL =
  'relative overflow-hidden border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(180deg,rgba(255,255,255,0.76),rgba(255,255,255,0.30),transparent)] shadow-[0_20px_60px_-10px_rgba(59,130,246,0.10)] backdrop-blur-[24px] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.78),rgba(15,23,42,0.62))]';

const GLASS_SURFACE =
  'border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(180deg,rgba(255,255,255,0.84),rgba(255,255,255,0.62))] shadow-[inset_0_1px_0_rgba(255,255,255,0.80),0_8px_20px_rgba(76,95,154,0.10)] backdrop-blur-[16px] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.72),rgba(15,23,42,0.56))]';

const ROW_SURFACE =
  'rounded-[24px] border border-[rgba(255,255,255,0.65)] bg-[linear-gradient(180deg,rgba(255,255,255,0.82),rgba(255,255,255,0.58))] shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_16px_28px_-24px_rgba(59,130,246,0.18)] backdrop-blur-[16px] transition-all duration-200 hover:-translate-y-[1px] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_24px_32px_-24px_rgba(59,130,246,0.22)] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.74),rgba(15,23,42,0.58))]';

const SEARCH_INPUT_CLASSES =
  'h-[48px] w-full rounded-[12px] border border-[rgba(255,255,255,0.72)] bg-[linear-gradient(180deg,rgba(255,255,255,0.92),rgba(255,255,255,0.78))] pl-10 pr-4 text-[14px] text-[var(--home-color-text-secondary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.88),var(--home-shadow-sm)] outline-none transition-[box-shadow,border-color,background-color] duration-200 placeholder:text-[var(--home-color-text-quaternary)] focus:border-[#BFDBFE] focus:bg-white focus:shadow-[0_0_0_2px_rgba(59,130,246,0.20),inset_0_1px_0_rgba(255,255,255,0.92),0_6px_16px_rgba(78,99,160,0.12)] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.78),rgba(15,23,42,0.64))] dark:text-slate-200 dark:focus:border-[#3B82F6]/40 dark:focus:bg-slate-900/[0.78]';

const TABLE_ACTION_BUTTON_CLASSES =
  'inline-flex h-8 min-w-[56px] shrink-0 items-center justify-center whitespace-nowrap rounded-[10px] border px-3 text-[12px] font-semibold transition-[background-color,box-shadow,color] duration-200';

function StatusBadge({ status }: { status: string }) {
  const styles =
    status === '正常'
      ? 'border-emerald-200/90 bg-emerald-50/90 text-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
      : status === '耗尽'
        ? 'border-rose-200/90 bg-rose-50/90 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
        : 'border-slate-200/90 bg-slate-100/90 text-slate-600 dark:border-slate-600/40 dark:bg-slate-700/30 dark:text-slate-300';

  return (
    <span
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-1.5 self-start whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold',
        styles
      )}
    >
      <span className="h-2 w-2 rounded-full bg-current opacity-80" />
      {status}
    </span>
  );
}

function RoleBadge({ role }: { role: string }) {
  return (
    <span
      className={cn(
        'inline-flex rounded-xl border px-3 py-1.5 text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_12px_22px_-20px_rgba(59,130,246,0.18)]',
        role === '管理员'
          ? 'border-[#BFD1FF] bg-[#EEF3FF] text-[#255DFF] dark:border-[#2D4FA3] dark:bg-[#1B2D57]/65 dark:text-[#BFD0FF]'
          : 'border-slate-200/90 bg-white/[0.82] text-slate-600 dark:border-white/10 dark:bg-slate-900/[0.72] dark:text-slate-300'
      )}
    >
      {role}
    </span>
  );
}

function formatJoinDate(createdAt: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(createdAt));
}

function getDisplayName(user: AdminUser): string {
  return user.username;
}

function UserAvatar({ user, size = 'md' }: { user: AdminUser; size?: 'md' | 'lg' }) {
  const avatarSizeClass = size === 'lg' ? 'h-12 w-12 text-base' : 'h-11 w-11 text-base';

  if (user.avatar) {
    return (
      <div
        className={cn(
          'relative shrink-0 overflow-hidden rounded-full shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_18px_30px_-24px_rgba(59,130,246,0.2)]',
          avatarSizeClass
        )}
      >
        {/* 管理后台优先展示用户已上传的真实头像，缺失时再回退到首字母占位。 */}
        <img
          src={user.avatar}
          alt={`${getDisplayName(user)} 的头像`}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-semibold text-[#3066FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_18px_30px_-24px_rgba(59,130,246,0.2)]',
        avatarSizeClass,
        'bg-gradient-to-br from-[#DCEBFF] to-[#BCD7FF]'
      )}
    >
      {getDisplayName(user).charAt(0).toUpperCase()}
    </div>
  );
}

/**
 * 将 API 返回的 AdminUser 转换为 AdminUserRecord，供 EditUserDialog 直接使用。
 */
function toRecord(user: AdminUser): AdminUserRecord {
  const displayStatus: AdminUserRecord['status'] = user.status === 'disabled' ? '已禁用' : '正常';
  const displayRole: AdminUserRecord['role'] = user.role === 'admin' ? '管理员' : '普通用户';

  return {
    id: user.id,
    name: user.username,
    email: user.email || '',
    role: displayRole,
    tokens: user.role === 'admin' ? '无限额度' : user.tokens.toLocaleString() + ' Tokens',
    status: displayStatus,
    avatar: user.avatar || '',
    initials: user.username.charAt(0).toUpperCase(),
    avatarTone: 'bg-gradient-to-br from-[#DCEBFF] to-[#BCD7FF] text-[#3066FF]',
  };
}

export function UserManagementShell() {
  const currentUserId = useAuthStore((s) => s.user?.id);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [total, setTotal] = useState(0);
  const [deletableCount, setDeletableCount] = useState(0);
  const [adminCount, setAdminCount] = useState(0);
  const [disabledCount, setDisabledCount] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 300);
  const [selectedUser, setSelectedUser] = useState<AdminUserRecord | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [deleteDialogUser, setDeleteDialogUser] = useState<{ id: string; username: string } | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // ============ 批量删除管理态（ADR-0079 决策 3）============
  /** 是否处于显式管理态：只有显式入口可进入 */
  const [selectionMode, setSelectionMode] = useState(false);
  /** 已勾选的用户 id 集合：跨页保留，但批量操作只作用于可见项 */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  /** 「全选匹配」模式开关：开启后删除集合由搜索条件动态决定 */
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [batchDialogOpen, setBatchDialogOpen] = useState(false);
  const [isBatchDeleting, setIsBatchDeleting] = useState(false);
  /** 因单次上限而尚未删除的数量：>0 时提供「继续删除剩余」 */
  const [pendingRemaining, setPendingRemaining] = useState(0);
  /**
   * 截断时的搜索词快照：续删必须沿用同一搜索条件，
   * 否则「继续删除剩余 N 个」承诺的数与实际删除的集会对不上。
   */
  const [pendingSearch, setPendingSearch] = useState<string | null>(null);

  const PAGE_SIZE = 10;

  /** 在途请求的取消句柄：用于丢弃过时响应，避免慢响应覆盖新响应（决策 5） */
  const abortRef = useRef<AbortController | null>(null);

  const fetchUsers = useCallback(async () => {
    // 取消上一次在途请求：先发慢响应不得覆盖后发快响应
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    try {
      const res = await adminApi.listUsers({
        search: debouncedSearch || undefined,
        page,
        limit: PAGE_SIZE,
      });
      // 请求已被取消时丢弃结果，避免过时数据回写
      if (controller.signal.aborted) return;
      if (res.success && res.data) {
        setUsers(res.data.users);
        setTotal(res.data.meta.total);
        setDeletableCount(res.data.meta.deletableCount);
        setAdminCount(res.data.meta.adminCount);
        setDisabledCount(res.data.meta.disabledCount);
      }
    } catch {
      // 取消导致的 abort 不算错误，不弹提示
      if (controller.signal.aborted) return;
      toast.error('加载用户列表失败');
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [debouncedSearch, page]);

  // 取数：不再用 setTimeout 延迟（决策 5）——点击翻页立即进入待加载态；
  // Strict Mode 双调用与组件卸载由 AbortController 的取消语义兜住。
  useEffect(() => {
    fetchUsers();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchUsers]);

  // 切换搜索关键词时回到第一页
  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setPage(1);
  };

  /**
   * 页码钳制：删除可能让搜索结果集缩水到不足当前页
   * （如全选匹配删光后 total=0，可用页数只剩 1 页），
   * 此时应回到最后一页，而不是停在不存在的页码上。
   *
   * 依赖最新的 total（而非删除前的快照），故放在 effect 里做。
   */
  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > maxPage) {
      setPage(maxPage);
    }
  }, [total, page]);

  const headlineDescription = useMemo(
    () => '超级管理员专属控制台：全局用户权限审核、算力额度分配与账户状态监控。',
    []
  );

  const SUMMARY_CARDS = [
    { label: '总用户数', value: String(total), tone: 'text-slate-950 dark:text-white' as const },
    {
      label: '管理员',
      value: String(adminCount),
      tone: 'text-[#255DFF]' as const,
    },
    {
      label: '已停用',
      value: String(disabledCount),
      tone: 'text-rose-500' as const,
    },
  ];

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const handleDelete = (user: AdminUser) => {
    setDeleteDialogUser({ id: user.id, username: getDisplayName(user) });
    setDeleteDialogOpen(true);
  };

  const handleEdit = (record: AdminUserRecord) => {
    setSelectedUser(record);
    setEditDialogOpen(true);
  };

  // ============ 批量删除管理态（ADR-0079 决策 3）============

  /** 切换某条目的勾选态 */
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  /**
   * 进入管理态（页头「批量管理」按钮的唯一入口）
   *
   * 页头按钮在管理态下切换为「完成」，此时它必须**退出**管理态：
   * 底部操作条按 DESIGN.md §8.7 只在「存在可见的已选项」时出现，
   * 没有可见勾选时页头「完成」是唯一的退出入口（移动端没有 Esc 键）。
   */
  const enterSelectionMode = useCallback(() => {
    setSelectionMode(true);
  }, []);

  /** 退出管理态并复位一次性上下文（Esc 与「取消」共用） */
  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setSelectAllMatching(false);
    // 未删完的剩余数属于上一次删除的上下文，退出管理态即失效
    setPendingRemaining(0);
    setPendingSearch(null);
  }, []);

  /**
   * 「全选匹配」开关：开启后删除集合由搜索条件动态决定，与逐条勾选互斥。
   * 搜索词为空时不可用——空搜索意味着全库普通用户，误操作后果不可逆。
   */
  const canSelectAllMatching = debouncedSearch.trim().length > 0;

  /** 当前可见（已加载）且可删除的用户：管理员不可删除 */
  const deletableUsers = useMemo(
    () => users.filter((user) => user.role !== 'admin'),
    [users]
  );

  /**
   * 当前页可见且已勾选的用户：批量删除的作用域（可见项作用域，ADR-0079 决策 3）。
   *
   * 跨页 / 被搜索隐藏的勾选仍留在选择集合中，但不参与本次操作——
   * 删除确认弹窗展示的条数必须等于实际将删除的条数（DESIGN.md §8.7）。
   */
  const visibleSelectedUsers = useMemo(
    () => deletableUsers.filter((user) => selectedIds.has(user.id)),
    [deletableUsers, selectedIds]
  );

  /** 隐藏的勾选数：不在当前页的已选项——保留在集合中，本次不删除 */
  const hiddenSelectedCount = selectedIds.size - visibleSelectedUsers.length;

  /** 全选匹配模式下的删除规模：与列表同搜索条件的可删除用户数 */
  const selectAllMatchingCount = deletableCount;

  /** 当前删除集合的规模：两种模式互斥，不做并集 */
  const batchTargetCount = selectAllMatching ? selectAllMatchingCount : visibleSelectedUsers.length;

  /** 确认弹窗中展示的用户名：逐条勾选取已勾选的可见项，全选匹配取当前可见的前几条 */
  const batchPreviewNames = useMemo(() => {
    if (selectAllMatching) {
      return deletableUsers.slice(0, 3).map((user) => getDisplayName(user));
    }
    return visibleSelectedUsers.map((user) => getDisplayName(user));
  }, [selectAllMatching, deletableUsers, visibleSelectedUsers]);

  /**
   * 续删入口是否可用：上次截断确有剩余，且当前搜索词与截断时一致。
   *
   * 搜索词变了就说明「剩余」属于另一个集合，续删会删错人——此时按钮不再出现，
   * 新集合改走「批量删除」→ 确认弹窗。
   */
  const canContinueDelete =
    pendingRemaining > 0 && pendingSearch !== null && pendingSearch === debouncedSearch.trim();

  /**
   * 本次请求的预测剩余量：目标规模超过单次上限的部分（ADR-0079 决策 1）。
   *
   * 用客户端已知的上限预测，而不是上一次响应的回报值——上一次回报的剩余数
   * 属于上一次的目标集合，直接拿来用会渲染出「先删 20 个、其余 20 个」这种自相矛盾。
   */
  const predictedRemaining = Math.max(0, batchTargetCount - ADMIN_BATCH_DELETE_MAX_IDS);

  /** 打开批量删除确认弹窗 */
  const openBatchDeleteDialog = () => {
    if (batchTargetCount === 0) return;
    setBatchDialogOpen(true);
  };

  /**
   * 执行一次批量删除并收尾。
   *
   * 两种模式互斥（决策 3）：全选匹配按搜索条件删，逐条勾选按 id 列表删。
   * 目标集合由调用方显式给出——「继续删除剩余」必须沿用上一次截断时的目标，
   * 不能按当下的模式重算。
   *
   * 服务端在超过单次上限时截断并回报 remaining——此时保留删除模式并提供
   * 「继续删除剩余」，用户点一下即可接着删完，不必重新搜索或重新勾选（US-5）。
   *
   * @param options.target 本次删除的目标集合
   */
  const runBatchDelete = async (options: { target: BatchDeleteTarget }) => {
    setIsBatchDeleting(true);
    try {
      const { target } = options;
      const params =
        target.mode === 'search' ? { search: target.search } : { ids: target.ids };

      const res = await adminApi.batchDeleteUsers(params);
      const deleted = res.data?.deleted ?? 0;
      const remaining = res.data?.remaining ?? 0;

      if (remaining > 0) {
        toast.info(`已删除 ${deleted} 个用户，剩余 ${remaining} 个未删除，可继续删除`);
        // 保留当前删除模式与勾选集合，让操作条上的「继续删除剩余」能沿用同一目标；
        // 同时记下本次使用的搜索词——续删必须沿用它，否则剩余数指向另一个集合
        setPendingRemaining(remaining);
        setPendingSearch(target.mode === 'search' ? target.search : null);
      } else {
        toast.success(`已删除 ${deleted} 个用户`);
        setPendingRemaining(0);
        setPendingSearch(null);
        setSelectedIds(new Set());
        setSelectAllMatching(false);
        setSelectionMode(false);
      }

      // 无论从哪条路径进来，删除完成后都关闭确认弹窗：
      // 续删入口在底部操作条上，弹窗若留着会挡住 Esc，也会让模态覆层挡住续删按钮
      setBatchDialogOpen(false);

      // 删除后当前页可能已空：在非第一页时回退一页，避免停留在翻不回去的空页。
      //
      // 判据是「本次删除是否覆盖了当前页的全部可见行」，**不能用删除总数**：
      // 全选匹配模式一次删掉的是整个搜索结果集（可达上百），而当前页只有十行，
      // 用总数相减会恒为负 → 在第 2 页上删除也会无端跳回第 1 页（F2）。
      //
      // 逐条勾选模式：删除的正是当前页可见且已勾选的那些（作用域即可见项），
      // 故只有当「被删数 ≥ 当前页可删行数」时才判定本页已空。
      // 全选匹配模式：删除范围是整个搜索结果集，与当前页无关，
      // 因此**不因删除而改变页码**，只重新取数让列表反映最新结果。
      const currentPageEmptied =
        target.mode === 'search'
          ? false
          : deletableUsers.length > 0 && deleted >= deletableUsers.length;

      if (currentPageEmptied && page > 1) {
        setPage((p) => Math.max(1, p - 1));
      } else {
        await fetchUsers();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量删除失败');
    } finally {
      setIsBatchDeleting(false);
    }
  };

  /** 确认弹窗的删除动作：按当前模式构造目标集合 */
  const handleBatchDelete = () =>
    runBatchDelete({
      target: selectAllMatching
        ? { mode: 'search', search: debouncedSearch.trim() }
        : { mode: 'ids', ids: visibleSelectedUsers.map((user) => user.id) },
    });

  /**
   * 继续删除剩余：沿用上次截断时的搜索词再执行一次，不重新搜索、不重新勾选。
   */
  const handleContinueDelete = () =>
    runBatchDelete({
      target: { mode: 'search', search: pendingSearch ?? debouncedSearch.trim() },
    });

  /**
   * Esc 立即退出管理态（键盘触发不加延迟动画）。
   *
   * 确认弹窗打开时 Esc 归弹窗处理，不连带退出管理态并清空已选——
   * 这也是全局 Esc 监听必须带的弹窗守卫。
   */
  useEffect(() => {
    if (!selectionMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 确认弹窗**打开**时 Esc 归弹窗处理，不连带退出管理态。
        // 只看 data-state="open"：Radix 关闭后的弹窗仍留在 DOM 里，
        // 若只按 [role="dialog"] 判断，弹窗一旦开过 Esc 就永久失效。
        if (document.querySelector('[role="dialog"][data-state="open"]')) return;
        event.preventDefault();
        exitSelectionMode();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectionMode, exitSelectionMode]);

  // 分页按钮生成
  const pageButtons = useMemo(() => {
    const buttons: number[] = [];
    if (totalPages <= 5) {
      for (let i = 1; i <= totalPages; i++) buttons.push(i);
    } else {
      buttons.push(1);
      if (page > 3) buttons.push(-1); // 省略号标记
      const start = Math.max(2, page - 1);
      const end = Math.min(totalPages - 1, page + 1);
      for (let i = start; i <= end; i++) buttons.push(i);
      if (page < totalPages - 2) buttons.push(-2); // 省略号标记
      buttons.push(totalPages);
    }
    return buttons;
  }, [page, totalPages]);

  const footerText = `显示 ${(page - 1) * PAGE_SIZE + 1} 到 ${Math.min(page * PAGE_SIZE, total)}，共 ${total} 名用户`;

  // 获取显示状态
  const getDisplayStatus = (user: AdminUser): string => {
    return user.status === 'disabled' ? '已禁用' : '正常';
  };

  // 获取显示角色
  const getDisplayRole = (user: AdminUser): string => {
    return user.role === 'admin' ? '管理员' : '普通用户';
  };

  // 格式化 tokens 显示，管理员显示无限额度
  const formatTokens = (user: AdminUser): string => {
    if (user.role === 'admin') return '无限额度';
    return user.tokens.toLocaleString();
  };

  /**
   * 加载态分两态（ADR-0079 决策 5）：
   * - 首屏无数据：显示占位；
   * - 翻页/搜索时已有数据：**保留当前行不替换**，只用轻量指示表达进行中。
   *
   * 关键修复：旧实现把加载面板**追加**在常驻的旧行之下，面板的出现与消失
   * 就是「列表底部闪烁」的根因。
   */
  const hasNoDataYet = users.length === 0;

  const renderLoading = (
    <div className={cn(GLASS_SURFACE, 'rounded-[20px] px-5 py-7 text-center')}>
      <p className="text-[14px] text-[var(--home-color-text-tertiary)]">加载中...</p>
    </div>
  );

  /** 刷新中的轻量指示：顶部进度条 + 容器 aria-busy */
  const renderRefreshIndicator = (
    <div
      data-testid="admin-users-loading-indicator"
      className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden rounded-full bg-transparent"
      aria-hidden
    >
      <div className="h-full w-full origin-left animate-pulse bg-[linear-gradient(90deg,transparent,var(--home-color-primary-500),transparent)]" />
    </div>
  );

  /** 列表容器的刷新态：轻微降透明度 + aria-busy，保留既有内容不塌陷 */
  const listContainerClass = (base: string) =>
    cn(base, isLoading && hasNoDataYet === false && 'opacity-70 transition-opacity duration-200');

  const renderEmpty = (
    <div className={cn(GLASS_SURFACE, 'rounded-[20px] px-5 py-7 text-center')}>
      <p className="text-[14px] text-[var(--home-color-text-tertiary)]">
        {searchQuery ? `没有找到与"${searchQuery}"匹配的用户。` : '暂无用户数据。'}
      </p>
      {searchQuery && (
        <button
          type="button"
          className="mt-3 text-[13px] font-semibold text-[#255DFF] hover:underline"
          onClick={() => handleSearchChange('')}
        >
          清除搜索条件
        </button>
      )}
    </div>
  );

  return (
    <>
      <div className="relative min-h-full w-full overflow-y-auto custom-scrollbar overflow-x-hidden bg-[var(--home-color-page-bg)] px-4 pb-8 pt-6 dark:bg-slate-950 sm:px-6 lg:px-8 lg:py-10">
        <div
          className="pointer-events-none absolute inset-0 -z-10 dark:hidden"
          aria-hidden
          style={{
            backgroundColor: 'var(--home-color-page-bg)',
            backgroundImage:
              'radial-gradient(384px 384px at 14% 8%, rgba(219,234,254,0.50) 0%, rgba(219,234,254,0.18) 34%, rgba(219,234,254,0) 72%),' +
              'radial-gradient(288px 288px at 84% 16%, rgba(233,213,255,0.30) 0%, rgba(233,213,255,0.10) 30%, rgba(233,213,255,0) 66%),' +
              'linear-gradient(180deg, #FBFCFF 0%, #F7F9FE 42%, #F3F5FA 100%)',
          }}
        />
        <div
          className="pointer-events-none absolute inset-0 -z-10 hidden dark:block"
          aria-hidden
          style={{
            backgroundImage:
              'radial-gradient(900px 460px at 18% 10%, rgba(37,99,235,0.14) 0%, rgba(37,99,235,0.05) 34%, rgba(37,99,235,0) 70%),' +
              'radial-gradient(960px 520px at 80% 18%, rgba(99,102,241,0.1) 0%, rgba(99,102,241,0.04) 30%, rgba(99,102,241,0) 62%)',
          }}
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-[#DBEAFE]/70 via-white/20 to-transparent dark:from-blue-500/[0.08] dark:via-transparent" />

        <div className="relative mx-auto flex w-full max-w-[1400px] flex-col">
          <header
            className={cn(
              GLASS_PANEL,
              'rounded-[32px] px-5 py-4 sm:px-6 sm:py-5 lg:rounded-[40px] lg:px-8 lg:py-6'
            )}
          >
            <div className="pointer-events-none absolute inset-0 rounded-[32px] [mask-image:linear-gradient(to_bottom,black_30%,transparent_100%)] lg:rounded-[48px]" />
            <div className="pointer-events-none absolute top-0 inset-x-8 h-px bg-gradient-to-r from-transparent via-white/90 to-transparent opacity-80 dark:via-white/20" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/30 via-white/10 to-transparent dark:from-white/5 dark:via-transparent" />
            <div className="pointer-events-none absolute -right-10 top-0 h-32 w-32 rounded-full bg-[rgba(191,219,254,0.30)] blur-3xl dark:hidden" />

            <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-3xl">
                <div className="mb-3 inline-flex min-h-[24px] items-center gap-2 rounded-full bg-[rgba(59,130,246,0.10)] px-3 py-1 text-[12px] font-bold tracking-[0.05em] text-[var(--home-color-primary-600)]">
                  <span className="h-2 w-2 rounded-full bg-[var(--home-color-primary-500)]" />
                  超级管理员控制台
                </div>
                <h1 className="text-[26px] font-black tracking-[-0.025em] text-[var(--home-color-text-primary)] dark:text-white sm:text-[30px] lg:text-[36px]">
                  系统用户管理
                </h1>
                <p className="mt-2 max-w-2xl text-[15px] leading-[1.5] text-[var(--home-color-text-tertiary)] dark:text-slate-300">
                  {headlineDescription}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:min-w-[360px]">
                {SUMMARY_CARDS.map((card) => (
                  <div
                    key={card.label}
                    className={cn(
                      GLASS_SURFACE,
                      'relative overflow-hidden rounded-[20px] px-4 py-3'
                    )}
                  >
                    <div className="text-[12px] font-medium text-[var(--home-color-text-tertiary)] dark:text-slate-400">
                      {card.label}
                    </div>
                    <div
                      className={cn('mt-1.5 text-[16px] font-bold tracking-[-0.02em]', card.tone)}
                    >
                      {card.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </header>

          <section
            className={cn(
              GLASS_PANEL,
              'mt-6 rounded-[32px] px-4 py-4 sm:px-6 sm:py-5 lg:px-8 lg:py-7'
            )}
          >
            <div className="pointer-events-none absolute inset-0 rounded-[32px] [mask-image:linear-gradient(to_bottom,black_30%,transparent_100%)]" />
            <div className="pointer-events-none absolute top-0 inset-x-8 h-px bg-gradient-to-r from-transparent via-white/90 to-transparent opacity-80 dark:via-white/20" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/[0.28] via-white/10 to-transparent dark:from-white/5 dark:via-transparent" />
            <div className="pointer-events-none absolute -left-8 bottom-4 h-32 w-32 rounded-full bg-[rgba(233,213,255,0.24)] blur-3xl dark:hidden" />

            <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-1 flex-col gap-3 sm:flex-row">
                <div className="home-search relative flex-1">
                  <Search className="home-search-icon pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--home-color-text-quaternary)]" />
                  <input
                    type="text"
                    aria-label="搜索用户"
                    placeholder="搜索用户名或 ID..."
                    className={SEARCH_INPUT_CLASSES}
                    value={searchQuery}
                    onChange={(event) => handleSearchChange(event.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {selectionMode && (
                  <>
                    {/* 「全选匹配」开关：与逐条勾选互斥，搜索词为空时不可用 */}
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[12px] border border-[rgba(255,255,255,0.65)] bg-white/70 px-3 text-[13px] font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.84)] dark:border-white/10 dark:bg-white/[0.07] dark:text-slate-200">
                      {/* 勾选框本体只有 16px，外层 label 撑出 44px 高的点击区（移动端红线） */}
                      <span className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center">
                        <input
                          type="checkbox"
                          data-testid="admin-select-all-matching-toggle"
                          checked={selectAllMatching}
                          disabled={!canSelectAllMatching}
                          onChange={(event) => setSelectAllMatching(event.target.checked)}
                          className="h-4 w-4 cursor-pointer accent-[#4a72f5] disabled:cursor-not-allowed disabled:opacity-40"
                        />
                      </span>
                      全选匹配
                    </label>
                    {!canSelectAllMatching && (
                      <span className="text-[12px] text-[var(--home-color-text-tertiary)] dark:text-slate-400">
                        请先输入搜索词
                      </span>
                    )}
                    <span
                      data-testid="admin-batch-selected-count"
                      className="text-[13px] font-semibold text-[var(--home-color-text-secondary)] dark:text-slate-200"
                    >
                      {selectAllMatching
                        ? `全部匹配用户 ${selectAllMatchingCount} 个`
                        : `已选 ${visibleSelectedUsers.length} 个`}
                    </span>
                  </>
                )}

                <Button
                  type="button"
                  variant="outline"
                  data-testid="admin-batch-manage-button"
                  className="h-[44px] rounded-[12px] px-4 text-[14px]"
                  onClick={selectionMode ? exitSelectionMode : enterSelectionMode}
                >
                  {selectionMode ? '完成' : '批量管理'}
                </Button>

                <Button
                  type="button"
                  className="h-[44px] rounded-[12px] px-5 text-[14px]"
                  onClick={() => setCreateDialogOpen(true)}
                >
                  <UserPlus className="mr-2 h-5 w-5" />
                  新增用户
                </Button>
              </div>
            </div>

            <div
              className={cn('relative mt-5 hidden lg:block', listContainerClass(''))}
              data-testid="admin-users-list"
              aria-busy={isLoading && !hasNoDataYet}
            >
              {isLoading && !hasNoDataYet && renderRefreshIndicator}
              <div className="grid grid-cols-[minmax(0,2.1fr)_0.8fr_0.95fr_1.05fr_120px_132px] gap-5 px-6 pb-3 text-[12px] font-semibold text-[var(--home-color-text-tertiary)] dark:text-slate-400">
                <span>用户（头像 / 用户名 / ID）</span>
                <span>加入时间</span>
                <span>角色权限</span>
                <span>Token 余额</span>
                <span>状态</span>
                <span className="text-right">操作</span>
              </div>

              <div className="mt-3 space-y-3">
                {users.map((user) => (
                  <div
                    key={user.id}
                    data-testid="admin-user-row"
                    className={cn(
                      ROW_SURFACE,
                      'grid grid-cols-[minmax(0,2.1fr)_0.8fr_0.95fr_1.05fr_120px_132px] items-center gap-5 px-6 py-5'
                    )}
                  >
                    <div className="min-w-0 flex items-center gap-3.5">
                      {selectionMode && user.role !== 'admin' ? (
                        /* 勾选框本体只有 16px，用 44×44 的 label 承载点击区（移动端红线） */
                        <label className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px]">
                          <input
                            type="checkbox"
                            data-testid="admin-user-select-checkbox"
                            aria-label={`选择用户 ${getDisplayName(user)}`}
                            checked={selectedIds.has(user.id)}
                            onChange={() => toggleSelect(user.id)}
                            className="h-4 w-4 cursor-pointer accent-[#4a72f5]"
                          />
                        </label>
                      ) : (
                        <UserAvatar user={user} />
                      )}
                      <div className="min-w-0">
                        <p className="text-[15px] font-semibold tracking-tight text-slate-950 dark:text-white">
                          {getDisplayName(user)}
                        </p>
                        <p
                          className="truncate text-[13px] text-slate-500 dark:text-slate-400"
                          title={user.id}
                        >
                          {user.id}
                        </p>
                      </div>
                    </div>

                    <div className="text-[13px] font-medium text-slate-500 dark:text-slate-400">
                      {formatJoinDate(user.createdAt)}
                    </div>

                    <RoleBadge role={getDisplayRole(user)} />

                    <div className="text-[15px] font-semibold tracking-tight text-slate-950 dark:text-white">
                      {formatTokens(user)}
                      <span className="ml-1.5 text-[13px] font-medium text-slate-400">
                        {user.role === 'admin' ? '' : 'Tokens'}
                      </span>
                    </div>

                    <div className="justify-self-start">
                      <StatusBadge status={getDisplayStatus(user)} />
                    </div>

                    {/* 管理态下常规的更新与单删入口收起（DESIGN.md §8.7） */}
                    {!selectionMode && (
                      <div className="flex items-center justify-end gap-2 text-[13px] font-semibold">
                        <button
                          type="button"
                          className={cn(
                            TABLE_ACTION_BUTTON_CLASSES,
                            'border-[#D9E5FF] bg-[#F7FAFF] text-[#255DFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.86)] hover:bg-[#EFF6FF] hover:shadow-[0_8px_18px_-16px_rgba(59,130,246,0.28)]'
                          )}
                          onClick={() => handleEdit(toRecord(user))}
                        >
                          更新
                        </button>
                        {user.role !== 'admin' && (
                          <button
                            type="button"
                            className={cn(
                              TABLE_ACTION_BUTTON_CLASSES,
                              'gap-1 border-rose-200/90 bg-rose-50/90 text-rose-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.86)] hover:bg-rose-100/90 hover:shadow-[0_8px_18px_-16px_rgba(229,67,80,0.3)]'
                            )}
                            onClick={() => handleDelete(user)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>删除</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* 首屏无数据才显示占位；刷新时保留既有内容，不追加面板（决策 5） */}
              {isLoading && hasNoDataYet ? renderLoading : users.length === 0 ? renderEmpty : null}
            </div>

            {/* 移动端列表 */}
            <div
              className={cn('relative mt-5 grid gap-4 lg:hidden', listContainerClass(''))}
              data-testid="admin-users-list"
              aria-busy={isLoading && !hasNoDataYet}
            >
              {isLoading && !hasNoDataYet && renderRefreshIndicator}
              {users.map((user) => (
                <article key={user.id} data-testid="admin-user-row" className={cn(ROW_SURFACE, 'p-4')}>
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/20 to-transparent dark:from-white/5" />
                  <div className="relative">
                    <div className="flex items-start gap-4">
                      {selectionMode && user.role !== 'admin' ? (
                        /* 勾选框本体只有 16px，用 44×44 的 label 承载点击区（移动端红线） */
                        <label className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px]">
                          <input
                            type="checkbox"
                            data-testid="admin-user-select-checkbox"
                            aria-label={`选择用户 ${getDisplayName(user)}`}
                            checked={selectedIds.has(user.id)}
                            onChange={() => toggleSelect(user.id)}
                            className="mt-3 h-4 w-4 shrink-0 cursor-pointer accent-[#4a72f5]"
                          />
                        </label>
                      ) : (
                        <UserAvatar user={user} size="lg" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[15px] font-semibold text-slate-950 dark:text-white">
                            {getDisplayName(user)}
                          </h2>
                          <RoleBadge role={getDisplayRole(user)} />
                        </div>
                        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{user.id}</p>
                        <p className="mt-1 text-[12px] text-slate-400 dark:text-slate-500">
                          加入于{' '}
                          {formatJoinDate(user.createdAt)}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-3">
                      <div className={cn(GLASS_SURFACE, 'rounded-[16px] px-4 py-3')}>
                        <p className="text-xs text-slate-500 dark:text-slate-400">Token 余额</p>
                        <p className="mt-1 text-sm font-semibold text-slate-950 dark:text-white">
                          {formatTokens(user)}
                          {user.role !== 'admin' && ' Tokens'}
                        </p>
                      </div>
                      <div className={cn(GLASS_SURFACE, 'rounded-[16px] px-4 py-3')}>
                        <p className="text-xs text-slate-500 dark:text-slate-400">账号状态</p>
                        <div className="mt-2">
                          <StatusBadge status={getDisplayStatus(user)} />
                        </div>
                      </div>
                    </div>

                    {!selectionMode && (
                      <div className="mt-4 flex items-center gap-3 pb-[calc(env(safe-area-inset-bottom)+0.125rem)]">
                        <Button
                          type="button"
                          variant="outline"
                          className="h-11 flex-1 rounded-2xl text-sm"
                          onClick={() => handleEdit(toRecord(user))}
                        >
                          更新
                        </Button>
                        {user.role !== 'admin' && (
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-11 flex-1 rounded-2xl text-rose-500"
                            onClick={() => handleDelete(user)}
                          >
                            删除
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              ))}

              {/* 首屏无数据才显示占位；刷新时保留既有内容，不追加面板（决策 5） */}
              {isLoading && hasNoDataYet ? renderLoading : users.length === 0 ? renderEmpty : null}
            </div>

            {/* 分页 */}
            <div className="relative mt-6 flex flex-col gap-4 border-t border-[rgba(255,255,255,0.60)] pt-5 text-sm text-[var(--home-color-text-tertiary)] dark:border-white/10 dark:text-slate-400 sm:flex-row sm:items-center sm:justify-between">
              <p>{footerText}</p>

              <div className="flex items-center gap-2 self-end sm:self-auto">
                <button
                  type="button"
                  aria-label="上一页"
                  disabled={page <= 1 || isLoading}
                  className={cn(
                    GLASS_SURFACE,
                    'flex h-11 w-11 items-center justify-center rounded-[12px] text-[var(--home-color-text-tertiary)] hover:bg-white/90 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800/55'
                  )}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {pageButtons.map((btn, idx) => {
                  if (btn < 0) {
                    return (
                      <span key={`ellipsis-${idx}`} className="px-1">
                        ...
                      </span>
                    );
                  }
                  return (
                    <button
                      key={btn}
                      type="button"
                      disabled={isLoading}
                      onClick={() => setPage(btn)}
                      className={cn(
                        'flex h-11 min-w-[40px] items-center justify-center rounded-[12px] px-3 text-[14px] font-semibold transition-all disabled:opacity-40',
                        btn === page
                          ? 'bg-[rgba(59,130,246,0.12)] text-[var(--home-color-primary-600)] shadow-[0_8px_20px_rgba(76,95,154,0.08)]'
                          : 'border border-[rgba(255,255,255,0.60)] bg-[linear-gradient(180deg,rgba(255,255,255,0.84),rgba(255,255,255,0.62))] text-[var(--home-color-text-secondary)] shadow-[0_8px_20px_rgba(76,95,154,0.10)] hover:bg-white/90 dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.72),rgba(15,23,42,0.56))] dark:text-slate-200 dark:hover:bg-slate-800/55'
                      )}
                    >
                      {btn}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-label="下一页"
                  disabled={page >= totalPages || isLoading}
                  className={cn(
                    GLASS_SURFACE,
                    'flex h-11 w-11 items-center justify-center rounded-[12px] text-[var(--home-color-text-secondary)] hover:bg-white/90 disabled:opacity-40 dark:text-slate-200 dark:hover:bg-slate-800/55'
                  )}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </section>

          {/* 批量操作条：仅在管理态且当前有可操作目标时出现（DESIGN.md §8.7） */}
          {selectionMode && batchTargetCount > 0 && (
            <div
              data-testid="admin-batch-action-bar"
              className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-[calc(var(--app-mobile-chrome-bottom,1rem)+0.75rem)] lg:pb-6"
            >
              <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-full border border-[rgba(255,255,255,0.70)] bg-white/90 px-4 py-2.5 shadow-[0_18px_40px_-16px_rgba(59,130,246,0.28)] backdrop-blur-xl dark:border-white/12 dark:bg-[#111218]/[0.94]">
                <span
                  data-testid="admin-batch-selected-count"
                  className="text-[13px] font-semibold text-slate-700 dark:text-slate-100"
                >
                  {selectAllMatching
                    ? `全部匹配用户 ${selectAllMatchingCount} 个`
                    : `已选 ${visibleSelectedUsers.length} 个`}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  data-testid="admin-batch-delete-button"
                  disabled={batchTargetCount === 0 || isBatchDeleting}
                  className="min-h-[44px] rounded-full px-4 text-[13px]"
                  onClick={openBatchDeleteDialog}
                >
                  <Trash2 className="mr-1.5 h-4 w-4" />
                  批量删除
                </Button>
                {/* 因单次上限而未删完时提供续删入口（US-5）：沿用截断时的搜索词 */}
                {canContinueDelete && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="admin-batch-continue-delete"
                    disabled={isBatchDeleting}
                    className="min-h-[44px] rounded-full border-amber-300/80 bg-amber-50/90 px-4 text-[13px] font-semibold text-amber-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.84)] hover:bg-amber-100/90 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                    onClick={handleContinueDelete}
                  >
                    继续删除剩余 {pendingRemaining} 个
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="admin-batch-exit-button"
                  className="min-h-[44px] rounded-full px-4 text-[13px]"
                  onClick={exitSelectionMode}
                >
                  取消
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <EditUserDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        user={selectedUser}
        onSuccess={fetchUsers}
        currentUserId={currentUserId}
      />

      <CreateUserDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onSuccess={fetchUsers}
      />

      <DeleteUserDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          setDeleteDialogOpen(open);
          if (!open) setDeleteDialogUser(null);
        }}
        user={deleteDialogUser}
        onSuccess={fetchUsers}
      />

      <BatchDeleteUsersDialog
        open={batchDialogOpen}
        onOpenChange={setBatchDialogOpen}
        usernames={batchPreviewNames}
        count={batchTargetCount}
        searchKeyword={selectAllMatching ? debouncedSearch.trim() : undefined}
        hiddenSelectedCount={selectAllMatching ? 0 : hiddenSelectedCount}
        remaining={predictedRemaining}
        deleting={isBatchDeleting}
        onConfirm={handleBatchDelete}
      />
    </>
  );
}
