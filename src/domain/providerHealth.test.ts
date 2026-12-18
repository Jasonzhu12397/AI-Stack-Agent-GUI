import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderHealthRegistry } from './providerHealth';

test('circuit opens after transient failures and recovers after cooldown', () => {
  let now = 1000;
  const health = new ProviderHealthRegistry({ threshold: 2, cooldownMs: 100, now: () => now });
  assert.equal(health.allow('p:m').allowed, true);
  health.recordFailure('p:m', 'timeout', true);
  health.recordFailure('p:m', 'timeout', true);
  assert.equal(health.allow('p:m').allowed, false);
  assert.match(health.allow('p:m').reason || '', /circuit open/);
  now += 101;
  assert.equal(health.allow('p:m').allowed, true);
  health.recordSuccess('p:m');
  assert.deepEqual(health.snapshot(), []);
});

test('non-transient errors and successes do not open the circuit', () => {
  const health = new ProviderHealthRegistry({ threshold: 1, cooldownMs: 100 });
  health.recordFailure('p:m', 'invalid api key', false);
  assert.equal(health.allow('p:m').allowed, true);
  health.recordFailure('p:m', 'timeout', true);
  health.recordSuccess('p:m');
  assert.equal(health.allow('p:m').allowed, true);
});
