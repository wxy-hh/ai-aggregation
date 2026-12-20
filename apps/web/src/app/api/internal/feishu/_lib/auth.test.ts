import { afterEach, describe, expect, it } from 'vitest';
import { verifyInternalChannelAuth } from './auth';

describe('verifyInternalChannelAuth Fail-Closed Bearer 鉴权', () => {
  const prevSecret = process.env.INTERNAL_CHANNEL_SECRET;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
    else process.env.INTERNAL_CHANNEL_SECRET = prevSecret;
  });

  it('未配置或空白密钥时拒绝并返回 503', async () => {
    delete process.env.INTERNAL_CHANNEL_SECRET;
    const resMissing = verifyInternalChannelAuth(new Request('http://localhost/api/internal/feishu/execute'));
    expect(resMissing?.status).toBe(503);

    process.env.INTERNAL_CHANNEL_SECRET = '   ';
    const resBlank = verifyInternalChannelAuth(new Request('http://localhost/api/internal/feishu/execute'));
    expect(resBlank?.status).toBe(503);
  });

  it('缺失 Bearer、长度不匹配或同长错密钥均返回 401，正确密钥通过返回 null', () => {
    process.env.INTERNAL_CHANNEL_SECRET = 'secret-token-123';

    const resNoHeader = verifyInternalChannelAuth(new Request('http://localhost/x'));
    expect(resNoHeader?.status).toBe(401);

    const resWrongScheme = verifyInternalChannelAuth(
      new Request('http://localhost/x', { headers: { Authorization: 'Basic abc' } })
    );
    expect(resWrongScheme?.status).toBe(401);

    const resWrongLen = verifyInternalChannelAuth(
      new Request('http://localhost/x', { headers: { Authorization: 'Bearer short' } })
    );
    expect(resWrongLen?.status).toBe(401);

    const resSameLenWrong = verifyInternalChannelAuth(
      new Request('http://localhost/x', { headers: { Authorization: 'Bearer secret-token-999' } })
    );
    expect(resSameLenWrong?.status).toBe(401);

    const resOk = verifyInternalChannelAuth(
      new Request('http://localhost/x', { headers: { Authorization: 'Bearer secret-token-123' } })
    );
    expect(resOk).toBeNull();
  });
});
