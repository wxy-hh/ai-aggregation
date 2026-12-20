'use client';

/**
 * 统一 Markdown 图片渲染器（方案 1 + 方案 3）
 *
 * - 外部图片（微信/知乎/小红书等旧文章历史链接或降级兜底）：显式设置 referrerPolicy="no-referrer"，避免防盗链 Referer 拦截；
 * - 内部转存资产（/api/knowledge-bases/assets?key=...）：自动走 fetchWithAuth 携带认证令牌拉取并管理 ObjectURL 生命周期；
 * - 加载失败：优雅降级展示紧凑占位与（外链场景）>=44px 触控查看原图入口。
 */

import React, { useEffect, useState } from 'react';
import { ExternalLink, ImageOff } from 'lucide-react';
import { DOCUMENT_ASSET_ROUTE_PREFIX } from '@repo/shared';
import { fetchWithAuth } from '@/lib/api/client';
import { cn } from '@/lib/utils';

export interface MarkdownImageProps
  extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src?: string | Blob;
}

export function MarkdownImage({ src, alt, className, ...props }: MarkdownImageProps) {
  const rawSrc = typeof src === 'string' ? src.trim() : '';
  const isInternalAsset = rawSrc.startsWith(DOCUMENT_ASSET_ROUTE_PREFIX);
  const isExternalHttp = /^https?:\/\//i.test(rawSrc);

  const [resolvedSrc, setResolvedSrc] = useState<string | null>(
    isInternalAsset ? null : rawSrc || null
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!rawSrc) {
      setResolvedSrc(null);
      setFailed(true);
      return;
    }

    if (!isInternalAsset) {
      setResolvedSrc(rawSrc);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    const controller = new AbortController();
    setResolvedSrc(null);

    void (async () => {
      try {
        const res = await fetchWithAuth(rawSrc, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const blob = await res.blob();
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setResolvedSrc(createdUrl);
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [rawSrc, isInternalAsset]);

  if (failed) {
    return (
      <span className="my-3 inline-flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        <ImageOff className="h-4 w-4 shrink-0" />
        <span>图片暂不可用{alt ? `（${alt}）` : ''}</span>
        {isExternalHttp && (
          <a
            href={rawSrc}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center gap-1 px-1.5 font-medium text-primary underline underline-offset-4 hover:opacity-80"
          >
            <span>查看原图</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </span>
    );
  }

  if (isInternalAsset && !resolvedSrc) {
    return (
      <span className="my-3 flex h-32 w-full max-w-md items-center justify-center rounded-xl border border-border/50 bg-muted/20 text-xs text-muted-foreground motion-safe:animate-pulse">
        图片加载中...
      </span>
    );
  }

  if (!resolvedSrc) {
    return null;
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- Markdown 动态外链与认证 Blob 图片需原生 referrerPolicy 控制
    <img
      {...props}
      src={resolvedSrc}
      alt={alt || '文档配图'}
      referrerPolicy={isInternalAsset ? undefined : 'no-referrer'}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn(
        'my-3 block h-auto max-w-full rounded-xl border border-border/50 bg-muted/10 object-contain',
        className
      )}
    />
  );
}
