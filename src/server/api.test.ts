import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import crypto from 'node:crypto';
import { apiRouter } from './api';
import { globalStore } from './store';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return app;
}

const PROVIDER_ENV_KEYS = ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'DASHSCOPE_API_KEY', 'ARK_API_KEY'] as const;

function withClearedProviderKeys<T>(fn: () => Promise<T>): Promise<T> {
  const backup: Record<string, string | undefined> = {};
  for (const key of PROVIDER_ENV_KEYS) {
    backup[key] = process.env[key];
    delete process.env[key];
  }
  return fn().finally(() => {
    for (const key of PROVIDER_ENV_KEYS) {
      if (backup[key] !== undefined) {
        process.env[key] = backup[key];
      } else {
        delete process.env[key];
      }
    }
  });
}

test('API /health endpoint reports MOCK_SANDBOX when no live keys exist and LIVE_ENABLED when live provider keys exist', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    // 1. Unconfigured keys -> deterministic MOCK_SANDBOX fallback
    await withClearedProviderKeys(async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'HEALTHY');
      assert.equal(body.service, 'ai-agent-studio-control-plane');
      assert.ok(body.components.policy_engine.policy_version);
      assert.equal(body.components.model_gateway.default_provider, 'FAKE_MODEL');
      assert.equal(body.components.model_gateway.execution_mode, 'MOCK_SANDBOX');
      assert.equal(body.components.model_gateway.live_model_ready, false);
      assert.deepEqual(body.components.model_gateway.configured_live_providers, []);
      assert.equal(body.components.model_gateway.sandbox_fallback_available, true);
      assert.equal(body.components.mcp_server.mode, 'HYBRID');
    });

    // 2. Live provider key present -> LIVE_ENABLED with live provider listed
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-ephemeral-gemini-key';
    try {
      const liveRes = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      assert.equal(liveRes.status, 200);
      const liveBody = await liveRes.json();
      assert.equal(liveBody.components.model_gateway.execution_mode, 'LIVE_ENABLED');
      assert.equal(liveBody.components.model_gateway.live_model_ready, true);
      assert.ok(liveBody.components.model_gateway.configured_live_providers.includes('GOOGLE_GEMINI'));
    } finally {
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      else delete process.env.GEMINI_API_KEY;
    }
  } finally {
    server.close();
  }
});

test('API /openapi.json returns valid OpenAPI 3.1 schema', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/openapi.json`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.openapi, '3.1.0');
    assert.ok(body.paths['/api/v1/health']);
    assert.ok(body.paths['/api/v1/agents']);
  } finally {
    server.close();
  }
});

test('API /agents/:id/run executes sandbox deterministically and fails closed when forcing live mode without API keys', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const listRes = await fetch(`http://127.0.0.1:${port}/api/v1/agents`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.ok(listBody.data.length > 0);
    const agentId = listBody.data[0].id;

    // 1. Default/sandbox run records mock_sandbox execution_mode clearly
    const runRes = await fetch(`http://127.0.0.1:${port}/api/v1/agents/${agentId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input_query: 'Compute memory headroom', execution_mode: 'sandbox' }),
    });
    assert.equal(runRes.status, 200);
    const runBody = await runRes.json();
    assert.equal(runBody.success, true);
    assert.ok(runBody.data.id.startsWith('run_'));
    assert.equal(runBody.data.execution_mode, 'mock_sandbox');
    assert.ok(runBody.data.steps.length >= 1);
    assert.equal(runBody.data.steps[0].execution_mode, 'mock_sandbox');

    // 2. Forcing live execution on unconfigured / sandbox-only model must fail closed (502), never silently succeed
    await withClearedProviderKeys(async () => {
      const forcedLiveRes = await fetch(`http://127.0.0.1:${port}/api/v1/agents/${agentId}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input_query: 'Force live verification', execution_mode: 'live' }),
      });
      assert.equal(forcedLiveRes.status, 502);
      const forcedBody = await forcedLiveRes.json();
      assert.equal(forcedBody.success, false);
      assert.ok(forcedBody.error.code);
      assert.equal(forcedBody.data.state, 'FAILED');
      assert.equal(forcedBody.data.execution_mode, 'live');
    });
  } finally {
    server.close();
  }
});

