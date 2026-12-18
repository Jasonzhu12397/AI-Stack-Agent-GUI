import { GoogleGenAI } from '@google/genai';
import { ModelConfig } from '../contracts/types';
import { globalAiGateway, isBootstrapTenant } from './aiGateway';
import { globalProviderHealth } from './providerHealth';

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
    id: 'model_ollama_qwen25_1_5b',
    name: 'Qwen2.5 1.5B (本地 Ollama CPU)',
    provider: 'OLLAMA',
    provider_label: 'Local Ollama',
    model_string: 'qwen2.5:1.5b-instruct-q4_K_M',
    api_key_env: 'OLLAMA_API_KEY',
    base_url: 'http://127.0.0.1:11434/v1',
    description: '腾讯云 CPU 上运行的 Ollama OpenAI-compatible 推理服务；仅在 OLLAMA_BASE_URL 配置并且模型已拉取后可用。',
    context_window: 32768,
    cost_per_1k_input: 0,
    cost_per_1k_output: 0,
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
    id: 'model_vllm_qwen25_7b',
    name: 'Qwen2.5 7B (本地 vLLM)',
    provider: 'VLLM',
    provider_label: 'Local vLLM',
    model_string: 'qwen2.5-7b-instruct',
    api_key_env: 'VLLM_API_KEY',
    base_url: 'http://127.0.0.1:8000/v1',
    description: '本地 GPU 上的 OpenAI-compatible vLLM 推理服务；仅在 VLLM_BASE_URL 配置后出现在可用目录。',
    context_window: 32768,
    cost_per_1k_input: 0,
    cost_per_1k_output: 0,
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
    id: 'model_gemini_4_hydrogen',
    name: 'Gemini 4 Hydrogen (Flash)',
    provider: 'GOOGLE_GEMINI',
    provider_label: 'Google Gemini',
    model_string: 'gemini-4-hydrogen',
    api_key_env: 'GEMINI_API_KEY',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    description: 'Google 新一代高速多模态与通用编程主力模型（默认免付费额度直连）',
    context_window: 1048576,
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
    id: 'model_gemini_3_1_flash_lite',
    name: 'Gemini 3.1 Flash-Lite',
    provider: 'GOOGLE_GEMINI',
    provider_label: 'Google Gemini',
    model_string: 'gemini-3.1-flash-lite',
    api_key_env: 'GEMINI_API_KEY',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    description: 'Google 轻量极速多模态模型，适合低延迟对话与高并发容灾切换',
    context_window: 1048576,
    cost_per_1k_input: 0.000075,
    cost_per_1k_output: 0.0003,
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
    name: 'Doubao Seed 2.1 Pro (豆包)',
    provider: 'DOUBAO',
    provider_label: '字节豆包 (Doubao)',
    model_string: 'doubao-seed-2-1-pro-260915',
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
    name: 'DeepSeek V4.1 Flash',
    provider: 'DEEPSEEK',
    provider_label: 'DeepSeek',
    model_string: 'deepseek-flash',
    api_key_env: 'DEEPSEEK_API_KEY',
    base_url: 'https://api.deepseek.com/v1',
    description: 'DeepSeek V4.1 Flash 百万上下文，日常对话、代码与 Agent 任务的主力模型',
    context_window: 1000000,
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
    name: 'DeepSeek V4 Pro',
    provider: 'DEEPSEEK',
    provider_label: 'DeepSeek',
    model_string: 'deepseek-v4-pro',
    api_key_env: 'DEEPSEEK_API_KEY',
    base_url: 'https://api.deepseek.com/v1',
    description: 'DeepSeek V4 Pro 旗舰模型，百万上下文，适合复杂推理、Agent 编码与架构校验',
    context_window: 1000000,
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

const MODEL_PROVIDER_TO_GATEWAY: Record<string, string> = {
  GOOGLE_GEMINI: 'gemini',
  OPENAI: 'openai',
  DEEPSEEK: 'deepseek',
  DOUBAO: 'doubao',
  QWEN: 'qwen',
  VLLM: 'vllm',
  OLLAMA: 'ollama',
};

