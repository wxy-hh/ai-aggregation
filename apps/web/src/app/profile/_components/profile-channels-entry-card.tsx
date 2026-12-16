'use client';

/**
 * 个人中心「消息渠道」整卡入口（PRD-06 §5.4.1 / DESIGN.md §8.3）
 *
 * 整卡可点击跳转 `/channels`，轻量展示当前已绑定渠道的真实连接状态，
 * 若拉取失败则静默降级为引导配置文案，绝不阻塞个人中心渲染。
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Radio } from 'lucide-react';
import type { FeishuChannelSummary } from '@repo/shared';
import { cn } from '@/lib/utils';
import { INTERACTIVE_SOLID_CARD } from '@/lib/constants/surface-styles';
import { fetchChannelsOverview } from '@/lib/api/channels';

function renderStatusBadge(summary: FeishuChannelSummary | null) {
  if (!summary || summary.status === 'unbound') {
    return (
      <span className="inline-flex items-center rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
        未连接
      </span>
    );
  }
  if (summary.status === 'pending_approval') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
        待审批
      </span>
    );
  }
  if (summary.status === 'disconnected') {
    return (
      <span className="inline-flex items-center rounded-full bg-rose-500/10 px-2.5 py-0.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
        已断开
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
      <span
        aria-hidden="true"
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          summary.connectionOnline ? 'bg-emerald-500' : 'bg-emerald-400'
        )}
      />
      {summary.connectionOnline ? '飞书实时在线' : '飞书已连接'}
    </span>
  );
}

export function ProfileChannelsEntryCard() {
  const [feishu, setFeishu] = useState<FeishuChannelSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchChannelsOverview()
      .then((res) => {
        if (!cancelled) setFeishu(res.feishu);
      })
      .catch(() => {
        // 静默降级为未连接提示，不打断个人中心正常使用
      });
    return () => {
      cancelled = true; // qa-mutate-ignore: React 19 卸载后静默忽略 setState，组件清理标记无可观测 DOM 差异
    };
  }, []);

  return (
    <Link
      href="/channels"
      data-testid="profile-channels-entry"
      aria-label="前往消息渠道管理"
      className={cn(INTERACTIVE_SOLID_CARD, 'flex min-h-[44px] items-center gap-4 p-6')}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300">
        <Radio className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-heading text-lg font-semibold tracking-tight text-foreground">
            消息渠道
          </span>
          {renderStatusBadge(feishu)}
        </span>
        <span className="mt-0.5 block text-[13px] text-muted-foreground">
          绑定飞书机器人，随手转发资料进知识库并接收图文交付卡片
        </span>
      </span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </Link>
  );
}
