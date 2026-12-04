import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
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
  Metal3SourceBuildPlan,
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
  const [sourceBuildPlan, setSourceBuildPlan] = useState<Metal3SourceBuildPlan | null>(null);
  const [category, setCategory] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [report, setReport] = useState<OfflineRepoVerificationReport | null>(null);

  // Cloud-Init Per-Node Push State
  const [ciRole, setCiRole] = useState<'eph-node' | 'control-plane' | 'worker-pool1' | 'worker-pool2' | 'worker-gpu'>('eph-node');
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
      const [repoRes, sourceRes] = await Promise.all([
        apiFetch<{
          data: { bundle_summary: Record<string, any>; files: OfflineRepoArtifact[] };
        }>('/metal3/deploy/offline-repo'),
        apiFetch<{ data: Metal3SourceBuildPlan }>('/metal3/deploy/source-build').catch(() => null),
      ]);
      if (repoRes?.data?.files) {
        setFiles(repoRes.data.files);
        setSummary(repoRes.data.bundle_summary);
      }
      if (sourceRes?.data) {
        setSourceBuildPlan(sourceRes.data);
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

  const handleSelectCloudInitRole = (
    nextRole: 'eph-node' | 'control-plane' | 'worker-pool1' | 'worker-pool2' | 'worker-gpu',
  ) => {
    setCiRole(nextRole);
    setCiPushResult(null);
    if (nextRole === 'eph-node') {
      setCiNodeName('eph-bootstrap-node-01');
      setCiManifestIds(['eph_inmem_pod_yaml', 'ironic_offline_yaml', 'bmo_capm3_offline_yaml']);
    } else if (nextRole === 'control-plane') {
      setCiNodeName('bmh-cp-master-01');
      setCiManifestIds(['target_ds_offline_yaml', 'metal3_rbac_yaml']);
    } else if (nextRole === 'worker-pool1') {
      setCiNodeName('bmh-compute-worker-01');
      setCiManifestIds(['target_ds_offline_yaml', 'metal3_rbac_yaml']);
    } else {
      setCiNodeName('bmh-gpu-supernode-01');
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

  const handleDownloadText = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filteredFiles = category === 'ALL' ? files : files.filter((f) => f.category === category);

  const categories = [
    { id: 'ALL', label: `全部 (${files.length})` },
    { id: 'SOURCE_BUILD', label: 'Metal3 源码构建' },
    { id: 'CLUSTERCTL_REPO', label: 'clusterctl 本地仓库' },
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
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 text-[10px] font-mono font-bold">
                EPH-LIVE OS · IN-MEMORY RAMDISK
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                ZERO GIT CLONE · AIR-GAPPED
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <MemoryStick className="w-4 h-4 text-[#00A971]" />
              <span>EPH-Live OS 内存运行态 &amp; 内存态 AI Agent Pod 架构</span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              eph-node 通过 iPXE <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">toram</code> 全量运行于物理内存 tmpfs，其承载的 AI Agent (<code className="px-1 py-0.5 rounded bg-slate-100 text-slate-800">metal3-eph-agent-inmem</code>) 以 <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">emptyDir(medium: Memory)</code> 静态 Pod 纯内存运行，零本地磁盘写入且无需任何公网克隆。
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleVerifyOffline()}
            disabled={verifying}
            className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap self-start lg:self-auto cursor-pointer shadow-xs"
          >
            <ShieldCheck className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
            <span>{verifying ? '校验中...' : '校验仓库离线完整性 (零 git clone)'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#3B5F82] flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>EPH-Live OS 内存镜像</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">{liveOs?.os_name || 'EPH-Live OS'} {liveOs?.version || 'v2.4.0-ramdisk'}</div>
            <div className="text-[11px] text-slate-600">
              根文件系统: <span className="text-slate-900">{liveOs?.root_fs || 'squashfs + overlayfs on tmpfs'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              内存盘占用: <span className="text-[#00875A] font-mono font-semibold">{liveOs?.ram_tmpfs_used_mb ?? 1420} MiB / {liveOs?.ram_tmpfs_total_gb ?? 90} GiB tmpfs</span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#3B5F82] flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              <span>内存态 AI Agent Pod</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">{liveOs?.ai_agent_pod_mode || 'In-Memory Static Pod (metal3-eph-agent-inmem)'}</div>
            <div className="text-[11px] text-slate-600">
              卷介质: <span className="text-sky-700 font-mono">{liveOs?.pod_volume_medium || 'Memory (emptyDir tmpfs · 512Mi)'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              本地磁盘写入: <span className="text-[#00875A] font-mono">{liveOs?.disk_write_bytes ?? 0} Bytes (readOnlyRootFilesystem)</span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#00875A] flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" />
              <span>仓库全离线部署保障</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">路径: {liveOs?.offline_repo_path || 'deploy/metal3-offline'}</div>
            <div className="text-[11px] text-slate-600">
              镜像拉取策略: <span className="text-amber-700 font-mono">{liveOs?.image_pull_policy || 'Never (Preloaded Offline OCI Tar)'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              是否需要 git clone: <span className="text-[#00875A] font-mono font-semibold">{liveOs?.git_clone_required ? '是' : '否 (已内置全部部署物料)'}</span>
            </div>
          </div>
        </div>

        {report && (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-2 ${
              report.verified
                ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="font-semibold flex items-center gap-1.5">
                {report.verified ? (
                  <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <span>
                  {report.verified
                    ? `离线校验通过：共检查 ${report.total_files} 个仓库部署产物，0 处 git clone，EPH-Live OS 与内存态 AI Pod 就绪`
                    : '部分离线校验项未通过'}
                </span>
              </div>
              <span className="font-mono text-[10px] opacity-80">{report.checked_at}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {report.checks.map((chk) => (
                <div key={chk.name} className="p-2.5 rounded-lg bg-white border border-slate-200 flex items-start gap-2">
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${chk.passed ? 'text-[#00A971]' : 'text-amber-600'}`} />
                  <div>
                    <div className="font-medium text-slate-900 text-[11px]">{chk.name}</div>
                    <div className="text-[11px] text-slate-600">{chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Metal3 Source-to-Offline & Zero-GitHub clusterctl Pipeline */}
      {sourceBuildPlan && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold tabular-nums">
                  {sourceBuildPlan.policy}
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-mono">
                  simulation_baseline: true
                </span>
              </div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-[#00A971]" />
                <span>Metal3 源码离线构建与两阶段裸金属部署体系</span>
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">{sourceBuildPlan.baseline_note}</p>
            </div>
            <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 text-[11px] font-mono text-slate-700 tabular-nums shrink-0">
              <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 whitespace-nowrap">
                Go {sourceBuildPlan.go_toolchain} · {sourceBuildPlan.go_build_flags} · GOPROXY={sourceBuildPlan.goproxy_offline}
              </span>
              <span className="px-2.5 py-1 rounded border border-sky-200 bg-sky-50 text-sky-700 whitespace-nowrap">
                {sourceBuildPlan.local_oci_registry}
              </span>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] text-slate-500 bg-slate-50">
                <tr>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">源码组件</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">锁定版本</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">本地源码目录 / 编译策略</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">目标离线镜像 &amp; Tar 包</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">本地构建状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono text-[11px] tabular-nums">
                {sourceBuildPlan.components.map((comp) => (
                  <tr key={comp.name} className="hover:bg-slate-50">
                    <td className="py-2 px-3 text-slate-900 font-semibold whitespace-nowrap">{comp.name}</td>
                    <td className="py-2 px-3 text-sky-700 whitespace-nowrap">{comp.pinned_tag}</td>
                    <td className="py-2 px-3 text-slate-700">
                      <div>{comp.local_source_dir}</div>
                      <div className="text-[10px] text-slate-500">
                        {comp.go_module_vendor ? 'Go -mod=vendor (GOPROXY=off)' : comp.rpm_wheel_cache ? '--network=none (RPM/Wheel Cache)' : 'In-Repo Go Static Build'}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-slate-700">
                      <div className="break-all">{comp.target_image}</div>
                      <div className="text-[10px] text-slate-500">{comp.tarball}</div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] border ${
                          comp.staged_locally
                            ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                            : 'border-amber-200 bg-amber-50 text-amber-700'
                        }`}
                      >
                        {comp.staged_locally ? 'IN_REPO_READY' : 'STAGE_VENDOR_SRC'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs">
            <div className="lg:col-span-5 p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
              <div className="text-[11px] font-semibold text-[#3B5F82]">
                本地 clusterctl 仓库 ({sourceBuildPlan.local_clusterctl_repo})
              </div>
              <div className="space-y-1.5 font-mono text-[10.5px]">
                {sourceBuildPlan.clusterctl_providers.map((p) => (
                  <div key={`${p.type}-${p.name}`} className="flex items-center justify-between gap-2 text-slate-700 border-b border-slate-200/70 pb-1 last:border-none last:pb-0">
                    <span className="text-[#00875A] font-semibold shrink-0">{p.type}</span>
                    <span className="truncate text-slate-600" title={p.url}>
                      {p.url}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {sourceBuildPlan.deployment_phases.map((stage) => (
                <div key={stage.phase} className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5">
                  <div className="text-[10px] font-mono text-[#00875A] font-semibold">{stage.phase}</div>
                  <div className="text-xs font-semibold text-slate-900">{stage.title}</div>
                  <div className="text-[11px] text-slate-600 leading-snug">{stage.summary}</div>
                  <div className="text-[10px] font-mono text-[#3B5F82] truncate" title={stage.script}>
                    {stage.script}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Cloud-Init ConfigDrive Node Push (Structured Summary Card, No YAML Viewer) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#00A971]" />
              <span>通过 cloud-init 向每个节点推送配置包（Ironic ConfigDrive / CAPM3 Metal3Data）</span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              自动将离线清单、角色专属 <code className="px-1 py-0.5 rounded bg-slate-100 text-amber-700">/etc/chrony/chrony.conf</code>、零 GitHub <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">clusterctl</code> 配置及内置 <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">kubeadm/kubelet</code> 打包至节点磁盘或内存 ConfigDrive。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRenderCloudInit()}
              disabled={ciBusy}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-700 font-medium cursor-pointer"
            >
              生成 ConfigDrive 摘要
            </button>
            <button
              type="button"
              onClick={() => void handlePushCloudInitToNodes()}
              disabled={ciBusy}
              className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{ciBusy ? '推送中...' : '通过 ConfigDrive 推送到节点'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">节点角色（决定 chronyd 上游、pool 标签与投递通道）</label>
            <select
              value={ciRole}
              onChange={(e) => handleSelectCloudInitRole(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-[#00A971]"
            >
              <option value="eph-node">eph-node（EPH-Live OS · 同步外部上游 NTP）</option>
              <option value="control-plane">control-plane（Master · 同步外部 NTP 并向 Init 网授时）</option>
              <option value="worker-pool1">worker-pool1（Pool 1 VNF VM · 同步 K8s Init Ironic IP）</option>
              <option value="worker-pool2">worker-pool2（Pool 2 CNF Pod · 同步 K8s Init Ironic IP）</option>
              <option value="worker-gpu">worker-gpu（通用 GPU 节点 · 同步 K8s Init Ironic IP）</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">目标主机名（node_name / BMH Host）</label>
            <input
              type="text"
              value={ciNodeName}
              onChange={(e) => setCiNodeName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">嵌入 ConfigDrive 的离线组件集</label>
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
                        ? 'border-[#00A971] bg-emerald-50 text-[#00875A] font-semibold'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900'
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
          <div className="p-2.5 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700">
            {ciError}
          </div>
        )}

        {ciPushResult && (
          <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-[#00875A] space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
              <span>
                已通过 {ciPushResult.targets?.[0]?.delivery_channel} 将 cloud-init 配置推送至节点{' '}
                <code className="font-mono font-bold text-slate-900">{ciPushResult.targets?.[0]?.node_name}</code>
              </span>
            </div>
            <div className="text-[11px] font-mono text-emerald-800">
              ConfigDrive SHA-256: {ciPushResult.targets?.[0]?.configdrive_sha256?.slice(0, 24)}… · 写入路径:{' '}
              {ciPushResult.targets?.[0]?.pushed_paths?.join(', ')}
            </div>
          </div>
        )}

        {/* Structured ConfigDrive Summary Card (No <pre> Code Block) */}
        {ciRendered && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                  CONFIGDRIVE READY
                </span>
                <span className="text-xs font-semibold text-slate-900 font-mono">
                  {ciRendered.node_name} · {ciRendered.role}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleDownloadText(`${ciRendered.node_name}-user-data.yaml`, ciRendered.user_data_yaml)}
                className="px-3 py-1 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>下载 user-data.yaml</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">投递通道</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{ciRendered.delivery_channel}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">ConfigDrive SHA-256</div>
                <div className="font-mono font-semibold text-[#3B5F82] mt-0.5 truncate" title={ciRendered.sha256}>
                  {ciRendered.sha256.slice(0, 20)}…
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">载荷大小</div>
                <div className="font-mono font-semibold text-[#00875A] mt-0.5 tabular-nums">
                  {(ciRendered.size_bytes / 1024).toFixed(1)} KB
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">目标写入路径 ({ciRendered.pushed_paths?.length || 0})</div>
                <div className="font-mono text-[11px] text-slate-700 mt-0.5 truncate" title={ciRendered.pushed_paths?.join(', ')}>
                  {ciRendered.pushed_paths?.join(', ') || '/etc/kubernetes/manifests'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Offline Artifacts & Manifests Matrix (No Split Code Viewer) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-[#00A971]" />
              <span>离线部署包与构建清单资产台账 ({files.length})</span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              全量 BMO / Ironic / CAPM3 编排清单、EPH-Live OS 构建脚本与内存态 Pod 规格均已内置于本仓库，无需公网拉取，支持直接校验与下载。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRepoArtifacts()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-700 flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新资产列表</span>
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
                  ? 'bg-[#00A971] text-white shadow-xs'
                  : 'bg-slate-50 border border-slate-200 text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-semibold">
              <tr>
                <th className="px-3.5 py-2.5">制品文件名</th>
                <th className="px-3.5 py-2.5">分类</th>
                <th className="px-3.5 py-2.5">功能说明</th>
                <th className="px-3.5 py-2.5">体积 / SHA-256 摘要</th>
                <th className="px-3.5 py-2.5">离线校验</th>
                <th className="px-3.5 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredFiles.map((f) => (
                <tr key={f.id} className="hover:bg-slate-50/70">
                  <td className="px-3.5 py-2.5">
                    <div className="font-mono font-semibold text-slate-900">{f.name}</div>
                    <div className="text-[10px] font-mono text-slate-500">{f.relative_path}</div>
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 font-mono text-[10px]">
                      {f.category}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-slate-600 max-w-md">{f.description_zh}</td>
                  <td className="px-3.5 py-2.5 font-mono text-[11px] tabular-nums text-slate-700 whitespace-nowrap">
                    <div>{(f.size_bytes / 1024).toFixed(1)} KB</div>
                    <div className="text-[10px] text-slate-400">{f.sha256.slice(0, 14)}…</div>
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px] font-semibold">
                      {f.zero_git_clone_verified ? '零 git clone 已验证' : '待验证'}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleDownloadText(f.name, f.content)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3 text-[#00A971]" />
                      <span>下载</span>
                    </button>
                  </td>
                </tr>
              ))}
              {filteredFiles.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    当前分类下暂无离线部署产物。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
