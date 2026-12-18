import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PolicyEngine } from './policyEngine';
import { ToolRuntime } from './toolRuntime';
import { ToolCall, ToolDefinition } from '../contracts/types';

const calculator: ToolDefinition = {
  id: 'fake_calculator', name: 'Calculator', version: '1.0.0', description: '',
  category: 'SYSTEM', input_schema: { required: ['a', 'b'] }, output_schema: {}, permissions: [],
  risk: 'LOW', idempotency_mode: 'KEYED', timeout_ms: 1000,
  retry_policy: { max_retries: 0, backoff_ms: 0 },
} as unknown as ToolDefinition;

const cloudDeploy: ToolDefinition = {
  ...calculator, id: 'fake_cloud_deploy', name: 'Cloud Deploy', risk: 'HIGH', input_schema: { required: [] },
} as unknown as ToolDefinition;

function call(toolId: string, args: Record<string, any>): ToolCall {
  return {
    tool_id: toolId, version: '1.0.0', args, tenant_id: 't', project_id: 'p',
    run_id: 'r', step_id: 's', trace_id: 'tr',
  } as ToolCall;
}

test('plan hash is real SHA-256 over canonical arguments', () => {
  const canonical = PolicyEngine.canonicalize({
    tool_id: 'fake_cloud_deploy',
    args: { cluster: 'prod-cluster', replicas: 3 },
    target: 'DEFAULT_TARGET',
  });
  const expected = `sha256_${createHash('sha256').update(canonical).digest('hex')}`;
  assert.equal(PolicyEngine.computePlanHash('fake_cloud_deploy', { replicas: 3, cluster: 'prod-cluster' }), expected);
  assert.match(expected, /^sha256_[0-9a-f]{64}$/);
});

test('tool runtime computes real calculator output', async () => {
  const result = await ToolRuntime.execute(call('fake_calculator', { a: 42, b: 8, operation: 'add' }), calculator);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.validated_output.result, 50);
});

test('simulation-only adapters never report success', async () => {
  const result = await ToolRuntime.execute(call('fake_cloud_deploy', { cluster: 'prod' }), cloudDeploy);
  assert.equal(result.status, 'ERROR');
  assert.match(result.sanitized_error || '', /SIMULATION_ONLY/);
});

test('unknown tools fail closed instead of pretending', async () => {
  const result = await ToolRuntime.execute(call('unregistered_tool', {}), { ...calculator, id: 'unregistered_tool', input_schema: { required: [] } } as ToolDefinition);
  assert.equal(result.status, 'ERROR');
  assert.match(result.sanitized_error || '', /TOOL_NOT_EXECUTABLE/);
});
