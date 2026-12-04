/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { Metal3OfflineRepoPanel } from './Metal3OfflineRepoPanel';
import { HybridPoolCnfSection } from './metal3/HybridPoolCnfSection';
import { AirgapAgentCephSection } from './metal3/AirgapAgentCephSection';
import { getActiveActorHeader, getAuthSessionToken } from '../utils/apiClient';
import {
  Server,
  Cpu,
  HardDrive,
  Activity,
  Layers,
  Power,
  RefreshCw,
  Terminal,
  Play,
  RotateCw,
  Search,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Clock,
  ArrowRight,
  ShieldCheck,
  Zap,
  Network,
  Radio,
  Send,
  Boxes,
  HelpCircle,
  ExternalLink,
  Copy,
  Download,
  Trash2,
  Pause,
  Eye,
  Sliders,
  ChevronRight,
  X,
  Filter,
  Monitor,
  Flame,
  Gauge,
  Check,
  Scale,
  TrendingUp,
  ArrowUpCircle,
  ArrowDownCircle,
  Bell,
  BellRing,
  ShieldAlert,
  Wrench,
  Plus,
} from 'lucide-react';
import {
  BareMetalHost,
  EphemeralBootstrapNode,
  TargetCluster,
  Metal3LogEvent,
  PowerStatus,
  ProvisioningStatus,
  LogStreamType,
  EphAgentTelemetry,
  HostAlert,
  SupportedK8sVersion,
  SUPPORTED_K8S_VERSIONS,
  KubeVirtOverview,
  KubeOvnOverview,
  NodePoolsOverview,
  CnfPodOverview,
  AirgapChronydCephTopology,
} from '../domain/metal3';

interface Metal3FleetViewProps {
  currentPrincipal: any;
}

