import { SSEEventEnvelope } from '../contracts/chat';

export interface ApiClientError extends Error {
  code: string;
  request_id?: string;
  retryable: boolean;
  status: number;
  details?: any;
}

export function createApiError(
  message: string,
  opts: { code?: string; request_id?: string; retryable?: boolean; status?: number; details?: any } = {},
): ApiClientError {
  const err = new Error(message) as ApiClientError;
  err.code = opts.code || 'API_ERROR';
  err.request_id = opts.request_id;
  err.retryable = Boolean(opts.retryable);
  err.status = opts.status || 500;
  err.details = opts.details;
  return err;
}

let activeActorId: string | null = null;

export function setActiveActorHeader(actorId: string | null) {
  activeActorId = actorId;
}

export function getActiveActorHeader(): string | null {
  return activeActorId;
}

export async function apiFetch<T = any>(
  path: string,
  options: {
    method?: string;
    body?: any;
    timeoutMs?: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const url = path.startsWith('/api/v1') ? path : `/api/v1${path.startsWith('/') ? path : `/${path}`}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 25_000);

  if (options.signal) {
    options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(activeActorId ? { 'X-Actor-ID': activeActorId } : {}),
    ...(options.headers || {}),
  };

  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await res.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!res.ok || data?.error) {
      const e = data?.error || {};
      throw createApiError(e.message || `Request failed with HTTP ${res.status}`, {
        code: e.code || `HTTP_${res.status}`,
        request_id: e.request_id || data?.request_id,
        retryable: e.retryable ?? res.status >= 500,
        status: res.status,
        details: e.details,
      });
    }

    return data as T;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw createApiError('Request timed out or was cancelled.', {
        code: 'REQUEST_TIMEOUT',
        retryable: true,
        status: 408,
      });
    }
    if (err?.code && err?.status !== undefined) {
      throw err;
    }
    throw createApiError(err?.message || 'Network connection failed.', {
      code: 'NETWORK_ERROR',
      retryable: true,
      status: 0,
    });
  } finally {
    clearTimeout(timeout);
  }
}

export function subscribeRunSSE(
  runId: string,
  opts: {
    cursor?: number;
    onEvent: (env: SSEEventEnvelope) => void;
    onError?: (err: Error) => void;
    onClose?: () => void;
  },
): () => void {
  let lastSeq = opts.cursor || 0;
  let aborted = false;
  const controller = new AbortController();

  const start = async () => {
    try {
      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        ...(activeActorId ? { 'X-Actor-ID': activeActorId } : {}),
        ...(lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : {}),
      };
      const url = `/api/v1/runs/${encodeURIComponent(runId)}/events${lastSeq > 0 ? `?cursor=${lastSeq}` : ''}`;
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok || !res.body) {
        throw new Error(`SSE stream failed with HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          let dataLine = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine) as SSEEventEnvelope;
            if (typeof parsed.sequence === 'number') {
              if (parsed.sequence <= lastSeq) continue; // strict deduplication & ordering
              lastSeq = parsed.sequence;
            }
            opts.onEvent(parsed);
          } catch {
            // ignore malformed heartbeat/comment frame
          }
        }
      }
      if (!aborted) {
        opts.onClose?.();
      }
    } catch (err: any) {
      if (!aborted && err?.name !== 'AbortError') {
        opts.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  void start();

  return () => {
    aborted = true;
    controller.abort();
  };
}
