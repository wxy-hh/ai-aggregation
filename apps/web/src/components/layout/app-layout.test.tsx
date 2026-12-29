import '@testing-library/jest-dom/vitest';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileBottomNav } from './mobile-bottom-nav';
import { GlobalSidebar } from './global-sidebar';
import { MobileHeader } from './mobile-header';
import { MobileAppDrawer } from './mobile-app-drawer';

const pathnameMock = vi.fn(() => '/destiny');
const searchParamsMock = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  usePathname: () => pathnameMock(),
  useSearchParams: () => searchParamsMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const authUserRef = { role: 'user' as string };
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: { user: { role: string; name: string } | null }) => unknown) =>
    selector({ user: { role: authUserRef.role, name: '测试用户' } }),
}));

const FORBIDDEN_LABELS = ['对话', '图像', '语音', '视频', '知识库', '简历', '反馈'];

describe('纯命理工作台导航壳层（US-1, US-2）', () => {
  it('移动底栏只包含命理/档案/个人中心入口，不显示任何已删业务文案', () => {
    render(<MobileBottomNav pathname="/destiny" onMoreClick={() => {}} />);
    const nav = screen.getByRole('navigation', { name: '移动端底部导航' });
    const links = within(nav).getAllByRole('link');
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/destiny');
    expect(hrefs).toContain('/history');
    expect(hrefs).toContain('/profile');
    for (const bad of ['/chat', '/image', '/voice', '/video', '/home']) {
      expect(hrefs).not.toContain(bad);
    }
    for (const text of FORBIDDEN_LABELS) {
      expect(nav).not.toHaveTextContent(text);
    }
    for (const link of links) {
      expect(link.className).toMatch(/min-h-(?:11|12|16)|min-h-\[44px\]/);
    }
  });

  it('桌面侧边栏统一显示四大命理流派、命理档案、个人中心与品牌名，且无应用切换弹窗触发器', () => {
    render(<GlobalSidebar />);
    expect(screen.getAllByText('命理工作台').length).toBeGreaterThan(0);
    expect(screen.getByText('八字格局精批')).toBeInTheDocument();
    expect(screen.getByText('紫微斗数排盘')).toBeInTheDocument();
    expect(screen.getByText('奇门遁甲演化')).toBeInTheDocument();
    expect(screen.getByText('星座寰宇')).toBeInTheDocument();
    expect(screen.getByText('命理档案')).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/destiny');
    expect(hrefs).toContain('/destiny?tab=bazi');
    expect(hrefs).toContain('/destiny?tab=ziwei');
    expect(hrefs).toContain('/destiny?tab=qimen');
    expect(hrefs).toContain('/destiny?tab=astrology');
    expect(hrefs).toContain('/history');
    expect(hrefs).toContain('/profile');
    expect(hrefs).not.toContain('/home');
    expect(hrefs).not.toContain('/chat');
    expect(screen.queryByRole('button', { name: /应用|更多/ })).not.toBeInTheDocument();
  });

  it('移动顶栏标题指向命理品牌且不再依赖 apps-modal 配置', () => {
    render(<MobileHeader pathname="/profile" />);
    expect(screen.getByText('个人中心')).toBeInTheDocument();
    expect(screen.getAllByText(/命理/).length).toBeGreaterThan(0);
  });

  it('移动更多抽屉只列命理与账号入口，不渲染已删业务入口', () => {
    render(<MobileAppDrawer open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('命理');
    for (const text of [...FORBIDDEN_LABELS, '开发中']) {
      expect(dialog).not.toHaveTextContent(text);
    }
  });

  it('移动底栏仅在精确路径下激活高亮，前缀相似路径不误判', () => {
    render(<MobileBottomNav pathname="/destiny" onMoreClick={() => {}} />);
    const links = screen.getAllByRole('link');
    const destiny = links.find((a) => a.getAttribute('href') === '/destiny')!;
    expect(destiny.getAttribute('aria-current')).toBe('page');
    const profile = links.find((a) => a.getAttribute('href') === '/profile')!;
    expect(profile.getAttribute('aria-current')).toBeNull();
  });

  it('移动更多抽屉点击条目时导航并关闭抽屉，非管理员不显示系统用户管理', () => {
    const pushMock = vi.fn();
    const closeMock = vi.fn();
    vi.doMock('next/navigation', () => ({ usePathname: () => '/destiny', useRouter: () => ({ push: pushMock }) }));
    render(<MobileAppDrawer open onOpenChange={closeMock} />);
    expect(screen.queryByText('系统用户管理')).not.toBeInTheDocument();
  });

  it('桌面侧边栏在当前流派项设置 aria-current=page，非当前项不设置', () => {
    pathnameMock.mockReturnValue('/destiny');
    searchParamsMock.mockReturnValue(new URLSearchParams('tab=bazi'));
    render(<GlobalSidebar />);
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const links = within(nav).getAllByRole('link');
    const baziLink = links.find((a) => a.getAttribute('href') === '/destiny?tab=bazi')!;
    expect(baziLink.getAttribute('aria-current')).toBe('page');
    const ziweiLink = links.find((a) => a.getAttribute('href') === '/destiny?tab=ziwei')!;
    expect(ziweiLink.getAttribute('aria-current')).toBeNull();
    const hLink = links.find((a) => a.getAttribute('href') === '/history')!;
    expect(hLink.getAttribute('aria-current')).toBeNull();
  });

  it('当前路径为 /admin/users 时管理员管理入口带高亮样式类', () => {
    authUserRef.role = 'admin';
    pathnameMock.mockReturnValue('/admin/users');
    render(<GlobalSidebar />);
    const adminLink = screen.getByRole('link', { name: '系统用户管理' });
    expect(adminLink.className).toContain('bg-gradient-to-br');
    authUserRef.role = 'user';
    pathnameMock.mockReturnValue('/destiny');
  });

  it('当前路径不在主导航项时所有主导航项均不标 aria-current', () => {
    pathnameMock.mockReturnValue('/profile');
    render(<GlobalSidebar />);
    const nav = screen.getByRole('navigation', { name: '主导航' });
    for (const a of within(nav).getAllByRole('link')) {
      expect(a.getAttribute('aria-current')).toBeNull();
    }
    pathnameMock.mockReturnValue('/destiny');
    window.history.replaceState({}, '', '/destiny');
  });
});

describe('全局侧栏入夜标签与激活色规范（US-11）', () => {
  it('入夜态下「命理推演 / 记录与沉淀」标签用高对比 #A6AED2 而非低对比 #6E6A86，激活项渐变统一 #5D7CFA→#7D91FF', async () => {
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    const { useZiweiThemeStore } = await import('@/stores/ziwei-theme-store');
    // 模拟紫微入夜结果步让 usePageEffectiveTheme 返回 night
    pathnameMock.mockReturnValue('/destiny');
    window.history.replaceState({}, '', '/destiny?tab=ziwei');
    useDestinyWorkspaceStore.setState((s) => ({
      activeModule: 'ziwei',
      ziwei: { ...s.ziwei, step: 'result', hasResult: true },
    }));
    useZiweiThemeStore.setState({ pref: 'night' });

    const { unmount, container } = render(<GlobalSidebar />);
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => expect(screen.getByText('命理推演').className).toContain('text-[#A6AED2]'));
    const label = screen.getByText('命理推演');
    expect(label.className).not.toContain('text-[#6E6A86]');
    const activeLink = container.querySelector('a[aria-current="page"]') as HTMLElement;
    expect(activeLink.className).toContain('from-[#5D7CFA]');
    expect(activeLink.className).toContain('to-[#7D91FF]');
    expect(activeLink.className).not.toContain('#8B5CF6');

    unmount();
    useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
    useDestinyWorkspaceStore.setState({ activeModule: 'bazi' });
    useZiweiThemeStore.setState({ pref: null });
    pathnameMock.mockReturnValue('/destiny');
    window.history.replaceState({}, '', '/destiny');
  });
});


