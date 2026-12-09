import type { AgentImageAttachment } from '../types';

export interface VisionSupportCheck {
  supported: boolean;
  confidence: 'override' | 'known' | 'unknown';
  reason: string;
}

const KNOWN_VISION_MODEL_RE =
  /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-4-turbo|gpt-4-vision|\bo[134](?!-mini\b)|claude-3|claude-4|claude-(?:sonnet|opus|haiku)-4|gemini-1\.5|gemini-2|gemini-3|qwen[\w.-]*vl|llava|bakllava|moondream|minicpm-v|internvl|cogvlm|glm-4(?:\.\d)?v|gemma-?3|llama-?3\.2[\w.-]*vision|llama-?4|pixtral|kimi-vl|step-1v|doubao[\w.-]*vision|yi-vision|deepseek-vl|vision|multimodal/i;

const KNOWN_TEXT_ONLY_MODEL_RE =
  /deepseek-chat|deepseek-reasoner|deepseek-r1|deepseek-v3|gpt-3\.5|text-embedding|bge-|nomic-embed|qwen2\.5(?!.*vl)|llama3\.1/i;

/**
 * Checks whether the active provider + model supports multimodal image inputs.
 * Explicit user overrides on custom providers take highest precedence.
 */
export function checkModelVisionSupport(input: {
  provider?: string;
  model?: string;
  customSupportsVision?: boolean | null;
}): VisionSupportCheck {
  const model = (input.model ?? '').trim();

  if (typeof input.customSupportsVision === 'boolean') {
    return input.customSupportsVision
      ? {
          supported: true,
          confidence: 'override',
          reason: `已在自定义供应商中标记「${model || '当前模型'}」支持图片多模态输入`,
        }
      : {
          supported: false,
          confidence: 'override',
          reason: `已在自定义供应商中关闭「${model || '当前模型'}」的图片输入支持`,
        };
  }

  if (model && KNOWN_VISION_MODEL_RE.test(model)) {
    return {
      supported: true,
      confidence: 'known',
      reason: `当前模型「${model}」支持图片多模态输入`,
    };
  }

  if (model && KNOWN_TEXT_ONLY_MODEL_RE.test(model)) {
    return {
      supported: false,
      confidence: 'known',
      reason: `当前模型「${model}」为纯文本模型，暂不支持图片理解（建议切换 GPT-4o / Claude / Gemini / Ollama qwen2.5vl 等视觉模型）`,
    };
  }

  return {
    supported: false,
    confidence: 'unknown',
    reason: `无法确定「${model || '当前模型'}」是否支持视觉输入；若接口支持看图，可在设置中勾选支持多模态或点「仍尝试发送」`,
  };
}

/** Detects upstream API 400 errors triggered by sending images to a text-only model. */
export function isVisionUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /image_url|does not support image|multimodal|vision.*not support|unknown variant.*image_url|content must be a string|cannot read.*image|invalid.*image/i.test(
    msg,
  );
}

const VALID_DATA_URL_RE = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

/** Validates and caps image attachments received from client or persisted messages. */
export function sanitizeImageAttachments(raw: unknown): AgentImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const results: AgentImageAttachment[] = [];
  for (const item of raw) {
    if (results.length >= 4) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const dataUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';
    if (!dataUrl || dataUrl.length > 2_800_000) continue;
    const match = VALID_DATA_URL_RE.exec(dataUrl);
    if (!match) continue;
    const detectedMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const mimeType =
      typeof obj.mimeType === 'string' && /^image\//i.test(obj.mimeType.trim())
        ? obj.mimeType.trim().toLowerCase()
        : detectedMime;
    const name =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 80)
        : `图片_${results.length + 1}`;
    const id =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `img-${results.length + 1}`;
    results.push({
      id,
      name,
      mimeType,
      dataUrl,
      ...(typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes)
        ? { sizeBytes: Math.max(0, Math.round(obj.sizeBytes)) }
        : {}),
      ...(typeof obj.width === 'number' && Number.isFinite(obj.width)
        ? { width: Math.max(1, Math.round(obj.width)) }
        : {}),
      ...(typeof obj.height === 'number' && Number.isFinite(obj.height)
        ? { height: Math.max(1, Math.round(obj.height)) }
        : {}),
    });
  }
  return results;
}
