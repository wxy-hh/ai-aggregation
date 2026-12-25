/**
 * Webhook 执行器与连通性探测（spec §4.1 / §4.3 / §4.5）
 *
 * 核心安全红线：
 * 1. 仅允许 https 协议，复用 validateWebhookUrl 二次防篡改校验；
 * 2. DNS 重绑定防御：传输层内聚 guardedLookup，解析与连接同质不可分，内网与保留地址直接阻断；
 * 3. 禁重定向：天然不跟随重定向，收到 3xx 一律判定失败并产出模型可读中文文案；
 * 4. 超时保护：执行器默认 15 秒总超时兜底与 5 秒连接超时，探测默认 5 秒超时，超时及时中止出站连接；
 * 5. 鉴权头注入：authHeaderName 与 authHeaderValueEnc 齐全时解密注入，解密失败显式报错不降级；
 * 6. 响应流式截断：流式累计限制最大 200KB，超限立即销毁连接并按失败处理；JSON 格式美化后截断，非 JSON 文本直接截断；
 * 7. 全量审计：执行器调用（含拦截、超时、重定向）全量写入 WebhookToolCall，hostname 仅存域名，写库失败仅记录警告不阻断。
 */

import { request as httpsRequest } from 'node:https';
import type { ClientRequestArgs } from 'node:http';
import { prisma, type UserWebhookTool, type WebhookHttpMethod } from '@repo/db';
import { decryptWebhookSecret } from '@/lib/crypto';
import { validateWebhookUrl } from '@/lib/webhook/validation';
import { guardedLookup } from '@/lib/agent/guarded-lookup';
import { ToolError } from '@/lib/agent/tool-error';
import { truncate, DEFAULT_TOOL_POLICY } from '@/lib/agent/tool-policy';
import {
  checkFeishuPayloadByteLimit,
  isFeishuWebhookHost,
} from '@/lib/webhook/feishu-digest';
import {
  normalizeLegacyFeishuBody,
  renderBodyTemplate,
} from '@/lib/webhook/body-template';
import {
  buildDingtalkHmacSignature,
  buildFeishuHmacSignature,
  checkRequiredKeyword,
  parseWebhookBusinessError,
} from '@/lib/webhook/webhook-provider-guard';
import type { WebhookProbeLevel } from '@/schemas/agent-tool.schema';

export type { WebhookProbeLevel };

/** Webhook 工具执行上下文（与既有 ToolExecutionContext 契约对齐） */
export interface WebhookExecutionContext {
  userId?: string;
  signal?: AbortSignal;
  errorId?: string;
}

/** Webhook 执行结果（与既有 ToolExecutionResult 结构对齐） */
export interface WebhookExecutionResult {
  ok: boolean;
  contentForModel: string;
  summaryForDisplay: string;
}

/** 握手连通性探测结果（T2 / ADR-0100 决策 2：保留 reachable 原义，新增 level 与中文 message） */
export type WebhookProbeResult =
  | {
      reachable: true;
      statusCode: number;
      durationMs: number;
      level: WebhookProbeLevel;
      message: string;
    }
  | {
      reachable: false;
      reason: string;
      level: 'error';
      message: string;
    };

/** 带参试运行入参（支持草稿明文凭证或已保存工具密文复用，绝不写入审计表） */
export interface WebhookDryRunInput {
  url: string;
  method: WebhookHttpMethod;
  authHeaderName?: string | null;
  authHeaderValuePlain?: string | null;
  authHeaderValueEnc?: string | null;
  bodyTemplate?: string | null;
  signingMode?: string | null;
  signingSecretPlain?: string | null;
  signingSecretEnc?: string | null;
  requiredKeyword?: string | null;
}

/** 带参试运行脱敏请求预览 */
export interface WebhookDryRunRequestPreview {
  method: WebhookHttpMethod;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

/** 带参试运行结果 */
export interface WebhookDryRunResult {
  ok: boolean;
  statusCode: number | null;
  durationMs: number;
  errorKind: string | null;
  summary: string;
  businessError: { code: number; friendlyReason: string } | null;
  requestPreview: WebhookDryRunRequestPreview;
  responsePreview: string;
  responseTruncated: boolean;
}

/** 探测响应中常见于「接口存在但拒绝无鉴权/无参 GET」的状态码 */
const PROBE_WARNING_STATUS_CODES = new Set([400, 401, 403, 405, 415, 422]);

/** 带参试运行响应正文预览字符上限 */
const MAX_DRY_RUN_RESPONSE_PREVIEW_CHARS = 4_000;

/** 脱敏预览中需要掩码的 URL 查询参数名与请求头名正则 */
const SENSITIVE_PREVIEW_KEY_RE = /(token|secret|key|sign|signature|auth|password|pwd)/i;

/** 对 URL 查询串中的敏感参数值做掩码，绝不在预览中回显密钥或令牌 */
function maskUrlForPreview(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_PREVIEW_KEY_RE.test(key)) {
        parsed.searchParams.set(key, '***');
      }
    }
    return parsed.toString();
  } catch {
    return tryExtractHostname(rawUrl);
  }
}

