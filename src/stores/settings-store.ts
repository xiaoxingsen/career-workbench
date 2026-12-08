import { create } from 'zustand';
import type { SynthesisScaleId, SynthesisStrategyDefinition } from '@/lib/career/types';
import { DEFAULT_SYNTHESIS_SCALE_ID } from '@/lib/career/optimizer/synthesis-presets';

export type BuiltinAIProvider = 'openai' | 'deepseek' | 'anthropic' | 'gemini';
export type AIProtocol = 'openai' | 'anthropic' | 'gemini';
export type AIProvider = BuiltinAIProvider | (string & {});

export interface BuiltinProviderPreset {
  id: BuiltinAIProvider;
  name: string;
  protocol: AIProtocol;
  baseURL: string;
  defaultModel: string;
  models: string[];
}

export interface CustomProviderDefinition {
  id: string;
  name: string;
  protocol: AIProtocol;
  baseURL: string;
  defaultModel: string;
  models: string[];
}

export const BUILTIN_PROVIDERS: BuiltinProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseURL: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o4-mini'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseURL: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    protocol: 'anthropic',
    baseURL: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022'],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.0-flash',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
  },
];

export const CUSTOM_PROVIDER_TEMPLATES: Array<{
  label: string;
  name: string;
  protocol: AIProtocol;
  baseURL: string;
  defaultModel: string;
  models: string[];
}> = [
  {
    label: '硅基流动 SiliconFlow',
    name: '硅基流动',
    protocol: 'openai',
    baseURL: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
  },
  {
    label: '通义千问 Qwen',
    name: '通义千问',
    protocol: 'openai',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
  },
  {
    label: '智谱 GLM',
    name: '智谱 GLM',
    protocol: 'openai',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-4-air'],
  },
  {
    label: '月之暗面 Kimi',
    name: 'Kimi',
    protocol: 'openai',
    baseURL: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k'],
  },
  {
    label: 'OpenRouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseURL: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
  },
  {
    label: 'Ollama 本地模型',
    name: 'Ollama 本地',
    protocol: 'openai',
    baseURL: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    models: ['qwen2.5:14b', 'deepseek-r1:14b', 'llama3.1:8b'],
  },
];

interface ProviderConfig {
  baseURL: string;
  model: string;
  apiKey: string;
}

interface SettingsStore {
  aiProvider: AIProvider;
  aiApiKey: string;
  aiBaseURL: string;
  aiModel: string;
  customProviders: CustomProviderDefinition[];
  defaultSynthesisScaleId: SynthesisScaleId;
  customSynthesisStrategies: SynthesisStrategyDefinition[];
  autoSave: boolean;
  autoSaveInterval: number;
  showLegacyModules: boolean;
  _hydrated: boolean;
  _syncing: boolean;

  setAIProvider: (provider: AIProvider) => void;
  setAIApiKey: (key: string) => void;
  setAIBaseURL: (url: string) => void;
  setAIModel: (model: string) => void;
  setDefaultSynthesisScaleId: (scaleId: SynthesisScaleId) => void;
  addCustomSynthesisStrategy: (input: {
    name: string;
    shortLabel?: string;
    description?: string;
    workPolicyPrompt: string;
    projectPolicyPrompt: string;
  }) => string;
  updateCustomSynthesisStrategy: (
    id: string,
    patch: Partial<Omit<SynthesisStrategyDefinition, 'id' | 'builtin'>>,
  ) => void;
  removeCustomSynthesisStrategy: (id: string) => void;
  addCustomProvider: (input: {
    name: string;
    protocol: AIProtocol;
    baseURL: string;
    defaultModel: string;
    models?: string[];
    apiKey?: string;
  }) => string;
  updateCustomProvider: (
    id: string,
    patch: Partial<Omit<CustomProviderDefinition, 'id'>> & { apiKey?: string },
  ) => void;
  removeCustomProvider: (id: string) => void;
  setAutoSave: (enabled: boolean) => void;
  setAutoSaveInterval: (interval: number) => void;
  setShowLegacyModules: (show: boolean) => void;
  hydrate: () => void;
}

