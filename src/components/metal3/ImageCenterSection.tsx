/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  CheckCircle2,
  Container,
  Cpu,
  Download,
  Eye,
  FileCheck2,
  HardDrive,
  Layers,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Server,
  Trash2,
  X,
  AlertCircle,
  Play,
  Zap,
  Rocket,
  Terminal,
  PackageCheck,
} from 'lucide-react';
import type {
  ManagedImageCategory,
  ManagedImageEntry,
  ManagedImageRegistryOverview,
} from '../../domain/metal3';
import type {
  ComponentMatrixEntry,
  LockedBinarySpec,
  OsDistributionId,
  OsDistributionSpec,
  OsFactoryBuildJob,
  OsProfileId,
  OsProfileSpec,
  TargetOsFactoryArtifact,
  ValidatedNoCloudSpec,
} from '../../domain/targetOsFactory';

interface TargetOsFactoryOverview {
  simulation_baseline: true;
  default_distro: OsDistributionId;
  architecture_recommendation_zh: string;
  architecture_recommendation_en: string;
  release_lock?: {
    release_id: string;
    kubernetes_version: string;
    cluster_api_version: string;
    metal3_capm3_version: string;
    bmo_version: string;
    ironic_version: string;
    binaries: LockedBinarySpec[];
  };
  component_matrix?: ComponentMatrixEntry[];
  audited_node_files?: Array<{ file: string; sha256: string }>;
  ci_verification?: {
    workflow_path: string;
    iso_inspection_command: string;
    kvm_boot_command: string;
    sandbox_execution_mode: string;
  };
  distros: OsDistributionSpec[];
  profiles: OsProfileSpec[];
  artifacts: TargetOsFactoryArtifact[];
  build_jobs?: OsFactoryBuildJob[];
  storage_status?: {
    backend: 'file_wal' | 'memory';
    file_path: string | null;
    last_saved_at: string | null;
    artifacts_count: number;
    build_jobs_count: number;
  };
  summary: {
    total_artifacts: number;
    active_artifacts: number;
    eph_profile_count?: number;
    baremetal_profile_count?: number;
    ubuntu_count: number;
    debian_count?: number;
    opensuse_count: number;
    k8s_node_profile_count: number;
    vnf_workload_profile_count: number;
    locked_binaries_count?: number;
    total_build_jobs?: number;
  };
}

interface ImageCenterSectionProps {
  language: 'zh' | 'en';
  overview: ManagedImageRegistryOverview | null;
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onRefresh: () => Promise<void> | void;
  onQuickDeployVm?: (image: ManagedImageEntry) => void;
  onQuickDeployPod?: (image: ManagedImageEntry) => void;
  onQuickDeployOsArtifact?: (artifact: TargetOsFactoryArtifact) => void;
  onInspectDeployedTarget?: (target: 'BAREMETAL_OS' | 'KUBEVIRT_VM' | 'POD_OCI') => void;
  onOpenNetworkLld?: () => void;
}

