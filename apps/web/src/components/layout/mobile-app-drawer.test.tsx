import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileAppDrawer } from './mobile-app-drawer';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const roleRef = { role: 'user' };
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { role: roleRef.role } }),
}));

describe('MobileAppDrawer 显隐与点击行为', () => {
  it('普通用户不显示系统用户管理，点击命理档案调用 push 并关闭抽屉', () => {
    pushMock.mockClear();
    roleRef.role = 'user';
    const close = vi.fn();
    render(<MobileAppDrawer open onOpenChange={close} />);
    expect(screen.queryByText('系统用户管理')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('命理档案'));
    expect(pushMock).toHaveBeenCalledWith('/history');
    expect(close).toHaveBeenCalledWith(false);
  });

  it('管理员可见系统用户管理', () => {
    roleRef.role = 'admin';
    render(<MobileAppDrawer open onOpenChange={() => {}} />);
    expect(screen.getByText('系统用户管理')).toBeInTheDocument();
  });
});
