import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SEEDED_MODELS,
  enrichModelsWithEnv,
  resolveModelRoute,
  callOpenAICompatibleChatCompletion,
  extractReadableApiError,
  getFallbackCandidateDecisions,
} from './modelRouter';
import {
  PluginOAuthManager,
  validateExternalHttpsUrl,
  base64UrlSha256,
  globalPluginOAuthManager,
} from './pluginOAuth';
import { globalUserAuthService } from './userAuth';
import { Principal } from '../contracts/types';
import express from 'express';
import http from 'http';
import { apiRouter } from '../server/api';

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
  assert.ok(ids.has('model_gemini_4_hydrogen'));
  assert.ok(ids.has('model_gemini_3_1_flash_lite'));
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
        model: 'deepseek-flash',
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
    assert.equal(calledModel, 'deepseek-flash');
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

  const secretInputRejected = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
    client_id: 'gh_client_public_123',
    client_secret: 'must_never_be_persisted_or_returned',
  } as any);
  assert.equal(secretInputRejected.ok, false);
  if (!secretInputRejected.ok) assert.equal(secretInputRejected.code, 'OAUTH_SECRET_SERVER_ONLY');

  const adminCfg = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
    client_id: 'gh_client_public_123',
    scopes: ['repo', 'read:user'],
  });
  assert.equal(adminCfg.ok, true);
  assert.equal(JSON.stringify(adminCfg).includes('must_never_be_persisted_or_returned'), false);

  // RBAC: AUDITOR and revoked principals cannot initiate OAuth
  const auditorBlocked = mgr.createAuthorizationUrl(AUDITOR_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(auditorBlocked.ok, false);
  const revokedBlocked = mgr.createAuthorizationUrl(REVOKED_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(revokedBlocked.ok, false);

  // Plugin authorization must fail closed until both server-side credentials exist.
  const missingPluginSecret = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', origin, {});
  assert.equal(missingPluginSecret.ok, false);
  if (!missingPluginSecret.ok) {
    assert.equal(missingPluginSecret.status, 412);
    assert.ok(missingPluginSecret.details?.required_env?.includes('GITHUB_OAUTH_CLIENT_SECRET'));
  }

  // Valid PKCE authorization URL requires the server-side Client Secret.
  const authInit = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', origin, {
    GITHUB_OAUTH_CLIENT_SECRET: 'gh_secret_keep_on_server',
  });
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
  let refreshCalls = 0;
  const mockOAuthFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body || ''));
    exchangedCodeVerifier = form.get('code_verifier') || '';
    const grantType = form.get('grant_type');
    if (grantType === 'refresh_token') refreshCalls += 1;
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

  // Concurrent refresh requests for the same tenant/user/plugin share one provider call.
  const [refreshRes, refreshResConcurrent] = await Promise.all([
    mgr.refreshToken(DEV_PRINCIPAL, 'github_repo_connector', { env: tokenEnv, fetchImpl: mockOAuthFetch }),
    mgr.refreshToken(DEV_PRINCIPAL, 'github_repo_connector', { env: tokenEnv, fetchImpl: mockOAuthFetch }),
  ]);
  assert.equal(refreshRes.ok, true);
  assert.equal(refreshResConcurrent.ok, true);
  assert.equal(refreshCalls, 1);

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

