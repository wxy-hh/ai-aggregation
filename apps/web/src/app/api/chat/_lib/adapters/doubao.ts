/**
 * 豆包 (Doubao) — ChatProviderAdapter
 *
 * 豆包使用 Responses API，SSE 事件格式与 OpenAI 不同，
 * 需要自定义解析逻辑，同时支持多模态附件。
 *
 * 推理流打捞：doubao-seed-evolving 等推理模型的
 * `response.reasoning_summary_text.delta` 增量会被映射为契约
 * `reasoning-delta` 事件透传给前端（此前被直接丢弃）；
 * 中断/失败语义遵循 spec §6 D1：判定产出时 text 与 reasoning 任一非空即算有产出。
 */

import { normalizeUsage } from '@/lib/ai-usage';
import { getDoubaoIncompleteWarning } from '../../doubao-warning';
import { ProviderClientError, type ChatContext, type ChatProviderAdapter } from '../types';
import { encodeSseEvent } from '../sse';
import { resolveChatStreamUsage } from '../chat-usage';
import type { WireAttachment, WireMessage } from '@repo/shared';

// 豆包多模态内容类型
type DoubaoContentPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string }
  | { type: 'input_file'; file_id: string };

/** 将消息转换为豆包多模态格式 */
function convertToDoubaoInput(
  msgs: WireMessage[]
): Array<{ role: string; content: string | DoubaoContentPart[] }> {
  return msgs.map((msg) => {
    if (msg.attachments && msg.attachments.length > 0) {
      const parts: DoubaoContentPart[] = [];
      for (const a of msg.attachments) {
        if (a.type === 'image' && a.imageUrl) {
          parts.push({ type: 'input_image', image_url: a.imageUrl });
        } else if (a.type === 'file' && a.fileId) {
          parts.push({ type: 'input_file', file_id: a.fileId });
        }
      }
      if (msg.content.trim()) {
        parts.push({ type: 'input_text', text: msg.content });
      }
      return { role: msg.role, content: parts };
    }
    return { role: msg.role, content: msg.content };
  });
}

/** 等待豆包文件处理就绪 */
async function waitForFileReady(
  fileId: string,
  arkApiKey: string,
  arkBaseUrl: string,
  maxWaitTime = 8000
): Promise<boolean> {
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitTime) {
    try {
      const res = await fetch(`${arkBaseUrl}/files/${fileId}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${arkApiKey}` },
      });
      if (res.ok) {
        const result = await res.json();
        if (result.status === 'active') return true;
        if (result.status === 'error' || result.status === 'failed') return false;
      }
      await new Promise((r) => setTimeout(r, 500));
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

/** 解析豆包 API 错误为友好提示 */
function parseDoubaoError(errorText: string): string {
  try {
    const data = JSON.parse(errorText);
    const msg: string = data?.error?.message || '';
    const code: string = data?.error?.code || '';

    if (msg.includes('invalid state: processing'))
      return '文件正在处理中，请等待几秒钟后重试。大文件需要更长的处理时间。';
    if (code === 'RateLimitExceeded' || msg.includes('System protection triggered by request burst') || msg.includes('request burst') || msg.toLowerCase().includes('rate limit'))
      return '当前请求过于频繁，已触发系统保护机制。请稍等 1-2 分钟后重试，并避免短时间内连续发送。';
    if (msg.includes('exceeds the maximum allowed total pixels')) {
      const currentMatch = msg.match(/Current dimensions:.*?=\s*(\d+)\s*pixels/);
      const maxMatch = msg.match(/Maximum allowed:\s*(\d+)\s*pixels/);
      if (currentMatch && maxMatch) {
        const cur = parseInt(currentMatch[1]);
        const max = parseInt(maxMatch[1]);
        return `豆包 API 限制：PDF 总像素数超限（当前 ${(cur / 1e6).toFixed(1)}MP，最大 ${(max / 1e6).toFixed(1)}MP）。请尝试：1) 减少 PDF 页数 2) 压缩 PDF 分辨率 3) 分批上传`;
      }
      return '豆包 API 限制：PDF 总像素数超限（最大支持 3600 万像素）。请尝试减少 PDF 页数或压缩分辨率后重试。';
    }
    if (msg.includes('file type not supported'))
      return '不支持的文件类型。目前仅支持 PDF 格式的文件。';
    if (msg) return `处理失败: ${msg}`;
    return '请求失败，请稍后重试';
  } catch {
    return '请求失败，请稍后重试';
  }
}

