process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DistributedCoordination } from './distributedCoordination';

function tempFile(name: string) {
  return path.join(os.tmpdir(), `coordination-${process.pid}-${name}.json`);
}

test('distributed leases are mutually exclusive across instances and release cleanly', async () => {
  const filePath = tempFile('lease');
  const a = new DistributedCoordination({ filePath, instanceId: 'node_a' });
  const b = new DistributedCoordination({ filePath, instanceId: 'node_b' });
  try {
    assert.equal(await a.acquireLease('scheduler:due', 5_000), true);
    assert.equal(await b.acquireLease('scheduler:due', 5_000), false);
    assert.equal(await a.acquireLease('scheduler:due', 5_000), true);
    await a.releaseLease('scheduler:due');
    assert.equal(await b.acquireLease('scheduler:due', 5_000), true);
  } finally {
    fs.rmSync(filePath, { force: true });
    fs.rmSync(`${filePath}.lock`, { force: true });
  }
});

test('durable queue dedupes, claims once, retries with backoff and dead-lets exhausted jobs', async () => {
  const filePath = tempFile('jobs');
  const a = new DistributedCoordination({ filePath, instanceId: 'worker_a' });
  const b = new DistributedCoordination({ filePath, instanceId: 'worker_b' });
  try {
    const first = await a.enqueueJob({ kind: 'schedule_run', dedupeKey: 'sched_1:t1', maxAttempts: 2 });
    assert.ok(first);
    assert.equal(await b.enqueueJob({ kind: 'schedule_run', dedupeKey: 'sched_1:t1', maxAttempts: 2 }), null);

    const claimed = await b.claimJob({ workerId: 'worker_b' });
    assert.equal(claimed?.id, first!.id);
    assert.equal(claimed?.attempts, 1);
    assert.equal(await a.claimJob({ workerId: 'worker_a' }), null);

    await b.failJob(first!.id, 'transient backend error');
    const retry = await a.claimJob({ workerId: 'worker_a', nowMs: Date.now() + 60_000 });
    assert.equal(retry?.id, first!.id);
    assert.equal(retry?.attempts, 2);

    await a.failJob(first!.id, 'still failing');
    assert.equal(await b.claimJob({ workerId: 'worker_b', nowMs: Date.now() + 60_000 }), null);
    const status = await a.status();
    assert.equal(status.jobs.dead, 1);
    assert.equal(await b.claimJob({ workerId: 'worker_b' }), null);
  } finally {
    fs.rmSync(filePath, { force: true });
    fs.rmSync(`${filePath}.lock`, { force: true });
  }
});

test('workflow checkpoints are persisted and enumerable by run', async () => {
  const filePath = tempFile('checkpoints');
  const a = new DistributedCoordination({ filePath, instanceId: 'node_a' });
  const b = new DistributedCoordination({ filePath, instanceId: 'node_b' });
  try {
    await a.saveCheckpoint('run_1', 'node_a', { state: 'SUCCEEDED', output: { value: 1 } });
    const loaded = await b.loadCheckpoint('run_1', 'node_a');
    assert.deepEqual(loaded, { state: 'SUCCEEDED', output: { value: 1 } });
    const all = await b.listCheckpoints('run_1');
    assert.equal(all.length, 1);
    assert.equal(all[0].node_id, 'node_a');
  } finally {
    fs.rmSync(filePath, { force: true });
    fs.rmSync(`${filePath}.lock`, { force: true });
  }
});
