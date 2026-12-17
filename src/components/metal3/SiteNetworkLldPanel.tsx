/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Cable,
  CheckCircle2,
  Cpu,
  Download,
  FileSpreadsheet,
  Layers,
  Network,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { NetworkPlaneLLD, SiteNetworkLLD, SiteNetworkPlaneKey } from '../../domain/metal3';

export interface SiteNetworkLldPayload {
  active: SiteNetworkLLD;
  defaults: SiteNetworkLLD;
  templates: {
    csv: string;
    json: string;
  };
}

interface SiteNetworkLldPanelProps {
  language: 'zh' | 'en';
  siteLldData: SiteNetworkLldPayload | null;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onUpdated: () => Promise<void> | void;
}

type PlaneDraft = {
  vlan_id: string;
  cidr: string;
  gateway: string;
  mtu: string;
  interfaces: string;
  pci_addresses: string;
  rdma_gid_index: string;
  rdma_pfc_priority: string;
  ovs_bridge_name: string;
  ovs_hugepages_1g: string;
  ovs_cpu_cores: string;
};

const PLANE_ORDER: SiteNetworkPlaneKey[] = [
  'bmc_oob',
  'pxe_provisioning',
  'k8s_init',
  'external_data',
  'ovs_dpdk',
  'roce_v2',
  'rook_ceph_external',
  'rook_ceph_init',
];

const FABRIC_KEYS: SiteNetworkPlaneKey[] = ['external_data', 'ovs_dpdk', 'roce_v2'];
const SUPPORT_KEYS: SiteNetworkPlaneKey[] = [
  'bmc_oob',
  'pxe_provisioning',
  'k8s_init',
  'rook_ceph_external',
  'rook_ceph_init',
];

const FABRIC_META: Record<
  string,
  {
    driver: string;
    accent: string;
    chip: string;
    icon: React.ReactNode;
    zh: string;
    en: string;
  }
> = {
  external_data: {
    driver: 'kernel netdevice',
    accent: 'border-sky-200',
    chip: 'bg-sky-50 text-[#3B5F82] border-sky-200',
    icon: <Network className="w-4 h-4" />,
    zh: '普通业务数据平面',
    en: 'Workload Data Fabric',
  },
  ovs_dpdk: {
    driver: 'vfio-pci / OVS userspace',
    accent: 'border-indigo-200',
    chip: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    icon: <Zap className="w-4 h-4" />,
    zh: 'OVS-DPDK 高速交换',
    en: 'OVS-DPDK Switching',
  },
  roce_v2: {
    driver: 'mlx5_core / RDMA',
    accent: 'border-emerald-200',
    chip: 'bg-emerald-50 text-[#00875A] border-emerald-200',
    icon: <Cable className="w-4 h-4" />,
    zh: 'RoCEv2 高速专网',
    en: 'RoCEv2 RDMA Fabric',
  },
};

const emptyDraft = (): PlaneDraft => ({
  vlan_id: '',
  cidr: '',
  gateway: '',
  mtu: '1500',
  interfaces: '',
  pci_addresses: '',
  rdma_gid_index: '3',
  rdma_pfc_priority: '3',
  ovs_bridge_name: 'br-dpdk',
  ovs_hugepages_1g: '4',
  ovs_cpu_cores: '',
});

