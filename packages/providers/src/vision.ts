/**
 * 视觉理解预处理层（VisionPreprocessingLayer，PRD-06 / ADR-0093）
 *
 * 将飞书入站图片通过多模态视觉大模型提纯为结构化摘要、风格标签、OCR 文本与 Markdown，
 * 供 R3/R7 视觉入库与 R4 多模态上下文注入复用；默认硅基流动，可通过环境变量切换。
 */

export type VisionProviderName = 'siliconflow' | 'doubao' | 'zhipu';

export interface VisionAnalyzeInput {
  /** 图片字节内容（优先自动转 base64 data URL 发给视觉模型） */
  imageBuffer: Buffer;
  mimeType?: string;
  fileName?: string;
  userPrompt?: string;
}

export interface VisionAnalyzeResult {
  summary: string;
  styleTags: string[];
  ocrText: string;
  markdown: string;
  provider: VisionProviderName;
  model: string;
}

export interface VisionAnalyzeDependencies {
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

interface VisionProviderEndpoint {
  baseUrl: string;
  apiKeyEnv: string;
  defaultModel: string;
}

const VISION_PROVIDER_ENDPOINTS: Record<VisionProviderName, VisionProviderEndpoint> = {
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
  },
  doubao: {
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    apiKeyEnv: 'ARK_API_KEY',
    defaultModel: 'doubao-1-5-vision-pro-32k-250115',
  },
  zhipu: {
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKeyEnv: 'ZHIPU_API_KEY',
    defaultModel: 'glm-4v-flash',
  },
};

const VISION_SYSTEM_PROMPT = `你是一个专业的视觉信息提纯引擎。请分析用户传入的图片，严格返回一个 JSON 对象（不要使用多余前缀寒暄），字段如下：
{
  "summary": "用 2-4 句简体中文准确描述图片主体内容、版式构图与视觉特征",
  "styleTags": ["风格标签1", "构图/配色标签2", "场景标签3"],
  "ocrText": "完整提取图片中清晰可见的中英文文字、数字与标题；若无文字返回空字符串"
}`;

function resolveVisionConfig(env: NodeJS.ProcessEnv): {
  provider: VisionProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
} {
  const rawProvider = (env.VISION_PROVIDER || 'siliconflow').trim().toLowerCase();
  const provider: VisionProviderName =
    rawProvider === 'doubao' || rawProvider === 'zhipu' ? rawProvider : 'siliconflow';

  const endpoint = VISION_PROVIDER_ENDPOINTS[provider];
  const baseUrlOverride =
    provider === 'siliconflow'
      ? env.SILICONFLOW_API_URL
      : provider === 'doubao'
        ? env.ARK_BASE_URL
        : env.ZHIPU_API_URL;
  const baseUrl = (env.VISION_BASE_URL || baseUrlOverride || endpoint.baseUrl).replace(/\/+$/, '');
  const apiKey = (env[endpoint.apiKeyEnv] || '').trim();
  const model = (env.VISION_MODEL || endpoint.defaultModel).trim();

  if (!apiKey) {
    throw new Error(`视觉预处理服务未配置密钥，请检查环境变量 ${endpoint.apiKeyEnv}`);
  }

  return { provider, baseUrl, apiKey, model };
}

function parseVisionModelContent(rawContent: string): {
  summary: string;
  styleTags: string[];
  ocrText: string;
} {
  const cleaned = rawContent
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : '未能提取图片画面摘要';
    const styleTags = Array.isArray(parsed.styleTags)
      ? parsed.styleTags
          .filter((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim()))
          .slice(0, 8)
      : [];
    const ocrText = typeof parsed.ocrText === 'string' ? parsed.ocrText.trim() : '';
    return { summary, styleTags, ocrText };
  } catch {
    return {
      summary: rawContent.trim().slice(0, 600) || '已完成图片内容理解',
      styleTags: [],
      ocrText: '',
    };
  }
}

function buildVisionMarkdown(input: {
  fileName?: string;
  summary: string;
  styleTags: string[];
  ocrText: string;
}): string {
  const lines: string[] = [];
  lines.push(`# ${input.fileName ? `图片提纯 · ${input.fileName}` : '图片视觉理解记录'}`);
  lines.push('');
  lines.push('## 画面摘要');
  lines.push(input.summary);
  if (input.styleTags.length > 0) {
    lines.push('');
    lines.push('## 视觉风格与构图标签');
    lines.push(input.styleTags.map((t) => `- ${t}`).join('\n'));
  }
  if (input.ocrText) {
    lines.push('');
    lines.push('## 图中文字（OCR）');
    lines.push(input.ocrText);
  }
  return lines.join('\n');
}

/**
 * 调用配置的多模态视觉模型提取图片结构化理解
 */
export async function analyzeImageWithVision(
  input: VisionAnalyzeInput,
  deps: VisionAnalyzeDependencies = {}
): Promise<VisionAnalyzeResult> {
  if (!input.imageBuffer || input.imageBuffer.length === 0) {
    throw new Error('图片内容为空，无法执行视觉预处理');
  }

  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchFn ?? fetch;
  const config = resolveVisionConfig(env);

  const mime = input.mimeType || 'image/png';
  const dataUrl = `data:${mime};base64,${input.imageBuffer.toString('base64')}`;

  const userInstruction = input.userPrompt?.trim()
    ? `请结合以下用户意图重点提纯图片信息：${input.userPrompt.trim()}`
    : '请全面提纯这张图片中的主体内容、构图风格与文字信息。';

  const response = await fetchFn(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.2,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: userInstruction },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `视觉模型调用失败（HTTP ${response.status}）：${errText.slice(0, 160) || '上游服务暂不可用'}`
    );
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const rawContent = json.choices?.[0]?.message?.content ?? '';
  if (!rawContent || !rawContent.trim()) {
    throw new Error('视觉模型未返回有效识别内容');
  }

  const parsed = parseVisionModelContent(rawContent);
  return {
    ...parsed,
    markdown: buildVisionMarkdown({
      fileName: input.fileName,
      ...parsed,
    }),
    provider: config.provider,
    model: config.model,
  };
}
