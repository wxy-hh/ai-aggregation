'use client';

/**
 * 消息渠道管理页面 (/channels)
 *
 * 采用 AppLayout 全局布局与 dynamic 懒加载，与 /tools 保持同一分包契约。
 */

import React from 'react';
import dynamic from 'next/dynamic';
import { AppLayout } from '@/components/layout/app-layout';

const ChannelsWorkspace = dynamic(
  () => import('./_components/channels-workspace').then((mod) => mod.ChannelsWorkspace),
  {
    ssr: false,
    loading: () => (
      <div
        data-testid="channels-page-loading"
        className="flex min-h-[60vh] w-full flex-1 flex-col items-center justify-center gap-3"
      >
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-secondary border-t-primary" />
        <p className="text-sm text-muted-foreground">加载中...</p>
      </div>
    ),
  }
);

function ChannelsPage() {
  return (
    <AppLayout>
      <ChannelsWorkspace />
    </AppLayout>
  );
}

export default ChannelsPage;
