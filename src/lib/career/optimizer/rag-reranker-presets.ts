export type RerankerMode = 'local_structural' | 'rankllm' | 'cross_encoder';

export interface RerankerPreset {
  id: string;
  mode: RerankerMode;
  label: string;
  description: string;
  baseURL: string;
  model: string;
  requiresKey: boolean;
  useChatModel?: boolean;
}

export const RERANKER_PRESETS: RerankerPreset[] = [
  {
    id: 'rankllm_reuse_chat',
    mode: 'rankllm',
    label: 'RankLLM · 复用当前对话模型（免另配Key）',
    description: '滑动窗口 Listwise 列表重排（RankGPT / RankZephyr 范式），直接复用当前对话模型，无需额外 Key。',
    baseURL: '',
    model: '',
    requiresKey: false,
    useChatModel: true,
  },
  {
    id: 'rankllm_ollama',
    mode: 'rankllm',
    label: 'RankLLM · Ollama 本地（rank_zephyr / qwen2.5:7b）',
    description: '调用本地 Ollama 运行列表精排模型，完全离线免费。',
    baseURL: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    requiresKey: false,
    useChatModel: false,
  },
  {
    id: 'rankllm_siliconflow',
    mode: 'rankllm',
    label: 'RankLLM · 硅基流动轻量精排（Qwen2.5-7B）',
    description: '使用高性价比 7B 指令模型做滑动窗口列表重排。',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    requiresKey: true,
    useChatModel: false,
  },
  {
    id: 'rankllm_openai_mini',
    mode: 'rankllm',
    label: 'RankLLM · OpenAI gpt-4o-mini',
    description: '低延迟 Listwise 重排，适合中英文混排长文档。',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
    useChatModel: false,
  },
  {
    id: 'cross_siliconflow_bge',
    mode: 'cross_encoder',
    label: 'Cross-Encoder · 硅基流动 BAAI/bge-reranker-v2-m3',
    description: '标准 /v1/rerank Cross-Encoder 精排接口，支持中文。',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-reranker-v2-m3',
    requiresKey: true,
    useChatModel: false,
  },
  {
    id: 'cross_jina',
    mode: 'cross_encoder',
    label: 'Cross-Encoder · Jina Reranker v2',
    description: 'Jina 多语言交叉编码精排接口。',
    baseURL: 'https://api.jina.ai/v1',
    model: 'jina-reranker-v2-base-multilingual',
    requiresKey: true,
    useChatModel: false,
  },
];