/** 对请求头做脱敏（显式鉴权头与敏感头名一律掩码为 ***） */
function maskHeadersForPreview(
  headers: Record<string, string>,
  authHeaderName?: string | null
): Record<string, string> {
  const masked: Record<string, string> = {};
  const normalizedAuth = authHeaderName?.trim().toLowerCase() || '';
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (
      (normalizedAuth && lower === normalizedAuth) ||
      SENSITIVE_PREVIEW_KEY_RE.test(lower)
    ) {
      masked[k] = '***';
    } else {
      masked[k] = v;
    }
  }
  return masked;
}

/** 对 POST 请求体做美化与飞书加签字段脱敏 */
function maskBodyForPreview(body?: string): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (typeof parsed.sign === 'string') {
      return JSON.stringify({ ...parsed, sign: '***' }, null, 2);
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return body;
  }
}

/** 探测超时时长（5 秒） */
const PROBE_TIMEOUT_MS = 5_000;

/** 执行单次总超时时长（15 秒，对齐既有 tool-policy） */
const EXECUTION_TIMEOUT_MS = DEFAULT_TOOL_POLICY.timeoutMs; // 15_000

/** 单次连接（含 TLS）超时时长（5 秒，对齐 web-fetch CONNECT_TIMEOUT_MS） */
const CONNECT_TIMEOUT_MS = 5_000;

/** 进模型上下文的正文截断上限（字符数，对齐 DEFAULT_TOOL_POLICY.maxContentChars） */
const MAX_CONTENT_CHARS = DEFAULT_TOOL_POLICY.maxContentChars; // 8_000

/** 前端展示摘要截断上限（字符数，对齐 DEFAULT_TOOL_POLICY.maxSummaryChars） */
const MAX_SUMMARY_CHARS = DEFAULT_TOOL_POLICY.maxSummaryChars; // 240

/** 响应体读取最大字节数（200KB，防止超大响应占用内存） */
const MAX_RESPONSE_BYTES = 200 * 1024;

/** 自定义错误：响应体体积超出 200KB 上限 */
class WebhookPayloadTooLargeError extends Error {
  constructor(message = '目标接口响应内容过大，超过 200KB 上限') {
    super(message);
    this.name = 'WebhookPayloadTooLargeError';
  }
}

/**
 * 尝试从 URL 字符串中提取主机域名（不含端口与路径）。
 * 用于在异常或拦截时记录审计字段，绝不包含 query 参数。
 */
export function tryExtractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'unknown-host';
  }
}

/**
 * 异步写入 Webhook 工具调用审计记录（spec §4.1 / §4.5）。
 *
 * 纪律：
 * - hostname 仅存主机域名，绝对不存完整 URL，防止 query 中的敏感数据入库；
 * - 写库失败仅警告（console.warn），绝不阻断调用流程。
 */
export async function writeAuditRecord(data: {
  userId: string;
  toolId?: string | null;
  hostname: string;
  method: WebhookHttpMethod;
  statusCode?: number | null;
  durationMs: number;
  responseBytes?: number;
  outcome: 'success' | 'failed' | 'skipped' | 'blocked' | 'pending_approval';
  errorKind?: string | null;
}): Promise<void> {
  try {
    await prisma.webhookToolCall.create({
      data: {
        userId: data.userId,
        toolId: data.toolId ?? null,
        hostname: data.hostname,
        method: data.method,
        statusCode: data.statusCode ?? null,
        durationMs: data.durationMs,
        responseBytes: data.responseBytes ?? 0,
        outcome: data.outcome,
        errorKind: data.errorKind ?? null,
      },
    });
  } catch (error) {
    console.warn('[webhook] 审计日志落库失败:', error);
  }
}

/** 单次请求原始响应 */
interface WebhookRawResponse {
  status: number;
  location?: string;
  body: Buffer;
}

/**
 * 发起单次 Webhook 出站请求（node:https.request + guardedLookup 校验合一）。
 * 杜绝 DNS 重绑定 TOCTOU 漏洞，流式控制 200KB 内存上限。
 */
