/**
 * Computer Use runtime: isolated terminal + workspace files.
 *
 * Each session gets a private workspace directory and every shell command runs
 * inside a new user+network namespace (`unshare -n -r`), so commands cannot
 * reach the network. File tools only resolve inside the session workspace and
 * reject path traversal. Browser automation is not included here; callers must
 * not present this runtime as a browser agent.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface ComputerUseSession {
  id: string;
  tenant_id: string;
  project_id: string;
  workspace: string;
  status: 'READY' | 'CLOSED';
  created_at: string;
  expires_at: string;
  commands_run: number;
}

export class ComputerUseError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

export class ComputerUseRuntime {
  private sessions = new Map<string, ComputerUseSession>();
  private readonly baseDir: string;
  private readonly ttlMs: number;
  private readonly maxOutputBytes: number;
  private readonly maxFileBytes: number;

  constructor(options?: { baseDir?: string; ttlMs?: number; maxOutputBytes?: number; maxFileBytes?: number }) {
    this.baseDir = options?.baseDir || path.resolve(process.cwd(), '.data', 'computer-use');
    this.ttlMs = options?.ttlMs || 30 * 60 * 1000;
    this.maxOutputBytes = options?.maxOutputBytes || 64 * 1024;
    this.maxFileBytes = options?.maxFileBytes || 1024 * 1024;
  }

  createSession(input: { tenant_id: string; project_id: string }): ComputerUseSession {
    if (!input.tenant_id || !input.project_id) {
      throw new ComputerUseError('INVALID_SESSION', 'tenant_id and project_id are required');
    }
    this.pruneExpired();
    const id = `cu_${crypto.randomBytes(8).toString('hex')}`;
    const workspace = path.join(this.baseDir, id);
    fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const session: ComputerUseSession = {
      id,
      tenant_id: input.tenant_id,
      project_id: input.project_id,
      workspace,
      status: 'READY',
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + this.ttlMs).toISOString(),
      commands_run: 0,
    };
    this.sessions.set(id, session);
    return { ...session };
  }

  getSession(id: string, tenantId: string): ComputerUseSession {
    const session = this.sessions.get(id);
    if (!session || session.tenant_id !== tenantId) {
      throw new ComputerUseError('SESSION_NOT_FOUND', 'Computer Use session not found');
    }
    if (session.status === 'CLOSED' || Date.now() > new Date(session.expires_at).getTime()) {
      throw new ComputerUseError('SESSION_EXPIRED', 'Computer Use session is closed or expired');
    }
    return session;
  }

  closeSession(id: string, tenantId: string): ComputerUseSession {
    const session = this.getSession(id, tenantId);
    session.status = 'CLOSED';
    try {
      fs.rmSync(session.workspace, { recursive: true, force: true });
    } catch {
      // Workspace cleanup is best effort; the session is still closed.
    }
    return { ...session };
  }

  writeFile(id: string, tenantId: string, relativePath: string, content: string): { path: string; bytes: number } {
    const session = this.getSession(id, tenantId);
    const target = this.resolveInside(session, relativePath);
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > this.maxFileBytes) {
      throw new ComputerUseError('FILE_TOO_LARGE', `file exceeds ${this.maxFileBytes} bytes`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', mode: 0o600 });
    return { path: relativePath, bytes };
  }

  readFile(id: string, tenantId: string, relativePath: string): { path: string; content: string } {
    const session = this.getSession(id, tenantId);
    const target = this.resolveInside(session, relativePath);
    if (!fs.existsSync(target)) throw new ComputerUseError('FILE_NOT_FOUND', relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size > this.maxFileBytes) {
      throw new ComputerUseError('FILE_NOT_READABLE', 'file is missing, not a regular file, or too large');
    }
    return { path: relativePath, content: fs.readFileSync(target, 'utf8') };
  }

  listFiles(id: string, tenantId: string): string[] {
    const session = this.getSession(id, tenantId);
    const walk = (dir: string, prefix: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const entry of entries) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), relative));
        else if (entry.isFile()) out.push(relative);
      }
      return out;
    };
    return walk(session.workspace, '');
  }

  async runCommand(
    id: string,
    tenantId: string,
    command: string,
    timeoutMs = 10000,
  ): Promise<{ exit_code: number; stdout: string; stderr: string; duration_ms: number; network_isolated: true }> {
    const session = this.getSession(id, tenantId);
    if (!command.trim()) throw new ComputerUseError('INVALID_COMMAND', 'command is empty');
    if (command.length > 4096) throw new ComputerUseError('INVALID_COMMAND', 'command is too long');
    const timeout = Math.max(1000, Math.min(timeoutMs, 60000));
    const startedAt = Date.now();

    return await new Promise((resolve, reject) => {
      const child = spawn('unshare', ['-n', '-r', 'bash', '-lc', command], {
        cwd: session.workspace,
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          HOME: session.workspace,
          LANG: 'C.UTF-8',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let outputBytes = 0;
      const append = (chunk: Buffer, stream: 'out' | 'err') => {
        if (outputBytes >= this.maxOutputBytes) return;
        const text = chunk.toString('utf8').slice(0, this.maxOutputBytes - outputBytes);
        outputBytes += Buffer.byteLength(text);
        if (stream === 'out') stdout += text;
        else stderr += text;
      };
      child.stdout.on('data', (chunk: Buffer) => append(chunk, 'out'));
      child.stderr.on('data', (chunk: Buffer) => append(chunk, 'err'));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new ComputerUseError('COMMAND_TIMEOUT', `command exceeded ${timeout}ms`));
      }, timeout);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new ComputerUseError('SANDBOX_UNAVAILABLE', `failed to start isolated shell: ${err.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (
          code !== 0 &&
          stdout.length === 0 &&
          /unshare|operation not permitted|permission denied/i.test(stderr)
        ) {
          reject(new ComputerUseError('SANDBOX_UNAVAILABLE', `network namespace unavailable: ${stderr.trim().slice(0, 300)}`));
          return;
        }
        session.commands_run++;
        resolve({
          exit_code: code ?? -1,
          stdout,
          stderr,
          duration_ms: Date.now() - startedAt,
          network_isolated: true,
        });
      });
    });
  }

  private resolveInside(session: ComputerUseSession, relativePath: string): string {
    if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes('\0')) {
      throw new ComputerUseError('PATH_DENIED', 'path must be a relative path inside the workspace');
    }
    const target = path.resolve(session.workspace, relativePath);
    const root = path.resolve(session.workspace);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new ComputerUseError('PATH_DENIED', 'path escapes the session workspace');
    }
    return target;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (Date.now() > new Date(session.expires_at).getTime()) {
        session.status = 'CLOSED';
        try {
          fs.rmSync(session.workspace, { recursive: true, force: true });
        } catch {}
        this.sessions.delete(id);
      }
    }
  }
}

export const globalComputerUseRuntime = new ComputerUseRuntime();
