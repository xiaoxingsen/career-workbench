import { NextRequest } from 'next/server';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';

export interface AIConfig {
  provider: string;
  apiKey: string;
  baseURL: string;
  model: string;
}

export function extractAIConfig(request: NextRequest): AIConfig {
  const provider = request.headers.get('x-provider') || 'openai';
  const apiKey = request.headers.get('x-api-key') || '';
  const defaultBaseURL = provider === 'deepseek' ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1';
  const defaultModel = provider === 'deepseek' ? 'deepseek-chat' : 'gpt-4o';
  const baseURL = request.headers.get('x-base-url') || defaultBaseURL;
  const model = request.headers.get('x-model') || defaultModel;
  return { provider, apiKey, baseURL, model };
}

export function isLocalBaseURL(baseURL?: string): boolean {
  if (!baseURL) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(baseURL.trim());
}

export function getModel(config: AIConfig, modelOverride?: string) {
  const localEndpoint = isLocalBaseURL(config.baseURL);
  if (!config.apiKey && !localEndpoint) {
    throw new AIConfigError('API key is required. Please configure it in Settings.');
  }
  const effectiveKey = config.apiKey || 'local-no-key';
  const modelId = modelOverride || config.model;

  switch (config.provider) {
    case 'anthropic': {
      const p = createAnthropic({ apiKey: effectiveKey, baseURL: config.baseURL || undefined });
      return p(modelId);
    }
    case 'gemini': {
      const p = createGoogleGenerativeAI({ apiKey: effectiveKey, baseURL: config.baseURL || undefined });
      return p(modelId);
    }
    case 'deepseek': {
      const p = createOpenAI({ apiKey: effectiveKey, baseURL: config.baseURL || 'https://api.deepseek.com/v1' });
      return p.chat(modelId);
    }
    default: {
      const p = createOpenAI({ apiKey: effectiveKey, baseURL: config.baseURL });
      return p.chat(modelId);
    }
  }
}

/**
 * Returns providerOptions for JSON mode — only applicable to OpenAI-compatible providers.
 */
export function getJsonProviderOptions(config: AIConfig) {
  if (config.provider === 'openai' || config.provider === 'deepseek') {
    return { openai: { response_format: { type: 'json_object' as const } } };
  }
  return {} as Record<string, never>;
}

export class AIConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIConfigError';
  }
}