const API_KEY_STORAGE_KEY = 'jade_api_key';
const PROVIDER_CONFIGS_KEY = 'jade_provider_configs';
const CUSTOM_PROVIDERS_KEY = 'jade_custom_providers';
const LEGACY_MODULES_KEY = 'jade_show_legacy_modules';
const SYNTHESIS_STRATEGIES_KEY = 'jade_synthesis_strategies_v1';
const DEFAULT_SYNTHESIS_SCALE_KEY = 'jade_default_synthesis_scale_v1';

const PROVIDER_DEFAULTS: Record<BuiltinAIProvider, ProviderConfig> = {
  openai: { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o', apiKey: '' },
  deepseek: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' },
  anthropic: { baseURL: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514', apiKey: '' },
  gemini: { baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash', apiKey: '' },
};

export function resolveProviderProtocol(
  providerId: string,
  customProviders: CustomProviderDefinition[] = [],
): 'openai' | 'deepseek' | 'anthropic' | 'gemini' {
  const custom = customProviders.find((p) => p.id === providerId);
  if (custom) return custom.protocol;
  if (providerId === 'deepseek' || providerId === 'anthropic' || providerId === 'gemini' || providerId === 'openai') {
    return providerId;
  }
  return 'openai';
}

function loadProviderConfigs(): Record<string, ProviderConfig> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PROVIDER_CONFIGS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, ProviderConfig>) : {};
  } catch {
    return {};
  }
}

function saveProviderConfigs(configs: Record<string, ProviderConfig>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PROVIDER_CONFIGS_KEY, JSON.stringify(configs));
  } catch { /* ignore */ }
}

function loadCustomProviders(): CustomProviderDefinition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_PROVIDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomProviderDefinition =>
        Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.baseURL === 'string'),
    );
  } catch {
    return [];
  }
}

function saveCustomProviders(list: CustomProviderDefinition[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CUSTOM_PROVIDERS_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

function loadCustomSynthesisStrategies(): SynthesisStrategyDefinition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SYNTHESIS_STRATEGIES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SynthesisStrategyDefinition =>
        Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.workPolicyPrompt === 'string'),
    );
  } catch {
    return [];
  }
}

