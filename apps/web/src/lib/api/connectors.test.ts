import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('./client', () => ({ authFetch: mocks.authFetch }));

import { fetchConnectors, updateConnector, fetchEnabledConnectorTools } from './connectors';
import { createFeishuQrSession } from './channels';

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

describe('官方连接器客户端 API 封装', () => {
  beforeEach(() => {
    mocks.authFetch.mockReset();
  });

  it('fetchConnectors 正常返回列表；响应缺少 connectors 字段时回退空数组', async () => {
    mocks.authFetch.mockResolvedValueOnce(res(200, { success: true, data: { connectors: [{ provider: 'feishu_docs' }] } }));
    expect(await fetchConnectors()).toHaveLength(1);
    mocks.authFetch.mockResolvedValueOnce(res(200, { success: true, data: {} }));
    expect(await fetchConnectors()).toEqual([]);
  });

  it('HTTP 非 200 或 success=false 时抛出带后端消息的异常；缺消息时使用默认中文', async () => {
    mocks.authFetch.mockResolvedValueOnce(res(400, { success: true, error: '' }));
    await expect(fetchConnectors()).rejects.toThrow('请求失败，请稍后重试');
    mocks.authFetch.mockResolvedValueOnce(res(200, { success: false, error: '自定义错误' }));
    await expect(fetchConnectors()).rejects.toThrow('自定义错误');
  });

  it('updateConnector 按 action 发起 PATCH；fetchEnabledConnectorTools 在非 200 或异常时返回空数组', async () => {
    mocks.authFetch.mockResolvedValueOnce(res(200, { success: true, data: { connector: { enabled: true } } }));
    const r = await updateConnector('feishu_docs', 'enable');
    expect(r.enabled).toBe(true);
    expect(mocks.authFetch).toHaveBeenCalledWith('/api/connectors/feishu_docs', expect.objectContaining({ method: 'PATCH' }));

    mocks.authFetch.mockResolvedValueOnce(res(500, {}));
    expect(await fetchEnabledConnectorTools()).toEqual([]);
    mocks.authFetch.mockRejectedValueOnce(new Error('network'));
    expect(await fetchEnabledConnectorTools()).toEqual([]);
    mocks.authFetch.mockResolvedValueOnce(res(200, { success: true, data: { enabledConnectorTools: [{ modelToolName: 'feishu_read_doc' }] } }));
    expect(await fetchEnabledConnectorTools()).toHaveLength(1);
  });

  it('createFeishuQrSession 仅在 includeDocsScopes 为真时写入请求体', async () => {
    mocks.authFetch.mockResolvedValue(res(200, { success: true, data: { sessionId: 's1' } }));
    await createFeishuQrSession();
    expect(mocks.authFetch.mock.calls[0][1]).not.toHaveProperty('body');
    await createFeishuQrSession({ includeDocsScopes: true });
    expect(mocks.authFetch.mock.calls[1][1]?.body).toBe(JSON.stringify({ includeDocsScopes: true }));
  });
});
