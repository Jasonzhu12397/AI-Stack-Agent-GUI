import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCompletionCost } from './modelRouter';
import type { ModelConfig } from '../contracts/types';

const model: ModelConfig = {
  id: 'model_test_paid',
  name: 'Paid Test',
  provider: 'OPENAI',
  provider_label: 'OpenAI',
  model_string: 'paid-test',
  description: 'test',
  configured: true,
  context_window: 8192,
  cost_per_1k_input: 0.01,
  cost_per_1k_output: 0.03,
  capabilities: {
    supports_structured_output: true,
    supports_tools: true,
    supports_vision: false,
    supports_streaming: true,
  },
  is_active: true,
  is_fake: false,
};

test('budget ledger computes cost from actual prompt and completion tokens', () => {
  assert.equal(computeCompletionCost('model_test_paid', 1000, 2000, [model]), 0.07);
});

test('unknown or zero-priced models charge zero, never NaN', () => {
  assert.equal(computeCompletionCost('missing', 1000, 1000, [model]), 0);
});
