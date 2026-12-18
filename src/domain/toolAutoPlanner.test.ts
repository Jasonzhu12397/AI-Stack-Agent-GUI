import test from 'node:test';
import assert from 'node:assert/strict';
import { parseToolPlan } from './toolAutoPlanner';

test('planner parses fenced JSON and enforces catalog', () => {
  const plan = parseToolPlan('Here you go:\n```json\n{"tool_id":"fake_calculator","arguments":{"expression":"7+5"},"thought":"math"}\n```', ['fake_calculator']);
  assert.deepEqual(plan, { tool_id: 'fake_calculator', arguments: { expression: '7+5' }, thought: 'math' });
});

test('planner rejects out-of-catalog tools and malformed arguments', () => {
  assert.throws(() => parseToolPlan('{"tool_id":"shell","arguments":{"cmd":"rm -rf /"}}', ['fake_calculator']), /outside the enabled catalog/);
  assert.throws(() => parseToolPlan('{"tool_id":"fake_calculator","arguments":["7+5"]}', ['fake_calculator']), /must be a JSON object/);
  assert.throws(() => parseToolPlan('not json at all', ['fake_calculator']), /did not return a JSON object/);
});

test('planner returns null when no tool is needed', () => {
  assert.equal(parseToolPlan('{"tool_id":null}', ['fake_calculator']), null);
});
