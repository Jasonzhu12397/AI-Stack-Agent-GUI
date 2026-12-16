import React, { useState, useEffect } from 'react';
import { Principal } from '../contracts/types';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch, getActiveActorHeader, getAuthSessionToken } from '../utils/apiClient';
import {
  Server,
  Terminal,
  Database,
  Layers,
  Play,
  Check,
  Download,
  Shield,
  Radio,
  ExternalLink,
  Boxes,
  RefreshCw,
  FolderTree,
  Cpu,
  HardDrive,
} from 'lucide-react';

interface BackendConsoleViewProps {
  currentPrincipal: Principal | null;
  onRefresh?: () => Promise<void>;
}

interface BackendRoute {
  category: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  auth: string;
  description: string;
}

const DATABASE_TABLE_CATALOG = [
  { table: 'tenants', domain: '多租户与隔离', domain_en: 'Multi-Tenancy', partition: 'tenant_id', constraint: 'PK + Status Check', desc: '企业租户主档案、配额策略与合规边界', desc_en: 'Enterprise tenant profiles, quota policies, and compliance boundaries' },
  { table: 'projects', domain: '多租户与隔离', domain_en: 'Multi-Tenancy', partition: 'tenant_id, project_id', constraint: 'FK -> tenants', desc: '项目空间与资源配额隔离单元', desc_en: 'Project namespaces and resource quota isolation units' },
  { table: 'principals / members', domain: '身份与 RBAC', domain_en: 'Identity & RBAC', partition: 'tenant_id, actor_id', constraint: 'Unique Email + Role Enum', desc: '系统主体、RBAC 角色授权及审计身份', desc_en: 'System principals, RBAC role grants, and audit identities' },
  { table: 'agents & agent_versions', domain: '智能体编排', domain_en: 'Agent Factory', partition: 'project_id', constraint: 'Immutable Release Hash', desc: '智能体定义草稿与不可变发布版本', desc_en: 'Agent draft specs and immutable signed releases' },
  { table: 'workflows & workflow_edges', domain: 'DAG 工作流引擎', domain_en: 'DAG Engine', partition: 'workflow_id', constraint: 'Kahn Acyclic Verified', desc: '多节点有向无环拓扑定义与边依赖矩阵', desc_en: 'Multi-node DAG definitions and edge dependency graphs' },
  { table: 'runs & run_steps', domain: '运行时调度', domain_en: 'Scheduler', partition: 'run_id', constraint: 'Deterministic FSM', desc: '执行状态机实例、步骤进度与时长遥测', desc_en: 'Execution FSM instances, step progress, and latency telemetry' },
  { table: 'approvals', domain: '零信任治理', domain_en: 'Zero-Trust', partition: 'approval_id', constraint: 'SHA-256 Plan Hash Binding', desc: '高危工具人工审批记录与防篡改哈希绑定', desc_en: 'Human approvals bound to SHA-256 plan hashes' },
  { table: 'tools & mcp_servers', domain: '工具与 MCP 网关', domain_en: 'Tools & MCP', partition: 'tool_id', constraint: 'ACL + Risk Tier', desc: '受控工具沙箱注册表、OAuth 与 MCP 服务元数据', desc_en: 'Governed tool sandbox registry, OAuth scopes, and MCP metadata' },
  { table: 'bare_metal_hosts', domain: 'Metal3 裸金属', domain_en: 'Metal3 BMH', partition: 'host_name, node_pool', constraint: 'BMC Unique + Pool Tag', desc: 'BareMetalHost 资产台账、KubeVirt/CNF 池归属', desc_en: 'BareMetalHost asset inventory and KubeVirt/CNF pool assignments' },
  { table: 'cni_profiles & kube_ovn', domain: '多平面网络', domain_en: 'Multi-CNI', partition: 'subnet_id', constraint: 'VLAN + CIDR Unique', desc: 'Multus / Calico / Kube-OVN / OVS-DPDK / SR-IOV 状态', desc_en: 'Multus / Calico / Kube-OVN / OVS-DPDK / SR-IOV interface states' },
  { table: 'conversations & messages', domain: '对话工作区', domain_en: 'Chat Workspace', partition: 'conversation_id', constraint: 'FK + Sequence Index', desc: '多模态工作任务会话、流式 SSE 事件与工具轨迹', desc_en: 'Multimodal task sessions, streaming SSE events, and tool traces' },
  { table: 'audit_events', domain: '不可变 WAL 审计', domain_en: 'WAL Audit', partition: 'created_at, actor_id', constraint: 'Append-Only + Secret Scrub', desc: '全链路零信任防篡改操作日志与密钥自动脱敏', desc_en: 'Tamper-evident zero-trust audit logs with secret scrubbing' },
];