function requestWebhookOnce(options: {
  url: URL;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}): Promise<WebhookRawResponse> {
  return new Promise<WebhookRawResponse>((resolve, reject) => {
    const target = options.url;
    const reqOptions: ClientRequestArgs = {
      protocol: target.protocol,
      // IPv6 字面量在 URL.hostname 中带方括号，交给 http/https 模块前需剥离
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port ? Number(target.port) : 443,
      path: `${target.pathname}${target.search}`,
      method: options.method,
      headers: options.headers,
      lookup: guardedLookup,
      timeout: CONNECT_TIMEOUT_MS,
    };

    const req = httpsRequest(reqOptions, (res) => {
      const status = res.statusCode ?? 0;

      // 重定向：天然不跟随，只保留 location，丢弃 body
      if (status >= 300 && status < 400) {
        res.resume();
        const location =
          typeof res.headers.location === 'string' ? res.headers.location : undefined;
        resolve({
          status,
          location,
          body: Buffer.alloc(0),
        });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;

      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          res.destroy(new WebhookPayloadTooLargeError());
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        resolve({
          status,
          location:
            typeof res.headers.location === 'string' ? res.headers.location : undefined,
          body: Buffer.concat(chunks),
        });
      });

      res.on('error', reject);
    });

    req.on('timeout', () => {
      req.destroy(new Error('connect timeout'));
    });
    req.on('error', reject);

    // 信号中止（用户中断或超时派生中止）：立即销毁请求
    const signal = options.signal;
    if (signal) {
      const onAbort = () => {
        req.destroy(new Error('request aborted'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => {
        signal.removeEventListener('abort', onAbort);
      });
    }

    if (options.body && options.method === 'POST') {
      req.end(options.body);
    } else {
      req.end();
    }
  });
}

/**
 * 探测 Webhook 目标地址连通性（握手级测试，不落审计日志）。
 *
 * 规范要求（T2 / ADR-0100 决策 2）：
 * 1. 走完整安全检查（字面量 https-only + DNS 重绑定内网守卫在传输层不可分割）；
 * 2. 5 秒超时、天然不跟随重定向、不带 secret、不带 body；
 * 3. reachable 保留网络层可达语义（任何非 3xx HTTP 响应均为 true）；
 * 4. level 与 message 按真实可用性诚实分级：
 *    - 2xx 且未命中三平台业务错误码 → ok（绿）
 *    - 400/401/403/405/415/422 → warning（琥珀，引导改用带参试运行）
 *    - 2xx 业务错误、404、5xx、其余非 2xx 及全部网络层失败 → error（红）
 */
export async function probeWebhookConnection(targetUrl: string): Promise<WebhookProbeResult> {
  // 1. 字面量安全校验（仅允许 https，拦截内网字面量与危险主机名）
  const urlGuard = validateWebhookUrl(targetUrl);
  if (!urlGuard.ok) {
    const reason =
      urlGuard.reason === 'Webhook 网址必须使用 https 协议' ? urlGuard.reason : '命中黑名单';
    return {
      reachable: false,
      reason,
      level: 'error',
      message: reason,
    };
  }

  // 2. 发送轻量握手请求（GET，5s 超时，禁重定向，无 body，无鉴权，传输层内聚 guardedLookup）
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, PROBE_TIMEOUT_MS);

  const startTime = Date.now();
  try {
    const response = await requestWebhookOnce({
      url: urlGuard.url,
      method: 'GET',
      headers: {
        'User-Agent': 'AI-Aggregation-Webhook-Probe/1.0',
        Accept: '*/*',
      },
      signal: controller.signal,
    });

    const durationMs = Date.now() - startTime;

    // 禁重定向：收到 3xx 判定为重定向被拒
    if (response.status >= 300 && response.status < 400) {
      return {
        reachable: false,
        reason: '重定向被拒',
        level: 'error',
        message: '重定向被拒',
      };
    }

    const status = response.status;
    if (status >= 200 && status <= 299) {
      const rawText = response.body.toString('utf8');
      const bizError = parseWebhookBusinessError(urlGuard.hostname, rawText);
      if (bizError) {
        return {
          reachable: true,
          statusCode: status,
          durationMs,
          level: 'error',
          message: bizError.friendlyReason,
        };
      }
      return {
        reachable: true,
        statusCode: status,
        durationMs,
        level: 'ok',
        message: '地址可达且响应正常',
      };
    }

    if (PROBE_WARNING_STATUS_CODES.has(status)) {
      return {
        reachable: true,
        statusCode: status,
        durationMs,
        level: 'warning',
        message: `地址可达（HTTP ${status}），无鉴权或无参 GET 被拒绝，建议改用带参试运行验证`,
      };
    }

    return {
      reachable: true,
      statusCode: status,
      durationMs,
      level: 'error',
      message: `目标地址返回 HTTP ${status}，请检查网址或上游服务状态`,
    };
  } catch (error) {
    const errMessage = error instanceof Error ? error.message : String(error);
    const errName = error instanceof Error ? error.name : '';

    // 命中黑名单：guardedLookup 校验失败抛出的 ToolError 且错误码为 ADDRESS_BLOCKED
    if (error instanceof ToolError && error.code === 'ADDRESS_BLOCKED') {
      return { reachable: false, reason: '命中黑名单', level: 'error', message: '命中黑名单' };
    }

    // 响应体超 200KB
    if (error instanceof WebhookPayloadTooLargeError) {
      const reason = '响应内容过大';
      return { reachable: false, reason, level: 'error', message: reason };
    }

    // 连接超时
    if (
      timedOut ||
      controller.signal.aborted ||
      /timeout/i.test(errMessage) ||
      errName === 'AbortError' ||
      /abort/i.test(errMessage)
    ) {
      return { reachable: false, reason: '连接超时', level: 'error', message: '连接超时' };
    }

    // TLS 错误
    if (/certificate|CERT_|TLS|SSL|DEPTH_ZERO_SELF_SIGNED_CERT/i.test(errMessage)) {
      return { reachable: false, reason: 'TLS 错误', level: 'error', message: 'TLS 错误' };
    }

    // DNS 解析失败
    if (
      /ENOTFOUND|EAI_AGAIN|DNS|getaddrinfo/i.test(errMessage) ||
      errMessage.includes('域名无法解析')
    ) {
      return { reachable: false, reason: 'DNS 解析失败', level: 'error', message: 'DNS 解析失败' };
    }

    return { reachable: false, reason: '连接超时', level: 'error', message: '连接超时' };
  } finally {
    clearTimeout(timer);
  }
}

