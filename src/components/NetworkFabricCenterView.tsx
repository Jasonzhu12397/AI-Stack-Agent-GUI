import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Layers, Lock, Network, RefreshCw, ShieldCheck, Waypoints } from 'lucide-react';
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
  switch_underlay: {
    zh: '交换机 Underlay', en: 'Switch Underlay',
    ownerZh: 'Spine / Leaf / Border Leaf 三层互联，链路 /31', ownerEn: 'Spine / Leaf / Border Leaf L3 links, /31 per link',
    peerZh: '设备物理链路地址，不承载业务', peerEn: 'Device link addresses, no tenant traffic',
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
};

export const NetworkFabricCenterView: React.FC = () => {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const [constants, setConstants] = useState<FabricConstants | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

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

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await safeJsonFetch('/api/v1/metal3/fabric/constants');
      if (!res.ok) throw new Error(res?.error?.message || res?.error || `HTTP ${res.status}`);
      setConstants(res.data);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const domains = constants?.routing_domains || Object.keys(DOMAIN_META);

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
                ? '统一管理交换机 Underlay、Fabric iBGP、Calico iBGP、Workload eBGP 与 Customer Edge 五个独立路由域。产品保留地址不可在界面修改，冲突时直接阻断部署。'
                : 'Manage five isolated routing domains: switch underlay, fabric iBGP, Calico iBGP, workload eBGP and customer edge. Reserved addresses are read-only; conflicts block deployment.'}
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
              {zh ? 'iBGP 模式：Spine Route Reflector' : `iBGP: ${constants?.ibgp_mode || 'spine_route_reflector'}`}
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
