/**
 * 飞书云文档连接器客户端（ADR-0101）
 *
 * 安全纪律：
 * - 基址固定为 https://open.feishu.cn/open-apis；用户链接只用于提取 token，绝不作为请求目标；
 * - 转移所有权/授权的接收人只取调用方传入的绑定 open_id；
 * - 建文档链路的任何失败均不自动重试，避免产生重复文档；
 * - 错误消息只引用飞书返回的中文/原始 msg 与本层固定文案，绝不回显 App Secret 或 token。
 */

import { getFeishuTenantAccessToken } from '@/app/api/channels/_lib/feishu-client';
import { decryptChannelSecret } from '@repo/shared/server';
import type { ScopeCheckResult } from './connector-state';

const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis';

/** 本连接器读取/新建所需的最小租户权限（逐项对照飞书官方接口文档） */
export const FEISHU_DOCS_REQUIRED_SCOPES = [
  'drive:drive',
  'docs:document.content:read',
  'wiki:node:read',
] as const;

/** 正文 UTF-8 字节硬上限（512 KB，与 artifact-dispatch.schema.ts 一致） */
export const FEISHU_DOC_MAX_BODY_BYTES = 512 * 1024;

export type FeishuDocLinkParse =
  | { ok: true; kind: 'docx' | 'wiki'; token: string }
  | { ok: false; reason: string };

const DOC_TOKEN_PATTERN = /^[A-Za-z0-9]{8,64}$/;

/** 解析飞书云文档或知识库节点链接，仅提取 token */
export function parseFeishuDocUrl(rawUrl: string): FeishuDocLinkParse {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return { ok: false, reason: '请提供飞书文档链接' };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: '链接格式不正确，请粘贴完整的飞书文档链接（形如 https://xxx.feishu.cn/docx/…）' };
  }

  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !(host === 'feishu.cn' || host.endsWith('.feishu.cn')) || host === 'open.feishu.cn') {
    return { ok: false, reason: '仅支持飞书域名（*.feishu.cn）下的云文档链接，不支持其它域名' };
  }

  const segments = url.pathname.split('/').filter(Boolean);
  const kindSeg = segments[0];
  const token = segments[1] || ''; // 缺省空串，?? 与 || 等价
  if (!token || !DOC_TOKEN_PATTERN.test(token)) {
    return { ok: false, reason: '未能从链接中识别文档标识，请确认链接来自新版飞书云文档（/docx/ 或 /wiki/）' };
  }

  if (kindSeg === 'docx') return { ok: true, kind: 'docx', token };
  if (kindSeg === 'wiki') return { ok: true, kind: 'wiki', token };
  if (kindSeg === 'docs') {
    return { ok: false, reason: '这是旧版飞书文档（/docs/），本期仅支持新版文档与知识库链接' };
  }
  if (kindSeg === 'sheets' || kindSeg === 'base') {
    return { ok: false, reason: '这是电子表格或多维表格链接，本期仅支持云文档（docx）与知识库文档' };
  }
  return { ok: false, reason: '仅支持 /docx/ 或 /wiki/ 形式的飞书文档链接' };
}

export type FeishuDocErrorKind =
  | 'invalid_url'
  | 'unsupported_doc_type'
  | 'doc_access_denied'
  | 'missing_scope'
  | 'personal_tenant'
  | 'channel_auth'
  | 'content_too_large'
  | 'import_failed'
  | 'import_timeout'
  | 'ownership_failed'
  | 'network_error';

interface FeishuErrorBody {
  code?: number;
  msg?: string;
}