export const ImageCenterSection: React.FC<ImageCenterSectionProps> = ({
  language,
  overview,
  safeJsonFetch,
  onRefresh,
  onQuickDeployVm,
  onQuickDeployPod,
  onQuickDeployOsArtifact,
  onInspectDeployedTarget,
  onOpenNetworkLld,
}) => {
  const [activeSubView, setActiveSubView] = useState<'catalog' | 'os-factory' | 'build-vs-boot'>('catalog');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ManagedImageCategory>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string; textEn?: string } | null>(null);
  const [detailItem, setDetailItem] = useState<ManagedImageEntry | null>(null);

  // Offline OS Image Factory state (3 profiles + single Release Lock)
  const [factoryOverview, setFactoryOverview] = useState<TargetOsFactoryOverview | null>(null);
  const [releaseManifest, setReleaseManifest] = useState<any | null>(null);
  const [buildDistro, setBuildDistro] = useState<OsDistributionId>('ubuntu-24.04');
  const [buildProfile, setBuildProfile] = useState<OsProfileId>('KUBEVIRT_WORKLOAD_VNF');
  const [buildFormat, setBuildFormat] = useState<'iso' | 'qcow2' | 'raw'>('qcow2');
  const [buildArch, setBuildArch] = useState<'amd64' | 'arm64'>('amd64');
  const [buildVersion, setBuildVersion] = useState<string>('v2.6.0');
  const [buildK8sVersion, setBuildK8sVersion] = useState<string>('');
  const [buildStorageClass, setBuildStorageClass] = useState<'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none'>('rook-ceph-rbd-external');
  const [buildingFactory, setBuildingFactory] = useState<boolean>(false);
  const [factoryBusyId, setFactoryBusyId] = useState<string | null>(null);
  const [selectedArtifactDetail, setSelectedArtifactDetail] = useState<TargetOsFactoryArtifact | null>(null);
  const [autoBuildingAll, setAutoBuildingAll] = useState<boolean>(false);
  const [autoBuildReport, setAutoBuildReport] = useState<{
    build_run_id: string;
    version: string;
    os_count: number;
    pod_count: number;
    stages: Array<{ step: string; status: string; detail: string }>;
  } | null>(null);
  const [deployingTarget, setDeployingTarget] = useState<string | null>(null);
  const [deployResults, setDeployResults] = useState<{
    BAREMETAL_OS?: { resource_name: string; status: string; artifact_name: string };
    KUBEVIRT_VM?: { resource_name: string; status: string; artifact_name: string };
    POD_OCI?: { resource_name: string; status: string; artifact_name: string };
  }>({});
  const [podOciName, setPodOciName] = useState<string>('5gc-smf-edge');
  const [podOciPool, setPodOciPool] = useState<string>('pool2');
  const [podOciVersion, setPodOciVersion] = useState<string>('v2.6.0');
  const [podOciArch, setPodOciArch] = useState<'amd64' | 'arm64'>('amd64');
  const [podOciBaseImage, setPodOciBaseImage] = useState<string>('registry.metal3.local:5000/base/ubuntu-24.04-minimal:24.04');
  const [podOciPackages, setPodOciPackages] = useState<string>('');
  const [podOciPorts, setPodOciPorts] = useState<string>('8080,9090');
  const [showPodAdvanced, setShowPodAdvanced] = useState<boolean>(false);
  const [buildingPodOci, setBuildingPodOci] = useState<boolean>(false);

  const [buildJobs, setBuildJobs] = useState<OsFactoryBuildJob[]>([]);
  const [selectedBuildJob, setSelectedBuildJob] = useState<OsFactoryBuildJob | null>(null);
  const [detailBundle, setDetailBundle] = useState<any | null>(null);
  const [loadingDetailBundle, setLoadingDetailBundle] = useState<boolean>(false);
  const [downloadingArtifactId, setDownloadingArtifactId] = useState<string | null>(null);

  // Boot-Time cloudInitNoCloud validator state
  const [ncVmName, setNcVmName] = useState<string>('vnf-upf-node-01');
  const [ncProfile, setNcProfile] = useState<'KUBEVIRT_WORKLOAD_VNF' | 'KUBEVIRT_TARGET_K8S_NODE'>('KUBEVIRT_WORKLOAD_VNF');
  const [ncDistro, setNcDistro] = useState<'ubuntu-24.04' | 'opensuse-leap-15.6'>('ubuntu-24.04');
  const [ncIpCidr, setNcIpCidr] = useState<string>('10.250.10.81/24');
  const [ncNtpServer, setNcNtpServer] = useState<string>('10.240.10.20');
  const [ncExtra, setNcExtra] = useState<string>('');
  const [ncValidating, setNcValidating] = useState<boolean>(false);
  const [ncError, setNcError] = useState<string | null>(null);
  const [ncResult, setNcResult] = useState<ValidatedNoCloudSpec | null>(null);

  const [selectedBmImageKey, setSelectedBmImageKey] = useState<string>('artifact:fact-baremetal-ubuntu-v1.35.0');
  const [selectedVmImageKey, setSelectedVmImageKey] = useState<string>('artifact:fact-ubuntu-vnf-v2.6.0');
  const [selectedPodImageId, setSelectedPodImageId] = useState<string>('pod-5gc-amf-cnf');
  const [siteLldSummary, setSiteLldSummary] = useState<{
    mode: 'SITE_LLD' | 'SYSTEM_DEFAULT';
    site_name: string;
    k8s_vlan: number;
    data_vlan: number;
    pxe_vlan: number;
  } | null>(null);
  const [upstreamPlans, setUpstreamPlans] = useState<{
    source_repository: string;
    default_profile: string;
    profiles: Array<{
      profile: string;
      kind: string;
      builder: string;
      profile_sha256: string;
      boot_installs_packages: boolean;
      identity_injection: string;
      required_binaries: string[];
      binary_locks: Array<{ name: string; version: string; sha256: string }>;
      node_files: { install_path: string; required: boolean };
      postflight_preview: string;
    }>;
  } | null>(null);
  const [selectedPostflightModal, setSelectedPostflightModal] = useState<{ profile: string; script: string } | null>(null);

  const loadFactoryOverview = useCallback(async () => {
    const [ovRes, rmRes, lldRes, upRes, buildsRes] = await Promise.all([
      safeJsonFetch('/api/v1/metal3/os-factory/overview'),
      safeJsonFetch('/api/v1/metal3/os-factory/release-manifest'),
      safeJsonFetch('/api/v1/metal3/network/lld'),
      safeJsonFetch('/api/v1/metal3/os-factory/upstream-plans'),
      safeJsonFetch('/api/v1/metal3/os-factory/builds?limit=25'),
    ]);
    if (ovRes?.ok && ovRes?.data) {
      setFactoryOverview(ovRes.data);
      if (Array.isArray(ovRes.data.build_jobs) && !buildsRes?.ok) {
        setBuildJobs(ovRes.data.build_jobs);
      }
    }
    if (buildsRes?.ok && Array.isArray(buildsRes?.data?.items)) {
      setBuildJobs(buildsRes.data.items);
    }
    if (rmRes?.ok && rmRes?.data) {
      setReleaseManifest(rmRes.data);
    }
    if (lldRes?.ok && lldRes?.data?.active) {
      const a = lldRes.data.active;
      setSiteLldSummary({
        mode: a.mode,
        site_name: a.site_name,
        k8s_vlan: a.planes?.k8s_init?.vlan_id ?? 100,
        data_vlan: a.planes?.external_data?.vlan_id ?? 200,
        pxe_vlan: a.planes?.pxe_provisioning?.vlan_id ?? 101,
      });
    }
    if (upRes?.ok && upRes?.data) {
      setUpstreamPlans(upRes.data);
    }
  }, [safeJsonFetch]);

  useEffect(() => {
    void loadFactoryOverview();
  }, [loadFactoryOverview]);

  useEffect(() => {
    const locked = factoryOverview?.release_lock?.kubernetes_version;
    if (locked) {
      setBuildK8sVersion((prev) => prev || locked);
      setFormK8sVersion((prev) => prev || locked);
    }
  }, [factoryOverview?.release_lock?.kubernetes_version]);

  useEffect(() => {
    if (!detailItem) {
      setDetailBundle(null);
      return;
    }
    let cancelled = false;
    setLoadingDetailBundle(true);
    void safeJsonFetch(`/api/v1/metal3/images/${encodeURIComponent(detailItem.id)}/bundle`).then((res) => {
      if (!cancelled) {
        if (res?.ok && res?.data) setDetailBundle(res.data);
        setLoadingDetailBundle(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [detailItem, safeJsonFetch]);

  const downloadTextFile = (filename: string, content: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleRefreshAll = async () => {
    await Promise.all([Promise.resolve(onRefresh()), loadFactoryOverview()]);
  };

  // Register modal state
  const [showRegisterModal, setShowRegisterModal] = useState<boolean>(false);
  const [formCategory, setFormCategory] = useState<ManagedImageCategory>('VM_DISK');
  const [formName, setFormName] = useState<string>('');
  const [formVersion, setFormVersion] = useState<string>('v1.0.0-offline');
  const [formFormat, setFormFormat] = useState<ManagedImageEntry['format']>('qcow2');
  const [formArch, setFormArch] = useState<'amd64' | 'arm64'>('amd64');
  const [formSize, setFormSize] = useState<string>('6.4 GB');
  const [formPool, setFormPool] = useState<ManagedImageEntry['target_pool']>('pool1');
  const [formSourceUri, setFormSourceUri] = useState<string>('');
  const [formK8sVersion, setFormK8sVersion] = useState<string>('');
  const [formStorageClass, setFormStorageClass] = useState<'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none'>('rook-ceph-rbd-external');
  const [formCdiTemplate, setFormCdiTemplate] = useState<string>('');
  const [formHugePages, setFormHugePages] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const normalizedOverview = useMemo(() => {
    if (!overview || typeof overview !== 'object') return null;
    const items = Array.isArray(overview.items) ? overview.items : [];
    const rawSummary: any = (overview as any).summary && typeof (overview as any).summary === 'object' ? (overview as any).summary : {};
    return {
      ...overview,
      items,
      local_oci_registry: overview.local_oci_registry || 'registry.metal3.local:5000',
      ironic_http_root: overview.ironic_http_root || 'http://10.240.10.20:6180/images',
      cdi_storage_class: overview.cdi_storage_class || 'rook-ceph-rbd-external',
      simulation_baseline: true,
      summary: {
        total_images: Number(rawSummary.total_images ?? items.length),
        k8s_node_os_count: Number(rawSummary.k8s_node_os_count ?? items.filter((i: any) => i.category === 'K8S_NODE_OS').length),
        pod_container_count: Number(rawSummary.pod_container_count ?? items.filter((i: any) => i.category === 'POD_CONTAINER').length),
        vm_disk_count: Number(rawSummary.vm_disk_count ?? items.filter((i: any) => i.category === 'VM_DISK').length),
        verified_count: Number(rawSummary.verified_count ?? items.filter((i: any) => i.checksum_verified).length),
        preheated_ratio_percent: Number(rawSummary.preheated_ratio_percent ?? 0),
      },
    };
  }, [overview]);
  const items = normalizedOverview?.items ?? [];

  const baremetalDeployOptions = useMemo(() => {
    const artOpts = (factoryOverview?.artifacts || [])
      .filter((a) => a.profile === 'TARGET_BAREMETAL_OS' || a.profile === 'EPH_LIVE_OS')
      .map((a) => ({ key: `artifact:${a.id}`, label: `${a.name} (${a.profile === 'EPH_LIVE_OS' ? 'EPH ISO' : a.k8s_version || 'Target OS'})` }));
    const catOpts = items
      .filter((i) => i.category === 'K8S_NODE_OS')
      .map((i) => ({ key: `image:${i.id}`, label: `${i.name} (${i.version})` }));
    return [...artOpts, ...catOpts];
  }, [factoryOverview, items]);

  const vmDeployOptions = useMemo(() => {
    const artOpts = (factoryOverview?.artifacts || [])
      .filter((a) => a.profile === 'KUBEVIRT_WORKLOAD_VNF' || a.profile === 'KUBEVIRT_TARGET_K8S_NODE')
      .map((a) => ({ key: `artifact:${a.id}`, label: `${a.name} (${a.profile === 'KUBEVIRT_TARGET_K8S_NODE' ? 'K8s Node VM' : 'VNF'})` }));
    const catOpts = items
      .filter((i) => i.category === 'VM_DISK')
      .map((i) => ({ key: `image:${i.id}`, label: `${i.name} (${i.version})` }));
    return [...artOpts, ...catOpts];
  }, [factoryOverview, items]);

  const podDeployOptions = useMemo(
    () => items.filter((i) => i.category === 'POD_CONTAINER').map((i) => ({ id: i.id, label: `${i.name} (${i.version})` })),
    [items],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.version} ${item.source_uri} ${item.target_pool} ${item.build_policy}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, categoryFilter, searchQuery]);

  const handleCategorySwitch = (nextCat: ManagedImageCategory) => {
    setFormCategory(nextCat);
    setModalError(null);
    if (nextCat === 'POD_CONTAINER') {
      setFormFormat('oci-tar');
      setFormPool('pool2');
      setFormSize('240 MB');
      setFormStorageClass('none');
      setFormHugePages(false);
    } else if (nextCat === 'VM_DISK') {
      setFormFormat('qcow2');
      setFormPool('pool1');
      setFormSize('6.4 GB');
      setFormStorageClass('rook-ceph-rbd-external');
      setFormHugePages(true);
    } else {
      setFormFormat('qcow2');
      setFormPool('control-plane');
      setFormSize('3.8 GB');
      setFormStorageClass('none');
      setFormHugePages(false);
    }
  };

  const handleAction = async (item: ManagedImageEntry, action: 'verify' | 'preheat') => {
    setBusyId(item.id);
    setNotice(null);
    try {
      if (action === 'verify') {
        if (!/^https?:\/\//i.test(item.source_uri)) {
          throw new Error(
            language === 'zh'
              ? '该镜像没有可下载的 http(s) 源地址，无法计算真实 SHA-256。'
              : 'This image has no downloadable http(s) source, so a real SHA-256 cannot be computed.',
          );
        }
        const digestRes = await safeJsonFetch('/api/v1/metal3/images/remote-digest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: item.source_uri }),
        });
        if (!digestRes?.ok || !digestRes?.data) {
          throw new Error(digestRes?.error?.message || 'Remote digest failed');
        }
        const expected = item.sha256.replace(/^sha256:/i, '').toLowerCase();
        const actual = String(digestRes.data.sha256 || '').toLowerCase();
        const matched = expected === actual;
        setNotice({
          type: matched ? 'success' : 'error',
          text:
            language === 'zh'
              ? matched
                ? `「${item.name}」远端 SHA-256 校验通过：${actual}`
                : `「${item.name}」SHA-256 不匹配，期望 ${expected || '(空)'}，实际 ${actual}`
              : matched
                ? `Remote SHA-256 verified for '${item.name}': ${actual}`
                : `SHA-256 mismatch for '${item.name}': expected ${expected || '(empty)'}, got ${actual}`,
        });
        return;
      }
      const res = await safeJsonFetch(`/api/v1/metal3/images/${encodeURIComponent(item.id)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res?.ok && res?.data) {
        setNotice({
          type: 'success',
          text:
            action === 'preheat'
              ? language === 'zh'
                ? `已完成「${item.name}」向 ${res.data.total_target_nodes} 台目标节点 (${res.data.target_pool}) 的离线预热分发。`
                : `Preheated '${item.name}' across ${res.data.total_target_nodes} nodes in pool '${res.data.target_pool}'.`
              : language === 'zh'
                ? `已通过「${item.name}」SHA-256 校验与离线溯源验证。`
                : `Verified SHA-256 checksum & offline provenance for '${item.name}'.`,
        });
        await onRefresh();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || (language === 'zh' ? '镜像操作执行失败' : 'Image action failed'),
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSignImage = async (item: ManagedImageEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const signed = await safeJsonFetch('/api/v1/metal3/images/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artifact_id: item.id, name: item.name, sha256: item.sha256 }),
      });
      if (!signed?.ok || !signed?.data) {
        throw new Error(signed?.error?.message || 'Image signing failed');
      }
      const verified = await safeJsonFetch('/api/v1/metal3/images/verify-signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          artifact_id: item.id,
          name: item.name,
          sha256: item.sha256,
          signature: signed.data.signature,
        }),
      });
      const valid = Boolean(verified?.data?.valid);
      setNotice({
        type: valid ? 'success' : 'error',
        text: valid
          ? language === 'zh'
            ? `「${item.name}」已用 Ed25519 签名并通过校验，Key ID ${signed.data.key_id}。`
            : `'${item.name}' signed with Ed25519 and verified. Key ID ${signed.data.key_id}.`
          : language === 'zh'
            ? `「${item.name}」签名校验失败。`
            : `Signature verification failed for '${item.name}'.`,
      });
      await onRefresh();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Image signing failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleScanImage = async (item: ManagedImageEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const target = item.source_uri.startsWith('registry://')
        ? item.source_uri.slice('registry://'.length)
        : item.source_uri;
      const queued = await safeJsonFetch('/api/v1/metal3/images/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, async: true }),
      });
      if (!queued?.ok || !queued?.data?.id) {
        throw new Error(queued?.error?.message || 'Trivy scan could not be queued');
      }
      const jobId = String(queued.data.id);
      let data: any = null;
      for (let attempt = 0; attempt < 400; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const polled = await safeJsonFetch(`/api/v1/metal3/images/scans/${encodeURIComponent(jobId)}`);
        if (!polled?.ok || !polled?.data) {
          throw new Error(polled?.error?.message || 'Trivy scan status is unavailable');
        }
        if (polled.data.status === 'SUCCEEDED') {
          data = polled.data.result;
          break;
        }
        if (polled.data.status === 'FAILED') {
          throw new Error(polled.data.error || 'Trivy scan failed');
        }
      }
      if (!data) {
        throw new Error('Trivy scan did not finish within 20 minutes');
      }
      setNotice({
        type: data.critical > 0 ? 'error' : 'success',
        text:
          language === 'zh'
            ? `「${item.name}」Trivy 扫描完成：Critical ${data.critical} / High ${data.high} / Medium ${data.medium} / Low ${data.low}，共 ${data.total} 个漏洞。`
            : `Trivy scan for '${item.name}': Critical ${data.critical} / High ${data.high} / Medium ${data.medium} / Low ${data.low}, ${data.total} total.`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Trivy scan failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: ManagedImageEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/images/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      if (res?.ok) {
        setNotice({
          type: 'success',
          text: language === 'zh' ? `已从镜像中心移除「${item.name}」。` : `Removed image '${item.name}'.`,
        });
        if (detailItem?.id === item.id) setDetailItem(null);
        await onRefresh();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || (language === 'zh' ? '受保护基线镜像不可删除' : 'Protected baseline image cannot be deleted'),
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const trimmedName = formName.trim();
    if (trimmedName.length < 3) {
      setModalError(language === 'zh' ? '镜像名称长度至少需要 3 个字符。' : 'Image name must be at least 3 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          category: formCategory,
          format: formFormat,
          version: formVersion.trim() || 'v1.0.0-offline',
          arch: formArch,
          size_display: formSize.trim() || undefined,
          source_uri: formSourceUri.trim() || undefined,
          target_pool: formPool,
          k8s_version: formCategory === 'K8S_NODE_OS' ? formK8sVersion.trim() : undefined,
          storage_class: formCategory === 'VM_DISK' ? formStorageClass : 'none',
          cdi_datavolume_template: formCategory === 'VM_DISK' ? formCdiTemplate.trim() || undefined : undefined,
          hugepages_required: formHugePages,
        }),
      });

      if (res?.ok && res?.data) {
        setShowRegisterModal(false);
        setFormName('');
        setFormSourceUri('');
        setFormCdiTemplate('');
        setNotice({
          type: 'success',
          text:
            language === 'zh'
              ? `已成功注册离线镜像「${res.data.name}」至 ${res.data.target_pool} 调度仓库。`
              : `Registered offline image '${res.data.name}' for target pool '${res.data.target_pool}'.`,
        });
        await onRefresh();
      } else {
        setModalError(res?.error?.message || (language === 'zh' ? '镜像注册被策略拦截' : 'Image registration rejected'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleFactoryBuildSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuildingFactory(true);
    setNotice(null);
    try {
      const includesK8s =
        buildProfile === 'EPH_LIVE_OS' ||
        buildProfile === 'TARGET_BAREMETAL_OS' ||
        buildProfile === 'KUBEVIRT_TARGET_K8S_NODE';
      const res = await safeJsonFetch('/api/v1/metal3/os-factory/builds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          distro: buildDistro,
          profile: buildProfile,
          format: buildFormat,
          arch: buildArch,
          version: buildVersion.trim() || 'v2.6.0',
          k8s_version: includesK8s ? buildK8sVersion.trim() || factoryOverview?.release_lock?.kubernetes_version || '' : undefined,
          storage_class: buildStorageClass,
        }),
      });
      if (res?.ok && res?.data?.build_job && !res?.data?.artifact) {
        const startedJob = res.data.build_job;
        setNotice({
          type: 'success',
          text: `真实镜像构建已启动：${startedJob.id}。正在执行 Python 离线镜像工厂，可在构建任务中查看实时日志。`,
          textEn: `Real image build started: ${startedJob.id}. The Python offline factory is running with live logs.`,
        });
        let finished = false;
        for (let attempt = 0; attempt < 240; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          const polled = await safeJsonFetch(`/api/v1/metal3/os-factory/builds/${encodeURIComponent(startedJob.id)}`);
          if (!polled?.ok || !polled?.data) break;
          const job = polled.data;
          if (job.status === 'PASSED') {
            finished = true;
            setNotice({
              type: 'success',
              text: `真实构建完成：${job.target_name}，SHA-256 ${String(job.sha256 || '').slice(0, 16)}…，已写入 OS 镜像制品库。`,
              textEn: `Real build completed: ${job.target_name}, SHA-256 ${String(job.sha256 || '').slice(0, 16)}…, stored as an OS artifact.`,
            });
            await loadFactoryOverview();
            break;
          }
          if (job.status === 'FAILED') {
            finished = true;
            const last = Array.isArray(job.logs) ? job.logs[job.logs.length - 1]?.message : '';
            setNotice({
              type: 'error',
              text: `真实构建失败：${last || '请查看构建日志'}`,
              textEn: `Real build failed: ${last || 'inspect the build job logs'}`,
            });
            await loadFactoryOverview();
            break;
          }
        }
        if (!finished) {
          setNotice({
            type: 'success',
            text: `构建任务 ${startedJob.id} 仍在运行，已超过 20 分钟；可稍后在构建任务列表查看结果。`,
            textEn: `Build job ${startedJob.id} is still running after 20 minutes; inspect it later in the build job list.`,
          });
        }
        return;
      }
      if (res?.ok && res?.data?.artifact) {
        const art: TargetOsFactoryArtifact = res.data.artifact;
        if (art.profile === 'TARGET_BAREMETAL_OS' || art.profile === 'EPH_LIVE_OS') {
          setSelectedBmImageKey(`artifact:${art.id}`);
        } else {
          setSelectedVmImageKey(`artifact:${art.id}`);
        }
        setNotice({
          type: 'success',
          text: `OS 镜像工厂已构建并发布「${art.name}」(${art.distro} · ${art.profile})，SHA-256 与 SPDX SBOM 校验通过，Zero EPH 凭据零残留。`,
          textEn: `Built & published '${art.name}' (${art.distro} · ${art.profile}) with verified SHA-256, SPDX SBOM & zero EPH secrets.`,
        });
        await handleRefreshAll();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || 'OS 镜像构建失败',
          textEn: res?.error?.message || 'OS Image Factory build failed',
        });
      }
    } finally {
      setBuildingFactory(false);
    }
  };

  const handleFactoryArtifactAction = async (
    artifact: TargetOsFactoryArtifact,
    action: 'promote' | 'rollback' | 'validate-sbom',
  ) => {
    setFactoryBusyId(artifact.id);
    setNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/os-factory/artifacts/${encodeURIComponent(artifact.id)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res?.ok && res?.data) {
        setNotice({
          type: 'success',
          text: res.data.message || `${action} succeeded`,
        });
        await loadFactoryOverview();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || (language === 'zh' ? 'OS 镜像生命周期操作失败' : 'OS artifact action failed'),
        });
      }
    } finally {
      setFactoryBusyId(null);
    }
  };

  const handleAutoBuildAll = async () => {
    setAutoBuildingAll(true);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/os-factory/auto-build-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: buildVersion.trim() || 'v2.6.0',
          k8s_version: buildK8sVersion.trim() || factoryOverview?.release_lock?.kubernetes_version || '',
          arch: buildArch,
          storage_class: buildStorageClass,
        }),
      });
      if (res?.ok && res?.data?.build_job && !res?.data?.os_artifacts) {
        const suite = res.data.build_job;
        setNotice({
          type: 'success',
          text: `真实 OS 镜像套件已启动：${suite.id}。四个 Profile 将按顺序执行，可在构建任务中查看日志。`,
          textEn: `Real OS image suite started: ${suite.id}. Four profiles run sequentially with live logs.`,
        });
        let finished = false;
        for (let attempt = 0; attempt < 360; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          const polled = await safeJsonFetch(`/api/v1/metal3/os-factory/auto-build-all/${encodeURIComponent(suite.id)}`);
          if (!polled?.ok || !polled?.data) break;
          const job = polled.data.build_job;
          if (job.status === 'PASSED') {
            finished = true;
            setAutoBuildReport({
              build_run_id: job.id,
              version: job.version,
              os_count: (polled.data.os_artifacts || []).length,
              pod_count: (polled.data.pod_oci_images || []).length,
              stages: polled.data.stages || [],
            });
            setNotice({
              type: 'success',
              text: `离线 OS 镜像套件完成：${(polled.data.os_artifacts || []).length} 个制品已验签入库。Pod OCI 镜像未构建，控制面未配置 buildah/Registry 流水线。`,
              textEn: `Offline OS suite completed: ${(polled.data.os_artifacts || []).length} verified artifacts registered. Pod OCI images were not built because no buildah/registry pipeline is configured.`,
            });
            await handleRefreshAll();
            break;
          }
          if (job.status === 'FAILED') {
            finished = true;
            const last = (job.logs || [])[(job.logs || []).length - 1]?.message || '请查看构建日志';
            setNotice({
              type: 'error',
              text: `离线 OS 镜像套件失败：${last}`,
              textEn: `Offline OS suite failed: ${last}`,
            });
            await handleRefreshAll();
            break;
          }
        }
        if (!finished) {
          setNotice({
            type: 'success',
            text: `套件 ${suite.id} 仍在运行，已超过 30 分钟；可稍后在构建任务列表查看。`,
            textEn: `Suite ${suite.id} is still running after 30 minutes; inspect it later in the build job list.`,
          });
        }
        return;
      }
      if (res?.ok && res?.data) {
        const d = res.data;
        const builtBm = (d.os_artifacts || []).find((a: any) => a.profile === 'TARGET_BAREMETAL_OS');
        const builtVm = (d.os_artifacts || []).find((a: any) => a.profile === 'KUBEVIRT_WORKLOAD_VNF' || a.profile === 'KUBEVIRT_TARGET_K8S_NODE');
        const builtPool2Pod = (d.pod_oci_images || []).find((p: any) => p.target_pool === 'pool2') || d.pod_oci_images?.[0];
        if (builtBm?.id) setSelectedBmImageKey(`artifact:${builtBm.id}`);
        if (builtVm?.id) setSelectedVmImageKey(`artifact:${builtVm.id}`);
        if (builtPool2Pod?.id) setSelectedPodImageId(builtPool2Pod.id);
        setAutoBuildReport({
          build_run_id: d.build_run_id,
          version: d.version,
          os_count: (d.os_artifacts || []).length,
          pod_count: (d.pod_oci_images || []).length,
          stages: d.stages || [],
        });
        setNotice({
          type: 'success',
          text: `全自动构建流水线完成：已生成 ${(d.os_artifacts || []).length} 个离线 OS 镜像（EPH Live ISO · 裸金属 Target OS · KubeVirt VNF & K8s VM）与 ${(d.pod_oci_images || []).length} 个 Pod OCI 容器镜像 (${d.version})，已自动预选至下方部署面板，可直接点击部署。`,
          textEn: `Full-auto build completed: ${(d.os_artifacts || []).length} OS images (EPH Live ISO · Bare-Metal Target OS · KubeVirt VNF & K8s VM) and ${(d.pod_oci_images || []).length} Pod OCI images (${d.version}) auto-selected below and ready to deploy.`,
        });
        await handleRefreshAll();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || '全自动构建流水线执行失败',
          textEn: res?.error?.message || 'Full-auto build pipeline failed',
        });
      }
    } finally {
      setAutoBuildingAll(false);
    }
  };

  const handleBuildPodOci = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuildingPodOci(true);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/images/build-pod-oci', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: podOciName.trim() || '5gc-smf-edge',
          target_pool: podOciPool,
          version: podOciVersion.trim() || 'v2.6.0',
          arch: podOciArch,
          base_image: podOciBaseImage.trim() || undefined,
          packages: podOciPackages
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean),
          ports: podOciPorts
            .split(',')
            .map((p) => Number(p.trim()))
            .filter((n) => Number.isInteger(n) && n > 0),
        }),
      });
      const job = res?.data?.build_job;
      if (!res?.ok || !job?.id) {
        setNotice({
          type: 'error',
          text: res?.error?.message || 'Pod OCI 构建命令下发失败',
          textEn: res?.error?.message || 'Pod OCI build command was rejected',
        });
        return;
      }
      setNotice({
        type: 'success',
        text: `Pod OCI 构建命令已下发给 Agent（${job.id}），正在等待真实 buildah 结果。`,
        textEn: `Pod OCI build command dispatched to the Agent (${job.id}); waiting for the real buildah result.`,
      });
      for (let attempt = 0; attempt < 240; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const polled = await safeJsonFetch(`/api/v1/metal3/images/build-pod-oci/${encodeURIComponent(job.id)}`);
        const current = polled?.data?.build_job;
        if (current?.status === 'PASSED' && polled?.data?.image) {
          setSelectedPodImageId(polled.data.image.id);
          setNotice({
            type: 'success',
            text: `Pod OCI 镜像「${current.target_name}」由 Agent 真实构建并登记，镜像引用 ${polled.data.image.source_uri}。`,
            textEn: `Pod OCI image '${current.target_name}' was built and registered by the Agent: ${polled.data.image.source_uri}.`,
          });
          await handleRefreshAll();
          return;
        }
        if (current?.status === 'FAILED') {
          const last = (current.logs || [])[(current.logs || []).length - 1]?.message || '请查看构建日志';
          setNotice({
            type: 'error',
            text: `Pod OCI 构建失败：${last}`,
            textEn: `Pod OCI build failed: ${last}`,
          });
          await handleRefreshAll();
          return;
        }
      }
      setNotice({
        type: 'error',
        text: `Pod OCI 构建任务 ${job.id} 在 20 分钟内未返回结果，请到构建任务里查看 Agent 日志。`,
        textEn: `Pod OCI build ${job.id} did not return within 20 minutes; inspect the Agent logs.`,
      });
    } finally {
      setBuildingPodOci(false);
    }
  };

  const handleDownloadArtifactBundle = async (artifact: TargetOsFactoryArtifact) => {
    setDownloadingArtifactId(artifact.id);
    setNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/os-factory/artifacts/${encodeURIComponent(artifact.id)}/bundle`);
      if (res?.ok && res?.data) {
        downloadTextFile(
          `${artifact.name}-offline-bundle.json`,
          JSON.stringify(res.data, null, 2),
          'application/json;charset=utf-8',
        );
        setNotice({
          type: 'success',
          text: `已导出「${artifact.name}」离线构建包（含 Manifest、SPDX-2.3 SBOM、SHA-256 与 Dockerfile 配方）。`,
          textEn: `Exported offline artifact bundle for '${artifact.name}' (Manifest + SPDX-2.3 SBOM + SHA-256 + Dockerfile).`,
        });
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || (language === 'zh' ? '导出离线制品包失败' : 'Failed to export artifact bundle'),
        });
      }
    } finally {
      setDownloadingArtifactId(null);
    }
  };

  const handleValidateNoCloud = async (e: React.FormEvent) => {
    e.preventDefault();
    setNcValidating(true);
    setNcError(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/os-factory/nocloud/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vm_name: ncVmName.trim(),
          profile: ncProfile,
          distro: ncDistro,
          ip_cidr: ncIpCidr.trim(),
          ntp_server: ncNtpServer.trim(),
          custom_cloud_init_extra: ncExtra.trim() || undefined,
        }),
      });
      if (res?.ok && res?.data) {
        setNcResult(res.data);
      } else {
        setNcResult(null);
        setNcError(res?.error?.message || (language === 'zh' ? 'NoCloud 配置校验未通过' : 'NoCloud validation failed'));
      }
    } finally {
      setNcValidating(false);
    }
  };

  const handleOneClickDeploy = async (
    targetType: 'BAREMETAL_OS' | 'KUBEVIRT_VM' | 'POD_OCI',
    opts?: { artifactId?: string; imageId?: string; label?: string },
  ) => {
    const busyKey = `${targetType}:${opts?.artifactId || opts?.imageId || 'default'}`;
    setDeployingTarget(busyKey);
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/os-factory/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: targetType,
          artifact_id: opts?.artifactId,
          image_id: opts?.imageId,
        }),
      });
      if (res?.ok && res?.data) {
        const d = res.data;
        setDeployResults((prev) => ({
          ...prev,
          [targetType]: {
            resource_name: d.resource_name,
            status: d.status,
            artifact_name: d.artifact_name,
          },
        }));
        setNotice({
          type: 'success',
          text:
            targetType === 'BAREMETAL_OS'
              ? `裸机 OS 集群「${d.resource_name}」部署成功（预置 kubeadm/kubelet ${d.k8s_version || 'v1.35.0'} · 状态: ${d.status}）。`
              : targetType === 'KUBEVIRT_VM'
                ? `KubeVirt 虚机「${d.resource_name}」部署成功（Pool 1 · Rook-Ceph CDI PVC · 状态: ${d.status}）。`
                : `Pod 工作负载「${d.resource_name}」部署成功（Pool 2 · imagePullPolicy: Never · 状态: ${d.status}）。`,
          textEn:
            targetType === 'BAREMETAL_OS'
              ? `Bare-Metal OS cluster '${d.resource_name}' deployed cleanly (${d.k8s_version || 'v1.35.0'} · ${d.status}).`
              : targetType === 'KUBEVIRT_VM'
                ? `KubeVirt VM '${d.resource_name}' deployed on Pool 1 via CDI PVC (${d.status}).`
                : `Pod workload '${d.resource_name}' deployed on Pool 2 with air-gapped OCI (${d.status}).`,
        });
        await handleRefreshAll();
      } else {
        setNotice({
          type: 'error',
          text: res?.error?.message || '一键部署失败',
          textEn: res?.error?.message || 'One-click deployment failed',
        });
      }
    } finally {
      setDeployingTarget(null);
    }
  };

  const categoryBadge = (cat: ManagedImageCategory) => {
    if (cat === 'K8S_NODE_OS') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[11px] font-semibold whitespace-nowrap">
          <HardDrive className="w-3 h-3" />
          K8s Node OS
        </span>
      );
    }
    if (cat === 'POD_CONTAINER') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[11px] font-semibold whitespace-nowrap">
          <Container className="w-3 h-3" />
          Pod OCI
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-semibold whitespace-nowrap">
        <Monitor className="w-3 h-3" />
        VM Disk (CDI)
      </span>
    );
  };

  if (!normalizedOverview) {
    return (
      <div className="p-6 rounded-xl bg-white border border-slate-200 text-xs text-slate-500 font-mono">
        {language === 'zh' ? '正在加载 K8s · Pod · VM 统一镜像管理中心...' : 'Loading unified K8s / Pod / VM Image Center...'}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 1. Steel-Slate Hero Banner & Dark Carbon KPI Strip */}
      <div className="rounded-2xl overflow-hidden border border-[#365779] shadow-sm">
        <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] px-6 py-5 text-white">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white font-semibold">
                  Zero-GitHub Offline Artifact Hub · Simulation Baseline
                </span>
                <span className="text-white/75">OCI: {normalizedOverview.local_oci_registry}</span>
                <span className="text-white/40">|</span>
                <span className="text-white/75">HTTP: {normalizedOverview.ironic_http_root}</span>
              </div>
              <h2 className="text-xl font-bold tracking-tight">
                {language === 'zh'
                  ? 'K8s 节点 OS · Pod 容器 OCI · VM 虚机黄金镜像管理中心'
                  : 'Unified K8s Node OS, Pod OCI & VM Golden Image Center'}
              </h2>
              <p className="text-xs text-white/85 max-w-3xl leading-relaxed">
                {language === 'zh'
                  ? '统一纳管控制面/工作池预内置 kubeadm & kubelet 的裸金属 Node OS、私有源 imagePullPolicy: Never 的容器 Pod OCI，以及基于 Rook-Ceph External (10.241.10.0/24) KubeVirt CDI 的 VNF 虚机磁盘镜像。'
                  : 'Central offline registry managing pre-baked K8s Node OS images, private air-gap Pod OCI containers (imagePullPolicy: Never), and KubeVirt CDI VM golden disks backed by Rook-Ceph External.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                disabled={autoBuildingAll}
                onClick={() => void handleAutoBuildAll()}
                className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Zap className="w-4 h-4" />
                <span>
                  {autoBuildingAll
                    ? language === 'zh'
                      ? '全自动构建中...'
                      : 'Auto-Building...'
                    : language === 'zh'
                      ? '一键全自动构建 (OS · Pod · VM)'
                      : 'Auto-Build All (OS · Pod · VM)'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleRefreshAll()}
                className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? '刷新状态' : 'Refresh'}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveSubView('os-factory')}
                className="px-3.5 py-2 rounded-lg bg-[#14171C] hover:bg-slate-900 text-emerald-300 border border-white/20 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? 'OS 镜像构建工厂' : 'OS Image Factory'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowRegisterModal(true);
                }}
                className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>{language === 'zh' ? '注册离线镜像' : 'Register Image'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Carbon Dock KPI Bar (#14171C) */}
        <div className="bg-[#14171C] text-white px-6 py-3.5 grid grid-cols-2 sm:grid-cols-5 gap-4 border-t border-white/10">
          <div>
            <div className="text-[11px] text-slate-400">{language === 'zh' ? '纳管镜像总数' : 'Total Images'}</div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5">{normalizedOverview.summary.total_images}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{language === 'zh' ? 'K8s 节点 OS' : 'K8s Node OS'}</div>
            <div className="text-lg font-bold font-mono tabular-nums text-sky-300 mt-0.5">
              {normalizedOverview.summary.k8s_node_os_count}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{language === 'zh' ? 'Pod 容器 OCI' : 'Pod OCI'}</div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
              {normalizedOverview.summary.pod_container_count}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{language === 'zh' ? 'VM 虚机 Disk (CDI)' : 'VM Disk (CDI)'}</div>
            <div className="text-lg font-bold font-mono tabular-nums text-amber-300 mt-0.5">
              {normalizedOverview.summary.vm_disk_count}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">{language === 'zh' ? '校验与节点预热率' : 'Verified & Preheated'}</div>
            <div className="text-lg font-bold font-mono tabular-nums text-[#00A971] mt-0.5">
              {normalizedOverview.summary.verified_count}/{normalizedOverview.summary.total_images} · {normalizedOverview.summary.preheated_ratio_percent}%
            </div>
          </div>
        </div>
      </div>

      {/* Simulation baseline disclosure strip */}
      <div className="px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#00A971] shrink-0" />
          <span>
            {language === 'zh'
              ? '严格拦截 github.com / ghcr.io / docker.io / quay.io 公网拉取；当前处于模拟基线模式 (simulation_baseline: true)，物理落盘前请于中转构建机完成离线包同步与校验。'
              : 'Public github.com/ghcr.io/docker.io/quay.io pulls are blocked. Simulation baseline mode (simulation_baseline: true).'}
          </span>
        </div>
        <span className="font-mono text-[11px] text-[#3B5F82] bg-white px-2 py-0.5 rounded border border-slate-200">
          CDI SC: {normalizedOverview.cdi_storage_class}
        </span>
      </div>

      {/* Full-Auto Build & 3-Target One-Click Deploy Dock (BareMetal OS · KubeVirt VM · Pod OCI) */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            <div className="text-xs font-bold text-slate-900 flex items-center gap-2">
              <Rocket className="w-4 h-4 text-[#00A971]" />
              <span>
                {language === 'zh'
                  ? '全自动 UI 构建与三端交付控制台（裸机 OS · VM 虚机 · Pod 容器）'
                  : 'Full-Auto UI Build & 3-Target One-Click Delivery (Bare-Metal OS · VM · Pod)'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {language === 'zh'
                ? '全部镜像均在界面触发全自动离线构建、校验 Release Lock 与 Zero-EPH 隔离，并可直接一键部署至裸机集群、Pool 1 KubeVirt VM 或 Pool 2 Pod。'
                : 'Trigger full-auto offline builds directly in the UI with Release Lock & Zero-EPH checks, then one-click deploy to Bare-Metal, KubeVirt VM, or Pool 2 Pod.'}
            </p>
          </div>
          <button
            type="button"
            disabled={autoBuildingAll}
            onClick={() => void handleAutoBuildAll()}
            className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>
              {autoBuildingAll
                ? language === 'zh'
                  ? '正在全自动构建...'
                  : 'Building All...'
                : language === 'zh'
                  ? '一键全自动构建全栈镜像'
                  : 'Auto-Build All Stacks'}
            </span>
          </button>
        </div>

        {autoBuildReport && (
          <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="font-semibold text-[#00875A]">
              {language === 'zh'
                ? `全自动流水线 #${autoBuildReport.build_run_id} 通过 (${autoBuildReport.version}): ${autoBuildReport.os_count} OS + ${autoBuildReport.pod_count} Pod OCI`
                : `Auto-Build #${autoBuildReport.build_run_id} passed (${autoBuildReport.version}): ${autoBuildReport.os_count} OS + ${autoBuildReport.pod_count} Pod OCI`}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {autoBuildReport.stages.map((st) => (
                <span key={st.step} className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-mono text-[10px] text-[#00875A]">
                  ✓ {st.step}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Card 1: BareMetal OS */}
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-[#3B5F82]" />
                  {language === 'zh' ? '裸机部署 OS (EPH & Target)' : 'Bare-Metal OS (EPH & Target)'}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 font-mono text-[10px] text-[#3B5F82]">
                  {deployResults.BAREMETAL_OS ? deployResults.BAREMETAL_OS.status : 'READY'}
                </span>
              </div>
              <select
                value={selectedBmImageKey}
                onChange={(e) => setSelectedBmImageKey(e.target.value)}
                aria-label={language === 'zh' ? '选择裸机 OS 镜像' : 'Select Bare-Metal OS Image'}
                className="w-full px-2 py-1 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-800 focus:border-[#00A971] focus:outline-none"
              >
                {baremetalDeployOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="flex items-center justify-between gap-1 text-[10px] font-mono px-2 py-1 rounded bg-white border border-slate-200">
                <span className={siteLldSummary?.mode === 'SITE_LLD' ? 'text-[#00875A] font-semibold' : 'text-[#3B5F82] font-semibold'}>
                  {siteLldSummary?.mode === 'SITE_LLD'
                    ? language === 'zh'
                      ? `现场 LLD: ${siteLldSummary.site_name} (VLAN ${siteLldSummary.k8s_vlan}/${siteLldSummary.data_vlan})`
                      : `Site LLD: ${siteLldSummary.site_name} (VLAN ${siteLldSummary.k8s_vlan}/${siteLldSummary.data_vlan})`
                    : language === 'zh'
                      ? `系统默认网络 (VLAN ${siteLldSummary?.k8s_vlan ?? 100}/${siteLldSummary?.pxe_vlan ?? 101}/${siteLldSummary?.data_vlan ?? 200})`
                      : `System Default Net (VLAN ${siteLldSummary?.k8s_vlan ?? 100}/${siteLldSummary?.pxe_vlan ?? 101}/${siteLldSummary?.data_vlan ?? 200})`}
                </span>
                {onOpenNetworkLld && (
                  <button
                    type="button"
                    onClick={onOpenNetworkLld}
                    className="text-[#3B5F82] hover:underline font-sans font-semibold shrink-0 cursor-pointer"
                  >
                    {language === 'zh' ? '配置 LLD' : 'Edit LLD'}
                  </button>
                )}
              </div>
              {deployResults.BAREMETAL_OS && (
                <div className="text-[11px] text-slate-600 truncate">
                  {deployResults.BAREMETAL_OS.resource_name} · {deployResults.BAREMETAL_OS.artifact_name}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={deployingTarget !== null}
                onClick={() => {
                  const isImg = selectedBmImageKey.startsWith('image:');
                  const idVal = selectedBmImageKey.replace(/^(artifact|image):/, '');
                  void handleOneClickDeploy('BAREMETAL_OS', isImg ? { imageId: idVal } : { artifactId: idVal });
                }}
                className="flex-1 py-1.5 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? '一键部署裸机集群 OS' : 'Deploy Bare-Metal OS'}</span>
              </button>
              {deployResults.BAREMETAL_OS && onInspectDeployedTarget && (
                <button
                  type="button"
                  onClick={() => onInspectDeployedTarget('BAREMETAL_OS')}
                  className="px-2.5 py-1.5 rounded-lg border border-sky-200 bg-white hover:bg-sky-50 text-[#3B5F82] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  {language === 'zh' ? '查看集群' : 'View'}
                </button>
              )}
            </div>
          </div>

          {/* Card 2: KubeVirt VM OS */}
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Monitor className="w-3.5 h-3.5 text-amber-700" />
                  {language === 'zh' ? 'VM 虚机 OS (KubeVirt CDI)' : 'VM Golden OS (KubeVirt CDI)'}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 font-mono text-[10px] text-amber-800">
                  {deployResults.KUBEVIRT_VM ? deployResults.KUBEVIRT_VM.status : 'READY'}
                </span>
              </div>
              <select
                value={selectedVmImageKey}
                onChange={(e) => setSelectedVmImageKey(e.target.value)}
                aria-label={language === 'zh' ? '选择 KubeVirt VM 镜像' : 'Select KubeVirt VM Image'}
                className="w-full px-2 py-1 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-800 focus:border-[#00A971] focus:outline-none"
              >
                {vmDeployOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="text-[11px] text-slate-600 truncate">
                {deployResults.KUBEVIRT_VM
                  ? `${deployResults.KUBEVIRT_VM.resource_name} · ${deployResults.KUBEVIRT_VM.artifact_name}`
                  : language === 'zh'
                    ? 'Pool 1 · Rook-Ceph External CDI PVC + NoCloud Init'
                    : 'Pool 1 · Rook-Ceph External CDI PVC + NoCloud Init'}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={deployingTarget !== null}
                onClick={() => {
                  const isImg = selectedVmImageKey.startsWith('image:');
                  const idVal = selectedVmImageKey.replace(/^(artifact|image):/, '');
                  void handleOneClickDeploy('KUBEVIRT_VM', isImg ? { imageId: idVal } : { artifactId: idVal });
                }}
                className="flex-1 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? '一键部署 KubeVirt VM' : 'Deploy KubeVirt VM'}</span>
              </button>
              {deployResults.KUBEVIRT_VM && onInspectDeployedTarget && (
                <button
                  type="button"
                  onClick={() => onInspectDeployedTarget('KUBEVIRT_VM')}
                  className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50 text-[#00875A] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  {language === 'zh' ? '查看 VM' : 'View'}
                </button>
              )}
            </div>
          </div>

          {/* Card 3: Pod OCI */}
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Container className="w-3.5 h-3.5 text-[#00875A]" />
                  {language === 'zh' ? 'Pod 容器 OCI (Air-Gap)' : 'Pod OCI (Air-Gap Pool 2)'}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 font-mono text-[10px] text-[#00875A]">
                  {deployResults.POD_OCI ? deployResults.POD_OCI.status : 'READY'}
                </span>
              </div>
              <select
                value={selectedPodImageId}
                onChange={(e) => setSelectedPodImageId(e.target.value)}
                aria-label={language === 'zh' ? '选择 Pod OCI 镜像' : 'Select Pod OCI Image'}
                className="w-full px-2 py-1 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-800 focus:border-[#00A971] focus:outline-none"
              >
                {podDeployOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="text-[11px] text-slate-600 truncate">
                {deployResults.POD_OCI
                  ? `${deployResults.POD_OCI.resource_name} · ${deployResults.POD_OCI.artifact_name}`
                  : language === 'zh'
                    ? 'Buildah 离线 OCI · imagePullPolicy: Never + Ceph PVC'
                    : 'Buildah air-gap OCI · imagePullPolicy: Never + Ceph PVC'}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={deployingTarget !== null}
                onClick={() => void handleOneClickDeploy('POD_OCI', { imageId: selectedPodImageId })}
                className="flex-1 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{language === 'zh' ? '一键部署 Pool 2 Pod' : 'Deploy Pool 2 Pod'}</span>
              </button>
              {deployResults.POD_OCI && onInspectDeployedTarget && (
                <button
                  type="button"
                  onClick={() => onInspectDeployedTarget('POD_OCI')}
                  className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50 text-[#00875A] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  {language === 'zh' ? '查看 Pod' : 'View'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Sub-view Switcher: Catalog vs Target OS Image Factory vs Build-vs-Boot Spec */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-1.5 rounded-xl border border-slate-200 shadow-2xs">
        <button
          type="button"
          onClick={() => setActiveSubView('catalog')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
            activeSubView === 'catalog'
              ? 'bg-[#3F6388] text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-3.5 h-3.5" />
          <span>
            {language === 'zh'
              ? `1. 镜像目录与节点预热 (${normalizedOverview.summary.total_images})`
              : `1. Image Catalog & Preheat (${normalizedOverview.summary.total_images})`}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSubView('os-factory')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
            activeSubView === 'os-factory'
              ? 'bg-[#00A971] text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" />
          <span>
            {language === 'zh'
              ? `2. 统一离线 OS 镜像工厂 · EPH ISO / 裸金属 / KubeVirt (${factoryOverview?.summary.total_artifacts ?? 6})`
              : `2. Unified Offline OS Image Factory · 3 Profiles (${factoryOverview?.summary.total_artifacts ?? 6})`}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSubView('build-vs-boot')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
            activeSubView === 'build-vs-boot'
              ? 'bg-[#14171C] text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>
            {language === 'zh' ? '3. Build-Time vs Boot-Time 分层与 EPH 隔离规范' : '3. Build vs Boot Layers & EPH Isolation'}
          </span>
        </button>
      </div>

      {/* Dedicated Pod OCI & VM Golden Disk Workload Pipelines */}
      {activeSubView === 'catalog' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-emerald-200 bg-white p-4 flex items-center justify-between gap-3 shadow-2xs">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <Container className="w-4 h-4 text-[#00A971] shrink-0" />
                <span>{language === 'zh' ? 'Pod 容器 OCI 镜像库 (Pool 2 · CNF Pods)' : 'Pod Container OCI Registry (Pool 2 · CNF Pods)'}</span>
              </div>
              <div className="text-[11px] font-mono text-slate-600 truncate">
                {normalizedOverview.local_oci_registry} · imagePullPolicy: Never · {normalizedOverview.summary.pod_container_count} Images
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCategoryFilter('POD_CONTAINER')}
              className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#00875A] text-xs font-semibold shrink-0 cursor-pointer"
            >
              {language === 'zh' ? '查看 Pod 镜像' : 'View Pod Images'}
            </button>
          </div>

          <div className="rounded-xl border border-amber-200 bg-white p-4 flex items-center justify-between gap-3 shadow-2xs">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <Monitor className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{language === 'zh' ? 'VM 虚机黄金磁盘库 (Pool 1 · KubeVirt CDI)' : 'VM Golden Disk Registry (Pool 1 · KubeVirt CDI)'}</span>
              </div>
              <div className="text-[11px] font-mono text-slate-600 truncate">
                CDI DataVolume · {normalizedOverview.cdi_storage_class} · {normalizedOverview.summary.vm_disk_count} Images
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCategoryFilter('VM_DISK')}
              className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-semibold shrink-0 cursor-pointer"
            >
              {language === 'zh' ? '查看 VM 镜像' : 'View VM Images'}
            </button>
          </div>
        </div>
      )}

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
            <span>{language === 'zh' ? notice.text : notice.textEn || notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. Filter Bar & Unified Registry Table */}
      {activeSubView === 'catalog' && (
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={language === 'zh' ? '镜像分类筛选' : 'Image category filter'}>
            {[
              { id: 'ALL' as const, label: language === 'zh' ? `全部镜像 (${normalizedOverview.summary.total_images})` : `All (${normalizedOverview.summary.total_images})` },
              { id: 'K8S_NODE_OS' as const, label: language === 'zh' ? `K8s 节点 OS (${normalizedOverview.summary.k8s_node_os_count})` : `K8s Node OS (${normalizedOverview.summary.k8s_node_os_count})` },
              { id: 'POD_CONTAINER' as const, label: language === 'zh' ? `Pod 容器 OCI (${normalizedOverview.summary.pod_container_count})` : `Pod OCI (${normalizedOverview.summary.pod_container_count})` },
              { id: 'VM_DISK' as const, label: language === 'zh' ? `VM 虚机 Disk (${normalizedOverview.summary.vm_disk_count})` : `VM Disk (${normalizedOverview.summary.vm_disk_count})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  categoryFilter === tab.id
                    ? 'bg-[#3F6388] text-white shadow-2xs'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label={language === 'zh' ? '搜索镜像名称、池或来源路径' : 'Search images'}
              placeholder={language === 'zh' ? '搜索名称 / pool1 / pool2 / URI...' : 'Search name, pool, URI...'}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#3F6388]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-3">{language === 'zh' ? '镜像名称与离线源' : 'Image & Offline Source'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '分类' : 'Category'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '格式 / 容量' : 'Format / Size'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '目标池' : 'Pool'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '预置 / CDI 策略' : 'Prebaked / Policy'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '预热' : 'Preheat'}</th>
                <th className="py-2.5 px-2.5">{language === 'zh' ? '校验摘要' : 'Checksum'}</th>
                <th className="py-2.5 px-3 text-right">{language === 'zh' ? '操作' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400 text-xs">
                    {language === 'zh' ? '当前筛选条件下暂无匹配的离线镜像制品。' : 'No offline images match current filter.'}
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition">
                    <td className="py-2.5 px-3">
                      <div className="max-w-[175px]">
                        <div className="font-semibold text-slate-900 truncate" title={item.name}>
                          {item.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5" title={item.source_uri}>
                          {item.source_uri}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-2">{categoryBadge(item.category)}</td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <div className="font-mono text-slate-800 text-[11px]">
                        {item.format} · {item.arch}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">{item.size_display}</div>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[10px] text-slate-700">
                        {item.target_pool}
                      </span>
                    </td>
                    <td className="py-2.5 px-2">
                      <div className="max-w-[160px]">
                        <div className="text-[11px] text-slate-700 truncate" title={item.build_policy}>
                          {item.build_policy}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] whitespace-nowrap">
                            {item.image_pull_policy}
                          </span>
                          {item.storage_class && item.storage_class !== 'none' && (
                            <span
                              title={item.storage_class}
                              className="px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] font-mono text-[10px] whitespace-nowrap"
                            >
                              {item.storage_class.replace('rook-', '')}
                            </span>
                          )}
                          {item.hugepages_required && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-mono text-[10px] whitespace-nowrap">
                              1Gi HP
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <div className="w-11 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${item.sync_progress_percent === 100 ? 'bg-[#00A971]' : 'bg-[#3F6388]'}`}
                            style={{ width: `${item.sync_progress_percent}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] text-slate-700 tabular-nums">
                          {item.preheated_nodes}/{item.total_target_nodes}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-1 text-[#00875A] font-semibold text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{item.status}</span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                        {item.sha256.slice(0, 8)}…
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1">
                        {item.category === 'K8S_NODE_OS' && (
                          <button
                            type="button"
                            disabled={deployingTarget !== null}
                            onClick={() => void handleOneClickDeploy('BAREMETAL_OS', { imageId: item.id, label: item.name })}
                            className="px-2 py-1 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            <span>{language === 'zh' ? '部署裸机' : 'Deploy BM'}</span>
                          </button>
                        )}
                        {item.category === 'VM_DISK' && (
                          <button
                            type="button"
                            disabled={deployingTarget !== null}
                            onClick={() =>
                              onQuickDeployVm
                                ? onQuickDeployVm(item)
                                : void handleOneClickDeploy('KUBEVIRT_VM', { imageId: item.id, label: item.name })
                            }
                            className="px-2 py-1 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            <span>{language === 'zh' ? '部署 VM' : 'Deploy VM'}</span>
                          </button>
                        )}
                        {item.category === 'POD_CONTAINER' && (
                          <button
                            type="button"
                            disabled={deployingTarget !== null}
                            onClick={() => void handleOneClickDeploy('POD_OCI', { imageId: item.id, label: item.name })}
                            className="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-[#00875A] border border-emerald-200 text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            <span>{language === 'zh' ? '部署 Pod' : 'Deploy Pod'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleAction(item, 'preheat')}
                          aria-label={`${language === 'zh' ? '预热分发' : 'Preheat'} ${item.name}`}
                          className="px-2 py-1 rounded bg-[#00A971] hover:bg-[#008C5E] text-white text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
                        >
                          {language === 'zh' ? '预热分发' : 'Preheat'}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleAction(item, 'verify')}
                          aria-label={`${language === 'zh' ? '校验' : 'Verify'} ${item.name}`}
                          className="px-2 py-1 rounded bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
                        >
                          {language === 'zh' ? '校验' : 'Verify'}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleSignImage(item)}
                          aria-label={`${language === 'zh' ? 'Ed25519 签名' : 'Ed25519 sign'} ${item.name}`}
                          className="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                        >
                          <Lock className="w-3 h-3" />
                          <span>{language === 'zh' ? '签名' : 'Sign'}</span>
                        </button>
                        {item.category === 'POD_CONTAINER' && (
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => void handleScanImage(item)}
                            aria-label={`${language === 'zh' ? 'Trivy 安全扫描' : 'Trivy security scan'} ${item.name}`}
                            className="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 text-[#3B5F82] border border-sky-200 text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                          >
                            <ShieldCheck className="w-3 h-3" />
                            <span>{language === 'zh' ? '安全扫描' : 'Scan'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDetailItem(item)}
                          aria-label={`${language === 'zh' ? '查看详情' : 'Inspect details'} ${item.name}`}
                          className="p-1.5 rounded bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer"
                          title={language === 'zh' ? '查看元数据详情' : 'View metadata'}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {!item.protected && (
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => void handleDelete(item)}
                            aria-label={`${language === 'zh' ? '删除' : 'Delete'} ${item.name}`}
                            className="p-1.5 rounded bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-200 cursor-pointer disabled:opacity-50"
                            title={language === 'zh' ? '删除自定义镜像' : 'Delete custom image'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* 2B. Unified Offline OS Image Factory Sub-View */}
      {activeSubView === 'os-factory' && (
        <div className="space-y-5">
          {/* Architecture & Single Release Lock Banner */}
          <div className="rounded-xl bg-sky-50/70 border border-sky-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1 text-xs">
              <div className="font-bold text-[#3B5F82] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#00A971] shrink-0" />
                <span>
                  {language === 'zh'
                    ? '统一 Offline OS Image Factory（3 类 OS Profile 共用单一 Release Lock 与 SHA-256 校验链）'
                    : 'Unified Offline OS Image Factory (3 Decoupled Profiles · Single Release Lock)'}
                </span>
              </div>
              <p className="text-slate-700 leading-relaxed">
                {language === 'zh'
                  ? factoryOverview?.architecture_recommendation_zh ||
                    '统一 Offline OS Image Factory 由单份 Release Lock 锁定 8 大核心二进制；Debian 12 EPH Live OS、Target 裸金属 OS 与 KubeVirt Guest OS 各自独立构建、严禁 EPH 密钥渗透至 Target OS。'
                  : factoryOverview?.architecture_recommendation_en ||
                    'Unified Offline OS Image Factory shares one Release Lock across Debian 12 EPH Live OS, Target Bare-Metal OS, and KubeVirt Guest OS with strict EPH isolation.'}
              </p>
            </div>
            <div className="text-[11px] font-mono text-slate-700 shrink-0 tabular-nums border-l border-sky-200 pl-3 space-y-0.5">
              <div className="font-semibold text-[#3B5F82]">
                Release Lock: {factoryOverview?.release_lock?.kubernetes_version || 'not locked'} · CAPI {factoryOverview?.release_lock?.cluster_api_version || 'not locked'}
              </div>
              <div className="text-slate-500">
                Debian 12 (EPH ISO) · Ubuntu 24.04 (Target/VM) · openSUSE 15.6
              </div>
            </div>
          </div>

          {/* Single Release Lock (8 Locked Binaries) & Audited /node_files & CI Verification */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-xs font-bold text-slate-900">
                  {language === 'zh'
                    ? `单一 Release Lock 预装二进制 (${factoryOverview?.release_lock?.binaries?.length || 8} 项 · EPH/Target 同步锁定)`
                    : `Single Release Lock Pre-Baked Binaries (${factoryOverview?.release_lock?.binaries?.length || 8} Components)`}
                </span>
                <span className="text-[11px] font-mono text-slate-500">
                  deploy/metal3-offline/release-lock.json
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <tr>
                      <th className="py-1.5 px-2">{language === 'zh' ? '二进制组件' : 'Binary'}</th>
                      <th className="py-1.5 px-2">{language === 'zh' ? '锁定版本' : 'Version'}</th>
                      <th className="py-1.5 px-2">{language === 'zh' ? 'OS 安装路径' : 'Install Path'}</th>
                      <th className="py-1.5 px-2">{language === 'zh' ? '校验锁' : 'SHA-256 Lock'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {(factoryOverview?.release_lock?.binaries || []).map((bin) => (
                      <tr key={bin.name} className="hover:bg-slate-50/70">
                        <td className="py-1.5 px-2 font-bold text-slate-900">{bin.name}</td>
                        <td className="py-1.5 px-2 text-[#00875A] tabular-nums">{bin.version}</td>
                        <td className="py-1.5 px-2 text-slate-600">{bin.install_path}</td>
                        <td className="py-1.5 px-2 text-slate-500 truncate max-w-[180px]">{bin.sha256_expected}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
              <div className="border-b border-slate-100 pb-2">
                <div className="text-xs font-bold text-slate-900">
                  {language === 'zh' ? '已审核 /node_files SHA-256 与 CI 验收' : 'Audited /node_files SHA-256 & CI Verification'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {factoryOverview?.ci_verification?.workflow_path || '.github/workflows/offline-os-image-factory.yml'}
                </div>
              </div>
              <div className="space-y-1.5 text-[11px]">
                {(factoryOverview?.audited_node_files || []).map((nf) => (
                  <div key={nf.file} className="p-2 rounded bg-slate-50 border border-slate-200 font-mono">
                    <div className="font-semibold text-slate-800">{nf.file}</div>
                    <div className="text-[10px] text-slate-500 truncate">sha256: {nf.sha256}</div>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-slate-100 text-[11px] space-y-1 text-slate-600">
                <div className="font-semibold text-[#3B5F82]">
                  {language === 'zh' ? 'CI 产线真实检查链路' : 'CI Pipeline Artifact Checks'}
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  ISO Inspect: xorriso -indev eph-live-os.iso -find /
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  KVM Boot: cloud-localds seed.iso + qemu-system-x86_64
                </div>
              </div>
            </div>
          </div>

          {/* EPH OS vs Target Bare-Metal OS vs KubeVirt Guest OS Matrix */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="text-xs font-bold text-slate-900">
                {language === 'zh'
                  ? '3 大 OS Profile 预装组件对齐矩阵 (Debian 12 EPH · Target 裸金属 · KubeVirt Guest)'
                  : '3-Profile Pre-Installed Component Matrix (EPH OS · Target Bare-Metal · KubeVirt Guest)'}
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                {language === 'zh' ? '启动仅注入配置 · 严禁运行期装包' : 'Boot injects config only · Zero runtime installs'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <tr>
                    <th className="py-2 px-4">{language === 'zh' ? '预装组件 / 依赖' : 'Component / Dependency'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? 'Profile 1: Debian 12 EPH OS' : 'Profile 1: EPH OS'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? 'Profile 2: Target 裸金属 OS' : 'Profile 2: Target Bare-Metal'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? 'Profile 3: KubeVirt Guest qcow2' : 'Profile 3: KubeVirt Guest'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[11px]">
                  {(factoryOverview?.component_matrix || []).map((row) => (
                    <tr key={row.component} className="hover:bg-slate-50/70">
                      <td className="py-2 px-4 font-semibold text-slate-900">{row.component}</td>
                      <td className="py-2 px-3 font-mono text-slate-700">{row.eph_os}</td>
                      <td className="py-2 px-3 font-mono text-slate-700">{row.target_baremetal_os}</td>
                      <td className="py-2 px-3 font-mono text-slate-700">{row.kubevirt_guest_os}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 9-Stage Offline OS Image Factory Pipeline Strip */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#00A971]" />
                <span>
                  {language === 'zh'
                    ? 'Offline OS Image Factory 9 阶段闭环流水线 (Build-Time 预制 → Boot-Time 注入)'
                    : 'Offline OS Image Factory 9-Stage Pipeline (Build-Time Baking → Boot-Time Injection)'}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono">
                <span className="text-[#3B5F82] font-semibold">Build-Time: 6 Stages</span>
                <span className="text-slate-300">|</span>
                <span className="text-[#00875A] font-semibold">Boot-Time: 3 Stages</span>
              </div>
            </div>

            <div className="grid grid-cols-3 md:grid-cols-9 gap-2">
              {(factoryOverview?.artifacts?.[0]?.stages || []).map((st, idx) => (
                <div
                  key={st.stage}
                  className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                    st.layer === 'build-time'
                      ? 'bg-slate-50 border-slate-200'
                      : 'bg-emerald-50/50 border-emerald-200'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="text-slate-400">#{idx + 1}</span>
                    <span className={st.layer === 'build-time' ? 'text-[#3B5F82] font-semibold' : 'text-[#00875A] font-semibold'}>
                      {st.layer === 'build-time' ? 'BUILD' : 'BOOT'}
                    </span>
                  </div>
                  <div className="font-bold text-slate-900 truncate">{st.stage}</div>
                  <div className="text-[10px] text-slate-500 line-clamp-2 leading-snug">
                    {language === 'zh' ? st.summary_zh : st.summary_en}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Ported Python tools/os_image_factory.py Live Profile Locks & Postflight Audits */}
          {upstreamPlans && upstreamPlans.profiles?.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3" data-testid="upstream-python-os-plans">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div className="text-xs font-bold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#00A971]" />
                  <span>
                    {language === 'zh'
                      ? 'Python os_image_factory.py 实算 Profile 校验锁与构建后巡检脚本 (AI-Agent-Stack 移植)'
                      : 'Python os_image_factory.py Profile SHA-256 Locks & Postflight Checks (Ported)'}
                  </span>
                </div>
                <span className="text-[11px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                  default: {upstreamPlans.default_profile} · 4 Profiles Active
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {upstreamPlans.profiles.map((prof) => (
                  <div key={prof.profile} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-900">
                      <span className="font-mono">{prof.profile}</span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono">
                        {prof.kind}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 truncate" title={prof.profile_sha256}>
                      sha256: {prof.profile_sha256.slice(0, 18)}…
                    </div>
                    <div className="text-[11px] text-slate-600">
                      builder: <span className="font-mono text-slate-800">{prof.builder}</span> · bins:{' '}
                      <span className="font-mono font-semibold text-[#00875A]">{prof.binary_locks.length}</span>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] font-mono text-slate-500">
                        {prof.node_files.install_path} ({prof.node_files.required ? 'req' : 'opt'})
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedPostflightModal({ profile: prof.profile, script: prof.postflight_preview })}
                        className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[10px] font-semibold text-slate-700 cursor-pointer"
                      >
                        {language === 'zh' ? '查看 Postflight' : 'Postflight'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Interactive OS Factory Build Form (All 3 Profiles) */}
          <form
            onSubmit={(e) => void handleFactoryBuildSubmit(e)}
            className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '触发离线 OS 镜像工厂构建与统一 Release Manifest 发布' : 'Build & Publish Versioned Offline OS Image'}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {language === 'zh'
                    ? '支持构建 Debian 12 EPH Live ISO、Target 裸金属 OS 与 KubeVirt Guest qcow2；执行构建后二进制/服务/内核模块与零 EPH 密钥审计。'
                    : 'Builds Debian 12 EPH Live ISO, Target Bare-Metal OS & KubeVirt Guest qcow2 with post-build binary/systemd/module checks.'}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-[#00875A] text-[11px] font-mono font-semibold">
                <Lock className="w-3 h-3" />
                Single Release Lock · Zero EPH Leak
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label htmlFor="factory-profile" className="block font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? 'OS 镜像专用 Profile' : 'Dedicated OS Profile'}
                </label>
                <select
                  id="factory-profile"
                  value={buildProfile}
                  onChange={(e) => {
                    const nextProf = e.target.value as OsProfileId;
                    setBuildProfile(nextProf);
                    if (nextProf === 'EPH_LIVE_OS') {
                      setBuildDistro('debian-12-bookworm');
                      setBuildFormat('iso');
                      setBuildStorageClass('none');
                    } else if (nextProf === 'TARGET_BAREMETAL_OS') {
                      setBuildDistro('ubuntu-24.04');
                      setBuildFormat('qcow2');
                      setBuildStorageClass('none');
                    } else {
                      if (buildDistro === 'debian-12-bookworm') setBuildDistro('ubuntu-24.04');
                      if (buildFormat === 'iso') setBuildFormat('qcow2');
                      if (buildStorageClass === 'none') setBuildStorageClass('rook-ceph-rbd-external');
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-medium"
                >
                  <option value="EPH_LIVE_OS">
                    {language === 'zh' ? 'Profile 1 · Debian 12 EPH Live OS (ISO)' : 'Profile 1 · Debian 12 EPH Live OS (ISO)'}
                  </option>
                  <option value="TARGET_BAREMETAL_OS">
                    {language === 'zh' ? 'Profile 2 · Target 裸金属节点 OS' : 'Profile 2 · Target Bare-Metal OS'}
                  </option>
                  <option value="KUBEVIRT_WORKLOAD_VNF">
                    {language === 'zh' ? 'Profile 3A · KubeVirt 业务 / VNF OS' : 'Profile 3A · KubeVirt Workload VNF OS'}
                  </option>
                  <option value="KUBEVIRT_TARGET_K8S_NODE">
                    {language === 'zh' ? 'Profile 3B · KubeVirt Target K8s 节点 OS' : 'Profile 3B · KubeVirt Target K8s Node OS'}
                  </option>
                </select>
              </div>

              <div>
                <label htmlFor="factory-distro" className="block font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '开源 OS 发行版' : 'Open-Source OS Distro'}
                </label>
                <select
                  id="factory-distro"
                  value={buildDistro}
                  onChange={(e) => setBuildDistro(e.target.value as OsDistributionId)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-medium"
                >
                  <option value="ubuntu-24.04">
                    {language === 'zh' ? 'Ubuntu 24.04 LTS（Target 默认）' : 'Ubuntu 24.04 LTS (Target Default)'}
                  </option>
                  <option value="debian-12-bookworm">
                    {language === 'zh' ? 'Debian 12 Bookworm（EPH Live ISO）' : 'Debian 12 Bookworm (EPH Live ISO)'}
                  </option>
                  <option value="opensuse-leap-15.6">
                    {language === 'zh' ? 'openSUSE Leap 15.6（备选开源）' : 'openSUSE Leap 15.6 (Fallback OSS)'}
                  </option>
                </select>
              </div>

              <div>
                <label htmlFor="factory-version" className="block font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '镜像版本号' : 'Artifact Version'}
                </label>
                <input
                  id="factory-version"
                  type="text"
                  value={buildVersion}
                  onChange={(e) => setBuildVersion(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="factory-format" className="block font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '格式' : 'Format'}
                  </label>
                  <select
                    id="factory-format"
                    value={buildFormat}
                    onChange={(e) => setBuildFormat(e.target.value as 'iso' | 'qcow2' | 'raw')}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                  >
                    <option value="qcow2">qcow2</option>
                    <option value="iso">iso</option>
                    <option value="raw">raw</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="factory-arch" className="block font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '架构' : 'Arch'}
                  </label>
                  <select
                    id="factory-arch"
                    value={buildArch}
                    onChange={(e) => setBuildArch(e.target.value as 'amd64' | 'arm64')}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                  >
                    <option value="amd64">amd64</option>
                    <option value="arm64">arm64</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {(buildProfile === 'EPH_LIVE_OS' ||
                  buildProfile === 'TARGET_BAREMETAL_OS' ||
                  buildProfile === 'KUBEVIRT_TARGET_K8S_NODE') && (
                  <div className="flex items-center gap-2">
                    <label htmlFor="factory-k8s-ver" className="font-semibold text-slate-700">
                      {language === 'zh' ? '预置 K8s 版本:' : 'Pre-baked K8s:'}
                    </label>
                    <input
                      id="factory-k8s-ver"
                      type="text"
                      value={buildK8sVersion}
                      onChange={(e) => setBuildK8sVersion(e.target.value)}
                      className="w-28 px-2.5 py-1 rounded border border-slate-300 font-mono text-xs"
                    />
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <label htmlFor="factory-sc" className="font-semibold text-slate-700">
                    {language === 'zh' ? '交付存储后端:' : 'Target Storage:'}
                  </label>
                  <select
                    id="factory-sc"
                    value={buildStorageClass}
                    onChange={(e) => setBuildStorageClass(e.target.value as any)}
                    className="px-2.5 py-1 rounded border border-slate-300 bg-white font-mono text-xs"
                  >
                    <option value="rook-ceph-rbd-external">rook-ceph-rbd-external (CDI)</option>
                    <option value="rook-cephfs-external">rook-cephfs-external (CDI)</option>
                    <option value="none">Bare-Metal / ISO Direct</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={buildingFactory}
                className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-50"
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>
                  {buildingFactory
                    ? language === 'zh'
                      ? '镜像构建与 SBOM 校验中...'
                      : 'Building & Verifying SBOM...'
                    : language === 'zh'
                      ? '构建并发布离线 OS 镜像'
                      : 'Build & Publish Offline OS Image'}
                </span>
              </button>
            </div>
          </form>

          {/* Air-Gapped Pod OCI Container Image Builder */}
          <form
            onSubmit={handleBuildPodOci}
            className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3"
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div>
                  <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Container className="w-3.5 h-3.5 text-[#00875A]" />
                    <span>{language === 'zh' ? '全自动 Pod OCI 容器镜像构建 (Buildah Air-Gap)' : 'Auto-Build Air-Gapped Pod OCI Image (Buildah)'}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {language === 'zh'
                      ? '离线生成 Containerfile 并推送至 registry.metal3.local:5000，拦截公网源与 git clone。'
                      : 'Builds offline Containerfile -> registry.metal3.local:5000 with Zero-GitHub base registry checks.'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="pod-oci-name" className="font-semibold text-slate-700">
                    {language === 'zh' ? '镜像名:' : 'Name:'}
                  </label>
                  <input
                    id="pod-oci-name"
                    type="text"
                    value={podOciName}
                    onChange={(e) => setPodOciName(e.target.value)}
                    className="w-32 px-2.5 py-1 rounded border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="pod-oci-pool" className="font-semibold text-slate-700">
                    {language === 'zh' ? '目标池:' : 'Pool:'}
                  </label>
                  <select
                    id="pod-oci-pool"
                    value={podOciPool}
                    onChange={(e) => setPodOciPool(e.target.value)}
                    className="px-2.5 py-1 rounded border border-slate-300 bg-white font-mono text-xs"
                  >
                    <option value="pool2">pool2 (CNF Pod)</option>
                    <option value="eph-bootstrap">eph-bootstrap (EPH Agent)</option>
                    <option value="control-plane">control-plane (Target Agent)</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="pod-oci-ver" className="font-semibold text-slate-700">
                    {language === 'zh' ? '版本:' : 'Tag:'}
                  </label>
                  <input
                    id="pod-oci-ver"
                    type="text"
                    value={podOciVersion}
                    onChange={(e) => setPodOciVersion(e.target.value)}
                    className="w-24 px-2.5 py-1 rounded border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="pod-oci-arch" className="font-semibold text-slate-700">
                    {language === 'zh' ? '架构:' : 'Arch:'}
                  </label>
                  <select
                    id="pod-oci-arch"
                    value={podOciArch}
                    onChange={(e) => setPodOciArch(e.target.value as 'amd64' | 'arm64')}
                    className="px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs"
                  >
                    <option value="amd64">amd64</option>
                    <option value="arm64">arm64</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPodAdvanced((v) => !v)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  {showPodAdvanced
                    ? language === 'zh'
                      ? '收起构建配方参数'
                      : 'Hide Recipe Fields'
                    : language === 'zh'
                      ? '自定义基础镜像 / 包 / 端口'
                      : 'Custom Base / Packages / Ports'}
                </button>
                <button
                  type="submit"
                  disabled={buildingPodOci}
                  className="px-3.5 py-2 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Container className="w-3.5 h-3.5" />
                  <span>
                    {buildingPodOci
                      ? language === 'zh'
                        ? '构建 Pod OCI 中...'
                        : 'Building Pod OCI...'
                      : language === 'zh'
                        ? '构建并预热 Pod OCI'
                        : 'Build & Preheat Pod OCI'}
                  </span>
                </button>
              </div>
            </div>

            {showPodAdvanced && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-slate-100 text-xs">
                <div>
                  <label htmlFor="pod-oci-base" className="block font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '离线基础镜像 (Zero-GitHub):' : 'Offline Base Image:'}
                  </label>
                  <input
                    id="pod-oci-base"
                    type="text"
                    value={podOciBaseImage}
                    onChange={(e) => setPodOciBaseImage(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="pod-oci-pkgs" className="block font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '预置离线软件包 (逗号分隔):' : 'Offline Packages (CSV):'}
                  </label>
                  <input
                    id="pod-oci-pkgs"
                    type="text"
                    value={podOciPackages}
                    onChange={(e) => setPodOciPackages(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="pod-oci-ports" className="block font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '暴露容器端口 (EXPOSE):' : 'Exposed Ports (CSV):'}
                  </label>
                  <input
                    id="pod-oci-ports"
                    type="text"
                    value={podOciPorts}
                    onChange={(e) => setPodOciPorts(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                  />
                </div>
              </div>
            )}
          </form>

          {/* Unified Release Manifest Binding Summary */}
          {releaseManifest && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <div className="text-xs font-bold text-slate-900">
                  {language === 'zh'
                    ? `统一 Release Manifest 绑定清单 (${releaseManifest.release_id})`
                    : `Unified Release Manifest Binding (${releaseManifest.release_id})`}
                </div>
                <div className="text-[11px] font-mono text-slate-500">
                  OS Profiles: {(releaseManifest.os_images || []).length} · Binaries: {(releaseManifest.prebaked_binaries || []).length} · Agents: {(releaseManifest.agent_images || []).length} · K8s CP Images: {(releaseManifest.kubernetes_control_plane_images || []).length}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <div className="font-bold text-[#3B5F82]">
                    {language === 'zh' ? '绑定的 Agent 容器镜像' : 'Bound Agent Container Images'}
                  </div>
                  {(releaseManifest.agent_images || []).map((img: any) => (
                    <div key={img.name} className="font-mono text-slate-700 truncate">
                      {img.name} · {img.image}
                    </div>
                  ))}
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <div className="font-bold text-[#00875A]">
                    {language === 'zh' ? '绑定的 K8s / Metal3 控制面镜像' : 'Bound K8s / Metal3 Control Plane Images'}
                  </div>
                  <div className="font-mono text-slate-700">
                    {(releaseManifest.kubernetes_control_plane_images || []).map((img: any) => img.name).join(' · ')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Versioned Artifacts Ledger */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="text-xs font-bold text-slate-900">
                {language === 'zh' ? 'Target OS 工厂版本制品台账 (SBOM · SHA-256 · 回滚链)' : 'Target OS Factory Artifact Ledger (SBOM · SHA-256 · Rollback)'}
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                deploy/metal3-offline/target-os-factory/
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3">{language === 'zh' ? '制品名称与内网源' : 'Artifact & Internal URI'}</th>
                    <th className="py-2.5 px-2.5">{language === 'zh' ? 'OS / Profile' : 'Distro / Profile'}</th>
                    <th className="py-2.5 px-2.5">{language === 'zh' ? 'SPDX SBOM 预装清单' : 'Preinstalled SBOM'}</th>
                    <th className="py-2.5 px-2.5">{language === 'zh' ? '频道与安全校验' : 'Channel & Integrity'}</th>
                    <th className="py-2.5 px-3 text-right">{language === 'zh' ? '版本运维操作' : 'Lifecycle Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(factoryOverview?.artifacts || []).map((art) => (
                    <tr key={art.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-bold text-slate-900">{art.name}</div>
                        <div className="text-[11px] font-mono text-slate-500 truncate max-w-[260px]" title={art.http_uri}>
                          {art.http_uri}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {art.format} · {art.arch} · {art.size_display} · sha256:{art.sha256.slice(0, 10)}…
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        <div className="font-mono font-semibold text-[#3B5F82]">{art.distro}</div>
                        <span
                          className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                            art.profile === 'KUBEVIRT_TARGET_K8S_NODE'
                              ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {art.profile}
                        </span>
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="flex flex-wrap gap-1 max-w-[250px]">
                          {art.sbom_packages.slice(0, 5).map((pkg) => (
                            <span
                              key={pkg.name}
                              className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[10px] text-slate-700"
                            >
                              {pkg.name}@{pkg.version}
                            </span>
                          ))}
                          {art.sbom_packages.length > 5 && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-50 text-[#3B5F82] font-mono text-[10px]">
                              +{art.sbom_packages.length - 5}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                              art.channel === 'active'
                                ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                : art.channel === 'candidate'
                                  ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            {art.channel.toUpperCase()}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 font-mono text-[10px]">
                            {art.eph_secrets_excluded ? 'Zero-EPH' : 'EPH-Seed'}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mt-1">
                          {art.version} {art.k8s_version ? `· ${art.k8s_version}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex flex-wrap justify-end items-center gap-1">
                          {(art.profile === 'EPH_LIVE_OS' || art.profile === 'TARGET_BAREMETAL_OS') && (
                            <button
                              type="button"
                              disabled={deployingTarget !== null}
                              onClick={() => void handleOneClickDeploy('BAREMETAL_OS', { artifactId: art.id, label: art.name })}
                              className="px-2 py-1 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Play className="w-3 h-3" />
                              <span>{language === 'zh' ? '部署裸机' : 'Deploy BM'}</span>
                            </button>
                          )}
                          {(art.profile === 'KUBEVIRT_WORKLOAD_VNF' || art.profile === 'KUBEVIRT_TARGET_K8S_NODE') && (
                            <button
                              type="button"
                              disabled={deployingTarget !== null}
                              onClick={() => void handleOneClickDeploy('KUBEVIRT_VM', { artifactId: art.id, label: art.name })}
                              className="px-2 py-1 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Play className="w-3 h-3" />
                              <span>{language === 'zh' ? '部署 VM' : 'Deploy VM'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={factoryBusyId === art.id}
                            onClick={() => void handleFactoryArtifactAction(art, 'validate-sbom')}
                            className="px-2 py-1 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <FileCheck2 className="w-3 h-3 text-[#00A971]" />
                            <span>{language === 'zh' ? '验 SBOM' : 'SBOM'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={downloadingArtifactId === art.id}
                            onClick={() => void handleDownloadArtifactBundle(art)}
                            aria-label={`${language === 'zh' ? '导出离线包' : 'Export Bundle'} ${art.name}`}
                            className="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 border border-sky-200 text-[#3B5F82] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            <span>{language === 'zh' ? '导出离线包' : 'Bundle'}</span>
                          </button>
                          {art.channel !== 'active' && (
                            <button
                              type="button"
                              disabled={factoryBusyId === art.id}
                              onClick={() => void handleFactoryArtifactAction(art, 'promote')}
                              className="px-2 py-1 rounded bg-[#00A971] hover:bg-[#008C5E] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              {language === 'zh' ? '设为主版本' : 'Promote'}
                            </button>
                          )}
                          {art.previous_artifact_id && art.channel === 'active' && (
                            <button
                              type="button"
                              disabled={factoryBusyId === art.id}
                              onClick={() => void handleFactoryArtifactAction(art, 'rollback')}
                              className="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{language === 'zh' ? '回滚' : 'Rollback'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedArtifactDetail(art)}
                            aria-label={`${language === 'zh' ? '详情' : 'Inspect'} ${art.name}`}
                            className="p-1.5 rounded bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Persisted Build Jobs & Execution Logs Ledger */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden" data-testid="os-factory-build-jobs-ledger">
            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#00A971]" />
                <span>
                  {language === 'zh'
                    ? `离线镜像构建流水线任务与日志台账 (${buildJobs.length})`
                    : `Offline Image Build Jobs & Pipeline Logs (${buildJobs.length})`}
                </span>
              </div>
              <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 font-mono text-[10px] text-[#00875A]">
                WAL: {factoryOverview?.storage_status?.backend === 'file_wal' ? 'PERSISTENT_DISK_WAL' : 'MEMORY'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <tr>
                    <th className="py-2 px-3">{language === 'zh' ? '任务类型 / ID' : 'Job Type / ID'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? '构建目标与架构' : 'Target & Arch'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? '安全合规' : 'Air-Gap Policy'}</th>
                    <th className="py-2 px-3">{language === 'zh' ? '耗时与 SHA-256' : 'Duration & SHA-256'}</th>
                    <th className="py-2 px-3 text-right">{language === 'zh' ? '日志与配方' : 'Logs & Recipe'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[11px]">
                  {buildJobs.slice(0, 12).map((job) => (
                    <tr key={job.id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] font-mono text-[10px] font-semibold">
                          {job.kind}
                        </span>
                        <div className="font-mono text-[10px] text-slate-500 mt-0.5">{job.id}</div>
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-mono font-semibold text-slate-900">{job.target_name}</div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {job.version} · {job.format} · {job.arch}
                        </div>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-[10px]">
                          {job.zero_github_verified ? 'Zero-GitHub' : 'Violation'}
                        </span>{' '}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-mono text-[10px]">
                          {job.zero_eph_secrets_verified ? 'Zero-EPH' : 'EPH'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                        <div>{(job.duration_ms / 1000).toFixed(2)}s · {job.status}</div>
                        <div className="text-[10px] text-slate-400">sha256:{job.sha256.slice(0, 14)}…</div>
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedBuildJob(job)}
                          className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Terminal className="w-3 h-3 text-[#00A971]" />
                          <span>{language === 'zh' ? '查看日志与配方' : 'Logs & Recipe'}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {buildJobs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        {language === 'zh' ? '暂无构建任务记录' : 'No build jobs recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2C. Build-Time vs Boot-Time Layering & Zero-EPH Isolation Spec */}
      {activeSubView === 'build-vs-boot' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Layer 1: Build-Time */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '第一层：Build-Time 镜像预装 (离线构建机完成)' : 'Layer 1: Build-Time Golden Baking (Offline Builder)'}
                </div>
                <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-bold">
                  BUILD-TIME
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {language === 'zh'
                  ? '严禁在 Target VM 启动后再联网安装组件。两类 Profile 在构建机完成软件包锁定与签名，KVM/QEMU 仅驻留于 Pool 1 宿主机。'
                  : 'Zero runtime apt/zypper installs. Both profiles bake locked packages & signatures on the builder; KVM/QEMU remains on Pool 1 hosts.'}
              </p>
              <div className="space-y-2.5">
                {(factoryOverview?.profiles || []).map((prof) => (
                  <div key={prof.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                    <div className="font-bold text-slate-900 flex items-center justify-between">
                      <span>{language === 'zh' ? prof.name_zh : prof.name}</span>
                      <span className="font-mono text-[10px] text-[#3B5F82]">{prof.id}</span>
                    </div>
                    <p className="text-[11px] text-slate-600">
                      {language === 'zh' ? prof.target_use_case_zh : prof.target_use_case_en}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-1">
                      {prof.build_time_packages.map((pkg) => (
                        <span key={pkg} className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-slate-700">
                          {pkg}
                        </span>
                      ))}
                    </div>
                    <div className="text-[10px] text-amber-700 pt-1">
                      {language === 'zh' ? prof.hypervisor_host_note_zh : prof.hypervisor_host_note_en}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Layer 2: Boot-Time & Zero EPH Secret Policy */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '第二层：Boot-Time NoCloud 注入与 EPH 身份强隔离' : 'Layer 2: Boot-Time NoCloud & EPH Identity Isolation'}
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                  BOOT-TIME
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {language === 'zh'
                  ? 'Target VM 必须拥有独立的节点身份与凭据；当 Target 集群接管后可彻底脱离 EPH 独立运行，绝不复制 EPH Bootstrap 密钥或节点身份。'
                  : 'Target VMs receive independent host identities and cluster credentials so Target clusters operate independently after EPH pivot.'}
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  { k: 'Instance Identity', v: 'Unique instance-id + /etc/machine-id generated at boot' },
                  { k: 'Network & DNS', v: 'Per-VM static IP CIDR, Gateway, Internal DNS (10.240.10.20)' },
                  { k: 'Chrony NTP Hierarchy', v: 'Master -> upstream corp; Worker/VM -> 10.240.10.20' },
                  { k: 'Cluster Registration', v: 'Independent node_role, apiEndpoint & short-lived join token' },
                ].map((item) => (
                  <div key={item.k} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="font-semibold text-[#3B5F82] text-[11px]">{item.k}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5">{item.v}</div>
                  </div>
                ))}
              </div>
              <div className="p-3 rounded-lg bg-rose-50/70 border border-rose-200 text-xs space-y-1">
                <div className="font-bold text-rose-700 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  <span>
                    {language === 'zh'
                      ? '安全红线：禁止 EPH Bootstrap 凭据渗透至 Target OS'
                      : 'Security Guardrail: Zero EPH Bootstrap Secret Leakage'}
                  </span>
                </div>
                <p className="text-[11px] text-rose-800/90 leading-relaxed">
                  {language === 'zh'
                    ? 'Build 与 Boot 两阶段均自动校验并拦截 eph_secret、eph_token、eph-admin.conf、/bin/eph-agent 与 /etc/eph-bootstrap；同时在 Docker 构建收尾阶段清空 /etc/machine-id 与 SSH 主机密钥。'
                    : 'Both build and boot gates block eph_secret, eph_token, eph-admin.conf, /bin/eph-agent, and /etc/eph-bootstrap while truncating /etc/machine-id and SSH host keys.'}
                </p>
              </div>
            </div>
          </div>

          {/* Interactive Boot-Time cloudInitNoCloud Security Validator & Seed Generator */}
          <form
            onSubmit={handleValidateNoCloud}
            className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4"
            data-testid="nocloud-validator-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <PackageCheck className="w-4 h-4 text-[#00A971]" />
                  <span>
                    {language === 'zh'
                      ? 'Boot-Time cloudInitNoCloud 安全校验与种子配置生成器'
                      : 'Boot-Time cloudInitNoCloud Validator & Seed Generator'}
                  </span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {language === 'zh'
                    ? '在线验证 Target VM / K8s Node 的 NoCloud 配置是否严禁携带 EPH 密钥或身份文件，并生成可直接挂载的 user-data 与 network-data。'
                    : 'Validates Boot-Time NoCloud payloads against Zero-EPH secret leakage and renders user-data / network-data.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setNcExtra('cp /etc/eph-bootstrap/eph-admin.conf /root/')}
                  className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold cursor-pointer"
                >
                  {language === 'zh' ? '模拟 EPH 密钥越界' : 'Simulate EPH Secret Leak'}
                </button>
                <button
                  type="submit"
                  disabled={ncValidating}
                  className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {ncValidating
                    ? language === 'zh'
                      ? '校验生成中...'
                      : 'Validating...'
                    : language === 'zh'
                      ? '校验并生成 NoCloud Seed'
                      : 'Validate & Generate NoCloud'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
              <div>
                <label htmlFor="nc-vm-name" className="block font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '目标主机名 *' : 'VM / Node Hostname *'}
                </label>
                <input
                  id="nc-vm-name"
                  type="text"
                  value={ncVmName}
                  onChange={(e) => setNcVmName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="nc-profile" className="block font-semibold text-slate-700 mb-1">
                  Profile
                </label>
                <select
                  id="nc-profile"
                  value={ncProfile}
                  onChange={(e) => setNcProfile(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                >
                  <option value="KUBEVIRT_WORKLOAD_VNF">KUBEVIRT_WORKLOAD_VNF</option>
                  <option value="KUBEVIRT_TARGET_K8S_NODE">KUBEVIRT_TARGET_K8S_NODE</option>
                </select>
              </div>
              <div>
                <label htmlFor="nc-distro" className="block font-semibold text-slate-700 mb-1">
                  Distro
                </label>
                <select
                  id="nc-distro"
                  value={ncDistro}
                  onChange={(e) => setNcDistro(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                >
                  <option value="ubuntu-24.04">ubuntu-24.04</option>
                  <option value="opensuse-leap-15.6">opensuse-leap-15.6</option>
                </select>
              </div>
              <div>
                <label htmlFor="nc-ip" className="block font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '静态 IP CIDR' : 'Static IP CIDR'}
                </label>
                <input
                  id="nc-ip"
                  type="text"
                  value={ncIpCidr}
                  onChange={(e) => setNcIpCidr(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="nc-ntp" className="block font-semibold text-slate-700 mb-1">
                  Chrony NTP Server
                </label>
                <input
                  id="nc-ntp"
                  type="text"
                  value={ncNtpServer}
                  onChange={(e) => setNcNtpServer(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono text-xs"
                />
              </div>
            </div>

            <div className="text-xs">
              <label htmlFor="nc-extra" className="block font-semibold text-slate-700 mb-1">
                {language === 'zh'
                  ? '附加 cloud-init 片段审计输入 (留空或输入普通脚本；包含 eph_secret / eph-admin.conf 将触发 400 阻断)'
                  : 'Custom cloud-init Fragment Audit (any eph_secret / eph-admin.conf reference is blocked)'}
              </label>
              <input
                id="nc-extra"
                type="text"
                value={ncExtra}
                onChange={(e) => setNcExtra(e.target.value)}
                placeholder="e.g. sysctl -w net.ipv4.ip_forward=1"
                className="w-full px-3 py-1.5 rounded border border-slate-300 font-mono text-xs"
              />
            </div>

            {ncError && (
              <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{ncError}</span>
              </div>
            )}

            {ncResult && (
              <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/50 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-[#00875A] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {ncResult.hostname} · {ncResult.secret_name} · {ncResult.instance_id} (EPH Isolated)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadTextFile(`${ncResult.hostname}-user-data.yaml`, ncResult.userdata)}
                      className="px-2.5 py-1 rounded bg-[#00A971] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>user-data.yaml</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadTextFile(`${ncResult.hostname}-network-data.yaml`, ncResult.networkdata)}
                      className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>network-data.yaml</span>
                    </button>
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-950 text-emerald-300 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap max-h-44 overflow-y-auto">
                  {ncResult.userdata}
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {/* 3. Register / Import Offline Image Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="register-image-title"
            className="bg-white border border-slate-200 rounded-2xl shadow-xl max-w-xl w-full max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 bg-gradient-to-r from-[#3F6388] to-[#365779] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-emerald-300" />
                <h3 id="register-image-title" className="text-sm font-bold">
                  {language === 'zh' ? '注册 / 导入离线镜像 (Zero-GitHub 校验)' : 'Register Offline Image (Zero-GitHub Guarded)'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                aria-label={language === 'zh' ? '关闭注册弹窗' : 'Close register dialog'}
                className="p-1 rounded hover:bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRegisterSubmit} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  {language === 'zh' ? '镜像资产分类' : 'Image Artifact Category'}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'K8S_NODE_OS' as const, label: 'K8s Node OS' },
                    { id: 'POD_CONTAINER' as const, label: 'Pod Container OCI' },
                    { id: 'VM_DISK' as const, label: 'VM Golden Disk' },
                  ].map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => handleCategorySwitch(cat.id)}
                      className={`py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        formCategory === cat.id
                          ? 'bg-[#3F6388] text-white border-[#365779]'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="img-reg-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '镜像名称 *' : 'Image Name *'}
                  </label>
                  <input
                    id="img-reg-name"
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder={
                      formCategory === 'VM_DISK'
                        ? '3pp-ims-cn-v5.0.qcow2'
                        : formCategory === 'POD_CONTAINER'
                          ? 'telco-cnf/5gc-smf:v2.3.0'
                          : 'ubuntu-24.04-worker-prebaked.qcow2'
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-[#3F6388]"
                  />
                </div>
                <div>
                  <label htmlFor="img-reg-version" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '版本号' : 'Version'}
                  </label>
                  <input
                    id="img-reg-version"
                    type="text"
                    value={formVersion}
                    onChange={(e) => setFormVersion(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono focus:outline-none focus:border-[#3F6388]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="img-reg-uri" className="block text-xs font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '离线内网仓库 URI (留空则自动指向私有仓库)' : 'Offline Source URI (optional)'}
                </label>
                <input
                  id="img-reg-uri"
                  type="text"
                  value={formSourceUri}
                  onChange={(e) => setFormSourceUri(e.target.value)}
                  placeholder={
                    formCategory === 'POD_CONTAINER'
                      ? 'registry.metal3.local:5000/telco-cnf/5gc-smf:v2.3.0'
                      : 'http://10.240.10.20:6180/vm-images/custom-vnf.qcow2'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono focus:outline-none focus:border-[#3F6388]"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="img-reg-format" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '镜像格式' : 'Format'}
                  </label>
                  <select
                    id="img-reg-format"
                    value={formFormat}
                    onChange={(e) => setFormFormat(e.target.value as ManagedImageEntry['format'])}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  >
                    <option value="qcow2">qcow2</option>
                    <option value="oci-tar">oci-tar</option>
                    <option value="iso">iso</option>
                    <option value="raw">raw</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="img-reg-arch" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '架构' : 'Arch'}
                  </label>
                  <select
                    id="img-reg-arch"
                    value={formArch}
                    onChange={(e) => setFormArch(e.target.value as 'amd64' | 'arm64')}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  >
                    <option value="amd64">amd64</option>
                    <option value="arm64">arm64</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="img-reg-pool" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '目标池' : 'Target Pool'}
                  </label>
                  <select
                    id="img-reg-pool"
                    value={formPool}
                    onChange={(e) => setFormPool(e.target.value as ManagedImageEntry['target_pool'])}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  >
                    <option value="pool1">pool1 (VM VNF)</option>
                    <option value="pool2">pool2 (CNF Pod)</option>
                    <option value="control-plane">control-plane</option>
                    <option value="eph-bootstrap">eph-bootstrap</option>
                    <option value="all-nodes">all-nodes</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="img-reg-size" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '容量估算' : 'Size'}
                  </label>
                  <input
                    id="img-reg-size"
                    type="text"
                    value={formSize}
                    onChange={(e) => setFormSize(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              </div>

              {formCategory === 'K8S_NODE_OS' && (
                <div>
                  <label htmlFor="img-reg-k8sver" className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '内置 kubeadm / kubelet 版本' : 'Pre-baked kubeadm / kubelet Version'}
                  </label>
                  <input
                    id="img-reg-k8sver"
                    type="text"
                    value={formK8sVersion}
                    onChange={(e) => setFormK8sVersion(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              )}

              {formCategory === 'VM_DISK' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <label htmlFor="img-reg-sc" className="block text-xs font-semibold text-slate-700 mb-1">
                      {language === 'zh' ? 'CDI 后端存储类 (Rook-Ceph)' : 'CDI StorageClass'}
                    </label>
                    <select
                      id="img-reg-sc"
                      value={formStorageClass}
                      onChange={(e) => setFormStorageClass(e.target.value as any)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                    >
                      <option value="rook-ceph-rbd-external">rook-ceph-rbd-external</option>
                      <option value="rook-cephfs-external">rook-cephfs-external</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="img-reg-cdi" className="block text-xs font-semibold text-slate-700 mb-1">
                      {language === 'zh' ? 'CDI Golden DataVolume 模板' : 'CDI DataVolume Template'}
                    </label>
                    <input
                      id="img-reg-cdi"
                      type="text"
                      value={formCdiTemplate}
                      onChange={(e) => setFormCdiTemplate(e.target.value)}
                      placeholder="dv-golden-custom-vnf"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono bg-white"
                    />
                  </div>
                  <label className="sm:col-span-2 flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formHugePages}
                      onChange={(e) => setFormHugePages(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>{language === 'zh' ? '启用 Pool 1 1Gi HugePages + OVS-DPDK / SR-IOV 绑定' : 'Enable Pool 1 1Gi HugePages + OVS-DPDK'}</span>
                  </label>
                </div>
              )}

              {modalError && (
                <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{modalError}</span>
                </div>
              )}
              </div>

              <div className="flex items-center justify-end gap-2.5 px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowRegisterModal(false)}
                  className="px-4 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold cursor-pointer"
                >
                  {language === 'zh' ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#008C5E] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (language === 'zh' ? '校验与注册中...' : 'Registering...') : language === 'zh' ? '确认注册离线镜像' : 'Confirm Registration'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Structured Image Metadata Detail Modal (Zero <pre> code walls) */}
      {detailItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="detail-image-title"
            className="bg-white border border-slate-200 rounded-2xl shadow-xl max-w-xl w-full max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 bg-gradient-to-r from-[#3F6388] to-[#365779] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Boxes className="w-4 h-4 text-emerald-300 shrink-0" />
                <h3 id="detail-image-title" className="text-sm font-bold truncate max-w-md">
                  {detailItem.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailItem(null)}
                aria-label={language === 'zh' ? '关闭详情弹窗' : 'Close details dialog'}
                className="p-1 rounded hover:bg-white/15 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs overflow-y-auto flex-1 min-h-0">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">{language === 'zh' ? '分类与格式' : 'Category & Format'}</div>
                  <div className="font-semibold text-slate-900 mt-1 flex items-center gap-2">
                    {categoryBadge(detailItem.category)}
                    <span className="font-mono text-slate-600">{detailItem.format}</span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">{language === 'zh' ? '目标调度池与策略' : 'Pool & Pull Policy'}</div>
                  <div className="font-semibold font-mono text-slate-900 mt-1">
                    {detailItem.target_pool} · {detailItem.image_pull_policy}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">{language === 'zh' ? '版本 / 架构 / 容量' : 'Version / Arch / Size'}</div>
                  <div className="font-semibold font-mono text-slate-900 mt-1">
                    {detailItem.version} · {detailItem.arch} · {detailItem.size_display}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">{language === 'zh' ? '预热分布' : 'Node Preheat Status'}</div>
                  <div className="font-semibold font-mono text-[#00875A] mt-1">
                    {detailItem.preheated_nodes}/{detailItem.total_target_nodes} ({detailItem.sync_progress_percent}%)
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <div>
                  <span className="text-[11px] text-slate-500 block">{language === 'zh' ? '离线内网源地址' : 'Offline Source URI'}</span>
                  <span className="font-mono text-slate-800 break-all">{detailItem.source_uri}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">{language === 'zh' ? 'SHA-256 校验摘要' : 'SHA-256 Digest'}</span>
                  <span className="font-mono text-slate-700 break-all">{detailItem.sha256}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">{language === 'zh' ? '安全构建与调度策略' : 'Build & Placement Policy'}</span>
                  <span className="text-slate-800">{detailItem.build_policy}</span>
                </div>
                {detailItem.prebaked_binaries && detailItem.prebaked_binaries.length > 0 && (
                  <div>
                    <span className="text-[11px] text-slate-500 block mb-1">
                      {language === 'zh' ? 'OS 内置二进制清单' : 'Pre-baked OS Binaries'}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {detailItem.prebaked_binaries.map((bin) => (
                        <span key={bin} className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-[#3B5F82]">
                          {bin}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {detailItem.cdi_datavolume_template && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] text-slate-500">CDI Golden DataVolume:</span>
                    <span className="font-mono text-[#00875A] font-semibold">{detailItem.cdi_datavolume_template}</span>
                  </div>
                )}
              </div>

              {detailBundle && (
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#3B5F82]">
                      {language === 'zh' ? '离线部署包与构建配方 (imagePullPolicy: Never)' : 'Offline Deployment Bundle & Build Recipe'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => downloadTextFile(`${detailItem.name}-deploy.yaml`, detailBundle.deployment_yaml)}
                        className="px-2.5 py-1 rounded bg-[#00A971] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>{language === 'zh' ? '下载 YAML' : 'YAML'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadTextFile(
                            `${detailItem.name}-offline-bundle.json`,
                            JSON.stringify(detailBundle, null, 2),
                            'application/json;charset=utf-8',
                          )
                        }
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>{language === 'zh' ? '下载完整包' : 'Bundle JSON'}</span>
                      </button>
                    </div>
                  </div>
                  {detailBundle.build_recipe?.dockerfile_content && (
                    <div className="p-2.5 rounded bg-slate-950 text-emerald-300 font-mono text-[10px] leading-relaxed whitespace-pre-wrap max-h-36 overflow-y-auto">
                      {detailBundle.build_recipe.dockerfile_content}
                    </div>
                  )}
                </div>
              )}
              {loadingDetailBundle && !detailBundle && (
                <div className="text-[11px] font-mono text-slate-500">
                  {language === 'zh' ? '正在加载离线部署清单与预热脚本...' : 'Loading offline bundle manifest...'}
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setDetailItem(null)}
                className="px-4 py-2 rounded-lg bg-[#3F6388] hover:bg-[#365779] text-white text-xs font-semibold cursor-pointer"
              >
                {language === 'zh' ? '关闭' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Target OS Factory Artifact SBOM & Pipeline Modal (Zero <pre>) */}
      {selectedArtifactDetail && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-white border border-slate-200 rounded-2xl shadow-xl max-w-xl w-full max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 bg-gradient-to-r from-[#3F6388] to-[#365779] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="w-4 h-4 text-emerald-300 shrink-0" />
                <h3 className="text-sm font-bold truncate max-w-md">{selectedArtifactDetail.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedArtifactDetail(null)}
                className="p-1 rounded hover:bg-white/15 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs overflow-y-auto flex-1 min-h-0">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Distro / Profile</div>
                  <div className="font-mono font-semibold text-slate-900 mt-1">
                    {selectedArtifactDetail.distro} · {selectedArtifactDetail.profile}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Cosign Signature & EPH Isolation</div>
                  <div className="font-mono font-semibold text-[#00875A] mt-1">
                    eph_secrets_excluded: true
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="text-[11px] text-slate-500">SPDX 2.3 SBOM Packages ({selectedArtifactDetail.sbom_packages.length})</div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedArtifactDetail.sbom_packages.map((p) => (
                    <span key={p.name} className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-slate-800">
                      {p.name} {p.version} ({p.license})
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setSelectedArtifactDetail(null)}
                className="px-4 py-2 rounded-lg bg-[#3F6388] hover:bg-[#365779] text-white text-xs font-semibold cursor-pointer"
              >
                {language === 'zh' ? '关闭' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Ported Python Postflight Audit Script Modal (Zero <pre>) */}
      {selectedPostflightModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-white border border-slate-200 rounded-2xl shadow-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 bg-[#3B5F82] text-white flex items-center justify-between shrink-0">
              <div className="text-sm font-bold font-mono truncate pr-3">
                python3 tools/os_image_factory.py postflight --profile {selectedPostflightModal.profile}
              </div>
              <button
                type="button"
                onClick={() => setSelectedPostflightModal(null)}
                className="p-1 rounded hover:bg-white/15 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto flex-1 min-h-0">
              <div className="p-3.5 rounded-lg bg-slate-950 text-emerald-300 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                {selectedPostflightModal.script}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setSelectedPostflightModal(null)}
                className="px-4 py-1.5 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-xs font-semibold cursor-pointer"
              >
                {language === 'zh' ? '关闭' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. Build Job Pipeline Logs & Dockerfile/Containerfile Recipe Modal */}
      {selectedBuildJob && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="build-job-modal-title"
            className="bg-white border border-slate-200 rounded-2xl shadow-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 bg-gradient-to-r from-[#3F6388] to-[#365779] text-white flex items-center justify-between shrink-0">
              <div className="min-w-0 pr-3">
                <h3 id="build-job-modal-title" className="text-sm font-bold font-mono truncate">
                  {selectedBuildJob.kind} · {selectedBuildJob.target_name}
                </h3>
                <div className="text-[11px] text-white/80 font-mono truncate">
                  {selectedBuildJob.id} · sha256:{selectedBuildJob.sha256.slice(0, 18)}…
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBuildJob(null)}
                aria-label={language === 'zh' ? '关闭构建日志弹窗' : 'Close build log dialog'}
                className="p-1 rounded hover:bg-white/15 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs overflow-y-auto flex-1 min-h-0">
              <div className="space-y-1.5">
                <div className="font-bold text-slate-900">
                  {language === 'zh' ? '阶段执行日志 (Offline Pipeline Trace)' : 'Stage Execution Logs'}
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200 font-mono text-[11px]">
                  {selectedBuildJob.logs.map((entry, idx) => (
                    <div key={`${entry.stage}-${idx}`} className="px-3 py-2 flex items-start gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                          entry.level === 'error'
                            ? 'bg-rose-100 text-rose-700'
                            : entry.level === 'success'
                              ? 'bg-emerald-100 text-[#00875A]'
                              : 'bg-sky-100 text-[#3B5F82]'
                        }`}
                      >
                        {entry.stage}
                      </span>
                      <span className="text-slate-800 break-words">{entry.message}</span>
                    </div>
                  ))}
                </div>
              </div>

              {selectedBuildJob.recipe_preview && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 truncate">
                      {selectedBuildJob.dockerfile_path || 'Containerfile / Offline Build Recipe'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(`${selectedBuildJob.target_name}-recipe.txt`, selectedBuildJob.recipe_preview || '')
                      }
                      className="px-2.5 py-1 rounded bg-[#00A971] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Download className="w-3 h-3" />
                      <span>{language === 'zh' ? '下载配方' : 'Download Recipe'}</span>
                    </button>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-950 text-emerald-300 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto">
                    {selectedBuildJob.recipe_preview}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setSelectedBuildJob(null)}
                className="px-4 py-1.5 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-xs font-semibold cursor-pointer"
              >
                {language === 'zh' ? '关闭' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
