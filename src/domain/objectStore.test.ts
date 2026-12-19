process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObjectStore } from './objectStore';

test('object store is content-addressed, tenant-scoped and checksum verified', () => {
  const rootDir = path.join(os.tmpdir(), `objects-${process.pid}-${Date.now()}`);
  const store = new ObjectStore({ rootDir });
  try {
    const bytes = Buffer.from('eph-live cloud-init bundle');
    const first = store.put({
      tenantId: 'tenant_a', projectId: 'project_a', key: 'bundle.tar.gz',
      bytes, mimeType: 'application/gzip', createdBy: 'tester',
    });
    const second = store.put({
      tenantId: 'tenant_b', projectId: 'project_b', key: 'bundle-copy.tar.gz',
      bytes, mimeType: 'application/gzip', createdBy: 'tester',
    });
    assert.equal(first.sha256, second.sha256);
    assert.equal(store.status().unique_blobs, 1);
    assert.equal(store.status().objects, 2);

    assert.equal(store.get('tenant_b', 'project_b', first.id), null);
    assert.deepEqual(store.read('tenant_a', 'project_a', first.id), bytes);
    assert.equal(store.delete('tenant_b', 'project_b', second.id), true);
    assert.deepEqual(store.read('tenant_a', 'project_a', first.id), bytes);
    assert.equal(store.status().objects, 1);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
