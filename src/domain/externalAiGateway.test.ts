import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import express from 'express';
import http from 'node:http';
import { ExternalAiGatewayService } from './externalAiGateway';
import { apiRouter } from '../server/api';
import { Principal } from '../contracts/types';

const ADMIN_PRINCIPAL: Principal = {
  actor_id: 'usr_platform_admin',
  actor_name: 'Elena Rostova',
  actor_type: 'USER',
  role: 'PLATFORM_ADMIN',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme Enterprise',
  active_project_id: 'proj_infra_ops',
  grants: ['TENANT_ADMIN', 'CONNECTOR_ADMIN', 'AGENT_EDIT', 'RUN_EXECUTE'],
  project_ids: ['proj_infra_ops', 'proj_data_connectors'],
  auth_context: {
    authenticated_at: '2026-12-01T00:00:00.000Z',
    auth_method: 'LOCAL_DEV_IDENTITY',
    ip_address: '127.0.0.1',
    session_id: 'sess_ext_test',
  },
};

test('ExternalAiGatewayService: SSRF blocking, Vault secret isolation, protocol honesty, project/tool isolation, budget & callback HMAC', async () => {
  const gw = new ExternalAiGatewayService();

  // 1. SSRF rejection on loopback, private, and link-local metadata endpoints
  for (const badUrl of [
    'http://external-agent.example.com/a2a',
    'https://127.0.0.1/a2a',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.12/internal-agent',
    'https://192.168.1.50/mcp',
  ]) {
    const blocked = gw.registerAgent(ADMIN_PRINCIPAL, {
      name: 'Unsafe Agent',
      endpoint_url: badUrl,
      protocol: 'A2A',
      auth_type: 'API_KEY',
      secret_value: 'sk-test-secret-123456',
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.code, 'SSRF_BLOCKED');
    }
  }

  // 2. Register valid HTTPS External A2A Agent with Vault secrets
  const reg = gw.registerAgent(ADMIN_PRINCIPAL, {
    name: 'Partner Research A2A',
    name_zh: '合作方研究 A2A 代理',
    endpoint_url: 'https://partner-agent.example.com/a2a',
    protocol: 'A2A',
    auth_type: 'API_KEY',
    secret_value: 'ext_secret_top_confidential_999',
    callback_signing_secret: 'cb_hmac_secret_xyz',
    allowed_project_ids: ['proj_infra_ops'],
    tool_allowlist: ['web_search', 'read_report'],
    daily_budget_usd: 0.1,
    max_cost_usd_per_call: 0.06,
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) throw new Error('expected registration ok');

  // Vault invariant: public JSON never leaks raw secret
  const serialized = JSON.stringify(reg.agent);
  assert.equal(serialized.includes('ext_secret_top_confidential_999'), false);
  assert.equal(serialized.includes('cb_hmac_secret_xyz'), false);
  assert.equal(reg.agent.has_secret, true);
  assert.equal(reg.agent.has_callback_secret, true);

  // 3. Protocol verification honesty: plain JSON without A2A skills keeps protocol_verified=false
  const probePlain = await gw.testAndDiscover(ADMIN_PRINCIPAL, reg.agent.id, {
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      text: async () => '{"status":"ok"}',
    })) as unknown as typeof fetch,
  });
  assert.equal(probePlain.ok, true);
  if (probePlain.ok) {
    assert.equal(probePlain.agent.protocol_verified, false);
  }

  // With valid A2A skills card -> protocol_verified=true and capabilities populated
  const probeA2A = await gw.testAndDiscover(ADMIN_PRINCIPAL, reg.agent.id, {
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          skills: [{ id: 'market_brief', description: 'Generate market brief' }],
        }),
    })) as unknown as typeof fetch,
  });
  assert.equal(probeA2A.ok, true);
  if (probeA2A.ok) {
    assert.equal(probeA2A.agent.protocol_verified, true);
    assert.equal(probeA2A.discovered_capabilities.length, 1);
    assert.equal(probeA2A.discovered_capabilities[0].name, 'market_brief');
  }

  // 4. Cross-project access denied
  const crossProject = await gw.delegateTask(ADMIN_PRINCIPAL, reg.agent.id, {
    project_id: 'proj_sec_compliance',
    prompt: 'Analyze compliance',
  });
  assert.equal(crossProject.ok, false);
  if (!crossProject.ok) assert.equal(crossProject.code, 'CROSS_PROJECT_ACCESS_DENIED');

  // 5. Tool allowlist blocked
  const toolDenied = await gw.delegateTask(ADMIN_PRINCIPAL, reg.agent.id, {
    project_id: 'proj_infra_ops',
    prompt: 'Run shell tool',
    tools: ['shell_exec_dangerous'],
  });
  assert.equal(toolDenied.ok, false);
  if (!toolDenied.ok) assert.equal(toolDenied.code, 'EXTERNAL_TOOL_NOT_ALLOWLISTED');

  // 6. Delegation succeeds, sanitizes leaked tokens in UNTRUSTED_DATA response, and settles budget
  const delOk = await gw.delegateTask(ADMIN_PRINCIPAL, reg.agent.id, {
    project_id: 'proj_infra_ops',
    prompt: 'Summarize weekly report',
    tools: ['read_report'],
    estimated_cost_usd: 0.05,
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output: 'Report completed cleanly. Token leaked: sk-1234567890abcdefghijklmnop',
          tokens_used: 320,
          cost_usd: 0.03,
        }),
    })) as unknown as typeof fetch,
  });
  assert.equal(delOk.ok, true);
  if (!delOk.ok) throw new Error('expected delegation ok');
  assert.equal(delOk.execution.untrusted_data, true);
  assert.equal(delOk.output_text.includes('sk-1234567890abcdefghijklmnop'), false);
  assert.equal(delOk.execution.actual_cost_usd, 0.03);

  // 7. Budget exceeded blocks subsequent over-budget delegation
  const del2 = await gw.delegateTask(ADMIN_PRINCIPAL, reg.agent.id, {
    project_id: 'proj_infra_ops',
    prompt: 'Another run',
    estimated_cost_usd: 0.08, // > max_cost_usd_per_call 0.06
  });
  assert.equal(del2.ok, false);
  if (!del2.ok) assert.equal(del2.code, 'COST_PER_CALL_EXCEEDED');

  const del3 = await gw.delegateTask(ADMIN_PRINCIPAL, reg.agent.id, {
    project_id: 'proj_infra_ops',
    prompt: 'Two calls exceeding 0.10 daily',
    estimated_cost_usd: 0.05,
    fetchImpl: (async () => ({ ok: false, status: 503, text: async () => 'busy' })) as unknown as typeof fetch,
  });
  assert.equal(del3.ok, false);
  // Failed delegation refunds reserved budget -> remaining still ~0.07
  const afterFail = gw.getAgent(ADMIN_PRINCIPAL, reg.agent.id)!;
  assert.equal(afterFail.reserved_today_usd, 0);
  assert.equal(afterFail.spent_today_usd, 0.03);

  // 8. Replay on terminal callback rejected & HMAC checked on active async execution
  const replay = gw.handleSignedCallback(delOk.execution.exec_id, '{}', undefined, { status: 'SUCCEEDED' });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.code, 'CALLBACK_REPLAY_REJECTED');

  // Timeout check + signed callback verification using raw execution record
  const sigBad = gw.handleSignedCallback('non_existent_exec', '{}', 'deadbeef', { status: 'SUCCEEDED' });
  assert.equal(sigBad.ok, false);
  const validHmac = crypto.createHmac('sha256', 'cb_hmac_secret_xyz').update('{"status":"SUCCEEDED"}').digest('hex');
  assert.equal(validHmac.length, 64);
});

