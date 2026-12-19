import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface ObjectRecord {
  id: string;
  tenant_id: string;
  project_id: string;
  key: string;
  sha256: string;
  size: number;
  mime_type: string;
  storage_path: string;
  metadata: Record<string, any>;
  created_at: string;
  created_by: string;
}

interface ObjectIndex {
  objects: ObjectRecord[];
  saved_at?: string;
}

export interface ObjectStoreOptions {
  rootDir?: string;
  indexFile?: string;
}

/**
 * Content-addressed object storage on the persistent disk. Identical bytes are
 * stored once under .data/objects/blobs/<sha256>; tenant/project visibility is
 * enforced by ObjectRecord metadata rather than by duplicating blobs.
 */
export class ObjectStore {
  private readonly rootDir: string;
  private readonly indexFile: string;
  private index: ObjectIndex = { objects: [] };

  constructor(options: ObjectStoreOptions = {}) {
    this.rootDir = options.rootDir || path.resolve(process.cwd(), '.data', 'objects');
    this.indexFile = options.indexFile || path.join(this.rootDir, 'index.json');
    this.loadIndex();
  }

  public put(input: {
    tenantId: string;
    projectId: string;
    key: string;
    bytes: Buffer;
    mimeType?: string;
    metadata?: Record<string, any>;
    createdBy: string;
  }): ObjectRecord {
    if (!input.bytes?.length) throw new Error('Object payload is empty.');
    if (input.bytes.length > 25 * 1024 * 1024) throw new Error('Object exceeds 25MB single-request limit.');
    const key = String(input.key || '').trim();
    if (!key || key.length > 512) throw new Error('Object key must be 1-512 characters.');
    const sha256 = crypto.createHash('sha256').update(input.bytes).digest('hex');
    const blobDir = path.join(this.rootDir, 'blobs');
    const blobPath = path.join(blobDir, sha256);
    fs.mkdirSync(blobDir, { recursive: true });
    if (!fs.existsSync(blobPath)) {
      const tmp = `${blobPath}.tmp`;
      fs.writeFileSync(tmp, input.bytes);
      fs.renameSync(tmp, blobPath);
    }
    const existing = this.index.objects.find(o =>
      o.tenant_id === input.tenantId && o.project_id === input.projectId && o.key === key,
    );
    const record: ObjectRecord = {
      id: existing?.id || `obj_${crypto.randomBytes(10).toString('hex')}`,
      tenant_id: input.tenantId,
      project_id: input.projectId,
      key,
      sha256,
      size: input.bytes.length,
      mime_type: input.mimeType || 'application/octet-stream',
      storage_path: path.relative(process.cwd(), blobPath),
      metadata: input.metadata || {},
      created_at: existing?.created_at || new Date().toISOString(),
      created_by: input.createdBy,
    };
    this.index.objects = this.index.objects.filter(o => o.id !== record.id);
    this.index.objects.push(record);
    this.saveIndex();
    return record;
  }

  public list(tenantId: string, projectId: string): ObjectRecord[] {
    return this.index.objects
      .filter(o => o.tenant_id === tenantId && o.project_id === projectId)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }

  public get(tenantId: string, projectId: string, objectId: string): ObjectRecord | null {
    const record = this.index.objects.find(o => o.id === objectId);
    if (!record || record.tenant_id !== tenantId || record.project_id !== projectId) return null;
    return record;
  }

  public read(tenantId: string, projectId: string, objectId: string): Buffer | null {
    const record = this.get(tenantId, projectId, objectId);
    if (!record) return null;
    const absolute = path.resolve(process.cwd(), record.storage_path);
    if (!fs.existsSync(absolute)) return null;
    const bytes = fs.readFileSync(absolute);
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actual !== record.sha256) throw new Error('OBJECT_CHECKSUM_MISMATCH');
    return bytes;
  }

  public delete(tenantId: string, projectId: string, objectId: string): boolean {
    const record = this.get(tenantId, projectId, objectId);
    if (!record) return false;
    this.index.objects = this.index.objects.filter(o => o.id !== objectId);
    const stillReferenced = this.index.objects.some(o => o.sha256 === record.sha256);
    if (!stillReferenced) {
      try { fs.unlinkSync(path.resolve(process.cwd(), record.storage_path)); } catch { /* already gone */ }
    }
    this.saveIndex();
    return true;
  }

  public status() {
    let totalBytes = 0;
    for (const record of this.index.objects) totalBytes += record.size;
    const blobs = this.index.objects.reduce((set, record) => set.add(record.sha256), new Set<string>());
    return {
      driver: 'CONTENT_ADDRESSED_FILESYSTEM',
      root_dir: path.relative(process.cwd(), this.rootDir),
      objects: this.index.objects.length,
      unique_blobs: blobs.size,
      logical_bytes: totalBytes,
    };
  }

  private loadIndex(): void {
    if (!fs.existsSync(this.indexFile)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf-8'));
      this.index = { objects: Array.isArray(parsed.objects) ? parsed.objects : [] };
    } catch {
      this.index = { objects: [] };
    }
  }

  private saveIndex(): void {
    fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
    const tmp = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ objects: this.index.objects, saved_at: new Date().toISOString() }, null, 2), 'utf-8');
    fs.renameSync(tmp, this.indexFile);
  }
}

export const globalObjectStore = new ObjectStore();
