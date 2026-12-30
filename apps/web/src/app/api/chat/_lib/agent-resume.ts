/**
 * 断点挂载与主动中止路由处理器工厂 — ADR-0061 / 工单 02
 *
 * - GET  /api/chat/agent/resume?runId=...：鉴权与归属校验后，全量重放运行事件日志并转实时；
 * - POST /api/chat/agent/abort：鉴权与归属校验后触发 LiveRun 的中止信号。
 *
 * 两个端点都只在进程内存中查运行态；进程重启、日志过期与非法 runId 统一返回 410。
 */

import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { sanitizeCitationAnchor, sanitizeCitationRecord, type CitationAnchor } from '@repo/shared';
import { createSseResponse } from './sse';
import {
  createRunSubscriptionStream,
  sanitizeReplayFrames,
  type ReplaySanitizeOptions,
} from './agent/run-stream';
import { getDefaultRunRegistry, type RunRegistry } from './agent/run-registry';

const RUN_UNAVAILABLE = '任务已不可用，可重新执行';
const RUN_UNRECOVERABLE = '原任务不可恢复，已保留已接收内容，请重新生成';
const frameDecoder = new TextDecoder();

/** 生成引用锚点去重键 */
function buildAnchorKey(anchor: CitationAnchor): string {
  return `${anchor.knowledgeBaseId ?? ''}|${anchor.documentId}|${anchor.documentVersion}`; // qa-mutate-ignore: knowledgeBaseId 仅可能为非空库 ID 或 null/undefined，?? 与 || 等价
}

/** 从历史 SSE 帧中提取所有唯一引用锚点，供重挂前并发联网核验 */
function extractCitationAnchorsFromFrames(frames: Uint8Array[]): CitationAnchor[] {
  const unique = new Map<string, CitationAnchor>();
  for (const frame of frames) {
    const rawText = frameDecoder.decode(frame);
    for (const block of rawText.split('\n\n')) {
      const dataLines = block
        .split('\n')
        .filter((line) => line.trimStart().startsWith('data:'));
      if (dataLines.length === 0) continue;
      const jsonText = dataLines.map((line) => line.trimStart().slice(5).trimStart()).join('\n');
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue; // qa-mutate-ignore: JSON 数组不含 citations/citationAnchor 属性，Array.isArray 属纯防御短路
      const record = parsed as Record<string, unknown>;
      if (record.citations && typeof record.citations === 'object' && !Array.isArray(record.citations)) { // qa-mutate-ignore: sanitizeCitationRecord 内部再次校验对象与非数组，属纯防御短路
        const sanitized = sanitizeCitationRecord(record.citations as Record<string, unknown>);
        if (sanitized) {
          for (const anchor of Object.values(sanitized)) {
            unique.set(buildAnchorKey(anchor), anchor);
          }
        }
      }
      if (
        record.citationAnchor && // qa-mutate-ignore: sanitizeCitationAnchor 仅对合法对象提取锚点，属纯防御短路
        typeof record.citationAnchor === 'object' &&
        !Array.isArray(record.citationAnchor)
      ) {
        const anchor = sanitizeCitationAnchor(record.citationAnchor as Record<string, unknown>);
        unique.set(buildAnchorKey(anchor), anchor);
      }
    }
  }
  return [...unique.values()];
}

export interface AgentResumeHandlerConfig {
  /** 运行注册表注入点；缺省使用进程内单例 */
  runRegistry?: RunRegistry;
  /** 鉴权注入点（测试用）；缺省使用 getCurrentUser */
  getUser?: (req: Request) => Promise<{ id: string }>;
  /** 可选同步来源存活性与权限核验函数（重放路径过滤已删/失权来源引用） */
  isSourceActive?: ReplaySanitizeOptions['isSourceActive'];
  /** 可选异步来源存活性与权限核验函数（重挂前并发查库核验，失败 fail-closed） */
  resolveSourceAvailability?: (userId: string, anchor: CitationAnchor) => Promise<boolean>;
}