/** 内部统一出站管线参数（供真实执行与带参试运行共用，杜绝逻辑漂移） */
interface WebhookPipelineInput {
  toolLabel: string;
  userId: string;
  toolId?: string | null;
  url: string;
  method: WebhookHttpMethod;
  authHeaderName?: string | null;
  authHeaderValuePlain?: string | null;
  authHeaderValueEnc?: string | null;
  bodyTemplate?: string | null;
  signingMode?: string | null;
  signingSecretPlain?: string | null;
  signingSecretEnc?: string | null;
  requiredKeyword?: string | null;
  args: unknown;
  ctx?: WebhookExecutionContext;
  audit: boolean;
  userAgent: string;
}

/** 内部统一出站管线输出 */
interface WebhookPipelineOutcome {
  execResult: WebhookExecutionResult;
  statusCode: number | null;
  durationMs: number;
  errorKind: string | null;
  businessError: { code: number; friendlyReason: string } | null;
  requestPreview: WebhookDryRunRequestPreview;
  formattedContent: string;
}

/**
 * 执行一次 Webhook 出站管线（含字面量校验、鉴权注入、模板渲染、关键词阻断、加签、20KB 守卫与业务错误判定）。
 * 仅当 audit=true 时写入 WebhookToolCall；带参试运行传 audit=false 严格零落库。
 */
