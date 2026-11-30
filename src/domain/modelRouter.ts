import { ModelConfig } from '../contracts/types';

export const SEEDED_MODELS: ModelConfig[] = [
  {
    id: 'auto',
    name: 'Auto (智能自动路由)',
    provider: 'AUTO',
    provider_label: 'Auto Router',
    model_string: 'auto-intent-router',
    description: '根据任务意图（推理、编码、中文知识问答、集群运维）及服务端已配置密钥自动选择最优模型。',
    configured: true,
    context_window: 256000,
    cost_per_1k_input: 0,
    cost_per_1k_output: 0,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: true,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'openai_gpt4o',
    name: 'GPT-4o',
    provider: 'OPENAI',
    provider_label: 'OpenAI',
    model_string: 'gpt-4o',
    api_key_env: 'OPENAI_API_KEY',
    base_url: 'https://api.openai.com/v1',
    description: 'OpenAI 旗舰多模态与工具编排模型',
    context_window: 128000,
    cost_per_1k_input: 0.0025,
    cost_per_1k_output: 0.01,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: true,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'openai_gpt4o_mini',
    name: 'GPT-4o Mini',
    provider: 'OPENAI',
    provider_label: 'OpenAI',
    model_string: 'gpt-4o-mini',
    api_key_env: 'OPENAI_API_KEY',
    base_url: 'https://api.openai.com/v1',
    description: 'OpenAI 高性价比轻量问答与结构化提取模型',
    context_window: 128000,
    cost_per_1k_input: 0.00015,
    cost_per_1k_output: 0.0006,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: true,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'qwen_max',
    name: 'Qwen-Max (通义千问)',
    provider: 'QWEN',
    provider_label: '通义千问 (Qwen)',
    model_string: 'qwen-max',
    api_key_env: 'DASHSCOPE_API_KEY',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    description: '阿里云百炼通义千问旗舰模型，擅长中文复杂分析与工具调用',
    context_window: 128000,
    cost_per_1k_input: 0.0028,
    cost_per_1k_output: 0.011,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'qwen_plus',
    name: 'Qwen-Plus (通义千问)',
    provider: 'QWEN',
    provider_label: '通义千问 (Qwen)',
    model_string: 'qwen-plus',
    api_key_env: 'DASHSCOPE_API_KEY',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    description: '通义千问均衡性能模型，兼顾响应速度与推理能力',
    context_window: 131072,
    cost_per_1k_input: 0.00055,
    cost_per_1k_output: 0.0016,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'doubao_pro_32k',
    name: 'Doubao-1.5-Pro-32k (豆包)',
    provider: 'DOUBAO',
    provider_label: '字节豆包 (Doubao)',
    model_string: 'doubao-1-5-pro-32k-250115',
    api_key_env: 'ARK_API_KEY',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    description: '火山引擎方舟 Doubao 旗舰大模型（需配合 ARK_API_KEY 或 DOUBAO_ENDPOINT_ID）',
    context_window: 32768,
    cost_per_1k_input: 0.0008,
    cost_per_1k_output: 0.002,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'deepseek_chat',
    name: 'DeepSeek-V3 (Chat)',
    provider: 'DEEPSEEK',
    provider_label: 'DeepSeek',
    model_string: 'deepseek-chat',
    api_key_env: 'DEEPSEEK_API_KEY',
    base_url: 'https://api.deepseek.com/v1',
    description: 'DeepSeek-V3 通用与代码高性价比主力模型',
    context_window: 65536,
    cost_per_1k_input: 0.00027,
    cost_per_1k_output: 0.0011,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'deepseek_reasoner',
    name: 'DeepSeek-R1 (Reasoner)',
    provider: 'DEEPSEEK',
    provider_label: 'DeepSeek',
    model_string: 'deepseek-reasoner',
    api_key_env: 'DEEPSEEK_API_KEY',
    base_url: 'https://api.deepseek.com/v1',
    description: 'DeepSeek-R1 深度思维链推理模型，适合排障规划与架构校验',
    context_window: 65536,
    cost_per_1k_input: 0.00055,
    cost_per_1k_output: 0.00219,
    capabilities: {
      supports_structured_output: false,
      supports_tools: false,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'model_gemini_2_5_pro',
    name: 'Gemini 2.5 Pro',
    provider: 'GOOGLE_GEMINI',
    provider_label: 'Google Gemini',
    model_string: 'gemini-2.5-pro',
    api_key_env: 'GEMINI_API_KEY',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    description: 'Google 百万上下文多模态与长程规划推理模型',
    context_window: 1048576,
    cost_per_1k_input: 0.00125,
    cost_per_1k_output: 0.005,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: true,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: false,
  },
  {
    id: 'fake_fast_model',
    name: 'Deterministic Policy Sandbox',
    provider: 'FAKE',
    provider_label: 'Sandbox',
    model_string: 'fake-deterministic-v1',
    configured: true,
    description: '零外部计费的本地确定性策略仿真引擎',
    context_window: 128000,
    cost_per_1k_input: 0,
    cost_per_1k_output: 0,
    capabilities: {
      supports_structured_output: true,
      supports_tools: true,
      supports_vision: false,
      supports_streaming: true,
    },
    is_active: true,
    is_fake: true,
  },
];

const ALLOWLISTED_PROVIDER_HOSTS = new Set([
  'api.openai.com',
  'api.deepseek.com',
  'dashscope.aliyuncs.com',
  'ark.cn-beijing.volces.com',
]);

export function enrichModelsWithEnv(
  models: ModelConfig[],
  env: Record<string, string | undefined> = process.env,
): ModelConfig[] {
  return models.map((m) => {
    if (m.provider === 'AUTO' || m.provider === 'FAKE' || m.is_fake) {
      return { ...m, configured: true };
    }
    const keyConfigured = m.api_key_env ? Boolean(env[m.api_key_env]?.trim()) : false;
    return { ...m, configured: keyConfigured };
  });
}

export interface ModelRouteDecision {
  requestedModelId: string;
  selectedModelId: string;
  selectedModelName: string;
  selectedProvider: ModelConfig['provider'];
  selectedModelString: string;
  executionMode: 'auto' | 'fast' | 'balanced' | 'deep';
  liveConfigured: boolean;
  fallbackUsed: boolean;
  routingReason: string;
}

export function resolveModelRoute(params: {
  requestedModelId?: string;
  executionMode?: 'auto' | 'fast' | 'balanced' | 'deep';
  prompt: string;
  tools?: string[];
  models?: ModelConfig[];
  env?: Record<string, string | undefined>;
}): ModelRouteDecision {
  const env = params.env || process.env;
  const catalog = enrichModelsWithEnv(
    params.models && params.models.length > 0 ? params.models : SEEDED_MODELS,
    env,
  );
  const requestedId = (params.requestedModelId || 'auto').trim() || 'auto';
  const mode = params.executionMode || 'auto';
  const promptLower = (params.prompt || '').toLowerCase();

  if (requestedId !== 'auto') {
    const exact = catalog.find((m) => m.id === requestedId || m.model_string === requestedId);
    if (exact) {
      const liveConfigured = Boolean(exact.configured) && !exact.is_fake;
      return {
        requestedModelId: requestedId,
        selectedModelId: exact.id,
        selectedModelName: exact.name,
        selectedProvider: exact.provider,
        selectedModelString: exact.model_string,
        executionMode: mode,
        liveConfigured,
        fallbackUsed: !exact.configured && !exact.is_fake,
        routingReason: liveConfigured
          ? `用户显式选择 ${exact.name} (${exact.provider_label || exact.provider})，服务端凭据已就绪。`
          : exact.is_fake
            ? `用户选择本地确定性策略沙箱 (${exact.model_string})。`
            : `用户选择 ${exact.name} (${exact.provider_label || exact.provider})；服务端 ${exact.api_key_env || 'API_KEY'} 未配置，自动回退本地确定性引擎执行。`,
      };
    }
  }

  // Auto routing candidate priority by task intent
  const isDeepReasoning =
    mode === 'deep' ||
    /架构|规划|升级|为什么|原因|推理|dag|topology|debug|root cause|chronyd|metal3|cni/i.test(params.prompt);
  const isChineseEnterprise = /[\u4e00-\u9fa5]/.test(params.prompt) && !isDeepReasoning;
  const hasTools = (params.tools?.length || 0) > 0;

  let rankedIds: string[];
  let intentLabel: string;

  if (isDeepReasoning) {
    rankedIds = ['deepseek_reasoner', 'openai_gpt4o', 'qwen_max', 'model_gemini_2_5_pro', 'doubao_pro_32k'];
    intentLabel = '深度推理 / 基础设施架构诊断';
  } else if (hasTools) {
    rankedIds = ['openai_gpt4o', 'qwen_max', 'deepseek_chat', 'doubao_pro_32k', 'model_gemini_2_5_pro'];
    intentLabel = '工具与插件函数编排';
  } else if (isChineseEnterprise) {
    rankedIds = ['qwen_max', 'doubao_pro_32k', 'deepseek_chat', 'openai_gpt4o_mini', 'model_gemini_2_5_pro'];
    intentLabel = '中文问答与企业资料分析';
  } else if (mode === 'fast') {
    rankedIds = ['openai_gpt4o_mini', 'qwen_plus', 'deepseek_chat', 'doubao_pro_32k'];
    intentLabel = '低延迟快速响应';
  } else {
    rankedIds = ['openai_gpt4o', 'deepseek_chat', 'qwen_max', 'doubao_pro_32k', 'model_gemini_2_5_pro'];
    intentLabel = '通用智能路由';
  }

  // Prefer first candidate whose server API key is actually configured; otherwise pick top intent match and note fallback
  const liveMatch = rankedIds
    .map((id) => catalog.find((m) => m.id === id))
    .find((m) => m && m.configured && !m.is_fake);

  const chosen =
    liveMatch ||
    catalog.find((m) => m.id === rankedIds[0]) ||
    catalog.find((m) => m.id === 'fake_fast_model')!;

  const liveConfigured = Boolean(chosen.configured) && !chosen.is_fake;
  return {
    requestedModelId: 'auto',
    selectedModelId: chosen.id,
    selectedModelName: chosen.name,
    selectedProvider: chosen.provider,
    selectedModelString: chosen.model_string,
    executionMode: mode,
    liveConfigured,
    fallbackUsed: !liveConfigured && !chosen.is_fake,
    routingReason: liveConfigured
      ? `Auto 路由器识别意图为「${intentLabel}」，命中已配置直连模型 ${chosen.name} (${chosen.model_string})。`
      : `Auto 路由器识别意图为「${intentLabel}」，推荐 ${chosen.name} (${chosen.model_string})；因未检测到外部 API 密钥，已安全回退至确定性策略沙箱运行。`,
  };
}

export async function callOpenAICompatibleChatCompletion(params: {
  decision: ModelRouteDecision;
  prompt: string;
  systemPrompt?: string;
  models?: ModelConfig[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; content: string; modelUsed: string; promptTokens: number; completionTokens: number } | { ok: false; reason: string }> {
  const env = params.env || process.env;
  const catalog = params.models || SEEDED_MODELS;
  const model = catalog.find((m) => m.id === params.decision.selectedModelId);

  if (!model || !model.base_url || !model.api_key_env) {
    return { ok: false, reason: 'Selected model does not expose an OpenAI-compatible HTTP endpoint.' };
  }

  const apiKey = env[model.api_key_env]?.trim();
  if (!apiKey) {
    return { ok: false, reason: `Server environment variable ${model.api_key_env} is not set.` };
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(model.base_url);
  } catch {
    return { ok: false, reason: 'Invalid provider base_url configuration.' };
  }
  if (parsedBase.protocol !== 'https:' || !ALLOWLISTED_PROVIDER_HOSTS.has(parsedBase.hostname)) {
    return { ok: false, reason: `Blocked unallowlisted provider host '${parsedBase.hostname}'.` };
  }

  const endpointModel =
    model.provider === 'DOUBAO' && env.DOUBAO_ENDPOINT_ID?.trim()
      ? env.DOUBAO_ENDPOINT_ID.trim()
      : model.model_string;

  const url = `${model.base_url.replace(/\/$/, '')}/chat/completions`;
  const doFetch = params.fetchImpl || fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const resp = await doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: endpointModel,
        messages: [
          ...(params.systemPrompt ? [{ role: 'system', content: params.systemPrompt }] : []),
          { role: 'user', content: params.prompt },
        ],
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      return { ok: false, reason: `Upstream provider HTTP ${resp.status}` };
    }

    const json: any = await resp.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false, reason: 'Upstream provider returned empty completion content.' };
    }

    return {
      ok: true,
      content,
      modelUsed: json?.model || endpointModel,
      promptTokens: Number(json?.usage?.prompt_tokens || Math.ceil(params.prompt.length / 3)),
      completionTokens: Number(json?.usage?.completion_tokens || Math.ceil(content.length / 3)),
    };
  } catch (err: any) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'Upstream model request timed out' : err?.message || 'Upstream call failed' };
  } finally {
    clearTimeout(timeout);
  }
}
