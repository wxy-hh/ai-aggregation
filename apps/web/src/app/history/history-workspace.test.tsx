import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HistoryWorkspace from './history-workspace';
import { useHistoryStore } from '@/stores/history-store';
import type { HistoryItem } from '@/types/history';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => {
    const q = useHistoryStore.getState().filter.search ?? '';
    return new URLSearchParams(q ? { q } : {});
  },
}));

vi.mock('@/components/auth/auth-guard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('/history 命理档案库（US-5）', () => {
  beforeEach(() => {
    useHistoryStore.setState({
      isInitialized: true,
      isLoading: false,
      filter: { type: 'all' },
      items: [
        {
          id: 'b1',
          type: 'destiny',
          subType: 'bazi',
          title: '小明的八字命理报告',
          preview: '命局五行均衡',
          coreTone: '木火通明',
          date: '2026-12-25',
          createdAt: '2026-12-25T00:00:00.000Z',
          updatedAt: '2026-12-25T00:00:00.000Z',
          model: 'doubao',
          formData: { name: '小明' },
          reportData: {},
          profileSummary: { name: '小明', gender: '男', birthDate: '1995-06-01' },
        } as unknown as HistoryItem,
      ],
    });
  });

  it('只展示命理分类标签与命理卡片，不显示对话/语音/视频/智能体标签', () => {
    render(<HistoryWorkspace />);
    expect(screen.getByText('命理档案库')).toBeInTheDocument();
    expect(screen.getByText('命局五行均衡')).toBeInTheDocument();
    expect(screen.getByText('木火通明')).toBeInTheDocument();
    expect(document.querySelectorAll('.bg-blue-600').length).toBe(1);
    expect(screen.getByLabelText('命理档案：小明的八字命理报告')).toHaveAttribute('data-history-id', 'b1');
    expect(screen.queryByText('智能体')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /语音/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /图片/ })).not.toBeInTheDocument();
  });

  it('点击删除确认后只删除本地 history-store 中的档案', () => {
    const deleteSpy = vi.spyOn(useHistoryStore.getState(), 'deleteItem');
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByLabelText('删除记录'));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(deleteSpy).toHaveBeenCalledWith('b1');
  });

  it('术数标签切换时按 subType 过滤，搜索标题命中同样展示档案', () => {
    useHistoryStore.getState().addItem({
      id: 'q2',
      type: 'destiny',
      subType: 'qimen',
      title: '测合作奇门局',
      preview: '三奇六仪得位',
      coreTone: '天辅',
      date: '刚刚',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      model: 'doubao',
      formData: {},
      reportData: {},
    } as HistoryItem);
    render(<HistoryWorkspace />);
    const qimenBtn = screen.getByRole('button', { name: '奇门' });
    fireEvent.click(qimenBtn);
    expect(qimenBtn.className).toContain('text-white');
    expect(screen.getByRole('button', { name: '全部' }).className).not.toContain('text-white');
    expect(screen.getByText('三奇六仪得位')).toBeInTheDocument();
    expect(screen.queryByText('命局五行均衡')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    fireEvent.change(screen.getByLabelText('搜索命理档案'), { target: { value: '测合作' } });
    expect(screen.getByText('三奇六仪得位')).toBeInTheDocument();
    expect(screen.queryByText('命局五行均衡')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('搜索命理档案'), { target: { value: '不存在关键词xyz' } });
    expect(screen.queryByText('三奇六仪得位')).not.toBeInTheDocument();
    expect(screen.getByText(/没有找到与/)).toBeInTheDocument();
  });
});

