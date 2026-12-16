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
  PackageCheck,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';
import type {
  OfflineRepoArtifact,
  OfflineRepoVerificationReport,
  RenderedCloudInitBundle,
  Metal3SourceBuildPlan,
  OfflineDeploymentBundle,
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
  const { language } = useLanguage();
  const isZh = language === 'zh';

  const [files, setFiles] = useState<OfflineRepoArtifact[]>([]);
  const [summary, setSummary] = useState<Record<string, any> | null>(null);
  const [sourceBuildPlan, setSourceBuildPlan] = useState<Metal3SourceBuildPlan | null>(null);
  const [category, setCategory] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [report, setReport] = useState<OfflineRepoVerificationReport | null>(null);
  const [bundling, setBundling] = useState(false);
  const [bundleReleaseTag, setBundleReleaseTag] = useState('v2.4.0-offline');
  const [includeSourceBuild, setIncludeSourceBuild] = useState(true);
  const [bundleResult, setBundleResult] = useState<OfflineDeploymentBundle | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);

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

  const handleBuildOfflineBundle = async () => {
    setBundling(true);
    setBundleError(null);
    try {
      const res = await apiFetch<{ data: OfflineDeploymentBundle }>('/metal3/deploy/offline-bundle/build', {
        method: 'POST',
        body: {
          release_tag: bundleReleaseTag.trim() || 'v2.4.0-offline',
          include_source_build: includeSourceBuild,
        },
      });
      if (res?.data) {
        setBundleResult(res.data);
      }
    } catch (err: any) {
      if (err?.status === 403) {
        setBundleError(
          isZh
            ? '当前账号缺少主机编排 (HOST_MANAGE) 权限，请在右上角切换为平台管理员后执行离线包打包。'
            : 'Current account lacks HOST_MANAGE permission. Switch to Platform Admin to build offline deployment bundles.',
        );
      } else {
        setBundleError(err?.message || (isZh ? '生成离线部署包失败' : 'Failed to build offline bundle'));
      }
    } finally {
      setBundling(false);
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
      setCiError(err?.message || (isZh ? '生成 cloud-init 失败' : 'Failed to render cloud-init'));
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
        setCiError(
          isZh
            ? '当前账号缺少主机编排 (HOST_MANAGE) 权限，请在右上角切换为平台管理员 (Elena Rostova) 后再推送 ConfigDrive。'
            : 'Current account lacks HOST_MANAGE permission. Switch to Platform Admin (Elena Rostova) to push ConfigDrive.',
        );
      } else {
        setCiError(err?.message || (isZh ? '推送 cloud-init 到节点失败' : 'Failed to push cloud-init to target node'));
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
    { id: 'ALL', label: isZh ? `全部 (${files.length})` : `All (${files.length})` },
    { id: 'SOURCE_BUILD', label: isZh ? 'Metal3 源码构建' : 'Metal3 Source Build' },
    { id: 'CLUSTERCTL_REPO', label: isZh ? 'clusterctl 本地仓库' : 'Local clusterctl Repo' },
    { id: 'EPH_LIVE_OS', label: 'EPH-Live OS' },
    { id: 'TARGET_NODE_OS', label: isZh ? '目标 OS (预置 kubeadm/kubelet)' : 'Target OS (Pre-baked k8s bins)' },
    { id: 'CLOUD_INIT', label: isZh ? 'cloud-init 节点推送' : 'cloud-init Push' },
    { id: 'AGENT_POD_YAML', label: isZh ? '内存态 AI Pod' : 'In-Memory AI Pod' },
    { id: 'OFFLINE_MANIFESTS', label: isZh ? 'Metal3 离线清单' : 'Offline Manifests' },
    { id: 'AIRGAPPED_SCRIPTS', label: isZh ? '离线打包/部署脚本' : 'Air-Gap Scripts' },
    { id: 'IMAGE_INVENTORY', label: isZh ? '离线镜像清单' : 'Image Inventory' },
  ];

  const liveOs = ephLiveOs || summary?.eph_live_os;

  const getLocalizedPhase = (stage: Metal3SourceBuildPlan['deployment_phases'][number]) => {
    if (isZh) return { title: stage.title, summary: stage.summary };
    if (stage.phase === 'PHASE_0_SOURCE_BUILD') {
      return {
        title: 'Offline Source Build & OS Binary Pre-Baking',
        summary:
          'Compile BMO/CAPM3/IPAM and Go AI Agents via GOPROXY=off -mod=vendor, and pre-bake kubeadm/kubelet/kubectl/clusterctl into both EPH-Live OS and Target OS images.',
      };
    }
    if (stage.phase === 'PHASE_1_EPH_BOOTSTRAP') {
      return {
        title: 'Phase 1: Cluster API on EPH-Live OS',
        summary:
          'Verify pre-baked kubeadm/kubelet on EPH-Live OS, run clusterctl init using file:///opt/metal3/offline-repo onto eph-node OS, and launch Ironic (10.240.10.20) + eph-agent Pod.',
      };
    }
    return {
      title: 'Phase 2: Cluster API Init on Target OS & Move Pivot',
      summary:
        'Join Target nodes using pre-baked kubeadm/kubelet, run clusterctl init + clusterctl move onto Target Control-Plane OS, and converge Pool1 (VNF VM), Pool2 (CNF Pod) & Rook-Ceph planes.',
    };
  };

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
                ZERO GIT CLONE · PRE-BAKED KUBEADM/KUBELET
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <MemoryStick className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? 'EPH-Live OS 内存运行态 & 内存态 AI Agent Pod 架构'
                  : 'EPH-Live OS In-Memory Runtime & In-Memory AI Agent Pod'}
              </span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {isZh ? (
                <>
                  eph-node 通过 iPXE <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">toram</code> 全量运行于物理内存 tmpfs，内置预置 kubeadm/kubelet 与本地 Cluster API 仓库，其承载的 AI Agent (<code className="px-1 py-0.5 rounded bg-slate-100 text-slate-800">metal3-eph-agent-inmem</code>) 以 <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">emptyDir(medium: Memory)</code> 纯内存静态 Pod 运行。
                </>
              ) : (
                <>
                  eph-node boots cleanly into RAM tmpfs via iPXE <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">toram</code> with pre-baked kubeadm/kubelet and local Cluster API repo, running <code className="px-1 py-0.5 rounded bg-slate-100 text-slate-800">metal3-eph-agent-inmem</code> as an <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">emptyDir(medium: Memory)</code> static Pod.
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
            <button
              type="button"
              onClick={() => void handleVerifyOffline()}
              disabled={verifying}
              className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer shadow-xs"
            >
              <ShieldCheck className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
              <span>
                {verifying
                  ? isZh
                    ? '校验中...'
                    : 'Verifying...'
                  : isZh
                    ? '校验仓库离线完整性 (零 git clone)'
                    : 'Verify Air-Gapped Readiness (Zero git clone)'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleBuildOfflineBundle()}
              disabled={bundling}
              className="px-3.5 py-2 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer shadow-xs"
            >
              <PackageCheck className={`w-4 h-4 ${bundling ? 'animate-pulse' : ''}`} />
              <span>
                {bundling
                  ? isZh
                    ? '打包校验中...'
                    : 'Packaging...'
                  : isZh
                    ? '打包并校验离线部署包'
                    : 'Build Offline Bundle'}
              </span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="bundle-release-tag" className="font-semibold text-slate-700">
              {isZh ? '离线包版本标签:' : 'Bundle Release Tag:'}
            </label>
            <input
              id="bundle-release-tag"
              type="text"
              value={bundleReleaseTag}
              onChange={(e) => setBundleReleaseTag(e.target.value)}
              className="w-40 px-2.5 py-1 rounded border border-slate-300 bg-white font-mono text-xs text-slate-900"
            />
            <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSourceBuild}
                onChange={(e) => setIncludeSourceBuild(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>{isZh ? '包含源码离线构建配方 (-mod=vendor)' : 'Include Offline Source Build Recipes'}</span>
            </label>
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            SHA256SUMS · deploy/metal3-offline/node-files
          </span>
        </div>

        {bundleError && (
          <div className="p-2.5 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700">
            {bundleError}
          </div>
        )}

        {bundleResult && (
          <div className="p-4 rounded-xl border border-sky-200 bg-sky-50/50 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/70 pb-2.5">
              <div className="space-y-0.5">
                <div className="font-bold text-slate-900 flex items-center gap-2">
                  <PackageCheck className="w-4 h-4 text-[#00A971]" />
                  <span>{bundleResult.bundle_id}</span>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px]">
                    {bundleResult.node_files_integrity.all_matched ? 'NODE_FILES SHA256 MATCHED' : 'CHECKSUM MISMATCH'}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  SHA-256: {bundleResult.bundle_sha256.slice(0, 28)}… · {bundleResult.total_files}{' '}
                  {isZh ? '个离线制品' : 'artifacts'} ({(bundleResult.total_size_bytes / 1024).toFixed(1)} KB) · K8s{' '}
                  {bundleResult.release_lock.kubernetes_version}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadText(`${bundleResult.bundle_id}-manifest.json`, bundleResult.manifest_json)}
                  className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isZh ? '下载包清单 JSON' : 'Download Manifest JSON'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadText(`${bundleResult.bundle_id}-package.sh`, bundleResult.deploy_entrypoint_script)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#3B5F82]" />
                  <span>{isZh ? '下载打包脚本 .sh' : 'Download Packager .sh'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {bundleResult.node_files_integrity.files.map((nf) => (
                <div key={nf.filename} className="p-2.5 rounded-lg bg-white border border-slate-200 font-mono text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 truncate">{nf.filename}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        nf.matched
                          ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {nf.matched ? 'SHA256 OK' : 'MISMATCH'}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 mt-1 truncate">
                    {nf.actual_sha256.slice(0, 22)}… ({nf.size_bytes} B)
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#3B5F82] flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>{isZh ? 'EPH-Live OS 内存镜像' : 'EPH-Live OS Image'}</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">
              {liveOs?.os_name || 'EPH-Live OS'} {liveOs?.version || 'v2.4.0-ramdisk'}
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '根文件系统:' : 'Root FS:'}{' '}
              <span className="text-slate-900">{liveOs?.root_fs || 'squashfs + overlayfs on tmpfs'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '内存盘占用:' : 'RAM tmpfs:'}{' '}
              <span className="text-[#00875A] font-mono font-semibold">
                {liveOs?.ram_tmpfs_used_mb ?? 1420} MiB / {liveOs?.ram_tmpfs_total_gb ?? 90} GiB tmpfs
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#3B5F82] flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              <span>{isZh ? '内存态 AI Agent Pod' : 'In-Memory AI Agent Pod'}</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">
              {liveOs?.ai_agent_pod_mode || 'In-Memory Static Pod (metal3-eph-agent-inmem)'}
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '卷介质:' : 'Volume:'}{' '}
              <span className="text-sky-700 font-mono">{liveOs?.pod_volume_medium || 'Memory (emptyDir tmpfs · 512Mi)'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '本地磁盘写入:' : 'Disk Writes:'}{' '}
              <span className="text-[#00875A] font-mono">{liveOs?.disk_write_bytes ?? 0} Bytes (readOnlyRootFilesystem)</span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-semibold text-[#00875A] flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" />
              <span>{isZh ? '仓库全离线部署保障' : 'Offline Air-Gap Guarantees'}</span>
            </div>
            <div className="font-mono font-semibold text-slate-900">
              {isZh ? '路径:' : 'Path:'} {liveOs?.offline_repo_path || 'deploy/metal3-offline'}
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '镜像拉取策略:' : 'Pull Policy:'}{' '}
              <span className="text-amber-700 font-mono">{liveOs?.image_pull_policy || 'Never (Preloaded Offline OCI Tar)'}</span>
            </div>
            <div className="text-[11px] text-slate-600">
              {isZh ? '是否需要 git clone:' : 'git clone Required:'}{' '}
              <span className="text-[#00875A] font-mono font-semibold">
                {liveOs?.git_clone_required ? (isZh ? '是' : 'Yes') : isZh ? '否 (已内置全部部署物料)' : 'No (Self-Contained)'}
              </span>
            </div>
          </div>
        </div>

        {report && (() => {
          const airGappedReady = report.air_gapped_ready ?? report.verified;
          const missingImages = report.missing_images ?? [];
          return (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-2 ${
              airGappedReady
                ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="font-semibold flex items-center gap-1.5">
                {airGappedReady ? (
                  <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <span>
                  {airGappedReady
                    ? isZh
                      ? `离线校验通过：共检查 ${report.total_files} 个仓库部署产物，镜像归档与 CAPI 就绪`
                      : `Air-gap checks passed: ${report.total_files} bundled artifacts and image archives verified`
                    : isZh
                      ? `离线未就绪：${missingImages.length > 0 ? `${missingImages.length} 个 OCI 镜像归档缺失` : '部分离线校验项未通过'}`
                      : `Air gap not ready: ${missingImages.length > 0 ? `${missingImages.length} OCI archives are missing` : 'some checks failed'}`}
                </span>
              </div>
              <span className="font-mono text-[10px] opacity-80">{report.checked_at}</span>
            </div>
            {missingImages.length > 0 && (
              <div className="text-[11px] text-amber-800 font-mono break-all">
                {missingImages.slice(0, 6).join(', ')}{missingImages.length > 6 ? ` … +${missingImages.length - 6}` : ''}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {report.checks.map((chk) => (
                <div key={chk.name} className="p-2.5 rounded-lg bg-white border border-slate-200 flex items-start gap-2">
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${chk.passed ? 'text-[#00A971]' : 'text-amber-600'}`} />
                  <div>
                    <div className="font-medium text-slate-900 text-[11px]">{isZh ? chk.name : chk.name_en || chk.name}</div>
                    <div className="text-[11px] text-slate-600">{isZh ? chk.detail : chk.detail_en || chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          );
        })()}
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
                <span>
                  {isZh
                    ? 'Metal3 源码离线构建与两阶段裸金属部署体系（EPH Node OS + Target OS）'
                    : 'Metal3 Offline Source Build & Dual-OS Cluster API Pipeline (EPH + Target OS)'}
                </span>
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                {isZh
                  ? sourceBuildPlan.baseline_note
                  : 'Displays pinned source-build matrix & two-phase EPH/Target OS offline deployment pipeline (simulation baseline).'}
              </p>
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
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isZh ? '源码组件' : 'Component'}</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isZh ? '锁定版本' : 'Pinned Tag'}</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isZh ? '本地源码目录 / 编译策略' : 'Local Source & Build Policy'}</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isZh ? '目标离线镜像 & Tar 包' : 'Offline OCI Image & Tar'}</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isZh ? '本地构建状态' : 'Stage Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono text-[11px] tabular-nums">
                {(Array.isArray(sourceBuildPlan.components) ? sourceBuildPlan.components : []).map((comp) => (
                  <tr key={comp.name} className="hover:bg-slate-50">
                    <td className="py-2 px-3 text-slate-900 font-semibold whitespace-nowrap">{comp.name}</td>
                    <td className="py-2 px-3 text-sky-700 whitespace-nowrap">{comp.pinned_tag}</td>
                    <td className="py-2 px-3 text-slate-700">
                      <div>{comp.local_source_dir}</div>
                      <div className="text-[10px] text-slate-500">
                        {comp.go_module_vendor
                          ? 'Go -mod=vendor (GOPROXY=off)'
                          : comp.rpm_wheel_cache
                            ? '--network=none (RPM/Wheel Cache)'
                            : 'In-Repo Go Static Build'}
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
                {isZh ? '本地 clusterctl 仓库' : 'Local clusterctl Repository'} ({sourceBuildPlan.local_clusterctl_repo})
              </div>
              <div className="space-y-1.5 font-mono text-[10.5px]">
                {(Array.isArray(sourceBuildPlan.clusterctl_providers) ? sourceBuildPlan.clusterctl_providers : []).map((p) => (
                  <div
                    key={`${p.type}-${p.name}`}
                    className="flex items-center justify-between gap-2 text-slate-700 border-b border-slate-200/70 pb-1 last:border-none last:pb-0"
                  >
                    <span className="text-[#00875A] font-semibold shrink-0">{p.type}</span>
                    <span className="truncate text-slate-600" title={p.url}>
                      {p.url}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {(Array.isArray(sourceBuildPlan.deployment_phases) ? sourceBuildPlan.deployment_phases : []).map((stage) => {
                const localized = getLocalizedPhase(stage);
                return (
                  <div key={stage.phase} className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="text-[10px] font-mono text-[#00875A] font-semibold">{stage.phase}</div>
                    <div className="text-xs font-semibold text-slate-900">{localized.title}</div>
                    <div className="text-[11px] text-slate-600 leading-snug">{localized.summary}</div>
                    <div className="text-[10px] font-mono text-[#3B5F82] truncate" title={stage.script}>
                      {stage.script}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Cloud-Init ConfigDrive Node Push */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? '通过 cloud-init 向每个节点推送配置包（Ironic ConfigDrive / CAPM3 Metal3Data）'
                  : 'Push Node Bundles via cloud-init (Ironic ConfigDrive / CAPM3 Metal3Data)'}
              </span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {isZh ? (
                <>
                  自动将离线清单、角色专属 <code className="px-1 py-0.5 rounded bg-slate-100 text-amber-700">/etc/chrony/chrony.conf</code>、零 GitHub <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">clusterctl</code> 配置及内置 <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">kubeadm/kubelet</code> 打包至节点磁盘或内存 ConfigDrive。
                </>
              ) : (
                <>
                  Packages offline manifests, role-scoped <code className="px-1 py-0.5 rounded bg-slate-100 text-amber-700">/etc/chrony/chrony.conf</code>, zero-GitHub <code className="px-1 py-0.5 rounded bg-slate-100 text-[#3B5F82]">clusterctl</code> config, and pre-baked <code className="px-1 py-0.5 rounded bg-emerald-50 text-[#00875A]">kubeadm/kubelet</code> verification into ConfigDrive.
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRenderCloudInit()}
              disabled={ciBusy}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-700 font-medium cursor-pointer"
            >
              {isZh ? '生成 ConfigDrive 摘要' : 'Render ConfigDrive Summary'}
            </button>
            <button
              type="button"
              onClick={() => void handlePushCloudInitToNodes()}
              disabled={ciBusy}
              className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{ciBusy ? (isZh ? '推送中...' : 'Pushing...') : isZh ? '通过 ConfigDrive 推送到节点' : 'Push ConfigDrive to Node'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">
              {isZh ? '节点角色（决定 chronyd 上游、pool 标签与投递通道）' : 'Node Role (chronyd upstream, pool label & delivery channel)'}
            </label>
            <select
              value={ciRole}
              onChange={(e) => handleSelectCloudInitRole(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-[#00A971]"
            >
              <option value="eph-node">
                {isZh ? 'eph-node（EPH-Live OS · 同步外部上游 NTP）' : 'eph-node (EPH-Live OS · Upstream NTP)'}
              </option>
              <option value="control-plane">
                {isZh ? 'control-plane（Master · 同步外部 NTP 并向 Init 网授时）' : 'control-plane (Master · Upstream NTP + Init Net Server)'}
              </option>
              <option value="worker-pool1">
                {isZh ? 'worker-pool1（Pool 1 VNF VM · 同步 K8s Init Ironic IP）' : 'worker-pool1 (Pool 1 VNF VM · Sync 10.240.10.20)'}
              </option>
              <option value="worker-pool2">
                {isZh ? 'worker-pool2（Pool 2 CNF Pod · 同步 K8s Init Ironic IP）' : 'worker-pool2 (Pool 2 CNF Pod · Sync 10.240.10.20)'}
              </option>
              <option value="worker-gpu">
                {isZh ? 'worker-gpu（通用 GPU 节点 · 同步 K8s Init Ironic IP）' : 'worker-gpu (GPU Worker · Sync 10.240.10.20)'}
              </option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">
              {isZh ? '目标主机名（node_name / BMH Host）' : 'Target Hostname (node_name / BMH Host)'}
            </label>
            <input
              type="text"
              value={ciNodeName}
              onChange={(e) => setCiNodeName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-600 mb-1">
              {isZh ? '嵌入 ConfigDrive 的离线组件集' : 'Offline Manifests Embedded in ConfigDrive'}
            </label>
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
          <div className="p-2.5 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700">{ciError}</div>
        )}

        {ciPushResult && (
          <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-[#00875A] space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh ? '已通过' : 'Pushed cloud-init bundle via'} {ciPushResult.targets?.[0]?.delivery_channel}{' '}
                {isZh ? '将 cloud-init 配置推送至节点' : 'to node'}{' '}
                <code className="font-mono font-bold text-slate-900">{ciPushResult.targets?.[0]?.node_name}</code>
              </span>
            </div>
            <div className="text-[11px] font-mono text-emerald-800">
              ConfigDrive SHA-256: {ciPushResult.targets?.[0]?.configdrive_sha256?.slice(0, 24)}… ·{' '}
              {isZh ? '写入路径:' : 'Paths:'} {ciPushResult.targets?.[0]?.pushed_paths?.join(', ')}
            </div>
          </div>
        )}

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
                <span>{isZh ? '下载 user-data.yaml' : 'Download user-data.yaml'}</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">{isZh ? '投递通道' : 'Delivery Channel'}</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{ciRendered.delivery_channel}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">ConfigDrive SHA-256</div>
                <div className="font-mono font-semibold text-[#3B5F82] mt-0.5 truncate" title={ciRendered.sha256}>
                  {ciRendered.sha256.slice(0, 20)}…
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">{isZh ? '载荷大小' : 'Payload Size'}</div>
                <div className="font-mono font-semibold text-[#00875A] mt-0.5 tabular-nums">
                  {(ciRendered.size_bytes / 1024).toFixed(1)} KB
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500">
                  {isZh ? `目标写入路径 (${ciRendered.pushed_paths?.length || 0})` : `Target Paths (${ciRendered.pushed_paths?.length || 0})`}
                </div>
                <div className="font-mono text-[11px] text-slate-700 mt-0.5 truncate" title={ciRendered.pushed_paths?.join(', ')}>
                  {ciRendered.pushed_paths?.join(', ') || '/etc/kubernetes/manifests'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Offline Artifacts & Manifests Matrix */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? `离线部署包与构建清单资产台账 (${files.length})`
                  : `Offline Bundle & Build Artifact Inventory (${files.length})`}
              </span>
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {isZh
                ? '全量 BMO / Ironic / CAPM3 编排清单、EPH-Live OS / Target OS 预置二进制脚本与内存态 Pod 规格均已内置于本仓库，无需公网拉取。'
                : 'Vendored BMO / Ironic / CAPM3 manifests, EPH-Live OS & Target OS pre-baked binary builders, and in-memory Pod specs bundled in-repo.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRepoArtifacts()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-700 flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{isZh ? '刷新资产列表' : 'Refresh Artifacts'}</span>
          </button>
        </div>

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
                <th className="px-3.5 py-2.5">{isZh ? '制品文件名' : 'Artifact File'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '分类' : 'Category'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '功能说明' : 'Description'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '体积 / SHA-256 摘要' : 'Size / SHA-256'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '离线校验' : 'Air-Gap Check'}</th>
                <th className="px-3.5 py-2.5 text-right">{isZh ? '操作' : 'Action'}</th>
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
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 font-mono text-[10px]">
                        {f.category}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-semibold ${
                          f.language === 'python'
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : f.language === 'yaml'
                              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                              : f.language === 'bash'
                                ? 'bg-slate-100 border-slate-300 text-slate-700'
                                : 'bg-white border-slate-200 text-slate-600'
                        }`}
                      >
                        {f.language}
                      </span>
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-slate-600 max-w-md">
                    {isZh ? f.description_zh : f.description_en || `${f.category} offline artifact: ${f.name}`}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-[11px] tabular-nums text-slate-700 whitespace-nowrap">
                    <div>{(f.size_bytes / 1024).toFixed(1)} KB</div>
                    <div className="text-[10px] text-slate-400">{f.sha256.slice(0, 14)}…</div>
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px] font-semibold">
                      {f.zero_git_clone_verified
                        ? isZh
                          ? '零 git clone 已验证'
                          : 'Zero git clone'
                        : isZh
                          ? '待验证'
                          : 'Pending'}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleDownloadText(f.name, f.content)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3 text-[#00A971]" />
                      <span>{isZh ? '下载' : 'Download'}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {filteredFiles.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    {isZh ? '当前分类下暂无离线部署产物。' : 'No offline artifacts in this category.'}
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