function gatewayRuntimeForModel(model: ModelConfig, env: Record<string, string | undefined>, tenantId?: string) {
  // Custom env objects are explicit caller/test credentials. The production
  // runtime uses process.env, where the server-side AI Gateway Vault is a valid
  // second credential source.
  if (env !== process.env) return null;
  const gatewayId = MODEL_PROVIDER_TO_GATEWAY[model.provider];
  if (!tenantId) return null;
  return gatewayId ? globalAiGateway.getRuntimeConfig(gatewayId, tenantId) : null;
}

function vaultKeyForModel(model: ModelConfig, env: Record<string, string | undefined>, tenantId?: string): string {
  return gatewayRuntimeForModel(model, env, tenantId)?.apiKey || '';
}

function envCredentialAllowed(tenantId?: string): boolean {
  // Production callers always supply a tenant. Environment keys are a
  // bootstrap-only secret so one tenant can never spend another tenant's quota.
  return tenantId === undefined || isBootstrapTenant(tenantId);
}

export function computeCompletionCost(
  modelId: string,
  promptTokens: number,
  completionTokens: number,
  models: ModelConfig[] = SEEDED_MODELS,
): number {
  const model = models.find(item => item.id === modelId);
  if (!model) return 0;
  const input = (Math.max(0, promptTokens) / 1000) * (model.cost_per_1k_input || 0);
  const output = (Math.max(0, completionTokens) / 1000) * (model.cost_per_1k_output || 0);
  return Math.round((input + output) * 1_000_000) / 1_000_000;
}

export function enrichModelsWithEnv(
  models: ModelConfig[],
  env: Record<string, string | undefined> = process.env,
  tenantId?: string,
): ModelConfig[] {
  return models.map((m) => {
    if (m.provider === 'AUTO' || m.provider === 'FAKE' || m.is_fake) {
      return { ...m, configured: true };
    }
    const envKey = m.api_key_env && envCredentialAllowed(tenantId) ? Boolean(env[m.api_key_env]?.trim()) : false;
    const runtime = gatewayRuntimeForModel(m, env, tenantId);
    const keyConfigured =
      m.provider === 'VLLM' || m.provider === 'OLLAMA'
        ? Boolean((m.provider === 'VLLM' ? env.VLLM_BASE_URL : env.OLLAMA_BASE_URL)?.trim()) || Boolean(runtime?.usable)
        : envKey || Boolean(runtime?.apiKey);
    return {
      ...m,
      configured: keyConfigured,
      model_string: runtime?.model || m.model_string,
      base_url: runtime?.baseUrl || m.base_url,
    };
  });
}

