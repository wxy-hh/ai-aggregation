/**
 * webhook-provider-guard.test.ts —— 三平台加签、关键词本地守卫与 HTTP 200 业务错误码解析测试
 */

import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  isDingtalkWebhookHost,
  isWecomWebhookHost,
  buildFeishuHmacSignature,
  buildDingtalkHmacSignature,
  checkRequiredKeyword,
  parseWebhookBusinessError,
} from './webhook-provider-guard';

describe('平台域名识别', () => {
  it('准确识别钉钉与企业微信 Webhook 域名，拒绝相似伪造域名', () => {
    expect(isDingtalkWebhookHost('oapi.dingtalk.com')).toBe(true);
    expect(isDingtalkWebhookHost(' OAPI.DINGTALK.COM ')).toBe(true);
    expect(isDingtalkWebhookHost('evil-oapi.dingtalk.com.attacker.test')).toBe(false);

    expect(isWecomWebhookHost('qyapi.weixin.qq.com')).toBe(true);
    expect(isWecomWebhookHost('qyapi.weixin.qq.com.evil.test')).toBe(false);
  });
});

describe('HMAC-SHA256 平台加签向量', () => {
  it('飞书加签使用秒级时间戳、以 "${timestamp}\\n${secret}" 为 key 对空串签名', () => {
    const nowMs = 1_700_000_000_987;
    const sampleKey = 'unit-feishu-key-1';
    const expectedTs = '1700000000';
    const expectedSign = crypto
      .createHmac('sha256', `${expectedTs}\n${sampleKey}`)
      .update('')
      .digest('base64');

    expect(buildFeishuHmacSignature(sampleKey, nowMs)).toEqual({
      timestamp: expectedTs,
      sign: expectedSign,
    });
  });

  it('钉钉加签使用毫秒级时间戳、以 key 为 HMAC 密钥对 "${timestamp}\\n${key}" 签名', () => {
    const nowMs = 1_700_000_000_987;
    const sampleKey = 'unit-ding-key-2';
    const expectedTs = '1700000000987';
    const expectedSign = crypto
      .createHmac('sha256', sampleKey)
      .update(`${expectedTs}\n${sampleKey}`)
      .digest('base64');

    expect(buildDingtalkHmacSignature(sampleKey, nowMs)).toEqual({
      timestamp: expectedTs,
      sign: expectedSign,
    });
  });
});

describe('checkRequiredKeyword 自定义关键词本地校验', () => {
  it('未配置或空白关键词直接放行', () => {
    expect(checkRequiredKeyword(null, '{"text":"任意内容"}')).toEqual({ ok: true });
    expect(checkRequiredKeyword('   ', '{"text":"任意内容"}')).toEqual({ ok: true });
  });

  it('包含关键词时放行，缺失时本地阻断并返回明确中文提示', () => {
    expect(checkRequiredKeyword('告警', '{"text":"【告警】CPU 飙升"}')).toEqual({ ok: true });

    const missing = checkRequiredKeyword('告警', '{"text":"普通状态通知"}');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.keyword).toBe('告警');
      expect(missing.reason).toContain('告警');
      expect(missing.reason).toContain('未包含');
    }
  });
});

describe('parseWebhookBusinessError 三平台业务错误码解析', () => {
  it('飞书：补齐 19001 与 19002 映射，code: 0 返回 null', () => {
    expect(parseWebhookBusinessError('open.feishu.cn', '{"code":0,"msg":"ok"}')).toBeNull();
    const e19001 = parseWebhookBusinessError(
      'open.feishu.cn',
      '{"code":19001,"msg":"param invalid"}'
    );
    expect(e19001?.code).toBe(19001);
    expect(e19001?.friendlyReason).toContain('参数');

    const e19002 = parseWebhookBusinessError(
      'open.larksuite.com',
      '{"StatusCode":19002,"StatusMessage":"missing field"}'
    );
    expect(e19002?.code).toBe(19002);
    expect(e19002?.friendlyReason).toContain('必填');
  });

  it('钉钉：识别 310000、300001、300005 与 130101，errcode: 0 返回 null', () => {
    expect(parseWebhookBusinessError('oapi.dingtalk.com', '{"errcode":0,"errmsg":"ok"}')).toBeNull();

    const e310000 = parseWebhookBusinessError(
      'oapi.dingtalk.com',
      '{"errcode":310000,"errmsg":"keywords not in content"}'
    );
    expect(e310000?.code).toBe(310000);
    expect(e310000?.friendlyReason).toMatch(/关键词|加签|IP/);

    const e300001 = parseWebhookBusinessError(
      'oapi.dingtalk.com',
      '{"errcode":300001,"errmsg":"token invalid"}'
    );
    expect(e300001?.code).toBe(300001);
    expect(e300001?.friendlyReason).toContain('AccessToken');

    const e300005 = parseWebhookBusinessError(
      'oapi.dingtalk.com',
      '{"errcode":300005,"errmsg":"robot stopped"}'
    );
    expect(e300005?.code).toBe(300005);

    const e130101 = parseWebhookBusinessError(
      'oapi.dingtalk.com',
      '{"errcode":130101,"errmsg":"send too fast"}'
    );
    expect(e130101?.friendlyReason).toContain('频率');
  });

  it('企业微信：识别 93000、40058、45009 与未知错误码，errcode: 0 返回 null', () => {
    expect(parseWebhookBusinessError('qyapi.weixin.qq.com', '{"errcode":0,"errmsg":"ok"}')).toBeNull();

    const e93000 = parseWebhookBusinessError(
      'qyapi.weixin.qq.com',
      '{"errcode":93000,"errmsg":"invalid webhook url"}'
    );
    expect(e93000?.friendlyReason).toContain('Webhook');

    const e40058 = parseWebhookBusinessError(
      'qyapi.weixin.qq.com',
      '{"errcode":40058,"errmsg":"markdown exceed max bytes"}'
    );
    expect(e40058?.friendlyReason).toContain('4096');

    const e45009 = parseWebhookBusinessError(
      'qyapi.weixin.qq.com',
      '{"errcode":45009,"errmsg":"api freq out of limit"}'
    );
    expect(e45009?.friendlyReason).toContain('频率');

    const unknown = parseWebhookBusinessError(
      'qyapi.weixin.qq.com',
      '{"errcode":99999,"errmsg":"custom error"}'
    );
    expect(unknown?.friendlyReason).toContain('99999');
    expect(unknown?.friendlyReason).toContain('custom error');
  });

  it('非三平台域名或非 JSON 文本返回 null', () => {
    expect(parseWebhookBusinessError('hooks.example.com', '{"errcode":310000}')).toBeNull();
    expect(parseWebhookBusinessError('oapi.dingtalk.com', 'not-json')).toBeNull();
    expect(parseWebhookBusinessError('qyapi.weixin.qq.com', '[]')).toBeNull();
  });
});
