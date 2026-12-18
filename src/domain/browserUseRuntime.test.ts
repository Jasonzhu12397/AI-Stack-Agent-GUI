import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserUseRuntime } from './browserUseRuntime';

test('browser runtime navigates, observes DOM, screenshots and closes', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-test-'));
  const rt = new BrowserUseRuntime({ baseDir: base, ttlMs: 60000 });
  let session: any;
  try {
    session = await rt.createSession({ tenant_id: 'tenant_a', project_id: 'proj_a' });
  } catch (err: any) {
    assert.equal(err.code, 'BROWSER_UNAVAILABLE');
    return;
  }
  try {
    const url = 'data:text/html,<html><head><title>Browser Test</title></head><body><h1 id="title">hello</h1></body></html>';
    const navigated = await rt.navigate(session.id, 'tenant_a', url);
    assert.equal(navigated.title, 'Browser Test');
    assert.equal(navigated.ready_state, 'complete');
    assert.equal(await rt.evaluate(session.id, 'tenant_a', 'document.querySelector("#title").textContent'), 'hello');
    assert.equal(await rt.click(session.id, 'tenant_a', '#title'), true);
    assert.equal(await rt.typeText(session.id, 'tenant_a', '#title', 'changed'), true);
    assert.match((await rt.dom(session.id, 'tenant_a')).html, /changed|hello/);
    const shot = await rt.screenshot(session.id, 'tenant_a');
    assert.ok(shot.bytes > 0);
    assert.ok(shot.base64.length > 0);
  } finally {
    rt.closeSession(session.id, 'tenant_a');
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
});

test('browser runtime rejects file URLs and traversal-free host allowlist', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-test-'));
  const rt = new BrowserUseRuntime({ baseDir: base, ttlMs: 60000 });
  let session: any;
  try {
    session = await rt.createSession({ tenant_id: 'tenant_a', project_id: 'proj_a' });
  } catch (err: any) {
    assert.equal(err.code, 'BROWSER_UNAVAILABLE');
    return;
  }
  try {
    await assert.rejects(rt.navigate(session.id, 'tenant_a', 'file:///etc/passwd'), /scheme file:/);
    process.env.COMPUTER_USE_BROWSER_ALLOWED_HOSTS = 'example.com';
    try {
      await assert.rejects(rt.navigate(session.id, 'tenant_a', 'https://evil.example.org'), /not in COMPUTER_USE_BROWSER_ALLOWED_HOSTS/);
    } finally {
      delete process.env.COMPUTER_USE_BROWSER_ALLOWED_HOSTS;
    }
  } finally {
    rt.closeSession(session.id, 'tenant_a');
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
});