function jsonResponse(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** 解析登录用户；未登录返回 null */
async function resolveUser(
  req: Request,
  getUser: (req: Request) => Promise<{ id: string }>
): Promise<{ id: string } | null> {
  try {
    return await getUser(req);
  } catch (error) {
    if (error instanceof AuthError) return null;
    throw error;
  }
}

/** 断点挂载处理器工厂 */
export function createAgentResumeHandler(config: AgentResumeHandlerConfig = {}) {
  const getUser = config.getUser ?? getCurrentUser;

  return async function GET(req: Request): Promise<Response> {
    const user = await resolveUser(req, getUser);
    if (!user) {
      return jsonResponse({ error: '请先登录' }, 401);
    }

    const runId = new URL(req.url).searchParams.get('runId')?.trim() ?? '';
    if (!runId) {
      return jsonResponse({ error: RUN_UNAVAILABLE, code: 'RUN_UNAVAILABLE' }, 410);
    }

    const registry = config.runRegistry ?? getDefaultRunRegistry();
    const owner = registry.ownerOf(runId);
    if (!owner) {
      return jsonResponse({ error: RUN_UNAVAILABLE, code: 'RUN_UNAVAILABLE' }, 410);
    }
    if (owner !== user.id) {
      return jsonResponse({ error: '无权访问该任务' }, 403);
    }

    // 预检重放历史帧安全性：损坏或无法安全剥离时禁止原样重放，按不可恢复返回 410（工单 12 / ADR-0106）
    const snapshot = registry.peekFrames?.(runId, user.id);
    let effectiveIsSourceActive = config.isSourceActive;
    if (snapshot && config.resolveSourceAvailability) {
      const anchors = extractCitationAnchorsFromFrames(snapshot);
      if (anchors.length > 0) { // qa-mutate-ignore: 无锚点时 activeMap 为空但无引用会调用 effectiveIsSourceActive，> 0 与 >= 0 语义等价
        const activeMap = new Map<string, boolean>();
        await Promise.all(
          anchors.map(async (anchor) => {
            const key = buildAnchorKey(anchor);
            try {
              const allowed = await config.resolveSourceAvailability!(user.id, anchor);
              activeMap.set(key, Boolean(allowed));
            } catch {
              activeMap.set(key, false);
            }
          })
        );
        const baseCheck = config.isSourceActive;
        effectiveIsSourceActive = (anchor: CitationAnchor) => {
          if (baseCheck && !baseCheck(anchor)) return false;
          return activeMap.get(buildAnchorKey(anchor)) === true;
        };
      }
    }

    if (snapshot) {
      const check = sanitizeReplayFrames(snapshot, { isSourceActive: effectiveIsSourceActive });
      if (!check.ok) {
        return jsonResponse({ error: RUN_UNRECOVERABLE, code: 'RUN_UNRECOVERABLE' }, 410);
      }
    }

    const stream = createRunSubscriptionStream({
      registry,
      runId,
      userId: user.id,
      resumed: true,
      unavailableError: RUN_UNAVAILABLE,
      isSourceActive: effectiveIsSourceActive,
    });
    return createSseResponse(stream);
  };
}

/** 主动中止处理器工厂 */
export function createAgentAbortHandler(config: AgentResumeHandlerConfig = {}) {
  const getUser = config.getUser ?? getCurrentUser;

  return async function POST(req: Request): Promise<Response> {
    const user = await resolveUser(req, getUser);
    if (!user) {
      return jsonResponse({ error: '请先登录' }, 401);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: '请求体不是合法 JSON' }, 400);
    }
    const runId =
      typeof body === 'object' && body !== null && typeof (body as { runId?: unknown }).runId === 'string'
        ? (body as { runId: string }).runId.trim()
        : '';
    if (!runId) {
      return jsonResponse({ error: '缺少 runId' }, 400);
    }

    const registry = config.runRegistry ?? getDefaultRunRegistry();
    const result = registry.abort(runId, user.id);

    switch (result.outcome) {
      case 'aborted':
        return jsonResponse({ success: true, status: 'aborting' }, 200);
      case 'already_terminal':
        return jsonResponse({ success: true, status: result.status }, 200);
      case 'forbidden':
        return jsonResponse({ error: '无权停止该任务' }, 403);
      case 'not_found':
        return jsonResponse({ error: RUN_UNAVAILABLE, code: 'RUN_UNAVAILABLE' }, 410);
    }
  };
}
