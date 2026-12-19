import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type CoordinationBackend = 'POSTGRES' | 'FILESYSTEM';

export interface DurableJob {
  id: string;
  kind: string;
  payload: Record<string, any>;
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'DEAD';
  attempts: number;
  max_attempts: number;
  dedupe_key?: string | null;
  lease_owner?: string | null;
  lease_expires_at?: string | null;
  next_run_at: string;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

interface LocalState {
  leases: Record<string, { owner_id: string; expires_at: string }>;
  jobs: DurableJob[];
  checkpoints: Record<string, { payload: any; updated_at: string }>;
  saved_at?: string;
}

export interface DistributedCoordinationOptions {
  databaseUrl?: string | null;
  filePath?: string | null;
  instanceId?: string;
  inMemory?: boolean;
}

const DEFAULT_LEASE_MS = 55_000;

/**
 * Multi-replica coordination primitives:
 * - leader leases (PostgreSQL row lease or shared-filesystem O_EXCL lock)
 * - durable jobs (PostgreSQL FOR UPDATE SKIP LOCKED or shared-filesystem queue)
 * - workflow checkpoints keyed by run_id + node_id
 *
 * When DATABASE_URL is present PostgreSQL is authoritative. Without it the
 * shared-filesystem backend is used so single-host and test deployments still
 * get atomic lease/queue semantics instead of process-local placeholders.
 */
export class DistributedCoordination {
  public readonly backend: CoordinationBackend;
  public readonly instanceId: string;
  private readonly databaseUrl: string | null;
  private readonly filePath: string | null;
  private readonly inMemory: boolean;
  private state: LocalState = { leases: {}, jobs: [], checkpoints: {} };
  private schemaReady: Promise<void> | null = null;
  private pool: any = null;

  constructor(options: DistributedCoordinationOptions = {}) {
    this.databaseUrl = String(options.databaseUrl ?? process.env.DATABASE_URL ?? '').trim() || null;
    this.backend = this.databaseUrl ? 'POSTGRES' : 'FILESYSTEM';
    this.instanceId = options.instanceId || `node_${crypto.randomBytes(6).toString('hex')}`;
    this.inMemory = options.inMemory === true;
    this.filePath = this.inMemory
      ? null
      : (options.filePath || path.resolve(process.cwd(), '.data', 'coordination.json'));
    if (this.backend === 'FILESYSTEM' && this.filePath) {
      this.loadLocal();
    }
  }

  public async status() {
    const base = {
      backend: this.backend,
      instance_id: this.instanceId,
      file_path: this.filePath ? path.relative(process.cwd(), this.filePath) : null,
      leases: 0,
      jobs: { queued: 0, running: 0, succeeded: 0, failed: 0, dead: 0 },
      checkpoints: 0,
    };
    if (this.backend === 'POSTGRES') {
      try {
        const db = await this.db();
        const [leases, jobs, checkpoints] = await Promise.all([
          db.query('SELECT count(*)::int AS n FROM runtime_leases WHERE expires_at > now()'),
          db.query(`SELECT state, count(*)::int AS n FROM durable_jobs GROUP BY state`),
          db.query('SELECT count(*)::int AS n FROM run_checkpoints'),
        ]);
        base.leases = leases.rows[0]?.n || 0;
        for (const row of jobs.rows) {
          const key = String(row.state).toLowerCase();
          if (key in base.jobs) (base.jobs as any)[key] = row.n;
        }
        base.checkpoints = checkpoints.rows[0]?.n || 0;
      } catch (err: any) {
        return { ...base, status: 'DOWN', error: String(err?.message || err) };
      }
      return { ...base, status: 'UP' };
    }
    const local = this.readLocal();
    base.leases = Object.values(local.leases).filter(l => Date.parse(l.expires_at) > Date.now()).length;
    for (const job of local.jobs) {
      const key = job.state.toLowerCase();
      if (key in base.jobs) (base.jobs as any)[key]++;
    }
    base.checkpoints = Object.keys(local.checkpoints).length;
    return {
      ...base,
      status: 'UP',
      warning: this.inMemory
        ? 'IN_MEMORY_TEST_BACKEND'
        : 'FILESYSTEM_BACKEND_REQUIRES_SHARED_DISK_OR_DATABASE_URL_FOR_MULTI_HOST_REPLICAS',
    };
  }

