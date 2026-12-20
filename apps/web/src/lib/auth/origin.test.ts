// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { buildRedirectUrl, getOriginFromRequest } from './origin';

const ORIGINAL_APP_URL = process.env.NEXT_PUBLIC_APP_URL;

describe('getOriginFromRequest & buildRedirectUrl', () => {
  afterEach(() => {
    if (ORIGINAL_APP_URL === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = ORIGINAL_APP_URL;
    }
  });

  it('本地 localhost 请求缺少 x-forwarded-proto 时保持 http://，不再强拼 https://', () => {
    const req = new NextRequest('http://localhost:3030/api/auth/oauth/qq/callback', {
      headers: { host: 'localhost:3030' },
    });

    expect(getOriginFromRequest(req)).toBe('http://localhost:3030');
    expect(buildRedirectUrl(req, '/chat')).toBe('http://localhost:3030/chat');
  });

  it('内网 IP 缺少 x-forwarded-proto 时保持 http://', () => {
    const req = new NextRequest('http://192.168.1.20:3000/login', {
      headers: { host: '192.168.1.20:3000' },
    });

    expect(getOriginFromRequest(req)).toBe('http://192.168.1.20:3000');
  });

  it('生产反代存在 x-forwarded-proto 与 x-forwarded-host 时优先采用，即使内部监听 0.0.0.0:3000', () => {
    const req = new NextRequest('http://0.0.0.0:3000/api/auth/oauth/wechat/callback', {
      headers: {
        'x-forwarded-proto': 'https, http',
        'x-forwarded-host': 'www.chunfen.ink, internal.proxy',
      },
    });

    expect(getOriginFromRequest(req)).toBe('https://www.chunfen.ink');
    expect(buildRedirectUrl(req, '/chat')).toBe('https://www.chunfen.ink/chat');
  });

  it('公网 host 缺少 x-forwarded-proto 时默认推导为 https://', () => {
    const req = new NextRequest('http://0.0.0.0:3000/login', {
      headers: { host: 'app.example.com' },
    });

    expect(getOriginFromRequest(req)).toBe('https://app.example.com');
  });

  it('仅内部监听地址且无转发头时回退到 NEXT_PUBLIC_APP_URL', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://www.chunfen.ink/';
    const req = new NextRequest('http://0.0.0.0:3000/login');

    expect(getOriginFromRequest(req)).toBe('https://www.chunfen.ink');
  });

  it('显式 x-forwarded-proto 优先级高于主机名默认协议，且完整协议 x-forwarded-host 直接归一化', () => {
    const httpPublicReq = new NextRequest('https://0.0.0.0:3000/login', {
      headers: { 'x-forwarded-proto': 'http', host: 'app.example.com' },
    });
    expect(getOriginFromRequest(httpPublicReq)).toBe('http://app.example.com');

    const httpsLocalReq = new NextRequest('http://localhost:3030/login', {
      headers: { 'x-forwarded-proto': 'https', host: 'localhost:3030' },
    });
    expect(getOriginFromRequest(httpsLocalReq)).toBe('https://localhost:3030');

    const fullProxyHostReq = new NextRequest('http://0.0.0.0:3000/login', {
      headers: { 'x-forwarded-host': 'https://proxy.example.com/' },
    });
    expect(getOriginFromRequest(fullProxyHostReq)).toBe('https://proxy.example.com');

    const fullLocalHostReq = new NextRequest('http://0.0.0.0:3000/login', {
      headers: { 'x-forwarded-host': 'http://localhost:3030/' },
    });
    expect(getOriginFromRequest(fullLocalHostReq)).toBe('http://localhost:3030');

    // origin: 'null' 必须被忽略并回退到配置，有效 origin 头无 host 时归一化返回
    process.env.NEXT_PUBLIC_APP_URL = 'https://www.chunfen.ink';
    const nullOriginReq = new NextRequest('http://0.0.0.0:3000/login', {
      headers: { origin: 'null' },
    });
    expect(getOriginFromRequest(nullOriginReq)).toBe('https://www.chunfen.ink');

    const validOriginReq = new NextRequest('http://0.0.0.0:3000/login', {
      headers: { origin: 'https://client.example.com/' },
    });
    expect(getOriginFromRequest(validOriginReq)).toBe('https://client.example.com');
  });
});
