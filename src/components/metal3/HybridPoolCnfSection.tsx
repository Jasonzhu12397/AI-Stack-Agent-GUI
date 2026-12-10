/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Monitor,
  Plus,
  Trash2,
  X,
  ArrowLeftRight,
  Play,
  Square,
  Layers,
  Download,
  Info,
  HardDrive,
} from 'lucide-react';
import type { CnfPodWorkload, CnfPodOverview, KubeVirtOverview, ManagedImageEntry, NodePoolsOverview } from '../../domain/metal3';

interface HybridPoolCnfSectionProps {
  language: 'zh' | 'en';
  poolsOverview: NodePoolsOverview | null;
  cnfOverview: CnfPodOverview | null;
  kubevirtOverview: KubeVirtOverview | null;
  podImages?: ManagedImageEntry[];
  prefillPodImage?: ManagedImageEntry | null;
  onConsumePrefillPodImage?: () => void;
  onOpenImageCenter?: () => void;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onRefresh: () => Promise<void>;
  onOpenKvModal: () => void;
}

export const HybridPoolCnfSection: React.FC<HybridPoolCnfSectionProps> = ({
  language,
  poolsOverview,
  cnfOverview,
  kubevirtOverview,
  podImages = [],
  prefillPodImage,
  onConsumePrefillPodImage,
  onOpenImageCenter,
  safeJsonFetch,
  onRefresh,
  onOpenKvModal,
}) => {
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showCnfModal, setShowCnfModal] = useState<boolean>(false);
  const [specModal, setSpecModal] = useState<{ cnf: CnfPodWorkload; rawYaml?: string } | null>(null);

  const pool1 = poolsOverview?.pools.find((p) => p.id === 'pool1');
  const pool2 = poolsOverview?.pools.find((p) => p.id === 'pool2');
  const pool2Hosts = pool2?.assigned_hosts || [];

  // Create CNF Pod form state
  const [cnfName, setCnfName] = useState<string>('cnf-5gc-ausf-01');
  const [cnfRole, setCnfRole] = useState<'5GC_AMF' | '5GC_SMF' | '5GC_UPF' | 'AI_RAN_DU' | 'CORE_IMS_CNF'>('5GC_AMF');
  const [cnfVendor, setCnfVendor] = useState<string>('Ericsson / Cloud-Native 5GC CNF');
  const [cnfNode, setCnfNode] = useState<string>('bmh-gpu-supernode-01');
  const [cnfImageId, setCnfImageId] = useState<string>('pod-5gc-amf-cnf');
  const [cnfReplicas, setCnfReplicas] = useState<number>(2);
  const [cnfCpu, setCnfCpu] = useState<number>(8);
  const [cnfMem, setCnfMem] = useState<number>(16);
  const [cnfStorageClass, setCnfStorageClass] = useState<'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none'>('rook-ceph-rbd-external');

  const isZh = language === 'zh';

  useEffect(() => {
    if (prefillPodImage) {
      setCnfImageId(prefillPodImage.id);
      setShowCnfModal(true);
      onConsumePrefillPodImage?.();
    }
  }, [prefillPodImage, onConsumePrefillPodImage]);

  const handleAssignPool = async (hostName: string, targetPool: 'pool1' | 'pool2') => {
    setBusyKey(`assign:${hostName}`);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/pools/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_name: hostName, node_pool: targetPool }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || res?.error || (isZh ? '调整节点池失败' : 'Failed to assign node pool'));
      }
      setNotice({
        type: 'success',
        message: isZh
          ? `已将裸金属主机 ${hostName} 调度标签切换为 metal3.io/node-pool=${targetPool}`
          : `Updated bare-metal host ${hostName} label to metal3.io/node-pool=${targetPool}`,
      });
      await onRefresh();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '调整节点池失败' : 'Failed to assign node pool') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateCnf = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('create-cnf');
    setNotice(null);
    try {
      const targetNodeName = pool2Hosts.some((h) => h.name === cnfNode) ? cnfNode : (pool2Hosts[0]?.name || cnfNode);
      const res = await safeJsonFetch('/api/v1/metal3/cnf-pods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cnfName,
          namespace: 'cnf-5gc-core',
          cnf_vendor: cnfVendor,
          cnf_role: cnfRole,
          node_name: targetNodeName,
          pod_image_id: cnfImageId || undefined,
          replicas: cnfReplicas,
          cpu_cores: cnfCpu,
          memory_gi: cnfMem,
          rook_ceph_storage_class: cnfStorageClass,
        }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || res?.error || (isZh ? '部署 CNF Pod 失败' : 'Failed to deploy CNF Pod'));
      }
      setShowCnfModal(false);
      setNotice({
        type: 'success',
        message: isZh
          ? `已在 Pool 2 节点 ${targetNodeName} 部署 CNF Pod 工作负载 ${cnfName} (${cnfReplicas} replicas)`
          : `Deployed CNF Pod ${cnfName} (${cnfReplicas} replicas) on Pool 2 node ${targetNodeName}`,
      });
      await onRefresh();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '部署 CNF Pod 失败' : 'Failed to deploy CNF Pod') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCnfAction = async (name: string, action: 'start' | 'stop' | 'restart' | 'scale', replicas?: number) => {
    setBusyKey(`cnf:${name}`);
    setNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/cnf-pods/${encodeURIComponent(name)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, replicas }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || res?.error || (isZh ? 'CNF 操作失败' : 'CNF action failed'));
      }
      setNotice({
        type: 'success',
        message: isZh ? `CNF Pod ${name} 已执行 ${action} 操作` : `Executed '${action}' on CNF Pod ${name}`,
      });
      await onRefresh();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? 'CNF 操作失败' : 'CNF action failed') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCnf = async (name: string) => {
    setBusyKey(`del:${name}`);
    setNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/cnf-pods/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || res?.error || (isZh ? '删除 CNF Pod 失败' : 'Failed to delete CNF Pod'));
      }
      setNotice({
        type: 'success',
        message: isZh ? `已下线 Pool 2 CNF Pod ${name}` : `Terminated Pool 2 CNF Pod ${name}`,
      });
      await onRefresh();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '删除 CNF Pod 失败' : 'Failed to delete CNF Pod') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleInspectCnfSpec = async (cnf: CnfPodWorkload) => {
    const res = await safeJsonFetch(`/api/v1/metal3/cnf-pods/${encodeURIComponent(cnf.name)}/manifest`);
    setSpecModal({ cnf, rawYaml: res?.data?.yaml });
  };

  const handleDownloadManifest = (name: string, content?: string) => {
    if (!content) return;
    const blob = new Blob([content], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-deployment.yaml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-xl p-5 text-white shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-sky-100">
              <span className="font-semibold text-white">Hybrid Bare-Metal K8s</span>
              <span>·</span>
              <span>Pool 1 (KubeVirt 3PP VNF VMs)</span>
              <span>/</span>
              <span>Pool 2 (Cloud-Native CNF Pods)</span>
              <span>·</span>
              <span className="px-1.5 py-0.5 rounded bg-white/15 text-white">Simulation Baseline</span>
            </div>
            <h2 className="text-lg font-bold text-white tracking-tight">
              {language === 'zh'
                ? '混合节点池编排：Pool 1 (VNF 虚拟机) + Pool 2 (CNF 容器 Pod)'
                : 'Hybrid Workload Pools: Pool 1 (VNF VMs) + Pool 2 (CNF Pods)'}
            </h2>
            <p className="text-xs text-slate-100/90 max-w-3xl leading-relaxed">
              {language === 'zh'
                ? '通过 metal3.io/node-pool 标签与 Taint/Toleration 严格隔离工作负载：Pool 1 专用于 KubeVirt 3PP VNF 虚机（CPU Pinning + 1Gi HugePages + OVS-DPDK + CDI Rook-Ceph 卷），Pool 2 专用于云原生 CNF Pod（Multus + Kube-OVN + SR-IOV + Rook-Ceph External PVC）。'
                : 'Strictly isolate bare-metal workers via node labels & taints: Pool 1 hosts KubeVirt 3PP VNF VMs while Pool 2 hosts cloud-native CNF Pods.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenImageCenter && (
              <button
                type="button"
                onClick={onOpenImageCenter}
                className="px-3 py-2 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{isZh ? 'Pod 镜像库' : 'Pod Images'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenKvModal}
              className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>{isZh ? '部署 Pool 1 VNF VM' : 'Deploy Pool 1 VNF VM'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCnfModal(true)}
              className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isZh ? '部署 Pool 2 CNF Pod' : 'Deploy Pool 2 CNF Pod'}</span>
            </button>
          </div>
        </div>

        {/* Contrast Charcoal KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mt-4 bg-[#14171C] border border-[#232830] rounded-xl p-3.5">
          <div>
            <div className="text-[11px] text-slate-400">Control-Plane Master</div>
            <div className="text-base font-bold text-white font-mono tabular-nums mt-0.5">
              {poolsOverview?.summary.control_plane_hosts ?? 3} Nodes
            </div>
            <div className="text-[10px] font-mono text-slate-400">Target-Agent Pod · Upstream NTP</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{isZh ? 'Pool 1 (VNF VM 宿主机)' : 'Pool 1 (VNF VM Hosts)'}</div>
            <div className="text-base font-bold text-sky-300 font-mono tabular-nums mt-0.5">
              {poolsOverview?.summary.pool1_hosts ?? 4} Nodes
            </div>
            <div className="text-[10px] font-mono text-slate-400">metal3.io/node-pool=pool1</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{isZh ? 'Pool 1 VNF 虚机实例' : 'Pool 1 VNF VM Instances'}</div>
            <div className="text-base font-bold text-white font-mono tabular-nums mt-0.5">
              {kubevirtOverview?.summary.running_vms ?? 0} / {kubevirtOverview?.summary.total_vms ?? 0} VMs
            </div>
            <div className="text-[10px] font-mono text-slate-400">KubeVirt v1.4.0 + CDI</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{isZh ? 'Pool 2 (CNF Pod 宿主机)' : 'Pool 2 (CNF Pod Hosts)'}</div>
            <div className="text-base font-bold text-[#00A971] font-mono tabular-nums mt-0.5">
              {poolsOverview?.summary.pool2_hosts ?? 8} Nodes
            </div>
            <div className="text-[10px] font-mono text-slate-400">metal3.io/node-pool=pool2</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{isZh ? 'Pool 2 CNF Pod 副本' : 'Pool 2 CNF Pod Replicas'}</div>
            <div className="text-base font-bold text-[#00A971] font-mono tabular-nums mt-0.5">
              {cnfOverview?.summary.total_replicas ?? 0} Pods ({cnfOverview?.summary.total_cnfs ?? 0} CNFs)
            </div>
            <div className="text-[10px] font-mono text-slate-400">Rook-Ceph PVCs: {cnfOverview?.summary.rook_ceph_pvcs ?? 0}</div>
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Dual Pool Isolation Comparison & Host Assignment */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {[
          { profile: pool1, accent: 'text-[#3B5F82]', badge: 'bg-sky-50 text-sky-700 border-sky-200', switchTarget: 'pool2' as const, switchLabel: isZh ? '迁至 Pool 2' : 'Move to Pool 2' },
          { profile: pool2, accent: 'text-[#00875A]', badge: 'bg-emerald-50 text-[#00875A] border-emerald-200', switchTarget: 'pool1' as const, switchLabel: isZh ? '迁至 Pool 1' : 'Move to Pool 1' },
        ].map(({ profile, accent, badge, switchTarget, switchLabel }) => (
          <div key={profile?.id || switchTarget} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-2xs">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <div className={`text-sm font-bold ${accent}`}>{isZh ? (profile?.name_zh || profile?.name) : (profile?.name || profile?.name_zh)}</div>
                <div className="text-[11px] font-mono text-slate-500 mt-1">
                  nodeSelector: {profile?.node_selector} · taint: {profile?.taint}
                </div>
              </div>
              <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold shrink-0 ${badge}`}>
                {profile?.assigned_hosts.length ?? 0} Hosts
              </span>
            </div>

            <div className="grid grid-cols-1 gap-1.5 text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div>
                <span className="text-slate-500">{isZh ? '隔离引擎：' : 'Runtime Isolation: '}</span>
                <span className="font-mono text-slate-900">{profile?.runtime_isolation}</span>
              </div>
              <div>
                <span className="text-slate-500">{isZh ? '存储绑定：' : 'Storage Binding: '}</span>
                <span className="font-mono text-amber-700">{profile?.storage_binding}</span>
              </div>
              <div>
                <span className="text-slate-500">chronyd NTP：</span>
                <span className="font-mono text-[#3B5F82]">{profile?.chronyd_upstream}</span>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-mono">
                  <tr>
                    <th className="px-3 py-2">{isZh ? '裸金属节点' : 'Bare-Metal Node'}</th>
                    <th className="px-3 py-2">K8s Init IP</th>
                    <th className="px-3 py-2">{isZh ? '规格 / 状态' : 'Spec / State'}</th>
                    <th className="px-3 py-2 text-right">{isZh ? '池调度' : 'Pool'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(profile?.assigned_hosts || []).map((host) => (
                    <tr key={host.name} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono font-semibold text-slate-900 whitespace-nowrap">{host.name}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#3B5F82] whitespace-nowrap">{host.k8s_init_ip}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-600">
                        {host.ram_gb}Gi · {host.provisioning_status}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          disabled={busyKey === `assign:${host.name}`}
                          onClick={() => void handleAssignPool(host.name, switchTarget)}
                          className="px-2 py-1 rounded bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[10px] font-mono inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                        >
                          <ArrowLeftRight className="w-3 h-3" />
                          <span>{switchLabel}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {(!profile || profile.assigned_hosts.length === 0) && (
                    <tr>
                      <td colSpan={4} className="px-3 py-4 text-center text-slate-500">
                        {isZh ? '当前池暂无分配节点' : 'No hosts assigned to this pool'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>

      {/* Pool 2 CNF Pods Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? 'Pool 2 云原生 CNF Pod 工作负载台账 (nodeSelector: metal3.io/node-pool=pool2)'
                  : 'Pool 2 Cloud-Native CNF Pod Inventory (nodeSelector: metal3.io/node-pool=pool2)'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5">
              {isZh
                ? '挂载 Multus + Kube-OVN Underlay + SR-IOV 业务数据网，并通过 Rook-Ceph External (10.241.10.0/24) 获取 RBD / CephFS 持久化卷。'
                : 'Attaches Multus + Kube-OVN Underlay + SR-IOV data planes with Rook-Ceph External (10.241.10.0/24) RBD / CephFS persistent volumes.'}
            </p>
          </div>
          <span className="text-[11px] font-mono text-[#00875A] font-semibold whitespace-nowrap">
            Allocated: {cnfOverview?.summary.allocated_cpu_cores ?? 0} vCPU · {cnfOverview?.summary.allocated_memory_gi ?? 0} Gi
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 text-[11px] font-mono">
              <tr>
                <th className="px-3.5 py-2.5">{isZh ? 'CNF Pod 名称 / 角色' : 'CNF Pod / Role'}</th>
                <th className="px-3.5 py-2.5">{isZh ? 'Pool 2 节点' : 'Pool 2 Node'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '副本 / 资源' : 'Replicas / Resources'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '业务网 & Rook-Ceph External PVC' : 'Network & Rook-Ceph PVC'}</th>
                <th className="px-3.5 py-2.5">{isZh ? '状态' : 'Status'}</th>
                <th className="px-3.5 py-2.5 text-right">{isZh ? '操作' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(cnfOverview?.pods || []).map((cnf) => (
                <tr key={cnf.name} className="hover:bg-slate-50">
                  <td className="px-3.5 py-2.5">
                    <div className="font-mono font-bold text-slate-900">{cnf.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {cnf.cnf_vendor} · <span className="font-mono text-[#00875A]">{cnf.cnf_role}</span> ({cnf.namespace})
                    </div>
                    {cnf.image_uri && (
                      <div className="text-[10px] font-mono text-[#3B5F82] mt-0.5 truncate max-w-[260px]" title={cnf.image_uri}>
                        OCI: {cnf.image_uri} ({cnf.image_pull_policy || 'Never'})
                      </div>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-[#3B5F82]">
                    <div>{cnf.node_name}</div>
                    <div className="text-[10px] text-[#00875A]">pool: {cnf.node_pool}</div>
                  </td>
                  <td className="px-3.5 py-2.5 font-mono tabular-nums text-[11px] text-slate-700">
                    <div>
                      Ready {cnf.ready_replicas}/{cnf.replicas} Pods
                    </div>
                    <div className="text-slate-500">
                      {cnf.cpu_cores}C / {cnf.memory_gi}Gi / HP:{cnf.hugepages_1gi}Gi
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-[11px] font-mono">
                    <div className="text-sky-700">OVN: {cnf.kube_ovn_subnet} · {cnf.multus_nads.length} NADs</div>
                    <div className="text-amber-700 mt-0.5">
                      {cnf.rook_ceph_pvc
                        ? `${cnf.rook_ceph_pvc.storage_class} (${cnf.rook_ceph_pvc.size_gi}Gi)`
                        : 'Stateless (No PVC)'}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                        cnf.status === 'Running'
                          ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      {cnf.status}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyKey === `cnf:${cnf.name}`}
                        onClick={() => void handleCnfAction(cnf.name, 'scale', cnf.replicas + 1)}
                        className="px-2 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-mono whitespace-nowrap cursor-pointer"
                      >
                        {isZh ? '+1 副本' : '+1 Replica'}
                      </button>
                      {cnf.status === 'Running' ? (
                        <button
                          type="button"
                          disabled={busyKey === `cnf:${cnf.name}`}
                          onClick={() => void handleCnfAction(cnf.name, 'stop')}
                          className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Square className="w-3 h-3" />
                          <span>{isZh ? '缩容' : 'Scale 0'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey === `cnf:${cnf.name}`}
                          onClick={() => void handleCnfAction(cnf.name, 'start')}
                          className="px-2 py-1 rounded bg-[#4C739B] hover:bg-[#3F6388] text-white text-[11px] whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>{isZh ? '拉起' : 'Start'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleInspectCnfSpec(cnf)}
                        className="px-2 py-1 rounded bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <Info className="w-3 h-3 text-[#3B5F82]" />
                        <span>{isZh ? '规格详情' : 'Spec'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `del:${cnf.name}`}
                        onClick={() => void handleDeleteCnf(cnf.name)}
                        className="p-1 rounded bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-300 cursor-pointer"
                        title={isZh ? '删除 CNF Pod' : 'Delete CNF Pod'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Deploy Pool 2 CNF Pod Modal */}
      {showCnfModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-5 shadow-xl relative space-y-4">
            <button
              type="button"
              onClick={() => setShowCnfModal(false)}
              className="absolute right-4 top-4 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {isZh ? '部署 Pool 2 云原生 CNF Pod 工作负载' : 'Deploy Pool 2 Cloud-Native CNF Pod'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {isZh
                  ? '强制调度至 metal3.io/node-pool=pool2 · 挂载 Rook-Ceph External PVC'
                  : 'Pinned to metal3.io/node-pool=pool2 · Rook-Ceph External PVC'}
              </p>
            </div>
            <form onSubmit={(e) => void handleCreateCnf(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'CNF DNS 名称' : 'CNF DNS Name'}</label>
                  <input
                    type="text"
                    required
                    value={cnfName}
                    onChange={(e) => setCnfName(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'CNF 角色' : 'CNF Role'}</label>
                  <select
                    value={cnfRole}
                    onChange={(e) => setCnfRole(e.target.value as any)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-[#00A971]"
                  >
                    <option value="5GC_AMF">5GC_AMF (Access &amp; Mobility)</option>
                    <option value="5GC_SMF">5GC_SMF (Session Management)</option>
                    <option value="5GC_UPF">5GC_UPF (Cloud-Native DPDK UPF)</option>
                    <option value="AI_RAN_DU">AI_RAN_DU (O-RAN Distributed Unit)</option>
                    <option value="CORE_IMS_CNF">CORE_IMS_CNF</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'CNF 厂商 / 发行版' : 'CNF Vendor'}</label>
                  <input
                    type="text"
                    value={cnfVendor}
                    onChange={(e) => setCnfVendor(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-[#00A971]"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'Pool 2 宿主机' : 'Pool 2 Host'}</label>
                  <select
                    value={cnfNode}
                    onChange={(e) => setCnfNode(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                  >
                    {(pool2Hosts.length > 0 ? pool2Hosts : [{ name: 'bmh-gpu-supernode-01' }]).map((h) => (
                      <option key={h.name} value={h.name}>
                        {h.name} [pool2]
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '副本数 (Replicas)' : 'Replicas'}</label>
                  <input
                    type="number"
                    min={1}
                    max={32}
                    value={cnfReplicas}
                    onChange={(e) => setCnfReplicas(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">CPU (Cores)</label>
                  <input
                    type="number"
                    min={1}
                    max={128}
                    value={cnfCpu}
                    onChange={(e) => setCnfCpu(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '内存 (Gi)' : 'Memory (Gi)'}</label>
                  <input
                    type="number"
                    min={1}
                    max={512}
                    value={cnfMem}
                    onChange={(e) => setCnfMem(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? 'Pod 容器 OCI 镜像 (私有库 · imagePullPolicy: Never)' : 'Pod Container OCI Image (Local Registry · imagePullPolicy: Never)'}
                </label>
                <select
                  value={cnfImageId}
                  onChange={(e) => setCnfImageId(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                >
                  {(podImages.length > 0
                    ? podImages
                    : [
                        { id: 'pod-5gc-amf-cnf', name: 'telco-cnf/5gc-amf:v2.1.0', target_pool: 'pool2' as const },
                        { id: 'pod-target-ai-agent', name: 'ai-agent-stack/target-ai-agent:v2.4.0', target_pool: 'all-nodes' as const },
                      ]
                  ).map((img) => (
                    <option key={img.id} value={img.id}>
                      {img.name} [{img.target_pool}]
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? 'Rook-Ceph External 存储卷模式 (10.241.10.0/24)' : 'Rook-Ceph External StorageClass (10.241.10.0/24)'}
                </label>
                <select
                  value={cnfStorageClass}
                  onChange={(e) => setCnfStorageClass(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                >
                  <option value="rook-ceph-rbd-external">rook-ceph-rbd-external (RWO Block)</option>
                  <option value="rook-cephfs-external">rook-cephfs-external (RWX Shared FS)</option>
                  <option value="none">{isZh ? 'Stateless (不挂载持久卷)' : 'Stateless (No PVC)'}</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCnfModal(false)}
                  className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={busyKey === 'create-cnf'}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer"
                >
                  {busyKey === 'create-cnf' ? (isZh ? '下发中...' : 'Deploying...') : (isZh ? '确认部署到 Pool 2' : 'Deploy to Pool 2')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Structured Pool 2 CNF & Rook-Ceph PVC Spec Modal (No <pre> YAML Wall) */}
      {specModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-5 shadow-xl relative space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-sm font-bold text-slate-900 font-mono">
                  {specModal.cnf.name} — {isZh ? 'Pool 2 CNF 工作负载规格' : 'Pool 2 CNF Workload Spec'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Namespace: {specModal.cnf.namespace} · {specModal.cnf.cnf_vendor}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSpecModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-slate-500">{isZh ? '调度亲和性 (nodeSelector)' : 'Scheduling Affinity (nodeSelector)'}</div>
                <div className="font-mono font-semibold text-[#00875A] mt-0.5">metal3.io/node-pool = {specModal.cnf.node_pool}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-slate-500">{isZh ? '目标宿主机 / 副本状态' : 'Target Host / Replicas'}</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {specModal.cnf.node_name} ({specModal.cnf.ready_replicas}/{specModal.cnf.replicas})
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-slate-500">{isZh ? 'Kube-OVN 主子网 & Multus NADs' : 'Kube-OVN Subnet & Multus NADs'}</div>
                <div className="font-mono text-[#3B5F82] mt-0.5">
                  {specModal.cnf.kube_ovn_subnet} · {specModal.cnf.multus_nads.join(', ') || 'ovn-default'}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-slate-500">Rook-Ceph External PVC</div>
                <div className="font-mono text-amber-700 mt-0.5">
                  {specModal.cnf.rook_ceph_pvc
                    ? `${specModal.cnf.rook_ceph_pvc.storage_class} (${specModal.cnf.rook_ceph_pvc.size_gi}Gi)`
                    : isZh ? 'Stateless (无持久卷)' : 'Stateless (No PVC)'}
                </div>
              </div>
              <div className="col-span-2 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-slate-500">
                  {isZh ? 'Pod 容器 OCI 镜像 & 拉取策略' : 'Pod Container OCI Image & Pull Policy'}
                </div>
                <div className="font-mono text-[#3B5F82] mt-0.5 break-all">
                  {specModal.cnf.image_uri || `registry.metal3.local:5000/telco-cnf/${specModal.cnf.cnf_role.toLowerCase()}:v2.1.0`} · imagePullPolicy: {specModal.cnf.image_pull_policy || 'Never'}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              {specModal.rawYaml && (
                <button
                  type="button"
                  onClick={() => handleDownloadManifest(specModal.cnf.name, specModal.rawYaml)}
                  className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isZh ? '导出声明式清单' : 'Download YAML'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSpecModal(null)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
              >
                {isZh ? '关闭' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
