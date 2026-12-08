/**
 * 路由重定向与纯多模态实验室集成测试
 *
 * 覆盖用例：TC05 (Covers US 10, 11)
 * 断言：
 * 1. middleware.ts 中站点根路径 / 请求重定向至 /chat；
 * 2. /labs 页面成功渲染 Agnes 文生图与智谱 CogVideoX 卡片。
 */

import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { middleware } from '../middleware';
import LabsPage from '../app/labs/page';

// 模拟布局容器，隔离与测试无关的鉴权与侧边栏逻辑
vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'app-layout' }, children),
}));

describe('TC05: 站点根路径重定向与纯多模态实验室', () => {
  it('断言 1: 中间件对站点根路径 / 的已登录请求统一重定向至 /chat', () => {
    const authRequest = new NextRequest('http://localhost/');
    authRequest.cookies.set('refresh_token', 'test-session-token');
    const authResponse = middleware(authRequest);

    expect(authResponse.status).toBe(307);
    expect(authResponse.headers.get('location')).toBe('http://localhost/chat');

    const guestRequest = new NextRequest('http://localhost/');
    const guestResponse = middleware(guestRequest);

    expect(guestResponse.status).toBe(307);
    expect(guestResponse.headers.get('location')).toBe('http://localhost/login');
  });

  it('断言 2: /labs 页面渲染 Agnes 与 CogVideoX 实验卡片', () => {
    render(React.createElement(LabsPage));

    expect(screen.getByText('多模态实验室')).toBeDefined();
    expect(screen.getByText(/Agnes 文生图与灵感绘图/i)).toBeDefined();
    expect(screen.getByText(/智谱 CogVideoX 视频生成/i)).toBeDefined();

  });
});
