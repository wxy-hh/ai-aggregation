import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { logger } from '@repo/logger';
import { prisma } from '@repo/db';
import { ApiError } from '@/lib/api/responses';
import { REGISTERED_FREE_TOKENS } from '@/lib/constants/quota';
import { buildRedirectUrl } from '@/lib/auth/origin';
import { resolvePostAuthTarget, sanitizeRedirectPath } from '@/lib/auth/route-policy';
import { issueUserSession } from '@/lib/auth/session';
import {
  buildFallbackOAuthUsername,
  generateOAuthUsername,
} from '@/lib/auth/oauth-username';
import {
  generateOAuthState,
  getQQAccessToken,
  getQQAuthUrl,
  getQQOpenId,
  getQQUserInfo,
  getWechatAccessToken,
  getWechatAuthUrl,
  getWechatUserInfo,
} from '@/lib/auth/oauth';

export type OAuthProviderId = 'qq' | 'wechat';

export interface OAuthNormalizedProfile {
  providerUserId: string;
  nickname: string;
  avatar: string | null;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

export interface OAuthProviderAdapter {
  provider: OAuthProviderId;
  displayName: string;
  notConfiguredMessage: string;
  getAuthUrl: (state: string) => string;
  fetchProfile: (code: string) => Promise<OAuthNormalizedProfile>;
}

interface StoredOAuthState {
  state: string;
  redirect: string | null;
}

const STATE_COOKIE_MAX_AGE_SECONDS = 600;
const MAX_USERNAME_CONFLICT_RETRIES = 3;

function getStateCookieName(provider: OAuthProviderId): string {
  return `oauth_state_${provider}`;
}

function encodeStateCookie(payload: StoredOAuthState): string {
  return JSON.stringify(payload);
}

function decodeStateCookie(raw: string | undefined): StoredOAuthState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredOAuthState>;
    if (typeof parsed.state !== 'string') {
      return null;
    }
    return {
      state: parsed.state,
      redirect: sanitizeRedirectPath(parsed.redirect),
    };
  } catch {
    return null;
  }
}

async function clearProviderStateCookie(provider: OAuthProviderId): Promise<void> {
  const jar = await cookies();
  jar.set(getStateCookieName(provider), '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/auth/oauth',
    maxAge: 0,
  });
}

function isUsernameUniqueConflict(error: unknown): boolean {
  const err = error as { code?: string; meta?: { target?: unknown } };
  if (err?.code !== 'P2002') return false;
  const target = err.meta?.target;
  if (Array.isArray(target)) return target.includes('username');
  if (typeof target === 'string') return target.includes('username');
  return true;
}

