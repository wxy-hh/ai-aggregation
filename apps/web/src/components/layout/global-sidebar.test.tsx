/**
 * global-sidebar.test.tsx —— 全局侧栏容器中性 + 模块业务色激活指示（ADR-0084 / US-4、US-5）
 *
 * 锁定的外部行为：
 * 1. 侧栏容器不再随路由换色：aside 不注入 --rail-accent-a / --rail-accent-b / --rail-glow-rgb；
 * 2. 侧栏内不再存在任何 radial-gradient 光晕节点（改造前向左溢出 19.4px、向右溢入画布 20.6px）；
 * 3. 激活指示条取当前模块业务色：/knowledge → #347d5b，/chat → #4a72f5，/home 仍渲染；
 * 4. 品牌标识副弧 stroke 固定为品牌色，不随路由变化；
 * 5. 指示条只在存在 is-active 导航项时渲染（/profile 下 activeNavId 回退到 chat，不得指向未激活项）。
 *
 * CSS 数值（色值 / alpha / 时长 / 缓动 / 溢出几何）不进 happy-dom，归阶段 5 浏览器探针。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render } from '@testing-library/react';
import { GlobalSidebar } from './global-sidebar';
import { useUIStore } from '@/stores/ui-store';

const { pathnameRef } = vi.hoisted(() => ({ pathnameRef: { current: '/chat' } }));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameRef.current,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('../theme/theme-toggle', () => ({
  ThemeToggle: ({ className }: { className?: string }) => (
    <button type="button" className={className} aria-label="切换主题" />
  ),
}));

vi.mock('@/stores/auth-store', () => {
  const state = { user: null };
  return {
    useAuthStore: (selector: (s: typeof state) => unknown) => selector(state),
  };
});

// 保留真实 APP_CONFIGS（activeNavId 匹配与 href 映射必须按真实配置走），只把弹层本体换成空实现
vi.mock('./apps-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./apps-modal')>();
  return { ...actual, AppsModal: () => null };
});

const ASIDE = 'aside[aria-label="主导航"]';
const INDICATOR = `${ASIDE} nav div[class*="w-[3px]"]`;
const LOGO_ARC = `${ASIDE} a[aria-label="返回首页"] svg path`;

function indicatorOf(container: HTMLElement) {
  return container.querySelector(INDICATOR);
}

function navItemClass(container: HTMLElement, href: string) {
  return container.querySelector(`a.rail-nav-item[href="${href}"]`)?.className ?? '';
}

describe('GlobalSidebar 容器中性 + 模块业务色激活指示', () => {
  beforeEach(() => {
    useUIStore.setState({ pinnedApps: ['chat', 'knowledge'], showAppsModal: false });
    pathnameRef.current = '/chat';
  });

  it('侧栏容器不再注入随路由变化的 --rail-* 变量，内部不存在 radial-gradient 光晕节点', () => {
    pathnameRef.current = '/knowledge';
    const { container } = render(<GlobalSidebar />);
    const aside = container.querySelector(ASIDE);

    // 正向对照：侧栏与导航项确实渲染了，否则下面的「不存在」断言会空过成假绿
    expect(aside).not.toBeNull();
    expect(container.querySelector('a.rail-nav-item[href="/knowledge"]')).not.toBeNull();

    const inlineStyle = aside?.getAttribute('style') ?? '';
    expect(inlineStyle).not.toContain('--rail-accent-a');
    expect(inlineStyle).not.toContain('--rail-accent-b');
    expect(inlineStyle).not.toContain('--rail-glow-rgb');

    const glowNodes = [...(aside?.querySelectorAll('*') ?? [])].filter((el) =>
      (el.getAttribute('style') ?? '').includes('radial-gradient')
    );
    expect(glowNodes).toHaveLength(0);
  });

  it('激活指示条取当前模块业务色：/knowledge 为 #347d5b，切到 /chat 后为 #4a72f5', () => {
    pathnameRef.current = '/knowledge';
    const first = render(<GlobalSidebar />);
    const knowledgeIndicator = indicatorOf(first.container);
    expect(knowledgeIndicator).not.toBeNull();
    const knowledgeStyle = knowledgeIndicator?.getAttribute('style') ?? '';
    expect(knowledgeStyle).toContain('#347d5b');
    // 反例自证：指示色不得被写死成统一品牌蓝
    expect(knowledgeStyle).not.toContain('#4a72f5');
    first.unmount();

    pathnameRef.current = '/chat';
    const second = render(<GlobalSidebar />);
    const chatIndicator = indicatorOf(second.container);
    expect(chatIndicator).not.toBeNull();
    expect(chatIndicator?.getAttribute('style') ?? '').toContain('#4a72f5');
  });

  it('/home 下指示条仍渲染（首页为固定入口，不经 APP_CONFIGS 匹配）', () => {
    pathnameRef.current = '/home';
    const { container } = render(<GlobalSidebar />);

    expect(navItemClass(container, '/home')).toContain('is-active');
    expect(indicatorOf(container)).not.toBeNull();
  });

  it('品牌标识副弧 stroke 固定为品牌色，不随路由变化', () => {
    pathnameRef.current = '/knowledge';
    const first = render(<GlobalSidebar />);
    const arcOnKnowledge = first.container.querySelector(LOGO_ARC);
    expect(arcOnKnowledge).not.toBeNull();
    const strokeOnKnowledge = arcOnKnowledge?.getAttribute('stroke');
    expect(strokeOnKnowledge).toBe('#4a72f5');
    // 深色档由 .dark .global-rail-island .brand-mark-accent 承担，副弧必须挂上该类
    expect(arcOnKnowledge?.getAttribute('class') ?? '').toContain('brand-mark-accent');
    first.unmount();

    pathnameRef.current = '/chat';
    const second = render(<GlobalSidebar />);
    const arcOnChat = second.container.querySelector(LOGO_ARC);
    expect(arcOnChat?.getAttribute('stroke')).toBe(strokeOnKnowledge);
  });

  it('/profile 下 activeNavId 回退到 chat 时不渲染指示条（不得指向未激活的导航项）', () => {
    pathnameRef.current = '/profile';
    const { container } = render(<GlobalSidebar />);

    // 正向对照：对话项确实已固定在导航栈里，但它不是激活项
    expect(container.querySelector('a.rail-nav-item[href="/chat"]')).not.toBeNull();
    expect(navItemClass(container, '/chat')).not.toContain('is-active');
    expect(indicatorOf(container)).toBeNull();
  });

  it('切换路由后仅当前模块携带 is-active', () => {
    pathnameRef.current = '/knowledge';
    const { container } = render(<GlobalSidebar />);

    expect(navItemClass(container, '/knowledge')).toContain('is-active');
    expect(navItemClass(container, '/chat')).not.toContain('is-active');
    expect(navItemClass(container, '/home')).not.toContain('is-active');
  });
});
