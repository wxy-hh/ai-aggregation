import { describe, expect, it, vi } from 'vitest';
import { analyzeImageWithVision } from '../vision';

describe('VisionPreprocessingLayer 视觉理解适配器', () => {
  it('默认使用 siliconflow 解析 JSON 输出并拼装 Markdown', async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.siliconflow.cn/v1/chat/completions');
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('Qwen/Qwen2.5-VL-72B-Instruct');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"summary":"蓝白渐变极简发布会主视觉海报","styleTags":["极简风","冷色调"],"ocrText":"Q3 新品发布会"}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const res = await analyzeImageWithVision(
      {
        imageBuffer: Buffer.from('fake-png-bytes'),
        mimeType: 'image/png',
        fileName: 'poster.png',
      },
      {
        fetchFn: mockFetch as unknown as typeof fetch,
        env: { SILICONFLOW_API_KEY: 'sf-test-key' } as unknown as NodeJS.ProcessEnv,
      }
    );

    expect(res.provider).toBe('siliconflow');
    expect(res.summary).toContain('蓝白渐变');
    expect(res.styleTags).toEqual(['极简风', '冷色调']);
    expect(res.ocrText).toBe('Q3 新品发布会');
    expect(res.markdown).toContain('## 图中文字（OCR）');
    expect(res.markdown).toContain('Q3 新品发布会');
  });

  it('缺少对应供应商密钥时明确中文报错', async () => {
    await expect(
      analyzeImageWithVision(
        { imageBuffer: Buffer.from('abc') },
        {
          env: { VISION_PROVIDER: 'doubao' } as unknown as NodeJS.ProcessEnv,
          fetchFn: vi.fn() as unknown as typeof fetch,
        }
      )
    ).rejects.toThrow('ARK_API_KEY');
  });
});
