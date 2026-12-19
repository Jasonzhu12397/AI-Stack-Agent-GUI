import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Layers, Lock, Network, RefreshCw, ShieldCheck, Waypoints, Zap } from 'lucide-react';
import { getActiveActorHeader, getAuthSessionToken } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';
import { SwitchFabricPanel } from './metal3/SwitchFabricPanel';

interface FabricConstants {
  underlay_cidr: string;
  loopback_cidr: string;
  underlay_prefix: number;
  loopback_prefix: number;
  ibgp_mode: string;
  editable: boolean;
  routing_domains: string[];
}

const DOMAIN_META: Record<string, { zh: string; en: string; ownerZh: string; ownerEn: string; peerZh: string; peerEn: string }> = {
  switch_fabric_ibgp: {
    zh: '交换机 Fabric iBGP', en: 'Switch Fabric iBGP',
    ownerZh: '设备接入后自动组成 iBGP 局域网；Spine 作 RR，Leaf / Border Leaf 作 Client', ownerEn: 'Devices auto-form an iBGP fabric on onboarding; spine RR, leaf/border clients',
    peerZh: '邻居固定使用 Loopback /32，独立 Fabric ASN', peerEn: 'Loopback /32 neighbors, dedicated fabric ASN',
  },
  fabric_ibgp: {
    zh: 'Fabric iBGP', en: 'Fabric iBGP',
    ownerZh: 'Spine 作 Route Reflector，Leaf / Border Leaf 作 RR Client', ownerEn: 'Spine route reflectors, Leaf / Border Leaf RR clients',
    peerZh: '必须使用 Loopback /32 作为邻居', peerEn: 'Neighbors must use Loopback /32',
  },
  calico_ibgp: {
    zh: 'Calico iBGP', en: 'Calico iBGP',
    ownerZh: 'Kubernetes Control Plane 与全部 Worker 节点', ownerEn: 'All control-plane and worker nodes',
    peerZh: '独立 ASN，与交换机 Fabric 隔离', peerEn: 'Dedicated ASN, isolated from switch fabric',
  },
  workload_ebgp: {
    zh: 'Workload eBGP', en: 'Workload eBGP',
    ownerZh: 'MetalLB / FRR-K8s Worker，仅对接 Border Leaf', ownerEn: 'MetalLB / FRR-K8s workers to Border Leaf only',
    peerZh: '独立 Peer 与地址池', peerEn: 'Independent peers and address pools',
  },
  customer_edge_ebgp: {
    zh: 'Customer / DC Edge eBGP', en: 'Customer / DC Edge eBGP',
    ownerZh: '只配置在 Border Leaf', ownerEn: 'Border Leaf only',
    peerZh: 'prefix-list 限制，禁止与其它域复用 ASN', peerEn: 'Prefix-list bounded, no shared ASN',
  },
  tenant_cni: {
    zh: '租户 CNI', en: 'Tenant CNI',
    ownerZh: '租户集群内部数据面，不属于交换机 Fabric', ownerEn: 'Tenant cluster data plane, outside the switch fabric',
    peerZh: '由集群 CNI 自行管理，禁止与 Fabric 域复用 ASN', peerEn: 'Managed by the cluster CNI, ASN never shared with fabric domains',
  },
};

