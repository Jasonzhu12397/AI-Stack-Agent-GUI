import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEEDED_MODELS,
  enrichModelsWithEnv,
  resolveModelRoute,
  callOpenAICompatibleChatCompletion,
} from './modelRouter';
import { PluginOAuthManager, validateExternalHttpsUrl, base64UrlSha256 } from './pluginOAuth';
import { Principal } from '../contracts/types';

const TEST_AUTH_CTX = {
  authenticated_at: '2026-11-30T00:00:00.000Z',
  auth_method: 'LOCAL_DEV_IDENTITY' as const,
  ip_address: '127.0.0.1',
  session_id: 'sess_test',
};

const ADMIN_PRINCIPAL: Principal = {
  actor_id: 'usr_platform_admin',
  actor_name: 'Elena Rostova',
  actor_type: 'USER',
  role: 'PLATFORM_ADMIN',
  tenant_id: 'ten_acme',
  tenant_name: 'Acme Enterprise',
  active_project_id: 'proj_infra_ops',
  grants: ['TENANT_ADMIN', 'TOOL_TOGGLE', 'AUDIT_READ'],
  project_ids: ['proj_infra_ops'],
  auth_context: TEST_AUTH_CTX,
};

const DEV_PRINCIPAL: Principal = {
  actor_id: 'usr_app_dev',
  actor_name: 'Alex Chen',
  actor_type: 'USER',
  role: 'APP_DEVELOPER',
  tenant_id: 'ten_acme',
  tenant_name: 'Acme Enterprise',
  active_project_id: 'proj_infra_ops',
  grants: ['AGENT_EDIT', 'AGENT_RUN'],
  project_ids: ['proj_infra_ops'],
  auth_context: TEST_AUTH_CTX,
};

const AUDITOR_PRINCIPAL: Principal = {
  actor_id: 'usr_auditor',
  actor_name: 'Clara Vance',
  actor_type: 'USER',
  role: 'AUDITOR',
  tenant_id: 'ten_acme',
  tenant_name: 'Acme Enterprise',
  active_project_id: 'proj_infra_ops',
  grants: ['AUDIT_READ'],
  project_ids: ['proj_infra_ops'],
  auth_context: TEST_AUTH_CTX,
};

const REVOKED_PRINCIPAL: Principal = {
  actor_id: 'usr_devon_revoked',
  actor_name: 'Devon Brooks',
  actor_type: 'USER',
  role: 'APP_DEVELOPER',
  tenant_id: 'ten_acme',
  tenant_name: 'Acme Enterprise',
  active_project_id: 'proj_infra_ops',
  grants: [],
  project_ids: [],
  auth_context: TEST_AUTH_CTX,
};

test('ModelCatalog: includes Auto, OpenAI, Qwen, Doubao, DeepSeek, Gemini, and Sandbox', () => {
  const ids = new Set(SEEDED_MODELS.map((m) => m.id));
  assert.ok(ids.has('auto'));
  assert.ok(ids.has('openai_gpt4o'));
  assert.ok(ids.has('openai_gpt4o_mini'));
  assert.ok(ids.has('qwen_max'));
  assert.ok(ids.has('qwen_plus'));
  assert.ok(ids.has('doubao_pro_32k'));
  assert.ok(ids.has('deepseek_chat'));
  assert.ok(ids.has('deepseek_reasoner'));
  assert.ok(ids.has('model_gemini_2_5_pro'));
  assert.ok(ids.has('fake_fast_model'));

  const enriched = enrichModelsWithEnv(SEEDED_MODELS, {
    DASHSCOPE_API_KEY: 'sk-qwen-test',
    DEEPSEEK_API_KEY: 'sk-ds-test',
  });
  assert.equal(enriched.find((m) => m.id === 'auto')?.configured, true);
  assert.equal(enriched.find((m) => m.id === 'qwen_max')?.configured, true);
  assert.equal(enriched.find((m) => m.id === 'deepseek_chat')?.configured, true);
  assert.equal(enriched.find((m) => m.id === 'openai_gpt4o')?.configured, false);
  assert.equal(enriched.find((m) => m.id === 'doubao_pro_32k')?.configured, false);
});

