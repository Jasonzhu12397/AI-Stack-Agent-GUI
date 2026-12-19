import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentMemoryStore } from './agentMemory';

function tmpStore(): { store: AgentMemoryStore; file: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-'));
  const file = path.join(dir, 'memory.json');
  return { store: new AgentMemoryStore(file), file, dir };
}

test('memory tiers are stored separately and retrieved with scope isolation', () => {
  const { store, dir } = tmpStore();
  const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
  store.remember({ ...scope, kind: 'SEMANTIC', content: 'Kubernetes 1.35 requires etcd 3.5', tags: ['k8s'], importance: 0.9 });
  store.remember({ ...scope, kind: 'PROCEDURAL', content: 'To rotate certs run kubeadm certs renew all then restart kubelet', tags: ['certs'] });
  store.remember({ ...scope, kind: 'EPISODIC', content: 'Run 42 failed because etcd member was unhealthy', tags: ['failure'] });
  store.remember({ tenant_id: 't2', project_id: 'p1', agent_id: 'a1', kind: 'SEMANTIC', content: 'secret other tenant fact about etcd' });
  store.remember({ ...scope, kind: 'WORKING', content: 'current plan: check etcd', ttl_seconds: 60 });

  const semantic = store.list({ ...scope, kinds: ['SEMANTIC'] });
  assert.equal(semantic.length, 1);
  assert.equal(semantic[0].content, 'Kubernetes 1.35 requires etcd 3.5');

  const hits = store.search({ ...scope, query: 'etcd', limit: 10 });
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((hit) => hit.entry.tenant_id === 't1'));
  assert.ok(hits.some((hit) => hit.entry.kind === 'SEMANTIC'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('duplicate remember updates instead of duplicating, and consolidation merges semantic duplicates', () => {
  const { store, dir } = tmpStore();
  const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
  store.remember({ ...scope, kind: 'SEMANTIC', content: 'Bond data interface uses LACP', key: 'bond-data', importance: 0.4 });
  store.remember({ ...scope, kind: 'SEMANTIC', content: 'Bond data interface uses LACP', key: 'bond-data', importance: 0.8 });
  assert.equal(store.list({ ...scope }).length, 1);

  store.remember({ ...scope, kind: 'PROCEDURAL', content: 'step one check bond then run network apply after cert rotation' });
  store.remember({ ...scope, kind: 'PROCEDURAL', content: 'step one check bond then run network apply after cert rotation now', importance: 0.7 });
  const consolidation = store.consolidate(scope);
  assert.equal(consolidation.merged, 1); // near-duplicate procedural steps are merged
  assert.equal(store.list({ ...scope, kinds: ['PROCEDURAL'] }).length, 1);
  assert.equal(store.list({ ...scope, kinds: ['PROCEDURAL'] })[0].importance, 0.7);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('expired working memory is pruned and cannot be retrieved', () => {
  const { store, dir } = tmpStore();
  const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
  const now = new Date('2026-12-19T00:00:00Z');
  store.remember({ ...scope, kind: 'WORKING', content: 'temporary plan', ttl_seconds: 30 }, now);
  const later = new Date(now.getTime() + 60_000);
  assert.equal(store.prune(later), 1);
  assert.equal(store.search({ ...scope, query: 'temporary', now: later }).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memory forget enforces tenant/project/agent scope', () => {
  const { store, dir } = tmpStore();
  const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
  const entry = store.remember({ ...scope, kind: 'SEMANTIC', content: 'fact' });
  assert.equal(store.forget({ ...scope, memory_id: entry.id }), true);
  assert.equal(store.forget({ tenant_id: 't2', project_id: 'p1', agent_id: 'a1', memory_id: entry.id }), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memory content is encrypted at rest and decrypts with the configured key', () => {
  const { dir, file } = tmpStore();
  const previous = process.env.MEMORY_ENCRYPTION_KEY;
  process.env.MEMORY_ENCRYPTION_KEY = 'test-memory-key-32-bytes';
  try {
    const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
    const store = new AgentMemoryStore(file);
    store.remember({ ...scope, kind: 'SEMANTIC', content: 'TOP_SECRET_ETCD_TOKEN' });
    const raw = fs.readFileSync(file, 'utf-8');
    assert.equal(raw.includes('TOP_SECRET_ETCD_TOKEN'), false);
    assert.match(raw, /content_enc/);

    const reopened = new AgentMemoryStore(file);
    assert.equal(reopened.list(scope)[0].content, 'TOP_SECRET_ETCD_TOKEN');
    assert.equal(reopened.getStorageStatus().content_encryption, 'AES_256_GCM');
    process.env.MEMORY_ENCRYPTION_KEY = 'different-key';
    const wrongKey = new AgentMemoryStore(file);
    assert.equal(wrongKey.list(scope).length, 0);
  } finally {
    if (previous === undefined) delete process.env.MEMORY_ENCRYPTION_KEY;
    else process.env.MEMORY_ENCRYPTION_KEY = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retention bounds entries per tier and supports scoped purge/export', () => {
  const { store, dir } = tmpStore();
  const scope = { tenant_id: 't1', project_id: 'p1', agent_id: 'a1' };
  for (let i = 0; i < 5; i++) {
    store.remember({ ...scope, kind: 'EPISODIC', content: `run ${i} failed`, importance: i / 10 });
  }
  const retention = store.applyRetention({ ...scope, max_entries_per_kind: 2 });
  assert.equal(retention.removed, 3);
  assert.equal(store.list({ ...scope, kinds: ['EPISODIC'] }).length, 2);

  const exported = store.exportScope(scope);
  assert.equal(exported.entries.length, 2);
  assert.equal(store.purgeScope({ ...scope, kinds: ['EPISODIC'] }).removed, 2);
  assert.equal(store.list(scope).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
