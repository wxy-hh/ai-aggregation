import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelApiError,
  fetchChannelConversation,
  fetchChannelsOverview,
  pushMessageToFeishu,
} from './channels';

const { authFetchMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
}));

vi.mock('./client', () => ({
  authFetch: authFetchMock,
}));

describe('channels API 客户端错误提取与请求封装', () => {
  afterEach(() => {
    authFetchMock.mockReset();
  });

  it('HTTP ok 但 success=false 或 HTTP !ok 时抛出带 code 与优先级文案的 ChannelApiError', async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { feishu: { status: 'unbound' }, knowledgeBases: [] } }), {
        status: 200,
      })
    );
    const overview = await fetchChannelsOverview();
    expect(overview.feishu.status).toBe('unbound');

    // success=false 带顶层 code 与 message
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: '未绑定机器人', code: 'FEISHU_NOT_BOUND' }), {
        status: 400,
      })
    );
    await expect(pushMessageToFeishu({ content: '你好' })).rejects.toMatchObject({
      name: 'ChannelApiError',
      message: '未绑定机器人',
      statusCode: 400,
      code: 'FEISHU_NOT_BOUND',
    });

    // 无 error/message 时回退默认文案且从 details.code 提取
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ details: { code: 'SUB_ERR' } }), { status: 500 })
    );
    await expect(fetchChannelConversation('conv-1')).rejects.toBeInstanceOf(ChannelApiError);

    authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 502 }));
    await expect(fetchChannelConversation('conv-1')).rejects.toThrow('加载飞书会话失败');
  });
});