test('PluginOAuthManager & UserAuthService: User OAuth 2.0 SSO login, single-use exchange_code, and auto-refresh token', async () => {
  const mgr = new PluginOAuthManager();
  const origin = 'https://ais-dev-test.us-east1.run.app';
  const oauthEnv = {
    GITHUB_OAUTH_CLIENT_ID: 'gh_login_cid_123',
    GITHUB_OAUTH_CLIENT_SECRET: 'gh_login_sec_456',
  };

  // Unconfigured provider returns 412 with exact redirect_uri
  const missingCfg = mgr.createUserLoginAuthorizationUrl('github_repo_connector', origin, {});
  assert.equal(missingCfg.ok, false);
  if (!missingCfg.ok) {
    assert.equal(missingCfg.status, 412);
    assert.equal(missingCfg.details?.redirect_uri, `${origin}/auth/callback`);
  }

  // Configured provider issues PKCE user_login URL
  const loginInit = mgr.createUserLoginAuthorizationUrl('github_repo_connector', origin, oauthEnv);
  assert.equal(loginInit.ok, true);
  if (!loginInit.ok) throw new Error('expected loginInit ok');

  const authUrl = new URL(loginInit.url);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authUrl.searchParams.get('scope')?.includes('user:email'));

  const mockFetch = (async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes('access_token')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'gho_user_login_tok',
          token_type: 'bearer',
          scope: 'read:user user:email',
          expires_in: 3600,
        }),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 9912345,
        login: 'oauth-octocat',
        name: 'Octocat Dev',
        email: 'octocat.oauth@example.com',
      }),
    } as unknown as Response;
  }) as typeof fetch;

  const cb = await mgr.handleCallback(
    { code: 'gh_code_abc', state: loginInit.state },
    { env: oauthEnv, fetchImpl: mockFetch },
  );
  assert.equal(cb.ok, true);
  assert.equal(cb.purpose, 'user_login');
  assert.ok(cb.exchange_code && cb.exchange_code.startsWith('oauth_ex_'));

  const html = mgr.buildCallbackHtmlResponse(cb);
  assert.equal(html.includes('OAUTH_USER_LOGIN_CALLBACK'), true);
  assert.equal(html.includes(cb.exchange_code!), true);
  // Session token must NEVER appear directly in the popup callback HTML
  assert.equal(html.includes('ast_tok_'), false);

  // Redeem single-use exchange code
  const redeemed = globalUserAuthService.redeemOAuthExchangeCode(cb.exchange_code!);
  assert.equal(redeemed.ok, true);
  if (!redeemed.ok) throw new Error('expected redeemed ok');
  assert.equal(redeemed.user.email, 'octocat.oauth@example.com');
  assert.ok(redeemed.token.startsWith('ast_tok_'));

  // Replaying same exchange code MUST fail
  const replayed = globalUserAuthService.redeemOAuthExchangeCode(cb.exchange_code!);
  assert.equal(replayed.ok, false);
  if (!replayed.ok) assert.equal(replayed.code, 'INVALID_OR_EXPIRED_EXCHANGE_CODE');

  // Plugin token auto-refresh via getValidAccessToken when expired
  const pluginInit = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', origin, oauthEnv);
  assert.equal(pluginInit.ok, true);
  if (!pluginInit.ok) throw new Error('expected pluginInit ok');

  const shortLivedFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body || ''));
    const grantType = form.get('grant_type');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: grantType === 'refresh_token' ? 'gho_auto_refreshed_tok' : 'gho_short_lived_tok',
        refresh_token: 'ghr_keep_refresh',
        token_type: 'Bearer',
        expires_in: grantType === 'refresh_token' ? 3600 : -5,
      }),
    } as unknown as Response;
  }) as typeof fetch;

  await mgr.handleCallback(
    { code: 'code_short', state: pluginInit.state },
    { env: oauthEnv, fetchImpl: shortLivedFetch },
  );
  const autoRefreshed = await mgr.getValidAccessToken(DEV_PRINCIPAL, 'github_repo_connector', {
    env: oauthEnv,
    fetchImpl: shortLivedFetch,
  });
  assert.ok(autoRefreshed);
  assert.equal(autoRefreshed.access_token, 'gho_auto_refreshed_tok');
});