  public async acquireLease(scope: string, ttlMs = DEFAULT_LEASE_MS, ownerId = this.instanceId): Promise<boolean> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      const result = await db.query(
        `INSERT INTO runtime_leases (scope, owner_id, expires_at, updated_at)
         VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval, now())
         ON CONFLICT (scope) DO UPDATE
           SET owner_id = EXCLUDED.owner_id,
               expires_at = EXCLUDED.expires_at,
               updated_at = now()
           WHERE runtime_leases.expires_at < now() OR runtime_leases.owner_id = EXCLUDED.owner_id
         RETURNING owner_id`,
        [scope, ownerId, String(Math.max(1, ttlMs))],
      );
      return result.rows[0]?.owner_id === ownerId;
    }
    return this.localMutate(local => {
      const now = Date.now();
      const existing = local.leases[scope];
      if (existing && Date.parse(existing.expires_at) > now && existing.owner_id !== ownerId) return false;
      local.leases[scope] = { owner_id: ownerId, expires_at: new Date(now + ttlMs).toISOString() };
      return true;
    });
  }

  public async releaseLease(scope: string, ownerId = this.instanceId): Promise<void> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      await db.query('DELETE FROM runtime_leases WHERE scope = $1 AND owner_id = $2', [scope, ownerId]);
      return;
    }
    this.localMutate(local => {
      if (local.leases[scope]?.owner_id === ownerId) delete local.leases[scope];
      return true;
    });
  }

  public async enqueueJob(input: {
    kind: string;
    payload?: Record<string, any>;
    dedupeKey?: string | null;
    maxAttempts?: number;
    nextRunAt?: string;
  }): Promise<DurableJob | null> {
    const id = `job_${crypto.randomBytes(8).toString('hex')}`;
    const job: DurableJob = {
      id,
      kind: input.kind,
      payload: input.payload || {},
      state: 'QUEUED',
      attempts: 0,
      max_attempts: Math.max(1, input.maxAttempts || 3),
      dedupe_key: input.dedupeKey || null,
      next_run_at: input.nextRunAt || new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      const result = await db.query(
        `INSERT INTO durable_jobs
           (id, kind, payload, state, attempts, max_attempts, dedupe_key, next_run_at, created_at, updated_at)
         VALUES ($1,$2,$3::jsonb,'QUEUED',0,$4,$5,$6,now(),now())
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
         RETURNING *`,
        [id, job.kind, JSON.stringify(job.payload), job.max_attempts, job.dedupe_key, job.next_run_at],
      );
      return result.rows[0] ? this.mapPgJob(result.rows[0]) : null;
    }
    return this.localMutate(local => {
      if (job.dedupe_key && local.jobs.some(j => j.dedupe_key === job.dedupe_key)) return null;
      local.jobs.push(job);
      return job;
    });
  }

  public async claimJob(input: { workerId?: string; leaseMs?: number; nowMs?: number } = {}): Promise<DurableJob | null> {
    const workerId = input.workerId || this.instanceId;
    const leaseMs = Math.max(1000, input.leaseMs || 60_000);
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const picked = await client.query(
          `SELECT * FROM durable_jobs
           WHERE (state = 'QUEUED' AND next_run_at <= now())
              OR (state = 'RUNNING' AND lease_expires_at < now())
           ORDER BY created_at ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`,
        );
        if (!picked.rows[0]) {
          await client.query('COMMIT');
          return null;
        }
        const updated = await client.query(
          `UPDATE durable_jobs
           SET state = 'RUNNING', lease_owner = $1,
               lease_expires_at = now() + ($2 || ' milliseconds')::interval,
               attempts = attempts + 1, updated_at = now()
           WHERE id = $3
           RETURNING *`,
          [workerId, String(leaseMs), picked.rows[0].id],
        );
        await client.query('COMMIT');
        return updated.rows[0] ? this.mapPgJob(updated.rows[0]) : null;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
    return this.localMutate(local => {
      const now = input.nowMs ?? Date.now();
      const candidate = local.jobs.find(j =>
        (j.state === 'QUEUED' && Date.parse(j.next_run_at) <= now) ||
        (j.state === 'RUNNING' && j.lease_expires_at && Date.parse(j.lease_expires_at) < now),
      );
      if (!candidate) return null;
      candidate.state = 'RUNNING';
      candidate.lease_owner = workerId;
      candidate.lease_expires_at = new Date(now + leaseMs).toISOString();
      candidate.attempts += 1;
      candidate.updated_at = new Date().toISOString();
      return { ...candidate, payload: { ...candidate.payload } };
    });
  }

  public async completeJob(jobId: string): Promise<void> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      await db.query(
        `UPDATE durable_jobs SET state = 'SUCCEEDED', lease_owner = NULL, lease_expires_at = NULL,
           updated_at = now() WHERE id = $1`,
        [jobId],
      );
      return;
    }
    this.localMutate(local => {
      const job = local.jobs.find(j => j.id === jobId);
      if (job) {
        job.state = 'SUCCEEDED';
        job.lease_owner = null;
        job.lease_expires_at = null;
        job.updated_at = new Date().toISOString();
      }
      return true;
    });
  }

  public async failJob(jobId: string, error: string): Promise<void> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      await db.query(
        `UPDATE durable_jobs
         SET last_error = $2,
             state = CASE WHEN attempts >= max_attempts THEN 'DEAD' ELSE 'QUEUED' END,
             next_run_at = CASE WHEN attempts >= max_attempts THEN next_run_at
                                ELSE now() + (least(300, power(2, attempts) * 5) || ' seconds')::interval END,
             lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
         WHERE id = $1`,
        [jobId, error.slice(0, 1000)],
      );
      return;
    }
    this.localMutate(local => {
      const job = local.jobs.find(j => j.id === jobId);
      if (job) {
        job.last_error = error.slice(0, 1000);
        if (job.attempts >= job.max_attempts) {
          job.state = 'DEAD';
        } else {
          job.state = 'QUEUED';
          const delayMs = Math.min(300_000, Math.pow(2, job.attempts) * 5_000);
          job.next_run_at = new Date(Date.now() + delayMs).toISOString();
        }
        job.lease_owner = null;
        job.lease_expires_at = null;
        job.updated_at = new Date().toISOString();
      }
      return true;
    });
  }

  public async saveCheckpoint(runId: string, nodeId: string, payload: any): Promise<void> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      await db.query(
        `INSERT INTO run_checkpoints (run_id, node_id, payload, updated_at)
         VALUES ($1,$2,$3::jsonb,now())
         ON CONFLICT (run_id, node_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
        [runId, nodeId, JSON.stringify(payload ?? null)],
      );
      return;
    }
    this.localMutate(local => {
      local.checkpoints[`${runId}:${nodeId}`] = { payload, updated_at: new Date().toISOString() };
      return true;
    });
  }

  public async loadCheckpoint(runId: string, nodeId: string): Promise<any | null> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      const result = await db.query(
        'SELECT payload FROM run_checkpoints WHERE run_id = $1 AND node_id = $2',
        [runId, nodeId],
      );
      return result.rows[0]?.payload ?? null;
    }
    return this.readLocal().checkpoints[`${runId}:${nodeId}`]?.payload ?? null;
  }

  public async listCheckpoints(runId: string): Promise<Array<{ node_id: string; payload: any; updated_at: string }>> {
    if (this.backend === 'POSTGRES') {
      const db = await this.db();
      const result = await db.query(
        'SELECT node_id, payload, updated_at FROM run_checkpoints WHERE run_id = $1 ORDER BY updated_at ASC',
        [runId],
      );
      return result.rows.map((row: any) => ({
        node_id: row.node_id,
        payload: row.payload,
        updated_at: new Date(row.updated_at).toISOString(),
      }));
    }
    const local = this.readLocal();
    return Object.entries(local.checkpoints)
      .filter(([key]) => key.startsWith(`${runId}:`))
      .map(([key, value]) => ({ node_id: key.slice(runId.length + 1), ...value }));
  }

  private mapPgJob(row: any): DurableJob {
    return {
      id: row.id,
      kind: row.kind,
      payload: row.payload || {},
      state: row.state,
      attempts: Number(row.attempts || 0),
      max_attempts: Number(row.max_attempts || 1),
      dedupe_key: row.dedupe_key,
      lease_owner: row.lease_owner,
      lease_expires_at: row.lease_expires_at ? new Date(row.lease_expires_at).toISOString() : null,
      next_run_at: new Date(row.next_run_at).toISOString(),
      last_error: row.last_error,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  private async db(): Promise<any> {
    if (!this.databaseUrl) throw new Error('DATABASE_URL is not configured.');
    if (!this.pool) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { Pool } = require('pg');
      this.pool = new Pool({
        connectionString: this.databaseUrl,
        max: Math.max(2, Number(process.env.DATABASE_POOL_MAX || 10)),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
      });
    }
    if (!this.schemaReady) this.schemaReady = this.ensureSchema();
    await this.schemaReady;
    return this.pool;
  }

  private async ensureSchema(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS runtime_leases (
        scope text PRIMARY KEY,
        owner_id text NOT NULL,
        expires_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS durable_jobs (
        id text PRIMARY KEY,
        kind text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        state text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 3,
        dedupe_key text,
        lease_owner text,
        lease_expires_at timestamptz,
        next_run_at timestamptz NOT NULL DEFAULT now(),
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS durable_jobs_dedupe_key_idx
        ON durable_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS durable_jobs_claim_idx
        ON durable_jobs (state, next_run_at, created_at);
      CREATE TABLE IF NOT EXISTS run_checkpoints (
        run_id text NOT NULL,
        node_id text NOT NULL,
        payload jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (run_id, node_id)
      );
    `);
  }

  private loadLocal(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      this.state = {
        leases: parsed.leases || {},
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        checkpoints: parsed.checkpoints || {},
      };
    } catch {
      this.state = { leases: {}, jobs: [], checkpoints: {} };
    }
  }

  private readLocal(): LocalState {
    if (!this.filePath) return this.state;
    this.loadLocal();
    return this.state;
  }

  private localMutate<T>(fn: (state: LocalState) => T): T {
    if (!this.filePath) return fn(this.state);
    const lockPath = `${this.filePath}.lock`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    let fd: number | null = null;
    const started = Date.now();
    while (fd === null) {
      try {
        fd = fs.openSync(lockPath, 'wx');
      } catch (err: any) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 10_000) fs.unlinkSync(lockPath);
        } catch {
          // Another process removed it between stat and unlink.
        }
        if (Date.now() - started > 2_000) throw new Error('Coordination file lock timeout.');
        const until = Date.now() + 25;
        while (Date.now() < until) { /* short spin */ }
      }
    }
    try {
      this.loadLocal();
      const result = fn(this.state);
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...this.state, saved_at: new Date().toISOString() }, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePath);
      return result;
    } finally {
      try { fs.closeSync(fd as number); } catch { /* ignore */ }
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }
}

export const globalCoordination = new DistributedCoordination();
