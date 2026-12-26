import { afterEach, describe, expect, it, vi } from 'vitest';
import { callModel, streamModel, resolveModelConfig, ModelUpstreamError } from '../destiny-model-client';

const config = resolveModelConfig({ DEEPSEEK_MODEL: 'sk-secret-key' });

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const f of frames) controller.enqueue(encoder.encode(`data: ${f}\n\n`));
        controller.close();
      },
    })
  );
}

describe('DeepSeek /responses 调用协议', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('callModel 请求发往 /responses，携带 json_schema 与 low 推理强度，忽略 reasoning 项', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'completed',
          output: [
            { type: 'reasoning', content: [{ type: 'reasoning_text', text: '思考过程不应出现' }] },
            { type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] },
          ],
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        })
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await callModel({
      config,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
      ],
      maxTokens: 1000,
      temperature: 0.3,
      timeoutMs: 5000,
      json: { schema: { name: 'sample', schema: { type: 'object' } } },
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/responses');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('deepseek-flash');
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect(body.max_output_tokens).toBe(1000);
    expect(body.text.format).toEqual({ type: 'json_schema', name: 'sample', schema: { type: 'object' } });
    expect(body.input.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(result.text).toBe('{"ok":true}');
    expect(result.text).not.toContain('思考过程');
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  });

  it('未指定 schema 时 callModel 使用 json_object 且不发送 temperature', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }],
        })
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    await callModel({ config, messages: [{ role: 'user', content: 'hi' }], maxTokens: 50, timeoutMs: 5000 });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.format).toEqual({ type: 'json_object' });
    expect('temperature' in body).toBe(false);
  });

  it('streamModel 在 effort=none 时不发送 temperature 且推理强度为 none，逐帧产出正文与 usage', async () => {
    const frames = [
      JSON.stringify({ type: 'response.created' }),
      JSON.stringify({ type: 'response.reasoning_text.delta', delta: '隐藏思考' }),
      JSON.stringify({ type: 'response.output_text.delta', delta: '第一段' }),
      JSON.stringify({ type: 'response.output_text.delta', delta: '第二段' }),
      JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 } } }),
    ];
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(frames));
    vi.stubGlobal('fetch', fetchMock);

    const events = [];
    for await (const ev of streamModel({
      config,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 200,
      reasoningEffort: 'none',
      timeoutMs: 5000,
    })) {
      events.push(ev);
    }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.stream).toBe(true);
    expect(body.reasoning).toEqual({ effort: 'none' });
    expect('temperature' in body).toBe(false);

    const texts = events.filter((e) => e.type === 'text-delta').map((e) => (e as { text: string }).text);
    expect(texts).toEqual(['第一段', '第二段']);
    const done = events.find((e) => e.type === 'done');
    expect(done && 'usage' in done ? done.usage : null).toEqual({ promptTokens: 3, completionTokens: 4, totalTokens: 7 });
  });

  it('上游 401 映射为中文鉴权失败且不回显响应体与密钥，且不触发重试', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('invalid api key sk-secret-key', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      callModel({ config, messages: [{ role: 'user', content: 'hi' }], maxTokens: 50, timeoutMs: 5000 })
    ).rejects.toMatchObject({ message: '模型鉴权失败，请联系管理员检查密钥', status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ModelUpstreamError).toBeDefined();
  });
});

describe('callModel 截断兜底重试', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('带 schema 调用首次返回半截 JSON 时自动重试，第二次返回合法 JSON 则成功', async () => {
    const respond = (t: string) =>
      new Response(
        JSON.stringify({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: t }] }],
        })
      );
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond('{"overallAssessment":"半截'))
      .mockResolvedValueOnce(respond('{"overallAssessment":"完整"}'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await callModel({
      config,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1000,
      timeoutMs: 5000,
      json: { schema: { name: 't', schema: { type: 'object' } } },
    });
    expect(result.text).toBe('{"overallAssessment":"完整"}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('流内上游错误不透传原文（F2）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('response.failed 携带英文错误与 key 片段时，只产出中文兜底错误文案', async () => {
    const frames = [
      JSON.stringify({ type: 'response.output_text.delta', delta: '部分' }),
      JSON.stringify({ type: 'response.failed', response: { error: { type: 'server_error', message: 'upstream boom containing sk-secret-key' } } }),
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse(frames)));
    const events = [];
    for await (const ev of streamModel({ config, messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000 })) {
      events.push(ev);
    }
    const err = events.find((e) => e.type === 'error');
    expect(err).toBeDefined();
    expect((err as { error: string }).error).toBe('模型服务暂时不可用，请稍后重试');
    expect((err as { error: string }).error).not.toContain('boom');
    expect((err as { error: string }).error).not.toContain('sk-');
  });
});
