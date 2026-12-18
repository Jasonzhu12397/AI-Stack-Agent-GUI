import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentEvaluation } from './agentEvaluation';

test('evaluation enforces assertions and pass-rate gate', async () => {
  const result = await runAgentEvaluation({
    cases: [
      { case_id: 'c1', input: 'say metal3', expected_contains: ['metal3'], forbidden_contains: ['SANDBOX_OK'] },
      { case_id: 'c2', input: 'bad answer', expected_contains: ['metal3'] },
    ],
    execute: async (testCase) => ({
      text: testCase.case_id === 'c1' ? 'metal3 healthy' : 'unrelated answer',
      duration_ms: 5,
    }),
  });
  assert.equal(result.total, 2);
  assert.equal(result.passed_cases, 1);
  assert.equal(result.pass_rate, 0.5);
  assert.equal(result.passed, false);
  assert.match(result.gate_reason || '', /below required 1/);
});

test('empty case set cannot pass', async () => {
  const result = await runAgentEvaluation({ cases: [], execute: async () => ({ text: '', duration_ms: 0 }) });
  assert.equal(result.passed, false);
  assert.equal(result.gate_reason, 'NO_EVAL_CASES');
});

test('forbidden phrases and structured JSON subsets are checked', async () => {
  const result = await runAgentEvaluation({
    cases: [
      {
        case_id: 'json_case',
        input: 'return plan',
        expected_json: { status: 'OK', nested: { count: 2 } },
        forbidden_contains: ['SIMULATION_ONLY'],
      },
    ],
    execute: async () => ({
      text: '{"status":"OK","nested":{"count":2}}',
      json: { status: 'OK', nested: { count: 2, extra: true } },
      duration_ms: 3,
    }),
  });
  assert.equal(result.passed, true);
  assert.equal(result.cases[0].passed, true);
});

test('a thrown invocation is a failed case, not a pass', async () => {
  const result = await runAgentEvaluation({
    cases: [{ case_id: 'c1', input: 'x', expected_contains: ['x'] }],
    execute: async () => {
      throw new Error('MODEL_TIMEOUT');
    },
  });
  assert.equal(result.passed, false);
  assert.equal(result.cases[0].passed, false);
  assert.match(result.cases[0].error || '', /MODEL_TIMEOUT/);
});

test('evaluation respects a configurable minimum pass rate', async () => {
  const result = await runAgentEvaluation({
    cases: [
      { case_id: 'c1', input: 'x', expected_contains: ['x'] },
      { case_id: 'c2', input: 'y', expected_contains: ['y'] },
    ],
    min_pass_rate: 0.5,
    execute: async (testCase) => ({ text: testCase.input, duration_ms: 1 }),
  });
  assert.equal(result.passed, true);
});
