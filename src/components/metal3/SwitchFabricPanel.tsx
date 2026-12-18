/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Lock, Network, Play, RefreshCw, Server } from 'lucide-react';

interface SwitchFabricPanelProps {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
}

interface FabricConstants {
  underlay_cidr: string;
  loopback_cidr: string;
  underlay_prefix: number;
  loopback_prefix: number;
  ibgp_mode: string;
  editable: boolean;
  routing_domains: string[];
}

interface FabricTopologyRecord {
  id: string;
  name: string;
  status: string;
  plan_hash: string;
  updated_at?: string;
}

interface FabricDeploymentRecord {
  id: string;
  status: string;
  plan_hash: string;
  tasks: Array<{ id: string; kind: string; target: string; status: string }>;
}

const SAMPLE_TOPOLOGY = {
  fabric_topology: {
    enabled: true,
    underlay_cidr: '10.254.0.0/16',
    loopback_cidr: '10.255.0.0/16',
    ibgp_mode: 'spine_route_reflector',
    devices: [
      { id: 'spine-1', role: 'spine', loopback: '10.255.0.1/32' },
      { id: 'leaf-1', role: 'leaf', loopback: '10.255.0.11/32' },
    ],
    links: [
      {
        id: 'spine-leaf-1',
        cidr: '10.254.0.0/31',
        endpoints: [
          { device_id: 'spine-1', ip: '10.254.0.0', interface: 'eth1' },
          { device_id: 'leaf-1', ip: '10.254.0.1', interface: 'eth1' },
        ],
      },
    ],
  },
  fabric_asn: 65001,
  device_asns: { 'spine-1': 65101, 'leaf-1': 65201 },
  vendors: { 'spine-1': 'frr', 'leaf-1': 'frr' },
  calico_bgp: null,
};

