/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  Bot,
  Clock,
  HardDrive,
  Network,
  ShieldAlert,
  ShieldCheck,
  PackageCheck,
} from 'lucide-react';
import type { AirgapChronydCephTopology } from '../../domain/metal3';

interface AirgapAgentCephSectionProps {
  language: 'zh' | 'en';
  topology: AirgapChronydCephTopology | null;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
}

export const AirgapAgentCephSection: React.FC<AirgapAgentCephSectionProps> = ({
  language,
  topology,
  safeJsonFetch,
}) => {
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
          reason: res?.error?.message || res?.data?.reason || 'Air-gap validation failed',
        });
      }
    } finally {
      setValidating(false);
    }
  };

  if (!topology) {
    return (
      <div className="p-6 rounded-xl bg-white border border-slate-200 text-xs text-slate-500 font-mono">
        Loading Air-Gap / AI Agent Pods / chronyd / Rook-Ceph topology...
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
              {language === 'zh'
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

      {/* 2. Air-Gapped CAPI / Metal3 (Zero GitHub) & Interactive Validator */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#00A971]" />
              <span>零 GitHub 离线 Metal3 / Cluster API 仓库 (Air-Gapped clusterctl)</span>
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5 font-mono">
              {topology.airgap_capi.zero_github_policy}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-mono font-semibold">
            Blocked: {topology.airgap_capi.blocked_domains.join(', ')}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-mono">
              <tr>
                <th className="px-3 py-2">CAPI / Metal3 Provider</th>
                <th className="px-3 py-2">版本</th>
                <th className="px-3 py-2">本地离线清单源 (Zero GitHub)</th>
                <th className="px-3 py-2">本地 OCI 镜像仓库</th>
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
            <span className="text-xs font-semibold text-slate-900">Air-Gap CAPI 清单源安全校验器 (禁止 github.com / 公网源)</span>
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
                测试 GitHub 拦截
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
                验证本地离线源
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
                {validating ? '校验中...' : '校验'}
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

      {/* 3. Pre-baked OS Images (kubeadm / kubelet / chronyd) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-[#00A971]" />
            <span>OS 镜像内置二进制基线（EPH-Live OS 与目标节点均预置 kubeadm / kubelet / chronyd）</span>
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

      {/* 4. chronyd NTP Hierarchy (Structured Parameter Summary, No <pre> Code Block) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-600" />
            <span>全节点 chronyd 时钟同步层级（Master/EPH 同步外部上游 NTP · Worker 同步 K8s Init 网络 Ironic IP）</span>
          </h3>
          <span className="text-[11px] font-mono text-[#3B5F82] font-semibold">
            Ironic K8s Init NTP: {topology.chronyd_topology.ironic_k8s_init_ip}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-mono">
              <tr>
                <th className="px-3 py-2">节点组 / OS</th>
                <th className="px-3 py-2">同步源 (Upstream)</th>
                <th className="px-3 py-2">网络平面</th>
                <th className="px-3 py-2">chronyd 运行策略与授时模式</th>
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
                        模式: {rule.sync_mode}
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
            <span>四平面网络隔离架构：K8s Init + External/Data + Rook-Ceph 存储 Init &amp; External</span>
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
                    <span>{plane.name_zh}</span>
                  </div>
                  <div className="text-[11px] font-mono text-[#3B5F82] mt-0.5">{plane.name}</div>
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
                服务节点/负载: {plane.serves_pools.join(' · ')}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