export interface ModelRouteDecision {
  requestedModelId: string;
  selectedModelId: string;
  selectedModelName: string;
  selectedProvider: ModelConfig['provider'];
  selectedModelString: string;
  apiKeyEnv?: string;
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
  tenantId?: string;
}): ModelRouteDecision {
  const env = params.env || process.env;
  const catalog = enrichModelsWithEnv(
    params.models && params.models.length > 0 ? params.models : SEEDED_MODELS,
    env,
    params.tenantId,
  );
  const rawRequested = (params.requestedModelId || 'auto').trim() || 'auto';
  const requestedId =
    rawRequested === 'model_gemini_2_5_pro' || rawRequested === 'gemini-2.5-pro'
      ? 'model_gemini_4_hydrogen'
      : rawRequested;
  const mode = params.executionMode || 'auto';

  if (requestedId !== 'auto') {
    const exact = catalog.find((m) => m.id === requestedId || m.model_string === requestedId);
    if (exact) {
      const liveConfigured = Boolean(exact.configured) && !exact.is_fake;
      return {
        requestedModelId: rawRequested,
        selectedModelId: exact.id,
        selectedModelName: exact.name,
        selectedProvider: exact.provider,
        selectedModelString: exact.model_string,
        apiKeyEnv: exact.api_key_env,
        executionMode: mode,
        liveConfigured,
        fallbackUsed: !exact.configured && !exact.is_fake,
        routingReason: liveConfigured
          ? `用户选择 ${exact.name} (${exact.provider_label || exact.provider})，服务端凭据已就绪。`
          : exact.is_fake
            ? `用户选择本地确定性策略沙箱 (${exact.model_string})。`
            : `用户选择 ${exact.name} (${exact.provider_label || exact.provider})；服务端 ${exact.api_key_env || 'API_KEY'} 未配置。`,
      };
    }
  }

  // Auto routing candidate priority by task intent
  const isDeepReasoning =
    mode === 'deep' ||
    /架构|规划|升级|为什么|原因|推理|dag|topology|debug|root cause|chronyd|metal3|cni/i.test(params.prompt);
  const isCodingTask =
    /code|bug|fix|error|typescript|javascript|python|golang|rust|react|sql|报错|修复|代码|函数|重构|接口/i.test(params.prompt);
  const isChineseEnterprise = /[\u4e00-\u9fa5]/.test(params.prompt) && !isDeepReasoning && !isCodingTask;
  const hasTools = (params.tools?.length || 0) > 0;

  let rankedIds: string[];
  let intentLabel: string;

  if (isDeepReasoning) {
    rankedIds = [
      'deepseek_reasoner',
      'openai_gpt4o',
      'qwen_max',
      'model_gemini_4_hydrogen',
      'model_gemini_3_1_flash_lite',
      'doubao_pro_32k',
    ];
    intentLabel = '深度推理 / 基础设施架构诊断';
  } else if (isCodingTask) {
    rankedIds = [
      'deepseek_chat',
      'openai_gpt4o',
      'model_gemini_4_hydrogen',
      'qwen_max',
      'model_gemini_3_1_flash_lite',
      'doubao_pro_32k',
    ];
    intentLabel = '编程开发与代码排障';
  } else if (hasTools) {
    rankedIds = [
      'openai_gpt4o',
      'model_gemini_4_hydrogen',
      'qwen_max',
      'deepseek_chat',
      'model_gemini_3_1_flash_lite',
      'doubao_pro_32k',
    ];
    intentLabel = '工具与插件函数编排';
  } else if (isChineseEnterprise) {
    rankedIds = [
      'qwen_max',
      'doubao_pro_32k',
      'deepseek_chat',
      'model_gemini_4_hydrogen',
      'model_gemini_3_1_flash_lite',
      'openai_gpt4o_mini',
    ];
    intentLabel = '中文问答与企业资料分析';
  } else if (mode === 'fast') {
    rankedIds = [
      'model_gemini_4_hydrogen',
      'model_gemini_3_1_flash_lite',
      'openai_gpt4o_mini',
      'qwen_plus',
      'deepseek_chat',
      'doubao_pro_32k',
    ];
    intentLabel = '低延迟快速响应';
  } else {
    rankedIds = [
      'openai_gpt4o',
      'deepseek_chat',
      'qwen_max',
      'model_gemini_4_hydrogen',
      'model_gemini_3_1_flash_lite',
      'doubao_pro_32k',
    ];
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
    apiKeyEnv: chosen.api_key_env,
    executionMode: mode,
    liveConfigured,
    fallbackUsed: !liveConfigured && !chosen.is_fake,
    routingReason: liveConfigured
      ? `Auto 路由器识别意图为「${intentLabel}」，命中已配置直连模型 ${chosen.name} (${chosen.model_string})。`
      : `Auto 路由器识别意图为「${intentLabel}」，推荐 ${chosen.name} (${chosen.model_string})；因未检测到外部 API 密钥，使用本地沙箱运行。`,
  };
}

export interface UnifiedChatMessage {
  role: 'user' | 'assistant';
  text: string;
  inlineAttachments?: Array<{
    name: string;
    mimeType: string;
    dataBase64: string;
  }>;
}

export type UnifiedModelResult =
  | {
      ok: true;
      content: string;
      modelUsed: string;
      promptTokens: number;
      completionTokens: number;
    }
  | {
      ok: false;
      code: string;
      reason: string;
      retryable: boolean;
    };

