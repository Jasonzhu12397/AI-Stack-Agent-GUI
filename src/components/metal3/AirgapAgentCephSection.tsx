/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Bot,
  Clock,
  HardDrive,
  Network,
  ShieldAlert,
  ShieldCheck,
  PackageCheck,
  Layers,
  Boxes,
  Eye,
  X,
  CheckCircle2,
} from 'lucide-react';
import type { AirgapChronydCephTopology } from '../../domain/metal3';

interface AirgapAgentCephSectionProps {
  language: 'zh' | 'en';
  topology: AirgapChronydCephTopology | null;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
}

export const AirgapAgentCephSection: React.FC<AirgapAgentCephSectionProps> = ({
  language,
  topology: rawTopology,
  safeJsonFetch,
}) => {
  const isZh = language === 'zh';
  // The Go control plane and the Node API both expose this path. Accept a
  // partial payload without crashing the workspace; missing collections render
  // as empty sections instead of a white screen.
  const topology: AirgapChronydCephTopology | null = rawTopology
    ? ({
        ...rawTopology,
        ai_agent_pods: Array.isArray(rawTopology.ai_agent_pods) ? rawTopology.ai_agent_pods : [],
        cluster_api_os_targets: Array.isArray(rawTopology.cluster_api_os_targets) ? rawTopology.cluster_api_os_targets : [],
        prebaked_os_images: Array.isArray(rawTopology.prebaked_os_images) ? rawTopology.prebaked_os_images : [],
        network_planes: Array.isArray(rawTopology.network_planes) ? rawTopology.network_planes : [],
        airgap_capi: rawTopology.airgap_capi || {
          zero_github_policy: '',
          blocked_domains: [],
          providers: [],
        },
        chronyd_topology: rawTopology.chronyd_topology || {
          ironic_k8s_init_ip: '',
          rules: [],
        },
      } as AirgapChronydCephTopology)
    : null;
  const [providerUrlInput, setProviderUrlInput] = useState<string>(
    'file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml',
  );
  const [registryInput, setRegistryInput] = useState<string>('registry.metal3.local:5000');
  const [validationResult, setValidationResult] = useState<{
    allowed: boolean;
    github_blocked: boolean;
    reason: string;
  } | null>(null);
  const [validating, setValidating] = useState<boolean>(false);
  const [addonsData, setAddonsData] = useState<any>(null);
  const [addonBusy, setAddonBusy] = useState<string | null>(null);
  const [addonFeedback, setAddonFeedback] = useState<string | null>(null);
  const [addonPreviewModal, setAddonPreviewModal] = useState<{ title: string; yaml: string } | null>(null);

  const loadOfflineAddons = async () => {
    try {
      const res = await safeJsonFetch('/api/v1/metal3/addons/offline');
      if (res?.data) {
        setAddonsData(res.data);
      }
    } catch (err) {
      console.error('Failed to load offline addons:', err);
    }
  };

  useEffect(() => {
    void loadOfflineAddons();
  }, []);

  const handleApplyOfflineAddon = async (addonId: string, mode: 'dry-run' | 'apply') => {
    setAddonBusy(`${addonId}-${mode}`);
    setAddonFeedback(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/addons/offline/${encodeURIComponent(addonId)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Offline addon operation failed');
      }
      setAddonFeedback(
        isZh
          ? `已完成离线 Addon '${addonId}' (${mode}) · 校验 ${res.data?.applied_manifests?.length || 0} 份 YAML 清单`
          : `Completed offline addon '${addonId}' (${mode}) across ${res.data?.applied_manifests?.length || 0} YAML manifests`,
      );
      await loadOfflineAddons();
    } catch (err: any) {
      setAddonFeedback(err?.message || 'Failed to apply offline addon');
    } finally {
      setAddonBusy(null);
    }
  };

  const runAirgapValidation = async (urlOverride?: string, regOverride?: string) => {
    const nextUrl = urlOverride ?? providerUrlInput;
    const nextReg = regOverride ?? registryInput;
    if (urlOverride) setProviderUrlInput(urlOverride);
    if (regOverride) setRegistryInput(regOverride);

    setValidating(true);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/airgap/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_url: nextUrl, image_registry: nextReg }),
      });
      if (res?.ok && res?.data) {
        setValidationResult({
          allowed: true,
          github_blocked: false,
          reason: res.data.reason,
        });
      } else {
        setValidationResult({
          allowed: false,
          github_blocked: Boolean(res?.data?.github_blocked || res?.error?.code === 'AIRGAP_GITHUB_BLOCKED'),
          reason: res?.error?.message || res?.data?.reason || (isZh ? '离线源校验失败' : 'Air-gap validation failed'),
        });
      }
    } finally {
      setValidating(false);
    }
  };

  if (!topology) {
    return (
      <div className="p-6 rounded-xl bg-white border border-slate-200 text-xs text-slate-500 font-mono">
        {isZh
          ? '正在加载 Air-Gap / AI Agent Pod / chronyd / Rook-Ceph 拓扑...'
          : 'Loading Air-Gap / AI Agent Pods / chronyd / Rook-Ceph topology...'}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 1. AI Agent Pods (EPH-Agent & Target-Agent inside K8s Pods) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-mono text-[#3B5F82]">
              <Bot className="w-4 h-4 text-[#00A971]" />
              <span>AI Agent Pods Architecture · Simulation Baseline</span>
            </div>
            <h3 className="text-base font-bold text-slate-900 mt-0.5">
              {isZh
                ? 'EPH-Agent 与 Target-Agent：双集群 Kubernetes Pod 形态 AI Agent'
                : 'EPH-Agent & Target-Agent: AI Agents Running Inside Kubernetes Pods'}
            </h3>
          </div>
          <span className="px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200 text-[11px] font-mono text-[#00875A] font-semibold whitespace-nowrap">
            Zero GitHub · Pre-baked kubeadm/kubelet · chronyd Active
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {topology.ai_agent_pods.map((pod) => (
            <div key={pod.agent_id} className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900">{pod.display_name}</div>
                  <div className="text-[11px] font-mono text-[#3B5F82] mt-0.5">
                    kind: {pod.kind} · {pod.namespace}/{pod.pod_name}
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 text-[10px] font-mono font-semibold">
                  {pod.status}
                </span>
              </div>
              <div className="text-[11px] text-slate-700 leading-relaxed">{pod.ai_runtime_role}</div>
              <div className="space-y-1 text-[11px] font-mono text-slate-600 border-t border-slate-200 pt-2">
                <div>Node: {pod.placement_node}</div>
                <div>OS: {pod.os_environment}</div>
                <div>Image: {pod.image} ({pod.image_pull_policy})</div>
                <div>Volume: {pod.volume_mode}</div>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {pod.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] text-slate-700"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 1b. Cluster API Deployed on BOTH EPH Node OS & Target OS */}
      {Array.isArray(topology.cluster_api_os_targets) && topology.cluster_api_os_targets.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? 'Metal3 Cluster API 双 OS 落地部署（EPH Node OS + Target OS 均预置 kubeadm / kubelet）'
                  : 'Metal3 Cluster API Deployed to Both EPH Node OS & Target OS (Pre-baked kubeadm / kubelet)'}
              </span>
            </h3>
            <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-semibold">
              clusterctl init (EPH) → clusterctl init + move (Target OS)
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {topology.cluster_api_os_targets.map((tgt) => (
              <div key={tgt.os_target} className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{tgt.display_name}</span>
                  <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 font-mono text-[10px] font-semibold">
                    {tgt.os_target}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-[#00875A] bg-emerald-50/70 border border-emerald-200 rounded px-2.5 py-1.5">
                  {tgt.clusterctl_action}
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono text-slate-700">
                  <div className="bg-white border border-slate-200 rounded px-2 py-1 truncate" title={tgt.prebaked_kubeadm}>
                    kubeadm: {tgt.prebaked_kubeadm}
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1 truncate" title={tgt.prebaked_kubelet}>
                    kubelet: {tgt.prebaked_kubelet}
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1 truncate" title={tgt.prebaked_clusterctl}>
                    clusterctl: {tgt.prebaked_clusterctl}
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1 truncate" title={tgt.agent_pod}>
                    Pod: {tgt.agent_pod}
                  </div>
                </div>
                <div className="text-[10.5px] font-mono text-slate-500">
                  {isZh ? '离线配置:' : 'Config:'} {tgt.clusterctl_config} · {tgt.local_provider_repo}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. Air-Gapped CAPI / Metal3 (Zero GitHub) & Interactive Validator */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? '零 GitHub 离线 Metal3 / Cluster API 仓库 (Air-Gapped clusterctl)'
                  : 'Zero-GitHub Offline Metal3 / Cluster API Repository (Air-Gapped clusterctl)'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5 font-mono">
              {topology.airgap_capi.zero_github_policy}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-mono font-semibold">
            {isZh ? '拦截域名:' : 'Blocked:'} {topology.airgap_capi.blocked_domains.join(', ')}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-mono">
              <tr>
                <th className="px-3 py-2">CAPI / Metal3 Provider</th>
                <th className="px-3 py-2">{isZh ? '版本' : 'Version'}</th>
                <th className="px-3 py-2">{isZh ? '本地离线清单源 (Zero GitHub)' : 'Local Offline Manifests (Zero GitHub)'}</th>
                <th className="px-3 py-2">{isZh ? '本地 OCI 镜像仓库' : 'Local OCI Registry'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {topology.airgap_capi.providers.map((p) => (
                <tr key={p.name} className="hover:bg-slate-50">
                  <td className="px-3 py-2 text-slate-900 font-semibold">{p.name}</td>
                  <td className="px-3 py-2 text-[#3B5F82]">{p.version}</td>
                  <td className="px-3 py-2 text-[#00875A]">{p.local_source}</td>
                  <td className="px-3 py-2 text-slate-700">{p.image_mirror}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Interactive Zero-GitHub Policy Validator */}
        <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900">
              {isZh
                ? 'Air-Gap CAPI 清单源安全校验器 (禁止 github.com / 公网源)'
                : 'Air-Gap CAPI Provider Policy Validator (Blocks github.com / Public Registries)'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void runAirgapValidation(
                    'https://github.com/metal3-io/cluster-api-provider-metal3/releases/download/v1.8.0/infrastructure-components.yaml',
                    'ghcr.io/metal3-io',
                  )
                }
                className="px-2.5 py-1 rounded bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-[11px] font-mono cursor-pointer"
              >
                {isZh ? '测试 GitHub 拦截' : 'Test GitHub Block'}
              </button>
              <button
                type="button"
                onClick={() =>
                  void runAirgapValidation(
                    'file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml',
                    'registry.metal3.local:5000',
                  )
                }
                className="px-2.5 py-1 rounded bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#00875A] text-[11px] font-mono cursor-pointer"
              >
                {isZh ? '验证本地离线源' : 'Verify Local file:// Repo'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
            <input
              type="text"
              value={providerUrlInput}
              onChange={(e) => setProviderUrlInput(e.target.value)}
              className="md:col-span-2 px-3 py-1.5 rounded bg-white border border-slate-300 text-slate-900 font-mono text-[11px] focus:outline-none focus:border-[#00A971]"
              placeholder="CAPI Provider URL"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={registryInput}
                onChange={(e) => setRegistryInput(e.target.value)}
                className="flex-1 px-3 py-1.5 rounded bg-white border border-slate-300 text-slate-900 font-mono text-[11px] focus:outline-none focus:border-[#00A971]"
                placeholder="OCI Mirror"
              />
              <button
                type="button"
                disabled={validating}
                onClick={() => void runAirgapValidation()}
                className="px-3 py-1.5 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-semibold whitespace-nowrap cursor-pointer"
              >
                {validating ? (isZh ? '校验中...' : 'Validating...') : isZh ? '校验' : 'Validate'}
              </button>
            </div>
          </div>

          {validationResult && (
            <div
              className={`p-2.5 rounded border text-[11px] font-mono flex items-start gap-2 ${
                validationResult.allowed
                  ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {validationResult.allowed ? (
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{validationResult.reason}</span>
            </div>
          )}
        </div>
      </div>

      {/* 3. Pre-baked OS Images (kubeadm / kubelet / kubectl / clusterctl / chronyd) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-[#00A971]" />
            <span>
              {isZh
                ? 'OS 镜像内置二进制基线（EPH-Live OS 与目标节点均预置 kubeadm / kubelet / kubectl / clusterctl / chronyd）'
                : 'Pre-Baked OS Binary Baseline (EPH-Live OS & Target OS Embed kubeadm / kubelet / kubectl / clusterctl / chronyd)'}
            </span>
          </h3>
          <span className="text-[11px] font-mono text-[#00875A] font-semibold">Runtime Package Pull: Disabled</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {topology.prebaked_os_images.map((img) => (
            <div key={img.id} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-900">{img.os_name}</span>
                <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[10px] font-mono text-sky-700 font-semibold">
                  {img.target_role}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {img.prebaked_binaries.map((bin) => (
                  <span
                    key={bin}
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700"
                  >
                    {bin}
                  </span>
                ))}
              </div>
              <div className="text-[10px] font-mono text-slate-500">
                Kernel: {img.kernel} · SHA256: {img.sha256.slice(0, 18)}...
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 4. chronyd NTP Hierarchy */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-600" />
            <span>
              {isZh
                ? '全节点 chronyd 时钟同步层级（Master/EPH 同步外部上游 NTP · Worker 同步 K8s Init 网络 Ironic IP）'
                : 'Fleet-Wide chronyd Time Hierarchy (Master/EPH Sync Upstream NTP · Workers Sync Ironic IP on K8s Init Net)'}
            </span>
          </h3>
          <span className="text-[11px] font-mono text-[#3B5F82] font-semibold">
            Ironic K8s Init NTP: {topology.chronyd_topology.ironic_k8s_init_ip}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-mono">
              <tr>
                <th className="px-3 py-2">{isZh ? '节点组 / OS' : 'Node Group / OS'}</th>
                <th className="px-3 py-2">{isZh ? '同步源 (Upstream)' : 'NTP Upstream'}</th>
                <th className="px-3 py-2">{isZh ? '网络平面' : 'Network Plane'}</th>
                <th className="px-3 py-2">{isZh ? 'chronyd 运行策略与授时模式' : 'chronyd Sync Policy'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {topology.chronyd_topology.rules.map((rule) => (
                <tr key={rule.node_group} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5">
                    <div className="font-mono font-bold text-slate-900">{rule.node_group}</div>
                    <div className="text-[10px] text-slate-500">{rule.os_type}</div>
                  </td>
                  <td className="px-3 py-2.5 font-mono">
                    <span
                      className={
                        rule.sync_mode === 'UPSTREAM_EXTERNAL_NTP' ? 'text-amber-700 font-semibold' : 'text-[#3B5F82] font-semibold'
                      }
                    >
                      {rule.upstream_servers.join(', ')}
                    </span>
                    <div className="text-[10px] text-[#00875A] mt-0.5">{rule.chronyd_status}</div>
                  </td>
                  <td className="px-3 py-2.5 text-[11px] text-slate-700">{rule.network_plane}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                      <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                        {isZh ? '模式:' : 'Mode:'} {rule.sync_mode}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A]">
                        makestep 1.0 3 · iburst · rtcsync
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. 4-Plane Network & Rook-Ceph Dual Storage Network */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Network className="w-4 h-4 text-[#00A971]" />
            <span>
              {isZh
                ? '四平面网络隔离架构：K8s Init + External/Data + Rook-Ceph 存储 Init & External'
                : '4-Plane Network Isolation: K8s Init + External/Data + Rook-Ceph Storage Init & External'}
            </span>
          </h3>
          <span className="text-[11px] font-mono text-slate-500">VLAN &amp; MTU Isolated Planes</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {topology.network_planes.map((plane) => (
            <div key={plane.id} className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                    <HardDrive className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>{isZh ? plane.name_zh : plane.name}</span>
                  </div>
                  <div className="text-[11px] font-mono text-[#3B5F82] mt-0.5">{isZh ? plane.name : plane.id}</div>
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono tabular-nums text-[#00875A] font-semibold shrink-0">
                  VLAN {plane.vlan_id} · MTU {plane.mtu}
                </span>
              </div>
              <div className="text-[11px] font-mono text-amber-700">
                CIDR: {plane.cidr} · {plane.interface_binding}
                {plane.ceph_network_key ? ` · Ceph: ${plane.ceph_network_key}` : ''}
              </div>
              <div className="text-[11px] text-slate-600 leading-relaxed">{plane.purpose}</div>
              <div className="text-[10px] font-mono text-slate-500">
                {isZh ? '服务节点/负载:' : 'Serves Pools:'} {plane.serves_pools.join(' · ')}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 6. Offline Control-Stack & Addon Operator Center (deploy/offline/addons/*) */}
      <div
        data-testid="offline-addons-panel"
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Boxes className="w-4 h-4 text-[#3B5F82]" />
              <span>
                {isZh
                  ? '离线控制栈与核心 Addon Operator 部署中心 (deploy/offline/addons/*)'
                  : 'Offline Control-Stack & Addon Operator Center (deploy/offline/addons/*)'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
              {addonsData
                ? `${addonsData.total_bundles} Vendored Bundles · ${addonsData.total_yaml_files} YAML Manifests (SHA-256 Verified)`
                : 'Loading deploy/offline/addons/* ...'}
            </p>
          </div>
          <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-semibold">
            target.control_stack.apply
          </span>
        </div>

        {addonFeedback && (
          <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[#00875A] text-xs font-mono flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{addonFeedback}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {(addonsData?.addons || []).map((addon: any) => (
            <div
              key={addon.id}
              data-testid={`offline-addon-card-${addon.id}`}
              className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900">{isZh ? addon.title_zh : addon.title}</div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    ns: {addon.target_namespace} · {addon.yaml_count} YAML · {(addon.total_bytes / 1024).toFixed(0)} KB
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border shrink-0 ${
                    addon.status === 'RECONCILED'
                      ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                      : addon.status === 'DRY_RUN_VERIFIED'
                        ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                        : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  {addon.status}
                </span>
              </div>
              <div className="text-[11px] text-slate-600 line-clamp-2">{addon.readme_summary}</div>
              <div className="flex flex-wrap gap-1">
                {(addon.files || []).slice(0, 4).map((f: any) => (
                  <button
                    key={f.name}
                    type="button"
                    onClick={() => setAddonPreviewModal({ title: f.rel_path, yaml: f.preview })}
                    className="px-1.5 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-mono text-[#3B5F82] flex items-center gap-1 cursor-pointer"
                  >
                    <Eye className="w-2.5 h-2.5" />
                    <span>{f.name}</span>
                  </button>
                ))}
                {(addon.files || []).length > 4 && (
                  <span className="px-1.5 py-0.5 text-[10px] font-mono text-slate-500">
                    +{addon.files.length - 4} more
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={addonBusy !== null}
                  onClick={() => void handleApplyOfflineAddon(addon.id, 'dry-run')}
                  className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold cursor-pointer"
                >
                  Dry-Run
                </button>
                <button
                  type="button"
                  disabled={addonBusy !== null}
                  onClick={() => void handleApplyOfflineAddon(addon.id, 'apply')}
                  className="px-3 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-semibold cursor-pointer"
                >
                  {isZh ? '离线应用 (Apply)' : 'Apply Offline'}
                </button>
              </div>
            </div>
          ))}
        </div>

        {addonPreviewModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
            <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl p-5 shadow-2xl space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-xs font-mono font-bold text-slate-900">{addonPreviewModal.title}</span>
                <button
                  type="button"
                  onClick={() => setAddonPreviewModal(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 rounded-lg bg-[#14171C] text-slate-200 font-mono text-[11px] whitespace-pre-wrap max-h-80 overflow-y-auto">
                {addonPreviewModal.yaml}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
