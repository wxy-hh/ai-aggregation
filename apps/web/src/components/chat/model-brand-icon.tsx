'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export type ModelBrandProvider = 'doubao' | 'deepseek' | 'spark';

const LOBE_CDN_BASES = [
  'https://registry.npmmirror.com/@lobehub/icons-static-svg/latest/files/icons',
  'https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@latest/icons',
  'https://unpkg.com/@lobehub/icons-static-svg@latest/icons',
] as const;

export function resolveModelBrandProvider(modelOrProvider?: string | null): ModelBrandProvider {
  const normalized = String(modelOrProvider || '').toLowerCase();
  if (normalized.includes('deepseek')) return 'deepseek';
  if (
    normalized.includes('xunfei') ||
    normalized.includes('xfyun') ||
    normalized.includes('iflytek') ||
    normalized.includes('spark') ||
    normalized.includes('星火') ||
    normalized.includes('generalv3') ||
    normalized.includes('4.0ultra')
  ) {
    return 'spark';
  }
  return 'doubao';
}

export function getLobeIconUrl(provider: ModelBrandProvider, cdnIndex = 0): string {
  const base = LOBE_CDN_BASES[cdnIndex] ?? LOBE_CDN_BASES[0];
  return `${base}/${provider}-color.svg`;
}

const FALLBACK_COLORS: Record<ModelBrandProvider, { bg: string; fg: string; label: string }> = {
  doubao: { bg: '#4a72f5', fg: '#ffffff', label: '豆' },
  deepseek: { bg: '#4d6bfe', fg: '#ffffff', label: 'D' },
  spark: { bg: '#0ea5e9', fg: '#ffffff', label: '星' },
};

export interface ModelBrandIconProps {
  /** 模型名称或 provider 标识（支持自动映射 doubao / deepseek / spark） */
  provider?: string | null;
  modelName?: string | null;
  size?: number;
  className?: string;
  alt?: string;
}

/**
 * 统一模型品牌彩标组件（Lobe Icons 多源 CDN 自动降级 + 离线 SVG 兜底）
 */
export function ModelBrandIcon({
  provider,
  modelName,
  size = 22,
  className,
  alt,
}: ModelBrandIconProps) {
  const combinedHint = [provider, modelName].filter(Boolean).join(' ');
  const resolvedProvider = resolveModelBrandProvider(combinedHint);
  const [cdnIndex, setCdnIndex] = useState(0);
  const [failedAll, setFailedAll] = useState(false);

  useEffect(() => {
    setCdnIndex(0);
    setFailedAll(false);
  }, [resolvedProvider]);

  if (failedAll) {
    const fallback = FALLBACK_COLORS[resolvedProvider];
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden={!alt}
        aria-label={alt || undefined}
        className={cn('shrink-0 select-none', className)}
        data-model-brand-fallback={resolvedProvider}
      >
        <rect x="2" y="2" width="20" height="20" rx="6" fill={fallback.bg} />
        <text
          x="12"
          y="16"
          textAnchor="middle"
          fill={fallback.fg}
          fontSize="11"
          fontWeight="700"
          fontFamily="system-ui, -apple-system, sans-serif"
        >
          {fallback.label}
        </text>
      </svg>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={getLobeIconUrl(resolvedProvider, cdnIndex)}
      width={size}
      height={size}
      alt={alt ?? ''}
      aria-hidden={!alt}
      data-lobe-id={resolvedProvider}
      draggable={false}
      onError={() => {
        if (cdnIndex + 1 < LOBE_CDN_BASES.length) {
          setCdnIndex((prev) => prev + 1);
        } else {
          setFailedAll(true);
        }
      }}
      className={cn('block shrink-0 select-none object-contain pointer-events-none', className)}
      style={{ width: size, height: size }}
    />
  );
}