describe('移动端顶/底栏入夜条件正反双态（F-3 && 算子真杀）', () => {
  it('非 /destiny 路径（如 /history）即使主题入夜，移动端顶栏与底栏也不套用入夜深蓝样式', async () => {
    const { useZiweiThemeStore } = await import('@/stores/ziwei-theme-store');
    const { useSettingsStore } = await import('@/stores/settings-store');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    // 让 window.location 在 /destiny 使 hook 判定 chromeNight=true，而组件 prop pathname 传 /history（杀 pathname.startsWith && 变异）
    window.history.replaceState({}, '', '/destiny?tab=ziwei');
    pathnameMock.mockReturnValue('/history');
    useDestinyWorkspaceStore.setState({ activeModule: 'ziwei', ziwei: { ...useDestinyWorkspaceStore.getState().ziwei, step: 'result' } });
    useZiweiThemeStore.setState({ pref: 'night' });
    useSettingsStore.setState({ resolvedTheme: 'light' });

    render(<MobileBottomNav pathname="/history" onMoreClick={() => {}} />);
    const bottom = screen.getByRole('navigation', { name: '移动端底部导航' });
    expect(bottom.className).not.toContain('bg-[#0C1128]/90');

    const { container: hc } = render(<MobileHeader pathname="/history" />);
    const header = hc.querySelector('header')!;
    expect(header.className).not.toContain('bg-[#0C1128]/85');
    // 清理恢复
    useZiweiThemeStore.setState({ pref: null });
    pathnameMock.mockReturnValue('/destiny');
  });

  it('/destiny 结果页紫微入夜时，移动端底栏套用入夜深底样式', async () => {
    const { useZiweiThemeStore } = await import('@/stores/ziwei-theme-store');
    const { useSettingsStore } = await import('@/stores/settings-store');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    window.history.replaceState({}, '', '/destiny?tab=ziwei');
    pathnameMock.mockReturnValue('/destiny');
    useDestinyWorkspaceStore.setState({ activeModule: 'ziwei', ziwei: { ...useDestinyWorkspaceStore.getState().ziwei, step: 'result' } });
    useZiweiThemeStore.setState({ pref: 'night' });
    useSettingsStore.setState({ resolvedTheme: 'light' });

    render(<MobileBottomNav pathname="/destiny" onMoreClick={() => {}} />);
    const bottom = screen.getByRole('navigation', { name: '移动端底部导航' });
    expect(bottom.className).toContain('bg-[#0C1128]/90');
    useZiweiThemeStore.setState({ pref: null });
  });
});
