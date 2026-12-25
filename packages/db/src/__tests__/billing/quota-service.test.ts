import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  claimQuotaReservation: vi.fn(),
  getQuotaReservation: vi.fn(),
  reconcilePendingQuota: vi.fn(),
  settleQuota: vi.fn(),
  reserveQuota: vi.fn(),
  reserveQuotaBatch: vi.fn(),
  recordAiUsage: vi.fn(),
}));

vi.mock('../../quota-ledger', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...mocks,
}));

vi.mock('../../ai-usage', () => ({
  recordAiUsage: mocks.recordAiUsage,
}));

import { useExistingAiQuota } from '../../billing/quota-service';

describe('配额服务执行权守卫（纯命理保留能力）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('文本或命理请求必须原子领取执行权后才能调用供应商', async () => {
    mocks.getQuotaReservation.mockResolvedValue({ id: 'res_1', requestId: 'req_1', status: 'reserved', executionState: 'ready' });
    mocks.claimQuotaReservation.mockResolvedValue({ claimed: true, reservation: { id: 'res_1' } });
    await useExistingAiQuota({ userId: 'user_1', reservationId: 'res_1', requestId: 'req_1' });
    expect(mocks.claimQuotaReservation).toHaveBeenCalled();
  });

  it('同一请求已在执行时拒绝再次调用供应商', async () => {
    mocks.getQuotaReservation.mockResolvedValue({ id: 'res_1', status: 'reserved', executionState: 'processing' });
    mocks.claimQuotaReservation.mockResolvedValue({ claimed: false });
    await expect(
      useExistingAiQuota({ userId: 'user_1', reservationId: 'res_1', requestId: 'req_1' })
    ).rejects.toThrow();
  });
});