export class DoubaoAdapter implements ChatProviderAdapter {
  constructor(
    private arkApiKey: string,
    private arkBaseUrl: string
  ) {}

  async stream(ctx: ChatContext): Promise<ReadableStream<Uint8Array>> {
    // 等待文件附件就绪
    const fileAttachments = ctx.messages
      .flatMap((m) => m.attachments || [])
      .filter((a): a is WireAttachment & { fileId: string } => a.type === 'file' && !!a.fileId);

    for (const attachment of fileAttachments) {
      const isReady = await waitForFileReady(attachment.fileId, this.arkApiKey, this.arkBaseUrl);
      if (!isReady) {
        throw new ProviderClientError(400, '文件正在处理中，请稍后重试。大文件需要更长的处理时间。');
      }
    }

    const input = convertToDoubaoInput(ctx.messages);
    // 不传 max_output_tokens：doubao-seed-evolving 等推理模型的该上限同时约束
    // reasoning + 正文（与 destiny copilot 同一结论）。多轮对话中思考变长，
    // 2048 预算会被 reasoning 独占（实测 reasoning_tokens=2048、正文=0），
    // 上游返回 incomplete/length，适配器零文本分支向前端发 error，
    // 表现为「第一轮正常、第二轮无返回」。超预留部分由结算侧 billing_pending 对账兜底。
    const requestBody = {
      model: ctx.model,
      input,
      stream: true,
      temperature: 0.7,
      top_p: 0.9,
    };

    console.log('[chat] 豆包 API 调用:', {
      model: ctx.model,
      messagesCount: ctx.messages.length,
      hasAttachments: ctx.messages.some((m) => m.attachments && m.attachments.length > 0),
    });

    const response = await fetch(`${this.arkBaseUrl}/responses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.arkApiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: ctx.signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[chat] 豆包 API 错误:', {
        status: response.status,
        body: errorText,
      });
      const friendlyError = parseDoubaoError(errorText);
      throw new ProviderClientError(response.status, friendlyError);
    }

    if (!response.body) {
      throw new ProviderClientError(500, '上游未返回响应体');
    }

    // 解析豆包 Responses API 的 SSE 流
    return this.parseDoubaoSseStream(response.body, ctx);
  }

  private parseDoubaoSseStream(
    body: ReadableStream<Uint8Array>,
    ctx: ChatContext
  ): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let usage: ReturnType<typeof normalizeUsage> | null = null;
    let text = '';
    // 推理累计文本：与正文 text 平行累计，仅用于 D1 产出判定，不进 onFinish.outputText
    let reasoning = '';
    // 终态只发一次（ADR-0074）：正常收尾与异常收尾共享这一个守卫
    let terminalSent = false;

    return new ReadableStream({
      async start(controller) {
        try {
          let buffer = '';
          let hasSentDone = false;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() || '';

            for (const block of blocks) {
              const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
              const dataLine = lines.find((l) => l.startsWith('data: '));
              if (!dataLine) continue;

              try {
                const jsonStr = dataLine.slice(6);
                if (jsonStr === '[DONE]') {
                  hasSentDone = true;
                  // 不立即发送终态事件：需等流结束后再检查是否有文本输出，
                  // 若为空应上报 failed 终态，避免前端展示空消息。
                  break;
                }

                const data = JSON.parse(jsonStr);

                if (data.type === 'response.output_text.delta') {
                  const content = data.delta;
                  if (content) {
                    text += content;
                    controller.enqueue(encodeSseEvent({ type: 'text-delta', text: content }));
                  }
                } else if (data.type === 'response.reasoning_summary_text.delta') {
                  // 推理增量：映射为契约 reasoning-delta 透传给前端。
                  // 任何解析异常静默降级：记 warn 跳过该帧，绝不阻断正文流（spec §4.2 降级 C）。
                  try {
                    const delta = data.delta;
                    if (typeof delta === 'string' && delta) {
                      reasoning += delta;
                      controller.enqueue(encodeSseEvent({ type: 'reasoning-delta', text: delta }));
                    }
                  } catch (reasoningError) {
                    console.warn('[chat] 豆包推理增量帧处理失败，已跳过:', reasoningError);
                  }
                } else if (
                  data.type === 'response.done' ||
                  data.type === 'response.completed' ||
                  data.type === 'response.incomplete'
                ) {
                  const usagePayload =
                    data.response?.usage ?? data.usage ?? data.response?.metadata?.usage ?? null;
                  if (usagePayload) {
                    usage = normalizeUsage(usagePayload);
                  }
                  hasSentDone = true;
                  const warning = getDoubaoIncompleteWarning(data);
                  if (warning) {
                    controller.enqueue(encodeSseEvent({ type: 'warning', warning }));
                  }
                  // 不立即发送终态事件：需等流结束后再检查是否有文本输出，
                  // 若为空应上报 failed 终态，避免前端展示空消息。
                  break;
                }
              } catch (e) {
                if (e instanceof SyntaxError) continue;
                console.error('[chat] SSE 解析失败:', e);
              }
            }
            if (hasSentDone) break;
          }

          // 上游流已关闭：判定完成态并报告给 handler（结算统一由 QuotaSession.finalize 处理，评审 C1）。
          // 正常响应的最后必有 response.done/completed/incomplete（含 usage）；
          // 若未收到任何结束事件即为异常（部署超时截断、网络中断或上游空流），
          // 不能再静默补发成功终态——前端会把空回答当作「调用成功」展示。
          if (hasSentDone) {
            // 关键修复：即使收到 response.done，也要检查是否有产出。
            // D1：产出判定扩展为 text || reasoning 任一非空（推理-only 也算有产出）。
            // 若两者皆空（模型成功完成但无输出），应标记为 failed 而非 success，
            // 否则前端会把空回答当作「调用成功」展示为空消息。
            if (!text && !reasoning) {
              // 上游空流：错误终态 + 释放预留（无产出不扣费，取消应退款）
              terminalSent = true;
              const terminal = await ctx.onFinish({
                outcome: 'failed',
                usage: null,
                outputText: '',
                reason: '模型未返回任何内容',
                billable: true,
                errorMessage: '模型未返回任何内容，请重试',
              });
              controller.enqueue(encodeSseEvent(terminal));
            } else {
              // 有产出（正文或推理）：发送终态并结算为 success；
              // outputText 与估算入参始终只传正文 text（推理不进合规审计文本）
              terminalSent = true;
              const terminal = await ctx.onFinish({
                outcome: 'success',
                usage,
                outputText: text,
                billable: true,
                displayUsage: resolveChatStreamUsage(usage, ctx.messages, text),
              });
              controller.enqueue(encodeSseEvent(terminal));
            }
          } else if (text || reasoning) {
            // 截断但已有产出（D1：推理-only 截断同样算 partial，正常结算）：
            // 先补发 warning，再在完成事实闭环后发终态，让前端正常收尾
            terminalSent = true;
            const terminal = await ctx.onFinish({
              outcome: 'partial',
              usage,
              outputText: text,
              reason: '上游流截断',
              billable: true,
            });
            controller.enqueue(
              encodeSseEvent({ type: 'warning', warning: '回答在此处被截断，内容可能不完整' })
            );
            controller.enqueue(encodeSseEvent(terminal));
          } else {
            // 上游空流：错误终态 + 释放预留（无产出不扣费，取消应退款）
            terminalSent = true;
            const terminal = await ctx.onFinish({
              outcome: 'failed',
              usage: null,
              outputText: '',
              reason: '模型未返回任何内容',
              billable: true,
              errorMessage: '模型未返回任何内容，请重试',
            });
            controller.enqueue(encodeSseEvent(terminal));
          }
          controller.close();
        } catch (error) {
          console.error('[chat] 豆包流错误:', error);
          // 有产出（正文或推理，D1）→ partial；完全无产出 → failed（取消应退款），结算交给 handler 侧 QuotaSession
          const reason = error instanceof Error ? error.message : String(error);
          // 终态只发一次：若异常路径之前已发出终态帧，不再补发第二帧（ADR-0074）
          if (!terminalSent) {
            terminalSent = true;
            try {
              const terminal = await ctx.onFinish({
                outcome: text || reasoning ? 'partial' : 'failed',
                usage,
                outputText: text,
                reason,
                billable: true,
                errorMessage: text || reasoning ? undefined : reason,
              });
              controller.enqueue(encodeSseEvent(terminal));
            } catch {
              // 兜底：完成事实上报失败时仍发唯一终态帧，避免前端无限等待。
              // 配额释放由 chat-handler 的 onFinish 统一兜底（幂等 release），
              // 本层不再自行结算，也不绕过完成生命周期。
              controller.enqueue(
                encodeSseEvent({ type: 'stream_end', outcome: 'failed', error: reason })
              );
            }
          }
          // 用 close 而非 error 收尾：error 会清空已入队帧，导致唯一终态帧读不到
          controller.close();
        } finally {
          reader.releaseLock();
        }
      },
    });
  }
}