const splitList = (value: string) =>
  value
    .split(/[,|\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);

export const SiteNetworkLldPanel: React.FC<SiteNetworkLldPanelProps> = ({
  language,
  siteLldData,
  safeJsonFetch,
  onUpdated,
}) => {
  const active = siteLldData?.active;
  const templates = siteLldData?.templates;
  const zh = language === 'zh';
  const t = (cn: string, en: string) => (zh ? cn : en);

  const [siteName, setSiteName] = useState<string>('default-airgap-baseline');
  const [lldVersion, setLldVersion] = useState<string>('v1.0-default');
  const [podCidr, setPodCidr] = useState<string>('10.244.0.0/16');
  const [serviceCidr, setServiceCidr] = useState<string>('10.96.0.0/12');
  const [sriovVlan, setSriovVlan] = useState<number>(201);
  const [dnsServersText, setDnsServersText] = useState<string>('10.240.10.10, 10.240.10.11');
  const [ntpServersText, setNtpServersText] = useState<string>('10.240.10.20, 10.240.10.21');
  const [planeDrafts, setPlaneDrafts] = useState<Record<string, PlaneDraft>>({});

  const [showRawPaste, setShowRawPaste] = useState<boolean>(false);
  const [rawContent, setRawContent] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; zh: string; en: string } | null>(null);
  const [hostReconcileBusy, setHostReconcileBusy] = useState<boolean>(false);
  const [hostReconcileJob, setHostReconcileJob] = useState<any>(null);
  const [hostReconcileError, setHostReconcileError] = useState<string>('');
  const [targetClusterId, setTargetClusterId] = useState<string>('');
  const [changeApprovalId, setChangeApprovalId] = useState<string>('');
  const [switchQosAttestationJson, setSwitchQosAttestationJson] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    setSiteName(active.site_name);
    setLldVersion(active.lld_version);
    setPodCidr(active.pod_cidr);
    setServiceCidr(active.service_cidr);
    setSriovVlan(active.sriov_vlan_id);
    setDnsServersText((active.dns_servers || []).join(', '));
    setNtpServersText((active.ntp_servers || []).join(', '));
    const nextDrafts: Record<string, PlaneDraft> = {};
    for (const key of PLANE_ORDER) {
      const plane: NetworkPlaneLLD | undefined = active.planes?.[key];
      if (!plane) continue;
      nextDrafts[key] = {
        vlan_id: String(plane.vlan_id),
        cidr: plane.cidr,
        gateway: plane.gateway,
        mtu: String(plane.mtu),
        interfaces: (plane.interfaces || []).join(', '),
        pci_addresses: (plane.pci_addresses || []).join(', '),
        rdma_gid_index: String(plane.rdma?.gid_index ?? 3),
        rdma_pfc_priority: String(plane.rdma?.pfc_priority ?? 3),
        ovs_bridge_name: plane.ovs_dpdk?.bridge_name || 'br-dpdk',
        ovs_hugepages_1g: String(plane.ovs_dpdk?.hugepages_1g ?? 4),
        ovs_cpu_cores: plane.ovs_dpdk?.cpu_cores || '',
      };
    }
    setPlaneDrafts(nextDrafts);
  }, [active]);

  const updateDraft = (key: SiteNetworkPlaneKey, patch: Partial<PlaneDraft>) => {
    setPlaneDrafts((prev) => ({ ...prev, [key]: { ...(prev[key] || emptyDraft()), ...patch } }));
  };

  const duplicateInterfaces = React.useMemo(() => {
    const seen: Record<string, string[]> = {};
    for (const key of PLANE_ORDER) {
      for (const nic of splitList(planeDrafts[key]?.interfaces || '')) {
        const normalized = nic.toLowerCase();
        seen[normalized] = [...(seen[normalized] || []), key];
      }
    }
    return new Set(Object.entries(seen).filter(([, keys]) => keys.length > 1).map(([nic]) => nic));
  }, [planeDrafts]);

  const duplicatePci = React.useMemo(() => {
    const seen: Record<string, string[]> = {};
    for (const key of PLANE_ORDER) {
      for (const pci of splitList(planeDrafts[key]?.pci_addresses || '')) {
        const normalized = pci.toLowerCase();
        seen[normalized] = [...(seen[normalized] || []), key];
      }
    }
    return new Set(Object.entries(seen).filter(([, keys]) => keys.length > 1).map(([pci]) => pci));
  }, [planeDrafts]);

  const triggerDownload = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleImportForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const planesPayload: Record<string, any> = {};
      for (const key of PLANE_ORDER) {
        const d = planeDrafts[key];
        if (!d) continue;
        planesPayload[key] = {
          vlan_id: Number(d.vlan_id),
          cidr: key === 'ovs_dpdk' ? '' : d.cidr.trim(),
          gateway: key === 'ovs_dpdk' ? '' : d.gateway.trim(),
          mtu: Number(d.mtu),
          interfaces: splitList(d.interfaces),
          pci_addresses: splitList(d.pci_addresses).map((item) => item.toLowerCase()),
          ...(key === 'roce_v2'
            ? {
                rdma: {
                  transport: 'RoCEv2',
                  gid_index: Number(d.rdma_gid_index),
                  pfc_enabled: true,
                  pfc_priority: Number(d.rdma_pfc_priority),
                  ecn_enabled: true,
                },
              }
            : {}),
          ...(key === 'ovs_dpdk'
            ? {
                ovs_dpdk: {
                  bridge_name: d.ovs_bridge_name.trim(),
                  hugepages_1g: Number(d.ovs_hugepages_1g),
                  cpu_cores: d.ovs_cpu_cores.trim(),
                },
              }
            : {}),
        };
      }

      const res = await safeJsonFetch('/api/v1/metal3/network/lld/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          site_name: siteName.trim() || 'field-site-lld',
          lld_version: lldVersion.trim() || 'lld-site-custom',
          pod_cidr: podCidr.trim(),
          service_cidr: serviceCidr.trim(),
          sriov_vlan_id: Number(sriovVlan),
          dns_servers: splitList(dnsServersText),
          ntp_servers: splitList(ntpServersText),
          planes: planesPayload,
        }),
      });

      if (res?.ok && res?.data?.active) {
        const imported: SiteNetworkLLD = res.data.active;
        setNotice({
          type: 'success',
          zh: `现场网络 LLD「${imported.site_name}」已验证生效：业务 VLAN ${imported.planes.external_data.vlan_id}、OVS-DPDK Port Tag ${imported.planes.ovs_dpdk.vlan_id}、RoCEv2 VLAN ${imported.planes.roce_v2.vlan_id} 分别绑定独立网卡；OVS-DPDK 不配置 Linux CIDR/Gateway。`,
          en: `Site Network LLD '${imported.site_name}' validated: workload VLAN ${imported.planes.external_data.vlan_id}, OVS-DPDK port tag ${imported.planes.ovs_dpdk.vlan_id}, RoCEv2 VLAN ${imported.planes.roce_v2.vlan_id} on dedicated NICs; OVS-DPDK has no Linux CIDR/gateway.`,
        });
        await onUpdated();
      } else {
        setNotice({
          type: 'error',
          zh: res?.error?.message || '现场网络 LLD 参数校验失败，请检查 VLAN、CIDR 或网段冲突。',
          en: res?.error?.message || 'Site Network LLD validation failed.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleImportRawContent = async (raw: string, filenameHint?: string) => {
    if (!raw.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const lower = (filenameHint || '').toLowerCase();
      const format = lower.endsWith('.csv')
        ? 'csv'
        : lower.endsWith('.json')
          ? 'json'
          : lower.endsWith('.yaml') || lower.endsWith('.yml')
            ? 'yaml'
            : 'auto';
      const res = await safeJsonFetch('/api/v1/metal3/network/lld/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raw_content: raw,
          format,
          ...(filenameHint ? { site_name: filenameHint.replace(/\.(json|csv|ya?ml|txt)$/i, '') } : {}),
        }),
      });

      if (res?.ok && res?.data?.active) {
        const imported: SiteNetworkLLD = res.data.active;
        setShowRawPaste(false);
        const threeFabricReady = FABRIC_KEYS.every(
          (key) => imported.planes[key].interfaces.length > 0 && (imported.planes[key].pci_addresses || []).length > 0,
        );
        setNotice({
          type: 'success',
          zh: threeFabricReady
            ? `已导入现场网络 LLD「${imported.site_name}」；普通业务、OVS-DPDK、RoCEv2 三个数据平面已分别绑定独立网卡与 PCI BDF。`
            : `已导入现场网络 LLD「${imported.site_name}」。当前保留兼容旧配置；在部署启用 OVS-DPDK/RoCEv2 的节点前，必须分别补齐三个数据平面的独立网卡名称和 PCI BDF。`,
          en: threeFabricReady
            ? `Imported '${imported.site_name}'; workload data, OVS-DPDK and RoCEv2 have separate NIC and PCI bindings.`
            : `Imported '${imported.site_name}' in legacy-compatible mode. Assign separate NIC names and PCI BDFs to all three data fabrics before deploying OVS-DPDK/RoCEv2 workloads.`,
        });
        await onUpdated();
      } else {
        setNotice({
          type: 'error',
          zh: res?.error?.message || 'LLD 文件解析或校验失败，请检查格式。',
          en: res?.error?.message || 'Failed to parse or validate Site LLD file.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setRawContent(content);
      void handleImportRawContent(content, file.name);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleResetDefault = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/network/lld/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.ok) {
        setNotice({
          type: 'success',
          zh: '已清除现场 LLD 覆盖配置，恢复系统默认网络与 VLAN（BMC 100 · PXE 101 · K8s Init 102 · Data 200 · Ceph 300/301）。',
          en: 'Cleared site LLD override and restored System Default VLANs (100/101/102/200/300/301) and baseline subnets.',
        });
        await onUpdated();
      } else {
        setNotice({
          type: 'error',
          zh: res?.error?.message || '恢复系统默认网络失败',
          en: res?.error?.message || 'Failed to restore system default network',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleHostReconcile = async (executionMode: 'plan' | 'execute') => {
    setHostReconcileBusy(true);
    setHostReconcileError('');
    try {
      let switchQosAttestation: Record<string, unknown> | undefined;
      if (switchQosAttestationJson.trim()) {
        const parsed = JSON.parse(switchQosAttestationJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Switch QoS attestation must be a JSON object.');
        }
        switchQosAttestation = parsed as Record<string, unknown>;
      }
      const response = await safeJsonFetch('/api/v1/metal3/network/host/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          execution_mode: executionMode,
          request_id: crypto.randomUUID(),
          ...(switchQosAttestation ? { switch_qos_attestation: switchQosAttestation } : {}),
          ...(targetClusterId.trim() ? { cluster_id: targetClusterId.trim() } : {}),
          ...(executionMode === 'execute'
            ? { confirm_host_changes: true, change_approval_id: changeApprovalId.trim() }
            : {}),
        }),
      });
      if (!response?.ok) {
        throw new Error(response?.data?.error?.message || response?.data?.error?.code || 'Host network dispatch failed.');
      }
      const job = response.data?.data || response.data;
      setHostReconcileJob(job);
      if (response.data?.success === false) {
        throw new Error(response.data?.error?.message || 'Some Target Agent commands were not queued.');
      }
      setNotice({
        type: 'success',
        zh: `已将三平面主机网络 ${executionMode === 'plan' ? '只读检查' : '变更执行'}任务下发到 ${job.target_agent_count} 个 Target Agent。`,
        en: `Queued three-fabric host network ${executionMode} on ${job.target_agent_count} Target Agents.`,
      });
    } catch (error: any) {
      setHostReconcileError(error?.message || 'Host network dispatch failed.');
    } finally {
      setHostReconcileBusy(false);
    }
  };

  const refreshHostReconcile = async () => {
    const deploymentId = hostReconcileJob?.deployment_id;
    if (!deploymentId) return;
    setHostReconcileBusy(true);
    try {
      const response = await safeJsonFetch(
        `/api/v1/metal3/network/host/reconcile/${encodeURIComponent(deploymentId)}`,
      );
      if (!response?.ok) {
        throw new Error(response?.data?.error?.message || 'Unable to refresh Target Agent status.');
      }
      const status = response.data?.data || response.data;
      setHostReconcileJob((current: any) => ({ ...current, commands: status.commands || [] }));
    } catch (error: any) {
      setHostReconcileError(error?.message || 'Unable to refresh Target Agent status.');
    } finally {
      setHostReconcileBusy(false);
    }
  };

  const commands: any[] = hostReconcileJob?.commands || [];
  const readyCount = commands.filter((command) => command.result?.output?.deployment_gate_ready === true).length;
  const blockedCount = commands.filter(
    (command) =>
      command.result?.output?.deployment_gate_ready === false ||
      command.status === 'failed' ||
      Boolean(command.result?.error_code) ||
      Boolean(command.last_error),
  ).length;
  const isSiteLld = active?.mode === 'SITE_LLD';
  const fabricReadyCount = FABRIC_KEYS.filter((key) => {
    const draft = planeDrafts[key];
    return Boolean(draft && splitList(draft.interfaces).length && splitList(draft.pci_addresses).length);
  }).length;

  const renderDuplicateWarning = (draft: PlaneDraft | undefined) => {
    if (!draft) return null;
    const duplicateNic = splitList(draft.interfaces).filter((nic) => duplicateInterfaces.has(nic.toLowerCase()));
    const duplicateBdf = splitList(draft.pci_addresses).filter((pci) => duplicatePci.has(pci.toLowerCase()));
    if (!duplicateNic.length && !duplicateBdf.length) return null;
    return (
      <div className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 md:col-span-12">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {t('网卡 / PCI BDF 被多个平面重复占用：', 'NIC / PCI BDF reused by multiple planes: ')}
          {[...duplicateNic, ...duplicateBdf].join(', ')}
        </span>
      </div>
    );
  };

  const renderFabricCard = (key: SiteNetworkPlaneKey) => {
    const plane = active?.planes?.[key];
    const draft = planeDrafts[key];
    if (!plane || !draft) return null;
    const meta = FABRIC_META[key];
    const disabledL3 = key === 'ovs_dpdk';
    return (
      <div key={key} className={`rounded-xl border ${meta.accent} bg-white p-4 space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <span className={`mt-0.5 inline-flex h-7 w-7 items-center justify-center rounded-lg border ${meta.chip}`}>
              {meta.icon}
            </span>
            <div>
              <div className="text-sm font-bold text-slate-900">{t(meta.zh, meta.en)}</div>
              <div className="font-mono text-[10px] text-slate-500">
                {key} · {meta.driver}
              </div>
            </div>
          </div>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.chip}`}>
            {t('独立网卡', 'Dedicated NIC')}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              {key === 'ovs_dpdk' ? t('OVS Port VLAN Tag', 'OVS Port VLAN Tag') : 'VLAN ID'}
            </span>
            <input
              type="number"
              min={1}
              max={4094}
              value={draft.vlan_id}
              onChange={(e) => updateDraft(key, { vlan_id: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">MTU</span>
            <input
              type="number"
              min={576}
              max={9216}
              value={draft.mtu}
              onChange={(e) => updateDraft(key, { mtu: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Subnet CIDR</span>
            <input
              type="text"
              value={disabledL3 ? '' : draft.cidr}
              disabled={disabledL3}
              placeholder={disabledL3 ? t('纯 L2，不配 Linux IP', 'L2 only, no Linux IP') : '10.250.0.0/16'}
              onChange={(e) => updateDraft(key, { cidr: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Gateway</span>
            <input
              type="text"
              value={disabledL3 ? '' : draft.gateway}
              disabled={disabledL3}
              placeholder={disabledL3 ? t('不使用', 'Not used') : '10.250.0.1'}
              onChange={(e) => updateDraft(key, { gateway: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-2">
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              {t('物理网卡 / 绑定接口', 'Physical NIC / Bond Interface')}
            </span>
            <input
              type="text"
              value={draft.interfaces}
              placeholder={key === 'ovs_dpdk' ? 'ens5f0' : 'bond0.200'}
              onChange={(e) => updateDraft(key, { interfaces: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">PCI BDF</span>
            <input
              type="text"
              value={draft.pci_addresses}
              placeholder="0000:05:00.0"
              onChange={(e) => updateDraft(key, { pci_addresses: e.target.value })}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
            />
          </label>
        </div>

        {key === 'external_data' && (
          <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
            {t(
              '普通 IP/VLAN 业务流量走内核 netdevice；禁止与 DPDK、RoCEv2 复用同一块网卡。',
              'Runs on the kernel netdevice for regular IP/VLAN traffic. Never share a NIC with DPDK or RoCEv2.',
            )}
          </p>
        )}

        {key === 'ovs_dpdk' && (
          <div className="space-y-2 rounded-lg border border-indigo-100 bg-indigo-50/40 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-800">
              <Cpu className="h-3.5 w-3.5" />
              {t('OVS-DPDK 主机参数', 'OVS-DPDK Host Settings')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={draft.ovs_bridge_name}
                onChange={(e) => updateDraft(key, { ovs_bridge_name: e.target.value })}
                placeholder="br-dpdk"
                aria-label="OVS-DPDK bridge name"
                className="w-full rounded-md border border-indigo-200 bg-white px-2 py-1 font-mono text-xs"
              />
              <input
                type="number"
                min={1}
                value={draft.ovs_hugepages_1g}
                onChange={(e) => updateDraft(key, { ovs_hugepages_1g: e.target.value })}
                placeholder={t('1G HugePages 数量', '1G HugePages count')}
                aria-label="1G hugepages"
                className="w-full rounded-md border border-indigo-200 bg-white px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                value={draft.ovs_cpu_cores}
                onChange={(e) => updateDraft(key, { ovs_cpu_cores: e.target.value })}
                placeholder={t('PMD 核心，如 2-5', 'PMD cores, e.g. 2-5')}
                aria-label="OVS-DPDK CPU cores"
                className="w-full rounded-md border border-indigo-200 bg-white px-2 py-1 font-mono text-xs"
              />
            </div>
            <p className="text-[10px] text-indigo-700">
              {t(
                '需要 IOMMU Group 独占、1GiB HugePages 已挂载；OVS 初始化后如返回 restart_required，部署门禁保持关闭。',
                'Requires an exclusive IOMMU group and mounted 1GiB hugepages. A restart_required result keeps the deployment gate closed.',
              )}
            </p>
          </div>
        )}

        {key === 'roce_v2' && (
          <div className="space-y-2 rounded-lg border border-emerald-100 bg-emerald-50/40 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
              <Layers className="h-3.5 w-3.5" />
              {t('RoCEv2 参数', 'RoCEv2 Settings')}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">GID Index</span>
                <input
                  type="number"
                  min={0}
                  max={255}
                  value={draft.rdma_gid_index}
                  onChange={(e) => updateDraft(key, { rdma_gid_index: e.target.value })}
                  aria-label="RoCEv2 GID index"
                  className="w-full rounded-md border border-emerald-200 bg-white px-2 py-1 font-mono text-xs"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">PFC Priority</span>
                <input
                  type="number"
                  min={0}
                  max={7}
                  value={draft.rdma_pfc_priority}
                  onChange={(e) => updateDraft(key, { rdma_pfc_priority: e.target.value })}
                  aria-label="RoCEv2 PFC priority"
                  className="w-full rounded-md border border-emerald-200 bg-white px-2 py-1 font-mono text-xs"
                />
              </label>
            </div>
            <p className="text-[10px] text-emerald-700">
              {t(
                '要求 RDMA Link ACTIVE、PFC/ECN 开启，并提供交换机侧签名证明；RoCE 网卡不得绑定 vfio-pci。',
                'Requires an ACTIVE RDMA link, PFC/ECN enabled and a signed switch attestation. Never bind RoCE NICs to vfio-pci.',
              )}
            </p>
          </div>
        )}

        {renderDuplicateWarning(draft)}
      </div>
    );
  };

  const renderSupportRow = (key: SiteNetworkPlaneKey) => {
    const plane = active?.planes?.[key];
    const draft = planeDrafts[key];
    if (!plane || !draft) return null;
    return (
      <div
        key={key}
        className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-3 md:grid-cols-12 md:items-end"
      >
        <div className="md:col-span-3">
          <div className="text-xs font-semibold text-slate-900">{zh ? plane.name_zh : plane.name}</div>
          <div className="font-mono text-[10px] text-slate-500">{key}</div>
          {key === 'k8s_init' && (
            <div className="mt-1 text-[10px] text-[#3B5F82]">
              {t('承载 kube-apiserver / etcd / CAPI Pivot', 'kube-apiserver / etcd / CAPI pivot plane')}
            </div>
          )}
        </div>
        <label className="md:col-span-1">
          <span className="mb-1 block text-[10px] text-slate-500">VLAN</span>
          <input
            type="number"
            min={1}
            max={4094}
            value={draft.vlan_id}
            onChange={(e) => updateDraft(key, { vlan_id: e.target.value })}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="md:col-span-2">
          <span className="mb-1 block text-[10px] text-slate-500">CIDR</span>
          <input
            type="text"
            value={draft.cidr}
            onChange={(e) => updateDraft(key, { cidr: e.target.value })}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="md:col-span-2">
          <span className="mb-1 block text-[10px] text-slate-500">Gateway</span>
          <input
            type="text"
            value={draft.gateway}
            onChange={(e) => updateDraft(key, { gateway: e.target.value })}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="md:col-span-1">
          <span className="mb-1 block text-[10px] text-slate-500">MTU</span>
          <input
            type="number"
            min={576}
            max={9216}
            value={draft.mtu}
            onChange={(e) => updateDraft(key, { mtu: e.target.value })}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="md:col-span-2">
          <span className="mb-1 block text-[10px] text-slate-500">{t('网卡 / 绑定', 'NIC / Bond')}</span>
          <input
            type="text"
            value={draft.interfaces}
            onChange={(e) => updateDraft(key, { interfaces: e.target.value })}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="md:col-span-1">
          <span className="mb-1 block text-[10px] text-slate-500">PCI BDF</span>
          <input
            type="text"
            value={draft.pci_addresses}
            onChange={(e) => updateDraft(key, { pci_addresses: e.target.value })}
            placeholder={t('可留空', 'Optional')}
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>
        {renderDuplicateWarning(draft)}
      </div>
    );
  };

  return (
    <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 lg:flex-row lg:items-center">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <FileSpreadsheet className="h-4 w-4 text-[#3B5F82]" />
              {t('现场网络 LLD 与三平面主机收敛', 'Site Network LLD & Three-Fabric Host Reconciliation')}
            </span>
            <span
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${
                isSiteLld
                  ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                  : 'border-sky-200 bg-sky-50 text-[#3B5F82]'
              }`}
            >
              {isSiteLld
                ? t(`现场 LLD 生效：${active?.site_name}`, `SITE_LLD: ${active?.site_name}`)
                : t('系统默认网络基线', 'SYSTEM_DEFAULT baseline')}
            </span>
          </div>
          <p className="max-w-3xl text-xs leading-relaxed text-slate-500">
            {t(
              '普通业务、OVS-DPDK、RoCEv2 三个数据平面分别占用独立物理网卡和 PCI BDF；下方可直接配置并下发到 Target Agent 做只读检查或变更执行。',
              'Workload, OVS-DPDK and RoCEv2 fabrics each own dedicated NICs and PCI BDFs. Configure them here, then dispatch a read-only plan or an approved change to Target Agents.',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv,.yaml,.yml,.txt"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#3B5F82] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#31506E] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {t('导入 LLD 文件', 'Import LLD')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!showRawPaste && !rawContent && templates?.csv) setRawContent(templates.csv);
              setShowRawPaste((prev) => !prev);
            }}
            className="cursor-pointer rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            {showRawPaste ? t('收起文本导入', 'Hide Raw Input') : t('粘贴 LLD 文本', 'Paste LLD')}
          </button>
          {templates?.csv && (
            <button
              type="button"
              onClick={() => triggerDownload('metal3-site-network-lld.csv', templates.csv, 'text/csv;charset=utf-8')}
              className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
          )}
          {templates?.json && (
            <button
              type="button"
              onClick={() =>
                triggerDownload('metal3-site-network-lld.json', templates.json, 'application/json;charset=utf-8')
              }
              className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" /> JSON
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleResetDefault()}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('恢复默认', 'Reset Default')}
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
              : 'border-rose-200 bg-rose-50 text-rose-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{zh ? notice.zh : notice.en}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer rounded p-0.5 hover:bg-black/5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Raw paste drawer */}
      {showRawPaste && (
        <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800">
              {t('粘贴现场 LLD（CSV / JSON / YAML）', 'Paste Field LLD (CSV / JSON / YAML)')}
            </span>
            <div className="flex items-center gap-2">
              {templates?.csv && (
                <button
                  type="button"
                  onClick={() => setRawContent(templates.csv)}
                  className="cursor-pointer text-[11px] font-semibold text-[#3B5F82] hover:underline"
                >
                  {t('填入 CSV 示例', 'Load CSV sample')}
                </button>
              )}
              {templates?.json && (
                <button
                  type="button"
                  onClick={() => setRawContent(templates.json)}
                  className="cursor-pointer text-[11px] font-semibold text-[#00875A] hover:underline"
                >
                  {t('填入 JSON 示例', 'Load JSON sample')}
                </button>
              )}
            </div>
          </div>
          <textarea
            rows={6}
            value={rawContent}
            onChange={(e) => setRawContent(e.target.value)}
            placeholder={t('粘贴 CSV 或 JSON 格式的现场网络规划表...', 'Paste CSV or JSON site network plan...')}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRawPaste(false)}
              className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={busy || !rawContent.trim()}
              onClick={() => void handleImportRawContent(rawContent)}
              className="cursor-pointer rounded-lg bg-[#00A971] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#008C5E] disabled:opacity-50"
            >
              {t('解析并应用 LLD', 'Parse & Apply LLD')}
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleImportForm} className="space-y-6">
        {/* 1. LLD baseline */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#3B5F82] text-[11px] font-bold text-white">
              1
            </span>
            <div>
              <div className="text-sm font-semibold text-slate-900">{t('站点与集群基线', 'Site & Cluster Baseline')}</div>
              <div className="text-[11px] text-slate-500">
                {t('这些值对所有平面生效，保存时统一校验 CIDR 不重叠。', 'Applies to all planes; CIDRs are validated for overlap on save.')}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {[
              { label: t('现场站点标识', 'Site Name'), value: siteName, set: setSiteName },
              { label: t('LLD 版本', 'LLD Version'), value: lldVersion, set: setLldVersion },
              { label: 'Pod CIDR', value: podCidr, set: setPodCidr },
              { label: 'Service CIDR', value: serviceCidr, set: setServiceCidr },
              { label: t('现场 DNS（逗号分隔）', 'Site DNS (comma separated)'), value: dnsServersText, set: setDnsServersText },
              { label: t('现场 NTP（逗号分隔）', 'Site NTP (comma separated)'), value: ntpServersText, set: setNtpServersText },
            ].map((field) => (
              <label key={field.label} className="space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">{field.label}</span>
                <input
                  type="text"
                  value={field.value}
                  onChange={(e) => field.set(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:bg-white focus:outline-none"
                />
              </label>
            ))}
            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">SR-IOV VLAN ID</span>
              <input
                type="number"
                min={1}
                max={4094}
                value={sriovVlan}
                onChange={(e) => setSriovVlan(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:bg-white focus:outline-none"
              />
            </label>
          </div>
        </section>

        {/* 2. Three fabrics */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#3B5F82] text-[11px] font-bold text-white">
                2
              </span>
              <div>
                <div className="text-sm font-semibold text-slate-900">{t('三个独立数据平面', 'Three Isolated Data Fabrics')}</div>
                <div className="text-[11px] text-slate-500">
                  {t('每块物理网卡只能归属一个平面；重复占用会在保存和部署前被拒绝。', 'Each NIC belongs to exactly one fabric; reuse is rejected before save and deploy.')}
                </div>
              </div>
            </div>
            <span
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                fabricReadyCount === 3
                  ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
            >
              {t(`${fabricReadyCount}/3 已绑定独立网卡与 BDF`, `${fabricReadyCount}/3 fabrics bound`)}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">{FABRIC_KEYS.map(renderFabricCard)}</div>
        </section>

        {/* 3. Support planes */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#3B5F82] text-[11px] font-bold text-white">
              3
            </span>
            <div>
              <div className="text-sm font-semibold text-slate-900">{t('控制面、装机与存储平面', 'Control, Provisioning & Storage Planes')}</div>
              <div className="text-[11px] text-slate-500">
                {t(
                  'K8s Init 是控制面专网；物理 Metal3 路径不在 EPH 或 Target 上创建 pxe-br，PXE 使用 VLAN 子接口。',
                  'K8s Init is the control-plane network. Physical Metal3 does not create pxe-br on EPH or Target; PXE uses VLAN sub-interfaces.',
                )}
              </div>
            </div>
          </div>
          <div className="space-y-2">{SUPPORT_KEYS.map(renderSupportRow)}</div>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <div className="flex max-w-2xl items-start gap-2 text-[11px] text-slate-500">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#00A971]" />
            <span>
              {t(
                '保存前自动校验 8 平面 IPv4 CIDR 零重叠、VLAN 1-4094、MTU 576-9216，并同步到 EPH PXE、Kube-OVN Underlay 与 Target 模板。',
                'Validates non-overlapping IPv4 CIDRs, VLAN 1-4094 and MTU 576-9216 across all 8 planes, then syncs to EPH PXE, Kube-OVN underlay and Target templates.',
              )}
            </span>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#00A971] px-4 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-[#008C5E] disabled:opacity-50"
          >
            <Network className="h-3.5 w-3.5" />
            {t('保存并应用现场 LLD', 'Validate & Apply Site LLD')}
          </button>
        </div>
      </form>

      {/* 4. Host reconciliation */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
              4
            </span>
            <div>
              <div className="text-sm font-semibold text-slate-900">
                {t('下发到 Target Agent：主机网络收敛', 'Dispatch to Target Agents: Host Reconciliation')}
              </div>
              <div className="text-[11px] text-slate-500">
                {t(
                  'Plan 只读检查 PCI BDF、驱动、默认路由、RDMA/GID；Execute 才切换 vfio-pci 与配置 OVS。',
                  'Plan is read-only (BDF, driver, default route, RDMA/GID). Execute applies vfio-pci bindings and OVS settings.',
                )}
              </div>
            </div>
          </div>
          {!isSiteLld && (
            <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-700">
              {t('先保存现场 LLD 才能下发', 'Save a site LLD before dispatching')}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
              <Server className="h-3.5 w-3.5" /> {t('1. 目标集群', '1. Target Cluster')}
            </div>
            <input
              value={targetClusterId}
              onChange={(event) => setTargetClusterId(event.target.value)}
              placeholder={t('Target Cluster ID（多集群时填写）', 'Target Cluster ID (optional for one cluster)')}
              aria-label="Target Cluster ID"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs"
            />
            <div className="text-[10px] text-slate-500">
              {t('留空时使用当前唯一目标集群；多集群必须显式指定。', 'Leave blank for the only target cluster; multi-cluster requires an explicit ID.')}
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
              <ShieldCheck className="h-3.5 w-3.5" /> {t('2. 交换机 QoS 证明', '2. Switch QoS Attestation')}
            </div>
            <textarea
              value={switchQosAttestationJson}
              onChange={(event) => setSwitchQosAttestationJson(event.target.value)}
              placeholder={t(
                '粘贴交换机控制器签名的 RoCEv2 PFC/ECN JSON（HMAC-SHA256，选填）',
                'Paste signed RoCEv2 PFC/ECN JSON from the switch controller (HMAC-SHA256, optional)',
              )}
              aria-label="Switch QoS attestation JSON"
              rows={3}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs"
            />
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
              <Play className="h-3.5 w-3.5" /> {t('3. 执行与变更控制', '3. Execute & Change Control')}
            </div>
            <input
              value={changeApprovalId}
              onChange={(event) => setChangeApprovalId(event.target.value)}
              placeholder={t('变更单编号，例如 CHG-2026-001', 'Change approval ID, e.g. CHG-2026-001')}
              aria-label="Change approval ID"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleHostReconcile('plan')}
                disabled={hostReconcileBusy || !isSiteLld}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
              >
                <Play className="h-3 w-3" /> {hostReconcileBusy ? '...' : t('只读 Plan', 'Read-only Plan')}
              </button>
              <button
                type="button"
                onClick={() => handleHostReconcile('execute')}
                disabled={hostReconcileBusy || !isSiteLld || changeApprovalId.trim().length < 6}
                className="cursor-pointer rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-800 disabled:opacity-40"
              >
                {t('确认执行变更', 'Confirm Execute')}
              </button>
              <button
                type="button"
                onClick={refreshHostReconcile}
                disabled={hostReconcileBusy || !hostReconcileJob?.deployment_id}
                className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 disabled:opacity-40"
              >
                <RefreshCw className={`h-3 w-3 ${hostReconcileBusy ? 'animate-spin' : ''}`} />
                {t('刷新状态', 'Refresh')}
              </button>
            </div>
          </div>
        </div>

        {hostReconcileError && (
          <div className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{hostReconcileError}</span>
          </div>
        )}

        {hostReconcileJob?.deployment_id && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Deployment ID</div>
                <div className="break-all font-mono text-[11px] text-slate-700">{hostReconcileJob.deployment_id}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-600">
                  {t(`${commands.length} 个节点`, `${commands.length} agents`)}
                </span>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-[#00875A]">
                  {t(`门禁就绪 ${readyCount}`, `Gate ready ${readyCount}`)}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 font-semibold ${
                    blockedCount ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-slate-200 bg-slate-50 text-slate-500'
                  }`}
                >
                  {t(`阻塞 ${blockedCount}`, `Blocked ${blockedCount}`)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
              {commands.map((command: any) => {
                const gateReady = command.result?.output?.deployment_gate_ready;
                const errorCode = command.result?.error_code || command.result?.output?.error_code;
                const statusTone =
                  command.status === 'succeeded' || command.status === 'completed'
                    ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                    : command.status === 'failed'
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-amber-200 bg-amber-50 text-amber-700';
                return (
                  <div key={command.command_id} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="break-all font-mono text-[11px] text-slate-700">{command.agent_id}</span>
                      <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${statusTone}`}>
                        {command.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10px]">
                      {gateReady !== undefined && (
                        <span
                          className={`rounded-md border px-2 py-0.5 font-semibold ${
                            gateReady
                              ? 'border-emerald-200 bg-emerald-50 text-[#00875A]'
                              : 'border-rose-200 bg-rose-50 text-rose-700'
                          }`}
                        >
                          {gateReady ? t('部署门禁 READY', 'Gate READY') : t('部署门禁 BLOCKED', 'Gate BLOCKED')}
                        </span>
                      )}
                      {typeof command.result?.output?.fabric_assignments?.length === 'number' && (
                        <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-600">
                          {t(
                            `${command.result.output.fabric_assignments.length} 个数据平面`,
                            `${command.result.output.fabric_assignments.length} fabrics`,
                          )}
                        </span>
                      )}
                    </div>

                    {errorCode && (
                      <div className="flex items-start gap-1.5 rounded-md border border-rose-200 bg-white px-2 py-1.5 text-[11px] text-rose-700">
                        <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                        <div>
                          <div className="font-mono font-semibold">{errorCode}</div>
                          <div className="text-[10px] text-rose-600">
                            {String(errorCode).startsWith('INFRA_NETWORK')
                              ? t('LLD 三平面契约冲突，需修正网络配置', 'LLD fabric contract conflict; fix the network configuration')
                              : String(errorCode).startsWith('HOST_NETWORK')
                                ? t('主机网络前置条件不满足，需检查内核/驱动/BIOS', 'Host prerequisite failed; check kernel, drivers and BIOS')
                                : t('执行失败，请查看节点详细输出', 'Execution failed; inspect the node output')}
                          </div>
                        </div>
                      </div>
                    )}

                    {command.result?.output?.switch_qos_evidence?.reason && (
                      <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-700">
                        {t('交换机 QoS 证明：', 'Switch QoS attestation: ')}
                        {command.result.output.switch_qos_evidence.reason}
                      </div>
                    )}
                    {command.result?.output?.switch_qos_verified === true && (
                      <div className="flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] text-emerald-800">
                        <CheckCircle2 className="h-3 w-3" />
                        {t('交换机 PFC/ECN 签名证明已验证', 'Signed switch PFC/ECN attestation verified')}
                      </div>
                    )}
                    {command.result?.output?.ovs_dpdk?.restart_required && (
                      <div className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        {t(
                          'OVS-DPDK 初始化需要重启 openvswitch-switch；重启前禁止部署。',
                          'OVS-DPDK initialization requires an openvswitch-switch restart; deployment stays blocked.',
                        )}
                      </div>
                    )}

                    {Boolean(command.result?.output?.findings?.length) && (
                      <div className="flex flex-wrap gap-1">
                        {command.result.output.findings.map((finding: any) => (
                          <span
                            key={`${finding.role}-${finding.interface}`}
                            className={`rounded border px-1.5 py-0.5 font-mono text-[9px] ${
                              finding.status === 'pass'
                                ? 'border-emerald-200 bg-white text-emerald-700'
                                : finding.status === 'fail'
                                  ? 'border-rose-200 bg-white text-rose-700'
                                  : 'border-slate-200 bg-white text-slate-500'
                            }`}
                          >
                            {finding.role}:{finding.status}
                            {finding.code ? ` ${finding.code}` : ''}
                          </span>
                        ))}
                      </div>
                    )}

                    {command.last_error && <div className="text-[10px] text-rose-600">{command.last_error}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
