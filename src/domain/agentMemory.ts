/**
 * Layered Agent memory.
 *
 * Five explicit tiers keep task context, durable facts and learned procedures
 * separate instead of mixing everything into one "memory" blob:
 *  - SESSION   current conversation / run context
 *  - WORKING   current plan, todos and intermediate results
 *  - EPISODIC  what happened in past runs, including failures
 *  - SEMANTIC  long-lived facts and knowledge
 *  - PROCEDURAL reusable successful workflows
 *
 * Scope is always tenant + project + agent. Retrieval filters on all three and
 * never leaks another tenant's entries. Expired entries are pruned on every
 * operation. The store is file-backed with atomic replace when a path is set.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type AgentMemoryKind = 'SESSION' | 'WORKING' | 'EPISODIC' | 'SEMANTIC' | 'PROCEDURAL';

export const AGENT_MEMORY_KINDS: AgentMemoryKind[] = ['SESSION', 'WORKING', 'EPISODIC', 'SEMANTIC', 'PROCEDURAL'];

export interface AgentMemoryEntry {
  id: string;
  tenant_id: string;
  project_id: string;
  agent_id: string;
  kind: AgentMemoryKind;
  key: string;
  content: string;
  tags: string[];
  importance: number;
  source_run_id?: string;
  created_at: string;
  updated_at: string;
  expires_at?: string;
  hit_count: number;
  last_accessed_at?: string;
}

export interface AgentMemoryInput {
  tenant_id: string;
  project_id: string;
  agent_id: string;
  kind: AgentMemoryKind;
  content: string;
  key?: string;
  tags?: string[];
  importance?: number;
  ttl_seconds?: number;
  source_run_id?: string;
}

export interface AgentMemorySearch {
  tenant_id: string;
  project_id: string;
  agent_id: string;
  query?: string;
  kinds?: AgentMemoryKind[];
  tags?: string[];
  limit?: number;
  now?: Date;
}

export interface AgentMemorySearchResult {
  entry: AgentMemoryEntry;
  score: number;
}

export class AgentMemoryError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'AgentMemoryError';
  }
}

function normalized(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenize(value: string): string[] {
  return normalized(value)
    .split(/[^a-z0-9\u4e00-\u9fff_.-]+/i)
    .filter((token) => token.length > 1);
}

function isMemoryKind(value: string): value is AgentMemoryKind {
  return (AGENT_MEMORY_KINDS as string[]).includes(value);
}

export class AgentMemoryStore {
  private entries: Map<string, AgentMemoryEntry> = new Map();
  private readonly persistFilePath: string | null;
  private lastSavedAt: string | null = null;
  private readonly encryptionKey: Buffer | null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      typeof process !== 'undefined' &&
      (process.env?.NODE_ENV === 'test' ||
        (Array.isArray(process.argv) && process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test')));
    this.encryptionKey = this.deriveEncryptionKey(process.env.MEMORY_ENCRYPTION_KEY);
    if (persistFilePath === null || (persistFilePath === undefined && isTestProcess)) {
      this.persistFilePath = null;
    } else {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'agent-memory-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      backend: this.persistFilePath ? ('file_wal' as const) : ('memory' as const),
      file_path: this.persistFilePath,
      last_saved_at: this.lastSavedAt,
      entries: this.entries.size,
      content_encryption: this.encryptionKey ? 'AES_256_GCM' : 'DISABLED',
    };
  }

  public applyRetention(params: {
    tenant_id: string;
    project_id: string;
    agent_id: string;
    max_entries_per_kind?: number;
    max_age_days?: number;
    now?: Date;
  }): { removed: number; remaining: number; by_kind: Record<string, number> } {
    this.validateScope(params);
    const now = params.now || new Date();
    const maxEntries = Math.max(1, Math.min(10_000, Number(params.max_entries_per_kind || 200)));
    const maxAgeDays = params.max_age_days === undefined ? undefined : Math.max(0, Number(params.max_age_days));
    let removed = 0;
    if (maxAgeDays !== undefined) {
      const cutoff = now.getTime() - maxAgeDays * 86_400_000;
      for (const [id, entry] of this.entries) {
        if (entry.tenant_id !== params.tenant_id || entry.project_id !== params.project_id || entry.agent_id !== params.agent_id) continue;
        if (Date.parse(entry.updated_at) < cutoff) {
          this.entries.delete(id);
          removed++;
        }
      }
    }
    const byKind: Record<string, number> = {};
    for (const kind of AGENT_MEMORY_KINDS) {
      const scoped = Array.from(this.entries.values())
        .filter(e => e.tenant_id === params.tenant_id && e.project_id === params.project_id && e.agent_id === params.agent_id && e.kind === kind)
        .sort((a, b) => b.importance - a.importance || Date.parse(b.updated_at) - Date.parse(a.updated_at));
      for (const entry of scoped.slice(maxEntries)) {
        this.entries.delete(entry.id);
        removed++;
      }
      byKind[kind] = Math.min(scoped.length, maxEntries);
    }
    if (removed) this.persist(now);
    return { removed, remaining: this.entries.size, by_kind: byKind };
  }

  public exportScope(params: {
    tenant_id: string;
    project_id: string;
    agent_id: string;
    kinds?: AgentMemoryKind[];
  }): { exported_at: string; entries: AgentMemoryEntry[] } {
    return {
      exported_at: new Date().toISOString(),
      entries: this.list(params),
    };
  }

  public purgeScope(params: {
    tenant_id: string;
    project_id: string;
    agent_id: string;
    kinds?: AgentMemoryKind[];
    tag?: string;
  }): { removed: number; remaining: number } {
    const targetIds = new Set(this.list(params).map(entry => entry.id));
    for (const id of targetIds) this.entries.delete(id);
    if (targetIds.size) this.persist(new Date());
    return { removed: targetIds.size, remaining: this.entries.size };
  }

  public remember(input: AgentMemoryInput, now: Date = new Date()): AgentMemoryEntry {
    this.validateScope(input);
    if (!isMemoryKind(input.kind)) {
      throw new AgentMemoryError('MEMORY_KIND_INVALID', `kind must be one of ${AGENT_MEMORY_KINDS.join(', ')}`);
    }
    const content = String(input.content || '').trim();
    if (!content) throw new AgentMemoryError('MEMORY_CONTENT_REQUIRED', 'content is required');
    if (content.length > 8000) throw new AgentMemoryError('MEMORY_CONTENT_TOO_LARGE', 'content exceeds 8000 characters');
    const importance = Number.isFinite(input.importance) ? Math.max(0, Math.min(1, Number(input.importance))) : 0.5;
    const key = String(input.key || '').trim() || normalized(content).slice(0, 120);
    const tags = Array.from(new Set((input.tags || []).map((tag) => String(tag).trim()).filter(Boolean))).slice(0, 12);
    this.prune(now);

    // Exact content/key in the same tier is an upsert, not a duplicate.
    for (const existing of this.entries.values()) {
      if (
        existing.tenant_id === input.tenant_id &&
        existing.project_id === input.project_id &&
        existing.agent_id === input.agent_id &&
        existing.kind === input.kind &&
        (existing.key === key || normalized(existing.content) === normalized(content))
      ) {
        existing.content = content;
        existing.tags = tags.length ? tags : existing.tags;
        existing.importance = Math.max(existing.importance, importance);
        existing.updated_at = now.toISOString();
        existing.last_accessed_at = existing.last_accessed_at || now.toISOString();
        if (input.ttl_seconds && input.ttl_seconds > 0) {
          existing.expires_at = new Date(now.getTime() + input.ttl_seconds * 1000).toISOString();
        }
        this.persist(now);
        return { ...existing };
      }
    }

    const entry: AgentMemoryEntry = {
      id: `mem_${crypto.randomBytes(8).toString('hex')}`,
      tenant_id: input.tenant_id,
      project_id: input.project_id,
      agent_id: input.agent_id,
      kind: input.kind,
      key,
      content,
      tags,
      importance,
      source_run_id: input.source_run_id,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      expires_at: input.ttl_seconds && input.ttl_seconds > 0
        ? new Date(now.getTime() + input.ttl_seconds * 1000).toISOString()
        : undefined,
      hit_count: 0,
    };
    this.entries.set(entry.id, entry);
    this.persist(now);
    return { ...entry };
  }

  public list(params: {
    tenant_id: string;
    project_id: string;
    agent_id: string;
    kinds?: AgentMemoryKind[];
    tag?: string;
    now?: Date;
  }): AgentMemoryEntry[] {
    this.validateScope(params);
    this.prune(params.now || new Date());
    const kinds = params.kinds?.filter(isMemoryKind) || [];
    const tag = String(params.tag || '').toLowerCase();
    return Array.from(this.entries.values())
      .filter((entry) =>
        entry.tenant_id === params.tenant_id &&
        entry.project_id === params.project_id &&
        entry.agent_id === params.agent_id &&
        (kinds.length === 0 || kinds.includes(entry.kind)) &&
        (!tag || entry.tags.some((entryTag) => entryTag.toLowerCase() === tag)),
      )
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((entry) => ({ ...entry }));
  }

  public search(input: AgentMemorySearch): AgentMemorySearchResult[] {
    this.validateScope(input);
    const now = input.now || new Date();
    this.prune(now);
    const queryTokens = tokenize(input.query || '');
    const tags = (input.tags || []).map((tag) => tag.toLowerCase());
    const kinds = input.kinds?.filter(isMemoryKind) || [];
    const limit = Math.max(1, Math.min(50, Number(input.limit || 8)));

    const results: AgentMemorySearchResult[] = [];
    for (const entry of this.entries.values()) {
      if (entry.tenant_id !== input.tenant_id || entry.project_id !== input.project_id || entry.agent_id !== input.agent_id) continue;
      if (kinds.length && !kinds.includes(entry.kind)) continue;
      if (tags.length && !tags.some((tag) => entry.tags.map((t) => t.toLowerCase()).includes(tag))) continue;

      const haystack = normalized(`${entry.key} ${entry.content} ${entry.tags.join(' ')}`);
      let lexical = 0;
      for (const token of queryTokens) {
        if (haystack.includes(token)) lexical += 1;
      }
      const keywordScore = queryTokens.length ? lexical / queryTokens.length : 0;
      const recencyDays = Math.max(0, (now.getTime() - new Date(entry.updated_at).getTime()) / 86_400_000);
      const recencyScore = 1 / (1 + recencyDays);
      const usageScore = Math.min(1, entry.hit_count / 10);
      const score = keywordScore * 0.62 + recencyScore * 0.23 + usageScore * 0.05 + entry.importance * 0.10;
      if (queryTokens.length && lexical === 0) continue;
      results.push({ entry: { ...entry }, score: Number(score.toFixed(4)) });
    }
    results.sort((a, b) => b.score - a.score || b.entry.updated_at.localeCompare(a.entry.updated_at));
    return results.slice(0, limit).map((item) => {
      const stored = this.entries.get(item.entry.id);
      if (stored) {
        stored.hit_count += 1;
        stored.last_accessed_at = now.toISOString();
      }
      return item;
    });
  }

  /**
   * Merge duplicate semantic/procedural memories and expire stale working /
   * session entries. Returns a consolidation summary; the surviving entries
   * are the newest exact-content match in their tier.
   */
  public consolidate(params: {
    tenant_id: string;
    project_id: string;
    agent_id: string;
    now?: Date;
  }): { merged: number; removed: string[]; remaining: number } {
    this.validateScope(params);
    const now = params.now || new Date();
    this.prune(now);
    let merged = 0;
    const removed: string[] = [];
    const survivors: AgentMemoryEntry[] = [];
    const candidates = Array.from(this.entries.values())
      .filter((entry) =>
        entry.tenant_id === params.tenant_id &&
        entry.project_id === params.project_id &&
        entry.agent_id === params.agent_id &&
        (entry.kind === 'SEMANTIC' || entry.kind === 'PROCEDURAL'),
      )
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

    for (const entry of candidates) {
      const tokens = new Set(tokenize(entry.content));
      const match = survivors.find((survivor) => {
        if (survivor.kind !== entry.kind) return false;
        if (normalized(survivor.content) === normalized(entry.content)) return true;
        const other = new Set(tokenize(survivor.content));
        if (tokens.size === 0 || other.size === 0) return false;
        let intersection = 0;
        for (const token of tokens) if (other.has(token)) intersection += 1;
        const union = tokens.size + other.size - intersection;
        return union > 0 && intersection / union >= 0.9;
      });
      if (!match) {
        survivors.push(entry);
        continue;
      }
      // Keep the entry with higher importance; tie goes to the newer update.
      const keep = match.importance >= entry.importance ? match : entry;
      const drop = keep === match ? entry : match;
      if (keep === entry) {
        const idx = survivors.indexOf(match);
        survivors[idx] = entry;
      }
      this.entries.delete(drop.id);
      removed.push(drop.id);
      keep.importance = Math.max(keep.importance, drop.importance);
      keep.hit_count += drop.hit_count;
      keep.tags = Array.from(new Set([...keep.tags, ...drop.tags]));
      keep.updated_at = now.toISOString();
      merged += 1;
    }
    this.persist(now);
    return { merged, removed, remaining: this.entries.size };
  }

  public forget(params: { tenant_id: string; project_id: string; agent_id: string; memory_id: string }): boolean {
    this.validateScope(params);
    const entry = this.entries.get(params.memory_id);
    if (!entry || entry.tenant_id !== params.tenant_id || entry.project_id !== params.project_id || entry.agent_id !== params.agent_id) {
      return false;
    }
    this.entries.delete(params.memory_id);
    this.persist(new Date());
    return true;
  }

  public prune(now: Date = new Date()): number {
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (entry.expires_at && new Date(entry.expires_at).getTime() <= now.getTime()) {
        this.entries.delete(id);
        removed += 1;
      }
    }
    if (removed) this.persist(now);
    return removed;
  }

  private validateScope(input: { tenant_id?: string; project_id?: string; agent_id?: string }) {
    if (!String(input.tenant_id || '').trim() || !String(input.project_id || '').trim() || !String(input.agent_id || '').trim()) {
      throw new AgentMemoryError('MEMORY_SCOPE_REQUIRED', 'tenant_id, project_id and agent_id are required');
    }
  }

  private deriveEncryptionKey(secret?: string): Buffer | null {
    const value = String(secret || '').trim();
    if (!value) return null;
    return crypto.createHash('sha256').update(value).digest();
  }

  private encryptContent(content: string): string {
    if (!this.encryptionKey) return content;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
  }

  private decryptContent(payload: string): string | null {
    if (!this.encryptionKey) return null;
    try {
      const [version, ivText, tagText, cipherText] = payload.split(':');
      if (version !== 'v1' || !ivText || !tagText || !cipherText) return null;
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(ivText, 'base64'));
      decipher.setAuthTag(Buffer.from(tagText, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(cipherText, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  private loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.persistFilePath, 'utf8')) as {
        saved_at?: string;
        entries?: AgentMemoryEntry[];
      };
      this.lastSavedAt = parsed.saved_at || null;
      for (const entry of parsed.entries || []) {
        if (!entry?.id || !isMemoryKind(String(entry.kind))) continue;
        if (!entry.tenant_id || !entry.project_id || !entry.agent_id) continue;
        let content = String((entry as any).content || '');
        const encrypted = (entry as any).content_enc;
        if (encrypted) {
          const decrypted = this.decryptContent(String(encrypted));
          if (decrypted === null) continue;
          content = decrypted;
        }
        const { content_enc, ...rest } = entry as any;
        this.entries.set(entry.id, { ...rest, content });
      }
      this.prune(new Date());
    } catch {
      // A corrupt WAL is not silently trusted; start empty.
      this.entries.clear();
    }
  }

  private persist(now: Date = new Date()): void {
    if (!this.persistFilePath) return;
    fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
    const entries = Array.from(this.entries.values()).map(entry => {
      if (!this.encryptionKey) return entry;
      const { content, ...rest } = entry;
      return { ...rest, content_enc: this.encryptContent(content) };
    });
    const payload = JSON.stringify({
      saved_at: now.toISOString(),
      encryption: this.encryptionKey ? 'AES_256_GCM' : 'NONE',
      entries,
    }, null, 2);
    const tmpPath = `${this.persistFilePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.persistFilePath);
    this.lastSavedAt = now.toISOString();
  }
}

export const globalAgentMemory = new AgentMemoryStore();
