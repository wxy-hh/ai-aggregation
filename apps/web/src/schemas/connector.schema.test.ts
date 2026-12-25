import { describe, expect, it } from 'vitest';
import { connectorActionSchema, connectorProviderParamSchema } from './connector.schema';

describe('connector.schema 契约', () => {
  it('接受合法 provider 与 action，拒绝额外字段或非法值', () => {
    expect(connectorProviderParamSchema.safeParse('feishu_docs').success).toBe(true);
    expect(connectorProviderParamSchema.safeParse('yuque').success).toBe(false);
    expect(connectorActionSchema.safeParse({ action: 'enable' }).success).toBe(true);
    expect(connectorActionSchema.safeParse({ action: 'enable', extra: 1 }).success).toBe(false);
    expect(connectorActionSchema.safeParse({ action: 'delete' }).success).toBe(false);
  });
});
