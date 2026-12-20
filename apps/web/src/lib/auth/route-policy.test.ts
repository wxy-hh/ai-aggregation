import { describe, expect, it } from 'vitest';
import {
  AUTH_FLOW_PATHS,
  DEFAULT_AUTH_LANDING_PATH,
  buildLoginRedirectPath,
  isAuthFlowPath,
  resolvePostAuthTarget,
  sanitizeRedirectPath,
} from './route-policy';

describe('route-policy 认证路由策略', () => {
  it('全站默认落地页统一收敛为 /chat', () => {
    expect(DEFAULT_AUTH_LANDING_PATH).toBe('/chat');
  });

  it('sanitizeRedirectPath 仅放行合法站内非认证非根路径，拦截开放重定向与死循环', () => {
    expect(sanitizeRedirectPath('/profile?tab=usage')).toBe('/profile?tab=usage');
    expect(sanitizeRedirectPath('/chat?new=true')).toBe('/chat?new=true');

    // 开放重定向防护
    expect(sanitizeRedirectPath('//evil.com')).toBeNull();
    expect(sanitizeRedirectPath('https://evil.com/phish')).toBeNull();
    expect(sanitizeRedirectPath('/\\evil.com')).toBeNull();
    expect(sanitizeRedirectPath('/profile\nLocation: http://evil.com')).toBeNull();

    // 避免回跳自身导致死循环
    for (const flowPath of AUTH_FLOW_PATHS) {
      expect(sanitizeRedirectPath(flowPath)).toBeNull();
      expect(sanitizeRedirectPath(`${flowPath}?foo=1`)).toBeNull();
    }
    expect(sanitizeRedirectPath('/')).toBeNull();
    expect(sanitizeRedirectPath('')).toBeNull();
    expect(sanitizeRedirectPath(null)).toBeNull();
  });

  it('resolvePostAuthTarget 存在合法回跳时优先回跳，否则落到 /chat', () => {
    expect(resolvePostAuthTarget('/knowledge')).toBe('/knowledge');
    expect(resolvePostAuthTarget('https://evil.com')).toBe('/chat');
    expect(resolvePostAuthTarget(undefined)).toBe('/chat');
  });

  it('buildLoginRedirectPath 安全编码 redirect 参数', () => {
    expect(buildLoginRedirectPath('/profile?tab=1')).toBe('/login?redirect=%2Fprofile%3Ftab%3D1');
    expect(buildLoginRedirectPath('/login')).toBe('/login');
    expect(buildLoginRedirectPath('//evil.com')).toBe('/login');
  });

  it('isAuthFlowPath 准确识别公开认证页面', () => {
    expect(isAuthFlowPath('/login')).toBe(true);
    expect(isAuthFlowPath('/register')).toBe(true);
    expect(isAuthFlowPath('/forgot-password')).toBe(true);
    expect(isAuthFlowPath('/reset-password')).toBe(true);
    expect(isAuthFlowPath('/chat')).toBe(false);
  });
});
