import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Worker 维护职责保留契约（ADR-0094 移除奇门分块消费后）', () => {
  const workerSrcDir = path.resolve(__dirname);

  it('奇门分块 Worker 源文件已物理删除，维护队列源码仍保留注册逻辑', () => {
    for (const removed of ['qimen-base.ts', 'qimen-section.ts', 'qimen-section-processor.ts']) {
      expect(fs.existsSync(path.join(workerSrcDir, removed)), `${removed} 不应存在`).toBe(false);
    }
    const maint = fs.readFileSync(path.join(workerSrcDir, 'maintenance.ts'), 'utf8');
    expect(maint).toContain("MAINTENANCE_QUEUE_NAME = 'maintenance'");
    expect(maint).toContain('registerMaintenanceSchedules');

    const indexSrc = fs.readFileSync(path.resolve(workerSrcDir, '../index.ts'), 'utf8');
    expect(indexSrc).not.toContain('qimen-base');
    expect(indexSrc).not.toContain('qimen-section');
    expect(indexSrc).toContain('reconcileBilling');
  });
});
