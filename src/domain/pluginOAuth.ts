import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { Principal } from '../contracts/types';
import { PluginRegistry } from './plugins';
import { globalUserAuthService } from './userAuth';

export type OAuthConnectionStatus = 'CONNECTED' | 'NEEDS_AUTH' | 'EXPIRED' | 'UNCONFIGURED';

export interface OAuthProviderSpec {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  auth_url: string;
  token_url: string;
  refresh_url?: string;
  userinfo_url?: string;
  revoke_url?: string;
  default_scopes: string[];
  login_scopes?: string[];
  client_id_env: string;
  client_secret_env: string;
  dashboard_url: string;
  uses_pkce: boolean;
  client_id_param?: string;
  token_client_id_param?: string;
}

export interface OAuthClientOverride {
  client_id: string;
  auth_url?: string;
  token_url?: string;
  userinfo_url?: string;
  scopes?: string[];
  updated_by: string;
  updated_at: string;
}

interface PendingOAuthState {
  state: string;
  purpose: 'plugin' | 'user_login';
  plugin_id: string;
  actor_id: string;
  tenant_id: string;
  redirect_uri: string;
  code_verifier: string;
  scopes: string[];
  created_at: number;
  expires_at: number;
}

interface StoredOAuthToken {
  plugin_id: string;
  provider: string;
  tenant_id: string;
  actor_id: string;
  access_token: string;
  refresh_token?: string;
  token_type: string;
  scopes: string[];
  account_label?: string;
  obtained_at: string;
  expires_at?: string;
}

export interface PublicOAuthProviderView {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  auth_url: string;
  token_url: string;
  dashboard_url: string;
  scopes: string[];
  client_id_env: string;
  client_secret_env: string;
  client_configured: boolean;
  secret_configured: boolean;
  oauth_ready: boolean;
  token_persistence_ready: boolean;
  supports_pat: boolean;
  status: OAuthConnectionStatus;
  account_label?: string;
  granted_scopes?: string[];
  obtained_at?: string;
  expires_at?: string;
  has_refresh_token: boolean;
  callback_path: string;
  redirect_uri: string;
  dev_callback_uri: string;
  shared_callback_uri: string;
}

const DEFAULT_OAUTH_PROVIDERS: OAuthProviderSpec[] = [
  {
    plugin_id: 'github_repo_connector',
    provider: 'GITHUB',
    name: 'GitHub OAuth 2.0',
    name_zh: 'GitHub 仓库与 Actions (OAuth 2.0)',
    auth_url: 'https://github.com/login/oauth/authorize',
    token_url: 'https://github.com/login/oauth/access_token',
    userinfo_url: 'https://api.github.com/user',
    default_scopes: ['repo', 'read:user'],
    login_scopes: ['read:user', 'user:email'],
    client_id_env: 'GITHUB_OAUTH_CLIENT_ID',
    client_secret_env: 'GITHUB_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://github.com/settings/developers',
    uses_pkce: true,
  },
  {
    plugin_id: 'feishu_enterprise',
    provider: 'FEISHU',
    name: 'Feishu Open Platform OAuth 2.0',
    name_zh: '飞书开放平台 (OAuth 2.0)',
    auth_url: 'https://open.feishu.cn/open-apis/authen/v1/authorize',
    token_url: 'https://open.feishu.cn/open-apis/authen/v1/oidc/access_token',
    userinfo_url: 'https://open.feishu.cn/open-apis/authen/v1/user_info',
    default_scopes: ['im:message', 'contact:user.base:readonly'],
    login_scopes: ['contact:user.base:readonly'],
    client_id_env: 'FEISHU_OAUTH_CLIENT_ID',
    client_secret_env: 'FEISHU_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://open.feishu.cn/app',
    uses_pkce: false,
    client_id_param: 'app_id',
    token_client_id_param: 'client_id',
  },
  {
    plugin_id: 'dingtalk_enterprise',
    provider: 'DINGTALK',
    name: 'DingTalk OAuth 2.0',
    name_zh: '钉钉企业应用 (OAuth 2.0)',
    auth_url: 'https://login.dingtalk.com/oauth2/auth',
    token_url: 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken',
    userinfo_url: 'https://api.dingtalk.com/v1.0/contact/users/me',
    default_scopes: ['openid', 'corpid'],
    login_scopes: ['openid'],
    client_id_env: 'DINGTALK_OAUTH_CLIENT_ID',
    client_secret_env: 'DINGTALK_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://open-dev.dingtalk.com/',
    uses_pkce: false,
  },
  {
    plugin_id: 'slack_workspace',
    provider: 'SLACK',
    name: 'Slack Workspace OAuth 2.0',
    name_zh: 'Slack 工作区 (OAuth 2.0)',
    auth_url: 'https://slack.com/oauth/v2/authorize',
    token_url: 'https://slack.com/api/oauth.v2.access',
    userinfo_url: 'https://slack.com/api/auth.test',
    revoke_url: 'https://slack.com/api/auth.revoke',
    default_scopes: ['channels:read', 'chat:write'],
    login_scopes: ['identity.basic', 'identity.email'],
    client_id_env: 'SLACK_OAUTH_CLIENT_ID',
    client_secret_env: 'SLACK_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://api.slack.com/apps',
    uses_pkce: true,
  },
  {
    plugin_id: 'douyin_consumer',
    provider: 'DOUYIN',
    name: 'Douyin Open Platform OAuth 2.0',
    name_zh: '抖音开放平台 (OAuth 2.0)',
    auth_url: 'https://open.douyin.com/platform/oauth/connect/',
    token_url: 'https://open.douyin.com/oauth/access_token/',
    refresh_url: 'https://open.douyin.com/oauth/refresh_token/',
    userinfo_url: 'https://open.douyin.com/oauth/userinfo/',
    default_scopes: ['user_info'],
    login_scopes: ['user_info'],
    client_id_env: 'DOUYIN_CLIENT_KEY',
    client_secret_env: 'DOUYIN_CLIENT_SECRET',
    dashboard_url: 'https://developer.open-douyin.com/',
    uses_pkce: false,
    client_id_param: 'client_key',
    token_client_id_param: 'client_key',
  },
  {
    plugin_id: 'custom_oauth_connector',
    provider: 'CUSTOM_OAUTH',
    name: 'Generic 3P OAuth 2.0 Connector',
    name_zh: '通用第三方 OAuth 2.0 连接器',
    auth_url: 'https://provider.example.com/oauth/authorize',
    token_url: 'https://provider.example.com/oauth/token',
    userinfo_url: 'https://provider.example.com/oauth/userinfo',
    default_scopes: ['openid', 'profile', 'email'],
    login_scopes: ['openid', 'profile', 'email'],
    client_id_env: 'OAUTH_CLIENT_ID',
    client_secret_env: 'OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://oauth.net/2/',
    uses_pkce: true,
  },
];

function isBlockedPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const normalized = lower.replace(/^\[|\]$/g, '');
  if (normalized.includes(':')) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      /^f[cd][0-9a-f]{2}:/i.test(normalized) ||
      /^fe[89ab][0-9a-f]:/i.test(normalized) ||
      /^ff[0-9a-f]{2}:/i.test(normalized) ||
      /^::ffff:(127|10|192\.168|169\.254)\./i.test(normalized)
    ) return true;
  }
  if (/^(0|10|127)\./.test(normalized) || /^192\.168\./.test(normalized) || /^169\.254\./.test(normalized) || /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(normalized) || /^198\.(1[89])\./.test(normalized) || /^224\./.test(normalized) || /^240\./.test(normalized)) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(lower);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function validateExternalHttpsUrl(raw: string): { valid: true; url: URL } | { valid: false; reason: string } {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      return { valid: false, reason: 'OAuth provider endpoints must use HTTPS.' };
    }
    if (parsed.username || parsed.password || parsed.hash) {
      return { valid: false, reason: 'OAuth provider URLs must not contain credentials or fragments.' };
    }
    if (isBlockedPrivateHostname(parsed.hostname)) {
      return { valid: false, reason: `Blocked loopback or private host '${parsed.hostname}'.` };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'Invalid URL format.' };
  }
}

function isPublicOAuthAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      return net.isIP(mapped) === 4 && isPublicOAuthAddress(mapped);
    }
    const first = Number.parseInt(normalized.split(':')[0] || '0', 16);
    return first >= 0x2000 && first <= 0x3fff && !normalized.startsWith('2001:db8:');
  }
  return false;
}

export async function safeExternalFetch(
  rawUrl: string | URL | Request,
  init: RequestInit = {},
  fetchImpl?: typeof fetch,
): Promise<Response> {
  const raw = rawUrl instanceof Request ? rawUrl.url : String(rawUrl);
  const validation = validateExternalHttpsUrl(raw);
  if (!validation.valid) throw new Error(validation.reason);
  if (fetchImpl) {
    return fetchImpl(validation.url, { ...init, redirect: 'error' });
  }
  const hostname = validation.url.hostname.replace(/^\\[|\\]$/g, '');
  const resolved = net.isIP(hostname)
    ? [{ address: hostname, family: net.isIP(hostname) }]
    : await dns.lookup(hostname, { all: true, verbatim: true });
  if (!resolved.length || resolved.some((entry) => !isPublicOAuthAddress(entry.address))) {
    throw new Error('OAuth provider hostname resolves to a non-public network address.');
  }

  const pinned = resolved[0];
  const headers = new Headers(init.headers);
  const requestHeaders: Record<string, string> = {};
  headers.forEach((value, key) => { requestHeaders[key] = value; });
  const method = init.method || 'GET';
  const body = init.body;
  return new Promise<Response>((resolve, reject) => {
    const request = https.request({
      protocol: 'https:',
      hostname,
      port: validation.url.port || 443,
      path: validation.url.pathname + validation.url.search,
      method,
      headers: requestHeaders,
      servername: net.isIP(hostname) ? undefined : hostname,
      lookup: ((_: string, options: any, callback: (...args: any[]) => void) => {
        if (options?.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      }) as any,
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const maxResponseBytes = 2 * 1024 * 1024;
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.length;
        if (total > maxResponseBytes) {
          request.destroy(new Error('OAuth provider response exceeds the 2 MiB limit.'));
          return;
        }
        chunks.push(buffer);
      });
      response.on('end', () => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(key, item));
          else if (typeof value === 'string') responseHeaders.set(key, value);
        }
        const status = response.statusCode || 502;
        resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
          status,
          statusText: response.statusMessage,
          headers: responseHeaders,
        }));
      });
      response.on('error', reject);
    });
    request.setTimeout(15_000, () => request.destroy(new Error('OAuth provider request timed out.')));
    request.on('error', reject);
    if (init.signal) {
      if (init.signal.aborted) request.destroy(new Error('OAuth provider request aborted.'));
      else init.signal.addEventListener('abort', () => request.destroy(new Error('OAuth provider request aborted.')), { once: true });
    }
    if (typeof body === 'string') request.write(body);
    else if (body instanceof URLSearchParams) request.write(body.toString());
    else if (Buffer.isBuffer(body)) request.write(body);
    else if (body instanceof Uint8Array) request.write(Buffer.from(body));
    else if (body !== undefined && body !== null) {
      request.destroy(new Error('Unsupported OAuth request body type.'));
      return;
    }
    request.end();
  });
}

