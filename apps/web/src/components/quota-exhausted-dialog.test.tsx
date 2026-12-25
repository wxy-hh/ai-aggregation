import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { QuotaExhaustedDialog } from './quota-exhausted-dialog';
import { dispatchQuotaExhausted } from '@/lib/api/quota-events';

describe('QuotaExhaustedDialog 命理额度提示', () => {
  afterEach(() => cleanup());

  it('展示命理额度不足文案，不出现 Agent/图片视频等已下线业务字样', () => {
    render(<QuotaExhaustedDialog />);
    act(() => { dispatchQuotaExhausted(); });
    expect(screen.getByText('命理额度不足')).toBeInTheDocument();
    expect(screen.getByText(/当前命理额度不足/)).toBeInTheDocument();
    expect(screen.queryByText(/Agent/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/语音/)).not.toBeInTheDocument();
  });
});
