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
  const [delegatePrompt, setDelegatePrompt] = useState('请分析当前项目的技术架构与安全检查要点');
  const [delegateProject, setDelegateProject] = useState('proj_infra_ops');
  const [delegating, setDelegating] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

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
      setNotice({ type: 'error', message: err?.message || '加载 External AI 列表失败' });
    } finally {
      setLoading(false);
    }
  }, []);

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
      setNotice({ type: 'success', message: '外部 AI Agent 已注册至 Gateway（凭据已存入服务端 Vault）。' });
      setShowModal(false);
      setName('');
      setNameZh('');
      setEndpointUrl('');
      setSecretValue('');
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'ERROR'}: ${err?.message || '注册失败'}` });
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
      setNotice({ type: 'success', message: `连接测试成功 (${res.latency_ms}ms): ${res.data.health_message || 'HEALTHY'}` });
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'PROBE_FAILED'}: ${err?.message || '测试失败'}` });
    } finally {
      setTestingId(null);
      await fetchAll();
    }
  };

  const handleToggle = async (agentId: string) => {
    try {
      await apiFetch(`/external-agents/${encodeURIComponent(agentId)}/toggle`, { method: 'POST' });
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || '切换状态失败' });
    }
  };

  const handleDelete = async (agentId: string) => {
    try {
      await apiFetch(`/external-agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
      setNotice({ type: 'info', message: '外部 AI Agent 及对应 Vault 凭据已移除。' });
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || '删除失败' });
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
        message: `任务已委派并完成 (${res.data.execution.exec_id})，费用 $${res.data.execution.actual_cost_usd.toFixed(4)}`,
      });
      setDelegateTarget(null);
      await fetchAll();
    } catch (err: any) {
      setNotice({ type: 'error', message: `${err?.code || 'DELEGATE_FAILED'}: ${err?.message || '委派失败'}` });
      await fetchAll();
    } finally {
      setDelegating(false);
    }
  };

  const isAdmin = currentPrincipal?.role === 'PLATFORM_ADMIN';

  return (
    <div className="space-y-6">
      {/* Architecture Separation Banner */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-indigo-950/70 border border-indigo-800 text-indigo-300">
              <Globe className="w-3.5 h-3.5" />
              External AI Gateway & Registry
            </span>
            <span className="text-slate-500">独立于 Model Provider 与 Internal Agent</span>
          </div>
          <h2 className="text-lg font-bold text-white">External AI 外部 Agent 接入与安全治理平台</h2>
          <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
            支持接入第三方 A2A / MCP / OpenAPI / REST / Webhook / OpenAI-Compatible 外部 Agent；强制执行 SSRF 阻断、服务端 Vault 密钥隔离、工具白名单、项目隔离与原子日预算预留。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void fetchAll()}
            className="px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>注册外部 Agent</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            notice.type === 'success'
              ? 'border-emerald-800 bg-emerald-950/35 text-emerald-200'
              : notice.type === 'error'
              ? 'border-rose-800 bg-rose-950/35 text-rose-200'
              : 'border-cyan-800 bg-cyan-950/35 text-cyan-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            )}
            <span>{notice.message}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
          <div className="text-[11px] text-slate-400">已注册外部 Agent</div>
          <div className="text-2xl font-bold text-white mt-1 tabular-nums">{agents.length}</div>
        </div>
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
          <div className="text-[11px] text-slate-400">协议核验通过 (HEALTHY)</div>
          <div className="text-2xl font-bold text-emerald-400 mt-1 tabular-nums">
            {agents.filter((a) => a.health_status === 'HEALTHY').length}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
          <div className="text-[11px] text-slate-400">总可用日预算额度</div>
          <div className="text-2xl font-bold text-cyan-400 mt-1 tabular-nums font-mono">
            ${agents.reduce((acc, a) => acc + a.remaining_daily_budget_usd, 0).toFixed(2)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
          <div className="text-[11px] text-slate-400">累计委派任务记录</div>
          <div className="text-2xl font-bold text-indigo-400 mt-1 tabular-nums">{executions.length}</div>
        </div>
      </div>

      {/* Registry Cards */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-400 font-mono">正在加载 External Agent Registry…</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {agents.map((agent) => (
            <div key={agent.id} className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-white text-sm truncate">{agent.name_zh}</h3>
                    <span className="px-2 py-0.5 rounded bg-indigo-950 border border-indigo-800 text-indigo-300 text-[10px] font-mono">
                      {agent.protocol}
                    </span>
                    {agent.protocol_verified ? (
                      <span className="text-[10px] font-mono text-emerald-400">协议已核验</span>
                    ) : (
                      <span className="text-[10px] font-mono text-slate-400">未核验协议</span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">{agent.endpoint_url}</div>
                </div>

                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 border ${
                    agent.health_status === 'HEALTHY'
                      ? 'bg-emerald-950 border-emerald-800 text-emerald-300'
                      : agent.health_status === 'UNCONFIGURED'
                      ? 'bg-amber-950 border-amber-800 text-amber-300'
                      : 'bg-slate-950 border-slate-700 text-slate-300'
                  }`}
                >
                  {agent.health_status}
                </span>
              </div>

              <p className="text-xs text-slate-400 leading-relaxed">{agent.description}</p>

              <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-950/70 border border-slate-800/80 rounded-xl p-3">
                <div className="flex items-center gap-1.5 text-slate-300">
                  <KeyRound className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span>
                    {agent.auth_type} · {agent.has_secret ? `Vault (${agent.secret_masked})` : '未配置密钥'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-300 font-mono">
                  <DollarSign className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    日预算 ${agent.spent_today_usd.toFixed(2)} / ${agent.daily_budget_usd.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-300 col-span-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="truncate">
                    授权项目: {agent.allowed_project_ids.join(', ')} · 工具白名单: {agent.tool_allowlist.join(', ') || '仅只读文本'}
                  </span>
                </div>
              </div>

              {agent.health_message && (
                <div className="text-[11px] text-slate-400 bg-slate-950/50 border border-slate-800/60 rounded-lg px-3 py-2">
                  {agent.health_message}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingId === agent.id}
                    onClick={() => void handleTest(agent.id)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Activity className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{testingId === agent.id ? '探测中…' : '连接测试与能力发现'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!agent.enabled}
                    onClick={() => {
                      setDelegateTarget(agent);
                      setDelegateProject(agent.allowed_project_ids[0] || 'proj_infra_ops');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 disabled:opacity-50 text-xs text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    <span>委派测试</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={() => void handleToggle(agent.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-mono border inline-flex items-center gap-1 cursor-pointer ${
                      agent.enabled
                        ? 'border-emerald-800 bg-emerald-950/50 text-emerald-300'
                        : 'border-rose-800 bg-rose-950/50 text-rose-300'
                    } ${!isAdmin ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <Power className="w-3 h-3" />
                    <span>{agent.enabled ? 'ON' : 'OFF'}</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      aria-label={`删除 ${agent.name_zh}`}
                      onClick={() => void handleDelete(agent.id)}
                      className="p-1.5 rounded-lg border border-slate-800 bg-slate-950 hover:border-rose-700 text-slate-400 hover:text-rose-400 cursor-pointer"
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
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-emerald-400" />
            <span>External AI 委派执行与预算追踪记录</span>
          </h3>
          <span className="text-[11px] font-mono text-slate-400">所有返回体均经过 UNTRUSTED_DATA 脱敏标记</span>
        </div>

        {executions.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 text-xs text-slate-400">
            暂无外部委派记录。可点击上方任意外部 Agent 的「委派测试」或先注册可访问的 HTTPS External Agent。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Exec ID / Trace</th>
                  <th className="py-2 pr-3">External Agent</th>
                  <th className="py-2 pr-3">Project</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Cost / Tokens</th>
                  <th className="py-2">Result Preview (Untrusted)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {executions.map((ex) => (
                  <tr key={ex.exec_id} className="text-slate-300">
                    <td className="py-2 pr-3 font-mono text-[11px]">{ex.exec_id}</td>
                    <td className="py-2 pr-3">{ex.agent_name}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{ex.project_id}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{ex.status}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      ${ex.actual_cost_usd.toFixed(4)} · {ex.tokens_used} tok
                    </td>
                    <td className="py-2 text-[11px] text-slate-400 max-w-xs truncate">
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
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white">注册 External AI 外部 Agent</h3>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRegister} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">Agent 名称 (英文标识)</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Partner Code Auditor A2A"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1">显示名称 (中文)</label>
                  <input
                    value={nameZh}
                    onChange={(e) => setNameZh(e.target.value)}
                    placeholder="例如：代码安全外部 Agent"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 mb-1">服务端点 URL (强制 HTTPS，禁止私网 SSRF)</label>
                <input
                  required
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://agent.external-partner.com/a2a/tasks"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">Agent 协议类型</label>
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as ProtocolType)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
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
                  <label className="block text-slate-300 mb-1">身份认证模式</label>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value as AuthType)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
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
                  <label className="block text-slate-300 mb-1">服务端密钥 / Secret（仅存入 Vault，保存后永不明文回显）</label>
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="输入 API Key / Bearer Token / OAuth Client Secret"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">每日预算上限 (USD)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={dailyBudgetUsd}
                    onChange={(e) => setDailyBudgetUsd(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1">请求超时 (ms)</label>
                  <input
                    type="number"
                    step="1000"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 mb-1">允许使用的工具白名单 (逗号分隔)</label>
                <input
                  value={toolAllowlistRaw}
                  onChange={(e) => setToolAllowlistRaw(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                />
              </div>

              {projects.length > 0 && (
                <div>
                  <label className="block text-slate-300 mb-1">允许访问的项目上下文 (跨项目强隔离)</label>
                  <div className="flex flex-wrap gap-2">
                    {projects.map((p) => {
                      const checked = allowedProjects.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer ${
                            checked ? 'border-indigo-500 bg-indigo-950/50 text-white' : 'border-slate-700 bg-slate-950 text-slate-400'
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

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
                >
                  {submitting ? '保存中…' : '保存并注册'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delegation Modal */}
      {delegateTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white">向 {delegateTarget.name_zh} 委派任务</h3>
              <button type="button" onClick={() => setDelegateTarget(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleDelegate} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1">目标项目上下文</label>
                <input
                  value={delegateProject}
                  onChange={(e) => setDelegateProject(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">委派任务指令</label>
                <textarea
                  rows={3}
                  value={delegatePrompt}
                  onChange={(e) => setDelegatePrompt(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDelegateTarget(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={delegating}
                  className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
                >
                  {delegating ? '委派执行中…' : '确认委派并扣减预算'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
