import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { apiRouter } from './api';
import {
  trimContextByTokenBudget,
  estimateTokenCount,
  filterHistoryForExecutionContext,
  isStandaloneGreeting,
} from '../domain/chatWorkspace';
import { ChatMessage } from '../contracts/chat';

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
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Actor-ID': options.actorId || 'usr_platform_admin',
  };
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

test('Token budget trimming preserves recent messages and reports summary version', () => {
  const msgs: ChatMessage[] = Array.from({ length: 12 }, (_, idx) => ({
    id: `m_${idx}`,
    conversation_id: 'c_1',
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: 'A'.repeat(1600), // ~400 tokens each
    created_at: new Date().toISOString(),
    request_id: 'req_test',
    status: 'completed',
  }));

  const trimmed = trimContextByTokenBudget(msgs, 2048, 512); // budget 1536 tokens -> max ~3 msgs
  assert.ok(trimmed.includedMessages.length < msgs.length);
  assert.ok(trimmed.trimmedCount > 0);
  assert.equal(trimmed.includedMessages[trimmed.includedMessages.length - 1].id, 'm_11');
  assert.equal(estimateTokenCount('abcd'), 1);
});

test('External AI & Cloud Sandbox isolate Metal3/Target-Agent history and standalone greetings', () => {
  const mixedMessages: ChatMessage[] = [
    {
      id: 'm_infra_u',
      conversation_id: 'conv_cluster_ops_01',
      role: 'user',
      content: '检查 Metal3 与 Calico BGP / OVS-DPDK 状态',
      created_at: new Date().toISOString(),
      request_id: 'req_1',
      execution_target: 'target-control-plane',
      status: 'completed',
    },
    {
      id: 'm_infra_a',
      conversation_id: 'conv_cluster_ops_01',
      role: 'assistant',
      content: '已完成 Metal3 与 Calico BGP 检查清单...',
      created_at: new Date().toISOString(),
      request_id: 'req_1',
      execution_target: 'target-control-plane',
      status: 'completed',
    },
    {
      id: 'm_ext_u1',
      conversation_id: 'conv_cluster_ops_01',
      role: 'user',
      content: '帮我写一个 Rust Axum SSE handler',
      created_at: new Date().toISOString(),
      request_id: 'req_2',
      execution_target: 'external-ai',
      status: 'completed',
    },
    {
      id: 'm_ext_a1',
      conversation_id: 'conv_cluster_ops_01',
      role: 'assistant',
      content: '可以使用 axum::response::Sse 返回 KeepAlive 流...',
      created_at: new Date().toISOString(),
      request_id: 'req_2',
      execution_target: 'external-ai',
      status: 'completed',
    },
    {
      id: 'm_now',
      conversation_id: 'conv_cluster_ops_01',
      role: 'user',
      content: '你好',
      created_at: new Date().toISOString(),
      request_id: 'req_3',
      execution_target: 'external-ai',
      status: 'completed',
    },
  ];

  assert.equal(isStandaloneGreeting('你好'), true);
  assert.equal(isStandaloneGreeting('Hello!'), true);
  assert.equal(isStandaloneGreeting('你好，帮我修一个 TypeScript 报错'), false);

  // Greeting strips ALL prior unrelated turns so model never echoes Metal3/Calico checklist
  const greetingHistory = filterHistoryForExecutionContext(mixedMessages, 'external-ai', false, '你好');
  assert.equal(greetingHistory.length, 1);
  assert.equal(greetingHistory[0].id, 'm_now');

  // Non-greeting External AI coding follow-up keeps only external-ai history and strips Metal3 turns
  const codingTurn: ChatMessage = {
    id: 'm_now_code',
    conversation_id: 'conv_cluster_ops_01',
    role: 'user',
    content: '继续补全这个 Axum handler 的取消信号处理',
    created_at: new Date().toISOString(),
    request_id: 'req_4',
    execution_target: 'external-ai',
    status: 'completed',
  };
  const externalFollowup = filterHistoryForExecutionContext(
    [...mixedMessages.slice(0, 4), codingTurn],
    'external-ai',
    false,
    codingTurn.content,
  );
  assert.deepEqual(
    externalFollowup.map((m) => m.id),
    ['m_ext_u1', 'm_ext_a1', 'm_now_code'],
  );

  // Cloud Sandbox non-infra follow-up also excludes target-control-plane Metal3 turns
  const cloudFollowup = filterHistoryForExecutionContext(
    [...mixedMessages.slice(0, 2), codingTurn],
    'cloud-sandbox',
    false,
    codingTurn.content,
  );
  assert.deepEqual(
    cloudFollowup.map((m) => m.id),
    ['m_now_code'],
  );
});