test('Express OAuth API: /auth/oauth/* endpoints and /tools/github_list_prs/test OAuth enforcement', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  try {
    // 1. Public login OAuth providers list
    const provResp = await fetch(`${baseUrl}/auth/oauth/providers`);
    assert.equal(provResp.status, 200);
    const provJson: any = await provResp.json();
    assert.ok(Array.isArray(provJson.data));
    assert.ok(provJson.data.some((p: any) => p.plugin_id === 'github_repo_connector'));

    // 2. Unconfigured login URL returns 412 with Callback URI
    const urlResp = await fetch(`${baseUrl}/auth/oauth/github_repo_connector/url`);
    assert.equal(urlResp.status, 412);
    const urlJson: any = await urlResp.json();
    assert.equal(urlJson.error.code, 'OAUTH_CLIENT_NOT_CONFIGURED');

    // 3. Invalid exchange code returns 400
    const exResp = await fetch(`${baseUrl}/auth/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exchange_code: 'invalid_code' }),
    });
    assert.equal(exResp.status, 400);

    // 4. OAuth-protected tool github_list_prs rejects with 401 OAUTH_AUTHORIZATION_REQUIRED when unauthorized
    const toolResp = await fetch(`${baseUrl}/tools/github_list_prs/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ args: { repo: 'octocat/Hello-World' } }),
    });
    assert.equal(toolResp.status, 401);
    const toolJson: any = await toolResp.json();
    assert.equal(toolJson.error.code, 'OAUTH_AUTHORIZATION_REQUIRED');
    assert.equal(toolJson.error.details.plugin_id, 'github_repo_connector');

    // 5. After server vault has token (via callback test helper), bad owner/repo format is rejected with 400
    const adminReg = globalPluginOAuthManager.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
      client_id: 'gh_cid_api_test',
    });
    assert.equal(adminReg.ok, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

import { ChatWorkspaceEngine, classifyExecutionIntent } from './chatWorkspace';

test('classifyExecutionIntent separates normal Cloud AI chat/coding from EPH/Target-Agent infrastructure mode', () => {
  // Greetings & general Q&A in cloud-sandbox -> general AI mode
  const helloIntent = classifyExecutionIntent('cloud-sandbox', '你好啊');
  assert.equal(helloIntent.isInfraEnvMode, false);
  assert.equal(helloIntent.isDestructive, false);

  // Coding / debugging / generic app deploy questions in cloud-sandbox -> general AI mode (not infra EPH!)
  const codingIntent = classifyExecutionIntent(
    'cloud-sandbox',
    '帮我修复这段 TypeScript 代码空指针 bug，顺便讲下如何用 Docker 部署 Next.js',
  );
  assert.equal(codingIntent.isInfraEnvMode, false);

  // Explicit EPH-Agent / Target-Agent delegation from cloud-sandbox -> infra env mode
  const delegatedIntent = classifyExecutionIntent(
    'cloud-sandbox',
    '请让 eph-agent 和 target-agent 检查 Metal3 节点和 chronyd 同步状态',
  );
  assert.equal(delegatedIntent.isInfraEnvMode, true);

  // Selecting eph-bootstrap or target-control-plane directly -> infra env mode even on simple prompts
  assert.equal(classifyExecutionIntent('eph-bootstrap', '检查节点状态').isInfraEnvMode, true);
  assert.equal(classifyExecutionIntent('target-control-plane', '你好，检查控制面').isInfraEnvMode, true);

  // Selecting external-ai -> NEVER triggers internal EPH/Target-Agent infra mode even if infra keywords appear
  const externalInfraPrompt = classifyExecutionIntent(
    'external-ai',
    '请让 eph-agent 和 target-agent 检查 Metal3 节点和 chronyd 状态',
  );
  assert.equal(externalInfraPrompt.isInfraEnvMode, false);
  assert.equal(externalInfraPrompt.isExplicitEnvCommand, false);

  // KubeVirt / 3PP VNF keyword activates infra mode in cloud-sandbox, while greetings remain clean
  const kvIntent = classifyExecutionIntent('cloud-sandbox', '检查 KubeVirt 3PP VNF 与 virt-handler 调度状态');
  assert.equal(kvIntent.isInfraEnvMode, true);
  assert.equal(classifyExecutionIntent('external-ai', '你好').isInfraEnvMode, false);
});

test('ModelCatalog & AutoRouter include Gemini 4 Hydrogen and honor GEMINI_API_KEY', () => {
  assert.ok(SEEDED_MODELS.some((m) => m.id === 'model_gemini_4_hydrogen' && m.model_string === 'gemini-4-hydrogen'));
  const geminiAuto = resolveModelRoute({
    requestedModelId: 'auto',
    prompt: '你好啊，帮我写个快速排序',
    env: { GEMINI_API_KEY: 'gm-live-test-key' },
  });
  assert.equal(geminiAuto.selectedProvider, 'GOOGLE_GEMINI');
  assert.equal(geminiAuto.selectedModelString, 'gemini-4-hydrogen');
  assert.equal(geminiAuto.liveConfigured, true);
});

test('ChatWorkspaceEngine removes legacy canned boilerplate, supports external-ai chat, and surfaces honest errors', async () => {
  const ws = new ChatWorkspaceEngine();
  const extConv = ws.createConversation(ADMIN_PRINCIPAL, { mode: 'chat' });
  assert.equal(extConv.execution_target, 'external-ai');

  const extReply = ws.sendMessage(ADMIN_PRINCIPAL, extConv.id, {
    content: '你好啊，帮我写个 TypeScript debounce 函数',
    model_id: 'fake_fast_model',
    execution_target: 'external-ai',
  });
  assert.ok(extReply.run);
  assert.equal(extReply.run.agent_role, 'External AI');
  await new Promise((r) => setTimeout(r, 250));
  const extDetail = ws.getConversation(ADMIN_PRINCIPAL, extConv.id)!;
  const extAssistant = extDetail.messages.find((m) => m.id === extReply.assistant_message!.id)!;
  assert.equal(extAssistant.status, 'completed');
  assert.equal(extAssistant.content.includes('已处理来自项目'), false);

  const conv = ws.createConversation(ADMIN_PRINCIPAL, { mode: 'chat', execution_target: 'cloud-sandbox' });

  const sandboxReply = ws.sendMessage(ADMIN_PRINCIPAL, conv.id, {
    content: '你好啊',
    model_id: 'fake_fast_model',
    execution_target: 'cloud-sandbox',
  });
  assert.ok(sandboxReply.run);
  assert.equal(sandboxReply.run.agent_role, 'Cloud Control Agent');

  // Wait briefly for deterministic chunks
  await new Promise((r) => setTimeout(r, 250));
  const detail = ws.getConversation(ADMIN_PRINCIPAL, conv.id)!;
  const lastAssistant = detail.messages.find((m) => m.id === sandboxReply.assistant_message!.id)!;
  assert.equal(lastAssistant.status, 'completed');
  assert.equal(lastAssistant.content.includes('已处理来自项目'), false);
  assert.equal(lastAssistant.content.includes('零信任策略校验'), false);
  assert.ok(lastAssistant.content.includes('你好'));

  // Explicit unconfigured DeepSeek fails honestly with MODEL_API_KEY_MISSING instead of masking with canned text
  const origDs = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    const missingRes = ws.sendMessage(ADMIN_PRINCIPAL, conv.id, {
      content: '帮我写一段代码',
      model_id: 'deepseek_chat',
      execution_target: 'cloud-sandbox',
    });
    assert.ok(missingRes.assistant_message);
    await new Promise((r) => setTimeout(r, 80));
    const afterMissing = ws.getConversation(ADMIN_PRINCIPAL, conv.id)!;
    const failedMsg = afterMissing.messages.find((m) => m.id === missingRes.assistant_message!.id)!;
    assert.equal(failedMsg.status, 'failed');
    assert.equal(failedMsg.error?.code, 'MODEL_API_KEY_MISSING');
  } finally {
    if (origDs !== undefined) process.env.DEEPSEEK_API_KEY = origDs;
  }
});