test('API /workflows/:id/run executes topological LLM/TOOL layers with explicit execution_mode and fails closed on forced unconfigured live', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const wfCreate = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-ID': 'usr_platform_admin',
      },
      body: JSON.stringify({
        name: 'Regression Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          { id: 'llm_1', name: 'Analyze Alert', type: 'LLM', config: { model_id: 'model_gemini_4_hydrogen' }, position: { x: 240, y: 80 } },
          { id: 'tool_1', name: 'Compute Reserve', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 5, b: 7, operation: 'add' } }, position: { x: 440, y: 80 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 640, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'llm_1' },
          { id: 'e2', source: 'llm_1', target: 'tool_1' },
          { id: 'e3', source: 'tool_1', target: 'end_1' },
        ],
      }),
    });
    assert.equal(wfCreate.status, 200);
    const createdWf = await wfCreate.json();
    const wfId = createdWf.data.id;

    const wfRun = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-ID': 'usr_platform_admin',
      },
      body: JSON.stringify({ execution_mode: 'sandbox', input_params: { target_cluster: 'prod' } }),
    });
    assert.equal(wfRun.status, 200);
    const runData = await wfRun.json();
    assert.equal(runData.success, true);
    assert.equal(runData.data.execution_mode, 'mock_sandbox');
    const llmStep = runData.data.steps.find((s: any) => s.node_type === 'LLM');
    const toolStep = runData.data.steps.find((s: any) => s.node_type === 'TOOL');
    assert.equal(llmStep.execution_mode, 'mock_sandbox');
    assert.equal(toolStep.output.validated_output.result, 12);

    await withClearedProviderKeys(async () => {
      const wfForcedLive = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-ID': 'usr_platform_admin',
        },
        body: JSON.stringify({ execution_mode: 'live' }),
      });
      assert.equal(wfForcedLive.status, 502);
      const failedLive = await wfForcedLive.json();
      assert.equal(failedLive.success, false);
      assert.equal(failedLive.data.state, 'FAILED');
    });
  } finally {
    server.close();
  }
});

test('API /workflows/:id/run resumes a stored run from durable step outputs', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const wfCreate = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Resume Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          { id: 'tool_1', name: 'Compute Reserve', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 21, b: 21, operation: 'add' } }, position: { x: 240, y: 80 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 440, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'tool_1' },
          { id: 'e2', source: 'tool_1', target: 'end_1' },
        ],
      }),
    });
    assert.equal(wfCreate.status, 200);
    const wfId = (await wfCreate.json()).data.id;

    const firstRun = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(firstRun.status, 200);
    const first = await firstRun.json();
    assert.equal(first.data.state, 'SUCCEEDED');

    const resumedRun = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox', resume_from_run_id: first.data.id }),
    });
    assert.equal(resumedRun.status, 200);
    const resumed = await resumedRun.json();
    assert.equal(resumed.data.resumed_from_run_id, first.data.id);
    assert.equal(resumed.data.state, 'SUCCEEDED');
    const reusedTool = resumed.data.steps.find((s: any) => s.node_type === 'TOOL');
    assert.equal(reusedTool.output.resumed, true);
    assert.equal(reusedTool.duration_ms, 0);
    assert.equal(reusedTool.output.validated_output.result, 42);
  } finally {
    server.close();
  }
});

