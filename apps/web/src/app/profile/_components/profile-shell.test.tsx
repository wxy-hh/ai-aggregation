import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileShell } from './profile-shell';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/lib/api/auth', () => ({ authApi: { getMe: vi.fn(async () => ({ user: { id: 'u1', username: 'tester', name: '测试命理师', role: 'user' } })) } }));
vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: { user: { id: 'u1', username: 'tester', name: '测试命理师', role: 'user' } } }) })) }));
vi.mock('@/lib/api/profile', () => ({
  fetchProfileUsageSummary: vi.fn(async () => ({
    tokenRemaining: 20000,
    quota: { availableUnits: 20000, settledUnits: 0, grantedUnits: 20000 },
    totalTokens: 500,
    features: [
      { feature: 'destiny', label: 'AI 命理大师', totalTokens: 500, audioSeconds: 0, taskCount: 1, percent: 100, sourceKind: 'tokens' },
    ],
    items: [],
  })),
  updateProfile: vi.fn(),
  deleteAccount: vi.fn(),
  uploadAvatar: vi.fn(),
  bindEmail: vi.fn(),
}));

vi.mock('@/stores/auth-store', () => {
  const state = {
    user: { id: 'u1', username: 'tester', name: '测试命理师', email: null, role: 'user', createdAt: '2026-01-01' },
    accessToken: 'token',
    status: 'ready',
    logout: vi.fn(), fetchUser: vi.fn(() => {}),
  };
  const hook = (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state);
  hook.getState = () => state;
  return { useAuthStore: hook };
});

describe('个人中心纯命理化（US-7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('不渲染 Webhook 工具与对话记忆卡片，也不显示语音/图像/视频统计指标', async () => {
    render(<ProfileShell />);
    expect(screen.queryByText(/Webhook/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/自定义工具/)).not.toBeInTheDocument();
    expect(screen.queryByText(/会话记忆检索/)).not.toBeInTheDocument();
    expect(screen.queryByText('语音转写时长')).not.toBeInTheDocument();
    expect(screen.queryByText('图片生成任务')).not.toBeInTheDocument();
    expect(screen.queryByText('视频生成任务')).not.toBeInTheDocument();
    expect(screen.getByText('邮箱绑定')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('AI 命理大师')).toBeInTheDocument());
    expect(document.querySelector('.bg-amber-500\\/10')).not.toBeNull();
  });
});