function buildOpenAIMessages(
  prompt: string,
  systemPrompt?: string,
  history?: UnifiedChatMessage[],
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  if (systemPrompt) {
    msgs.push({ role: 'system', content: systemPrompt });
  }
  if (history && history.length > 0) {
    for (const item of history) {
      let combined = item.text;
      if (item.inlineAttachments && item.inlineAttachments.length > 0) {
        const textNotes = item.inlineAttachments
          .map((att) => {
            if (isTextAttachmentMime(att.mimeType)) {
              const decoded = Buffer.from(att.dataBase64, 'base64').toString('utf8').slice(0, 12000);
              return `\n\n[附件: ${att.name} (${att.mimeType})]\n\`\`\`\n${decoded}\n\`\`\``;
            }
            return `\n\n[附件: ${att.name} (${att.mimeType})]`;
          })
          .join('');
        combined += textNotes;
      }
      msgs.push({ role: item.role, content: combined });
    }
  } else {
    msgs.push({ role: 'user', content: prompt });
  }
  return msgs;
}

function isTextAttachmentMime(mime: string): boolean {
  const m = (mime || '').toLowerCase();
  return (
    m.startsWith('text/') ||
    m === 'application/json' ||
    m === 'application/yaml' ||
    m === 'application/x-yaml'
  );
}

