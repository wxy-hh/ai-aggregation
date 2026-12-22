/**
 * Webhook 三平台（飞书 / 钉钉 / 企业微信）加签、自定义关键词校验与 HTTP 200 业务错误码守卫（T1 / ADR-0100 决策 1）
 *
 * 单一事实源：
 * - 统一管理飞书、钉钉、企业微信域名判定与业务错误码中文映射（供 feishu-digest.ts 与 executor.ts 共用）；
 * - 严格实现飞书秒级加签与钉钉毫秒级加签官方规范，支持注入 nowMs 进行确定性签名向量验证；
 * - requiredKeyword 严格前置本地拦截，绝不静默篡改出站正文，守住 ADR-0041 预览与实发同源。
 */

import crypto from 'node:crypto';
import {
  isFeishuWebhookHost,
  parseFeishuWebhookBusinessError,
} from './feishu-digest';

/** 支持的平台加签模式 */
export type WebhookSigningMode = 'none' | 'feishu_hmac' | 'dingtalk_hmac';

/** 钉钉群机器人官方域名 */
const DINGTALK_WEBHOOK_HOSTS: readonly string[] = Object.freeze(['oapi.dingtalk.com']);

/** 企业微信群机器人官方域名 */
const WECOM_WEBHOOK_HOSTS: readonly string[] = Object.freeze(['qyapi.weixin.qq.com']);

/** 判断是否为钉钉群机器人 Webhook 域名 */
export function isDingtalkWebhookHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return DINGTALK_WEBHOOK_HOSTS.some((host) => normalized === host || normalized.endsWith(`.${host}`));
}

/** 判断是否为企业微信群机器人 Webhook 域名 */
export function isWecomWebhookHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return WECOM_WEBHOOK_HOSTS.some((host) => normalized === host || normalized.endsWith(`.${host}`));
}

/** 钉钉自定义机器人业务错误码中文映射 */
const DINGTALK_BUSINESS_ERROR_MAP: Record<number, string> = {
  310000: '钉钉机器人安全校验未通过（请检查自定义关键词、加签密钥或出口 IP 白名单）',
  300001: '钉钉机器人 AccessToken 无效或已失效，请检查 Webhook 地址',
  300005: '钉钉机器人 AccessToken 无效或机器人已停用，请检查机器人状态',
  130101: '钉钉机器人触发发送频率限制，请稍后重试',
};

/** 企业微信群机器人业务错误码中文映射 */
const WECOM_BUSINESS_ERROR_MAP: Record<number, string> = {
  93000: '企业微信机器人 Webhook 地址无效或 key 已失效，请检查配置',
  40058: '企业微信机器人消息参数超长或格式不合法（Markdown 正文上限 4096 字节）',
  45009: '企业微信机器人触发发送频率限制，请稍后重试',
};

/**
 * 计算飞书群机器人 HMAC-SHA256 签名（官方规范）：
 * - timestamp 为秒级 Unix 时间戳字符串；
 * - 以 "${timestamp}\n${secret}" 作为 HMAC-SHA256 key，对空串 "" 计算摘要并 Base64 编码。
 */
export function buildFeishuHmacSignature(
  secret: string,
  nowMs = Date.now()
): { timestamp: string; sign: string } {
  const timestamp = String(Math.floor(nowMs / 1000));
  const stringToSign = `${timestamp}\n${secret}`;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
}

/**
 * 计算钉钉群机器人 HMAC-SHA256 签名（官方规范）：
 * - timestamp 为毫秒级 Unix 时间戳字符串；
 * - 以 secret 作为 HMAC-SHA256 key，对 "${timestamp}\n${secret}" 计算摘要并 Base64 编码；
 * - 返回原始 Base64，交由 URLSearchParams 单次编码写入 query，禁止双重 encodeURIComponent。
 */
export function buildDingtalkHmacSignature(
  secret: string,
  nowMs = Date.now()
): { timestamp: string; sign: string } {
  const timestamp = String(nowMs);
  const stringToSign = `${timestamp}\n${secret}`;
  const sign = crypto.createHmac('sha256', secret).update(stringToSign).digest('base64');
  return { timestamp, sign };
}

/**
 * 校验出站载荷是否包含自定义安全关键词（精确子串匹配，绝不静默篡改正文）。
 */
export function checkRequiredKeyword(
  requiredKeyword: string | null | undefined,
  renderedPayload: string
): { ok: true } | { ok: false; keyword: string; reason: string } {
  const keyword = typeof requiredKeyword === 'string' ? requiredKeyword.trim() : '';
  if (!keyword) {
    return { ok: true };
  }
  if (renderedPayload.includes(keyword)) {
    return { ok: true };
  }
  return {
    ok: false,
    keyword,
    reason: `未发送：消息内容未包含机器人必填关键词「${keyword}」，请补充该关键词后再试`,
  };
}

/** 解析 JSON 对象响应体，失败或非普通对象返回 null */
function parseJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 统一业务错误结果形状 */
export interface WebhookBusinessError {
  code: number;
  rawMsg: string;
  friendlyReason: string;
}

/**
 * 解析飞书 / 钉钉 / 企业微信群机器人在 HTTP 2xx 响应体中包裹的非零业务错误码。
 * 非上述三平台域名、响应非 JSON 对象或业务码为 0 时返回 null。
 */
export function parseWebhookBusinessError(
  hostname: string,
  rawText: string
): WebhookBusinessError | null {
  const isFeishu = isFeishuWebhookHost(hostname);
  const isDingtalk = !isFeishu && isDingtalkWebhookHost(hostname);
  const isWecom = !isFeishu && !isDingtalk && isWecomWebhookHost(hostname);

  if (!isFeishu && !isDingtalk && !isWecom) return null;

  const parsed = parseJsonObject(rawText);
  if (!parsed) return null;

  if (isFeishu) {
    return parseFeishuWebhookBusinessError(hostname, rawText);
  }

  const errCode = typeof parsed.errcode === 'number' ? parsed.errcode : null;
  if (errCode === null || errCode === 0) return null;
  const rawMsg = typeof parsed.errmsg === 'string' ? parsed.errmsg.trim() : '';

  if (isDingtalk) {
    const friendlyReason =
      DINGTALK_BUSINESS_ERROR_MAP[errCode] ??
      `钉钉返回业务错误（错误码 ${errCode}${rawMsg ? `：${rawMsg}` : ''}）`;
    return { code: errCode, rawMsg, friendlyReason };
  }

  const friendlyReason =
    WECOM_BUSINESS_ERROR_MAP[errCode] ??
    `企业微信返回业务错误（错误码 ${errCode}${rawMsg ? `：${rawMsg}` : ''}）`;
  return { code: errCode, rawMsg, friendlyReason };
}
