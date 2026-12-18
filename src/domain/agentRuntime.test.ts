import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutonomousAgentLoop } from './agentRuntime';

test('loop executes multiple tools and only finishes with verified success', async () => {
  const calls: string[] = [];
  const result = await runAutonomousAgentLoop({
    goal: 'inspect then fix',
    maxSteps: 3,
    decide: async (state) => {
      if (state.observations.length === 0) {
        return { action: 'tool', tool_id: 'inspect', arguments: { target: 'node-1' } };
      }
      if (state.observations.length === 1) {
        return { action: 'tool', tool_id: 'fix', arguments: { target: 'node-1' } };
      }
      return { action: 'finish', summary: 'node healthy' };
    },
    executeTool: async (toolId) => {
      calls.push(toolId);
      return { status: 'SUCCESS', output: { tool: toolId }, duration_ms: 5 };
    },
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(calls, ['inspect', 'fix']);
  assert.equal(result.observations.length, 2);
  assert.equal(result.final_summary, 'node healthy');
});

test('a failed last action cannot be reported as finished', async () => {
  const result = await runAutonomousAgentLoop({
    goal: 'repair',
    maxSteps: 2,
    decide: async (state) => {
      if (state.observations.length === 0) return { action: 'tool', tool_id: 'repair' };
      return { action: 'finish', summary: 'done' };
    },
    executeTool: async () => ({ status: 'ERROR', error: 'node unreachable', duration_ms: 4 }),
  });
  assert.equal(result.status, 'FAILED');
  assert.match(result.error || '', /COMPLETION_REJECTED/);
});

test('reflection observes the failure and can switch strategy', async () => {
  const seenErrors: string[] = [];
  let toolAttempt = 0;
  const result = await runAutonomousAgentLoop({
    goal: 'restart service',
    maxSteps: 3,
    decide: async (state) => {
      if (state.observations.some(observation => observation.status === 'SUCCESS')) {
        return { action: 'finish', summary: 'service restarted' };
      }
      if (state.last_error) {
        // Retry with a different tool after seeing the observation.
        return { action: 'tool', tool_id: 'fallback_restart' };
      }
      return { action: 'tool', tool_id: 'primary_restart' };
    },
    executeTool: async (toolId) => {
      toolAttempt++;
      if (toolId === 'primary_restart') {
        return { status: 'ERROR', error: 'permission denied', duration_ms: 3 };
      }
      return { status: 'SUCCESS', output: { restarted: true }, duration_ms: 6 };
    },
    reflect: async (_state, observation) => {
      seenErrors.push(String(observation.error));
    },
    verifyCompletion: async () => true,
  });
  assert.deepEqual(seenErrors, ['permission denied']);
  assert.equal(toolAttempt, 2);
  assert.equal(result.status, 'SUCCEEDED');
});

test('waiting for approval stops the loop without executing further tools', async () => {
  const result = await runAutonomousAgentLoop({
    goal: 'dangerous change',
    maxSteps: 2,
    decide: async () => ({ action: 'tool', tool_id: 'danger' }),
    executeTool: async () => ({ status: 'WAITING_APPROVAL', approval_id: 'appr_1', duration_ms: 1 }),
  });
  assert.equal(result.status, 'WAITING_APPROVAL');
  assert.equal(result.observations.length, 1);
});

test('step limit is enforced instead of looping forever', async () => {
  const result = await runAutonomousAgentLoop({
    goal: 'loop',
    maxSteps: 2,
    decide: async () => ({ action: 'tool', tool_id: 'noop' }),
    executeTool: async () => ({ status: 'SUCCESS', output: {}, duration_ms: 1 }),
  });
  assert.equal(result.status, 'STEP_LIMIT_EXCEEDED');
  assert.equal(result.observations.length, 2);
});
