import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
  ModelBrandIcon,
  resolveModelBrandProvider,
  getLobeIconUrl,
} from './model-brand-icon';
import { CHAT_MODEL_CATALOG } from '@/lib/constants/chat-models';

describe('ModelBrandIcon', () => {
  it('能正确映射全局所有 provider 与模型名到对应 Lobe Icons ID', () => {
    expect(resolveModelBrandProvider('volcengine')).toBe('doubao');
    expect(resolveModelBrandProvider('doubao')).toBe('doubao');
    expect(resolveModelBrandProvider('Doubao Pro')).toBe('doubao');
    expect(resolveModelBrandProvider('deepseek')).toBe('deepseek');
    expect(resolveModelBrandProvider('DeepSeek Flash')).toBe('deepseek');
    expect(resolveModelBrandProvider('xunfei')).toBe('spark');
    expect(resolveModelBrandProvider('xfyun')).toBe('spark');
    expect(resolveModelBrandProvider('Spark 4.0 Ultra')).toBe('spark');
    expect(resolveModelBrandProvider('讯飞星火')).toBe('spark');
    expect(resolveModelBrandProvider('generalv3.5')).toBe('spark');
    expect(resolveModelBrandProvider('4.0Ultra')).toBe('spark');
    expect(resolveModelBrandProvider(undefined)).toBe('doubao');
  });

  it('CHAT_MODEL_CATALOG 全部 6 个模型均能精确对应到各自品牌图标且不串图', () => {
    const expectedByProvider = {
      xunfei: 'spark',
      doubao: 'doubao',
      deepseek: 'deepseek',
    } as const;

    for (const item of CHAT_MODEL_CATALOG) {
      const { container, unmount } = render(
        <ModelBrandIcon provider={item.provider} modelName={item.label} size={15} />
      );
      const img = container.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('data-lobe-id')).toBe(expectedByProvider[item.provider]);
      expect(img?.getAttribute('src')).toBe(getLobeIconUrl(expectedByProvider[item.provider], 0));
      unmount();
    }
  });

  it('按 CDN 优先级加载并在连续失败后优雅降级到内置 SVG', () => {
    const { container } = render(<ModelBrandIcon modelName="DeepSeek Flash" size={22} alt="DeepSeek" />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(getLobeIconUrl('deepseek', 0));

    fireEvent.error(img!);
    expect(img?.getAttribute('src')).toBe(getLobeIconUrl('deepseek', 1));

    fireEvent.error(img!);
    expect(img?.getAttribute('src')).toBe(getLobeIconUrl('deepseek', 2));

    fireEvent.error(img!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-model-brand-fallback="deepseek"]')).not.toBeNull();
  });
});
