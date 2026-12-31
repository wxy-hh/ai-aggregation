import { clearCitationReturnState } from '@/lib/chat/citation-return-state';

/**
 * 页面身份变化原因：
 * - `local-logout`：本页主动登出（等登出接口结束后跳 `/login?logout=1`，不写提示）
 * - `remote-logout`：收到其他标签页 LOGOUT 广播（跳跳过远端探测且携来源路径的登录页）
 * - `session-expired`：本页刷新确认失效（401/403，跳携来源意图的登录页）
 * - `account-switched`：页面归属账号被换成另一账号（跳 `/chat`）
 */
export type IdentityChangeReason =
  | 'local-logout'
  | 'remote-logout'
  | 'session-expired'
  | 'account-switched';

export const AUTH_REDIRECT_NOTICE_KEY = 'ai-agg:auth-redirect-notice';

const IDENTITY_CHANGE_NOTICE_TEXT: Record<Exclude<IdentityChangeReason, 'local-logout'>, string> = {
  'remote-logout': '账号已在其他标签页退出登录',
  'account-switched': '检测到账号已切换，已重新载入',
  'session-expired': '登录已过期，请重新登录',
};

/** 跳转前写入一次性中文提示（本页主动登出除外） */
export function writeIdentityChangeNotice(reason: IdentityChangeReason): void {
  if (typeof window === 'undefined' || reason === 'local-logout') return;
  try {
    window.sessionStorage.setItem(AUTH_REDIRECT_NOTICE_KEY, IDENTITY_CHANGE_NOTICE_TEXT[reason]);
  } catch {
    // 隐私模式或存储不可用时静默忽略
  }
}

/** 新页面挂载后读取并立即删除一次性提示（保证只提示一次） */
export function consumeIdentityChangeNotice(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const text = window.sessionStorage.getItem(AUTH_REDIRECT_NOTICE_KEY);
    if (text !== null) {
      window.sessionStorage.removeItem(AUTH_REDIRECT_NOTICE_KEY);
    }
    return text;
  } catch {
    return null;
  }
}

/**
 * 执行浏览器原生整页跳转（不用 next 客户端 router）。
 * 优先使用 location.replace 避免在历史记录里留下旧账号页面。
 */
export function performIdentityFullPageNavigation(url: string): void {
  if (typeof window === 'undefined') return;
  clearCitationReturnState();
  if (typeof window.location.replace === 'function') {
    window.location.replace(url);
  } else {
    window.location.href = url;
  }
}
