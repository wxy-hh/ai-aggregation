import { describe, expect, it } from 'vitest';
import { resolveModelConfig } from '../destiny-model-client';

describe('resolveModelConfig 模型配置解析', () => {
  it('DeepSeek 默认使用 deepseek-v4-flash，显式设置 DEEPSEEK_DESTINY_MODEL 时优先使用配置值', () => {
    const def = resolveModelConfig('deepseek', { DEEPSEEK_MODEL: 'sk-test' });
    expect(def.model).toBe('deepseek-v4-flash');
    expect(def.apiKey).toBe('sk-test');

    const custom = resolveModelConfig('deepseek', { DEEPSEEK_MODEL: 'sk-test', DEEPSEEK_DESTINY_MODEL: 'deepseek-chat' });
    expect(custom.model).toBe('deepseek-chat');
  });

  it('豆包默认使用 ARK_DESTINY_MODEL，未配置回退默认模型', () => {
    const custom = resolveModelConfig('doubao', { ARK_API_KEY: 'ark-test', ARK_DESTINY_MODEL: 'doubao-seed-evolving' });
    expect(custom.model).toBe('doubao-seed-evolving');
    expect(custom.apiKey).toBe('ark-test');
  });
});