export function extractReadableApiError(rawErr: unknown): {
  message: string;
  statusNum?: number;
  grpcStatus?: string;
} {
  const errObj = rawErr as any;
  let statusNum = Number(errObj?.status || errObj?.code || 0) || undefined;
  let grpcStatus: string | undefined;
  let message =
    typeof rawErr === 'string'
      ? rawErr
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(rawErr || '未知错误');

  // Unwrap nested JSON strings returned by @google/genai or OpenAI SDKs
  for (let depth = 0; depth < 3; depth++) {
    const trimmed = message.trim();
    const jsonStart = trimmed.indexOf('{');
    if (jsonStart < 0) break;
    const candidate = jsonStart === 0 ? trimmed : trimmed.slice(jsonStart);
    try {
      const parsed = JSON.parse(candidate);
      const inner = parsed?.error || parsed;
      if (typeof inner?.code === 'number') statusNum = statusNum || inner.code;
      if (typeof inner?.status === 'string') grpcStatus = grpcStatus || inner.status;
      if (typeof inner?.message === 'string' && inner.message.trim()) {
        message = inner.message.trim();
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  return {
    message: message.replace(/\s+/g, ' ').trim().slice(0, 260),
    statusNum,
    grpcStatus,
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function getFallbackCandidateDecisions(
  primaryDecision: ModelRouteDecision,
  models: ModelConfig[] = SEEDED_MODELS,
  env: Record<string, string | undefined> = process.env,
): ModelRouteDecision[] {
  const catalog = enrichModelsWithEnv(models, env);
  const preferredOrder = [
    'model_gemini_3_1_flash_lite',
    'model_gemini_4_hydrogen',
    'deepseek_chat',
    'openai_gpt4o',
    'openai_gpt4o_mini',
    'qwen_max',
    'doubao_pro_32k',
    'model_ollama_qwen25_1_5b',
    'model_vllm_qwen25_7b',
  ];
  const out: ModelRouteDecision[] = [];
  for (const id of preferredOrder) {
    if (id === primaryDecision.selectedModelId) continue;
    const m = catalog.find((item) => item.id === id);
    if (m && m.configured && !m.is_fake) {
      out.push({
        requestedModelId: primaryDecision.requestedModelId,
        selectedModelId: m.id,
        selectedModelName: m.name,
        selectedProvider: m.provider,
        selectedModelString: m.model_string,
        apiKeyEnv: m.api_key_env,
        executionMode: primaryDecision.executionMode,
        liveConfigured: true,
        fallbackUsed: true,
        routingReason: `主模型 ${primaryDecision.selectedModelString} 临时繁忙，自动切换至已配置的备用模型 ${m.name} (${m.model_string})。`,
      });
    }
  }
  return out;
}

export async function callOpenAICompatibleChatCompletion(params: {
  decision: ModelRouteDecision;
  prompt: string;
  systemPrompt?: string;
  history?: UnifiedChatMessage[];
  models?: ModelConfig[];
  env?: Record<string, string | undefined>;
  tenantId?: string;
  fetchImpl?: typeof fetch;
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<UnifiedModelResult> {
  const env = params.env || process.env;
  const catalog = params.models || SEEDED_MODELS;
  const model = catalog.find((m) => m.id === params.decision.selectedModelId);

  if (!model || !model.base_url || !model.api_key_env) {
    return {
      ok: false,
      code: 'MODEL_ENDPOINT_INVALID',
      reason: 'Selected model does not expose an OpenAI-compatible HTTP endpoint.',
      retryable: false,
    };
  }

  const envKey = envCredentialAllowed(params.tenantId) ? env[model.api_key_env]?.trim() : '';
  const gatewayRuntime = gatewayRuntimeForModel(model, env, params.tenantId);
  const apiKey = envKey || gatewayRuntime?.apiKey || '';
  const localNoAuthProvider = model.provider === 'OLLAMA' || model.provider === 'VLLM';
  if (!apiKey && !localNoAuthProvider) {
    return {
      ok: false,
      code: 'MODEL_API_KEY_MISSING',
      reason: `未配置 ${model.api_key_env}。请在“个人 Agent → AI Gateway”中选择对应模型并保存 API Key，或切换至 Auto / 已配置模型。`,
      retryable: false,
    };
  }

  const effectiveBaseUrl = gatewayRuntime?.baseUrl || model.base_url;
  let parsedBase: URL;
  try {
    parsedBase = new URL(effectiveBaseUrl);
  } catch {
    return {
      ok: false,
      code: 'MODEL_BASE_URL_INVALID',
      reason: 'Invalid provider base_url configuration.',
      retryable: false,
    };
  }
  const adminConfiguredHost = Boolean(gatewayRuntime?.baseUrl);
  const localHost =
    localNoAuthProvider &&
    (parsedBase.hostname === '127.0.0.1' || parsedBase.hostname === 'localhost');
  if (!localHost && (parsedBase.protocol !== 'https:' || (!ALLOWLISTED_PROVIDER_HOSTS.has(parsedBase.hostname) && !adminConfiguredHost))) {
    return {
      ok: false,
      code: 'UNALLOWLISTED_PROVIDER_HOST',
      reason: `Blocked unallowlisted provider host '${parsedBase.hostname}'.`,
      retryable: false,
    };
  }

  const endpointModel =
    gatewayRuntime?.model ||
    (model.provider === 'DOUBAO' && env.DOUBAO_ENDPOINT_ID?.trim()
      ? env.DOUBAO_ENDPOINT_ID.trim()
      : model.model_string);

  const url = `${effectiveBaseUrl.replace(/\/$/, '')}/chat/completions`;
  const doFetch = params.fetchImpl || fetch;
  const useStreaming = Boolean(params.onDelta);
  const messages = buildOpenAIMessages(params.prompt, params.systemPrompt, params.history);
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), useStreaming ? 60_000 : 20_000);
    const onCallerAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onCallerAbort, { once: true });
    let emittedAnyDelta = false;

    try {
      const resp = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: endpointModel,
          messages,
          temperature: model.id === 'deepseek_reasoner' ? undefined : 0.3,
          stream: useStreaming ? true : undefined,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const cleanErr = extractReadableApiError(errText);
        const retryable = resp.status >= 500 || resp.status === 429;
        if (retryable && attempt < maxAttempts && !params.signal?.aborted) {
          const okToContinue = await sleepWithAbort(750 * attempt, params.signal);
          if (okToContinue) continue;
        }
        const modelUnavailable =
          resp.status === 404 ||
          /not activated|model.*not found|does not exist/i.test(cleanErr.message);
        return {
          ok: false,
          code: modelUnavailable ? 'MODEL_NOT_FOUND' : `UPSTREAM_HTTP_${resp.status}`,
          reason: modelUnavailable
            ? `模型 ${model.name} (${endpointModel}) 未开通或不存在（HTTP 404）。请在 Ark 控制台开通该模型，或切换到 Auto / 本地 Ollama。`
            : `模型服务 ${model.name} 返回 HTTP ${resp.status}${cleanErr.message ? `: ${cleanErr.message}` : ''}`,
          retryable,
        };
      }

      const contentType = resp.headers?.get?.('content-type') || '';
      if (useStreaming && contentType.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';
        let modelUsed = endpointModel;
        let promptTokens = 0;
        let completionTokens = 0;

        while (true) {
          if (controller.signal.aborted) break;
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payloadStr = line.slice(5).trim();
            if (!payloadStr || payloadStr === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payloadStr);
              if (parsed.model) modelUsed = parsed.model;
              const delta = parsed?.choices?.[0]?.delta?.content;
              if (typeof delta === 'string' && delta.length > 0) {
                emittedAnyDelta = true;
                fullText += delta;
                params.onDelta?.(delta);
              }
              if (parsed.usage) {
                promptTokens = Number(parsed.usage.prompt_tokens || promptTokens);
                completionTokens = Number(parsed.usage.completion_tokens || completionTokens);
              }
            } catch {
              // ignore partial JSON chunks
            }
          }
        }

        if (!fullText.trim()) {
          return {
            ok: false,
            code: 'EMPTY_COMPLETION',
            reason: `模型 ${model.name} 未返回有效响应内容。`,
            retryable: true,
          };
        }

        return {
          ok: true,
          content: fullText,
          modelUsed,
          promptTokens: promptTokens || Math.ceil(params.prompt.length / 3),
          completionTokens: completionTokens || Math.ceil(fullText.length / 3),
        };
      }

      const json: any = await resp.json();
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        return {
          ok: false,
          code: 'EMPTY_COMPLETION',
          reason: 'Upstream provider returned empty completion content.',
          retryable: true,
        };
      }
      if (params.onDelta) {
        emittedAnyDelta = true;
        params.onDelta(content);
      }

      return {
        ok: true,
        content,
        modelUsed: json?.model || endpointModel,
        promptTokens: Number(json?.usage?.prompt_tokens || Math.ceil(params.prompt.length / 3)),
        completionTokens: Number(json?.usage?.completion_tokens || Math.ceil(content.length / 3)),
      };
    } catch (err: any) {
      if (params.signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          reason: '请求已被用户停止。',
          retryable: false,
        };
      }
      if (!emittedAnyDelta && attempt < maxAttempts) {
        const okToContinue = await sleepWithAbort(750 * attempt, params.signal);
        if (okToContinue) continue;
      }
      const cleanErr = extractReadableApiError(err);
      return {
        ok: false,
        code: err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_CALL_FAILED',
        reason: err?.name === 'AbortError' ? '上游模型请求超时' : cleanErr.message || '上游模型调用失败',
        retryable: true,
      };
    } finally {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    ok: false,
    code: 'UPSTREAM_CALL_FAILED',
    reason: `模型 ${model.name} 调用失败，请稍后重试。`,
    retryable: true,
  };
}

