/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { ArrowUpCircle, RotateCcw, Layers, CheckCircle2, AlertTriangle } from 'lucide-react';

interface CniUpgradeRevisionPanelProps {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onRefreshFleet: () => Promise<void>;
}

export const CniUpgradeRevisionPanel: React.FC<CniUpgradeRevisionPanelProps> = ({
  language,
  safeJsonFetch,
  onRefreshFleet,
}) => {
  const isZh = language === 'zh';
  const [data, setData] = useState<any>(null);
  const [plugin, setPlugin] = useState<'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk'>('ovs');
  const [targetVersion, setTargetVersion] = useState<string>('1.13.0');
  const [reason, setReason] = useState<string>('Air-gapped CNI upgrade rollout with revision capture');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadRevisions = async () => {
    try {
      const res = await safeJsonFetch('/api/v1/metal3/network/cni-revisions');
      if (res?.data) {
        setData(res.data);
      }
    } catch (err) {
      console.error('Failed to load CNI revisions:', err);
    }
  };

  useEffect(() => {
    void loadRevisions();
  }, []);

  const handleUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('upgrade');
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/network/cni-upgrade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plugin,
          target_version: targetVersion.trim(),
          target_namespace: 'kube-system',
          execution_mode: 'execute',
          reason,
        }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'CNI upgrade failed');
      }
      if (res.data?.revisions) setData(res.data.revisions);
      setNotice({
        type: 'success',
        message: isZh
          ? `已升级 ${plugin} 至 ${targetVersion.trim()} 并固化 ConfigMap 版本快照 ${res.data?.captured_revision?.revision}`
          : `Upgraded ${plugin} to ${targetVersion.trim()} & captured revision ${res.data?.captured_revision?.revision}`,
      });
      await onRefreshFleet();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || 'CNI upgrade rejected' });
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async (revPlugin?: 'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk', revId?: string) => {
    const targetPlugin = revPlugin || plugin;
    setBusy(`rollback-${revId || targetPlugin}`);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/network/cni-rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plugin: targetPlugin,
          revision: revId,
          target_namespace: 'kube-system',
          execution_mode: 'execute',
          reason: `Rollback ${targetPlugin} via captured ConfigMap revision`,
        }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'CNI rollback failed');
      }
      if (res.data?.revisions) setData(res.data.revisions);
      setNotice({
        type: 'success',
        message: isZh
          ? `已将 ${targetPlugin} 安全回滚至历史版本 ${res.data?.restored_version}`
          : `Rolled back ${targetPlugin} to ${res.data?.restored_version}`,
      });
      await onRefreshFleet();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || 'CNI rollback failed' });
    } finally {
      setBusy(null);
    }
  };

  const activeVersions = data?.active_versions || {};
  const revisions = data?.revisions || [];

  return (
    <div
      data-testid="cni-upgrade-panel"
      className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-bold">
              target.network.upgrade · target.network.rollback
            </span>
          </div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#00A971]" />
            <span>
              {isZh
                ? 'Multi-CNI 插件安全升级与 ConfigMap 快照回滚 (Calico / Multus / Kube-OVN / SR-IOV / DPDK)'
                : 'Multi-CNI Plugin Upgrade & ConfigMap Revision Rollback'}
            </span>
          </h3>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
          {Object.entries(activeVersions).map(([k, v]) => (
            <span key={k} className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700">
              {k}: <strong className="text-[#00875A]">{String(v)}</strong>
            </span>
          ))}
        </div>
      </div>

      {notice && (
        <div
          className={`p-2.5 rounded-lg border text-xs font-mono flex items-center gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.message}</span>
        </div>
      )}

      <form onSubmit={handleUpgrade} className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs items-end">
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1" htmlFor="cni-plugin-select">
            {isZh ? '目标网络组件 (Plugin)' : 'CNI Plugin'}
          </label>
          <select
            id="cni-plugin-select"
            value={plugin}
            onChange={(e) => {
              const p = e.target.value as any;
              setPlugin(p);
              if (p === 'ovs') setTargetVersion('1.13.0');
              if (p === 'calico') setTargetVersion('3.29.0');
              if (p === 'multus') setTargetVersion('4.1.4');
              if (p === 'sriov') setTargetVersion('1.4.0');
              if (p === 'dpdk') setTargetVersion('24.11.0');
            }}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-300 font-mono text-xs"
          >
            <option value="ovs">ovs (Kube-OVN / OVS)</option>
            <option value="calico">calico (Underlay BGP)</option>
            <option value="multus">multus (Meta-CNI)</option>
            <option value="sriov">sriov (Mellanox CX-7)</option>
            <option value="dpdk">dpdk (Userspace PMD)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1" htmlFor="cni-target-ver-input">
            {isZh ? '目标 SemVer 版本' : 'Target SemVer'}
          </label>
          <input
            id="cni-target-ver-input"
            type="text"
            value={targetVersion}
            onChange={(e) => setTargetVersion(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-mono text-xs"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1" htmlFor="cni-reason-input">
            {isZh ? '变更说明' : 'Change Reason'}
          </label>
          <input
            id="cni-reason-input"
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-mono text-xs"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={busy !== null}
            className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowUpCircle className="w-3.5 h-3.5" />
            <span>{isZh ? '执行升级并存档' : 'Upgrade CNI'}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRollback()}
            className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{isZh ? '一键回滚' : 'Rollback'}</span>
          </button>
        </div>
      </form>

      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <table className="w-full text-left text-[11px] font-mono">
          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
            <tr>
              <th className="px-3 py-2">Revision ID</th>
              <th className="px-3 py-2">Plugin</th>
              <th className="px-3 py-2">Transition</th>
              <th className="px-3 py-2">Digest</th>
              <th className="px-3 py-2">Reason</th>
              <th className="px-3 py-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {revisions.slice(0, 6).map((rev: any) => (
              <tr key={`${rev.revision}-${rev.plugin}`} className="hover:bg-slate-50">
                <td className="px-3 py-2 text-slate-900 font-semibold">{rev.revision}</td>
                <td className="px-3 py-2 text-[#3B5F82]">{rev.plugin}</td>
                <td className="px-3 py-2 text-[#00875A]">
                  {rev.previous_version || 'baseline'} → {rev.version}
                </td>
                <td className="px-3 py-2 text-slate-500">{rev.documents_digest}</td>
                <td className="px-3 py-2 text-slate-600 truncate max-w-xs">{rev.reason}</td>
                <td className="px-3 py-2 text-right">
                  {rev.previous_version && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleRollback(rev.plugin, rev.revision)}
                      className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-sans font-semibold cursor-pointer"
                    >
                      {isZh ? `回滚至此 (${rev.previous_version})` : `Revert (${rev.previous_version})`}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
