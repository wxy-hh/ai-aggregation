import type { NextRequest } from 'next/server';

const PRIVATE_OR_LOCAL_HOST_REGEX =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i;

const UNSPECIFIED_LISTEN_HOST_REGEX = /^(0\.0\.0\.0|\[::\]|::)(:\d+)?$/;

function firstHeaderToken(value: string | null): string | null {
  if (!value) return null;
  const first = value.split(',')[0]?.trim();
  return first || null;
}

function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function resolveProtoForHost(req: NextRequest, host: string): 'http' | 'https' {
  const forwardedProto = firstHeaderToken(req.headers.get('x-forwarded-proto'))?.toLowerCase();
  if (forwardedProto === 'http' || forwardedProto === 'https') {
    return forwardedProto;
  }

  // 本地与内网地址在缺少显式协议头时默认 http，公网域名默认 https
  return PRIVATE_OR_LOCAL_HOST_REGEX.test(host) ? 'http' : 'https';
}

/**
 * 从请求上下文安全推导外部可访问的 Origin。
 *
 * 优先级：
 * 1. `x-forwarded-host` / `host` 请求头（结合 `x-forwarded-proto` 与本地主机识别，避免本地 HTTP 被强拼为 https://）
 * 2. `origin` 请求头（浏览器跨源或表单请求会携带）
 * 3. `NEXT_PUBLIC_APP_URL` 环境变量
 * 4. `req.nextUrl.origin`（屏蔽 Docker 内部监听地址 0.0.0.0 / [::]）
 */
export function getOriginFromRequest(req: NextRequest): string {
  const forwardedHost = firstHeaderToken(req.headers.get('x-forwarded-host'));
  const rawHost = forwardedHost || firstHeaderToken(req.headers.get('host'));

  if (rawHost && !UNSPECIFIED_LISTEN_HOST_REGEX.test(rawHost)) {
    if (rawHost.startsWith('http://') || rawHost.startsWith('https://')) {
      return normalizeOrigin(rawHost);
    }
    const proto = resolveProtoForHost(req, rawHost);
    return `${proto}://${rawHost}`;
  }

  const originHeader = firstHeaderToken(req.headers.get('origin'));
  if (originHeader && originHeader !== 'null') {
    return normalizeOrigin(originHeader);
  }

  const envUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (envUrl) {
    return normalizeOrigin(envUrl);
  }

  const nextUrlOrigin = req.nextUrl?.origin;
  const nextUrlHost = req.nextUrl?.host;
  if (nextUrlOrigin && nextUrlOrigin !== 'null' && (!nextUrlHost || !UNSPECIFIED_LISTEN_HOST_REGEX.test(nextUrlHost))) {
    return normalizeOrigin(nextUrlOrigin);
  }

  return '';
}

/**
 * 构建完整重定向 URL；无法推导有效 Origin 时回退为相对路径。
 */
export function buildRedirectUrl(req: NextRequest, path: string): string {
  const origin = getOriginFromRequest(req);
  if (origin) {
    return `${origin}${path}`;
  }
  return path;
}
