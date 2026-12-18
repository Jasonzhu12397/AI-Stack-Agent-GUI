/**
 * Per-model circuit breaker for provider calls.
 *
 * Transient failures (timeouts, 429, 5xx) trip the breaker after a threshold.
 * While open, calls fail fast with PROVIDER_CIRCUIT_OPEN instead of hammering a
 * degraded upstream. A single success closes the circuit and resets counters.
 */

export interface ProviderHealthSnapshot {
  key: string;
  failures: number;
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  open_until?: string;
  last_error?: string;
}

export class ProviderHealthRegistry {
  private entries = new Map<string, { failures: number; openUntil: number; lastError?: string }>();
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options?: { threshold?: number; cooldownMs?: number; now?: () => number }) {
    this.threshold = Math.max(1, options?.threshold ?? 3);
    this.cooldownMs = Math.max(1, options?.cooldownMs ?? 30_000);
    this.now = options?.now ?? (() => Date.now());
  }

  allow(key: string): { allowed: boolean; reason?: string } {
    const entry = this.entries.get(key);
    if (!entry || entry.openUntil === 0) return { allowed: true };
    if (this.now() >= entry.openUntil) {
      // Cooldown elapsed: permit one probe (half-open).
      entry.openUntil = 0;
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `Provider circuit open for ${key} after ${entry.failures} transient failures: ${entry.lastError || 'unknown error'}`,
    };
  }

  recordSuccess(key: string): void {
    this.entries.delete(key);
  }

  recordFailure(key: string, error: string, transient: boolean): void {
    if (!transient) return;
    const entry = this.entries.get(key) || { failures: 0, openUntil: 0 };
    entry.failures += 1;
    entry.lastError = error;
    if (entry.failures >= this.threshold) {
      entry.openUntil = this.now() + this.cooldownMs;
    }
    this.entries.set(key, entry);
  }

  snapshot(): ProviderHealthSnapshot[] {
    return Array.from(this.entries.entries()).map(([key, entry]) => ({
      key,
      failures: entry.failures,
      state: entry.openUntil > this.now() ? 'OPEN' : 'CLOSED',
      open_until: entry.openUntil > 0 ? new Date(entry.openUntil).toISOString() : undefined,
      last_error: entry.lastError,
    }));
  }

  reset(): void {
    this.entries.clear();
  }
}

export const globalProviderHealth = new ProviderHealthRegistry();