export function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function base64UrlSha256(verifier: string): string {
  return crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export class PluginOAuthManager {
  private providers: Map<string, OAuthProviderSpec> = new Map();
  private clientOverrides: Map<string, OAuthClientOverride> = new Map();
  private pendingStates: Map<string, PendingOAuthState> = new Map();
  private tokenVault: Map<string, StoredOAuthToken> = new Map();
  private persistFilePath: string | null;
  private encryptedTokenVaultUnavailable = false;
  private opaqueEncryptedTokenVault: Record<string, any> | null = null;
  private tokenVaultLockedReason: 'KEY_MISSING' | 'KEY_INVALID' | 'DATA_INVALID' | null = null;
  private refreshInFlight = new Map<string, Promise<{ ok: true; expires_at?: string } | { ok: false; status: number; code: string; message: string }>>();
  public lastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    this.persistFilePath = null;
    for (const spec of DEFAULT_OAUTH_PROVIDERS) {
      this.providers.set(spec.plugin_id, spec);
    }
    if (!(persistFilePath === null || (persistFilePath === undefined && isTestProcess))) {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'plugin-oauth-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      status: this.tokenVaultLockedReason ? 'DEGRADED' : 'UP',
      token_vault_status: this.tokenVaultLockedReason ? 'LOCKED' : 'READY',
      token_vault_lock_reason: this.tokenVaultLockedReason,
      type: this.persistFilePath ? 'PERSISTENT_DISK_WAL' : 'IN_MEMORY_TEST_ISOLATED',
      file_path: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : null,
      client_overrides_count: this.clientOverrides.size,
      tokens_count: this.tokenVault.size,
      token_encryption_configured: Boolean(this.getTokenEncryptionKey()),
      token_persistence_ready: !this.persistFilePath || (Boolean(this.getTokenEncryptionKey()) && !this.tokenVaultLockedReason),
      last_checkpoint_at: this.lastSavedAt,
    };
  }

  private getTokenEncryptionKey(): Buffer | null {
    const configured = process.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim();
    if (!configured) return null;
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }

  public loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data !== 'object') return;
      let hadLegacyClientSecret = false;
      if (data.clientOverrides && typeof data.clientOverrides === 'object') {
        for (const [k, value] of Object.entries(data.clientOverrides)) {
          if (!value || typeof value !== 'object') continue;
          const v = value as Record<string, any>;
          if (Object.prototype.hasOwnProperty.call(v, 'client_secret')) hadLegacyClientSecret = true;
          this.clientOverrides.set(k, {
            client_id: String(v.client_id || ''),
            auth_url: typeof v.auth_url === 'string' ? v.auth_url : undefined,
            token_url: typeof v.token_url === 'string' ? v.token_url : undefined,
            userinfo_url: typeof v.userinfo_url === 'string' ? v.userinfo_url : undefined,
            scopes: Array.isArray(v.scopes) ? v.scopes.map(String) : undefined,
            updated_by: String(v.updated_by || 'legacy'),
            updated_at: String(v.updated_at || new Date().toISOString()),
          });
        }
      }
      const storedVault = data.tokenVault;
      if (storedVault && typeof storedVault === 'object' && storedVault.encrypted === true) {
        this.opaqueEncryptedTokenVault = storedVault as Record<string, any>;
        if (storedVault.empty === true) {
          this.tokenVault.clear();
        } else {
          const key = this.getTokenEncryptionKey();
          if (!key) {
            this.encryptedTokenVaultUnavailable = true;
            this.tokenVaultLockedReason = 'KEY_MISSING';
          } else {
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(storedVault.iv, 'base64'));
            decipher.setAuthTag(Buffer.from(storedVault.tag, 'base64'));
            const plaintext = Buffer.concat([
              decipher.update(Buffer.from(storedVault.ciphertext, 'base64')),
              decipher.final(),
            ]).toString('utf8');
            const tokens = JSON.parse(plaintext) as Record<string, StoredOAuthToken>;
            if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) throw new Error('Invalid token vault payload');
            for (const [k, v] of Object.entries(tokens)) this.tokenVault.set(k, v);
            this.opaqueEncryptedTokenVault = null;
            this.encryptedTokenVaultUnavailable = false;
            this.tokenVaultLockedReason = null;
          }
        }
      } else if (storedVault && typeof storedVault === 'object') {
        // Migrate legacy plaintext token records only when an encryption key is available.
        const key = this.getTokenEncryptionKey();
        if (key) {
          for (const [k, v] of Object.entries(storedVault)) {
            if (v && typeof v === 'object') this.tokenVault.set(k, v as StoredOAuthToken);
          }
          this.saveToDisk();
        } else {
          this.tokenVault.clear();
          this.saveToDisk();
        }
      }
      if (hadLegacyClientSecret && !this.tokenVaultLockedReason) this.saveToDisk();
      this.lastSavedAt = typeof data.saved_at === 'string' ? data.saved_at : new Date().toISOString();
    } catch {
      if (this.opaqueEncryptedTokenVault) {
        this.encryptedTokenVaultUnavailable = true;
        this.tokenVaultLockedReason = this.getTokenEncryptionKey() ? 'KEY_INVALID' : 'KEY_MISSING';
      } else {
        this.tokenVaultLockedReason = 'DATA_INVALID';
      }
    }
  }

  public saveToDisk(): void {
    if (!this.persistFilePath || (this.tokenVaultLockedReason && !this.opaqueEncryptedTokenVault)) return;
    try {
      fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
      const nowIso = new Date().toISOString();
      const overridesObj: Record<string, OAuthClientOverride> = {};
      for (const [k, v] of this.clientOverrides.entries()) overridesObj[k] = v;
      let tokenVault: Record<string, any>;
      if (this.tokenVaultLockedReason && this.opaqueEncryptedTokenVault) {
        tokenVault = this.opaqueEncryptedTokenVault;
      } else if (this.tokenVault.size === 0) {
        tokenVault = { encrypted: true, empty: true };
      } else {
        const key = this.getTokenEncryptionKey();
        if (!key) return;
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const plaintext = JSON.stringify(Object.fromEntries(this.tokenVault.entries()));
        const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        tokenVault = {
          encrypted: true,
          algorithm: 'aes-256-gcm',
          iv: iv.toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
          ciphertext: ciphertext.toString('base64'),
        };
      }
      const payload = { saved_at: nowIso, clientOverrides: overridesObj, tokenVault };
      const tempPath = `${this.persistFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tempPath, this.persistFilePath);
      fs.chmodSync(this.persistFilePath, 0o600);
      this.lastSavedAt = nowIso;
    } catch {
      // Non-fatal WAL write failure; tokens remain available only in process memory.
    }
  }

  private vaultKey(tenantId: string, actorId: string, pluginId: string): string {
    return `${tenantId}::${actorId}::${pluginId}`;
  }

  public resolveAppBaseUrl(requestOrigin?: string, env: Record<string, string | undefined> = process.env): string {
    const appUrl = env.APP_URL?.trim();
    if (appUrl && appUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(appUrl)) {
      return appUrl.replace(/\/$/, '');
    }
    if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
      return requestOrigin.replace(/\/$/, '');
    }
    return 'http://localhost:3000';
  }

  public getCallbackUri(requestOrigin?: string, env: Record<string, string | undefined> = process.env): string {
    return `${this.resolveAppBaseUrl(requestOrigin, env)}/auth/callback`;
  }

  private resolveEffectiveSpec(
    pluginId: string,
    env: Record<string, string | undefined> = process.env,
  ): {
    spec: OAuthProviderSpec;
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    userinfoUrl?: string;
    scopes: string[];
  } | null {
    const spec = this.providers.get(pluginId);
    if (!spec) return null;
    const override = this.clientOverrides.get(pluginId);

    const envClientId =
      env[spec.client_id_env]?.trim() ||
      (pluginId === 'custom_oauth_connector'
        ? env.OAUTH_CLIENT_ID?.trim() || env.CLIENT_ID?.trim() || ''
        : '');
    const envClientSecret =
      env[spec.client_secret_env]?.trim() ||
      (pluginId === 'custom_oauth_connector'
        ? env.OAUTH_CLIENT_SECRET?.trim() || env.CLIENT_SECRET?.trim() || ''
        : '');

    const clientId = envClientId || override?.client_id || '';
    const clientSecret = envClientSecret;
    const authUrl =
      override?.auth_url ||
      (pluginId === 'custom_oauth_connector' && env.OAUTH_PROVIDER_URL?.trim()) ||
      spec.auth_url;
    const tokenUrl =
      override?.token_url ||
      (pluginId === 'custom_oauth_connector' && env.OAUTH_TOKEN_URL?.trim()) ||
      spec.token_url;
    const userinfoUrl =
      override?.userinfo_url ||
      (pluginId === 'custom_oauth_connector' && env.OAUTH_USERINFO_URL?.trim()) ||
      spec.userinfo_url;
    const scopes = override?.scopes && override.scopes.length > 0 ? override.scopes : spec.default_scopes;

    return { spec, clientId, clientSecret, authUrl, tokenUrl, userinfoUrl, scopes };
  }

  public listProviders(
    principal: Principal,
    requestOrigin?: string,
    env: Record<string, string | undefined> = process.env,
  ): PublicOAuthProviderView[] {
    const redirectUri = this.getCallbackUri(requestOrigin, env);
    const out: PublicOAuthProviderView[] = [];

    for (const spec of this.providers.values()) {
      const effective = this.resolveEffectiveSpec(spec.plugin_id, env)!;
      const token = this.tokenVault.get(this.vaultKey(principal.tenant_id, principal.actor_id, spec.plugin_id));
      const clientConfigured = Boolean(effective.clientId);
      const oauthReady =
        clientConfigured &&
        Boolean(effective.clientSecret) &&
        (!this.persistFilePath || (Boolean(this.getTokenEncryptionKey()) && !this.tokenVaultLockedReason));

      let status: OAuthConnectionStatus = 'UNCONFIGURED';
      if (token) {
        if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) {
          status = 'EXPIRED';
        } else {
          status = 'CONNECTED';
        }
      } else if (oauthReady) {
        status = 'NEEDS_AUTH';
      }

      out.push({
        plugin_id: spec.plugin_id,
        provider: spec.provider,
        name: spec.name,
        name_zh: spec.name_zh,
        auth_url: effective.authUrl,
        token_url: effective.tokenUrl,
        dashboard_url: spec.dashboard_url,
        scopes: effective.scopes,
        client_id_env: spec.client_id_env,
        client_secret_env: spec.client_secret_env,
        client_configured: clientConfigured,
        secret_configured: Boolean(effective.clientSecret),
        oauth_ready: oauthReady,
        token_persistence_ready: !this.persistFilePath || Boolean(this.getTokenEncryptionKey()),
        supports_pat: spec.plugin_id === 'github_repo_connector',
        status,
        account_label: token?.account_label,
        granted_scopes: token?.scopes,
        obtained_at: token?.obtained_at,
        expires_at: token?.expires_at,
        has_refresh_token: Boolean(token?.refresh_token),
        callback_path: '/auth/callback',
        redirect_uri: redirectUri,
        dev_callback_uri: redirectUri,
        shared_callback_uri: redirectUri,
      });
    }
    return out;
  }

  public registerClientConfig(
    principal: Principal,
    pluginId: string,
    payload: { client_id?: string; auth_url?: string; token_url?: string; userinfo_url?: string; scopes?: string[] },
  ): { ok: true; updated: OAuthClientOverride } | { ok: false; status: number; code: string; message: string } {
    if (principal.role !== 'PLATFORM_ADMIN' && principal.role !== 'CONNECTOR_ADMIN') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Only PLATFORM_ADMIN or CONNECTOR_ADMIN can update OAuth client configuration.',
      };
    }

    if (!this.providers.has(pluginId)) {
      return { ok: false, status: 404, code: 'OAUTH_PROVIDER_NOT_FOUND', message: `Unknown OAuth plugin '${pluginId}'.` };
    }

    if (Object.prototype.hasOwnProperty.call(payload as object, 'client_secret')) {
      return {
        ok: false,
        status: 400,
        code: 'OAUTH_SECRET_SERVER_ONLY',
        message: 'Client Secrets must be injected through the deployment secret manager; this API never accepts or persists them.',
      };
    }

    const clientId = String(payload.client_id || '').trim();
    if (!clientId) {
      return { ok: false, status: 400, code: 'MISSING_CLIENT_ID', message: 'client_id is required.' };
    }

    if (payload.auth_url) {
      const v = validateExternalHttpsUrl(payload.auth_url);
      if (!v.valid) {
        return { ok: false, status: 400, code: 'INVALID_AUTH_URL', message: v.reason };
      }
    }
    if (payload.token_url) {
      const v = validateExternalHttpsUrl(payload.token_url);
      if (!v.valid) {
        return { ok: false, status: 400, code: 'INVALID_TOKEN_URL', message: v.reason };
      }
    }
    if (payload.userinfo_url) {
      const v = validateExternalHttpsUrl(payload.userinfo_url);
      if (!v.valid) {
        return { ok: false, status: 400, code: 'INVALID_USERINFO_URL', message: v.reason };
      }
    }

    const override: OAuthClientOverride = {
      client_id: clientId,
      auth_url: payload.auth_url?.trim(),
      token_url: payload.token_url?.trim(),
      userinfo_url: payload.userinfo_url?.trim(),
      scopes: Array.isArray(payload.scopes)
        ? payload.scopes.map((s) => String(s).trim()).filter(Boolean)
        : undefined,
      updated_by: principal.actor_id,
      updated_at: new Date().toISOString(),
    };
    this.clientOverrides.set(pluginId, override);
    this.saveToDisk();
    return { ok: true, updated: override };
  }

  public createAuthorizationUrl(
    principal: Principal,
    pluginId: string,
    requestOrigin?: string,
    env: Record<string, string | undefined> = process.env,
  ):
    | { ok: true; url: string; state: string; redirect_uri: string; scopes: string[]; provider: string }
    | {
        ok: false;
        status: number;
        code: string;
        message: string;
        details?: { redirect_uri: string; required_env: string[]; dashboard_url: string };
      } {
    if (principal.actor_id === 'usr_devon_revoked' || principal.grants.length === 0) {
      return {
        ok: false,
        status: 403,
        code: 'PRINCIPAL_REVOKED',
        message: 'Revoked or grant-less identity cannot initiate OAuth 2.0 plugin authorization.',
      };
    }
    if (principal.role === 'AUDITOR') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Auditor role is read-only and cannot authorize external OAuth 2.0 plugins.',
      };
    }

    const effective = this.resolveEffectiveSpec(pluginId, env);
    if (!effective) {
      return {
        ok: false,
        status: 404,
        code: 'OAUTH_PROVIDER_NOT_FOUND',
        message: `Plugin '${pluginId}' does not support OAuth 2.0 authorization.`,
      };
    }

    const redirectUri = this.getCallbackUri(requestOrigin, env);
    if (!effective.clientId || !effective.clientSecret) {
      const missingEnv = [
        ...(!effective.clientId ? [effective.spec.client_id_env] : []),
        ...(!effective.clientSecret ? [effective.spec.client_secret_env] : []),
      ];
      return {
        ok: false,
        status: 412,
        code: 'OAUTH_CLIENT_NOT_CONFIGURED',
        message: `尚未完整配置 ${effective.spec.name_zh} 的服务端 OAuth 凭据。缺少：${missingEnv.join(', ')}。请在部署平台的 Secrets 中注入凭据后重试。`,
        details: {
          redirect_uri: redirectUri,
          required_env: [effective.spec.client_id_env, effective.spec.client_secret_env],
          dashboard_url: effective.spec.dashboard_url,
        },
      };
    }
    if (this.persistFilePath && (!this.getTokenEncryptionKey() || this.tokenVaultLockedReason)) {
      return {
        ok: false,
        status: 412,
        code: 'OAUTH_TOKEN_ENCRYPTION_KEY_MISSING',
        message: 'OAuth token persistence is disabled until OAUTH_TOKEN_ENCRYPTION_KEY is configured on the server.',
        details: {
          redirect_uri: redirectUri,
          required_env: ['OAUTH_TOKEN_ENCRYPTION_KEY'],
          dashboard_url: effective.spec.dashboard_url,
        },
      };
    }

    const validAuth = validateExternalHttpsUrl(effective.authUrl);
    if (!validAuth.valid) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_AUTH_URL',
        message: validAuth.reason,
      };
    }

    // Purge expired states
    const now = Date.now();
    for (const [k, st] of this.pendingStates.entries()) {
      if (st.expires_at <= now) this.pendingStates.delete(k);
    }

    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = base64UrlSha256(codeVerifier);

    this.pendingStates.set(state, {
      state,
      purpose: 'plugin',
      plugin_id: pluginId,
      actor_id: principal.actor_id,
      tenant_id: principal.tenant_id,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      scopes: effective.scopes,
      created_at: now,
      expires_at: now + 10 * 60_000,
    });

    const params = new URLSearchParams({
      [effective.spec.client_id_param || 'client_id']: effective.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: effective.scopes.join(' '),
      state,
    });

    if (effective.spec.uses_pkce) {
      params.set('code_challenge', codeChallenge);
      params.set('code_challenge_method', 'S256');
    }

    return {
      ok: true,
      url: `${effective.authUrl}?${params.toString()}`,
      state,
      redirect_uri: redirectUri,
      scopes: effective.scopes,
      provider: effective.spec.provider,
    };
  }

  public createUserLoginAuthorizationUrl(
    pluginId: string,
    requestOrigin?: string,
    env: Record<string, string | undefined> = process.env,
  ):
    | { ok: true; url: string; state: string; redirect_uri: string; scopes: string[]; provider: string }
    | {
        ok: false;
        status: number;
        code: string;
        message: string;
        details?: { redirect_uri: string; required_env: string[]; dashboard_url: string };
      } {
    const effective = this.resolveEffectiveSpec(pluginId, env);
    if (!effective) {
      return {
        ok: false,
        status: 404,
        code: 'OAUTH_PROVIDER_NOT_FOUND',
        message: `OAuth 2.0 login provider '${pluginId}' not found.`,
      };
    }

    const redirectUri = this.getCallbackUri(requestOrigin, env);
    if (!effective.clientId || !effective.clientSecret) {
      const missingEnvs: string[] = [];
      if (!effective.clientId) missingEnvs.push(effective.spec.client_id_env);
      if (!effective.clientSecret) missingEnvs.push(effective.spec.client_secret_env);
      return {
        ok: false,
        status: 412,
        code: 'OAUTH_CLIENT_NOT_CONFIGURED',
        message: !effective.clientId
          ? `尚未配置 ${effective.spec.name_zh} 登录的 Client ID & Client Secret（服务端环境变量 ${missingEnvs.join(', ')}）。`
          : `已登记 Client ID，但服务端环境变量 ${effective.spec.client_secret_env} 尚未设置，无法交换授权令牌。`,
        details: {
          redirect_uri: redirectUri,
          required_env: [effective.spec.client_id_env, effective.spec.client_secret_env],
          dashboard_url: effective.spec.dashboard_url,
        },
      };
    }

    const validAuth = validateExternalHttpsUrl(effective.authUrl);
    if (!validAuth.valid) {
      return { ok: false, status: 400, code: 'INVALID_AUTH_URL', message: validAuth.reason };
    }

    const now = Date.now();
    for (const [k, st] of this.pendingStates.entries()) {
      if (st.expires_at <= now) this.pendingStates.delete(k);
    }

    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = base64UrlSha256(codeVerifier);
    const loginScopes =
      effective.spec.login_scopes && effective.spec.login_scopes.length > 0
        ? effective.spec.login_scopes
        : effective.scopes;

    this.pendingStates.set(state, {
      state,
      purpose: 'user_login',
      plugin_id: pluginId,
      actor_id: 'anonymous_login',
      tenant_id: 'tenant_acme_corp',
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      scopes: loginScopes,
      created_at: now,
      expires_at: now + 10 * 60_000,
    });

    const params = new URLSearchParams({
      [effective.spec.client_id_param || 'client_id']: effective.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: loginScopes.join(' '),
      state,
    });

    if (effective.spec.uses_pkce) {
      params.set('code_challenge', codeChallenge);
      params.set('code_challenge_method', 'S256');
    }

    return {
      ok: true,
      url: `${effective.authUrl}?${params.toString()}`,
      state,
      redirect_uri: redirectUri,
      scopes: loginScopes,
      provider: effective.spec.provider,
    };
  }

  public async handleCallback(
    query: { code?: string; authCode?: string; auth_code?: string; state?: string; error?: string; error_description?: string },
    opts: {
      env?: Record<string, string | undefined>;
      fetchImpl?: typeof fetch;
    } = {},
  ): Promise<{
    ok: boolean;
    status: number;
    purpose?: 'plugin' | 'user_login';
    exchange_code?: string;
    plugin_id?: string;
    provider?: string;
    actor_id?: string;
    tenant_id?: string;
    error_code?: string;
    message: string;
  }> {
    const env = opts.env || process.env;
    const stateKey = String(query.state || '').trim();
    const pending = stateKey ? this.pendingStates.get(stateKey) : undefined;

    // Single-use CSRF state consumption
    if (stateKey && pending) {
      this.pendingStates.delete(stateKey);
    }

    if (!pending || pending.expires_at <= Date.now()) {
      return {
        ok: false,
        status: 400,
        error_code: 'INVALID_OR_EXPIRED_STATE',
        message: 'OAuth 2.0 state parameter is missing, expired, or already consumed.',
      };
    }

    if (query.error) {
      return {
        ok: false,
        status: 400,
        plugin_id: pending.plugin_id,
        error_code: String(query.error),
        message: String(query.error_description || query.error),
      };
    }

    const code = String(query.code || query.authCode || query.auth_code || '').trim();
    if (!code) {
      return {
        ok: false,
        status: 400,
        plugin_id: pending.plugin_id,
        error_code: 'MISSING_AUTH_CODE',
        message: 'Authorization callback did not include an authorization code.',
      };
    }

    const effective = this.resolveEffectiveSpec(pending.plugin_id, env);
    if (pending.purpose === 'plugin' && this.persistFilePath && (this.tokenVaultLockedReason || !this.getTokenEncryptionKey())) {
      return { ok: false, status: 412, plugin_id: pending.plugin_id, error_code: 'OAUTH_TOKEN_VAULT_LOCKED', message: 'OAuth token vault is locked. Restore the original OAUTH_TOKEN_ENCRYPTION_KEY before reconnecting providers.' };
    }
    if (!effective) {
      return {
        ok: false,
        status: 404,
        plugin_id: pending.plugin_id,
        error_code: 'OAUTH_PROVIDER_NOT_FOUND',
        message: 'OAuth provider specification no longer exists.',
      };
    }

    if (!effective.clientSecret) {
      return {
        ok: false,
        status: 412,
        plugin_id: pending.plugin_id,
        provider: effective.spec.provider,
        error_code: 'OAUTH_SECRET_NOT_CONFIGURED',
        message: `Server environment variable ${effective.spec.client_secret_env} is required to exchange OAuth authorization code.`,
      };
    }

    const validTokenUrl = validateExternalHttpsUrl(effective.tokenUrl);
    if (!validTokenUrl.valid) {
      return {
        ok: false,
        status: 400,
        plugin_id: pending.plugin_id,
        error_code: 'INVALID_TOKEN_URL',
        message: validTokenUrl.reason,
      };
    }

    const doFetch = (url: string | URL | Request, init?: RequestInit) => safeExternalFetch(url, init, opts.fetchImpl);
    const formBody = new URLSearchParams({
      grant_type: 'authorization_code',
      [effective.spec.token_client_id_param || 'client_id']: effective.clientId,
      client_secret: effective.clientSecret,
      code,
      redirect_uri: pending.redirect_uri,
    });
    if (effective.spec.uses_pkce) {
      formBody.set('code_verifier', pending.code_verifier);
    }

    try {
      let tokenResp: Response;
      if (effective.spec.provider === 'FEISHU') {
        const appTokenResp = await doFetch('https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ app_id: effective.clientId, app_secret: effective.clientSecret }),
        });
        const appTokenJson: any = await appTokenResp.json().catch(() => ({}));
        const appAccessToken = appTokenJson?.app_access_token || appTokenJson?.data?.app_access_token;
        if (!appTokenResp.ok || !appAccessToken) {
          return {
            ok: false,
            status: 502,
            plugin_id: pending.plugin_id,
            provider: effective.spec.provider,
            error_code: appTokenJson?.code || 'FEISHU_APP_TOKEN_FAILED',
            message: 'Feishu app access token could not be obtained. Verify the server-side App ID and App Secret.',
          };
        }
        tokenResp = await doFetch(effective.tokenUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${appAccessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ grant_type: 'authorization_code', code }),
        });
      } else if (effective.spec.provider === 'DINGTALK') {
        tokenResp = await doFetch(effective.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            clientId: effective.clientId,
            clientSecret: effective.clientSecret,
            code,
            grantType: 'authorization_code',
          }),
        });
      } else {
        tokenResp = await doFetch(effective.tokenUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: formBody.toString(),
        });
      }

      const tokenJson: any = await tokenResp.json().catch(() => ({}));
      const accessToken = tokenJson?.access_token || tokenJson?.data?.access_token || tokenJson?.accessToken;
      if (!tokenResp.ok || !accessToken) {
        return {
          ok: false,
          status: 502,
          plugin_id: pending.plugin_id,
          provider: effective.spec.provider,
          error_code: tokenJson?.error || tokenJson?.code || 'TOKEN_EXCHANGE_FAILED',
          message: tokenJson?.error_description || tokenJson?.msg || tokenJson?.message || `Token exchange failed with HTTP ${tokenResp.status}.`,
        };
      }

      const rawExpiresIn = tokenJson?.expires_in ?? tokenJson?.data?.expires_in ?? tokenJson?.expireIn;
      const expiresIn = rawExpiresIn !== undefined ? Number(rawExpiresIn) : 3600;
      const grantedScopesRaw = tokenJson?.scope || tokenJson?.data?.scope || pending.scopes.join(' ');
      const grantedScopes = String(grantedScopesRaw)
        .split(/[\s,]+/)
        .filter(Boolean);

      if (pending.purpose === 'user_login') {
        let extSubject =
          String(tokenJson?.authed_user?.id || tokenJson?.open_id || tokenJson?.sub || '');
        let extName = String(tokenJson?.name || '');
        let extEmail = typeof tokenJson?.email === 'string' ? tokenJson.email : undefined;

        if (effective.userinfoUrl) {
          const validUserInfo = validateExternalHttpsUrl(effective.userinfoUrl);
          if (validUserInfo.valid) {
            try {
              const userResp = await doFetch(effective.userinfoUrl, {
                method: 'GET',
                headers: {
                  ...(effective.spec.provider === 'DINGTALK'
                    ? { 'x-acs-dingtalk-access-token': accessToken }
                    : { Authorization: `Bearer ${accessToken}` }),
                  Accept: 'application/json',
                  'User-Agent': 'AI-Agent-Stack-OAuth2/1.0',
                },
              });
              const userJson: any = await userResp.json().catch(() => ({}));
              const profileData = userJson?.data || userJson;
              extSubject =
                String(
                  profileData?.id ||
                    profileData?.sub ||
                    profileData?.user_id ||
                    profileData?.userId ||
                    profileData?.open_id ||
                    profileData?.unionId ||
                    extSubject ||
                    '',
                );
              extName =
                String(
                  profileData?.name ||
                    profileData?.login ||
                    profileData?.nick ||
                    profileData?.user ||
                    extName ||
                    '',
                );
              extEmail =
                typeof profileData?.email === 'string'
                  ? profileData.email
                  : extEmail;
            } catch {
              // Fallback to token payload claims if userinfo endpoint did not respond
            }
          }
        }

        if (!extSubject) {
          extSubject = crypto.createHash('sha256').update(`${effective.spec.provider}:${accessToken}`).digest('hex').slice(0, 16);
        }

        const loginRes = globalUserAuthService.loginOrRegisterWithOAuth({
          provider: effective.spec.provider,
          subject: extSubject,
          name: extName || undefined,
          email: extEmail,
        });
        if (loginRes.ok === false) {
          return {
            ok: false,
            status: loginRes.status,
            purpose: 'user_login',
            plugin_id: pending.plugin_id,
            provider: effective.spec.provider,
            error_code: loginRes.code,
            message: loginRes.message,
          };
        }

        return {
          ok: true,
          status: 200,
          purpose: 'user_login',
          exchange_code: loginRes.exchange_code,
          plugin_id: pending.plugin_id,
          provider: effective.spec.provider,
          actor_id: loginRes.user.id,
          tenant_id: loginRes.user.tenant_id,
          message: `${effective.spec.name_zh} OAuth 2.0 登录成功，正在同步工作台会话…`,
        };
      }

      const stored: StoredOAuthToken = {
        plugin_id: pending.plugin_id,
        provider: effective.spec.provider,
        tenant_id: pending.tenant_id,
        actor_id: pending.actor_id,
        access_token: String(accessToken),
        refresh_token: tokenJson?.refresh_token || tokenJson?.data?.refresh_token || tokenJson?.refreshToken ? String(tokenJson?.refresh_token || tokenJson?.data?.refresh_token || tokenJson?.refreshToken) : undefined,
        token_type: String(tokenJson?.token_type || 'Bearer'),
        scopes: grantedScopes,
        account_label: tokenJson?.authed_user?.id || tokenJson?.account || `${effective.spec.provider} Authorized`,
        obtained_at: new Date().toISOString(),
        expires_at: Number.isFinite(expiresIn)
          ? new Date(Date.now() + expiresIn * 1000).toISOString()
          : undefined,
      };

      this.tokenVault.set(this.vaultKey(pending.tenant_id, pending.actor_id, pending.plugin_id), stored);
      this.saveToDisk();

      // Mark plugin configured cleanly (non-secret status only)
      const plugin = PluginRegistry.getPlugin(pending.plugin_id);
      if (plugin) {
        plugin.is_configured = true;
        plugin.is_active = true;
        PluginRegistry.saveToDisk();
      }

      return {
        ok: true,
        status: 200,
        purpose: 'plugin',
        plugin_id: pending.plugin_id,
        provider: effective.spec.provider,
        actor_id: pending.actor_id,
        tenant_id: pending.tenant_id,
        message: `${effective.spec.name_zh} OAuth 2.0 授权成功`,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 502,
        plugin_id: pending.plugin_id,
        provider: effective.spec.provider,
        error_code: 'TOKEN_EXCHANGE_NETWORK_ERROR',
        message: err?.message || 'Failed to contact OAuth token endpoint.',
      };
    }
  }

  public async refreshToken(
    principal: Principal,
    pluginId: string,
    opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
  ): Promise<{ ok: true; expires_at?: string } | { ok: false; status: number; code: string; message: string }> {
    const key = this.vaultKey(principal.tenant_id, principal.actor_id, pluginId);
    const inFlight = this.refreshInFlight.get(key);
    if (inFlight) return inFlight;
    const task = this.performRefreshToken(principal, pluginId, opts);
    this.refreshInFlight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.refreshInFlight.get(key) === task) this.refreshInFlight.delete(key);
    }
  }

  private async performRefreshToken(
    principal: Principal,
    pluginId: string,
    opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
  ): Promise<{ ok: true; expires_at?: string } | { ok: false; status: number; code: string; message: string }> {
    const key = this.vaultKey(principal.tenant_id, principal.actor_id, pluginId);
    const existing = this.tokenVault.get(key);
    if (!existing) {
      return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'No active OAuth token found for this plugin.' };
    }
    if (!existing.refresh_token) {
      return { ok: false, status: 400, code: 'REFRESH_TOKEN_UNAVAILABLE', message: 'Provider did not issue a refresh_token; please re-authorize via OAuth popup.' };
    }

    const env = opts.env || process.env;
    const effective = this.resolveEffectiveSpec(pluginId, env);
    if (!effective || !effective.clientSecret) {
      return { ok: false, status: 412, code: 'OAUTH_SECRET_NOT_CONFIGURED', message: 'Server OAuth client_secret is missing.' };
    }

    const doFetch = (url: string | URL | Request, init?: RequestInit) => safeExternalFetch(url, init, opts.fetchImpl);
    let resp: Response;
    if (effective.spec.provider === 'FEISHU') {
      const appTokenResp = await doFetch('https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ app_id: effective.clientId, app_secret: effective.clientSecret }),
      });
      const appTokenJson: any = await appTokenResp.json().catch(() => ({}));
      const appAccessToken = appTokenJson?.app_access_token || appTokenJson?.data?.app_access_token;
      if (!appTokenResp.ok || !appAccessToken) {
        return { ok: false, status: 502, code: 'FEISHU_APP_TOKEN_FAILED', message: 'Feishu app access token could not be obtained for refresh.' };
      }
      resp = await doFetch('https://open.feishu.cn/open-apis/authen/v1/oidc/refresh_access_token', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appAccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: existing.refresh_token }),
      });
    } else if (effective.spec.provider === 'DINGTALK') {
      resp = await doFetch(effective.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          clientId: effective.clientId,
          clientSecret: effective.clientSecret,
          refreshToken: existing.refresh_token,
          grantType: 'refresh_token',
        }),
      });
    } else if (effective.spec.provider === 'DOUYIN') {
      const formBody = new URLSearchParams({
        grant_type: 'refresh_token',
        client_key: effective.clientId,
        client_secret: effective.clientSecret,
        refresh_token: existing.refresh_token,
      });
      resp = await doFetch(effective.spec.refresh_url || effective.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: formBody.toString(),
      });
    } else {
      const formBody = new URLSearchParams({
        grant_type: 'refresh_token',
        [effective.spec.token_client_id_param || 'client_id']: effective.clientId,
        client_secret: effective.clientSecret,
        refresh_token: existing.refresh_token,
      });
      resp = await doFetch(effective.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: formBody.toString(),
      });
    }
    const json: any = await resp.json().catch(() => ({}));
    const refreshedAccessToken = json?.access_token || json?.data?.access_token || json?.accessToken;
    if (!resp.ok || !refreshedAccessToken) {
      return {
        ok: false,
        status: 502,
        code: json?.error || json?.code || 'REFRESH_FAILED',
        message: json?.error_description || json?.message || 'Token refresh failed.',
      };
    }

    existing.access_token = String(refreshedAccessToken);
    const rotatedRefreshToken = json?.refresh_token || json?.data?.refresh_token || json?.refreshToken;
    if (rotatedRefreshToken) existing.refresh_token = String(rotatedRefreshToken);
    existing.obtained_at = new Date().toISOString();
    const refreshedExpiresIn = Number(json?.expires_in ?? json?.data?.expires_in ?? json?.expireIn ?? 3600);
    existing.expires_at = new Date(Date.now() + refreshedExpiresIn * 1000).toISOString();
    this.tokenVault.set(key, existing);
    this.saveToDisk();
    return { ok: true, expires_at: existing.expires_at };
  }

  public revokeToken(
    principal: Principal,
    pluginId: string,
  ): { ok: true } | { ok: false; status: number; code: string; message: string } {
    if (principal.role === 'AUDITOR' || principal.grants.length === 0) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Insufficient permission to revoke OAuth authorization.' };
    }
    const key = this.vaultKey(principal.tenant_id, principal.actor_id, pluginId);
    const existed = this.tokenVault.delete(key);
    this.saveToDisk();
    const plugin = PluginRegistry.getPlugin(pluginId);
    if (plugin && plugin.auth_type === 'OAUTH2') {
      plugin.is_configured = false;
      PluginRegistry.saveToDisk();
    }
    if (!existed) {
      return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'No OAuth token exists for current principal and plugin.' };
    }
    return { ok: true };
  }

  public async connectWithPersonalAccessToken(
    principal: Principal,
    pluginId: string,
    payload: { token?: string },
    opts: { fetchImpl?: typeof fetch } = {},
  ): Promise<
    | { ok: true; plugin_id: string; provider: string; account_label: string; scopes: string[] }
    | { ok: false; status: number; code: string; message: string }
  > {
    if (principal.actor_id === 'usr_devon_revoked' || principal.grants.length === 0) {
      return {
        ok: false,
        status: 403,
        code: 'PRINCIPAL_REVOKED',
        message: 'Revoked or grant-less identity cannot bind Personal Access Tokens.',
      };
    }
    if (principal.role !== 'PLATFORM_ADMIN' && principal.role !== 'CONNECTOR_ADMIN') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Only PLATFORM_ADMIN or CONNECTOR_ADMIN can bind a server-vaulted GitHub PAT.',
      };
    }
    if (pluginId !== 'github_repo_connector') {
      return {
        ok: false,
        status: 400,
        code: 'PAT_UNSUPPORTED_PROVIDER',
        message: `Personal Access Token authentication is only supported for 'github_repo_connector'.`,
      };
    }
    if (this.persistFilePath && !this.getTokenEncryptionKey()) {
      return {
        ok: false,
        status: 412,
        code: this.tokenVaultLockedReason ? 'OAUTH_TOKEN_VAULT_LOCKED' : 'OAUTH_TOKEN_ENCRYPTION_KEY_MISSING',
        message: this.tokenVaultLockedReason ? 'OAuth token vault is locked. Restore the original encryption key before writing new credentials.' : 'GitHub PAT persistence requires OAUTH_TOKEN_ENCRYPTION_KEY on the server.',
      };
    }

    const token = String(payload.token || '').trim();
    if (token.length < 10 || /\s/.test(token)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PAT_FORMAT',
        message: 'Invalid GitHub Personal Access Token format.',
      };
    }

    const spec = this.providers.get(pluginId)!;
    const doFetch = (url: string | URL | Request, init?: RequestInit) => safeExternalFetch(url, init, opts.fetchImpl);
    try {
      const userResp = await doFetch(spec.userinfo_url || 'https://api.github.com/user', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'AI-Agent-Stack-Connector/1.0',
        },
      });
      if (!userResp.ok) {
        return {
          ok: false,
          status: userResp.status === 401 || userResp.status === 403 ? 401 : 502,
          code: 'GITHUB_PAT_VERIFICATION_FAILED',
          message: `GitHub rejected the Personal Access Token (HTTP ${userResp.status}).`,
        };
      }

      const profile: any = await userResp.json().catch(() => ({}));
      const login = String(profile?.login || profile?.name || 'github-pat-user').trim();
      const rawScopes = userResp.headers?.get?.('x-oauth-scopes') || '';
      const scopes = rawScopes
        ? rawScopes.split(',').map((s) => s.trim()).filter(Boolean)
        : ['repo', 'read:user'];

      const stored: StoredOAuthToken = {
        plugin_id: pluginId,
        provider: spec.provider,
        tenant_id: principal.tenant_id,
        actor_id: principal.actor_id,
        access_token: token,
        token_type: 'Bearer',
        scopes,
        account_label: `@${login} (Server Vault PAT)`,
        obtained_at: new Date().toISOString(),
      };
      this.tokenVault.set(this.vaultKey(principal.tenant_id, principal.actor_id, pluginId), stored);
      this.saveToDisk();

      const plugin = PluginRegistry.getPlugin(pluginId);
      if (plugin) {
        plugin.is_configured = true;
        plugin.is_active = true;
        PluginRegistry.saveToDisk();
      }

      return {
        ok: true,
        plugin_id: pluginId,
        provider: spec.provider,
        account_label: stored.account_label || `@${login}`,
        scopes,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 502,
        code: 'GITHUB_PAT_NETWORK_ERROR',
        message: err?.message || 'Failed to verify GitHub Personal Access Token with api.github.com.',
      };
    }
  }

  public hasValidServerToken(principal: Principal, pluginId: string): boolean {
    const token = this.tokenVault.get(this.vaultKey(principal.tenant_id, principal.actor_id, pluginId));
    if (!token) return false;
    if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) return false;
    return true;
  }

  public async getValidAccessToken(
    principal: Principal,
    pluginId: string,
    opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
  ): Promise<{ access_token: string; token_type: string; scopes: string[] } | null> {
    const key = this.vaultKey(principal.tenant_id, principal.actor_id, pluginId);
    const token = this.tokenVault.get(key);
    if (!token) return null;
    if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) {
      if (!token.refresh_token) return null;
      const refreshed = await this.refreshToken(principal, pluginId, opts);
      if (refreshed.ok === false) return null;
      const updated = this.tokenVault.get(key);
      if (!updated) return null;
      return {
        access_token: updated.access_token,
        token_type: updated.token_type,
        scopes: updated.scopes,
      };
    }
    return {
      access_token: token.access_token,
      token_type: token.token_type,
      scopes: token.scopes,
    };
  }

  public buildCallbackHtmlResponse(result: {
    ok: boolean;
    purpose?: 'plugin' | 'user_login';
    exchange_code?: string;
    plugin_id?: string;
    provider?: string;
    error_code?: string;
    message: string;
  }): string {
    const msgType =
      result.purpose === 'user_login' && result.ok
        ? 'OAUTH_USER_LOGIN_CALLBACK'
        : result.ok
          ? 'OAUTH_AUTH_SUCCESS'
          : 'OAUTH_AUTH_ERROR';

    const safePayload = JSON.stringify({
      type: msgType,
      purpose: result.purpose || 'plugin',
      ...(result.exchange_code ? { exchange_code: result.exchange_code } : {}),
      plugin_id: result.plugin_id || '',
      provider: result.provider || '',
      error_code: result.error_code || '',
      message: result.message || '',
    }).replace(/<\//g, '<\\/');

    const title = result.ok ? 'OAuth 2.0 授权成功' : 'OAuth 2.0 授权未完成';
    const bodyText = escapeHtml(result.message);

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #020617; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { max-width: 440px; padding: 24px; border-radius: 12px; border: 1px solid #1e293b; background: #0f172a; }
    h1 { font-size: 16px; margin: 0 0 8px; color: ${result.ok ? '#34d399' : '#f87171'}; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.5; margin: 0 0 16px; }
    a { color: #818cf8; font-size: 13px; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${bodyText}</p>
    <a href="/">返回工作台</a>
  </div>
  <script>
    (function () {
      var payload = ${safePayload};
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(payload, '*');
        } catch (e) {}
        setTimeout(function () { window.close(); }, 300);
      }
    })();
  </script>
</body>
</html>`;
  }
}

export const globalPluginOAuthManager = new PluginOAuthManager();
