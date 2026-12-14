import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Principal } from '../contracts/types';
import { validateExternalHttpsUrl } from './pluginOAuth';
import { DataSanitizer } from './sanitizer';

export type ExternalAiProtocol = 'REST' | 'OPENAPI' | 'MCP' | 'A2A' | 'WEBHOOK' | 'OPENAI_COMPAT';
export type ExternalAiAuthType = 'API_KEY' | 'BEARER_TOKEN' | 'OAUTH2' | 'MTLS' | 'NONE';
export type ExternalAiHealthStatus = 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'OFFLINE' | 'UNCONFIGURED';

export interface ExternalAiCapabilityItem {
  name: string;
  description: string;
  protocol: ExternalAiProtocol;
  read_only: boolean;
}

export interface ExternalAiAgentRecord {
  id: string;
  tenant_id: string;
  name: string;
  name_zh: string;
  description: string;
  endpoint_url: string;
  protocol: ExternalAiProtocol;
  protocol_verified: boolean;
  auth_type: ExternalAiAuthType;
  oauth_client_id?: string;
  oauth_token_url?: string;
  scopes: string[];
  allowed_project_ids: string[];
  tool_allowlist: string[];
  timeout_ms: number;
  max_tokens_per_call: number;
  max_cost_usd_per_call: number;
  daily_budget_usd: number;
  spent_today_usd: number;
  reserved_today_usd: number;
  enabled: boolean;
  health_status: ExternalAiHealthStatus;
  health_message?: string;
  last_tested_at?: string;
  discovered_capabilities: ExternalAiCapabilityItem[];
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ExternalAiAgentPublic extends ExternalAiAgentRecord {
  has_secret: boolean;
  secret_masked?: string;
  has_callback_secret: boolean;
  remaining_daily_budget_usd: number;
}

interface ExternalAiSecretVaultEntry {
  api_key?: string;
  bearer_token?: string;
  oauth_client_secret?: string;
  callback_signing_secret?: string;
  updated_at: string;
}

export interface ExternalAiExecutionRecord {
  exec_id: string;
  agent_id: string;
  agent_name: string;
  tenant_id: string;
  project_id: string;
  actor_id: string;
  trace_id: string;
  request_id: string;
  protocol: ExternalAiProtocol;
  prompt_preview: string;
  requested_tools: string[];
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT';
  reserved_cost_usd: number;
  actual_cost_usd: number;
  tokens_used: number;
  result_summary?: string;
  logs: string[];
  untrusted_data: true;
  created_at: string;
  completed_at?: string;
}

const MAX_EXTERNAL_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB guard

function maskSecret(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-3)}`;
}

async function readBoundedText(resp: Response, maxBytes = MAX_EXTERNAL_RESPONSE_BYTES): Promise<{ text: string; truncated: boolean }> {
  const reader = resp.body?.getReader();
  if (!reader) {
    const txt = await resp.text();
    if (Buffer.byteLength(txt, 'utf8') > maxBytes) {
      return { text: txt.slice(0, maxBytes), truncated: true };
    }
    return { text: txt, truncated: false };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      if (total + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  }
  return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), truncated };
}

export class ExternalAiGatewayService {
  private agents = new Map<string, ExternalAiAgentRecord>();
  private vault = new Map<string, ExternalAiSecretVaultEntry>();
  private executions = new Map<string, ExternalAiExecutionRecord>();
  private persistFilePath: string | null;
  public lastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    this.persistFilePath = null;
    this.seedDefaults();
    if (!(persistFilePath === null || (persistFilePath === undefined && isTestProcess))) {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'external-ai-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      status: 'UP',
      type: this.persistFilePath ? 'PERSISTENT_DISK_WAL' : 'IN_MEMORY_TEST_ISOLATED',
      file_path: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : null,
      agents_count: this.agents.size,
      executions_count: this.executions.size,
      last_checkpoint_at: this.lastSavedAt,
    };
  }

  public loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data !== 'object') return;
      if (Array.isArray(data.agents)) {
        for (const a of data.agents as ExternalAiAgentRecord[]) {
          if (a?.id) this.agents.set(a.id, a);
        }
      }
      if (data.vault && typeof data.vault === 'object') {
        for (const [k, v] of Object.entries(data.vault)) {
          if (v && typeof v === 'object') this.vault.set(k, v as ExternalAiSecretVaultEntry);
        }
      }
      if (Array.isArray(data.executions)) {
        for (const e of data.executions as ExternalAiExecutionRecord[]) {
          if (e?.exec_id) this.executions.set(e.exec_id, e);
        }
      }
      this.lastSavedAt = typeof data.saved_at === 'string' ? data.saved_at : new Date().toISOString();
    } catch {
      // Ignore corrupt WAL
    }
  }

  public saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
      const nowIso = new Date().toISOString();
      const vaultObj: Record<string, ExternalAiSecretVaultEntry> = {};
      for (const [k, v] of this.vault.entries()) vaultObj[k] = v;
      const payload = {
        saved_at: nowIso,
        agents: Array.from(this.agents.values()),
        vault: vaultObj,
        executions: Array.from(this.executions.values()).slice(-100),
      };
      fs.writeFileSync(this.persistFilePath, JSON.stringify(payload, null, 2), 'utf-8');
      this.lastSavedAt = nowIso;
    } catch {
      // Non-fatal WAL write failure
    }
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();
    // Seed transparent unconfigured/example templates with zero hardcoded live keys
    const seeds: ExternalAiAgentRecord[] = [
      {
        id: 'ext_agent_a2a_research',
        tenant_id: 'tenant_acme_corp',
        name: 'Enterprise Research A2A Agent',
        name_zh: '企业外部 A2A 研究代理',
        description: 'External A2A protocol partner agent for multi-step market & architecture research (configure credentials before live test).',
        endpoint_url: 'https://agents.partner-example.com/a2a/v1/tasks',
        protocol: 'A2A',
        protocol_verified: false,
        auth_type: 'OAUTH2',
        oauth_client_id: '',
        oauth_token_url: 'https://auth.partner-example.com/oauth/token',
        scopes: ['a2a.tasks.read', 'a2a.tasks.write'],
        allowed_project_ids: ['proj_data_connectors', 'proj_infra_ops'],
        tool_allowlist: ['read_report', 'web_search'],
        timeout_ms: 15000,
        max_tokens_per_call: 4096,
        max_cost_usd_per_call: 0.5,
        daily_budget_usd: 10.0,
        spent_today_usd: 0,
        reserved_today_usd: 0,
        enabled: true,
        health_status: 'UNCONFIGURED',
        health_message: '未配置 OAuth 2.0 Client Secret / Endpoint 联调凭据，请编辑并完成连接测试。',
        discovered_capabilities: [],
        created_by: 'usr_platform_admin',
        created_at: now,
        updated_at: now,
      },
      {
        id: 'ext_agent_mcp_security',
        tenant_id: 'tenant_acme_corp',
        name: 'External MCP Compliance Auditor',
        name_zh: '外部 MCP 安全合规代理',
        description: 'Remote MCP server exposing read-only CVE & SBOM audit tools under project-scoped tool allowlist.',
        endpoint_url: 'https://mcp-audit.partner-example.com/sse',
        protocol: 'MCP',
        protocol_verified: false,
        auth_type: 'BEARER_TOKEN',
        scopes: ['mcp:tools:list', 'mcp:tools:call'],
        allowed_project_ids: ['proj_sec_compliance', 'proj_infra_ops', 'proj_baremetal_cloud'],
        tool_allowlist: ['sbom_scan_readonly', 'cve_lookup'],
        timeout_ms: 12000,
        max_tokens_per_call: 4096,
        max_cost_usd_per_call: 0.25,
        daily_budget_usd: 5.0,
        spent_today_usd: 0,
        reserved_today_usd: 0,
        enabled: true,
        health_status: 'UNCONFIGURED',
        health_message: '未配置服务端 Bearer Token，请在凭据 Vault 中补充后测试连通性。',
        discovered_capabilities: [],
        created_by: 'usr_platform_admin',
        created_at: now,
        updated_at: now,
      },
    ];

    for (const s of seeds) {
      this.agents.set(s.id, s);
    }
  }

  private toPublic(rec: ExternalAiAgentRecord): ExternalAiAgentPublic {
    const sec = this.vault.get(rec.id);
    const rawSecret = sec?.api_key || sec?.bearer_token || sec?.oauth_client_secret;
    const remaining = Math.max(0, Number((rec.daily_budget_usd - rec.spent_today_usd - rec.reserved_today_usd).toFixed(4)));
    return {
      ...rec,
      has_secret: Boolean(rawSecret),
      secret_masked: maskSecret(rawSecret),
      has_callback_secret: Boolean(sec?.callback_signing_secret),
      remaining_daily_budget_usd: remaining,
    };
  }

  public listAgents(principal: Principal, projectId?: string): ExternalAiAgentPublic[] {
    return Array.from(this.agents.values())
      .filter((a) => {
        if (a.tenant_id !== principal.tenant_id) return false;
        if (projectId && !a.allowed_project_ids.includes(projectId)) return false;
        return true;
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((a) => this.toPublic(a));
  }

  public getAgent(principal: Principal, agentId: string): ExternalAiAgentPublic | null {
    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) return null;
    return this.toPublic(rec);
  }

  public listExecutions(principal: Principal, projectId?: string): ExternalAiExecutionRecord[] {
    return Array.from(this.executions.values())
      .filter((e) => {
        if (e.tenant_id !== principal.tenant_id) return false;
        if (projectId && e.project_id !== projectId) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 100);
  }

  public registerAgent(
    principal: Principal,
    input: {
      name: string;
      name_zh?: string;
      description?: string;
      endpoint_url: string;
      protocol: ExternalAiProtocol;
      auth_type: ExternalAiAuthType;
      secret_value?: string;
      oauth_client_id?: string;
      oauth_token_url?: string;
      callback_signing_secret?: string;
      scopes?: string[];
      allowed_project_ids?: string[];
      tool_allowlist?: string[];
      timeout_ms?: number;
      max_tokens_per_call?: number;
      max_cost_usd_per_call?: number;
      daily_budget_usd?: number;
    },
  ): { ok: true; agent: ExternalAiAgentPublic } | { ok: false; status: number; code: string; message: string } {
    if (!principal.grants.includes('CONNECTOR_ADMIN') && !principal.grants.includes('AGENT_EDIT') && principal.role !== 'PLATFORM_ADMIN') {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Principal lacks CONNECTOR_ADMIN / AGENT_EDIT permission.' };
    }
    const name = (input.name || '').trim();
    if (!name) {
      return { ok: false, status: 400, code: 'INVALID_AGENT_NAME', message: 'External Agent name is required.' };
    }

    const endpointCheck = validateExternalHttpsUrl(input.endpoint_url);
    if (!endpointCheck.valid) {
      return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: endpointCheck.reason || 'Endpoint URL rejected by SSRF policy.' };
    }

    if (input.oauth_token_url) {
      const tokenUrlCheck = validateExternalHttpsUrl(input.oauth_token_url);
      if (!tokenUrlCheck.valid) {
        return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: `OAuth token_url rejected: ${tokenUrlCheck.reason}` };
      }
    }

    const id = `ext_agent_${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    const needsSecret = input.auth_type === 'API_KEY' || input.auth_type === 'BEARER_TOKEN' || input.auth_type === 'OAUTH2';
    const hasProvidedSecret = Boolean(input.secret_value?.trim());

    const allowedProjects = Array.isArray(input.allowed_project_ids) && input.allowed_project_ids.length > 0
      ? input.allowed_project_ids.filter((pid) => principal.project_ids.includes(pid) || principal.role === 'PLATFORM_ADMIN')
      : [principal.active_project_id || 'proj_infra_ops'];

    const rec: ExternalAiAgentRecord = {
      id,
      tenant_id: principal.tenant_id,
      name,
      name_zh: (input.name_zh || name).trim(),
      description: (input.description || '').trim() || `External ${input.protocol} agent registered via Gateway.`,
      endpoint_url: input.endpoint_url.trim(),
      protocol: input.protocol,
      protocol_verified: false,
      auth_type: input.auth_type,
      oauth_client_id: input.oauth_client_id?.trim() || undefined,
      oauth_token_url: input.oauth_token_url?.trim() || undefined,
      scopes: Array.isArray(input.scopes) ? input.scopes.map((s) => s.trim()).filter(Boolean) : [],
      allowed_project_ids: allowedProjects,
      tool_allowlist: Array.isArray(input.tool_allowlist) ? input.tool_allowlist.map((t) => t.trim()).filter(Boolean) : [],
      timeout_ms: Math.min(Math.max(Number(input.timeout_ms) || 15000, 1000), 60000),
      max_tokens_per_call: Math.min(Math.max(Number(input.max_tokens_per_call) || 4096, 128), 128000),
      max_cost_usd_per_call: Math.min(Math.max(Number(input.max_cost_usd_per_call) || 0.5, 0.01), 100),
      daily_budget_usd: Math.min(Math.max(Number(input.daily_budget_usd) || 10, 0.1), 10000),
      spent_today_usd: 0,
      reserved_today_usd: 0,
      enabled: true,
      health_status: needsSecret && !hasProvidedSecret ? 'UNCONFIGURED' : 'UNKNOWN',
      health_message: needsSecret && !hasProvidedSecret ? '请补充服务端密钥后运行连接测试。' : '已注册，等待执行连接测试。',
      discovered_capabilities: [],
      created_by: principal.actor_id,
      created_at: now,
      updated_at: now,
    };

    if (hasProvidedSecret || input.callback_signing_secret) {
      const vaultEntry: ExternalAiSecretVaultEntry = { updated_at: now };
      if (input.secret_value?.trim()) {
        if (input.auth_type === 'API_KEY') vaultEntry.api_key = input.secret_value.trim();
        else if (input.auth_type === 'OAUTH2') vaultEntry.oauth_client_secret = input.secret_value.trim();
        else vaultEntry.bearer_token = input.secret_value.trim();
      }
      if (input.callback_signing_secret?.trim()) {
        vaultEntry.callback_signing_secret = input.callback_signing_secret.trim();
      }
      this.vault.set(id, vaultEntry);
    }

    this.agents.set(id, rec);
    this.saveToDisk();
    return { ok: true, agent: this.toPublic(rec) };
  }

  public updateAgent(
    principal: Principal,
    agentId: string,
    patch: {
      name?: string;
      name_zh?: string;
      description?: string;
      endpoint_url?: string;
      protocol?: ExternalAiProtocol;
      auth_type?: ExternalAiAuthType;
      secret_value?: string;
      callback_signing_secret?: string;
      oauth_client_id?: string;
      oauth_token_url?: string;
      allowed_project_ids?: string[];
      tool_allowlist?: string[];
      timeout_ms?: number;
      daily_budget_usd?: number;
      max_cost_usd_per_call?: number;
    },
  ): { ok: true; agent: ExternalAiAgentPublic } | { ok: false; status: number; code: string; message: string } {
    if (!principal.grants.includes('CONNECTOR_ADMIN') && !principal.grants.includes('AGENT_EDIT') && principal.role !== 'PLATFORM_ADMIN') {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Principal lacks permission to update External Agent.' };
    }
    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'EXTERNAL_AGENT_NOT_FOUND', message: 'External Agent not found.' };
    }

    if (patch.endpoint_url) {
      const check = validateExternalHttpsUrl(patch.endpoint_url);
      if (!check.valid) {
        return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: check.reason || 'Endpoint URL rejected by SSRF policy.' };
      }
      rec.endpoint_url = patch.endpoint_url.trim();
      rec.protocol_verified = false;
    }
    if (patch.oauth_token_url) {
      const tokenCheck = validateExternalHttpsUrl(patch.oauth_token_url);
      if (!tokenCheck.valid) {
        return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: `OAuth token_url rejected: ${tokenCheck.reason}` };
      }
      rec.oauth_token_url = patch.oauth_token_url.trim();
    }

    if (patch.name?.trim()) rec.name = patch.name.trim();
    if (patch.name_zh?.trim()) rec.name_zh = patch.name_zh.trim();
    if (typeof patch.description === 'string') rec.description = patch.description.trim();
    if (patch.protocol) {
      rec.protocol = patch.protocol;
      rec.protocol_verified = false;
    }
    if (patch.auth_type) rec.auth_type = patch.auth_type;
    if (typeof patch.oauth_client_id === 'string') rec.oauth_client_id = patch.oauth_client_id.trim() || undefined;
    if (Array.isArray(patch.allowed_project_ids) && patch.allowed_project_ids.length > 0) {
      rec.allowed_project_ids = patch.allowed_project_ids;
    }
    if (Array.isArray(patch.tool_allowlist)) rec.tool_allowlist = patch.tool_allowlist;
    if (patch.timeout_ms !== undefined) rec.timeout_ms = Math.min(Math.max(Number(patch.timeout_ms) || 15000, 1000), 60000);
    if (patch.daily_budget_usd !== undefined) rec.daily_budget_usd = Math.min(Math.max(Number(patch.daily_budget_usd) || 10, 0.1), 10000);
    if (patch.max_cost_usd_per_call !== undefined) rec.max_cost_usd_per_call = Math.min(Math.max(Number(patch.max_cost_usd_per_call) || 0.5, 0.01), 100);

    const now = new Date().toISOString();
    rec.updated_at = now;

    if (patch.secret_value?.trim() || patch.callback_signing_secret?.trim()) {
      const existingVault = this.vault.get(agentId) || { updated_at: now };
      if (patch.secret_value?.trim()) {
        if (rec.auth_type === 'API_KEY') existingVault.api_key = patch.secret_value.trim();
        else if (rec.auth_type === 'OAUTH2') existingVault.oauth_client_secret = patch.secret_value.trim();
        else existingVault.bearer_token = patch.secret_value.trim();
      }
      if (patch.callback_signing_secret?.trim()) {
        existingVault.callback_signing_secret = patch.callback_signing_secret.trim();
      }
      existingVault.updated_at = now;
      this.vault.set(agentId, existingVault);
      if (rec.health_status === 'UNCONFIGURED') {
        rec.health_status = 'UNKNOWN';
        rec.health_message = '凭据已更新，请执行连接测试以核验真实连通性。';
      }
    }
    this.saveToDisk();

    return { ok: true, agent: this.toPublic(rec) };
  }

  public toggleAgent(
    principal: Principal,
    agentId: string,
  ): { ok: true; agent: ExternalAiAgentPublic } | { ok: false; status: number; code: string; message: string } {
    if (!principal.grants.includes('CONNECTOR_ADMIN') && principal.role !== 'PLATFORM_ADMIN') {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Principal lacks CONNECTOR_ADMIN permission.' };
    }
    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'EXTERNAL_AGENT_NOT_FOUND', message: 'External Agent not found.' };
    }
    rec.enabled = !rec.enabled;
    rec.updated_at = new Date().toISOString();
    this.saveToDisk();
    return { ok: true, agent: this.toPublic(rec) };
  }

  public deleteAgent(
    principal: Principal,
    agentId: string,
  ): { ok: true } | { ok: false; status: number; code: string; message: string } {
    if (!principal.grants.includes('CONNECTOR_ADMIN') && principal.role !== 'PLATFORM_ADMIN') {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Principal lacks CONNECTOR_ADMIN permission.' };
    }
    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'EXTERNAL_AGENT_NOT_FOUND', message: 'External Agent not found.' };
    }
    this.agents.delete(agentId);
    this.vault.delete(agentId);
    this.saveToDisk();
    return { ok: true };
  }

  private buildOutboundAuthHeaders(rec: ExternalAiAgentRecord): Record<string, string> {
    const sec = this.vault.get(rec.id);
    const headers: Record<string, string> = {
      'User-Agent': 'AI-Agent-Stack-ExternalGateway/2.0',
      Accept: 'application/json',
    };
    if (rec.auth_type === 'API_KEY' && sec?.api_key) {
      headers['X-API-Key'] = sec.api_key;
    } else if (rec.auth_type === 'BEARER_TOKEN' && sec?.bearer_token) {
      headers.Authorization = `Bearer ${sec.bearer_token}`;
    } else if (rec.auth_type === 'OAUTH2' && sec?.oauth_client_secret) {
      headers.Authorization = `Bearer ${sec.oauth_client_secret}`;
    }
    return headers;
  }

  public async testAndDiscover(
    principal: Principal,
    agentId: string,
    opts: { fetchImpl?: typeof fetch } = {},
  ): Promise<
    | { ok: true; agent: ExternalAiAgentPublic; latency_ms: number; discovered_capabilities: ExternalAiCapabilityItem[] }
    | { ok: false; status: number; code: string; message: string; agent?: ExternalAiAgentPublic }
  > {
    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'EXTERNAL_AGENT_NOT_FOUND', message: 'External Agent not found.' };
    }

    const urlCheck = validateExternalHttpsUrl(rec.endpoint_url);
    if (!urlCheck.valid) {
      rec.health_status = 'OFFLINE';
      rec.health_message = `SSRF 拦截: ${urlCheck.reason}`;
      return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: urlCheck.reason || 'Endpoint rejected.', agent: this.toPublic(rec) };
    }

    const sec = this.vault.get(rec.id);
    const missingCred =
      (rec.auth_type === 'API_KEY' && !sec?.api_key) ||
      (rec.auth_type === 'BEARER_TOKEN' && !sec?.bearer_token) ||
      (rec.auth_type === 'OAUTH2' && !sec?.oauth_client_secret);

    if (missingCred) {
      rec.health_status = 'UNCONFIGURED';
      rec.protocol_verified = false;
      rec.last_tested_at = new Date().toISOString();
      rec.health_message = `认证类型 ${rec.auth_type} 缺少服务端密钥，请先在 Vault 中配置凭据。`;
      return {
        ok: false,
        status: 412,
        code: 'EXTERNAL_AGENT_CREDENTIALS_MISSING',
        message: rec.health_message,
        agent: this.toPublic(rec),
      };
    }

    const fetchFn = opts.fetchImpl || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(rec.timeout_ms, 8000));
    const t0 = Date.now();
    try {
      const resp = await fetchFn(rec.endpoint_url, {
        method: 'GET',
        headers: this.buildOutboundAuthHeaders(rec),
        redirect: 'error',
        signal: controller.signal,
      });
      const latency = Date.now() - t0;
      const { text } = await readBoundedText(resp);

      if (!resp.ok) {
        rec.health_status = 'DEGRADED';
        rec.protocol_verified = false;
        rec.last_tested_at = new Date().toISOString();
        rec.health_message = `HTTP ${resp.status}: ${DataSanitizer.sanitizeString(text.slice(0, 180))}`;
        return {
          ok: false,
          status: 502,
          code: 'EXTERNAL_AGENT_PROBE_FAILED',
          message: rec.health_message,
          agent: this.toPublic(rec),
        };
      }

      // Honest protocol capability detection (never mark plain REST as verified A2A/MCP without protocol payload)
      let capabilities: ExternalAiCapabilityItem[] = [];
      let protocolVerified = false;
      try {
        const parsed = JSON.parse(text);
        if (rec.protocol === 'A2A' && Array.isArray(parsed?.skills || parsed?.capabilities)) {
          const items = parsed.skills || parsed.capabilities;
          capabilities = items.slice(0, 20).map((it: any) => ({
            name: String(it.id || it.name || 'a2a_skill'),
            description: DataSanitizer.sanitizeString(String(it.description || '')),
            protocol: 'A2A',
            read_only: true,
          }));
          protocolVerified = true;
        } else if (rec.protocol === 'MCP' && Array.isArray(parsed?.tools)) {
          capabilities = parsed.tools.slice(0, 20).map((t: any) => ({
            name: String(t.name || 'mcp_tool'),
            description: DataSanitizer.sanitizeString(String(t.description || '')),
            protocol: 'MCP',
            read_only: !/delete|write|destroy|exec/i.test(String(t.name || '')),
          }));
          protocolVerified = true;
        } else if (rec.protocol === 'OPENAPI' && parsed?.paths && typeof parsed.paths === 'object') {
          capabilities = Object.keys(parsed.paths).slice(0, 20).map((p) => ({
            name: p,
            description: `OpenAPI Path ${p}`,
            protocol: 'OPENAPI',
            read_only: true,
          }));
          protocolVerified = true;
        } else if (rec.protocol === 'REST' || rec.protocol === 'OPENAI_COMPAT' || rec.protocol === 'WEBHOOK') {
          protocolVerified = true;
        }
      } catch {
        // non-JSON response: only REST/WEBHOOK counts as protocol reachable
        protocolVerified = rec.protocol === 'REST' || rec.protocol === 'WEBHOOK';
      }

      rec.health_status = 'HEALTHY';
      rec.protocol_verified = protocolVerified;
      rec.discovered_capabilities = capabilities;
      rec.last_tested_at = new Date().toISOString();
      rec.updated_at = rec.last_tested_at;
      rec.health_message = protocolVerified
        ? `连接成功 (${latency}ms)，协议 ${rec.protocol} 已核验。`
        : `HTTP 200 可达 (${latency}ms)，但响应未包含标准 ${rec.protocol} 能力清单（未验证完整协议支持）。`;
      this.saveToDisk();

      return {
        ok: true,
        agent: this.toPublic(rec),
        latency_ms: latency,
        discovered_capabilities: capabilities,
      };
    } catch (err: any) {
      rec.health_status = 'OFFLINE';
      rec.protocol_verified = false;
      rec.last_tested_at = new Date().toISOString();
      rec.health_message = err?.name === 'AbortError'
        ? `连接超时 (>${Math.min(rec.timeout_ms, 8000)}ms)`
        : `网络不可达: ${DataSanitizer.sanitizeString(String(err?.message || 'Fetch error'))}`;
      this.saveToDisk();
      return {
        ok: false,
        status: 502,
        code: 'EXTERNAL_AGENT_UNREACHABLE',
        message: rec.health_message,
        agent: this.toPublic(rec),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async delegateTask(
    principal: Principal,
    agentId: string,
    payload: {
      project_id: string;
      prompt: string;
      tools?: string[];
      estimated_cost_usd?: number;
      estimated_tokens?: number;
      trace_id?: string;
      request_id?: string;
      fetchImpl?: typeof fetch;
    },
  ): Promise<
    | { ok: true; execution: ExternalAiExecutionRecord; output_text: string }
    | { ok: false; status: number; code: string; message: string; execution?: ExternalAiExecutionRecord }
  > {
    if (!principal.grants.includes('RUN_EXECUTE') && !principal.grants.includes('AGENT_RUN') && principal.role !== 'PLATFORM_ADMIN') {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Principal lacks RUN_EXECUTE permission for External AI delegation.' };
    }

    const rec = this.agents.get(agentId);
    if (!rec || rec.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'EXTERNAL_AGENT_NOT_FOUND', message: 'External Agent not found in tenant.' };
    }
    if (!rec.enabled) {
      return { ok: false, status: 403, code: 'EXTERNAL_AGENT_DISABLED', message: 'External Agent is disabled by administrator.' };
    }

    // 1. Project-level isolation enforcement
    if (!rec.allowed_project_ids.includes(payload.project_id)) {
      return {
        ok: false,
        status: 403,
        code: 'CROSS_PROJECT_ACCESS_DENIED',
        message: `External Agent '${rec.name}' is not authorized for project '${payload.project_id}'.`,
      };
    }

    // 2. Tool allowlist enforcement
    const requestedTools = payload.tools || [];
    for (const toolId of requestedTools) {
      if (!rec.tool_allowlist.includes(toolId)) {
        return {
          ok: false,
          status: 403,
          code: 'EXTERNAL_TOOL_NOT_ALLOWLISTED',
          message: `Tool '${toolId}' is not in External Agent allowlist [${rec.tool_allowlist.join(', ') || 'NONE'}].`,
        };
      }
    }

    // 3. SSRF & Credential readiness check
    const urlCheck = validateExternalHttpsUrl(rec.endpoint_url);
    if (!urlCheck.valid) {
      return { ok: false, status: 400, code: 'SSRF_BLOCKED', message: urlCheck.reason || 'Endpoint rejected by SSRF guard.' };
    }
    const sec = this.vault.get(rec.id);
    if (
      (rec.auth_type === 'API_KEY' && !sec?.api_key) ||
      (rec.auth_type === 'BEARER_TOKEN' && !sec?.bearer_token) ||
      (rec.auth_type === 'OAUTH2' && !sec?.oauth_client_secret)
    ) {
      return {
        ok: false,
        status: 412,
        code: 'EXTERNAL_AGENT_CREDENTIALS_MISSING',
        message: `External Agent '${rec.name}' requires ${rec.auth_type} credentials in Vault before delegation.`,
      };
    }

    // 4. Atomic Token & Cost Budget reservation
    const estCost = Math.max(0.001, Number(payload.estimated_cost_usd) || 0.02);
    const estTokens = Math.max(10, Number(payload.estimated_tokens) || Math.ceil((payload.prompt || '').length / 3) + 256);
    if (estTokens > rec.max_tokens_per_call) {
      return {
        ok: false,
        status: 429,
        code: 'TOKEN_LIMIT_EXCEEDED',
        message: `Estimated ${estTokens} tokens exceeds External Agent per-call limit (${rec.max_tokens_per_call}).`,
      };
    }
    if (estCost > rec.max_cost_usd_per_call) {
      return {
        ok: false,
        status: 429,
        code: 'COST_PER_CALL_EXCEEDED',
        message: `Estimated cost $${estCost.toFixed(4)} exceeds per-call cap $${rec.max_cost_usd_per_call.toFixed(4)}.`,
      };
    }
    if (rec.spent_today_usd + rec.reserved_today_usd + estCost > rec.daily_budget_usd) {
      return {
        ok: false,
        status: 429,
        code: 'BUDGET_EXCEEDED',
        message: `External Agent daily budget exceeded ($${(rec.spent_today_usd + rec.reserved_today_usd).toFixed(4)} / $${rec.daily_budget_usd.toFixed(2)}).`,
      };
    }

    // Atomic reserve
    rec.reserved_today_usd = Number((rec.reserved_today_usd + estCost).toFixed(6));

    const execId = `ext_exec_${crypto.randomBytes(5).toString('hex')}`;
    const traceId = payload.trace_id || `tr_ext_${crypto.randomBytes(4).toString('hex')}`;
    const requestId = payload.request_id || `req_ext_${crypto.randomBytes(4).toString('hex')}`;
    const execRec: ExternalAiExecutionRecord = {
      exec_id: execId,
      agent_id: rec.id,
      agent_name: rec.name_zh || rec.name,
      tenant_id: principal.tenant_id,
      project_id: payload.project_id,
      actor_id: principal.actor_id,
      trace_id: traceId,
      request_id: requestId,
      protocol: rec.protocol,
      prompt_preview: DataSanitizer.sanitizeString(payload.prompt.slice(0, 160)),
      requested_tools: requestedTools,
      status: 'RUNNING',
      reserved_cost_usd: estCost,
      actual_cost_usd: 0,
      tokens_used: 0,
      logs: [`[Gateway] Reserved $${estCost.toFixed(4)}; delegating via ${rec.protocol} (timeout=${rec.timeout_ms}ms)`],
      untrusted_data: true,
      created_at: new Date().toISOString(),
    };
    this.executions.set(execId, execRec);

    const fetchFn = payload.fetchImpl || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), rec.timeout_ms);

    try {
      const headers: Record<string, string> = {
        ...this.buildOutboundAuthHeaders(rec),
        'Content-Type': 'application/json',
        'X-Trace-ID': traceId,
        'X-Execution-ID': execId,
      };
      const bodyStr = JSON.stringify({
        execution_id: execId,
        trace_id: traceId,
        project_id: payload.project_id,
        protocol: rec.protocol,
        prompt: payload.prompt,
        allowed_tools: requestedTools,
        max_tokens: rec.max_tokens_per_call,
      });
      if (sec?.callback_signing_secret) {
        headers['X-Gateway-Signature'] = crypto
          .createHmac('sha256', sec.callback_signing_secret)
          .update(bodyStr)
          .digest('hex');
      }

      const resp = await fetchFn(rec.endpoint_url, {
        method: 'POST',
        headers,
        body: bodyStr,
        redirect: 'error',
        signal: controller.signal,
      });
      const { text } = await readBoundedText(resp);

      if (!resp.ok) {
        // Release full reservation on upstream error
        rec.reserved_today_usd = Math.max(0, Number((rec.reserved_today_usd - estCost).toFixed(6)));
        execRec.status = 'FAILED';
        execRec.completed_at = new Date().toISOString();
        execRec.result_summary = `HTTP ${resp.status}: ${DataSanitizer.sanitizeString(text.slice(0, 240))}`;
        execRec.logs.push(`[Gateway] Upstream failed HTTP ${resp.status}; reserved budget refunded.`);
        return { ok: false, status: 502, code: 'EXTERNAL_AGENT_EXECUTION_FAILED', message: execRec.result_summary, execution: execRec };
      }

      let outputText = text;
      let actualTokens = estTokens;
      let actualCost = estCost * 0.6;
      try {
        const parsed = JSON.parse(text);
        outputText = String(
          parsed.output ||
            parsed.result ||
            parsed.message ||
            parsed.choices?.[0]?.message?.content ||
            JSON.stringify(parsed, null, 2),
        );
        if (typeof parsed.tokens_used === 'number') actualTokens = parsed.tokens_used;
        if (typeof parsed.cost_usd === 'number') actualCost = Math.min(parsed.cost_usd, rec.max_cost_usd_per_call);
      } catch {
        // plain text response
      }

      const cleanOutput = DataSanitizer.sanitizeString(outputText);
      // Settle reservation: release estCost, charge actualCost
      rec.reserved_today_usd = Math.max(0, Number((rec.reserved_today_usd - estCost).toFixed(6)));
      rec.spent_today_usd = Number((rec.spent_today_usd + actualCost).toFixed(6));

      execRec.status = 'SUCCEEDED';
      execRec.actual_cost_usd = Number(actualCost.toFixed(6));
      execRec.tokens_used = actualTokens;
      execRec.result_summary = cleanOutput.slice(0, 500);
      execRec.logs.push(`[Gateway] Completed cleanly; settled $${actualCost.toFixed(4)} (refunded unused reserve).`);
      execRec.completed_at = new Date().toISOString();
      this.saveToDisk();

      return { ok: true, execution: execRec, output_text: cleanOutput };
    } catch (err: any) {
      rec.reserved_today_usd = Math.max(0, Number((rec.reserved_today_usd - estCost).toFixed(6)));
      const timedOut = err?.name === 'AbortError';
      execRec.status = timedOut ? 'TIMED_OUT' : 'FAILED';
      execRec.completed_at = new Date().toISOString();
      execRec.result_summary = timedOut
        ? `External Agent execution timed out after ${rec.timeout_ms}ms.`
        : DataSanitizer.sanitizeString(String(err?.message || 'Delegation transport error'));
      execRec.logs.push(`[Gateway] ${execRec.result_summary} Reserved budget refunded.`);
      this.saveToDisk();
      return {
        ok: false,
        status: timedOut ? 504 : 502,
        code: timedOut ? 'EXTERNAL_AGENT_TIMEOUT' : 'EXTERNAL_AGENT_TRANSPORT_ERROR',
        message: execRec.result_summary,
        execution: execRec,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public handleSignedCallback(
    execId: string,
    rawBody: string,
    signatureHeader: string | undefined,
    payload: { status?: 'SUCCEEDED' | 'FAILED'; output?: string; logs?: string[]; tokens_used?: number },
  ): { ok: true; execution: ExternalAiExecutionRecord } | { ok: false; status: number; code: string; message: string } {
    const execRec = this.executions.get(execId);
    if (!execRec) {
      return { ok: false, status: 404, code: 'EXECUTION_NOT_FOUND', message: 'External execution not found.' };
    }
    if (execRec.status === 'SUCCEEDED' || execRec.status === 'FAILED' || execRec.status === 'TIMED_OUT') {
      return { ok: false, status: 409, code: 'CALLBACK_REPLAY_REJECTED', message: 'Terminal execution rejects duplicate callbacks.' };
    }

    const sec = this.vault.get(execRec.agent_id);
    if (sec?.callback_signing_secret) {
      const expectedSig = crypto
        .createHmac('sha256', sec.callback_signing_secret)
        .update(rawBody)
        .digest('hex');
      const sigBuf = Buffer.from(signatureHeader || '', 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return { ok: false, status: 401, code: 'INVALID_CALLBACK_SIGNATURE', message: 'Callback HMAC signature mismatch.' };
      }
    }

    execRec.status = payload.status === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
    execRec.completed_at = new Date().toISOString();
    if (typeof payload.output === 'string') {
      execRec.result_summary = DataSanitizer.sanitizeString(payload.output.slice(0, 1000));
    }
    if (Array.isArray(payload.logs)) {
      for (const line of payload.logs.slice(0, 20)) {
        execRec.logs.push(DataSanitizer.sanitizeString(String(line)));
      }
    }
    if (typeof payload.tokens_used === 'number') {
      execRec.tokens_used = payload.tokens_used;
    }
    this.saveToDisk();

    return { ok: true, execution: execRec };
  }
}

export const globalExternalAiGateway = new ExternalAiGatewayService();
