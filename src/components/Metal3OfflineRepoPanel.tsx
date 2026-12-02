import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Check,
  Download,
  FileCode2,
  HardDrive,
  Cpu,
  ShieldCheck,
  RefreshCw,
  FolderGit2,
  Terminal,
  MemoryStick,
  AlertTriangle,
  Send,
  FileText,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import type {
  OfflineRepoArtifact,
  OfflineRepoVerificationReport,
  RenderedCloudInitBundle,
} from '../domain/metal3OfflineRepo';

interface Metal3OfflineRepoPanelProps {
  ephLiveOs?: {
    os_name: string;
    version: string;
    boot_mode: string;
    root_fs: string;
    ram_tmpfs_total_gb: number;
    ram_tmpfs_used_mb: number;
    disk_write_bytes: number;
    ai_agent_pod_mode: string;
    pod_volume_medium: string;
    image_pull_policy: string;
    offline_repo_path: string;
    git_clone_required: boolean;
  };
}

export const Metal3OfflineRepoPanel: React.FC<Metal3OfflineRepoPanelProps> = ({ ephLiveOs }) => {
  const [files, setFiles] = useState<OfflineRepoArtifact[]>([]);
  const [summary, setSummary] = useState<Record<string, any> | null>(null);
  const [category, setCategory] = useState<string>('ALL');
  const [selectedId, setSelectedId] = useState<string>('eph_inmem_pod_yaml');
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [report, setReport] = useState<OfflineRepoVerificationReport | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Cloud-Init Per-Node Push State
  const [ciRole, setCiRole] = useState<'eph-node' | 'control-plane' | 'worker-gpu'>('eph-node');
  const [ciNodeName, setCiNodeName] = useState('eph-bootstrap-node-01');
  const [ciManifestIds, setCiManifestIds] = useState<string[]>([
    'eph_inmem_pod_yaml',
    'ironic_offline_yaml',
    'bmo_capm3_offline_yaml',
  ]);
  const [ciBusy, setCiBusy] = useState(false);
  const [ciRendered, setCiRendered] = useState<RenderedCloudInitBundle | null>(null);
  const [ciPushResult, setCiPushResult] = useState<any>(null);
  const [ciError, setCiError] = useState<string | null>(null);

  const loadRepoArtifacts = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        data: { bundle_summary: Record<string, any>; files: OfflineRepoArtifact[] };
      }>('/metal3/deploy/offline-repo');
      if (res?.data?.files) {
        setFiles(res.data.files);
        setSummary(res.data.bundle_summary);
        if (res.data.files.length > 0 && !res.data.files.some((f) => f.id === selectedId)) {
          setSelectedId(res.data.files[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRepoArtifacts();
  }, []);

  const handleVerifyOffline = async () => {
    setVerifying(true);
    try {
      const res = await apiFetch<{ data: OfflineRepoVerificationReport }>('/metal3/deploy/verify-offline', {
        method: 'POST',
        body: {},
      });
      if (res?.data) setReport(res.data);
    } finally {
      setVerifying(false);
    }
  };

  const handleSelectCloudInitRole = (nextRole: 'eph-node' | 'control-plane' | 'worker-gpu') => {
    setCiRole(nextRole);
    setCiPushResult(null);
    if (nextRole === 'eph-node') {
      setCiNodeName('eph-bootstrap-node-01');
      setCiManifestIds(['eph_inmem_pod_yaml', 'ironic_offline_yaml', 'bmo_capm3_offline_yaml']);
    } else if (nextRole === 'control-plane') {
      setCiNodeName('bmh-master-k8s-01');
      setCiManifestIds(['target_ds_offline_yaml', 'metal3_rbac_yaml']);
    } else {
      setCiNodeName('bmh-worker-k8s-01');
      setCiManifestIds(['target_ds_offline_yaml', 'metal3_rbac_yaml']);
    }
  };

  const toggleManifestForCloudInit = (id: string) => {
    setCiManifestIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleRenderCloudInit = async () => {
    setCiBusy(true);
    setCiError(null);
    try {
      const res = await apiFetch<{ data: RenderedCloudInitBundle }>('/metal3/deploy/cloud-init/render', {
        method: 'POST',
        body: { node_name: ciNodeName, role: ciRole, manifest_ids: ciManifestIds },
      });
      setCiRendered(res.data);
    } catch (err: any) {
      setCiError(err?.message || '生成 cloud-init 失败');
    } finally {
      setCiBusy(false);
    }
  };

  const handlePushCloudInitToNodes = async () => {
    setCiBusy(true);
    setCiError(null);
    try {
      const renderRes = await apiFetch<{ data: RenderedCloudInitBundle }>('/metal3/deploy/cloud-init/render', {
        method: 'POST',
        body: { node_name: ciNodeName, role: ciRole, manifest_ids: ciManifestIds },
      });
      setCiRendered(renderRes.data);

      const pushRes = await apiFetch<{ data: any }>('/metal3/deploy/cloud-init/push', {
        method: 'POST',
        body: {
          node_names: [ciNodeName],
          role: ciRole,
          manifest_ids: ciManifestIds,
        },
      });
      setCiPushResult(pushRes.data);
    } catch (err: any) {
      if (err?.status === 403) {
        setCiError('当前账号缺少主机编排 (HOST_MANAGE) 权限，请在左下角切换为平台管理员 (Elena Rostova) 后再推送 ConfigDrive。');
      } else {
        setCiError(err?.message || '推送 cloud-init 到节点失败');
      }
    } finally {
      setCiBusy(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownload = (artifact: OfflineRepoArtifact) => {
    const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filteredFiles = category === 'ALL' ? files : files.filter((f) => f.category === category);
  const activeFile = files.find((f) => f.id === selectedId) || filteredFiles[0] || files[0];

  const categories = [
    { id: 'ALL', label: `全部 (${files.length})` },
    { id: 'EPH_LIVE_OS', label: 'EPH-Live OS' },
    { id: 'CLOUD_INIT', label: 'cloud-init 节点推送' },
    { id: 'AGENT_POD_YAML', label: '内存态 AI Pod' },
    { id: 'OFFLINE_MANIFESTS', label: 'Metal3 离线清单' },
    { id: 'AIRGAPPED_SCRIPTS', label: '离线打包/部署脚本' },
    { id: 'IMAGE_INVENTORY', label: '离线镜像清单' },
  ];

  const liveOs = ephLiveOs || summary?.eph_live_os;

  return (
    <div className="space-y-5">
      {/* EPH-Live OS In-Memory Runtime & In-Memory AI Agent Pod Card */}
      <div className="rounded-xl border border-cyan-800/50 bg-gradient-to-br from-slate-900 via-cyan-950/20 to-slate-950 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="px-2 py-0.5 rounded bg-cyan-950 border border-cyan-700 text-cyan-300 text-[10px] font-mono font-bold">
                EPH-LIVE OS · IN-MEMORY RAMDISK
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-300 text-[10px] font-mono font-bold">
                ZERO GIT CLONE · AIR-GAPPED
              </span>
            </div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <MemoryStick className="w-4 h-4 text-cyan-400" />
              <span>EPH-Live OS 内存运行态 & 内存态 AI Agent Pod 架构</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              eph-node 通过 iPXE <code className="text-cyan-300">toram</code> / ISO 全量运行于物理内存 tmpfs，其承载的 AI Agent (<code className="text-indigo-300">metal3-eph-agent-inmem</code>) 同样以 <code className="text-emerald-300">emptyDir(medium: Memory)</code> 静态 Pod 纯内存运行，零本地磁盘写入且无需任何 <code className="text-slate-300">git clone</code>。
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleVerifyOffline()}
            disabled={verifying}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap self-start lg:self-auto cursor-pointer"
          >
            <ShieldCheck className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
            <span>{verifying ? '校验中...' : '校验仓库离线完整性 (零 git clone)'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-950/90 border border-slate-800 space-y-1">
            <div className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>EPH-Live OS 内存镜像</span>
            </div>
            <div className="font-mono text-slate-200">{liveOs?.os_name || 'EPH-Live OS'} {liveOs?.version || 'v2.4.0-ramdisk'}</div>
            <div className="text-[11px] text-slate-400">
              根文件系统: <span className="text-slate-200">{liveOs?.root_fs || 'squashfs + overlayfs on tmpfs'}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              内存盘占用: <span className="text-emerald-300 font-mono">{liveOs?.ram_tmpfs_used_mb ?? 1420} MiB / {liveOs?.ram_tmpfs_total_gb ?? 90} GiB tmpfs</span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-950/90 border border-slate-800 space-y-1">
            <div className="text-[11px] font-semibold text-indigo-300 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              <span>内存态 AI Agent Pod</span>
            </div>
            <div className="font-mono text-slate-200">{liveOs?.ai_agent_pod_mode || 'In-Memory Static Pod (metal3-eph-agent-inmem)'}</div>
            <div className="text-[11px] text-slate-400">
              卷介质: <span className="text-cyan-300 font-mono">{liveOs?.pod_volume_medium || 'Memory (emptyDir tmpfs · 512Mi)'}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              本地磁盘写入: <span className="text-emerald-300 font-mono">{liveOs?.disk_write_bytes ?? 0} Bytes (readOnlyRootFilesystem)</span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-950/90 border border-slate-800 space-y-1">
            <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" />
              <span>仓库全离线部署保障</span>
            </div>
            <div className="font-mono text-slate-200">路径: {liveOs?.offline_repo_path || 'deploy/metal3-offline'}</div>
            <div className="text-[11px] text-slate-400">
              镜像拉取策略: <span className="text-amber-300 font-mono">{liveOs?.image_pull_policy || 'Never (Preloaded Offline OCI Tar)'}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              是否需要 git clone: <span className="text-emerald-300 font-mono">{liveOs?.git_clone_required ? '是' : '否 (已内置全部部署代码)'}</span>
            </div>
          </div>
        </div>

        {report && (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-2 ${
              report.verified
                ? 'border-emerald-700/60 bg-emerald-950/25 text-emerald-200'
                : 'border-amber-700/60 bg-amber-950/25 text-amber-200'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="font-semibold flex items-center gap-1.5">
                {report.verified ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                )}
                <span>
                  {report.verified
                    ? `离线校验通过：共检查 ${report.total_files} 个仓库部署文件，0 处 git clone，EPH-Live OS 与内存态 AI Pod 就绪`
                    : '部分离线校验项未通过'}
                </span>
              </div>
              <span className="font-mono text-[10px] opacity-80">{report.checked_at}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {report.checks.map((chk) => (
                <div key={chk.name} className="p-2 rounded bg-slate-950/80 border border-slate-800 flex items-start gap-2">
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${chk.passed ? 'text-emerald-400' : 'text-amber-400'}`} />
                  <div>
                    <div className="font-medium text-white text-[11px]">{chk.name}</div>
                    <div className="text-[11px] text-slate-400">{chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Cloud-Init YAML Push to Every BareMetal Node */}
      <div className="rounded-xl border border-indigo-800/50 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <FileText className="w-4 h-4 text-indigo-400" />
              <span>通过 cloud-init 向每个节点推送 YAML（Ironic ConfigDrive / CAPM3 Metal3Data）</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              自动将仓库内置的离线 YAML 清单打包进 <code className="text-cyan-300">#cloud-config write_files</code>，在节点开机阶段由 Ironic ConfigDrive 直接注入内存盘或目标磁盘。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRenderCloudInit()}
              disabled={ciBusy}
              className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              生成 cloud-init user-data
            </button>
            <button
              type="button"
              onClick={() => void handlePushCloudInitToNodes()}
              disabled={ciBusy}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{ciBusy ? '推送中...' : '通过 ConfigDrive 推送到节点'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">节点角色（决定投递通道与 tmpfs 策略）</label>
            <select
              value={ciRole}
              onChange={(e) => handleSelectCloudInitRole(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-200"
            >
              <option value="eph-node">eph-node（EPH-Live OS 纯内存节点）</option>
              <option value="control-plane">control-plane（目标集群控制面）</option>
              <option value="worker-gpu">worker-gpu（目标集群 GPU 计算节点）</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">目标主机名（node_name / BMH Host）</label>
            <input
              type="text"
              value={ciNodeName}
              onChange={(e) => setCiNodeName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">嵌入 write_files 的仓库 YAML</label>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {[
                { id: 'eph_inmem_pod_yaml', label: '03-eph-agent-inmem-pod' },
                { id: 'ironic_offline_yaml', label: '01-ironic-stack' },
                { id: 'bmo_capm3_offline_yaml', label: '02-bmo-capm3' },
                { id: 'target_ds_offline_yaml', label: '04-target-agent-ds' },
                { id: 'metal3_rbac_yaml', label: '00-rbac' },
              ].map((m) => {
                const selected = ciManifestIds.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleManifestForCloudInit(m.id)}
                    className={`px-2 py-1 rounded text-[11px] font-mono border transition cursor-pointer ${
                      selected
                        ? 'border-cyan-500/70 bg-cyan-950/40 text-cyan-200'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {ciError && (
          <div className="p-2.5 rounded-lg border border-rose-700/60 bg-rose-950/30 text-xs text-rose-200">
            {ciError}
          </div>
        )}

        {ciPushResult && (
          <div className="p-3 rounded-lg border border-emerald-700/60 bg-emerald-950/25 text-xs text-emerald-200 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span>
                已通过 {ciPushResult.targets?.[0]?.delivery_channel} 将 cloud-init YAML 推送至节点{' '}
                <code className="font-mono text-white">{ciPushResult.targets?.[0]?.node_name}</code>
              </span>
            </div>
            <div className="text-[11px] font-mono text-emerald-300/90">
              ConfigDrive SHA-256: {ciPushResult.targets?.[0]?.configdrive_sha256?.slice(0, 24)}… · 写入路径:{' '}
              {ciPushResult.targets?.[0]?.pushed_paths?.join(', ')}
            </div>
          </div>
        )}

        {ciRendered && (
          <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
            <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-[11px] bg-slate-900/60">
              <span className="font-mono text-cyan-300">
                cloud-init user-data ({ciRendered.node_name} · {ciRendered.delivery_channel} · {(ciRendered.size_bytes / 1024).toFixed(1)} KB)
              </span>
              <button
                type="button"
                onClick={() => void handleCopy('cloud_init_rendered', ciRendered.user_data_yaml)}
                className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                {copiedId === 'cloud_init_rendered' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedId === 'cloud_init_rendered' ? '已复制' : '复制 user-data'}</span>
              </button>
            </div>
            <pre className="p-3.5 text-[11px] font-mono text-slate-200 overflow-auto max-h-60 whitespace-pre">
              {ciRendered.user_data_yaml}
            </pre>
          </div>
        )}
      </div>

      {/* Vendored Repository Deploy Browser */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-indigo-400" />
              <span>仓库内置 Metal3 离线部署代码与 EPH-Live OS 构建脚本 ({files.length})</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              所有 BMO / Ironic / CAPM3 清单、EPH-Live OS 构建脚本与内存态 Pod 定义均已内置于本仓库 <code className="text-indigo-300">deploy/metal3-offline/</code>。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRepoArtifacts()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新仓库清单</span>
          </button>
        </div>

        {/* Category filter tabs */}
        <div className="flex flex-wrap gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategory(cat.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                category === cat.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-950 border border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* File list */}
          <div className="lg:col-span-4 space-y-1.5 max-h-[460px] overflow-y-auto pr-1">
            {filteredFiles.map((f) => {
              const active = activeFile?.id === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedId(f.id)}
                  className={`w-full text-left p-3 rounded-lg border transition cursor-pointer ${
                    active
                      ? 'border-indigo-500/70 bg-indigo-950/30 text-white'
                      : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-semibold truncate">{f.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono uppercase text-cyan-300 shrink-0">
                      {f.language}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{f.description_zh}</div>
                  <div className="text-[10px] font-mono text-slate-500 mt-1 truncate">
                    {f.relative_path} · {(f.size_bytes / 1024).toFixed(1)} KB
                  </div>
                </button>
              );
            })}
          </div>

          {/* Code preview */}
          <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-slate-950 flex flex-col overflow-hidden">
            {activeFile ? (
              <>
                <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-900/70">
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold text-cyan-300 flex items-center gap-1.5 truncate">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{activeFile.relative_path}</span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                      SHA-256: {activeFile.sha256.slice(0, 24)}… · 零 git clone: {activeFile.zero_git_clone_verified ? '已验证' : '否'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopy(activeFile.id, activeFile.content)}
                      className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedId === activeFile.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedId === activeFile.id ? '已复制' : '复制代码'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownload(activeFile)}
                      className="px-2.5 py-1 rounded border border-indigo-600/60 bg-indigo-950/50 hover:bg-indigo-900/60 text-[11px] text-indigo-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>下载文件</span>
                    </button>
                  </div>
                </div>
                <pre className="p-4 text-[11.5px] leading-relaxed font-mono text-slate-200 overflow-auto max-h-[400px] whitespace-pre">
                  {activeFile.content}
                </pre>
              </>
            ) : (
              <div className="p-8 text-center text-xs text-slate-400">正在加载仓库内置部署代码...</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
