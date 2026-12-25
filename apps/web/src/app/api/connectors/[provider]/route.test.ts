import { describe, expect, it } from 'vitest';
import { PATCH } from './route';

describe('connectors/[provider] 路由模块导出', () => {
  it('导出 PATCH 处理函数', () => {
    expect(typeof PATCH).toBe('function');
  });
});
