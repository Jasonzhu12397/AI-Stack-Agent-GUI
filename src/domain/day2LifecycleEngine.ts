import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { globalMetal3Engine, TargetCluster } from './metal3';
import {
  auditNodeFilesBundle,
  diagnoseAndLearnAgentFailure,
} from './upstreamOsAgentRuntime';

export interface EtcdSnapshotEntry {
  name: string;
  path: string;
  directory: string;
  kind: 'periodic' | 'pre_upgrade';
  size_bytes: number;
  taken_at: string;
  version?: string;
  protected_by_rollback?: boolean;
}

export interface OfflineAddonFile {
  name: string;
  rel_path: string;
  size_bytes: number;
  sha256: string;
  preview: string;
}

export interface OfflineAddonBundle {
  id: 'control-stack' | 'kube-ovn' | 'kubevirt' | 'rook-ceph' | 'sriov-network-operator' | string;
  title: string;
  title_zh: string;
  target_namespace: string;
  install_order: number;
  status: 'PACKAGED' | 'DRY_RUN_VERIFIED' | 'RECONCILED';
  last_action_at: string | null;
  last_action_mode: 'dry-run' | 'apply' | null;
  readme_summary: string;
  yaml_count: number;
  total_bytes: number;
  files: OfflineAddonFile[];
}

export interface CniPluginRevisionRecord {
  revision: string;
  plugin: 'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk';
  version: string;
  previous_version: string | null;
  cluster_name: string;
  namespace: string;
  object_count: number;
  captured_at: string;
  reason: string;
  documents_digest: string;
}

export interface AcceptanceCheckItem {
  id: string;
  name: string;
  name_zh: string;
  passed: boolean;
  detail: string;
  evidence: string;
}

export interface Metal3AcceptanceReport {
  verdict: 'PASS' | 'FAIL';
  passed_count: number;
  total_count: number;
  cluster_name: string;
  generated_at: string;
  checks: AcceptanceCheckItem[];
}