export async function callGeminiChatCompletion(params: {
  decision: ModelRouteDecision;
  prompt: string;
  systemPrompt?: string;
  history?: UnifiedChatMessage[];
  env?: Record<string, string | undefined>;
  tenantId?: string;
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<UnifiedModelResult> {
  const env = params.env || process.env;
  const envKey = envCredentialAllowed(params.tenantId) ? env.GEMINI_API_KEY?.trim() : '';
  // Explicit env objects are used by tests and callers that supply their own credentials.
  // Only the production process falls back to the server-side AI Gateway vault.
  const gatewayRuntime = gatewayRuntimeForModel({ provider: 'GOOGLE_GEMINI' } as ModelConfig, env, params.tenantId);
  const apiKey = envKey || gatewayRuntime?.apiKey || '';
  if (!apiKey) {
    return {
      ok: false,
      code: 'GEMINI_API_KEY_MISSING',
      reason: '未检测到 Gemini API Key。请在“个人 Agent → AI Gateway”中选择 Google Gemini 并保存 API Key，或配置服务端 GEMINI_API_KEY。',
      retryable: false,
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      ...(gatewayRuntime?.baseUrl ? { baseUrl: gatewayRuntime.baseUrl } : {}),
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const historyMsgs: UnifiedChatMessage[] =
    params.history && params.history.length > 0
      ? params.history
      : [{ role: 'user', text: params.prompt }];

  const contents = historyMsgs.map((msg) => {
    const parts: any[] = [];
    if (msg.inlineAttachments && msg.inlineAttachments.length > 0) {
      for (const att of msg.inlineAttachments) {
        if (isTextAttachmentMime(att.mimeType)) {
          const decoded = Buffer.from(att.dataBase64, 'base64').toString('utf8').slice(0, 16000);
          parts.push({
            text: `[附件: ${att.name} (${att.mimeType})]\n\`\`\`\n${decoded}\n\`\`\``,
          });
        } else {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.dataBase64,
            },
          });
        }
      }
    }
    if (msg.text && msg.text.length > 0) {
      parts.push({ text: msg.text });
    } else if (parts.length === 0) {
      parts.push({ text: ' ' });
    }
    return {
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts,
    };
  });

  const modelName = gatewayRuntime?.model || params.decision.selectedModelString || 'gemini-2.5-flash';
  const maxAttempts = params.decision.requestedModelId === 'auto' ? 2 : 3;
  const backoffMs = [450, 900];
  const firstChunkTimeoutMs = params.decision.requestedModelId === 'auto' ? 12_000 : 18_000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let fullText = '';
    const attemptController = new AbortController();
    let timedOutReason = '';
    let gotFirstChunk = false;

    const onCallerAbort = () => attemptController.abort();
    params.signal?.addEventListener('abort', onCallerAbort, { once: true });

    const firstChunkTimer = setTimeout(() => {
      if (!gotFirstChunk) {
        timedOutReason = `模型 ${modelName} 响应超时（>${Math.round(firstChunkTimeoutMs / 1000)}s 未收到首字流）`;
        attemptController.abort();
      }
    }, firstChunkTimeoutMs);
    const totalStreamTimer = setTimeout(() => {
      timedOutReason = `模型 ${modelName} 流式生成总耗时超时`;
      attemptController.abort();
    }, 60_000);

    try {
      const responseStream = await ai.models.generateContentStream({
        model: modelName,
        contents,
        config: {
          ...(params.systemPrompt ? { systemInstruction: params.systemPrompt } : {}),
          abortSignal: attemptController.signal,
        },
      });

      let promptTokens = 0;
      let completionTokens = 0;

      for await (const chunk of responseStream) {
        if (params.signal?.aborted) {
          return {
            ok: false,
            code: 'ABORTED',
            reason: '请求已被用户停止。',
            retryable: false,
          };
        }
        const chunkText = chunk.text;
        if (typeof chunkText === 'string' && chunkText.length > 0) {
          if (!gotFirstChunk) {
            gotFirstChunk = true;
            clearTimeout(firstChunkTimer);
          }
          fullText += chunkText;
          params.onDelta?.(chunkText);
        }
        if (chunk.usageMetadata) {
          promptTokens = Number(chunk.usageMetadata.promptTokenCount || promptTokens);
          completionTokens = Number(chunk.usageMetadata.candidatesTokenCount || completionTokens);
        }
      }

      if (!fullText.trim()) {
        if (attempt < maxAttempts) {
          const okToContinue = await sleepWithAbort(backoffMs[attempt - 1] || 600, params.signal);
          if (okToContinue) continue;
        }
        return {
          ok: false,
          code: 'EMPTY_GEMINI_RESPONSE',
          reason: `Gemini 模型 (${modelName}) 未返回有效文本内容，请稍后重试。`,
          retryable: true,
        };
      }

      return {
        ok: true,
        content: fullText,
        modelUsed: modelName,
        promptTokens: promptTokens || Math.ceil(params.prompt.length / 3),
        completionTokens: completionTokens || Math.ceil(fullText.length / 3),
      };
    } catch (err: any) {
      if (params.signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          reason: '请求已被用户停止。',
          retryable: false,
        };
      }

      if (timedOutReason) {
        if (fullText.length === 0 && attempt < maxAttempts) {
          const okToContinue = await sleepWithAbort(backoffMs[attempt - 1] || 450, params.signal);
          if (okToContinue) continue;
        }
        return {
          ok: false,
          code: 'GEMINI_UPSTREAM_TIMEOUT',
          reason: timedOutReason,
          retryable: true,
        };
      }

      const parsed = extractReadableApiError(err);
      const rawMsg = parsed.message || 'Gemini API 调用失败';
      const statusNum = parsed.statusNum || 0;
      const grpcStatus = parsed.grpcStatus || '';

      const isPermissionOrBadRequest =
        statusNum === 403 ||
        statusNum === 400 ||
        grpcStatus === 'PERMISSION_DENIED' ||
        rawMsg.includes('PERMISSION_DENIED') ||
        rawMsg.includes('API_KEY_INVALID');
      const isNotFound =
        statusNum === 404 ||
        grpcStatus === 'NOT_FOUND' ||
        rawMsg.includes('NOT_FOUND');
      const isQuota =
        statusNum === 429 ||
        grpcStatus === 'RESOURCE_EXHAUSTED' ||
        rawMsg.includes('RESOURCE_EXHAUSTED');
      const isUnavailable =
        statusNum === 503 ||
        statusNum === 500 ||
        statusNum === 502 ||
        statusNum === 504 ||
        grpcStatus === 'UNAVAILABLE' ||
        rawMsg.includes('UNAVAILABLE') ||
        rawMsg.toLowerCase().includes('high demand');

      const retryable = !isPermissionOrBadRequest && !isNotFound;

      if (retryable && fullText.length === 0 && attempt < maxAttempts) {
        const okToContinue = await sleepWithAbort(backoffMs[attempt - 1] || 800, params.signal);
        if (okToContinue) continue;
      }

      let code = 'GEMINI_API_ERROR';
      let friendly = `Gemini (${modelName}) 请求失败：${rawMsg}`;

      if (isPermissionOrBadRequest) {
        code = statusNum === 403 || grpcStatus === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'GEMINI_BAD_REQUEST';
        friendly = `Gemini 凭据或请求参数无效（${rawMsg}），请检查 Settings > Secrets 中的 GEMINI_API_KEY。`;
      } else if (isNotFound) {
        code = 'MODEL_NOT_FOUND';
        friendly = `模型 ${modelName} 当前不可用（404 NOT_FOUND），建议切换至 Auto 路由或 Gemini 4 Hydrogen。`;
      } else if (isQuota) {
        code = 'RESOURCE_EXHAUSTED';
        friendly = `Gemini 配额受限（429 RESOURCE_EXHAUSTED：${rawMsg}），请稍后重试或切换模型。`;
      } else if (isUnavailable) {
        code = 'MODEL_TEMPORARILY_UNAVAILABLE';
        friendly = `Gemini 模型 ${modelName} 当前请求量较高暂时繁忙（${statusNum || 503} UNAVAILABLE：${rawMsg}），已重试 ${attempt} 次，请点击“重试请求”或切换模型。`;
      }

      return {
        ok: false,
        code,
        reason: friendly,
        retryable,
      };
    } finally {
      clearTimeout(firstChunkTimer);
      clearTimeout(totalStreamTimer);
      params.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    ok: false,
    code: 'GEMINI_API_ERROR',
    reason: `Gemini (${modelName}) 暂时不可用，请稍后重试。`,
    retryable: true,
  };
}

