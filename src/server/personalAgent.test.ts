import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { PersonalAgentEngine, globalPersonalAgentEngine } from '../domain/personalAgent';
import { Principal } from '../contracts/types';
import { apiRouter } from './api';

const TEST_PRINCIPAL: Principal = {
  actor_id: 'usr_test_pa',
  actor_name: 'Test Architect',
  actor_type: 'USER',
  tenant_id: 'tenant_pa_unit_01',
  tenant_name: 'PA Unit Tenant',
  project_ids: ['proj_infra_ops', 'proj_sec_compliance'],
  active_project_id: 'proj_infra_ops',
  role: 'PLATFORM_ADMIN',
  grants: ['*'],
  auth_context: {
    authenticated_at: new Date().toISOString(),
    auth_method: 'LOCAL_DEV_IDENTITY',
    ip_address: '127.0.0.1',
    session_id: 'sess_pa_test',
  },
};

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));
  app.use('/api/v1', apiRouter);
  return app;
}

async function reqJson(
  baseUrl: string,
  path: string,
  options: { method?: string; body?: any; actorId?: string } = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Actor-ID': options.actorId || 'usr_platform_admin',
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('PersonalAgentEngine seeds Nova/Atlas/Lyra, manages custom agents, protects builtins, and scopes memory', () => {
  const engine = new PersonalAgentEngine(null);
  const initial = engine.getState(TEST_PRINCIPAL);

  assert.equal(initial.active_agent_id, 'pa_nova');
  assert.equal(initial.profiles.length, 4);
  assert.ok(initial.profiles.some((p) => p.name === 'Nova'));
  assert.ok(initial.profiles.some((p) => p.name === 'Atlas'));
  assert.ok(initial.profiles.some((p) => p.name === 'Lyra'));
  assert.ok(initial.profiles.some((p) => p.name === 'Qubit'));
  assert.ok(initial.memories.length >= 5);

  // Built-in profiles cannot be deleted
  const builtinDel = engine.deleteProfile(TEST_PRINCIPAL, 'pa_nova');
  assert.equal(builtinDel.deleted, false);

  // Create custom personal agent and auto-activate it
  const custom = engine.createProfile(TEST_PRINCIPAL, {
    name: 'Orion',
    role_title: 'Security Reviewer',
    role_title_zh: '安全审计与合规代理',
    persona_prompt: 'Always audit RBAC boundaries and secret leakage.',
    autonomy_level: 'SUPERVISED',
    default_target_id: 'cloud-sandbox',
    bound_skill_ids: ['skill_cni_mesh_audit'],
    activate: true,
  });
  assert.equal(engine.getState(TEST_PRINCIPAL).active_agent_id, custom.id);

  // Update persona and autonomy
  const updated = engine.updateProfile(TEST_PRINCIPAL, custom.id, {
    autonomy_level: 'AUTONOMOUS',
    bound_tool_ids: ['cni_verify_sriov_vfs'],
  });
  assert.equal(updated?.autonomy_level, 'AUTONOMOUS');
  assert.deepEqual(updated?.bound_tool_ids, ['cni_verify_sriov_vfs']);

  // Scoped memory for Orion + Atlas + Global
  const orionMem = engine.addMemory(TEST_PRINCIPAL, {
    agent_id: custom.id,
    category: 'rule',
    content: 'Orion-only compliance note',
    pinned: true,
  });
  const atlasMem = engine.addMemory(TEST_PRINCIPAL, {
    agent_id: 'pa_atlas',
    category: 'fact',
    content: 'Atlas-only NIC firmware note',
    pinned: true,
  });

  const orionCtx = engine.buildPromptContext(TEST_PRINCIPAL, custom.id);
  assert.ok(orionCtx.promptBlock.includes('Orion-only compliance note'));
  assert.ok(!orionCtx.promptBlock.includes('Atlas-only NIC firmware note'));
  assert.ok(orionCtx.relevantMemories.some((m) => m.agent_id === null)); // global preference memory included

  // Pin toggle & memory deletion
  const unpinned = engine.updateMemory(TEST_PRINCIPAL, orionMem.id, { pinned: false });
  assert.equal(unpinned?.pinned, false);
  assert.equal(engine.deleteMemory(TEST_PRINCIPAL, atlasMem.id), true);

  // Deleting custom profile cleans up custom agent + restores fallback active agent
  const customDel = engine.deleteProfile(TEST_PRINCIPAL, custom.id);
  assert.equal(customDel.deleted, true);
  assert.equal(engine.getState(TEST_PRINCIPAL).active_agent_id, 'pa_nova');
});

test('Personal Agent REST API activates agent, persists long-term memory, and binds into chat runs', async () => {
  globalPersonalAgentEngine.reset();
  const app = createTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  let createdConvId: string | null = null;
  let createdMemId: string | null = null;
  try {
    const stateRes = await reqJson(baseUrl, '/personal-agent');
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.json.data.active_agent_id, 'pa_nova');

    // Switch active Personal Agent to Atlas
    const actRes = await reqJson(baseUrl, '/personal-agent/profiles/pa_atlas/activate', {
      method: 'POST',
    });
    assert.equal(actRes.status, 200);
    assert.equal(actRes.json.data.id, 'pa_atlas');

    // Add pinned long-term memory for Atlas
    const memRes = await reqJson(baseUrl, '/personal-agent/memories', {
      method: 'POST',
      body: {
        agent_id: 'pa_atlas',
        category: 'rule',
        content: 'Always verify chronyd stratum 2 before Metal3 pivot.',
        pinned: true,
      },
    });
    assert.equal(memRes.status, 201);
    createdMemId = memRes.json.data.id;

    // Create a conversation under active Atlas agent
    const convRes = await reqJson(baseUrl, '/conversations', {
      method: 'POST',
      body: {
        mode: 'task',
        project_id: 'proj_infra_ops',
      },
    });
    assert.equal(convRes.status, 201);
    createdConvId = convRes.json.conversation_id;
    assert.equal(convRes.json.data.personal_agent_id, 'pa_atlas');
    assert.equal(convRes.json.data.personal_agent_name, 'Atlas');
    assert.equal(convRes.json.data.execution_target, 'target-control-plane');

    // Send message and ensure run logs reflect Personal Agent injection
    const msgRes = await reqJson(baseUrl, `/conversations/${createdConvId}/messages`, {
      method: 'POST',
      body: {
        content: 'Check cluster NTP and bare-metal status',
        project_id: 'proj_infra_ops',
        execution_target: 'target-control-plane',
      },
    });
    assert.equal(msgRes.status, 201);
    const logs: string[] = msgRes.json.data?.run?.logs || [];
    assert.ok(
      logs.some((line) => line.includes('[Personal Agent] active=Atlas')),
      `Expected [Personal Agent] log entry, got: ${JSON.stringify(logs)}`,
    );
  } finally {
    if (createdConvId) {
      await reqJson(baseUrl, `/conversations/${createdConvId}`, { method: 'DELETE' });
    }
    if (createdMemId) {
      await reqJson(baseUrl, `/personal-agent/memories/${createdMemId}`, { method: 'DELETE' });
    }
    globalPersonalAgentEngine.reset();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Personal Agent memory patch, Agent/Workflow edit & rollback, and Quantum manual experiment endpoints work end-to-end', async () => {
  globalPersonalAgentEngine.reset();
  const app = createTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  let createdMemId: string | null = null;
  let createdAgentId: string | null = null;
  let createdWfId: string | null = null;
  let createdQuantumId: string | null = null;

  try {
    // 1. Personal Agent memory inline edit (PATCH)
    const createMem = await reqJson(baseUrl, '/personal-agent/memories', {
      method: 'POST',
      body: { agent_id: 'pa_nova', category: 'fact', content: 'Initial cluster timezone UTC', pinned: false },
    });
    assert.equal(createMem.status, 201);
    createdMemId = createMem.json.data.id;

    const patchMem = await reqJson(baseUrl, `/personal-agent/memories/${createdMemId}`, {
      method: 'PATCH',
      body: { content: 'Updated cluster timezone UTC+08', category: 'rule', agent_id: null, pinned: true },
    });
    assert.equal(patchMem.status, 200);
    assert.equal(patchMem.json.data.content, 'Updated cluster timezone UTC+08');
    assert.equal(patchMem.json.data.category, 'rule');
    assert.equal(patchMem.json.data.agent_id, null);

    // 2. Agent metadata update, multi-release publish & rollback
    const agentCreate = await reqJson(baseUrl, '/agents', {
      method: 'POST',
      body: { name: 'Rollback Audit Agent', description: 'v1 description' },
    });
    assert.equal(agentCreate.status, 200);
    createdAgentId = agentCreate.json.data.id;

    const pubV1 = await reqJson(baseUrl, `/agents/${createdAgentId}/publish`, { method: 'POST' });
    assert.equal(pubV1.status, 200);
    assert.equal(pubV1.json.version, 'v1.0.0');

    const agentUpdate = await reqJson(baseUrl, `/agents/${createdAgentId}`, {
      method: 'PUT',
      body: {
        name: 'Rollback Audit Agent V2',
        current_draft: { system_prompt: 'Updated v2 strict policy prompt', max_steps: 9 },
      },
    });
    assert.equal(agentUpdate.status, 200);
    assert.equal(agentUpdate.json.data.name, 'Rollback Audit Agent V2');

    const pubV2 = await reqJson(baseUrl, `/agents/${createdAgentId}/publish`, { method: 'POST' });
    assert.equal(pubV2.status, 200);
    assert.equal(pubV2.json.version, 'v2.0.0');

    const agentRollback = await reqJson(baseUrl, `/agents/${createdAgentId}/rollback`, {
      method: 'POST',
      body: { version: 'v1.0.0', restore_draft: true },
    });
    assert.equal(agentRollback.status, 200);
    assert.equal(agentRollback.json.data.active_version, 'v1.0.0');
    assert.equal(agentRollback.json.data.current_draft.system_prompt, 'You are an enterprise AI Agent.');

    // 3. Workflow parallel fan-out/fan-in DAG update, publish & rollback
    const wfCreate = await reqJson(baseUrl, '/workflows', {
      method: 'POST',
      body: {
        name: 'Parallel Audit Pipeline',
        description: 'Initial linear pipeline',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 150 } },
          { id: 'step_1', name: 'Analyze', type: 'LLM', config: { model_id: 'fake_fast_model' }, position: { x: 240, y: 150 } },
          { id: 'end_1', name: 'End', type: 'END', config: {}, position: { x: 440, y: 150 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'step_1' },
          { id: 'e2', source: 'step_1', target: 'end_1' },
        ],
      },
    });
    assert.equal(wfCreate.status, 200);
    createdWfId = wfCreate.json.data.id;

    const wfPub1 = await reqJson(baseUrl, `/workflows/${createdWfId}/publish`, { method: 'POST' });
    assert.equal(wfPub1.status, 200);
    assert.equal(wfPub1.json.version, 'v1.0.0');

    const wfUpdate = await reqJson(baseUrl, `/workflows/${createdWfId}`, {
      method: 'PUT',
      body: {
        name: 'Parallel Diamond Audit Pipeline',
        description: 'START -> [Branch A, Branch B] -> Merge -> END',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 150 } },
          { id: 'branch_a', name: 'Branch A', type: 'LLM', config: { model_id: 'fake_fast_model' }, position: { x: 220, y: 80 } },
          { id: 'branch_b', name: 'Branch B', type: 'TOOL', config: { tool_id: 'fake_calculator' }, position: { x: 220, y: 220 } },
          { id: 'merge_1', name: 'Merge Synthesis', type: 'LLM', config: { model_id: 'fake_fast_model' }, position: { x: 420, y: 150 } },
          { id: 'end_1', name: 'End', type: 'END', config: {}, position: { x: 620, y: 150 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'branch_a' },
          { id: 'e2', source: 'start_1', target: 'branch_b' },
          { id: 'e3', source: 'branch_a', target: 'merge_1' },
          { id: 'e4', source: 'branch_b', target: 'merge_1' },
          { id: 'e5', source: 'merge_1', target: 'end_1' },
        ],
      },
    });
    assert.equal(wfUpdate.status, 200);
    assert.equal(wfUpdate.json.validation.is_valid, true);
    assert.deepEqual(wfUpdate.json.validation.execution_layers[1], ['branch_a', 'branch_b']);

    const wfPub2 = await reqJson(baseUrl, `/workflows/${createdWfId}/publish`, { method: 'POST' });
    assert.equal(wfPub2.status, 200);
    assert.equal(wfPub2.json.version, 'v2.0.0');

    const wfRollback = await reqJson(baseUrl, `/workflows/${createdWfId}/rollback`, {
      method: 'POST',
      body: { version: 'v1.0.0', restore_draft: true },
    });
    assert.equal(wfRollback.status, 200);
    assert.equal(wfRollback.json.data.active_version, 'v1.0.0');
    assert.equal(wfRollback.json.data.current_draft.nodes.length, 3);

    // 4. Quantum manual circuit persistence
    const qSave = await reqJson(baseUrl, '/quantum/experiments', {
      method: 'POST',
      body: {
        circuit: {
          name: 'API Manual Bell Pair',
          num_qubits: 2,
          gates: [
            { gate: 'H', targets: [0] },
            { gate: 'CNOT', targets: [1], controls: [0] },
          ],
        },
        shots: 512,
        noise_depolarizing: 0,
      },
    });
    assert.equal(qSave.status, 201);
    createdQuantumId = qSave.json.data.id;

    const qOverview = await reqJson(baseUrl, '/quantum/overview');
    assert.equal(qOverview.status, 200);
    assert.ok(qOverview.json.data.experiments.some((e: any) => e.id === createdQuantumId));
  } finally {
    if (createdMemId) {
      await reqJson(baseUrl, `/personal-agent/memories/${createdMemId}`, { method: 'DELETE' });
    }
    if (createdQuantumId) {
      await reqJson(baseUrl, `/quantum/experiments/${createdQuantumId}`, { method: 'DELETE' });
    }
    globalPersonalAgentEngine.reset();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

