import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { apiRouter } from './api';
import { MemoryStore } from './store';
import { ChatWorkspaceEngine } from '../domain/chatWorkspace';

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));
  app.use('/api/v1', apiRouter);
  return app;
}

async function reqJson(
  baseUrl: string,
  routePath: string,
  options: { method?: string; body?: any; actorId?: string } = {},
) {
  const res = await fetch(`${baseUrl}${routePath}`, {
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

test('Quantum AI Agent API routes simulate circuits, run H2 VQE sweep, synthesize goals, execute tools, and enforce RBAC', async () => {
  const app = createTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  try {
    // 1. Overview
    const ov = await reqJson(baseUrl, '/quantum/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.json.data.simulation_baseline, true);
    assert.equal(ov.json.data.presets.length, 8);
    assert.equal(ov.json.data.default_simulation.entanglement_entropy_bits, 1);

    // 2. Simulate custom GHZ-3 circuit
    const simRes = await reqJson(baseUrl, '/quantum/simulate', {
      method: 'POST',
      body: {
        shots: 512,
        noise_depolarizing: 0.02,
        circuit: {
          name: 'Test GHZ-3',
          description: 'GHZ-3 test',
          description_zh: 'GHZ-3 测试',
          num_qubits: 3,
          gates: [
            { id: 'g1', gate: 'H', targets: [0] },
            { id: 'g2', gate: 'CNOT', controls: [0], targets: [1] },
            { id: 'g3', gate: 'CNOT', controls: [1], targets: [2] },
          ],
        },
      },
    });
    assert.equal(simRes.status, 200);
    assert.equal(simRes.json.data.execution_backend, 'STATEVECTOR_DEPOLARIZING_NOISE');
    assert.equal(simRes.json.data.statevector_dim, 8);
    assert.ok(simRes.json.data.openqasm_2.includes('OPENQASM 2.0;'));

    // 3. Invalid >6 qubits circuit rejected with 400
    const badRes = await reqJson(baseUrl, '/quantum/simulate', {
      method: 'POST',
      body: {
        circuit: {
          name: 'Too big',
          description: 'Too many qubits',
          description_zh: '超限',
          num_qubits: 8,
          gates: [{ id: 'g1', gate: 'H', targets: [0] }],
        },
      },
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.json.error.code, 'QUANTUM_CIRCUIT_INVALID');

    // 4. RBAC enforcement: actor without TOOL_READ gets 403
    const deniedRes = await reqJson(baseUrl, '/quantum/simulate', {
      method: 'POST',
      actorId: 'usr_security_approver',
      body: {
        circuit: {
          name: 'Bell',
          description: 'Bell',
          description_zh: 'Bell',
          num_qubits: 2,
          gates: [{ id: 'g1', gate: 'H', targets: [0] }],
        },
      },
    });
    assert.equal(deniedRes.status, 403);
    assert.equal(deniedRes.json.error.code, 'FORBIDDEN');

    // 5. H2 VQE Sweep
    const vqeRes = await reqJson(baseUrl, '/quantum/vqe/sweep', {
      method: 'POST',
      body: { steps: 21, shots: 512, noise_depolarizing: 0 },
    });
    assert.equal(vqeRes.status, 200);
    assert.ok(vqeRes.json.data.ground_energy_hartree < -1.11);
    assert.equal(vqeRes.json.data.sweep.length, 21);

    // 6. Natural-Language Quantum AI Agent synthesis
    const synthRes = await reqJson(baseUrl, '/quantum/agent/synthesize', {
      method: 'POST',
      body: {
        goal_prompt: 'Construct Grover circuit for marked state |10>',
        shots: 512,
      },
    });
    assert.equal(synthRes.status, 201);
    assert.ok(synthRes.json.data.id.startsWith('qexp_'));
    const p10 = synthRes.json.data.simulation.amplitudes.find((a: any) => a.bitstring === '10')?.probability ?? 0;
    assert.ok(p10 > 0.99);

    // 7. Execute registered Quantum Tools via /tools/:id/test
    const simToolRes = await reqJson(baseUrl, '/tools/quantum_circuit_simulate/test', {
      method: 'POST',
      body: { args: { preset_id: 'qft_3', shots: 256, noise_depolarizing: 0 } },
    });
    assert.equal(simToolRes.status, 200);
    assert.equal(simToolRes.json.result.status, 'SUCCESS');
    assert.equal(simToolRes.json.result.validated_output.num_qubits, 3);

    const vqeToolRes = await reqJson(baseUrl, '/tools/quantum_vqe_optimize/test', {
      method: 'POST',
      body: { args: { steps: 15, noise_depolarizing: 0 } },
    });
    assert.equal(vqeToolRes.status, 200);
    assert.equal(vqeToolRes.json.result.status, 'SUCCESS');
    assert.ok(vqeToolRes.json.result.validated_output.ground_energy_hartree < -1.11);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('MemoryStore and ChatWorkspaceEngine persist custom entities to disk WAL and processDueSchedules runs due tasks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-persist-'));
  const storeWalPath = path.join(tmpDir, 'control-plane-wal.json');
  const chatWalPath = path.join(tmpDir, 'chat-workspace-wal.json');

  try {
    // 1. MemoryStore WAL persistence
    const store1 = new MemoryStore(storeWalPath);
    assert.equal(store1.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
    store1.agents.set('agent_wal_custom_01', {
      id: 'agent_wal_custom_01',
      name: 'WAL Survival Agent',
      description: 'Persisted across restart',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_infra_ops',
      current_draft: {
        system_prompt: 'Verify WAL recovery.',
        model_id: 'fake_fast_model',
        temperature: 0.2,
        max_steps: 4,
        timeout_seconds: 30,
        budget_limit_usd: 0.5,
        tool_whitelist: ['fake_calculator'],
        output_schema: { type: 'object' },
        memory_mode: 'BUFFER_WINDOW',
      },
      published_versions: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    store1.recordAudit({
      trace_id: 'tr_wal_test',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_infra_ops',
      actor_id: 'usr_platform_admin',
      actor_name: 'Elena Rostova',
      actor_role: 'PLATFORM_ADMIN',
      event_type: 'CONFIG_UPDATED',
      target_resource: 'Agent/agent_wal_custom_01',
      summary: 'Created WAL test agent',
      payload_redacted: { ok: true },
      status: 'SUCCESS',
    });
    assert.ok(fs.existsSync(storeWalPath));

    const store2 = new MemoryStore(storeWalPath);
    assert.ok(store2.agents.has('agent_wal_custom_01'));
    assert.ok(store2.audits.some((a) => a.trace_id === 'tr_wal_test'));

    // 2. ChatWorkspaceEngine WAL persistence + processDueSchedules
    const chat1 = new ChatWorkspaceEngine(chatWalPath);
    assert.equal(chat1.getStorageStatus().type, 'PERSISTENT_DISK_WAL');
    const principal = Array.from(store1.principals.values())[1];
    const conv = chat1.createConversation(principal, {
      title: 'WAL Persisted Quantum Session',
      project_id: 'proj_infra_ops',
    });
    const sched = chat1.createSchedule(principal, {
      name: 'Due Auto Patrol',
      cron: '0 * * * *',
      prompt: 'Inspect cluster metrics',
      project_id: 'proj_infra_ops',
      execution_target: 'cloud-sandbox',
    });
    // Force next_run_at into the past so processDueSchedules executes it
    sched.next_run_at = new Date(Date.now() - 10_000).toISOString();
    const triggeredCount = chat1.processDueSchedules(Date.now());
    assert.ok(triggeredCount >= 1);
    assert.equal(sched.last_run_status, 'SUCCEEDED');

    const chat2 = new ChatWorkspaceEngine(chatWalPath);
    assert.ok(chat2.conversations.has(conv.id));
    assert.equal(chat2.schedules.get(sched.id)?.name, 'Due Auto Patrol');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
