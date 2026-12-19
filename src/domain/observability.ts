import crypto from 'crypto';

export interface TraceSpan {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  name: string;
  started_at: string;
  ended_at?: string;
  duration_ms?: number;
  attributes: Record<string, string | number | boolean>;
  status: 'RUNNING' | 'OK' | 'ERROR';
}

interface RequestMetric {
  method: string;
  route: string;
  status: number;
  count: number;
  total_ms: number;
  max_ms: number;
}

export function parseTraceparent(header?: string | null): string | null {
  if (!header) return null;
  const match = String(header).trim().match(/^([0-9a-f]{2})-([0-9a-f]{32})-[0-9a-f]{16}-([0-9a-f]{2})$/i);
  if (!match || match[1] === 'ff') return null;
  return match[2].toLowerCase();
}

export function buildTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

export function normalizeRoute(pathValue: string): string {
  const pathOnly = String(pathValue || '').split('?')[0];
  return pathOnly
    .replace(/\/agents\/[^/]+(?=\/|$)/g, '/agents/:id')
    .replace(/\/workflows\/[^/]+(?=\/|$)/g, '/workflows/:id')
    .replace(/\/evaluations\/[^/]+(?=\/|$)/g, '/evaluations/:id')
    .replace(/\/[0-9a-f]{16,}(?=\/|$)/gi, '/:id')
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .replace(/\/run_[A-Za-z0-9_]+/g, '/run_:id')
    .replace(/\/eval_[A-Za-z0-9_]+/g, '/eval_:id');
}

export class ObservabilityRegistry {
  private startedAt = Date.now();
  private requestsTotal = 0;
  private requestErrors = 0;
  private inflight = 0;
  private metrics = new Map<string, RequestMetric>();
  private spans = new Map<string, TraceSpan>();
  private completedSpans: TraceSpan[] = [];
  private maxCompletedSpans = 500;

  public recordRequest(method: string, rawPath: string, status: number, durationMs: number): void {
    const route = normalizeRoute(rawPath);
    this.requestsTotal++;
    if (status >= 500) this.requestErrors++;
    const key = `${method}|${route}|${status}`;
    const current = this.metrics.get(key) || {
      method,
      route,
      status,
      count: 0,
      total_ms: 0,
      max_ms: 0,
    };
    current.count++;
    current.total_ms += durationMs;
    current.max_ms = Math.max(current.max_ms, durationMs);
    this.metrics.set(key, current);
  }

  public beginRequest(): { traceId: string; spanId: string } {
    this.inflight++;
    const traceId = crypto.randomBytes(16).toString('hex');
    const spanId = crypto.randomBytes(8).toString('hex');
    this.startSpan('http.request', { 'span.kind': 'server' }, traceId, spanId);
    return { traceId, spanId };
  }

  public endRequest(spanId: string, status: number, durationMs: number): void {
    this.inflight = Math.max(0, this.inflight - 1);
    this.finishSpan(spanId, status >= 500 ? 'ERROR' : 'OK', { 'http.status_code': status, duration_ms: durationMs });
  }

  public startSpan(
    name: string,
    attributes: Record<string, string | number | boolean> = {},
    traceId?: string,
    spanId?: string,
    parentSpanId?: string,
  ): TraceSpan {
    const span: TraceSpan = {
      trace_id: traceId || crypto.randomBytes(16).toString('hex'),
      span_id: spanId || crypto.randomBytes(8).toString('hex'),
      parent_span_id: parentSpanId,
      name,
      started_at: new Date().toISOString(),
      attributes,
      status: 'RUNNING',
    };
    this.spans.set(span.span_id, span);
    return span;
  }

  public finishSpan(spanId: string, status: 'OK' | 'ERROR' = 'OK', attributes: Record<string, string | number | boolean> = {}): void {
    const span = this.spans.get(spanId);
    if (!span || span.ended_at) return;
    const endedAt = new Date();
    span.ended_at = endedAt.toISOString();
    span.duration_ms = Math.max(0, endedAt.getTime() - Date.parse(span.started_at));
    span.status = status;
    span.attributes = { ...span.attributes, ...attributes };
    this.spans.delete(spanId);
    this.completedSpans.push(span);
    if (this.completedSpans.length > this.maxCompletedSpans) {
      this.completedSpans.splice(0, this.completedSpans.length - this.maxCompletedSpans);
    }
  }

  public listSpans(limit = 50): TraceSpan[] {
    const bounded = Math.max(1, Math.min(200, limit));
    return [
      ...this.completedSpans.slice(-bounded).reverse(),
      ...Array.from(this.spans.values()).slice(0, bounded),
    ];
  }

  public snapshot() {
    let totalLatency = 0;
    let totalCount = 0;
    for (const metric of this.metrics.values()) {
      totalLatency += metric.total_ms;
      totalCount += metric.count;
    }
    return {
      started_at: new Date(this.startedAt).toISOString(),
      uptime_seconds: Math.floor((Date.now() - this.startedAt) / 1000),
      requests_total: this.requestsTotal,
      request_errors_total: this.requestErrors,
      inflight_requests: this.inflight,
      active_spans: this.spans.size,
      average_latency_ms: totalCount ? Number((totalLatency / totalCount).toFixed(2)) : 0,
      recent_spans: this.listSpans(20),
    };
  }

  public renderPrometheus(): string {
    const lines: string[] = [
      '# HELP nova_http_requests_total Total HTTP requests handled.',
      '# TYPE nova_http_requests_total counter',
      `nova_http_requests_total ${this.requestsTotal}`,
      '# HELP nova_http_request_errors_total Total HTTP 5xx responses.',
      '# TYPE nova_http_request_errors_total counter',
      `nova_http_request_errors_total ${this.requestErrors}`,
      '# HELP nova_http_inflight_requests Current in-flight HTTP requests.',
      '# TYPE nova_http_inflight_requests gauge',
      `nova_http_inflight_requests ${this.inflight}`,
      '# HELP nova_active_spans Current unfinished trace spans.',
      '# TYPE nova_active_spans gauge',
      `nova_active_spans ${this.spans.size}`,
      '# HELP nova_http_request_duration_ms_sum Total request duration by route.',
      '# TYPE nova_http_request_duration_ms_sum counter',
    ];
    for (const metric of this.metrics.values()) {
      const labels = `method="${metric.method}",route="${metric.route}",status="${metric.status}"`;
      lines.push(`nova_http_request_duration_ms_sum{${labels}} ${metric.total_ms.toFixed(3)}`);
      lines.push(`nova_http_request_duration_ms_count{${labels}} ${metric.count}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

export const globalObservability = new ObservabilityRegistry();
