import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ComputerUseRuntime } from './computerUseRuntime';

function runtime(): { rt: ComputerUseRuntime; base: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-test-'));
  return { rt: new ComputerUseRuntime({ baseDir: base, ttlMs: 60000 }), base };
}

test('workspace files are scoped, readable and reject traversal', () => {
  const { rt } = runtime();
  const session = rt.createSession({ tenant_id: 'tenant_a', project_id: 'proj_a' });
  assert.deepEqual(rt.writeFile(session.id, 'tenant_a', 'notes/runbook.md', '# runbook'), {
    path: 'notes/runbook.md',
    bytes: 9,
  });
  assert.equal(rt.readFile(session.id, 'tenant_a', 'notes/runbook.md').content, '# runbook');
  assert.deepEqual(rt.listFiles(session.id, 'tenant_a'), ['notes/runbook.md']);
  assert.throws(() => rt.writeFile(session.id, 'tenant_a', '../escape.txt', 'x'), /escapes the session workspace/);
  assert.throws(() => rt.writeFile(session.id, 'tenant_a', '/etc/passwd', 'x'), /relative path/);
  assert.throws(() => rt.readFile(session.id, 'tenant_b', 'notes/runbook.md'), /not found/);
});

test('closing a session removes the workspace and denies reuse', async () => {
  const { rt } = runtime();
  const session = rt.createSession({ tenant_id: 'tenant_a', project_id: 'proj_a' });
  rt.writeFile(session.id, 'tenant_a', 'a.txt', 'x');
  rt.closeSession(session.id, 'tenant_a');
  assert.equal(fs.existsSync(session.workspace), false);
  await assert.rejects(rt.runCommand(session.id, 'tenant_a', 'echo hi'), /closed or expired/);
});

test('shell commands run in a network-isolated namespace or fail closed', async () => {
  const { rt } = runtime();
  const session = rt.createSession({ tenant_id: 'tenant_a', project_id: 'proj_a' });
  try {
    const result = await rt.runCommand(session.id, 'tenant_a', 'echo isolated; id -u', 5000);
    assert.equal(result.exit_code, 0);
    assert.match(result.stdout, /isolated/);
    assert.equal(result.network_isolated, true);
  } catch (err: any) {
    assert.equal(err.code, 'SANDBOX_UNAVAILABLE');
  }
});