async function runWebhookPipeline(input: WebhookPipelineInput): Promise<WebhookPipelineOutcome> {
  const startTime = Date.now();
  const { userId, toolId, method, toolLabel, audit, ctx } = input;
  let hostname = tryExtractHostname(input.url);
  let targetUrlForPreview = input.url;
  const headers: Record<string, string> = {
    'User-Agent': input.userAgent,
    Accept: 'application/json, text/plain, */*',
  };
  let body: string | undefined = undefined;

  const makePreview = (): WebhookDryRunRequestPreview => ({
    method,
    url: maskUrlForPreview(targetUrlForPreview),
    headers: maskHeadersForPreview(headers, input.authHeaderName),
    body: maskBodyForPreview(body),
  });

  const maybeAudit = async (payload: {
    statusCode: number | null;
    durationMs: number;
    responseBytes: number;
    outcome: 'success' | 'failed' | 'blocked';
    errorKind: string | null;
  }) => {
    if (!audit) return;
    await writeAuditRecord({
      userId,
      toolId: toolId ?? null,
      hostname,
      method,
      statusCode: payload.statusCode,
      durationMs: payload.durationMs,
      responseBytes: payload.responseBytes,
      outcome: payload.outcome,
      errorKind: payload.errorKind,
    });
  };

  try {
    // 1. 安全红线 1：URL 字面量与协议收紧校验（必须为 https，且非内网/保留地址字面量）
    const urlValidation = validateWebhookUrl(input.url);
    if (!urlValidation.ok) {
      const durationMs = Date.now() - startTime;
      await maybeAudit({
        statusCode: null,
        durationMs,
        responseBytes: 0,
        outcome: 'blocked',
        errorKind: 'blocked',
      });
      return {
        execResult: {
          ok: false,
          contentForModel: `Webhook 工具「${toolLabel}」配置的网址未通过安全校验：${urlValidation.reason}`,
          summaryForDisplay: `安全拦截：${urlValidation.reason}`,
        },
        statusCode: null,
        durationMs,
        errorKind: 'blocked',
        businessError: null,
        requestPreview: makePreview(),
        formattedContent: '',
      };
    }

    hostname = urlValidation.hostname;

    // 2. 鉴权头处理：试运行明文优先，否则解密密文；解密失败显式报错不降级
    if (input.authHeaderName) {
      if (input.authHeaderValuePlain && input.authHeaderValuePlain.trim() !== '') {
        headers[input.authHeaderName] = input.authHeaderValuePlain;
      } else if (input.authHeaderValueEnc) {
        try {
          headers[input.authHeaderName] = decryptWebhookSecret(input.authHeaderValueEnc);
        } catch (error) {
          const durationMs = Date.now() - startTime;
          console.warn(`[webhook] 工具 ${toolLabel} 凭证解密失败:`, error);
          await maybeAudit({
            statusCode: null,
            durationMs,
            responseBytes: 0,
            outcome: 'failed',
            errorKind: 'auth_error',
          });
          return {
            execResult: {
              ok: false,
              contentForModel: `Webhook 工具「${toolLabel}」的鉴权凭证解密失败，请在个人中心重新配置鉴权凭证。`,
              summaryForDisplay: '鉴权凭证解密失败',
            },
            statusCode: null,
            durationMs,
            errorKind: 'auth_error',
            businessError: null,
            requestPreview: makePreview(),
            formattedContent: '',
          };
        }
      }
    }

    // 3. 请求构造：GET 拼 query；POST 支持 JSON AST 模板渲染、存量飞书归一化、关键词前置校验与平台 HMAC 加签
    const targetUrl = new URL(urlValidation.url.toString());
    targetUrlForPreview = targetUrl.toString();

    if (method === 'GET') {
      if (input.args && typeof input.args === 'object') {
        for (const [key, value] of Object.entries(input.args as Record<string, unknown>)) {
          if (value !== undefined && value !== null) {
            targetUrl.searchParams.set(
              key,
              typeof value === 'object' ? JSON.stringify(value) : String(value)
            );
          }
        }
      }
      targetUrlForPreview = targetUrl.toString();

      // 对解码后的查询键值做关键词校验，避免中文等非 ASCII 字符被 URL percent-encoding 误拦
      const decodedQuery = Array.from(targetUrl.searchParams.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('&');
      const keywordCheck = checkRequiredKeyword(input.requiredKeyword, decodedQuery);
      if (!keywordCheck.ok) {
        const durationMs = Date.now() - startTime;
        await maybeAudit({
          statusCode: null,
          durationMs,
          responseBytes: 0,
          outcome: 'failed',
          errorKind: 'keyword_missing',
        });
        return {
          execResult: {
            ok: false,
            contentForModel: keywordCheck.reason,
            summaryForDisplay: `未发送：缺少关键词「${keywordCheck.keyword}」`,
          },
          statusCode: null,
          durationMs,
          errorKind: 'keyword_missing',
          businessError: null,
          requestPreview: makePreview(),
          formattedContent: '',
        };
      }
    } else {
      headers['Content-Type'] = 'application/json';
      const argsObj =
        input.args && typeof input.args === 'object' && !Array.isArray(input.args)
          ? (input.args as Record<string, unknown>)
          : {};

      let payloadObj: Record<string, unknown>;
      if (input.bodyTemplate && input.bodyTemplate.trim() !== '') {
        try {
          payloadObj = renderBodyTemplate(input.bodyTemplate, argsObj);
        } catch (templateErr) {
          const durationMs = Date.now() - startTime;
          const reason =
            templateErr instanceof Error ? templateErr.message : '请求体模板渲染失败';
          await maybeAudit({
            statusCode: null,
            durationMs,
            responseBytes: 0,
            outcome: 'failed',
            errorKind: 'template_error',
          });
          return {
            execResult: {
              ok: false,
              contentForModel: `工具「${toolLabel}」未发送：${reason}`,
              summaryForDisplay: `未发送：${reason}`,
            },
            statusCode: null,
            durationMs,
            errorKind: 'template_error',
            businessError: null,
            requestPreview: makePreview(),
            formattedContent: '',
          };
        }
      } else if (isFeishuWebhookHost(hostname)) {
        payloadObj = normalizeLegacyFeishuBody(input.args);
      } else {
        payloadObj = { ...argsObj };
      }

      // 提前写入预览载荷，确保关键词拦截或加签失败时也能看到脱敏的待发结构
      try {
        body = JSON.stringify(payloadObj);
      } catch {
        body = '{}';
      }

      // 3.2 自定义关键词本地前置阻断：在加签注入前检查，避免签名 Base64 巧合命中且绝不静默篡改正文
      const keywordCheck = checkRequiredKeyword(input.requiredKeyword, body);
      if (!keywordCheck.ok) {
        const durationMs = Date.now() - startTime;
        await maybeAudit({
          statusCode: null,
          durationMs,
          responseBytes: 0,
          outcome: 'failed',
          errorKind: 'keyword_missing',
        });
        return {
          execResult: {
            ok: false,
            contentForModel: keywordCheck.reason,
            summaryForDisplay: `未发送：缺少关键词「${keywordCheck.keyword}」`,
          },
          statusCode: null,
          durationMs,
          errorKind: 'keyword_missing',
          businessError: null,
          requestPreview: makePreview(),
          formattedContent: '',
        };
      }

      // 3.3 平台加签（明文优先，否则解密密文；解密失败显式报错不出站）
      if (input.signingMode === 'feishu_hmac' || input.signingMode === 'dingtalk_hmac') {
        let signingSecret: string | null =
          input.signingSecretPlain && input.signingSecretPlain.trim() !== ''
            ? input.signingSecretPlain.trim()
            : null;

        if (!signingSecret) {
          if (!input.signingSecretEnc) {
            const durationMs = Date.now() - startTime;
            await maybeAudit({
              statusCode: null,
              durationMs,
              responseBytes: 0,
              outcome: 'failed',
              errorKind: 'auth_error',
            });
            return {
              execResult: {
                ok: false,
                contentForModel: `Webhook 工具「${toolLabel}」已启用平台加签但未配置密钥，请在我的工具页面重新配置。`,
                summaryForDisplay: '未配置加签密钥',
              },
              statusCode: null,
              durationMs,
              errorKind: 'auth_error',
              businessError: null,
              requestPreview: makePreview(),
              formattedContent: '',
            };
          }
          try {
            signingSecret = decryptWebhookSecret(input.signingSecretEnc);
          } catch (error) {
            const durationMs = Date.now() - startTime;
            console.warn(`[webhook] 工具 ${toolLabel} 加签密钥解密失败:`, error);
            await maybeAudit({
              statusCode: null,
              durationMs,
              responseBytes: 0,
              outcome: 'failed',
              errorKind: 'auth_error',
            });
            return {
              execResult: {
                ok: false,
                contentForModel: `Webhook 工具「${toolLabel}」的加签密钥解密失败，请在我的工具页面重新配置。`,
                summaryForDisplay: '加签密钥解密失败',
              },
              statusCode: null,
              durationMs,
              errorKind: 'auth_error',
              businessError: null,
              requestPreview: makePreview(),
              formattedContent: '',
            };
          }
        }

        if (input.signingMode === 'feishu_hmac') {
          const { timestamp, sign } = buildFeishuHmacSignature(signingSecret);
          payloadObj = { ...payloadObj, timestamp, sign };
        } else {
          const { timestamp, sign } = buildDingtalkHmacSignature(signingSecret);
          targetUrl.searchParams.set('timestamp', timestamp);
          targetUrl.searchParams.set('sign', sign);
          targetUrlForPreview = targetUrl.toString();
        }
      }

      try {
        body = JSON.stringify(payloadObj);
      } catch {
        body = '{}';
      }
    }

    // 3.5 飞书自定义机器人请求体 20 KB（UTF-8）硬守卫：超限前拦截不出站，避免必败 9499 报错
    if (method === 'POST' && body && isFeishuWebhookHost(hostname)) {
      const sizeCheck = checkFeishuPayloadByteLimit(body);
      if (!sizeCheck.ok) {
        const durationMs = Date.now() - startTime;
        const sizeKb = (sizeCheck.bytes / 1024).toFixed(1);
        await maybeAudit({
          statusCode: null,
          durationMs,
          responseBytes: 0,
          outcome: 'failed',
          errorKind: 'payload_too_large',
        });
        return {
          execResult: {
            ok: false,
            contentForModel: `工具「${toolLabel}」未发送：请求体大小（${sizeKb} KB）超过飞书自定义机器人 Webhook 20 KB 硬上限。请改发精炼要点摘要或拆分为多条短消息后再试。`,
            summaryForDisplay: `未发送：内容（${sizeKb} KB）超过飞书 20 KB 上限`,
          },
          statusCode: null,
          durationMs,
          errorKind: 'payload_too_large',
          businessError: null,
          requestPreview: makePreview(),
          formattedContent: '',
        };
      }
    }

    // 4. 超时与取消信号控制（15 秒总超时兜底）
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('timeout'));
    }, EXECUTION_TIMEOUT_MS);

    // 串联外部中止信号
    const externalSignal = ctx?.signal;
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), {
          once: true,
        });
      }
    }

    // 5. 发起出站请求（传输层通过 guardedLookup 确保解析与连接同一步，防 DNS 重绑定）
    let response: WebhookRawResponse;
    try {
      response = await requestWebhookOnce({
        url: targetUrl,
        method,
        headers,
        body,
        signal: controller.signal,
      });
    } catch (networkError) {
      const durationMs = Date.now() - startTime;
      const isUserAborted = ctx?.signal?.aborted;
      const errMessage =
        networkError instanceof Error ? networkError.message : String(networkError);
      const errName = networkError instanceof Error ? networkError.name : '';

      // 判定 1：DNS 解析到内网或保留地址（命中黑名单）
      if (networkError instanceof ToolError && networkError.code === 'ADDRESS_BLOCKED') {
        await maybeAudit({
          statusCode: null,
          durationMs,
          responseBytes: 0,
          outcome: 'blocked',
          errorKind: 'blocked',
        });
        return {
          execResult: {
            ok: false,
            contentForModel: `Webhook 工具「${toolLabel}」域名解析失败：该地址不允许访问`,
            summaryForDisplay: '该地址不允许访问',
          },
          statusCode: null,
          durationMs,
          errorKind: 'blocked',
          businessError: null,
          requestPreview: makePreview(),
          formattedContent: '',
        };
      }

      // 判定 2：响应体超过 200KB 限制
      if (networkError instanceof WebhookPayloadTooLargeError) {
        await maybeAudit({
          statusCode: null,
          durationMs,
          responseBytes: 0,
          outcome: 'failed',
          errorKind: 'http_error',
        });
        return {
          execResult: {
            ok: false,
            contentForModel: `工具「${toolLabel}」执行失败：目标接口响应内容过大，超过 200KB 上限。请在回答中如实告知用户调用失败的原因。`,
            summaryForDisplay: '执行失败：响应内容过大',
          },
          statusCode: null,
          durationMs,
          errorKind: 'http_error',
          businessError: null,
          requestPreview: makePreview(),
          formattedContent: '',
        };
      }

      // 判定 3：其他网络错误分类
      let errorKind = 'http_error';
      let reason = '请求发送失败，请稍后重试';

      if (isUserAborted) {
        errorKind = 'timeout';
        reason = '已取消';
      } else if (
        timedOut ||
        controller.signal.aborted ||
        /timeout/i.test(errMessage) ||
        errName === 'AbortError' ||
        /abort/i.test(errMessage)
      ) {
        errorKind = 'timeout';
        reason = '连接超时，请稍后重试';
      } else if (/certificate|CERT_|TLS|SSL/i.test(errMessage)) {
        errorKind = 'tls';
        reason = '目标网站证书校验失败，无法建立安全连接';
      } else if (
        /ENOTFOUND|EAI_AGAIN|DNS|getaddrinfo/i.test(errMessage) ||
        errMessage.includes('域名无法解析')
      ) {
        errorKind = 'dns';
        reason = '域名无法解析，请检查网址是否正确';
      }

      await maybeAudit({
        statusCode: null,
        durationMs,
        responseBytes: 0,
        outcome: 'failed',
        errorKind,
      });

      return {
        execResult: {
          ok: false,
          contentForModel: `工具「${toolLabel}」执行失败：${reason}。请在回答中如实告知用户调用失败的原因。`,
          summaryForDisplay: `执行失败：${reason}`,
        },
        statusCode: null,
        durationMs,
        errorKind,
        businessError: null,
        requestPreview: makePreview(),
        formattedContent: '',
      };
    } finally {
      clearTimeout(timer);
    }

    const durationMs = Date.now() - startTime;
    const status = response.status;

    // 6. 禁重定向处理：收到 3xx 一律判失败，输出模型可读文案
    if (status >= 300 && status < 400) {
      const location = response.location || '';
      await maybeAudit({
        statusCode: status,
        durationMs,
        responseBytes: 0,
        outcome: 'failed',
        errorKind: 'http_error',
      });

      return {
        execResult: {
          ok: false,
          contentForModel: `目标地址返回重定向（HTTP ${status}${location ? ` -> ${location}` : ''}），出于安全策略已拒绝。请直接提供重定向后的最终地址。`,
          summaryForDisplay: `重定向已拒绝 (HTTP ${status})`,
        },
        statusCode: status,
        durationMs,
        errorKind: 'http_error',
        businessError: null,
        requestPreview: makePreview(),
        formattedContent: '',
      };
    }

    // 7. 读取流式累计后的响应文本与体积
    const rawText = response.body.toString('utf8');
    const responseBytes = Buffer.byteLength(rawText, 'utf8');

    // 8. 响应格式化：JSON 美化，非 JSON 纯文本去首尾空白
    let formattedContent: string;
    try {
      const parsedJson = JSON.parse(rawText);
      formattedContent = JSON.stringify(parsedJson, null, 2);
    } catch {
      formattedContent = rawText.trim();
    }

    const truncatedContent = truncate(formattedContent, MAX_CONTENT_CHARS);

    // 9. 判定成功或失败（HTTP 2xx 且未命中三平台业务错误码才视为成功；业务错记为 business_error）
    const isHttp2xx = status >= 200 && status <= 299;
    const bizError = isHttp2xx ? parseWebhookBusinessError(hostname, rawText) : null;
    const isSuccess = isHttp2xx && bizError === null;
    const outcome = isSuccess ? 'success' : 'failed';
    const errorKind = isSuccess ? null : bizError ? 'business_error' : 'http_error';

    await maybeAudit({
      statusCode: status,
      durationMs,
      responseBytes,
      outcome,
      errorKind,
    });

    if (isSuccess) {
      return {
        execResult: {
          ok: true,
          contentForModel: truncatedContent || '（目标接口返回空响应）',
          summaryForDisplay: truncate(`调用成功 (HTTP ${status})`, MAX_SUMMARY_CHARS),
        },
        statusCode: status,
        durationMs,
        errorKind: null,
        businessError: null,
        requestPreview: makePreview(),
        formattedContent,
      };
    }

    if (bizError) {
      return {
        execResult: {
          ok: false,
          contentForModel: `${bizError.friendlyReason}\n响应内容：\n${truncatedContent || '（无响应体）'}`,
          summaryForDisplay: truncate(bizError.friendlyReason, MAX_SUMMARY_CHARS),
        },
        statusCode: status,
        durationMs,
        errorKind: 'business_error',
        businessError: { code: bizError.code, friendlyReason: bizError.friendlyReason },
        requestPreview: makePreview(),
        formattedContent,
      };
    }

    return {
      execResult: {
        ok: false,
        contentForModel: `目标接口返回错误状态码 HTTP ${status}。\n响应内容：\n${truncatedContent || '（无响应体）'}`,
        summaryForDisplay: truncate(`调用失败 (HTTP ${status})`, MAX_SUMMARY_CHARS),
      },
      statusCode: status,
      durationMs,
      errorKind: 'http_error',
      businessError: null,
      requestPreview: makePreview(),
      formattedContent,
    };
  } catch (unexpectedError) {
    const durationMs = Date.now() - startTime;
    console.error(`[webhook] 工具 ${toolLabel} 执行发生未知错误:`, unexpectedError);
    await maybeAudit({
      statusCode: null,
      durationMs,
      responseBytes: 0,
      outcome: 'failed',
      errorKind: 'http_error',
    });
    return {
      execResult: {
        ok: false,
        contentForModel: `工具「${toolLabel}」执行异常，请稍后重试。`,
        summaryForDisplay: '执行异常',
      },
      statusCode: null,
      durationMs,
      errorKind: 'http_error',
      businessError: null,
      requestPreview: makePreview(),
      formattedContent: '',
    };
  }
}