function formatUtcCompact(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

function runPythonContract<T = any>(pyCode: string, args: string[], repoRoot: string = process.cwd()): T {
  const stdout = execFileSync('python3', ['-c', pyCode, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return JSON.parse(stdout) as T;
}

const ADDON_METADATA: Record<
  string,
  { title: string; title_zh: string; target_namespace: string; install_order: number }
> = {
  'control-stack': {
    title: 'Metal3 / CAPI / Ironic / Cert-Manager / Kyverno Control Stack',
    title_zh: '核心控制栈离线包 (CAPI · BMO · Ironic · IPAM · Cert-Manager · Kyverno)',
    target_namespace: 'capi-system / baremetal-operator-system',
    install_order: 1,
  },
  'kube-ovn': {
    title: 'Kube-OVN Underlay/Overlay & VPC Subnet CNI',
    title_zh: 'Kube-OVN 多平面 VPC 与软件定义网络插件',
    target_namespace: 'kube-system',
    install_order: 2,
  },
  'sriov-network-operator': {
    title: 'SR-IOV Network Operator (Mellanox CX-7 / VF Direct)',
    title_zh: 'SR-IOV 物理网卡虚拟功能直通编排器',
    target_namespace: 'sriov-network-operator',
    install_order: 3,
  },
  'rook-ceph': {
    title: 'Rook-Ceph Storage Operator & Cluster CRDs',
    title_zh: 'Rook-Ceph 分布式块存储与 CDI 后端存储编排器',
    target_namespace: 'rook-ceph',
    install_order: 4,
  },
  kubevirt: {
    title: 'KubeVirt Hypervisor Operator & Workload CR',
    title_zh: 'KubeVirt 3PP VNF 虚机运行时与硬件辅助虚拟化栈',
    target_namespace: 'kubevirt',
    install_order: 5,
  },
};

export class Day2LifecycleEngine {
  private etcdSnapshots: Map<string, EtcdSnapshotEntry[]> = new Map();
  private addonStatus: Map<
    string,
    { status: 'PACKAGED' | 'DRY_RUN_VERIFIED' | 'RECONCILED'; last_action_at: string; last_action_mode: 'dry-run' | 'apply' }
  > = new Map();
  private cniRevisions: CniPluginRevisionRecord[] = [];
  private activeCniVersions: Record<'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk', string> = {
    calico: '3.28.0',
    multus: '4.1.0',
    ovs: '1.12.1',
    sriov: '1.3.0',
    dpdk: '23.11.0',
  };

  private readonly persistFilePath: string | null;
  private walLastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      typeof process !== 'undefined' &&
      (process.env?.NODE_ENV === 'test' ||
        (Array.isArray(process.argv) && process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test')));
    this.seedDefaults();
    if (persistFilePath === null || (persistFilePath === undefined && isTestProcess)) {
      this.persistFilePath = null;
    } else {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'day2-lifecycle-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    let totalSnapshots = 0;
    for (const list of this.etcdSnapshots.values()) {
      totalSnapshots += list.length;
    }
    return {
      backend: this.persistFilePath ? ('file_wal' as const) : ('memory' as const),
      file_path: this.persistFilePath,
      last_saved_at: this.walLastSavedAt,
      etcd_snapshots_count: totalSnapshots,
      cni_revisions_count: this.cniRevisions.length,
      tracked_addons_count: this.addonStatus.size,
    };
  }

  private loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        saved_at?: string;
        etcdSnapshots?: Record<string, EtcdSnapshotEntry[]>;
        addonStatus?: Record<string, { status: 'PACKAGED' | 'DRY_RUN_VERIFIED' | 'RECONCILED'; last_action_at: string; last_action_mode: 'dry-run' | 'apply' }>;
        cniRevisions?: CniPluginRevisionRecord[];
        activeCniVersions?: Record<'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk', string>;
      };
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.etcdSnapshots && typeof parsed.etcdSnapshots === 'object') {
        this.etcdSnapshots = new Map(Object.entries(parsed.etcdSnapshots));
      }
      if (parsed.addonStatus && typeof parsed.addonStatus === 'object') {
        this.addonStatus = new Map(Object.entries(parsed.addonStatus));
      }
      if (Array.isArray(parsed.cniRevisions) && parsed.cniRevisions.length > 0) {
        this.cniRevisions = parsed.cniRevisions;
      }
      if (parsed.activeCniVersions && typeof parsed.activeCniVersions === 'object') {
        this.activeCniVersions = { ...this.activeCniVersions, ...parsed.activeCniVersions };
      }
      this.walLastSavedAt = parsed.saved_at || null;
    } catch {
      // keep defaults on unreadable WAL
    }
  }

  private saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      const dir = path.dirname(this.persistFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const savedAt = new Date().toISOString();
      const snapshot = {
        version: 1,
        saved_at: savedAt,
        etcdSnapshots: Object.fromEntries(this.etcdSnapshots.entries()),
        addonStatus: Object.fromEntries(this.addonStatus.entries()),
        cniRevisions: this.cniRevisions.slice(0, 100),
        activeCniVersions: this.activeCniVersions,
      };
      const tmpPath = `${this.persistFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.persistFilePath);
      this.walLastSavedAt = savedAt;
    } catch {
      // non-fatal WAL flush warning
    }
  }

  public reset(): void {
    this.etcdSnapshots.clear();
    this.addonStatus.clear();
    this.cniRevisions = [];
    this.activeCniVersions = {
      calico: '3.28.0',
      multus: '4.1.0',
      ovs: '1.12.1',
      sriov: '1.3.0',
      dpdk: '23.11.0',
    };
    this.seedDefaults();
    if (this.persistFilePath && fs.existsSync(this.persistFilePath)) {
      try {
        fs.unlinkSync(this.persistFilePath);
      } catch {
        // non-fatal cleanup error
      }
    }
  }

  private seedDefaults(): void {
    const now = Date.now();
    const clusterId = 'cluster_ai_superpod_01';
    const clusterName = 'ai-superpod-h100-prod';
    const d2h = new Date(now - 2 * 3600 * 1000);
    const d14h = new Date(now - 14 * 3600 * 1000);
    const d26h = new Date(now - 26 * 3600 * 1000);

    const preName = `snapshot-pre-${clusterName}-v1.35.0-${formatUtcCompact(d26h)}.db`;
    const periodic1 = `${clusterName}-${formatUtcCompact(d14h)}.db`;
    const periodic2 = `${clusterName}-${formatUtcCompact(d2h)}.db`;

    this.etcdSnapshots.set(clusterId, [
      {
        name: periodic2,
        path: `/var/lib/etcd/backups/${periodic2}`,
        directory: '/var/lib/etcd/backups',
        kind: 'periodic',
        size_bytes: 195035136,
        taken_at: d2h.toISOString(),
      },
      {
        name: periodic1,
        path: `/var/lib/etcd/backups/${periodic1}`,
        directory: '/var/lib/etcd/backups',
        kind: 'periodic',
        size_bytes: 192937984,
        taken_at: d14h.toISOString(),
      },
      {
        name: preName,
        path: `/var/lib/etcd/backups/${preName}`,
        directory: '/var/lib/etcd/backups',
        kind: 'pre_upgrade',
        size_bytes: 184549376,
        taken_at: d26h.toISOString(),
        version: 'v1.35.0',
        protected_by_rollback: true,
      },
    ]);

    const revTime = formatUtcCompact(new Date(now - 4 * 3600 * 1000));
    this.cniRevisions = [
      {
        revision: revTime,
        plugin: 'ovs',
        version: '1.12.1',
        previous_version: '1.11.4',
        cluster_name: clusterName,
        namespace: 'kube-system',
        object_count: 6,
        captured_at: new Date(now - 4 * 3600 * 1000).toISOString(),
        reason: 'Initial air-gapped OVS-DPDK + Kube-OVN baseline captured before Day-2 rollout',
        documents_digest: crypto.createHash('sha256').update('kube-ovn-1.12.1').digest('hex').slice(0, 16),
      },
      {
        revision: formatUtcCompact(new Date(now - 6 * 3600 * 1000)),
        plugin: 'calico',
        version: '3.28.0',
        previous_version: '3.27.4',
        cluster_name: clusterName,
        namespace: 'kube-system',
        object_count: 8,
        captured_at: new Date(now - 6 * 3600 * 1000).toISOString(),
        reason: 'BGP eth0 underlay CNI baseline synced with Tier-0 leaf ASN',
        documents_digest: crypto.createHash('sha256').update('calico-3.28.0').digest('hex').slice(0, 16),
      },
    ];
  }

  private resolveCluster(clusterIdOrName: string): TargetCluster {
    const direct = globalMetal3Engine.clusters.get(clusterIdOrName);
    if (direct) return direct;
    const byName = Array.from(globalMetal3Engine.clusters.values()).find(
      (c) => c.name === clusterIdOrName,
    );
    if (byName) return byName;
    throw new Error(`Target Cluster '${clusterIdOrName}' not found.`);
  }

  private getSnapshotsForCluster(cluster: TargetCluster): EtcdSnapshotEntry[] {
    if (!this.etcdSnapshots.has(cluster.id)) {
      const now = new Date();
      const s1 = `${cluster.name}-${formatUtcCompact(new Date(now.getTime() - 3600 * 1000))}.db`;
      const pre = `snapshot-pre-${cluster.name}-${cluster.k8s_version}-${formatUtcCompact(new Date(now.getTime() - 2 * 3600 * 1000))}.db`;
      this.etcdSnapshots.set(cluster.id, [
        {
          name: s1,
          path: `/var/lib/etcd/backups/${s1}`,
          directory: '/var/lib/etcd/backups',
          kind: 'periodic',
          size_bytes: 142606336,
          taken_at: new Date(now.getTime() - 3600 * 1000).toISOString(),
        },
        {
          name: pre,
          path: `/var/lib/etcd/backups/${pre}`,
          directory: '/var/lib/etcd/backups',
          kind: 'pre_upgrade',
          size_bytes: 138412032,
          taken_at: new Date(now.getTime() - 2 * 3600 * 1000).toISOString(),
          version: cluster.k8s_version,
          protected_by_rollback: true,
        },
      ]);
    }
    return this.etcdSnapshots.get(cluster.id)!;
  }

  public listEtcdBackups(clusterId: string): {
    cluster_id: string;
    cluster_name: string;
    k8s_version: string;
    directory: string;
    snapshots: EtcdSnapshotEntry[];
    assessment: Record<string, any>;
    disk_verdict: Record<string, any>;
  } {
    const cluster = this.resolveCluster(clusterId);
    const snapshots = this.getSnapshotsForCluster(cluster);

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import etcd_backup',
      'cluster_name = sys.argv[1]',
      'raw = json.loads(sys.argv[2])',
      'entries = etcd_backup.snapshot_entries(raw, cluster_name=cluster_name)',
      'assessment = etcd_backup.assess(entries, keep_count=2, keep_max_age_hours=168, max_age_hours=26)',
      'disk = etcd_backup.disk_verdict(195035136, 8589934592, min_free_bytes=etcd_backup.DEFAULT_MIN_FREE_BYTES)',
      'print(json.dumps({"assessment": assessment, "disk_verdict": disk}))',
    ].join('\n');

    const pyResult = runPythonContract<{ assessment: any; disk_verdict: any }>(pyCode, [
      cluster.name,
      JSON.stringify(snapshots.map((s) => ({ name: s.name, size_bytes: s.size_bytes }))),
    ]);

    return {
      cluster_id: cluster.id,
      cluster_name: cluster.name,
      k8s_version: cluster.k8s_version,
      directory: '/var/lib/etcd/backups',
      snapshots,
      assessment: pyResult.assessment,
      disk_verdict: pyResult.disk_verdict,
    };
  }

  public createEtcdBackup(
    clusterId: string,
    payload: {
      directory?: string;
      keep_count?: number;
      execution_mode?: 'simulation' | 'execute';
      confirm_cluster_name?: string;
      kind?: 'periodic' | 'pre_upgrade';
    } = {},
  ): Record<string, any> {
    const cluster = this.resolveCluster(clusterId);
    const executionMode = payload.execution_mode === 'simulation' ? 'simulation' : 'execute';
    const contractPayload = {
      cluster_name: cluster.name,
      directory: payload.directory || '/var/lib/etcd/backups',
      keep_count: typeof payload.keep_count === 'number' ? payload.keep_count : 3,
      execution_mode: executionMode,
      confirm_cluster_name: payload.confirm_cluster_name || '',
    };

    const pyCode = [
      'import json, sys',
      'from datetime import UTC, datetime',
      'from packages.agent_contracts import etcd_backup',
      'cluster_name = sys.argv[1]',
      'req_raw = json.loads(sys.argv[2])',
      'existing = json.loads(sys.argv[3])',
      'try:',
      '    req = etcd_backup.validate_request(req_raw, cluster_name=cluster_name)',
      'except etcd_backup.EtcdBackupError as exc:',
      '    print(json.dumps({"ok": False, "code": exc.code, "detail": exc.detail}))',
      '    sys.exit(0)',
      'now = datetime.now(UTC)',
      'plan = etcd_backup.simulation_plan(req, now=now)',
      'disk = etcd_backup.disk_verdict(195035136, 8589934592, min_free_bytes=req["min_free_bytes"])',
      'new_name = etcd_backup.backup_filename(cluster_name, now=now)',
      'print(json.dumps({"ok": True, "request": req, "plan": plan, "disk_verdict": disk, "new_filename": new_name, "taken_at": now.isoformat()}))',
    ].join('\n');

    const snapshots = this.getSnapshotsForCluster(cluster);
    const pyOut = runPythonContract<any>(pyCode, [
      cluster.name,
      JSON.stringify(contractPayload),
      JSON.stringify(snapshots.map((s) => ({ name: s.name, size_bytes: s.size_bytes }))),
    ]);

    if (!pyOut.ok) {
      const err: any = new Error(pyOut.detail || pyOut.code);
      err.code = pyOut.code;
      err.status = 400;
      throw err;
    }

    let createdSnapshot: EtcdSnapshotEntry | null = null;
    if (executionMode === 'execute') {
      const stampNow = new Date();
      const filename =
        payload.kind === 'pre_upgrade'
          ? `snapshot-pre-${cluster.name}-${cluster.k8s_version}-${formatUtcCompact(stampNow)}.db`
          : pyOut.new_filename;
      createdSnapshot = {
        name: filename,
        path: `${pyOut.request.directory}/${filename}`,
        directory: pyOut.request.directory,
        kind: payload.kind === 'pre_upgrade' ? 'pre_upgrade' : 'periodic',
        size_bytes: 196608000,
        taken_at: stampNow.toISOString(),
        version: cluster.k8s_version,
        protected_by_rollback: payload.kind === 'pre_upgrade',
      };
      snapshots.unshift(createdSnapshot);
      globalMetal3Engine.addLog(
        'agent',
        'eph-agent',
        `Etcd verified snapshot saved & published: ${createdSnapshot.path}`,
        'success',
        `[target-agent:etcd_backup] etcdctl snapshot status verified (hash OK); keep_count=${pyOut.request.keep_count}`,
      );
      globalMetal3Engine.agentTelemetry.autonomous_decisions_count += 1;
      this.saveToDisk();
    }

    const updated = this.listEtcdBackups(cluster.id);
    return {
      ...updated,
      execution_mode: executionMode,
      plan: pyOut.plan,
      created_snapshot: createdSnapshot,
    };
  }

  public executeKubernetesRollback(
    clusterId: string,
    payload: {
      snapshot_path: string;
      execution_mode?: 'simulation' | 'execute';
      confirm_cluster_name?: string;
    },
  ): Record<string, any> {
    const cluster = this.resolveCluster(clusterId);
    const snapshots = this.getSnapshotsForCluster(cluster);
    const executionMode = payload.execution_mode === 'execute' ? 'execute' : 'simulation';

    const controlPlaneHosts = Array.from(globalMetal3Engine.hosts.values()).filter(
      (h) => h.target_cluster_id === cluster.id && h.assigned_role === 'control-plane',
    );
    const members = controlPlaneHosts.map((h) => ({
      name: h.name,
      pod: `etcd-${h.name}`,
      peer_url: `https://${h.ip_addresses.target_ip}:2380`,
    }));

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import kubernetes_rollback',
      'cluster_name = sys.argv[1]',
      'req_raw = json.loads(sys.argv[2])',
      'members = tuple(json.loads(sys.argv[3]))',
      'try:',
      '    req = kubernetes_rollback.validate_request(req_raw, cluster_name=cluster_name)',
      'except kubernetes_rollback.KubernetesRollbackError as exc:',
      '    print(json.dumps({"ok": False, "code": exc.code, "detail": exc.detail}))',
      '    sys.exit(0)',
      'path_problem = kubernetes_rollback.snapshot_pod_path_problem(req["snapshot_path"])',
      'if path_problem:',
      '    print(json.dumps({"ok": False, "code": "ROLLBACK_SNAPSHOT_OUTSIDE_ETCD_MOUNT", "detail": path_problem}))',
      '    sys.exit(0)',
      'plan = kubernetes_rollback.simulation_plan(req, members=members)',
      'print(json.dumps({"ok": True, "request": req, "plan": plan}))',
    ].join('\n');

    const pyOut = runPythonContract<any>(pyCode, [
      cluster.name,
      JSON.stringify({
        cluster_name: cluster.name,
        snapshot_path: String(payload.snapshot_path || ''),
        execution_mode: executionMode,
        confirm_cluster_name: String(payload.confirm_cluster_name || ''),
      }),
      JSON.stringify(members),
    ]);

    if (!pyOut.ok) {
      const err: any = new Error(pyOut.detail || pyOut.code);
      err.code = pyOut.code;
      err.status = 400;
      throw err;
    }

    const matchedSnap = snapshots.find((s) => s.path === pyOut.request.snapshot_path);
    if (!matchedSnap) {
      const err: any = new Error(
        `Snapshot '${pyOut.request.snapshot_path}' not found in cluster '${cluster.name}' backup catalog.`,
      );
      err.code = 'ROLLBACK_SNAPSHOT_NOT_FOUND';
      err.status = 404;
      throw err;
    }

    const previousVersion = cluster.k8s_version;
    const restoredVersion = matchedSnap.version || 'v1.35.0';

    if (executionMode === 'execute') {
      cluster.k8s_version = restoredVersion;
      cluster.version = restoredVersion;
      cluster.status = 'HEALTHY_OPERATIONAL';
      cluster.current_stage = `Etcd Snapshot Rollback Completed -> Control Plane Restored to ${restoredVersion}`;
      cluster.updated_at = new Date().toISOString();

      controlPlaneHosts.forEach((h) => {
        h.k8s_version = restoredVersion;
        h.upgrade_status = 'HEALTHY_VERIFIED';
        h.serial_console_recent.unshift(
          `[SOL ttyS0] target-agent rollback: Restored etcd data-dir from ${matchedSnap.path}; control-plane healthy at ${restoredVersion}`,
        );
      });

      globalMetal3Engine.addLog(
        'k8s-install',
        'k8s-kubeadm',
        `Safe Control-Plane Etcd Rollback executed on ${cluster.name}: ${previousVersion} -> ${restoredVersion} (${matchedSnap.name})`,
        'success',
        `[target-agent:rollback] Verified snapshot, stopped kubelet, swapped etcd member dir, restored quorum (${members.length} members)`,
      );
      globalMetal3Engine.agentTelemetry.autonomous_decisions_count += 1;
    }

    return {
      cluster_id: cluster.id,
      cluster_name: cluster.name,
      execution_mode: executionMode,
      previous_version: previousVersion,
      restored_version: executionMode === 'execute' ? restoredVersion : previousVersion,
      target_restore_version: restoredVersion,
      rolled_back: executionMode === 'execute',
      snapshot: matchedSnap,
      plan: {
        ...pyOut.plan,
        rolled_back: executionMode === 'execute',
        rollback_simulated: executionMode === 'simulation',
        steps: (pyOut.plan.steps || []).map((st: any) => ({
          ...st,
          status: executionMode === 'execute' ? 'succeeded' : st.status,
          exit_code: executionMode === 'execute' ? 0 : st.exit_code,
        })),
      },
    };
  }

  public getDay2ReadinessReport(clusterId: string, targetVersion?: string): Record<string, any> {
    const cluster = this.resolveCluster(clusterId);
    const hosts = Array.from(globalMetal3Engine.hosts.values()).filter(
      (h) => h.target_cluster_id === cluster.id || h.assigned_role === 'control-plane',
    );
    const baselineVersion = targetVersion || cluster.k8s_version;
    const driftedHosts = hosts
      .filter((h) => h.k8s_version && h.k8s_version !== baselineVersion)
      .map((h) => ({
        name: h.name,
        role: h.assigned_role,
        current_version: h.k8s_version,
        expected_version: baselineVersion,
      }));
    const unhealthyWorkers = hosts
      .filter(
        (h) =>
          h.assigned_role !== 'control-plane' &&
          (h.provisioning_status === 'Degraded' ||
            h.provisioning_status === 'Provisioning Failed' ||
            h.provisioning_status === 'Error' ||
            h.sensors?.system_health !== 'OK'),
      )
      .map((h) => ({
        name: h.name,
        role: h.assigned_role,
        provisioning_status: h.provisioning_status,
        system_health: h.sensors?.system_health || 'UNKNOWN',
      }));

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import kubernetes_upgrade',
      'rep = kubernetes_upgrade.readiness_report(env={"KUBERNETES_UPGRADE_PACKAGE_MANAGER": "apt", "KUBERNETES_UPGRADE_PACKAGE_VERSION": "1.35.0-1.1", "KUBERNETES_UPGRADE_REMOTE_USER": "metal3-ops"}, which=lambda b: f"/usr/bin/{b}")',
      'print(json.dumps(rep))',
    ].join('\n');

    const contractReport = runPythonContract<any>(pyCode, []);
    const backups = this.listEtcdBackups(cluster.id);

    return {
      cluster_id: cluster.id,
      cluster_name: cluster.name,
      current_version: cluster.k8s_version,
      baseline_checked: baselineVersion,
      upgrade_readiness: contractReport,
      drift_count: driftedHosts.length,
      drifted_hosts: driftedHosts,
      unhealthy_worker_count: unhealthyWorkers.length,
      unhealthy_workers: unhealthyWorkers,
      etcd_backup_ok: Boolean(backups.assessment?.ok),
      restore_point: backups.assessment?.restore_point || null,
    };
  }

  public executeWorkerRepair(
    clusterId: string,
    payload: {
      machine_names?: string[];
      machine_deployment?: string;
      reason?: string;
      execution_mode?: 'simulation' | 'execute';
    } = {},
  ): Record<string, any> {
    const cluster = this.resolveCluster(clusterId);
    const executionMode = payload.execution_mode === 'execute' ? 'execute' : 'simulation';
    const workerHosts = Array.from(globalMetal3Engine.hosts.values()).filter(
      (h) =>
        (h.target_cluster_id === cluster.id || h.assigned_role !== 'control-plane') &&
        h.assigned_role !== 'control-plane',
    );
    const unhealthyHosts = workerHosts.filter((h) => {
      if (Array.isArray(payload.machine_names) && payload.machine_names.length > 0) {
        return payload.machine_names.includes(h.name);
      }
      return (
        h.provisioning_status === 'Degraded' ||
        h.provisioning_status === 'Provisioning Failed' ||
        h.provisioning_status === 'Error' ||
        h.sensors?.system_health !== 'OK'
      );
    });

    const machineDeployment = payload.machine_deployment || `${cluster.name}-md-0`;
    const reason = String(payload.reason || 'Automated CAPI Machine replacement for unhealthy baremetal worker');

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import cluster_repair',
      'cluster_name = sys.argv[1]',
      'req_raw = json.loads(sys.argv[2])',
      'meta = json.loads(sys.argv[3])',
      'try:',
      '    req = cluster_repair.validate_request(req_raw, cluster_name=cluster_name)',
      'except cluster_repair.ClusterRepairError as exc:',
      '    print(json.dumps({"ok": False, "code": exc.code, "detail": exc.detail}))',
      '    sys.exit(0)',
      'plan = cluster_repair.repair_plan(req, machine_deployment=meta["md"], total_machines=meta["total"], healthy_machines=meta["healthy"], unhealthy_machines=meta["unhealthy"])',
      'print(json.dumps({"ok": True, "request": req, "plan": plan}))',
    ].join('\n');

    const pyOut = runPythonContract<any>(pyCode, [
      cluster.name,
      JSON.stringify({
        target_cluster_name: cluster.name,
        target_namespace: 'default',
        machine_deployment: machineDeployment,
        execution_mode: executionMode,
        reason,
        ...(Array.isArray(payload.machine_names) && payload.machine_names.length > 0
          ? { machine_names: payload.machine_names }
          : {}),
      }),
      JSON.stringify({
        md: machineDeployment,
        total: workerHosts.length,
        healthy: workerHosts.length - unhealthyHosts.length,
        unhealthy: unhealthyHosts.map((h) => h.name),
      }),
    ]);

    if (!pyOut.ok) {
      const err: any = new Error(pyOut.detail || pyOut.code);
      err.code = pyOut.code;
      err.status = 400;
      throw err;
    }

    const selectedHost = unhealthyHosts[0] || null;
    let learnedMemorySignature: string | null = null;
    if (executionMode === 'execute' && selectedHost) {
      selectedHost.provisioning_status = 'ActiveInCluster';
      selectedHost.power_status = 'ON';
      selectedHost.provisioning_progress_percent = 100;
      selectedHost.k8s_version = cluster.k8s_version;
      selectedHost.sensors.system_health = 'OK';
      selectedHost.sensors.cpu_temp_c = 40;
      selectedHost.serial_console_recent.unshift(
        `[SOL ttyS0] CAPI Machine '${selectedHost.name}' replaced on ${machineDeployment}; BareMetalHost reclaimed & joined Ready at ${cluster.k8s_version}`,
      );

      for (const alert of globalMetal3Engine.alerts.values()) {
        if (alert.host_name === selectedHost.name && alert.status !== 'RESOLVED') {
          alert.status = 'RESOLVED';
          alert.resolved_at = new Date().toISOString();
        }
      }

      globalMetal3Engine.addLog(
        'agent',
        'eph-agent',
        `CAPI Worker Repair (${machineDeployment}) replaced '${selectedHost.name}' and reclaimed BareMetalHost`,
        'success',
        `[capi:worker-repair] Deleted Machine, reprovisioned BMH via Ironic, joined node Ready`,
        selectedHost.name,
      );
      globalMetal3Engine.agentTelemetry.autonomous_decisions_count += 1;

      const memRes = diagnoseAndLearnAgentFailure('target', {
        script: 'capi-machine-repair.sh',
        phase: 'day2',
        error_code: 'WORKER_MACHINE_REPLACED',
        error_output: `${selectedHost.name}: ${reason}`,
        fix_action: 'capi-reclaim-baremetalhost.sh',
        outcome: 'succeeded',
      });
      learnedMemorySignature = memRes.diagnosis?.signature || null;
    }

    return {
      cluster_id: cluster.id,
      cluster_name: cluster.name,
      execution_mode: executionMode,
      repaired_host: executionMode === 'execute' && selectedHost ? selectedHost.name : null,
      repair_performed: executionMode === 'execute' && Boolean(selectedHost),
      learned_memory_signature: learnedMemorySignature,
      plan: {
        ...pyOut.plan,
        repair_performed: executionMode === 'execute' && Boolean(selectedHost),
        repair_simulated: executionMode === 'simulation',
        side_effects: executionMode === 'execute' && Boolean(selectedHost),
      },
    };
  }

  public listOfflineAddons(repoRoot: string = process.cwd()): {
    addons_dir: string;
    total_bundles: number;
    total_yaml_files: number;
    addons: OfflineAddonBundle[];
  } {
    const baseDir = path.resolve(repoRoot, 'deploy/offline/addons');
    if (!fs.existsSync(baseDir)) {
      return { addons_dir: 'deploy/offline/addons', total_bundles: 0, total_yaml_files: 0, addons: [] };
    }

    const dirs = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => {
        const oa = ADDON_METADATA[a]?.install_order ?? 99;
        const ob = ADDON_METADATA[b]?.install_order ?? 99;
        return oa - ob || a.localeCompare(b);
      });

    let totalYaml = 0;
    const addons: OfflineAddonBundle[] = dirs.map((id) => {
      const dirPath = path.join(baseDir, id);
      const filesRaw = fs.readdirSync(dirPath).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')).sort();
      let totalBytes = 0;
      const files: OfflineAddonFile[] = filesRaw.map((fname) => {
        const abs = path.join(dirPath, fname);
        const content = fs.readFileSync(abs, 'utf8');
        const sizeBytes = Buffer.byteLength(content, 'utf8');
        totalBytes += sizeBytes;
        const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
        const lines = content.split('\n').slice(0, 22).join('\n');
        return {
          name: fname,
          rel_path: `deploy/offline/addons/${id}/${fname}`,
          size_bytes: sizeBytes,
          sha256,
          preview: lines,
        };
      });
      totalYaml += files.length;

      const readmePath = path.join(dirPath, 'README.md');
      let readmeSummary = `Air-gapped vendored addon manifests for ${id}.`;
      if (fs.existsSync(readmePath)) {
        const lines = fs
          .readFileSync(readmePath, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('```'));
        if (lines.length > 0) {
          readmeSummary = lines.slice(0, 2).join(' ');
        }
      }

      const meta = ADDON_METADATA[id] || {
        title: id,
        title_zh: id,
        target_namespace: 'default',
        install_order: 99,
      };
      const st = this.addonStatus.get(id);

      return {
        id,
        title: meta.title,
        title_zh: meta.title_zh,
        target_namespace: meta.target_namespace,
        install_order: meta.install_order,
        status: st?.status || 'PACKAGED',
        last_action_at: st?.last_action_at || null,
        last_action_mode: st?.last_action_mode || null,
        readme_summary: readmeSummary,
        yaml_count: files.length,
        total_bytes: totalBytes,
        files,
      };
    });

    return {
      addons_dir: 'deploy/offline/addons',
      total_bundles: addons.length,
      total_yaml_files: totalYaml,
      addons,
    };
  }

  public applyOfflineAddon(
    addonId: string,
    mode: 'dry-run' | 'apply' = 'dry-run',
    repoRoot: string = process.cwd(),
  ): {
    addon: OfflineAddonBundle;
    mode: 'dry-run' | 'apply';
    applied_manifests: string[];
    executed_at: string;
  } {
    const overview = this.listOfflineAddons(repoRoot);
    const addon = overview.addons.find((a) => a.id === addonId);
    if (!addon) {
      const err: any = new Error(`Offline addon '${addonId}' not found under deploy/offline/addons.`);
      err.status = 404;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const nextStatus = mode === 'apply' ? 'RECONCILED' : 'DRY_RUN_VERIFIED';
    this.addonStatus.set(addonId, {
      status: nextStatus,
      last_action_at: nowIso,
      last_action_mode: mode,
    });
    this.saveToDisk();

    globalMetal3Engine.addLog(
      'k8s-install',
      'capi-metal3',
      `Offline Addon '${addonId}' ${mode === 'apply' ? 'applied' : 'server-side dry-run verified'} (${addon.yaml_count} YAML bundles, SHA-256 checked)`,
      'success',
      `[target.control_stack.apply] kubectl apply --server-dry-run=${mode === 'dry-run' ? 'true' : 'false'} -f deploy/offline/addons/${addonId}/`,
    );

    const refreshed = this.listOfflineAddons(repoRoot).addons.find((a) => a.id === addonId)!;
    return {
      addon: refreshed,
      mode,
      applied_manifests: refreshed.files.map((f) => f.rel_path),
      executed_at: nowIso,
    };
  }

  public listCniRevisions(): {
    cluster_name: string;
    active_versions: Record<'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk', string>;
    revisions: CniPluginRevisionRecord[];
  } {
    const cluster = Array.from(globalMetal3Engine.clusters.values())[0];
    return {
      cluster_name: cluster?.name || 'ai-superpod-h100-prod',
      active_versions: { ...this.activeCniVersions },
      revisions: [...this.cniRevisions],
    };
  }

  public executeCniUpgrade(payload: {
    target_cluster_name?: string;
    plugin: 'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk';
    target_version: string;
    target_namespace?: string;
    reason?: string;
    documents?: string;
    execution_mode?: 'simulation' | 'execute';
  }): Record<string, any> {
    const cluster =
      this.resolveCluster(payload.target_cluster_name || 'cluster_ai_superpod_01');
    const plugin = payload.plugin;
    const executionMode = payload.execution_mode === 'execute' ? 'execute' : 'simulation';
    const docsText =
      payload.documents ||
      `apiVersion: apps/v1\nkind: DaemonSet\nmetadata:\n  name: ${plugin}-node\n  namespace: ${payload.target_namespace || 'kube-system'}\nspec:\n  template:\n    spec:\n      containers:\n      - name: ${plugin}\n        image: registry.metal3.local:5000/${plugin}:${payload.target_version}\n`;

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import network_upgrade',
      'cluster_name = sys.argv[1]',
      'req_raw = json.loads(sys.argv[2])',
      'from_version = sys.argv[3]',
      'try:',
      '    req = network_upgrade.validate_upgrade_request(req_raw, cluster_name=cluster_name)',
      'except network_upgrade.NetworkUpgradeError as exc:',
      '    print(json.dumps({"ok": False, "code": exc.code, "detail": exc.detail}))',
      '    sys.exit(0)',
      'plan = network_upgrade.upgrade_plan(req, from_version=from_version, objects=[{"kind": "DaemonSet", "name": f"{req[\'plugin\']}-node", "namespace": req["target_namespace"]}])',
      'print(json.dumps({"ok": True, "request": req, "plan": plan}))',
    ].join('\n');

    const previousVersion = this.activeCniVersions[plugin] || null;
    const pyOut = runPythonContract<any>(pyCode, [
      cluster.name,
      JSON.stringify({
        target_cluster_name: cluster.name,
        target_namespace: payload.target_namespace || 'kube-system',
        plugin,
        target_version: payload.target_version,
        documents: docsText,
        execution_mode: executionMode,
        reason: payload.reason || `Air-gapped ${plugin} CNI rollout to ${payload.target_version}`,
      }),
      previousVersion || '',
    ]);

    if (!pyOut.ok) {
      const err: any = new Error(pyOut.detail || pyOut.code);
      err.code = pyOut.code;
      err.status = 400;
      throw err;
    }

    let capturedRevision: CniPluginRevisionRecord | null = null;
    if (executionMode === 'execute') {
      const revId = formatUtcCompact(new Date());
      capturedRevision = {
        revision: revId,
        plugin,
        version: payload.target_version,
        previous_version: previousVersion,
        cluster_name: cluster.name,
        namespace: pyOut.request.target_namespace,
        object_count: 1,
        captured_at: new Date().toISOString(),
        reason: pyOut.request.reason || `Upgraded ${plugin} to ${payload.target_version}`,
        documents_digest: crypto.createHash('sha256').update(docsText, 'utf8').digest('hex').slice(0, 16),
      };
      this.activeCniVersions[plugin] = payload.target_version;
      this.cniRevisions.unshift(capturedRevision);
      globalMetal3Engine.reconcileCniFleet(true);
      globalMetal3Engine.addLog(
        'k8s-install',
        'calico-multus-cni',
        `Multi-CNI Upgrade (${plugin}): ${previousVersion} -> ${payload.target_version} captured revision ${revId}`,
        'success',
        `[target.network.upgrade] ConfigMap revision ${revId} stored; fleet reconciled READY`,
      );
      this.saveToDisk();
    }

    return {
      execution_mode: executionMode,
      plan: {
        ...pyOut.plan,
        upgrade_performed: executionMode === 'execute',
        upgrade_simulated: executionMode === 'simulation',
      },
      captured_revision: capturedRevision,
      revisions: this.listCniRevisions(),
    };
  }

  public rollbackCniUpgrade(payload: {
    target_cluster_name?: string;
    plugin: 'calico' | 'multus' | 'ovs' | 'sriov' | 'dpdk';
    revision?: string;
    target_namespace?: string;
    reason?: string;
    execution_mode?: 'simulation' | 'execute';
  }): Record<string, any> {
    const cluster =
      this.resolveCluster(payload.target_cluster_name || 'cluster_ai_superpod_01');
    const plugin = payload.plugin;
    const executionMode = payload.execution_mode === 'execute' ? 'execute' : 'simulation';

    const matchedRev = payload.revision
      ? this.cniRevisions.find((r) => r.plugin === plugin && r.revision === payload.revision)
      : this.cniRevisions.find((r) => r.plugin === plugin && r.previous_version);

    if (!matchedRev) {
      const err: any = new Error(`No captured revision found for plugin '${plugin}'.`);
      err.code = 'NETWORK_ROLLBACK_REVISION_NOT_FOUND';
      err.status = 404;
      throw err;
    }

    const pyCode = [
      'import json, sys',
      'from packages.agent_contracts import network_upgrade',
      'cluster_name = sys.argv[1]',
      'req_raw = json.loads(sys.argv[2])',
      'prev_ver = sys.argv[3]',
      'try:',
      '    req = network_upgrade.validate_rollback_request(req_raw, cluster_name=cluster_name)',
      'except network_upgrade.NetworkUpgradeError as exc:',
      '    print(json.dumps({"ok": False, "code": exc.code, "detail": exc.detail}))',
      '    sys.exit(0)',
      'plan = network_upgrade.rollback_plan(req, revision=req["revision"] or "", previous_version=prev_ver or None)',
      'print(json.dumps({"ok": True, "request": req, "plan": plan}))',
    ].join('\n');

    const restoreTo = matchedRev.previous_version || matchedRev.version;
    const pyOut = runPythonContract<any>(pyCode, [
      cluster.name,
      JSON.stringify({
        target_cluster_name: cluster.name,
        target_namespace: payload.target_namespace || matchedRev.namespace,
        plugin,
        revision: matchedRev.revision,
        execution_mode: executionMode,
        reason: payload.reason || `Rollback ${plugin} to ${restoreTo}`,
      }),
      restoreTo,
    ]);

    if (!pyOut.ok) {
      const err: any = new Error(pyOut.detail || pyOut.code);
      err.code = pyOut.code;
      err.status = 400;
      throw err;
    }

    if (executionMode === 'execute') {
      const prevActive = this.activeCniVersions[plugin];
      this.activeCniVersions[plugin] = restoreTo;
      this.cniRevisions.unshift({
        revision: formatUtcCompact(new Date()),
        plugin,
        version: restoreTo,
        previous_version: prevActive,
        cluster_name: cluster.name,
        namespace: pyOut.request.target_namespace,
        object_count: matchedRev.object_count,
        captured_at: new Date().toISOString(),
        reason: `Rolled back ${plugin} from ${prevActive} to ${restoreTo} (ref rev ${matchedRev.revision})`,
        documents_digest: matchedRev.documents_digest,
      });
      globalMetal3Engine.reconcileCniFleet(true);
      globalMetal3Engine.addLog(
        'k8s-install',
        'calico-multus-cni',
        `Multi-CNI Rollback (${plugin}): restored ${restoreTo} from ConfigMap revision ${matchedRev.revision}`,
        'success',
        `[target.network.rollback] Replayed captured revision ${matchedRev.revision}; fleet converged`,
      );
      this.saveToDisk();
    }

    return {
      execution_mode: executionMode,
      restored_version: restoreTo,
      plan: {
        ...pyOut.plan,
        rollback_performed: executionMode === 'execute',
        rollback_simulated: executionMode === 'simulation',
      },
      revisions: this.listCniRevisions(),
    };
  }

  public runAcceptanceAudit(repoRoot: string = process.cwd()): Metal3AcceptanceReport {
    const cluster = Array.from(globalMetal3Engine.clusters.values())[0];
    const hosts = Array.from(globalMetal3Engine.hosts.values());
    const cpActive = hosts.filter(
      (h) => h.assigned_role === 'control-plane' && h.provisioning_status === 'ActiveInCluster',
    );
    const activeCriticalAlerts = globalMetal3Engine
      .getAlerts()
      .filter((a) => a.status !== 'RESOLVED' && a.severity === 'CRITICAL');

    const lld = globalMetal3Engine.getSiteNetworkLld();
    const lldEntries = Object.entries(lld.planes || {});
    const lldPlanes = lldEntries.map(([, p]) => p);
    const l3LldPlanes = lldEntries
      .filter(([planeKey]) => planeKey !== 'ovs_dpdk')
      .map(([, plane]) => plane);
    const ovsL2Plane = lld.planes?.ovs_dpdk;
    const lldOk = (
      lldPlanes.length >= 8
      && l3LldPlanes.every((plane) => plane.vlan_id > 0 && Boolean(plane.cidr))
      && Boolean(ovsL2Plane?.vlan_id)
      && !ovsL2Plane?.cidr
      && !ovsL2Plane?.gateway
    );

    const ephBundle = auditNodeFilesBundle('eph', repoRoot);
    const targetBundle = auditNodeFilesBundle('target', repoRoot);
    const nodeFilesOk = ephBundle.all_checksums_verified && targetBundle.all_checksums_verified;

    const etcdReport = cluster ? this.listEtcdBackups(cluster.id) : null;
    const etcdOk = Boolean(etcdReport?.assessment?.ok && etcdReport?.assessment?.restore_point);

    const addons = this.listOfflineAddons(repoRoot);
    const addonsOk = addons.total_bundles >= 5 && addons.total_yaml_files >= 15;

    const airgapBlockCheck = globalMetal3Engine.validateAirgapProviderSource({
      provider_url: 'https://github.com/kubernetes-sigs/cluster-api',
      image_registry: 'ghcr.io/metal3-io',
    });
    const airgapLocalCheck = globalMetal3Engine.validateAirgapProviderSource({
      provider_url: 'file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml',
      image_registry: 'registry.metal3.local:5000',
    });
    const airgapOk = !airgapBlockCheck.allowed && airgapLocalCheck.allowed;

    const checks: AcceptanceCheckItem[] = [
      {
        id: 'bmh_control_plane_health',
        name: 'BareMetalHost Fleet & HA Control-Plane Quorum',
        name_zh: '物理机台账与高可用控制面仲裁健康',
        passed: cpActive.length >= 3 && activeCriticalAlerts.length === 0,
        detail: `${cpActive.length}/3 Control-Plane masters ActiveInCluster · ${activeCriticalAlerts.length} open critical alerts`,
        evidence: `${hosts.length} total BMH servers enrolled`,
      },
      {
        id: 'site_network_lld',
        name: 'Eight-Plane Site Network LLD with OVS-DPDK L2 Isolation',
        name_zh: '8 平面现场网络 LLD 与 OVS-DPDK 二层隔离配置',
        passed: lldOk,
        detail: `Mode=${lld.mode} (${lld.site_name}) · ${lldPlanes.length} isolated network planes`,
        evidence: lldEntries.map(([planeKey, p]) => `${planeKey}:VLAN${p.vlan_id}`).join(', '),
      },
      {
        id: 'node_files_sha256',
        name: 'OS-Layer /node_files SHA-256 Manifest Verification',
        name_zh: 'OS 层 /node_files 17 脚本 SHA-256 指纹验签',
        passed: nodeFilesOk,
        detail: `eph=${ephBundle.total_scripts} (${ephBundle.all_checksums_verified ? 'PASS' : 'FAIL'}) · target=${targetBundle.total_scripts} (${targetBundle.all_checksums_verified ? 'PASS' : 'FAIL'})`,
        evidence: `${ephBundle.total_scripts + targetBundle.total_scripts} scripts verified`,
      },
      {
        id: 'etcd_backup_protection',
        name: 'Etcd Snapshot Freshness & Rollback Restore Point',
        name_zh: 'Etcd 周期快照保活与回滚恢复点完备性',
        passed: etcdOk,
        detail: etcdOk
          ? `Restore point: ${etcdReport!.assessment.restore_point.name} (${etcdReport!.assessment.count} periodic kept)`
          : 'No valid etcd snapshot restore point available',
        evidence: `${etcdReport?.snapshots.length || 0} snapshots tracked under /var/lib/etcd/backups`,
      },
      {
        id: 'offline_addons_packaged',
        name: 'Offline Control-Stack & Addon Vendor Bundles',
        name_zh: '离线控制栈与 CNI/存储/虚拟化 Addon 清单包',
        passed: addonsOk,
        detail: `${addons.total_bundles} bundles / ${addons.total_yaml_files} YAML manifests with SHA-256 digests`,
        evidence: addons.addons.map((a) => `${a.id}(${a.yaml_count})`).join(', '),
      },
      {
        id: 'zero_github_airgap',
        name: 'Zero-GitHub & Local Registry Policy Guard',
        name_zh: '断网 Zero-GitHub 拦截与本地仓库校验门禁',
        passed: airgapOk,
        detail: 'External github.com / ghcr.io blocked; file:///opt/metal3 + registry.metal3.local:5000 allowed',
        evidence: 'Zero-GitHub policy enforced',
      },
    ];

    const passedCount = checks.filter((c) => c.passed).length;
    return {
      verdict: passedCount === checks.length ? 'PASS' : 'FAIL',
      passed_count: passedCount,
      total_count: checks.length,
      cluster_name: cluster?.name || 'ai-superpod-h100-prod',
      generated_at: new Date().toISOString(),
      checks,
    };
  }
}

export const globalDay2LifecycleEngine = new Day2LifecycleEngine();