export async function streamUnifiedModelCompletion(params: {
  decision: ModelRouteDecision;
  prompt: string;
  systemPrompt?: string;
  history?: UnifiedChatMessage[];
  models?: ModelConfig[];
  env?: Record<string, string | undefined>;
  tenantId?: string;
  fetchImpl?: typeof fetch;
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<UnifiedModelResult> {
  const healthKey = `${params.decision.selectedProvider}:${params.decision.selectedModelId}`;
  const gate = globalProviderHealth.allow(healthKey);
  if (!gate.allowed) {
    return {
      ok: false,
      code: 'PROVIDER_CIRCUIT_OPEN',
      reason: gate.reason || 'Provider circuit is open.',
      retryable: true,
    };
  }

  const result = params.decision.selectedProvider === 'GOOGLE_GEMINI'
    ? await callGeminiChatCompletion({
        decision: params.decision,
        prompt: params.prompt,
        systemPrompt: params.systemPrompt,
        history: params.history,
        env: params.env,
        tenantId: params.tenantId,
        onDelta: params.onDelta,
        signal: params.signal,
      })
    : await callOpenAICompatibleChatCompletion(params);

  if (result.ok) {
    globalProviderHealth.recordSuccess(healthKey);
  } else {
    globalProviderHealth.recordFailure(healthKey, `${result.code}: ${result.reason}`, result.retryable);
  }
  return result;
}