test('workflow TOOL nodes honor retry policy and still fail closed', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Retry Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          {
            id: 'tool_retry',
            name: 'Simulated deploy',
            type: 'TOOL',
            config: {
              tool_id: 'fake_db_query',
              args: { query_type: 'cluster_health' },
              retry: { max_attempts: 3, backoff_ms: 10 },
            },
            position: { x: 240, y: 80 },
          },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 440, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'tool_retry' },
          { id: 'e2', source: 'tool_retry', target: 'end_1' },
        ],
      }),
    });
    assert.equal(created.status, 200);
    const wfId = (await created.json()).data.id;

    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    const body = await run.json();
    assert.equal(run.status, 502, JSON.stringify(body.data?.steps || body));
    assert.equal(body.data.state, 'FAILED');
    const failedStep = body.data.steps.find((step: any) => step.node_id === 'tool_retry');
    assert.equal(failedStep.output.retry_attempts, 3);
    assert.equal(failedStep.state, 'FAILED');
  } finally {
    server.close();
  }
});

test('workflow conditional nodes skip without executing when run_if is false', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Conditional Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          {
            id: 'tool_branch',
            name: 'Conditional calculate',
            type: 'TOOL',
            config: {
              tool_id: 'fake_calculator',
              args: { a: 1, b: 2, operation: 'add' },
              run_if: { node_id: 'start_1', path: 'status', equals: 'FAILED' },
            },
            position: { x: 240, y: 80 },
          },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 440, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'tool_branch' },
          { id: 'e2', source: 'tool_branch', target: 'end_1' },
        ],
      }),
    });
    assert.equal(created.status, 200);
    const wfId = (await created.json()).data.id;
    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wfId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 200);
    const body = await run.json();
    assert.equal(body.data.state, 'SUCCEEDED');
    const branch = body.data.steps.find((step: any) => step.node_id === 'tool_branch');
    assert.equal(branch.state, 'SKIPPED');
    assert.equal(branch.output.skipped, true);
    const end = body.data.steps.find((step: any) => step.node_id === 'end_1');
    assert.equal(end.state, 'SKIPPED');
  } finally {
    server.close();
  }
});

test('chat executes selected tools through ToolRuntime and keeps uninvoked tools PENDING', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ title: 'chat tool runtime test', mode: 'general' }),
    });
    assert.equal(created.status, 201);
    const conversationId = (await created.json()).conversation_id;

    const sent = await fetch(`http://127.0.0.1:${port}/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        content: 'Compute 7 + 5 for the plan',
        tools: ['fake_calculator', 'fake_send_notification'],
        tool_args: { fake_calculator: { a: 7, b: 5, operation: 'add' } },
      }),
    });
    assert.equal(sent.status, 201);
    const runId = (await sent.json()).run_id;
    let run: any;
    for (let attempt = 0; attempt < 40; attempt++) {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${runId}`, {
        headers: { 'X-Actor-ID': 'usr_platform_admin' },
      });
      run = (await res.json()).data;
      const calc = run?.tool_calls?.find((tool: any) => tool.tool_id === 'fake_calculator');
      if (calc && calc.status !== 'PENDING' && calc.status !== 'RUNNING') break;
      await new Promise(r => setTimeout(r, 100));
    }
    const calc = run.tool_calls.find((tool: any) => tool.tool_id === 'fake_calculator');
    assert.equal(calc.status, 'COMPLETED');
    assert.match(calc.result_summary, /"result":12/);
    assert.equal(calc.status_text, 'Completed through ToolRuntime');
    const notification = run.tool_calls.find((tool: any) => tool.tool_id === 'fake_send_notification');
    assert.equal(notification.status, 'PENDING');
    assert.match(notification.status_text, /Arguments not supplied/);
    assert.equal(notification.result_summary, undefined);
  } finally {
    server.close();
  }
});

test('API /workflows/:id/run fails closed when a TOOL node references an unregistered tool', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Unknown Tool DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 0, y: 0 } },
          { id: 'tool_1', name: 'Ghost Tool', type: 'TOOL', config: { tool_id: 'ghost_tool_without_runtime', args: {} }, position: { x: 200, y: 0 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 400, y: 0 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'tool_1' },
          { id: 'e2', source: 'tool_1', target: 'end_1' },
        ],
      }),
    });
    const createdWf = await created.json();
    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${createdWf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 502);
    const body = await run.json();
    assert.equal(body.data.state, 'FAILED');
    const step = body.data.steps.find((s: any) => s.node_id === 'tool_1');
    assert.equal(step.state, 'FAILED');
    assert.equal(step.output, undefined);
  } finally {
    server.close();
  }
});