/**
 * 执行用户自定义 Webhook 工具调用（spec §4.5 安全红线与执行器）。
 * 复用统一出站管线并全量落库 WebhookToolCall 审计记录。
 */
export async function executeWebhookTool(
  tool: UserWebhookTool,
  args: unknown,
  ctx?: WebhookExecutionContext
): Promise<WebhookExecutionResult> {
  const result = await runWebhookPipeline({
    toolLabel: tool.name,
    userId: ctx?.userId || tool.userId,
    toolId: tool.id,
    url: tool.url,
    method: tool.method,
    authHeaderName: tool.authHeaderName,
    authHeaderValueEnc: tool.authHeaderValueEnc,
    bodyTemplate: tool.bodyTemplate,
    signingMode: tool.signingMode,
    signingSecretEnc: tool.signingSecretEnc,
    requiredKeyword: tool.requiredKeyword,
    args,
    ctx,
    audit: true,
    userAgent: 'AI-Aggregation-Webhook-Executor/1.0',
  });
  return result.execResult;
}

/**
 * 执行 Webhook 配置期带参试运行（T2 / ADR-0100 决策 2）。
 *
 * 与 executeWebhookTool 复用同一出站流水线，但强制 audit=false（绝不写入 WebhookToolCall），
 * 返回脱敏请求预览、HTTP 状态码、耗时、业务错误判据与截断响应正文（上限 4000 字符）。
 */
