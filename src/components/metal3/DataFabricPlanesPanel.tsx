/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Network, Route, Server, Zap } from 'lucide-react';
import type { SiteNetworkLLD } from '../../domain/metal3';

interface DataFabricPlanesPanelProps {
  language: 'zh' | 'en';
  siteLldData: { active: SiteNetworkLLD } | null;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onUpdated: () => void;
}

const toList = (values?: string[]) => (values || []).join(', ');
const fromList = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export const DataFabricPlanesPanel: React.FC<DataFabricPlanesPanelProps> = ({
  language,
  siteLldData,
  safeJsonFetch,
  onUpdated,
}) => {
  const zh = language === 'zh';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const [dataIfaces, setDataIfaces] = useState('');
  const [dataPci, setDataPci] = useState('');

  const [dpdkEnabled, setDpdkEnabled] = useState(false);
  const [dpdkIfaces, setDpdkIfaces] = useState('');
  const [dpdkPci, setDpdkPci] = useState('');
  const [dpdkBridge, setDpdkBridge] = useState('br-dpdk');
  const [dpdkHugepages, setDpdkHugepages] = useState(4);
  const [dpdkCores, setDpdkCores] = useState('2-5');

  const [roceEnabled, setRoceEnabled] = useState(false);
  const [roceIfaces, setRoceIfaces] = useState('');
  const [rocePci, setRocePci] = useState('');

  useEffect(() => {
    const planes = siteLldData?.active?.planes;
    if (!planes) return;
    setDataIfaces(toList(planes.external_data?.interfaces));
    setDataPci(toList(planes.external_data?.pci_addresses));
    setDpdkEnabled(Boolean(planes.ovs_dpdk?.enabled) || Boolean(planes.ovs_dpdk?.interfaces?.length));
    setDpdkIfaces(toList(planes.ovs_dpdk?.interfaces));
    setDpdkPci(toList(planes.ovs_dpdk?.pci_addresses));
    setDpdkBridge(planes.ovs_dpdk?.ovs_dpdk?.bridge_name || 'br-dpdk');
    setDpdkHugepages(planes.ovs_dpdk?.ovs_dpdk?.hugepages_1g || 4);
    setDpdkCores(planes.ovs_dpdk?.ovs_dpdk?.cpu_cores || '2-5');
    setRoceEnabled(Boolean(planes.roce_v2?.enabled) || Boolean(planes.roce_v2?.interfaces?.length));
    setRoceIfaces(toList(planes.roce_v2?.interfaces));
    setRocePci(toList(planes.roce_v2?.pci_addresses));
  }, [siteLldData]);

  const save = async () => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const planes: Record<string, unknown> = {
        external_data: {
          enabled: true,
          interfaces: fromList(dataIfaces),
          pci_addresses: fromList(dataPci),
          driver_binding: 'kernel',
        },
        ovs_dpdk: dpdkEnabled
          ? {
              enabled: true,
              interfaces: fromList(dpdkIfaces),
              pci_addresses: fromList(dpdkPci),
              driver_binding: 'vfio-pci',
              service_interface: 'bond-data',
              ovs_dpdk: {
                bridge_name: dpdkBridge,
                hugepages_1g: dpdkHugepages,
                cpu_cores: dpdkCores,
              },
            }
          : { enabled: false, interfaces: [], pci_addresses: [] },
        roce_v2: roceEnabled
          ? {
              enabled: true,
              interfaces: fromList(roceIfaces),
              pci_addresses: fromList(rocePci),
              driver_binding: 'mlx5_core',
              rdma: { transport: 'RoCEv2', gid_index: 3, pfc_enabled: true, pfc_priority: 3, ecn_enabled: true },
            }
          : { enabled: false, interfaces: [], pci_addresses: [] },
      };
      await safeJsonFetch('/api/v1/metal3/network/lld/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planes }),
      });
      setSaved(true);
      onUpdated();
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
          <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-[#3B5F82]">
            <Network className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {zh ? '业务数据 / OVS-DPDK / RoCEv2 三平面' : 'Business Data / OVS-DPDK / RoCEv2 Planes'}
            </h3>
            <p className="text-xs text-slate-500">
              {zh
                ? '业务数据固定启用；DPDK 与 RoCE 各自独立可选，物理网卡互不复用。'
                : 'Business data always on; DPDK and RoCE are independently optional and never share NICs.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          {zh ? '保存三平面' : 'Save planes'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="break-all">{error}</span>
        </div>
      )}
      {saved && !error && (
        <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {zh ? '三平面已保存并通过校验。' : 'Planes saved and validated.'}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5" />
              {zh ? '普通业务数据平面' : 'Business data plane'}
            </span>
            <span className="text-[10px] text-slate-500 font-mono">bond-data</span>
          </div>
          <label className="block text-[11px] text-slate-600">
            {zh ? '物理网卡（逗号分隔）' : 'NIC names (comma separated)'}
            <input
              value={dataIfaces}
              onChange={(e) => setDataIfaces(e.target.value)}
              className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
            />
          </label>
          <label className="block text-[11px] text-slate-600">
            PCI BDF
            <input
              value={dataPci}
              onChange={(e) => setDataPci(e.target.value)}
              className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
            />
          </label>
          <p className="text-[10px] text-slate-500">
            {zh ? 'Linux / OVS 内核路径，不绑定 VFIO。' : 'Linux / OVS kernel path; no VFIO binding.'}
          </p>
        </div>

        <div className="border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" />
              OVS-DPDK
            </span>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
              <input type="checkbox" checked={dpdkEnabled} onChange={(e) => setDpdkEnabled(e.target.checked)} />
              {zh ? '启用' : 'Enable'}
            </label>
          </div>
          {dpdkEnabled ? (
            <>
              <label className="block text-[11px] text-slate-600">
                DPDK 网卡（bond-dpdk）
                <input
                  value={dpdkIfaces}
                  onChange={(e) => setDpdkIfaces(e.target.value)}
                  className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                />
              </label>
              <label className="block text-[11px] text-slate-600">
                PCI BDF（vfio-pci）
                <input
                  value={dpdkPci}
                  onChange={(e) => setDpdkPci(e.target.value)}
                  className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                />
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="block text-[11px] text-slate-600">
                  Bridge
                  <input
                    value={dpdkBridge}
                    onChange={(e) => setDpdkBridge(e.target.value)}
                    className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                  />
                </label>
                <label className="block text-[11px] text-slate-600">
                  1G HugePages
                  <input
                    type="number"
                    min={1}
                    value={dpdkHugepages}
                    onChange={(e) => setDpdkHugepages(Number(e.target.value))}
                    className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                  />
                </label>
                <label className="block text-[11px] text-slate-600">
                  PMD CPU
                  <input
                    value={dpdkCores}
                    onChange={(e) => setDpdkCores(e.target.value)}
                    className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                  />
                </label>
              </div>
              <label className="block text-[11px] text-slate-600">
                service_interface（固定）
                <input
                  readOnly
                  value="bond-data"
                  className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono bg-slate-50 text-slate-500"
                />
              </label>
              <p className="text-[10px] text-slate-500">
                {zh ? '服务网卡复用普通业务网卡；DPDK 网卡不承载 K8s 服务流量。' : 'Services reuse bond-data; DPDK NICs never carry service traffic.'}
              </p>
            </>
          ) : (
            <p className="text-[11px] text-slate-500">{zh ? '未启用，不校验 VFIO / HugePages。' : 'Disabled; no VFIO or HugePages checks.'}</p>
          )}
        </div>

        <div className="border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Route className="w-3.5 h-3.5" />
              RoCEv2
            </span>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
              <input type="checkbox" checked={roceEnabled} onChange={(e) => setRoceEnabled(e.target.checked)} />
              {zh ? '启用' : 'Enable'}
            </label>
          </div>
          {roceEnabled ? (
            <>
              <label className="block text-[11px] text-slate-600">
                RoCE 网卡（bond-roce）
                <input
                  value={roceIfaces}
                  onChange={(e) => setRoceIfaces(e.target.value)}
                  className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                />
              </label>
              <label className="block text-[11px] text-slate-600">
                PCI BDF（mlx5_core）
                <input
                  value={rocePci}
                  onChange={(e) => setRocePci(e.target.value)}
                  className="mt-1 w-full border border-slate-200 rounded-md px-2 py-1.5 text-xs font-mono"
                />
              </label>
              <p className="text-[10px] text-slate-500">
                {zh ? '独立 RDMA 网卡，带 PFC/ECN，不与业务或 DPDK 网卡复用。' : 'Dedicated RDMA NIC with PFC/ECN; never shared with data or DPDK.'}
              </p>
            </>
          ) : (
            <p className="text-[11px] text-slate-500">{zh ? '未启用，不校验 RDMA / PFC / ECN。' : 'Disabled; no RDMA, PFC or ECN checks.'}</p>
          )}
        </div>
      </div>

      <p className="text-[10px] text-slate-500">
        {zh
          ? 'Ironic 装机网络不在这三个平面内：PXE 使用 eth0.101 VLAN 子接口 / pxe-br，不使用 bond-control。'
          : 'Ironic provisioning is outside these planes: PXE uses eth0.101 VLAN sub-interface / pxe-br, never bond-control.'}
      </p>
    </div>
  );
};