test('API /workflows/:id/run refuses to fake-execute unsupported node types', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Unsupported Node DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 0, y: 0 } },
          { id: 'agent_1', name: 'Agent Step', type: 'AGENT', config: {}, position: { x: 200, y: 0 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 400, y: 0 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'agent_1' },
          { id: 'e2', source: 'agent_1', target: 'end_1' },
        ],
      }),
    });
    const createdWf = await created.json();
    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${createdWf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 502);
    const body = await run.json();
    assert.equal(body.data.state, 'FAILED');
    const step = body.data.steps.find((s: any) => s.node_id === 'agent_1');
    assert.equal(step.state, 'FAILED');
    assert.match(step.error, /no implemented executor/);
  } finally {
    server.close();
  }
});

test('workflow HUMAN_APPROVAL pauses with a persisted approval and resumes after plan-hash approval', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Approval Gate DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 0, y: 0 } },
          { id: 'gate_1', name: 'Operator Approval', type: 'HUMAN_APPROVAL', config: { message: 'Approve production change' }, position: { x: 200, y: 0 } },
          { id: 'tool_1', name: 'Compute', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 5, b: 7, operation: 'add' } }, position: { x: 400, y: 0 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 600, y: 0 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'gate_1' },
          { id: 'e2', source: 'gate_1', target: 'tool_1' },
          { id: 'e3', source: 'tool_1', target: 'end_1' },
        ],
      }),
    });
    const createdWf = await created.json();
    const runResp = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${createdWf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(runResp.status, 202);
    const runBody = await runResp.json();
    assert.equal(runBody.data.state, 'WAITING_APPROVAL');
    assert.equal(runBody.approval.tool_id, '__human_gate__');
    assert.equal(runBody.data.steps.find((s: any) => s.node_id === 'tool_1'), undefined);

    const decide = await fetch(`http://127.0.0.1:${port}/api/v1/approvals/${runBody.approval.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ decision: 'APPROVE', plan_hash: runBody.approval.plan_hash }),
    });
    assert.equal(decide.status, 200);

    const runAfter = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${runBody.data.id}`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(runAfter.status, 200);
    const afterBody = await runAfter.json();
    assert.equal(afterBody.data.state, 'SUCCEEDED');
    const toolStep = afterBody.data.steps.find((s: any) => s.node_id === 'tool_1');
    assert.equal(toolStep.state, 'SUCCEEDED');
    assert.equal(toolStep.output.validated_output.result, 12);
  } finally {
    server.close();
  }
});

test('API /workflows/:id/run executes bounded TOOL loop iterations through the tool runtime', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Loop Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          {
            id: 'loop_1', name: 'Add One', type: 'LOOP',
            config: { items: [1, 2, 3], body: { type: 'TOOL', tool_id: 'fake_calculator', args: { a: '{{item}}', b: 1, operation: 'add' } } },
            position: { x: 240, y: 80 },
          },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 440, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'loop_1' },
          { id: 'e2', source: 'loop_1', target: 'end_1' },
        ],
      }),
    });
    assert.equal(created.status, 200);
    const wf = await created.json();
    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 200);
    const payload = await run.json();
    assert.equal(payload.success, true);
    const loopStep = payload.data.steps.find((step: any) => step.node_type === 'LOOP');
    assert.equal(loopStep.state, 'SUCCEEDED');
    assert.equal(loopStep.output.iteration_count, 3);
    assert.deepEqual(loopStep.output.iterations.map((it: any) => it.output.result), [2, 3, 4]);
  } finally {
    server.close();
  }
});

