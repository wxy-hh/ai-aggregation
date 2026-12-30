/**
 * chart-request.ts —— 星座寰宇 · 首屏单次 JSON 请求门面（ADR-0095 D7）
 *
 * 前端调用星座首屏报告接口的唯一入口：
 * - 只发一次 JSON POST `/api/destiny/astrology/report`，收到完整 v2 JSON 后原子写 store 并写 v2 历史；
 * - 不再有 SSE 流式解析、解读降级、解读单独重试或匿名临时记录分支；
 * - 请求序号令牌防迟到覆盖：只有最新一次请求能写工作区与落历史；
 * - 超时 20s，非 2xx / 非 JSON / 结构不符抛中文 `ChartFactsRequestError`。
 */

import { authFetch } from '@/lib/api/client';
import { saveAstrologyHistoryRecord } from '@/lib/astrology/history';
import { useDestinyWorkspaceStore, type AstrologyErrorKind } from '@/stores/destiny-workspace-store';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import type { AstrologyChartFacts } from '@repo/destiny-engine/astrology';
import type { AstrologyChartAnalysis } from '@repo/destiny-engine/astrology';
import type { AstrologyInterpretationReport } from '@repo/destiny-engine/astrology';

/** 首屏报告端点 */
export const ASTROLOGY_REPORT_ENDPOINT = '/api/destiny/astrology/report';

/** 单次 JSON 请求超时上限（毫秒） */
const CHART_FACTS_TIMEOUT_MS = 20_000;

/** 失败档位：与工作区 AstrologyErrorKind 同名同义 */
export type ChartFactsRequestErrorKind = AstrologyErrorKind;

/** 首屏请求失败（携带失败原因档，门面据此映射 failAstrologySession） */
export class ChartFactsRequestError extends Error {
  readonly kind: ChartFactsRequestErrorKind;

  constructor(kind: ChartFactsRequestErrorKind, message: string) {
    super(message);
    this.name = 'ChartFactsRequestError';
    this.kind = kind;
  }
}

/** v2 首屏响应结构 */
export interface AstrologyReportResponseJson {
  schemaVersion: 2;
  chartFacts: AstrologyChartFacts;
  analysis: AstrologyChartAnalysis;
  report: AstrologyInterpretationReport;
}

/** 请求选项（测试可注入更短 timeoutMs） */
export type ChartFactsRequestOptions = {
  timeoutMs?: number;
};

/** 最近一次请求序号：单调递增，只有等于当前值才允许写 store / 落历史 */
let latestRequestToken = 0;
let latestAbortController: AbortController | null = null;

function toFormRequestBody(formData: AstrologyFormData): Record<string, unknown> {
  return {
    name: formData.name,
    birthDate: formData.birthDate,
    topic: formData.topic,
    timePrecision: formData.timePrecision,
    birthTime: formData.birthTime,
    approximateSlot: formData.approximateSlot,
    location: formData.location,
    localTimeDisambiguation: formData.localTimeDisambiguation || 'first',
  };
}

async function errorFromResponse(response: Response): Promise<ChartFactsRequestError> {
  let message =
    response.status === 400
      ? '出生资料校验未通过，请检查后重试'
      : response.status === 401
        ? '登录状态已失效，请重新登录后再试'
        : response.status === 403
          ? '当前账号暂无权限使用该功能'
          : '星盘计算服务暂时异常，请稍后重试';
  try {
    const payload = (await response.json()) as { error?: string | { message?: string }; message?: string } | null;
    const msg = typeof payload?.error === 'string' ? payload.error : payload?.error?.message || payload?.message;
    if (msg && typeof msg === 'string') message = msg;
  } catch {
    // 非 JSON 响应体沿用默认中文文案
  }
  const kind: ChartFactsRequestErrorKind = response.status === 400 ? 'validation' : 'model';
  return new ChartFactsRequestError(kind, message);
}

function isValidResponseShape(data: unknown): data is AstrologyReportResponseJson {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<AstrologyReportResponseJson>;
  return (
    d.schemaVersion === 2 &&
    Boolean(d.chartFacts && Array.isArray(d.chartFacts.planets)) &&
    Boolean(d.analysis && Array.isArray(d.analysis.houseRulers)) &&
    Boolean(d.report && Array.isArray(d.report.modules))
  );
}

async function executeSubmit(
  formData: AstrologyFormData,
  options: ChartFactsRequestOptions
): Promise<AstrologyReportResponseJson> {
  const token = ++latestRequestToken;
  const timeoutMs = options.timeoutMs ?? CHART_FACTS_TIMEOUT_MS;
  latestAbortController?.abort();
  const controller = new AbortController();
  latestAbortController = controller;

  useDestinyWorkspaceStore.getState().beginAstrologySession();

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await authFetch(ASTROLOGY_REPORT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toFormRequestBody(formData)),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw await errorFromResponse(response);
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream') || contentType.includes('text/html')) {
      throw new ChartFactsRequestError('unknown', '星盘接口返回格式异常，请稍后重试');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ChartFactsRequestError('unknown', '星盘接口返回内容无法解析，请稍后重试');
    }
    if (!isValidResponseShape(data)) {
      throw new ChartFactsRequestError('unknown', '星盘结果数据不完整，请稍后重试');
    }

    // 迟到响应整体丢弃：只有最新令牌允许落盘
    if (token !== latestRequestToken) {
      throw new ChartFactsRequestError('unknown', '本次结果已被更新的测算取代');
    }

    useDestinyWorkspaceStore.getState().applyAstrologyResult({
      chartFacts: data.chartFacts,
      analysis: data.analysis,
      report: data.report,
    });
    saveAstrologyHistoryRecord(formData, data.chartFacts, data.analysis, data.report);
    return data;
  } catch (error) {
    if (token !== latestRequestToken) throw error;
    const mapped =
      timedOut
        ? new ChartFactsRequestError('timeout', '星盘计算超时，请稍后重试')
        : error instanceof ChartFactsRequestError
          ? error
          : new ChartFactsRequestError('unknown', '网络连接异常，请检查网络后重试');
    useDestinyWorkspaceStore.getState().failAstrologySession(mapped.message, mapped.kind);
    throw mapped;
  } finally {
    clearTimeout(timer);
    if (latestAbortController === controller) latestAbortController = null;
  }
}

/** 前端唯一首屏请求门面 */
export const astrologySession = {
  /** 提交出生资料，单次 JSON 拿完整结果 */
  submit(formData: AstrologyFormData, options?: ChartFactsRequestOptions): Promise<AstrologyReportResponseJson> {
    return executeSubmit(formData, options ?? {});
  },
  /** 重试（与 submit 同一单次 JSON 流程，转发别名） */
  retryFacts(formData: AstrologyFormData, options?: ChartFactsRequestOptions): Promise<AstrologyReportResponseJson> {
    return executeSubmit(formData, options ?? {});
  },
  /** 中止在途请求并单调递增请求令牌防迟到覆盖；不写入错误态 */
  abort(_reason?: string): void {
    latestRequestToken += 1;
    latestAbortController?.abort();
    latestAbortController = null;
  },
};