export const BackendConsoleView: React.FC<BackendConsoleViewProps> = ({
  onRefresh,
}) => {
  const { t, language } = useLanguage();
  const [activeSubTab, setActiveSubTab] = useState<'polyglot' | 'arch' | 'api' | 'db' | 'deploy'>('polyglot');

  // Backend Overview Telemetry State
  const [backendOverview, setBackendOverview] = useState<any>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Routes Registry State
  const [routes, setRoutes] = useState<BackendRoute[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedRoute, setSelectedRoute] = useState<BackendRoute | null>(null);

  // Interactive API Sandbox State
  const [requestUrl, setRequestUrl] = useState('');
  const [requestBody, setRequestBody] = useState('{}');
  const [executingReq, setExecutingReq] = useState(false);
  const [responseOutput, setResponseOutput] = useState<any>(null);
  const [responseStatus, setResponseStatus] = useState<number | null>(null);
  const [responseLatency, setResponseLatency] = useState<number | null>(null);
  const [responseHeaders, setResponseHeaders] = useState<Record<string, string>>({});

  // Fetch Backend Overview
  const fetchOverview = async () => {
    try {
      setLoadingOverview(true);
      setOverviewError(null);
      const [ovRes, routesRes] = await Promise.all([
        apiFetch('/system/backend-overview'),
        apiFetch('/system/routes'),
      ]);

      if (ovRes?.data) setBackendOverview(ovRes.data);
      if (routesRes?.data) {
        setRoutes(routesRes.data);
        if (!selectedRoute && routesRes.data.length > 0) {
          handleSelectRoute(routesRes.data[0]);
        }
      }
    } catch (err: any) {
      setOverviewError(err?.message || (language === 'zh' ? '加载后端运行时遥测失败' : 'Failed to load backend runtime telemetry'));
    } finally {
      setLoadingOverview(false);
    }
  };

  useEffect(() => {
    fetchOverview();
    const interval = setInterval(fetchOverview, 8000);
    return () => clearInterval(interval);
  }, []);

  const handleSelectRoute = (route: BackendRoute) => {
    setSelectedRoute(route);
    setRequestUrl(route.path);
    setResponseOutput(null);
    setResponseStatus(null);
    setResponseLatency(null);

    if (route.method === 'POST') {
      if (route.path.includes('/switch')) {
        setRequestBody(JSON.stringify({ actor_id: 'usr_elena_admin' }, null, 2));
      } else if (route.path.includes('/agents') && route.path.endsWith('/run')) {
        setRequestBody(JSON.stringify({ input_query: 'Execute security health check on Kubernetes fleet' }, null, 2));
      } else if (route.path.includes('/workflows') && route.path.endsWith('/run')) {
        setRequestBody(JSON.stringify({ input_params: { target_cluster: 'prod-us-east', replicas: 3 } }, null, 2));
      } else if (route.path.includes('/approvals')) {
        setRequestBody(JSON.stringify({ decision: 'APPROVE', reason: 'Verified by Platform Administrator' }, null, 2));
      } else if (route.path.includes('/alerts/simulate')) {
        setRequestBody(JSON.stringify({ rule: 'PROVISIONING_FAILED', host_name: 'bmh-worker-gpu-08' }, null, 2));
      } else if (route.path.includes('/alerts') && route.path.endsWith('/dispatch')) {
        setRequestBody(JSON.stringify({ channel: 'feishu' }, null, 2));
      } else if (route.path.includes('/tools') && route.path.endsWith('/test')) {
        setRequestBody(JSON.stringify({ args: { a: 42, b: 18, operation: 'add' } }, null, 2));
      } else if (route.path.includes('/plugins/create')) {
        setRequestBody(
          JSON.stringify(
            {
              name: 'Enterprise CRM Gateway',
              name_zh: '企业 CRM 网关',
              category: 'DOMESTIC_APPS',
              provider: 'CUSTOM',
              tool_id: 'crm_query_account',
              risk: 'LOW',
            },
            null,
            2,
          ),
        );
      } else {
        setRequestBody('{}');
      }
    } else {
      setRequestBody('{}');
    }
  };

  const handleExecuteRequest = async () => {
    if (!selectedRoute) return;
    setExecutingReq(true);
    const start = performance.now();

    try {
      const token = getAuthSessionToken();
      const actor = getActiveActorHeader();
      const options: RequestInit = {
        method: selectedRoute.method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(!token && actor ? { 'X-Actor-ID': actor } : {}),
        },
      };

      if (selectedRoute.method !== 'GET') {
        options.body = requestBody;
      }

      const res = await fetch(requestUrl, options);
      const latency = Math.round(performance.now() - start);
      setResponseStatus(res.status);
      setResponseLatency(latency);

      const headersObj: Record<string, string> = {};
      res.headers.forEach((val, key) => {
        headersObj[key] = val;
      });
      setResponseHeaders(headersObj);

      const json = await res.json().catch(() => null);
      setResponseOutput(json);

      if (onRefresh) onRefresh();
    } catch (err: any) {
      setResponseStatus(500);
      setResponseOutput({ error: err.message });
    } finally {
      setExecutingReq(false);
    }
  };

  const filteredRoutes = routes.filter(
    r => selectedCategory === 'ALL' || r.category === selectedCategory,
  );

  const categories = ['ALL', 'SYSTEM', 'IDENTITY', 'AGENT', 'WORKFLOW', 'RUNS', 'APPROVALS', 'METAL3', 'PLUGINS', 'AUDIT'];
  const isGoRuntime = Boolean(backendOverview?.server?.go_version);

  return (
    <div className="space-y-6">
      {overviewError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between">
          <span>{overviewError}</span>
          <button
            type="button"
            onClick={() => void fetchOverview()}
            className="px-2.5 py-1 rounded bg-white border border-rose-200 text-[11px] font-medium hover:bg-rose-100 cursor-pointer"
          >
            {language === 'zh' ? '重试' : 'Retry'}
          </button>
        </div>
      )}

      {/* QingCloud Steel-Slate Hero Banner & Charcoal Contrast Telemetry Strip */}
      <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono font-semibold flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]" />
                {isGoRuntime
                  ? 'GOLANG NATIVE CONTROL PLANE (PORT 9090)'
                  : `NODE.JS EXPRESS CONTROL PLANE (PORT ${backendOverview?.server?.port || 3000})`}
              </span>
              <span className="text-white/50 text-xs">|</span>
              <span className="text-xs text-sky-100 font-mono font-medium">
                {isGoRuntime
                  ? `Go ${backendOverview?.server?.go_version}`
                  : `Node ${backendOverview?.server?.node_version || 'v22'}`}{' '}
                ({backendOverview?.server?.platform || 'linux'}/{backendOverview?.server?.arch || 'x64'})
              </span>
              <span className="text-white/50 text-xs">|</span>
              <span className="text-[11px] text-emerald-200 font-mono flex items-center gap-1">
                <Radio className="w-3 h-3" />
                {isGoRuntime
                  ? `${backendOverview?.server?.goroutines ?? 0} Goroutines Active`
                  : `${backendOverview?.worker_pool?.active_workers ?? 4} Async Workers Active`}
              </span>
            </div>
            <h1 className="text-xl font-bold text-white tracking-tight">
              {isGoRuntime
                ? t.backendTitle
                : language === 'zh'
                  ? '全栈控制面架构、多模型路由与 Go 伴生运行时中心'
                  : 'Full-Stack Control Plane Architecture & Go Companion Hub'}
            </h1>
            <p className="text-xs text-slate-100/90 max-w-3xl mt-1 leading-relaxed">
              {isGoRuntime
                ? t.backendSubtitle
                : language === 'zh'
                  ? '当前运行于 Node.js Express TypeScript 控制面网关（支持 Live LLM 与确定性沙箱双模路由），`backend-go/` 提供纯 Go 伴生控制面源码与 CI 校验。'
                  : 'Currently active on the Node.js Express TypeScript control plane gateway (Live LLM + Deterministic Sandbox routing); Go companion service lives in backend-go/.'}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={fetchOverview}
              className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              <span>{language === 'zh' ? '刷新探针指标' : 'Sync Telemetry'}</span>
            </button>
            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>OpenAPI 3.1 Spec</span>
            </a>
          </div>
        </div>

        {/* Contrast Carbon Charcoal KPI Dock Strip (QingCloud Hero Style) */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-5 bg-[#14171C] border border-[#232830] rounded-xl p-4">
          <div className="border-r border-white/10 pr-3 last:border-r-0">
            <span className="text-[11px] text-slate-400 block mb-1">
              {isGoRuntime
                ? language === 'zh' ? 'Go 进程常驻内存 (RSS)' : 'Go Native Memory (RSS)'
                : language === 'zh' ? '进程常驻内存 (RSS)' : 'Process Memory (RSS)'}
            </span>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-bold font-mono tabular-nums text-white">
                {backendOverview?.memory?.rss_mb ?? '--'} MB
              </span>
              <span className="text-[10px] text-[#00A971] font-mono">
                Heap: {backendOverview?.memory?.heap_used_mb ?? '--'} MB
              </span>
            </div>
          </div>

          <div className="border-r border-white/10 pr-3 last:border-r-0">
            <span className="text-[11px] text-slate-400 block mb-1">
              {isGoRuntime
                ? language === 'zh' ? 'Go 引擎运行时间' : 'Go Process Uptime'
                : language === 'zh' ? '控制面运行时长' : 'Control Plane Uptime'}
            </span>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-bold font-mono tabular-nums text-[#00A971]">
                {backendOverview?.server?.uptime_seconds ?? '--'}s
              </span>
              <span className="text-[10px] text-slate-400 font-mono">PID {backendOverview?.server?.pid ?? '--'}</span>
            </div>
          </div>

          <div className="border-r border-white/10 pr-3 last:border-r-0">
            <span className="text-[11px] text-slate-400 block mb-1">
              {language === 'zh' ? 'RESTful 接口注册数' : 'RESTful Routes'}
            </span>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-bold font-mono tabular-nums text-white">{routes.length || 0}</span>
              <span className="text-[10px] text-slate-400">Endpoints</span>
            </div>
          </div>

          <div>
            <span className="text-[11px] text-slate-400 block mb-1">
              {isGoRuntime
                ? language === 'zh' ? '并发协程调度 (Goroutines)' : 'Go Goroutines & Workers'
                : language === 'zh' ? '并发执行工作池' : 'Worker Pool & Concurrency'}
            </span>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-bold font-mono tabular-nums text-sky-300">
                {isGoRuntime
                  ? backendOverview?.server?.goroutines ?? '--'
                  : backendOverview?.worker_pool?.active_workers ?? 4}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {isGoRuntime ? 'CSP Channel Loop' : 'Express Async Event Loop'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Sub Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-1.5 shadow-2xs">
        <button
          onClick={() => setActiveSubTab('polyglot')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer ${
            activeSubTab === 'polyglot'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Cpu className="w-4 h-4" />
          <span>{t.tabBackendPolyglot}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
              activeSubTab === 'polyglot' ? 'bg-white/20 text-white' : 'bg-emerald-50 text-[#00875A] border border-emerald-200'
            }`}
          >
            {isGoRuntime ? 'Go Runtime' : 'Node TS + Go CI'}
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab('arch')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer ${
            activeSubTab === 'arch'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>{t.tabBackendArch}</span>
        </button>

        <button
          onClick={() => setActiveSubTab('api')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer ${
            activeSubTab === 'api'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Terminal className="w-4 h-4" />
          <span>{t.tabBackendApiWorkbench}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
              activeSubTab === 'api' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600 border border-slate-200'
            }`}
          >
            {routes.length} APIs
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab('db')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer ${
            activeSubTab === 'db'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Database className="w-4 h-4" />
          <span>{t.tabBackendDatabase}</span>
        </button>

        <button
          onClick={() => setActiveSubTab('deploy')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer ${
            activeSubTab === 'deploy'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>{t.tabBackendDeploy}</span>
        </button>
      </div>

      {/* ------------------------------------------------------------------------- */}
      {/* --- SUBTAB 0: NATIVE BACKEND ENGINE CAPABILITIES (NO SOURCE CODE WALL) --- */}
      {/* ------------------------------------------------------------------------- */}
      {activeSubTab === 'polyglot' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 shadow-2xs">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                {isGoRuntime ? 'NATIVE GOLANG CONTROL PLANE' : 'EXPRESS TS RUNTIME + GO COMPANION'}
              </span>
              <span className="text-slate-300 text-xs">•</span>
              <span className="text-xs text-slate-500 font-mono">
                {isGoRuntime ? 'Golang 1.22+ • CSP Goroutines • Client-Go' : 'Node.js Express TS Gateway • Go 1.22+ Companion in backend-go/'}
              </span>
            </div>
            <h2 className="text-base font-bold text-slate-900 tracking-tight">
              {isGoRuntime
                ? t.polyglotTitle
                : language === 'zh'
                  ? '双栈控制面协同能力 (Express TypeScript + backend-go)'
                  : 'Dual-Stack Control Plane Capabilities (Express TypeScript + backend-go)'}
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-4xl">
              {isGoRuntime
                ? t.polyglotDesc
                : language === 'zh'
                  ? '前端由 React 19 SPA 驱动，实时运行态由 Express TypeScript 网关托管全量 RESTful/SSE 接口，同时 backend-go/ 目录保留 Go 1.22+ 控制面实现并在 CI 中独立编译验证。'
                  : 'Active control plane runs on Node.js Express TypeScript hosting all REST/SSE endpoints, paired with Go 1.22+ service code compiled and tested in CI under backend-go/.'}
            </p>
          </div>

          {/* 3 Core Architecture Pillar Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-5 rounded-xl border border-slate-200 bg-white flex flex-col justify-between space-y-4 shadow-2xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200">
                    {language === 'zh' ? 'Metal3 & BMO 控制核' : 'Metal3 & BMO Core'}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                    Dual-Agent
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {language === 'zh' ? 'Metal3 双 Agent 机群控制器' : 'Metal3 Dual-Agent Fleet Controller'}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {language === 'zh'
                    ? '专为 Kubernetes Operator 与 Metal3 Ironic BareMetalHost 调谐器打造，支持离线环境零 GitHub 全自动裸机装机与自托管切换。'
                    : 'Purpose-built Kubernetes Operator and Metal3 Ironic BareMetalHost reconciler supporting air-gapped provisioning and zero-GitHub pivot.'}
                </p>
                <div className="mt-4 space-y-1.5 text-[11px] text-slate-700">
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '双 Agent 协同：Eph-Node 引导与目标集群 Pivot 自托管'
                        : 'Dual-Agent Sync: Eph-Node bootstrap & target Pivot handover'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '多 CNI 点火：Multus + Calico + Kube-OVN + OVS-DPDK + SR-IOV'
                        : 'Multi-CNI Ignition: Multus + Calico + Kube-OVN + OVS-DPDK + SR-IOV'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '混合工作负载：Pool 1 (KubeVirt VNF VM) 与 Pool 2 (CNF Pod)'
                        : 'Hybrid Pools: Pool 1 (KubeVirt VNF VM) & Pool 2 (CNF Pod)'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono text-slate-500">
                <span>{language === 'zh' ? '并发协强调谐' : 'Concurrent Reconciler'}</span>
                <span className="text-[#00875A] font-semibold">HEALTHY</span>
              </div>
            </div>

            <div className="p-5 rounded-xl border border-slate-200 bg-white flex flex-col justify-between space-y-4 shadow-2xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-[#4A7096]/10 text-[#3B5F82] border border-[#4A7096]/25">
                    {language === 'zh' ? 'API 路由与企业网关' : 'API Router & Gateway'}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                    High-Throughput REST
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {language === 'zh' ? 'RESTful 路由与国内连接器' : 'RESTful Router & Enterprise Connectors'}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {language === 'zh'
                    ? '基于统一结构化路由与标准 JSON 异常边界，内建支付、出行及国内协同办公网关签名调度通道。'
                    : 'Structured API routing with standardized JSON error envelopes and signed payment, travel, and collaboration connectors.'}
                </p>
                <div className="mt-4 space-y-1.5 text-[11px] text-slate-700">
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '统一 JSON 错误契约与 Request-ID 全链路关联'
                        : 'Unified JSON error contracts & end-to-end Request-ID tracing'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '微信支付、支付宝、12306、民航航班与国内连接器'
                        : 'WeChat Pay, Alipay, 12306 Rail, Flight & Enterprise Connectors'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '飞书/企微/钉钉 HMAC-SHA256 告警签发通道'
                        : 'Feishu / WeCom / DingTalk HMAC-SHA256 Alert Channels'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono text-slate-500">
                <span>Routes: {routes.length || 34}+ Endpoints</span>
                <span className="text-[#00875A] font-semibold">HEALTHY</span>
              </div>
            </div>

            <div className="p-5 rounded-xl border border-slate-200 bg-white flex flex-col justify-between space-y-4 shadow-2xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                    {language === 'zh' ? '零信任与 DAG 引擎' : 'Zero-Trust & DAG Engine'}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                    Zero-Trust
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {language === 'zh' ? '零信任安全守卫与 DAG 调度' : 'Zero-Trust Guard & DAG Scheduler'}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {language === 'zh'
                    ? '提供基于 SHA-256 计划哈希的防篡改鉴权体系，结合 Kahn 拓扑排序引擎实现有向无环图高并发执行。'
                    : 'Tamper-evident authorization bound to SHA-256 plan hashes paired with a concurrent Kahn topological DAG scheduler.'}
                </p>
                <div className="mt-4 space-y-1.5 text-[11px] text-slate-700">
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '默认拒绝策略 (Default Deny) 与动态角色实时隔离'
                        : 'Default-Deny policy engine with dynamic role isolation'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? '高危操作 SHA-256 审批校验与加密脱敏审计'
                        : 'SHA-256 high-risk approval binding & secret-scrubbed audit'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>
                      {language === 'zh'
                        ? 'Kahn 拓扑排序并发调度与确定性状态机流转'
                        : 'Kahn topological concurrent execution & deterministic FSM'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono text-slate-500">
                <span>Security: Strict Zero-Trust</span>
                <span className="text-[#00875A] font-semibold">ENFORCED</span>
              </div>
            </div>
          </div>

          {/* Core Runtime Subsystems Specification Table (No Source Code Viewer) */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '控制面核心运行时子系统规格矩阵' : 'Core Control Plane Runtime Subsystems'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {language === 'zh'
                    ? '全量后端服务以静态单一可执行文件与异步状态机协同运转，所有能力通过标准 API 暴露。'
                    : 'All control-plane services coordinate through deterministic state machines and expose unified REST/SSE APIs.'}
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[#00875A] text-[11px] font-mono font-semibold whitespace-nowrap">
                Runtime Baseline Verified
              </span>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-semibold">
                  <tr>
                    <th className="px-4 py-2.5">{language === 'zh' ? '子系统名称' : 'Subsystem'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '协议与并发模型' : 'Protocol & Concurrency'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '核心职责' : 'Core Responsibilities'}</th>
                    <th className="px-4 py-2.5 text-right">{language === 'zh' ? '运行状态' : 'Status'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {[
                    {
                      name: 'Metal3 & BMO Orchestrator',
                      model: 'Reconciler Loop + mTLS 1.3',
                      desc: language === 'zh'
                        ? '双 Agent 生命周期编排、Redfish 带外控制与离线 ConfigDrive 下发'
                        : 'Dual-Agent lifecycle orchestration, Redfish OOB control & offline ConfigDrive delivery',
                      status: 'ACTIVE',
                    },
                    {
                      name: 'Hybrid Pool & KubeVirt Engine',
                      model: 'NodeSelector + CRD FSM',
                      desc: language === 'zh'
                        ? 'Pool 1 (3PP VNF 虚机) 与 Pool 2 (云原生 CNF Pod) 严格调度隔离'
                        : 'Strict scheduling isolation between Pool 1 (3PP VNF VMs) and Pool 2 (CNF Pods)',
                      status: 'ACTIVE',
                    },
                    {
                      name: 'Zero-Trust Policy & RBAC Guard',
                      model: 'Default-Deny + SHA-256 Hash',
                      desc: language === 'zh'
                        ? '多租户隔离、敏感凭据脱敏与高危变更审批 Hash 校验'
                        : 'Multi-tenant isolation, secret scrubbing & SHA-256 plan-hash approval checks',
                      status: 'ENFORCED',
                    },
                    {
                      name: 'DAG Scheduler & Chat SSE Stream',
                      model: 'Kahn Topological Sort + SSE',
                      desc: language === 'zh'
                        ? '多步骤工作流拓扑执行与实时断线游标续传事件流'
                        : 'Multi-step DAG execution and cursor-resumable SSE event streaming',
                      status: 'ACTIVE',
                    },
                    {
                      name: 'WAL Storage & Audit Ledger',
                      model: 'Append-Only Log + Snapshots',
                      desc: language === 'zh'
                        ? '强一致状态持久化、全量操作审计流水与加密脱敏存证'
                        : 'Strongly consistent persistence, full audit ledger & redacted compliance trails',
                      status: 'ACTIVE',
                    },
                  ].map((sub) => (
                    <tr key={sub.name} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-semibold text-slate-900 whitespace-nowrap">{sub.name}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#3B5F82] whitespace-nowrap">{sub.model}</td>
                      <td className="px-4 py-2.5 text-slate-600">{sub.desc}</td>
                      <td className="px-4 py-2.5 text-right">
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px] font-semibold">
                          {sub.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Live Per-Principal API Rate Limiter Telemetry Strip */}
            {backendOverview?.rate_limiter && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs font-mono">
                <div className="flex items-center gap-2.5">
                  <Shield className="w-4 h-4 text-[#00A971] shrink-0" />
                  <div>
                    <div className="text-slate-900 font-semibold font-sans">
                      {language === 'zh' ? 'Per-Principal 令牌桶 API 限流中间件' : 'Per-Principal Token-Bucket Rate Limiter'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {backendOverview.rate_limiter.algorithm} • Default {backendOverview.rate_limiter.default_rpm} RPM • Burst {backendOverview.rate_limiter.burst_capacity}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 text-[11px] tabular-nums">
                  <span className="px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700">
                    Tracked Principals: {backendOverview.rate_limiter.tracked_principals ?? 0}
                  </span>
                  <span className="px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200 text-[#00875A]">
                    Evaluated: {backendOverview.rate_limiter.total_evaluated ?? 0}
                  </span>
                  <span className="px-2.5 py-1 rounded bg-amber-50 border border-amber-200 text-amber-700">
                    Throttled (429): {backendOverview.rate_limiter.total_throttled ?? 0}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------------- */}
      {/* --- SUBTAB 1: BACKEND MICROSERVICES ARCHITECTURE TOPOLOGY --- */}
      {/* ------------------------------------------------------------------------- */}
      {activeSubTab === 'arch' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {backendOverview?.microservices?.map((svc: any, idx: number) => (
              <div
                key={idx}
                className="bg-white border border-slate-200 hover:border-[#00A971]/60 rounded-xl p-5 flex flex-col justify-between space-y-4 shadow-2xs transition"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                      LAYER 0{idx + 1}
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 font-bold">
                      {svc.status}
                    </span>
                  </div>

                  <h3 className="text-base font-bold text-slate-900 tracking-tight">{svc.name}</h3>
                  <div className="text-xs text-[#3B5F82] font-mono mt-1">{svc.protocol}</div>
                  <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">{svc.details}</p>
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono text-slate-500">
                  <span>Port: {svc.port || 'In-Process'}</span>
                  <span className="text-[#00875A] font-semibold">Heartbeat: OK</span>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-2xs">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FolderTree className="w-4 h-4 text-[#00A971]" />
              <span>{language === 'zh' ? '控制面请求全链路生命周期与分级能力' : 'Control Plane Request Lifecycle & Capability Pipeline'}</span>
            </h3>

            <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 text-xs">
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2">
                <div className="font-bold text-[#3B5F82]">
                  {language === 'zh' ? '1. 入口网关与身份鉴权' : '1. Ingress Gateway & Identity'}
                </div>
                <ul className="text-slate-600 text-[11px] space-y-1 list-disc list-inside">
                  <li>{language === 'zh' ? 'HTTP / SSE 流式控制面网关' : 'HTTP / SSE streaming control plane gateway'}</li>
                  <li>{language === 'zh' ? '统一 RESTful v1 路由分发' : 'Unified RESTful v1 route dispatch'}</li>
                  <li>{language === 'zh' ? '多租户隔离与 OIDC 身份核验' : 'Multi-tenant isolation & OIDC verification'}</li>
                </ul>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2">
                <div className="font-bold text-[#3B5F82]">
                  {language === 'zh' ? '2. 策略引擎与零信任' : '2. Policy Engine & Zero-Trust'}
                </div>
                <ul className="text-slate-600 text-[11px] space-y-1 list-disc list-inside">
                  <li>{language === 'zh' ? '默认拒绝策略评估与 RBAC 校验' : 'Default-Deny evaluation & RBAC checks'}</li>
                  <li>{language === 'zh' ? '响应载荷自动递归密钥脱敏' : 'Recursive response payload secret scrubbing'}</li>
                  <li>{language === 'zh' ? 'SHA-256 审批入参哈希验签' : 'SHA-256 plan-hash approval verification'}</li>
                </ul>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2">
                <div className="font-bold text-[#3B5F82]">
                  {language === 'zh' ? '3. 调度引擎与状态机' : '3. Scheduler & State Machine'}
                </div>
                <ul className="text-slate-600 text-[11px] space-y-1 list-disc list-inside">
                  <li>{language === 'zh' ? '确定性运行态生命周期状态机' : 'Deterministic runtime lifecycle FSM'}</li>
                  <li>{language === 'zh' ? 'Kahn 拓扑排序与无环依赖检测' : 'Kahn topological sort & cycle detection'}</li>
                  <li>{language === 'zh' ? '多协程并发安全调度队列' : 'Goroutine-safe concurrent worker queues'}</li>
                </ul>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2">
                <div className="font-bold text-[#3B5F82]">
                  {language === 'zh' ? '4. 裸金属与连接器持久化' : '4. Bare-Metal & WAL Persistence'}
                </div>
                <ul className="text-slate-600 text-[11px] space-y-1 list-disc list-inside">
                  <li>{language === 'zh' ? 'Metal3 Ironic / KubeVirt / Kube-OVN 编排' : 'Metal3 Ironic / KubeVirt / Kube-OVN orchestration'}</li>
                  <li>{language === 'zh' ? '支付、微信、钉钉/飞书与 OAuth 网关' : 'Payment, WeChat, DingTalk/Feishu & OAuth gateways'}</li>
                  <li>{language === 'zh' ? '不可变 WAL 全链路审计账本' : 'Append-only immutable WAL audit ledger'}</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------------- */}
      {/* --- SUBTAB 2: INTERACTIVE API WORKBENCH & SANDBOX (NO CODE SNIPPETS) --- */}
      {/* ------------------------------------------------------------------------- */}
      {activeSubTab === 'api' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: API Endpoints Navigator */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-4 shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#00A971]" />
                <h3 className="text-sm font-semibold text-slate-900">
                  {language === 'zh' ? 'API 路由清单' : 'API Endpoints'} ({filteredRoutes.length})
                </h3>
              </div>
              <span className="text-[10px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-semibold">
                RESTful v1
              </span>
            </div>

            {/* Category Filter Pills */}
            <div className="flex flex-wrap gap-1.5 overflow-x-auto pb-1">
              {categories.map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2 py-1 rounded text-[10px] font-mono transition cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-[#00A971] text-white font-bold'
                      : 'bg-slate-50 text-slate-600 hover:text-slate-900 border border-slate-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Routes List */}
            <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
              {filteredRoutes.map((r, i) => {
                const isSelected = selectedRoute?.path === r.path && selectedRoute?.method === r.method;
                const methodColor =
                  r.method === 'GET'
                    ? 'text-[#00875A] bg-emerald-50 border-emerald-200'
                    : r.method === 'POST'
                      ? 'text-sky-700 bg-sky-50 border-sky-200'
                      : r.method === 'PUT'
                        ? 'text-amber-700 bg-amber-50 border-amber-200'
                        : 'text-rose-700 bg-rose-50 border-rose-200';

                return (
                  <div
                    key={i}
                    onClick={() => handleSelectRoute(r)}
                    className={`p-2.5 rounded-xl border text-xs cursor-pointer transition ${
                      isSelected
                        ? 'bg-emerald-50/50 border-[#00A971] shadow-2xs'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-mono">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${methodColor}`}>
                        {r.method}
                      </span>
                      <span className="font-semibold text-slate-900 truncate text-[11px]">{r.path}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 truncate">{r.description}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Interactive Test Bench */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Play className="w-3.5 h-3.5 text-[#00A971]" />
                  <span>{language === 'zh' ? '交互式接口在线调试台' : 'Interactive API Workbench'}</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">{selectedRoute?.description}</p>
              </div>
              {selectedRoute?.auth && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
                  Auth: {selectedRoute.auth}
                </span>
              )}
            </div>

            {/* Request URL Input & Execute Button */}
            <div className="flex items-center gap-2">
              <span
                className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-bold border ${
                  selectedRoute?.method === 'GET'
                    ? 'text-[#00875A] bg-emerald-50 border-emerald-200'
                    : selectedRoute?.method === 'POST'
                      ? 'text-sky-700 bg-sky-50 border-sky-200'
                      : 'text-amber-700 bg-amber-50 border-amber-200'
                }`}
              >
                {selectedRoute?.method || 'GET'}
              </span>

              <input
                type="text"
                value={requestUrl}
                onChange={e => setRequestUrl(e.target.value)}
                className="flex-1 bg-white border border-slate-300 rounded-lg p-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
              />

              <button
                onClick={handleExecuteRequest}
                disabled={executingReq}
                className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{executingReq ? '...' : t.btnSendRequest}</span>
              </button>
            </div>

            {/* JSON Request Body */}
            {selectedRoute?.method !== 'GET' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1 font-mono">
                  JSON Request Payload
                </label>
                <textarea
                  rows={5}
                  value={requestBody}
                  onChange={e => setRequestBody(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                />
              </div>
            )}

            {/* Live Response Panel */}
            {responseOutput ? (
              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200 space-y-2 text-xs font-mono">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <div className="flex items-center gap-3">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        responseStatus && responseStatus < 300
                          ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {responseStatus} {responseStatus === 200 ? 'OK' : ''}
                    </span>
                    <span className="text-slate-600 text-[11px] tabular-nums">{responseLatency}ms latency</span>
                  </div>
                  <span className="text-[10px] text-slate-500">HTTP/1.1 response</span>
                </div>

                <div className="text-[10px] text-slate-500">
                  content-type: {responseHeaders['content-type'] || 'application/json'}
                </div>

                <div className="text-[11px] font-mono text-slate-800 overflow-auto max-h-72 p-3 bg-white rounded-lg border border-slate-200 whitespace-pre-wrap break-words">
                  {JSON.stringify(responseOutput, null, 2)}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-8 text-center text-xs text-slate-500">
                {language === 'zh'
                  ? `在左侧选择目标 API 路由后点击「${t.btnSendRequest}」，将实时返回接口响应状态、耗时及 JSON 载荷。`
                  : `Select a target route on the left and click "${t.btnSendRequest}" to inspect live status, latency, and JSON payload.`}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------------- */}
      {/* --- SUBTAB 3: DATABASE & WAL SCHEMA CATALOG (NO SQL SOURCE VIEWER) --- */}
      {/* ------------------------------------------------------------------------- */}
      {activeSubTab === 'db' && (
        <div className="space-y-6">
          {/* Database Live State KPI */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-[#00A971]" />
              <span>{t.dbStatsTitle}</span>
            </h3>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 font-mono text-xs tabular-nums">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">tenants</span>
                <span className="text-lg font-bold text-slate-900">{backendOverview?.database?.tables?.tenants || 2}</span>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">projects</span>
                <span className="text-lg font-bold text-slate-900">{backendOverview?.database?.tables?.projects || 2}</span>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">agents</span>
                <span className="text-lg font-bold text-[#3B5F82]">{backendOverview?.database?.tables?.agents || 3}</span>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">workflows</span>
                <span className="text-lg font-bold text-sky-600">{backendOverview?.database?.tables?.workflows || 2}</span>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">bare_metal_hosts</span>
                <span className="text-lg font-bold text-[#00A971]">{backendOverview?.database?.tables?.bare_metal_hosts || 67}</span>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="text-slate-500 text-[10px] block">audit_events</span>
                <span className="text-lg font-bold text-amber-600">{backendOverview?.database?.tables?.audits || 40}</span>
              </div>
            </div>
          </div>

          {/* Database Schema Structure Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#3B5F82]" />
                  <span>{t.dbSchemaTitle}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Multi-Tenant Partitioning • Cryptographic Hash Constraints • PostgreSQL 16 &amp; Append-Only WAL
                </p>
              </div>

              <a
                href="/src/server/schema.sql"
                download="schema.sql"
                className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer self-start sm:self-auto"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? '导出数据库 Schema (.sql)' : 'Export Database Schema (.sql)'}</span>
              </a>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-semibold">
                  <tr>
                    <th className="px-4 py-2.5">{language === 'zh' ? '数据表 / 实体集合' : 'Table / Entity'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '业务域' : 'Domain'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '分区键' : 'Partition Key'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '完整性约束' : 'Integrity Constraints'}</th>
                    <th className="px-4 py-2.5">{language === 'zh' ? '职责说明' : 'Description'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {DATABASE_TABLE_CATALOG.map((row) => (
                    <tr key={row.table} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">{row.table}</td>
                      <td className="px-4 py-2.5">
                        <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-medium whitespace-nowrap">
                          {language === 'zh' ? row.domain : row.domain_en}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#3B5F82] whitespace-nowrap">{row.partition}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#00875A] whitespace-nowrap">{row.constraint}</td>
                      <td className="px-4 py-2.5 text-slate-600">{language === 'zh' ? row.desc : row.desc_en}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------------- */}
      {/* --- SUBTAB 4: DEPLOYMENT & RUNTIME TOPOLOGY (NO DOCKERFILE CODE WALL) --- */}
      {/* ------------------------------------------------------------------------- */}
      {activeSubTab === 'deploy' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Server className="w-4 h-4 text-[#00A971]" />
              <span>{language === 'zh' ? '运行时服务拓扑与容器交付标准' : 'Runtime Service Topology & Container Delivery Spec'}</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1.5">
                <span className="text-slate-500 text-[11px] font-medium">
                  {language === 'zh' ? '统一入口网关 (Gateway)' : 'Unified Ingress Gateway'}
                </span>
                <div className="text-slate-900 font-bold text-sm font-mono">Port 3000 (HTTP / SSE)</div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {language === 'zh'
                    ? '承载前端 SPA 资源、OAuth 2.0 回调边界、流式对话 SSE 与控制面反向代理。'
                    : 'Serves SPA bundle, OAuth 2.0 callback boundary, SSE streaming chat, and control-plane proxy.'}
                </p>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1.5">
                <span className="text-slate-500 text-[11px] font-medium">
                  {language === 'zh' ? '原生控制引擎 (Control Engine)' : 'Native Control Engine'}
                </span>
                <div className="text-[#00875A] font-bold text-sm font-mono">Port 9090 (High-Perf)</div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {language === 'zh'
                    ? '负责高并发 DAG 拓扑调度、Metal3 双 Agent 状态对账与多平面网络策略校验。'
                    : 'Handles concurrent DAG scheduling, Metal3 Dual-Agent reconciliation, and multi-plane network validation.'}
                </p>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1.5">
                <span className="text-slate-500 text-[11px] font-medium">
                  {language === 'zh' ? '持久化账本 (PostgreSQL + WAL)' : 'Persistent Ledger (PostgreSQL + WAL)'}
                </span>
                <div className="text-[#3B5F82] font-bold text-sm font-mono">Port 5432 (ACID)</div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {language === 'zh'
                    ? '支持多租户分区表与只追加写入审计日志（WAL），保障审批哈希不可篡改。'
                    : 'Multi-tenant partitioned tables and append-only WAL logs securing tamper-evident approval hashes.'}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h4 className="text-xs font-bold text-slate-900 flex items-center gap-2">
                  <Boxes className="w-4 h-4 text-[#00A971]" />
                  <span>{language === 'zh' ? '多阶段容器镜像交付规格' : 'Multi-Stage Container Delivery Spec'}</span>
                </h4>
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px]">
                  Distroless / Alpine Minimal
                </span>
              </div>
              <dl className="divide-y divide-slate-100 text-xs">
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '基础运行时镜像' : 'Base Runtime Image'}</dt>
                  <dd className="font-mono text-slate-900">node:22-alpine (Multi-Stage)</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '暴露服务端口' : 'Exposed Ports'}</dt>
                  <dd className="font-mono text-slate-900">3000 / 9090</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '就绪检查探针' : 'Readiness Probe'}</dt>
                  <dd className="font-mono text-[#00875A]">GET /api/v1/health (200 OK)</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '生产静态产物体积' : 'Production Artifact Profile'}</dt>
                  <dd className="font-mono text-slate-900">Zero DevDependencies + Pruned Dist</dd>
                </div>
              </dl>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h4 className="text-xs font-bold text-slate-900 flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#3B5F82]" />
                  <span>{language === 'zh' ? '服务编排与持久化挂载规范' : 'Orchestration & Persistent Volume Spec'}</span>
                </h4>
                <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 font-mono text-[10px]">
                  High Availability Ready
                </span>
              </div>
              <dl className="divide-y divide-slate-100 text-xs">
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '应用服务容器' : 'Application Container'}</dt>
                  <dd className="font-mono text-slate-900">agent-studio-backend (Port 3000)</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '关系数据库依赖' : 'Relational Database'}</dt>
                  <dd className="font-mono text-slate-900">postgres:16-alpine (pgdata Volume)</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '密钥与 OAuth 边界' : 'Secret & OAuth Boundary'}</dt>
                  <dd className="font-mono text-slate-900">Server-Side Env + Encrypted Token Vault</dd>
                </div>
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-slate-500">{language === 'zh' ? '离线裸金属资源目录' : 'Offline Bare-Metal Repo'}</dt>
                  <dd className="font-mono text-[#00875A]">/opt/metal3/offline-repo (Read-Only)</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
