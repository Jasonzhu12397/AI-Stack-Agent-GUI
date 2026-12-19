process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObservabilityRegistry, buildTraceparent, normalizeRoute, parseTraceparent } from './observability';

test('traceparent parsing rejects malformed headers and normalizes routes', () => {
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  assert.equal(parseTraceparent(buildTraceparent(traceId, '00f067aa0ba902b7')), traceId);
  assert.equal(parseTraceparent('00-xyz-00f067aa0ba902b7-01'), null);
  assert.equal(normalizeRoute('/api/v1/agents/agent_12345/evaluations?x=1'), '/api/v1/agents/:id/evaluations');
  assert.equal(normalizeRoute('/api/v1/runs/run_123_abc/checkpoints'), '/api/v1/runs/run_:id/checkpoints');
});

test('request metrics, spans and Prometheus exposition stay consistent', () => {
  const registry = new ObservabilityRegistry();
  const request = registry.beginRequest();
  registry.endRequest(request.spanId, 200, 12);
  registry.recordRequest('GET', '/api/v1/agents/agent_infra_sentinel/evaluations', 200, 12);
  const child = registry.startSpan('db.query', { 'db.system': 'postgresql' }, request.traceId);
  registry.finishSpan(child.span_id, 'OK', { 'db.rows': 3 });

  const snapshot = registry.snapshot();
  assert.equal(snapshot.requests_total, 1);
  assert.equal(snapshot.inflight_requests, 0);
  assert.equal(snapshot.active_spans, 0);
  assert.equal(snapshot.recent_spans.length, 2);

  const text = registry.renderPrometheus();
  assert.match(text, /nova_http_requests_total 1/);
  assert.match(text, /nova_http_request_duration_ms_count\{method="GET",route="\/api\/v1\/agents\/:id\/evaluations",status="200"\} 1/);
});