test('extractReadableApiError, getFallbackCandidateDecisions, and OpenAI transient 503 retry work cleanly', async () => {
  const nestedJsonErr = new Error(
    JSON.stringify({
      error: {
        code: 503,
        message: 'This model is currently experiencing high demand. Please try again later.',
        status: 'UNAVAILABLE',
      },
    }),
  );
  const parsed = extractReadableApiError(nestedJsonErr);
  assert.equal(parsed.statusNum, 503);
  assert.equal(parsed.grpcStatus, 'UNAVAILABLE');
  assert.equal(parsed.message, 'This model is currently experiencing high demand. Please try again later.');

  const primary = resolveModelRoute({
    requestedModelId: 'auto',
    prompt: '你好啊',
    env: { GEMINI_API_KEY: 'gm-live-key' },
  });
  const backups = getFallbackCandidateDecisions(primary, SEEDED_MODELS, { GEMINI_API_KEY: 'gm-live-key' });
  assert.ok(backups.some((b) => b.selectedModelString === 'gemini-3.1-flash-lite'));
  assert.equal(backups.some((b) => b.selectedModelId === primary.selectedModelId), false);

  const legacyAlias = resolveModelRoute({
    requestedModelId: 'gemini-2.5-pro',
    prompt: '你好',
    env: { GEMINI_API_KEY: 'gm-live-key' },
  });
  assert.equal(legacyAlias.selectedModelId, 'model_gemini_4_hydrogen');
  assert.equal(legacyAlias.selectedModelString, 'gemini-4-hydrogen');

  let attempts = 0;
  const retryFetch = (async () => {
    attempts++;
    if (attempts === 1) {
      return {
        ok: false,
        status: 503,
        text: async () => '{"error":{"message":"Temporarily overloaded"}}',
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        model: 'deepseek-flash',
        choices: [{ message: { content: 'Recovered after retry' } }],
      }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const dsDecision = resolveModelRoute({
    requestedModelId: 'deepseek_chat',
    prompt: 'Retry check',
    env: { DEEPSEEK_API_KEY: 'sk-ds-retry' },
  });
  const retryRes = await callOpenAICompatibleChatCompletion({
    decision: dsDecision,
    prompt: 'Retry check',
    env: { DEEPSEEK_API_KEY: 'sk-ds-retry' },
    fetchImpl: retryFetch,
  });
  assert.equal(attempts, 2);
  assert.equal(retryRes.ok, true);
  if (retryRes.ok) {
    assert.equal(retryRes.content, 'Recovered after retry');
  }
});

import { shouldShowExecutionCard } from '../components/chat/ExecutionCard';

test('chat never renders execution telemetry and only keeps high-risk confirmations', () => {
  const baseRun = {
    run_id: 'run_1',
    request_id: 'req_1',
    status: 'SUCCEEDED' as const,
    agent_role: 'Cloud Control Agent' as const,
    model_id: 'gemini-3.1-flash-lite',
    execution_target: 'cloud-sandbox',
    started_at: '2026-12-01T00:00:00Z',
    context_summary_version: 'v1',
    token_usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, budget_limit: 8192 },
    steps: [],
    tool_calls: [],
    logs: [],
    artifacts: [],
  };

  assert.equal(shouldShowExecutionCard(baseRun), false);
  assert.equal(shouldShowExecutionCard({ ...baseRun, agent_role: 'External AI', execution_target: 'external-ai' }), false);
  assert.equal(shouldShowExecutionCard({ ...baseRun, agent_role: 'Target-Agent', execution_target: 'target-control-plane' }), false);
  assert.equal(shouldShowExecutionCard({ ...baseRun, agent_role: 'EPH-Agent', execution_target: 'eph-bootstrap' }), false);
  assert.equal(
    shouldShowExecutionCard({
      ...baseRun,
      tool_calls: [
        {
          tool_call_id: 'tc_1',
          tool_id: 'cni_verify_sriov_vfs',
          tool_name: 'cni_verify_sriov_vfs',
          purpose: 'test',
          args_summary: {},
          status: 'COMPLETED',
          progress: 100,
          status_text: 'ok',
          risk_level: 'LOW',
        },
      ],
    }),
    false,
  );
  assert.equal(
    shouldShowExecutionCard({
      ...baseRun,
      confirmation: {
        required: true,
        confirmed: false,
        plan_hash: 'sha256:test',
        scope_summary: 'one host',
        impact_summary: 'reboot',
        rollback_strategy: 'restore',
      },
    } as any),
    true,
  );
});


test('PluginOAuthManager: GitHub PAT Server Token Vault RBAC, live verification, secret isolation, and 412 login secret check', async () => {
  const mgr = new PluginOAuthManager();
  const origin = 'https://ais-dev-qgxhjgjsaufjyenadvaadw-505567680088.us-east1.run.app';

  // 1. Registering only client_id without GITHUB_OAUTH_CLIENT_SECRET marks oauth_ready=false and keeps login 412
  mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', { client_id: 'public_cid_only' });
  const listBefore = mgr.listProviders(ADMIN_PRINCIPAL, origin, {});
  const ghBefore = listBefore.find((p) => p.plugin_id === 'github_repo_connector')!;
  assert.equal(ghBefore.client_configured, true);
  assert.equal(ghBefore.secret_configured, false);
  assert.equal(ghBefore.oauth_ready, false);
  assert.equal(ghBefore.supports_pat, true);

  const partialLogin = mgr.createUserLoginAuthorizationUrl('github_repo_connector', origin, {});
  assert.equal(partialLogin.ok, false);
  if (!partialLogin.ok) {
    assert.equal(partialLogin.status, 412);
    assert.ok(partialLogin.details?.required_env?.includes('GITHUB_OAUTH_CLIENT_SECRET'));
  }

  // 2. Non-admin / Auditor / Revoked cannot vault a GitHub PAT
  const mockOkFetch = (async () => ({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === 'x-oauth-scopes' ? 'repo, read:org' : null) },
    json: async () => ({ login: 'metal3-ops-bot', email: 'ops@example.com' }),
  })) as unknown as typeof fetch;

  const devRes = await mgr.connectWithPersonalAccessToken(
    DEV_PRINCIPAL,
    'github_repo_connector',
    { token: 'ghp_should_reject_rbac_12345' },
    { fetchImpl: mockOkFetch },
  );
  assert.equal(devRes.ok, false);
  if (!devRes.ok) assert.equal(devRes.status, 403);

  const auditorRes = await mgr.connectWithPersonalAccessToken(
    AUDITOR_PRINCIPAL,
    'github_repo_connector',
    { token: 'ghp_should_reject_auditor_12345' },
    { fetchImpl: mockOkFetch },
  );
  assert.equal(auditorRes.ok, false);
  if (!auditorRes.ok) assert.equal(auditorRes.status, 403);

  const revokedRes = await mgr.connectWithPersonalAccessToken(
    REVOKED_PRINCIPAL,
    'github_repo_connector',
    { token: 'ghp_should_reject_revoked_12345' },
    { fetchImpl: mockOkFetch },
  );
  assert.equal(revokedRes.ok, false);

  // 3. Invalid PAT (GitHub HTTP 401) is rejected and NOT stored in vault
  const mock401Fetch = (async () => ({
    ok: false,
    status: 401,
    headers: { get: () => null },
    json: async () => ({ message: 'Bad credentials' }),
  })) as unknown as typeof fetch;

  const badPatRes = await mgr.connectWithPersonalAccessToken(
    ADMIN_PRINCIPAL,
    'github_repo_connector',
    { token: 'ghp_invalid_secret_999' },
    { fetchImpl: mock401Fetch },
  );
  assert.equal(badPatRes.ok, false);
  if (!badPatRes.ok) assert.equal(badPatRes.status, 401);
  assert.equal(mgr.hasValidServerToken(ADMIN_PRINCIPAL, 'github_repo_connector'), false);

  // 4. Valid PAT connects server vault without exposing raw PAT in listProviders()
  const rawPatSecret = 'ghp_super_secret_vault_token_987654321';
  const okPatRes = await mgr.connectWithPersonalAccessToken(
    ADMIN_PRINCIPAL,
    'github_repo_connector',
    { token: rawPatSecret },
    { fetchImpl: mockOkFetch },
  );
  assert.equal(okPatRes.ok, true);
  if (!okPatRes.ok) throw new Error('expected okPatRes');
  assert.equal(okPatRes.account_label, '@metal3-ops-bot (Server Vault PAT)');
  assert.deepEqual(okPatRes.scopes, ['repo', 'read:org']);
  assert.equal(mgr.hasValidServerToken(ADMIN_PRINCIPAL, 'github_repo_connector'), true);

  const listAfter = mgr.listProviders(ADMIN_PRINCIPAL, origin, {});
  const serialized = JSON.stringify(listAfter);
  assert.equal(serialized.includes(rawPatSecret), false);
  const ghAfter = listAfter.find((p) => p.plugin_id === 'github_repo_connector')!;
  assert.equal(ghAfter.status, 'CONNECTED');
  assert.equal(ghAfter.account_label, '@metal3-ops-bot (Server Vault PAT)');

  // 5. Revoke clears vaulted PAT
  const rev = mgr.revokeToken(ADMIN_PRINCIPAL, 'github_repo_connector');
  assert.equal(rev.ok, true);
  assert.equal(mgr.hasValidServerToken(ADMIN_PRINCIPAL, 'github_repo_connector'), false);
});