function classifyFeishuError(
  status: number,
  body: FeishuErrorBody | undefined,
  rawMsg: string
): { errorKind: FeishuDocErrorKind; message: string } {
  const code = body?.code ?? status;
  const feishuMsg = (body?.msg || '').trim();

  if (code === 99991672) {
    return {
      errorKind: 'missing_scope',
      message: `飞书应用缺少云文档权限范围，请在飞书开放平台为该应用补勾 drive:drive、docs:document.content:read、wiki:node:read 并重新发布版本${feishuMsg ? `（飞书提示：${feishuMsg}）` : ''}。`,
    };
  }
  if (code === 1770032 || code === 1069603 || code === 1069908 || code === 1069902 || status === 403) {
    return {
      errorKind: 'doc_access_denied',
      message:
        '应用暂无权限访问这篇文档。请打开该飞书文档右上角「… → …更多 → 添加文档应用」，搜索并添加当前绑定的机器人应用后重试（知识库文档也可在空间设置中把应用添加为成员）。',
    };
  }
  if (code === 1770002 || code === 1069907 || code === 1069604 || code === 2889914 || status === 404) {
    return {
      errorKind: 'doc_access_denied',
      message:
        '文档不存在或尚未共享给当前应用。请确认链接有效，并在飞书中打开该文档右上角「… → …更多 → 添加文档应用」，搜索并添加当前绑定的机器人应用后重试（知识库文档也可在空间设置中把应用添加为成员）。',
    };
  }
  if (code === 21001) {
    return {
      errorKind: 'personal_tenant',
      message: '飞书个人版租户不支持应用访问云文档接口，请使用企业/团队版租户下的飞书应用。',
    };
  }
  if (code === 99991661 || code === 99991663 || code === 99991664 || status === 401) {
    return {
      errorKind: 'channel_auth',
      message: '飞书应用凭证已失效或无权调用该接口，请到「消息渠道」重新检查飞书绑定状态。',
    };
  }
  if (status === 429 || code === 99991400) {
    return {
      errorKind: 'network_error',
      message: '飞书接口当前请求过于频繁，请稍后重试。',
    };
  }
  void rawMsg;
  return {
    errorKind: 'network_error',
    message: `飞书云文档接口调用失败${feishuMsg ? `：${feishuMsg}` : `（HTTP ${status}，code=${code}）`}。`,
  };
}

export interface FeishuDocReadSuccess {
  ok: true;
  markdown: string;
  docToken: string;
}

export interface FeishuDocFailure {
  ok: false;
  errorKind: FeishuDocErrorKind;
  message: string;
  /** 文档已创建但后续步骤失败时附带链接，避免用户以为文档完全不存在 */
  url?: string;
}

export type FeishuDocReadResult = FeishuDocReadSuccess | FeishuDocFailure;

export interface FeishuDocCreateResult {
  ok: boolean;
  url?: string;
  docToken?: string;
  ownershipTransferred?: boolean;
  warnings?: string[];
  errorKind?: FeishuDocErrorKind;
  message?: string;
}

export interface FeishuDocsClient {
  readDocMarkdown(url: string, signal?: AbortSignal): Promise<FeishuDocReadResult>;
  createDocFromMarkdown(
    input: {
      title: string;
      markdown: string;
      ownerOpenId: string;
    },
    signal?: AbortSignal
  ): Promise<FeishuDocCreateResult>;
  queryFeishuTenantScopes(): Promise<ScopeCheckResult>;
}

export interface CreateFeishuDocsClientOptions {
  appId: string;
  appSecret: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** 导入结果最长轮询时间（毫秒） */
  importTimeoutMs?: number;
}

const DEFAULT_IMPORT_TIMEOUT_MS = 50_000;
const IMPORT_POLL_INTERVAL_MS = 1_000;