test('API workflow can pause at a second human gate after the first approval instead of failing', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Sequential Gates DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          { id: 'gate_1', name: 'Gate One', type: 'HUMAN_APPROVAL', config: { title: 'First gate' }, position: { x: 200, y: 80 } },
          { id: 'gate_2', name: 'Gate Two', type: 'HUMAN_APPROVAL', config: { title: 'Second gate' }, position: { x: 360, y: 80 } },
          { id: 'tool_1', name: 'Compute', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 7, b: 5, operation: 'add' } }, position: { x: 520, y: 80 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 680, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'gate_1' },
          { id: 'e2', source: 'gate_1', target: 'gate_2' },
          { id: 'e3', source: 'gate_2', target: 'tool_1' },
          { id: 'e4', source: 'tool_1', target: 'end_1' },
        ],
      }),
    });
    assert.equal(created.status, 200);
    const wf = await created.json();
    const runResp = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(runResp.status, 202);
    const first = await runResp.json();
    const runId = first.data.id;
    const firstApproval = first.approval;

    const firstDecision = await fetch(`http://127.0.0.1:${port}/api/v1/approvals/${firstApproval.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ decision: 'APPROVE', plan_hash: firstApproval.plan_hash }),
    });
    assert.equal(firstDecision.status, 200);

    const runAfterFirst = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${runId}`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    const runState = await runAfterFirst.json();
    const runObj = runState.data;
    assert.equal(runObj.state, 'WAITING_APPROVAL');
    assert.equal(runObj.final_output.status, 'WAITING_APPROVAL');
    assert.ok(runObj.final_output.approval_id);

    const secondDecision = await fetch(`http://127.0.0.1:${port}/api/v1/approvals/${runObj.final_output.approval_id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ decision: 'APPROVE', plan_hash: runObj.final_output.plan_hash }),
    });
    assert.equal(secondDecision.status, 200);
    const finalRun = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${runId}`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    const finalState = await finalRun.json();
    assert.equal(finalState.data.state, 'SUCCEEDED');
    const toolStep = finalState.data.steps.find((step: any) => step.node_type === 'TOOL');
    assert.equal(toolStep.output.validated_output.result, 12);
  } finally {
    server.close();
  }
});

test('API workflow executes configured compensation for successful nodes after a later node fails', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Compensation Contract DAG',
        nodes: [
          { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 80 } },
          {
            id: 'tool_1', name: 'Provision', type: 'TOOL',
            config: {
              tool_id: 'fake_calculator', args: { a: 2, b: 3, operation: 'add' },
              compensate: { tool_id: 'fake_calculator', args: { a: 10, b: 20, operation: 'add' } },
            },
            position: { x: 220, y: 80 },
          },
          { id: 'tool_2', name: 'Broken', type: 'TOOL', config: { tool_id: 'tool_does_not_exist' }, position: { x: 400, y: 80 } },
          { id: 'end_1', name: 'Done', type: 'END', config: {}, position: { x: 580, y: 80 } },
        ],
        edges: [
          { id: 'e1', source: 'start_1', target: 'tool_1' },
          { id: 'e2', source: 'tool_1', target: 'tool_2' },
          { id: 'e3', source: 'tool_2', target: 'end_1' },
        ],
      }),
    });
    assert.equal(created.status, 200);
    const wf = await created.json();
    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wf.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 502);
    const payload = await run.json();
    assert.equal(payload.data.state, 'FAILED');
    const comp = payload.data.steps.find((step: any) => step.node_type === 'COMPENSATION');
    assert.ok(comp, 'compensation step must be recorded');
    assert.equal(comp.state, 'SUCCEEDED');
    assert.equal(comp.output.validated_output.result, 30);
    assert.equal(comp.input.original_step_id, 'st_tool_1_2');
  } finally {
    server.close();
  }
});