/** QQ 互联轻适配器 */
export const qqOAuthAdapter: OAuthProviderAdapter = {
  provider: 'qq',
  displayName: 'QQ',
  notConfiguredMessage: 'QQ OAuth 未配置',
  getAuthUrl: (state) => getQQAuthUrl(state),
  async fetchProfile(code) {
    const tokenData = await getQQAccessToken(code);
    const openId = await getQQOpenId(tokenData.access_token);
    const userInfo = await getQQUserInfo(tokenData.access_token, openId);

    const rawAvatar = [
      userInfo.figureurl_qq_2,
      userInfo.figureurl_qq_1,
      userInfo.figureurl_2,
      userInfo.figureurl_1,
    ].find(Boolean);
    const avatar = rawAvatar ? rawAvatar.replace(/^http:\/\//, 'https://') : null;
    const expiresInSeconds = Number(tokenData.expires_in) || 7_776_000;

    return {
      providerUserId: openId,
      nickname: userInfo.nickname,
      avatar,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || '',
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
    };
  },
};

/** 微信扫码轻适配器 */
export const wechatOAuthAdapter: OAuthProviderAdapter = {
  provider: 'wechat',
  displayName: '微信',
  notConfiguredMessage: '微信 OAuth 未配置',
  getAuthUrl: (state) => getWechatAuthUrl(state),
  async fetchProfile(code) {
    const tokenData = await getWechatAccessToken(code);
    const userInfo = await getWechatUserInfo(tokenData.access_token, tokenData.openid);
    const expiresInSeconds = Number(tokenData.expires_in) || 7_200;

    return {
      providerUserId: userInfo.unionid || userInfo.openid,
      nickname: userInfo.nickname,
      avatar: userInfo.headimgurl || null,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || '',
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
    };
  },
};

/**
 * 发起第三方 OAuth 授权重定向（生成渠道隔离 state 并保留安全回跳意图）。
 */
export async function startOAuthAuthorization(
  req: NextRequest,
  adapter: OAuthProviderAdapter
): Promise<Response> {
  try {
    const state = generateOAuthState();
    const url = adapter.getAuthUrl(state);
    const redirect = sanitizeRedirectPath(req.nextUrl.searchParams.get('redirect'));

    const jar = await cookies();
    jar.set(
      getStateCookieName(adapter.provider),
      encodeStateCookie({ state, redirect }),
      {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/auth/oauth',
        maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
      }
    );

    return Response.redirect(new URL(url));
  } catch (error) {
    if (error instanceof Error && error.message === adapter.notConfiguredMessage) {
      return ApiError.serviceUnavailable();
    }
    logger.error(`${adapter.displayName} OAuth 入口失败`, error instanceof Error ? error : undefined);
    return ApiError.internalError('OAuth 请求失败');
  }
}

async function provisionOAuthUser(
  adapter: OAuthProviderAdapter,
  profile: OAuthNormalizedProfile
) {
  let candidateUsername = await generateOAuthUsername(adapter.provider, profile.nickname);

  for (let attempt = 0; attempt <= MAX_USERNAME_CONFLICT_RETRIES; attempt++) {
    try {
      return await prisma.user.create({
        data: {
          username: candidateUsername,
          name: profile.nickname,
          avatar: profile.avatar,
          tokens: REGISTERED_FREE_TOKENS,
          quotaAccount: {
            create: {
              grantedUnits: REGISTERED_FREE_TOKENS,
              availableUnits: REGISTERED_FREE_TOKENS,
            },
          },
          oauthAccounts: {
            create: {
              provider: adapter.provider,
              providerUserId: profile.providerUserId,
              accessToken: profile.accessToken,
              refreshToken: profile.refreshToken,
              expiresAt: profile.expiresAt,
            },
          },
        },
      });
    } catch (error) {
      if (isUsernameUniqueConflict(error) && attempt < MAX_USERNAME_CONFLICT_RETRIES) {
        candidateUsername = buildFallbackOAuthUsername(adapter.provider, profile.nickname);
        continue;
      }
      throw error;
    }
  }

  throw new Error('静默建号重试耗尽');
}

function redirectToLoginError(req: NextRequest, errorCode: string): Response {
  return Response.redirect(
    new URL(buildRedirectUrl(req, `/login?error=${encodeURIComponent(errorCode)}`), req.url)
  );
}

/**
 * 统一第三方 OAuth 回调编排（全端标准 HTTP 302 重定向，遵循 ADR-0091）。
 */
export async function completeOAuthCallback(
  req: NextRequest,
  adapter: OAuthProviderAdapter
): Promise<Response> {
  const cookieName = getStateCookieName(adapter.provider);

  try {
    const { searchParams } = req.nextUrl;
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const stored = decodeStateCookie(req.cookies.get(cookieName)?.value);

    // 无论校验成功与否，回调到达后立刻清除本次 state cookie
    await clearProviderStateCookie(adapter.provider);

    if (!state || !stored || state !== stored.state) {
      return redirectToLoginError(req, 'oauth_state_mismatch');
    }

    if (!code) {
      return redirectToLoginError(req, 'no_code');
    }

    const profile = await adapter.fetchProfile(code);

    const oauthAccount = await prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: adapter.provider,
          providerUserId: profile.providerUserId,
        },
      },
      include: { user: true },
    });

    let user = oauthAccount?.user;

    // 已绑定账号被停用时拒绝签发会话
    if (user && user.status === 'disabled') {
      return redirectToLoginError(req, 'account_disabled');
    }

    if (!oauthAccount) {
      user = await provisionOAuthUser(adapter, profile);
    } else {
      await prisma.oAuthAccount.update({
        where: { id: oauthAccount.id },
        data: {
          accessToken: profile.accessToken,
          refreshToken: profile.refreshToken,
          expiresAt: profile.expiresAt,
        },
      });
    }

    await issueUserSession(user!.id, user!.role);

    const targetPath = resolvePostAuthTarget(stored.redirect);
    return Response.redirect(new URL(buildRedirectUrl(req, targetPath), req.url));
  } catch (error) {
    try {
      await clearProviderStateCookie(adapter.provider);
    } catch {
      // 忽略异常分支清理 cookie 失败
    }
    logger.error(`${adapter.displayName} OAuth 回调失败`, error instanceof Error ? error : undefined);
    return redirectToLoginError(req, 'oauth_failed');
  }
}
