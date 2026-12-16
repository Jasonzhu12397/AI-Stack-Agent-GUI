/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Database,
  RotateCcw,
  Wrench,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  HardDriveDownload,
  RefreshCw,
} from 'lucide-react';
import type { BareMetalHost, TargetCluster } from '../../domain/metal3';

interface Day2ResiliencePanelProps {
  cluster: TargetCluster | null;
  hosts: BareMetalHost[];
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onRefreshFleet: () => Promise<void>;
}

export const Day2ResiliencePanel: React.FC<Day2ResiliencePanelProps> = ({
  cluster,
  hosts,
  language,
  safeJsonFetch,
  onRefreshFleet,
}) => {
  const isZh = language === 'zh';
  const clusterId = cluster?.id || 'cluster_ai_superpod_01';
  const clusterName = cluster?.name || 'ai-superpod-h100-prod';

  const [backupsData, setBackupsData] = useState<any>(null);
  const [readinessData, setReadinessData] = useState<any>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [selectedSnapshotPath, setSelectedSnapshotPath] = useState<string>('');
  const [confirmClusterInput, setConfirmClusterInput] = useState<string>('');
  const [rollbackResult, setRollbackResult] = useState<any>(null);
  const [repairReason, setRepairReason] = useState<string>('Replace degraded baremetal worker node via CAPI');
  const [repairResult, setRepairResult] = useState<any>(null);

  const loadDay2State = async () => {
    try {
      const [bkRes, rdRes] = await Promise.all([
        safeJsonFetch(`/api/v1/metal3/clusters/${encodeURIComponent(clusterId)}/etcd-backups`),
        safeJsonFetch(`/api/v1/metal3/clusters/${encodeURIComponent(clusterId)}/day2-readiness`),
      ]);
      if (bkRes?.data) {
        setBackupsData(bkRes.data);
        const snaps = bkRes.data.snapshots || [];
        if (snaps.length > 0 && !selectedSnapshotPath) {
          const pre = snaps.find((s: any) => s.kind === 'pre_upgrade') || snaps[0];
          setSelectedSnapshotPath(pre.path);
        }
      }
      if (rdRes?.data) {
        setReadinessData(rdRes.data);
      }
    } catch (err) {
      console.error('Failed to load Day-2 resilience telemetry:', err);
    }
  };

  useEffect(() => {
    void loadDay2State();
  }, [clusterId]);

  const handleCreateSnapshot = async (kind: 'periodic' | 'pre_upgrade') => {
    setBusyAction(`snapshot-${kind}`);
    setFeedback(null);
    try {
      const res = await safeJsonFetch(
        `/api/v1/metal3/clusters/${encodeURIComponent(clusterId)}/etcd-backups`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            directory: '/var/lib/etcd/backups',
            keep_count: 3,
            execution_mode: 'execute',
            confirm_cluster_name: clusterName,
            kind,
          }),
        },
      );
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Etcd snapshot failed');
      }
      setBackupsData(res.data);
      if (res.data?.created_snapshot?.path) {
        setSelectedSnapshotPath(res.data.created_snapshot.path);
      }
      setFeedback({
        type: 'success',
        message: isZh
          ? `已生成并校验 Etcd 快照: ${res.data?.created_snapshot?.name}`
          : `Saved & verified Etcd snapshot: ${res.data?.created_snapshot?.name}`,
      });
      await onRefreshFleet();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Etcd backup failed' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteRollback = async (mode: 'simulation' | 'execute') => {
    setBusyAction(`rollback-${mode}`);
    setFeedback(null);
    try {
      const res = await safeJsonFetch(
        `/api/v1/metal3/clusters/${encodeURIComponent(clusterId)}/rollback`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            snapshot_path: selectedSnapshotPath,
            execution_mode: mode,
            confirm_cluster_name: confirmClusterInput.trim(),
          }),
        },
      );
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Rollback rejected');
      }
      setRollbackResult(res.data);
      setFeedback({
        type: 'success',
        message:
          mode === 'execute'
            ? isZh
              ? `控制面已从快照安全回滚至 ${res.data?.restored_version}`
              : `Control-plane safely rolled back to ${res.data?.restored_version}`
            : isZh
              ? '已完成 Etcd 控制面回滚 Pre-flight 演练计划生成 (5 步校验)'
              : 'Generated 5-step Etcd control-plane rollback dry-run plan',
      });
      await loadDay2State();
      await onRefreshFleet();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Kubernetes rollback failed' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRepairWorker = async (mode: 'simulation' | 'execute') => {
    setBusyAction(`repair-${mode}`);
    setFeedback(null);
    try {
      const unhealthy = hosts.filter(
        (h) =>
          h.assigned_role !== 'control-plane' &&
          (h.provisioning_status === 'Degraded' ||
            h.provisioning_status === 'Provisioning Failed' ||
            h.provisioning_status === 'Error' ||
            h.sensors?.system_health !== 'OK'),
      );
      const res = await safeJsonFetch(
        `/api/v1/metal3/clusters/${encodeURIComponent(clusterId)}/repair-worker`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            machine_deployment: `${clusterName}-md-0`,
            execution_mode: mode,
            reason: repairReason,
            ...(unhealthy.length > 0 ? { machine_names: [unhealthy[0].name] } : {}),
          }),
        },
      );
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Worker repair failed');
      }
      setRepairResult(res.data);
      setFeedback({
        type: 'success',
        message:
          mode === 'execute'
            ? res.data?.repaired_host
              ? isZh
                ? `已完成异常 Worker 节点 ${res.data.repaired_host} CAPI 重建替换并写入 Target 经验记忆`
                : `Replaced worker ${res.data.repaired_host} via CAPI & recorded Target memory lesson`
              : isZh
                ? '当前集群所有 Worker 节点均健康，无需破坏性替换'
                : 'All worker nodes healthy; no destructive replacement required'
            : isZh
              ? '已生成 CAPI Machine 替换评估计划'
              : 'Generated CAPI Machine replacement plan',
      });
      await loadDay2State();
      await onRefreshFleet();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Worker repair failed' });
    } finally {
      setBusyAction(null);
    }
  };

  const snapshots = backupsData?.snapshots || [];
  const assessment = backupsData?.assessment || {};
  const unhealthyWorkers = readinessData?.unhealthy_workers || [];

  return (
    <div
      data-testid="day2-resilience-panel"
      className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-bold">
              agent_contracts · etcd_backup + kubernetes_rollback + cluster_repair
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                assessment.ok
                  ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}
            >
              {assessment.ok
                ? isZh
                  ? `Etcd 快照就绪 (${assessment.count || snapshots.length} 份)`
                  : `Etcd Backup Ready (${assessment.count || snapshots.length} kept)`
                : isZh
                  ? 'Etcd 快照告警'
                  : 'Etcd Snapshot Attention'}
            </span>
          </div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Database className="w-4 h-4 text-[#00A971]" />
            <span>
              {isZh
                ? 'Day-2 集群韧性中枢：Etcd 快照保留 · CAPI 异常 Worker 自愈替换 · 安全回滚'
                : 'Day-2 Resilience Hub: Etcd Snapshot Retention · CAPI Worker Repair · Safe Rollback'}
            </span>
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleCreateSnapshot('periodic')}
            className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <HardDriveDownload className="w-3.5 h-3.5" />
            <span>{isZh ? '创建校验型 Etcd 快照' : 'Take Etcd Snapshot'}</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleCreateSnapshot('pre_upgrade')}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-800 text-xs font-semibold cursor-pointer"
          >
            {isZh ? '创建升级前保护快照 (Pre-Upgrade)' : 'Take Pre-Upgrade Snapshot'}
          </button>
          <button
            type="button"
            onClick={() => void loadDay2State()}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs flex items-center gap-1 cursor-pointer"
            aria-label={isZh ? '刷新 Day-2 韧性状态' : 'Refresh Day-2 resilience telemetry'}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-xs font-mono flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
        {/* Card 1: Etcd Snapshot Inventory & Disk Headroom */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900">
              {isZh ? 'Etcd 快照清单 (/var/lib/etcd/backups)' : 'Etcd Snapshot Catalog'}
            </span>
            <span className="text-[10px] font-mono text-[#00875A]">
              {backupsData?.disk_verdict?.ok ? 'Disk Headroom PASS' : 'Disk Check'}
            </span>
          </div>
          <div className="space-y-1.5 max-h-44 overflow-y-auto">
            {snapshots.map((snap: any) => (
              <div
                key={snap.path}
                className="p-2 rounded bg-white border border-slate-200 flex items-center justify-between gap-2 text-[11px] font-mono"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-800">{snap.name}</div>
                  <div className="text-[10px] text-slate-500">
                    {snap.kind} {snap.version ? `· ${snap.version}` : ''} · {(snap.size_bytes / (1024 * 1024)).toFixed(0)} MB
                  </div>
                </div>
                {snap.protected_by_rollback && (
                  <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[9px] shrink-0">
                    PROTECTED
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            Restore Point: {assessment?.restore_point?.name || 'Pending'}
          </div>
        </div>

        {/* Card 2: Safe Kubernetes Control-Plane Rollback */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900 flex items-center gap-1.5">
              <RotateCcw className="w-3.5 h-3.5 text-[#3B5F82]" />
              <span>{isZh ? '控制面安全回滚 (Etcd Restore)' : 'Safe Control-Plane Rollback'}</span>
            </span>
            <span className="text-[10px] font-mono text-slate-500">
              Current: {cluster?.k8s_version || 'v1.35.0'}
            </span>
          </div>
          <div className="space-y-2">
            <label className="block text-[11px] text-slate-700 font-semibold" htmlFor="rollback-snapshot-select">
              {isZh ? '选择恢复快照 (.db)' : 'Select Restore Snapshot (.db)'}
            </label>
            <select
              id="rollback-snapshot-select"
              value={selectedSnapshotPath}
              onChange={(e) => setSelectedSnapshotPath(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded bg-white border border-slate-300 font-mono text-[11px] text-slate-900"
            >
              {snapshots.map((s: any) => (
                <option key={s.path} value={s.path}>
                  {s.name} ({s.version || 'baseline'})
                </option>
              ))}
            </select>
            <label className="block text-[11px] text-slate-700 font-semibold" htmlFor="rollback-confirm-cluster">
              {isZh
                ? `输入集群名称确认执行回滚 (${clusterName})`
                : `Echo cluster name to confirm execute (${clusterName})`}
            </label>
            <input
              id="rollback-confirm-cluster"
              type="text"
              value={confirmClusterInput}
              onChange={(e) => setConfirmClusterInput(e.target.value)}
              placeholder={clusterName}
              className="w-full px-2.5 py-1.5 rounded bg-white border border-slate-300 font-mono text-[11px] text-slate-900"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busyAction !== null || !selectedSnapshotPath}
              onClick={() => void handleExecuteRollback('simulation')}
              className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold cursor-pointer"
            >
              {isZh ? 'Pre-flight 演练计划' : 'Dry-Run Plan'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !selectedSnapshotPath}
              onClick={() => void handleExecuteRollback('execute')}
              className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer"
            >
              {isZh ? '执行安全回滚' : 'Execute Rollback'}
            </button>
          </div>
          {rollbackResult?.plan?.steps && (
            <div className="text-[10px] font-mono text-slate-600 bg-white border border-slate-200 rounded p-2">
              5 Steps: {rollbackResult.plan.steps.map((st: any) => `${st.name}(${st.status})`).join(' → ')}
            </div>
          )}
        </div>

        {/* Card 3: Day-2 Upgrade Readiness & CAPI Worker Repair */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900 flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-[#00A971]" />
              <span>{isZh ? '升级就绪检查与 Worker 修复' : 'Readiness & CAPI Worker Repair'}</span>
            </span>
            <span className="text-[10px] font-mono text-[#00875A]">
              {readinessData?.upgrade_readiness?.execute_ready ? 'Execute Ready' : 'Checking'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
            <div className="p-2 rounded bg-white border border-slate-200">
              <div className="text-[10px] text-slate-500">{isZh ? '版本漂移节点' : 'Version Drift'}</div>
              <div className="font-bold text-slate-900">{readinessData?.drift_count ?? 0} Nodes</div>
            </div>
            <div className="p-2 rounded bg-white border border-slate-200">
              <div className="text-[10px] text-slate-500">{isZh ? '异常 Worker' : 'Unhealthy Workers'}</div>
              <div className={`font-bold ${unhealthyWorkers.length > 0 ? 'text-rose-600' : 'text-[#00875A]'}`}>
                {unhealthyWorkers.length} Nodes
              </div>
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-slate-700 font-semibold mb-1" htmlFor="worker-repair-reason">
              {isZh ? 'CAPI Worker 重建原因 (cluster.worker.repair)' : 'CAPI Worker Repair Reason'}
            </label>
            <input
              id="worker-repair-reason"
              type="text"
              value={repairReason}
              onChange={(e) => setRepairReason(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded bg-white border border-slate-300 font-mono text-[11px] text-slate-900"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRepairWorker('simulation')}
              className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold cursor-pointer"
            >
              {isZh ? '检查替换候选' : 'Inspect Candidates'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRepairWorker('execute')}
              className="px-3 py-1.5 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-semibold cursor-pointer"
            >
              {isZh ? '替换异常 Worker 并回收 BMH' : 'Repair & Reclaim BMH'}
            </button>
          </div>
          {repairResult && (
            <div className="text-[10px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 rounded p-2 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                MD={repairResult.plan?.machine_deployment} · unhealthy={repairResult.plan?.unhealthy_machines?.length || 0} ·
                performed={String(Boolean(repairResult.repair_performed))}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
