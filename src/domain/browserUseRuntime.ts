/**
 * Browser Use runtime backed by Chromium + the Chrome DevTools Protocol.
 *
 * Each session launches its own headless Chromium with a private user-data dir
 * and a temporary workspace. Navigation is restricted to http/https/data URLs
 * (no file://) and optionally to COMPUTER_USE_BROWSER_ALLOWED_HOSTS. Sessions
 * have TTLs and are killed on close/expiry. If Chromium cannot start the runtime
 * fails closed with BROWSER_UNAVAILABLE rather than pretending to browse.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, ChildProcess } from 'node:child_process';

// @ts-expect-error ws ships without bundled TypeScript declarations in this repo.
import WebSocket from 'ws';

export interface BrowserSession {
  id: string;
  tenant_id: string;
  project_id: string;
  status: 'READY' | 'CLOSED';
  created_at: string;
  expires_at: string;
  actions: number;
  current_url: string;
  browser?: ChildProcess;
  ws_url?: string;
  user_data_dir?: string;
}

export class BrowserUseError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

function findChromium(): string | null {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/usr/local/bin/chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

async function reservePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as any;
      const port = address.port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function allowedHost(hostname: string): boolean {
  const allow = (process.env.COMPUTER_USE_BROWSER_ALLOWED_HOSTS || '').trim();
  if (!allow) return true;
  return allow.split(',').map(item => item.trim().toLowerCase()).filter(Boolean).includes(hostname.toLowerCase());
}

function assertSafeUrl(rawUrl: string): URL {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    throw new BrowserUseError('URL_INVALID', 'navigation URL is invalid');
  }
  if (!['http:', 'https:', 'data:'].includes(target.protocol)) {
    throw new BrowserUseError('URL_SCHEME_DENIED', `scheme ${target.protocol} is not allowed`);
  }
  if (target.protocol !== 'data:' && !allowedHost(target.hostname)) {
    throw new BrowserUseError('HOST_NOT_ALLOWED', `host ${target.hostname} is not in COMPUTER_USE_BROWSER_ALLOWED_HOSTS`);
  }
  return target;
}

async function waitForPage(port: number, timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const pages = (await response.json()) as any[];
        const page = pages.find(candidate => candidate.type === 'page' && candidate.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new BrowserUseError('BROWSER_UNAVAILABLE', 'Chromium DevTools endpoint did not become ready');
}

class CdpClient {
  private socket: any;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();

  constructor(wsUrl: string) {
    this.socket = new WebSocket(wsUrl);
  }

  async open(timeoutMs = 10000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new BrowserUseError('BROWSER_UNAVAILABLE', 'CDP websocket timed out')), timeoutMs);
      this.socket.once('open', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', (err: Error) => { clearTimeout(timer); reject(new BrowserUseError('BROWSER_UNAVAILABLE', err.message)); });
    });
    this.socket.on('message', (data: Buffer) => {
      let message: any;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id)!;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result);
      }
    });
  }

  send(method: string, params: Record<string, any> = {}, timeoutMs = 15000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BrowserUseError('BROWSER_TIMEOUT', `CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try { this.socket.close(); } catch {}
  }
}

export class BrowserUseRuntime {
  private sessions = new Map<string, BrowserSession>();
  private readonly baseDir: string;
  private readonly ttlMs: number;
  private readonly maxActions: number;

  constructor(options?: { baseDir?: string; ttlMs?: number; maxActions?: number }) {
    this.baseDir = options?.baseDir || path.resolve(process.cwd(), '.data', 'browser-use');
    this.ttlMs = options?.ttlMs || 30 * 60 * 1000;
    this.maxActions = options?.maxActions || 200;
  }

  async createSession(input: { tenant_id: string; project_id: string }): Promise<BrowserSession> {
    const binary = findChromium();
    if (!binary) {
      throw new BrowserUseError('BROWSER_UNAVAILABLE', 'Chromium is not installed in this runtime');
    }
    const id = `br_${crypto.randomBytes(8).toString('hex')}`;
    const userDataDir = path.join(this.baseDir, id, 'profile');
    fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    const port = await reservePort();
    const browser = spawn(binary, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ], { stdio: 'ignore' });
    browser.on('error', () => {});
    const deadline = Date.now() + 20000;
    try {
      const page = await waitForPage(port, 20000);
      const session: BrowserSession = {
        id,
        tenant_id: input.tenant_id,
        project_id: input.project_id,
        status: 'READY',
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + this.ttlMs).toISOString(),
        actions: 0,
        current_url: 'about:blank',
        browser,
        ws_url: page.webSocketDebuggerUrl,
        user_data_dir: userDataDir,
      };
      this.sessions.set(id, session);
      return this.publicSession(session);
    } catch (err) {
      try { browser.kill('SIGKILL'); } catch {}
      fs.rmSync(path.dirname(userDataDir), { recursive: true, force: true });
      throw err;
    } finally {
      void deadline;
    }
  }

  private publicSession(session: BrowserSession): BrowserSession {
    const { browser, ws_url, user_data_dir, ...safe } = session;
    return safe;
  }

  private get(sessionId: string, tenantId: string): BrowserSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.tenant_id !== tenantId) {
      throw new BrowserUseError('SESSION_NOT_FOUND', 'Browser session not found');
    }
    if (session.status === 'CLOSED' || Date.now() > new Date(session.expires_at).getTime() || !session.ws_url) {
      throw new BrowserUseError('SESSION_EXPIRED', 'Browser session is closed or expired');
    }
    if (session.actions >= this.maxActions) {
      throw new BrowserUseError('SESSION_ACTION_LIMIT', `session reached ${this.maxActions} actions`);
    }
    return session;
  }

  private async withCdp<T>(session: BrowserSession, action: (cdp: CdpClient) => Promise<T>): Promise<T> {
    const cdp = new CdpClient(session.ws_url!);
    await cdp.open();
    try {
      return await action(cdp);
    } finally {
      cdp.close();
    }
  }

  async navigate(sessionId: string, tenantId: string, rawUrl: string): Promise<{ url: string; title: string; ready_state: string }> {
    const session = this.get(sessionId, tenantId);
    const url = assertSafeUrl(rawUrl);
    return await this.withCdp(session, async (cdp) => {
      await cdp.send('Page.enable');
      await cdp.send('Page.navigate', { url: url.toString() });
      await new Promise(resolve => setTimeout(resolve, 800));
      const state = await cdp.send('Runtime.evaluate', {
        expression: 'JSON.stringify({url: location.href, title: document.title, ready: document.readyState})',
        returnByValue: true,
      });
      session.actions++;
      const parsed = JSON.parse(state.result.value || '{}');
      session.current_url = parsed.url || url.toString();
      return { url: parsed.url, title: parsed.title, ready_state: parsed.ready };
    });
  }

  async evaluate(sessionId: string, tenantId: string, expression: string): Promise<any> {
    const session = this.get(sessionId, tenantId);
    if (!expression.trim() || expression.length > 8000) {
      throw new BrowserUseError('EXPRESSION_INVALID', 'expression is empty or too long');
    }
    return await this.withCdp(session, async (cdp) => {
      const response = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      session.actions++;
      if (response.exceptionDetails) {
        throw new BrowserUseError('EVALUATE_FAILED', response.exceptionDetails.text || 'JavaScript evaluation failed');
      }
      return response.result?.value;
    });
  }

  async click(sessionId: string, tenantId: string, selector: string): Promise<any> {
    const escaped = JSON.stringify(selector);
    return await this.evaluate(
      sessionId,
      tenantId,
      `(() => { const el = document.querySelector(${escaped}); if (!el) throw new Error('selector not found'); el.click(); return true; })()`,
    );
  }

  async typeText(sessionId: string, tenantId: string, selector: string, text: string): Promise<any> {
    const escapedSelector = JSON.stringify(selector);
    const escapedText = JSON.stringify(text);
    return await this.evaluate(
      sessionId,
      tenantId,
      `(() => { const el = document.querySelector(${escapedSelector}); if (!el) throw new Error('selector not found'); el.value = ${escapedText}; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`,
    );
  }

  async screenshot(sessionId: string, tenantId: string): Promise<{ base64: string; bytes: number }> {
    const session = this.get(sessionId, tenantId);
    return await this.withCdp(session, async (cdp) => {
      const response = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      session.actions++;
      return { base64: response.data, bytes: Buffer.from(response.data, 'base64').byteLength };
    });
  }

  async dom(sessionId: string, tenantId: string): Promise<{ html: string }> {
    const html = await this.evaluate(sessionId, tenantId, 'document.documentElement.outerHTML');
    return { html: String(html || '') };
  }

  closeSession(sessionId: string, tenantId: string): BrowserSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.tenant_id !== tenantId) {
      throw new BrowserUseError('SESSION_NOT_FOUND', 'Browser session not found');
    }
    session.status = 'CLOSED';
    try { session.browser?.kill('SIGKILL'); } catch {}
    if (session.user_data_dir) {
      try {
        fs.rmSync(path.dirname(session.user_data_dir), {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      } catch {
        // Chromium may still hold profile files; cleanup is best effort.
      }
    }
    return this.publicSession(session);
  }
}

export const globalBrowserUseRuntime = new BrowserUseRuntime();