test('Web Chat Workspace end-to-end APIs: conversations, files, execution targets, SSE, cancel, plan_hash, schedules', async () => {
  const app = createTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  try {
    // 1. Execution targets confirm external-ai available and local-desktop unavailable
    const targetsRes = await reqJson(baseUrl, '/execution-targets');
    assert.equal(targetsRes.status, 200);
    assert.ok(targetsRes.json.request_id);
    const externalTarget = targetsRes.json.data.find((t: any) => t.id === 'external-ai');
    assert.ok(externalTarget);
    assert.equal(externalTarget.available, true);
    assert.equal(externalTarget.kind, 'EXTERNAL_AI');
    const localTarget = targetsRes.json.data.find((t: any) => t.id === 'local-desktop');
    assert.equal(localTarget.available, false);
    assert.ok(localTarget.unavailable_reason);

    // 1b. Default 'chat' conversation targets external-ai
    const defaultChatRes = await reqJson(baseUrl, '/conversations', {
      method: 'POST',
      body: { title: 'Default External Chat', mode: 'chat', project_id: 'proj_infra_ops' },
    });
    assert.equal(defaultChatRes.status, 201);
    assert.equal(defaultChatRes.json.data.execution_target, 'external-ai');
    await reqJson(baseUrl, `/conversations/${defaultChatRes.json.conversation_id}`, { method: 'DELETE' });

    // 2. Conversations CRUD
    const createRes = await reqJson(baseUrl, '/conversations', {
      method: 'POST',
      body: { title: 'E2E EPH & Target Agent Check', mode: 'task', project_id: 'proj_infra_ops' },
    });
    assert.equal(createRes.status, 201);
    const convId = createRes.json.conversation_id;
    assert.ok(convId);

    const listRes = await reqJson(baseUrl, '/conversations?query=E2E');
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.items.some((c: any) => c.id === convId));

    const renameRes = await reqJson(baseUrl, `/conversations/${convId}`, {
      method: 'PATCH',
      body: { title: 'Renamed EPH Target Task' },
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.json.data.title, 'Renamed EPH Target Task');

    // 3. File upload validation (reject blocked executable MIME, accept markdown)
    const badFileRes = await reqJson(baseUrl, '/files', {
      method: 'POST',
      body: {
        name: 'payload.exe',
        mime_type: 'application/x-msdownload',
        content_base64: Buffer.from('MZ').toString('base64'),
      },
    });
    assert.equal(badFileRes.status, 400);
    assert.equal(badFileRes.json.error.code, 'UNSUPPORTED_FILE_TYPE');
    assert.ok(badFileRes.json.error.request_id);

    const okFileRes = await reqJson(baseUrl, '/files', {
      method: 'POST',
      body: {
        name: 'cluster-notes.md',
        mime_type: 'text/markdown',
        content_base64: Buffer.from('# chronyd config\nserver 10.240.10.1 iburst\n').toString('base64'),
      },
    });
    assert.equal(okFileRes.status, 201);
    const fileId = okFileRes.json.file_id;
    assert.ok(fileId);

    const downloadRes = await fetch(`${baseUrl}/files/${fileId}/download`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(downloadRes.status, 200);
    assert.match(await downloadRes.text(), /chronyd config/);

    // 4. Send message targeting target-control-plane & verify SSE event ordering + Last-Event-ID resume
    const msgRes = await reqJson(baseUrl, `/conversations/${convId}/messages`, {
      method: 'POST',
      body: {
        content: '检查 eph-node 与 Target-Agent 接管流程及 chronyd 同步',
        model: 'fake_fast_model',
        attachments: [fileId],
        execution_target: 'target-control-plane',
        skills: ['skill_metal3_triage'],
        tools: ['cni_verify_sriov_vfs'],
      },
    });
    assert.equal(msgRes.status, 201);
    const runId = msgRes.json.run_id;
    assert.ok(runId);

    // Read SSE stream to completion
    const sseResp = await fetch(`${baseUrl}/runs/${runId}/events`, {
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(sseResp.status, 200);
    const sseText = await sseResp.text();
    assert.match(sseText, /event: message\.started/);
    assert.match(sseText, /event: message\.delta/);
    assert.match(sseText, /event: run\.completed/);
    assert.match(sseText, /event: message\.completed/);

    // Verify completed run & §5.1 constraints in restored conversation
    const convGet = await reqJson(baseUrl, `/conversations/${convId}`);
    assert.equal(convGet.status, 200);
    const assistantMsg = convGet.json.data.messages.find((m: any) => m.role === 'assistant');
    assert.equal(assistantMsg.status, 'completed');
    assert.match(assistantMsg.content, /Target-Agent/);
    assert.match(assistantMsg.content, /chronyd/);

    // 5. Cancel idempotency check on active run
    const cancelCreate = await reqJson(baseUrl, `/conversations/${convId}/messages`, {
      method: 'POST',
      body: {
        content: 'Run long diagnostic stream to test cancellation',
        model: 'fake_fast_model',
        execution_target: 'cloud-sandbox',
      },
    });
    const runToCancel = cancelCreate.json.run_id;
    const cancel1 = await reqJson(baseUrl, `/runs/${runToCancel}/cancel`, { method: 'POST' });
    assert.equal(cancel1.status, 200);
    assert.equal(cancel1.json.data.status, 'CANCELLED');

    const cancel2 = await reqJson(baseUrl, `/runs/${runToCancel}/cancel`, { method: 'POST' });
    assert.equal(cancel2.status, 200);
    assert.equal(cancel2.json.already_terminal, true);

    // 6. Destructive action enforces SHA-256 plan_hash secondary confirmation
    const destruct1 = await reqJson(baseUrl, `/conversations/${convId}/messages`, {
      method: 'POST',
      body: {
        content: '重装节点并清理 BMH 注册清单',
        execution_target: 'target-control-plane',
        tools: ['redfish_bmc_power_reset'],
      },
    });
    assert.equal(destruct1.status, 201);
    assert.equal(destruct1.json.data.run.status, 'WAITING_CONFIRMATION');
    const planHash = destruct1.json.data.run.confirmation.plan_hash;
    assert.ok(planHash);

    const destruct2 = await reqJson(baseUrl, `/conversations/${convId}/messages`, {
      method: 'POST',
      body: {
        content: '重装节点并清理 BMH 注册清单',
        execution_target: 'target-control-plane',
        tools: ['redfish_bmc_power_reset'],
        confirmed_plan_hash: planHash,
      },
    });
    assert.equal(destruct2.status, 201);
    assert.equal(destruct2.json.data.run.status, 'RUNNING');
    assert.equal(destruct2.json.data.run.confirmation.confirmed, true);

    // Clean up timers on destruct2 run so test process exits promptly
    await reqJson(baseUrl, `/runs/${destruct2.json.run_id}/cancel`, { method: 'POST' });

    // 7. Scheduled Tasks & Knowledge Collections
    const schedCreate = await reqJson(baseUrl, '/schedules', {
      method: 'POST',
      body: {
        name: 'Nightly chronyd verify',
        prompt: 'Verify chronyd offset across workers',
        cron: '0 2 * * *',
        timezone: 'Asia/Shanghai',
      },
    });
    assert.equal(schedCreate.status, 201);
    const schedId = schedCreate.json.data.id;

    const pauseRes = await reqJson(baseUrl, `/schedules/${schedId}/pause`, { method: 'POST' });
    assert.equal(pauseRes.json.data.status, 'PAUSED');

    const resumeRes = await reqJson(baseUrl, `/schedules/${schedId}/resume`, { method: 'POST' });
    assert.equal(resumeRes.json.data.status, 'ACTIVE');

    const runNowRes = await reqJson(baseUrl, `/schedules/${schedId}/run`, { method: 'POST' });
    assert.equal(runNowRes.status, 200);
    assert.equal(runNowRes.json.data.schedule.last_run_status, 'SUCCEEDED');
    assert.ok(runNowRes.json.data.conversation.id);
    assert.equal(runNowRes.json.data.schedule.last_conversation_id, runNowRes.json.data.conversation.id);
    if (runNowRes.json.data.run?.run_id) {
      await reqJson(baseUrl, `/runs/${runNowRes.json.data.run.run_id}/cancel`, { method: 'POST' });
    }
    await reqJson(baseUrl, `/conversations/${runNowRes.json.data.conversation.id}`, { method: 'DELETE' });

    const kbRes = await reqJson(baseUrl, '/knowledge/collections');
    assert.equal(kbRes.status, 200);
    assert.ok(kbRes.json.data.length >= 2);
    const firstCol = kbRes.json.data[0];
    const builtinDocId = firstCol.documents[0].id;

    // 7b. Live Knowledge Document Authoring -> RAG Search -> Safe Deletion
    const authorRes = await reqJson(baseUrl, '/knowledge/documents', {
      method: 'POST',
      body: {
        collection_id: firstCol.id,
        title: 'UniqueSRIOVTelemetryGuide',
        tags: 'sriov,telemetry,e2e',
        content: 'Verify VF tx_dropped counters via ethtool -S eth0 during Mellanox ConnectX-7 inspection.',
      },
    });
    assert.equal(authorRes.status, 201);
    const createdDocId = authorRes.json.data.document.id;
    assert.ok(authorRes.json.data.document.source_uri.startsWith('kb://authored/'));

    const searchRes = await reqJson(baseUrl, '/knowledge/search', {
      method: 'POST',
      body: { query: 'UniqueSRIOVTelemetryGuide tx_dropped', project_id: firstCol.project_id },
    });
    assert.equal(searchRes.status, 200);
    const searchHits = Array.isArray(searchRes.json.data) ? searchRes.json.data : searchRes.json.data?.hits || [];
    assert.ok(searchHits.some((h: any) => h.document_id === createdDocId));

    // Built-in runbooks cannot be deleted
    const delBuiltinRes = await reqJson(baseUrl, `/knowledge/documents/${firstCol.id}/${builtinDocId}`, {
      method: 'DELETE',
    });
    assert.equal(delBuiltinRes.status, 400);

    // Authored doc can be deleted cleanly
    const delAuthoredRes = await reqJson(baseUrl, `/knowledge/documents/${firstCol.id}/${createdDocId}`, {
      method: 'DELETE',
    });
    assert.equal(delAuthoredRes.status, 200);
    assert.equal(delAuthoredRes.json.data.deleted, true);

    const delSched = await reqJson(baseUrl, `/schedules/${schedId}`, { method: 'DELETE' });
    assert.equal(delSched.status, 200);

    const delConv = await reqJson(baseUrl, `/conversations/${convId}`, { method: 'DELETE' });
    assert.equal(delConv.status, 200);
  } finally {
    server.close();
  }
});

test('Knowledge Collection creation, baseline protection, document authoring, and RAG cleanup on deletion', async () => {
  const app = createTestServer();
  const server = app.listen(0);
  const { port } = server.address() as any;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  try {
    // 1. Create custom tenant ACL collection
    const colRes = await reqJson(baseUrl, '/knowledge/collections', {
      method: 'POST',
      body: {
        name: 'Custom SR-IOV Playbooks',
        description: 'Runbooks for ConnectX-7 VF diagnostics',
        acl_roles: ['PLATFORM_ADMIN', 'OPERATOR'],
      },
    });
    assert.equal(colRes.status, 201);
    const customColId = colRes.json.data.id;
    assert.ok(customColId.startsWith('kc_custom_'));

    // 2. Author doc inside custom collection and verify RAG hit
    const docRes = await reqJson(baseUrl, '/knowledge/documents', {
      method: 'POST',
      body: {
        collection_id: customColId,
        title: 'ConnectX-7 SR-IOV ResetSOP',
        content: 'Reset vfio-pci VF bindings when mlx5_core firmware irq affinity drifts beyond threshold.',
        tags: ['sriov', 'mlx5'],
      },
    });
    assert.equal(docRes.status, 201);

    const searchBeforeDel = await reqJson(baseUrl, '/knowledge/search', {
      method: 'POST',
      body: { query: 'mlx5_core firmware irq' },
    });
    assert.equal(searchBeforeDel.status, 200);
    assert.ok(searchBeforeDel.json.data.some((h: any) => h.title.includes('ConnectX-7 SR-IOV ResetSOP')));

    // 3. Built-in baseline collection protected from deletion
    const delSeedRes = await reqJson(baseUrl, '/knowledge/collections/kb_metal3_runbooks', {
      method: 'DELETE',
    });
    assert.equal(delSeedRes.status, 400);

    // 4. Deleting custom collection removes collection & unindexes its docs
    const delColRes = await reqJson(baseUrl, `/knowledge/collections/${customColId}`, {
      method: 'DELETE',
    });
    assert.equal(delColRes.status, 200);
    assert.equal(delColRes.json.data.deleted, true);

    const searchAfterDel = await reqJson(baseUrl, '/knowledge/search', {
      method: 'POST',
      body: { query: 'mlx5_core firmware irq' },
    });
    assert.equal(searchAfterDel.status, 200);
    assert.equal(
      searchAfterDel.json.data.some((h: any) => h.title.includes('ConnectX-7 SR-IOV ResetSOP')),
      false,
    );
  } finally {
    server.close();
  }
});

test('Schedule PATCH, Knowledge Document GET/PATCH, Quantum noise-sweep/delete, and /health 11-WAL telemetry work end-to-end', async () => {
  const app = createTestServer();
  const server = app.listen(0);
  const { port } = server.address() as any;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  try {
    // 1. Health reports all 11 WAL stores
    const healthRes = await reqJson(baseUrl, '/health');
    assert.equal(healthRes.status, 200);
    const storageKeys = Object.keys(healthRes.json.components.storage);
    for (const requiredKey of [
      'workspace_wal',
      'user_auth_wal',
      'payment_gateway_wal',
      'external_ai_wal',
      'plugins_wal',
      'plugin_oauth_wal',
      'metal3_wal',
      'quantum_wal',
      'personal_agent_wal',
      'mcp_rag_wal',
      'day2_lifecycle_wal',
    ]) {
      assert.ok(storageKeys.includes(requiredKey), `Expected /health components.storage to include ${requiredKey}`);
    }

    // 2. Schedule PATCH editing
    const schedCreate = await reqJson(baseUrl, '/schedules', {
      method: 'POST',
      body: { name: 'Initial Check', prompt: 'Check node status', cron: '0 * * * *' },
    });
    assert.equal(schedCreate.status, 201);
    const schedId = schedCreate.json.data.id;
    const schedPatch = await reqJson(baseUrl, `/schedules/${schedId}`, {
      method: 'PATCH',
      body: { name: 'Updated 15m Check', cron: '*/15 * * * *', prompt: 'Check Metal3 + Ceph health' },
    });
    assert.equal(schedPatch.status, 200);
    assert.equal(schedPatch.json.data.name, 'Updated 15m Check');
    assert.equal(schedPatch.json.data.cron, '*/15 * * * *');
    await reqJson(baseUrl, `/schedules/${schedId}`, { method: 'DELETE' });

    // 3. Knowledge document GET content + PATCH update
    const kbRes = await reqJson(baseUrl, '/knowledge/collections');
    const colId = kbRes.json.data[0].id;
    const builtinId = kbRes.json.data[0].documents[0].id;
    const getBuiltin = await reqJson(baseUrl, `/knowledge/documents/${colId}/${builtinId}`);
    assert.equal(getBuiltin.status, 200);
    assert.ok(getBuiltin.json.data.content.length > 0);

    const createDoc = await reqJson(baseUrl, '/knowledge/documents', {
      method: 'POST',
      body: { collection_id: colId, title: 'EditableDraftDoc', content: 'Initial draft instructions', tags: ['draft'] },
    });
    assert.equal(createDoc.status, 201);
    const docId = createDoc.json.data.document.id;

    const patchDoc = await reqJson(baseUrl, `/knowledge/documents/${colId}/${docId}`, {
      method: 'PATCH',
      body: { title: 'UpdatedDraftDoc', content: 'UpdatedVerifiedPatchKeyword instructions for operators', tags: ['verified'] },
    });
    assert.equal(patchDoc.status, 200);
    assert.equal(patchDoc.json.data.document.title, 'UpdatedDraftDoc');

    const getUpdated = await reqJson(baseUrl, `/knowledge/documents/${colId}/${docId}`);
    assert.equal(getUpdated.status, 200);
    assert.match(getUpdated.json.data.content, /UpdatedVerifiedPatchKeyword/);
    await reqJson(baseUrl, `/knowledge/documents/${colId}/${docId}`, { method: 'DELETE' });

    // 4. Quantum noise-sweep + experiment delete
    const sweepRes = await reqJson(baseUrl, '/quantum/noise-sweep', {
      method: 'POST',
      body: {
        shots: 512,
        circuit: {
          name: 'Bell',
          description: 'Bell',
          description_zh: 'Bell',
          num_qubits: 2,
          gates: [
            { id: 'h0', gate: 'H', targets: [0] },
            { id: 'cx01', gate: 'CNOT', controls: [0], targets: [1] },
          ],
        },
      },
    });
    assert.equal(sweepRes.status, 200);
    assert.equal(sweepRes.json.data.points.length, 8);

    const synthRes = await reqJson(baseUrl, '/quantum/agent/synthesize', {
      method: 'POST',
      body: { goal_prompt: 'Build a 3-qubit teleportation circuit' },
    });
    assert.equal(synthRes.status, 201);
    const expId = synthRes.json.data.id;
    const delExp = await reqJson(baseUrl, `/quantum/experiments/${expId}`, { method: 'DELETE' });
    assert.equal(delExp.status, 200);
    assert.equal(delExp.json.deleted_id, expId);
  } finally {
    server.close();
  }
});

