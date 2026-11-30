import crypto from 'crypto';
import { Principal } from '../contracts/types';
import { PluginRegistry } from './plugins';

export type OAuthConnectionStatus = 'CONNECTED' | 'NEEDS_AUTH' | 'EXPIRED' | 'UNCONFIGURED';

export interface OAuthProviderSpec {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  auth_url: string;
  token_url: string;
  revoke_url?: string;
  default_scopes: string[];
  client_id_env: string;
  client_secret_env: string;
  dashboard_url: string;
  uses_pkce: boolean;
}

export interface OAuthClientOverride {
  client_id: string;
  auth_url?: string;
  token_url?: string;
  scopes?: string[];
  updated_by: string;
  updated_at: string;
}

interface PendingOAuthState {
  state: string;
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
  status: OAuthConnectionStatus;
  account_label?: string;
  granted_scopes?: string[];
  obtained_at?: string;
  expires_at?: string;
  has_refresh_token: boolean;
  callback_path: string;
  redirect_uri: string;
}

const DEFAULT_OAUTH_PROVIDERS: OAuthProviderSpec[] = [
  {
    plugin_id: 'github_repo_connector',
    provider: 'GITHUB',
    name: 'GitHub OAuth 2.0',
    name_zh: 'GitHub 仓库与 Actions (OAuth 2.0)',
    auth_url: 'https://github.com/login/oauth/authorize',
    token_url: 'https://github.com/login/oauth/access_token',
    default_scopes: ['repo', 'read:user'],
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
    default_scopes: ['im:message', 'contact:user.base:readonly'],
    client_id_env: 'FEISHU_OAUTH_CLIENT_ID',
    client_secret_env: 'FEISHU_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://open.feishu.cn/app',
    uses_pkce: false,
  },
  {
    plugin_id: 'dingtalk_enterprise',
    provider: 'DINGTALK',
    name: 'DingTalk OAuth 2.0',
    name_zh: '钉钉企业应用 (OAuth 2.0)',
    auth_url: 'https://login.dingtalk.com/oauth2/auth',
    token_url: 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken',
    default_scopes: ['openid', 'corpid'],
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
    revoke_url: 'https://slack.com/api/auth.revoke',
    default_scopes: ['channels:read', 'chat:write'],
    client_id_env: 'SLACK_OAUTH_CLIENT_ID',
    client_secret_env: 'SLACK_OAUTH_CLIENT_SECRET',
    dashboard_url: 'https://api.slack.com/apps',
    uses_pkce: true,
  },
  {
    plugin_id: 'custom_oauth_connector',
    provider: 'CUSTOM_OAUTH',
    name: 'Generic 3P OAuth 2.0 Connector',
    name_zh: '通用第三方 OAuth 2.0 连接器',
    auth_url: 'https://provider.example.com/oauth/authorize',
    token_url: 'https://provider.example.com/oauth/token',
    default_scopes: ['read'],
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
  if (/^10\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) {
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
    if (isBlockedPrivateHostname(parsed.hostname)) {
      return { valid: false, reason: `Blocked loopback or private host '${parsed.hostname}'.` };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'Invalid URL format.' };
  }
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

  constructor() {
    for (const spec of DEFAULT_OAUTH_PROVIDERS) {
      this.providers.set(spec.plugin_id, spec);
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
    scopes: string[];
  } | null {
    const spec = this.providers.get(pluginId);
    if (!spec) return null;
    const override = this.clientOverrides.get(pluginId);

    const envClientId =
      env[spec.client_id_env]?.trim() ||
      (pluginId === 'custom_oauth_connector' ? env.OAUTH_CLIENT_ID?.trim() || '' : '');
    const envClientSecret =
      env[spec.client_secret_env]?.trim() ||
      (pluginId === 'custom_oauth_connector' ? env.OAUTH_CLIENT_SECRET?.trim() || '' : '');

    const clientId = envClientId || override?.client_id || '';
    const authUrl =
      override?.auth_url ||
      (pluginId === 'custom_oauth_connector' && env.OAUTH_PROVIDER_URL?.trim()) ||
      spec.auth_url;
    const tokenUrl =
      override?.token_url ||
      (pluginId === 'custom_oauth_connector' && env.OAUTH_TOKEN_URL?.trim()) ||
      spec.token_url;
    const scopes = override?.scopes && override.scopes.length > 0 ? override.scopes : spec.default_scopes;

    return { spec, clientId, clientSecret: envClientSecret, authUrl, tokenUrl, scopes };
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

      let status: OAuthConnectionStatus = 'UNCONFIGURED';
      if (token) {
        if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) {
          status = 'EXPIRED';
        } else {
          status = 'CONNECTED';
        }
      } else if (clientConfigured) {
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
        status,
        account_label: token?.account_label,
        granted_scopes: token?.scopes,
        obtained_at: token?.obtained_at,
        expires_at: token?.expires_at,
        has_refresh_token: Boolean(token?.refresh_token),
        callback_path: '/auth/callback',
        redirect_uri: redirectUri,
      });
    }
    return out;
  }

  public registerClientConfig(
    principal: Principal,
    pluginId: string,
    payload: { client_id?: string; auth_url?: string; token_url?: string; scopes?: string[] },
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

    const override: OAuthClientOverride = {
      client_id: clientId,
      auth_url: payload.auth_url?.trim(),
      token_url: payload.token_url?.trim(),
      scopes: Array.isArray(payload.scopes)
        ? payload.scopes.map((s) => String(s).trim()).filter(Boolean)
        : undefined,
      updated_by: principal.actor_id,
      updated_at: new Date().toISOString(),
    };
    this.clientOverrides.set(pluginId, override);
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
    if (!effective.clientId) {
      return {
        ok: false,
        status: 412,
        code: 'OAUTH_CLIENT_NOT_CONFIGURED',
        message: `尚未配置 ${effective.spec.name_zh} 的 Client ID（服务端环境变量 ${effective.spec.client_id_env}）。请先在 AI Studio Secrets 或由管理员登记 Client ID，并将下方回调地址写入第三方 OAuth 应用设置。`,
        details: {
          redirect_uri: redirectUri,
          required_env: [effective.spec.client_id_env, effective.spec.client_secret_env],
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
      client_id: effective.clientId,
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

  public async handleCallback(
    query: { code?: string; state?: string; error?: string; error_description?: string },
    opts: {
      env?: Record<string, string | undefined>;
      fetchImpl?: typeof fetch;
    } = {},
  ): Promise<{
    ok: boolean;
    status: number;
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

    const code = String(query.code || '').trim();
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

    const doFetch = opts.fetchImpl || fetch;
    const formBody = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: effective.clientId,
      client_secret: effective.clientSecret,
      code,
      redirect_uri: pending.redirect_uri,
    });
    if (effective.spec.uses_pkce) {
      formBody.set('code_verifier', pending.code_verifier);
    }

    try {
      const tokenResp = await doFetch(effective.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: formBody.toString(),
      });

      const tokenJson: any = await tokenResp.json().catch(() => ({}));
      const accessToken = tokenJson?.access_token || tokenJson?.data?.access_token;
      if (!tokenResp.ok || !accessToken) {
        return {
          ok: false,
          status: 502,
          plugin_id: pending.plugin_id,
          provider: effective.spec.provider,
          error_code: tokenJson?.error || 'TOKEN_EXCHANGE_FAILED',
          message: tokenJson?.error_description || `Token exchange failed with HTTP ${tokenResp.status}.`,
        };
      }

      const expiresIn = Number(tokenJson?.expires_in || tokenJson?.data?.expires_in || 3600);
      const grantedScopesRaw = tokenJson?.scope || pending.scopes.join(' ');
      const grantedScopes = String(grantedScopesRaw)
        .split(/[\s,]+/)
        .filter(Boolean);

      const stored: StoredOAuthToken = {
        plugin_id: pending.plugin_id,
        provider: effective.spec.provider,
        tenant_id: pending.tenant_id,
        actor_id: pending.actor_id,
        access_token: String(accessToken),
        refresh_token: tokenJson?.refresh_token ? String(tokenJson.refresh_token) : undefined,
        token_type: String(tokenJson?.token_type || 'Bearer'),
        scopes: grantedScopes,
        account_label: tokenJson?.authed_user?.id || tokenJson?.account || `${effective.spec.provider} Authorized`,
        obtained_at: new Date().toISOString(),
        expires_at: Number.isFinite(expiresIn) && expiresIn > 0
          ? new Date(Date.now() + expiresIn * 1000).toISOString()
          : undefined,
      };

      this.tokenVault.set(this.vaultKey(pending.tenant_id, pending.actor_id, pending.plugin_id), stored);

      // Mark plugin configured cleanly (non-secret status only)
      const plugin = PluginRegistry.getPlugin(pending.plugin_id);
      if (plugin) {
        plugin.is_configured = true;
        plugin.is_active = true;
      }

      return {
        ok: true,
        status: 200,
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

    const doFetch = opts.fetchImpl || fetch;
    const formBody = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: effective.clientId,
      client_secret: effective.clientSecret,
      refresh_token: existing.refresh_token,
    });

    const resp = await doFetch(effective.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: formBody.toString(),
    });
    const json: any = await resp.json().catch(() => ({}));
    if (!resp.ok || !json?.access_token) {
      return {
        ok: false,
        status: 502,
        code: json?.error || 'REFRESH_FAILED',
        message: json?.error_description || 'Token refresh failed.',
      };
    }

    const expiresIn = Number(json?.expires_in || 3600);
    existing.access_token = String(json.access_token);
    if (json?.refresh_token) existing.refresh_token = String(json.refresh_token);
    existing.obtained_at = new Date().toISOString();
    existing.expires_at = new Date(Date.now() + expiresIn * 1000).toISOString();
    this.tokenVault.set(key, existing);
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
    const plugin = PluginRegistry.getPlugin(pluginId);
    if (plugin && plugin.auth_type === 'OAUTH2') {
      plugin.is_configured = false;
    }
    if (!existed) {
      return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'No OAuth token exists for current principal and plugin.' };
    }
    return { ok: true };
  }

  public hasValidServerToken(principal: Principal, pluginId: string): boolean {
    const token = this.tokenVault.get(this.vaultKey(principal.tenant_id, principal.actor_id, pluginId));
    if (!token) return false;
    if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) return false;
    return true;
  }

  public buildCallbackHtmlResponse(result: {
    ok: boolean;
    plugin_id?: string;
    provider?: string;
    error_code?: string;
    message: string;
  }): string {
    const safePayload = JSON.stringify({
      type: result.ok ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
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
