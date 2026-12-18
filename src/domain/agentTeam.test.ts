import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentTeam } from './agentTeam';

test('team delegates in parallel and aggregates shared outputs', async () => {
  let active = 0;
  let peak = 0;
  const result = await runAgentTeam({
    lead_agent_id: 'lead',
    goal: 'inspect cluster',
    assignments: ['network', 'k8s', 'storage'].map(role => ({
      assignment_id: `assign_${role}`,
      agent_id: `${role}_agent`,
      role,
      task: `check ${role}`,
    })),
    concurrency: 3,
    delegate: async (assignment) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 25));
      active--;
      return {
        assignment_id: assignment.assignment_id,
        agent_id: assignment.agent_id,
        role: assignment.role,
        status: 'SUCCEEDED',
        output: { role: assignment.role, healthy: true },
        duration_ms: 25,
      };
    },
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(peak, 3);
  assert.equal(result.results.length, 3);
  assert.deepEqual(Object.keys(result.shared_state.outputs).sort(), ['assign_k8s', 'assign_network', 'assign_storage']);
});

test('a failed member fails the whole team and keeps failure details', async () => {
  const result = await runAgentTeam({
    lead_agent_id: 'lead',
    goal: 'repair',
    assignments: [
      { assignment_id: 'a1', agent_id: 'good', role: 'network', task: 'inspect' },
      { assignment_id: 'a2', agent_id: 'bad', role: 'storage', task: 'repair' },
    ],
    delegate: async (assignment) =>
      assignment.agent_id === 'bad'
        ? { ...assignment, status: 'FAILED' as const, error: 'ceph degraded', duration_ms: 3 }
        : { ...assignment, status: 'SUCCEEDED' as const, output: { ok: true }, duration_ms: 3 },
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.shared_state.failures.length, 1);
  assert.match(result.error || '', /a2: ceph degraded/);
});

test('duplicate assignment ids are rejected before any delegation', async () => {
  let delegated = 0;
  const result = await runAgentTeam({
    lead_agent_id: 'lead',
    goal: 'x',
    assignments: [
      { assignment_id: 'dup', agent_id: 'a', role: 'r', task: 't' },
      { assignment_id: 'dup', agent_id: 'b', role: 'r', task: 't' },
    ],
    delegate: async (assignment) => {
      delegated++;
      return { ...assignment, status: 'SUCCEEDED', duration_ms: 1 };
    },
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'DUPLICATE_ASSIGNMENT');
  assert.equal(delegated, 0);
});

test('lead aggregation can reject an all-green team', async () => {
  const result = await runAgentTeam({
    lead_agent_id: 'lead',
    goal: 'verify',
    assignments: [{ assignment_id: 'a1', agent_id: 'a', role: 'r', task: 't' }],
    delegate: async (assignment) => ({ ...assignment, status: 'SUCCEEDED', duration_ms: 1 }),
    aggregate: async () => ({ summary: 'missing evidence', ok: false }),
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'LEAD_AGGREGATION_REJECTED');
});