test('AutoModelRouter: defaults to auto and prefers configured server providers by intent', () => {
  // Without any external API keys, Auto honestly marks fallbackUsed=true
  const unconfigured = resolveModelRoute({
    prompt: '请帮我分析一下这套集群架构为什么出现 Metal3 节点超时问题？',
    env: {},
  });
  assert.equal(unconfigured.requestedModelId, 'auto');
  assert.equal(unconfigured.selectedModelId, 'deepseek_reasoner');
  assert.equal(unconfigured.liveConfigured, false);
  assert.equal(unconfigured.fallbackUsed, true);

  // With Qwen key configured for Chinese enterprise Q&A
  const cnConfigured = resolveModelRoute({
    requestedModelId: 'auto',
    prompt: '帮我总结本季度运营数据与知识库文档要点',
    env: { DASHSCOPE_API_KEY: 'sk-dashscope-live' },
  });
  assert.equal(cnConfigured.selectedModelId, 'qwen_max');
  assert.equal(cnConfigured.selectedProvider, 'QWEN');
  assert.equal(cnConfigured.liveConfigured, true);
  assert.equal(cnConfigured.fallbackUsed, false);

  // Explicit Doubao selection with ARK_API_KEY
  const doubaoExplicit = resolveModelRoute({
    requestedModelId: 'doubao_pro_32k',
    prompt: '写一段中文客服欢迎语',
    env: { ARK_API_KEY: 'ark-live-key' },
  });
  assert.equal(doubaoExplicit.selectedProvider, 'DOUBAO');
  assert.equal(doubaoExplicit.liveConfigured, true);
  assert.equal(doubaoExplicit.fallbackUsed, false);
});

test('callOpenAICompatibleChatCompletion: enforces server env keys & allowlisted HTTPS endpoints', async () => {
  const decision = resolveModelRoute({
    requestedModelId: 'deepseek_chat',
    prompt: 'Hello DeepSeek',
    env: { DEEPSEEK_API_KEY: 'sk-ds-123' },
  });

  const missingKeyRes = await callOpenAICompatibleChatCompletion({
    decision,
    prompt: 'Hello',
    env: {},
  });
  assert.equal(missingKeyRes.ok, false);

  let calledUrl = '';
  let calledModel = '';
  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(url);
    const body = JSON.parse(String(init?.body || '{}'));
    calledModel = body.model;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'deepseek-chat',
        choices: [{ message: { content: 'Live DeepSeek completion' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }),
    } as unknown as Response;
  }) as typeof fetch;

  const liveRes = await callOpenAICompatibleChatCompletion({
    decision,
    prompt: 'Hello DeepSeek',
    env: { DEEPSEEK_API_KEY: 'sk-ds-123' },
    fetchImpl: mockFetch,
  });
  assert.equal(liveRes.ok, true);
  if (liveRes.ok) {
    assert.equal(calledUrl, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(calledModel, 'deepseek-chat');
    assert.equal(liveRes.content, 'Live DeepSeek completion');
  }
});

