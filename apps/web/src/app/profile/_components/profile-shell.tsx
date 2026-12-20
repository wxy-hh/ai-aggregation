'use client';

import React, { useRef } from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Brain,
  Camera,
  ChevronDown,
  Image as ImageIcon,
  LogIn,
  LogOut,
  Mail,
  MessageSquare,
  Mic,
  PencilLine,
  RefreshCw,
  ShieldCheck,
  User,
  Video,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useAuthStore } from '@/stores/auth-store';
import { cn } from '@/lib/utils';
import {
  fetchProfileUsageSummary,
  updateProfile,
  deleteAccount,
  uploadAvatar,
  bindEmail,
} from '@/lib/api/profile';
import { authFetch } from '@/lib/api/client';
import {
  GLASS_CARD,
  SOLID_CARD,
  OUTLINE_BUTTON,
  HAIRLINE,
  DIALOG_OVERLAY,
} from '@/lib/constants/surface-styles';
import type { ProfileUsageItem } from '@repo/shared';
import type { ProfileViewModel, ResourceUsageViewModel } from './profile-types';
import { ProfileToolsEntryCard } from './profile-tools-entry-card';
import { ProfileChannelsEntryCard } from './profile-channels-entry-card';
import { ConversationMemoryCard } from './conversation-memory-card';
import { toast } from 'sonner';

const DEFAULT_AVATAR =
  'https://api.dicebear.com/9.x/thumbs/svg?seed=ai-user&backgroundColor=bfdbfe&shapeColor=0a5b83';

/**
 * 页面材质分级（对齐 DESIGN.md）：
 * - 玻璃质感只保留在容器层（基本信息卡 / 资源消耗卡），内层元素一律不用 backdrop-blur，
 *   避免「玻璃套玻璃」导致的画面发糊与 GPU 浪费（DESIGN.md 禁忌一）。
 * - 阴影即 Z 轴高度：主卡 Z-3、次级操作卡 Z-2、页头扁平无阴影，形成清晰层级。
 *
 * 材质常量统一放在 `@/lib/constants/surface-styles`，供个人中心与「我的工具」工作台共用，
 * 此处不再重复定义，也不再对外再导出（避免出现零消费方的中间转发层）。
 */

/** 功能色彩编码，对齐 DESIGN.md「艺术霓虹流」：对话蓝 / 语音紫 / 绘图粉 / 视频靛。 */
const ACCENTS = {
  blue: 'bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300',
  violet: 'bg-violet-500/10 text-violet-600 dark:bg-violet-400/10 dark:text-violet-300',
  pink: 'bg-pink-500/10 text-pink-600 dark:bg-pink-400/10 dark:text-pink-300',
  indigo: 'bg-indigo-500/10 text-indigo-600 dark:bg-indigo-400/10 dark:text-indigo-300',
  red: 'bg-red-500/10 text-red-500 dark:bg-red-400/10 dark:text-red-300',
  slate: 'bg-slate-500/10 text-slate-500 dark:bg-slate-400/10 dark:text-slate-300',
} as const;

type AccentKey = keyof typeof ACCENTS;

function getFeatureAccent(feature: ProfileUsageItem['feature']): AccentKey {
  switch (feature) {
    case 'chat':
      return 'blue';
    case 'voice':
      return 'violet';
    case 'video':
    case 'video_prompt':
      return 'indigo';
    default:
      return 'pink';
  }
}

function formatTokenCount(value: number) {
  return `${new Intl.NumberFormat('zh-CN').format(value)} Tokens`;
}

function formatTaskCount(value: number) {
  return `${new Intl.NumberFormat('zh-CN').format(value)} 次`;
}

const numberFormatter = new Intl.NumberFormat('zh-CN');

function formatNumber(value: number) {
  return numberFormatter.format(value);
}

/** 语音时长拆分为「数值 + 单位」，用于统计行的大小字分级展示（完整文案见 formatDurationSeconds）。 */
function formatDurationParts(value: number) {
  const seconds = Math.max(0, Math.round(value));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes > 0
    ? { amount: `${minutes} 分 ${remainder}`, unit: '秒' }
    : { amount: `${remainder}`, unit: '秒' };
}

function formatDurationSeconds(value: number) {
  const seconds = Math.max(0, Math.round(value));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes > 0 ? `${minutes} 分 ${remainder} 秒` : `${remainder} 秒`;
}

function getUsageSourceLabel(sourceKind: ProfileUsageItem['sourceKind']) {
  if (sourceKind === 'tokens') return '按 Token 统计';
  if (sourceKind === 'audio_seconds') return '按音频时长统计';
  if (sourceKind === 'tasks') return '按媒体任务次数统计';
  return '按多种真实计量单位统计';
}

function formatUsageValue(item: ProfileUsageItem) {
  const values: string[] = [];
  if (item.totalTokens > 0) values.push(formatTokenCount(item.totalTokens));
  if (item.audioSeconds > 0) values.push(formatDurationSeconds(item.audioSeconds));
  if (item.taskCount > 0) values.push(formatTaskCount(item.taskCount));
  return values.join(' · ') || '0';
}

/** 注册时间展示格式，无效输入返回 null（对应字段不渲染）。 */
function formatJoinDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

/** 邮箱打码：本地部分只保留首字符（a***@example.com），用于个人中心展示 */
function maskEmail(email: string): string {
  const [localPart, domain] = email.split('@');
  if (!domain) return email;
  return `${localPart.slice(0, 1) || '*'}***@${domain}`;
}

function buildProfileViewModel(
  user: ReturnType<typeof useAuthStore.getState>['user']
): ProfileViewModel {
  const username = user?.username || '';
  const nickname = user?.name?.trim() || '';
  return {
    username,
    fullName: nickname,
    displayName: nickname || username || 'user_unknown',
    email: user?.email || null,
    userId: user?.id ? `UID_${user.id.slice(0, 6).toUpperCase()}` : 'UID_8492015',
    timezone: 'GMT+8 北京时间',
    bio: '',
    avatar: user?.avatar || DEFAULT_AVATAR,
    membership: '标准版',
    createdAt: user?.createdAt || null,
  };
}

