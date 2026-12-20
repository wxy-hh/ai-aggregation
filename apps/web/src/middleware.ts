import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  DEFAULT_AUTH_LANDING_PATH,
  buildLoginRedirectPath,
  isAuthFlowPath,
} from '@/lib/auth/route-policy';
import { buildRedirectUrl } from '@/lib/auth/origin';

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  const hasToken = !!req.cookies.get('refresh_token')?.value;

  // 1. API 路由认证由各 handler 内部用请求鉴权深模块自行处理，中间件不拦截
  if (pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  // 2. 根路径访问处理：统一收敛至默认落地页（/chat）或登录页
  if (pathname === '/') {
    const targetPath = hasToken ? DEFAULT_AUTH_LANDING_PATH : '/login';
    return NextResponse.redirect(new URL(buildRedirectUrl(req, targetPath), req.url));
  }

  // 3. 认证页始终放行：Cookie 存在不等于会话有效，登录页由客户端真实引导结果决定去向
  if (isAuthFlowPath(pathname)) {
    return NextResponse.next();
  }

  // 4. 未登录访客访问任何受保护业务页面，拦截并重定向到登录页（携带来源路径意图回跳）
  if (!hasToken) {
    const loginPath = buildLoginRedirectPath(`${pathname}${search}`);
    return NextResponse.redirect(new URL(buildRedirectUrl(req, loginPath), req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.svg).*)',
  ],
};
