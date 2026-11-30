import { NextRequest } from 'next/server';
import { generateText, type LanguageModel } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { extractAIConfig, getJsonProviderOptions, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { resolveProviderProtocol, useSettingsStore } from '@/stores/settings-store';
import { DE_AI_WRITING_RULES, optimizeExperienceText } from './model';
import { filterFactsForExport } from './service';
import type { Fact } from './types';

function mockLanguageModel(reply: string, onPrompt?: (prompt: string) => void): LanguageModel {
  return {
    specificationVersion: 'v3',
    provider: 'mock',
    modelId: 'deepseek-chat',
    supportedUrls: {},
    async doGenerate(options: { prompt?: unknown }) {
      onPrompt?.(JSON.stringify(options.prompt ?? ''));
      return {
        content: [{ type: 'text', text: reply }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('not used');
    },
  } as unknown as LanguageModel;
}

const makeFact = (id: string, section: string, group: string, text: string, kind: Fact['kind'] = 'bullet'): Fact => ({
  id,
  section,
  group,
  block: group,
  kind,
  text,
  tags: [],
  confirmed: true,
  delivery: 'live',
  numbers: [],
  sources: [{ file: '母简历.docx', location: '第 1 段' }],
});

describe('DeepSeek provider configuration', () => {
  it('resolves deepseek defaults and JSON provider options cleanly', () => {
    const req = new NextRequest('http://localhost/api/test', {
      headers: {
        'x-provider': 'deepseek',
        'x-api-key': 'sk-test-key',
      },
    });
    const cfg = extractAIConfig(req);
    expect(cfg.provider).toBe('deepseek');
    expect(cfg.baseURL).toBe('https://api.deepseek.com/v1');
    expect(cfg.model).toBe('deepseek-chat');
    expect(getJsonProviderOptions(cfg)).toEqual({
      openai: { response_format: { type: 'json_object' } },
    });
  });

  it('supports user-defined custom providers and localhost keyless endpoints', () => {
    const id = useSettingsStore.getState().addCustomProvider({
      name: '硅基流动',
      protocol: 'openai',
      baseURL: 'https://api.siliconflow.cn/v1',
      defaultModel: 'deepseek-ai/DeepSeek-V3',
      models: ['Qwen/Qwen2.5-72B-Instruct'],
      apiKey: 'sk-custom-demo',
    });

    const state = useSettingsStore.getState();
    expect(state.aiProvider).toBe(id);
    expect(state.aiBaseURL).toBe('https://api.siliconflow.cn/v1');
    expect(state.aiModel).toBe('deepseek-ai/DeepSeek-V3');
    expect(resolveProviderProtocol(id, state.customProviders)).toBe('openai');

    useSettingsStore.getState().updateCustomProvider(id, { defaultModel: 'Qwen/Qwen2.5-72B-Instruct' });
    expect(useSettingsStore.getState().aiModel).toBe('Qwen/Qwen2.5-72B-Instruct');

    useSettingsStore.getState().removeCustomProvider(id);
    expect(useSettingsStore.getState().customProviders.some((p) => p.id === id)).toBe(false);

    expect(isLocalBaseURL('http://localhost:11434/v1')).toBe(true);
    expect(isLocalBaseURL('https://api.openai.com/v1')).toBe(false);
    expect(() =>
      getModel({
        provider: 'openai',
        apiKey: '',
        baseURL: 'http://localhost:11434/v1',
        model: 'qwen2.5:14b',
      }),
    ).not.toThrow();
  });
});

describe('De-AI-ified experience optimizer', () => {
  it('injects anti-AI-cliche rules and returns risk flags transparently', async () => {
    let seenPrompt = '';
    const model = mockLanguageModel(
      JSON.stringify({
        text: '梳理了客服工单分流规则，将常见咨询的转人工率从 42% 压到 28%。',
        reason: '用具体动作和前后对比替代空话',
      }),
      (p) => {
        seenPrompt = p;
      },
    );

    const out = await optimizeExperienceText(model, {
      text: '协助搭建智能客服工单分流机制，使转人工率从 42% 下降至 28%。',
      section: '工作经历',
      group: '顺丰科技｜产品经理',
      style: 'natural',
    });

    expect(DE_AI_WRITING_RULES).toContain('抓手');
    expect(seenPrompt).toContain('去 AI 味强制约束');
    expect(out.suggested).toContain('转人工率从 42% 压到 28%');
    expect(out.style).toBe('natural');
    expect(out.riskFlags).toHaveLength(0);
  });
});

describe('Master resume export filtering (whole or multi-select)', () => {
  const facts: Fact[] = [
    makeFact('name', '基本信息', '姓名', '姓名：测试甲', 'field'),
    makeFact('h1', '工作经历', 'A公司｜PM', 'A公司｜PM　2024.01—2025.01', 'header'),
    makeFact('b1', '工作经历', 'A公司｜PM', '负责智能客服产品需求设计。'),
    makeFact('b2', '工作经历', 'A公司｜PM', '推动工单流转效率提升。'),
    makeFact('h2', '项目经历', 'AI 助手项目', 'AI 助手项目　2025.02', 'header'),
    makeFact('b3', '项目经历', 'AI 助手项目', '搭建工作流原型并验证效果。'),
  ];

  it('keeps all non-archived facts when no filter is supplied', () => {
    const out = filterFactsForExport(facts);
    expect(out.map((f) => f.id)).toEqual(['name', 'h1', 'b1', 'b2', 'h2', 'b3']);
  });

  it('auto-includes parent experience header when individual bullets are checked', () => {
    const out = filterFactsForExport(facts, { factIds: ['name', 'b2'] });
    expect(out.map((f) => f.id)).toEqual(['name', 'h1', 'b2']);
  });

  it('filters cleanly by section names when sections filter is given', () => {
    const out = filterFactsForExport(facts, { sections: ['项目经历'] });
    expect(out.map((f) => f.id)).toEqual(['h2', 'b3']);
  });
});