test('PluginOAuthManager: validates HTTPS SSRF bounds, PKCE S256, single-use state, vault isolation, refresh & revoke', async () => {
  // SSRF checks
  assert.equal(validateExternalHttpsUrl('http://github.com/login/oauth/authorize').valid, false);
  assert.equal(validateExternalHttpsUrl('https://127.0.0.1/oauth').valid, false);
  assert.equal(validateExternalHttpsUrl('https://169.254.169.254/latest').valid, false);
  assert.equal(validateExternalHttpsUrl('https://10.0.0.5/oauth').valid, false);
  assert.equal(validateExternalHttpsUrl('https://github.com/login/oauth/authorize').valid, true);

  const mgr = new PluginOAuthManager();
  const origin = 'https://ais-dev-test.us-east1.run.app';

  // Unconfigured initially -> 412 with exact redirect_uri and required_env
  const unconf = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(unconf.ok, false);
  if (!unconf.ok) {
    assert.equal(unconf.status, 412);
    assert.equal(unconf.code, 'OAUTH_CLIENT_NOT_CONFIGURED');
    assert.equal(unconf.details?.redirect_uri, `${origin}/auth/callback`);
    assert.deepEqual(unconf.details?.required_env, ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET']);
  }

  // RBAC: non-admin cannot register client_id
  const nonAdminCfg = mgr.registerClientConfig(DEV_PRINCIPAL, 'github_repo_connector', { client_id: 'cid_123' });
  assert.equal(nonAdminCfg.ok, false);
  if (!nonAdminCfg.ok) assert.equal(nonAdminCfg.status, 403);

  // Admin registers client_id & custom endpoint SSRF rejected
  const ssrfReject = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'custom_oauth_connector', {
    client_id: 'cid_custom',
    auth_url: 'https://192.168.1.1/authorize',
  });
  assert.equal(ssrfReject.ok, false);

  const adminCfg = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
    client_id: 'gh_client_public_123',
    scopes: ['repo', 'read:user'],
  });
  assert.equal(adminCfg.ok, true);

  // RBAC: AUDITOR and revoked principals cannot initiate OAuth
  const auditorBlocked = mgr.createAuthorizationUrl(AUDITOR_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(auditorBlocked.ok, false);
  const revokedBlocked = mgr.createAuthorizationUrl(REVOKED_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(revokedBlocked.ok, false);

  // Valid PKCE authorization URL
  const authInit = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(authInit.ok, true);
  if (!authInit.ok) throw new Error('expected authInit ok');

  const authUrl = new URL(authInit.url);
  assert.equal(authUrl.origin, 'https://github.com');
  assert.equal(authUrl.searchParams.get('client_id'), 'gh_client_public_123');
  assert.equal(authUrl.searchParams.get('redirect_uri'), `${origin}/auth/callback`);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  const challenge = authUrl.searchParams.get('code_challenge');
  assert.ok(challenge && challenge.length > 20);
  assert.equal(base64UrlSha256('verifier_sample').includes('='), false);

  // Mocked code exchange
  const tokenEnv = {
    GITHUB_OAUTH_CLIENT_ID: 'gh_client_public_123',
    GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_keep_on_server',
  };
  let exchangedCodeVerifier = '';
  const mockOAuthFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body || ''));
    exchangedCodeVerifier = form.get('code_verifier') || '';
    const grantType = form.get('grant_type');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: grantType === 'refresh_token' ? 'gho_refreshed_secret_tok' : 'gho_initial_secret_tok',
        refresh_token: 'ghr_refresh_secret_tok',
        token_type: 'bearer',
        scope: 'repo read:user',
        expires_in: 3600,
      }),
    } as unknown as Response;
  }) as typeof fetch;

  const cbRes = await mgr.handleCallback(
    { code: 'auth_code_999', state: authInit.state },
    { env: tokenEnv, fetchImpl: mockOAuthFetch },
  );
  assert.equal(cbRes.ok, true);
  assert.ok(exchangedCodeVerifier.length > 20);
  assert.equal(mgr.hasValidServerToken(DEV_PRINCIPAL, 'github_repo_connector'), true);

  // Replay of consumed state MUST fail
  const replayRes = await mgr.handleCallback(
    { code: 'auth_code_999', state: authInit.state },
    { env: tokenEnv, fetchImpl: mockOAuthFetch },
  );
  assert.equal(replayRes.ok, false);
  assert.equal(replayRes.error_code, 'INVALID_OR_EXPIRED_STATE');

  // Public provider list MUST NOT leak access_token or refresh_token
  const providers = mgr.listProviders(DEV_PRINCIPAL, origin, tokenEnv);
  const gh = providers.find((p) => p.plugin_id === 'github_repo_connector')!;
  assert.equal(gh.status, 'CONNECTED');
  assert.equal(gh.has_refresh_token, true);
  const serialized = JSON.stringify(providers);
  assert.equal(serialized.includes('gho_initial_secret_tok'), false);
  assert.equal(serialized.includes('ghr_refresh_secret_tok'), false);
  assert.equal(serialized.includes('gh_secret_keep_on_server'), false);

  // Refresh token
  const refreshRes = await mgr.refreshToken(DEV_PRINCIPAL, 'github_repo_connector', {
    env: tokenEnv,
    fetchImpl: mockOAuthFetch,
  });
  assert.equal(refreshRes.ok, true);

  // XSS-safe HTML callback template
  const html = mgr.buildCallbackHtmlResponse({
    ok: false,
    plugin_id: 'github_repo_connector',
    error_code: 'access_denied',
    message: '<script>alert(1)</script>',
  });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

  // Revoke token
  const revokeRes = mgr.revokeToken(DEV_PRINCIPAL, 'github_repo_connector');
  assert.equal(revokeRes.ok, true);
  assert.equal(mgr.hasValidServerToken(DEV_PRINCIPAL, 'github_repo_connector'), false);
});