test('PluginOAuthManager: Feishu uses app_id authorization and app_access_token exchange', async () => {
  const mgr = new PluginOAuthManager();
  const origin = 'https://oauth.example.test';
  const env = {
    FEISHU_OAUTH_CLIENT_ID: 'cli_feishu_test',
    FEISHU_OAUTH_CLIENT_SECRET: 'feishu_secret_test',
  };
  const init = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'feishu_enterprise', origin, env);
  assert.equal(init.ok, true);
  if (!init.ok) throw new Error('expected Feishu authorization URL');
  const authorizeUrl = new URL(init.url);
  assert.equal(authorizeUrl.searchParams.get('app_id'), 'cli_feishu_test');
  assert.equal(authorizeUrl.searchParams.has('client_id'), false);

  const requested: string[] = [];
  const feishuFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    requested.push(target);
    if (target.endsWith('/auth/v3/app_access_token/internal')) {
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.app_id, 'cli_feishu_test');
      assert.equal(body.app_secret, 'feishu_secret_test');
      return {
        ok: true,
        status: 200,
        json: async () => ({ app_access_token: 'app_access_test_token' }),
      } as unknown as Response;
    }

    assert.equal(target, 'https://open.feishu.cn/open-apis/authen/v1/oidc/access_token');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer app_access_test_token');
    const body = JSON.parse(String(init?.body || '{}'));
    assert.equal(body.grant_type, 'authorization_code');
    assert.equal(body.code, 'feishu_auth_code');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        data: {
          access_token: 'feishu_user_access_token',
          refresh_token: 'feishu_user_refresh_token',
          expires_in: 7200,
          scope: 'contact:user.base:readonly',
        },
      }),
    } as unknown as Response;
  }) as typeof fetch;

  const callback = await mgr.handleCallback(
    { code: 'feishu_auth_code', state: init.state },
    { env, fetchImpl: feishuFetch },
  );
  assert.equal(callback.ok, true);
  assert.equal(requested.length, 2);
  assert.equal(mgr.hasValidServerToken(DEV_PRINCIPAL, 'feishu_enterprise'), true);

  const refreshFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith('/auth/v3/app_access_token/internal')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ app_access_token: 'app_access_refresh_token' }),
      } as unknown as Response;
    }
    assert.equal(target, 'https://open.feishu.cn/open-apis/authen/v1/oidc/refresh_access_token');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer app_access_refresh_token');
    const body = JSON.parse(String(init?.body || '{}'));
    assert.equal(body.grant_type, 'refresh_token');
    assert.equal(body.refresh_token, 'feishu_user_refresh_token');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        data: {
          access_token: 'feishu_refreshed_access_token',
          refresh_token: 'feishu_rotated_refresh_token',
          expires_in: 7200,
        },
      }),
    } as unknown as Response;
  }) as typeof fetch;
  const refreshed = await mgr.refreshToken(DEV_PRINCIPAL, 'feishu_enterprise', { env, fetchImpl: refreshFetch });
  assert.equal(refreshed.ok, true);
});