export function createFeishuDocsClient(
  options: CreateFeishuDocsClientOptions
): FeishuDocsClient {
  const fetchFn = options.fetchFn ?? fetch;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const importTimeoutMs = options.importTimeoutMs ?? DEFAULT_IMPORT_TIMEOUT_MS;

  async function withToken<T>(
    signal: AbortSignal | undefined,
    fn: (token: string) => Promise<T>
  ): Promise<T | { __tokenError: { errorKind: FeishuDocErrorKind; message: string } } | { __networkError: { errorKind: FeishuDocErrorKind; message: string } }> {
    const auth = await getFeishuTenantAccessToken(
      { appId: options.appId, appSecret: options.appSecret },
      { fetchFn }
    );
    if (!auth.ok) {
      return {
        __tokenError: {
          errorKind: auth.code === 21001 ? 'personal_tenant' : 'channel_auth',
          message: auth.error,
        },
      };
    }
    void signal;
    try {
      return await fn(auth.tenantAccessToken);
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError';
      return {
        __networkError: {
          errorKind: 'network_error' as const,
          message: isAbort
            ? '请求已取消或中断。若已发起导入，请先在飞书中确认是否已生成同名文档。'
            : '连接飞书开放平台网络异常，未收到响应。若已发起文档导入，请先在飞书确认是否已生成同名文档再决定是否重试。',
        },
      };
    }
  }

  function extractOuterError(
    value: unknown
  ): { errorKind: FeishuDocErrorKind; message: string } | null {
    if (value && typeof value === 'object') {
      if ('__tokenError' in value) return (value as { __tokenError: { errorKind: FeishuDocErrorKind; message: string } }).__tokenError;
      if ('__networkError' in value) return (value as { __networkError: { errorKind: FeishuDocErrorKind; message: string } }).__networkError;
    }
    return null;
  }

  async function readJson(res: Response): Promise<FeishuErrorBody & Record<string, unknown>> {
    try {
      return (await res.json()) as FeishuErrorBody & Record<string, unknown>;
    } catch {
      return { code: res.status, msg: '' };
    }
  }

  return {
    async queryFeishuTenantScopes(): Promise<ScopeCheckResult> {
      try {
        const res = await fetchFn(`${FEISHU_API_BASE}/application/v6/scopes?page_size=200`, {
          headers: {
            Authorization: `Bearer ${await getRawToken(fetchFn, options)}`,
          },
        });
        const body = await readJson(res);
        if (!res.ok || body.code !== 0) return { kind: 'unavailable' };
        const list = ((body.data as Record<string, unknown> | undefined)?.scopes ?? []) as Array<{
          scope_name?: string;
          grant_status?: number;
        }>;
        const granted = new Set(
          list.filter((s) => Number(s.grant_status) === 1).map((s) => String(s.scope_name))
        );
        return {
          kind: 'checked',
          missing: FEISHU_DOCS_REQUIRED_SCOPES.filter((scope) => !granted.has(scope)),
        };
      } catch {
        return { kind: 'unavailable' };
      }
    },

    async readDocMarkdown(url: string, signal?: AbortSignal): Promise<FeishuDocReadResult> {
      const parsed = parseFeishuDocUrl(url);
      if (!parsed.ok) {
        return { ok: false, errorKind: 'invalid_url', message: parsed.reason };
      }

      const outcome = await withToken(signal, async (token) => {
        let docToken = parsed.token;
        if (parsed.kind === 'wiki') {
          const wikiRes = await fetchFn(
            `${FEISHU_API_BASE}/wiki/v2/spaces/get_node?token=${encodeURIComponent(parsed.token)}`,
            { headers: { Authorization: `Bearer ${token}` }, signal }
          );
          const wikiBody = await readJson(wikiRes);
          if (!wikiRes.ok || wikiBody.code !== 0) {
            const err = classifyFeishuError(wikiRes.status, wikiBody, '');
            // wiki 节点接口的权限不足（未加空间成员）同样走添加应用指引
            if (err.errorKind === 'doc_access_denied') {
              return {
                ok: false as const,
                errorKind: 'doc_access_denied' as const,
                message: `知识库节点权限不足（${err.message}）。请在飞书知识库中把当前机器人应用添加为空间成员，或直接复制该篇文档的 /docx/ 链接并单独添加文档应用。`,
              };
            }
            return { ok: false as const, ...err };
          }
          const node = (wikiBody.data as Record<string, unknown> | undefined)?.node as
            | Record<string, unknown>
            | undefined;
          const objType = String(node?.obj_type ?? '');
          const objToken = String(node?.obj_token ?? '');
          if (!objToken || objType !== 'docx') {
            const typeLabel = objType === 'sheet' ? '电子表格' : objType === 'bitable' ? '多维表格' : `「${objType || '未知'}」类型`;
            return {
              ok: false as const,
              errorKind: 'unsupported_doc_type' as const,
              message: `该知识库节点指向${typeLabel}，本期仅支持读取新版云文档（docx）。`,
            };
          }
          docToken = objToken;
        }

        const contentRes = await fetchFn(
          `${FEISHU_API_BASE}/docs/v1/content?doc_token=${encodeURIComponent(docToken)}&doc_type=docx&content_type=markdown`,
          { headers: { Authorization: `Bearer ${token}` }, signal }
        );
        const contentBody = await readJson(contentRes);
        if (!contentRes.ok || contentBody.code !== 0) {
          return { ok: false as const, ...classifyFeishuError(contentRes.status, contentBody, '') };
        }
        const content = String(
          (contentBody.data as Record<string, unknown> | undefined)?.content ?? ''
        );
        return {
          ok: true as const,
          markdown: content,
          docToken,
        };
      });

      const outerErr = extractOuterError(outcome);
      if (outerErr) return { ok: false, ...outerErr };
      return outcome as FeishuDocReadResult;
    },

    async createDocFromMarkdown(
      input: { title: string; markdown: string; ownerOpenId: string },
      signal?: AbortSignal
    ): Promise<FeishuDocCreateResult> {
      const cleanTitle = input.title.trim().replace(/\.md$/i, '').slice(0, 120) || '未命名文档';
      const bodyBytes = Buffer.byteLength(input.markdown, 'utf8');
      if (bodyBytes === 0 || !input.markdown.trim()) {
        return { ok: false, errorKind: 'content_too_large', message: '文档正文不能为空' };
      }
      if (bodyBytes > FEISHU_DOC_MAX_BODY_BYTES) {
        return {
          ok: false,
          errorKind: 'content_too_large',
          message: `文档正文超过 ${Math.round(FEISHU_DOC_MAX_BODY_BYTES / 1024)} KB 上限（当前 ${Math.round(bodyBytes / 1024)} KB），请精简后再试。`,
        };
      }
      const ownerOpenId = input.ownerOpenId.trim();
      if (!ownerOpenId) {
        return { ok: false, errorKind: 'channel_auth', message: '缺少本人飞书标识，无法授予文档访问权限' };
      }

      const outcome = await withToken(signal, async (token): Promise<FeishuDocCreateResult> => {
        const authHeaders = { Authorization: `Bearer ${token}` };

        // 1. 上传素材
        const form = new FormData();
        form.append('file_name', `${cleanTitle}.md`);
        form.append('parent_type', 'ccm_import_open');
        form.append('size', String(Buffer.byteLength(input.markdown, 'utf8')));
        form.append('extra', JSON.stringify({ obj_type: 'docx', file_extension: 'md' }));
        form.append(
          'file',
          new Blob([input.markdown], { type: 'text/markdown' }),
          `${cleanTitle}.md`
        );

        const uploadRes = await fetchFn(`${FEISHU_API_BASE}/drive/v1/medias/upload_all`, {
          method: 'POST',
          headers: authHeaders,
          body: form,
          signal,
        });
        const uploadBody = await readJson(uploadRes);
        const fileToken = String(
          (uploadBody.data as Record<string, unknown> | undefined)?.file_token ?? ''
        );
        if (!uploadRes.ok || uploadBody.code !== 0 || !fileToken) {
          return { ok: false, ...classifyFeishuError(uploadRes.status, uploadBody, '') };
        }

        // 2. 创建导入任务
        const createImportRes = await fetchFn(`${FEISHU_API_BASE}/drive/v1/import_tasks`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            file_extension: 'md',
            file_token: fileToken,
            type: 'docx',
            file_name: cleanTitle,
            point: { mount_type: 1, mount_key: '' },
          }),
          signal,
        });
        const createImportBody = await readJson(createImportRes);
        const ticket = String(
          (createImportBody.data as Record<string, unknown> | undefined)?.ticket ?? ''
        );
        if (!createImportRes.ok || createImportBody.code !== 0 || !ticket) {
          const err = classifyFeishuError(createImportRes.status, createImportBody, '');
          return { ok: false, ...err, message: `创建导入任务失败：${err.message}` };
        }

        // 3. 轮询导入结果
        const deadline = Date.now() + importTimeoutMs;
        let docToken = '';
        let docUrl = '';

        for (;;) {
          const pollRes = await fetchFn(
            `${FEISHU_API_BASE}/drive/v1/import_tasks/${encodeURIComponent(ticket)}`,
            { headers: authHeaders, signal }
          );
          const pollBody = await readJson(pollRes);
          if (!pollRes.ok || pollBody.code !== 0) {
            return {
              ok: false,
              errorKind: 'import_failed',
              message:
                '导入任务状态查询失败。导入可能仍在后台继续，请稍后在飞书「应用云空间」确认是否已生成同名文档，避免重复创建。',
            };
          }
          const result = ((pollBody.data as Record<string, unknown> | undefined)?.result ?? {}) as Record<
            string,
            unknown
          >;
          const jobStatus = Number(result.job_status);
          if (jobStatus === 0) {
            docToken = String(result.token ?? '');
            docUrl = String(result.url ?? '');
            break;
          }
          if (jobStatus !== 1 && jobStatus !== 2) {
            return {
              ok: false,
              errorKind: 'import_failed',
              message: `Markdown 导入飞书失败（任务状态码 ${jobStatus}${result.job_error_msg ? `：${String(result.job_error_msg)}` : ''}）。请检查内容格式或图片链接后重试。`,
            };
          }
          if (Date.now() >= deadline) {
            return {
              ok: false,
              errorKind: 'import_timeout',
              message: '导入任务超时仍未完成。文档可能正在飞书后台生成，请稍后在飞书确认后再决定是否重试。',
            };
          }
          await sleep(IMPORT_POLL_INTERVAL_MS);
        }

        if (!docUrl) {
          docUrl = `https://www.feishu.cn/docx/${docToken}`;
        }
        // 4. 转移所有权给本人（保留应用 full_access）
        const transferRes = await fetchFn(
          `${FEISHU_API_BASE}/drive/v1/permissions/${encodeURIComponent(docToken)}/members/transfer_owner?type=docx&need_notification=true&remove_old_owner=false&stay_put=false&old_owner_perm=full_access`,
          {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ member_type: 'openid', member_id: ownerOpenId }),
            signal,
          }
        );
        const transferBody = await readJson(transferRes);
        if (transferRes.ok && transferBody.code === 0) {
          return {
            ok: true,
            url: docUrl,
            docToken,
            ownershipTransferred: true,
            warnings: [],
          };
        }

        // 退回：授予 full_access 协作者权限
        const grantRes = await fetchFn(
          `${FEISHU_API_BASE}/drive/v1/permissions/${encodeURIComponent(docToken)}/members?type=docx`,
          {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({
              member_type: 'openid',
              member_id: ownerOpenId,
              perm: 'full_access',
              perm_type: 'container',
            }),
            signal,
          }
        );
        const grantBody = await readJson(grantRes);
        if (grantRes.ok && grantBody.code === 0) {
          return {
            ok: true,
            url: docUrl,
            docToken,
            ownershipTransferred: false,
            warnings: [
              '文档已创建并授予你完全访问权限，但所有权转移未完成（仍归应用所有）。',
            ],
          };
        }

        return {
          ok: false,
          errorKind: 'ownership_failed',
          url: docUrl,
          message: `文档已生成，但未能把访问权限授予你的账号，请在飞书中打开链接自行检查：${docUrl}`,
        };
      });

      const outerErr = extractOuterError(outcome);
      if (outerErr) return { ok: false, ...outerErr };
      return outcome as FeishuDocCreateResult;
    },
  };

}

async function getRawToken(
  fetchFn: typeof fetch,
  credentials: { appId: string; appSecret: string }
): Promise<string> {
  const result = await getFeishuTenantAccessToken(credentials, { fetchFn });
  if (!result.ok) throw new Error(result.error);
  return result.tenantAccessToken;
}

/** 飞书文档客户端工厂类型（便于注入测试替身） */
export type FeishuDocsClientFactory = (credentials: {
  appId: string;
  appSecret: string;
}) => FeishuDocsClient;

/** 解密绑定密文为飞书应用凭证（仅服务端调用） */
export function decryptFeishuBindingCredentials(binding: {
  appId: string;
  encryptedAppSecret: string;
}): { appId: string; appSecret: string } {
  return { appId: binding.appId, appSecret: decryptChannelSecret(binding.encryptedAppSecret) };
}
