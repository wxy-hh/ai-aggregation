/**
 * parse-curl.ts —— cURL 粘贴导入解析器纯函数模块（工单 06 / T5 升级）
 *
 * 【设计原则与安全红线】
 * 1. 严格安全：禁止 eval/Function/动态脚本执行，纯字符流与分词扫描；
 * 2. 输入上限：单次输入严格限制 8KB（8192 字符），防御巨型恶意文本；
 * 3. 请求方法收敛：仅支持 GET 与 POST。支持 -G/--get 强制 GET、--json 默认推断 POST；
 *    显式 PUT/DELETE/PATCH 等直接返回「暂不支持」拒绝，杜绝非预期方法调用；
 * 4. Header 优先级与黑名单：显式排除 Cookie 及伪鉴权头（如 X-Idempotency-Key），
 *    其余候选鉴权头按 3 级优先级择优提取 1 项并明确提示忽略项；
 * 5. 嵌套 JSON 模板转换：含嵌套对象/数组时递归生成经 validateBodyTemplate 校验的合法 AST 模板并提取叶子参数；
 * 6. 安全 Query 提取：仅 GET 时提取非凭证 Query 并保留凭证参数；POST 严禁剥离 URL query；
 * 7. 去占位默认值：name 与 description 默认返回空串，要求用户在预览区补填语义信息；
 * 8. 整体降级：任何解析失败整体降级「无法识别，请手动填写」，绝不返回半填表单。
 */

import type { WebhookParamItem, WebhookParamType } from '@/schemas/agent-tool.schema';
import { CALL_NAME_REGEX } from '@/schemas/agent-tool-constants';
import {
  MAX_BODY_TEMPLATE_DEPTH,
  validateBodyTemplate,
} from '@/lib/webhook/body-template';

/** cURL 输入最大字符数限制（8KB） */
export const MAX_CURL_INPUT_LENGTH = 8192;

/** 单工具最大参数数量上限（与 Zod schema 保持一致） */
const MAX_PARSED_PARAMS = 20;

/** 显式排除的非鉴权伪命中头黑名单 */
const EXCLUDED_AUTH_HEADER_RE =
  /^(?:cookie|x-idempotency-key|idempotency-key|sec-websocket-key|x-request-id|x-correlation-id|x-trace-id)$/i;

/** 2 级高优先级明确鉴权头集合 */
const SECOND_PRIORITY_AUTH_HEADER_RE =
  /^(?:x-api-key|api-key|x-auth-token|x-access-token|access-token|private-token)$/i;

/** 3 级模糊匹配鉴权头特征 */
const THIRD_PRIORITY_AUTH_HEADER_RE = /(?:token|key|secret|auth)/i;

/** GET URL 中应保留在地址里、不得拆为模型入参的凭证型 query 键名 */
const CREDENTIAL_QUERY_PARAM_RE =
  /^(?:access_?token|api_?key|token|key|secret|sign|signature|timestamp|auth)$/i;

/** 合法参数名格式 */
const VALID_PARAM_NAME_RE = /^[a-zA-Z0-9_-]+$/;

/**
 * 从 URL 中派生合规的智能体工具调用名（callName）
 *
 * 优先提取 path 最后一个有效分段（如 /repos/octocat/hello-world -> hello-world）；
 * 其次尝试提取二级域名（如 api.github.com -> github）；
 * 若均不满足 CALL_NAME_REGEX 规范，则回退为 tool_xxxx 随机后缀格式。
 */
export function deriveCallNameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1];

    if (lastSegment) {
      const cleaned = lastSegment
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_')
        .replace(/^[^a-z]+/, '')
        .slice(0, 30);

      if (CALL_NAME_REGEX.test(cleaned)) {
        return cleaned;
      }
    }

    const hostParts = url.hostname.split('.');
    const mainHost =
      hostParts.length >= 2 ? hostParts[hostParts.length - 2] : hostParts[0];

    if (mainHost) {
      const cleaned = mainHost
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_')
        .replace(/^[^a-z]+/, '')
        .slice(0, 30);

      if (CALL_NAME_REGEX.test(cleaned)) {
        return cleaned;
      }
    }
  } catch {
    // 忽略异常，降级回退
  }

  return `tool_${Math.random().toString(36).substring(2, 6)}`;
}

