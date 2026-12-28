/**
 * sse.test.ts —— 共享 SSE 帧切分纯函数测试（ADR-0095 D7）
 *
 * `takeSseFrames` 是全仓唯一的 SSE 分帧工具（从原 chart-request.ts 平移，兼容 LF 与 CRLF）：
 * 只切出完整帧（以空行结尾），末尾未闭合残段通过 `rest` 交回调用方与下一块拼接。
 */
import { describe, expect, it } from 'vitest';
import { SSE_HEADERS, createSseResponse, encodeSseEvent, takeSseFrames } from './sse';

describe('takeSseFrames（SSE 帧切分纯函数）', () => {
  it('切出多个完整帧并保留末尾未闭合残段', () => {
    const input = 'data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c":3';
    const out = takeSseFrames(input);
    expect(out.frames).toEqual(['data: {"a":1}', 'data: {"b":2}']);
    expect(out.rest).toBe('data: {"c":3');
  });

  it('兼容 CRLF 空行分帧，跨 chunk 拼接不丢帧', () => {
    const first = takeSseFrames('data: {"x":1}\r\n\r\ndata: {"y"');
    expect(first.frames).toEqual(['data: {"x":1}']);
    expect(first.rest).toBe('data: {"y"');
    const second = takeSseFrames(first.rest + ':2}\r\n\r\n');
    expect(second.frames).toEqual(['data: {"y":2}']);
    expect(second.rest).toBe('');
  });

  it('无完整帧时 frames 为空且原样返回残段；空字符串返回空', () => {
    expect(takeSseFrames('data: partial')).toEqual({ frames: [], rest: 'data: partial' });
    expect(takeSseFrames('')).toEqual({ frames: [], rest: '' });
  });

  it('原有编码与响应头导出保持可用', () => {
    expect(SSE_HEADERS['Content-Type']).toContain('text/event-stream');
    expect(new TextDecoder().decode(encodeSseEvent({ type: 'x', v: 1 }))).toBe('data: {"type":"x","v":1}\n\n');
    const res = createSseResponse(new ReadableStream());
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
  });
});
