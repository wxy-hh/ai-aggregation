// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from './middleware';

function requestWithSession(pathname: string, headers?: Record<string, string>) {
  return new NextRequest(`http://localhost${pathname}`, {
    headers: { cookie: 'refresh_token=test-session-cookie', ...headers },
  });
}

describe('认证页与受保护页路由门禁契约', () => {
  it('带 Cookie 的认证页直接放行', () => {
    for (const pathname of ['/login', '/register', '/forgot-password', '/reset-password']) {
      const response = middleware(requestWithSession(pathname));

      expect(response.status).toBe(200);
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('无 Cookie 的 /home 拦截并携回跳意图重定向到 /login', () => {
    const response = middleware(new NextRequest('http://localhost/home'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost/login?redirect=%2Fhome');
  });

  it('无 Cookie 的 /tools 拦截到登录页并携带回跳意图', () => {
    const response = middleware(new NextRequest('http://localhost/tools'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost/login?redirect=%2Ftools');
  });

  it('Docker 内部监听地址 0.0.0.0:3000 下优先使用外部转发 Host 与 Proto 构造重定向 URL', () => {
    const req = new NextRequest('http://0.0.0.0:3000/profile?tab=usage', {
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'www.chunfen.ink',
      },
    });

    const response = middleware(req);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://www.chunfen.ink/login?redirect=%2Fprofile%3Ftab%3Dusage'
    );
  });

  it('带 Cookie 的 /tools 直接放行', () => {
    const response = middleware(requestWithSession('/tools'));

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });
});
