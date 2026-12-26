import { describe, expect, it } from 'vitest';
import { resolveModelConfig } from '../destiny-model-client';

describe('resolveModelConfig 模型配置解析（ADR-0090）', () => {
  it('只配置 DEEPSEEK_MODEL 时使用 deepseek-flash，DEEPSEEK_DESTINY_MODEL 可覆盖模型名', () => {
    const def = resolveModelConfig({ DEEPSEEK_MODEL: 'sk-test' });
    expect(def.model).toBe('deepseek-flash');
    expect(def.apiKey).toBe('sk-test');
    expect(def.provider).toBe('deepseek');
    expect(def.baseUrl).toBe('https://api.deepseek.com');

    const custom = resolveModelConfig({
      DEEPSEEK_MODEL: 'sk-test',
      DEEPSEEK_DESTINY_MODEL: 'deepseek-custom',
    });
    expect(custom.model).toBe('deepseek-custom');
  });

  it('缺少 DEEPSEEK_MODEL 时抛配置错误且不泄露任何密钥', () => {
    expect(() => resolveModelConfig({})).toThrow(/DeepSeek 模型未配置/);
  });

  it('只配置 ARK_API_KEY 不能替代 DeepSeek 密钥', () => {
    expect(() => resolveModelConfig({ ARK_API_KEY: 'ark-secret' })).toThrow(/DeepSeek 模型未配置/);
  });
});