test('API workflow executes a nested SUBWORKFLOW as a real child Run', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const create = (body: any) => fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
    body: JSON.stringify(body),
  });
  try {
    const childResp = await create({
      name: 'Child Calculation',
      nodes: [
        { id: 'start_c', name: 'Start', type: 'START', config: {}, position: { x: 20, y: 20 } },
        { id: 'tool_c', name: 'Add', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 21, b: 21, operation: 'add' } }, position: { x: 180, y: 20 } },
        { id: 'end_c', name: 'End', type: 'END', config: {}, position: { x: 340, y: 20 } },
      ],
      edges: [
        { id: 'ec1', source: 'start_c', target: 'tool_c' },
        { id: 'ec2', source: 'tool_c', target: 'end_c' },
      ],
    });
    assert.equal(childResp.status, 200);
    const child = await childResp.json();

    const parentResp = await create({
      name: 'Parent With Subworkflow',
      nodes: [
        { id: 'start_p', name: 'Start', type: 'START', config: {}, position: { x: 20, y: 20 } },
        { id: 'sub_p', name: 'Run Child', type: 'SUBWORKFLOW', config: { workflow_id: child.data.id }, position: { x: 180, y: 20 } },
        { id: 'end_p', name: 'End', type: 'END', config: {}, position: { x: 340, y: 20 } },
      ],
      edges: [
        { id: 'ep1', source: 'start_p', target: 'sub_p' },
        { id: 'ep2', source: 'sub_p', target: 'end_p' },
      ],
    });
    assert.equal(parentResp.status, 200);
    const parent = await parentResp.json();

    const run = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${parent.data.id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'sandbox' }),
    });
    assert.equal(run.status, 200);
    const payload = await run.json();
    assert.equal(payload.data.state, 'SUCCEEDED');
    const subStep = payload.data.steps.find((step: any) => step.node_type === 'SUBWORKFLOW');
    assert.ok(subStep.output.child_run_id);
    assert.equal(subStep.output.child_output.status, 'COMPLETE');

    const childRun = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${subStep.output.child_run_id}`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(childRun.status, 200);
    const childRunJson = await childRun.json();
    assert.equal(childRunJson.data.state, 'SUCCEEDED');
    assert.equal(childRunJson.data.steps.find((step: any) => step.node_type === 'TOOL').output.validated_output.result, 42);
  } finally {
    server.close();
  }
});

test('API signed workflow webhook trigger rejects bad signatures and runs the workflow when valid', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/v1/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Triggered DAG',
        nodes: [
          { id: 'start_t', name: 'Start', type: 'START', config: {}, position: { x: 20, y: 20 } },
          { id: 'tool_t', name: 'Add', type: 'TOOL', config: { tool_id: 'fake_calculator', args: { a: 8, b: 9, operation: 'add' } }, position: { x: 180, y: 20 } },
          { id: 'end_t', name: 'End', type: 'END', config: {}, position: { x: 340, y: 20 } },
        ],
        edges: [
          { id: 'et1', source: 'start_t', target: 'tool_t' },
          { id: 'et2', source: 'tool_t', target: 'end_t' },
        ],
      }),
    });
    const wf = await created.json();
    const trgResp = await fetch(`http://127.0.0.1:${port}/api/v1/workflows/${wf.data.id}/triggers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ name: 'CI webhook' }),
    });
    assert.equal(trgResp.status, 201);
    const trg = await trgResp.json();
    const secret = trg.data.secret;
    const body = { input_params: { source: 'webhook' } };
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));

    const bad = await fetch(`http://127.0.0.1:${port}/api/v1/workflow-triggers/${trg.data.id}/invoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nova-Timestamp': ts, 'X-Nova-Signature': 'sha256=deadbeef' },
      body: raw,
    });
    assert.equal(bad.status, 401);

    const signature = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    const ok = await fetch(`http://127.0.0.1:${port}/api/v1/workflow-triggers/${trg.data.id}/invoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nova-Timestamp': ts, 'X-Nova-Signature': `sha256=${signature}` },
      body: raw,
    });
    assert.equal(ok.status, 202);
    const payload = await ok.json();
    assert.equal(payload.data.run.state, 'SUCCEEDED');
    assert.equal(payload.data.run.steps.find((step: any) => step.node_type === 'TOOL').output.validated_output.result, 17);
  } finally {
    server.close();
  }
});

