/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Network,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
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

export const SiteNetworkLldPanel: React.FC<SiteNetworkLldPanelProps> = ({
  language,
  siteLldData,
  safeJsonFetch,
  onUpdated,
}) => {
  const active = siteLldData?.active;
  const templates = siteLldData?.templates;

  const [siteName, setSiteName] = useState<string>('default-airgap-baseline');
  const [lldVersion, setLldVersion] = useState<string>('v1.0-default');
  const [podCidr, setPodCidr] = useState<string>('10.244.0.0/16');
  const [serviceCidr, setServiceCidr] = useState<string>('10.96.0.0/12');
  const [sriovVlan, setSriovVlan] = useState<number>(201);
  const [dnsServersText, setDnsServersText] = useState<string>('10.240.10.10, 10.240.10.11');
  const [ntpServersText, setNtpServersText] = useState<string>('10.240.10.20, 10.240.10.21');
  const [planeDrafts, setPlaneDrafts] = useState<Record<string, {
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
  }>>({});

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
    const nextDrafts: Record<string, {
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
    }> = {};
    for (const key of PLANE_ORDER) {
      const plane: NetworkPlaneLLD | undefined = active.planes?.[key];
      if (plane) {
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
          ovs_hugepages_1g: String(plane.ovs_dpdk?.hugepages_1g ?? 0),
          ovs_cpu_cores: plane.ovs_dpdk?.cpu_cores || '',
        };
      }
    }
    setPlaneDrafts(nextDrafts);
  }, [active]);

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
          interfaces: d.interfaces.split(/[,|\\s]+/).map((s) => s.trim()).filter(Boolean),
          pci_addresses: d.pci_addresses.split(/[,|\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean),
          ...(key === 'roce_v2' ? {
            rdma: {
              transport: 'RoCEv2',
              gid_index: Number(d.rdma_gid_index),
              pfc_enabled: true,
              pfc_priority: Number(d.rdma_pfc_priority),
              ecn_enabled: true,
            },
          } : {}),
          ...(key === 'ovs_dpdk' ? {
            ovs_dpdk: {
              bridge_name: d.ovs_bridge_name.trim(),
              hugepages_1g: Number(d.ovs_hugepages_1g),
              cpu_cores: d.ovs_cpu_cores.trim(),
            },
          } : {}),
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
          dns_servers: dnsServersText.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
          ntp_servers: ntpServersText.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
          planes: planesPayload,
        }),
      });

      if (res?.ok && res?.data?.active) {
        const imported: SiteNetworkLLD = res.data.active;
        setNotice({
          type: 'success',
          zh: `现场网络 LLD「${imported.site_name}」已验证生效：普通业务 VLAN ${imported.planes.external_data.vlan_id}、OVS-DPDK OVS Port Tag ${imported.planes.ovs_dpdk.vlan_id}、RoCEv2 VLAN ${imported.planes.roce_v2.vlan_id}，三者分别绑定独立物理网卡；OVS-DPDK 不配置 Linux CIDR/Gateway。`,
          en: `Site Network LLD '${imported.site_name}' validated: workload VLAN ${imported.planes.external_data.vlan_id}, OVS-DPDK port tag ${imported.planes.ovs_dpdk.vlan_id}, and RoCEv2 VLAN ${imported.planes.roce_v2.vlan_id} use dedicated NICs; OVS-DPDK has no Linux CIDR/gateway.`,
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
      const format = lower.endsWith('.csv') ? 'csv' : lower.endsWith('.json') ? 'json' : lower.endsWith('.yaml') || lower.endsWith('.yml') ? 'yaml' : 'auto';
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
        const threeFabricReady = (['external_data', 'ovs_dpdk', 'roce_v2'] as const).every(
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
          zh: '已清除现场 LLD 覆盖配置，恢复系统默认部署网络与 VLAN（BMC 100 · PXE 101 · K8s 100 · Data 200 · Ceph 300/301）。',
          en: 'Cleared site LLD override and restored System Default VLANs (100/101/200/300/301) and baseline subnets.',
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

  const isSiteLld = active?.mode === 'SITE_LLD';

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <FileSpreadsheet className="w-4 h-4 text-[#3B5F82]" />
              {language === 'zh'
                ? '现场网络 LLD 设计导入与系统默认 VLAN 回退策略'
                : 'Site Network LLD Design Import & System Default VLAN Fallback'}
            </span>
            <span
              className={`px-2.5 py-0.5 rounded text-[11px] font-mono font-bold border ${
                isSiteLld
                  ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                  : 'bg-sky-50 text-[#3B5F82] border-sky-200'
              }`}
            >
              {isSiteLld
                ? language === 'zh'
                  ? `现场 LLD 生效中: ${active?.site_name}`
                  : `SITE_LLD ACTIVE: ${active?.site_name}`
                : language === 'zh'
                  ? '系统默认 VLAN 与网段模式 (Default Fallback)'
                  : 'SYSTEM_DEFAULT MODE (VLAN 100/101/200/300/301)'}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            {language === 'zh'
              ? '支持导入或在线填写现场网络 LLD（CSV / JSON / YAML / 表单），Metal3 部署集群、PXE 装机、Kube-OVN 与 Ceph 平面自动按 LLD 生效；未导入时自动采用系统默认 VLAN 与网段。'
              : 'Import or edit field Network LLD parameters (CSV / JSON / YAML / Form) for Metal3 clusters, PXE, Kube-OVN, and Ceph planes; automatically falls back to System Default VLANs and CIDRs when unconfigured.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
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
            className="px-3 py-1.5 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{language === 'zh' ? '导入 LLD 文件 (CSV/JSON/YAML)' : 'Import LLD File'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!showRawPaste && !rawContent && templates?.csv) {
                setRawContent(templates.csv);
              }
              setShowRawPaste((prev) => !prev);
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            {language === 'zh' ? (showRawPaste ? '收起文本导入' : '粘贴 LLD 文本') : showRawPaste ? 'Hide Raw Input' : 'Paste Raw LLD'}
          </button>

          {templates?.csv && (
            <button
              type="button"
              onClick={() => triggerDownload('metal3-site-network-lld.csv', templates.csv, 'text/csv;charset=utf-8')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
          )}
          {templates?.json && (
            <button
              type="button"
              onClick={() => triggerDownload('metal3-site-network-lld.json', templates.json, 'application/json;charset=utf-8')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>JSON</span>
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleResetDefault()}
            className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{language === 'zh' ? '恢复系统默认网络与 VLAN' : 'Reset to System Default'}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{language === 'zh' ? notice.zh : notice.en}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {language === 'zh' ? 'Target Agent 主机网络收敛' : 'Target Agent Host Network Reconciliation'}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {language === 'zh'
                ? '先执行只读 Plan；Execute 会切换 DPDK 驱动并配置 OVS，必须提供变更编号。'
                : 'Run a read-only plan first. Execute changes DPDK driver bindings and OVS configuration and requires a change ID.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleHostReconcile('plan')}
            disabled={hostReconcileBusy || !isSiteLld}
            className="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold disabled:opacity-50"
          >
            {hostReconcileBusy ? '...' : language === 'zh' ? '生成只读 Plan' : 'Generate Plan'}
          </button>
        </div>
        <textarea
          value={switchQosAttestationJson}
          onChange={(event) => setSwitchQosAttestationJson(event.target.value)}
          placeholder={language === 'zh'
            ? '粘贴交换机控制器签名的 RoCEv2 PFC/ECN JSON attestation（HMAC-SHA256）'
            : 'Paste switch-controller signed RoCEv2 PFC/ECN JSON attestation (HMAC-SHA256)'}
          aria-label="Switch QoS attestation JSON"
          rows={3}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <input
            value={targetClusterId}
            onChange={(event) => setTargetClusterId(event.target.value)}
            placeholder={language === 'zh' ? 'Target Cluster ID（多集群时填写）' : 'Target Cluster ID (when multiple clusters exist)'}
            aria-label="Target Cluster ID"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
          />
          <input
            value={changeApprovalId}
            onChange={(event) => setChangeApprovalId(event.target.value)}
            placeholder={language === 'zh' ? '变更单编号，例如 CHG-2026-001' : 'Change approval ID, e.g. CHG-2026-001'}
            aria-label="Change approval ID"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
          />
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => handleHostReconcile('execute')}
            disabled={hostReconcileBusy || !isSiteLld || changeApprovalId.trim().length < 6}
            className="px-3 py-2 rounded-lg border border-amber-300 text-amber-800 text-xs font-semibold disabled:opacity-40"
          >
            {language === 'zh' ? '确认执行主机变更' : 'Confirm Host Changes'}
          </button>
          <button
            type="button"
            onClick={refreshHostReconcile}
            disabled={hostReconcileBusy || !hostReconcileJob?.deployment_id}
            className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 text-xs font-semibold disabled:opacity-40"
          >
            {language === 'zh' ? '刷新节点状态' : 'Refresh Status'}
          </button>
        </div>
        {hostReconcileError && <div className="text-xs text-rose-600">{hostReconcileError}</div>}
        {hostReconcileJob?.deployment_id && (
          <div className="rounded-lg bg-slate-50 p-3 space-y-2">
            <div className="text-[11px] font-mono text-slate-600 break-all">
              {hostReconcileJob.deployment_id}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {(hostReconcileJob.commands || []).map((command: any) => (
                <div key={command.command_id} className="rounded-md border border-slate-200 bg-white p-2 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-600">{command.agent_id}</span>
                    <span className="font-semibold text-slate-800">{command.status}</span>
                  </div>
                  {command.result?.error_code && (
                    <div className="text-[11px] text-rose-600">{command.result.error_code}</div>
                  )}
                  {command.result?.output?.deployment_gate_ready !== undefined && (
                    <div className="text-[11px] text-slate-600">
                      {language === 'zh' ? '部署门禁：' : 'Deployment gate: '}
                      {command.result.output.deployment_gate_ready ? 'READY' : 'BLOCKED'}
                    </div>
                  )}
                  {command.result?.output?.switch_qos_evidence?.reason && (
                    <div className="text-[11px] text-amber-700">
                      {language === 'zh' ? '交换机 QoS 证明：' : 'Switch QoS attestation: '}
                      {command.result.output.switch_qos_evidence.reason}
                    </div>
                  )}
                  {command.result?.output?.switch_qos_verified === true && (
                    <div className="text-[11px] text-emerald-700">
                      {language === 'zh' ? '交换机 PFC/ECN 签名证明已验证' : 'Signed switch PFC/ECN attestation verified'}
                    </div>
                  )}
                  {command.result?.output?.ovs_dpdk?.restart_required && (
                    <div className="text-[11px] text-amber-700">
                      {language === 'zh'
                        ? 'OVS-DPDK 初始化需要重启 openvswitch-switch；重启前禁止部署。'
                        : 'OVS-DPDK initialization requires an openvswitch-switch restart; deployment remains blocked.'}
                    </div>
                  )}
                  {(command.result?.output?.findings || []).map((finding: any) => (
                    <div key={`${finding.role}-${finding.interface}`} className="text-[10px] text-slate-500">
                      {finding.role}: {finding.status} {finding.code ? `(${finding.code})` : ''}
                    </div>
                  ))}
                  {command.last_error && <div className="text-[10px] text-rose-600">{command.last_error}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Raw Paste Drawer */}
      {showRawPaste && (
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800">
              {language === 'zh' ? '粘贴现场 LLD (支持 CSV / JSON / YAML 块)' : 'Paste Field Network LLD (CSV / JSON / YAML)'}
            </span>
            <div className="flex items-center gap-2">
              {templates?.csv && (
                <button
                  type="button"
                  onClick={() => setRawContent(templates.csv)}
                  className="text-[11px] font-semibold text-[#3B5F82] hover:underline cursor-pointer"
                >
                  {language === 'zh' ? '填入现场 CSV 示例' : 'Load Sample CSV'}
                </button>
              )}
              {templates?.json && (
                <button
                  type="button"
                  onClick={() => setRawContent(templates.json)}
                  className="text-[11px] font-semibold text-[#00875A] hover:underline cursor-pointer"
                >
                  {language === 'zh' ? '填入现场 JSON 示例' : 'Load Sample JSON'}
                </button>
              )}
            </div>
          </div>
          <textarea
            rows={6}
            value={rawContent}
            onChange={(e) => setRawContent(e.target.value)}
            placeholder={language === 'zh' ? '粘贴 CSV 或 JSON 格式的现场网络规划表...' : 'Paste CSV or JSON site network plan...'}
            className="w-full px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs font-mono text-slate-900 focus:outline-none focus:border-[#00A971]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRawPaste(false)}
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-700 cursor-pointer"
            >
              {language === 'zh' ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={busy || !rawContent.trim()}
              onClick={() => void handleImportRawContent(rawContent)}
              className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {language === 'zh' ? '解析并应用 LLD' : 'Parse & Apply LLD'}
            </button>
          </div>
        </div>
      )}

      {/* Editable LLD Form across 8 Planes + Global CIDRs */}
      <form onSubmit={handleImportForm} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              {language === 'zh' ? '现场站点标识 (Site ID)' : 'Site Name'}
            </label>
            <input
              type="text"
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Pod CIDR</label>
            <input
              type="text"
              value={podCidr}
              onChange={(e) => setPodCidr(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Service CIDR</label>
            <input
              type="text"
              value={serviceCidr}
              onChange={(e) => setServiceCidr(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">SR-IOV VLAN ID</label>
            <input
              type="number"
              min={1}
              max={4094}
              value={sriovVlan}
              onChange={(e) => setSriovVlan(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              {language === 'zh' ? '现场 DNS 服务器' : 'Site DNS Servers'}
            </label>
            <input
              type="text"
              value={dnsServersText}
              onChange={(e) => setDnsServersText(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              {language === 'zh' ? '现场 NTP 时钟源' : 'Site NTP Servers'}
            </label>
            <input
              type="text"
              value={ntpServersText}
              onChange={(e) => setNtpServersText(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-900 focus:bg-white focus:border-[#00A971] focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 uppercase tracking-wider font-mono">
                <th className="py-2.5 px-3">{language === 'zh' ? '网络平面 (8-Plane)' : 'Network Plane'}</th>
                <th className="py-2.5 px-3 w-24">VLAN ID</th>
                <th className="py-2.5 px-3 w-44">Subnet CIDR</th>
                <th className="py-2.5 px-3 w-40">Gateway</th>
                <th className="py-2.5 px-3 w-24">MTU</th>
                <th className="py-2.5 px-3">{language === 'zh' ? '物理网卡/绑定接口' : 'NIC Interfaces'}</th>
                <th className="py-2.5 px-3">PCI BDF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {PLANE_ORDER.map((key) => {
                const plane = active?.planes?.[key];
                const draft = planeDrafts[key];
                if (!plane || !draft) return null;
                return (
                  <tr key={key} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">
                        {language === 'zh' ? plane.name_zh : plane.name}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">{key}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        min={1}
                        max={4094}
                        value={draft.vlan_id}
                        onChange={(e) =>
                          setPlaneDrafts((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], vlan_id: e.target.value },
                          }))
                        }
                        className="w-20 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
                      />
                      {key === 'ovs_dpdk' && (
                        <div className="text-[9px] text-slate-500 mt-1">OVS Port Tag</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={key === 'ovs_dpdk' ? '' : draft.cidr}
                        disabled={key === 'ovs_dpdk'}
                        placeholder={key === 'ovs_dpdk' ? 'L2 only' : ''}
                        onChange={(e) =>
                          setPlaneDrafts((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], cidr: e.target.value },
                          }))
                        }
                        className="w-40 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={key === 'ovs_dpdk' ? '' : draft.gateway}
                        disabled={key === 'ovs_dpdk'}
                        placeholder={key === 'ovs_dpdk' ? 'Not used' : ''}
                        onChange={(e) =>
                          setPlaneDrafts((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], gateway: e.target.value },
                          }))
                        }
                        className="w-36 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        min={576}
                        max={9216}
                        value={draft.mtu}
                        onChange={(e) =>
                          setPlaneDrafts((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], mtu: e.target.value },
                          }))
                        }
                        className="w-20 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={draft.interfaces}
                        onChange={(e) =>
                          setPlaneDrafts((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], interfaces: e.target.value },
                          }))
                        }
                        className="w-full min-w-32 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none"
                      />
                    </td>
                    <td className="py-2.5 px-3 min-w-48">
                      <input type="text" value={draft.pci_addresses} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], pci_addresses: e.target.value } }))} placeholder="0000:3b:00.0, 0000:3b:00.1" className="w-full min-w-44 px-2 py-1 rounded bg-white border border-slate-200 font-mono text-xs text-slate-900 focus:border-[#00A971] focus:outline-none" />
                      <div className="mt-1 text-[10px] font-mono text-slate-500">{key === 'ovs_dpdk' ? 'vfio-pci / OVS-DPDK' : key === 'roce_v2' ? 'mlx5_core / RDMA RoCEv2' : 'kernel netdevice'}</div>
                      {key === 'ovs_dpdk' && (
                        <div className="mt-2 grid grid-cols-1 gap-1">
                          <input type="text" value={draft.ovs_bridge_name} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ovs_bridge_name: e.target.value } }))} placeholder="br-dpdk" aria-label="OVS-DPDK bridge name" className="w-full px-2 py-1 rounded border border-slate-200 font-mono text-xs" />
                          <input type="number" min={1} value={draft.ovs_hugepages_1g} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ovs_hugepages_1g: e.target.value } }))} placeholder="1G hugepages" aria-label="1G hugepages" className="w-full px-2 py-1 rounded border border-slate-200 font-mono text-xs" />
                          <input type="text" value={draft.ovs_cpu_cores} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ovs_cpu_cores: e.target.value } }))} placeholder="2-5,10-13" aria-label="OVS-DPDK CPU cores" className="w-full px-2 py-1 rounded border border-slate-200 font-mono text-xs" />
                        </div>
                      )}
                      {key === 'roce_v2' && (
                        <div className="mt-2 grid grid-cols-2 gap-1">
                          <input type="number" min={0} max={255} value={draft.rdma_gid_index} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], rdma_gid_index: e.target.value } }))} placeholder="GID index" aria-label="RoCEv2 GID index" className="w-full px-2 py-1 rounded border border-slate-200 font-mono text-xs" />
                          <input type="number" min={0} max={7} value={draft.rdma_pfc_priority} onChange={(e) => setPlaneDrafts((prev) => ({ ...prev, [key]: { ...prev[key], rdma_pfc_priority: e.target.value } }))} placeholder="PFC priority" aria-label="RoCEv2 PFC priority" className="w-full px-2 py-1 rounded border border-slate-200 font-mono text-xs" />
                          <div className="col-span-2 text-[10px] text-slate-500">PFC + ECN required; switch-side verification remains a deployment gate.</div>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            <ShieldCheck className="w-4 h-4 text-[#00A971] shrink-0" />
            <span>
              {language === 'zh'
                ? '提交后自动校验 8 平面 IPv4 CIDR 零重叠、VLAN (1-4094) 与 MTU (576-9216)，并同步下发至 EPH PXE、Kube-OVN Underlay 与 Target 集群模板。'
                : 'Validates non-overlapping IPv4 CIDRs across all 8 planes, VLAN IDs (1-4094), and MTU (576-9216), then syncs to EPH PXE, Kube-OVN underlay, and cluster templates.'}
            </span>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
          >
            <Network className="w-3.5 h-3.5" />
            <span>{language === 'zh' ? '保存并应用现场 LLD 参数' : 'Validate & Apply Site LLD'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
