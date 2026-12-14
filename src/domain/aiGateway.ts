import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Principal } from '../contracts/types';

export type AiProviderId = 'qwen' | 'doubao' | 'openai' | 'deepseek';

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  base_url: string;
  default_model: string;
  api_key_env: string;
  configured: boolean;
  model: string;
  source: 'ENV' | 'VAULT' | 'NONE';
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface StoredAiProviderConfig {
  api_key?: string;
  base_url?: string;
  model?: string;
  updated_at: string;
  updated_by?: string;
}

const PROVIDERS: Record<AiProviderId, { name: string; base_url: string; default_model: string; api_key_env: string }> = {
  qwen: {
    name: 'Qwen (通义千问)',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    default_model: 'qwen-plus',
    api_key_env: 'DASHSCOPE_API_KEY',
  },
  doubao: {
    name: 'Doubao (豆包 / Ark)',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    default_model: 'doubao-1-5-pro-32k-250115',
    api_key_env: 'ARK_API_KEY',
  },
  openai: {
    name: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-4o-mini',
    api_key_env: 'OPENAI_API_KEY',
  },
  deepseek: {
    name: 'DeepSeek',
    base_url: 'https://api.deepseek.com/v1',
    default_model: 'deepseek-chat',
    api_key_env: 'DEEPSEEK_API_KEY',
  },
};

export class AiGatewayService {
  private configs = new Map<AiProviderId, StoredAiProviderConfig>();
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
      for (const [provider, value] of Object.entries(parsed.providers || {})) {
        if (PROVIDERS[provider as AiProviderId] && value && typeof value === 'object') {
          this.configs.set(provider as AiProviderId, value as StoredAiProviderConfig);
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
      const providers: Record<string, StoredAiProviderConfig> = {};
      for (const [id, cfg] of this.configs.entries()) providers[id] = cfg;
      const payload = { saved_at: new Date().toISOString(), providers };
      fs.writeFileSync(this.persistFilePath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.chmodSync(this.persistFilePath, 0o600);
      this.lastSavedAt = payload.saved_at;
    } catch {
      // Non-fatal persistence failure.
    }
  }

  private effective(provider: AiProviderId): {
    info: Omit<AiProviderInfo, 'configured' | 'source'>;
    apiKey: string;
    source: AiProviderInfo['source'];
  } {
    const base = PROVIDERS[provider];
    const stored = this.configs.get(provider);
    const envKey = String(process.env[base.api_key_env] || '').trim();
    const apiKey = envKey || stored?.api_key?.trim() || '';
    return {
      info: {
        id: provider,
        name: base.name,
        base_url: (stored?.base_url || process.env[`${base.api_key_env.replace(/_API_KEY$/, '')}_BASE_URL`] || base.base_url).replace(/\/$/, ''),
        default_model: base.default_model,
        api_key_env: base.api_key_env,
        model: stored?.model?.trim() || String(process.env[`${base.api_key_env.replace(/_API_KEY$/, '')}_MODEL`] || '') || base.default_model,
      },
      apiKey,
      source: envKey ? 'ENV' : stored?.api_key ? 'VAULT' : 'NONE',
    };
  }

  public getStatus() {
    const providers: AiProviderInfo[] = (Object.keys(PROVIDERS) as AiProviderId[]).map((id) => {
      const eff = this.effective(id);
      return { ...eff.info, configured: Boolean(eff.apiKey), source: eff.source };
    });
    return {
      ready: providers.some((p) => p.configured),
      active_provider: providers.find((p) => p.configured)?.id || null,
      providers,
      storage: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : 'IN_MEMORY',
      last_saved_at: this.lastSavedAt,
    };
  }

  public configure(
    principal: Principal,
    providerId: string,
    input: { api_key?: string; base_url?: string; model?: string },
  ): { ok: true; data: ReturnType<AiGatewayService['getStatus']> } | { ok: false; status: number; code: string; message: string } {
    if (!['PLATFORM_ADMIN', 'CONNECTOR_ADMIN', 'APP_DEVELOPER'].includes(principal.role)) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only administrators can configure the AI gateway.' };
    }
    if (!PROVIDERS[providerId as AiProviderId]) {
      return { ok: false, status: 404, code: 'AI_PROVIDER_NOT_FOUND', message: `Unknown AI provider '${providerId}'.` };
    }
    const provider = providerId as AiProviderId;
    const existing = this.configs.get(provider) || { updated_at: new Date().toISOString() };
    if (typeof input.api_key === 'string' && input.api_key.trim()) existing.api_key = input.api_key.trim();
    if (typeof input.base_url === 'string' && input.base_url.trim()) {
      try {
        const parsed = new URL(input.base_url.trim());
        if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('invalid protocol');
      } catch {
        return { ok: false, status: 400, code: 'INVALID_BASE_URL', message: 'base_url must be a valid HTTP(S) URL.' };
      }
      existing.base_url = input.base_url.trim();
    }
    if (typeof input.model === 'string' && input.model.trim()) existing.model = input.model.trim();
    existing.updated_at = new Date().toISOString();
    existing.updated_by = principal.actor_id;
    this.configs.set(provider, existing);
    this.saveToDisk();
    return { ok: true, data: this.getStatus() };
  }

  public async generate(input: {
    provider?: AiProviderId;
    model?: string;
    messages: AiChatMessage[];
    temperature?: number;
    max_tokens?: number;
  }): Promise<
    | { ok: true; content: string; provider: AiProviderId; model: string; latency_ms: number }
    | { ok: false; code: string; message: string }
  > {
    const requested = input.provider && PROVIDERS[input.provider] ? input.provider : undefined;
    const candidates = requested
      ? [requested, ...(Object.keys(PROVIDERS) as AiProviderId[]).filter((id) => id !== requested)]
      : (Object.keys(PROVIDERS) as AiProviderId[]);
    const chosen = candidates.find((id) => this.effective(id).apiKey);
    if (!chosen) {
      return {
        ok: false,
        code: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'No AI provider is configured. Add a Qwen, Doubao, OpenAI or DeepSeek API key in the AI Gateway panel.',
      };
    }
    const eff = this.effective(chosen);
    const model = input.model?.trim() || eff.info.model;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const response = await fetch(`${eff.info.base_url}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${eff.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: input.messages,
          temperature: typeof input.temperature === 'number' ? input.temperature : 0.4,
          max_tokens: input.max_tokens || 600,
        }),
        signal: controller.signal,
      });
      const payload: any = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          ok: false,
          code: 'AI_PROVIDER_HTTP_ERROR',
          message: `Provider ${chosen} returned HTTP ${response.status}: ${String(payload?.error?.message || payload?.message || 'unknown error').slice(0, 180)}`,
        };
      }
      const content = String(payload?.choices?.[0]?.message?.content || payload?.data?.choices?.[0]?.message?.content || '').trim();
      if (!content) return { ok: false, code: 'AI_EMPTY_RESPONSE', message: `Provider ${chosen} returned an empty completion.` };
      return { ok: true, content, provider: chosen, model, latency_ms: Date.now() - started };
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