/** 扁平功能图标底座：纯色半透明，不叠加模糊，用于卡片标题与统计行。 */
function CardIconChip({
  children,
  accent = 'blue',
  className,
}: {
  children: React.ReactNode;
  accent?: AccentKey;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
        ACCENTS[accent],
        className
      )}
    >
      {children}
    </span>
  );
}

function UsageIcon({ feature }: { feature: ProfileUsageItem['feature'] }) {
  const iconClassName = 'h-4 w-4';
  let icon = <PencilLine className={iconClassName} />;

  if (feature === 'chat') {
    icon = <MessageSquare className={iconClassName} />;
  } else if (feature === 'voice') {
    icon = <Mic className={iconClassName} />;
  } else if (feature === 'image') {
    icon = <ImageIcon className={iconClassName} />;
  } else if (feature === 'video' || feature === 'video_prompt') {
    icon = <Video className={iconClassName} />;
  }

  return <CardIconChip accent={getFeatureAccent(feature)}>{icon}</CardIconChip>;
}

/** 资料字段：细线分隔的定义列表行（底部发丝线 + hover 底色），支持两列网格布局。 */
function ProfileStatField({
  label,
  value,
  mono = false,
  highlighted = false,
  className,
}: {
  label: string;
  value: string;
  mono?: boolean;
  highlighted?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-6 border-b border-slate-900/[0.06] px-2 py-3.5 transition-[background-color,box-shadow] duration-200 ease-out-expo -mx-2 rounded-lg [@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-900/[0.03] dark:border-white/[0.08] [@media(hover:hover)_and_(pointer:fine)]:dark:hover:bg-white/[0.04]',
        highlighted &&
          'bg-blue-500/[0.08] ring-1 ring-blue-500/20 dark:bg-blue-400/[0.12] dark:ring-blue-400/25',
        className
      )}
    >
      <span className="shrink-0 text-sm text-[#64748B] dark:text-slate-400">{label}</span>
      <span
        className={cn(
          'min-w-0 truncate text-[15px] font-medium text-[#0F172A] dark:text-slate-100',
          mono && 'font-mono text-sm tracking-wide'
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** 消耗统计行：功能色图标 + 标签 + 大数字小单位的分级展示，行间细线分隔。 */
function UsageStatRow({
  icon,
  label,
  amount,
  unit,
  accent,
}: {
  icon: React.ReactNode;
  label: string;
  amount: string;
  unit: string;
  accent: AccentKey;
}) {
  return (
    <div className="-mx-2 flex items-center gap-3 rounded-xl border-b border-slate-900/[0.06] px-2 py-3 transition-colors last:border-b-0 hover:bg-slate-900/[0.03] dark:border-white/[0.08] dark:hover:bg-white/[0.04]">
      <span
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
          ACCENTS[accent]
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm text-[#475569] dark:text-slate-300">
        {label}
      </span>
      <strong className="flex shrink-0 items-baseline gap-1 font-[var(--font-space-grotesk)]">
        <span className="text-[17px] font-bold tabular-nums text-[#0F172A] dark:text-white">
          {amount}
        </span>
        <span className="text-xs font-medium text-[#94A3B8] dark:text-slate-500">{unit}</span>
      </strong>
    </div>
  );
}

/** 额度可视化：管理员展示紧凑状态块与累计消耗；普通用户按剩余比例绘制圆环并在 <20% 时切琥珀预警。 */
function ResourceRing({
  remaining,
  consumed,
  total,
  totalTokens = 0,
  isAdmin = false,
}: {
  remaining: number;
  consumed: number;
  total: number;
  totalTokens?: number;
  isAdmin?: boolean;
}) {
  if (isAdmin) {
    return (
      <div className="rounded-2xl border border-blue-500/15 bg-blue-500/[0.05] px-4 py-4 dark:border-blue-400/15 dark:bg-blue-400/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-500/10 px-2.5 py-1 text-xs font-semibold text-[#2563EB] dark:bg-blue-400/15 dark:text-[#A8BAFF]">
            <ShieldCheck className="h-3.5 w-3.5" />
            管理员 · 无限额度
          </span>
          <span className="text-xs text-[#64748B] dark:text-slate-400">无配额限制</span>
        </div>
        <div className="mt-4">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">累计 Token 消耗</p>
          <p className="mt-1 flex items-baseline gap-1.5 font-[var(--font-space-grotesk)]">
            <span className="text-[28px] font-bold leading-none tracking-tight tabular-nums text-[#0F172A] dark:text-white">
              {formatNumber(totalTokens)}
            </span>
            <span className="text-xs font-medium text-[#64748B] dark:text-slate-400">Tokens</span>
          </p>
        </div>
      </div>
    );
  }

  const remainPercent = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
  const isLow = total > 0 && remainPercent < 20;
  const radius = 84;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - remainPercent / 100);

  return (
    <div>
      <div className="relative mx-auto h-[196px] w-[196px]">
        <svg viewBox="0 0 200 200" className="h-full w-full -rotate-90">
          <defs>
            <linearGradient id="profile-usage-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={isLow ? '#F59E0B' : '#3B82F6'} />
              <stop offset="100%" stopColor={isLow ? '#EA580C' : '#2563EB'} />
            </linearGradient>
          </defs>
          <circle
            cx="100"
            cy="100"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="8"
            className="text-slate-900/[0.08] dark:text-white/[0.14]"
          />
          <circle
            cx="100"
            cy="100"
            r={radius}
            fill="none"
            stroke="url(#profile-usage-gradient)"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-500 ease-out-expo motion-reduce:transition-none"
            style={{
              filter: isLow
                ? 'drop-shadow(0 0 6px rgba(245,158,11,0.45))'
                : 'drop-shadow(0 0 6px rgba(59,130,246,0.45))',
            }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <p className="text-[11px] font-semibold tracking-[0.14em] text-[#94A3B8] dark:text-slate-500">
            {isLow ? '剩余额度偏低' : '剩余额度'}
          </p>
          <p
            className={cn(
              'mt-1.5 font-[var(--font-space-grotesk)] text-[34px] font-bold leading-none tracking-tight tabular-nums',
              isLow ? 'text-amber-600 dark:text-amber-400' : 'text-[#0F172A] dark:text-white'
            )}
          >
            {remaining.toLocaleString()}
          </p>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 rounded-2xl bg-slate-900/[0.03] px-3 py-2.5 dark:bg-white/[0.04]">
        <div className="text-center">
          <p className="text-[11px] text-[#94A3B8] dark:text-slate-500">已结算</p>
          <p className="mt-0.5 font-[var(--font-space-grotesk)] text-sm font-semibold tabular-nums text-[#0F172A] dark:text-slate-100">
            {consumed.toLocaleString()}
          </p>
        </div>
        <div className="border-l border-slate-900/[0.06] text-center dark:border-white/[0.08]">
          <p className="text-[11px] text-[#94A3B8] dark:text-slate-500">总额度</p>
          <p className="mt-0.5 font-[var(--font-space-grotesk)] text-sm font-semibold tabular-nums text-[#0F172A] dark:text-slate-100">
            {total.toLocaleString()}
          </p>
        </div>
      </div>
    </div>
  );
}

/** 弹窗统一容器样式：Z-5 层允许 G-3 玻璃，内部控件使用实体高对比背景。 */
const DIALOG_SHELL =
  'w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-[24px] border border-white/70 bg-white/90 shadow-[0_30px_60px_-20px_rgba(15,23,42,0.25),0_10px_30px_-15px_rgba(59,130,246,0.15)] backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/90';

const DIALOG_INPUT =
  'h-12 rounded-xl border-slate-200/90 bg-white px-4 text-sm shadow-sm dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-100';

const DIALOG_CANCEL_BUTTON =
  'h-11 min-w-[96px] rounded-xl border-slate-200/90 bg-white text-sm shadow-sm hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-100 dark:hover:bg-white/10';

function EditProfileDialog({
  open,
  onOpenChange,
  value,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: ProfileViewModel;
  onSaved?: (changedLabels: string[]) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const fetchUser = useAuthStore((s) => s.fetchUser);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setDraft(value);
    }
    onOpenChange(nextOpen);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const changedLabels: string[] = [];
      if (draft.fullName.trim() !== value.fullName.trim()) changedLabels.push('昵称');
      if (draft.username.trim() !== value.username.trim()) changedLabels.push('用户名');
      await updateProfile({
        username: draft.username,
        name: draft.fullName,
      });
      await fetchUser();
      toast.success('个人资料已更新');
      onSaved?.(changedLabels);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        overlayClassName={DIALOG_OVERLAY}
        className={cn(DIALOG_SHELL, 'max-w-[480px] px-6 py-6 sm:px-8 sm:py-8')}
      >
        <DialogHeader className="space-y-0">
          <DialogTitle className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
            编辑个人资料
          </DialogTitle>
          <DialogDescription className="sr-only">修改昵称与用户名。</DialogDescription>
        </DialogHeader>

        <div className="mt-6 grid gap-5">
          <div className="space-y-2">
            <label className="text-sm font-semibold text-[#475569] dark:text-slate-300">
              昵称
            </label>
            <Input
              value={draft.fullName}
              onChange={(event) =>
                setDraft((current) => ({ ...current, fullName: event.target.value }))
              }
              placeholder="请输入昵称（如 QQ 昵称）"
              className={DIALOG_INPUT}
            />
            <p className="text-xs text-[#94A3B8] dark:text-slate-500">
              用于全站各功能展示的个人名称
            </p>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-semibold text-[#475569] dark:text-slate-300">
              用户名
            </label>
            <Input
              value={draft.username}
              onChange={(event) =>
                setDraft((current) => ({ ...current, username: event.target.value }))
              }
              placeholder="用户名"
              className={DIALOG_INPUT}
            />
            <p className="text-xs text-[#94A3B8] dark:text-slate-500">
              3-30 个字符，仅支持英文字母、数字和下划线
            </p>
          </div>
        </div>

        <DialogFooter className="mt-7 flex-col-reverse gap-3 sm:flex-row sm:justify-end sm:space-x-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={saving}
            className={DIALOG_CANCEL_BUTTON}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="h-11 min-w-[112px] rounded-xl text-sm shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
          >
            {saving ? '保存中...' : '保存修改'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AvatarEditor({
  currentAvatar,
  onAvatarUpdated,
}: {
  currentAvatar: string | null;
  onAvatarUpdated: () => void;
}) {
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSelectedFile(file);

    const reader = new FileReader();
    reader.onload = () => setPreviewSrc(reader.result as string);
    reader.readAsDataURL(file);

    e.target.value = '';
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      setPreviewSrc(null);
      return;
    }

    setUploading(true);
    try {
      await uploadAvatar(selectedFile);
      onAvatarUpdated();
      setPreviewSrc(null);
      setSelectedFile(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '头像上传失败');
    } finally {
      setUploading(false);
    }
  };

  const avatarSrc = currentAvatar || DEFAULT_AVATAR;

  return (
    <>
      <button
        type="button"
        aria-label="更换头像"
        className="group relative w-fit cursor-pointer rounded-full outline-none transition-transform duration-fast ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:hover:scale-[1.03] active:scale-[0.97] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
        onClick={() => fileInputRef.current?.click()}
      >
        <img
          src={avatarSrc}
          alt="用户头像"
          className="h-32 w-32 rounded-full object-cover shadow-[0_10px_28px_-10px_rgba(15,23,42,0.35)] ring-4 ring-white/90 sm:h-36 sm:w-36 dark:ring-white/15"
        />
        {/* hover 遮罩（桌面端增强） */}
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-slate-950/0 transition-colors duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-slate-950/30">
          <Camera className="h-6 w-6 text-white opacity-0 transition-opacity duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100" />
        </span>
        {/* 常驻相机角标：移动端无 hover，保证可发现性 */}
        <span className="absolute bottom-0.5 right-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-[#2563EB] text-white shadow-[0_4px_10px_rgba(37,99,235,0.4)] ring-[3px] ring-white dark:ring-slate-900">
          <Camera className="h-3.5 w-3.5" />
        </span>
      </button>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={handleFileSelect}
      />

      {/* 预览/确认弹窗 */}
      <Dialog open={previewSrc !== null} onOpenChange={() => setPreviewSrc(null)}>
        <DialogContent
          overlayClassName={DIALOG_OVERLAY}
          className={cn(DIALOG_SHELL, 'max-w-[420px] p-6 sm:p-8')}
        >
          <DialogHeader className="space-y-0">
            <DialogTitle className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
              预览头像
            </DialogTitle>
            <DialogDescription className="sr-only">确认裁剪区域后上传。</DialogDescription>
          </DialogHeader>

          {previewSrc ? (
            <div className="relative mt-6 flex justify-center">
              <div className="overflow-hidden rounded-full shadow-xl ring-4 ring-white/90 dark:ring-white/15">
                <img src={previewSrc} alt="头像预览" className="h-52 w-52 object-cover" />
              </div>
            </div>
          ) : null}

          <DialogFooter className="mt-7 flex-col-reverse gap-3 sm:flex-row sm:justify-end sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPreviewSrc(null)}
              disabled={uploading}
              className={DIALOG_CANCEL_BUTTON}
            >
              <X className="mr-1.5 h-4 w-4" />
              取消
            </Button>
            <Button
              type="button"
              disabled={uploading}
              onClick={handleUpload}
              className="h-11 min-w-[112px] rounded-xl text-sm shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
            >
              {uploading ? '上传中...' : '确认上传'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 发码按钮倒计时（秒）：同一邮箱 60 秒内不可重发 */
const RESEND_COUNTDOWN_SECONDS = 60;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 绑定 / 更换邮箱弹层：输入邮箱 → 发送验证码 → 验证码确认 → 生效。
 * 形态遵循 DESIGN.md §8.4：lg 以下为底部抽屉（圆角上翻、带抓手、安全区内边距），
 * lg 起为居中弹层。
 */
function EmailBindingDialog({
  open,
  onOpenChange,
  currentEmail,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentEmail: string | null;
  onSaved?: (changedLabels: string[]) => void;
}) {
  const fetchUser = useAuthStore((s) => s.fetchUser);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setEmail('');
      setCode('');
      setCountdown(0);
    }
    onOpenChange(nextOpen);
  };

  const trimmedEmail = email.trim();

  const handleSendCode = async () => {
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      toast.error('请输入正确的邮箱地址');
      return;
    }

    setSendingCode(true);
    try {
      const response = await authFetch('/api/auth/email/send-code', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'bind', email: trimmedEmail }),
      });
      const res = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(res.error || '验证码发送失败，请重试');
      }
      toast.success(res.message || '验证码已发送，请在 10 分钟内完成绑定');
      setCountdown(RESEND_COUNTDOWN_SECONDS);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSave = async () => {
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      toast.error('请输入正确的邮箱地址');
      return;
    }
    if (!/^\d{6}$/.test(code.trim())) {
      toast.error('请输入 6 位邮箱验证码');
      return;
    }

    setSaving(true);
    try {
      await bindEmail(trimmedEmail, code.trim());
      await fetchUser();
      toast.success('邮箱绑定成功');
      onSaved?.(['邮箱']);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '绑定失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        contentAnimation="none"
        overlayClassName={DIALOG_OVERLAY}
        className={cn(
          // 移动端（lg 以下，含触屏平板）：底部抽屉；lg 起：居中弹层
          'inset-x-0 bottom-0 top-auto w-full max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden p-0',
          'rounded-t-[28px] rounded-b-none border border-white/70 pb-[env(safe-area-inset-bottom)]',
          'bg-white/90 backdrop-blur-2xl backdrop-saturate-150',
          'shadow-[0_30px_60px_-20px_rgba(15,23,42,0.25),0_10px_30px_-15px_rgba(59,130,246,0.15)]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-4',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom-4',
          'ease-[var(--ease-drawer)] data-[state=open]:duration-[260ms] data-[state=closed]:duration-200',
          'lg:inset-x-auto lg:bottom-auto lg:left-[50%] lg:top-[50%] lg:w-[calc(100vw-2rem)] lg:max-w-[480px] lg:-translate-x-1/2 lg:-translate-y-1/2',
          'lg:rounded-[24px] lg:pb-0',
          // 居中断点：入场关键帧会覆盖 -translate-x/y-1/2，居中位移必须烘进关键帧
          'lg:data-[state=open]:slide-in-from-left-1/2 lg:data-[state=open]:slide-in-from-top-[48%] lg:data-[state=open]:zoom-in-95',
          'lg:data-[state=closed]:slide-out-to-left-1/2 lg:data-[state=closed]:slide-out-to-top-[48%] lg:data-[state=closed]:zoom-out-95',
          'dark:border-white/10 dark:bg-slate-900/90'
        )}
      >
        {/* 底部抽屉抓手（仅移动端） */}
        <div className="flex justify-center pt-3 lg:hidden">
          <span className="h-1 w-10 rounded-full bg-slate-900/15 dark:bg-white/20" />
        </div>

        <div className="border-b border-slate-200/60 px-5 py-4 sm:px-7 dark:border-white/10">
          <div className="flex items-center gap-3">
            <CardIconChip>
              <Mail className="h-4 w-4" />
            </CardIconChip>
            <div>
              <DialogTitle className="font-[var(--font-space-grotesk)] text-lg font-bold tracking-tight text-[#0F172A] dark:text-white">
                {currentEmail ? '更换邮箱' : '绑定邮箱'}
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-[13px] text-[#64748B] dark:text-slate-400">
                需要邮箱验证码确认归属，验证码 10 分钟内有效
              </DialogDescription>
            </div>
          </div>
        </div>

        <div className="space-y-4 px-5 py-5 sm:px-7">
          <div className="space-y-2">
            <label
              htmlFor="profile-email"
              className="text-sm font-semibold text-[#475569] dark:text-slate-300"
            >
              邮箱地址
            </label>
            <Input
              id="profile-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              className={DIALOG_INPUT}
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="profile-email-code"
              className="text-sm font-semibold text-[#475569] dark:text-slate-300"
            >
              邮箱验证码
            </label>
            <div className="flex items-center gap-3">
              <Input
                id="profile-email-code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="6 位数字"
                className={DIALOG_INPUT}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleSendCode()}
                disabled={sendingCode || countdown > 0}
                className={cn(DIALOG_CANCEL_BUTTON, 'h-12 shrink-0 whitespace-nowrap px-4')}
              >
                {sendingCode ? '发送中...' : countdown > 0 ? `${countdown}s 后重发` : '发送验证码'}
              </Button>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-day-muted dark:text-slate-500">
            绑定后可用该邮箱找回密码；若邮箱已被其他账号绑定，需要先更换。
          </p>
        </div>

        <DialogFooter className="gap-3 border-t border-slate-200/60 px-5 py-4 sm:flex-row sm:justify-end sm:space-x-0 sm:px-7 dark:border-white/10">
          <Button
            type="button"
            variant="outline"
            className={DIALOG_CANCEL_BUTTON}
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="h-11 min-w-[112px] rounded-xl text-sm shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
          >
            {saving ? '绑定中...' : '确认绑定'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteAccountDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const logout = useAuthStore((s) => s.logout);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await deleteAccount(password || undefined);
      toast.success('账户已注销');
      await logout();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '注销失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName={DIALOG_OVERLAY}
        className={cn(
          DIALOG_SHELL,
          'max-w-[520px] border-red-200/70 p-6 shadow-[0_30px_60px_-20px_rgba(15,23,42,0.28),0_10px_30px_-15px_rgba(244,63,94,0.15)] sm:p-8 dark:border-red-900/40'
        )}
      >
        <DialogHeader className="space-y-3 text-left">
          <CardIconChip accent="red" className="h-12 w-12 rounded-2xl">
            <AlertTriangle className="h-6 w-6" />
          </CardIconChip>
          <DialogTitle className="font-[var(--font-space-grotesk)] text-xl font-bold text-red-600 dark:text-red-300">
            注销账户确认
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-[#64748B] dark:text-slate-400">
            此操作不可撤销，将永久删除您的账户及所有关联数据（对话记录、历史、使用统计等）。请输入密码确认。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-6 space-y-2">
          <label className="text-sm font-semibold text-[#475569] dark:text-slate-300">
            密码确认
          </label>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入当前密码以确认注销"
            className={DIALOG_INPUT}
          />
        </div>

        <DialogFooter className="mt-7 flex-col-reverse gap-3 sm:flex-row sm:justify-end sm:space-x-0">
          <Button
            type="button"
            variant="outline"
            className={DIALOG_CANCEL_BUTTON}
            onClick={() => onOpenChange(false)}
            disabled={deleting}
          >
            我再想想
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting}
            onClick={handleDelete}
            className="h-11 rounded-xl text-sm shadow-[0_10px_24px_rgba(244,92,126,0.28)]"
          >
            {deleting ? '注销中...' : '确认注销'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProfileShell() {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const authStatus = useAuthStore((state) => state.status);
  const fetchUser = useAuthStore((state) => state.fetchUser);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isEmailOpen, setIsEmailOpen] = useState(false);
  const [usage, setUsage] = useState<ResourceUsageViewModel | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [expandedFeature, setExpandedFeature] = useState<ProfileUsageItem['feature'] | null>(null);
  const [highlightedFields, setHighlightedFields] = useState<string[]>([]);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchingUsageRef = useRef(false);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const triggerFieldHighlight = (labels: string[]) => {
    if (labels.length === 0) return;
    setHighlightedFields(labels);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedFields([]), 320);
  };

  const profile = useMemo(() => buildProfileViewModel(user), [user]);
  const isAdminUser = user?.role === 'admin';
  const joinDate = formatJoinDate(profile.createdAt);
  const profileFields: Array<{ label: string; value: string; mono?: boolean; span?: boolean }> = [
    { label: '用户 ID', value: profile.userId, mono: true },
    ...(profile.fullName ? [{ label: '昵称', value: profile.fullName }] : []),
    { label: '用户名', value: profile.username },
    ...(profile.email ? [{ label: '邮箱', value: profile.email }] : []),
    ...(joinDate ? [{ label: '注册时间', value: joinDate }] : []),
    { label: '所属时区', value: profile.timezone },
  ];
  // 剩余额度仅来自统一额度账户，避免用户资料快照与真实账本混用。
  const tokenRemaining = isAdminUser ? Infinity : (usage?.tokenRemaining ?? 0);
  // 圆环只使用统一账本的已结算额度，不能把音频秒数、图片或视频任务混入 Token 展示。
  const tokenConsumed = usage?.quota?.settledUnits ?? 0;
  // 总额读取统一额度账户。
  const tokenTotal = isAdminUser ? 20000 : (usage?.quota?.grantedUnits ?? 0);

  const userId = user?.id ?? null;

  useEffect(() => {
    // 仅在认证引导完成且存在合法用户时拉取用量；不再订阅短生命周期 accessToken 避免 15 分钟续期闪刷
    if (!userId || authStatus !== 'ready') {
      setUsage(null);
      setUsageLoading(false);
      setUsageError(null);
      fetchingUsageRef.current = false;
      return;
    }

    // 防止并发请求（React StrictMode 会导致 useEffect 执行两次）
    if (fetchingUsageRef.current) return;
    fetchingUsageRef.current = true;

    let cancelled = false;
    setUsageLoading(true);
    setUsageError(null);

    void fetchProfileUsageSummary()
      .then((data) => {
        if (cancelled) return;
        setUsage(data);
      })
      .catch((error) => {
        if (cancelled) return;
        setUsageError(error instanceof Error ? error.message : '获取资源消耗失败');
      })
      .finally(() => {
        if (cancelled) return;
        setUsageLoading(false);
        fetchingUsageRef.current = false;
      });

    return () => {
      cancelled = true;
      // React StrictMode 会先清理再重新执行 effect，这里需要及时释放请求锁。
      fetchingUsageRef.current = false;
    };
  }, [userId, authStatus]);

  return (
    <>
      <div className="relative min-h-full w-full overflow-y-auto custom-scrollbar overflow-x-hidden bg-[#F3F5FA] px-4 pb-8 pt-6 dark:bg-slate-950 sm:px-6 lg:px-10 lg:py-10">
        {/* 背景光斑效果 - 对齐 home 规范 */}
        <div
          className="pointer-events-none absolute inset-0 -z-10 dark:hidden"
          aria-hidden
          style={{
            backgroundColor: '#F3F5FA',
            backgroundImage:
              'radial-gradient(980px 540px at 14% 8%, rgba(219,234,254,0.50) 0%, rgba(219,234,254,0.20) 40%, transparent 72%),' +
              'radial-gradient(1040px 580px at 84% 16%, rgba(233,213,255,0.30) 0%, rgba(233,213,255,0.12) 35%, transparent 68%)',
            backgroundRepeat: 'no-repeat, no-repeat',
            backgroundSize: 'cover, cover',
            backgroundPosition: 'center, center',
          }}
        />
        <div
          className="pointer-events-none absolute inset-0 -z-10 hidden dark:block"
          aria-hidden
          style={{
            backgroundImage:
              'radial-gradient(900px 460px at 18% 10%, rgba(37,99,235,0.14) 0%, rgba(37,99,235,0.05) 34%, rgba(37,99,235,0) 70%),' +
              'radial-gradient(960px 520px at 80% 18%, rgba(99,102,241,0.1) 0%, rgba(99,102,241,0.04) 30%, rgba(99,102,241,0) 62%)',
            backgroundRepeat: 'no-repeat, no-repeat',
            backgroundSize: 'cover, cover',
            backgroundPosition: 'center, center',
          }}
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-blue-100/40 via-white/15 to-transparent dark:from-blue-500/[0.08] dark:via-transparent" />

        <div className="relative mx-auto flex w-full max-w-[1400px] flex-col">
          {/* 页头：扁平处理，不与大内容卡争夺视觉重心 */}
          <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <span className="inline-flex items-center rounded-full bg-blue-500/[0.08] px-3 py-1 text-xs font-semibold tracking-[0.05em] text-[#2563EB] dark:bg-blue-400/10 dark:text-[#A8BAFF]">
                账户中心
              </span>
              <h1 className="mt-3 font-[var(--font-space-grotesk)] text-[28px] font-bold tracking-tight text-[#0F172A] dark:text-white sm:text-[32px]">
                个人设置
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#64748B] dark:text-slate-400 sm:text-[15px]">
                统一管理您的数字身份、资源消耗与安全操作。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex h-9 items-center gap-2 rounded-full border border-slate-900/[0.06] bg-white/80 px-3.5 text-[13px] shadow-sm backdrop-blur-sm dark:border-white/10 dark:bg-white/[0.06]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]" />
                <span className="text-[#94A3B8] dark:text-slate-400">账户状态</span>
                <strong className="font-semibold text-[#0F172A] dark:text-white">已登录</strong>
              </span>
              <span className="inline-flex h-9 items-center gap-2 rounded-full border border-slate-900/[0.06] bg-white/80 px-3.5 text-[13px] shadow-sm backdrop-blur-sm dark:border-white/10 dark:bg-white/[0.06]">
                <span className="text-[#94A3B8] dark:text-slate-400">
                  {isAdminUser ? '身份权限' : '文本/语音额度'}
                </span>
                <strong className="font-[var(--font-space-grotesk)] font-bold tabular-nums text-[#2563EB] dark:text-[#A8BAFF]">
                  {isAdminUser ? '管理员 · 无限额度' : tokenRemaining.toLocaleString()}
                </strong>
              </span>
            </div>
          </header>

          <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(320px,0.82fr)]">
            <section className="space-y-6">
              <div className={cn(GLASS_CARD, 'p-6 sm:p-8')}>
                <div
                  className={cn(
                    'flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-center sm:justify-between',
                    HAIRLINE
                  )}
                >
                  <div className="flex items-center gap-3">
                    <CardIconChip>
                      <User className="h-4 w-4" />
                    </CardIconChip>
                    <div>
                      <h2 className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
                        基本信息
                      </h2>
                      <p className="mt-0.5 text-[13px] text-[#94A3B8] dark:text-slate-400">
                        展示头像、身份标识与账号归属信息
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsEditOpen(true)}
                    className="h-11 rounded-xl border-slate-200/90 bg-white/80 px-4 text-sm font-semibold text-[#2563EB] shadow-sm hover:bg-white dark:border-white/10 dark:bg-white/[0.06] dark:text-[#C2D1FF] dark:hover:bg-white/10"
                  >
                    <PencilLine className="mr-2 h-4 w-4" />
                    编辑资料
                  </Button>
                </div>

                <div className="mt-7 grid gap-8 lg:grid-cols-[auto_minmax(0,1fr)] lg:items-center">
                  <div className="flex justify-center lg:justify-start">
                    <AvatarEditor
                      currentAvatar={profile.avatar}
                      onAvatarUpdated={() => fetchUser()}
                    />
                  </div>

                  <div className="grid gap-x-10 sm:grid-cols-2">
                    {profileFields.map((field, index) => (
                      <ProfileStatField
                        key={field.label}
                        {...field}
                        highlighted={highlightedFields.includes(field.label)}
                        className={
                          field.span ||
                          (profileFields.length % 2 === 1 && index === profileFields.length - 1)
                            ? 'sm:col-span-2'
                            : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <ProfileChannelsEntryCard />
                <ProfileToolsEntryCard />
              </div>

              <div className="grid gap-6 md:grid-cols-2">
                <div className={cn(SOLID_CARD, 'flex h-full flex-col p-6')}>
                    <div className="flex items-center gap-3">
                      <CardIconChip accent="indigo">
                        <Mail className="h-4 w-4" />
                      </CardIconChip>
                      <h3 className="font-[var(--font-space-grotesk)] text-lg font-semibold tracking-tight text-[#0F172A] dark:text-white">
                        邮箱绑定
                      </h3>
                    </div>
                    <p className="mt-3 text-sm leading-relaxed text-[#64748B] dark:text-slate-400">
                      {profile.email
                        ? `当前绑定 ${maskEmail(profile.email)}，可用于找回密码。`
                        : '尚未绑定邮箱。绑定后可用于找回密码。'}
                    </p>
                    <div className="mb-5 mt-4">
                      {profile.email ? (
                        <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 text-xs font-semibold text-emerald-600 dark:bg-emerald-400/10 dark:text-emerald-300">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          已验证
                        </span>
                      ) : (
                        <span className="inline-flex h-7 items-center rounded-full bg-amber-500/10 px-2.5 text-xs font-semibold text-amber-600 dark:bg-amber-400/10 dark:text-amber-300">
                          未绑定
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setIsEmailOpen(true)}
                      className={cn(
                        OUTLINE_BUTTON,
                        'mt-auto sm:w-auto sm:min-w-[200px] sm:self-start'
                      )}
                    >
                      <Mail className="mr-2 h-4 w-4" />
                      {profile.email ? '更换邮箱' : '绑定邮箱'}
                    </Button>
                  </div>

                  <ConversationMemoryCard />

                  <div
                    className={cn(
                      SOLID_CARD,
                      'flex h-full flex-col p-6',
                      isAdminUser && 'md:col-span-2 md:flex-row md:items-center md:justify-between md:gap-6'
                    )}
                  >
                    <div>
                      <div className="flex items-center gap-3">
                        <CardIconChip accent="slate">
                          <LogOut className="h-4 w-4" />
                        </CardIconChip>
                        <h3 className="font-[var(--font-space-grotesk)] text-lg font-semibold tracking-tight text-[#0F172A] dark:text-white">
                          安全退出
                        </h3>
                      </div>
                      <p
                        className={cn(
                          'mt-3 text-sm leading-relaxed text-[#64748B] dark:text-slate-400',
                          isAdminUser ? 'mb-5 md:mb-0' : 'mb-5'
                        )}
                      >
                        结束当前的会话并清除本地缓存。建议在公用设备上使用。
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void logout()}
                      className={cn(
                        OUTLINE_BUTTON,
                        isAdminUser
                          ? 'mt-auto shrink-0 sm:w-auto sm:min-w-[180px] sm:self-start md:mt-0 md:self-center'
                          : 'mt-auto sm:w-auto sm:min-w-[200px] sm:self-start'
                      )}
                    >
                      <LogOut className="mr-2 h-4 w-4" />
                      退出当前登录
                    </Button>
                  </div>

                {!isAdminUser ? (
                  <div
                    className={cn(
                      SOLID_CARD,
                      'flex h-full flex-col border-red-200/70 p-6 dark:border-red-900/40 dark:bg-red-950/[0.06]'
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <CardIconChip accent="red">
                        <AlertTriangle className="h-4 w-4" />
                      </CardIconChip>
                      <h3 className="font-[var(--font-space-grotesk)] text-lg font-semibold tracking-tight text-red-600 dark:text-red-300">
                        危险区域
                      </h3>
                    </div>
                    <p className="mb-5 mt-3 text-sm leading-relaxed text-[#64748B] dark:text-slate-400">
                      永久注销您的账户。此操作将立即删除所有云端数据、积分且无法恢复。
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setIsDeleteOpen(true)}
                      className={cn(
                        OUTLINE_BUTTON,
                        'mt-auto border-red-200/90 text-red-600 hover:bg-red-50/80 sm:w-auto sm:min-w-[200px] sm:self-start dark:border-red-900/50 dark:text-red-300 dark:hover:bg-red-950/30'
                      )}
                    >
                      申请注销账户
                    </Button>
                  </div>
                ) : null}
              </div>
            </section>

            <aside className={cn(GLASS_CARD, 'p-6 sm:p-7 xl:sticky xl:top-8 xl:self-start')}>
              <div className={cn('flex items-center gap-3 border-b pb-4', HAIRLINE)}>
                <CardIconChip>
                  <BarChart3 className="h-4 w-4" />
                </CardIconChip>
                <h2 className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
                  资源消耗
                </h2>
              </div>

              <div className="mt-6">
                <ResourceRing
                  remaining={tokenRemaining}
                  consumed={tokenConsumed}
                  total={tokenTotal}
                  totalTokens={usage?.totalTokens ?? 0}
                  isAdmin={isAdminUser}
                />
              </div>

              <div className={cn(isAdminUser ? 'mt-5' : 'mt-7')}>
                {!isAdminUser ? (
                  <UsageStatRow
                    icon={<MessageSquare className="h-4 w-4" />}
                    label="Token 总消耗"
                    amount={formatNumber(usage?.totalTokens ?? 0)}
                    unit="Tokens"
                    accent="blue"
                  />
                ) : null}
                <UsageStatRow
                  icon={<Mic className="h-4 w-4" />}
                  label="语音转写时长"
                  {...formatDurationParts(usage?.totalAudioSeconds ?? 0)}
                  accent="violet"
                />
                <UsageStatRow
                  icon={<ImageIcon className="h-4 w-4" />}
                  label="图片生成任务"
                  amount={formatNumber(usage?.taskUsage?.imageCount ?? 0)}
                  unit="次"
                  accent="pink"
                />
                <UsageStatRow
                  icon={<Video className="h-4 w-4" />}
                  label="视频生成任务"
                  amount={formatNumber(usage?.taskUsage?.videoCount ?? 0)}
                  unit="次"
                  accent="indigo"
                />
              </div>

              <div className={cn('mt-7 border-t pt-6', HAIRLINE)}>
                <p className="text-xs font-semibold tracking-[0.1em] text-[#94A3B8] dark:text-slate-500">
                  {usageLoading ? '资源统计加载中...' : '全部使用记录'}
                </p>
                <div className="mt-4">
                  {usageError ? (
                    <div className="rounded-2xl border border-red-200/70 bg-red-50/70 px-4 py-3 text-sm text-red-600 dark:border-red-900/50 dark:bg-red-950/20 dark:text-red-200">
                      {usageError}
                    </div>
                  ) : usageLoading ? (
                    <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300/80 px-4 py-6 text-sm text-[#94A3B8] dark:border-white/10 dark:text-slate-400">
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      正在同步资源消耗
                    </div>
                  ) : usage?.features.length ? (
                    <div className="space-y-3">
                      {usage.features.map((item) => {
                        const isExpanded = expandedFeature === item.feature;
                        return (
                          <div
                            key={item.feature}
                            className="rounded-2xl border border-slate-900/[0.06] bg-slate-50/80 px-4 py-3.5 transition-colors duration-fast [@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-100/80 dark:border-white/10 dark:bg-white/[0.03] [@media(hover:hover)_and_(pointer:fine)]:dark:hover:bg-white/[0.06]"
                          >
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedFeature((current) =>
                                  current === item.feature ? null : item.feature
                                )
                              }
                              className="flex w-full items-start gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-offset-2 rounded-xl"
                            >
                              <UsageIcon feature={item.feature} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-3">
                                  <span className="min-w-0 truncate text-sm font-semibold text-[#0F172A] dark:text-slate-100">
                                    {item.label}
                                  </span>
                                  <strong className="shrink-0 text-sm font-semibold tabular-nums text-[#0F172A] dark:text-slate-100">
                                    {formatUsageValue(item)}
                                  </strong>
                                </div>
                                <div className="mt-1 flex items-center justify-between gap-2">
                                  <span className="truncate whitespace-nowrap text-xs text-[#94A3B8] dark:text-slate-400">
                                    {getUsageSourceLabel(item.sourceKind)}
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#A8BAFF]">
                                    {isExpanded ? '收起明细' : '展开明细'}
                                    <ChevronDown
                                      className={cn(
                                        'h-3.5 w-3.5 transition-transform duration-200 ease-out-expo motion-reduce:transition-none',
                                        isExpanded && 'rotate-180'
                                      )}
                                    />
                                  </span>
                                </div>
                              </div>
                            </button>

                            <div
                              className={cn(
                                'grid transition-[grid-template-rows,opacity] duration-200 ease-out-expo motion-reduce:transition-none',
                                isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                              )}
                            >
                              <div className="overflow-hidden">
                                <div className="mt-3.5 space-y-3 rounded-xl border border-slate-900/[0.06] bg-white/85 px-3.5 py-3 text-xs text-slate-600 dark:border-white/10 dark:bg-slate-900/40 dark:text-slate-300">
                                  {item.details && item.details.length > 0 ? (
                                    <div className="space-y-2">
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        分项明细
                                      </div>
                                      <div className="space-y-1.5">
                                        {item.details.map((detail) => (
                                          <div
                                            key={detail.key}
                                            className="flex items-center justify-between gap-3 rounded-lg bg-slate-50/80 px-3 py-2 dark:bg-white/[0.04]"
                                          >
                                            <span className="min-w-0 truncate font-medium text-slate-800 dark:text-slate-100">
                                              {detail.label}
                                            </span>
                                            <span className="shrink-0 tabular-nums text-slate-600 dark:text-slate-300">
                                              {detail.sourceKind === 'audio_seconds'
                                                ? formatDurationSeconds(detail.audioSeconds)
                                                : detail.sourceKind === 'tasks'
                                                  ? formatTaskCount(detail.taskCount)
                                                  : formatTokenCount(detail.totalTokens)}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}
                                  <div className="grid gap-3 sm:grid-cols-3">
                                    <div>
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        统计方式
                                      </div>
                                      <div className="mt-1 font-medium text-slate-800 dark:text-slate-100">
                                        {getUsageSourceLabel(item.sourceKind)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        Token 消耗
                                      </div>
                                      <div className="mt-1 font-medium tabular-nums text-slate-800 dark:text-slate-100">
                                        {formatTokenCount(item.totalTokens)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        语音转写时长
                                      </div>
                                      <div className="mt-1 font-medium tabular-nums text-slate-800 dark:text-slate-100">
                                        {formatDurationSeconds(item.audioSeconds)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        媒体任务次数
                                      </div>
                                      <div className="mt-1 font-medium tabular-nums text-slate-800 dark:text-slate-100">
                                        {formatTaskCount(item.taskCount)}
                                      </div>
                                    </div>
                                    <div className="sm:col-span-2">
                                      <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                        说明
                                      </div>
                                      <div className="mt-1 font-medium text-slate-800 dark:text-slate-100">
                                        Token、音频时长与图片/视频任务分别统计；图片和视频任务不会占用文本/语音额度。
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-dashed border-slate-300/80 px-4 py-8 text-center dark:border-white/10">
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-500/10 text-slate-400 dark:text-slate-500">
                        <BarChart3 className="h-4 w-4" />
                      </span>
                      <p className="text-sm text-[#94A3B8] dark:text-slate-400">
                        暂无资源消耗记录
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>
        </div>
      </div>

      <EditProfileDialog
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
        value={profile}
        onSaved={triggerFieldHighlight}
      />
      <EmailBindingDialog
        open={isEmailOpen}
        onOpenChange={setIsEmailOpen}
        currentEmail={profile.email}
        onSaved={triggerFieldHighlight}
      />
      {!isAdminUser ? (
        <DeleteAccountDialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen} />
      ) : null}
    </>
  );
}
