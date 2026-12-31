import '@testing-library/jest-dom/vitest';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastInfoMock = vi.fn();
vi.mock('sonner', () => ({
  toast: { info: (...args: unknown[]) => toastInfoMock(...args) },
}));

import { AuthRedirectNotice } from './auth-redirect-notice';
import { AUTH_REDIRECT_NOTICE_KEY } from '@/lib/auth/identity-reload';

describe('AuthRedirectNotice 一次性中文提示', () => {
  beforeEach(() => {
    toastInfoMock.mockReset();
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('挂载时读取并立即删除 sessionStorage 中的一次性提示，只提示一次', () => {
    sessionStorage.setItem(AUTH_REDIRECT_NOTICE_KEY, '检测到账号已切换，已重新载入');
    const { unmount } = render(<AuthRedirectNotice />);

    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(toastInfoMock).toHaveBeenCalledWith('检测到账号已切换，已重新载入');
    expect(sessionStorage.getItem(AUTH_REDIRECT_NOTICE_KEY)).toBeNull();

    unmount();
    render(<AuthRedirectNotice />);
    expect(toastInfoMock).toHaveBeenCalledTimes(1);
  });

  it('无提示或 sessionStorage 读写抛异常时不弹 toast 也不抛错', () => {
    render(<AuthRedirectNotice />);
    expect(toastInfoMock).not.toHaveBeenCalled();

    vi.spyOn(window.sessionStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    render(<AuthRedirectNotice />);
    expect(toastInfoMock).not.toHaveBeenCalled();
  });
});