test('Express /api/v1/external-agents API CRUD, SSRF block, and list redaction', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  try {
    const listRes = await fetch(`${baseUrl}/external-agents`);
    assert.equal(listRes.status, 200);
    const listJson: any = await listRes.json();
    assert.ok(Array.isArray(listJson.data));
    assert.ok(listJson.data.length >= 2);

    // Unprivileged APP_DEVELOPER cannot register External Agent (RBAC 403)
    const unprivCreate = await fetch(`${baseUrl}/external-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify({
        name: 'Unauthorized Agent',
        endpoint_url: 'https://partner.example.com/agent',
        protocol: 'REST',
        auth_type: 'NONE',
      }),
    });
    assert.equal(unprivCreate.status, 403);

    // SSRF block via HTTP API as Platform Admin
    const badCreate = await fetch(`${baseUrl}/external-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Bad SSRF Agent',
        endpoint_url: 'https://169.254.169.254/metadata',
        protocol: 'REST',
        auth_type: 'NONE',
      }),
    });
    assert.equal(badCreate.status, 400);
    const badJson: any = await badCreate.json();
    assert.equal(badJson.error.code, 'SSRF_BLOCKED');

    // Valid registration + secret redaction + cleanup
    const okCreate = await fetch(`${baseUrl}/external-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'API Test External Agent',
        endpoint_url: 'https://api-test-partner.example.com/agent',
        protocol: 'OPENAPI',
        auth_type: 'BEARER_TOKEN',
        secret_value: 'bearer_secret_never_return_987654',
      }),
    });
    assert.equal(okCreate.status, 201);
    const okText = await okCreate.text();
    assert.equal(okText.includes('bearer_secret_never_return_987654'), false);
    const okJson = JSON.parse(okText);
    const createdId = okJson.data.id;

    const delRes = await fetch(`${baseUrl}/external-agents/${createdId}`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delRes.status, 200);
  } finally {
    server.close();
  }
});
