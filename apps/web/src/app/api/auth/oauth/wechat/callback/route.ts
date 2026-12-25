import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@repo/logger';
import { prisma } from '@repo/db';
import {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  setRefreshTokenCookie,
  setAuthKindCookie,
  REFRESH_TOKEN_EXPIRES,
} from '@/lib/auth/jwt';
import { getWechatAccessToken, getWechatUserInfo } from '@/lib/auth/oauth';
import { generateOAuthUsername } from '@/lib/auth/oauth-username';
import { REGISTERED_FREE_TOKENS } from '@/lib/constants/quota';
import { buildRedirectUrl } from '@/lib/auth/origin';

const CLIENT_REDIRECT = '/destiny';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const code = searchParams.get('code');
    const state = searchParams.get('state');

    // 验证 state
    const cookieState = req.cookies.get('oauth_state')?.value;
    if (!state || !cookieState || state !== cookieState) {
      return Response.redirect(new URL(buildRedirectUrl(req, '/login?error=oauth_state_mismatch'), req.url));
    }

    if (!code) {
      return Response.redirect(new URL(buildRedirectUrl(req, '/login?error=no_code'), req.url));
    }

    // state 和 code 验证通过，清除 oauth_state cookie
    const jar = await cookies();
    jar.set('oauth_state', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth/oauth',
      maxAge: 0,
    });

    // code 换 access_token
    const tokenData = await getWechatAccessToken(code);

    // 获取用户信息
    const userInfo = await getWechatUserInfo(tokenData.access_token, tokenData.openid);

    const providerUserId = userInfo.unionid || userInfo.openid;

    // 查找或创建 OAuth 关联
    let oauthAccount = await prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: 'wechat',
          providerUserId,
        },
      },
      include: { user: true },
    });

    let user = oauthAccount?.user;

    // 已绑定账号被停用时拒绝签发会话（与账密登录行为对齐）
    if (user && user.status === 'disabled') {
      return Response.redirect(
        new URL(buildRedirectUrl(req, '/login?error=account_disabled'), req.url)
      );
    }

    if (!oauthAccount) {
      // 创建新用户和 OAuth 关联
      const username = await generateOAuthUsername('wechat', userInfo.nickname);

      user = await prisma.user.create({
        data: {
          username,
          name: userInfo.nickname,
          avatar: userInfo.headimgurl,
          tokens: REGISTERED_FREE_TOKENS,
          quotaAccount: {
            create: {
              grantedUnits: REGISTERED_FREE_TOKENS,
              availableUnits: REGISTERED_FREE_TOKENS,
            },
          },
          oauthAccounts: {
            create: {
              provider: 'wechat',
              providerUserId,
              accessToken: tokenData.access_token,
              refreshToken: tokenData.refresh_token,
              expiresAt: new Date(Date.now() + tokenData.expires_in * 1000),
            },
          },
        },
      });
    } else {
      // 更新 Token
      await prisma.oAuthAccount.update({
        where: { id: oauthAccount.id },
        data: {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: new Date(Date.now() + tokenData.expires_in * 1000),
        },
      });
    }

    const accessToken = signAccessToken(user!.id, user!.role);
    const refreshToken = generateRefreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRES * 1000);

    await prisma.refreshToken.create({
      // 库中只存摘要，明文仅存在于 httpOnly cookie
      data: { userId: user!.id, token: hashRefreshToken(refreshToken), expiresAt },
    });

    const redirectUrl = buildRedirectUrl(req, CLIENT_REDIRECT);
    await setRefreshTokenCookie(refreshToken, expiresAt);
    await setAuthKindCookie('user', expiresAt);

    return Response.redirect(new URL(redirectUrl, req.url));
  } catch (error) {
    logger.error('微信 OAuth 回调失败', error instanceof Error ? error : undefined);
    return Response.redirect(new URL(buildRedirectUrl(req, '/login?error=oauth_failed'), req.url));
  }
}