export const Metal3FleetView: React.FC<Metal3FleetViewProps> = ({ currentPrincipal }) => {
  const { language, t } = useLanguage();

  const [ephNode, setEphNode] = useState<EphemeralBootstrapNode | null>(null);
  const [hosts, setHosts] = useState<BareMetalHost[]>([]);
  const [clusters, setClusters] = useState<TargetCluster[]>([]);
  const [logs, setLogs] = useState<Metal3LogEvent[]>([]);
  const [agentTelemetry, setAgentTelemetry] = useState<EphAgentTelemetry | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  // Active Main SubTab
  const [activeSubTab, setActiveSubTab] = useState<'dashboard' | 'dualagent' | 'multicni' | 'kubevirt' | 'hybrid-pools' | 'airgap-ntp-ceph' | 'omni' | 'versions' | 'terminal' | 'cluster' | 'fleet' | 'ephnode'>('dashboard');

  // Kubernetes Supported Versions & Fleet Upgrade State (v1.33 ~ v1.36)
  const [k8sVersions, setK8sVersions] = useState<SupportedK8sVersion[]>(SUPPORTED_K8S_VERSIONS);
  const [selectedTargetVersion, setSelectedTargetVersion] = useState<string>('v1.35.0');
  const [upgradeScope, setUpgradeScope] = useState<'all' | 'control-plane' | 'worker-gpu' | 'custom'>('all');
  const [selectedUpgradeNodes, setSelectedUpgradeNodes] = useState<string[]>([]);
  const [upgradePolicy, setUpgradePolicy] = useState<'rolling' | 'canary' | 'batch'>('rolling');
  const [drainTimeout, setDrainTimeout] = useState<number>(300);
  const [upgradeProgress, setUpgradeProgress] = useState<any>(null);
  const [isApplyingVersion, setIsApplyingVersion] = useState<boolean>(false);
  const [versionFeedback, setVersionFeedback] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);
  const [versionFilterCategory, setVersionFilterCategory] = useState<'all' | 'stable' | 'preview'>('all');

  // Dual-Agent Orchestration State
  const [dualAgent, setDualAgent] = useState<any>(null);
  const [triggeringDualRun, setTriggeringDualRun] = useState<boolean>(false);
  const [syncingHeartbeats, setSyncingHeartbeats] = useState<boolean>(false);
  const [pivotingHandover, setPivotingHandover] = useState<boolean>(false);

  // Dual-Network & Multi-CNI Coexistence State
  const [dualNetwork, setDualNetwork] = useState<any>(null);
  const [multiCNI, setMultiCNI] = useState<any>(null);
  const [cniTestResults, setCniTestResults] = useState<any>(null);
  const [testingCNI, setTestingCNI] = useState<boolean>(false);
  const [cniFleet, setCniFleet] = useState<any>(null);
  const [reconcilingCNI, setReconcilingCNI] = useState<boolean>(false);
  const [kubeOvnOverview, setKubeOvnOverview] = useState<KubeOvnOverview | null>(null);
  const [kubeOvnNotice, setKubeOvnNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [ovnBusy, setOvnBusy] = useState<boolean>(false);
  const [ovnFormName, setOvnFormName] = useState<string>('vnf-edge-vlan210');
  const [ovnFormCidr, setOvnFormCidr] = useState<string>('10.252.210.0/24');
  const [ovnFormType, setOvnFormType] = useState<'vlan' | 'geneve'>('vlan');
  const [ovnFormVlan, setOvnFormVlan] = useState<number>(210);
  const [ovnFormVpc, setOvnFormVpc] = useState<string>('vpc-vnf-3pp-core');

  // Talos Omni Rapid Deployment State
  const [omniProgress, setOmniProgress] = useState<any>(null);
  const [omniDeploying, setOmniDeploying] = useState<boolean>(false);
  const [omniClusterName, setOmniClusterName] = useState<string>('ai-superpod-h100-omni');
  const [omniK8sVersion, setOmniK8sVersion] = useState<string>('v1.31.2');
  const [omniControlPlanes, setOmniControlPlanes] = useState<number>(3);
  const [omniGPUWorkers, setOmniGPUWorkers] = useState<number>(8);
  const [omniManifests, setOmniManifests] = useState<Record<string, string>>({});
  const [activeManifestKey, setActiveManifestKey] = useState<string>('01-cluster-metal3-capi.yaml');

  // Packet Flow Simulator State
  const [packetTrafficType, setPacketTrafficType] = useState<'GPU_RDMA_ROCEV2' | 'DPDK_USERSPACE_PMD' | 'KUBE_OVN_VNF_UNDERLAY' | 'POD_L2_VLAN200' | 'APISERVER_MGMT'>('GPU_RDMA_ROCEV2');
  const [packetSimResult, setPacketSimResult] = useState<any>(null);
  const [simulatingPacket, setSimulatingPacket] = useState<boolean>(false);

  // Stepper State
  const [omniStepping, setOmniStepping] = useState<boolean>(false);
  const [omniResetting, setOmniResetting] = useState<boolean>(false);

  const [manifestValidation, setManifestValidation] = useState<any>(null);
  const [validatingYaml, setValidatingYaml] = useState<boolean>(false);

  // Real-time Host Redfish Telemetry
  const [hostTelemetry, setHostTelemetry] = useState<any>(null);
  const [fetchingTelemetry, setFetchingTelemetry] = useState<boolean>(false);
  const [reprovisioningHost, setReprovisioningHost] = useState<boolean>(false);

  const [podDaemons, setPodDaemons] = useState<any>(null);
  const [podCommandTarget, setPodCommandTarget] = useState<'eph' | 'target'>('eph');
  const [podCommandInput, setPodCommandInput] = useState<string>('INSPECT_INVENTORY');
  const [podCommandOutput, setPodCommandOutput] = useState<string>('');
  const [dispatchingPodCmd, setDispatchingPodCmd] = useState<boolean>(false);

  // Terminal & Live Logs State
  const [activeStream, setActiveStream] = useState<LogStreamType | 'all'>('all');
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'info' | 'success' | 'warn' | 'error'>('all');
  const [terminalSearch, setTerminalSearch] = useState<string>('');
  const [isLiveStreaming, setIsLiveStreaming] = useState<boolean>(true);
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [copiedConsole, setCopiedConsole] = useState<boolean>(false);
  const terminalBottomRef = useRef<HTMLDivElement>(null);

  // Interactive Command Input inside Terminal
  const [terminalCommand, setTerminalCommand] = useState<string>('');
  const [executingCmd, setExecutingCmd] = useState<boolean>(false);
  const [commandFeedback, setCommandFeedback] = useState<any>(null);

  // Node Dashboard Filters
  const [dashboardRoleFilter, setDashboardRoleFilter] = useState<string>('all');
  const [dashboardPowerFilter, setDashboardPowerFilter] = useState<string>('all');
  const [dashboardPhaseFilter, setDashboardPhaseFilter] = useState<string>('all');
  const [dashboardSearchQuery, setDashboardSearchQuery] = useState<string>('');
  const [dashboardViewMode, setDashboardViewMode] = useState<'grid' | 'table'>('grid');

  // New Cluster Modal
  const [showDeployModal, setShowDeployModal] = useState<boolean>(false);
  const [newClusterName, setNewClusterName] = useState<string>('ai-superpod-h100-cluster-02');
  const [newClusterK8sVer, setNewClusterK8sVer] = useState<string>('v1.31.2');
  const [newClusterCNI, setNewClusterCNI] = useState<string>('Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK');
  const [newClusterMasters, setNewClusterMasters] = useState<number>(3);
  const [newClusterWorkers, setNewClusterWorkers] = useState<number>(32);
  const [newClusterGpuNodes, setNewClusterGpuNodes] = useState<number>(32);
  const [deployingCluster, setDeployingCluster] = useState<boolean>(false);

  // Elastic Scaling Modal
  const [showScaleModal, setShowScaleModal] = useState<boolean>(false);
  const [scaleTargetWorkers, setScaleTargetWorkers] = useState<number>(64);
  const [scaleTargetGpuNodes, setScaleTargetGpuNodes] = useState<number>(60);
  const [scalingCluster, setScalingCluster] = useState<boolean>(false);

  // Rolling Version Upgrade Modal
  const [showUpgradeModal, setShowUpgradeModal] = useState<boolean>(false);
  const [upgradeTargetVersion, setUpgradeTargetVersion] = useState<string>('v1.32.0');
  const [upgradingCluster, setUpgradingCluster] = useState<boolean>(false);

  // Single Node Drain / Scale-down
  const [drainingHostName, setDrainingHostName] = useState<string | null>(null);

  // Selected Host for Details / SOL Console Drawer
  const [selectedHost, setSelectedHost] = useState<BareMetalHost | null>(null);

  // Proactive Fleet Alerts State
  const [alerts, setAlerts] = useState<HostAlert[]>([]);
  const [remediatingAlertId, setRemediatingAlertId] = useState<string | null>(null);
  const [dispatchingChannel, setDispatchingChannel] = useState<{ alertId: string; channel: string } | null>(null);
  const [simulatingAlert, setSimulatingAlert] = useState<boolean>(false);
  const [alertFeedback, setAlertFeedback] = useState<{ message: string; type: 'success' | 'info' } | null>(null);

  // KubeVirt for 3PP VNFs (CNIS 26 Oct 1.20) State
  const [kubevirtOverview, setKubevirtOverview] = useState<KubeVirtOverview | null>(null);
  const [kubevirtNotice, setKubevirtNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [kvBusyVm, setKvBusyVm] = useState<string | null>(null);
  const [showKvDeployModal, setShowKvDeployModal] = useState<boolean>(false);
  const [kvFormName, setKvFormName] = useState<string>('vnf-3pp-upf-edge-04');
  const [kvFormVendor, setKvFormVendor] = useState<string>('Ericsson / 3PP UPF');
  const [kvFormRole, setKvFormRole] = useState<'3PP_UPF' | '3PP_SBC' | '3PP_NGFW' | '3PP_BNG' | '3PP_IMS'>('3PP_UPF');
  const [kvFormNode, setKvFormNode] = useState<string>('bmh-compute-worker-01');
  const [kvFormCpu, setKvFormCpu] = useState<number>(8);
  const [kvFormMem, setKvFormMem] = useState<number>(16);
  const [kvFormHugepages, setKvFormHugepages] = useState<number>(8);
  const [kvFormDisk, setKvFormDisk] = useState<number>(80);
  const [kvFormSriov, setKvFormSriov] = useState<boolean>(true);
  const [kvFormOvsDpdk, setKvFormOvsDpdk] = useState<boolean>(true);
  const [kvFormOvnSubnet, setKvFormOvnSubnet] = useState<string>('vnf-underlay-vlan200');
  const [kvYamlModal, setKvYamlModal] = useState<{ name: string; yaml: string } | null>(null);

  // Hybrid Node Pools (Pool1 VM VNF / Pool2 CNF Pod) & Airgap/Chronyd/Ceph State
  const [poolsOverview, setPoolsOverview] = useState<NodePoolsOverview | null>(null);
  const [cnfOverview, setCnfOverview] = useState<CnfPodOverview | null>(null);
  const [airgapTopology, setAirgapTopology] = useState<AirgapChronydCephTopology | null>(null);

  // Safe JSON Fetch utility to prevent JSON.parse syntax errors on non-JSON/HTML/corrupted network responses
  const safeJsonFetch = async (url: string, options?: RequestInit) => {
    try {
      const token = getAuthSessionToken();
      const actorId = getActiveActorHeader();
      const authHeaders: Record<string, string> = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!token && actorId ? { 'X-Actor-ID': actorId } : {}),
      };
      const mergedHeaders = {
        ...authHeaders,
        ...(options?.headers as Record<string, string> | undefined),
      };
      const res = await fetch(url, { ...options, headers: mergedHeaders });
      const text = await res.text();
      if (!text || text.trim() === '') return { ok: res.ok, status: res.status, data: null };
      try {
        const parsed = JSON.parse(text);
        return { ok: res.ok, status: res.status, ...parsed };
      } catch {
        return { ok: false, status: res.status, error: text };
      }
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error' };
    }
  };

  // Fetch Metal3 data from API
  const fetchMetal3Data = async () => {
    try {
      const [ephRes, bmhRes, clRes, logsRes, agentRes, alertsRes, daRes, netRes, cniRes, cniFleetRes, omniRes, manRes, podDaemonsRes, k8sVerRes, kvRes, ovnRes, poolsRes, cnfRes, airgapRes] = await Promise.all([
        safeJsonFetch('/api/v1/metal3/eph-node'),
        safeJsonFetch('/api/v1/metal3/bmh'),
        safeJsonFetch('/api/v1/metal3/clusters'),
        safeJsonFetch('/api/v1/metal3/logs'),
        safeJsonFetch('/api/v1/metal3/agent/status'),
        safeJsonFetch('/api/v1/metal3/alerts'),
        safeJsonFetch('/api/v1/metal3/dual-agent/status'),
        safeJsonFetch('/api/v1/metal3/network/spec'),
        safeJsonFetch('/api/v1/metal3/cni/spec'),
        safeJsonFetch('/api/v1/metal3/cni/fleet'),
        safeJsonFetch('/api/v1/metal3/omni/status'),
        safeJsonFetch('/api/v1/metal3/omni/manifests'),
        safeJsonFetch('/api/v1/metal3/agents/pod-daemons'),
        safeJsonFetch('/api/v1/metal3/k8s-versions'),
        safeJsonFetch('/api/v1/metal3/kubevirt'),
        safeJsonFetch('/api/v1/metal3/kube-ovn'),
        safeJsonFetch('/api/v1/metal3/pools'),
        safeJsonFetch('/api/v1/metal3/cnf-pods'),
        safeJsonFetch('/api/v1/metal3/airgap-chronyd-ceph'),
      ]);

      if (k8sVerRes?.data && Array.isArray(k8sVerRes.data)) {
        setK8sVersions(k8sVerRes.data);
      }
      if (ephRes?.data) setEphNode(ephRes.data);
      if (bmhRes?.data) {
        const normalizedHosts = bmhRes.data.map((h: any) => ({
          ...h,
          boot_image: h.boot_image || 'talos-v1.8.2-cloud-init.iso',
          provisioning_progress_percent: h.provisioning_progress_percent ?? (h.provisioning_status === 'ActiveInCluster' ? 100 : 80),
          hardware: {
            vendor: h.hardware?.vendor || 'Dell EMC',
            model: h.hardware?.model || 'PowerEdge R760xa AI SuperServer',
            cpu: h.hardware?.cpu || 'Dual Intel Xeon Platinum 8480+ (112C/224T)',
            cores: h.hardware?.cores || h.hardware?.cpu_cores || 128,
            ram_gb: h.hardware?.ram_gb || h.hardware?.memory_gb || 512,
            nvme_tb: h.hardware?.nvme_tb || 15.36,
            gpus: h.hardware?.gpus || h.hardware?.gpu_model || '8x NVIDIA H100 80GB SXM5',
            nics: h.hardware?.nics || 'Dual 200Gbps Mellanox ConnectX-7',
          },
          sensors: {
            cpu_temp_c: h.sensors?.cpu_temp_c || 42.0,
            fan_speed_rpm: h.sensors?.fan_speed_rpm || h.sensors?.fan_rpm || 7200,
            power_watts: h.sensors?.power_watts || h.sensors?.power_watt || 420,
            system_health: h.sensors?.system_health || 'OK',
            dimm_status: h.sensors?.dimm_status || 'ALL_CHANNELS_NOMINAL',
            nvme_smart_health: h.sensors?.nvme_smart_health || '100% HEALTHY (0 ERRORS)',
          },
          ip_addresses: h.ip_addresses || {
            bmc_ip: h.ip_addresses?.bmc_ip || '10.240.10.101',
            provisioning_ip: h.ip_addresses?.provisioning_ip || '10.244.100.21',
            target_ip: h.ip_addresses?.target_ip || '10.250.0.21',
          },
          serial_console_recent: h.serial_console_recent || [
            `[SOL ${h.name}] System booted and synchronized`,
          ],
        }));
        setHosts(normalizedHosts);
        if (selectedHost) {
          const updated = normalizedHosts.find((h: BareMetalHost) => h.name === selectedHost.name);
          if (updated) setSelectedHost(updated);
        }
      }
      if (clRes?.data) {
        const normalized = clRes.data.map((c: any) => ({
          ...c,
          k8s_version: c.k8s_version || c.version || 'v1.31.2',
          cni: c.cni || 'Multus + Calico + OVS + SR-IOV',
          gpu_operator: c.gpu_operator || 'NVIDIA GPU Operator v24.6.0 (8x H100)',
          progress_percent: c.progress_percent ?? 100,
          current_stage: c.current_stage || 'FLEET_READY',
          api_endpoint: c.api_endpoint || 'https://10.240.10.10:6443',
          scale: c.scale || {
            control_plane_nodes: c.control_plane_nodes || 3,
            worker_nodes: c.worker_nodes || 7,
            gpu_nodes: c.worker_nodes || 7,
            total_nodes: (c.control_plane_nodes || 3) + (c.worker_nodes || 7),
          },
        }));
        setClusters(normalized);
        if (normalized[0]) {
          setScaleTargetWorkers(normalized[0].scale?.worker_nodes ?? 7);
          setScaleTargetGpuNodes(normalized[0].scale?.gpu_nodes ?? 7);
          const upgRes = await safeJsonFetch(`/api/v1/metal3/clusters/${normalized[0].id}/upgrade-status`);
          if (upgRes?.data?.job_id) {
            setUpgradeProgress(upgRes.data);
          }
        }
      }
      if (logsRes?.data) setLogs(logsRes.data);
      if (agentRes?.data) setAgentTelemetry(agentRes.data);
      if (alertsRes?.data) setAlerts(alertsRes.data);
      if (daRes?.data) setDualAgent(daRes.data);
      if (netRes?.data) setDualNetwork(netRes.data);
      if (cniRes?.data) setMultiCNI(cniRes.data);
      if (cniFleetRes?.data) setCniFleet(cniFleetRes.data);
      if (omniRes?.data) setOmniProgress(omniRes.data);
      if (manRes?.manifests) {
        setOmniManifests(manRes.manifests);
        const keys = Object.keys(manRes.manifests);
        if (keys.length > 0 && !activeManifestKey) setActiveManifestKey(keys[0]);
      }
      if (podDaemonsRes?.data) {
        setPodDaemons(podDaemonsRes.data);
      }
      if (kvRes?.data) {
        setKubevirtOverview(kvRes.data);
      }
      if (ovnRes?.data) {
        setKubeOvnOverview(ovnRes.data);
      }
      if (poolsRes?.data) {
        setPoolsOverview(poolsRes.data);
      }
      if (cnfRes?.data) {
        setCnfOverview(cnfRes.data);
      }
      if (airgapRes?.data) {
        setAirgapTopology(airgapRes.data);
      }
    } catch (err) {
      console.error('Failed to fetch metal3 data:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleCreateKubeOvnSubnet = async (e: React.FormEvent) => {
    e.preventDefault();
    setOvnBusy(true);
    setKubeOvnNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/kube-ovn/subnets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: ovnFormName,
          vpc: ovnFormVpc,
          cidr: ovnFormCidr,
          network_type: ovnFormType,
          vlan_id: ovnFormType === 'vlan' ? ovnFormVlan : undefined,
        }),
      });
      if (!res?.ok && res?.error) {
        throw new Error(res.error.message || res.error || '创建 Kube-OVN 子网失败');
      }
      setKubeOvnNotice({ type: 'success', message: `已创建 Kube-OVN 子网 ${ovnFormName} (${ovnFormCidr})` });
      await fetchMetal3Data();
    } catch (err: any) {
      setKubeOvnNotice({ type: 'error', message: err?.message || '创建 Kube-OVN 子网失败' });
    } finally {
      setOvnBusy(false);
    }
  };

  const handleDeleteKubeOvnSubnet = async (name: string) => {
    setOvnBusy(true);
    setKubeOvnNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/kube-ovn/subnets/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      if (!res?.ok && res?.error) {
        throw new Error(res.error.message || res.error || '删除 Kube-OVN 子网失败');
      }
      setKubeOvnNotice({ type: 'success', message: `已删除 Kube-OVN 子网 ${name}` });
      await fetchMetal3Data();
    } catch (err: any) {
      setKubeOvnNotice({ type: 'error', message: err?.message || '删除 Kube-OVN 子网失败' });
    } finally {
      setOvnBusy(false);
    }
  };

  const handleCreateKubeVirtVm = async (e: React.FormEvent) => {
    e.preventDefault();
    setKvBusyVm('__creating__');
    setKubevirtNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/kubevirt/vms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: kvFormName,
          vnf_vendor: kvFormVendor,
          vnf_role: kvFormRole,
          node_name: kvFormNode,
          cpu_cores: kvFormCpu,
          cpu_pinning: true,
          memory_gi: kvFormMem,
          hugepages_1gi: kvFormHugepages,
          disk_gi: kvFormDisk,
          attach_sriov: kvFormSriov,
          attach_ovs_dpdk: kvFormOvsDpdk,
          kube_ovn_subnet: kvFormOvnSubnet,
        }),
      });
      if (!res?.ok && res?.error) {
        throw new Error(res.error.message || res.error || '创建 VNF 虚拟机失败');
      }
      setKubevirtNotice({ type: 'success', message: `已创建 KubeVirt 3PP VNF 虚拟机 ${kvFormName}` });
      setShowKvDeployModal(false);
      await fetchMetal3Data();
    } catch (err: any) {
      setKubevirtNotice({ type: 'error', message: err?.message || '创建 KubeVirt 虚拟机失败' });
    } finally {
      setKvBusyVm(null);
    }
  };

  const handleKubeVirtAction = async (name: string, action: 'start' | 'stop' | 'restart' | 'live-migrate') => {
    setKvBusyVm(name);
    setKubevirtNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/kubevirt/vms/${encodeURIComponent(name)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res?.ok && res?.error) {
        throw new Error(res.error.message || res.error || `操作 ${action} 失败`);
      }
      setKubevirtNotice({
        type: 'success',
        message: `虚拟机 ${name} 已执行 ${action}（当前节点: ${res.data?.node_name}，状态: ${res.data?.status}）`,
      });
      await fetchMetal3Data();
    } catch (err: any) {
      setKubevirtNotice({ type: 'error', message: err?.message || 'KubeVirt 生命周期操作失败' });
    } finally {
      setKvBusyVm(null);
    }
  };

  const handleInspectKvYaml = async (name: string) => {
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/kubevirt/vms/${encodeURIComponent(name)}/manifest`);
      if (res?.data?.yaml) {
        setKvYamlModal({ name, yaml: res.data.yaml });
      }
    } catch (err) {
      console.error('Failed to fetch KubeVirt YAML:', err);
    }
  };

  const handleDeleteKvVm = async (name: string) => {
    setKvBusyVm(name);
    setKubevirtNotice(null);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/kubevirt/vms/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      if (!res?.ok && res?.error) {
        throw new Error(res.error.message || res.error || '删除失败');
      }
      setKubevirtNotice({ type: 'success', message: `已下线并移除 KubeVirt VirtualMachine ${name}` });
      await fetchMetal3Data();
    } catch (err: any) {
      setKubevirtNotice({ type: 'error', message: err?.message || '删除 KubeVirt 虚拟机失败' });
    } finally {
      setKvBusyVm(null);
    }
  };

  const handleDispatchPodCommand = async (targetAgent?: 'eph' | 'target', cmd?: string) => {
    const tgt = targetAgent || podCommandTarget;
    const command = cmd || podCommandInput;
    if (!command) return;
    try {
      setDispatchingPodCmd(true);
      const res = await safeJsonFetch('/api/v1/metal3/agents/pod-daemons/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_agent: tgt, command }),
      });
      if (res?.data?.output) {
        setPodCommandOutput(res.data.output);
      }
      await fetchMetal3Data();
    } catch (err) {
      console.error('Dispatch pod command failed:', err);
    } finally {
      setDispatchingPodCmd(false);
    }
  };

  const handleDownloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Simulate Node Degradation / Provisioning Failure
  const handleSimulateAlert = async (rule?: 'NODE_DEGRADED' | 'PROVISIONING_FAILED') => {
    setSimulatingAlert(true);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/alerts/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule: rule || 'PROVISIONING_FAILED' }),
      });
      if (res.data) {
        setAlertFeedback({
          message:
            language === 'zh'
              ? `已成功注入硬件异常演练 (${res.data.host_name}) [${res.data.error_code}]`
              : `Fault drill injected for (${res.data.host_name}) [${res.data.error_code}]`,
          type: 'info',
        });
        await fetchMetal3Data();
      }
    } catch (err) {
      console.error('Simulate alert failed:', err);
    } finally {
      setSimulatingAlert(false);
    }
  };

  // Autonomous Self-Healing by AI Agent
  const handleRemediateAlert = async (alertId: string) => {
    setRemediatingAlertId(alertId);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/alerts/${alertId}/remediate`, {
        method: 'POST',
      });
      if (res.success) {
        setAlertFeedback({
          message: t.alertRemediationSuccess,
          type: 'success',
        });
        await fetchMetal3Data();
      }
    } catch (err) {
      console.error('Remediate alert failed:', err);
    } finally {
      setRemediatingAlertId(null);
    }
  };

  // Dispatch alert to Enterprise Chatbot
  const handleDispatchAlert = async (alertId: string, channel: 'feishu' | 'dingtalk' | 'wecom') => {
    setDispatchingChannel({ alertId, channel });
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/alerts/${alertId}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel }),
      });
      if (res.success) {
        setAlertFeedback({
          message: `${t.alertDispatchSuccess} (${channel.toUpperCase()})`,
          type: 'success',
        });
        await fetchMetal3Data();
      }
    } catch (err) {
      console.error('Dispatch alert failed:', err);
    } finally {
      setDispatchingChannel(null);
    }
  };

  // Dismiss / Mark Alert Resolved
  const handleDismissAlert = async (alertId: string) => {
    try {
      await safeJsonFetch(`/api/v1/metal3/alerts/${alertId}/dismiss`, { method: 'POST' });
      await fetchMetal3Data();
    } catch (err) {
      console.error('Dismiss alert failed:', err);
    }
  };

  // Dual-Agent Orchestration Actions
  const handleTriggerDualRun = async (phase?: string) => {
    try {
      setTriggeringDualRun(true);
      const res = await safeJsonFetch('/api/v1/metal3/dual-agent/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase: phase || 'MULTI_CNI_CONVERGE' }),
      });
      if (res?.data) {
        setDualAgent(res.data);
      }
    } catch (err) {
      console.error('Trigger dual-agent run failed:', err);
    } finally {
      setTriggeringDualRun(false);
    }
  };

  const handleSyncHeartbeats = async () => {
    try {
      setSyncingHeartbeats(true);
      const res = await safeJsonFetch('/api/v1/metal3/dual-agent/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.data) setDualAgent(res.data);
    } catch (err) {
      console.error('Sync heartbeats failed:', err);
    } finally {
      setSyncingHeartbeats(false);
    }
  };

  const handlePivotHandover = async () => {
    try {
      setPivotingHandover(true);
      const res = await safeJsonFetch('/api/v1/metal3/dual-agent/pivot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.data) setDualAgent(res.data);
    } catch (err) {
      console.error('Pivot handover failed:', err);
    } finally {
      setPivotingHandover(false);
    }
  };

  // Multi-CNI Packet Flow Benchmark
  const handleTestCNIPackets = async () => {
    try {
      setTestingCNI(true);
      const res = await safeJsonFetch('/api/v1/metal3/cni/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.results) {
        setCniTestResults(res.results);
      }
    } catch (err) {
      console.error('Test CNI failed:', err);
    } finally {
      setTestingCNI(false);
    }
  };

  // Talos Omni Rapid BareMetal Deploy
  const handleInstantOmniDeploy = async () => {
    try {
      setOmniDeploying(true);
      const hostNames = hosts.slice(0, 11).map(h => h.name);
      const res = await safeJsonFetch('/api/v1/metal3/omni/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cluster_name: omniClusterName,
          k8s_version: omniK8sVersion,
          control_plane_nodes: omniControlPlanes,
          worker_gpu_nodes: omniGPUWorkers,
          selected_host_names: hostNames,
          enable_dual_network: true,
          enable_multi_cni: true,
          auto_pivot: true,
        }),
      });
      if (res?.data) {
        setOmniProgress(res.data);
        if (res.data.manifests) {
          setOmniManifests(res.data.manifests);
        }
      }
      await fetchMetal3Data();
    } catch (err) {
      console.error('Omni deploy failed:', err);
    } finally {
      setOmniDeploying(false);
    }
  };

  // Packet Flow Simulation (Multi-CNI & Dual Network)
  const handleSimulatePacketFlow = async (trafficType?: 'GPU_RDMA_ROCEV2' | 'DPDK_USERSPACE_PMD' | 'KUBE_OVN_VNF_UNDERLAY' | 'POD_L2_VLAN200' | 'APISERVER_MGMT') => {
    const tType = trafficType || packetTrafficType;
    try {
      setSimulatingPacket(true);
      setPacketTrafficType(tType);
      const res = await safeJsonFetch('/api/v1/metal3/cni/simulate-packet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ traffic_type: tType }),
      });
      if (res?.data) {
        setPacketSimResult(res.data);
      }
    } catch (err) {
      console.error('Simulate packet failed:', err);
    } finally {
      setSimulatingPacket(false);
    }
  };

  // Fleet CNI State Machine Reconcile & Drift Handlers (pkg/cni)
  const handleReconcileCNIFleet = async (convergeAll: boolean = true) => {
    try {
      setReconcilingCNI(true);
      const res = await safeJsonFetch('/api/v1/metal3/cni/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ converge_all: convergeAll }),
      });
      if (res?.data) {
        setCniFleet(res.data);
      }
    } catch (err) {
      console.error('Reconcile CNI fleet failed:', err);
    } finally {
      setReconcilingCNI(false);
    }
  };

  const handleInjectCNIDrift = async (hostName: string = 'bmh-worker-k8s-01', plugin: string = 'sriov-dpdk') => {
    try {
      setReconcilingCNI(true);
      await safeJsonFetch('/api/v1/metal3/cni/drift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_name: hostName, plugin, degraded: false }),
      });
      const fleetRes = await safeJsonFetch('/api/v1/metal3/cni/fleet');
      if (fleetRes?.data) setCniFleet(fleetRes.data);
    } catch (err) {
      console.error('Inject CNI drift failed:', err);
    } finally {
      setReconcilingCNI(false);
    }
  };

  // Omni Deployment Stepper Handlers
  const handleStartOmni = async () => {
    try {
      setOmniStepping(true);
      const hostNames = hosts.slice(0, 11).map(h => h.name);
      const res = await safeJsonFetch('/api/v1/metal3/omni/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cluster_name: omniClusterName,
          k8s_version: omniK8sVersion,
          control_plane_nodes: omniControlPlanes,
          worker_gpu_nodes: omniGPUWorkers,
          selected_host_names: hostNames,
          enable_dual_network: true,
          enable_multi_cni: true,
          auto_pivot: true,
        }),
      });
      if (res?.data) {
        setOmniProgress(res.data);
      }
      await fetchMetal3Data();
    } catch (err) {
      console.error('Start Omni failed:', err);
    } finally {
      setOmniStepping(false);
    }
  };

  const handleNextOmniStep = async () => {
    try {
      setOmniStepping(true);
      const res = await safeJsonFetch('/api/v1/metal3/omni/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.data) {
        setOmniProgress(res.data);
      }
      await fetchMetal3Data();
    } catch (err) {
      console.error('Next Omni step failed:', err);
    } finally {
      setOmniStepping(false);
    }
  };

  const handleResetOmni = async () => {
    try {
      setOmniResetting(true);
      const res = await safeJsonFetch('/api/v1/metal3/omni/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res?.data) {
        setOmniProgress(res.data);
      }
      await fetchMetal3Data();
    } catch (err) {
      console.error('Reset Omni failed:', err);
    } finally {
      setOmniResetting(false);
    }
  };

  // YAML Manifest Validation with Pure Go Engine
  const handleValidateYaml = async (contentToValidate?: string) => {
    try {
      setValidatingYaml(true);
      const content = contentToValidate || omniManifests[activeManifestKey] || '';
      const res = await safeJsonFetch('/api/v1/metal3/omni/validate-yaml', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: activeManifestKey,
          content: content,
        }),
      });
      if (res?.data) {
        setManifestValidation(res.data);
      }
    } catch (err) {
      console.error('Validate YAML failed:', err);
    } finally {
      setValidatingYaml(false);
    }
  };

  // Real-time Redfish Telemetry
  const handleFetchHostTelemetry = async (hostName: string) => {
    try {
      setFetchingTelemetry(true);
      const res = await safeJsonFetch(`/api/v1/metal3/bmh/${hostName}/telemetry`);
      if (res?.telemetry) {
        setHostTelemetry(res.telemetry);
      }
    } catch (err) {
      console.error('Fetch host telemetry failed:', err);
    } finally {
      setFetchingTelemetry(false);
    }
  };

  const handleReprovisionHost = async (hostName: string) => {
    try {
      setReprovisioningHost(true);
      const res = await safeJsonFetch(`/api/v1/metal3/bmh/${hostName}/reprovision`, {
        method: 'POST',
      });
      if (res?.success) {
        await fetchMetal3Data();
        await handleFetchHostTelemetry(hostName);
      }
    } catch (err) {
      console.error('Reprovision host failed:', err);
    } finally {
      setReprovisioningHost(false);
    }
  };

  useEffect(() => {
    fetchMetal3Data();
    const interval = setInterval(fetchMetal3Data, 6000);
    return () => clearInterval(interval);
  }, []);

  // Auto-scroll terminal when new logs arrive
  useEffect(() => {
    if (autoScroll && activeSubTab === 'terminal') {
      terminalBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, activeStream, logLevelFilter, activeSubTab, autoScroll]);

  // Live simulation tick: periodically generate realistic live events when isLiveStreaming is on
  useEffect(() => {
    if (!isLiveStreaming) return;
    const streamTicker = setInterval(() => {
      const mockStreams: LogStreamType[] = ['agent', 'k8s-install', 'ironic-redirect'];
      const pickedStream = mockStreams[Math.floor(Math.random() * mockStreams.length)];

      const sampleAgentEvents = [
        'Eph-Node AI Agent heartbeat ping OK; mTLS 1.3 handshake verified with control plane',
        'Autonomous Watchdog: checked BareMetalHost CRDs (67 items); 0 reconciliation errors',
        'Autonomous Telemetry: bmh-gpu-supernode-01..08 NVLink 900GB/s bandwidth confirmed nominal',
        'Autonomous Policy Check: Calico BGP spine-leaf peering + Multus NAD mesh verified with ToR switch',
      ];

      const sampleK8sEvents = [
        'kubelet[2104]: [cgroup] cgroup v2 memory & pids limits synchronized across all pods',
        'stacked-etcd: raft leader heartbeat round-trip 0.8ms across 3 control plane masters',
        'multus-cni: Attached eth0 (Calico), net1 (OVS-DPDK br-data), net2 (vfio-pci DPDK), net3 (CX-7 RoCEv2)',
        'nvidia-fabricmanager: All 8 SXM5 H100 GPUs reporting NVSwitch non-blocking full mesh',
      ];

      const sampleIronicEvents = [
        'ironic-conductor: periodic power state sync completed for 67 baremetal chassis',
        'dnsmasq-dhcp[812]: DHCPACK(eth0) 172.22.0.127 52:54:00:b2:00:07 bmh-gpu-supernode-07',
        '[SOL ttyS0] Linux kernel 6.8: ConnectX-7 IB0 RoCEv2 MTU 9000 link state UP',
        'ironic-inspector: LLDP chassis-id TLV parsed; switch port Eth1/4 assigned to VLAN 101',
      ];

      let msg = '';
      let source: any = 'eph-agent';
      if (pickedStream === 'agent') {
        msg = sampleAgentEvents[Math.floor(Math.random() * sampleAgentEvents.length)];
        source = 'eph-agent';
      } else if (pickedStream === 'k8s-install') {
        msg = sampleK8sEvents[Math.floor(Math.random() * sampleK8sEvents.length)];
        source = 'k8s-kubeadm';
      } else {
        msg = sampleIronicEvents[Math.floor(Math.random() * sampleIronicEvents.length)];
        source = 'ironic-conductor';
      }

      setLogs(prev => [
        {
          id: `live_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          timestamp: new Date().toISOString(),
          stream: pickedStream,
          source,
          message: msg,
          level: 'info',
          raw_output: `[${pickedStream.toUpperCase()}:${source}] ${msg}`,
        },
        ...prev.slice(0, 150),
      ]);
    }, 4500);

    return () => clearInterval(streamTicker);
  }, [isLiveStreaming]);

  // BMC Power Action
  const handlePowerAction = async (hostName: string, action: 'on' | 'off' | 'reboot' | 'pxe-boot') => {
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/bmh/${hostName}/power`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });

      if (res?.data) {
        setHosts(prev => prev.map(h => (h.name === hostName ? res.data : h)));
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Power action failed:', err);
    }
  };

  // Inspect Host
  const handleInspectHost = async (hostName: string) => {
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/bmh/${hostName}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      if (res?.data) {
        setHosts(prev => prev.map(h => (h.name === hostName ? res.data : h)));
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Inspect failed:', err);
    }
  };

  // Trigger CAPI Pivot
  const handleTriggerPivot = async (clusterId: string) => {
    if (
      !confirm(
        language === 'zh'
          ? '确认将 CAPI 及 Metal3 CRD 资产控制权移交 (Pivot) 至目标集群主控平面？'
          : 'Confirm CAPI resource pivot to Target K8s Cluster control plane?'
      )
    ) {
      return;
    }
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/clusters/${clusterId}/pivot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      if (res?.success) {
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Pivot failed:', err);
    }
  };

  // Elastic Scaling Handler (Scale Up / Scale Down)
  const handleScaleCluster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCluster) return;

    setScalingCluster(true);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/clusters/${activeCluster.id}/scale`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worker_nodes: Number(scaleTargetWorkers),
          gpu_nodes: Number(scaleTargetGpuNodes),
        }),
      });

      if (res?.success) {
        setShowScaleModal(false);
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Scaling failed:', err);
    } finally {
      setScalingCluster(false);
    }
  };

  // Rolling Version Upgrade Handler
  const handleUpgradeCluster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCluster) return;

    setUpgradingCluster(true);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/clusters/${activeCluster.id}/upgrade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_k8s_version: upgradeTargetVersion,
          policy: upgradePolicy,
          drain_timeout: drainTimeout,
        }),
      });

      if (res?.success) {
        setShowUpgradeModal(false);
        setUpgradeProgress(res.data);
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Upgrade failed:', err);
    } finally {
      setUpgradingCluster(false);
    }
  };

  // Kubernetes Version Matrix Apply Handler (Fleet & Scoped)
  const handleApplyVersionToFleet = async (customVersion?: string) => {
    const targetVer = customVersion || selectedTargetVersion;
    if (!activeCluster) return;

    setIsApplyingVersion(true);
    setVersionFeedback(null);
    try {
      let nodesToUpgrade: string[] = [];
      if (upgradeScope === 'all') {
        nodesToUpgrade = hosts.map(h => h.name);
      } else if (upgradeScope === 'control-plane') {
        nodesToUpgrade = hosts.filter(h => h.assigned_role === 'control-plane').map(h => h.name);
      } else if (upgradeScope === 'worker-gpu') {
        nodesToUpgrade = hosts.filter(h => h.assigned_role === 'worker-gpu').map(h => h.name);
      } else if (upgradeScope === 'custom') {
        nodesToUpgrade = selectedUpgradeNodes.length > 0 ? selectedUpgradeNodes : hosts.slice(0, 3).map(h => h.name);
      }

      const res = await safeJsonFetch(`/api/v1/metal3/clusters/${activeCluster.id}/upgrade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_k8s_version: targetVer,
          policy: upgradePolicy,
          target_nodes: nodesToUpgrade,
          drain_timeout: drainTimeout,
        }),
      });

      if (res?.success) {
        setUpgradeProgress(res.data);
        setVersionFeedback({
          message: `${language === 'zh' ? '成功触发集群版本平滑升级！目标版本: ' : 'Successfully triggered cluster rolling upgrade! Target: '} ${targetVer}`,
          type: 'success',
        });
        await fetchMetal3Data();
      } else {
        const errMsg = typeof res?.error === 'string'
          ? res.error
          : res?.error?.message || res?.message || 'Upgrade trigger failed';
        setVersionFeedback({
          message: errMsg,
          type: 'error',
        });
      }
    } catch (err: any) {
      setVersionFeedback({
        message: err?.message || 'Network error during upgrade',
        type: 'error',
      });
    } finally {
      setIsApplyingVersion(false);
    }
  };

  // Apply Version to Single Specific Node Handler
  const handleApplyVersionToSingleNode = async (nodeName: string, targetVer?: string) => {
    const ver = targetVer || selectedTargetVersion;
    setIsApplyingVersion(true);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/nodes/version-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_name: nodeName,
          target_k8s_version: ver,
          policy: 'rolling',
          drain_timeout: 180,
        }),
      });
      if (res?.success) {
        setVersionFeedback({
          message: `${language === 'zh' ? '节点 ' : 'Node '}${nodeName} ${language === 'zh' ? '已成功应用版本: ' : 'successfully applied version: '}${ver}`,
          type: 'success',
        });
        await fetchMetal3Data();
      } else {
        const errMsg = typeof res?.error === 'string'
          ? res.error
          : res?.error?.message || res?.message || 'Node version apply failed';
        setVersionFeedback({
          message: errMsg,
          type: 'error',
        });
      }
    } catch (err: any) {
      setVersionFeedback({
        message: err?.message || 'Node version apply failed',
        type: 'error',
      });
    } finally {
      setIsApplyingVersion(false);
    }
  };

  // Single Node Safe Drain & Decommission
  const handleDrainNode = async (hostName: string) => {
    if (!activeCluster) return;
    if (
      !confirm(
        language === 'zh'
          ? `确认由 AI Agent 安全逐出并缩容节点 ${hostName}？(将执行 kubectl cordon & drain，抹除 NVMe 磁盘并下电归还备用池)`
          : `Confirm AI Agent safe cordon & drain on node ${hostName}? (Will cordon, drain pods, sanitize disk, and return to pool)`
      )
    ) {
      return;
    }

    setDrainingHostName(hostName);
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/clusters/${activeCluster.id}/scale-down-node`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_name: hostName }),
      });

      if (res?.success) {
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Drain node failed:', err);
    } finally {
      setDrainingHostName(null);
    }
  };

  // Dispatch Command to Eph-Node Agent
  const handleDispatchCommand = async (cmdToRun?: string) => {
    const cmd = cmdToRun || terminalCommand;
    if (!cmd.trim()) return;

    setExecutingCmd(true);
    setCommandFeedback(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/agent/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });

      if (res?.data) {
        setCommandFeedback(res.data);
        setTerminalCommand('');
        fetchMetal3Data();
      }
    } catch (err) {
      console.error('Failed to dispatch command:', err);
    } finally {
      setExecutingCmd(false);
    }
  };

  // Deploy Target Cluster
  const handleCreateCluster = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeployingCluster(true);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/clusters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newClusterName,
          k8s_version: newClusterK8sVer,
          cni: newClusterCNI,
          gpu_operator: 'NVIDIA GPU Operator v24.6.0 (CUDA 12.4 + FabricManager)',
          scale: {
            control_plane_nodes: Number(newClusterMasters),
            worker_nodes: Number(newClusterWorkers),
            gpu_nodes: Number(newClusterGpuNodes),
          },
        }),
      });

      if (res?.success) {
        setShowDeployModal(false);
        fetchMetal3Data();
        setActiveSubTab('cluster');
      }
    } catch (err) {
      console.error('Failed to create target cluster:', err);
    } finally {
      setDeployingCluster(false);
    }
  };

  // Copy Console Text Output
  const handleCopyTerminal = () => {
    const formatted = filteredTerminalLogs
      .map(
        l =>
          `[${new Date(l.timestamp).toLocaleTimeString()}] [${l.stream.toUpperCase()}] [${l.level.toUpperCase()}] ${l.raw_output || l.message}`
      )
      .join('\n');
    navigator.clipboard.writeText(formatted);
    setCopiedConsole(true);
    setTimeout(() => setCopiedConsole(false), 2000);
  };

  // Export Console Log File
  const handleExportLog = () => {
    const formatted = filteredTerminalLogs
      .map(
        l =>
          `[${l.timestamp}] [${l.stream.toUpperCase()}] [${l.source}] [${l.level.toUpperCase()}] ${l.raw_output || l.message}`
      )
      .join('\n');
    const blob = new Blob([formatted], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `metal3-${activeStream}-log-${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filtered Terminal Logs
  const filteredTerminalLogs = logs.filter(l => {
    const matchesStream = activeStream === 'all' || l.stream === activeStream;
    const matchesLevel = logLevelFilter === 'all' || l.level === logLevelFilter;
    const matchesSearch =
      !terminalSearch ||
      l.message.toLowerCase().includes(terminalSearch.toLowerCase()) ||
      (l.raw_output && l.raw_output.toLowerCase().includes(terminalSearch.toLowerCase())) ||
      l.source.toLowerCase().includes(terminalSearch.toLowerCase()) ||
      (l.target_host && l.target_host.toLowerCase().includes(terminalSearch.toLowerCase()));
    return matchesStream && matchesLevel && matchesSearch;
  });

  // Filtered hosts for Node Dashboard
  const filteredDashboardHosts = hosts.filter(h => {
    const matchesRole = dashboardRoleFilter === 'all' || h.assigned_role === dashboardRoleFilter;
    const matchesPower = dashboardPowerFilter === 'all' || h.power_status === dashboardPowerFilter;
    const matchesPhase = dashboardPhaseFilter === 'all' || h.provisioning_status === dashboardPhaseFilter;
    const matchesSearch =
      !dashboardSearchQuery ||
      h.name.toLowerCase().includes(dashboardSearchQuery.toLowerCase()) ||
      h.rack_location.toLowerCase().includes(dashboardSearchQuery.toLowerCase()) ||
      h.boot_mac_address.toLowerCase().includes(dashboardSearchQuery.toLowerCase()) ||
      (h.ip_addresses?.bmc_ip && h.ip_addresses.bmc_ip.includes(dashboardSearchQuery)) ||
      (h.ip_addresses?.provisioning_ip && h.ip_addresses.provisioning_ip.includes(dashboardSearchQuery)) ||
      (h.ip_addresses?.target_ip && h.ip_addresses.target_ip.includes(dashboardSearchQuery)) ||
      h.hardware.vendor.toLowerCase().includes(dashboardSearchQuery.toLowerCase()) ||
      h.hardware.gpus.toLowerCase().includes(dashboardSearchQuery.toLowerCase());
    return matchesRole && matchesPower && matchesPhase && matchesSearch;
  });

  const activeCluster = clusters[0];

  return (
    <div className="space-y-6">
      {/* Top Banner & Header (QingCloud Steel-Slate Blue Hero + Carbon KPI Dock) */}
      <div className="rounded-2xl overflow-hidden border border-[#365779] shadow-sm bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] text-white">
        <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5 mb-2">
              <div className="w-8 h-8 rounded-lg bg-[#00A971] flex items-center justify-center text-white shadow-xs">
                <Boxes className="w-5 h-5" />
              </div>
              <h1 className="text-xl font-bold text-white tracking-tight">{t.metal3Title}</h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-white/15 border border-white/25 text-white flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#4ADE80]" />
                eph-node Agent Active (mTLS 1.3)
              </span>
            </div>
            <p className="text-xs text-slate-100/90 max-w-4xl leading-relaxed">{t.metal3Subtitle}</p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => setShowDeployModal(true)}
              className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 shadow-xs transition cursor-pointer whitespace-nowrap"
            >
              <Zap className="w-4 h-4" />
              <span>{t.btnDeployCluster}</span>
            </button>
            <button
              onClick={fetchMetal3Data}
              disabled={refreshing}
              className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              title="Refresh Fleet Status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{language === 'zh' ? '刷新全量状态' : 'Sync Fleet'}</span>
            </button>
          </div>
        </div>

        {/* Anchored Carbon Charcoal KPI Dock Strip */}
        <div className="bg-[#14171C] border-t border-[#232830] px-6 py-4 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-[#1B1F26] border border-[#2A303A] rounded-lg p-3">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>{language === 'zh' ? '引导节点 (eph-node)' : 'Bootstrap Eph-Node'}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#232934] text-sky-300 border border-[#343D4B]">
                v1.31.2
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-white font-mono tabular-nums">{ephNode?.status || 'ONLINE'}</span>
              <span className="text-xs text-emerald-400 font-mono">1 Node K8s</span>
            </div>
            <div className="text-[10px] text-slate-400 mt-1 truncate font-mono">
              {ephNode?.ip_address || '10.240.10.1'} | {(ephNode?.host_specs?.cpu ? ephNode.host_specs.cpu.split(' ')[0] : '64')} Cores
            </div>
          </div>

          <div className="bg-[#1B1F26] border border-[#2A303A] rounded-lg p-3">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>{language === 'zh' ? 'BareMetalHost 裸机资产' : 'BMH Fleet Scale'}</span>
              <Server className="w-3.5 h-3.5 text-sky-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-white font-mono tabular-nums">{hosts.length}</span>
              <span className="text-xs text-slate-400">
                ({hosts.filter(h => h.assigned_role === 'worker-gpu').length} GPU Nodes)
              </span>
            </div>
            <div className="text-[10px] text-emerald-400 mt-1 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              <span className="tabular-nums">
                {hosts.filter(h => h.provisioning_status === 'ActiveInCluster').length} Active in Cluster
              </span>
            </div>
          </div>

          <div className="bg-[#1B1F26] border border-[#2A303A] rounded-lg p-3">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>{language === 'zh' ? 'NVIDIA H100 GPU 算力' : 'AI Accelerators'}</span>
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-emerald-400 font-mono tabular-nums">
                {hosts.filter(h => h.assigned_role === 'worker-gpu').length * 8}
              </span>
              <span className="text-xs text-slate-400">x H100 SXM5</span>
            </div>
            <div className="text-[10px] text-sky-300 mt-1 truncate font-mono">
              NVLink 900GB/s • 400G ConnectX-7
            </div>
          </div>

          <div className="bg-[#1B1F26] border border-[#2A303A] rounded-lg p-3">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>{language === 'zh' ? '目标集群部署状态' : 'Target K8s Deployment'}</span>
              <Boxes className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-white font-mono tabular-nums">
                {activeCluster ? `${activeCluster.progress_percent}%` : 'IDLE'}
              </span>
              <span className="text-xs text-emerald-400 truncate font-mono">{activeCluster?.name}</span>
            </div>
            <div className="text-[10px] text-slate-400 mt-1 truncate">
              {activeCluster?.status === 'CONFIGURING_GPU_ROCE'
                ? 'RoCEv2 Fabric Init'
                : activeCluster?.status === 'SCALING_UP'
                  ? 'AI Agent Elastic Scale-Up'
                  : activeCluster?.status === 'SCALING_DOWN'
                    ? 'AI Agent Graceful Scale-Down'
                    : activeCluster?.status === 'UPGRADING_VERSION'
                      ? 'AI Agent In-Place Rolling Upgrade'
                      : activeCluster?.status}
            </div>
          </div>
        </div>
      </div>

      {/* Proactive Health Alerts Feedback Toast */}
      {alertFeedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between text-xs transition ${
            alertFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-sky-50 border-sky-200 text-[#3B5F82]'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{alertFeedback.message}</span>
          </div>
          <button
            onClick={() => setAlertFeedback(null)}
            className="p-1 rounded hover:bg-black/5 text-slate-500 hover:text-slate-900 transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Proactive Health Alert System Banner */}
      {(() => {
        const activeAlerts = alerts.filter(a => a.status !== 'RESOLVED');
        if (activeAlerts.length > 0) {
          return (
            <div className="p-4 rounded-xl border border-rose-200 bg-rose-50/70 shadow-2xs space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-rose-200 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-lg bg-rose-100 text-rose-700 border border-rose-200">
                    <BellRing className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900 tracking-tight">{t.alertBannerTitle}</h3>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-600 text-white tabular-nums">
                        {activeAlerts.length} {t.alertDegradedCount}
                      </span>
                    </div>
                    <p className="text-[11px] text-rose-700 mt-0.5">
                      {language === 'zh'
                        ? 'eph-node AI Agent 智能感知 BareMetalHost 降级与装机中断，支持带外一键自愈与协同群告警派发。'
                        : 'eph-node AI Agent actively senses baremetal degradation and provisioning interruptions, providing out-of-band self-healing & bot dispatch.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => handleSimulateAlert('NODE_DEGRADED')}
                    disabled={simulatingAlert}
                    className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-mono flex items-center gap-1.5 transition cursor-pointer"
                    title="Simulate Node Degraded Alert"
                  >
                    <Flame className="w-3.5 h-3.5 text-amber-600" />
                    <span>{simulatingAlert ? '...' : (language === 'zh' ? '模拟性能降级 (Degraded)' : 'Drill: Degraded')}</span>
                  </button>
                  <button
                    onClick={() => handleSimulateAlert('PROVISIONING_FAILED')}
                    disabled={simulatingAlert}
                    className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-mono flex items-center gap-1.5 transition cursor-pointer"
                    title="Simulate Provisioning Failed Alert"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                    <span>{simulatingAlert ? '...' : (language === 'zh' ? '模拟装机中断 (Failed)' : 'Drill: Failed')}</span>
                  </button>
                </div>
              </div>

              {/* Alert Items List */}
              <div className="space-y-3">
                {activeAlerts.map(alert => (
                  <div
                    key={alert.id}
                    className="p-3.5 rounded-lg bg-white border border-rose-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                            alert.severity === 'CRITICAL'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {alert.severity === 'CRITICAL' ? t.alertSeverityCritical : t.alertSeverityWarning}
                        </span>
                        <span className="font-mono font-bold text-slate-900">{alert.host_name}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                          {alert.error_code}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          {new Date(alert.detected_at).toLocaleTimeString()}
                        </span>
                      </div>

                      <div className="font-semibold text-slate-900">
                        {language === 'zh' ? alert.title : alert.title_en}
                      </div>

                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        {language === 'zh' ? alert.message : alert.message_en}
                      </p>

                      {alert.diagnostics && (
                        <div className="mt-1 flex flex-wrap gap-2 text-[10px] font-mono text-slate-600 bg-slate-50 p-2 rounded border border-slate-200">
                          <span>Phase: {alert.diagnostics.phase}</span>
                          <span>• BMC: {alert.diagnostics.bmc_ip}</span>
                          {alert.diagnostics.temperature_c && <span>• Temp: {alert.diagnostics.temperature_c}°C</span>}
                          <span className="text-amber-700 font-semibold">• {alert.diagnostics.error_detail}</span>
                        </div>
                      )}
                    </div>

                    {/* Alert Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        onClick={() => handleRemediateAlert(alert.id)}
                        disabled={remediatingAlertId === alert.id}
                        className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                      >
                        <Wrench className={`w-3.5 h-3.5 ${remediatingAlertId === alert.id ? 'animate-spin' : ''}`} />
                        <span>{remediatingAlertId === alert.id ? t.alertStatusResolving : t.alertAutoRemediateBtn}</span>
                      </button>

                      {/* Dispatch Buttons */}
                      <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg p-0.5">
                        <button
                          onClick={() => handleDispatchAlert(alert.id, 'feishu')}
                          disabled={dispatchingChannel?.alertId === alert.id}
                          className={`px-2 py-1 rounded text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                            alert.dispatched_channels.includes('feishu')
                              ? 'bg-sky-50 text-[#3B5F82] border border-sky-200'
                              : 'text-slate-700 hover:text-slate-900 hover:bg-white'
                          }`}
                          title="Dispatch to Feishu"
                        >
                          <Send className="w-3 h-3 text-[#3B5F82]" />
                          <span>{language === 'zh' ? '飞书' : 'Feishu'}</span>
                          {alert.dispatched_channels.includes('feishu') && <Check className="w-3 h-3 text-[#00A971]" />}
                        </button>
                        <button
                          onClick={() => handleDispatchAlert(alert.id, 'wecom')}
                          disabled={dispatchingChannel?.alertId === alert.id}
                          className={`px-2 py-1 rounded text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                            alert.dispatched_channels.includes('wecom')
                              ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                              : 'text-slate-700 hover:text-slate-900 hover:bg-white'
                          }`}
                          title="Dispatch to WeCom"
                        >
                          <span>{language === 'zh' ? '企微' : 'WeCom'}</span>
                          {alert.dispatched_channels.includes('wecom') && <Check className="w-3 h-3 text-[#00A971]" />}
                        </button>
                        <button
                          onClick={() => handleDispatchAlert(alert.id, 'dingtalk')}
                          disabled={dispatchingChannel?.alertId === alert.id}
                          className={`px-2 py-1 rounded text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                            alert.dispatched_channels.includes('dingtalk')
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'text-slate-700 hover:text-slate-900 hover:bg-white'
                          }`}
                          title="Dispatch to DingTalk"
                        >
                          <span>{language === 'zh' ? '钉钉' : 'DingTalk'}</span>
                          {alert.dispatched_channels.includes('dingtalk') && <Check className="w-3 h-3 text-[#00A971]" />}
                        </button>
                      </div>

                      <button
                        onClick={() => handleDismissAlert(alert.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 border border-slate-200 text-xs transition cursor-pointer"
                        title={t.alertDismissBtn}
                      >
                        {t.alertDismissBtn}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        }

        // Nominal Zero-Alert state
        return (
          <div className="p-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-slate-700">
              <div className="p-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[#00875A]">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <span className="font-medium text-slate-800">
                {language === 'zh'
                  ? '裸金属节点主动健康监控就绪: 全量 67 节点处于就绪/装机状态 (零活跃 Degraded / Failed 告警)'
                  : 'Proactive Health Watchdog Active: All 67 baremetal hosts nominal (0 active Degraded/Failed alerts)'}
              </span>
            </div>

            <button
              onClick={() => handleSimulateAlert('PROVISIONING_FAILED')}
              disabled={simulatingAlert}
              className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-amber-50 border border-slate-200 hover:border-amber-300 text-amber-700 text-xs font-mono flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap"
              title="Simulate a node failure alert to verify watchdog & auto-healing"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              <span>{simulatingAlert ? '...' : t.alertSimulateBtn}</span>
            </button>
          </div>
        );
      })()}

      {/* Main Navigation Sub-Tabs (QingCloud Light Segment Bar) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        {/* Tab 1: Node Dashboard */}
        <button
          onClick={() => setActiveSubTab('dashboard')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'dashboard'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Gauge className="w-4 h-4" />
          <span>{t.tabNodeDashboard}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${
              activeSubTab === 'dashboard' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            {hosts.length} Nodes
          </span>
        </button>

        {/* Tab: Dual-Agent Orchestration */}
        <button
          onClick={() => setActiveSubTab('dualagent')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'dualagent'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>{t.tabMetal3DualAgent}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'dualagent' ? 'bg-white/20 text-white' : 'bg-sky-50 border border-sky-200 text-[#3B5F82]'
            }`}
          >
            Eph ⇄ Target
          </span>
        </button>

        {/* Tab: Dual-Network & Multi-CNI Coexistence */}
        <button
          onClick={() => setActiveSubTab('multicni')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'multicni'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Network className="w-4 h-4" />
          <span>{t.tabMetal3MultiCNI}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'multicni' ? 'bg-white/20 text-white' : 'bg-emerald-50 border border-emerald-200 text-[#00875A]'
            }`}
          >
            5-CNI Mesh
          </span>
        </button>

        {/* Tab: KubeVirt for 3PP VNFs */}
        <button
          onClick={() => setActiveSubTab('kubevirt')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'kubevirt'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Monitor className="w-4 h-4" />
          <span>{language === 'zh' ? 'KubeVirt (3PP VNFs)' : 'KubeVirt (3PP VNFs)'}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'kubevirt' ? 'bg-white/20 text-white' : 'bg-sky-50 border border-sky-200 text-[#3B5F82]'
            }`}
          >
            Pool 1 · VM
          </span>
        </button>

        {/* Tab: Hybrid Node Pools */}
        <button
          onClick={() => setActiveSubTab('hybrid-pools')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'hybrid-pools'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>{language === 'zh' ? '混合池 (Pool1 VM + Pool2 CNF)' : 'Hybrid Pools (Pool1 VM + Pool2 CNF)'}</span>
        </button>

        {/* Tab: Air-Gap CAPI, AI Agent Pods, chronyd NTP & Rook-Ceph */}
        <button
          onClick={() => setActiveSubTab('airgap-ntp-ceph')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'airgap-ntp-ceph'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          <span>{language === 'zh' ? '零 GitHub · Agent Pods · NTP · Ceph' : 'Air-Gap · Pods · NTP · Ceph'}</span>
        </button>

        {/* Tab: Talos Omni-Style Rapid Deployment Wizard */}
        <button
          onClick={() => setActiveSubTab('omni')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'omni'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Zap className="w-4 h-4" />
          <span>{t.tabMetal3Omni}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'omni' ? 'bg-white/20 text-white' : 'bg-amber-50 border border-amber-200 text-amber-700'
            }`}
          >
            120s Omni
          </span>
        </button>

        {/* Tab: Kubernetes Version Matrix */}
        <button
          onClick={() => setActiveSubTab('versions')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'versions'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>{t.tabMetal3Versions || (language === 'zh' ? 'K8s 多版本编排矩阵' : 'K8s Version Matrix')}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'versions' ? 'bg-white/20 text-white' : 'bg-sky-50 border border-sky-200 text-[#3B5F82]'
            }`}
          >
            v1.33 ~ v1.36
          </span>
        </button>

        {/* Tab 3: Target Cluster Pipeline */}
        <button
          onClick={() => setActiveSubTab('cluster')}
          className={`px-3.5 py-2 text-xs font-medium rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'cluster'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>{language === 'zh' ? '目标集群流水线' : 'Target K8s Pipeline'}</span>
          {activeCluster && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                activeSubTab === 'cluster' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {activeCluster.scale?.total_nodes ?? ((activeCluster.control_plane_nodes || 3) + (activeCluster.worker_nodes || 7))} Nodes
            </span>
          )}
        </button>

        {/* Tab 4: BMH Fleet Specs */}
        <button
          onClick={() => setActiveSubTab('fleet')}
          className={`px-3.5 py-2 text-xs font-medium rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'fleet'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Server className="w-4 h-4" />
          <span>{language === 'zh' ? 'BareMetalHost 资产台账' : 'BMH Asset Spec Table'}</span>
        </button>

        {/* Tab 5: Ephemeral Node Architecture & EPH-Live OS Offline Repo */}
        <button
          onClick={() => setActiveSubTab('ephnode')}
          className={`px-3.5 py-2 text-xs font-medium rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'ephnode'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Cpu className="w-4 h-4" />
          <span>{language === 'zh' ? 'EPH-Live OS · 离线部署' : 'EPH-Live OS & Offline Deploy'}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
              activeSubTab === 'ephnode' ? 'bg-white/20 text-white' : 'bg-sky-50 border border-sky-200 text-[#3B5F82]'
            }`}
          >
            RAM Pod
          </span>
        </button>

        {/* Tab 2: Terminal & Multi-Stream Output */}
        <button
          onClick={() => setActiveSubTab('terminal')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'terminal'
              ? 'bg-[#00A971] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Terminal className="w-4 h-4" />
          <span>{t.tabTerminalLogs}</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono flex items-center gap-1 ${
              activeSubTab === 'terminal' ? 'bg-white/20 text-white' : 'bg-emerald-50 border border-emerald-200 text-[#00875A]'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${activeSubTab === 'terminal' ? 'bg-white' : 'bg-[#00A971]'}`} />
            Live Stream
          </span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* --- TAB 1: DEDICATED NODE DASHBOARD VIEW (INDIVIDUAL NODE VISUALIZATION) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'dashboard' && (
        <div className="space-y-6">
          {/* Dashboard Summary KPI Header */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between">
              <span className="text-xs text-slate-500 font-medium">
                {language === 'zh' ? '裸机节点总量' : 'Total BareMetal Fleet'}
              </span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono text-slate-900 tabular-nums">{hosts.length}</span>
                <span className="text-xs text-slate-500">Nodes</span>
              </div>
              <div className="mt-1 text-[11px] text-[#3B5F82] flex items-center gap-1 font-medium">
                <span>100% Redfish BMC Ready</span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between">
              <span className="text-xs text-slate-500 font-medium">{t.filterByPower}</span>
              <div className="mt-2 flex items-center gap-3">
                <span className="flex items-center gap-1.5 text-xs text-[#00875A] font-mono font-bold tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                  {hosts.filter(h => h.power_status === 'ON').length} ON
                </span>
                <span className="flex items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-slate-400" />
                  {hosts.filter(h => h.power_status === 'OFF').length} OFF
                </span>
                {hosts.some(h => h.power_status === 'REBOOTING' || h.power_status === 'PXE_BOOTING') && (
                  <span className="flex items-center gap-1 text-xs text-amber-700 font-mono tabular-nums">
                    <RotateCw className="w-3 h-3 animate-spin" />
                    {hosts.filter(h => h.power_status === 'REBOOTING' || h.power_status === 'PXE_BOOTING').length}
                  </span>
                )}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Avg Power: 3,420W / Supernode</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between">
              <span className="text-xs text-slate-500 font-medium">{t.filterByPhase}</span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-lg font-bold font-mono text-[#00875A] tabular-nums">
                  {hosts.filter(h => h.provisioning_status === 'ActiveInCluster').length}
                </span>
                <span className="text-xs text-slate-500">Joined</span>
                <span className="text-xs text-[#3B5F82] font-mono ml-2 tabular-nums">
                  {hosts.filter(h => h.provisioning_status === 'Provisioning').length} Provisioning
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                {hosts.filter(h => h.provisioning_status === 'Available').length} Available in Pool
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between">
              <span className="text-xs text-slate-500 font-medium">
                {language === 'zh' ? 'GPU 拓扑与 RoCEv2' : 'GPU Fabric & RoCEv2'}
              </span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono text-[#3B5F82] tabular-nums">64</span>
                <span className="text-xs text-slate-500">x H100 80GB</span>
              </div>
              <div className="mt-1 text-[11px] text-[#00875A] truncate font-medium">
                8x 400Gbps CX-7 / node • MTU 9000
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between">
              <span className="text-xs text-slate-500 font-medium">
                {language === 'zh' ? '平均热度与传感器' : 'Fleet Thermal & Health'}
              </span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-xl font-bold font-mono text-slate-900 tabular-nums">41.8°C</span>
                <span className="text-xs text-[#00875A] font-mono font-semibold">Nominal</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500">0 Critical Alarms • Fans 100% OK</div>
            </div>
          </div>

          {/* Filter & Search Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3 flex-1">
              {/* Search */}
              <div className="relative min-w-[240px] flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder={
                    language === 'zh'
                      ? '搜索节点名、BMC IP、业务 IP、MAC、机架...'
                      : 'Search node name, BMC IP, target IP, MAC, rack...'
                  }
                  value={dashboardSearchQuery}
                  onChange={e => setDashboardSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                />
                {dashboardSearchQuery && (
                  <button
                    onClick={() => setDashboardSearchQuery('')}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Role filter */}
              <select
                value={dashboardRoleFilter}
                onChange={e => setDashboardRoleFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-[#00A971] focus:bg-white"
              >
                <option value="all">{language === 'zh' ? '全部角色' : 'All Roles'}</option>
                <option value="control-plane">Control Plane (3)</option>
                <option value="worker-gpu">Worker GPU Supernodes (8)</option>
                <option value="worker-compute">Worker Compute (4)</option>
              </select>

              {/* Power filter */}
              <select
                value={dashboardPowerFilter}
                onChange={e => setDashboardPowerFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-[#00A971] focus:bg-white"
              >
                <option value="all">{language === 'zh' ? '全部电源状态' : 'All Power States'}</option>
                <option value="ON">Power ON</option>
                <option value="OFF">Power OFF</option>
                <option value="REBOOTING">Rebooting</option>
                <option value="PXE_BOOTING">PXE Booting</option>
              </select>

              {/* Phase filter */}
              <select
                value={dashboardPhaseFilter}
                onChange={e => setDashboardPhaseFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-[#00A971] focus:bg-white"
              >
                <option value="all">{language === 'zh' ? '全部部署阶段' : 'All Phases'}</option>
                <option value="ActiveInCluster">ActiveInCluster</option>
                <option value="Provisioning">Provisioning</option>
                <option value="Inspecting">Inspecting</option>
                <option value="Available">Available</option>
              </select>
            </div>

            {/* View Mode Toggle */}
            <div className="flex items-center gap-1.5 border border-slate-200 rounded-lg p-1 bg-slate-100 shrink-0">
              <button
                onClick={() => setDashboardViewMode('grid')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer ${
                  dashboardViewMode === 'grid' ? 'bg-[#00A971] text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {language === 'zh' ? '矩阵网格卡片' : 'Grid Cards'}
              </button>
              <button
                onClick={() => setDashboardViewMode('table')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer ${
                  dashboardViewMode === 'table' ? 'bg-[#00A971] text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {language === 'zh' ? '紧凑明细表' : 'Spec Table'}
              </button>
            </div>
          </div>

          {/* GRID CARDS VIEW */}
          {dashboardViewMode === 'grid' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredDashboardHosts.map(host => {
                const isGpu = host.assigned_role === 'worker-gpu';
                const isMaster = host.assigned_role === 'control-plane';
                const isPowerOn = host.power_status === 'ON';
                const isDraining = drainingHostName === host.name;
                const hostAlert = alerts.find(a => a.host_name === host.name && a.status !== 'RESOLVED');
                const isDegradedOrFailed =
                  host.provisioning_status === 'Degraded' ||
                  host.provisioning_status === 'Provisioning Failed' ||
                  !!hostAlert;

                return (
                  <div
                    key={host.name}
                    className={`border rounded-xl p-4 transition-all flex flex-col justify-between shadow-2xs ${
                      isDegradedOrFailed
                        ? 'border-rose-300 bg-rose-50/40'
                        : host.provisioning_status === 'Provisioning'
                          ? 'bg-white border-sky-300'
                          : isPowerOn
                            ? 'bg-white border-slate-200 hover:border-slate-300'
                            : 'bg-slate-50 border-slate-200 opacity-85'
                    }`}
                  >
                    <div>
                      {/* Host Header */}
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-sm text-slate-900 tracking-tight">{host.name}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                              {host.rack_location}
                            </span>
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-sky-50 text-[#3B5F82] border border-sky-200 flex items-center gap-1">
                              <Boxes className="w-2.5 h-2.5" />
                              {host.k8s_version || 'v1.31.2'}
                            </span>
                            {host.upgrade_status && host.upgrade_status !== 'IDLE' && (
                              <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                {host.upgrade_status}
                              </span>
                            )}
                            {isDegradedOrFailed && (
                              <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                                ALERT
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">{host.hardware.model}</div>
                        </div>

                        {/* Power Indicator */}
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold flex items-center gap-1.5 border ${
                              host.power_status === 'ON'
                                ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                : host.power_status === 'OFF'
                                  ? 'bg-slate-100 text-slate-600 border-slate-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                host.power_status === 'ON'
                                  ? 'bg-[#00A971]'
                                  : host.power_status === 'OFF'
                                    ? 'bg-slate-400'
                                    : 'bg-amber-500'
                              }`}
                            />
                            {host.power_status}
                          </span>

                          <span
                            className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                              isMaster
                                ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                                : isGpu
                                  ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {host.assigned_role}
                          </span>
                        </div>
                      </div>

                      {/* Provisioning Phase Badge & Progress Bar */}
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 mb-3">
                        <div className="flex items-center justify-between text-[11px] mb-1.5">
                          <span className="text-slate-600 font-medium">
                            {language === 'zh' ? 'Ironic 编排阶段:' : 'Provisioning Phase:'}
                          </span>
                          <span
                            className={`font-mono font-semibold ${
                              isDegradedOrFailed
                                ? 'text-rose-700 font-bold'
                                : host.provisioning_status === 'ActiveInCluster'
                                  ? 'text-[#00875A]'
                                  : host.provisioning_status === 'Provisioning'
                                    ? 'text-[#3B5F82]'
                                    : host.provisioning_status === 'Inspecting'
                                      ? 'text-amber-700'
                                      : 'text-slate-700'
                            }`}
                          >
                            {host.provisioning_status}
                          </span>
                        </div>
                        <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-500 ${
                              isDegradedOrFailed
                                ? 'bg-rose-500'
                                : host.provisioning_status === 'ActiveInCluster'
                                  ? 'bg-[#00A971]'
                                  : host.provisioning_status === 'Provisioning'
                                    ? 'bg-[#3B5F82]'
                                    : host.provisioning_status === 'Inspecting'
                                      ? 'bg-amber-500'
                                      : 'bg-slate-400'
                            }`}
                            style={{ width: `${host.provisioning_progress_percent}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1 font-mono">
                          <span>Image: {(host.boot_image ? host.boot_image.replace(/\.iso$/, '') : 'talos-v1.8')}</span>
                          <span className="tabular-nums">{host.provisioning_progress_percent}%</span>
                        </div>
                      </div>

                      {/* IP Addresses Matrix */}
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 mb-3 space-y-1.5 text-[11px] font-mono">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 flex items-center gap-1">
                            <Radio className="w-3 h-3 text-[#3B5F82]" />
                            {language === 'zh' ? 'BMC 带外 IP:' : 'BMC OOB IP:'}
                          </span>
                          <span className="text-slate-800 font-semibold">{host.ip_addresses?.bmc_ip || 'N/A'}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 flex items-center gap-1">
                            <Network className="w-3 h-3 text-[#3B5F82]" />
                            {language === 'zh' ? 'PXE 引导 IP:' : 'PXE Prov IP:'}
                          </span>
                          <span className="text-slate-700">{host.ip_addresses?.provisioning_ip || 'DHCP'}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 flex items-center gap-1">
                            <Boxes className="w-3 h-3 text-[#00A971]" />
                            {language === 'zh' ? 'K8s 业务 IP:' : 'Target K8s IP:'}
                          </span>
                          <span className="text-[#00875A] font-semibold">
                            {host.ip_addresses?.target_ip || 'Unassigned'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between pt-1 border-t border-slate-200 text-[10px]">
                          <span className="text-slate-500">MAC: {host.boot_mac_address}</span>
                          <span className="text-slate-500 font-sans">{host.bmc_protocol}</span>
                        </div>
                      </div>

                      {/* Hardware Spec Chips */}
                      <div className="grid grid-cols-2 gap-2 text-[10px] mb-3">
                        <div className="bg-slate-50 border border-slate-200 rounded p-1.5">
                          <span className="text-slate-500 block mb-0.5">CPU & Memory</span>
                          <span className="text-slate-900 font-mono font-medium block truncate tabular-nums">
                            {host.hardware.cores}C • {host.hardware.ram_gb}GB
                          </span>
                        </div>
                        <div className="bg-slate-50 border border-slate-200 rounded p-1.5">
                          <span className="text-slate-500 block mb-0.5">Accelerators</span>
                          <span className="text-[#00875A] font-mono font-medium block truncate">
                            {isGpu ? '8x H100 SXM5' : 'None (CPU Node)'}
                          </span>
                        </div>
                      </div>

                      {/* Live Sensors Summary */}
                      {host.sensors && (
                        <div className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200 mb-3 tabular-nums">
                          <span className="text-slate-700 flex items-center gap-1 font-mono">
                            <Flame className="w-3 h-3 text-amber-600" />
                            {host.sensors.cpu_temp_c}°C
                          </span>
                          <span className="text-slate-700 flex items-center gap-1 font-mono">
                            <Activity className="w-3 h-3 text-[#3B5F82]" />
                            {host.sensors.fan_speed_rpm.toLocaleString()} RPM
                          </span>
                          <span className="text-slate-700 flex items-center gap-1 font-mono">
                            <Zap className="w-3 h-3 text-[#00A971]" />
                            {host.sensors.power_watts} W
                          </span>
                        </div>
                      )}

                      {/* Active Alert Notification on Card */}
                      {hostAlert && (
                        <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 mb-3 space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-rose-700 flex items-center gap-1">
                              <BellRing className="w-3 h-3 text-rose-600" />
                              {hostAlert.severity}: {hostAlert.error_code}
                            </span>
                            <button
                              onClick={() => handleRemediateAlert(hostAlert.id)}
                              disabled={remediatingAlertId === hostAlert.id}
                              className="px-2 py-0.5 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[10px] font-semibold flex items-center gap-1 transition cursor-pointer"
                            >
                              <Wrench className={`w-2.5 h-2.5 ${remediatingAlertId === hostAlert.id ? 'animate-spin' : ''}`} />
                              <span>{remediatingAlertId === hostAlert.id ? '...' : (language === 'zh' ? 'AI 自愈' : 'Auto-Heal')}</span>
                            </button>
                          </div>
                          <div className="text-[10px] text-rose-800 leading-tight line-clamp-2">
                            {language === 'zh' ? hostAlert.message : hostAlert.message_en}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Quick Power Actions & SOL Inspector */}
                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1 flex-wrap">
                        {isPowerOn ? (
                          <button
                            onClick={() => handlePowerAction(host.name, 'off')}
                            className="px-2 py-1 rounded bg-slate-50 hover:bg-rose-50 hover:text-rose-700 text-slate-700 text-[11px] font-medium transition cursor-pointer border border-slate-200 hover:border-rose-300"
                            title="Power OFF via Redfish"
                          >
                            {t.btnPowerOff}
                          </button>
                        ) : (
                          <button
                            onClick={() => handlePowerAction(host.name, 'on')}
                            className="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-[#00875A] text-[11px] font-medium transition cursor-pointer border border-emerald-200"
                            title="Power ON via Redfish"
                          >
                            {t.btnPowerOn}
                          </button>
                        )}

                        <button
                          onClick={() => handlePowerAction(host.name, 'reboot')}
                          className="px-2 py-1 rounded bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium transition cursor-pointer border border-slate-200"
                          title="Warm Reboot"
                        >
                          {t.btnReboot}
                        </button>

                        <button
                          onClick={() => handleInspectHost(host.name)}
                          className="px-2 py-1 rounded bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium transition cursor-pointer border border-slate-200"
                          title="Trigger Ironic Inspector"
                        >
                          {t.btnInspect}
                        </button>

                        {/* Drain / Scale-down single node button if node is in cluster */}
                        {host.provisioning_status === 'ActiveInCluster' && !isMaster && (
                          <button
                            onClick={() => handleDrainNode(host.name)}
                            disabled={isDraining}
                            className="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[11px] font-medium transition cursor-pointer flex items-center gap-1"
                            title="AI Agent Safe Cordon & Drain (Scale-Down)"
                          >
                            {isDraining ? <RotateCw className="w-3 h-3 animate-spin" /> : <ArrowDownCircle className="w-3 h-3" />}
                            <span>{t.btnDrain}</span>
                          </button>
                        )}

                        {/* Apply Version quick button */}
                        <button
                          onClick={() => handleApplyVersionToSingleNode(host.name)}
                          disabled={isApplyingVersion}
                          className="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 text-[#3B5F82] border border-sky-200 text-[11px] font-medium transition cursor-pointer flex items-center gap-1"
                          title={`Apply Kubernetes ${selectedTargetVersion} to ${host.name}`}
                        >
                          <Boxes className="w-3 h-3 text-[#3B5F82]" />
                          <span>{t.btnApplyToNode || (language === 'zh' ? '应用版本' : 'Apply')}</span>
                        </button>
                      </div>

                      <button
                        onClick={() => setSelectedHost(host)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00875A] border border-emerald-200 text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap"
                        title={language === 'zh' ? '查看节点详细配置、带外传感器与串口控制台 (SOL)' : 'View Host Details, Sensors & SOL Serial Console'}
                      >
                        <Eye className="w-3.5 h-3.5 text-[#00A971]" />
                        <span>{t.btnSol}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TABLE SPEC VIEW */}
          {dashboardViewMode === 'table' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-mono">
                    <tr>
                      <th className="py-3 px-4">HOST & RACK</th>
                      <th className="py-3 px-3">K8S VER</th>
                      <th className="py-3 px-3">POWER</th>
                      <th className="py-3 px-3">PHASE</th>
                      <th className="py-3 px-3">BMC OOB IP</th>
                      <th className="py-3 px-3">PROV IP</th>
                      <th className="py-3 px-3">TARGET K8S IP</th>
                      <th className="py-3 px-3">CPU / RAM</th>
                      <th className="py-3 px-3">ACCELERATOR</th>
                      <th className="py-3 px-3">SENSORS</th>
                      <th className="py-3 px-4 text-right">ACTIONS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {filteredDashboardHosts.map(host => {
                      const isPowerOn = host.power_status === 'ON';
                      const isMaster = host.assigned_role === 'control-plane';
                      return (
                        <tr key={host.name} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{host.name}</div>
                            <div className="text-[10px] text-slate-500 font-sans">
                              {host.rack_location} • {(host.hardware?.model ? host.hardware.model.split(' ')[0] : 'Dell-R760xa')}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-50 text-[#3B5F82] border border-sky-200">
                              {host.k8s_version || 'v1.31.2'}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                isPowerOn
                                  ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                              }`}
                            >
                              {host.power_status}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-medium border ${
                                host.provisioning_status === 'ActiveInCluster'
                                  ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                  : host.provisioning_status === 'Provisioning'
                                    ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {host.provisioning_status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-slate-700">{host.ip_addresses?.bmc_ip || 'N/A'}</td>
                          <td className="py-3 px-3 text-slate-500">{host.ip_addresses?.provisioning_ip || 'N/A'}</td>
                          <td className="py-3 px-3 text-[#00875A] font-semibold">
                            {host.ip_addresses?.target_ip || 'Unassigned'}
                          </td>
                          <td className="py-3 px-3 text-slate-700 tabular-nums">
                            {host.hardware.cores}C / {host.hardware.ram_gb}G
                          </td>
                          <td className="py-3 px-3 text-[#3B5F82]">
                            {host.assigned_role === 'worker-gpu' ? '8x H100 SXM5' : 'None'}
                          </td>
                          <td className="py-3 px-3 text-slate-600 tabular-nums">
                            {host.sensors ? `${host.sensors.cpu_temp_c}°C / ${host.sensors.power_watts}W` : 'N/A'}
                          </td>
                          <td className="py-3 px-4 text-right space-x-1 whitespace-nowrap">
                            <button
                              onClick={() => handleApplyVersionToSingleNode(host.name)}
                              disabled={isApplyingVersion}
                              className="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 text-[#3B5F82] border border-sky-200 text-[11px] font-sans transition cursor-pointer"
                              title={`Apply Kubernetes ${selectedTargetVersion} to ${host.name}`}
                            >
                              {language === 'zh' ? '应用版本' : 'Apply'}
                            </button>
                            {host.provisioning_status === 'ActiveInCluster' && !isMaster && (
                              <button
                                onClick={() => handleDrainNode(host.name)}
                                className="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[11px] font-sans transition cursor-pointer"
                                title="Drain & Scale Down"
                              >
                                {language === 'zh' ? '安全缩容' : 'Drain'}
                              </button>
                            )}
                            <button
                              onClick={() => setSelectedHost(host)}
                              className="px-2.5 py-1 rounded bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-[11px] font-medium transition cursor-pointer inline-flex items-center gap-1"
                              title={language === 'zh' ? '查看节点详情与控制台' : 'View Host Details & Console'}
                            >
                              <Eye className="w-3 h-3 text-[#00A971]" />
                              <span>{t.btnSol}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- TAB 2: TEXT TERMINAL & MULTI-STREAM OUTPUT (ALL 3 LOG STREAMS) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'terminal' && (
        <div className="space-y-6">
          {/* Remote AI Agent Live Status Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00A971]">
                    <Activity className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-sm font-bold text-slate-900 font-mono">
                      {agentTelemetry?.name || 'eph-node-metal3-orchestrator'}
                    </span>
                    <span className="ml-2 text-xs text-[#3B5F82] font-mono">v2.4.0</span>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-emerald-50 border border-emerald-200 text-[#00875A] flex items-center gap-1.5 ml-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]" />
                    AUTONOMOUS ORCHESTRATING
                  </span>
                </div>
                <div className="text-xs text-slate-600 mt-1.5 flex flex-wrap items-center gap-4">
                  <span>
                    mTLS State:{' '}
                    <span className="text-slate-900 font-mono font-medium">
                      {agentTelemetry?.mtls_state || 'TLS_AES_256_GCM_SHA384_VERIFIED'}
                    </span>
                  </span>
                  <span>
                    Last Heartbeat:{' '}
                    <span className="text-[#00875A] font-mono font-semibold">
                      {agentTelemetry?.last_heartbeat ? new Date(agentTelemetry.last_heartbeat).toLocaleTimeString() : 'Just now'}
                    </span>
                  </span>
                  <span>
                    Target Cluster:{' '}
                    <span className="text-[#3B5F82] font-mono font-semibold">{activeCluster?.name || 'ai-superpod-h100-prod'}</span>
                  </span>
                </div>
              </div>

              {/* Agent Resource Metrics */}
              <div className="flex items-center gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                  <span className="text-[10px] text-slate-500 block uppercase">CPU Load</span>
                  <span className="text-sm font-bold text-slate-900 tabular-nums">
                    {agentTelemetry?.cpu_usage_percent || 14.8}%
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                  <span className="text-[10px] text-slate-500 block uppercase">RAM Usage</span>
                  <span className="text-sm font-bold text-slate-900 tabular-nums">
                    {((agentTelemetry?.memory_used_mb || 6540) / 1024).toFixed(1)} GB / 128 GB
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                  <span className="text-[10px] text-slate-500 block uppercase">Autonomous Actions</span>
                  <span className="text-sm font-bold text-[#00875A] tabular-nums">
                    {agentTelemetry?.autonomous_decisions_count || 59}
                  </span>
                </div>
              </div>
            </div>

            {/* Active Reconciliations Ticker */}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="text-slate-500 font-medium">
                {language === 'zh' ? '智能体活动监视环:' : 'Active Reconcilers:'}
              </span>
              {(agentTelemetry?.active_reconciliations || [
                'Watch BareMetalHost CRDs (67 items)',
                'Ironic Conductor Power Watchdog',
                'Calico BGP + Multus + OVS-DPDK + SR-IOV Mesh Verification',
                'NVIDIA FabricManager SXM5 Health Probes',
                'K8s In-Place Rolling Upgrade & Elastic Autoscaler Daemon',
              ]).map((rec, i) => (
                <span
                  key={i}
                  className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700 font-mono text-[10px] flex items-center gap-1"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#3B5F82]" />
                  {rec}
                </span>
              ))}
            </div>
          </div>

          {/* 3 Stream Selector Tabs */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              {/* Stream Tabs */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setActiveStream('agent')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                    activeStream === 'agent'
                      ? 'bg-[#00A971] text-white shadow-2xs'
                      : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>{t.streamAgent}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${activeStream === 'agent' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>
                    {logs.filter(l => l.stream === 'agent').length}
                  </span>
                </button>

                <button
                  onClick={() => setActiveStream('k8s-install')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                    activeStream === 'k8s-install'
                      ? 'bg-[#00A971] text-white shadow-2xs'
                      : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                  }`}
                >
                  <Boxes className="w-3.5 h-3.5" />
                  <span>{t.streamK8s}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${activeStream === 'k8s-install' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>
                    {logs.filter(l => l.stream === 'k8s-install').length}
                  </span>
                </button>

                <button
                  onClick={() => setActiveStream('ironic-redirect')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                    activeStream === 'ironic-redirect'
                      ? 'bg-[#3B5F82] text-white shadow-2xs'
                      : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>{t.streamIronic}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${activeStream === 'ironic-redirect' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>
                    {logs.filter(l => l.stream === 'ironic-redirect').length}
                  </span>
                </button>

                <button
                  onClick={() => setActiveStream('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                    activeStream === 'all'
                      ? 'bg-[#3F6388] text-white shadow-2xs'
                      : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                  }`}
                >
                  <span>{t.streamAll}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${activeStream === 'all' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>{logs.length}</span>
                </button>
              </div>

              {/* Terminal Controls: Live streaming toggle, level filter, clear, copy, export */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Streaming Toggle */}
                <button
                  onClick={() => setIsLiveStreaming(!isLiveStreaming)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold flex items-center gap-1.5 border transition cursor-pointer ${
                    isLiveStreaming
                      ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:text-slate-900'
                  }`}
                >
                  {isLiveStreaming ? (
                    <>
                      <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                      <span>LIVE</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3 h-3 text-slate-500" />
                      <span>PAUSED</span>
                    </>
                  )}
                </button>

                {/* Log Level Filter */}
                <select
                  value={logLevelFilter}
                  onChange={e => setLogLevelFilter(e.target.value as any)}
                  className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-[#00A971] font-mono"
                >
                  <option value="all">Level: ALL</option>
                  <option value="info">INFO</option>
                  <option value="success">SUCCESS</option>
                  <option value="warn">WARN</option>
                  <option value="error">ERROR</option>
                </select>

                {/* Auto Scroll Checkbox */}
                <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={e => setAutoScroll(e.target.checked)}
                    className="rounded border-slate-300 text-[#00A971] focus:ring-0 cursor-pointer"
                  />
                  <span>Auto-scroll</span>
                </label>

                {/* Copy Button */}
                <button
                  onClick={handleCopyTerminal}
                  className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs flex items-center gap-1 transition cursor-pointer"
                  title="Copy terminal contents"
                >
                  {copiedConsole ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#00A971]" />
                      <span className="text-[#00875A]">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>

                {/* Export Button */}
                <button
                  onClick={handleExportLog}
                  className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs flex items-center gap-1 transition cursor-pointer"
                  title="Download .log file"
                >
                  <Download className="w-3.5 h-3.5 text-[#00A971]" />
                  <span>Export</span>
                </button>
              </div>
            </div>

            {/* Search within logs */}
            <div className="pt-3 flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder={language === 'zh' ? '在终端输出中搜索过滤 (grep)...' : 'Filter terminal output (grep)...'}
                  value={terminalSearch}
                  onChange={e => setTerminalSearch(e.target.value)}
                  className="w-full pl-9 pr-8 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                />
                {terminalSearch && (
                  <button
                    onClick={() => setTerminalSearch('')}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <span className="text-xs text-slate-500 font-mono shrink-0 tabular-nums">
                {filteredTerminalLogs.length} / {logs.length} entries
              </span>
            </div>

            {/* High-Fidelity Text Console Screen (Carbon Charcoal Terminal Well) */}
            <div className="mt-3 bg-[#14171C] border border-[#232830] rounded-lg overflow-hidden shadow-sm">
              {/* Terminal Window Header Bar */}
              <div className="bg-[#1B1F26] px-4 py-2 border-b border-[#2A303A] flex items-center justify-between text-xs font-mono">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80" />
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80" />
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80" />
                  </div>
                  <span className="text-slate-300 ml-2">
                    eph-node:~$ tail -f /var/log/metal3/{activeStream}.log
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 flex items-center gap-2">
                  <span>UTF-8</span>
                  <span>•</span>
                  <span>ANSI Console</span>
                </div>
              </div>

              {/* Terminal Scroll Area */}
              <div className="p-4 font-mono text-[11px] leading-relaxed max-h-[480px] min-h-[340px] overflow-y-auto space-y-1 text-slate-300">
                {filteredTerminalLogs.length === 0 ? (
                  <div className="py-12 text-center text-slate-500">
                    <div>No log entries match the selected filters.</div>
                    <div className="text-[10px] mt-1">Try selecting stream 'ALL' or clearing the search query.</div>
                  </div>
                ) : (
                  filteredTerminalLogs.map((l, idx) => {
                    const isError = l.level === 'error';
                    const isWarn = l.level === 'warn';
                    const isSuccess = l.level === 'success';

                    return (
                      <div
                        key={l.id || idx}
                        className={`flex items-start gap-2.5 hover:bg-white/[0.04] px-1.5 py-0.5 rounded transition ${
                          isError ? 'text-rose-400 bg-rose-950/20' : isWarn ? 'text-amber-300' : ''
                        }`}
                      >
                        {/* Line number */}
                        <span className="text-slate-500 select-none w-8 text-right shrink-0 tabular-nums">
                          {filteredTerminalLogs.length - idx}
                        </span>

                        {/* Timestamp */}
                        <span className="text-slate-400 shrink-0 select-none">
                          {new Date(l.timestamp).toLocaleTimeString()}
                        </span>

                        {/* Stream Badge */}
                        <span
                          className={`px-1.5 py-0.2 rounded text-[9px] font-bold shrink-0 select-none ${
                            l.stream === 'agent'
                              ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                              : l.stream === 'k8s-install'
                                ? 'bg-cyan-950 text-cyan-400 border border-cyan-800'
                                : 'bg-sky-950 text-sky-300 border border-sky-800'
                          }`}
                        >
                          [{l.stream.toUpperCase()}]
                        </span>

                        {/* Source Tag */}
                        <span className="text-sky-300 font-semibold shrink-0">[{l.source}]</span>

                        {/* Target Host if any */}
                        {l.target_host && (
                          <span className="text-emerald-300 bg-emerald-950/50 px-1 rounded text-[10px] shrink-0">
                            @{l.target_host}
                          </span>
                        )}

                        {/* Raw Output / Message */}
                        <span className="break-all flex-1">
                          {isSuccess && <span className="text-emerald-400 mr-1.5">✓</span>}
                          {isError && <span className="text-rose-400 mr-1.5">✗</span>}
                          {isWarn && <span className="text-amber-400 mr-1.5">▲</span>}
                          {l.raw_output || l.message}
                        </span>
                      </div>
                    );
                  })
                )}
                <div ref={terminalBottomRef} />
              </div>

              {/* Interactive Terminal Command Prompt Line */}
              <div className="bg-[#1B1F26] px-4 py-2.5 border-t border-[#2A303A]">
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    handleDispatchCommand();
                  }}
                  className="flex items-center gap-2"
                >
                  <span className="text-emerald-400 font-mono font-bold text-xs shrink-0 select-none">
                    eph-node:~$
                  </span>
                  <input
                    type="text"
                    placeholder={
                      language === 'zh'
                        ? '输入命令发送至远端 eph-node 运行 (例如: kubeadm token list, ironic node-list, calicoctl node status)...'
                        : 'Type command to run on remote eph-node (e.g. kubeadm token list, ironic node-list, calicoctl node status)...'
                    }
                    value={terminalCommand}
                    onChange={e => setTerminalCommand(e.target.value)}
                    className="flex-1 bg-transparent border-none text-xs text-white placeholder-slate-500 focus:outline-none font-mono"
                  />
                  <button
                    type="submit"
                    disabled={executingCmd || !terminalCommand.trim()}
                    className="px-3 py-1 rounded bg-[#00A971] hover:bg-[#009463] disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                  >
                    {executingCmd ? <RotateCw className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                    <span>{language === 'zh' ? '发送执行' : 'Execute'}</span>
                  </button>
                </form>

                {/* Command Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-2 border-t border-[#2A303A] text-[10px] text-slate-300 font-mono">
                  <span className="text-slate-400">{language === 'zh' ? '快捷指令:' : 'Quick Presets:'}</span>
                  <button
                    type="button"
                    onClick={() => handleDispatchCommand('kubeadm token list && kubectl get nodes -o wide')}
                    className="px-2 py-0.5 rounded bg-[#232830] hover:bg-[#2E3540] text-slate-200 border border-[#343C48] cursor-pointer"
                  >
                    kubeadm token list
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDispatchCommand('ironic node-list --fields name,power_state,provision_state')}
                    className="px-2 py-0.5 rounded bg-[#232830] hover:bg-[#2E3540] text-slate-200 border border-[#343C48] cursor-pointer"
                  >
                    ironic node-list
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDispatchCommand('calicoctl node status && ovs-vsctl show && dpdk-devbind.py --status')}
                    className="px-2 py-0.5 rounded bg-[#232830] hover:bg-[#2E3540] text-slate-200 border border-[#343C48] cursor-pointer"
                  >
                    multi-cni status
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDispatchCommand('nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv')}
                    className="px-2 py-0.5 rounded bg-[#232830] hover:bg-[#2E3540] text-slate-200 border border-[#343C48] cursor-pointer"
                  >
                    nvidia-smi
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDispatchCommand(t.commandInspectPreset)}
                    className="px-2 py-0.5 rounded bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-800 cursor-pointer font-sans"
                  >
                    {t.aiAutoInspect}
                  </button>
                </div>
              </div>
            </div>

            {/* Command Feedback Dialog if any */}
            {commandFeedback && (
              <div className="mt-4 bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs">
                <div className="font-bold text-[#00875A] mb-1 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                  <span>
                    {language === 'zh' ? '远端智能体决策与执行完毕' : 'Remote Agent Decision Completed'}:
                  </span>
                </div>
                <div className="text-slate-800 mb-2 font-mono">{commandFeedback.decision}</div>
                <div className="space-y-1">
                  {commandFeedback.actions_taken?.map((act: string, idx: number) => (
                    <div key={idx} className="text-slate-700 text-[11px] flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]" />
                      <span>{act}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB 3: TARGET CLUSTER PIPELINE & ELASTIC SCALE / UPGRADE --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'cluster' && (
        <div className="space-y-6">
          {activeCluster ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-slate-100">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-lg font-bold text-slate-900 font-mono">{activeCluster.name}</span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-sky-50 border border-sky-200 text-[#3B5F82] font-mono">
                      Kubernetes {activeCluster.k8s_version}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 border border-emerald-200 text-[#00875A]">
                      {activeCluster.cni}
                    </span>
                    {activeCluster.status === 'SCALING_UP' && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-sky-50 text-[#3B5F82] border border-sky-200">
                        SCALING UP (+{scaleTargetWorkers})
                      </span>
                    )}
                    {activeCluster.status === 'SCALING_DOWN' && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200">
                        SCALING DOWN
                      </span>
                    )}
                    {activeCluster.status === 'UPGRADING_VERSION' && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200">
                        UPGRADING TO {activeCluster.k8s_version}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    API Endpoint:{' '}
                    <span className="text-slate-900 font-mono font-medium">{activeCluster.api_endpoint}</span> |{' '}
                    {language === 'zh' ? '由 eph-node 智能体自动拉起并管控' : 'Orchestrated via Eph-Node Agent'}
                  </p>
                </div>

                {/* Operations Bar: Elastic Scaling, Rolling Upgrade, CAPI Pivot */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    onClick={() => setShowScaleModal(true)}
                    className="px-3.5 py-2 rounded-lg bg-slate-50 hover:bg-slate-100 text-[#3B5F82] border border-slate-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                    title="Scale Up or Down baremetal nodes"
                  >
                    <Scale className="w-3.5 h-3.5" />
                    <span>{t.btnScaleCluster}</span>
                  </button>

                  <button
                    onClick={() => setShowUpgradeModal(true)}
                    className="px-3.5 py-2 rounded-lg bg-slate-50 hover:bg-slate-100 text-[#3B5F82] border border-slate-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                    title="In-place rolling upgrade of Kubernetes version"
                  >
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>{t.btnUpgradeCluster}</span>
                  </button>

                  <button
                    onClick={() => handleTriggerPivot(activeCluster.id)}
                    className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 shadow-xs transition cursor-pointer"
                  >
                    <ArrowRight className="w-4 h-4" />
                    <span>{t.btnTriggerPivot}</span>
                  </button>
                </div>
              </div>

              {/* Progress and Current Stage */}
              <div className="mt-6">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                    <span className="text-xs font-semibold text-slate-800">{activeCluster.current_stage}</span>
                  </div>
                  <span className="text-sm font-bold font-mono text-[#00875A] tabular-nums">{activeCluster.progress_percent}%</span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden border border-slate-200">
                  <div
                    className="bg-gradient-to-r from-[#3F6388] to-[#00A971] h-full rounded-full transition-all duration-700"
                    style={{ width: `${activeCluster.progress_percent}%` }}
                  />
                </div>
              </div>

              {/* Pipeline Stages Stepper */}
              <div className="mt-8 space-y-3">
                <div className="text-xs font-semibold text-slate-700">
                  {language === 'zh' ? '大规模交付流水线推进细节' : 'Pipeline Execution Stages'}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                  {activeCluster.stages.map((stage, idx) => {
                    const isCompleted = stage.status === 'COMPLETED';
                    const isRunning = stage.status === 'RUNNING';

                    return (
                      <div
                        key={stage.id}
                        className={`p-3.5 rounded-lg border flex flex-col justify-between ${
                          isCompleted
                            ? 'bg-emerald-50/70 border-emerald-200 text-slate-800'
                            : isRunning
                              ? 'bg-sky-50 border-sky-300 text-slate-900 shadow-2xs'
                              : 'bg-slate-50 border-slate-200 text-slate-500'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                              STEP {idx + 1}
                            </span>
                            {isCompleted && <CheckCircle2 className="w-4 h-4 text-[#00A971]" />}
                            {isRunning && <RotateCw className="w-4 h-4 text-[#3B5F82] animate-spin" />}
                          </div>
                          <div className="text-xs font-bold leading-snug text-slate-900">{stage.name}</div>
                          <div className="text-[11px] text-slate-600 mt-1 leading-relaxed">{stage.description}</div>
                        </div>
                        <div className="mt-3 pt-2 border-t border-slate-200/80 text-[10px] font-mono uppercase text-slate-600">
                          Status: {stage.status}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-12 text-center shadow-2xs">
              <Boxes className="w-12 h-12 text-slate-400 mx-auto mb-3" />
              <div className="text-sm font-semibold text-slate-800">{t.noRunningPipeline}</div>
              <p className="text-xs text-slate-500 mt-1">
                {t.noRunningPipelineDesc}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB 4: BMH FLEET SPECS --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'fleet' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900 tracking-tight">{t.bmhFleetTitle}</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {t.bmhFleetDesc}
                </p>
              </div>
            </div>

            <div className="mt-6 overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-mono">
                  <tr>
                    <th className="py-3 px-4">HOST NAME & RACK</th>
                    <th className="py-3 px-3">BMC REDFISH ENDPOINT</th>
                    <th className="py-3 px-3">BOOT MAC</th>
                    <th className="py-3 px-3">POWER</th>
                    <th className="py-3 px-3">PROVISION STATUS</th>
                    <th className="py-3 px-3">HARDWARE SPECS</th>
                    <th className="py-3 px-4 text-right">ACTIONS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {hosts.map(host => (
                    <tr key={host.name} className="hover:bg-slate-50/80 transition">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">{host.name}</div>
                        <div className="text-[10px] text-slate-500 font-sans">{host.rack_location}</div>
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="text-slate-700 truncate max-w-xs">{host.bmc_address}</div>
                        <span className="text-[10px] text-[#3B5F82] font-sans font-medium">{host.bmc_protocol}</span>
                      </td>
                      <td className="py-3.5 px-3 text-slate-700">{host.boot_mac_address}</td>
                      <td className="py-3.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                            host.power_status === 'ON'
                              ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {host.power_status}
                        </span>
                      </td>
                      <td className="py-3.5 px-3">
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                          {host.provisioning_status}
                        </span>
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="text-slate-800 tabular-nums">
                          {host.hardware.cores} Cores • {host.hardware.ram_gb} GB
                        </div>
                        <div className="text-[10px] text-[#00875A] font-sans">{host.hardware.gpus}</div>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => setSelectedHost(host)}
                          className="px-2.5 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-[#00875A] border border-emerald-200 text-[11px] font-sans font-medium transition cursor-pointer"
                        >
                          {language === 'zh' ? '控制台/传感器' : 'Details'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB 5: EPHEMERAL NODE ARCHITECTURE --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'ephnode' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs">
            <div className="pb-6 border-b border-slate-100">
              <h2 className="text-base font-bold text-slate-900 tracking-tight">{t.ephNodeTitle}</h2>
              <p className="text-xs text-slate-500 mt-0.5">{t.ephNodeDesc}</p>
            </div>

            {/* Eph-Node Specs */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-2 mb-2">
                  <Cpu className="w-4 h-4 text-[#3B5F82]" />
                  <span>{t.hardwareSpecs}</span>
                </div>
                <div className="space-y-1.5 text-xs font-mono text-slate-600">
                  <div>CPU: {ephNode?.host_specs?.cpu}</div>
                  <div>RAM: {ephNode?.host_specs?.memory_gb} GB ECC DDR4</div>
                  <div>Storage: {ephNode?.host_specs?.storage}</div>
                  <div>OS: {ephNode?.host_specs?.os}</div>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-2 mb-2">
                  <Network className="w-4 h-4 text-[#3B5F82]" />
                  <span>{t.networkIsolation}</span>
                </div>
                <div className="space-y-1.5 text-xs font-mono text-slate-600">
                  <div>PXE: {ephNode?.networks?.pxe_provisioning_cidr}</div>
                  <div>BMC OOB: {ephNode?.networks?.bmc_oob_cidr}</div>
                  <div>Uplink: {ephNode?.networks?.control_plane_uplink}</div>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-2 mb-2">
                  <ShieldCheck className="w-4 h-4 text-[#00A971]" />
                  <span>{t.aiAgentCapabilities}</span>
                </div>
                <div className="text-xs text-slate-600 leading-relaxed">
                  {t.aiAgentCapabilitiesDesc}
                </div>
              </div>
            </div>

            {/* Components Table */}
            <div className="mt-6">
              <div className="text-xs font-semibold text-slate-700 mb-3">
                {t.coreControllersList}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {ephNode?.components?.map((c, i) => (
                  <div key={i} className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-3">
                    <CheckCircle2 className="w-4 h-4 text-[#00A971] shrink-0 mt-0.5" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 font-mono">{c.name}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-50 text-[#3B5F82] border border-sky-200">
                          {c.version}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1">{c.details}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <Metal3OfflineRepoPanel ephLiveOs={ephNode?.eph_live_os} />
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: DUAL-AGENT ORCHESTRATION HUB (EPH-NODE & TARGET CLUSTER) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'dualagent' && (
        <div className="space-y-6">
          {/* Top Banner */}
          <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white relative overflow-hidden shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono font-bold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-300" />
                    METAL3 DUAL-AGENT CONTROLLER ACTIVE
                  </span>
                  <span className="text-white/40 text-xs">|</span>
                  <span className="px-2 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono">
                    Phase: {dualAgent?.current_phase || 'CLUSTER_HEALTHY'}
                  </span>
                  <span className="text-white/40 text-xs">|</span>
                  <span className="px-2 py-0.5 rounded bg-[#00A971]/90 border border-emerald-300/40 text-white text-[10px] font-mono font-bold">
                    Pivot: {dualAgent?.pivot_status || 'SELF_HOSTED'}
                  </span>
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight">{t.dualAgentTitle}</h2>
                <p className="text-xs text-white/85 max-w-3xl mt-1 leading-relaxed">{t.dualAgentSubtitle}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  onClick={() => handleTriggerDualRun()}
                  disabled={triggeringDualRun}
                  className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <Play className={`w-3.5 h-3.5 ${triggeringDualRun ? 'animate-spin' : ''}`} />
                  <span>{triggeringDualRun ? '...' : t.btnTriggerDualRun}</span>
                </button>
                <button
                  onClick={handleSyncHeartbeats}
                  disabled={syncingHeartbeats}
                  className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-mono flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingHeartbeats ? 'animate-spin text-emerald-300' : ''}`} />
                  <span>{t.btnSyncHeartbeats}</span>
                </button>
                <button
                  onClick={handlePivotHandover}
                  disabled={pivotingHandover}
                  className="px-3.5 py-2 rounded-lg bg-white text-[#365779] hover:bg-slate-100 text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${pivotingHandover ? 'animate-spin' : ''}`} />
                  <span>{pivotingHandover ? '...' : t.btnPivotHandover}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Side-by-Side Dual Agent Topology Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Agent 1: Eph-Node Bootstrap Agent */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 relative overflow-hidden shadow-2xs space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-[#3B5F82]">
                    <Cpu className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 font-mono">
                        {dualAgent?.bootstrap_agent?.name || 'Eph-Node Bootstrap Controller Agent'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-semibold">
                        Agent 1 (Bootstrap)
                      </span>
                    </div>
                    <span className="text-xs text-slate-500">
                      {dualAgent?.bootstrap_agent?.location || 'eph-bootstrap-node-01 (Minikube / Kind)'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                  <span className="text-[11px] font-mono font-bold text-[#00875A]">ACTIVE</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? 'Ironic 装机引擎状态' : 'Ironic Conductor Engine'}
                  </span>
                  <span className="text-[#00875A] font-bold flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971]" />
                    {dualAgent?.bootstrap_agent?.metrics?.ironic_state || 'HEALTHY (Port 6385)'}
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? 'Dnsmasq TFTP 租约' : 'PXE DHCP Leases'}
                  </span>
                  <span className="text-[#3B5F82] font-bold tabular-nums">
                    {dualAgent?.bootstrap_agent?.metrics?.dhcp_leases_active ?? 15} Hosts Assigned
                  </span>
                </div>
              </div>

              <div>
                <span className="text-xs font-semibold text-slate-700 block mb-2">
                  {language === 'zh' ? '正在执行的自主装机任务:' : 'Active Autonomous Provisioning Tasks:'}
                </span>
                <div className="space-y-1.5 text-xs text-slate-700 font-mono">
                  {(dualAgent?.bootstrap_agent?.active_tasks || [
                    'Ironic Conductor Watchdog',
                    'Dnsmasq TFTP Lease Monitor',
                    'BareMetalHost Inventory Inspection',
                    'Target CP01 VirtualMedia Staging',
                  ]).map((task: string, idx: number) => (
                    <div key={idx} className="flex items-center gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200">
                      <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                      <span>{task}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>Pod: {dualAgent?.bootstrap_agent?.pod_name || 'metal3-eph-agent-daemon-7b89f4'}</span>
                <span>Namespace: {dualAgent?.bootstrap_agent?.namespace || 'metal3-system'}</span>
              </div>
            </div>

            {/* Agent 2: Target Cluster Lifecycle Agent */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 relative overflow-hidden shadow-2xs space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[#00875A]">
                    <Boxes className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 font-mono">
                        {dualAgent?.target_agent?.name || 'Target Cluster Lifecycle & Convergence Agent'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-semibold">
                        Agent 2 (Target)
                      </span>
                    </div>
                    <span className="text-xs text-slate-500">
                      {dualAgent?.target_agent?.location || 'cluster-prod-gpu-k8s (Target Production K8s)'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                  <span className="text-[11px] font-mono font-bold text-[#00875A]">ACTIVE</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? 'CAPI 节点健康托管' : 'CAPI Machines Healthy'}
                  </span>
                  <span className="text-[#00875A] font-bold flex items-center gap-1 tabular-nums">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#00A971]" />
                    {dualAgent?.target_agent?.metrics?.capi_machines_healthy ?? 10} / 10 Nodes Ready
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? 'etcd 3 节点法定仲裁' : 'etcd Quorum Status'}
                  </span>
                  <span className="text-[#3B5F82] font-bold">
                    {dualAgent?.target_agent?.metrics?.etcd_quorum_status || 'HEALTHY_3_MEMBERS'}
                  </span>
                </div>
              </div>

              <div>
                <span className="text-xs font-semibold text-slate-700 block mb-2">
                  {language === 'zh' ? '目标集群生命周期管控与自愈:' : 'Target Cluster Lifecycle & Self-Healing:'}
                </span>
                <div className="space-y-1.5 text-xs text-slate-700 font-mono">
                  {(dualAgent?.target_agent?.active_tasks || [
                    'CAPI MachinePool Reconciler',
                    'Pivot CRD Custodian',
                    'Multus/OVS/Calico/SRIOV Mesh Orchestrator',
                    'Worker Auto-Join Barrier',
                  ]).map((task: string, idx: number) => (
                    <div key={idx} className="flex items-center gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200">
                      <Check className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                      <span>{task}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>Pod: {dualAgent?.target_agent?.pod_name || 'capm3-target-agent-operator-9c41a2'}</span>
                <span>Namespace: {dualAgent?.target_agent?.namespace || 'capi-system'}</span>
              </div>
            </div>
          </div>

          {/* Dual-Agent Pipeline Stepper */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
            <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#00A971]" />
              <span>
                {language === 'zh'
                  ? '双 Agent 协同自举与 Pivot 移交全流程状态流水线'
                  : 'Dual-Agent Coordination & Pivot Handover Pipeline'}
              </span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-4 lg:grid-cols-7 gap-2.5 pt-2">
              {[
                { id: 'EPH_BOOTSTRAP', name: '1. Eph-Node Boot', zh: '1. Eph-Node 引导', agent: 'Agent 1' },
                { id: 'BMH_INSPECTION', name: '2. BMH Inspect', zh: '2. 带外巡检', agent: 'Agent 1' },
                { id: 'TARGET_CP_PROVISION', name: '3. VirtualMedia CP', zh: '3. Master01 镜像', agent: 'Agent 1' },
                { id: 'K8S_INITIALIZATION', name: '4. Target K8s Init', zh: '4. 目标控制面', agent: 'Agent 2' },
                { id: 'PIVOT_TRANSFER', name: '5. Pivot Handover', zh: '5. Pivot 移交', agent: 'Dual' },
                { id: 'MULTI_CNI_CONVERGE', name: '6. Multi-CNI Mesh', zh: '6. 多 CNI 点火', agent: 'Agent 2' },
                { id: 'CLUSTER_HEALTHY', name: '7. Fleet Ready', zh: '7. 全机群就绪', agent: 'Self-Hosted' },
              ].map((step, idx) => {
                const isCurrent = dualAgent?.current_phase === step.id;
                return (
                  <div
                    key={idx}
                    onClick={() => handleTriggerDualRun(step.id)}
                    className={`p-3 rounded-xl border transition cursor-pointer flex flex-col justify-between ${
                      isCurrent
                        ? 'bg-emerald-50/70 border-[#00A971] shadow-2xs ring-1 ring-[#00A971]'
                        : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 mb-1">
                        <span>{step.agent}</span>
                        {isCurrent && <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]" />}
                      </div>
                      <div className="text-xs font-bold text-slate-900">
                        {language === 'zh' ? step.zh : step.name}
                      </div>
                    </div>
                    <div className="mt-2 text-[10px] text-[#00875A] font-mono flex items-center gap-1 font-semibold">
                      <Check className="w-3 h-3" />
                      <span>{language === 'zh' ? '点击推进' : 'Advance'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Unified Forensic Event Stream */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
            <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#00A971]" />
              <span>
                {language === 'zh'
                  ? '双 Agent 协同审计事件与状态机日志流'
                  : 'Dual-Agent Coordinated Event Audit Log Stream'}
              </span>
            </h3>

            <div className="space-y-2">
              {(dualAgent?.events || []).map((evt: any) => (
                <div
                  key={evt.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs font-mono"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                        evt.source === 'EPH_AGENT'
                          ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                          : evt.source === 'TARGET_AGENT'
                          ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                    >
                      {evt.source}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 text-[10px]">
                      {evt.phase}
                    </span>
                    <span className="text-slate-800">
                      {language === 'zh' && evt.message_zh ? evt.message_zh : evt.message}
                    </span>
                  </div>

                  <span className="text-slate-500 text-[11px] shrink-0">
                    {new Date(evt.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Pod-Resident Pure Go Dual-Agent Workbench */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="px-2.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#00A971]" />
                    100% PURE GOLANG 1.22+ POD DAEMONS
                  </span>
                  <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono">
                    Dual Kubernetes Pod Daemons
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-mono">
                    Zero Node/Python in Pods
                  </span>
                </div>
                <h3 className="text-lg font-bold text-slate-900 tracking-tight flex items-center gap-2">
                  <Terminal className="w-5 h-5 text-[#3B5F82]" />
                  <span>{t.podWorkbenchTitle}</span>
                </h3>
                <p className="text-xs text-slate-600 max-w-3xl mt-1 leading-relaxed">
                  {t.podWorkbenchSubtitle}
                </p>
              </div>

              <div className="flex items-center gap-2 font-mono text-xs text-slate-600">
                <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
                  Coordinator: <strong className="text-[#3B5F82]">http://10.240.10.1:9090</strong>
                </span>
              </div>
            </div>

            {/* Live Pod Status & Real-Time Go Telemetry */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Pod 1: Eph-Node Bootstrap Daemon */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-sky-50 border border-sky-200 text-[#3B5F82]">
                      <Cpu className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 font-mono">
                          Agent 1: Eph-Node Bootstrap Daemon
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-semibold">
                          Go 1.22
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 font-mono">
                        Pod: {podDaemons?.agent_1_eph_node?.pod_name || 'metal3-eph-agent-daemon-7b89f4'}
                      </span>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                    {podDaemons?.agent_1_eph_node?.status || 'ONLINE'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-xs font-mono">
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">Namespace / Node</span>
                    <span className="text-[#3B5F82] text-[11px] font-bold">metal3-system / eph-node</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">Go Memory (RSS)</span>
                    <span className="text-[#00875A] text-[11px] font-bold">28 MB</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">CPU & Heartbeat</span>
                    <span className="text-slate-800 text-[11px] font-bold">1.4% (1.2s ago)</span>
                  </div>
                </div>

                <div>
                  <span className="text-[11px] font-semibold text-slate-700 block mb-1.5">
                    {language === 'zh' ? '⚡ 快速指令下发 (通过 Go HTTP 通信):' : '⚡ Quick Command Dispatch (via Go IPC):'}
                  </span>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      onClick={() => handleDispatchPodCommand('eph', 'INSPECT_INVENTORY')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-sky-50 border border-slate-200 text-[#3B5F82] text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Zap className="w-3 h-3 text-[#3B5F82]" />
                      <span>{t.cmdQuickInspect}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('eph', 'TRIGGER_CP01_BOOT')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Play className="w-3 h-3 text-[#00A971]" />
                      <span>{t.cmdQuickBoot}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('eph', 'PREPARE_PIVOT')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-50 border border-slate-200 text-amber-700 text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <RotateCw className="w-3 h-3 text-amber-600" />
                      <span>{t.cmdQuickPreparePivot}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('eph', 'COMPLETE_PIVOT')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-slate-200 text-[#00875A] text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <CheckCircle2 className="w-3 h-3 text-[#00A971]" />
                      <span>Pivot 完成移交</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Pod 2: Target Cluster Lifecycle Daemon */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[#00875A]">
                      <Boxes className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 font-mono">
                          Agent 2: Target Cluster Lifecycle Daemon
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-semibold">
                          Go 1.22
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 font-mono">
                        Pod: {podDaemons?.agent_2_target_capi?.pod_name || 'capm3-target-agent-operator-9c41a2'}
                      </span>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px] font-mono font-bold">
                    {podDaemons?.agent_2_target_capi?.status || 'ACTIVE'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-xs font-mono">
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">Namespace / Cluster</span>
                    <span className="text-[#3B5F82] text-[11px] font-bold">capi-system / prod-gpu</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">Go Memory (RSS)</span>
                    <span className="text-[#00875A] text-[11px] font-bold">34 MB</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[10px] text-slate-500 block">CPU & Heartbeat</span>
                    <span className="text-slate-800 text-[11px] font-bold">2.1% (0.8s ago)</span>
                  </div>
                </div>

                <div>
                  <span className="text-[11px] font-semibold text-slate-700 block mb-1.5">
                    {language === 'zh' ? '⚡ 快速指令下发 (通过 Go HTTP 通信):' : '⚡ Quick Command Dispatch (via Go IPC):'}
                  </span>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      onClick={() => handleDispatchPodCommand('target', 'VERIFY_ETCD_QUORUM')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-slate-200 text-[#00875A] text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <ShieldCheck className="w-3 h-3 text-[#00A971]" />
                      <span>{t.cmdQuickEtcd}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('target', 'ACCEPT_PIVOT_CRD')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-sky-50 border border-slate-200 text-[#3B5F82] text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Boxes className="w-3 h-3 text-[#3B5F82]" />
                      <span>{t.cmdQuickAcceptPivot}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('target', 'IGNITE_MULTI_CNI')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Network className="w-3 h-3 text-[#3B5F82]" />
                      <span>{t.cmdQuickIgniteCNI}</span>
                    </button>
                    <button
                      onClick={() => handleDispatchPodCommand('target', 'AUDIT_GPU_RDMA')}
                      disabled={dispatchingPodCmd}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-50 border border-slate-200 text-amber-700 text-[11px] font-mono flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Cpu className="w-3 h-3 text-amber-600" />
                      <span>{t.cmdQuickAuditGpu}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Interactive Pod Command Dispatch Console */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-slate-700">
                    {language === 'zh' ? '目标 Pod Agent:' : 'Target Pod Agent:'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setPodCommandTarget('eph')}
                      className={`px-3 py-1 rounded-lg text-xs font-mono font-semibold transition cursor-pointer ${
                        podCommandTarget === 'eph'
                          ? 'bg-[#3B5F82] text-white shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Agent 1 (Eph-Node Pod)
                    </button>
                    <button
                      onClick={() => setPodCommandTarget('target')}
                      className={`px-3 py-1 rounded-lg text-xs font-mono font-semibold transition cursor-pointer ${
                        podCommandTarget === 'target'
                          ? 'bg-[#00A971] text-white shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Agent 2 (Target CAPI Pod)
                    </button>
                  </div>
                </div>

                <span className="text-[11px] text-slate-500 font-mono">
                  Runtime: 100% Pure Go Binary via IPC
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={podCommandInput}
                  onChange={(e) => setPodCommandInput(e.target.value)}
                  placeholder="Enter instruction (e.g. INSPECT_INVENTORY, VERIFY_ETCD_QUORUM, IGNITE_MULTI_CNI)..."
                  className="flex-1 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00A971]"
                />
                <button
                  onClick={() => handleDispatchPodCommand()}
                  disabled={dispatchingPodCmd || !podCommandInput}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                >
                  <Send className={`w-3.5 h-3.5 ${dispatchingPodCmd ? 'animate-spin' : ''}`} />
                  <span>{dispatchingPodCmd ? '...' : t.btnDispatchPodCommand}</span>
                </button>
              </div>

              {podCommandOutput && (
                <div className="p-3 rounded-lg bg-[#14171C] border border-[#232830] text-xs font-mono text-emerald-400 space-y-1">
                  <div className="text-[10px] text-slate-400 font-bold">
                    {language === 'zh' ? 'Go 容器内守护进程实时执行结果:' : 'Go Pod Daemon Real-Time Execution Output:'}
                  </div>
                  <div>{podCommandOutput}</div>
                </div>
              )}
            </div>

            {/* Dual-Agent Pod Runtime & Protocol Specification Cards (No Source Code Viewer) */}
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#00A971]" />
                  <span>{language === 'zh' ? '双容器化守护进程运行态与握手协议规格' : 'Dual-Agent Pod Runtime & Protocol Spec'}</span>
                </h4>
                <span className="text-[11px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded">
                  mTLS 1.3 · emptyDir(Memory) · Port 8080/healthz
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="font-bold text-slate-900 flex items-center justify-between">
                    <span>Agent 1 · eph-agent Pod</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">Bootstrap</span>
                  </div>
                  <div className="text-[11px] text-slate-600">运行于 EPH-Live OS 内存盘集群，承担 DHCP/iPXE 引导、Redfish 硬件探针及离线镜像托管。</div>
                  <div className="text-[10px] font-mono text-slate-500">卷挂载: emptyDir(medium: Memory) · 只读根分区</div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="font-bold text-slate-900 flex items-center justify-between">
                    <span>Agent 2 · target-agent DaemonSet</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200">Target K8s</span>
                  </div>
                  <div className="text-[11px] text-slate-600">驻留目标集群 Master 与 Worker 节点，接管 CAPM3/BMO 自托管状态、Etcd 仲裁与 Multi-CNI 验证。</div>
                  <div className="text-[10px] font-mono text-slate-500">宿主网络: hostNetwork + /healthz:8080 探针</div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="font-bold text-slate-900 flex items-center justify-between">
                    <span>Pivot 交接与自举握手契约</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">Zero-Downtime</span>
                  </div>
                  <div className="text-[11px] text-slate-600">控制权移交前强制完成 kubeadm init 仲裁校验、chronyd 时钟对齐及 BMO CR 原子迁移。</div>
                  <div className="text-[10px] font-mono text-slate-500">协议: gRPC + mTLS 1.3 · SHA-256 校验签发</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}


      {/* ========================================================================= */}
      {/* --- SUBTAB: DUAL-NETWORK & MULTI-CNI COEXISTENCE (MULTUS/CALICO/OVS/SR-IOV) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'multicni' && (
        <div className="space-y-6">
          {/* Top Banner */}
          <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white relative overflow-hidden shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono font-bold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-300" />
                    DUAL-NETWORK &amp; MULTI-CNI MESH OPERATIONAL
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-300/35 text-amber-100 text-[10px] font-mono">
                    Simulation Baseline · 非直连物理 OVN/DPDK
                  </span>
                  <span className="text-xs text-white/85 font-mono">
                    Multus v4.1 + Calico v3.28 + Kube-OVN {kubeOvnOverview?.version || 'v1.13.4'} + OVS-DPDK + SR-IOV
                  </span>
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight">{t.multiCNITitle}</h2>
                <p className="text-xs text-white/85 max-w-3xl mt-1 leading-relaxed">{t.multiCNISubtitle}</p>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  onClick={handleTestCNIPackets}
                  disabled={testingCNI}
                  className="px-4 py-2.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 shadow-xs transition cursor-pointer"
                >
                  <Zap className={`w-4 h-4 ${testingCNI ? 'animate-spin' : ''}`} />
                  <span>{testingCNI ? 'Testing Packets...' : t.btnTestCNIPackets}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Dual Physical Network Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* 1. Control Network Card */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-[#3B5F82]">
                    <Radio className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {dualNetwork?.control_network?.purpose_zh && language === 'zh'
                        ? '管理与控制平面专网 (Control Network)'
                        : 'Control-Plane Management Network'}
                    </h3>
                    <span className="text-xs text-slate-500 font-mono">
                      VLAN {dualNetwork?.control_network?.vlan || 100} • MTU {dualNetwork?.control_network?.mtu || 1500}
                    </span>
                  </div>
                </div>

                <span className="px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 text-xs font-mono font-bold">
                  ONLINE
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">Subnet CIDR</span>
                  <span className="text-[#3B5F82] font-bold">{dualNetwork?.control_network?.cidr || '10.240.10.0/24'}</span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">Gateway</span>
                  <span className="text-slate-900 font-bold">{dualNetwork?.control_network?.gateway || '10.240.10.1'}</span>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200">
                {language === 'zh'
                  ? dualNetwork?.control_network?.purpose_zh ||
                    '管理控制面专网：承载 Kube-apiserver、etcd 仲裁、Ironic 裸机装机 PXE/DHCP/VirtualMedia 镜像注入与 BMC 带外控制。'
                  : dualNetwork?.control_network?.purpose}
              </p>

              <div className="pt-2 text-[11px] text-slate-500 font-mono flex items-center justify-between">
                <span>Interfaces: {(dualNetwork?.control_network?.interfaces || ['eno1', 'eno2']).join(', ')}</span>
                <span className="text-[#3B5F82] font-semibold">{dualNetwork?.control_network?.bandwidth || '2x 10Gbps Bonded'}</span>
              </div>
            </div>

            {/* 2. Data Network Card */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[#00875A]">
                    <Zap className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {dualNetwork?.data_network?.purpose_zh && language === 'zh'
                        ? '超高速业务数据专网 (Data Network)'
                        : 'High-Throughput Data Network'}
                    </h3>
                    <span className="text-xs text-slate-500 font-mono">
                      VLAN {dualNetwork?.data_network?.vlan || 200} • MTU {dualNetwork?.data_network?.mtu || 9000} (Jumbo)
                    </span>
                  </div>
                </div>

                <span className="px-2 py-0.5 rounded bg-sky-50 text-[#3B5F82] border border-sky-200 text-xs font-mono font-bold">
                  200G RoCEv2
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">Subnet CIDR</span>
                  <span className="text-[#00875A] font-bold">{dualNetwork?.data_network?.cidr || '10.250.0.0/16'}</span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">Gateway</span>
                  <span className="text-slate-900 font-bold">{dualNetwork?.data_network?.gateway || '10.250.0.1'}</span>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200">
                {language === 'zh'
                  ? dualNetwork?.data_network?.purpose_zh ||
                    '超高速数据专网：承载 Pod 东西向流量、GPU Direct RDMA、NCCL 分布式并行训练、超高带宽微秒级超低时延。'
                  : dualNetwork?.data_network?.purpose}
              </p>

              <div className="pt-2 text-[11px] text-slate-500 font-mono flex items-center justify-between">
                <span>Interfaces: {(dualNetwork?.data_network?.interfaces || ['ens1f0', 'ens1f1']).join(', ')}</span>
                <span className="text-[#00875A] font-semibold">{dualNetwork?.data_network?.bandwidth || '2x 200Gbps Dual-Port RoCEv2'}</span>
              </div>
            </div>
          </div>

          {/* 5-CNI Coexistence Architecture Matrix */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
                <Network className="w-4 h-4 text-[#00A971]" />
                <span>
                  {language === 'zh'
                    ? '多 CNI 融合协同工作矩阵 (Multus + Calico + Kube-OVN + OVS-DPDK + SR-IOV)'
                    : 'Multi-CNI Coexistence Operational Matrix (Multus + Calico + Kube-OVN + OVS-DPDK + SR-IOV)'}
                </span>
              </h3>
              <span className="text-xs text-slate-500 font-mono">
                {multiCNI?.multus?.config?.delegates?.length || 5} Delegates Running Simultaneously
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 pt-1">
              {/* 1. Multus */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold font-mono text-purple-700 px-2 py-0.5 rounded bg-purple-50 border border-purple-200">
                      MULTUS CNI
                    </span>
                    <span className="text-[10px] font-mono text-[#00875A] font-semibold">
                      {multiCNI?.multus?.version || 'v4.1.0'} ACTIVE
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900">Meta-Plugin Multi-NIC</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    {language === 'zh'
                      ? '多网卡附着调度器，为 Pod/VMI 同步注入 Calico、Kube-OVN、OVS-DPDK 与 SR-IOV 网卡'
                      : 'Meta-plugin attaching primary Calico eth0 plus Kube-OVN, OVS-DPDK & SR-IOV NICs'}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 text-[11px] font-mono text-slate-500">
                  <div>Delegates: {(multiCNI?.multus?.config?.delegates || ['calico', 'kube-ovn', 'ovs-dpdk', 'sriov-pf0']).join(', ')}</div>
                  <div className="text-purple-700">CRD: NetworkAttachmentDefinition</div>
                </div>
              </div>

              {/* 2. Calico */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold font-mono text-[#3B5F82] px-2 py-0.5 rounded bg-sky-50 border border-sky-200">
                      CALICO CNI
                    </span>
                    <span className="text-[10px] font-mono text-[#00875A] font-semibold">
                      eth0 (Default)
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900">Default Primary Network</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    {language === 'zh'
                      ? '默认主网络平面 (BGP 路由反射 + Calico IPAM + K8s NetworkPolicy 零信任隔离)'
                      : 'Default Pod eth0 handling BGP routing, Service ClusterIP & NetworkPolicy'}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 text-[11px] font-mono text-slate-500">
                  <div>Version: {multiCNI?.calico?.version || 'v3.28.1'} • Latency {multiCNI?.calico?.latency || '~12µs'}</div>
                  <div className="text-[#3B5F82]">IP Pool: {multiCNI?.calico?.config?.ipPools?.[0] || '10.244.100.0/24'}</div>
                </div>
              </div>

              {/* 3. Kube-OVN */}
              <div className="bg-sky-50/50 border border-sky-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold font-mono text-[#3B5F82] px-2 py-0.5 rounded bg-white border border-sky-200">
                      KUBE-OVN
                    </span>
                    <span className="text-[10px] font-mono text-[#00875A] font-semibold">
                      {kubeOvnOverview?.version || 'v1.13.4'} ACTIVE
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900">OVN VPC + Underlay VLAN</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    {language === 'zh'
                      ? 'OVN 分布式 SDN：多租户 VPC、Underlay VLAN 200 (U2O)、固定 IP 与 KubeVirt 热迁移'
                      : 'OVN SDN fabric: Multi-tenant VPC, Underlay VLAN 200 (U2O) & KubeVirt fixed IPAM'}
                  </div>
                </div>
                <div className="pt-2 border-t border-sky-200 text-[11px] font-mono text-slate-600">
                  <div>VPCs: {kubeOvnOverview?.summary.total_vpcs ?? 2} • Subnets: {kubeOvnOverview?.summary.total_subnets ?? 4}</div>
                  <div className="text-[#3B5F82]">OVN {kubeOvnOverview?.ovn_version || '24.09'} • Geneve + VLAN</div>
                </div>
              </div>

              {/* 4. OVS-DPDK */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold font-mono text-[#00875A] px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200">
                      OVS-DPDK CNI
                    </span>
                    <span className="text-[10px] font-mono text-[#3B5F82] font-semibold">
                      net1 ({multiCNI?.ovs?.config?.bridge || 'br-data'})
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900">Userspace netdev + vhost-user</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    {language === 'zh'
                      ? '基于 DPDK 轮询态 Open vSwitch 二层网桥，支持 VLAN 200 隔离与零内核拷贝交换'
                      : 'Open vSwitch netdev DPDK vhost-user L2 bridge with VLAN 200 trunking & QoS'}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 text-[11px] font-mono text-slate-500">
                  <div>Datapath: {multiCNI?.ovs?.config?.datapath_type || 'netdev'} (DPDK PMD)</div>
                  <div className="text-[#00875A]">Mode: {multiCNI?.ovs?.config?.vhost_mode || 'dpdkvhostuserclient'}</div>
                </div>
              </div>

              {/* 5. Multi-DPDK & SR-IOV */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold font-mono text-amber-700 px-2 py-0.5 rounded bg-amber-50 border border-amber-200">
                      MULTI-DPDK / SR-IOV
                    </span>
                    <span className="text-[10px] font-mono text-amber-700 font-semibold">net2 + net3 (VF)</span>
                  </div>
                  <div className="text-xs font-bold text-slate-900">vfio-pci PMD + ConnectX-7 RDMA</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    {language === 'zh'
                      ? '多路物理 VF 并行绑定：net2 跑 vfio-pci DPDK 1Gi 巨页池，net3 跑 CX-7 RoCEv2 直通'
                      : 'Dual VF planes: net2 vfio-pci DPDK 1Gi HugePages PMD & net3 ConnectX-7 RoCEv2 RDMA'}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 text-[11px] font-mono text-slate-500">
                  <div>VF Pool: {multiCNI?.sriov?.config?.vfCount || 32} VFs ({multiCNI?.sriov?.config?.dpdk_driver || 'vfio-pci'} + mlx5)</div>
                  <div className="text-amber-700">Line-Rate: 100G PMD + 200G RoCEv2</div>
                </div>
              </div>
            </div>

            {/* Multi-DPDK & SR-IOV Plane Breakdown + Multus NADs */}
            <div className="pt-4 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-2">
                <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                  <span>
                    {language === 'zh'
                      ? '多路 DPDK / SR-IOV 高速用户态数据平面'
                      : 'Active Multi-DPDK & SR-IOV High-Speed Planes'}
                  </span>
                  <span className="text-[10px] font-mono text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">HugePages 1Gi Enabled</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {(multiCNI?.dpdk_planes || [
                    { name: 'Plane 1: OVS-DPDK vhost-user Bridge', version: 'OVS 2.17 + DPDK 24.11', interface: 'net1 (br-data / vhost-user0)', latency: '3.2µs', throughput: '100Gbps Userspace Switch', config: { driver: 'dpdkvhostuserclient' }, status: 'ACTIVE' },
                    { name: 'Plane 2: SR-IOV DPDK vfio-pci PF0', version: 'DPDK 24.11 LTS', interface: 'net2 (dpdk0 / 0000:4b:02.0)', latency: '1.8µs', throughput: '100Gbps Full-Duplex PMD', config: { driver: 'vfio-pci' }, status: 'ACTIVE' },
                    { name: 'Plane 3: Mellanox ConnectX-7 RoCEv2 PF1', version: 'mlx5_core / OFED 24.10', interface: 'net3 (mlx5_vf1 / 0000:98:04.0)', latency: '1.15µs', throughput: '200Gbps Line-Rate RDMA', config: { driver: 'mlx5_ib' }, status: 'ACTIVE' },
                  ]).map((plane: any, idx: number) => (
                    <div key={idx} className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-[11px] font-mono space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-amber-700 truncate">{plane.interface}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 shrink-0">
                          {plane.status || 'ACTIVE'}
                        </span>
                      </div>
                      <div className="text-slate-900 font-semibold truncate">{plane.name}</div>
                      <div className="text-slate-500 text-[10px]">Driver: {plane.config?.driver || plane.version}</div>
                      <div className="text-[#3B5F82] text-[10px] truncate">{plane.latency} • {plane.throughput}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-5 space-y-2">
                <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                  <span>Multus NetworkAttachmentDefinitions (CRDs)</span>
                  <span className="text-[10px] font-mono text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded">k8s.cni.cncf.io/v1</span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-[11px] font-mono">
                  {(multiCNI?.network_attachment_definitions || [
                    { name: 'calico-primary', type: 'calico', cni: 'Default eth0 (BGP Routed + NetworkPolicy)' },
                    { name: 'ovs-dpdk-vlan200', type: 'ovs-dpdk', cni: 'Secondary net1 (OVS-DPDK br-data + vhost-user, VLAN 200)' },
                    { name: 'dpdk-sriov-vfio-pf0', type: 'sriov-dpdk', cni: 'DPDK Plane net2 (vfio-pci Userspace PMD + 1Gi HugePages)' },
                    { name: 'sriov-rocev2-mlx5-pf1', type: 'sriov-rdma', cni: 'RDMA Plane net3 (ConnectX-7 VF RoCEv2, GPU Direct)' },
                  ]).map((nad: any, idx: number) => (
                    <div key={idx} className="flex items-center justify-between gap-2 text-slate-700">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-purple-500 shrink-0" />
                        <span className="text-purple-700 font-semibold shrink-0">{typeof nad === 'string' ? nad : nad.name}</span>
                        {typeof nad !== 'string' && nad.cni && (
                          <span className="text-slate-500 text-[10px] truncate">{nad.cni}</span>
                        )}
                      </div>
                      {typeof nad !== 'string' && nad.type && (
                        <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] text-[#3B5F82] shrink-0">
                          {nad.type}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Kube-OVN VPC, Underlay VLAN & Subnet Governance Panel */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-bold">
                    KUBE-OVN {kubeOvnOverview?.version || 'v1.13.4'} · OVN {kubeOvnOverview?.ovn_version || '24.09'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-mono">
                    Simulation Baseline · U2O + KubeVirt IPAM
                  </span>
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh'
                    ? 'Kube-OVN VPC 多租户隔离、Underlay VLAN 与 KubeVirt 虚机固定 IP 编排'
                    : 'Kube-OVN VPC, Underlay VLAN & KubeVirt Fixed-IP Orchestration'}
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-600">
                <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                  VPC: <strong className="text-[#3B5F82]">{kubeOvnOverview?.summary.total_vpcs ?? 2}</strong>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                  Underlay VLAN: <strong className="text-[#00875A]">{kubeOvnOverview?.summary.underlay_vlan_subnets ?? 1}</strong>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                  已分配 IP: <strong className="text-slate-900">{kubeOvnOverview?.summary.allocated_pod_vnf_ips ?? 88}</strong>
                </span>
              </div>
            </div>

            {kubeOvnNotice && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
                  kubeOvnNotice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <span>{kubeOvnNotice.message}</span>
                <button type="button" onClick={() => setKubeOvnNotice(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* OVN Control Plane Components */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              {(kubeOvnOverview?.components || []).map((c) => (
                <div key={c.name} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono font-bold text-slate-900 truncate">{c.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 text-[10px] font-mono shrink-0">
                      {c.ready_replicas}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-600 mt-1 line-clamp-2">{c.role}</div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Subnets Table */}
              <div className="lg:col-span-8 overflow-x-auto border border-slate-200 rounded-xl bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px] font-mono">
                    <tr>
                      <th className="px-3 py-2">Subnet / LogicalSwitch</th>
                      <th className="px-3 py-2">VPC</th>
                      <th className="px-3 py-2">CIDR / Gateway</th>
                      <th className="px-3 py-2">模式 (Type / U2O)</th>
                      <th className="px-3 py-2">已用 IP</th>
                      <th className="px-3 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {(kubeOvnOverview?.subnets || []).map((sub) => (
                      <tr key={sub.name} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2.5 text-slate-900 font-semibold">{sub.name}</td>
                        <td className="px-3 py-2.5 text-[#3B5F82]">{sub.vpc}</td>
                        <td className="px-3 py-2.5">
                          <div className="text-slate-800">{sub.cidr}</div>
                          <div className="text-[10px] text-slate-500">GW {sub.gateway}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] border ${
                              sub.network_type === 'vlan'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-sky-50 text-[#3B5F82] border-sky-200'
                            }`}
                          >
                            {sub.network_type === 'vlan' ? `VLAN ${sub.vlan_id}` : 'Geneve'}
                          </span>
                          {sub.u2o_interconnection && (
                            <span className="ml-1 px-1 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 text-[10px]">
                              U2O
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-[#00875A] font-semibold tabular-nums">
                          {sub.used_ips} / {sub.used_ips + sub.available_ips}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          {sub.name !== 'ovn-default' && sub.name !== 'join' ? (
                            <button
                              type="button"
                              disabled={ovnBusy}
                              onClick={() => void handleDeleteKubeOvnSubnet(sub.name)}
                              className="p-1 rounded bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-200 cursor-pointer"
                              title={`删除子网 ${sub.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">System</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Create Kube-OVN Subnet Form */}
              <form
                onSubmit={(e) => void handleCreateKubeOvnSubnet(e)}
                className="lg:col-span-4 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs"
              >
                <div className="font-bold text-slate-900 flex items-center justify-between">
                  <span>新建 Kube-OVN Subnet</span>
                  <span className="text-[10px] font-mono text-[#3B5F82]">kubeovn.io/v1</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">子网名称</label>
                    <input
                      type="text"
                      required
                      value={ovnFormName}
                      onChange={(e) => setOvnFormName(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">所属 VPC</label>
                    <select
                      value={ovnFormVpc}
                      onChange={(e) => setOvnFormVpc(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                    >
                      {(kubeOvnOverview?.vpcs || [{ name: 'vpc-vnf-3pp-core' }, { name: 'ovn-default' }]).map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-[10px] text-slate-500 mb-1">CIDR 网段</label>
                    <input
                      type="text"
                      required
                      value={ovnFormCidr}
                      onChange={(e) => setOvnFormCidr(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">网络模式</label>
                    <select
                      value={ovnFormType}
                      onChange={(e) => setOvnFormType(e.target.value as 'vlan' | 'geneve')}
                      className="w-full px-2 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                    >
                      <option value="vlan">Underlay VLAN</option>
                      <option value="geneve">Geneve Overlay</option>
                    </select>
                  </div>
                </div>
                {ovnFormType === 'vlan' && (
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-1">VLAN Tag ID (1-4094)</label>
                    <input
                      type="number"
                      min={1}
                      max={4094}
                      value={ovnFormVlan}
                      onChange={(e) => setOvnFormVlan(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
                    />
                  </div>
                )}
                <button
                  type="submit"
                  disabled={ovnBusy}
                  className="w-full py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold transition cursor-pointer"
                >
                  {ovnBusy ? '下发中...' : '下发 Kube-OVN 子网 CRD'}
                </button>
              </form>
            </div>
          </div>

          {/* Live Packet Flow Test Feedback Card */}
          {cniTestResults && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-6 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-[#00A971]" />
                  <span className="text-sm font-bold text-slate-900">
                    {language === 'zh'
                      ? '多 CNI 实时数据包连通性与时延基准测试报告'
                      : 'Multi-CNI Real-Time Packet Benchmark Report'}
                  </span>
                </div>
                <span className="text-xs text-[#00875A] font-mono font-medium">All Planes Validated (Multus + Calico + Kube-OVN + OVS-DPDK + DPDK + SR-IOV)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs font-mono">
                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">Multus Dispatch</span>
                  <span className="text-purple-700 font-bold">{cniTestResults.multus?.dispatch_time}</span>
                  <span className="text-[10px] text-slate-500 block mt-1">{cniTestResults.multus?.injected_nics} NICs Injected</span>
                </div>
                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">Calico Routing</span>
                  <span className="text-[#3B5F82] font-bold">{cniTestResults.calico?.latency_ms} ms</span>
                  <span className="text-[10px] text-[#00875A] block mt-1">{cniTestResults.calico?.bgp_peers}</span>
                </div>
                <div className="bg-white border border-sky-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">Kube-OVN SDN</span>
                  <span className="text-[#3B5F82] font-bold">{cniTestResults.kube_ovn?.latency_ms ?? 0.09} ms</span>
                  <span className="text-[10px] text-slate-600 block mt-1">{cniTestResults.kube_ovn?.ovn_mode || 'Geneve + VLAN200 U2O'}</span>
                </div>
                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">OVS-DPDK Bridge</span>
                  <span className="text-[#00875A] font-bold">{cniTestResults.ovs?.throughput}</span>
                  <span className="text-[10px] text-slate-500 block mt-1">VLAN {cniTestResults.ovs?.vlan_tag} • {cniTestResults.ovs?.datapath || 'netdev'}</span>
                </div>
                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">DPDK Userspace PMD</span>
                  <span className="text-[#00875A] font-bold">{cniTestResults.dpdk?.throughput || '100 Gbps (148.8 Mpps)'}</span>
                  <span className="text-[10px] text-amber-700 block mt-1">{cniTestResults.dpdk?.pmd_driver || 'vfio-pci'} • {cniTestResults.dpdk?.hugepages || '1Gi HugePages'}</span>
                </div>
                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <span className="text-slate-500 block mb-1">SR-IOV RoCEv2</span>
                  <span className="text-amber-700 font-bold">{cniTestResults.sriov?.latency_ms} ms (&lt;1.2µs)</span>
                  <span className="text-[10px] text-[#00875A] block mt-1">{cniTestResults.sriov?.gpu_direct}</span>
                </div>
              </div>
            </div>
          )}

          {/* Interactive Packet Flow Simulator Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
                  <Radio className="w-4 h-4 text-[#00A971]" />
                  <span>
                    {language === 'zh'
                      ? '双网络与多 CNI 数据包链路实时仿真探针 (Go 内核驱动)'
                      : 'Dual-Network & Multi-CNI Packet Flow Trace Engine (Go Powered)'}
                  </span>
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  {language === 'zh'
                    ? '选择不同业务网络协议，由 Go 控制面实时模拟从 Pod 容器到物理网络硬件的微秒级数据包封包与选路轨迹。'
                    : 'Select traffic profile to trace microsecond packet routing from container namespace down to physical fabric.'}
                </p>
              </div>

              <button
                onClick={() => handleSimulatePacketFlow()}
                disabled={simulatingPacket}
                className="px-4 py-2.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 shadow-xs transition cursor-pointer shrink-0"
              >
                <Zap className={`w-3.5 h-3.5 ${simulatingPacket ? 'animate-spin' : ''}`} />
                <span>{simulatingPacket ? 'Simulating...' : (language === 'zh' ? '🛰️ 模拟数据包链路轨迹' : '🛰️ Trace Packet Path')}</span>
              </button>
            </div>

            {/* Protocol Selector Tabs */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
              <button
                onClick={() => handleSimulatePacketFlow('GPU_RDMA_ROCEV2')}
                className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                  packetTrafficType === 'GPU_RDMA_ROCEV2'
                    ? 'bg-amber-50 border-amber-400 shadow-2xs ring-1 ring-amber-400/50'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-amber-700 font-mono">1. SR-IOV RoCEv2</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-amber-700 border border-amber-200 font-mono">1.15µs</span>
                </div>
                <div className="text-[11px] text-slate-800 font-medium">GPU Direct RDMA (net3)</div>
                <div className="text-[10px] text-slate-500 mt-0.5">200G Wire-Rate • mlx5_core • MTU 9000</div>
              </button>

              <button
                onClick={() => handleSimulatePacketFlow('DPDK_USERSPACE_PMD')}
                className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                  packetTrafficType === 'DPDK_USERSPACE_PMD'
                    ? 'bg-emerald-50 border-[#00A971] shadow-2xs ring-1 ring-[#00A971]/40'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-[#00875A] font-mono">2. DPDK Userspace PMD</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-[#00875A] border border-emerald-200 font-mono">1.8µs</span>
                </div>
                <div className="text-[11px] text-slate-800 font-medium">SR-IOV vfio-pci (net2)</div>
                <div className="text-[10px] text-slate-500 mt-0.5">100G Zero-Copy PMD • 1Gi HugePages</div>
              </button>

              <button
                onClick={() => handleSimulatePacketFlow('KUBE_OVN_VNF_UNDERLAY')}
                className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                  packetTrafficType === 'KUBE_OVN_VNF_UNDERLAY'
                    ? 'bg-sky-50 border-[#3B5F82] shadow-2xs ring-1 ring-[#3B5F82]/40'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-[#3B5F82] font-mono">3. Kube-OVN Underlay</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-[#3B5F82] border border-sky-200 font-mono">4.6µs</span>
                </div>
                <div className="text-[11px] text-slate-800 font-medium">OVN VPC + KubeVirt VMI</div>
                <div className="text-[10px] text-slate-500 mt-0.5">VLAN 200 U2O • BGP ECMP • ACL</div>
              </button>

              <button
                onClick={() => handleSimulatePacketFlow('POD_L2_VLAN200')}
                className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                  packetTrafficType === 'POD_L2_VLAN200'
                    ? 'bg-emerald-50 border-[#00A971] shadow-2xs ring-1 ring-[#00A971]/40'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-[#00875A] font-mono">4. OVS-DPDK L2 Bridge</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-[#00875A] border border-emerald-200 font-mono">8.4µs</span>
                </div>
                <div className="text-[11px] text-slate-800 font-medium">OVS netdev vhost (net1)</div>
                <div className="text-[10px] text-slate-500 mt-0.5">100G Wire-Rate • VLAN 200 • MTU 9000</div>
              </button>

              <button
                onClick={() => handleSimulatePacketFlow('APISERVER_MGMT')}
                className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                  packetTrafficType === 'APISERVER_MGMT'
                    ? 'bg-sky-50 border-[#3B5F82] shadow-2xs ring-1 ring-[#3B5F82]/40'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-[#3B5F82] font-mono">5. Calico Control Plane</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-[#3B5F82] border border-sky-200 font-mono">82µs</span>
                </div>
                <div className="text-[11px] text-slate-800 font-medium">Calico Primary (eth0)</div>
                <div className="text-[10px] text-slate-500 mt-0.5">10G Bonded • VLAN 100 • K8s VIP</div>
              </button>
            </div>

            {/* Simulated Packet Hop Trace */}
            {packetSimResult && (
              <div className="space-y-4 pt-2">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Selected Path:</span>
                    <span className="text-[#3B5F82] font-bold">{packetSimResult.selected_path}</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-semibold">
                      Total Latency: {packetSimResult.total_latency}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] font-semibold">
                      Wire: {packetSimResult.throughput_wire}
                    </span>
                    <span className={`px-2 py-0.5 rounded font-bold border ${packetSimResult.jumbo_frames ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-white border-slate-200 text-slate-700'}`}>
                      {packetSimResult.jumbo_frames ? 'Jumbo Frames MTU 9000' : 'Standard MTU 1500'}
                    </span>
                  </div>
                </div>

                <div className="relative pl-6 space-y-4 before:absolute before:left-2.5 before:top-3 before:bottom-3 before:w-0.5 before:bg-slate-200">
                  {packetSimResult.hops?.map((hop: any) => (
                    <div key={hop.order} className="relative flex flex-col md:flex-row md:items-start justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                      <div className="absolute -left-[27px] top-3.5 w-5 h-5 rounded-full bg-emerald-50 border border-[#00A971] text-[#00875A] text-[10px] font-mono font-bold flex items-center justify-center">
                        {hop.order}
                      </div>

                      <div className="space-y-1.5 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-900 font-mono">{hop.device}</span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 text-[10px] font-mono">
                            {hop.layer}
                          </span>
                          <span className="text-[10px] text-[#00875A] font-mono font-bold">
                            Hop Latency: {hop.latency}
                          </span>
                        </div>
                        <p className="text-slate-600 text-xs leading-relaxed">
                          {language === 'zh' && hop.action_zh ? hop.action_zh : hop.action}
                        </p>
                        <div className="p-2 rounded-lg bg-white border border-slate-200 text-[11px] font-mono text-slate-700">
                          {hop.headers}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Go pkg/cni Reconciled State Machine Fleet Provisioning */}
          {cniFleet && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82] text-[10px] font-mono font-bold">
                      pkg/cni • RECONCILED STATE MACHINE
                    </span>
                    <span className="text-[11px] font-mono text-slate-500">
                      Gen #{cniFleet.desired_generation} • Cycles {cniFleet.reconcile_cycles} • Loop {cniFleet.loop_running ? 'ACTIVE' : 'READY'}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900 tracking-tight">
                    {language === 'zh'
                      ? 'Metal3 机群 CNI 声明式状态机与多网卡收敛监控 (Calico / Kube-OVN / Multus / SR-IOV)'
                      : 'Metal3 Fleet CNI Reconciled State Machine (Calico / Kube-OVN / Multus / SR-IOV)'}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {language === 'zh'
                      ? `已收敛节点 ${cniFleet.converged_hosts}/${cniFleet.total_hosts}（漂移/降级 ${cniFleet.degraded_hosts} • 协调中 ${cniFleet.reconciling_hosts}），支持漂移检测与一步/全量收敛自愈。`
                      : `Converged ${cniFleet.converged_hosts}/${cniFleet.total_hosts} fleet hosts (Drifted/Degraded: ${cniFleet.degraded_hosts}, Reconciling: ${cniFleet.reconciling_hosts}).`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    onClick={() => handleInjectCNIDrift('bmh-worker-k8s-01', 'kube-ovn')}
                    disabled={reconcilingCNI}
                    className="px-3 py-2 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-[#3B5F82] text-xs font-semibold transition cursor-pointer"
                  >
                    {language === 'zh' ? '模拟 Kube-OVN 漂移' : 'Inject Kube-OVN Drift'}
                  </button>
                  <button
                    onClick={() => handleInjectCNIDrift('bmh-worker-k8s-01', 'sriov-dpdk')}
                    disabled={reconcilingCNI}
                    className="px-3 py-2 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-700 text-xs font-semibold transition cursor-pointer"
                  >
                    {language === 'zh' ? '模拟 SR-IOV 接口漂移' : 'Inject SR-IOV Drift'}
                  </button>
                  <button
                    onClick={() => handleReconcileCNIFleet(false)}
                    disabled={reconcilingCNI}
                    className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold transition cursor-pointer"
                  >
                    {language === 'zh' ? '单步 Reconcile Tick' : 'Step State Machine'}
                  </button>
                  <button
                    onClick={() => handleReconcileCNIFleet(true)}
                    disabled={reconcilingCNI}
                    className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold transition cursor-pointer"
                  >
                    {language === 'zh' ? '全机群收敛至 READY' : 'Converge Fleet'}
                  </button>
                </div>
              </div>

              {/* Host State Table */}
              <div className="overflow-x-auto max-h-72 overflow-y-auto border border-slate-200 rounded-xl bg-white">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px]">
                    <tr>
                      <th className="px-3 py-2.5">Host</th>
                      <th className="px-3 py-2.5">Role</th>
                      <th className="px-3 py-2.5">Phase</th>
                      <th className="px-3 py-2.5">Bound Interfaces (Calico / Kube-OVN / OVS-DPDK / SR-IOV)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...(cniFleet.hosts || [])]
                      .sort((a: any, b: any) => {
                        const rank = (p: string) =>
                          p === 'DRIFTED' || p === 'DEGRADED'
                            ? 0
                            : p === 'PENDING'
                              ? 3
                              : p === 'READY'
                                ? 2
                                : 1;
                        const diff = rank(a.overall_phase) - rank(b.overall_phase);
                        return diff !== 0 ? diff : String(a.host_name).localeCompare(String(b.host_name));
                      })
                      .map((hs: any) => {
                        const driftedPlugins = Object.values(hs.plugins || {}).filter(
                          (p: any) => p.drifted || p.phase === 'DRIFTED' || p.phase === 'DEGRADED'
                        );
                        return (
                          <tr key={hs.host_name} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2 text-slate-900 font-semibold">{hs.host_name}</td>
                            <td className="px-3 py-2 text-slate-500">{hs.role}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                  hs.overall_phase === 'READY'
                                    ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                    : hs.overall_phase === 'DRIFTED' || hs.overall_phase === 'DEGRADED'
                                      ? 'bg-amber-50 text-amber-700 border-amber-200'
                                      : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                {hs.overall_phase}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-[11px] text-[#3B5F82]">
                              <div>{(hs.interfaces || []).join(' • ') || 'Awaiting cluster assignment'}</div>
                              {driftedPlugins.length > 0 && (
                                <div className="text-[10px] text-amber-700 mt-0.5">
                                  {driftedPlugins.map((p: any) => `${p.plugin} (${p.interface}): ${p.message}`).join(' | ')}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>

              {/* Structured Multi-CNI Attestation Matrix (No <pre> Code Wall) */}
              {cniFleet.rendered_artifacts && (
                <div className="space-y-2 pt-2 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-700">
                    {language === 'zh' ? '已签发 Multi-CNI 配置制品摘要与下载' : 'Issued Multi-CNI Artifacts Summary'}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {Object.keys(cniFleet.rendered_artifacts).sort().map(key => {
                      const rawText = String(cniFleet.rendered_artifacts[key] || '');
                      return (
                        <div
                          key={key}
                          className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-slate-900 truncate">{key}</div>
                            <div className="text-[10px] font-mono text-[#00875A] mt-0.5">
                              已签发 ({(rawText.length / 1024).toFixed(1)} KB) · Drift Check OK
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDownloadTextFile(key, rawText)}
                            className="px-2.5 py-1 rounded bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <Download className="w-3 h-3 text-[#00A971]" />
                            <span>下载</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: KUBEVIRT FOR 3PP VNFS (CNIS 26 OCT 1.20) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'kubevirt' && (
        <div className="space-y-6">
          <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono font-bold flex items-center gap-1.5">
                    <Monitor className="w-3.5 h-3.5" />
                    CNIS 26 Oct (1.20) · KubeVirt {kubevirtOverview?.platform.kubevirt_version || 'v1.4.0'} + CDI {kubevirtOverview?.platform.cdi_version || 'v1.60.3'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-300/35 text-amber-100 text-[10px] font-mono">
                    Simulation Baseline · 非直连物理机 KVM
                  </span>
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight">
                  {language === 'zh' ? 'KubeVirt for 3PP VNFs 虚机与容器融合编排平台' : 'KubeVirt for 3PP VNFs Virtualization Control Plane'}
                </h2>
                <p className="text-xs text-white/85 max-w-3xl mt-1 leading-relaxed">
                  {language === 'zh'
                    ? '在 Metal3 BareMetal Kubernetes 底座上统一调度第三方电信 VNF（UPF / SBC / VM-Series NGFW）虚拟机与云原生容器，直接绑定 CPU Pinning、1Gi HugePages、Multus OVS-DPDK 与 Mellanox SR-IOV VF。'
                    : 'Run 3PP Telco VNFs (UPF / SBC / NGFW) as KubeVirt VirtualMachines on BareMetal Kubernetes with CPU Pinning, 1Gi HugePages, Multus OVS-DPDK, and SR-IOV VF bindings.'}
                </p>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowKvDeployModal(true)}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{language === 'zh' ? '部署 3PP VNF VM' : 'Deploy 3PP VNF VM'}</span>
                </button>
              </div>
            </div>
          </div>

          {kubevirtNotice && (
            <div
              className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                kubevirtNotice.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              <span>{kubevirtNotice.message}</span>
              <button type="button" onClick={() => setKubevirtNotice(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Resource KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
              <div className="text-[11px] text-slate-500">运行中 3PP VNF 虚机</div>
              <div className="text-xl font-bold text-slate-900 font-mono mt-1 tabular-nums">
                {kubevirtOverview?.summary.running_vms ?? 0} / {kubevirtOverview?.summary.total_vms ?? 0}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
              <div className="text-[11px] text-slate-500">已绑定独占 vCPU (CPU Pinning)</div>
              <div className="text-xl font-bold text-[#3B5F82] font-mono mt-1 tabular-nums">
                {kubevirtOverview?.summary.allocated_vcpus ?? 0} Cores
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
              <div className="text-[11px] text-slate-500">已分配大页内存 (1Gi HugePages)</div>
              <div className="text-xl font-bold text-[#00875A] font-mono mt-1 tabular-nums">
                {kubevirtOverview?.summary.allocated_hugepages_1gi ?? 0} Gi / {kubevirtOverview?.summary.allocated_memory_gi ?? 0} Gi
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
              <div className="text-[11px] text-slate-500">SR-IOV VF 直通网卡数</div>
              <div className="text-xl font-bold text-slate-900 font-mono mt-1 tabular-nums">
                {kubevirtOverview?.summary.sriov_vf_count ?? 0} VFs
              </div>
            </div>
          </div>

          {/* KubeVirt & CDI Control Plane Component Health */}
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <span className="text-xs font-bold text-slate-900">KubeVirt + CDI 控制面组件健康度 (kubevirt / cdi)</span>
              <span className="text-[11px] font-mono text-slate-500">
                {kubevirtOverview?.platform.hardware_virtualization || '/dev/kvm + IOMMU'}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(kubevirtOverview?.platform.components || []).map((comp) => (
                <div key={comp.name} className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-start justify-between gap-2 text-xs">
                  <div>
                    <div className="font-mono font-bold text-slate-900">{comp.name}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5">{comp.role}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 text-[10px] font-mono font-semibold">
                      {comp.status} ({comp.ready_replicas})
                    </span>
                    <div className="text-[10px] font-mono text-slate-500 mt-1">{comp.namespace} · {comp.version}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 3PP VNF VirtualMachine Fleet Table */}
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">3PP VNF VirtualMachine 实例台账</h3>
              <span className="text-[11px] font-mono text-slate-500">VirtualMachine / VirtualMachineInstance CRD</span>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px] font-mono">
                  <tr>
                    <th className="px-3.5 py-2.5">VM / 3PP VNF 角色</th>
                    <th className="px-3.5 py-2.5">宿主机 (BMH)</th>
                    <th className="px-3.5 py-2.5">算力 / 大页内存</th>
                    <th className="px-3.5 py-2.5">Multi-CNI 与 SR-IOV 绑定</th>
                    <th className="px-3.5 py-2.5">状态</th>
                    <th className="px-3.5 py-2.5 text-right">生命周期操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(kubevirtOverview?.vms || []).map((vm) => (
                    <tr key={vm.name} className="hover:bg-slate-50/80">
                      <td className="px-3.5 py-3">
                        <div className="font-mono font-bold text-slate-900">{vm.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {vm.vnf_vendor} · <span className="font-mono text-[#3B5F82] font-medium">{vm.vnf_role}</span> ({vm.namespace})
                        </div>
                      </td>
                      <td className="px-3.5 py-3 font-mono text-[#3B5F82] font-medium">{vm.node_name}</td>
                      <td className="px-3.5 py-3 font-mono text-[11px] text-slate-800">
                        <div>{vm.cpu_cores} vCPU {vm.cpu_pinning ? '(Pinned)' : ''} / {vm.memory_gi}Gi</div>
                        <div className="text-slate-500">HugePages: {vm.hugepages_1gi}Gi · Disk: {vm.disk_gi}Gi</div>
                      </td>
                      <td className="px-3.5 py-3">
                        <div className="flex flex-wrap gap-1">
                          {vm.kube_ovn_subnet && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono border bg-sky-50 text-[#3B5F82] border-sky-200">
                              OVN: {vm.kube_ovn_subnet}
                            </span>
                          )}
                          {vm.nic_bindings.map((nic) => (
                            <span
                              key={nic.name}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                nic.interface_model === 'sriov'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : nic.interface_model === 'ovs-dpdk'
                                    ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {nic.name} ({nic.interface_model.toUpperCase()} MTU {nic.mtu})
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3.5 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                            vm.status === 'Running'
                              ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {vm.status}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          {vm.status !== 'Running' ? (
                            <button
                              type="button"
                              disabled={kvBusyVm === vm.name}
                              onClick={() => void handleKubeVirtAction(vm.name, 'start')}
                              className="px-2 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-medium whitespace-nowrap cursor-pointer"
                            >
                              启动
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={kvBusyVm === vm.name}
                                onClick={() => void handleKubeVirtAction(vm.name, 'live-migrate')}
                                className="px-2 py-1 rounded bg-[#3B5F82] hover:bg-[#32516F] text-white text-[11px] font-medium whitespace-nowrap cursor-pointer"
                              >
                                热迁移
                              </button>
                              <button
                                type="button"
                                disabled={kvBusyVm === vm.name}
                                onClick={() => void handleKubeVirtAction(vm.name, 'stop')}
                                className="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[11px] font-medium whitespace-nowrap cursor-pointer"
                              >
                                停止
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleInspectKvYaml(vm.name)}
                            className="px-2 py-1 rounded bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium whitespace-nowrap cursor-pointer"
                          >
                            规格详情
                          </button>
                          <button
                            type="button"
                            disabled={kvBusyVm === vm.name}
                            onClick={() => void handleDeleteKvVm(vm.name)}
                            className="p-1 rounded bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-200 shrink-0 cursor-pointer"
                            title="删除 VM"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: HYBRID NODE POOLS (POOL1 VNF VM + POOL2 CNF POD) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'hybrid-pools' && (
        <HybridPoolCnfSection
          language={language}
          poolsOverview={poolsOverview}
          cnfOverview={cnfOverview}
          kubevirtOverview={kubevirtOverview}
          safeJsonFetch={safeJsonFetch}
          onRefresh={fetchMetal3Data}
          onOpenKvModal={() => setShowKvDeployModal(true)}
        />
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: AIR-GAPPED CAPI (ZERO GITHUB), AGENT PODS, CHRONYD & ROOK-CEPH --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'airgap-ntp-ceph' && (
        <AirgapAgentCephSection
          language={language}
          topology={airgapTopology}
          safeJsonFetch={safeJsonFetch}
        />
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: TALOS OMNI RAPID DEPLOYMENT WIZARD (120S BAREMETAL K8S) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'omni' && (
        <div className="space-y-6">
          {/* Top Banner */}
          <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white relative overflow-hidden shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="px-2.5 py-0.5 rounded bg-white/15 border border-white/25 text-white text-[10px] font-mono font-bold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-300" />
                    TALOS OMNI RAPID ENGINE READY
                  </span>
                  <span className="text-white/40 text-xs">|</span>
                  <span className="text-xs text-white/85 font-mono">
                    Zero-Touch Declarative Bare-Metal Automation
                  </span>
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight">{t.omniTitle}</h2>
                <p className="text-xs text-white/85 max-w-3xl mt-1 leading-relaxed">{t.omniSubtitle}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  onClick={handleStartOmni}
                  disabled={omniStepping}
                  className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Play className={`w-3.5 h-3.5 ${omniStepping ? 'animate-spin text-amber-300' : ''}`} />
                  <span>{language === 'zh' ? '🚀 启动单步演练' : '🚀 Start Stepper'}</span>
                </button>

                <button
                  onClick={handleNextOmniStep}
                  disabled={omniStepping}
                  className="px-3.5 py-2 rounded-lg bg-white text-[#365779] hover:bg-slate-100 text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <ChevronRight className={`w-3.5 h-3.5 ${omniStepping ? 'animate-spin' : ''}`} />
                  <span>{language === 'zh' ? '⏭️ 下一步骤' : '⏭️ Next Step'}</span>
                </button>

                <button
                  onClick={handleResetOmni}
                  disabled={omniResetting}
                  className="px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-mono flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${omniResetting ? 'animate-spin text-emerald-300' : ''}`} />
                  <span>{language === 'zh' ? '🔄 重置' : '🔄 Reset'}</span>
                </button>

                <button
                  onClick={handleInstantOmniDeploy}
                  disabled={omniDeploying}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-bold flex items-center gap-2 shadow-xs transition cursor-pointer"
                >
                  <Zap className={`w-4 h-4 ${omniDeploying ? 'animate-spin' : ''}`} />
                  <span>{omniDeploying ? 'Deploying Fleet...' : t.btnInstantOmniDeploy}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Omni Machine Pools Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-2">
              <span className="text-xs text-slate-500 font-medium">Control-Plane Pool</span>
              <div className="text-xl font-bold font-mono text-slate-900">3 Nodes (HA Quorum)</div>
              <p className="text-xs text-slate-600">
                bmh-master-k8s-01 ~ 03 • 128 Cores • 512GB RAM • etcd Raft consensus
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-2">
              <span className="text-xs text-slate-500 font-medium">GPU Superpod Pool</span>
              <div className="text-xl font-bold font-mono text-[#3B5F82]">8 Nodes (64x H100)</div>
              <p className="text-xs text-slate-600">
                bmh-worker-k8s-01 ~ 08 • 8x H100 80GB SXM5 per node • Dual 200G RoCEv2
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-2">
              <span className="text-xs text-slate-500 font-medium">Compute / Spare Pool</span>
              <div className="text-xl font-bold font-mono text-[#00875A]">4 Nodes (Available)</div>
              <p className="text-xs text-slate-600">
                bmh-spare-pool-01 ~ 04 • Ready for autonomous elastic scaling
              </p>
            </div>
          </div>

          {/* Live Omni Rapid Deployment Timeline */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-[#00A971]" />
                  <span>
                    {language === 'zh'
                      ? 'Talos Omni 级 120 秒极速自动装机流水线 (Live Timeline)'
                      : 'Talos Omni 120s Rapid Deployment Timeline'}
                  </span>
                </h3>
                <span className="text-xs text-slate-500">
                  Cluster: {omniProgress?.cluster_name || omniClusterName} • Target K8s: {omniK8sVersion}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[#00875A] font-mono text-xs font-bold tabular-nums">
                  Total Time: {omniProgress?.elapsed_time_sec || 98}s (Sub-2-Minute Ready)
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-sky-50 border border-sky-200 text-[#3B5F82] font-mono text-xs tabular-nums">
                  {omniProgress?.progress_percent || 100}% Complete (Step {omniProgress?.current_step_index || 7}/7)
                </span>
              </div>
            </div>

            {/* Stepper Timeline List */}
            <div className="space-y-3">
              {(omniProgress?.steps || []).map((step: any, idx: number) => {
                const isRunning = step.status === 'RUNNING';
                const isCompleted = step.status === 'COMPLETED';

                return (
                  <div
                    key={step.id || idx}
                    className={`p-4 rounded-xl border flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs transition ${
                      isRunning
                        ? 'bg-amber-50 border-amber-300 shadow-2xs'
                        : isCompleted
                        ? 'bg-slate-50 border-slate-200'
                        : 'bg-slate-50/50 border-slate-200/60 opacity-75'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={`p-1.5 rounded-full mt-0.5 ${
                          isRunning
                            ? 'bg-amber-100 text-amber-700 border border-amber-300'
                            : isCompleted
                            ? 'bg-emerald-50 text-[#00A971] border border-emerald-200'
                            : 'bg-white text-slate-400 border border-slate-200'
                        }`}
                      >
                        {isRunning ? (
                          <RotateCw className="w-3.5 h-3.5 animate-spin" />
                        ) : isCompleted ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 font-mono">
                          <span className={`font-bold ${isRunning ? 'text-amber-800' : isCompleted ? 'text-slate-900' : 'text-slate-500'}`}>
                            {language === 'zh' && step.name_zh ? step.name_zh : step.name}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                            {step.agent_source}
                          </span>
                          {isRunning && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-bold">
                              RUNNING
                            </span>
                          )}
                        </div>
                        <p className="text-slate-600 mt-1 leading-relaxed">{step.detail}</p>
                      </div>
                    </div>

                    <div className="shrink-0 font-mono text-[11px] text-slate-500 flex md:flex-col items-end gap-1">
                      <span className={`tabular-nums ${isRunning ? 'text-amber-700 font-bold' : isCompleted ? 'text-[#00875A] font-bold' : 'text-slate-500'}`}>
                        {((step.duration_ms || 10000) / 1000).toFixed(1)}s
                      </span>
                      <span className="text-[10px] text-slate-500">{step.status}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Declarative Topology Suite & Semantic Validation Matrix (No Raw YAML Viewer) */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#00A971]" />
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh'
                    ? '声明式拓扑清单校验矩阵 (CAPM3 / Multus / Calico / Kube-OVN / OVS / SR-IOV)'
                    : 'Declarative Topology Validation Matrix'}
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleValidateYaml()}
                  disabled={validatingYaml}
                  className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <ShieldCheck className={`w-3.5 h-3.5 ${validatingYaml ? 'animate-spin' : ''}`} />
                  <span>{validatingYaml ? 'Validating...' : (language === 'zh' ? '深度语义校验' : 'Validate Schema')}</span>
                </button>
                <button
                  onClick={() => handleDownloadTextFile(activeManifestKey, omniManifests[activeManifestKey] || '')}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#00A971]" />
                  <span>导出选中清单</span>
                </button>
              </div>
            </div>

            {/* Manifest Component Matrix Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {Object.keys(omniManifests).map(key => {
                const rawYaml = String(omniManifests[key] || '');
                const kindMatch = rawYaml.match(/kind:\s*([A-Za-z0-9_-]+)/);
                const apiMatch = rawYaml.match(/apiVersion:\s*([^\s\n]+)/);
                const selected = activeManifestKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setActiveManifestKey(key);
                      setManifestValidation(null);
                    }}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                      selected
                        ? 'bg-emerald-50/60 border-[#00A971] shadow-2xs'
                        : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-bold text-slate-900 truncate">{key}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono text-[#3B5F82] shrink-0">
                        {(rawYaml.length / 1024).toFixed(1)} KB
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 mt-1 truncate">
                      Kind: {kindMatch?.[1] || 'Resource'} · {apiMatch?.[1] || 'v1'}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Validation Feedback Banner */}
            {manifestValidation && (
              <div
                className={`p-4 rounded-xl border text-xs font-mono space-y-2 ${
                  manifestValidation.valid
                    ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <div className="flex items-center justify-between font-bold">
                  <div className="flex items-center gap-2">
                    {manifestValidation.valid ? <CheckCircle2 className="w-4 h-4 text-[#00A971]" /> : <AlertTriangle className="w-4 h-4 text-rose-600" />}
                    <span>
                      {manifestValidation.valid
                        ? (language === 'zh' ? '语义校验通过 (Valid CRD Schema)' : 'CRD Schema Validation PASSED')
                        : (language === 'zh' ? '语义校验发现异常' : 'Validation Failed')}
                    </span>
                  </div>
                  <span className="text-[11px] opacity-80">
                    Kind: {manifestValidation.kind} • API: {manifestValidation.api_version}
                  </span>
                </div>

                {manifestValidation.checks_passed?.length > 0 && (
                  <div className="space-y-1 pt-1 text-[11px] text-[#00875A]">
                    {manifestValidation.checks_passed.map((c: string, idx: number) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <Check className="w-3 h-3 text-[#00A971]" />
                        <span>{c}</span>
                      </div>
                    ))}
                  </div>
                )}

                {manifestValidation.warnings?.length > 0 && (
                  <div className="space-y-1 pt-1 text-[11px] text-amber-700">
                    {manifestValidation.warnings.map((w: string, idx: number) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <AlertCircle className="w-3 h-3 text-amber-600" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {manifestValidation.errors?.length > 0 && (
                  <div className="space-y-1 pt-1 text-[11px] text-rose-700">
                    {manifestValidation.errors.map((e: string, idx: number) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <X className="w-3 h-3 text-rose-600" />
                        <span>{e}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- SUBTAB: KUBERNETES VERSION MATRIX & NODE UPGRADE SELECTOR (v1.33 ~ v1.36) --- */}
      {/* ========================================================================= */}
      {activeSubTab === 'versions' && (
        <div className="space-y-6">
          {/* Top Banner & Strategy Summary */}
          <div className="bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] rounded-2xl p-6 text-white relative overflow-hidden shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-white/15 text-white border border-white/25">
                    K8s Version Orchestration
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-[#00A971]/90 text-white border border-emerald-300/40">
                    DRA &amp; RoCEv2 Optimized
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-white/15 text-white border border-white/25">
                    Dual-Agent Handover
                  </span>
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                  <Boxes className="w-6 h-6 text-emerald-300" />
                  <span>{t.k8sVersionSelectorTitle || 'Kubernetes 多版本编排矩阵与节点升级中枢 (K8s Version Matrix)'}</span>
                </h2>
                <p className="text-xs text-white/85 max-w-3xl leading-relaxed">
                  {t.k8sVersionSelectorSubtitle || '支持从长期稳定版 (LTS) 到最新超前研发版 (v1.33 ~ v1.36) 的声明式平滑灰度升级，保障 RoCEv2 与 GPU 算力无损。'}
                </p>
              </div>

              {/* Current Fleet Quick Status & Action Pill */}
              <div className="bg-[#14171C] border border-[#232830] rounded-xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center gap-4 shrink-0 font-mono text-xs">
                <div>
                  <div className="text-[10px] text-slate-400 mb-0.5">{language === 'zh' ? '当前集群基线版本' : 'Current Fleet Baseline'}</div>
                  <div className="text-sm font-bold text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                    <span>{activeCluster?.k8s_version || 'v1.31.2'}</span>
                  </div>
                </div>
                <div className="h-8 w-px bg-[#232830] hidden sm:block" />
                <div>
                  <div className="text-[10px] text-slate-400 mb-0.5">{language === 'zh' ? '当前选中目标版本' : 'Selected Target Version'}</div>
                  <div className="text-sm font-bold text-sky-300 flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-sky-300" />
                    <span>{selectedTargetVersion}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Version Feedback Alert if any */}
            {versionFeedback && (
              <div className={`mt-4 p-3 rounded-lg border flex items-center justify-between text-xs font-mono ${
                versionFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}>
                <div className="flex items-center gap-2">
                  {versionFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#00A971] shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{versionFeedback.message}</span>
                </div>
                <button
                  onClick={() => setVersionFeedback(null)}
                  className="text-slate-500 hover:text-slate-800 ml-2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Upgrade Controls & Policy Configurator Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-[#3B5F82]" />
                <span className="text-xs font-bold font-mono text-slate-900 tracking-wide uppercase">
                  {language === 'zh' ? '升级编排策略配置 (Upgrade Orchestration Policy)' : 'Upgrade Orchestration Policy'}
                </span>
              </div>

              {/* Version Category Filter */}
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg p-1 text-xs">
                <button
                  onClick={() => setVersionFilterCategory('all')}
                  className={`px-3 py-1 rounded font-medium transition cursor-pointer whitespace-nowrap ${
                    versionFilterCategory === 'all' ? 'bg-[#00A971] text-white font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {language === 'zh' ? '全部版本 (7)' : 'All Versions (7)'}
                </button>
                <button
                  onClick={() => setVersionFilterCategory('stable')}
                  className={`px-3 py-1 rounded font-medium transition cursor-pointer whitespace-nowrap ${
                    versionFilterCategory === 'stable' ? 'bg-[#00A971] text-white font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {language === 'zh' ? '生产稳定版 (v1.33~v1.35)' : 'Production (v1.33~v1.35)'}
                </button>
                <button
                  onClick={() => setVersionFilterCategory('preview')}
                  className={`px-3 py-1 rounded font-medium transition cursor-pointer whitespace-nowrap ${
                    versionFilterCategory === 'preview' ? 'bg-[#00A971] text-white font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {language === 'zh' ? '超前尝鲜 (v1.36-dev)' : 'Bleeding-Edge (v1.36-dev)'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              {/* Scope Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 flex items-center justify-between">
                  <span>{t.lblUpgradeScope || '升级作用域 (Scope)'}</span>
                  <span className="text-[10px] font-mono text-[#3B5F82] font-semibold">
                    {upgradeScope === 'all'
                      ? `${hosts.length} Nodes`
                      : upgradeScope === 'control-plane'
                        ? '3 Masters'
                        : upgradeScope === 'worker-gpu'
                          ? '8 Supernodes'
                          : `${selectedUpgradeNodes.length} Selected`}
                  </span>
                </label>
                <select
                  value={upgradeScope}
                  onChange={e => setUpgradeScope(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                >
                  <option value="all">{t.scopeAllNodes || '全量集群物理机 (全部 15 节点)'}</option>
                  <option value="control-plane">{t.scopeControlPlaneOnly || '仅控制面节点 (HA Master 01-03)'}</option>
                  <option value="worker-gpu">{t.scopeWorkerGPUOnly || '仅 GPU 超算工作节点 (8x H100 Supernodes)'}</option>
                  <option value="custom">{t.scopeSelectedNodes || '自定义勾选节点'}</option>
                </select>
              </div>

              {/* Policy Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {t.lblUpgradePolicy || '升级调度策略 (Upgrade Policy)'}
                </label>
                <select
                  value={upgradePolicy}
                  onChange={e => setUpgradePolicy(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                >
                  <option value="rolling">{t.policyRollingSafe || '安全无损滚动升级 (逐台 Cordon/Drain)'}</option>
                  <option value="canary">{t.policyCanary || '金丝雀灰度升级 (先升级 1 台验证 60s)'}</option>
                  <option value="batch">{t.policyBatchParallel || '并发批量升级 (每批次 2 台并行)'}</option>
                </select>
              </div>

              {/* Drain Timeout Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 flex items-center justify-between">
                  <span>Drain 超时容忍</span>
                  <span className="text-[10px] font-mono text-[#00875A] font-semibold">{drainTimeout}s</span>
                </label>
                <select
                  value={drainTimeout}
                  onChange={e => setDrainTimeout(Number(e.target.value))}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                >
                  <option value={180}>180 秒 (快速集群驱逐)</option>
                  <option value={300}>300 秒 (生产推荐: 5 分钟优雅驱逐)</option>
                  <option value={600}>600 秒 (超算大显存 GPU 任务排空)</option>
                </select>
              </div>
            </div>

            {/* Custom Nodes multi-select toggle if custom scope */}
            {upgradeScope === 'custom' && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>{language === 'zh' ? '勾选需要升级的物理机节点:' : 'Select nodes to upgrade:'}</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setSelectedUpgradeNodes(hosts.map(h => h.name))}
                      className="text-[11px] text-[#00875A] hover:underline cursor-pointer"
                    >
                      {language === 'zh' ? '全选' : 'Select All'}
                    </button>
                    <button
                      onClick={() => setSelectedUpgradeNodes([])}
                      className="text-[11px] text-slate-500 hover:text-slate-800 underline cursor-pointer"
                    >
                      {language === 'zh' ? '清空' : 'Clear'}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 max-h-40 overflow-y-auto pr-1">
                  {hosts.map(h => {
                    const isChecked = selectedUpgradeNodes.includes(h.name);
                    return (
                      <label
                        key={h.name}
                        className={`flex items-center gap-2 p-2 rounded border text-xs font-mono cursor-pointer transition ${
                          isChecked
                            ? 'bg-emerald-50 border-[#00A971] text-[#00875A]'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={e => {
                            if (e.target.checked) {
                              setSelectedUpgradeNodes([...selectedUpgradeNodes, h.name]);
                            } else {
                              setSelectedUpgradeNodes(selectedUpgradeNodes.filter(n => n !== h.name));
                            }
                          }}
                          className="accent-[#00A971]"
                        />
                        <span className="truncate">{h.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Primary Action Button */}
            <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-100">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <ShieldCheck className="w-4 h-4 text-[#00A971] shrink-0" />
                <span>
                  {language === 'zh'
                    ? 'AI Agent 将自动保障 Etcd 3/3 法定仲裁，RoCEv2 MTU 9000 专网链路热切无断流。'
                    : 'AI Agent guarantees Etcd 3/3 quorum and non-disruptive RoCEv2 MTU 9000 link state.'}
                </span>
              </div>

              <button
                onClick={() => handleApplyVersionToFleet()}
                disabled={isApplyingVersion}
                className="w-full sm:w-auto px-6 py-2.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-bold shadow-xs flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60"
              >
                {isApplyingVersion ? (
                  <RotateCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Zap className="w-4 h-4 text-emerald-100" />
                )}
                <span>{t.btnApplyK8sVersion || '🚀 立即应用版本升级 (Apply Version Upgrade)'}</span>
                <span className="px-1.5 py-0.5 rounded bg-white/20 text-white text-[10px] font-mono">
                  {selectedTargetVersion}
                </span>
              </button>
            </div>
          </div>

          {/* Live Upgrade Progress Drawer / Simulator */}
          {upgradeProgress && (
            <div className="bg-white border border-[#00A971] rounded-xl p-5 space-y-4 shadow-2xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00A971]">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
                      <span>{t.upgradeModalTitle || 'Kubernetes 节点版本无损滚动升级中枢'}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                        Target: {upgradeProgress.target_version}
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-600">
                      {upgradeProgress.message}
                    </p>
                  </div>
                </div>

                <div className="text-right font-mono">
                  <span className="text-xs text-[#00875A] font-bold block tabular-nums">
                    {Math.min(upgradeProgress.active_step || 1, 5)}/5 Steps
                  </span>
                  <span className="text-[10px] text-slate-500">
                    Policy: {upgradeProgress.policy}
                  </span>
                </div>
              </div>

              {/* Progress Steps Flow */}
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-2">
                {[
                  { step: 1, title: language === 'zh' ? 'Etcd 法定仲裁检查' : 'Etcd Quorum Check', desc: 'Pre-flight' },
                  { step: 2, title: language === 'zh' ? 'Cordon & Drain 驱逐' : 'Cordon & Pod Drain', desc: 'Pod Eviction' },
                  { step: 3, title: language === 'zh' ? 'Talos 内核与 K8s 镜像流' : 'Stream Kernel & K8s', desc: 'Talos Pivot' },
                  { step: 4, title: language === 'zh' ? 'Kubelet 启动与 RoCEv2' : 'Kubelet & RoCEv2 Check', desc: 'Fabric Handshake' },
                  { step: 5, title: language === 'zh' ? 'Uncordon 恢复流量' : 'Uncordon Traffic', desc: 'Ready & Healthy' },
                ].map(s => {
                  const isCurrent = upgradeProgress.active_step === s.step;
                  const isDone = upgradeProgress.active_step > s.step;
                  return (
                    <div
                      key={s.step}
                      className={`p-2.5 rounded-xl border text-xs transition ${
                        isCurrent
                          ? 'bg-sky-50 border-[#3B5F82] shadow-2xs text-[#3B5F82]'
                          : isDone
                            ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                            : 'bg-slate-50 border-slate-200 text-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-mono font-bold">STEP 0{s.step}</span>
                        {isDone ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971]" />
                        ) : isCurrent ? (
                          <RotateCw className="w-3.5 h-3.5 text-[#3B5F82] animate-spin" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                        )}
                      </div>
                      <div className="font-semibold text-[11px] truncate">{s.title}</div>
                      <div className="text-[10px] opacity-80">{s.desc}</div>
                    </div>
                  );
                })}
              </div>

              {/* Upgraded nodes summary pill list */}
              {upgradeProgress.target_nodes && upgradeProgress.target_nodes.length > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-600 font-mono">Upgraded Nodes:</span>
                  {upgradeProgress.target_nodes.map((nodeName: string) => (
                    <span
                      key={nodeName}
                      className="px-2 py-0.5 rounded text-[10px] font-mono bg-emerald-50 text-[#00875A] border border-emerald-200 flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3 h-3 text-[#00A971]" />
                      {nodeName} ({upgradeProgress.target_version})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Supported Kubernetes Versions Matrix (v1.33 ~ v1.36) Cards */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Boxes className="w-4 h-4 text-[#00A971]" />
                <h3 className="text-sm font-bold text-slate-900 tracking-wide uppercase font-mono">
                  {language === 'zh' ? '支持的 Kubernetes 版本列表 (点击卡片即可设为目标升级版本)' : 'Supported Kubernetes Versions (Click Card to Select)'}
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {k8sVersions.length} Versions Matrix
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {k8sVersions
                .filter(ver => {
                  if (versionFilterCategory === 'stable') return ver.channel === 'STABLE' || ver.channel === 'LATEST' || ver.channel === 'LTS';
                  if (versionFilterCategory === 'preview') return ver.channel === 'PREVIEW';
                  return true;
                })
                .map(ver => {
                  const isSelected = selectedTargetVersion === ver.version;
                  const isCurrentBaseline = activeCluster?.k8s_version === ver.version;

                  const badgeColor =
                    ver.badge_color === 'purple'
                      ? 'bg-purple-50 text-purple-700 border-purple-200'
                      : ver.badge_color === 'emerald'
                        ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                        : ver.badge_color === 'blue'
                          ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                          : ver.badge_color === 'cyan'
                            ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200';

                  const featuresList = language === 'zh' ? (ver.features_zh || ver.features_en || []) : (ver.features_en || ver.features_zh || []);

                  return (
                    <div
                      key={ver.version}
                      onClick={() => setSelectedTargetVersion(ver.version)}
                      className={`border rounded-xl p-5 transition-all cursor-pointer flex flex-col justify-between relative overflow-hidden bg-white ${
                        isSelected
                          ? 'border-[#00A971] shadow-sm ring-2 ring-[#00A971]/25'
                          : 'border-slate-200 hover:border-slate-300 shadow-2xs'
                      }`}
                    >
                      {/* Top selection indicator */}
                      <div className="flex items-start justify-between gap-3 mb-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-lg font-bold font-mono text-slate-900 tracking-tight">
                              {ver.version}
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${badgeColor}`}>
                              {language === 'zh' ? ver.status_zh : ver.status}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Release: <span className="text-slate-700 font-mono">{ver.release_date}</span>
                          </div>
                        </div>

                        {/* Radio selection check */}
                        <div className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                          isSelected ? 'bg-[#00A971] border-[#00A971] text-white' : 'border-slate-300 bg-slate-50'
                        }`}>
                          {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                        </div>
                      </div>

                      {/* Hardware / Runtime Compatibility Details */}
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-3 space-y-2 text-xs font-mono">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">{t.lblDRAEngine || 'DRA 动态分配:'}</span>
                          <span className="text-[#3B5F82] font-bold truncate max-w-[160px] text-right">{ver.dra_version}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">{t.lblRoCEOptimization || 'RoCEv2 优化:'}</span>
                          <span className="text-[#00875A] font-bold">
                            {ver.roce_optimized ? (language === 'zh' ? '已优化 (200G RDMA)' : 'Optimized (200G RDMA)') : 'Standard TCP'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">{t.lblTalosBase || '最低 Talos:'}</span>
                          <span className="text-slate-800 font-bold">{ver.talos_linux}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">{t.lblContainerRuntime || 'Containerd:'}</span>
                          <span className="text-slate-700">{ver.containerd_version}</span>
                        </div>
                      </div>

                      {/* Feature Highlights */}
                      <div className="space-y-1.5 mb-4">
                        <span className="text-[10px] text-slate-500 font-semibold tracking-wide uppercase block">
                          {t.versionFeaturesTitle || '关键特性与超算优化'}
                        </span>
                        <ul className="space-y-1 text-[11px] text-slate-600">
                          {featuresList.map((feat, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <span className="text-[#00A971] font-bold">›</span>
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      {/* Bottom Quick Apply Action */}
                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                        {isCurrentBaseline ? (
                          <span className="text-xs text-[#00875A] font-mono font-semibold flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971]" />
                            {language === 'zh' ? '当前集群基线版本' : 'Current Baseline'}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-500 font-mono">
                            {ver.recommended_for}
                          </span>
                        )}

                        <button
                          onClick={e => {
                            e.stopPropagation();
                            setSelectedTargetVersion(ver.version);
                            handleApplyVersionToFleet(ver.version);
                          }}
                          disabled={isApplyingVersion}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${
                            isSelected
                              ? 'bg-[#00A971] hover:bg-[#009463] text-white shadow-2xs'
                              : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-300'
                          }`}
                        >
                          <Zap className={`w-3 h-3 ${isSelected ? 'text-emerald-100' : 'text-[#00A971]'}`} />
                          <span>{language === 'zh' ? '立即应用此版本' : 'Apply Version'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Fleet Node Matrix Table (Every Node's Current Version & Quick Apply) */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs space-y-0">
            <div className="bg-slate-50 px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#3B5F82]" />
                <span className="text-xs font-bold font-mono text-slate-900 tracking-wide uppercase">
                  {language === 'zh' ? '物理机节点版本状态明细矩阵 (Fleet Node Version Status)' : 'Fleet Node Version Status Matrix'}
                </span>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {hosts.length} BareMetal Nodes
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">NODE NAME</th>
                    <th className="py-2.5 px-3">ROLE</th>
                    <th className="py-2.5 px-3">CURRENT K8S</th>
                    <th className="py-2.5 px-3">DRA / ROCEV2</th>
                    <th className="py-2.5 px-3">UPGRADE STATUS</th>
                    <th className="py-2.5 px-4 text-right">ACTION</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {hosts.map(h => {
                    const isGpu = h.assigned_role === 'worker-gpu';
                    const isMaster = h.assigned_role === 'control-plane';
                    return (
                      <tr key={h.name} className="hover:bg-slate-50/80 transition">
                        <td className="py-2.5 px-4">
                          <span className="font-bold text-slate-900 block">{h.name}</span>
                          <span className="text-[10px] text-slate-500 font-sans">{h.rack_location}</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-sans font-medium border ${
                            isMaster
                              ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                              : isGpu
                                ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}>
                            {h.assigned_role}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-50 text-[#3B5F82] border border-sky-200">
                            {h.k8s_version || 'v1.31.2'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          {isGpu ? (
                            <span className="text-[#00875A] font-medium">8x H100 (RoCEv2 200G)</span>
                          ) : (
                            <span className="text-slate-500">Standard CPU (100G)</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                            h.upgrade_status === 'HEALTHY_VERIFIED'
                              ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                              : h.upgrade_status && h.upgrade_status !== 'IDLE'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}>
                            {h.upgrade_status || 'IDLE'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            onClick={() => handleApplyVersionToSingleNode(h.name)}
                            disabled={isApplyingVersion}
                            className="px-2.5 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-[#00875A] border border-emerald-200 text-xs font-sans font-medium transition cursor-pointer"
                            title={`Apply ${selectedTargetVersion} to ${h.name}`}
                          >
                            {language === 'zh' ? `应用 ${selectedTargetVersion}` : `Apply ${selectedTargetVersion}`}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- NODE DETAILS & SERIAL-OVER-LAN (SOL) MODAL DRAWER --- */}
      {/* ========================================================================= */}
      {selectedHost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-base font-bold font-mono text-slate-900 flex items-center gap-2">
                    <Eye className="w-4 h-4 text-[#00A971]" />
                    {selectedHost.name}
                  </span>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                    {selectedHost.rack_location}
                  </span>
                  <span className="text-xs text-[#3B5F82] font-medium">
                    ({language === 'zh' ? '节点详情与带外控制台' : 'Node Details & OOB Console'})
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-mono font-bold border ${
                      selectedHost.power_status === 'ON'
                        ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}
                  >
                    {selectedHost.power_status}
                  </span>
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  BMC: <span className="font-mono text-slate-800">{selectedHost.bmc_address}</span>
                </div>
              </div>

              <button
                onClick={() => setSelectedHost(null)}
                className="p-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-500 hover:text-slate-900 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6">
              {/* Sensors Bar */}
              {selectedHost.sensors && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
                    {language === 'zh' ? 'Redfish 带外传感器与健康度遥测' : 'Redfish OOB Sensors Telemetry'}
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono">
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <span className="text-[10px] text-slate-500 block">{t.sensorCpuTemp}</span>
                      <span className="text-lg font-bold text-amber-600 flex items-center gap-1.5 mt-1 tabular-nums">
                        <Flame className="w-4 h-4" />
                        {selectedHost.sensors.cpu_temp_c}°C
                      </span>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <span className="text-[10px] text-slate-500 block">{t.sensorFanSpeed}</span>
                      <span className="text-lg font-bold text-[#3B5F82] flex items-center gap-1.5 mt-1 tabular-nums">
                        <Activity className="w-4 h-4" />
                        {selectedHost.sensors.fan_speed_rpm.toLocaleString()} RPM
                      </span>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <span className="text-[10px] text-slate-500 block">{t.sensorPsuPower}</span>
                      <span className="text-lg font-bold text-amber-700 flex items-center gap-1.5 mt-1 tabular-nums">
                        <Zap className="w-4 h-4" />
                        {selectedHost.sensors.power_watts} W
                      </span>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <span className="text-[10px] text-slate-500 block">{t.sensorSystemHealth}</span>
                      <span className="text-lg font-bold text-[#00875A] flex items-center gap-1.5 mt-1">
                        <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                        {selectedHost.sensors.system_health}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-500 font-mono space-y-1">
                    <div>DIMM Status: {selectedHost.sensors.dimm_status}</div>
                    <div>NVMe Health: {selectedHost.sensors.nvme_smart_health}</div>
                  </div>
                </div>
              )}

              {/* IP Addresses */}
              <div>
                <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
                  {language === 'zh' ? '网络接口与 IP 分配' : 'Network Interfaces & IP Configuration'}
                </h3>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 font-mono text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">BMC Out-of-Band (VLAN 100):</span>
                    <span className="text-slate-900 font-bold">{selectedHost.ip_addresses?.bmc_ip}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">iPXE Provisioning (VLAN 101):</span>
                    <span className="text-[#3B5F82] font-bold">{selectedHost.ip_addresses?.provisioning_ip}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Target Kubernetes Node IP:</span>
                    <span className="text-[#00875A] font-bold">
                      {selectedHost.ip_addresses?.target_ip || 'Unassigned'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Boot MAC:</span>
                    <span className="text-slate-700">{selectedHost.boot_mac_address}</span>
                  </div>
                </div>
              </div>

              {/* Serial-Over-LAN Console (SOL) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <Terminal className="w-4 h-4 text-[#00A971]" />
                    <span>
                      {language === 'zh'
                        ? '重定向裸机串口日志 (Serial-Over-LAN /dev/ttyS0)'
                        : 'Redirected Serial Console (SOL /dev/ttyS0)'}
                    </span>
                  </h3>
                  <span className="text-[10px] text-slate-500 font-mono">Baud: 115200 8N1</span>
                </div>

                <div className="bg-[#14171C] border border-[#232830] rounded-lg p-3 font-mono text-xs text-emerald-400 space-y-1.5 max-h-56 overflow-y-auto">
                  {selectedHost.serial_console_recent?.map((line, i) => (
                    <div key={i} className="leading-relaxed">
                      {line}
                    </div>
                  ))}
                </div>
              </div>
              {/* Real-time Redfish Telemetry Panel (Pure Go Engine) */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Radio className="w-4 h-4 text-[#00A971]" />
                    <span className="text-xs font-bold font-mono text-slate-900">
                      {language === 'zh' ? 'Redfish 深度物理硬件遥测 (Go 控制面直通)' : 'Redfish Deep Hardware Telemetry (Go Direct)'}
                    </span>
                  </div>
                  <button
                    onClick={() => handleFetchHostTelemetry(selectedHost.name)}
                    disabled={fetchingTelemetry}
                    className="px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-[#3B5F82] text-[11px] font-mono flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${fetchingTelemetry ? 'animate-spin' : ''}`} />
                    <span>{fetchingTelemetry ? 'Querying...' : (language === 'zh' ? '探针轮询' : 'Probe')}</span>
                  </button>
                </div>

                {hostTelemetry ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono pt-1">
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <span className="text-[10px] text-slate-500 block">PCIe Link Speed</span>
                      <span className="text-[#3B5F82] font-bold">{hostTelemetry.pcie_link_speed}</span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <span className="text-[10px] text-slate-500 block">PSU Efficiency</span>
                      <span className="text-[#00875A] font-bold">{hostTelemetry.psu_efficiency}</span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <span className="text-[10px] text-slate-500 block">NVLink Bandwidth</span>
                      <span className="text-amber-700 font-bold">{hostTelemetry.nvlink_bandwidth}</span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <span className="text-[10px] text-slate-500 block">RoCEv2 GID</span>
                      <span className="text-slate-800 font-bold text-[10px] truncate block">{hostTelemetry.roce_gid}</span>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 font-mono py-1">
                    {language === 'zh' ? '点击“探针轮询”获取实时 PCIe Gen5、PSU 钛金能效与 NVLink 带宽状态。' : 'Click "Probe" to query live PCIe Gen5, 80 PLUS Titanium PSU, and NVLink bus status.'}
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="bg-slate-50 px-6 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    handlePowerAction(selectedHost.name, selectedHost.power_status === 'ON' ? 'off' : 'on');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-xs text-slate-800 font-medium cursor-pointer"
                >
                  {selectedHost.power_status === 'ON' ? 'Power OFF' : 'Power ON'}
                </button>
                <button
                  onClick={() => handlePowerAction(selectedHost.name, 'reboot')}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-xs text-slate-800 font-medium cursor-pointer"
                >
                  Reboot
                </button>
                <button
                  onClick={() => handleInspectHost(selectedHost.name)}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-xs text-slate-800 font-medium cursor-pointer"
                >
                  Trigger Inspection
                </button>
                <button
                  onClick={() => handleReprovisionHost(selectedHost.name)}
                  disabled={reprovisioningHost}
                  className="px-3 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-[#3B5F82] text-xs font-semibold cursor-pointer"
                >
                  {reprovisioningHost ? 'Provisioning...' : (language === 'zh' ? '🔄 触发带外重镜像' : '🔄 Reprovision Host')}
                </button>
                {selectedHost.provisioning_status === 'ActiveInCluster' && selectedHost.assigned_role !== 'control-plane' && (
                  <button
                    onClick={() => {
                      const name = selectedHost.name;
                      setSelectedHost(null);
                      handleDrainNode(name);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-semibold cursor-pointer"
                  >
                    {t.btnDrainNode}
                  </button>
                )}
              </div>

              <button
                onClick={() => {
                  setSelectedHost(null);
                  setHostTelemetry(null);
                }}
                className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-xs text-white font-semibold cursor-pointer"
              >
                {t.btnClose}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- ELASTIC SCALING MODAL (SCALE UP / SCALE DOWN) --- */}
      {/* ========================================================================= */}
      {showScaleModal && activeCluster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 shadow-2xl relative">
            <button
              onClick={() => setShowScaleModal(false)}
              className="absolute right-4 top-4 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2.5 mb-3">
              <div className="w-9 h-9 rounded-lg bg-[#00A971] flex items-center justify-center text-white">
                <Scale className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 tracking-tight">{t.modalScaleTitle}</h3>
                <p className="text-xs text-slate-500">
                  {language === 'zh'
                    ? '由引导节点 AI Agent 编排裸机 iPXE 镜像装机 (扩容) 或 Cordon & Drain (缩容)'
                    : 'AI Agent orchestrates baremetal iPXE imaging (scale-up) or safe cordon & drain (scale-down)'}
                </p>
              </div>
            </div>

            <form onSubmit={handleScaleCluster} className="space-y-4 mt-5">
              {/* Current cluster scale summary */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono flex items-center justify-between">
                <span className="text-slate-500">{language === 'zh' ? '当前运行规模:' : 'Current Scale:'}</span>
                <span className="text-slate-900 font-bold">
                  {activeCluster?.scale?.control_plane_nodes ?? activeCluster?.control_plane_nodes ?? 3} Masters + {activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7} Workers ({activeCluster?.scale?.gpu_nodes ?? activeCluster?.worker_nodes ?? 7} GPUs)
                </span>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-700">
                    {language === 'zh' ? '目标 Worker 计算节点数' : 'Target Worker Nodes'}
                  </label>
                  <span className="text-xs font-mono font-bold text-[#3B5F82]">{scaleTargetWorkers} Nodes</span>
                </div>
                <input
                  type="range"
                  min="4"
                  max="128"
                  value={scaleTargetWorkers}
                  onChange={e => {
                    const val = Number(e.target.value);
                    setScaleTargetWorkers(val);
                    if (val < scaleTargetGpuNodes) setScaleTargetGpuNodes(val);
                  }}
                  className="w-full accent-[#00A971] cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500 font-mono mt-0.5">
                  <span>Min: 4 Nodes</span>
                  <span>Max: 128 Nodes</span>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-700">
                    {language === 'zh' ? '其中 NVIDIA H100 GPU 节点数' : 'Of which NVIDIA H100 Supernodes'}
                  </label>
                  <span className="text-xs font-mono font-bold text-[#00875A]">
                    {scaleTargetGpuNodes} Nodes ({scaleTargetGpuNodes * 8} GPUs)
                  </span>
                </div>
                <input
                  type="range"
                  min="0"
                  max={Math.min(scaleTargetWorkers, 64)}
                  value={scaleTargetGpuNodes}
                  onChange={e => setScaleTargetGpuNodes(Number(e.target.value))}
                  className="w-full accent-[#00A971] cursor-pointer"
                />
              </div>

              {/* Delta Preview */}
              <div className="p-3 rounded-lg border bg-slate-50 border-slate-200 text-xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-slate-500">{language === 'zh' ? '扩缩容变动:' : 'Scale Delta:'}</span>
                  {scaleTargetWorkers > (activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7) ? (
                    <span className="font-mono font-bold text-[#00875A] flex items-center gap-1">
                      <ArrowUpCircle className="w-3.5 h-3.5" />
                      +{scaleTargetWorkers - (activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7)} Workers (Scale-Up)
                    </span>
                  ) : scaleTargetWorkers < (activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7) ? (
                    <span className="font-mono font-bold text-amber-700 flex items-center gap-1">
                      <ArrowDownCircle className="w-3.5 h-3.5" />
                      -{(activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7) - scaleTargetWorkers} Workers (Scale-Down)
                    </span>
                  ) : (
                    <span className="font-mono text-slate-500">No Scale Change</span>
                  )}
                </div>
                <div className="text-[11px] text-slate-600 mt-2 space-y-1">
                  <div className="font-semibold text-slate-800">
                    {t.scaleFlowTitle}
                  </div>
                  {scaleTargetWorkers >= (activeCluster?.scale?.worker_nodes ?? activeCluster?.worker_nodes ?? 7) ? (
                    <>
                      <div>{t.scaleUpStep1}</div>
                      <div>{t.scaleUpStep2}</div>
                      <div>{t.scaleUpStep3}</div>
                    </>
                  ) : (
                    <>
                      <div>{t.scaleDownStep1}</div>
                      <div>{t.scaleDownStep2}</div>
                      <div>{t.scaleDownStep3}</div>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowScaleModal(false)}
                  className="px-4 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium cursor-pointer"
                >
                  {t.btnCancel}
                </button>
                <button
                  type="submit"
                  disabled={scalingCluster}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer shadow-xs"
                >
                  {scalingCluster ? <RotateCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{scalingCluster ? t.scalingUp : t.btnConfirmScale}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- IN-PLACE ROLLING UPGRADE MODAL --- */}
      {/* ========================================================================= */}
      {showUpgradeModal && activeCluster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 shadow-2xl relative">
            <button
              onClick={() => setShowUpgradeModal(false)}
              className="absolute right-4 top-4 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2.5 mb-3">
              <div className="w-9 h-9 rounded-lg bg-[#3B5F82] flex items-center justify-center text-white">
                <TrendingUp className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 tracking-tight">{t.modalUpgradeTitle}</h3>
                <p className="text-xs text-slate-500">
                  {language === 'zh'
                    ? '由引导节点 AI Agent 编排无中断热升级，保障 stacked etcd 仲裁与 GPU 业务零掉线'
                    : 'AI Agent orchestrates in-place rolling upgrade preserving etcd quorum & GPU workloads'}
                </p>
              </div>
            </div>

            <form onSubmit={handleUpgradeCluster} className="space-y-4 mt-5">
              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? '当前运行版本' : 'Current Version'}
                  </span>
                  <span className="text-base font-bold text-slate-800">{activeCluster.k8s_version}</span>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? '目标升级版本' : 'Target Version'}
                  </span>
                  <select
                    value={upgradeTargetVersion}
                    onChange={e => setUpgradeTargetVersion(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded px-2 py-1 text-xs font-bold text-[#3B5F82] focus:outline-none focus:border-[#00A971] font-mono"
                  >
                    {k8sVersions.map(v => (
                      <option key={v.version} value={v.version}>
                        {v.version} ({language === 'zh' ? v.status_zh : v.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Policy Selector in Modal */}
              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {t.lblUpgradePolicy || '升级策略'}
                  </span>
                  <select
                    value={upgradePolicy}
                    onChange={e => setUpgradePolicy(e.target.value as any)}
                    className="w-full bg-white border border-slate-200 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:border-[#00A971]"
                  >
                    <option value="rolling">Safe Rolling (逐台)</option>
                    <option value="canary">Canary Rollout (金丝雀)</option>
                    <option value="batch">Batch Parallel (并发2台)</option>
                  </select>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex flex-col justify-between">
                  <span className="text-[10px] text-slate-500 block mb-1">
                    {language === 'zh' ? '全矩阵编排' : 'Full Matrix'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowUpgradeModal(false);
                      setActiveSubTab('versions');
                    }}
                    className="text-xs text-[#00875A] hover:underline text-left font-sans font-medium cursor-pointer"
                  >
                    {language === 'zh' ? '打开多版本编排矩阵 ↗' : 'Open Matrix Hub ↗'}
                  </button>
                </div>
              </div>

              {/* Pre-flight Checks */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-2">
                <div className="font-semibold text-slate-800">
                  {language === 'zh' ? 'AI Agent 自动化前置预检 (Pre-Flight Checks):' : 'Pre-Flight Health Checks:'}
                </div>
                <div className="space-y-1 text-[11px] text-slate-600">
                  <div className="flex items-center gap-1.5 text-[#00875A]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>Stacked etcd 3.5.x raft quorum: 3/3 Masters healthy (RTT &lt; 1ms)</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[#00875A]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>Multus v4.1 + Calico v3.28 + OVS-DPDK + Multi-SR-IOV/DPDK CNI compatible with target API server</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[#00875A]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>NVIDIA FabricManager &amp; CUDA 12.4 daemonset validated</span>
                  </div>
                </div>
              </div>

              {/* Rolling Sequence Plan */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] text-slate-600 space-y-1">
                <div className="font-semibold text-slate-800">
                  {t.upgradePlanTitle}
                </div>
                <div>{t.upgradeStep1}</div>
                <div>{t.upgradeStep2}</div>
                <div>{t.upgradeStep3}</div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowUpgradeModal(false)}
                  className="px-4 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium cursor-pointer"
                >
                  {t.btnCancel}
                </button>
                <button
                  type="submit"
                  disabled={upgradingCluster}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer shadow-xs"
                >
                  {upgradingCluster ? <RotateCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{upgradingCluster ? t.upgrading : t.btnConfirmUpgrade}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* --- NEW CLUSTER DEPLOYMENT MODAL --- */}
      {/* ========================================================================= */}
      {showDeployModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl p-6 shadow-2xl relative">
            <button
              onClick={() => setShowDeployModal(false)}
              className="absolute right-4 top-4 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2.5 mb-4">
              <div className="w-9 h-9 rounded-lg bg-[#00A971] flex items-center justify-center text-white">
                <Zap className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 tracking-tight">{t.btnDeployCluster}</h3>
                <p className="text-xs text-slate-500">
                  {t.modalDeployDesc}
                </p>
              </div>
            </div>

            <form onSubmit={handleCreateCluster} className="space-y-4 mt-6">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {language === 'zh' ? '目标集群名称' : 'Target Cluster Name'}
                </label>
                <input
                  type="text"
                  required
                  value={newClusterName}
                  onChange={e => setNewClusterName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? 'Kubernetes 版本' : 'K8s Version'}
                  </label>
                  <select
                    value={newClusterK8sVer}
                    onChange={e => setNewClusterK8sVer(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white font-mono"
                  >
                    {k8sVersions.map(v => (
                      <option key={v.version} value={v.version}>
                        {v.version} ({language === 'zh' ? v.status_zh : v.status})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {language === 'zh' ? '容器网络 CNI' : 'CNI Network Fabric'}
                  </label>
                  <select
                    value={newClusterCNI}
                    onChange={e => setNewClusterCNI(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK">Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK</option>
                    <option value="Multus + Calico + OVS-DPDK">Multus + Calico + OVS-DPDK</option>
                    <option value="Multus + Calico + Dual-SR-IOV (PF0 DPDK + PF1 RoCEv2)">Multus + Calico + Dual-SR-IOV (PF0 DPDK + PF1 RoCEv2)</option>
                    <option value="Calico BGP Overlay">Calico BGP Overlay</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">{t.haControlPlane}</label>
                  <input
                    type="number"
                    min="1"
                    max="5"
                    value={newClusterMasters}
                    onChange={e => setNewClusterMasters(parseInt(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                  <span className="text-[10px] text-slate-500">{t.etcdQuorumHint}</span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">{t.workerComputeNodes}</label>
                  <input
                    type="number"
                    min="1"
                    max="512"
                    value={newClusterWorkers}
                    onChange={e => setNewClusterWorkers(parseInt(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                  <span className="text-[10px] text-slate-500">{t.scaleUpToHint}</span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">GPU Supernodes</label>
                  <input
                    type="number"
                    min="0"
                    max="64"
                    value={newClusterGpuNodes}
                    onChange={e => setNewClusterGpuNodes(parseInt(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-[#00875A] font-mono font-bold focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                  <span className="text-[10px] text-slate-500">8x H100 SXM5 / Node</span>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] text-slate-600 space-y-1">
                <div className="font-semibold text-slate-800">{t.pipelineAutomationDesc}</div>
                <div>{t.pipelineStep1}</div>
                <div>{t.pipelineStep2}</div>
                <div>{t.pipelineStep3}</div>
                <div>{t.pipelineStep4}</div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowDeployModal(false)}
                  className="px-4 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium cursor-pointer"
                >
                  {t.btnCancel}
                </button>
                <button
                  type="submit"
                  disabled={deployingCluster}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer shadow-xs"
                >
                  {deployingCluster ? <RotateCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{deployingCluster ? (language === 'zh' ? '部署流水线执行中...' : 'Deploying Pipeline...') : t.btnConfirmDeploy}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* KubeVirt Deploy 3PP VNF Modal */}
      {showKvDeployModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 shadow-2xl relative space-y-4">
            <button
              type="button"
              onClick={() => setShowKvDeployModal(false)}
              className="absolute right-4 top-4 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#3B5F82] flex items-center justify-center text-white">
                <Monitor className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">部署 3PP VNF VirtualMachine (KubeVirt)</h3>
                <p className="text-xs text-slate-500">基于 CNIS 26 Oct (1.20) 基线 · 模拟编排基线</p>
              </div>
            </div>

            <form onSubmit={(e) => void handleCreateKubeVirtVm(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">VM DNS 名称</label>
                  <input
                    type="text"
                    required
                    value={kvFormName}
                    onChange={(e) => setKvFormName(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">3PP VNF 角色</label>
                  <select
                    value={kvFormRole}
                    onChange={(e) => setKvFormRole(e.target.value as any)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="3PP_UPF">3PP_UPF (5G Core User Plane)</option>
                    <option value="3PP_SBC">3PP_SBC (Session Border Controller)</option>
                    <option value="3PP_NGFW">3PP_NGFW (Virtual Firewall)</option>
                    <option value="3PP_BNG">3PP_BNG (Broadband Gateway)</option>
                    <option value="3PP_IMS">3PP_IMS (Core IMS)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">3PP 供应商</label>
                  <input
                    type="text"
                    value={kvFormVendor}
                    onChange={(e) => setKvFormVendor(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">调度裸金属宿主机 (仅 Pool 1 VM VNF 节点)</label>
                  <select
                    value={kvFormNode}
                    onChange={(e) => setKvFormNode(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    {(() => {
                      const pool1Hosts = hosts.filter((h) => h.node_pool === 'pool1');
                      const list = pool1Hosts.length > 0 ? pool1Hosts : [{ name: 'bmh-compute-worker-01' }, { name: 'bmh-compute-worker-02' }];
                      return list.map((h) => (
                        <option key={h.name} value={h.name}>
                          {h.name} [pool1]
                        </option>
                      ));
                    })()}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">vCPU</label>
                  <input
                    type="number"
                    min={1}
                    max={128}
                    value={kvFormCpu}
                    onChange={(e) => setKvFormCpu(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">内存 (Gi)</label>
                  <input
                    type="number"
                    min={1}
                    max={512}
                    value={kvFormMem}
                    onChange={(e) => setKvFormMem(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">1Gi 大页</label>
                  <input
                    type="number"
                    min={0}
                    max={kvFormMem}
                    value={kvFormHugepages}
                    onChange={(e) => setKvFormHugepages(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">CDI 卷 (Gi)</label>
                  <input
                    type="number"
                    min={10}
                    max={4096}
                    value={kvFormDisk}
                    onChange={(e) => setKvFormDisk(Number(e.target.value))}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">Kube-OVN LogicalSwitch / 子网绑定</label>
                <select
                  value={kvFormOvnSubnet}
                  onChange={(e) => setKvFormOvnSubnet(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                >
                  {(kubeOvnOverview?.subnets || [
                    { name: 'vnf-underlay-vlan200', cidr: '10.250.10.0/24', network_type: 'vlan' },
                    { name: 'vnf-sec-geneve-vpc', cidr: '10.251.20.0/24', network_type: 'geneve' },
                    { name: 'ovn-default', cidr: '10.16.0.0/16', network_type: 'geneve' },
                  ]).map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name} ({s.cidr} · {s.network_type})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={kvFormOvsDpdk} onChange={(e) => setKvFormOvsDpdk(e.target.checked)} className="accent-[#00A971]" />
                  <span>绑定 Multus OVS-DPDK (VLAN 200)</span>
                </label>
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={kvFormSriov} onChange={(e) => setKvFormSriov(e.target.checked)} className="accent-[#00A971]" />
                  <span>绑定 Mellanox SR-IOV VF (VLAN 201)</span>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowKvDeployModal(false)}
                  className="px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={kvBusyVm === '__creating__'}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer"
                >
                  {kvBusyVm === '__creating__' ? '创建中...' : '确认部署 VNF VM'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Structured KubeVirt VirtualMachine CRD Spec Modal (No <pre> Code Wall) */}
      {kvYamlModal && (() => {
        const matchedVm = kubevirtOverview?.vms?.find((v) => v.name === kvYamlModal.name);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
            <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-5 shadow-xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <div className="text-sm font-bold text-slate-900 font-mono">
                    KubeVirt VirtualMachine CRD 规格 · {kvYamlModal.name}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    apiVersion: kubevirt.io/v1 · 3PP VNF Pool 1 强隔离工作负载
                  </div>
                </div>
                <button type="button" onClick={() => setKvYamlModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] text-slate-500">计算配额 &amp; CPU Pinning</div>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {matchedVm ? `${matchedVm.cpu_cores} vCPU (Dedicated) · ${matchedVm.memory_gi}Gi` : 'Dedicated vCPU + HugePages'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] text-slate-500">1Gi HugePages &amp; 宿主机绑定</div>
                  <div className="font-mono font-semibold text-[#3B5F82] mt-0.5">
                    {matchedVm ? `${matchedVm.hugepages_1gi}Gi HP · ${matchedVm.node_name}` : 'Pool 1 Bare-Metal Host'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] text-slate-500">Kube-OVN &amp; DPDK / SR-IOV 绑定</div>
                  <div className="font-mono text-[#00875A] mt-0.5">
                    {matchedVm ? `${matchedVm.kube_ovn_subnet || 'vnf-underlay'} · ${matchedVm.nic_bindings.map((n) => `${n.name} (${n.interface_model.toUpperCase()})`).join(', ')}` : 'Multus OVS-DPDK + SR-IOV'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] text-slate-500">CDI DataVolume 存储卷</div>
                  <div className="font-mono text-amber-700 mt-0.5">
                    {matchedVm ? `${matchedVm.disk_gi}Gi (${matchedVm.data_volume})` : 'CDI Rook-Ceph RBD Volume'}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleDownloadTextFile(`${kvYamlModal.name}-vm.yaml`, kvYamlModal.yaml)}
                  className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 VM 清单</span>
                </button>
                <button
                  type="button"
                  onClick={() => setKvYamlModal(null)}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