export const SwitchFabricPanel: React.FC<SwitchFabricPanelProps> = ({ language, safeJsonFetch }) => {
  const zh = language === 'zh';
  const [constants, setConstants] = useState<FabricConstants | null>(null);
  const [topologies, setTopologies] = useState<FabricTopologyRecord[]>([]);
  const [deployments, setDeployments] = useState<FabricDeploymentRecord[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [draft, setDraft] = useState(JSON.stringify(SAMPLE_TOPOLOGY, null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const [c, t] = await Promise.all([
        safeJsonFetch('/api/v1/metal3/fabric/constants'),
        safeJsonFetch('/api/v1/metal3/fabric/topologies'),
      ]);
      if (c?.data) setConstants(c.data);
      const list: FabricTopologyRecord[] = t?.data || [];
      setTopologies(list);
      if (list.length && !selected) setSelected(list[0].id);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadDeployments = async (topologyID: string) => {
    if (!topologyID) return;
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/fabric/topologies/${topologyID}/deployments`);
      setDeployments(res?.data || []);
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    void loadDeployments(selected);
  }, [selected]);

  const createTopology = async () => {
    setBusy(true);
    setError('');
    try {
      const parsed = JSON.parse(draft);
      const res = await safeJsonFetch('/api/v1/metal3/fabric/topologies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: parsed.name || `fabric-${Date.now()}`, request: parsed.request || parsed }),
      });
      const id = res?.data?.id;
      if (id) {
        setSelected(id);
        await load();
        await loadDeployments(id);
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const deploy = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await safeJsonFetch(`/api/v1/metal3/fabric/topologies/${selected}/deployments`, { method: 'POST' });
      await loadDeployments(selected);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
      <div className="flex items-center justify-between pb-4 border-b border-slate-100">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700">
            <Network className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {zh ? '交换机 Spine–Leaf Fabric 与 Calico iBGP' : 'Switch Spine-Leaf Fabric & Calico iBGP'}
            </h3>
            <p className="text-xs text-slate-500">
              {zh
                ? '固定 Underlay / Loopback 地址，五个路由域独立，部署前强校验。'
                : 'Fixed underlay/loopback ranges, five isolated routing domains, validated before deploy.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 flex items-center gap-2 hover:bg-slate-50"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          <span>{zh ? '刷新' : 'Refresh'}</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="break-all">{error}</span>
        </div>
      )}

      {constants && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: zh ? 'Underlay 网段' : 'Underlay CIDR', value: constants.underlay_cidr },
            { label: zh ? 'Loopback 网段' : 'Loopback CIDR', value: constants.loopback_cidr },
            { label: 'iBGP', value: constants.ibgp_mode },
            {
              label: zh ? '链路 / Loopback 掩码' : 'Link / Loopback prefix',
              value: `/${constants.underlay_prefix} · /${constants.loopback_prefix}`,
            },
          ].map((item) => (
            <div key={item.label} className="border border-slate-200 rounded-lg p-3 bg-slate-50/60">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <Lock className="w-3 h-3" />
                {item.label}
              </div>
              <div className="text-sm font-mono font-semibold text-slate-900 mt-1">{item.value}</div>
            </div>
          ))}
        </div>
      )}

      {constants && !constants.editable && (
        <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          {zh
            ? '这两个 CIDR 是产品保留地址，GUI 只读。冲突时请先在现网解决，系统不会自动换网段。'
            : 'Both CIDRs are product-reserved and read-only in the GUI. Resolve conflicts in the live network; the system never renumbers automatically.'}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <div className="space-y-3">
          <h4 className="text-xs font-bold text-slate-700">{zh ? '拓扑记录' : 'Topologies'}</h4>
          {topologies.length === 0 && (
            <div className="text-xs text-slate-500 border border-dashed border-slate-300 rounded-lg p-4 text-center">
              {zh ? '还没有拓扑。用右侧 JSON 创建第一个。' : 'No topology yet. Create one from the JSON editor.'}
            </div>
          )}
          {topologies.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelected(item.id)}
              className={`w-full text-left border rounded-lg p-3 transition ${
                selected === item.id ? 'border-[#00A971] bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5" />
                  {item.name}
                </span>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                  {item.status}
                </span>
              </div>
              <div className="text-[10px] font-mono text-slate-500 mt-1 truncate">{item.id} · {item.plan_hash?.slice(0, 12)}</div>
            </button>
          ))}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-700">{zh ? '部署任务' : 'Deployment tasks'}</h4>
            <button
              type="button"
              disabled={!selected || busy}
              onClick={() => void deploy()}
              className="px-3 py-1.5 rounded-lg bg-[#00A971] text-white text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {zh ? '生成部署' : 'Create deployment'}
            </button>
          </div>
          {deployments.length === 0 && (
            <div className="text-xs text-slate-500 border border-dashed border-slate-300 rounded-lg p-4 text-center">
              {zh ? '尚无部署记录。生成后所有任务需逐台审批执行。' : 'No deployments. Tasks require per-device approval.'}
            </div>
          )}
          {deployments.map((dep) => (
            <div key={dep.id} className="border border-slate-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-mono text-slate-600">{dep.id}</span>
                <span className="font-semibold text-slate-800 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  {dep.status}
                </span>
              </div>
              <div className="space-y-1">
                {dep.tasks?.map((task) => (
                  <div key={task.id} className="flex items-center justify-between text-[10px] text-slate-600">
                    <span className="font-mono">{task.id} · {task.kind} · {task.target}</span>
                    <span className="font-semibold">{task.status}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-bold text-slate-700">{zh ? '创建拓扑（JSON）' : 'Create topology (JSON)'}</h4>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          className="w-full h-64 font-mono text-[11px] leading-5 border border-slate-200 rounded-lg p-3 bg-slate-50 text-slate-800"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void createTopology()}
          className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold disabled:opacity-50"
        >
          {zh ? '校验并保存拓扑' : 'Validate & save topology'}
        </button>
      </div>
    </div>
  );
};
