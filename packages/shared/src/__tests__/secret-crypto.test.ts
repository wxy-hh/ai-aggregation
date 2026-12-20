import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  decryptChannelSecret,
  decryptWebhookSecret,
  encryptChannelSecret,
  encryptWebhookSecret,
  resolveWebhookSecretKey,
} from '../security/secret-crypto';

describe('共享 AES-256-GCM 凭据加解密契约', () => {
  const key = randomBytes(32).toString('hex');

  it('encryptChannelSecret 与 decryptChannelSecret 加解密 roundtrip 与别名互通', () => {
    const cipher = encryptChannelSecret('cli_secret_value_123', key);
    expect(decryptChannelSecret(cipher, key)).toBe('cli_secret_value_123');
    // 与 Webhook 加密契约互通（共享 WEBHOOK_SECRET_KEY）
    expect(decryptWebhookSecret(cipher, key)).toBe('cli_secret_value_123');

    const webhookCipher = encryptWebhookSecret('wh-token', key);
    expect(decryptChannelSecret(webhookCipher, key)).toBe('wh-token');
  });

  it('密钥缺失、格式非法或密文篡改时显式 fail-closed 抛错', () => {
    const prev = process.env.WEBHOOK_SECRET_KEY;
    try {
      delete process.env.WEBHOOK_SECRET_KEY;
      expect(() => resolveWebhookSecretKey()).toThrow('未配置 WEBHOOK_SECRET_KEY 环境变量');
    } finally {
      process.env.WEBHOOK_SECRET_KEY = prev;
    }

    const cipher = encryptChannelSecret('app-secret', key);
    const anotherKey = randomBytes(32).toString('hex');
    expect(() => decryptChannelSecret(cipher, anotherKey)).toThrow(
      '解密失败：密钥不匹配或数据已被篡改'
    );

    const buf = Buffer.from(cipher, 'base64');
    buf[20] ^= 0xff;
    expect(() => decryptChannelSecret(buf.toString('base64'), key)).toThrow(
      '解密失败：密钥不匹配或数据已被篡改'
    );
  });
});