test('WeChat mini login fails closed when app credentials are not configured', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  const previousId = process.env.WECHAT_MINI_APP_ID;
  const previousSecret = process.env.WECHAT_MINI_APP_SECRET;
  delete process.env.WECHAT_MINI_APP_ID;
  delete process.env.WECHAT_MINI_APP_SECRET;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/wechat/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'wx-code-test' }),
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error.code, 'WECHAT_MINI_NOT_CONFIGURED');
  } finally {
    if (previousId !== undefined) process.env.WECHAT_MINI_APP_ID = previousId;
    if (previousSecret !== undefined) process.env.WECHAT_MINI_APP_SECRET = previousSecret;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});


test('approval decisions reject expired and already-consumed approvals', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  const baseApproval = {
    run_id: 'run_approval_test',
    step_id: 'st_approval_test',
    target_name: 'Test high risk action',
    tool_id: 'tool_test',
    tenant_id: 'tenant_acme_corp',
    project_id: 'proj_infra_ops',
    risk_level: 'HIGH',
    plan_hash: 'hash_test_1',
    args_summary: {},
    requested_at: new Date().toISOString(),
    requested_by: 'test',
  } as any;
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'demo', password: 'demo1234' }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json()).data.token as string;
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    globalStore.approvals.set('ap_expired_test', {
      ...baseApproval,
      id: 'ap_expired_test',
      status: 'PENDING',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const expired = await fetch(`http://127.0.0.1:${port}/api/v1/approvals/ap_expired_test/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ decision: 'APPROVE', plan_hash: 'hash_test_1' }),
    });
    assert.equal(expired.status, 410);
    assert.equal((await expired.json()).error.code, 'APPROVAL_EXPIRED');

    globalStore.approvals.set('ap_consumed_test', {
      ...baseApproval,
      id: 'ap_consumed_test',
      status: 'APPROVED',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      reviewed_at: new Date().toISOString(),
      reviewed_by: 'test',
      consumed_at: new Date().toISOString(),
    });
    const consumed = await fetch(`http://127.0.0.1:${port}/api/v1/approvals/ap_consumed_test/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ decision: 'APPROVE', plan_hash: 'hash_test_1' }),
    });
    assert.equal(consumed.status, 409);
    assert.equal((await consumed.json()).error.code, 'APPROVAL_ALREADY_CONSUMED');
  } finally {
    globalStore.approvals.delete('ap_expired_test');
    globalStore.approvals.delete('ap_consumed_test');
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('evaluation records persist and can gate agent publishing', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;
  const agentId = 'agent_infra_sentinel';
  const evaluationId = 'eval_gate_test';
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'demo', password: 'demo1234' }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json()).data.token as string;
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const principal = globalStore.getCurrentPrincipal();

    globalStore.evaluations.set(evaluationId, {
      id: evaluationId,
      agent_id: agentId,
      agent_name: 'Infra Sentinel',
      tenant_id: 'tenant_acme_corp',
      project_id: principal.active_project_id,
      version: 'v1.0.0',
      passed: false,
      total: 1,
      passed_cases: 0,
      failed_cases: 1,
      pass_rate: 0,
      average_latency_ms: 10,
      gate_reason: 'forced failure',
      cases: [],
      created_at: new Date().toISOString(),
      created_by: 'test',
      trace_id: 'tr_eval_gate_test',
    });

    const anonymous = await fetch(`http://127.0.0.1:${port}/api/v1/agents/${agentId}/evaluations`);
    assert.equal(anonymous.status, 401);

    const list = await fetch(`http://127.0.0.1:${port}/api/v1/agents/${agentId}/evaluations`, { headers: authHeaders });
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.ok(body.data.some((entry: any) => entry.id === evaluationId));

    const publish = await fetch(`http://127.0.0.1:${port}/api/v1/agents/${agentId}/publish`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ require_evaluation_gate: true }),
    });
    assert.equal(publish.status, 409);
    assert.equal((await publish.json()).error.code, 'EVALUATION_GATE_FAILED');
  } finally {
    globalStore.evaluations.delete(evaluationId);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