export async function dryRunWebhookTool(
  input: WebhookDryRunInput,
  sampleArgs: unknown,
  ctx?: WebhookExecutionContext
): Promise<WebhookDryRunResult> {
  const outcome = await runWebhookPipeline({
    toolLabel: '带参试运行',
    userId: ctx?.userId || 'dry-run',
    toolId: null,
    url: input.url,
    method: input.method,
    authHeaderName: input.authHeaderName,
    authHeaderValuePlain: input.authHeaderValuePlain,
    authHeaderValueEnc: input.authHeaderValueEnc,
    bodyTemplate: input.bodyTemplate,
    signingMode: input.signingMode,
    signingSecretPlain: input.signingSecretPlain,
    signingSecretEnc: input.signingSecretEnc,
    requiredKeyword: input.requiredKeyword,
    args: sampleArgs,
    ctx,
    audit: false,
    userAgent: 'AI-Aggregation-Webhook-DryRun/1.0',
  });

  const rawPreview = outcome.formattedContent;
  const responseTruncated = rawPreview.length > MAX_DRY_RUN_RESPONSE_PREVIEW_CHARS;
  const responsePreview = responseTruncated
    ? truncate(rawPreview, MAX_DRY_RUN_RESPONSE_PREVIEW_CHARS)
    : rawPreview;

  return {
    ok: outcome.execResult.ok,
    statusCode: outcome.statusCode,
    durationMs: outcome.durationMs,
    errorKind: outcome.errorKind,
    summary: outcome.execResult.summaryForDisplay,
    businessError: outcome.businessError,
    requestPreview: outcome.requestPreview,
    responsePreview,
    responseTruncated,
  };
}
