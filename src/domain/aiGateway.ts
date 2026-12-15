import fs from 'fs';
import path from 'path';
import { Principal } from '../contracts/types';

export type AiApiStyle = 'OPENAI' | 'ANTHROPIC' | 'GEMINI';
export type AiProviderId = string;

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  base_url: string;
  default_model: string;
  api_key_env: string;
  api_style: AiApiStyle;
  configured: boolean;
  model: string;
  source: 'ENV' | 'VAULT' | 'NONE';
  custom: boolean;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface StoredAiProviderConfig {
  api_key?: string;
  base_url?: string;
  model?: string;
  name?: string;
  api_style?: AiApiStyle;
  custom?: boolean;
  allow_no_auth?: boolean;
  updated_at: string;
  updated_by?: string;
}

const BUILTIN_PROVIDERS: Record<string, { name: string; base_url: string; default_model: string; api_key_env: string; api_style: AiApiStyle }> = {
  qwen: {
    name: 'Qwen (通义千问)',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    default_model: 'qwen-plus',
    api_key_env: 'DASHSCOPE_API_KEY',
    api_style: 'OPENAI',
  },
  doubao: {
    name: 'Doubao (豆包 / Ark)',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    default_model: 'doubao-seed-2-1-pro-260915',
    api_key_env: 'ARK_API_KEY',
    api_style: 'OPENAI',
  },
  openai: {
    name: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-4o-mini',
    api_key_env: 'OPENAI_API_KEY',
    api_style: 'OPENAI',
  },
  deepseek: {
    name: 'DeepSeek',
    base_url: 'https://api.deepseek.com/v1',
    default_model: 'deepseek-flash',
    api_key_env: 'DEEPSEEK_API_KEY',
    api_style: 'OPENAI',
  },
  anthropic: {
    name: 'Anthropic Claude',
    base_url: 'https://api.anthropic.com',
    default_model: 'claude-3-5-sonnet-latest',
    api_key_env: 'ANTHROPIC_API_KEY',
    api_style: 'ANTHROPIC',
  },
  gemini: {
    name: 'Google Gemini',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    default_model: 'gemini-2.5-flash',
    api_key_env: 'GEMINI_API_KEY',
    api_style: 'GEMINI',
  },
  ollama: {
    name: 'Ollama (local CPU)',
    base_url: 'http://127.0.0.1:11434/v1',
    default_model: 'qwen2.5:1.5b-instruct-q4_K_M',
    api_key_env: 'OLLAMA_API_KEY',
    api_style: 'OPENAI',
  },
  vllm: {
    name: 'vLLM (local GPU)',
    base_url: 'http://127.0.0.1:8000/v1',
    default_model: 'qwen2.5-7b-instruct',
    api_key_env: 'VLLM_API_KEY',
    api_style: 'OPENAI',
  },
};

function normalizeBaseUrl(baseUrl: string): string {
  return String(baseUrl || '').trim().replace(/\/$/, '');
}

const DEFAULT_BOOTSTRAP_TENANT_ID = 'tenant_acme_corp';

export function isBootstrapTenant(tenantId: string | undefined): boolean {
  return Boolean(tenantId) && String(tenantId).trim() === bootstrapTenantId();
}

function bootstrapTenantId(): string {
  return String(process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID || DEFAULT_BOOTSTRAP_TENANT_ID).trim() || DEFAULT_BOOTSTRAP_TENANT_ID;
}

function tenantConfigKey(tenantId: string, providerId: string): string {
  return `${String(tenantId || '').trim()}\u0000${String(providerId || '').trim().toLowerCase()}`;
}

function openAiCompletionUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export class AiGatewayService {
  private configs = new Map<string, StoredAiProviderConfig>();
  private persistFilePath: string | null;
  public lastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    this.persistFilePath = persistFilePath === undefined
      ? path.resolve(process.cwd(), '.data', 'ai-gateway-vault.json')
      : persistFilePath;
    if (this.persistFilePath) this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.persistFilePath, 'utf-8')) as Record<string, any>;
      if (parsed.tenants && typeof parsed.tenants === 'object') {
        for (const [tenantId, tenantValue] of Object.entries(parsed.tenants)) {
          if (!tenantValue || typeof tenantValue !== 'object') continue;
          for (const [provider, value] of Object.entries((tenantValue as any).providers || {})) {
            if (value && typeof value === 'object') this.configs.set(tenantConfigKey(tenantId, provider), value as StoredAiProviderConfig);
          }
        }
      } else {
        // Legacy vaults were global. Keep them private to the bootstrap tenant
        // instead of leaking every provider key to every tenant.
        for (const [provider, value] of Object.entries(parsed.providers || {})) {
          if (value && typeof value === 'object') this.configs.set(tenantConfigKey(bootstrapTenantId(), provider), value as StoredAiProviderConfig);
        }
      }
      this.lastSavedAt = typeof parsed.saved_at === 'string' ? parsed.saved_at : null;
    } catch {
      // Ignore a corrupt vault file; environment configuration still works.
    }
  }

  private saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
      const tenants: Record<string, { providers: Record<string, StoredAiProviderConfig> }> = {};
      for (const [key, cfg] of this.configs.entries()) {
        const separator = key.indexOf('\u0000');
        if (separator <= 0) continue;
        const tenantId = key.slice(0, separator);
        const providerId = key.slice(separator + 1);
        tenants[tenantId] ||= { providers: {} };
        tenants[tenantId].providers[providerId] = cfg;
      }
      const payload = { saved_at: new Date().toISOString(), tenants };
      fs.writeFileSync(this.persistFilePath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.chmodSync(this.persistFilePath, 0o600);
      this.lastSavedAt = payload.saved_at;
    } catch {
      // Non-fatal persistence failure.
    }
  }

  private tenantProviderIds(tenantId: string): string[] {
    const prefix = `${tenantId}\u0000`;
    return Array.from(this.configs.keys())
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  private envPrefixFor(provider: string): string {
    return `AI_GATEWAY_${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  }

  private effective(provider: string, tenantId: string): {
    info: Omit<AiProviderInfo, 'configured' | 'source'>;
    apiKey: string;
    source: AiProviderInfo['source'];
    usable: boolean;
  } | null {
    const builtin = BUILTIN_PROVIDERS[provider];
    const stored = this.configs.get(tenantConfigKey(tenantId, provider));
    if (!builtin && !stored) return null;
    const apiStyle = (stored?.api_style || builtin?.api_style || 'OPENAI') as AiApiStyle;
    const apiKeyEnv = builtin?.api_key_env || `${this.envPrefixFor(provider)}_API_KEY`;
    const envKey = tenantId === bootstrapTenantId() ? String(process.env[apiKeyEnv] || '').trim() : '';
    const apiKey = stored?.api_key?.trim() || envKey || '';
    const envPrefix = builtin?.api_key_env.replace(/_API_KEY$/, '') || this.envPrefixFor(provider);
    const configuredBaseUrl = stored?.base_url || String(process.env[`${envPrefix}_BASE_URL`] || '');
    const baseUrl = configuredBaseUrl || builtin?.base_url || '';
    const defaultModel = builtin?.default_model || 'default';
    const model = stored?.model?.trim() || String(process.env[`${envPrefix}_MODEL`] || '') || defaultModel;
    return {
      info: {
        id: provider,
        name: stored?.name?.trim() || builtin?.name || provider,
        base_url: normalizeBaseUrl(baseUrl),
        default_model: defaultModel,
        api_key_env: apiKeyEnv,
        api_style: apiStyle,
        model,
        custom: !builtin,
      },
      apiKey,
      source: envKey ? 'ENV' : stored?.api_key ? 'VAULT' : 'NONE',
      usable:
        Boolean(apiKey) ||
        Boolean(stored?.allow_no_auth) ||
        ((provider === 'vllm' || provider === 'ollama') && Boolean(configuredBaseUrl)),
    };
  }

  public getRuntimeConfig(providerId: string, tenantId: string): {
    apiKey: string;
    model: string;
    baseUrl: string;
    apiStyle: AiApiStyle;
    name: string;
    source: AiProviderInfo['source'];
    usable: boolean;
  } | null {
    const eff = this.effective(String(providerId || '').trim().toLowerCase(), tenantId);
    if (!eff) return null;
    return {
      apiKey: eff.apiKey,
      model: eff.info.model,
      baseUrl: eff.info.base_url,
      apiStyle: eff.info.api_style,
      name: eff.info.name,
      source: eff.source,
      usable: eff.usable,
    };
  }

  public getApiKey(providerId: string, tenantId: string): string {
    return this.effective(String(providerId || '').trim().toLowerCase(), tenantId)?.apiKey || '';
  }

  public getStatus(tenantId: string) {
    const providerIds = Array.from(new Set([...Object.keys(BUILTIN_PROVIDERS), ...this.tenantProviderIds(tenantId)]));
    const providers: AiProviderInfo[] = providerIds
      .map((id) => this.effective(id, tenantId))
      .filter((value): value is NonNullable<typeof value> => Boolean(value))
      .map((eff) => ({ ...eff.info, configured: eff.usable, source: eff.source }));
    const tenantUpdatedAt = this.tenantProviderIds(tenantId)
      .map((id) => this.configs.get(tenantConfigKey(tenantId, id))?.updated_at || '')
      .sort()
      .pop() || null;
    return {
      ready: providers.some((p) => p.configured),
      active_provider: providers.find((p) => p.configured)?.id || null,
      providers,
      api_styles: ['OPENAI', 'ANTHROPIC', 'GEMINI'],
      tenant_id: tenantId,
      storage: this.persistFilePath ? 'SERVER_VAULT' : 'IN_MEMORY',
      last_saved_at: tenantUpdatedAt,
    };
  }

  public configure(
    principal: Principal,
    providerId: string,
    input: {
      api_key?: string;
      base_url?: string;
      model?: string;
      name?: string;
      api_style?: AiApiStyle | string;
      custom?: boolean;
      allow_no_auth?: boolean;
    },
  ): { ok: true; data: ReturnType<AiGatewayService['getStatus']> } | { ok: false; status: number; code: string; message: string } {
    if (!['PLATFORM_ADMIN', 'CONNECTOR_ADMIN', 'APP_DEVELOPER'].includes(principal.role)) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only administrators can configure the AI gateway.' };
    }
    const id = String(providerId || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id)) {
      return { ok: false, status: 400, code: 'INVALID_PROVIDER_ID', message: 'Provider id must be 2-64 lowercase letters, numbers, underscore or hyphen.' };
    }
    const builtin = BUILTIN_PROVIDERS[id];
    const tenantId = String(principal.tenant_id || '').trim();
    if (!tenantId) {
      return { ok: false, status: 403, code: 'TENANT_REQUIRED', message: 'AI gateway configuration requires an active tenant.' };
    }
    const existing = this.configs.get(tenantConfigKey(tenantId, id)) || { updated_at: new Date().toISOString() };
    if (!builtin) existing.custom = true;
    if (!builtin && !existing.base_url && !input.base_url?.trim()) {
      return { ok: false, status: 400, code: 'CUSTOM_BASE_URL_REQUIRED', message: 'A custom provider requires base_url.' };
    }
    if (!builtin && !existing.model && !input.model?.trim()) {
      return { ok: false, status: 400, code: 'CUSTOM_MODEL_REQUIRED', message: 'A custom provider requires model.' };
    }
    if (typeof input.api_key === 'string' && input.api_key.trim()) existing.api_key = input.api_key.trim();
    if (typeof input.base_url === 'string' && input.base_url.trim()) {
      try {
        const parsed = new URL(input.base_url.trim());
        if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('invalid protocol');
      } catch {
        return { ok: false, status: 400, code: 'INVALID_BASE_URL', message: 'base_url must be a valid HTTP(S) URL.' };
      }
      existing.base_url = normalizeBaseUrl(input.base_url);
    }
    if (typeof input.model === 'string' && input.model.trim()) existing.model = input.model.trim();
    if (typeof input.name === 'string' && input.name.trim()) existing.name = input.name.trim().slice(0, 80);
    if (typeof input.allow_no_auth === 'boolean') existing.allow_no_auth = input.allow_no_auth;
    if (typeof input.api_style === 'string' && input.api_style.trim()) {
      const style = input.api_style.trim().toUpperCase() as AiApiStyle;
      if (!['OPENAI', 'ANTHROPIC', 'GEMINI'].includes(style)) {
        return { ok: false, status: 400, code: 'INVALID_API_STYLE', message: 'api_style must be OPENAI, ANTHROPIC or GEMINI.' };
      }
      existing.api_style = style;
    }
    existing.updated_at = new Date().toISOString();
    existing.updated_by = principal.actor_id;
    this.configs.set(tenantConfigKey(tenantId, id), existing);
    this.saveToDisk();
    return { ok: true, data: this.getStatus(tenantId) };
  }

  public remove(principal: Principal, providerId: string): { ok: true; data: ReturnType<AiGatewayService['getStatus']> } | { ok: false; status: number; code: string; message: string } {
    if (!['PLATFORM_ADMIN', 'CONNECTOR_ADMIN'].includes(principal.role)) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only administrators can remove AI providers.' };
    }
    if (BUILTIN_PROVIDERS[providerId]) {
      return { ok: false, status: 409, code: 'BUILTIN_PROVIDER_IMMUTABLE', message: 'Built-in providers cannot be deleted; clear the vault key instead.' };
    }
    const tenantId = String(principal.tenant_id || '').trim();
    if (!tenantId) {
      return { ok: false, status: 403, code: 'TENANT_REQUIRED', message: 'AI gateway configuration requires an active tenant.' };
    }
    this.configs.delete(tenantConfigKey(tenantId, providerId));
    this.saveToDisk();
    return { ok: true, data: this.getStatus(tenantId) };
  }

  private buildRequest(eff: NonNullable<ReturnType<AiGatewayService['effective']>>, model: string, input: {
    messages: AiChatMessage[];
    temperature?: number;
    max_tokens?: number;
  }): { url: string; headers: Record<string, string>; body: string } {
    const temperature = typeof input.temperature === 'number' ? input.temperature : 0.4;
    const maxTokens = input.max_tokens || 600;
    if (eff.info.api_style === 'ANTHROPIC') {
      const base = normalizeBaseUrl(eff.info.base_url);
      const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const messages = input.messages.filter((m) => m.role !== 'system');
      return {
        url: /\/v1$/.test(base) ? `${base}/messages` : `${base}/v1/messages`,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': eff.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system: system || undefined, messages }),
      };
    }
    if (eff.info.api_style === 'GEMINI') {
      const base = normalizeBaseUrl(eff.info.base_url);
      const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const contents = input.messages.filter((m) => m.role !== 'system').map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      return {
        url: `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(eff.apiKey)}`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents,
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      };
    }
    return {
      url: openAiCompletionUrl(eff.info.base_url),
      headers: {
        'Content-Type': 'application/json',
        ...(eff.apiKey ? { Authorization: `Bearer ${eff.apiKey}` } : {}),
      },
      body: JSON.stringify({ model, messages: input.messages, temperature, max_tokens: maxTokens }),
    };
  }

  private extractText(style: AiApiStyle, payload: any): string {
    if (style === 'ANTHROPIC') {
      return String((payload?.content || []).map((part: any) => part?.text || '').join('')).trim();
    }
    if (style === 'GEMINI') {
      const candidates = payload?.candidates || [];
      return String((candidates[0]?.content?.parts || []).map((part: any) => part?.text || '').join('')).trim();
    }
    return String(payload?.choices?.[0]?.message?.content || payload?.data?.choices?.[0]?.message?.content || '').trim();
  }

  public async generate(input: {
    tenantId?: string;
    provider?: string;
    model?: string;
    messages: AiChatMessage[];
    temperature?: number;
    max_tokens?: number;
  }): Promise<
    | { ok: true; content: string; provider: string; model: string; api_style: AiApiStyle; latency_ms: number }
    | { ok: false; code: string; message: string }
  > {
    const tenantId = String(input.tenantId || bootstrapTenantId()).trim();
    const requested = input.provider && this.effective(String(input.provider), tenantId) ? String(input.provider) : undefined;
    const allConfigured = Array.from(new Set([...Object.keys(BUILTIN_PROVIDERS), ...this.tenantProviderIds(tenantId)]))
      .filter((id) => Boolean(this.effective(id, tenantId)?.usable));
    const chosen = requested && this.effective(requested, tenantId)?.usable ? requested : allConfigured[0];
    if (!chosen) {
      return {
        ok: false,
        code: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'No AI provider is configured. Add any OpenAI-compatible, Anthropic or Gemini gateway in the AI Gateway panel.',
      };
    }
    const eff = this.effective(chosen, tenantId)!;
    const model = input.model?.trim() || eff.info.model;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const request = this.buildRequest(eff, model, input);
      const response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: controller.signal,
      });
      const payload: any = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          ok: false,
          code: 'AI_PROVIDER_HTTP_ERROR',
          message: `Provider ${chosen} returned HTTP ${response.status}: ${String(payload?.error?.message || payload?.error || payload?.message || 'unknown error').slice(0, 180)}`,
        };
      }
      const content = this.extractText(eff.info.api_style, payload);
      if (!content) return { ok: false, code: 'AI_EMPTY_RESPONSE', message: `Provider ${chosen} returned an empty completion.` };
      return { ok: true, content, provider: chosen, model, api_style: eff.info.api_style, latency_ms: Date.now() - started };
    } catch (error: any) {
      return {
        ok: false,
        code: error?.name === 'AbortError' ? 'AI_TIMEOUT' : 'AI_NETWORK_ERROR',
        message: error?.message || 'AI provider request failed.',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export const globalAiGateway = new AiGatewayService();
