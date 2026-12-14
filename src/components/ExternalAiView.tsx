import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  Plus,
  ShieldCheck,
  KeyRound,
  Activity,
  Power,
  Trash2,
  Play,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  X,
  Lock,
  DollarSign,
} from 'lucide-react';
import { Principal, ProjectInfo } from '../contracts/types';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

type ProtocolType = 'REST' | 'OPENAPI' | 'MCP' | 'A2A' | 'WEBHOOK' | 'OPENAI_COMPAT';
type AuthType = 'API_KEY' | 'BEARER_TOKEN' | 'OAUTH2' | 'MTLS' | 'NONE';

interface ExternalAgentPublic {
  id: string;
  tenant_id: string;
  name: string;
  name_zh: string;
  description: string;
  endpoint_url: string;
  protocol: ProtocolType;
  protocol_verified: boolean;
  auth_type: AuthType;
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
  remaining_daily_budget_usd: number;
  enabled: boolean;
  health_status: 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'OFFLINE' | 'UNCONFIGURED';
  health_message?: string;
  last_tested_at?: string;
  discovered_capabilities: Array<{ name: string; description: string; protocol: ProtocolType; read_only: boolean }>;
  has_secret: boolean;
  secret_masked?: string;
  has_callback_secret: boolean;
}

interface ExternalExecutionItem {
  exec_id: string;
  agent_id: string;
  agent_name: string;
  project_id: string;
  trace_id: string;
  protocol: ProtocolType;
  prompt_preview: string;
  status: string;
  actual_cost_usd: number;
  tokens_used: number;
  result_summary?: string;
  untrusted_data: boolean;
  created_at: string;
}

interface ExternalAiViewProps {
  currentPrincipal: Principal | null;
  projects?: ProjectInfo[];
}