export const NetworkFabricCenterView: React.FC = () => {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const [constants, setConstants] = useState<FabricConstants | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [deviceDraft, setDeviceDraft] = useState(JSON.stringify([
    { id: 'spine-1', role: 'spine', vendor: 'h3c' },
    { id: 'leaf-1', role: 'leaf', vendor: 'huawei' },
    { id: 'border-leaf-1', role: 'border_leaf', vendor: 'zte' },
  ], null, 2));
  const [fabricASN, setFabricASN] = useState('65001');
  const [onboardResult, setOnboardResult] = useState<any>(null);
  const [onboardError, setOnboardError] = useState('');
  const [onboarding, setOnboarding] = useState(false);
  const [applyResults, setApplyResults] = useState<any[]>([]);
  const [l2Draft, setL2Draft] = useState(JSON.stringify([
    {
      id: 'leaf-1', role: 'leaf', vendor: 'huawei', loopback_ip: '10.255.0.2', host: '10.20.0.2',
      ports: [
        { name: 'Ethernet1', mode: 'access', vlan: 100 },
        { name: 'Ethernet2', mode: 'trunk', vlans: [100, 200] },
      ],
    },
    {
      id: 'spine-1', role: 'spine', vendor: 'h3c', loopback_ip: '10.255.0.3', host: '10.20.0.1',
      ports: [
        { name: 'Ethernet1', mode: 'trunk', vlans: [100, 200] },
      ],
    },
    {
      id: 'zt-leaf-1', role: 'leaf', vendor: 'zte', loopback_ip: '10.255.0.4', host: '10.20.0.3',
      ports: [
        { name: 'Ethernet1', mode: 'access', vlan: 200 },
      ],
    },
  ], null, 2));
  const [l2VLANs, setL2VLANs] = useState(JSON.stringify([
    { id: 100, name: 'pxe', vni: 10100, flood_vteps: ['10.255.0.2', '10.255.0.3'] },
    { id: 200, name: 'workload', vni: 10200, flood_vteps: ['10.255.0.2', '10.255.0.3'] },
  ], null, 2));
  const [l2Result, setL2Result] = useState<any>(null);
  const [l2ApplyResults, setL2ApplyResults] = useState<any[]>([]);
  const [l2Error, setL2Error] = useState('');
  const [l2Applying, setL2Applying] = useState(false);
  const [desiredRecords, setDesiredRecords] = useState<any[]>([]);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResults, setReconcileResults] = useState<any[]>([]);
  const [reconcileError, setReconcileError] = useState('');

  const safeJsonFetch = async (url: string, options?: RequestInit) => {
    try {
      const token = getAuthSessionToken();
      const actorId = getActiveActorHeader();
      const authHeaders: Record<string, string> = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!token && actorId ? { 'X-Actor-ID': actorId } : {}),
      };
      const res = await fetch(url, {
        ...options,
        headers: { ...authHeaders, ...(options?.headers as Record<string, string> | undefined) },
      });
      const text = await res.text();
      if (!text.trim()) return { ok: res.ok, status: res.status, data: null };
      try {
        return { ok: res.ok, status: res.status, ...JSON.parse(text) };
      } catch {
        return { ok: false, status: res.status, error: text };
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Network error' };
    }
  };

  const loadDesired = async () => {
    const res = await safeJsonFetch('/api/v1/metal3/fabric/desired-configs');
    if (!res.ok) throw new Error(res?.error?.message || res?.error || `HTTP ${res.status}`);
    const records = Array.isArray(res.data) ? res.data : (res.data?.records || []);
    setDesiredRecords(records);
  };

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await safeJsonFetch('/api/v1/metal3/fabric/constants');
      if (!res.ok) throw new Error(res?.error?.message || res?.error || `HTTP ${res.status}`);
      setConstants(res.data);
      await loadDesired();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  const reconcileFabric = async () => {
    setReconciling(true);
    setReconcileError('');
    setReconcileResults([]);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/fabric/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (Array.isArray(res.data)) setReconcileResults(res.data);
      await loadDesired();
      const failed = Number(res.failed || 0);
      if (!res.ok || failed > 0) {
        throw new Error(res?.error?.message || res?.error || `${failed} device(s) failed to reconcile`);
      }
    } catch (e: any) {
      setReconcileError(e?.message || String(e));
    } finally {
      setReconciling(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const domains = constants?.routing_domains || Object.keys(DOMAIN_META);

  const onboardDevices = async () => {
    setOnboarding(true);
    setOnboardError('');
    setOnboardResult(null);
    setApplyResults([]);
    try {
      const devices = JSON.parse(deviceDraft);
      const res = await safeJsonFetch('/api/v1/metal3/fabric/ibgp/onboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fabric_asn: Number(fabricASN),
          devices,
          auto_apply: true,
          verify: true,
          rollback_on_failure: true,
          apply_devices: devices,
        }),
      });
      if (res.data) setOnboardResult(res.data);
      if (Array.isArray(res.apply_results)) setApplyResults(res.apply_results);
      const failed = Number(res.failed || 0);
      if (!res.ok || failed > 0) {
        throw new Error(res?.error?.message || res?.error || `${failed} switch(es) failed to apply`);
      }
    } catch (e: any) {
      setOnboardError(e?.message || String(e));
    } finally {
      setOnboarding(false);
    }
  };

  const applyL2Fabric = async () => {
    setL2Applying(true);
    setL2Error('');
    setL2Result(null);
    setL2ApplyResults([]);
    try {
      const devices = JSON.parse(l2Draft);
      const vlans = JSON.parse(l2VLANs);
      const res = await safeJsonFetch('/api/v1/metal3/fabric/l2/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vlans,
          devices,
          dry_run: false,
          verify: true,
          rollback_on_failure: true,
        }),
      });
      if (res.data) setL2Result(res.data);
      if (Array.isArray(res.apply_results)) setL2ApplyResults(res.apply_results);
      if (res.ok) await loadDesired();
      const failed = Number(res.failed || 0);
      if (!res.ok || failed > 0) {
        throw new Error(res?.error?.message || res?.error || `${failed} switch(es) failed to apply L2`);
      }
    } catch (e: any) {
      setL2Error(e?.message || String(e));
    } finally {
      setL2Applying(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-[#2563EB] uppercase tracking-wider">
              <Network className="w-4 h-4" />
              Network Fabric Manage
            </div>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">
              {zh ? '网络 Fabric 管理中心' : 'Network Fabric Management Center'}
            </h1>
            <p className="mt-1 text-sm text-slate-600 max-w-3xl">
              {zh
                ? 'L3/BGP 只下发到 Border Leaf；Spine 与 Leaf 保持纯 L2，只配置 VLAN、VXLAN 与 VNI，不再被误下发 router bgp。产品保留地址不可修改。'
                : 'L3/BGP is rendered on border leaves only. Spine and leaf stay Layer-2 with VLAN, VXLAN and VNI config and are never given router bgp. Reserved addresses are read-only.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {zh ? '刷新' : 'Refresh'}
          </button>
        </header>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertTriangle className="w-4 h-4 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Waypoints className="w-4 h-4 text-[#2563EB]" />
                {zh ? 'Switch Underlay' : 'Switch Underlay'}
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                <Lock className="w-3 h-3" /> {zh ? '产品保留 · 只读' : 'Reserved · Read-only'}
              </span>
            </div>
            <div className="mt-3 font-mono text-2xl font-bold text-slate-900">{constants?.underlay_cidr || '10.254.0.0/16'}</div>
            <p className="mt-2 text-xs text-slate-600">
              {zh
                ? `Spine、Leaf、Border Leaf 三层互联；每条点对点链路固定 ${constants?.underlay_prefix ?? 31} 位掩码，地址重复或越界直接拒绝。`
                : `Spine / Leaf / Border Leaf L3 interconnect; each point-to-point link uses /${constants?.underlay_prefix ?? 31}. Duplicates or out-of-range addresses are rejected.`}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-[#2563EB]" />
                {zh ? 'Switch Loopback' : 'Switch Loopback'}
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                <Lock className="w-3 h-3" /> {zh ? '产品保留 · 只读' : 'Reserved · Read-only'}
              </span>
            </div>
            <div className="mt-3 font-mono text-2xl font-bold text-slate-900">{constants?.loopback_cidr || '10.255.0.0/16'}</div>
            <p className="mt-2 text-xs text-slate-600">
              {zh
                ? `每台交换机唯一 ${constants?.loopback_prefix ?? 32} 地址，作为 Fabric iBGP 邻居；iBGP 禁止使用物理链路地址。`
                : `One /${constants?.loopback_prefix ?? 32} per switch, used as the fabric iBGP neighbor; physical link addresses are forbidden for iBGP.`}
            </p>
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Layers className="w-4 h-4 text-[#2563EB]" />
              {zh ? '五个独立路由域' : 'Five Isolated Routing Domains'}
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <CheckCircle2 className="w-3 h-3" />
              {zh ? 'L3 仅 Border Leaf / L2 Spine+Leaf VXLAN' : 'L3 border leaves only / L2 spine+leaf VXLAN'}
            </span>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {domains.map((key) => {
              const meta = DOMAIN_META[key] || { zh: key, en: key, ownerZh: '', ownerEn: '', peerZh: '', peerEn: '' };
              return (
                <div key={key} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900">{zh ? meta.zh : meta.en}</span>
                    <span className="font-mono text-[10px] text-slate-400">{key}</span>
                  </div>
                  <div className="mt-2 text-xs text-slate-600">{zh ? meta.ownerZh : meta.ownerEn}</div>
                  {(meta.peerZh || meta.peerEn) && (
                    <div className="mt-2 rounded-md bg-slate-50 px-2 py-1.5 text-[11px] text-slate-500">
                      {zh ? meta.peerZh : meta.peerEn}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {zh
              ? 'ASN、Peer、路由策略与地址池按域独立登记；跨域复用会触发 FABRIC_ASN_MIXED_ACROSS_DOMAINS 并阻断下发。'
              : 'ASN, peers, policies and pools are registered per domain; cross-domain reuse raises FABRIC_ASN_MIXED_ACROSS_DOMAINS and blocks rollout.'}
          </p>
        </section>

        <section className="rounded-xl border border-[#BFDBFE] bg-blue-50/60 p-5">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#2563EB]" />
            <h2 className="text-sm font-semibold text-slate-900">
              {zh ? 'Border Leaf L3 / Spine+Leaf L2 角色隔离' : 'Border Leaf L3 / Spine+Leaf L2 role split'}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {zh
              ? 'Border Leaf 获得 L3/BGP 与 Loopback；Spine/Leaf 不会收到 BGP 配置，它们只通过下方 VLAN/L2 面板下发 VLAN、VXLAN 和 VNI。所有设备配置仍写入同一份期望状态并回读校验。'
              : 'Border leaves receive L3/BGP and loopbacks. Spine/leaf never receive BGP; they are configured only from the VLAN/L2 panel below with VLAN, VXLAN and VNI. All devices still share one desired state and verified read-back.'}
          </p>
          <div className="mt-3 grid gap-2 text-[11px] text-slate-600 md:grid-cols-4">
            {(zh ? ['① 设备接入上报 ID / 角色', '② 自动分配 /32 Loopback 与独立 ASN', '③ 生成并推送 Spine RR / Client 配置', '④ 读回邻居与路由，失败即回滚'] : ['1. Device reports ID / role', '2. Auto /32 loopback + ASN', '3. Render & push RR/client config', '4. Read back peers; rollback on failure']).map((step) => (
              <div key={step} className="rounded-md border border-blue-100 bg-white px-2.5 py-2">{step}</div>
            ))}
          </div>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <div>
              <label className="text-[11px] font-medium text-slate-700">{zh ? '接入设备清单（JSON）' : 'Onboarded devices (JSON)'}</label>
              <textarea
                value={deviceDraft}
                onChange={(e) => setDeviceDraft(e.target.value)}
                spellCheck={false}
                className="mt-1 h-36 w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-[11px] text-slate-800 outline-none focus:border-[#2563EB]"
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="text-[11px] font-medium text-slate-700">{zh ? 'Fabric 独立 ASN' : 'Fabric ASN'}</label>
                <input
                  value={fabricASN}
                  onChange={(e) => setFabricASN(e.target.value.replace(/[^0-9]/g, ''))}
                  className="w-28 rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-800 outline-none focus:border-[#2563EB]"
                />
                <button
                  type="button"
                  onClick={() => void onboardDevices()}
                  disabled={onboarding}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                >
                  {onboarding ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                  {zh ? '生成并下发 iBGP' : 'Render & apply iBGP'}
                </button>
              </div>
              {onboardError && <div className="mt-2 text-[11px] text-red-600">{onboardError}</div>}
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-slate-700">{zh ? '下发配置预览' : 'Generated configuration'}</label>
                {onboardResult && (
                  <span className="text-[10px] text-slate-500">
                    ASN {onboardResult.fabric_asn} · {onboardResult.ibgp_mode} · {onboardResult.devices?.length || 0} {zh ? '台设备' : 'devices'}
                  </span>
                )}
              </div>
              <pre className="mt-1 h-56 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-2 font-mono text-[10px] leading-4 text-slate-100">
{onboardResult
  ? Object.entries(onboardResult.configs || {}).map(([id, cfg]) => `# ${id}\n${cfg}`).join('\n')
  : (zh ? '设备接入后在此显示自动生成的 Loopback、ASN 与 RR/Client 邻居。' : 'Loopbacks, ASN and RR/client peers appear here after onboarding.')}
              </pre>
              {applyResults.length > 0 && (
                <div className="mt-2 space-y-1">
                  {applyResults.map((item) => (
                    <div key={item.device_id} className="flex items-center justify-between rounded border border-slate-200 px-2 py-1 text-[11px]">
                      <span className="font-mono text-slate-700">{item.device_id}</span>
                      <span className={item.status === 'APPLIED' || item.status === 'VERIFIED' ? 'text-emerald-600' : item.status === 'ROLLED_BACK' ? 'text-amber-600' : item.status === 'FAILED' || item.status === 'VERIFY_FAILED' || item.status === 'ROLLBACK_FAILED' ? 'text-red-600' : 'text-amber-600'}>
                        {item.status}{item.error ? `: ${item.error}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-[#BFDBFE] bg-blue-50/60 p-5">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#2563EB]" />
            <h2 className="text-sm font-semibold text-slate-900">
              {zh ? 'VLAN / L2 Fabric（与 CLI 共用同一期望状态）' : 'VLAN / L2 Fabric (same desired state as CLI)'}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {zh
              ? '按端口配置 access / trunk VLAN；提交后写入数据库并 SSH 下发、回读校验，失败自动回滚。iBGP 与 L2 合并为同一条设备期望配置，不会互相覆盖。支持 Arista/Cisco、华为 VRP、H3C Comware、中兴 ZXR10，按每台设备的 vendor 字段生成对应语法。'
              : 'Configure access/trunk VLANs per port; submit writes the desired state, pushes over SSH and verifies read-back, rolling back on failure. iBGP and L2 are merged into one device desired config. Arista/Cisco, Huawei VRP, H3C Comware and ZTE ZXR10 syntax is selected by each device vendor field.'}
          </p>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <div>
              <label className="text-[11px] font-medium text-slate-700">{zh ? 'VLAN 定义（JSON）' : 'VLAN definitions (JSON)'}</label>
              <textarea
                value={l2VLANs}
                onChange={(e) => setL2VLANs(e.target.value)}
                spellCheck={false}
                className="mt-1 h-24 w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-[11px] text-slate-800 outline-none focus:border-[#2563EB]"
              />
              <label className="mt-2 block text-[11px] font-medium text-slate-700">{zh ? '交换机与端口（JSON）' : 'Switches and ports (JSON)'}</label>
              <textarea
                value={l2Draft}
                onChange={(e) => setL2Draft(e.target.value)}
                spellCheck={false}
                className="mt-1 h-40 w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-[11px] text-slate-800 outline-none focus:border-[#2563EB]"
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void applyL2Fabric()}
                  disabled={l2Applying}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                >
                  {l2Applying ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                  {zh ? '生成并下发 VLAN/L2' : 'Render & apply VLAN/L2'}
                </button>
                {l2Result && (
                  <span className="text-[10px] text-slate-500">
                    VLANs {Array.isArray(l2Result.vlans) ? l2Result.vlans.join(', ') : ''}
                  </span>
                )}
              </div>
              {l2Error && <div className="mt-2 text-[11px] text-red-600">{l2Error}</div>}
            </div>
            <div>
              <label className="text-[11px] font-medium text-slate-700">{zh ? 'L2 配置预览' : 'L2 configuration preview'}</label>
              <pre className="mt-1 h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-2 font-mono text-[10px] leading-4 text-slate-100">
{l2Result
  ? Object.entries(l2Result.configs || {}).map(([id, cfg]) => `# ${id}\n${cfg}`).join('\n')
  : (zh ? '提交后在此显示 VLAN、access 与 trunk 配置。' : 'VLAN, access and trunk config appear here after submit.')}
              </pre>
              {l2ApplyResults.length > 0 && (
                <div className="mt-2 space-y-1">
                  {l2ApplyResults.map((item) => (
                    <div key={item.device_id} className="flex items-center justify-between rounded border border-slate-200 px-2 py-1 text-[11px]">
                      <span className="font-mono text-slate-700">{item.device_id}</span>
                      <span className={item.status === 'APPLIED' || item.status === 'VERIFIED' ? 'text-emerald-600' : item.status === 'ROLLED_BACK' ? 'text-amber-600' : item.status === 'FAILED' || item.status === 'VERIFY_FAILED' || item.status === 'ROLLBACK_FAILED' ? 'text-red-600' : 'text-amber-600'}>
                        {item.status}{item.error ? `: ${item.error}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {zh ? '期望配置与主动对账' : 'Desired state and active reconciliation'}
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                {zh
                  ? '数据库中的期望配置是唯一事实源；交换机实际配置不一致时，对账会重新下发期望配置并回读确认。'
                  : 'The desired config in the database is the source of truth; when the switch drifts, reconciliation re-pushes and re-verifies it.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void reconcileFabric()}
              disabled={reconciling}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB] bg-white px-3 py-1.5 text-xs font-medium text-[#2563EB] disabled:opacity-60"
            >
              {reconciling ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {zh ? '立即对账' : 'Reconcile now'}
            </button>
          </div>
          <div className="mt-3 space-y-1">
            {desiredRecords.length === 0 && (
              <div className="text-[11px] text-slate-500">{zh ? '暂无期望配置。' : 'No desired configs yet.'}</div>
            )}
            {desiredRecords.map((record) => (
              <div key={record.device_id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1 text-[11px]">
                <span className="font-mono text-slate-700">{record.device_id}</span>
                <span className="text-slate-500">{record.last_reconcile_status || 'NOT_RECONCILED'}{record.last_reconciled_at ? ` @ ${record.last_reconciled_at}` : ''}</span>
              </div>
            ))}
          </div>
          {reconcileResults.length > 0 && (
            <div className="mt-2 space-y-1">
              {reconcileResults.map((item) => (
                <div key={`${item.device_id}-${item.status}`} className="flex items-center justify-between rounded border border-slate-200 px-2 py-1 text-[11px]">
                  <span className="font-mono text-slate-700">{item.device_id}</span>
                  <span className={item.status === 'IN_SYNC' || item.status === 'SYNCED' ? 'text-emerald-600' : item.status === 'DRIFT_DETECTED' || item.status === 'LEASE_HELD' ? 'text-amber-600' : 'text-red-600'}>
                    {item.status}{item.error ? `: ${item.error}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          {reconcileError && <div className="mt-2 text-[11px] text-red-600">{reconcileError}</div>}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          <div className="px-4 pt-4">
            <h2 className="text-sm font-semibold text-slate-900">
              {zh ? 'Fabric 拓扑与部署' : 'Fabric Topology & Deployment'}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {zh
                ? '基于上述固定地址与路由域生成 FRR / Calico 配置，按设备与任务推进部署状态机。'
                : 'Render FRR / Calico from the fixed plan, then drive per-device deployment tasks.'}
            </p>
          </div>
          <div className="p-4">
            <SwitchFabricPanel language={zh ? 'zh' : 'en'} safeJsonFetch={safeJsonFetch} />
          </div>
        </section>
      </div>
    </div>
  );
};
