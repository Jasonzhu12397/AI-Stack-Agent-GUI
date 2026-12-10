import React, { useState, useEffect, useCallback } from 'react';
import {
  Server,
  Shield,
  Search,
  Layers,
  Play,
  CheckCircle2,
  AlertTriangle,
  Database,
  Link2,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export const MCPRagGovernancePanel: React.FC = () => {
  const { language } = useLanguage();
  const [servers, setServers] = useState<any[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string>('mcp_ironic_redfish');
  const [serverTools, setServerTools] = useState<any[]>([]);
  const [selectedMcpTool, setSelectedMcpTool] = useState<string>('redfish_inspect_sensors');
  const [mcpInvokeResult, setMcpInvokeResult] = useState<any>(null);

  const [skills, setSkills] = useState<any[]>([]);
  const [mountStatus, setMountStatus] = useState<string | null>(null);

  const [ragQuery, setRagQuery] = useState<string>('cni');
  const [ragResponse, setRagResponse] = useState<any>(null);

  const [enterpriseProvider, setEnterpriseProvider] = useState<'github' | 'jira' | 'confluence'>('github');
  const [enterpriseResult, setEnterpriseResult] = useState<any>(null);

  const loadMCPAndSkills = useCallback(async () => {
    try {
      const [srvRes, skRes] = await Promise.all([
        fetch('/api/v1/mcp/servers').then(r => r.json()).catch(() => null),
        fetch('/api/v1/skills').then(r => r.json()).catch(() => null),
      ]);
      if (Array.isArray(srvRes?.data)) {
        setServers(srvRes.data);
        const firstId = srvRes.data[0]?.id || 'mcp_ironic_redfish';
        setSelectedServerId(prev => (srvRes.data.some((s: any) => s.id === prev) ? prev : firstId));
      }
      if (Array.isArray(skRes?.data)) {
        setSkills(skRes.data);
      }
    } catch (err) {
      console.error('Failed loading MCP/Skills:', err);
    }
  }, []);

  const loadServerTools = useCallback(async (srvId: string) => {
    if (!srvId) return;
    try {
      const res = await fetch(`/api/v1/mcp/servers/${srvId}/tools`).then(r => r.json());
      if (Array.isArray(res?.data)) {
        setServerTools(res.data);
        if (res.data.length > 0) {
          setSelectedMcpTool(res.data[0].name);
        }
      }
    } catch (err) {
      console.error('Failed loading MCP tools:', err);
    }
  }, []);

  useEffect(() => {
    loadMCPAndSkills();
  }, [loadMCPAndSkills]);

  useEffect(() => {
    loadServerTools(selectedServerId);
  }, [selectedServerId, loadServerTools]);

  const handleInvokeMcpTool = async (toolName: string) => {
    setSelectedMcpTool(toolName);
    setMcpInvokeResult(null);
    try {
      const res = await fetch(`/api/v1/mcp/servers/${selectedServerId}/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool_name: toolName,
          args: { host_name: 'bmh-worker-k8s-01', cluster_id: 'cluster-prod-gpu-k8s', reason: 'Diagnostics check' },
        }),
      });
      const json = await res.json();
      setMcpInvokeResult({ status: res.status, payload: json });
    } catch (err: any) {
      setMcpInvokeResult({ status: 500, payload: { error: err?.message } });
    }
  };

  const handleMountSkill = async (skillId: string) => {
    setMountStatus(null);
    try {
      const res = await fetch(`/api/v1/skills/${skillId}/mount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'agent_cluster_diag_01' }),
      });
      const json = await res.json();
      if (json.success) {
        setMountStatus(
          language === 'zh'
            ? `已挂载技能 ${json.data.name} (${json.data.version}) 至 agent_cluster_diag_01`
            : `Mounted ${json.data.name} (${json.data.version}) onto agent_cluster_diag_01`
        );
        await loadMCPAndSkills();
      } else {
        setMountStatus(json.error?.message || 'Mount rejected');
      }
    } catch (err: any) {
      setMountStatus(err?.message || 'Mount failed');
    }
  };

  const handleRagSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      const res = await fetch('/api/v1/knowledge/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: ragQuery }),
      });
      const json = await res.json();
      setRagResponse(json);
    } catch (err: any) {
      setRagResponse({ error: err?.message });
    }
  };

  useEffect(() => {
    handleRagSearch();
  }, []);

  const handleEnterpriseQuery = async (action: 'read' | 'write') => {
    try {
      const res = await fetch('/api/v1/connectors/enterprise/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: enterpriseProvider,
          action,
          resource_ref: enterpriseProvider === 'github' ? 'org/infra-ops' : 'INFRA-OPS',
        }),
      });
      const json = await res.json();
      setEnterpriseResult({ status: res.status, action, payload: json });
    } catch (err: any) {
      setEnterpriseResult({ status: 500, action, payload: { error: err?.message } });
    }
  };

  return (
    <div className="space-y-6">
      {/* Row 1: P5-1 MCP JSON-RPC 2.0 Sandbox & P5-2 Skills */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* P5-1 MCP Server Inspector */}
        <div className="lg:col-span-7 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#00A971]" />
              <h3 className="text-sm font-semibold text-slate-900">
                {language === 'zh' ? 'P5-1 MCP 协议栈沙箱 (JSON-RPC 2.0)' : 'P5-1 Sandboxed MCP Protocol (JSON-RPC 2.0)'}
              </h3>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
              Untrusted Description Isolation
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {servers.map(srv => (
              <button
                key={srv.id || srv.name}
                onClick={() => setSelectedServerId(srv.id || srv.name)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono border transition cursor-pointer ${
                  selectedServerId === (srv.id || srv.name)
                    ? 'bg-[#00A971] border-[#00A971] text-white font-semibold'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                }`}
              >
                {srv.name}
              </button>
            ))}
          </div>

          <div className="space-y-2.5">
            {serverTools.map(tool => (
              <div
                key={tool.name}
                className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono font-semibold text-slate-900">
                    {tool.name}
                    <span className="ml-2 text-[10px] text-slate-500 font-normal">
                      Perm: {tool.required_permission}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold border ${
                        tool.risk_level === 'HIGH'
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-emerald-50 text-[#00875A] border-emerald-200'
                      }`}
                    >
                      {tool.risk_level}
                    </span>
                    <button
                      onClick={() => handleInvokeMcpTool(tool.name)}
                      className="px-2.5 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-medium flex items-center gap-1 transition cursor-pointer"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>{language === 'zh' ? 'RPC 调用' : 'Invoke'}</span>
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-600">{tool.safe_description}</p>
                <div className="text-[10px] font-mono text-amber-700 flex items-center gap-1.5">
                  <Shield className="w-3 h-3 shrink-0" />
                  <span>{tool.untrusted_warning}</span>
                </div>
              </div>
            ))}
          </div>

          {mcpInvokeResult && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono space-y-1">
              <div className="text-slate-600 font-semibold">
                JSON-RPC Result ({selectedMcpTool} • HTTP {mcpInvokeResult.status}):
              </div>
              <div className="text-slate-800 overflow-auto max-h-40 whitespace-pre-wrap break-words">
                {JSON.stringify(mcpInvokeResult.payload, null, 2)}
              </div>
            </div>
          )}
        </div>

        {/* P5-2 Versioned Agent Skills */}
        <div className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#3B5F82]" />
              <h3 className="text-sm font-semibold text-slate-900">
                {language === 'zh' ? 'P5-2 版本化技能挂载 (Skills Registry)' : 'P5-2 Versioned Skills Registry'}
              </h3>
            </div>
            <span className="text-[10px] font-mono text-slate-500">{skills.length} Skills</span>
          </div>

          {mountStatus && (
            <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#00A971]" />
              <span>{mountStatus}</span>
            </div>
          )}

          <div className="space-y-3">
            {skills.map(sk => (
              <div key={sk.id} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900">
                      {sk.name}{' '}
                      <span className="font-mono text-[10px] text-[#3B5F82]">{sk.version}</span>
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5">{sk.description}</p>
                  </div>
                  <button
                    onClick={() => handleMountSkill(sk.id)}
                    className="px-2.5 py-1 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium transition cursor-pointer shrink-0"
                  >
                    {language === 'zh' ? '挂载至 Agent' : 'Mount'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    {sk.sandbox_mode}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82]">
                    Mounted: {(sk.mounted_agents || []).join(', ')}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Row 2: P5-3 ACL RAG Knowledge Search & P6-1 Read-Only Enterprise Connectors */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* P5-3 ACL-Filtered RAG Search */}
        <div className="lg:col-span-7 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-[#3B5F82]" />
              <h3 className="text-sm font-semibold text-slate-900">
                {language === 'zh' ? 'P5-3 租户 ACL 隔离知识检索 (RAG)' : 'P5-3 Tenant-ACL Isolated RAG Search'}
              </h3>
            </div>
            <span className="text-[10px] font-mono text-[#00875A] font-medium">Tenant Boundary Enforced</span>
          </div>

          <form onSubmit={handleRagSearch} className="flex gap-2">
            <input
              type="text"
              value={ragQuery}
              onChange={e => setRagQuery(e.target.value)}
              placeholder={language === 'zh' ? '输入检索词 (例如: cni, upgrade, beta)' : 'Query corpus (e.g. cni, upgrade, beta)'}
              className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '检索' : 'Search'}</span>
            </button>
          </form>

          {ragResponse && (
            <div className="space-y-2.5 text-xs">
              <div className="text-[11px] font-mono text-slate-500">
                Scope: {ragResponse.tenant_id} / {ragResponse.project_id} — Hits: {ragResponse.data?.length ?? 0}
              </div>
              {Array.isArray(ragResponse.data) && ragResponse.data.length > 0 ? (
                ragResponse.data.map((hit: any) => (
                  <div key={hit.document_id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{hit.title}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                        UNTRUSTED_DATA • {hit.relevance_score}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-700">{hit.snippet}</p>
                    <div className="text-[10px] font-mono text-[#3B5F82]">Source: {hit.source_uri}</div>
                  </div>
                ))
              ) : (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 font-mono text-[11px]">
                  {language === 'zh'
                    ? '当前租户权限下无匹配文档（跨租户敏感语料如 tenant_beta_labs 已被严格隔离拦截）。'
                    : 'No authorized documents matched inside current tenant ACL (cross-tenant secrets isolated).'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* P6-1 Enterprise Read-Only Connector Contract */}
        <div className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[#3B5F82]" />
              <h3 className="text-sm font-semibold text-slate-900">
                {language === 'zh' ? 'P6-1 企业只读连接器契约校验' : 'P6-1 Enterprise Read-Only Connectors'}
              </h3>
            </div>
            <span className="text-[10px] font-mono text-[#3B5F82]">Strict Read-Only</span>
          </div>

          <div className="flex gap-2">
            {(['github', 'jira', 'confluence'] as const).map(p => (
              <button
                key={p}
                onClick={() => setEnterpriseProvider(p)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono border capitalize transition cursor-pointer ${
                  enterpriseProvider === p
                    ? 'bg-[#00A971] border-[#00A971] text-white font-semibold'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => handleEnterpriseQuery('read')}
              className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium transition cursor-pointer"
            >
              {language === 'zh' ? '执行只读契约查询 (Read)' : 'Query Read-Only'}
            </button>
            <button
              onClick={() => handleEnterpriseQuery('write')}
              className="px-3.5 py-2 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '测试写操作拦截 (Write Reject)' : 'Verify Write Rejection'}</span>
            </button>
          </div>

          {enterpriseResult && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono space-y-1">
              <div className="text-slate-600 font-semibold">
                Action: {enterpriseResult.action.toUpperCase()} • HTTP {enterpriseResult.status}
              </div>
              <div className="text-slate-800 overflow-auto max-h-44 whitespace-pre-wrap break-words">
                {JSON.stringify(enterpriseResult.payload, null, 2)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
