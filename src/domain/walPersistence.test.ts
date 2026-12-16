import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserAuthService } from './userAuth';
import { PaymentGatewayService } from './paymentGateway';
import { ExternalAiGatewayService } from './externalAiGateway';
import { PluginOAuthManager } from './pluginOAuth';
import { Metal3Engine } from './metal3';
import { MCPRegistry } from './telemetryAndMcp';
import { Day2LifecycleEngine } from './day2LifecycleEngine';
import { PersonalAgentEngine } from './personalAgent';
import { Principal } from '../contracts/types';

const TEST_ADMIN: Principal = {
  actor_id: 'usr_platform_admin',
  actor_name: 'Elena Vance',
  actor_type: 'USER',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme Enterprise',
  role: 'PLATFORM_ADMIN',
  project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
  active_project_id: 'proj_infra_ops',
  grants: ['*'],
  auth_context: {
    authenticated_at: new Date().toISOString(),
    auth_method: 'LOCAL_DEV_IDENTITY',
    ip_address: '127.0.0.1',
    session_id: 'sess_wal_test',
  },
};

test('UserAuthService persists registered accounts and bearer sessions across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-auth-'));
  const walFile = path.join(tmpDir, 'user-auth-wal.json');
  try {
    const auth1 = new UserAuthService(walFile);
    const reg = auth1.registerWithPassword({
      email: 'wal.tester@acme-corp.io',
      password: 'StrongPassword#2026',
      name: 'WAL Tester',
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    const auth2 = new UserAuthService(walFile);
    const sessionCheck = auth2.verifyBearerToken(reg.token);
    assert.ok(sessionCheck, 'Bearer session should survive WAL reload');
    assert.equal(sessionCheck?.account.email, 'wal.tester@acme-corp.io');

    const loginCheck = auth2.loginWithPassword({
      identifier: 'wal.tester@acme-corp.io',
      password: 'StrongPassword#2026',
    });
    assert.equal(loginCheck.ok, true);
    assert.equal(auth2.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PaymentGatewayService persists configured keys and orders across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-pay-'));
  const walFile = path.join(tmpDir, 'payment-wal.json');
  try {
    const pay1 = new PaymentGatewayService(walFile);
    const created = pay1.createOrder(TEST_ADMIN, {
      provider_id: 'stripe',
      subject: 'WAL Persistence Order',
      total_amount: '49.00',
      currency: 'USD',
      idempotency_key: 'idem_wal_test_001',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const pay2 = new PaymentGatewayService(walFile);
    const orders = pay2.listOrders(TEST_ADMIN);
    assert.equal(
      orders.some((o) => o.out_trade_no === created.order.out_trade_no && o.amount_cents === 4900),
      true,
    );
    assert.equal(pay2.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ExternalAiGatewayService persists registered external agents and vault credentials across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-extai-'));
  const walFile = path.join(tmpDir, 'external-ai-wal.json');
  try {
    const gw1 = new ExternalAiGatewayService(walFile);
    const reg = gw1.registerAgent(TEST_ADMIN, {
      name: 'WAL Persisted External Agent',
      protocol: 'A2A',
      endpoint_url: 'https://agent.example.com/a2a',
      auth_type: 'BEARER_TOKEN',
      secret_value: 'secret-token-wal-1234',
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    const gw2 = new ExternalAiGatewayService(walFile);
    const fetched = gw2.getAgent(TEST_ADMIN, reg.agent.id);
    assert.ok(fetched, 'Registered External AI agent should reload from WAL');
    assert.equal(fetched?.name, 'WAL Persisted External Agent');
    assert.equal(fetched?.has_secret, true);
    assert.equal(gw2.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PluginOAuthManager persists Personal Access Token connections across WAL reload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-oauth-'));
  const walFile = path.join(tmpDir, 'plugin-oauth-wal.json');
  const previousEncryptionKey = process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'test-only-wal-oauth-encryption-key-with-32-bytes-minimum';
  try {
    const oauth1 = new PluginOAuthManager(walFile);
    const connected = await oauth1.connectWithPersonalAccessToken(
      TEST_ADMIN,
      'github_repo_connector',
      { token: 'ghp_wal_test_token_1234567890' },
      {
        fetchImpl: async () =>
          new Response(JSON.stringify({ login: 'wal-tester' }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'x-oauth-scopes': 'repo,read:user',
            },
          }),
      },
    );
    assert.equal(connected.ok, true);

    const oauth2 = new PluginOAuthManager(walFile);
    assert.equal(oauth2.hasValidServerToken(TEST_ADMIN, 'github_repo_connector'), true);
    assert.equal(oauth2.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
  } finally {
    if (previousEncryptionKey === undefined) delete process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
    else process.env.OAUTH_TOKEN_ENCRYPTION_KEY = previousEncryptionKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Metal3Engine persists custom BareMetalHost onboarding across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-metal3-'));
  const walFile = path.join(tmpDir, 'metal3-wal.json');
  try {
    const m1 = new Metal3Engine(walFile);
    const added = m1.registerBareMetalHost({
      name: 'bmh-wal-node-99',
      rack_location: 'Rack-WAL-U1',
      bmc_address: 'redfish-virtualmedia+https://192.168.100.199/redfish/v1/Systems/1',
      bmc_protocol: 'Redfish',
      boot_mac_address: '52:54:00:aa:bb:99',
      assigned_role: 'worker-compute',
      cores: 32,
      ram_gb: 128,
      nvme_tb: 3.84,
      gpus: 'None',
    });
    assert.equal(added.name, 'bmh-wal-node-99');

    const m2 = new Metal3Engine(walFile);
    assert.ok(m2.hosts.has('bmh-wal-node-99'), 'Onboarded BareMetalHost should survive WAL reload');
    assert.equal(m2.getStorageStatus().backend, 'file_wal');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCPRegistry persists mounted skills and RAG documents across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-mcprag-'));
  const walFile = path.join(tmpDir, 'mcp-rag-wal.json');
  try {
    const reg1 = new MCPRegistry(walFile);
    reg1.mountSkill('skill_metal3_triage', 'agent_wal_tester_99');
    reg1.addKnowledgeDoc({
      id: 'doc_wal_01',
      tenant_id: TEST_ADMIN.tenant_id,
      project_id: TEST_ADMIN.active_project_id,
      title: 'WAL Durability Guide',
      source_uri: 'kb://authored/wal_guide',
      content: 'UniqueTokenWalPersistenceCheck verifying chunked RAG index reload.',
      tags: ['wal'],
      acl_groups: ['PLATFORM_ADMIN'],
    });

    const reg2 = new MCPRegistry(walFile);
    const mountedSkill = reg2.listSkills().find((s) => s.id === 'skill_metal3_triage');
    assert.equal(
      Boolean(mountedSkill?.mounted_agents.includes('agent_wal_tester_99')),
      true,
      'Mounted agent skill binding should survive WAL reload',
    );
    const hits = reg2.searchKnowledge(
      TEST_ADMIN.tenant_id,
      TEST_ADMIN.active_project_id,
      'UniqueTokenWalPersistenceCheck',
    );
    assert.equal(hits.some((h) => h.document_id === 'doc_wal_01'), true);
    assert.equal(reg2.getStorageStatus().backend, 'file_wal');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Day2LifecycleEngine persists etcd snapshots, addons, and CNI revisions across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-day2-'));
  const walFile = path.join(tmpDir, 'day2-lifecycle-wal.json');
  try {
    const d1 = new Day2LifecycleEngine(walFile);
    const createdBackup = d1.createEtcdBackup('cluster_ai_superpod_01', {
      execution_mode: 'execute',
      confirm_cluster_name: 'ai-superpod-h100-prod',
    });
    const createdName = createdBackup.created_snapshot?.name;
    assert.ok(createdName);

    d1.executeCniUpgrade({
      target_cluster_name: 'cluster_ai_superpod_01',
      plugin: 'calico',
      target_version: 'v3.29.2',
      execution_mode: 'execute',
      reason: 'WAL CNI upgrade check',
    });

    const d2 = new Day2LifecycleEngine(walFile);
    const listedBackups = d2.listEtcdBackups('cluster_ai_superpod_01');
    assert.equal(
      listedBackups.snapshots.some((s) => s.name === createdName),
      true,
    );
    const cni = d2.listCniRevisions();
    assert.equal(cni.active_versions.calico, 'v3.29.2');
    assert.equal(d2.getStorageStatus().backend, 'file_wal');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PersonalAgentEngine persists custom profiles, memories, and storage status across WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-pa-'));
  const walFile = path.join(tmpDir, 'personal-agent-wal.json');
  try {
    const pa1 = new PersonalAgentEngine(walFile);
    const custom = pa1.createProfile(TEST_ADMIN, {
      name: 'Helios',
      role_title: 'Storage Reliability Specialist',
      persona_prompt: 'Focus on Ceph OSD and WAL durability.',
    });
    pa1.addMemory(TEST_ADMIN, {
      category: 'fact',
      content: 'Always verify NVMe WAL flush latency under 2ms.',
      pinned: true,
    });

    const pa2 = new PersonalAgentEngine(walFile);
    const state = pa2.getState(TEST_ADMIN);
    assert.equal(state.profiles.some((p) => p.id === custom.id), true);
    assert.equal(state.memories.some((m) => m.content.includes('NVMe WAL flush latency')), true);
    assert.equal(pa2.getStorageStatus().backend, 'file_wal');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('UserAuthService persists password and OTP throttles across WAL reload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-auth-throttle-'));
  const walFile = path.join(tmpDir, 'user-auth-wal.json');
  try {
    const auth1 = new UserAuthService(walFile);
    const reg = auth1.registerWithPassword({
      email: 'throttle.tester@acme-corp.io',
      password: 'StrongPassword#2026',
      name: 'Throttle Tester',
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    for (let i = 0; i < 5; i++) {
      const failed = auth1.loginWithPassword({
        identifier: 'throttle.tester@acme-corp.io',
        password: 'IncorrectPassword#2026',
      });
      assert.equal(failed.ok, false);
    }
    const otp = await auth1.sendOtp('otp.throttle@acme-corp.io', {
      env: { NODE_ENV: 'development' },
    });
    assert.equal(otp.ok, true);

    const auth2 = new UserAuthService(walFile);
    const locked = auth2.loginWithPassword({
      identifier: 'throttle.tester@acme-corp.io',
      password: 'StrongPassword#2026',
    });
    assert.equal(locked.ok, false);
    if (locked.ok === false) assert.equal(locked.code, 'LOGIN_LOCKED');

    const otpRetry = await auth2.sendOtp('otp.throttle@acme-corp.io', {
      env: { NODE_ENV: 'development' },
    });
    assert.equal(otpRetry.ok, false);
    if (otpRetry.ok === false) assert.equal(otpRetry.code, 'OTP_RATE_LIMITED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PluginOAuthManager locks writes and preserves encrypted WAL when the key is wrong', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-oauth-locked-'));
  const walFile = path.join(tmpDir, 'plugin-oauth-wal.json');
  const previousEncryptionKey = process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  try {
    process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'correct-test-key-for-oauth-vault-persistence';
    const original = new PluginOAuthManager(walFile);
    const connected = await original.connectWithPersonalAccessToken(
      TEST_ADMIN,
      'github_repo_connector',
      { token: 'ghp_locked_vault_test_token_1234567890' },
      { fetchImpl: async () => new Response(JSON.stringify({ login: 'vault-test' }), { status: 200 }) },
    );
    assert.equal(connected.ok, true);

    process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'wrong-test-key-for-oauth-vault-persistence';
    const locked = new PluginOAuthManager(walFile);
    assert.equal(locked.getStorageStatus().token_vault_status, 'LOCKED');
    assert.equal(locked.getStorageStatus().token_vault_lock_reason, 'KEY_INVALID');
    locked.saveToDisk();

    process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'correct-test-key-for-oauth-vault-persistence';
    const recovered = new PluginOAuthManager(walFile);
    assert.equal(recovered.hasValidServerToken(TEST_ADMIN, 'github_repo_connector'), true);
  } finally {
    if (previousEncryptionKey === undefined) delete process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
    else process.env.OAUTH_TOKEN_ENCRYPTION_KEY = previousEncryptionKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
