import test from 'node:test';
import assert from 'node:assert/strict';
import { SEEDED_MODELS, resolveModelRoute } from './modelRouter';
import { ChatWorkspaceEngine } from './chatWorkspace';
import { Principal } from '../contracts/types';

const TEST_AUTH_CTX = {
  authenticated_at: '2026-12-14T00:00:00.000Z',
  auth_method: 'LOCAL_DEV_IDENTITY' as const,
  ip_address: '127.0.0.1',
  session_id: 'sess_latest_model_test',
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

test('DeepSeek catalog uses current V4.1 Flash and V4 Pro API model IDs', () => {
  const chatModel = SEEDED_MODELS.find((m) => m.id === 'deepseek_chat');
  const proModel = SEEDED_MODELS.find((m) => m.id === 'deepseek_reasoner');

  assert.ok(chatModel);
  assert.ok(proModel);
  assert.equal(chatModel.model_string, 'deepseek-flash');
  assert.equal(chatModel.name, 'DeepSeek V4.1 Flash');
  assert.equal(proModel.model_string, 'deepseek-v4-pro');
  assert.equal(proModel.name, 'DeepSeek V4 Pro');

  assert.equal(SEEDED_MODELS.some((m) => m.model_string === 'deepseek-chat'), false);
  assert.equal(SEEDED_MODELS.some((m) => m.model_string === 'deepseek-reasoner'), false);
});

test('Explicit DeepSeek routing exposes the latest model string and live credential state', () => {
  const decision = resolveModelRoute({
    requestedModelId: 'deepseek_chat',
    executionMode: 'balanced',
    prompt: '解释一下 DSA 稀疏注意力',
    env: { DEEPSEEK_API_KEY: 'sk-test-only' },
  });

  assert.equal(decision.selectedProvider, 'DEEPSEEK');
  assert.equal(decision.selectedModelId, 'deepseek_chat');
  assert.equal(decision.selectedModelString, 'deepseek-flash');
  assert.equal(decision.liveConfigured, true);
});

test('Chat turns without explicitly selected tools never attach tool cards', async () => {
  const ws = new ChatWorkspaceEngine();
  const conv = ws.createConversation(ADMIN_PRINCIPAL, {
    mode: 'chat',
    execution_target: 'external-ai',
  });

  const result = ws.sendMessage(ADMIN_PRINCIPAL, conv.id, {
    content: '你好，只回复 OK',
    model_id: 'fake_fast_model',
    execution_target: 'external-ai',
  });

  assert.ok(result.run);
  await new Promise((resolve) => setTimeout(resolve, 300));

  const detail = ws.getConversation(ADMIN_PRINCIPAL, conv.id);
  assert.ok(detail);
  const assistant = detail.messages.find((m) => m.id === result.assistant_message?.id);
  assert.ok(assistant);
  assert.equal(assistant.status, 'completed');
  assert.equal(assistant.run_details?.tool_calls.length, 0);
  assert.equal((assistant.skills_used || []).length, 0);
});