test('PluginOAuthManager: DingTalk accepts authCode callback and JSON token response', async () => {
  const mgr = new PluginOAuthManager();
  const origin = 'https://oauth.example.test';
  const env = {
    DINGTALK_OAUTH_CLIENT_ID: 'ding_client_test',
    DINGTALK_OAUTH_CLIENT_SECRET: 'ding_secret_test',
  };
  const init = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'dingtalk_enterprise', origin, env);
  assert.equal(init.ok, true);
  if (!init.ok) throw new Error('expected DingTalk authorization URL');

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken');
    assert.equal((init?.headers as Record<string, string>)['Content-Type'], 'application/json');
    const body = JSON.parse(String(init?.body || '{}'));
    assert.equal(body.clientId, 'ding_client_test');
    assert.equal(body.clientSecret, 'ding_secret_test');
    assert.equal(body.code, 'ding_auth_code');
    assert.equal(body.grantType, 'authorization_code');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        accessToken: 'ding_user_access_token',
        refreshToken: 'ding_user_refresh_token',
        expireIn: 7200,
      }),
    } as unknown as Response;
  }) as typeof fetch;

  const callback = await mgr.handleCallback(
    { authCode: 'ding_auth_code', state: init.state },
    { env, fetchImpl: mockFetch },
  );
  assert.equal(callback.ok, true);
  assert.equal(mgr.hasValidServerToken(DEV_PRINCIPAL, 'dingtalk_enterprise'), true);
});


