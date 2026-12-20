/**
 * 认证路由策略深模块（纯计算，兼容 Edge Middleware 与浏览器客户端）。
 *
 * 集中管理全站唯一默认落地页、公开认证流路径、开放重定向防护与登录回跳地址构造，
 * 消除服务端中间件、OAuth 回调与前端守卫/表单之间的路径分叉。
 */

/** 全站已登录用户的唯一默认落地页 */
export const DEFAULT_AUTH_LANDING_PATH = '/chat';

/** 认证与账号恢复页面：是否可访问不取决于 Cookie 存在性 */
export const AUTH_FLOW_PATHS = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
] as const;

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * 校验并净化回跳路径，防止开放重定向（Open Redirect）或跳回认证页形成死循环。
 * 仅允许以单个 `/` 开头的站内相对路径。
 */
export function sanitizeRedirectPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }

  // 解析路径主体，禁止认证页自身及根路径作为回跳目标（根路径由系统收敛至默认落地页）
  const [pathname = ''] = trimmed.split(/[?#]/, 1);
  if (!pathname || pathname === '/') return null;
  if (AUTH_FLOW_PATHS.some((flowPath) => pathname === flowPath || pathname.startsWith(`${flowPath}/`))) {
    return null;
  }

  return trimmed;
}

/**
 * 解析登录/注册/OAuth 成功后的唯一落点：
 * 若携带合法的站内来源路径则返回该路径，否则统一收敛至 DEFAULT_AUTH_LANDING_PATH（/chat）。
 */
export function resolvePostAuthTarget(rawRedirect: string | null | undefined): string {
  const safeTarget = sanitizeRedirectPath(rawRedirect);
  return safeTarget ? safeTarget : DEFAULT_AUTH_LANDING_PATH;
}

/**
 * 构造未认证拦截后的登录页地址（携带合法来源回跳意图）。
 */
export function buildLoginRedirectPath(returnTo?: string | null): string {
  const safeTarget = sanitizeRedirectPath(returnTo);
  if (!safeTarget) {
    return '/login';
  }
  return `/login?redirect=${encodeURIComponent(safeTarget)}`;
}

/** 判断路径是否属于认证与恢复页面 */
export function isAuthFlowPath(pathname: string): boolean {
  return (AUTH_FLOW_PATHS as readonly string[]).includes(pathname);
}
