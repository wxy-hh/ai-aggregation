import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_REDIRECT_NOTICE_KEY,
  consumeIdentityChangeNotice,
  performIdentityFullPageNavigation,
  writeIdentityChangeNotice,
} from './identity-reload';

describe('identity-reload 身份变化跳转与一次性提示', () => {
  const originalLocation = window.location;
  const originalSessionStorage = window.sessionStorage;
  let replaceMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    replaceMock = vi.fn();
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: originalSessionStorage });
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('本页主动登出不写提示；其他原因写入对应中文提示且只消费一次', () => {
    writeIdentityChangeNotice('local-logout');
    expect(sessionStorage.getItem(AUTH_REDIRECT_NOTICE_KEY)).toBeNull();

    writeIdentityChangeNotice('remote-logout');
    expect(consumeIdentityChangeNotice()).toBe('账号已在其他标签页退出登录');
    expect(consumeIdentityChangeNotice()).toBeNull();

    writeIdentityChangeNotice('account-switched');
    expect(consumeIdentityChangeNotice()).toBe('检测到账号已切换，已重新载入');

    writeIdentityChangeNotice('session-expired');
    expect(consumeIdentityChangeNotice()).toBe('登录已过期，请重新登录');
  });

  it('提示写入失败时不抛异常', () => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => originalSessionStorage.getItem(k),
        setItem: () => { throw new Error('quota'); },
        removeItem: (k: string) => originalSessionStorage.removeItem(k),
      },
    });
    expect(() => writeIdentityChangeNotice('remote-logout')).not.toThrow();
  });

  it('整页跳转优先调用 location.replace，并清除引用返回位置', () => {
    sessionStorage.setItem('ai-agg:citation-return-state:v1', JSON.stringify({ conversationId: 'c1' }));
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: 'http://localhost:3030/chat', replace: replaceMock, pathname: '/chat', search: '' },
    });

    performIdentityFullPageNavigation('/login?logout=1');

    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith('/login?logout=1');
    expect(window.location.href).toBe('http://localhost:3030/chat');
    expect(sessionStorage.getItem('ai-agg:citation-return-state:v1')).toBeNull();
  });

  it('location.replace 不可用时回退为设置 location.href', () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: 'http://localhost:3030/chat', replace: undefined },
    });

    performIdentityFullPageNavigation('/chat');

    expect(window.location.href).toBe('/chat');
  });
});