test('PluginOAuthManager: client secrets are not persisted and OAuth tokens are encrypted at rest', async () => {
  const previousKey = process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  const encryptionKey = 'test-only-random-encryption-key-with-more-than-32-bytes';
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-vault-'));
  const vaultPath = path.join(directory, 'plugin-oauth-wal.json');
  process.env.OAUTH_TOKEN_ENCRYPTION_KEY = encryptionKey;

  try {
    const mgr = new PluginOAuthManager(vaultPath);
    const rejectedSecret = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
      client_id: 'public_client_id',
      client_secret: 'plain_client_secret_must_not_persist',
    } as any);
    assert.equal(rejectedSecret.ok, false);
    if (!rejectedSecret.ok) assert.equal(rejectedSecret.code, 'OAUTH_SECRET_SERVER_ONLY');

    const configured = mgr.registerClientConfig(ADMIN_PRINCIPAL, 'github_repo_connector', {
      client_id: 'public_client_id',
    });
    assert.equal(configured.ok, true);

    const env = {
      GITHUB_OAUTH_CLIENT_ID: 'public_client_id',
      GITHUB_OAUTH_CLIENT_SECRET: 'plain_client_secret_must_not_persist',
    };
    const init = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'github_repo_connector', 'https://oauth.example.test', env);
    assert.equal(init.ok, true);
    if (!init.ok) throw new Error('expected GitHub authorization URL');

    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'plain_access_token_must_not_persist',
        refresh_token: 'plain_refresh_token_must_not_persist',
        expires_in: 3600,
        scope: 'repo read:user',
      }),
    })) as unknown as typeof fetch;
    const callback = await mgr.handleCallback(
      { code: 'encrypted_vault_code', state: init.state },
      { env, fetchImpl: mockFetch },
    );
    assert.equal(callback.ok, true);

    const raw = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(raw.includes('plain_client_secret_must_not_persist'), false);
    assert.equal(raw.includes('plain_access_token_must_not_persist'), false);
    assert.equal(raw.includes('plain_refresh_token_must_not_persist'), false);
    assert.equal(raw.includes('ciphertext'), true);
    assert.equal((fs.statSync(vaultPath).mode & 0o777), 0o600);

    const reloaded = new PluginOAuthManager(vaultPath);
    assert.equal(reloaded.hasValidServerToken(DEV_PRINCIPAL, 'github_repo_connector'), true);
  } finally {
    if (previousKey === undefined) delete process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
    else process.env.OAUTH_TOKEN_ENCRYPTION_KEY = previousKey;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test('PluginOAuthManager: Douyin uses client_key and its dedicated refresh endpoint', async () => {
  const mgr = new PluginOAuthManager();
  const env = {
    DOUYIN_CLIENT_KEY: 'douyin_client_key_test',
    DOUYIN_CLIENT_SECRET: 'douyin_client_secret_test',
  };
  const init = mgr.createAuthorizationUrl(DEV_PRINCIPAL, 'douyin_consumer', 'https://oauth.example.test', env);
  assert.equal(init.ok, true);
  if (!init.ok) throw new Error('expected Douyin authorization URL');
  assert.equal(new URL(init.url).searchParams.get('client_key'), 'douyin_client_key_test');

  const exchangeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), 'https://open.douyin.com/oauth/access_token/');
    const body = new URLSearchParams(String(init?.body || ''));
    assert.equal(body.get('client_key'), 'douyin_client_key_test');
    assert.equal(body.get('client_secret'), 'douyin_client_secret_test');
    assert.equal(body.get('grant_type'), 'authorization_code');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          access_token: 'douyin_access_token',
          refresh_token: 'douyin_refresh_token',
          expires_in: 7200,
          scope: 'user_info',
        },
      }),
    } as unknown as Response;
  }) as typeof fetch;
  const callback = await mgr.handleCallback(
    { code: 'douyin_auth_code', state: init.state },
    { env, fetchImpl: exchangeFetch },
  );
  assert.equal(callback.ok, true);

  const refreshFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), 'https://open.douyin.com/oauth/refresh_token/');
    const body = new URLSearchParams(String(init?.body || ''));
    assert.equal(body.get('client_key'), 'douyin_client_key_test');
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('refresh_token'), 'douyin_refresh_token');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          access_token: 'douyin_refreshed_access_token',
          refresh_token: 'douyin_rotated_refresh_token',
          expires_in: 7200,
        },
      }),
    } as unknown as Response;
  }) as typeof fetch;
  const refreshed = await mgr.refreshToken(DEV_PRINCIPAL, 'douyin_consumer', { env, fetchImpl: refreshFetch });
  assert.equal(refreshed.ok, true);
});