function saveCustomSynthesisStrategies(list: SynthesisStrategyDefinition[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SYNTHESIS_STRATEGIES_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

function loadDefaultSynthesisScaleId(): SynthesisScaleId {
  if (typeof window === 'undefined') return DEFAULT_SYNTHESIS_SCALE_ID;
  try {
    const raw = localStorage.getItem(DEFAULT_SYNTHESIS_SCALE_KEY);
    return raw?.trim() || DEFAULT_SYNTHESIS_SCALE_ID;
  } catch {
    return DEFAULT_SYNTHESIS_SCALE_ID;
  }
}

function getFingerprint(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('jade_fingerprint');
}

function getHeaders(): Record<string, string> {
  const fp = getFingerprint();
  return {
    'Content-Type': 'application/json',
    ...(fp ? { 'x-fingerprint': fp } : {}),
  };
}

let syncTimeout: ReturnType<typeof setTimeout> | null = null;

function syncToServer(state: SettingsStore) {
  if (syncTimeout) clearTimeout(syncTimeout);
  syncTimeout = setTimeout(async () => {
    try {
      await fetch('/api/user/settings', {
        method: 'PUT',
        headers: getHeaders(),
        body: JSON.stringify({
          aiProvider: state.aiProvider,
          aiBaseURL: state.aiBaseURL,
          aiModel: state.aiModel,
          autoSave: state.autoSave,
          autoSaveInterval: state.autoSaveInterval,
        }),
      });
    } catch { /* ignore */ }
  }, 500);
}

function syncProviderConfig(state: SettingsStore) {
  const configs = loadProviderConfigs();
  configs[state.aiProvider] = {
    baseURL: state.aiBaseURL,
    model: state.aiModel,
    apiKey: state.aiApiKey,
  };
  saveProviderConfigs(configs);
}

function saveApiKeyLocally(key: string) {
  if (typeof window === 'undefined') return;
  try {
    if (key) localStorage.setItem(API_KEY_STORAGE_KEY, key);
    else localStorage.removeItem(API_KEY_STORAGE_KEY);
  } catch { /* ignore */ }
}

function loadApiKeyLocally(): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(API_KEY_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function getAIHeaders(): Record<string, string> {
  const { aiProvider, aiApiKey, aiBaseURL, aiModel, customProviders } = useSettingsStore.getState();
  const headers: Record<string, string> = {};
  const protocol = resolveProviderProtocol(aiProvider, customProviders);
  headers['x-provider'] = protocol;
  if (aiApiKey) headers['x-api-key'] = aiApiKey;
  if (aiBaseURL) headers['x-base-url'] = aiBaseURL;
  if (aiModel) headers['x-model'] = aiModel;
  return headers;
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  aiProvider: 'openai',
  aiApiKey: '',
  aiBaseURL: 'https://api.openai.com/v1',
  aiModel: 'gpt-4o',
  customProviders: [],
  defaultSynthesisScaleId: DEFAULT_SYNTHESIS_SCALE_ID,
  customSynthesisStrategies: [],
  autoSave: true,
  autoSaveInterval: 500,
  showLegacyModules: false,
  _hydrated: false,
  _syncing: false,

  setAIProvider: (provider) => {
    const { aiProvider: prev, aiBaseURL, aiModel, aiApiKey, customProviders } = get();
    const configs = loadProviderConfigs();
    configs[prev] = { baseURL: aiBaseURL, model: aiModel, apiKey: aiApiKey };
    saveProviderConfigs(configs);

    const cached = configs[provider];
    const customDef = customProviders.find((p) => p.id === provider);
    const builtinDef = BUILTIN_PROVIDERS.find((p) => p.id === provider);
    const fallback: ProviderConfig = customDef
      ? { baseURL: customDef.baseURL, model: customDef.defaultModel, apiKey: '' }
      : builtinDef
        ? { baseURL: builtinDef.baseURL, model: builtinDef.defaultModel, apiKey: '' }
        : PROVIDER_DEFAULTS.openai;
    const restored = cached || fallback;

    set({
      aiProvider: provider,
      aiBaseURL: restored.baseURL,
      aiModel: restored.model,
      aiApiKey: restored.apiKey,
    });
    saveApiKeyLocally(restored.apiKey);
    syncToServer(get());
  },

  setAIApiKey: (key) => {
    set({ aiApiKey: key });
    saveApiKeyLocally(key);
    syncProviderConfig(get());
  },

  setAIBaseURL: (url) => {
    set({ aiBaseURL: url });
    syncToServer(get());
    syncProviderConfig(get());
  },

  setAIModel: (model) => {
    set({ aiModel: model });
    syncToServer(get());
    syncProviderConfig(get());
  },

  addCustomProvider: (input) => {
    const { aiProvider: prev, aiBaseURL, aiModel, aiApiKey, customProviders } = get();
    const configs = loadProviderConfigs();
    configs[prev] = { baseURL: aiBaseURL, model: aiModel, apiKey: aiApiKey };

    const id = `custom-${crypto.randomUUID().slice(0, 8)}`;
    const cleanModel = input.defaultModel.trim() || 'gpt-4o';
    const extraModels = (input.models ?? []).map((m) => m.trim()).filter(Boolean);
    const models = Array.from(new Set([cleanModel, ...extraModels]));
    const def: CustomProviderDefinition = {
      id,
      name: input.name.trim() || '自定义供应商',
      protocol: input.protocol,
      baseURL: input.baseURL.trim(),
      defaultModel: cleanModel,
      models,
    };
    const nextList = [...customProviders, def];
    saveCustomProviders(nextList);

    const key = (input.apiKey ?? '').trim();
    configs[id] = { baseURL: def.baseURL, model: def.defaultModel, apiKey: key };
    saveProviderConfigs(configs);
    saveApiKeyLocally(key);

    set({
      customProviders: nextList,
      aiProvider: id,
      aiBaseURL: def.baseURL,
      aiModel: def.defaultModel,
      aiApiKey: key,
    });
    syncToServer(get());
    return id;
  },

  updateCustomProvider: (id, patch) => {
    const { customProviders, aiProvider, aiApiKey } = get();
    const nextList = customProviders.map((item) => {
      if (item.id !== id) return item;
      const defaultModel = patch.defaultModel !== undefined ? patch.defaultModel.trim() : item.defaultModel;
      const baseModels = patch.models !== undefined ? patch.models : item.models;
      const models = Array.from(new Set([defaultModel, ...baseModels.map((m) => m.trim())].filter(Boolean)));
      return {
        ...item,
        ...(patch.name !== undefined ? { name: patch.name.trim() || item.name } : {}),
        ...(patch.protocol !== undefined ? { protocol: patch.protocol } : {}),
        ...(patch.baseURL !== undefined ? { baseURL: patch.baseURL.trim() } : {}),
        defaultModel,
        models,
      };
    });
    saveCustomProviders(nextList);

    const updated = nextList.find((item) => item.id === id);
    if (updated) {
      const configs = loadProviderConfigs();
      const prevCfg = configs[id];
      const nextKey = patch.apiKey !== undefined ? patch.apiKey : (prevCfg?.apiKey ?? (aiProvider === id ? aiApiKey : ''));
      configs[id] = {
        baseURL: updated.baseURL,
        model: updated.defaultModel,
        apiKey: nextKey,
      };
      saveProviderConfigs(configs);
    }

    if (aiProvider === id && updated) {
      const nextKey = patch.apiKey !== undefined ? patch.apiKey : aiApiKey;
      set({
        customProviders: nextList,
        aiBaseURL: updated.baseURL,
        aiModel: updated.defaultModel,
        aiApiKey: nextKey,
      });
      saveApiKeyLocally(nextKey);
      syncToServer(get());
    } else {
      set({ customProviders: nextList });
    }
  },

  removeCustomProvider: (id) => {
    const { customProviders, aiProvider } = get();
    const nextList = customProviders.filter((item) => item.id !== id);
    saveCustomProviders(nextList);
    const configs = loadProviderConfigs();
    delete configs[id];
    saveProviderConfigs(configs);
    set({ customProviders: nextList });
    if (aiProvider === id) {
      get().setAIProvider('openai');
    }
  },

  setDefaultSynthesisScaleId: (scaleId) => {
    const clean = (scaleId || DEFAULT_SYNTHESIS_SCALE_ID).trim();
    set({ defaultSynthesisScaleId: clean });
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(DEFAULT_SYNTHESIS_SCALE_KEY, clean);
      } catch { /* ignore */ }
    }
  },

  addCustomSynthesisStrategy: (input) => {
    const id = `synth-${crypto.randomUUID().slice(0, 8)}`;
    const name = input.name.trim() || '自定义拼接策略';
    const def: SynthesisStrategyDefinition = {
      id,
      name,
      shortLabel: (input.shortLabel ?? name).trim().slice(0, 8) || name.slice(0, 8),
      description: (input.description ?? '').trim() || '用户自定义的跨素材工作/项目经历拼接规则',
      builtin: false,
      workPolicyPrompt: input.workPolicyPrompt.trim(),
      projectPolicyPrompt: input.projectPolicyPrompt.trim(),
    };
    const nextList = [...get().customSynthesisStrategies, def];
    saveCustomSynthesisStrategies(nextList);
    set({ customSynthesisStrategies: nextList, defaultSynthesisScaleId: id });
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(DEFAULT_SYNTHESIS_SCALE_KEY, id);
      } catch { /* ignore */ }
    }
    return id;
  },

  updateCustomSynthesisStrategy: (id, patch) => {
    const nextList = get().customSynthesisStrategies.map((item) => {
      if (item.id !== id) return item;
      const nextName = patch.name !== undefined ? patch.name.trim() || item.name : item.name;
      return {
        ...item,
        name: nextName,
        ...(patch.shortLabel !== undefined ? { shortLabel: patch.shortLabel.trim() || nextName.slice(0, 8) } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.workPolicyPrompt !== undefined ? { workPolicyPrompt: patch.workPolicyPrompt.trim() } : {}),
        ...(patch.projectPolicyPrompt !== undefined ? { projectPolicyPrompt: patch.projectPolicyPrompt.trim() } : {}),
      };
    });
    saveCustomSynthesisStrategies(nextList);
    set({ customSynthesisStrategies: nextList });
  },

  removeCustomSynthesisStrategy: (id) => {
    const nextList = get().customSynthesisStrategies.filter((item) => item.id !== id);
    saveCustomSynthesisStrategies(nextList);
    const prevDefault = get().defaultSynthesisScaleId;
    const nextDefault = prevDefault === id ? DEFAULT_SYNTHESIS_SCALE_ID : prevDefault;
    set({ customSynthesisStrategies: nextList, defaultSynthesisScaleId: nextDefault });
    if (typeof window !== 'undefined' && prevDefault === id) {
      try {
        localStorage.setItem(DEFAULT_SYNTHESIS_SCALE_KEY, nextDefault);
      } catch { /* ignore */ }
    }
  },

  setAutoSave: (enabled) => {
    set({ autoSave: enabled });
    syncToServer(get());
  },

  setAutoSaveInterval: (interval) => {
    set({ autoSaveInterval: interval });
    syncToServer(get());
  },

  setShowLegacyModules: (show) => {
    set({ showLegacyModules: show });
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(LEGACY_MODULES_KEY, show ? '1' : '0');
      } catch { /* ignore */ }
    }
  },

  hydrate: async () => {
    if (get()._hydrated) return;

    const apiKey = loadApiKeyLocally();
    const customProviders = loadCustomProviders();
    const customSynthesisStrategies = loadCustomSynthesisStrategies();
    const defaultSynthesisScaleId = loadDefaultSynthesisScaleId();
    let showLegacyModules = false;
    if (typeof window !== 'undefined') {
      try {
        showLegacyModules = localStorage.getItem(LEGACY_MODULES_KEY) === '1';
      } catch { /* ignore */ }
    }
    set({
      aiApiKey: apiKey,
      customProviders,
      customSynthesisStrategies,
      defaultSynthesisScaleId,
      showLegacyModules,
    });

    try {
      const res = await fetch('/api/user/settings', { headers: getHeaders() });
      if (res.ok) {
        const data = await res.json();
        const provider = (data.aiProvider === 'custom' || data.aiProvider === 'azure') ? 'openai' : data.aiProvider;
        set({
          ...(provider && { aiProvider: provider }),
          ...(data.aiBaseURL && { aiBaseURL: data.aiBaseURL }),
          ...(data.aiModel && { aiModel: data.aiModel }),
          ...(typeof data.autoSave === 'boolean' && { autoSave: data.autoSave }),
          ...(typeof data.autoSaveInterval === 'number' && { autoSaveInterval: data.autoSaveInterval }),
          _hydrated: true,
        });
        syncProviderConfig(get());
        return;
      }
    } catch { /* fall through */ }

    set({ _hydrated: true });
  },
}));

if (typeof window !== 'undefined') {
  useSettingsStore.getState().hydrate();
}
