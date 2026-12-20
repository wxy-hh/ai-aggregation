import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 部分模拟 bullmq，桩化 Worker 实例化过程以避免真实的 Redis 连接
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  return {
    ...actual,
    // BullMQ Worker 构造签名为 (queueName, processor, opts)，opts 位于第三位
    Worker: vi.fn().mockImplementation(function (
      name: string,
      _processor: unknown,
      opts?: unknown
    ) {
      // 记录构造选项：用于断言所有 Worker 均未开启 autorun
      return { name, opts, close: vi.fn().mockResolvedValue(undefined) };
    }),
  };
});

import { activeWorkers } from '../index';

describe('Worker 注册中心与瘦身验收 (TC06)', () => {
  it('TC06-1: 导出的启动 Workers 列表中不包含 stt、ppt、image 实例', () => {
    const queueNames = activeWorkers.map((w) => w.name);
    expect(queueNames).not.toContain('stt');
    expect(queueNames).not.toContain('ppt');
    expect(queueNames).not.toContain('image');
  });

  it('TC06-2: Workers 列表中包含且仅包含 4 个真实消费 Worker', () => {
    const queueNames = activeWorkers.map((w) => w.name);
    expect(activeWorkers).toHaveLength(4);
    expect(queueNames).toEqual(
      expect.arrayContaining(['rag-index', 'memory-index', 'maintenance', 'channel-briefing'])
    );
  });

  it('TC06-3: apps/worker/package.json 已彻底移除 pptxgenjs 依赖声明', () => {
    const pkgPath = path.resolve(__dirname, '../../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    expect(pkg.dependencies).not.toHaveProperty('pptxgenjs');
  });

  it('TC06-4: 所有启动 Worker 均关闭 autorun，避免构造期自动 run 破坏启动序列', () => {
    // autorun 为 true 时 Worker 构造即 run()，isRunning() 恒为 true，
    // 会命中 index.ts 的「先关闭再 run」热重载分支并在已关闭连接上二次 run，
    // 抛出未监听的 error 事件导致 Worker 进程崩溃、飞书长连接无从建立。
    const offenders = activeWorkers
      .filter((w) => (w as unknown as { opts?: { autorun?: boolean } }).opts?.autorun !== false)
      .map((w) => w.name);
    expect(offenders).toEqual([]);
  });
});