/** 解析成功后的 DTO 结构 */
export interface ParsedCurlDto {
  name: string;
  callName?: string;
  description: string;
  url: string;
  method: 'GET' | 'POST';
  authHeaderName?: string;
  authHeaderValue?: string;
  params: WebhookParamItem[];
  /** 嵌套 JSON 自动转换得到的合法 JSON AST 请求体模板 */
  bodyTemplate?: string;
}

/** parseCurl 解析结果联合类型 */
export type ParseCurlResult =
  | {
      ok: true;
      dto: ParsedCurlDto;
      warnings: string[];
    }
  | {
      ok: false;
      reason: string;
    };

/** 判断是否为普通 JSON 对象 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 命令行字符串安全分词器（纯字符串扫描，不使用 eval/Function）
 *
 * 支持单引号、双引号、反斜杠续行与空格分隔
 */
function tokenizeCommandLine(cmd: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escapeNext = false;

  for (let i = 0; i < cmd.length; i++) {
    const char = cmd[i];

    if (escapeNext) {
      current += char;
      escapeNext = false;
      continue;
    }

    if (char === '\\' && !inSingleQuote) {
      // 在双引号或无引号中，反斜杠作为转义符
      if (i + 1 < cmd.length && cmd[i + 1] === '\n') {
        // 续行符（\ 后紧随换行），跳过换行
        i++;
        continue;
      }
      escapeNext = true;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (/\s/.test(char) && !inSingleQuote && !inDoubleQuote) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += char;
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

/**
 * 推断字面量值的参数类型
 */
function inferParamType(val: unknown): WebhookParamType | null {
  if (typeof val === 'string') return 'string';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  return null;
}

/**
 * 推断字符串形式值的参数类型（用于表单编码与 Query 场景）
 */
function inferStringValueType(raw: string): WebhookParamType {
  const trimmed = raw.trim();
  if (trimmed === 'true' || trimmed === 'false') {
    return 'boolean';
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return 'number';
  }
  return 'string';
}

/** 将任意键名清洗为合法参数名片段 */
function sanitizeParamSegment(rawKey: string): string {
  return rawKey.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || 'param';
}

/** 为嵌套 JSON 叶子参数分配唯一参数名（冲突时拼父路径，再冲突追加数字后缀） */
function allocateUniqueParamName(
  leafKey: string,
  parentPath: string[],
  usedNames: Set<string>
): string {
  const baseLeaf = sanitizeParamSegment(leafKey).slice(0, 64);
  if (!usedNames.has(baseLeaf)) {
    usedNames.add(baseLeaf);
    return baseLeaf;
  }

  const lastParent = parentPath[parentPath.length - 1];
  const parentPrefix = lastParent ? sanitizeParamSegment(lastParent) : '';
  const combinedBase = (parentPrefix ? `${parentPrefix}_${baseLeaf}` : baseLeaf).slice(0, 64);
  if (!usedNames.has(combinedBase)) {
    usedNames.add(combinedBase);
    return combinedBase;
  }

  for (let suffix = 2; suffix < 1000; suffix++) { // qa-mutate-ignore: 受 MAX_PARSED_PARAMS=20 硬约束，不可能触达上限
    const suffixText = `_${suffix}`;
    const candidate = `${combinedBase.slice(0, 64 - suffixText.length)}${suffixText}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }

  return `${combinedBase.slice(0, 56)}_${usedNames.size}`;
}

/**
 * 递归解析 JSON AST：
 * - 普通对象中的 string/number/boolean 叶子替换为 "{{paramName}}" 并提取入参；
 * - null 叶子保留原值；
 * - 数组字段保留原结构并记警告；
 * - 超过最大深度或参数数量上限后保留原样本值并记警告。
 */
function buildTemplateFromNestedJson(
  parsed: Record<string, unknown>,
  warnings: string[]
): { ok: true; params: WebhookParamItem[]; bodyTemplate: string } | { ok: false; reason: string } {
  const params: WebhookParamItem[] = [];
  const usedNames = new Set<string>();
  let depthLimitWarned = false;
  let paramLimitWarned = false;

  const visitObject = (
    obj: Record<string, unknown>,
    path: string[],
    depth: number
  ): Record<string, unknown> => {
    const cloned: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(obj)) {
      if (Array.isArray(value)) {
        // 数组字段不在参数体系内展开，原样保留在请求体模板中
        cloned[key] = value;
        warnings.push(`请求体包含嵌套数组字段「${key}」，已在请求体模板中保留原结构，请按需手动调整`);
        continue;
      }

      if (isPlainObject(value)) {
        if (depth >= MAX_BODY_TEMPLATE_DEPTH) {
          // 超过最大 AST 深度时转为 JSON 字符串叶子，避免后续 validateBodyTemplate 因深度超限整单失败
          cloned[key] = JSON.stringify(value);
          if (!depthLimitWarned) {
            depthLimitWarned = true;
            warnings.push(`请求体嵌套深度超过 ${MAX_BODY_TEMPLATE_DEPTH} 层，超深部分已转为字符串保留`);
          }
          continue;
        }
        cloned[key] = visitObject(value, [...path, key], depth + 1);
        continue;
      }

      const paramType = inferParamType(value);
      if (paramType === null) {
        // null 叶子保留原值不生成参数
        cloned[key] = value;
        continue;
      }

      if (params.length >= MAX_PARSED_PARAMS) {
        cloned[key] = value;
        if (!paramLimitWarned) {
          paramLimitWarned = true;
          warnings.push(`请求体参数超过上限（${MAX_PARSED_PARAMS} 个），超出字段已在请求体模板中保留原样本值`);
        }
        continue;
      }

      const paramName = allocateUniqueParamName(key, path, usedNames);
      params.push({
        name: paramName,
        type: paramType,
        required: true,
        description: '',
      });
      cloned[key] = `{{${paramName}}}`;
    }

    return cloned;
  };

  const templateAst = visitObject(parsed, [], 1);
  const bodyTemplate = JSON.stringify(templateAst, null, 2);
  const check = validateBodyTemplate(bodyTemplate);
  if (!check.ok) {
    return {
      ok: false,
      reason: `无法生成合法请求体模板（${check.reason}），请手动填写`,
    };
  }

  warnings.push('已为嵌套 JSON 请求体自动生成请求体模板并提取叶子参数');
  return { ok: true, params, bodyTemplate };
}

/**
 * 解析表单或 --data-urlencode 键值对条目列表。
 * 对于 allowRawValue 为 true 的条目（--data-urlencode），不对畸形百分号抛错。
 */
function parseFormEntries(
  entries: Array<{ raw: string; urlEncodeFlag: boolean }>
): { ok: true; params: WebhookParamItem[] } | { ok: false; reason: string } {
  const params: WebhookParamItem[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const trimmed = entry.raw.trim();
    if (!trimmed) continue;

    // --data-urlencode 支持无等号的纯值或 key=value；多组 -d 以 & 拆解
    const pairs = entry.urlEncodeFlag ? [trimmed] : trimmed.split('&');
    for (const pair of pairs) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        return {
          ok: false,
          reason: '无法识别请求体格式（仅支持 JSON 与表单键值对），请手动填写',
        };
      }

      let rawKey: string;
      let rawVal: string;
      try {
        const keyPart = pair.slice(0, eqIdx).trim();
        const valPart = pair.slice(eqIdx + 1).trim();
        rawKey = entry.urlEncodeFlag ? keyPart : decodeURIComponent(keyPart);
        rawVal = entry.urlEncodeFlag ? valPart : decodeURIComponent(valPart);
      } catch {
        return {
          ok: false,
          reason: '无法识别请求体格式（仅支持 JSON 与表单键值对），请手动填写',
        };
      }

      if (!VALID_PARAM_NAME_RE.test(rawKey)) {
        return {
          ok: false,
          reason: '无法识别请求体格式（仅支持 JSON 与表单键值对），请手动填写',
        };
      }

      if (seen.has(rawKey)) continue;
      seen.add(rawKey);
      params.push({
        name: rawKey,
        type: inferStringValueType(rawVal),
        required: true,
        description: '',
      });
    }
  }

  if (params.length === 0) {
    return {
      ok: false,
      reason: '无法识别请求体格式（仅支持 JSON 与表单键值对），请手动填写',
    };
  }

  return { ok: true, params };
}

/**
 * 安全解析请求体，提取参数声明并在存在嵌套 JSON 时生成合法 bodyTemplate。
 */
function parseRequestBody(
  bodyEntries: Array<{ raw: string; urlEncodeFlag: boolean }>,
  hasJsonFlag: boolean,
  warnings: string[]
):
  | { ok: true; params: WebhookParamItem[]; bodyTemplate?: string }
  | { ok: false; reason: string } {
  // 无 --data-urlencode 时按原语义合并判断 JSON 或表单
  const allPlainData = bodyEntries.every((e) => !e.urlEncodeFlag);
  const combinedRaw = bodyEntries.map((e) => e.raw).join('&').trim();
  if (!combinedRaw) {
    return { ok: true, params: [] };
  }

  const looksLikeJson =
    hasJsonFlag ||
    (allPlainData &&
      ((combinedRaw.startsWith('{') && combinedRaw.endsWith('}')) ||
        (combinedRaw.startsWith('[') && combinedRaw.endsWith(']'))));

  // 1. 尝试作为 JSON 解析
  if (looksLikeJson) {
    try {
      const parsed = JSON.parse(combinedRaw);
      if (Array.isArray(parsed) || typeof parsed !== 'object' || parsed === null) {
        return {
          ok: false,
          reason: '无法识别请求体格式（暂不支持 JSON 根数组或基本值），请手动填写',
        };
      }

      const hasNested = Object.values(parsed).some(
        (v) => v !== null && typeof v === 'object'
      );

      if (hasNested) {
        return buildTemplateFromNestedJson(parsed, warnings);
      }

      // 纯扁平 JSON：保持既有行为，不生成 bodyTemplate
      const params: WebhookParamItem[] = [];
      let exceededLimit = false;

      for (const [key, value] of Object.entries(parsed)) {
        if (!VALID_PARAM_NAME_RE.test(key)) {
          warnings.push(`已忽略非标准字符参数名「${key}」`);
          continue;
        }
        if (params.length >= MAX_PARSED_PARAMS) {
          exceededLimit = true;
          continue;
        }
        const paramType = inferParamType(value) || 'string';
        params.push({
          name: key,
          type: paramType,
          required: true,
          description: '',
        });
      }

      if (exceededLimit) {
        warnings.push(`请求体参数超过上限（${MAX_PARSED_PARAMS} 个），超出字段已忽略`);
      }

      return { ok: true, params };
    } catch {
      return {
        ok: false,
        reason: '无法识别 JSON 请求体格式，请手动填写',
      };
    }
  }

  // 2. 尝试作为 x-www-form-urlencoded 或 --data-urlencode 键值列表解析
  if (combinedRaw.includes('=') && !combinedRaw.startsWith('<')) {
    const formResult = parseFormEntries(bodyEntries);
    if (formResult.ok) {
      if (formResult.params.length > MAX_PARSED_PARAMS) {
        warnings.push(`请求体参数超过上限（${MAX_PARSED_PARAMS} 个），超出字段已忽略`);
        return { ok: true, params: formResult.params.slice(0, MAX_PARSED_PARAMS) };
      }
      return formResult;
    }
  }

  // 3. 其他非结构化内容（如 XML、纯文本）：根据「不半填」原则直接拒绝
  return {
    ok: false,
    reason: '无法识别请求体格式（仅支持 JSON 与表单键值对），请手动填写',
  };
}

/** 评估请求头是否为候选鉴权头及其优先级（数值越小优先级越高，null 表示非鉴权头） */
function getAuthHeaderPriority(headerName: string): number | null {
  if (EXCLUDED_AUTH_HEADER_RE.test(headerName)) {
    return null;
  }
  if (/^authorization$/i.test(headerName)) {
    return 1;
  }
  if (SECOND_PRIORITY_AUTH_HEADER_RE.test(headerName)) {
    return 2;
  }
  if (THIRD_PRIORITY_AUTH_HEADER_RE.test(headerName)) {
    return 3;
  }
  return null;
}

/** 匹配 --flag=value 形态的粘连选项 */
function matchEqualsFlag(token: string, flagName: string): string | null {
  const prefix = `${flagName}=`;
  if (token.startsWith(prefix)) {
    return token.slice(prefix.length);
  }
  return null;
}

/** 仅对 GET 请求安全提取 URL Query 中的非凭证参数，保留凭证型 Query 不剥离 */
function extractSafeGetQueryParams(
  rawUrl: string,
  existingParams: WebhookParamItem[],
  warnings: string[]
): { url: string; params: WebhookParamItem[] } {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { url: rawUrl, params: existingParams };
  }

  const nextParams = [...existingParams];
  const existingNames = new Set(existingParams.map((p) => p.name));
  const keysToDelete: string[] = [];
  let exceededLimit = false;

  for (const [key, value] of parsedUrl.searchParams.entries()) {
    if (CREDENTIAL_QUERY_PARAM_RE.test(key)) {
      // 凭证型查询参数留在 URL 上，绝不拆为模型参数
      continue;
    }
    if (!VALID_PARAM_NAME_RE.test(key)) {
      continue;
    }
    if (existingNames.has(key)) {
      keysToDelete.push(key);
      continue;
    }
    if (nextParams.length >= MAX_PARSED_PARAMS) {
      exceededLimit = true;
      continue;
    }
    existingNames.add(key);
    nextParams.push({
      name: key,
      type: inferStringValueType(value),
      required: true,
      description: '',
    });
    keysToDelete.push(key);
  }

  for (const key of keysToDelete) {
    parsedUrl.searchParams.delete(key);
  }

  if (exceededLimit) {
    warnings.push(`查询参数超过上限（${MAX_PARSED_PARAMS} 个），超出字段已保留在 URL 中`);
  }

  return {
    url: keysToDelete.length > 0 ? parsedUrl.toString() : rawUrl,
    params: nextParams,
  };
}

/**
 * 解析用户粘贴的 cURL 命令行文本
 *
 * @param text 用户输入的命令行内容
 * @returns 解析结果对象或失败原因
 */
export function parseCurl(text: string): ParseCurlResult {
  const trimmed = text.trim();

  // 1. 安全红线 1：输入上限 8KB
  if (trimmed.length > MAX_CURL_INPUT_LENGTH) {
    return {
      ok: false,
      reason: '输入内容超出上限（最大支持 8KB），请精简或手动填写',
    };
  }

  if (!trimmed) {
    return {
      ok: false,
      reason: '无法识别，请手动填写',
    };
  }

  // 2. 将换行续行符标准化并进行初步校验
  const normalized = trimmed.replace(/\\\r?\n/g, ' ');

  if (!/^curl(?:\s+|$)/i.test(normalized)) {
    return {
      ok: false,
      reason: '无法识别，请手动填写',
    };
  }

  // 3. 安全分词
  const tokens = tokenizeCommandLine(normalized);
  if (tokens.length === 0 || tokens[0].toLowerCase() !== 'curl') {
    return {
      ok: false,
      reason: '无法识别，请手动填写',
    };
  }

  let explicitMethod: string | null = null;
  let forceGet = false;
  let hasJsonFlag = false;
  let rawUrl: string | null = null;
  const rawHeaders: string[] = [];
  const rawDataBodies: Array<{ raw: string; urlEncodeFlag: boolean }> = [];
  const warnings: string[] = [];

  // 4. 扫描命令行参数
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];

    const eqRequest = matchEqualsFlag(token, '--request');
    const eqHeader = matchEqualsFlag(token, '--header');
    const eqData =
      matchEqualsFlag(token, '--data') ??
      matchEqualsFlag(token, '--data-raw') ??
      matchEqualsFlag(token, '--data-binary');
    const eqDataUrlEncode = matchEqualsFlag(token, '--data-urlencode');
    const eqJson = matchEqualsFlag(token, '--json');
    const eqUrl = matchEqualsFlag(token, '--url');

    if (token === '-G' || token === '--get') {
      forceGet = true;
    } else if (eqRequest !== null) {
      explicitMethod = eqRequest.toUpperCase();
    } else if (token === '-X' || token === '--request') {
      if (i + 1 < tokens.length) {
        explicitMethod = tokens[++i].toUpperCase();
      }
    } else if (token.startsWith('-X') && token.length > 2) {
      explicitMethod = token.slice(2).toUpperCase();
    } else if (eqHeader !== null) {
      rawHeaders.push(eqHeader);
    } else if (token === '-H' || token === '--header') {
      if (i + 1 < tokens.length) {
        rawHeaders.push(tokens[++i]);
      }
    } else if (token.startsWith('-H') && token.length > 2) {
      rawHeaders.push(token.slice(2));
    } else if (eqJson !== null) {
      hasJsonFlag = true;
      rawDataBodies.push({ raw: eqJson, urlEncodeFlag: false });
    } else if (token === '--json') {
      if (i + 1 < tokens.length) {
        hasJsonFlag = true;
        rawDataBodies.push({ raw: tokens[++i], urlEncodeFlag: false });
      }
    } else if (eqDataUrlEncode !== null) {
      rawDataBodies.push({ raw: eqDataUrlEncode, urlEncodeFlag: true });
    } else if (token === '--data-urlencode') {
      if (i + 1 < tokens.length) {
        rawDataBodies.push({ raw: tokens[++i], urlEncodeFlag: true });
      }
    } else if (eqData !== null) {
      rawDataBodies.push({ raw: eqData, urlEncodeFlag: false });
    } else if (
      token === '-d' ||
      token === '--data' ||
      token === '--data-raw' ||
      token === '--data-binary'
    ) {
      if (i + 1 < tokens.length) {
        rawDataBodies.push({ raw: tokens[++i], urlEncodeFlag: false });
      }
    } else if (token.startsWith('-d') && token.length > 2) {
      rawDataBodies.push({ raw: token.slice(2), urlEncodeFlag: false });
    } else if (eqUrl !== null) {
      rawUrl = eqUrl;
    } else if (token === '--url') {
      if (i + 1 < tokens.length) {
        rawUrl = tokens[++i];
      }
    } else if (!token.startsWith('-')) {
      if (
        !rawUrl &&
        (token.startsWith('http://') ||
          token.startsWith('https://') ||
          token.includes('://') ||
          token.startsWith('//'))
      ) {
        rawUrl = token;
      }
    }
  }

  // 5. 解析并按 3 级优先级择优鉴权请求头
  const authCandidates: Array<{ name: string; value: string; priority: number; index: number }> = [];
  let ignoredHeaderCount = 0;

  for (let i = 0; i < rawHeaders.length; i++) {
    const h = rawHeaders[i];
    const colonIndex = h.indexOf(':');
    if (colonIndex === -1) {
      continue;
    }
    const hName = h.slice(0, colonIndex).trim();
    const hValue = h.slice(colonIndex + 1).trim();

    const priority = getAuthHeaderPriority(hName);
    if (priority !== null) {
      authCandidates.push({ name: hName, value: hValue, priority, index: i });
    } else {
      ignoredHeaderCount++;
    }
  }

  let authHeaderName: string | undefined;
  let authHeaderValue: string | undefined;

  if (authCandidates.length > 0) {
    authCandidates.sort((a, b) => a.priority - b.priority || a.index - b.index);
    const chosen = authCandidates[0];
    authHeaderName = chosen.name;
    authHeaderValue = chosen.value;

    if (authCandidates.length > 1) {
      const droppedNames = authCandidates.slice(1).map((c) => c.name);
      warnings.push(
        `检测到多个鉴权头，已优先采用「${chosen.name}」，已忽略「${droppedNames.join('、')}」`
      );
    }
  }

  if (ignoredHeaderCount > 0) {
    warnings.push(`已忽略 ${ignoredHeaderCount} 个非鉴权请求头`);
  }

  // 6. 校验请求方法
  if (explicitMethod && explicitMethod !== 'GET' && explicitMethod !== 'POST') {
    return {
      ok: false,
      reason: `请求方法 ${explicitMethod} 暂不支持（仅支持 GET 与 POST）`,
    };
  }

  const finalMethod: 'GET' | 'POST' =
    forceGet || explicitMethod === 'GET'
      ? 'GET'
      : explicitMethod === 'POST'
        ? 'POST'
        : rawDataBodies.length > 0
          ? 'POST'
          : 'GET';

  if (!rawUrl) {
    return {
      ok: false,
      reason: '无法识别，请手动填写',
    };
  }

  // 7. 解析请求体数据（-G/GET 时也允许将 -d / --data-urlencode 表单项合并入参数）
  let parsedParams: WebhookParamItem[] = [];
  let bodyTemplate: string | undefined;

  if (rawDataBodies.length > 0) {
    if (finalMethod === 'GET' && !hasJsonFlag) {
      const combinedCheck = rawDataBodies.map((e) => e.raw).join('&').trim();
      if (combinedCheck.startsWith('{') || combinedCheck.startsWith('[')) {
        const bodyResult = parseRequestBody(rawDataBodies, false, warnings);
        if (!bodyResult.ok) return { ok: false, reason: bodyResult.reason };
        parsedParams = bodyResult.params;
      } else {
        const formResult = parseFormEntries(rawDataBodies);
        if (!formResult.ok) return { ok: false, reason: formResult.reason };
        parsedParams = formResult.params.slice(0, MAX_PARSED_PARAMS);
        if (formResult.params.length > MAX_PARSED_PARAMS) {
          warnings.push(`请求参数超过上限（${MAX_PARSED_PARAMS} 个），超出字段已忽略`);
        }
      }
    } else {
      const bodyResult = parseRequestBody(rawDataBodies, hasJsonFlag, warnings);
      if (!bodyResult.ok) {
        return {
          ok: false,
          reason: bodyResult.reason,
        };
      }
      parsedParams = bodyResult.params;
      bodyTemplate = bodyResult.bodyTemplate;
    }
  }

  // 8. 仅 GET 请求安全提取非凭证 Query；POST 严禁剥离 URL query（保护钉钉/企微机器人 token）
  let finalUrl = rawUrl;
  if (finalMethod === 'GET') {
    const queryResult = extractSafeGetQueryParams(rawUrl, parsedParams, warnings);
    finalUrl = queryResult.url;
    parsedParams = queryResult.params;
  }

  return {
    ok: true,
    dto: {
      name: '',
      callName: deriveCallNameFromUrl(finalUrl),
      description: '',
      url: finalUrl,
      method: finalMethod,
      authHeaderName,
      authHeaderValue,
      params: parsedParams,
      ...(bodyTemplate ? { bodyTemplate } : {}),
    },
    warnings,
  };
}