export const ExternalAiView: React.FC<ExternalAiViewProps> = ({
  currentPrincipal,
  projects = [],
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [agents, setAgents] = useState<ExternalAgentPublic[]>([]);
  const [executions, setExecutions] = useState<ExternalExecutionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  // Create modal state
  const [showModal, setShowModal] = useState(false);
  const [name, setName] = useState('');
  const [nameZh, setNameZh] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [protocol, setProtocol] = useState<ProtocolType>('A2A');
  const [authType, setAuthType] = useState<AuthType>('API_KEY');
  const [secretValue, setSecretValue] = useState('');
  const [allowedProjects, setAllowedProjects] = useState<string[]>(['proj_infra_ops']);
  const [toolAllowlistRaw, setToolAllowlistRaw] = useState('read_report, web_search');
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState('10');
  const [timeoutMs, setTimeoutMs] = useState('15000');
  const [submitting, setSubmitting] = useState(false);

  // Quick delegation modal
  const [delegateTarget, setDelegateTarget] = useState<ExternalAgentPublic | null>(null);
  const [delegatePrompt, setDelegatePrompt] = useState(
    isZh
      ? '请分析当前项目的技术架构与安全检查要点'
      : 'Analyze the technical architecture and security review checkpoints for this project',
  );
  const [delegateProject, setDelegateProject] = useState('proj_infra_ops');
  const [delegating, setDelegating] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Credential / endpoint configuration modal
  const [credentialTarget, setCredentialTarget] = useState<ExternalAgentPublic | null>(null);
  const [credEndpoint, setCredEndpoint] = useState('');
  const [credAuthType, setCredAuthType] = useState<AuthType>('OAUTH2');
  const [credClientId, setCredClientId] = useState('');
  const [credTokenUrl, setCredTokenUrl] = useState('');
  const [credSecret, setCredSecret] = useState('');
  const [credSaving, setCredSaving] = useState(false);

  useEffect(() => {
    setDelegatePrompt((prev) => {
      const zhDef = '请分析当前项目的技术架构与安全检查要点';
      const enDef = 'Analyze the technical architecture and security review checkpoints for this project';
      if (isZh && prev === enDef) return zhDef;
      if (!isZh && prev === zhDef) return enDef;
      return prev;
    });
  }, [isZh]);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [agentsRes, execRes] = await Promise.all([
        apiFetch<{ data: ExternalAgentPublic[] }>('/external-agents'),
        apiFetch<{ data: ExternalExecutionItem[] }>('/external-agents/executions'),
      ]);
      setAgents(agentsRes.data || []);
      setExecutions(execRes.data || []);
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '加载 External AI 列表失败' : 'Failed to load External AI registry') });
    } finally {
      setLoading(false);
    }
  }, [isZh]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      await apiFetch('/external-agents', {
        method: 'POST',
        body: {
          name: name.trim(),
          name_zh: (nameZh || name).trim(),
          endpoint_url: endpointUrl.trim(),
          protocol,
          auth_type: authType,
          secret_value: secretValue.trim() || undefined,
          allowed_project_ids: allowedProjects.length > 0 ? allowedProjects : ['proj_infra_ops'],
          tool_allowlist: toolAllowlistRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          daily_budget_usd: Number(dailyBudgetUsd) || 10,
          timeout_ms: Number(timeoutMs) || 15000,
        },
      });
      setNotice({
        type: 'success',
        message: isZh
          ? '外部 AI Agent 已注册至 Gateway（凭据已存入服务端 Vault）。'
          : 'External AI Agent registered in Gateway (secret persisted in server-side Vault).',
      });
      setShowModal(false);
      setName('');
      setNameZh('');
      setEndpointUrl('');
      setSecretValue('');
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'ERROR'}: ${err?.message || (isZh ? '注册失败' : 'Registration failed')}` });
    } finally {
      setSubmitting(false);
    }
  };

  const handleTest = async (agentId: string) => {
    setTestingId(agentId);
    setNotice(null);
    try {
      const res = await apiFetch<{ latency_ms: number; data: ExternalAgentPublic }>(`/external-agents/${encodeURIComponent(agentId)}/test`, {
        method: 'POST',
      });
      setNotice({
        type: 'success',
        message: isZh
          ? `连接测试成功 (${res.latency_ms}ms): ${res.data.health_message || 'HEALTHY'}`
          : `Connectivity probe succeeded (${res.latency_ms}ms): ${res.data.health_message || 'HEALTHY'}`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'PROBE_FAILED'}: ${err?.message || (isZh ? '测试失败' : 'Probe failed')}` });
    } finally {
      setTestingId(null);
      await fetchAll();
    }
  };

  const openCredentialModal = (agent: ExternalAgentPublic) => {
    setCredentialTarget(agent);
    setCredEndpoint(agent.endpoint_url || '');
    setCredAuthType(agent.auth_type || 'OAUTH2');
    setCredClientId(agent.oauth_client_id || '');
    setCredTokenUrl(agent.oauth_token_url || '');
    setCredSecret('');
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credentialTarget) return;
    setCredSaving(true);
    setNotice(null);
    try {
      await apiFetch(`/external-agents/${encodeURIComponent(credentialTarget.id)}`, {
        method: 'PATCH',
        body: {
          endpoint_url: credEndpoint.trim(),
          auth_type: credAuthType,
          oauth_client_id: credClientId.trim() || undefined,
          oauth_token_url: credAuthType === 'OAUTH2' ? credTokenUrl.trim() || undefined : undefined,
          secret_value: credSecret.trim() || undefined,
        },
      });
      setNotice({
        type: 'success',
        message: isZh
          ? '凭据与端点已保存到服务端 Vault，请执行连接测试核验。'
          : 'Credentials and endpoint saved to the server-side Vault. Run a connectivity test to verify.',
      });
      setCredentialTarget(null);
      setCredSecret('');
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'CONFIG_FAILED'}: ${err?.message || (isZh ? '保存失败' : 'Save failed')}` });
    } finally {
      setCredSaving(false);
    }
  };

  const handleToggle = async (agentId: string) => {
    try {
      await apiFetch(`/external-agents/${encodeURIComponent(agentId)}/toggle`, { method: 'POST' });
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '切换状态失败' : 'Failed to toggle agent status') });
    }
  };

  const handleDelete = async (agentId: string) => {
    try {
      await apiFetch(`/external-agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
      setNotice({
        type: 'info',
        message: isZh ? '外部 AI Agent 及对应 Vault 凭据已移除。' : 'External AI Agent and its Vault credentials removed.',
      });
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '删除失败' : 'Delete failed') });
    }
  };

  const handleDelegate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!delegateTarget) return;
    setDelegating(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ data: { execution: ExternalExecutionItem; output_text: string } }>(
        `/external-agents/${encodeURIComponent(delegateTarget.id)}/delegate`,
        {
          method: 'POST',
          body: {
            project_id: delegateProject,
            prompt: delegatePrompt,
          },
        },
      );
      setNotice({
        type: 'success',
        message: isZh
          ? `任务已委派并完成 (${res.data.execution.exec_id})，费用 $${res.data.execution.actual_cost_usd.toFixed(4)}`
          : `Task delegated and completed (${res.data.execution.exec_id}), cost $${res.data.execution.actual_cost_usd.toFixed(4)}`,
      });
      setDelegateTarget(null);
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'DELEGATE_FAILED'}: ${err?.message || (isZh ? '委派失败' : 'Delegation failed')}` });
      await fetchAll();
    } finally {
      setDelegating(false);
    }
  };

  const isAdmin = currentPrincipal?.role === 'PLATFORM_ADMIN';

  return (
    <div className="space-y-6">
      {/* Architecture Separation Banner + KPI Strip */}
      <div className="rounded-2xl overflow-hidden border border-[#365779] shadow-sm">
        <div className="p-6 bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] text-white flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-white/10 border border-white/25 text-emerald-100">
                <Globe className="w-3.5 h-3.5 text-emerald-300" />
                External AI Gateway & Registry
              </span>
              <span className="text-slate-100/80">
                {isZh ? '独立于 Model Provider 与 Internal Agent' : 'Decoupled from Model Providers & Internal Agents'}
              </span>
            </div>
            <h2 className="text-lg font-bold text-white">
              {isZh ? 'External AI 外部 Agent 接入与安全治理平台' : 'External AI Gateway & Security Governance Hub'}
            </h2>
            <p className="text-xs text-slate-100/90 max-w-3xl leading-relaxed">
              {isZh
                ? '支持接入第三方 A2A / MCP / OpenAPI / REST / Webhook / OpenAI-Compatible 外部 Agent；强制执行 SSRF 阻断、服务端 Vault 密钥隔离、工具白名单、项目隔离与原子日预算预留。'
                : 'Connect third-party A2A / MCP / OpenAPI / REST / Webhook / OpenAI-Compatible External Agents with SSRF blocking, server-side Vault secret isolation, tool allowlists, project boundaries, and atomic daily budget reservations.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchAll()}
              className="px-3 py-2 rounded-xl border border-white/25 bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isZh ? '刷新' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="px-4 py-2 rounded-xl bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isZh ? '注册外部 Agent' : 'Register External Agent'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#14171C] border-t border-[#232830] divide-y lg:divide-y-0 lg:divide-x divide-[#232830]">
          <div className="p-4">
            <div className="text-[11px] text-slate-400">{isZh ? '已注册外部 Agent' : 'Registered External Agents'}</div>
            <div className="text-2xl font-bold text-white mt-1 tabular-nums">{agents.length}</div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-400">{isZh ? '协议核验通过 (HEALTHY)' : 'Protocol Verified (HEALTHY)'}</div>
            <div className="text-2xl font-bold text-emerald-400 mt-1 tabular-nums">
              {agents.filter((a) => a.health_status === 'HEALTHY').length}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-400">{isZh ? '总可用日预算额度' : 'Remaining Daily Budget'}</div>
            <div className="text-2xl font-bold text-sky-300 mt-1 tabular-nums font-mono">
              ${agents.reduce((acc, a) => acc + a.remaining_daily_budget_usd, 0).toFixed(2)}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-400">{isZh ? '累计委派任务记录' : 'Delegated Execution Records'}</div>
            <div className="text-2xl font-bold text-white mt-1 tabular-nums">{executions.length}</div>
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : notice.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-700'
              : 'border-sky-200 bg-sky-50 text-sky-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#00A971]" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            )}
            <span>{notice.message}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Registry Cards */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-500 font-mono bg-white rounded-2xl border border-slate-200">
          {isZh ? '正在加载 External Agent Registry…' : 'Loading External Agent Registry…'}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {agents.map((agent) => (
            <div key={agent.id} className="p-5 rounded-2xl bg-white border border-slate-200 space-y-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-slate-900 text-sm truncate">
                      {isZh ? agent.name_zh || agent.name : agent.name}
                    </h3>
                    <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono">
                      {agent.protocol}
                    </span>
                    {agent.protocol_verified ? (
                      <span className="text-[10px] font-mono text-[#00875A] font-medium">
                        {isZh ? '协议已核验' : 'Protocol Verified'}
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono text-slate-500">
                        {isZh ? '未核验协议' : 'Unverified Protocol'}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate">{agent.endpoint_url}</div>
                </div>

                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 border ${
                    agent.health_status === 'HEALTHY'
                      ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                      : agent.health_status === 'UNCONFIGURED'
                      ? 'bg-amber-50 border-amber-200 text-amber-700'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  {agent.health_status}
                </span>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">{agent.description}</p>

              <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 border border-slate-200 rounded-xl p-3">
                <div className="flex items-center gap-1.5 text-slate-700">
                  <KeyRound className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                  <span>
                    {agent.auth_type} · {agent.has_secret ? `Vault (${agent.secret_masked})` : (isZh ? '未配置密钥' : 'No Secret')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-700 font-mono">
                  <DollarSign className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                  <span>
                    {isZh ? '日预算' : 'Daily Budget'} ${agent.spent_today_usd.toFixed(2)} / ${agent.daily_budget_usd.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-700 col-span-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                  <span className="truncate">
                    {isZh ? '授权项目' : 'Projects'}: {agent.allowed_project_ids.join(', ')} · {isZh ? '工具白名单' : 'Tools'}: {agent.tool_allowlist.join(', ') || (isZh ? '仅只读文本' : 'Read-Only Text')}
                  </span>
                </div>
              </div>

              {agent.health_message && (
                <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  {agent.health_message}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openCredentialModal(agent)}
                    className={`px-3 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                      agent.has_secret
                        ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                        : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-800 font-medium'
                    }`}
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{agent.has_secret ? (isZh ? '更新凭据' : 'Update Credentials') : (isZh ? '配置凭据' : 'Configure Credentials')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={testingId === agent.id}
                    onClick={() => void handleTest(agent.id)}
                    className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Activity className="w-3.5 h-3.5 text-[#3B5F82]" />
                    <span>{testingId === agent.id ? (isZh ? '探测中…' : 'Probing…') : (isZh ? '连接测试与能力发现' : 'Test & Discover')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!agent.enabled || ((agent.auth_type === 'API_KEY' || agent.auth_type === 'BEARER_TOKEN' || agent.auth_type === 'OAUTH2') && !agent.has_secret)}
                    title={((agent.auth_type === 'API_KEY' || agent.auth_type === 'BEARER_TOKEN' || agent.auth_type === 'OAUTH2') && !agent.has_secret) ? (isZh ? '请先配置 Vault 凭据' : 'Configure Vault credentials first') : undefined}
                    onClick={() => {
                      setDelegateTarget(agent);
                      setDelegateProject(agent.allowed_project_ids[0] || 'proj_infra_ops');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-50 text-xs text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    <span>{isZh ? '委派测试' : 'Test Delegate'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={() => void handleToggle(agent.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-mono border inline-flex items-center gap-1 cursor-pointer ${
                      agent.enabled
                        ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                        : 'border-rose-200 bg-rose-50 text-rose-700'
                    } ${!isAdmin ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <Power className="w-3 h-3" />
                    <span>{agent.enabled ? 'ON' : 'OFF'}</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      aria-label={isZh ? `删除 ${agent.name_zh}` : `Delete ${agent.name}`}
                      onClick={() => void handleDelete(agent.id)}
                      className="p-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:border-rose-300 hover:bg-rose-50 text-slate-500 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Recent External AI Delegations */}
      <div className="p-5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#00A971]" />
            <span>{isZh ? 'External AI 委派执行与预算追踪记录' : 'External AI Delegation & Budget Ledger'}</span>
          </h3>
          <span className="text-[11px] font-mono text-slate-500">
            {isZh ? '所有返回体均经过 UNTRUSTED_DATA 脱敏标记' : 'All payloads tagged with UNTRUSTED_DATA sanitization'}
          </span>
        </div>

        {executions.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
            {isZh
              ? '暂无外部委派记录。可点击上方任意外部 Agent 的「委派测试」或先注册可访问的 HTTPS External Agent。'
              : 'No external delegations recorded yet. Click "Test Delegate" on an agent above or register a reachable HTTPS External Agent.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-slate-500 bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">Exec ID / Trace</th>
                  <th className="py-2 px-3">External Agent</th>
                  <th className="py-2 px-3">Project</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Cost / Tokens</th>
                  <th className="py-2 px-3">Result Preview (Untrusted)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {executions.map((ex) => (
                  <tr key={ex.exec_id} className="text-slate-700 hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-900">{ex.exec_id}</td>
                    <td className="py-2 px-3">{ex.agent_name}</td>
                    <td className="py-2 px-3 font-mono text-[11px]">{ex.project_id}</td>
                    <td className="py-2 px-3 font-mono text-[11px]">{ex.status}</td>
                    <td className="py-2 px-3 font-mono text-[11px] tabular-nums">
                      ${ex.actual_cost_usd.toFixed(4)} · {ex.tokens_used} tok
                    </td>
                    <td className="py-2 px-3 text-[11px] text-slate-500 max-w-xs truncate">
                      {ex.result_summary || ex.prompt_preview}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Register External Agent Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {isZh ? '注册 External AI 外部 Agent' : 'Register External AI Agent'}
              </h3>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRegister} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? 'Agent 名称 (英文标识)' : 'Agent Name (ID / Slug)'}
                  </label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Partner Code Auditor A2A"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? '显示名称 (中文)' : 'Display Name (ZH / Alias)'}
                  </label>
                  <input
                    value={nameZh}
                    onChange={(e) => setNameZh(e.target.value)}
                    placeholder={isZh ? '例如：代码安全外部 Agent' : 'Optional localized alias'}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '服务端点 URL (强制 HTTPS，禁止私网 SSRF)' : 'Endpoint URL (HTTPS Required, Private SSRF Blocked)'}
                </label>
                <input
                  required
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://agent.external-partner.com/a2a/tasks"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? 'Agent 协议类型' : 'Protocol Type'}
                  </label>
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as ProtocolType)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="A2A">A2A (Agent-to-Agent)</option>
                    <option value="MCP">MCP (Model Context Protocol)</option>
                    <option value="OPENAPI">OpenAPI 3.x</option>
                    <option value="REST">REST / HTTP JSON</option>
                    <option value="WEBHOOK">Webhook Callback</option>
                    <option value="OPENAI_COMPAT">OpenAI Compatible</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? '身份认证模式' : 'Authentication Mode'}
                  </label>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value as AuthType)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="API_KEY">API Key</option>
                    <option value="BEARER_TOKEN">Bearer Token</option>
                    <option value="OAUTH2">OAuth 2.0 Client Secret</option>
                    <option value="MTLS">mTLS</option>
                    <option value="NONE">None (Explicit Public)</option>
                  </select>
                </div>
              </div>

              {authType !== 'NONE' && (
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh
                      ? '服务端密钥 / Secret（仅存入 Vault，保存后永不明文回显）'
                      : 'Server-side Secret (Stored in Vault, Write-Only)'}
                  </label>
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder={isZh ? '输入 API Key / Bearer Token / OAuth Client Secret' : 'Enter API Key / Bearer Token / OAuth Client Secret'}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? '每日预算上限 (USD)' : 'Daily Budget Cap (USD)'}
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    value={dailyBudgetUsd}
                    onChange={(e) => setDailyBudgetUsd(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? '请求超时 (ms)' : 'Request Timeout (ms)'}
                  </label>
                  <input
                    type="number"
                    step="1000"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '允许使用的工具白名单 (逗号分隔)' : 'Allowed Tool Allowlist (Comma-Separated)'}
                </label>
                <input
                  value={toolAllowlistRaw}
                  onChange={(e) => setToolAllowlistRaw(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              {projects.length > 0 && (
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    {isZh ? '允许访问的项目上下文 (跨项目强隔离)' : 'Allowed Project Contexts (Strict Cross-Project Isolation)'}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {projects.map((p) => {
                      const checked = allowedProjects.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer ${
                            checked ? 'border-[#00A971] bg-emerald-50 text-[#00875A] font-medium' : 'border-slate-200 bg-slate-50 text-slate-600'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setAllowedProjects((prev) =>
                                e.target.checked ? [...prev, p.id] : prev.filter((x) => x !== p.id),
                              );
                            }}
                          />
                          <span>{p.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer"
                >
                  {submitting ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存并注册' : 'Save & Register')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Credential Configuration Modal */}
      {credentialTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {isZh ? `配置服务端凭据 · ${credentialTarget.name_zh || credentialTarget.name}` : `Server-side Credentials · ${credentialTarget.name}`}
                </h3>
                <p className="text-[11px] text-slate-500 mt-1">
                  {isZh ? '密钥仅写入服务端 Vault，浏览器不回显明文。' : 'Secrets are written to the server-side Vault only and never echoed to the browser.'}
                </p>
              </div>
              <button type="button" onClick={() => setCredentialTarget(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCredentials} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-medium mb-1">{isZh ? 'HTTPS 服务端点' : 'HTTPS Endpoint URL'}</label>
                <input
                  required
                  value={credEndpoint}
                  onChange={(e) => setCredEndpoint(e.target.value)}
                  placeholder="https://agent.partner.com/a2a/v1/tasks"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '认证模式' : 'Authentication Mode'}</label>
                  <select
                    value={credAuthType}
                    onChange={(e) => setCredAuthType(e.target.value as AuthType)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="OAUTH2">OAuth 2.0 Client Secret</option>
                    <option value="API_KEY">API Key</option>
                    <option value="BEARER_TOKEN">Bearer Token</option>
                    <option value="NONE">None (Explicit Public)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '服务端密钥' : 'Server-side Secret'}</label>
                  <input
                    type="password"
                    value={credSecret}
                    onChange={(e) => setCredSecret(e.target.value)}
                    placeholder={credAuthType === 'OAUTH2' ? 'OAuth Client Secret' : credAuthType === 'API_KEY' ? 'API Key' : 'Bearer Token'}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              </div>
              {credAuthType === 'OAUTH2' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">OAuth Client ID</label>
                    <input
                      value={credClientId}
                      onChange={(e) => setCredClientId(e.target.value)}
                      placeholder="a2a-client-id"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">OAuth Token URL</label>
                    <input
                      value={credTokenUrl}
                      onChange={(e) => setCredTokenUrl(e.target.value)}
                      placeholder="https://auth.partner.com/oauth/token"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button type="button" onClick={() => setCredentialTarget(null)} className="px-4 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer">
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button type="submit" disabled={credSaving} className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer">
                  {credSaving ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存到 Vault' : 'Save to Vault')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delegation Modal */}
      {delegateTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                {isZh
                  ? `向 ${delegateTarget.name_zh || delegateTarget.name} 委派任务`
                  : `Delegate Task to ${delegateTarget.name}`}
              </h3>
              <button type="button" onClick={() => setDelegateTarget(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleDelegate} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '目标项目上下文' : 'Target Project Context'}
                </label>
                <input
                  value={delegateProject}
                  onChange={(e) => setDelegateProject(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '委派任务指令' : 'Delegated Task Prompt'}
                </label>
                <textarea
                  rows={3}
                  value={delegatePrompt}
                  onChange={(e) => setDelegatePrompt(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDelegateTarget(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={delegating}
                  className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer"
                >
                  {delegating ? (isZh ? '委派执行中…' : 'Delegating…') : (isZh ? '确认委派并扣减预算' : 'Confirm Delegate & Reserve Budget')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
