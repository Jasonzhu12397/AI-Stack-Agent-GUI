/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SUPPORTED_K8S_VERSIONS,
  type SupportedK8sVersion,
} from '../contracts/metal3Versions';
export { SUPPORTED_K8S_VERSIONS, type SupportedK8sVersion };
import {
  isRedfishLiveMode,
  redfishInspect,
  redfishSetPower,
} from './redfishBmc';
import {
  OsDistributionId,
  OsProfileId,
  validateBootTimeNoCloudConfig,
} from './targetOsFactory';

export type PowerStatus = 'ON' | 'OFF' | 'REBOOTING' | 'PXE_BOOTING' | 'UNKNOWN';

export type ProvisioningStatus =
  | 'Registering'
  | 'Inspecting'
  | 'Available'
  | 'Preparing'
  | 'Provisioning'
  | 'Provisioned'
  | 'ReadyForCluster'
  | 'ActiveInCluster'
  | 'Deprovisioning'
  | 'Error'
  | 'Degraded'
  | 'Provisioning Failed';

export interface HostAlertRemediationStep {
  step: number;
  phase: string;
  tool: string;
  result: 'PASS' | 'WARN';
  detail: string;
  detail_zh: string;
}

export interface HostAlertRemediationReport {
  agent_id: string;
  agent_version: string;
  strategy: string;
  root_cause: string;
  root_cause_zh: string;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  restored_status: ProvisioningStatus;
  verification_passed: boolean;
  actions_taken: string[];
  steps: HostAlertRemediationStep[];
}

export interface HostAlert {
  id: string;
  host_name: string;
  severity: 'CRITICAL' | 'WARNING';
  status: 'ACTIVE' | 'RESOLVING' | 'RESOLVED';
  rule: 'PROVISIONING_FAILED' | 'NODE_DEGRADED' | 'BMC_UNREACHABLE' | 'THERMAL_CRITICAL' | 'NVME_SMART_DEGRADED';
  title: string;
  title_en: string;
  message: string;
  message_en: string;
  error_code: string;
  previous_provisioning_status?: ProvisioningStatus;
  previous_power_status?: PowerStatus;
  diagnostics: {
    phase: string;
    bmc_ip?: string;
    temperature_c?: number;
    error_detail: string;
    suggested_remediation: string;
  };
  detected_at: string;
  resolved_at?: string;
  dispatched_channels: string[];
  remediation_report?: HostAlertRemediationReport;
}

export type TargetClusterStatus =
  | 'DRAFT'
  | 'DISCOVERING_HARDWARE'
  | 'PROVISIONING_OS'
  | 'INIT_CONTROL_PLANE'
  | 'JOINING_WORKERS'
  | 'CONFIGURING_GPU_ROCE'
  | 'PIVOTING'
  | 'HEALTHY_OPERATIONAL'
  | 'CREATING'
  | 'LAB_BASELINE'
  | 'READY'
  | 'SCALING_UP'
  | 'SCALING_DOWN'
  | 'UPGRADING_VERSION'
  | 'FAILED';

export interface EphNodeComponent {
  name: string;
  category: 'K8S_CORE' | 'IRONIC_STACK' | 'METAL3_OPERATOR' | 'AI_AGENT_DAEMON';
  status: 'Running' | 'Degraded' | 'Stopped';
  version: string;
  details: string;
}

export interface EphAgentTelemetry {
  name: string;
  version: string;
  status: 'ACTIVE_AUTONOMOUS' | 'DISPATCHING_JOB' | 'IDLE';
  uptime_seconds: number;
  last_heartbeat: string;
  mtls_state: 'TLS_AES_256_GCM_SHA384_VERIFIED' | 'CONNECTED';
  cpu_usage_percent: number;
  memory_used_mb: number;
  memory_total_mb: number;
  autonomous_decisions_count: number;
  active_reconciliations: string[];
  last_action?: string;
}

export interface EphemeralBootstrapNode {
  id: string;
  name: string;
  role: 'SINGLE_NODE_BOOTSTRAP_K8S';
  k8s_version: string;
  status: 'ONLINE' | 'PROVISIONING_FLEET' | 'PIVOTING' | 'STANDBY_POST_PIVOT';
  ip_address: string;
  host_specs: {
    cpu: string;
    memory_gb: number;
    storage: string;
    os: string;
  };
  networks: {
    pxe_provisioning_cidr: string;
    bmc_oob_cidr: string;
    control_plane_uplink: string;
  };
  components: EphNodeComponent[];
  agent_daemon: {
    name: string;
    version: string;
    status: 'ACTIVE_AUTONOMOUS' | 'DISPATCHING_JOB' | 'IDLE';
    last_heartbeat: string;
    connected_to_control_plane: boolean;
    active_job_id: string | null;
    autonomous_capabilities: string[];
  };
  eph_live_os?: {
    os_name: string;
    version: string;
    boot_mode: string;
    root_fs: string;
    ram_tmpfs_total_gb: number;
    ram_tmpfs_used_mb: number;
    disk_write_bytes: number;
    ai_agent_pod_mode: string;
    pod_volume_medium: string;
    image_pull_policy: string;
    offline_repo_path: string;
    git_clone_required: boolean;
  };
}

export interface BareMetalHostHardware {
  vendor: string;
  model: string;
  cpu: string;
  cores: number;
  ram_gb: number;
  nvme_tb: number;
  gpus: string;
  nics: string;
}

export interface BareMetalHostSensors {
  cpu_temp_c: number;
  fan_speed_rpm: number;
  power_watts: number;
  system_health: 'OK' | 'WARNING' | 'CRITICAL';
  dimm_status: string;
  nvme_smart_health: string;
}

export interface BareMetalHostIpAddresses {
  bmc_ip: string;
  provisioning_ip: string;
  target_ip: string;
}

export const SUPPORTED_KUBERNETES_VERSIONS = ['v1.33.2', 'v1.34.1', 'v1.35.0', 'v1.36.0'] as const;

function parseK8sSemver(version: string): [number, number, number] {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Invalid Kubernetes version format '${version}'`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareK8sSemver(a: string, b: string): number {
  const [majA, minA, patA] = parseK8sSemver(a);
  const [majB, minB, patB] = parseK8sSemver(b);
  if (majA !== majB) return majA - majB;
  if (minA !== minB) return minA - minB;
  return patA - patB;
}

export type BareMetalNodePool = 'control-plane' | 'pool1' | 'pool2' | 'unassigned';

export interface BareMetalHost {
  name: string;
  rack_location: string;
  bmc_address: string;
  bmc_protocol: 'Redfish' | 'IPMI' | 'iDRAC-Redfish' | 'iLO5-Redfish';
  boot_mac_address: string;
  power_status: PowerStatus;
  provisioning_status: ProvisioningStatus;
  hardware: BareMetalHostHardware;
  assigned_role: 'control-plane' | 'worker-gpu' | 'worker-compute' | 'unassigned';
  node_pool?: BareMetalNodePool;
  target_cluster_id: string | null;
  boot_image: string;
  k8s_version?: string;
  upgrade_status?: 'IDLE' | 'CORDONED' | 'DRAINING' | 'PIVOTING_BINARY' | 'HEALTHY_VERIFIED';
  last_inspection_at: string;
  provisioning_progress_percent: number;
  error_message?: string;
  ip_addresses: BareMetalHostIpAddresses;
  sensors: BareMetalHostSensors;
  serial_console_recent: string[];
  lifecycle_state?: string;
  ironic_node_uuid?: string;
  ironic_driver?: string;
  ironic_provision_state?: string;
}

export interface TargetClusterStage {
  id: string;
  name: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'BLOCKED' | 'SIMULATED';
  description: string;
}

export type SiteNetworkPlaneKey =
  | 'bmc_oob'
  | 'pxe_provisioning'
  | 'k8s_init'
  | 'external_data'
  | 'ovs_dpdk'
  | 'roce_v2'
  | 'rook_ceph_external'
  | 'rook_ceph_init';

export interface NetworkPlaneLLD {
  id: SiteNetworkPlaneKey;
  enabled?: boolean;
  service_interface?: string;
  name: string;
  name_zh: string;
  vlan_id: number;
  cidr: string;
  gateway: string;
  mtu: number;
  interfaces: string[];
  pci_addresses?: string[];
  driver_binding?: 'kernel' | 'vfio-pci' | 'mlx5_core';
  rdma?: { transport: 'RoCEv2'; gid_index: number; pfc_enabled: boolean; pfc_priority: number; ecn_enabled: boolean };
  ovs_dpdk?: {
    bridge_name: string;
    hugepages_1g: number;
    cpu_cores: string;
    vlan_id?: number;
    mtu?: number;
  };
  bandwidth?: string;
  purpose?: string;
  purpose_zh?: string;
}

export interface SiteNetworkLLD {
  mode: 'SITE_LLD' | 'SYSTEM_DEFAULT';
  site_name: string;
  lld_version: string;
  imported_format: 'JSON' | 'CSV' | 'YAML' | 'FORM' | 'DEFAULT';
  imported_at: string;
  pod_cidr: string;
  service_cidr: string;
  dns_servers: string[];
  ntp_servers: string[];
  sriov_vlan_id: number;
  planes: Record<SiteNetworkPlaneKey, NetworkPlaneLLD>;
}

export interface TargetCluster {
  id: string;
  name: string;
  k8s_version: string;
  version?: string;
  boot_image?: string;
  control_plane_nodes?: number;
  worker_nodes?: number;
  cni:
    | 'Multus + Calico + Kube-OVN + OVS-DPDK + Multi-SR-IOV/DPDK'
    | 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK'
    | 'Multus + Calico + OVS-DPDK'
    | 'Calico BGP'
    | string;
  gpu_operator: string;
  scale: {
    control_plane_nodes: number;
    worker_nodes: number;
    gpu_nodes: number;
    total_nodes: number;
  };
  status: TargetClusterStatus;
  progress_percent: number;
  current_stage: string;
  error?: string;
  image_url?: string;
  selected_hosts?: string[];
  started_at?: string;
  completed_at?: string | null;
  stages: TargetClusterStage[];
  network_design?: {
    mode: 'SITE_LLD' | 'SYSTEM_DEFAULT';
    site_name: string;
    lld_version: string;
    pod_cidr: string;
    service_cidr: string;
    sriov_vlan_id: number;
    planes: Record<SiteNetworkPlaneKey, NetworkPlaneLLD>;
    applied_at: string;
  };
  api_endpoint: string;
  created_at: string;
  updated_at: string;
}

export type LogStreamType = 'agent' | 'k8s-install' | 'ironic-redirect';

export interface Metal3LogEvent {
  id: string;
  timestamp: string;
  stream: LogStreamType;
  source:
    | 'eph-agent'
    | 'ironic-conductor'
    | 'ironic-api'
    | 'bmo'
    | 'capi-metal3'
    | 'redfish-bmc'
    | 'k8s-kubeadm'
    | 'calico-multus-cni'
    | 'nvidia-operator'
    | 'sol-console'
    | 'image-center';
  message: string;
  level: 'info' | 'warn' | 'success' | 'error';
  target_host?: string;
  raw_output?: string;
}

export interface KubeVirtComponentHealth {
  name: string;
  namespace: 'kubevirt' | 'cdi';
  status: 'Running' | 'Degraded';
  ready_replicas: string;
  version: string;
  role: string;
}

export interface KubeVirtPlatformStatus {
  kubevirt_version: string;
  cdi_version: string;
  release_milestone: string;
  simulation_baseline: true;
  emulation_fallback: boolean;
  hardware_virtualization: string;
  components: KubeVirtComponentHealth[];
}

export interface KubeVirtNicBinding {
  name: string;
  network: string;
  interface_model: 'virtio' | 'sriov' | 'ovs-dpdk';
  multus_nad: string;
  vlan_id?: number;
  mtu: number;
  ip_address?: string;
}

export interface KubeVirtVirtualMachine {
  name: string;
  namespace: string;
  vnf_vendor: string;
  vnf_role: '3PP_UPF' | '3PP_SBC' | '3PP_NGFW' | '3PP_BNG' | '3PP_IMS';
  node_pool: 'pool1';
  status: 'Running' | 'Stopped' | 'Migrating' | 'Provisioning';
  run_strategy: 'Always' | 'Halted';
  node_name: string;
  cpu_cores: number;
  cpu_pinning: boolean;
  memory_gi: number;
  hugepages_1gi: number;
  disk_gi: number;
  data_volume: string;
  pvc_name?: string;
  cloud_init_secret?: string;
  os_profile?: OsProfileId;
  os_distro?: OsDistributionId;
  eph_identity_isolated?: true;
  boot_config?: {
    instance_id: string;
    hostname: string;
    ip_cidr: string;
    dns_server: string;
    ntp_server: string;
    node_role: 'vnf-workload' | 'target-worker' | 'target-control-plane';
    userdata?: string;
    networkdata?: string;
  };
  postflight_health?: {
    checked_at: string;
    guest_agent_ready: boolean;
    pvc_bound: boolean;
    nic_link_up: boolean;
    containerd_active: boolean;
    kubelet_ready: boolean;
    chrony_synced: boolean;
    k8s_node_ready: boolean;
    eph_secret_clean: boolean;
  };
  vm_image_id?: string;
  vm_image_uri?: string;
  storage_class?: 'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none';
  live_migration_ready: boolean;
  kube_ovn_subnet?: string;
  nic_bindings: KubeVirtNicBinding[];
  created_at: string;
  updated_at: string;
}

export interface KubeVirtOverview {
  simulation_baseline: true;
  platform: KubeVirtPlatformStatus;
  vms: KubeVirtVirtualMachine[];
  summary: {
    total_vms: number;
    running_vms: number;
    stopped_vms: number;
    allocated_vcpus: number;
    allocated_memory_gi: number;
    allocated_hugepages_1gi: number;
    sriov_vf_count: number;
    target_node_pool: 'pool1';
  };
}

export interface NodePoolProfile {
  id: 'pool1' | 'pool2';
  name: string;
  name_zh: string;
  workload_type: 'VM_VNF' | 'CNF_POD';
  node_selector: string;
  taint: string;
  cni_bindings: string[];
  storage_binding: string;
  runtime_isolation: string;
  chronyd_upstream: string;
  assigned_hosts: Array<{
    name: string;
    assigned_role: BareMetalHost['assigned_role'];
    provisioning_status: ProvisioningStatus;
    cpu: string;
    ram_gb: number;
    k8s_init_ip: string;
  }>;
  workload_count: number;
}

export interface NodePoolsOverview {
  simulation_baseline: true;
  pools: NodePoolProfile[];
  control_plane_hosts: Array<{
    name: string;
    provisioning_status: ProvisioningStatus;
    k8s_init_ip: string;
    chronyd_upstream: string;
  }>;
  summary: {
    pool1_hosts: number;
    pool2_hosts: number;
    control_plane_hosts: number;
    pool1_vm_vnfs: number;
    pool2_cnf_pods: number;
  };
}

export interface CnfPodWorkload {
  name: string;
  namespace: string;
  cnf_vendor: string;
  cnf_role: '5GC_AMF' | '5GC_SMF' | '5GC_UPF' | 'AI_RAN_DU' | 'CORE_IMS_CNF';
  node_pool: 'pool2';
  node_name: string;
  replicas: number;
  ready_replicas: number;
  status: 'Running' | 'ScaledDown' | 'Restarting';
  cpu_cores: number;
  memory_gi: number;
  hugepages_1gi: number;
  kube_ovn_subnet: string;
  multus_nads: string[];
  pod_image_id?: string;
  image_uri?: string;
  image_pull_policy?: 'Never' | 'IfNotPresent';
  rook_ceph_pvc?: {
    claim_name: string;
    storage_class: 'rook-ceph-rbd-external' | 'rook-cephfs-external';
    size_gi: number;
    access_network: string;
  };
  created_at: string;
  updated_at: string;
}

export interface CnfPodOverview {
  simulation_baseline: true;
  pods: CnfPodWorkload[];
  summary: {
    total_cnfs: number;
    running_cnfs: number;
    total_replicas: number;
    allocated_cpu_cores: number;
    allocated_memory_gi: number;
    rook_ceph_pvcs: number;
    target_node_pool: 'pool2';
  };
}

export interface AirgapChronydCephTopology {
  simulation_baseline: true;
  ai_agent_pods: Array<{
    agent_id: 'eph-agent' | 'target-agent';
    display_name: string;
    kind: 'Pod';
    pod_name: string;
    namespace: string;
    placement_node: string;
    os_environment: string;
    image: string;
    image_pull_policy: string;
    volume_mode: string;
    ai_runtime_role: string;
    status: 'Running';
    capabilities: string[];
  }>;
  airgap_capi: {
    github_access_allowed: false;
    zero_github_policy: string;
    blocked_domains: string[];
    local_clusterctl_config: string;
    local_offline_repo: string;
    local_oci_registry: string;
    providers: Array<{
      name: string;
      type: 'Core' | 'Bootstrap' | 'ControlPlane' | 'Infrastructure' | 'AddOn';
      version: string;
      local_source: string;
      image_mirror: string;
      github_fetch_disabled: true;
    }>;
  };
  prebaked_os_images: Array<{
    id: string;
    target_role: 'eph-node' | 'control-plane' | 'pool1-vm-vnf' | 'pool2-cnf-pod';
    os_name: string;
    kernel: string;
    prebaked_binaries: string[];
    runtime_download_required: false;
    sha256: string;
  }>;
  cluster_api_os_targets?: Array<{
    os_target: 'eph-node-os' | 'target-node-os';
    display_name: string;
    clusterctl_action: string;
    clusterctl_config: string;
    local_provider_repo: string;
    prebaked_kubeadm: string;
    prebaked_kubelet: string;
    prebaked_clusterctl: string;
    agent_pod: string;
    offline_verified: true;
  }>;
  chronyd_topology: {
    every_node_chronyd_enforced: true;
    ironic_k8s_init_ip: string;
    external_upstream_ntps: string[];
    rules: Array<{
      node_group: 'eph-node' | 'control-plane' | 'pool1-worker' | 'pool2-worker';
      os_type: string;
      chronyd_status: 'Synced & Active';
      sync_mode: 'UPSTREAM_EXTERNAL_NTP' | 'IRONIC_K8S_INIT_IP';
      upstream_servers: string[];
      network_plane: string;
      serves_workers: boolean;
      allow_cidr?: string;
      chrony_conf_snippet: string;
    }>;
  };
  network_planes: Array<{
    id: 'k8s-init' | 'external-data' | 'rook-ceph-init' | 'rook-ceph-external';
    name: string;
    name_zh: string;
    cidr: string;
    vlan_id: number;
    mtu: number;
    interface_binding: string;
    ceph_network_key?: 'cluster_network' | 'public_network';
    serves_pools: string[];
    purpose: string;
  }>;
}

export interface KubeOvnComponentHealth {
  name: string;
  namespace: 'kube-system';
  status: 'Running' | 'Degraded';
  ready_replicas: string;
  version: string;
  role: string;
}

export interface KubeOvnVpc {
  name: string;
  enable_external: boolean;
  enable_bfd: boolean;
  namespaces: string[];
  subnets: string[];
  status: 'Active' | 'Pending';
  static_routes_count: number;
}

export interface KubeOvnSubnet {
  name: string;
  vpc: string;
  protocol: 'IPv4' | 'IPv6' | 'Dual';
  cidr: string;
  gateway: string;
  network_type: 'geneve' | 'vlan';
  vlan_id?: number;
  provider: string;
  nat_outgoing: boolean;
  u2o_interconnection: boolean;
  enable_ecmp: boolean;
  namespaces: string[];
  used_ips: number;
  available_ips: number;
  status: 'Active' | 'Warning';
  created_at: string;
}

export interface KubeOvnOverview {
  simulation_baseline: true;
  version: string;
  ovn_version: string;
  ovs_version: string;
  default_network_type: string;
  components: KubeOvnComponentHealth[];
  vpcs: KubeOvnVpc[];
  subnets: KubeOvnSubnet[];
  summary: {
    total_vpcs: number;
    total_subnets: number;
    underlay_vlan_subnets: number;
    overlay_geneve_subnets: number;
    allocated_pod_vnf_ips: number;
  };
}

export interface CniFleetPluginState {
  plugin: string;
  interface: string;
  phase: 'READY' | 'RECONCILING' | 'DRIFTED' | 'DEGRADED' | 'PENDING';
  drifted: boolean;
  message: string;
}

export interface CniFleetHostState {
  host_name: string;
  role: string;
  overall_phase: 'READY' | 'RECONCILING' | 'DRIFTED' | 'DEGRADED' | 'PENDING';
  interfaces: string[];
  plugins: Record<string, CniFleetPluginState>;
}

export interface CniFleetSnapshot {
  simulation_baseline: true;
  desired_generation: number;
  reconcile_cycles: number;
  loop_running: boolean;
  overall_status: 'CONVERGED' | 'DRIFT_DETECTED';
  total_hosts: number;
  converged_hosts: number;
  degraded_hosts: number;
  reconciling_hosts: number;
  hosts: CniFleetHostState[];
  rendered_artifacts: Record<string, string>;
}

export type ManagedImageCategory = 'K8S_NODE_OS' | 'POD_CONTAINER' | 'VM_DISK';

export interface ManagedImageBuildRecipe {
  kind?: 'OS_FACTORY' | 'POD_OCI';
  builder?: 'buildah-airgap' | 'os-image-factory' | 'manual-offline-import';
  base_image?: string;
  packages?: string[];
  ports?: number[];
  entrypoint?: string;
  dockerfile_path?: string;
  dockerfile_content?: string;
  build_command?: string;
  containerfile?: string;
  buildah_script?: string;
  build_logs?: string[];
  build_job_id?: string;
  built_at?: string;
}

export interface ManagedImageEntry {
  id: string;
  name: string;
  category: ManagedImageCategory;
  format: 'qcow2' | 'iso' | 'raw' | 'initramfs' | 'oci-tar';
  version: string;
  arch: 'amd64' | 'arm64';
  size_display: string;
  size_bytes: number;
  sha256: string;
  source_uri: string;
  target_pool: 'control-plane' | 'pool1' | 'pool2' | 'eph-bootstrap' | 'all-nodes';
  image_pull_policy: 'Never' | 'LocalCache' | 'CDIDataVolume';
  build_policy: string;
  k8s_version?: string;
  prebaked_binaries?: string[];
  storage_class?: 'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none';
  cdi_datavolume_template?: string;
  hugepages_required?: boolean;
  preheated_nodes: number;
  total_target_nodes: number;
  sync_progress_percent: number;
  checksum_verified: boolean;
  protected: boolean;
  status: 'Verified' | 'Preheated' | 'Ready' | 'Syncing';
  updated_at: string;
  build_recipe?: ManagedImageBuildRecipe;
}

export interface ManagedImageRegistryOverview {
  simulation_baseline: true;
  local_oci_registry: string;
  ironic_http_root: string;
  cdi_storage_class: string;
  github_access_allowed: false;
  summary: {
    total_images: number;
    k8s_node_os_count: number;
    pod_container_count: number;
    vm_disk_count: number;
    verified_count: number;
    preheated_ratio_percent: number;
  };
  items: ManagedImageEntry[];
}

export function createDefaultSiteNetworkLLD(): SiteNetworkLLD {
  return {
    mode: 'SYSTEM_DEFAULT',
    site_name: 'system-default-baseline',
    lld_version: 'v1.0-default',
    imported_format: 'DEFAULT',
    imported_at: new Date().toISOString(),
    pod_cidr: '10.244.0.0/16',
    service_cidr: '10.96.0.0/12',
    dns_servers: ['10.240.10.20', '10.240.10.21'],
    ntp_servers: ['10.240.10.20', 'ntp1.upstream.corp'],
    sriov_vlan_id: 201,
    planes: {
      bmc_oob: {
        id: 'bmc_oob',
        name: 'BMC Out-of-Band Management Network',
        name_zh: 'BMC 带外管理网络 (Redfish / IPMI)',
        vlan_id: 100,
        cidr: '192.168.100.0/24',
        gateway: '192.168.100.1',
        mtu: 1500,
        interfaces: ['bmc-oob', 'idrac0'],
        bandwidth: '1Gbps OOB Dedicated',
        purpose: 'Redfish / IPMI chassis power control, SOL console & hardware inventory discovery',
        purpose_zh: 'Redfish / IPMI 带外电源控制、SOL 串口与硬件巡检通道',
      },
      pxe_provisioning: {
        id: 'pxe_provisioning',
        name: 'Ironic PXE / VirtualMedia Provisioning Network',
        name_zh: 'Ironic PXE / 装机引导网络',
        vlan_id: 101,
        cidr: '172.22.0.0/24',
        gateway: '172.22.0.1',
        mtu: 1500,
        interfaces: ['bond-control'],
        bandwidth: '10Gbps Provisioning',
        purpose: 'iPXE DHCP/TFTP/HTTP image streaming over the bond-control link with pxe-br bridge; IPA introspection bootstrap',
        purpose_zh: '在 bond-control 链路上通过 pxe-br 网桥承载 iPXE DHCP/TFTP 与 HTTP 镜像流式装机',
      },
      k8s_init: {
        id: 'k8s_init',
        name: 'Control-Plane & K8s Init Management Network',
        name_zh: 'K8s Init 控制面与集群初始化专网',
        vlan_id: 102,
        cidr: '10.240.10.0/24',
        gateway: '10.240.10.1',
        mtu: 1500,
        interfaces: ['bond0.102'],
        bandwidth: '2x 10Gbps Bonded',
        purpose: 'Cluster API, Kube-Apiserver, etcd Raft heartbeats & chronyd NTP hierarchy',
        purpose_zh: '承载 kube-apiserver、etcd 仲裁、Cluster API Pivot 与节点 chronyd NTP 同步',
      },
      external_data: { enabled: true, id: 'external_data', name: 'External Workload Data Network', name_zh: '普通业务数据平面', vlan_id: 200, cidr: '10.250.0.0/16', gateway: '10.250.0.1', mtu: 9000, interfaces: ['ens1f0', 'ens1f1'], driver_binding: 'kernel', bandwidth: 'Dedicated workload data uplink', purpose: 'Regular workload, service and tenant data traffic; separate from OVS-DPDK and RDMA fabrics', purpose_zh: '承载普通业务、服务和租户数据流量，与 OVS-DPDK、RoCEv2 专网使用独立物理网卡' },
      ovs_dpdk: { enabled: false, service_interface: 'bond-data', id: 'ovs_dpdk', name: 'OVS-DPDK Userspace Switching Fabric', name_zh: 'OVS-DPDK 用户态高速交换平面', vlan_id: 202, cidr: '', gateway: '', mtu: 9000, interfaces: [], pci_addresses: [], driver_binding: 'vfio-pci', ovs_dpdk: { bridge_name: 'br-dpdk', hugepages_1g: 4, cpu_cores: '2-5', vlan_id: 202, mtu: 9000 }, bandwidth: 'Dedicated DPDK NIC ports', purpose: 'Dedicated NICs bound to vfio-pci for OVS-DPDK userspace datapath; not shared with kernel or RDMA ports', purpose_zh: '独立网卡绑定 vfio-pci，由 OVS-DPDK 用户态转发使用，不与普通业务网或 RoCE 网卡复用' },
      roce_v2: { enabled: false, id: 'roce_v2', name: 'RoCEv2 RDMA High-Speed Fabric', name_zh: 'RoCEv2 RDMA GPU 高速专网', vlan_id: 203, cidr: '10.253.0.0/24', gateway: '10.253.0.1', mtu: 9000, interfaces: [], pci_addresses: [], driver_binding: 'mlx5_core', rdma: { transport: 'RoCEv2', gid_index: 3, pfc_enabled: true, pfc_priority: 3, ecn_enabled: true }, bandwidth: 'Dedicated lossless RDMA fabric', purpose: 'Dedicated mlx5 RDMA ports for GPU Direct and east-west RoCEv2 traffic with PFC/ECN', purpose_zh: '独立 mlx5 RDMA 网卡承载 GPU Direct 与 RoCEv2 东西向流量，配置 PFC/ECN' },
      rook_ceph_external: {
        id: 'rook_ceph_external',
        name: 'Rook-Ceph Storage External (Public / CSI) Network',
        name_zh: 'Rook-Ceph 存储 External 客户端专网',
        vlan_id: 300,
        cidr: '10.241.10.0/24',
        gateway: '10.241.10.1',
        mtu: 9000,
        interfaces: ['ens2f0'],
        bandwidth: '100Gbps Storage Public',
        purpose: 'Rook-Ceph Mon/Mgr/CSI client network serving Pool 1 CDI VMs & Pool 2 CNF PVCs',
        purpose_zh: '供 Pool 1 KubeVirt CDI DataVolume 与 Pool 2 CNF Pod 挂载 Rook-Ceph RBD/CephFS',
      },
      rook_ceph_init: {
        id: 'rook_ceph_init',
        name: 'Rook-Ceph Storage Init (OSD Replication) Network',
        name_zh: 'Rook-Ceph 存储 Init 内部副本复制专网',
        vlan_id: 301,
        cidr: '10.242.20.0/24',
        gateway: '10.242.20.1',
        mtu: 9000,
        interfaces: ['ens3f0'],
        bandwidth: '100Gbps Storage Cluster',
        purpose: 'Dedicated Rook-Ceph OSD replication, heartbeat & recovery cluster_network',
        purpose_zh: '严格隔离的 Rook-Ceph OSD 副本复制与心跳集群后端存储网络',
      },
    },
  };
}

function parseIpv4CidrRange(cidr: string): { start: number; end: number } | null {
  const m = String(cidr || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const prefix = Number(m[5]);
  if (octets.some((o) => o < 0 || o > 255) || prefix < 8 || prefix > 30) return null;
  const ipInt = (((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const start = (ipInt & mask) >>> 0;
  const size = Math.pow(2, 32 - prefix);
  return { start, end: start + size - 1 };
}

function isValidIpv4(ip: string): boolean {
  const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  return [m[1], m[2], m[3], m[4]].every((x) => {
    const n = Number(x);
    return n >= 0 && n <= 255;
  });
}

export function parseRawSiteNetworkLld(rawContent: string, formatHint?: string): any {
  const text = String(rawContent || '').trim();
  if (!text) {
    throw new Error('Site Network LLD content is empty.');
  }
  const fmt = (formatHint || 'auto').toLowerCase();
  if (fmt === 'json' || (fmt === 'auto' && text.startsWith('{'))) {
    return JSON.parse(text);
  }

  // Parse CSV or YAML-like plane lines:
  // CSV format: plane_id,vlan_id,cidr,gateway,mtu,interfaces
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const parsed: any = { planes: {} };

  if (lines.some((l) => l.includes(','))) {
    for (const line of lines) {
      const cols = line.split(',').map((c) => c.trim());
      if (cols[0].toLowerCase() === 'plane_id' || cols[0].toLowerCase() === 'plane') continue;
      if (cols[0].toLowerCase() === 'site_name') {
        parsed.site_name = cols[1];
        continue;
      }
      if (cols[0].toLowerCase() === 'pod_cidr') {
        parsed.pod_cidr = cols[1];
        continue;
      }
      if (cols[0].toLowerCase() === 'service_cidr') {
        parsed.service_cidr = cols[1];
        continue;
      }
      const planeKey = cols[0] as SiteNetworkPlaneKey;
      if (['bmc_oob', 'pxe_provisioning', 'k8s_init', 'external_data', 'ovs_dpdk', 'roce_v2', 'rook_ceph_external', 'rook_ceph_init'].includes(planeKey)) {
        parsed.planes[planeKey] = {
          vlan_id: Number(cols[1]),
          cidr: cols[2],
          gateway: cols[3],
          mtu: cols[4] ? Number(cols[4]) : 1500,
          interfaces: cols[5] ? cols[5].split(/[;|/]/).map((s) => s.trim()).filter(Boolean) : undefined,
          pci_addresses: cols[6] ? cols[6].split(/[;|/]/).map((s) => s.trim().toLowerCase()).filter(Boolean) : undefined,
        };
      }
    }
    parsed.imported_format = 'CSV';
    return parsed;
  }

  // YAML-like simple parser for top-level & planes.<key>
  let currentPlane: SiteNetworkPlaneKey | null = null;
  for (const line of lines) {
    const kv = line.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].replace(/^['"]|['"]$/g, '').trim();
    if (['bmc_oob', 'pxe_provisioning', 'k8s_init', 'external_data', 'ovs_dpdk', 'roce_v2', 'rook_ceph_external', 'rook_ceph_init'].includes(key)) {
      currentPlane = key as SiteNetworkPlaneKey;
      if (!parsed.planes[currentPlane]) parsed.planes[currentPlane] = {};
      continue;
    }
    if (currentPlane && ['vlan_id', 'cidr', 'gateway', 'mtu', 'interfaces', 'pci_addresses'].includes(key)) {
      if (key === 'vlan_id' || key === 'mtu') parsed.planes[currentPlane][key] = Number(val);
      else if (key === 'interfaces' || key === 'pci_addresses') parsed.planes[currentPlane][key] = val.replace(/[\[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
      else parsed.planes[currentPlane][key] = val;
    } else if (['site_name', 'lld_version', 'pod_cidr', 'service_cidr', 'sriov_vlan_id'].includes(key)) {
      currentPlane = null;
      parsed[key] = key === 'sriov_vlan_id' ? Number(val) : val;
    }
  }
  parsed.imported_format = 'YAML';
  return parsed;
}

export class Metal3Engine {
  public ephNode: EphemeralBootstrapNode;
  public hosts: Map<string, BareMetalHost> = new Map();
  public clusters: Map<string, TargetCluster> = new Map();
  public logs: Metal3LogEvent[] = [];
  public agentTelemetry: EphAgentTelemetry;

  public alerts: Map<string, HostAlert> = new Map();
  public kubevirtVms: Map<string, KubeVirtVirtualMachine> = new Map();
  public cnfPods: Map<string, CnfPodWorkload> = new Map();
  public kubeOvnVpcs: Map<string, KubeOvnVpc> = new Map();
  public kubeOvnSubnets: Map<string, KubeOvnSubnet> = new Map();
  public managedImages: Map<string, ManagedImageEntry> = new Map();
  public siteNetworkLld: SiteNetworkLLD = createDefaultSiteNetworkLLD();
  private cniDesiredGeneration = 7;
  private cniReconcileCycles = 42;
  private cniHostDriftOverrides: Map<string, { plugin: string; phase: 'DRIFTED' | 'DEGRADED' | 'RECONCILING'; message: string }> = new Map();
  private readonly persistFilePath: string | null;
  private suppressWalSave = false;
  private walLastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const hasNodeProcess =
      typeof process !== 'undefined' &&
      typeof process.env === 'object' &&
      typeof process.cwd === 'function';
    const isTestProcess =
      hasNodeProcess &&
      (process.env.NODE_ENV === 'test' ||
        (Array.isArray(process.argv) &&
          process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test')));
    this.persistFilePath = null;
    this.suppressWalSave = true;

    this.ephNode = this.initEphNode();
    this.agentTelemetry = {
      name: 'eph-node-metal3-orchestrator',
      version: 'v2.4.0',
      status: 'ACTIVE_AUTONOMOUS',
      uptime_seconds: 174820,
      last_heartbeat: new Date().toISOString(),
      mtls_state: 'TLS_AES_256_GCM_SHA384_VERIFIED',
      cpu_usage_percent: 14.8,
      memory_used_mb: 6540,
      memory_total_mb: 131072,
      autonomous_decisions_count: 59,
      active_reconciliations: [
        'Watch BareMetalHost CRDs (67 items)',
        'Ironic Conductor Power Watchdog',
        'Calico BGP + Multus + Kube-OVN + OVS-DPDK + SR-IOV Mesh Verification',
        'NVIDIA FabricManager SXM5 Health Probes',
        'Proactive Fleet Degraded Watchdog Daemon',
      ],
    };
    this.seedHosts();
    this.seedClusters();
    this.seedLogs();
    this.seedAlerts();
    this.seedKubeOvn();
    this.seedKubeVirtVms();
    this.seedCnfPods();
    this.seedManagedImages();
    this.suppressWalSave = false;

    if (!hasNodeProcess || persistFilePath === null || (persistFilePath === undefined && isTestProcess)) {
      this.persistFilePath = null;
    } else {
      this.persistFilePath =
        persistFilePath || path.resolve(process.cwd(), '.data', 'metal3-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      backend: this.persistFilePath ? ('file_wal' as const) : ('memory' as const),
      file_path: this.persistFilePath,
      last_saved_at: this.walLastSavedAt,
      hosts_count: this.hosts.size,
      clusters_count: this.clusters.size,
      alerts_count: this.alerts.size,
      kubevirt_vms_count: this.kubevirtVms.size,
      cnf_pods_count: this.cnfPods.size,
      kubeovn_subnets_count: this.kubeOvnSubnets.size,
      managed_images_count: this.managedImages.size,
    };
  }

  private saveToDisk(): void {
    if (!this.persistFilePath || this.suppressWalSave) return;
    try {
      const dir = path.dirname(this.persistFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const savedAt = new Date().toISOString();
      const snapshot = {
        version: 1,
        saved_at: savedAt,
        ephNode: this.ephNode,
        agentTelemetry: this.agentTelemetry,
        hosts: Array.from(this.hosts.values()),
        clusters: Array.from(this.clusters.values()),
        siteNetworkLld: this.siteNetworkLld,
        managedImages: Array.from(this.managedImages.values()),
        kubevirtVms: Array.from(this.kubevirtVms.values()),
        cnfPods: Array.from(this.cnfPods.values()),
        kubeOvnVpcs: Array.from(this.kubeOvnVpcs.values()),
        kubeOvnSubnets: Array.from(this.kubeOvnSubnets.values()),
        alerts: Array.from(this.alerts.values()),
        logs: this.logs.slice(0, 150),
        cniDesiredGeneration: this.cniDesiredGeneration,
        cniReconcileCycles: this.cniReconcileCycles,
        cniHostDriftOverrides: Array.from(this.cniHostDriftOverrides.entries()),
      };
      const tmpPath = `${this.persistFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.persistFilePath);
      this.walLastSavedAt = savedAt;
    } catch {
      // ignore non-fatal WAL failure in constrained sandbox
    }
  }

  private loadFromDisk(): void {
    if (!this.persistFilePath) return;
    try {
      if (!fs.existsSync(this.persistFilePath)) {
        this.saveToDisk();
        return;
      }
      const raw = fs.readFileSync(this.persistFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      this.walLastSavedAt = typeof parsed.saved_at === 'string' ? parsed.saved_at : null;

      if (parsed.ephNode && typeof parsed.ephNode === 'object') {
        this.ephNode = parsed.ephNode;
      }
      if (parsed.agentTelemetry && typeof parsed.agentTelemetry === 'object') {
        this.agentTelemetry = parsed.agentTelemetry;
      }
      if (Array.isArray(parsed.hosts)) {
        this.hosts.clear();
        for (const h of parsed.hosts) {
          if (h?.name) this.hosts.set(h.name, h);
        }
      }
      if (Array.isArray(parsed.clusters)) {
        this.clusters.clear();
        for (const c of parsed.clusters) {
          if (c?.id) this.clusters.set(c.id, c);
        }
      }
      if (parsed.siteNetworkLld && typeof parsed.siteNetworkLld === 'object') {
        this.siteNetworkLld = parsed.siteNetworkLld;
      }
      if (Array.isArray(parsed.managedImages)) {
        this.managedImages.clear();
        for (const img of parsed.managedImages) {
          if (img?.id) this.managedImages.set(img.id, img);
        }
      }
      if (Array.isArray(parsed.kubevirtVms)) {
        this.kubevirtVms.clear();
        for (const vm of parsed.kubevirtVms) {
          if (vm?.name) this.kubevirtVms.set(vm.name, vm);
        }
      }
      if (Array.isArray(parsed.cnfPods)) {
        this.cnfPods.clear();
        for (const pod of parsed.cnfPods) {
          if (pod?.name) this.cnfPods.set(pod.name, pod);
        }
      }
      if (Array.isArray(parsed.kubeOvnVpcs)) {
        this.kubeOvnVpcs.clear();
        for (const vpc of parsed.kubeOvnVpcs) {
          if (vpc?.name) this.kubeOvnVpcs.set(vpc.name, vpc);
        }
      }
      if (Array.isArray(parsed.kubeOvnSubnets)) {
        this.kubeOvnSubnets.clear();
        for (const sub of parsed.kubeOvnSubnets) {
          if (sub?.name) this.kubeOvnSubnets.set(sub.name, sub);
        }
      }
      if (Array.isArray(parsed.alerts)) {
        this.alerts.clear();
        for (const alt of parsed.alerts) {
          if (alt?.id) this.alerts.set(alt.id, alt);
        }
      }
      if (Array.isArray(parsed.logs)) {
        this.logs = parsed.logs;
      }
      if (typeof parsed.cniDesiredGeneration === 'number') {
        this.cniDesiredGeneration = parsed.cniDesiredGeneration;
      }
      if (typeof parsed.cniReconcileCycles === 'number') {
        this.cniReconcileCycles = parsed.cniReconcileCycles;
      }
      if (Array.isArray(parsed.cniHostDriftOverrides)) {
        this.cniHostDriftOverrides = new Map(parsed.cniHostDriftOverrides);
      }
    } catch {
      // keep seeded defaults if WAL is malformed
    }
  }

  public reset(): void {
    this.suppressWalSave = true;
    this.hosts.clear();
    this.clusters.clear();
    this.logs = [];
    this.alerts.clear();
    this.kubevirtVms.clear();
    this.cnfPods.clear();
    this.kubeOvnVpcs.clear();
    this.kubeOvnSubnets.clear();
    this.managedImages.clear();
    this.cniHostDriftOverrides.clear();
    this.cniDesiredGeneration = 7;
    this.cniReconcileCycles = 42;
    this.siteNetworkLld = createDefaultSiteNetworkLLD();
    this.ephNode = this.initEphNode();
    this.agentTelemetry.autonomous_decisions_count = 59;
    this.seedHosts();
    this.seedClusters();
    this.seedLogs();
    this.seedAlerts();
    this.seedKubeOvn();
    this.seedKubeVirtVms();
    this.seedCnfPods();
    this.seedManagedImages();
    this.suppressWalSave = false;
    this.saveToDisk();
  }

  private initEphNode(): EphemeralBootstrapNode {
    return {
      id: 'eph-node-bootstrap-01',
      name: 'eph-node.bootstrap.infra.local',
      role: 'SINGLE_NODE_BOOTSTRAP_K8S',
      k8s_version: 'v1.35.0',
      status: 'ONLINE',
      ip_address: '10.200.0.10',
      host_specs: {
        cpu: '32 Cores (AMD EPYC 7543)',
        memory_gb: 128,
        storage: 'Diskless RAM Boot (128 GB tmpfs · 0 Disk Writes)',
        os: 'EPH-Live OS v2.4.0 (In-Memory SquashFS + tmpfs overlayfs)',
      },
      networks: {
        pxe_provisioning_cidr: '172.22.0.0/24 (VLAN 101 - iPXE toram / TFTP / DHCP)',
        bmc_oob_cidr: '192.168.100.0/24 (VLAN 100 - IPMI / Redfish Out-of-Band)',
        control_plane_uplink: '10.200.0.0/24 (VLAN 200 - AI Studio Control Plane mTLS)',
      },
      eph_live_os: {
        os_name: 'EPH-Live OS',
        version: 'v2.4.0-ramdisk',
        boot_mode: 'iPXE toram / VirtualMedia ISO (rd.live.ram=1)',
        root_fs: 'squashfs + overlayfs on tmpfs',
        ram_tmpfs_total_gb: 90,
        ram_tmpfs_used_mb: 1420,
        disk_write_bytes: 0,
        ai_agent_pod_mode: 'In-Memory Static Pod (metal3-eph-agent-inmem)',
        pod_volume_medium: 'Memory (emptyDir tmpfs · 512Mi)',
        image_pull_policy: 'Never (Preloaded Offline OCI Tar)',
        offline_repo_path: 'deploy/metal3-offline',
        git_clone_required: false,
      },
      components: [
        {
          name: 'eph-live-os (tmpfs + overlayfs)',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: 'v2.4.0-ramdisk',
          details: 'Pure in-memory ephemeral OS loaded via iPXE toram / ISO with zero local disk writes',
        },
        {
          name: 'metal3-eph-agent-inmem (Static Pod)',
          category: 'AI_AGENT_DAEMON',
          status: 'Running',
          version: 'v2.4.0-go',
          details: 'In-memory AI Agent Pod using emptyDir(Memory) & imagePullPolicy: Never inside EPH-Live OS',
        },
        {
          name: 'metal3-baremetal-operator (BMO)',
          category: 'METAL3_OPERATOR',
          status: 'Running',
          version: 'v0.7.1',
          details: 'Vendored offline in deploy/metal3-offline/manifests/02-bmo-capm3-offline.yaml (Zero git clone)',
        },
        {
          name: 'cluster-api-provider-metal3 (CAPM3)',
          category: 'METAL3_OPERATOR',
          status: 'Running',
          version: 'v1.8.0',
          details: 'Air-gapped Cluster API Metal3 controller managing Metal3Cluster & Metal3Machine',
        },
        {
          name: 'ironic-api',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: '26.1.0 (2024.2 Dalmation)',
          details: 'Listening on http://172.22.0.10:6385 with offline containerd cache',
        },
        {
          name: 'ironic-conductor',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: '26.1.0',
          details: 'Managing BMC drivers: redfish-virtualmedia, ipmi, idrac-redfish, ilo5',
        },
        {
          name: 'ironic-inspector',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: '11.8.0',
          details: 'Hardware inspection daemon & LLDP neighbor port switch detection',
        },
        {
          name: 'dnsmasq-tftp-ipxe',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: '2.90',
          details: 'Serving DHCP pool 172.22.0.100-250 and boot-eph-live.ipxe from RAM tmpfs',
        },
        {
          name: 'httpd-image-server',
          category: 'IRONIC_STACK',
          status: 'Running',
          version: 'Apache 2.4.58',
          details: 'Streaming raw/qcow2 OS images and IPA (Ironic Python Agent) initramfs',
        },
        {
          name: 'eph-node-ai-agent-daemon',
          category: 'AI_AGENT_DAEMON',
          status: 'Running',
          version: 'v2.4.0',
          details: 'Autonomous on-node agent executing zero-trust deployment orders from Control Plane',
        },
      ],
      agent_daemon: {
        name: 'eph-node-metal3-orchestrator',
        version: 'v2.4.0',
        status: 'ACTIVE_AUTONOMOUS',
        last_heartbeat: new Date().toISOString(),
        connected_to_control_plane: true,
        active_job_id: 'job_deploy_superpod_01',
        autonomous_capabilities: [
          'Redfish BMC Out-of-Band Power Cycle & UEFI Boot Override',
          'iPXE TFTP/HTTP Chainload Monitoring & Anomaly Auto-Fix',
          'Hardware RAID0/1 NVMe Setup via Ironic Conductor Clean Steps',
          'Autonomous Kubeadm Init & Kubeadm Join Token Distribution',
          'Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV & NVIDIA GPU Operator Auto-Injection',
          'Cluster API Metal3 Resource Pivoting to Target Control Plane',
          'InfiniBand / RoCEv2 MTU 9000 & SR-IOV Tuning on Baremetal',
        ],
      },
    };
  }

  private seedHosts() {
    // 3 Control Plane BareMetal Nodes
    for (let i = 1; i <= 3; i++) {
      const name = `bmh-cp-master-0${i}`;
      this.hosts.set(name, {
        name,
        rack_location: `Rack-A01-U${10 + i * 2}`,
        bmc_address: `redfish-virtualmedia+https://192.168.100.${10 + i}/redfish/v1/Systems/System.Embedded.1`,
        bmc_protocol: 'Redfish',
        boot_mac_address: `52:54:00:a1:00:0${i}`,
        power_status: 'ON',
        provisioning_status: 'ActiveInCluster',
        hardware: {
          vendor: 'Dell PowerEdge R760',
          model: 'PowerEdge R760 2U Dual-Socket',
          cpu: '2x Intel Xeon Gold 6448Y (64 Cores)',
          cores: 64,
          ram_gb: 256,
          nvme_tb: 3.84,
          gpus: 'None (High-Reliability Control Plane)',
          nics: '4x 25Gbps Intel E810-XXV (Bond0 LACP)',
        },
        assigned_role: 'control-plane',
        node_pool: 'control-plane',
        target_cluster_id: 'cluster_ai_superpod_01',
        boot_image: 'ubuntu-24.04-metal3-k8s-v1.35.0.qcow2',
        k8s_version: 'v1.35.0',
        upgrade_status: 'IDLE',
        last_inspection_at: new Date(Date.now() - 3600000 * 4).toISOString(),
        provisioning_progress_percent: 100,
        ip_addresses: {
          bmc_ip: `192.168.100.${10 + i}`,
          provisioning_ip: `172.22.0.${100 + i}`,
          target_ip: `10.200.0.${10 + i}`,
        },
        sensors: {
          cpu_temp_c: 38 + i,
          fan_speed_rpm: 8200 + i * 50,
          power_watts: 480 + i * 15,
          system_health: 'OK',
          dimm_status: 'All 16 DIMMs Nominal (DDR5-4800 ECC)',
          nvme_smart_health: '100% Remaining Spare, 0 Critical Warnings',
        },
        serial_console_recent: [
          `[SOL ttyS0] Dell PowerEdge R760 BIOS 1.9.2 POST Initialized`,
          `[SOL ttyS0] UEFI Network Boot: Intel E810 MAC 52:54:00:a1:00:0${i}`,
          `[SOL ttyS0] iPXE 1.21.1+ (g3c09b) -- fetching http://172.22.0.10:80/images/ubuntu-24.04-metal3.qcow2`,
          `[SOL ttyS0] Linux version 6.8.0-45-generic (buildd@lcy02-amd64-080) #45-Ubuntu SMP`,
          `[SOL ttyS0] systemd[1]: Reached target Multi-User System.`,
          `[SOL ttyS0] kubelet[1420]: Node bmh-cp-master-0${i} status is now: Ready (Master, Control-Plane)`,
        ],
      });
    }

    // 8 GPU Worker Supernodes (NVIDIA H100 SXM5 80GB)
    for (let i = 1; i <= 8; i++) {
      const name = `bmh-gpu-supernode-0${i}`;
      const isProvisioned = i <= 6;
      const isProvisioning = i === 7;
      this.hosts.set(name, {
        name,
        rack_location: `Rack-G0${Math.ceil(i / 2)}-U0${(i % 2) * 16 + 4}`,
        bmc_address: `redfish-virtualmedia+https://192.168.100.${20 + i}/redfish/v1/Systems/1`,
        bmc_protocol: 'iDRAC-Redfish',
        boot_mac_address: `52:54:00:b2:00:0${i}`,
        power_status: isProvisioned ? 'ON' : isProvisioning ? 'ON' : 'OFF',
        provisioning_status: isProvisioned
          ? 'ActiveInCluster'
          : isProvisioning
            ? 'Provisioning'
            : 'Available',
        hardware: {
          vendor: 'Supermicro / Dell XE9680',
          model: 'HGX H100 8-GPU 6U AI Supernode',
          cpu: '2x Intel Xeon Platinum 8480+ (112 Cores)',
          cores: 112,
          ram_gb: 1024,
          nvme_tb: 15.36,
          gpus: '8x NVIDIA H100 SXM5 80GB (NVLink 900GB/s)',
          nics: '8x 400Gbps NVIDIA ConnectX-7 RoCEv2 (OSFP) + 2x 25GbE Mgmt',
        },
        assigned_role: 'worker-gpu',
        node_pool: 'pool2',
        target_cluster_id: 'cluster_ai_superpod_01',
        boot_image: 'ubuntu-24.04-metal3-cuda12.4-h100.qcow2',
        k8s_version: isProvisioned ? 'v1.35.0' : undefined,
        upgrade_status: 'IDLE',
        last_inspection_at: new Date(Date.now() - 3600000 * 2).toISOString(),
        provisioning_progress_percent: isProvisioned ? 100 : isProvisioning ? 74 : 0,
        ip_addresses: {
          bmc_ip: `192.168.100.${20 + i}`,
          provisioning_ip: `172.22.0.${120 + i}`,
          target_ip: isProvisioned ? `10.200.0.${20 + i}` : 'Unassigned (Provisioning)',
        },
        sensors: {
          cpu_temp_c: isProvisioned ? 43 + (i % 3) : 28,
          fan_speed_rpm: isProvisioned ? 14200 : 3200,
          power_watts: isProvisioned ? 3850 + i * 40 : 42,
          system_health: 'OK',
          dimm_status: '32x DDR5-5600 32GB Reg ECC Nominal',
          nvme_smart_health: '4x 3.84TB NVMe PCIe 5.0 (RAID0 Stripped, 0 errors)',
        },
        serial_console_recent: [
          `[SOL ttyS0] Supermicro HGX H100 AI Baseboard BMC Firmware 02.14.05`,
          `[SOL ttyS0] PCIe Root Complex: 8x NVIDIA H100 SXM5 GPUs link trained at Gen5 x16 (32 GT/s)`,
          `[SOL ttyS0] NVLink NVSwitch v3: All 18 NVLinks synchronized @ 900 GB/s bi-directional`,
          `[SOL ttyS0] ConnectX-7 NIC 0-7 link state UP: 400Gbps PAM4 optical transceivers active`,
          `[SOL ttyS0] iPXE chainboot -> IPA Ramdisk ironic-python-agent v26.1.0 started`,
          isProvisioning
            ? `[SOL ttyS0] IPA disk-write: Streaming ubuntu-24.04-metal3-cuda12.4.qcow2 (74% 28.4GB/38GB @ 1.8GB/s)`
            : `[SOL ttyS0] nvidia-smi: 8/8 H100 GPUs Ready, Driver 550.90.07, CUDA 12.4, FabricManager OK`,
        ],
      });
    }

    // 4 High-Density General Compute Workers
    for (let i = 1; i <= 4; i++) {
      const name = `bmh-compute-worker-0${i}`;
      this.hosts.set(name, {
        name,
        rack_location: `Rack-C01-U${i * 4}`,
        bmc_address: `redfish-virtualmedia+https://192.168.100.${40 + i}/redfish/v1/Systems/System.Embedded.1`,
        bmc_protocol: 'Redfish',
        boot_mac_address: `52:54:00:c3:00:0${i}`,
        power_status: 'ON',
        provisioning_status: 'ActiveInCluster',
        hardware: {
          vendor: 'HPE ProLiant DL385 Gen11',
          model: 'ProLiant DL385 Dual AMD EPYC',
          cpu: '2x AMD EPYC 9654 (192 Cores)',
          cores: 192,
          ram_gb: 768,
          nvme_tb: 7.68,
          gpus: 'None (Data Preprocessing & Ingestion)',
          nics: '2x 100Gbps Mellanox ConnectX-6 Dx',
        },
        assigned_role: 'worker-compute',
        node_pool: 'pool1',
        target_cluster_id: 'cluster_ai_superpod_01',
        boot_image: 'ubuntu-24.04-metal3-k8s-v1.35.0.qcow2',
        k8s_version: 'v1.35.0',
        upgrade_status: 'IDLE',
        last_inspection_at: new Date(Date.now() - 3600000 * 3).toISOString(),
        provisioning_progress_percent: 100,
        ip_addresses: {
          bmc_ip: `192.168.100.${40 + i}`,
          provisioning_ip: `172.22.0.${140 + i}`,
          target_ip: `10.200.0.${40 + i}`,
        },
        sensors: {
          cpu_temp_c: 41 + i,
          fan_speed_rpm: 9600,
          power_watts: 820 + i * 20,
          system_health: 'OK',
          dimm_status: '24x DDR5-4800 Nominal',
          nvme_smart_health: '100% healthy',
        },
        serial_console_recent: [
          `[SOL ttyS0] HPE iLO 6 v1.58 Initialized System`,
          `[SOL ttyS0] AMD EPYC 9654 96-Core Processor x2 (384 Threads)`,
          `[SOL ttyS0] Booting via iPXE HTTP -> Kernel 6.8.0-45-generic loaded`,
          `[SOL ttyS0] Cloud-init v24.2: Finished stage modules-final (0 errors)`,
          `[SOL ttyS0] kubeadm join 10.200.0.100:6443 --token [REDACTED] successfully joined cluster`,
        ],
      });
    }
  }

  private seedClusters() {
    this.clusters.set('cluster_ai_superpod_01', {
      id: 'cluster_ai_superpod_01',
      name: 'ai-superpod-h100-prod',
      k8s_version: 'v1.35.0',
      cni: 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK',
      gpu_operator: 'NVIDIA GPU Operator v24.6.0 (CUDA 12.4 + FabricManager)',
      scale: {
        control_plane_nodes: 3,
        worker_nodes: 64,
        gpu_nodes: 60,
        total_nodes: 67,
      },
      status: 'CONFIGURING_GPU_ROCE',
      progress_percent: 88,
      current_stage: 'Phase 6/7: Injecting Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV & FabricManager',
      stages: [
        {
          id: 'stage_1',
          name: 'BMC Hardware Discovery & RAID0 Clean Steps',
          status: 'COMPLETED',
          description: 'Ironic Inspector verified 67 baremetal servers & configured NVMe storage',
        },
        {
          id: 'stage_2',
          name: 'Ironic HTTP VirtualMedia OS Streaming',
          status: 'COMPLETED',
          description: 'Streamed Ubuntu 24.04 LTS kernel/initramfs immutable images via iPXE',
        },
        {
          id: 'stage_3',
          name: 'Target HA Control Plane Init',
          status: 'COMPLETED',
          description: 'Eph-node agent initialized kubeadm 3-node stacked etcd control plane',
        },
        {
          id: 'stage_4',
          name: 'Massive Worker Join Wave (Batch 1-4)',
          status: 'COMPLETED',
          description: 'Parallel join of 64 high-density baremetal worker nodes into target cluster',
        },
        {
          id: 'stage_5',
          name: 'Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV',
          status: 'RUNNING',
          description: 'Deploying Multus NADs delegating Calico eth0, OVS-DPDK net1, vfio-pci DPDK net2, and CX-7 RoCEv2 net3',
        },
        {
          id: 'stage_6',
          name: 'NVIDIA GPU Operator & NVLink FabricManager',
          status: 'RUNNING',
          description: 'Initializing 480x NVIDIA H100 SXM5 accelerators and MPS daemonsets',
        },
        {
          id: 'stage_7',
          name: 'Cluster API Metal3 Pivot to Target K8s',
          status: 'PENDING',
          description: 'Transfer CRD ownership from eph-node bootstrap cluster to target cluster',
        },
      ],
      api_endpoint: 'https://10.200.0.100:6443',
      created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  private seedLogs() {
    const baseTime = Date.now();

    this.logs = [
      // 1. Remote AI Agent Stream (agent)
      {
        id: 'log_ag_01',
        timestamp: new Date(baseTime - 3600000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Eph-Node AI Agent daemon v2.4.0 started inside bootstrap single-node K8s. mTLS established with Control Plane.',
        level: 'info',
        raw_output: '[eph-agent:daemon] INFO: Verified bootstrap node identity eph-node.bootstrap.infra.local; mTLS cipher: TLS_AES_256_GCM_SHA384',
      },
      {
        id: 'log_ag_02',
        timestamp: new Date(baseTime - 3300000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Autonomous Hardware Discovery Loop: scanned 67 BareMetalHost definitions. Validated BMC credentials & Redfish endpoints.',
        level: 'info',
        raw_output: '[eph-agent:hardware-scanner] OK: 67/67 Redfish chassis reachable via OOB VLAN 100 (192.168.100.0/24)',
      },
      {
        id: 'log_ag_03',
        timestamp: new Date(baseTime - 2800000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Autonomous Policy Evaluation: generated kubeadm init config with stacked etcd and VIP 10.200.0.100.',
        level: 'success',
        raw_output: '[eph-agent:kubeadm-generator] Generated ClusterConfiguration v1beta3: controlPlaneEndpoint="10.200.0.100:6443"',
      },
      {
        id: 'log_ag_04',
        timestamp: new Date(baseTime - 1800000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Self-Healing Event: bmh-gpu-supernode-07 iPXE DHCP lease timed out; Agent triggered automated warm BMC power cycle.',
        level: 'warn',
        target_host: 'bmh-gpu-supernode-07',
        raw_output: '[eph-agent:remediation] WARN: DHCPDISCOVER timeout on bmh-gpu-supernode-07; dispatched Redfish ForceRestart -> recovered in 4.2s',
      },
      {
        id: 'log_ag_05',
        timestamp: new Date(baseTime - 700000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Autonomous Network Orchestrator: Verified RoCEv2 PFC CoS 3 and Jumbo Frames 9000 across 8x ConnectX-7 NICs per supernode.',
        level: 'success',
        raw_output: '[eph-agent:net-orchestrator] SUCCESS: 8x 400G ConnectX-7 link carrier 100% signal quality, PFC enabled on CoS 3',
      },
      {
        id: 'log_ag_06',
        timestamp: new Date(baseTime - 120000).toISOString(),
        stream: 'agent',
        source: 'eph-agent',
        message: 'Agent Autonomous Decision: Target cluster control plane stable (3/3 masters Ready); proceeding with GPU Operator daemonset rollout.',
        level: 'info',
        raw_output: '[eph-agent:reconciler] INFO: Master quorum healthy; dispatched helm upgrade --install gpu-operator nvidia/gpu-operator v24.6.0',
      },

      // 2. K8S Installation Stream (k8s-install)
      {
        id: 'log_k8s_01',
        timestamp: new Date(baseTime - 3000000).toISOString(),
        stream: 'k8s-install',
        source: 'k8s-kubeadm',
        message: 'kubeadm init: [init] Using Kubernetes version: v1.35.0, pulling images and generating PKI certificates.',
        level: 'info',
        raw_output: '[kubeadm:certs] Generated ca, apiserver, front-proxy-ca, etcd-ca and service account key pair in /etc/kubernetes/pki',
      },
      {
        id: 'log_k8s_02',
        timestamp: new Date(baseTime - 2700000).toISOString(),
        stream: 'k8s-install',
        source: 'k8s-kubeadm',
        message: 'kubeadm init: [etcd] Creating static Pod manifest for local etcd instance on bmh-cp-master-01.',
        level: 'info',
        target_host: 'bmh-cp-master-01',
        raw_output: '[kubeadm:etcd] Stacked etcd member bmh-cp-master-01 initialized listening on 10.200.0.11:2379',
      },
      {
        id: 'log_k8s_03',
        timestamp: new Date(baseTime - 2400000).toISOString(),
        stream: 'k8s-install',
        source: 'k8s-kubeadm',
        message: 'kubeadm join: bmh-cp-master-02 and bmh-cp-master-03 joined control plane; 3-node HA quorum achieved.',
        level: 'success',
        raw_output: '[kubeadm:control-plane] Multi-master stacked etcd quorum 3/3 active. VIP 10.200.0.100 elected via Keepalived VRRP',
      },
      {
        id: 'log_k8s_04',
        timestamp: new Date(baseTime - 1500000).toISOString(),
        stream: 'k8s-install',
        source: 'k8s-kubeadm',
        message: 'Massive Worker Join: 60/64 GPU supernodes successfully executed kubeadm join and registered with API server.',
        level: 'success',
        raw_output: '[kubeadm:join] Tokens distributed; 60 nodes transition to Ready; TLS bootstrap client certificates signed by Kubelet CA',
      },
      {
        id: 'log_k8s_05',
        timestamp: new Date(baseTime - 900000).toISOString(),
        stream: 'k8s-install',
        source: 'calico-multus-cni',
        message: 'Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV installed: eth0 Calico BGP, net1 OVS-DPDK br-data, net2 vfio-pci PMD, net3 CX-7 RoCEv2.',
        level: 'info',
        raw_output: '[multus-calico-ovs:daemon] Calico 3.28 BGP + OVS-DPDK 2.17 + DPDK 24.11 vfio-pci & mlx5_core initialized across 63 nodes MTU 9000',
      },
      {
        id: 'log_k8s_06',
        timestamp: new Date(baseTime - 300000).toISOString(),
        stream: 'k8s-install',
        source: 'nvidia-operator',
        message: 'NVIDIA GPU Operator v24.6.0: Initialized NVIDIA Driver 550.90.07, CUDA 12.4 and FabricManager across 480x H100 GPUs.',
        level: 'success',
        raw_output: '[nvidia-operator:fabricmanager] All 60 GPU supernodes reported FabricManager NVLink full-mesh topology HEALTHY',
      },

      // 3. Ironic Redirected & SOL Serial Console Stream (ironic-redirect)
      {
        id: 'log_iro_01',
        timestamp: new Date(baseTime - 3500000).toISOString(),
        stream: 'ironic-redirect',
        source: 'ironic-conductor',
        message: 'Ironic Conductor [worker 0] initialized Redfish VirtualMedia driver and IPMI hardware manager.',
        level: 'info',
        raw_output: '[ironic-conductor:redfish] Registered 67 target nodes; Redfish session token cached; OOB network ready',
      },
      {
        id: 'log_iro_02',
        timestamp: new Date(baseTime - 3200000).toISOString(),
        stream: 'ironic-redirect',
        source: 'ironic-api',
        message: 'Ironic Inspector D-Bus: Hardware LLDP and PCIe introspection received from bmh-gpu-supernode-01..08.',
        level: 'info',
        raw_output: '[ironic-inspector:lldp] Node bmh-gpu-supernode-01 connected to TOR-Switch-A01 Port Eth1/1-8 (Speed 400G)',
      },
      {
        id: 'log_iro_03',
        timestamp: new Date(baseTime - 2600000).toISOString(),
        stream: 'ironic-redirect',
        source: 'sol-console',
        message: '[SOL ttyS0 Redirection] Supermicro HGX H100 UEFI BIOS POST completed; PXE bootloader chain started.',
        level: 'info',
        target_host: 'bmh-gpu-supernode-01',
        raw_output: '[SOL ttyS0] UEFI POST Stage 4: PCIe device enumeration finished: 8x NVLink HGX SXM5 80GB devices Ready',
      },
      {
        id: 'log_iro_04',
        timestamp: new Date(baseTime - 2100000).toISOString(),
        stream: 'ironic-redirect',
        source: 'sol-console',
        message: '[SOL ttyS0 Redirection] iPXE snp.efi downloaded http://172.22.0.10/images/ubuntu-24.04-metal3.qcow2; streaming disk.',
        level: 'info',
        target_host: 'bmh-gpu-supernode-01',
        raw_output: '[SOL ttyS0] iPXE 1.21.1+ HTTP GET /images/ubuntu-24.04-metal3.qcow2 -> 100% [38.2GB streamed at 2.4GB/s]',
      },
      {
        id: 'log_iro_05',
        timestamp: new Date(baseTime - 1100000).toISOString(),
        stream: 'ironic-redirect',
        source: 'sol-console',
        message: '[SOL ttyS0 Redirection] Linux Kernel 6.8.0 booted on baremetal; Ironic Python Agent (IPA) executed clean-steps.',
        level: 'success',
        target_host: 'bmh-gpu-supernode-01',
        raw_output: '[SOL ttyS0] kernel: [ 4.218091] nvme nvme0: 4/0/0 default/read/poll queues; NVMe hardware RAID0 striping applied',
      },
      {
        id: 'log_iro_06',
        timestamp: new Date(baseTime - 50000).toISOString(),
        stream: 'ironic-redirect',
        source: 'ironic-conductor',
        message: 'Ironic node-power state: 63/67 nodes powered ON and locked in provisioned state.',
        level: 'info',
        raw_output: '[ironic-conductor:power_sync] Periodic power task: 63 ON, 4 OFF, 0 in ERROR state',
      },
    ];
  }

  // --- ACTIONS ---

  public getLogs(stream?: LogStreamType | 'all'): Metal3LogEvent[] {
    if (!stream || stream === 'all') {
      return this.logs;
    }
    return this.logs.filter(l => l.stream === stream);
  }

  public addLog(
    stream: LogStreamType,
    source: Metal3LogEvent['source'],
    message: string,
    level: Metal3LogEvent['level'] = 'info',
    raw_output?: string,
    target_host?: string
  ): Metal3LogEvent {
    const entry: Metal3LogEvent = {
      id: `log_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      stream,
      source,
      message,
      level,
      target_host,
      raw_output: raw_output || `[${stream.toUpperCase()}:${source}] ${message}`,
    };
    this.logs.unshift(entry);
    if (this.logs.length > 500) {
      this.logs.pop();
    }
    this.saveToDisk();
    return entry;
  }

  public async setHostPower(hostName: string, action: 'on' | 'off' | 'reboot' | 'pxe-boot'): Promise<BareMetalHost> {
    const host = this.hosts.get(hostName);
    if (!host) {
      throw new Error(`BareMetalHost '${hostName}' not found`);
    }

    if (isRedfishLiveMode()) {
      const result = await redfishSetPower(host.bmc_address, action);
      this.addLog(
        'ironic-redirect',
        'redfish-bmc',
        `Redfish ResetType ${result.resetType} accepted by BMC ${host.bmc_address}`,
        'info',
        `[redfish-bmc:live] POST ${result.systemPath}/Actions/ComputerSystem.Reset -> ${result.resetType} (HTTP ${result.httpStatus})`,
        hostName
      );
    }

    switch (action) {
      case 'on':
        host.power_status = 'ON';
        host.sensors.power_watts = host.assigned_role === 'worker-gpu' ? 3850 : 480;
        break;
      case 'off':
        host.power_status = 'OFF';
        host.sensors.power_watts = 42;
        break;
      case 'reboot':
        host.power_status = 'REBOOTING';
        host.serial_console_recent.unshift(
          `[SOL ttyS0] Soft reboot signal issued via BMC Redfish PowerAction: ForceRestart`
        );
        setTimeout(() => {
          if (this.hosts.has(hostName)) {
            const h = this.hosts.get(hostName)!;
            h.power_status = 'ON';
            h.serial_console_recent.unshift(
              `[SOL ttyS0] System rebooted successfully. OS kernel 6.8.0 online.`
            );
          }
        }, 3000);
        break;
      case 'pxe-boot':
        host.power_status = 'PXE_BOOTING';
        host.provisioning_status = 'Preparing';
        host.serial_console_recent.unshift(
          `[SOL ttyS0] One-time boot override to UEFI Network / PXE received via Redfish`
        );
        setTimeout(() => {
          if (this.hosts.has(hostName)) {
            const h = this.hosts.get(hostName)!;
            h.power_status = 'ON';
            h.provisioning_status = 'Provisioning';
            h.provisioning_progress_percent = 25;
            h.serial_console_recent.unshift(
              `[SOL ttyS0] iPXE chainboot -> loading image ${h.boot_image}`
            );
          }
        }, 3000);
        break;
    }

    this.addLog(
      'ironic-redirect',
      'redfish-bmc',
      `BMC Redfish Power Action [${action.toUpperCase()}] executed on ${hostName} (${host.bmc_address})`,
      'info',
      `[redfish-bmc:action] POST /redfish/v1/Systems/1/Actions/ComputerSystem.Reset -> ResetType: ${action}`,
      hostName
    );

    this.agentTelemetry.autonomous_decisions_count += 1;
    return host;
  }

  public async triggerInspect(hostName: string): Promise<BareMetalHost> {
    const host = this.hosts.get(hostName);
    if (!host) {
      throw new Error(`BareMetalHost '${hostName}' not found`);
    }

    host.provisioning_status = 'Inspecting';
    host.last_inspection_at = new Date().toISOString();

    this.addLog(
      'ironic-redirect',
      'ironic-conductor',
      `Ironic Inspector started out-of-band Redfish inventory scan on ${hostName}`,
      'info',
      `[ironic-inspector:scan] Triggered LLDP switch port & PCIe probe on ${hostName}`,
      hostName
    );

    if (isRedfishLiveMode()) {
      const inspection = await redfishInspect(host.bmc_address);
      host.hardware.vendor = inspection.manufacturer || host.hardware.vendor;
      host.hardware.model = inspection.model || host.hardware.model;
      if (inspection.coreCount) host.hardware.cores = inspection.coreCount;
      else if (inspection.processorCount) host.hardware.cores = inspection.processorCount;
      if (inspection.processorModel) host.hardware.cpu = inspection.processorModel;
      if (inspection.memoryGiB) host.hardware.ram_gb = Math.round(inspection.memoryGiB);
      host.provisioning_status = 'Available';
      if (inspection.powerState === 'On') host.power_status = 'ON';
      if (inspection.powerState === 'Off') host.power_status = 'OFF';
      this.addLog(
        'ironic-redirect',
        'ironic-conductor',
        `Redfish inventory completed for ${hostName}: ${inspection.manufacturer || 'unknown vendor'} ${inspection.model || ''}, ${host.hardware.cores} cores / ${host.hardware.ram_gb}GB RAM, health ${inspection.health || 'Unknown'}`,
        'success',
        `[ironic-inspector:live] GET ${inspection.systemPath} -> serial=${inspection.serialNumber || 'n/a'} bios=${inspection.biosVersion || 'n/a'} health=${inspection.health || 'n/a'}`,
        hostName
      );
      host.last_inspection_at = new Date().toISOString();
      return host;
    }

    setTimeout(() => {
      if (this.hosts.has(hostName)) {
        const h = this.hosts.get(hostName)!;
        h.provisioning_status = 'Available';
        this.addLog(
          'ironic-redirect',
          'ironic-conductor',
          `Hardware inspection completed for ${hostName}: Verified ${h.hardware.cores} Cores, ${h.hardware.ram_gb}GB RAM, ${h.hardware.gpus}`,
          'success',
          `[ironic-inspector:done] ${hostName} passes all validation gates`,
          hostName
        );
      }
    }, 2500);

    return host;
  }

  public registerBareMetalHost(input: {
    name: string;
    rack_location?: string;
    bmc_address: string;
    bmc_protocol?: BareMetalHost['bmc_protocol'];
    boot_mac_address: string;
    assigned_role?: BareMetalHost['assigned_role'];
    vendor?: string;
    model?: string;
    cpu?: string;
    cores?: number;
    ram_gb?: number;
    nvme_tb?: number;
    gpus?: string;
    nics?: string;
    boot_image?: string;
  }): BareMetalHost {
    const cleanName = String(input.name || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(cleanName)) {
      throw new Error('Invalid BareMetalHost name. Must be 3-63 lowercase alphanumeric characters or hyphens.');
    }
    if (this.hosts.has(cleanName)) {
      throw new Error(`BareMetalHost '${cleanName}' already exists in inventory.`);
    }

    const bmcRaw = String(input.bmc_address || '').trim();
    if (
      !bmcRaw ||
      (!/^((redfish|ipmi|idrac|ilo5)[a-z0-9+_-]*:\/\/|https?:\/\/)/i.test(bmcRaw) && !isValidIpv4(bmcRaw))
    ) {
      throw new Error('Invalid BMC address. Provide a valid Redfish/IPMI URL or IPv4 address.');
    }
    const bmcNormalized = isValidIpv4(bmcRaw)
      ? `redfish-virtualmedia+https://${bmcRaw}/redfish/v1/Systems/System.Embedded.1`
      : bmcRaw;

    const cleanMac = String(input.boot_mac_address || '').trim().toLowerCase();
    if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(cleanMac)) {
      throw new Error('Invalid PXE Boot MAC address. Expected format AA:BB:CC:DD:EE:FF.');
    }

    const allowedRoles: Array<BareMetalHost['assigned_role']> = [
      'control-plane',
      'worker-gpu',
      'worker-compute',
      'unassigned',
    ];
    const role: BareMetalHost['assigned_role'] = allowedRoles.includes(input.assigned_role as BareMetalHost['assigned_role'])
      ? (input.assigned_role as BareMetalHost['assigned_role'])
      : 'worker-compute';

    const nodePool: BareMetalNodePool | undefined =
      role === 'control-plane'
        ? 'control-plane'
        : role === 'worker-gpu'
          ? 'pool2'
          : role === 'worker-compute'
            ? 'pool1'
            : undefined;

    const lld = this.siteNetworkLld;
    const hostOctet = Math.min(240, 60 + this.hosts.size);
    const deriveIpFromCidr = (cidr: string, lastOctet: number) => {
      const m = String(cidr || '').match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\/\d{1,2}$/);
      return m ? `${m[1]}.${lastOctet}` : `10.240.10.${lastOctet}`;
    };
    const bmcIpMatch = bmcNormalized.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
    const bmcIp = bmcIpMatch && isValidIpv4(bmcIpMatch[1])
      ? bmcIpMatch[1]
      : deriveIpFromCidr(lld.planes.bmc_oob.cidr, hostOctet);

    const cores = Math.max(8, Math.min(512, Number(input.cores) || (role === 'worker-gpu' ? 112 : 64)));
    const ramGb = Math.max(32, Math.min(8192, Number(input.ram_gb) || (role === 'worker-gpu' ? 1024 : 512)));
    const nvmeTb = Math.max(0.48, Math.min(256, Number(input.nvme_tb) || 7.68));
    const defaultImage =
      role === 'worker-gpu'
        ? 'ubuntu-24.04-metal3-cuda12.4-h100.qcow2'
        : 'ubuntu-24.04-metal3-k8s-v1.35.0.qcow2';

    const newHost: BareMetalHost = {
      name: cleanName,
      rack_location: String(input.rack_location || `Rack-E01-U${(this.hosts.size * 2) % 40 + 2}`).trim(),
      bmc_address: bmcNormalized,
      bmc_protocol: input.bmc_protocol || (bmcNormalized.toLowerCase().includes('ipmi') ? 'IPMI' : 'Redfish'),
      boot_mac_address: cleanMac,
      power_status: 'OFF',
      provisioning_status: 'Available',
      hardware: {
        vendor: String(input.vendor || 'Dell PowerEdge / Supermicro').trim(),
        model: String(input.model || (role === 'worker-gpu' ? 'XE9680 8xH100 AI Node' : 'PowerEdge R760 Compute')).trim(),
        cpu: String(input.cpu || `${cores}-Core x86_64 Server CPU`).trim(),
        cores,
        ram_gb: ramGb,
        nvme_tb: nvmeTb,
        gpus: String(input.gpus || (role === 'worker-gpu' ? '8x NVIDIA H100 SXM5 80GB' : 'None')).trim(),
        nics: String(input.nics || '2x 100GbE ConnectX-6 + 2x 25GbE Mgmt').trim(),
      },
      assigned_role: role,
      node_pool: nodePool,
      target_cluster_id: null,
      boot_image: String(input.boot_image || defaultImage).trim(),
      upgrade_status: 'IDLE',
      last_inspection_at: new Date().toISOString(),
      provisioning_progress_percent: 0,
      ip_addresses: {
        bmc_ip: bmcIp,
        provisioning_ip: deriveIpFromCidr(lld.planes.pxe_provisioning.cidr, hostOctet),
        target_ip: deriveIpFromCidr(lld.planes.k8s_init.cidr, hostOctet),
      },
      sensors: {
        cpu_temp_c: 29,
        fan_speed_rpm: 4200,
        power_watts: 65,
        system_health: 'OK',
        dimm_status: 'All ECC DIMMs Verified',
        nvme_smart_health: '100% Remaining Spare, 0 errors',
      },
      serial_console_recent: [
        `[BMO] Enrolled BareMetalHost '${cleanName}' (${bmcIp}, MAC ${cleanMac})`,
        `[NetworkLLD] Assigned PXE ${lld.planes.pxe_provisioning.cidr} (VLAN ${lld.planes.pxe_provisioning.vlan_id}) & K8sInit ${lld.planes.k8s_init.cidr} (VLAN ${lld.planes.k8s_init.vlan_id})`,
      ],
    };

    this.hosts.set(cleanName, newHost);
    this.addLog(
      'ironic-redirect',
      'bmo',
      `Enrolled new BareMetalHost '${cleanName}' (${newHost.hardware.vendor} ${newHost.hardware.model}, MAC ${cleanMac}, role=${role})`,
      'success',
      `[bmo:enroll] kubectl apply BareMetalHost/${cleanName} -> Available`,
      cleanName,
    );
    this.agentTelemetry.autonomous_decisions_count += 1;
    return newHost;
  }

  public removeBareMetalHost(hostName: string): boolean {
    const existing = this.hosts.get(hostName);
    if (!existing) {
      throw new Error(`BareMetalHost '${hostName}' not found.`);
    }
    if (existing.provisioning_status === 'ActiveInCluster') {
      throw new Error(
        `Cannot decommission ActiveInCluster host '${hostName}'. Scale down or drain from target cluster first.`,
      );
    }
    this.hosts.delete(hostName);
    this.addLog(
      'ironic-redirect',
      'bmo',
      `Decommissioned BareMetalHost '${hostName}' from Metal3 Ironic inventory.`,
      'info',
      `[bmo:delete] BareMetalHost/${hostName} removed`,
      hostName,
    );
    return true;
  }

  public getSiteNetworkLld(): SiteNetworkLLD {
    return JSON.parse(JSON.stringify(this.siteNetworkLld));
  }

  public importSiteNetworkLld(input: {
    raw_content?: string;
    format?: 'json' | 'csv' | 'yaml' | 'auto';
    site_name?: string;
    lld_version?: string;
    pod_cidr?: string;
    service_cidr?: string;
    sriov_vlan_id?: number;
    dns_servers?: string[] | string;
    ntp_servers?: string[] | string;
    planes?: Partial<Record<SiteNetworkPlaneKey, Partial<NetworkPlaneLLD>>>;
  }): SiteNetworkLLD {
    const rawParsed = input.raw_content ? parseRawSiteNetworkLld(input.raw_content, input.format) : {};
    const mergedSource = {
      ...rawParsed,
      ...input,
      site_name: rawParsed.site_name || (input.site_name && input.site_name !== 'default-airgap-baseline' ? input.site_name : undefined) || 'field-datacenter-lld',
      planes: {
        ...(rawParsed.planes || {}),
        ...(input.planes || {}),
      },
    };

    const base = createDefaultSiteNetworkLLD();
    const nextPlanes: Record<SiteNetworkPlaneKey, NetworkPlaneLLD> = JSON.parse(JSON.stringify(base.planes));
    const planeKeys: SiteNetworkPlaneKey[] = [
      'bmc_oob',
      'pxe_provisioning',
      'k8s_init',
      'external_data',
      'ovs_dpdk',
      'roce_v2',
      'rook_ceph_external',
      'rook_ceph_init',
    ];

    for (const key of planeKeys) {
      const override = mergedSource.planes?.[key];
      if (!override) continue;
      if (override.vlan_id !== undefined) {
        const vlan = Number(override.vlan_id);
        if (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094) {
          throw new Error(`Invalid VLAN ID '${override.vlan_id}' for plane '${key}' (must be 1-4094).`);
        }
        nextPlanes[key].vlan_id = vlan;
      }
      if (override.cidr !== undefined) {
        const cidrStr = String(override.cidr).trim();
        if (key === 'ovs_dpdk' && cidrStr) {
          throw new Error('OVS-DPDK is an L2-only fabric and cannot define a CIDR.');
        }
        if (key === 'ovs_dpdk' && !cidrStr) {
          nextPlanes[key].cidr = '';
        } else {
          if (!parseIpv4CidrRange(cidrStr)) {
            throw new Error(`Invalid IPv4 CIDR '${cidrStr}' for plane '${key}'.`);
          }
          nextPlanes[key].cidr = cidrStr;
        }
      }
      if (override.gateway !== undefined) {
        const gwStr = String(override.gateway).trim();
        if (key === 'ovs_dpdk' && gwStr) {
          throw new Error('OVS-DPDK is an L2-only fabric and cannot define a gateway.');
        }
        if (key === 'ovs_dpdk' && !gwStr) {
          nextPlanes[key].gateway = '';
        } else {
          if (!isValidIpv4(gwStr)) {
            throw new Error(`Invalid gateway IPv4 address '${gwStr}' for plane '${key}'.`);
          }
          nextPlanes[key].gateway = gwStr;
        }
      }
      if (override.mtu !== undefined) {
        const mtu = Number(override.mtu);
        if (!Number.isInteger(mtu) || mtu < 576 || mtu > 9216) {
          throw new Error(`Invalid MTU '${override.mtu}' for plane '${key}' (must be 576-9216).`);
        }
        nextPlanes[key].mtu = mtu;
      }
      if (override.enabled !== undefined) nextPlanes[key].enabled = Boolean(override.enabled);
      if (override.service_interface !== undefined) nextPlanes[key].service_interface = String(override.service_interface).trim() || undefined;
      if (Array.isArray(override.interfaces)) nextPlanes[key].interfaces = override.interfaces.map((i: string) => String(i).trim()).filter(Boolean);
      if (Array.isArray(override.pci_addresses)) nextPlanes[key].pci_addresses = override.pci_addresses.map((i: string) => String(i).trim().toLowerCase()).filter(Boolean);
      if (override.driver_binding !== undefined) nextPlanes[key].driver_binding = override.driver_binding;
      if (override.rdma !== undefined) nextPlanes[key].rdma = override.rdma;
      if (override.ovs_dpdk !== undefined) nextPlanes[key].ovs_dpdk = override.ovs_dpdk;
    }

    const fabricKeys: SiteNetworkPlaneKey[] = ['external_data', 'ovs_dpdk', 'roce_v2'];
    const hasPhysicalFabric = fabricKeys.some((key) => nextPlanes[key].interfaces.length > 0 || (nextPlanes[key].pci_addresses || []).length > 0);
    const isFabricEnabled = (key: SiteNetworkPlaneKey): boolean => {
      const plane = nextPlanes[key];
      if (key === 'external_data') return true;
      const explicitlyEnabled = plane.enabled === true;
      const hasInterfaces = plane.interfaces.length > 0 || (plane.pci_addresses || []).length > 0;
      if (plane.enabled === false) return hasInterfaces; // explicit config wins over a stale toggle
      return explicitlyEnabled || hasInterfaces;
    };
    const enabledFabricKeys = fabricKeys.filter(isFabricEnabled);
    if (!enabledFabricKeys.includes('external_data')) throw new Error("Business data plane 'external_data' cannot be disabled.");
    const assignedInterfaces = new Map<string, SiteNetworkPlaneKey>();
    const assignedPci = new Map<string, SiteNetworkPlaneKey>();
    for (const key of planeKeys) {
      const plane = nextPlanes[key];
      for (const iface of plane.interfaces) {
        const normalized = iface.trim().toLowerCase();
        if (!normalized) continue;
        const owner = assignedInterfaces.get(normalized);
        if (owner) throw new Error(`Physical interface '${iface}' is assigned to both '${owner}' and '${key}'.`);
        assignedInterfaces.set(normalized, key);
      }
      for (const bdf of plane.pci_addresses || []) {
        const normalized = bdf.trim().toLowerCase();
        if (!/^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/.test(normalized)) {
          throw new Error(`Invalid PCI BDF '${bdf}' for plane '${key}'.`);
        }
        const owner = assignedPci.get(normalized);
        if (owner) throw new Error(`PCI device '${bdf}' is assigned to both '${owner}' and '${key}'.`);
        assignedPci.set(normalized, key);
      }
    }
    if (hasPhysicalFabric) {
      for (const key of enabledFabricKeys) {
        const plane = nextPlanes[key];
        const pciList = plane.pci_addresses || [];
        if (!plane.interfaces.length || (key !== 'external_data' && !pciList.length)) {
          throw new Error(`Plane '${key}' is enabled and requires interface names${key === 'external_data' ? '' : ' and PCI BDFs'}.`);
        }
      }
    }
    if (isFabricEnabled('ovs_dpdk')) {
      if (nextPlanes.ovs_dpdk.driver_binding !== 'vfio-pci') throw new Error('OVS-DPDK interfaces must use vfio-pci driver binding.');
      if (nextPlanes.ovs_dpdk.cidr.trim() || nextPlanes.ovs_dpdk.gateway.trim()) throw new Error('OVS-DPDK is an L2-only fabric and cannot define a CIDR or gateway.');
      if ((nextPlanes.ovs_dpdk.service_interface || 'bond-data') !== 'bond-data') throw new Error("OVS-DPDK service_interface must be 'bond-data'; DPDK NICs are never reused for services.");
    }
    if (isFabricEnabled('roce_v2')) {
      if (nextPlanes.roce_v2.driver_binding !== 'mlx5_core' || nextPlanes.roce_v2.rdma?.transport !== 'RoCEv2') throw new Error('RoCEv2 interfaces must use mlx5_core and the RoCEv2 transport.');
    }
    // Reject overlapping CIDRs between distinct network planes
    const ranges = planeKeys
      .filter((key) => key !== 'ovs_dpdk')
      .map((key) => ({
        key,
        cidr: nextPlanes[key].cidr,
        range: parseIpv4CidrRange(nextPlanes[key].cidr)!,
      }));
    for (let i = 0; i < ranges.length; i++) {
      for (let j = i + 1; j < ranges.length; j++) {
        const a = ranges[i];
        const b = ranges[j];
        if (a.range.start <= b.range.end && b.range.start <= a.range.end) {
          throw new Error(`LLD CIDR conflict: plane '${a.key}' (${a.cidr}) overlaps with '${b.key}' (${b.cidr}).`);
        }
      }
    }

    const podCidr = String(mergedSource.pod_cidr || base.pod_cidr).trim();
    const serviceCidr = String(mergedSource.service_cidr || base.service_cidr).trim();
    if (!parseIpv4CidrRange(podCidr)) throw new Error(`Invalid Pod CIDR '${podCidr}'.`);
    if (!parseIpv4CidrRange(serviceCidr)) throw new Error(`Invalid Service CIDR '${serviceCidr}'.`);

    const sriovVlan = mergedSource.sriov_vlan_id !== undefined ? Number(mergedSource.sriov_vlan_id) : base.sriov_vlan_id;
    if (!Number.isInteger(sriovVlan) || sriovVlan < 1 || sriovVlan > 4094) {
      throw new Error(`Invalid SR-IOV VLAN ID '${sriovVlan}'.`);
    }

    const normalizeList = (v: any, fallback: string[]) =>
      Array.isArray(v)
        ? v.map((x) => String(x).trim()).filter(Boolean)
        : typeof v === 'string' && v.trim()
          ? v.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
          : fallback;

    this.siteNetworkLld = {
      mode: 'SITE_LLD',
      site_name: String(mergedSource.site_name || 'field-datacenter-lld').trim(),
      lld_version: String(mergedSource.lld_version || `lld-${Date.now().toString().slice(-6)}`).trim(),
      imported_format:
        rawParsed?.imported_format || (input.raw_content ? 'JSON' : 'FORM'),
      imported_at: new Date().toISOString(),
      pod_cidr: podCidr,
      service_cidr: serviceCidr,
      dns_servers: normalizeList(mergedSource.dns_servers, base.dns_servers),
      ntp_servers: normalizeList(mergedSource.ntp_servers, base.ntp_servers),
      sriov_vlan_id: sriovVlan,
      planes: nextPlanes,
    };

    // Sync ephNode networks & underlay Kube-OVN metadata
    this.ephNode.networks = {
      pxe_provisioning_cidr: `${nextPlanes.pxe_provisioning.cidr} (VLAN ${nextPlanes.pxe_provisioning.vlan_id} - Site LLD iPXE)`,
      bmc_oob_cidr: `${nextPlanes.bmc_oob.cidr} (VLAN ${nextPlanes.bmc_oob.vlan_id} - Site LLD Redfish OOB)`,
      control_plane_uplink: `${nextPlanes.k8s_init.cidr} (VLAN ${nextPlanes.k8s_init.vlan_id} - K8s Control/Init)`,
    };

    const underlaySubnet = this.kubeOvnSubnets.get('vnf-underlay-vlan200');
    if (underlaySubnet) {
      underlaySubnet.vlan_id = nextPlanes.external_data.vlan_id;
      underlaySubnet.cidr = nextPlanes.external_data.cidr;
      underlaySubnet.gateway = nextPlanes.external_data.gateway;
    }

    this.addLog(
      'k8s-install',
      'calico-multus-cni',
      `[Site-LLD] Imported network design '${this.siteNetworkLld.site_name}' (${this.siteNetworkLld.imported_format}): K8sInit VLAN ${nextPlanes.k8s_init.vlan_id} (${nextPlanes.k8s_init.cidr}), Data VLAN ${nextPlanes.external_data.vlan_id} (${nextPlanes.external_data.cidr}), PXE VLAN ${nextPlanes.pxe_provisioning.vlan_id}`,
      'success',
      `[metal3:network-lld] mode=SITE_LLD site=${this.siteNetworkLld.site_name} planes=6 validated`,
    );

    return this.getSiteNetworkLld();
  }

  public resetSiteNetworkLld(): SiteNetworkLLD {
    this.siteNetworkLld = createDefaultSiteNetworkLLD();
    this.ephNode.networks = {
      pxe_provisioning_cidr: '172.22.0.0/24 (VLAN 101 - iPXE toram / TFTP / DHCP)',
      bmc_oob_cidr: '192.168.100.0/24 (VLAN 100 - IPMI / Redfish Out-of-Band)',
      control_plane_uplink: '10.200.0.0/24 (VLAN 200 - AI Studio Control Plane mTLS)',
    };
    const underlaySubnet = this.kubeOvnSubnets.get('vnf-underlay-vlan200');
    if (underlaySubnet) {
      underlaySubnet.vlan_id = 200;
      underlaySubnet.cidr = '10.250.10.0/24';
      underlaySubnet.gateway = '10.250.10.1';
    }
    this.addLog(
      'k8s-install',
      'calico-multus-cni',
      `[Site-LLD] Cleared site LLD override; restored System Default VLANs (100/101/200/300/301) and baseline CIDRs`,
      'info',
      `[metal3:network-lld] mode=SYSTEM_DEFAULT restored`,
    );
    return this.getSiteNetworkLld();
  }

  public getEffectiveDualNetworkSpec() {
    const lld = this.siteNetworkLld;
    return {
      mode: lld.mode,
      site_name: lld.site_name,
      lld_version: lld.lld_version,
      pod_cidr: lld.pod_cidr,
      service_cidr: lld.service_cidr,
      sriov_vlan_id: lld.sriov_vlan_id,
      control_network: {
        vlan: lld.planes.k8s_init.vlan_id,
        vlan_id: lld.planes.k8s_init.vlan_id,
        cidr: lld.planes.k8s_init.cidr,
        subnet: lld.planes.k8s_init.cidr,
        gateway: lld.planes.k8s_init.gateway,
        mtu: lld.planes.k8s_init.mtu,
        interfaces: lld.planes.k8s_init.interfaces,
        interface_name: `${lld.planes.k8s_init.interfaces.join(', ')} (Management NIC)`,
        bandwidth: lld.planes.k8s_init.bandwidth || '2x 10Gbps Bonded',
        purpose: lld.planes.k8s_init.purpose,
        purpose_zh: lld.planes.k8s_init.purpose_zh,
        traffic_type: 'Low latency, high reliability control packets',
      },
      data_network: {
        vlan: lld.planes.external_data.vlan_id,
        vlan_id: lld.planes.external_data.vlan_id,
        cidr: lld.planes.external_data.cidr,
        subnet: lld.planes.external_data.cidr,
        gateway: lld.planes.external_data.gateway,
        mtu: lld.planes.external_data.mtu,
        interfaces: lld.planes.external_data.interfaces,
        interface_name: `${lld.planes.external_data.interfaces.join(' / ')} (General Workload Data)`,
        bandwidth: lld.planes.external_data.bandwidth || 'Dedicated workload data uplink',
        purpose: lld.planes.external_data.purpose,
        purpose_zh: lld.planes.external_data.purpose_zh,
        traffic_type: `Workload data, MTU ${lld.planes.external_data.mtu}`,
      },
      ovs_dpdk_network: { ...lld.planes.ovs_dpdk, pci_addresses: lld.planes.ovs_dpdk.pci_addresses || [] },
      roce_v2_network: { ...lld.planes.roce_v2, pci_addresses: lld.planes.roce_v2.pci_addresses || [] },
      planes: lld.planes,
    };
  }

  public createTargetCluster(params: {
    name: string;
    k8s_version: string;
    cni: string;
    gpu_operator: string;
    boot_image?: string;
    use_system_default_network?: boolean;
    scale: {
      control_plane_nodes: number;
      worker_nodes: number;
      gpu_nodes: number;
    };
  }): TargetCluster {
    const id = `cluster_${params.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString().slice(-4)}`;
    const total_nodes = params.scale.control_plane_nodes + params.scale.worker_nodes;
    const netSource: SiteNetworkLLD = params.use_system_default_network
      ? createDefaultSiteNetworkLLD()
      : JSON.parse(JSON.stringify(this.siteNetworkLld));

    const newCluster: TargetCluster = {
      id,
      name: params.name,
      k8s_version: params.k8s_version || 'v1.35.0',
      boot_image: params.boot_image || 'ubuntu-24.04-metal3-master-prebaked.qcow2',
      cni: params.cni || 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK',
      gpu_operator: params.gpu_operator || 'NVIDIA GPU Operator v24.6.0',
      scale: {
        ...params.scale,
        total_nodes,
      },
      status: 'DISCOVERING_HARDWARE',
      progress_percent: 15,
      current_stage: 'Phase 1/7: BMC Hardware Discovery & RAID0 Clean Steps',
      stages: [
        {
          id: 'stage_1',
          name: 'BMC Hardware Discovery & RAID0 Clean Steps',
          status: 'RUNNING',
          description: `Ironic inspecting ${total_nodes} baremetal hosts and applying BIOS profile`,
        },
        {
          id: 'stage_2',
          name: 'Ironic HTTP VirtualMedia OS Streaming',
          status: 'PENDING',
          description: `Streaming immutable OS image (${params.boot_image || 'pre-baked OS'}) over VLAN ${netSource.planes.pxe_provisioning.vlan_id} (${netSource.planes.pxe_provisioning.cidr})`,
        },
        {
          id: 'stage_3',
          name: 'Target HA Control Plane Init',
          status: 'PENDING',
          description: `Kubeadm initializing stacked etcd on ${params.scale.control_plane_nodes} masters (${netSource.planes.k8s_init.cidr} VLAN ${netSource.planes.k8s_init.vlan_id})`,
        },
        {
          id: 'stage_4',
          name: 'Massive Worker Join Wave',
          status: 'PENDING',
          description: `Parallel token distribution to ${params.scale.worker_nodes} baremetal nodes`,
        },
        {
          id: 'stage_5',
          name: 'Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV',
          status: 'PENDING',
          description: `Applying ${netSource.mode} (${netSource.site_name}): Data VLAN ${netSource.planes.external_data.vlan_id} (${netSource.planes.external_data.cidr}), Pod ${netSource.pod_cidr}`,
        },
        {
          id: 'stage_6',
          name: 'NVIDIA GPU Operator & NVLink FabricManager',
          status: 'PENDING',
          description: `Provisioning ${params.scale.gpu_nodes * 8} NVIDIA H100 GPUs`,
        },
        {
          id: 'stage_7',
          name: 'Cluster API Metal3 Pivot to Target K8s',
          status: 'PENDING',
          description: 'Pivot CAPI controllers and BareMetalHost CRDs to target cluster',
        },
      ],
      network_design: {
        mode: netSource.mode,
        site_name: netSource.site_name,
        lld_version: netSource.lld_version,
        pod_cidr: netSource.pod_cidr,
        service_cidr: netSource.service_cidr,
        sriov_vlan_id: netSource.sriov_vlan_id,
        planes: netSource.planes,
        applied_at: new Date().toISOString(),
      },
      api_endpoint: `https://10.200.0.${Math.floor(Math.random() * 50) + 100}:6443`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    this.clusters.set(id, newCluster);

    this.addLog(
      'agent',
      'eph-agent',
      `Control Plane instructed Eph-Node AI Agent to deploy target cluster '${params.name}' with ${total_nodes} baremetal nodes (${netSource.mode}: ${netSource.site_name})`,
      'info',
      `[eph-agent:cluster-deploy] Started orchestration of ${total_nodes} nodes for ${params.name} network_mode=${netSource.mode}`
    );

    this.addLog(
      'k8s-install',
      'k8s-kubeadm',
      `Cluster deployment pipeline '${params.name}' dispatched [Network=${netSource.mode}, K8sInit=VLAN ${netSource.planes.k8s_init.vlan_id} ${netSource.planes.k8s_init.cidr}, Data=VLAN ${netSource.planes.external_data.vlan_id} ${netSource.planes.external_data.cidr}]`,
      'info',
      `[k8s-install:pipeline] Target Kubernetes version: ${newCluster.k8s_version}, CNI: ${newCluster.cni}`
    );

    return newCluster;
  }

  public triggerPivot(clusterId: string): { success: boolean; message: string } {
    const cluster = this.clusters.get(clusterId);
    if (!cluster) {
      throw new Error(`Target Cluster '${clusterId}' not found`);
    }

    cluster.status = 'PIVOTING';
    cluster.current_stage = 'Phase 7/7: Transferring Cluster API & Metal3 CRDs to Target K8s Control Plane';
    cluster.progress_percent = 95;

    this.ephNode.status = 'PIVOTING';

    this.addLog(
      'agent',
      'capi-metal3',
      `Initiating CAPI Pivot from Eph-Node bootstrap cluster to target cluster ${cluster.name} (${cluster.api_endpoint})`,
      'info',
      `[capi-metal3:pivot] clusterctl move --to-kubeconfig target-cluster.kubeconfig`
    );

    setTimeout(() => {
      cluster.status = 'HEALTHY_OPERATIONAL';
      cluster.progress_percent = 100;
      cluster.current_stage = 'Target Baremetal Kubernetes Cluster Fully Operational & Self-Hosting';
      cluster.stages.forEach(s => (s.status = 'COMPLETED'));

      this.ephNode.status = 'STANDBY_POST_PIVOT';

      this.addLog(
        'agent',
        'eph-agent',
        `CAPI Pivot SUCCEEDED! BareMetalHost CRD ownership migrated to target cluster. Eph-Node placed in STANDBY.`,
        'success',
        `[eph-agent:pivot] Target cluster is now self-hosting all Metal3 & CAPM3 CRD operators`
      );
    }, 3000);

    return {
      success: true,
      message: `CAPI Pivot initiated by Eph-Node AI Agent to target cluster '${cluster.name}'. Resources transferring.`,
    };
  }

  public executeAgentCommand(command: string): {
    command: string;
    decision: string;
    actions_taken: string[];
    log_event: Metal3LogEvent;
  } {
    const ts = new Date().toISOString();
    let decision = '';
    const actionsTaken: string[] = [];
    let streamType: LogStreamType = 'agent';

    const lower = command.toLowerCase();

    if (lower.includes('inspect') || lower.includes('discover') || lower.includes('check')) {
      decision = 'Eph-Node AI Agent dispatched out-of-band Redfish chassis discovery across BMC VLAN 100.';
      actionsTaken.push('Probed Redfish endpoints at 192.168.100.1-100');
      actionsTaken.push('Queried Dell iDRAC / Supermicro BMC PCIe inventory: 480x NVIDIA H100 SXM5 detected');
      actionsTaken.push('Verified dual-port 400Gbps ConnectX-7 link carrier: 100% Signal Quality');
      streamType = 'ironic-redirect';
    } else if (lower.includes('pxe') || lower.includes('tftp') || lower.includes('boot') || lower.includes('dhcp')) {
      decision = 'Eph-Node AI Agent tuned dnsmasq TFTP block size and validated iPXE bootloader chain.';
      actionsTaken.push('Adjusted TFTP blksize to 1468 bytes for fast kernel streaming');
      actionsTaken.push('Verified DHCP lease reservation for target baremetal MAC table');
      actionsTaken.push('Validated HTTP Apache image server md5 checksums for ubuntu-24.04-metal3.qcow2');
      streamType = 'ironic-redirect';
    } else if (lower.includes('kubeadm') || lower.includes('k8s') || lower.includes('join') || lower.includes('install')) {
      decision = 'Eph-Node AI Agent orchestrated Kubernetes bootstrap and token distribution.';
      actionsTaken.push('Generated kubeadm join token with 2h expiration');
      actionsTaken.push('Pushed join command to worker node inventory via SSH/cloud-init channel');
      actionsTaken.push('Verified stacked etcd cluster health across 3 control plane nodes');
      streamType = 'k8s-install';
    } else if (lower.includes('roce') || lower.includes('infiniband') || lower.includes('mtu') || lower.includes('calico') || lower.includes('ovs') || lower.includes('dpdk') || lower.includes('multus')) {
      decision = 'Eph-Node AI Agent orchestrated baremetal Multi-CNI (Multus + Calico + OVS-DPDK + Multi-DPDK/SR-IOV) validation.';
      actionsTaken.push('Enforced MTU 9000 (Jumbo Frames) across all ConnectX-7 & DPDK physical interfaces');
      actionsTaken.push('Configured RoCEv2 PFC (Priority Flow Control) on CoS 3 + 1Gi HugePages for vfio-pci');
      actionsTaken.push('Verified Calico BGP peering, OVS-DPDK br-data netdev bridge, and Multus 4-NIC injection');
      streamType = 'k8s-install';
    } else {
      decision = `Eph-Node AI Agent synthesized command: "${command}" and mapped to Metal3/Ironic workflow.`;
      actionsTaken.push('Validated security clearance and agent-to-control-plane mTLS identity');
      actionsTaken.push('Reconciled BareMetalHost CRDs and synchronized Ironic conductor state machine');
      actionsTaken.push('Logged action to audit trail with cryptographic trace hash');
      streamType = 'agent';
    }

    const logEvent = this.addLog(
      streamType,
      'eph-agent',
      `[Control Plane Command] "${command}" -> ${decision}`,
      'success',
      `[eph-agent:exec] command="${command}" decision="${decision}" actions=${actionsTaken.length}`
    );

    this.agentTelemetry.autonomous_decisions_count += 1;
    this.agentTelemetry.last_heartbeat = ts;

    return {
      command,
      decision,
      actions_taken: actionsTaken,
      log_event: logEvent,
    };
  }

  public scaleCluster(clusterId: string, targetScale: { worker_nodes: number; gpu_nodes: number }): TargetCluster {
    const cluster = this.clusters.get(clusterId);
    if (!cluster) {
      throw new Error(`Target Cluster '${clusterId}' not found`);
    }

    const prevWorkers = cluster.scale.worker_nodes;
    const prevGpu = cluster.scale.gpu_nodes;
    const isScaleUp = targetScale.worker_nodes >= prevWorkers;

    if (isScaleUp) {
      cluster.status = 'SCALING_UP';
      cluster.current_stage = `AI Agent Elastic Scale-Up: Provisioning +${targetScale.worker_nodes - prevWorkers} nodes into cluster pool`;

      // Find available or unassigned nodes to join cluster
      for (const host of this.hosts.values()) {
        if (host.provisioning_status === 'Available' || host.provisioning_status === 'Preparing') {
          host.power_status = 'ON';
          host.provisioning_status = 'ActiveInCluster';
          host.target_cluster_id = clusterId;
          host.provisioning_progress_percent = 100;
          if (host.assigned_role === 'worker-gpu') {
            host.ip_addresses.target_ip = `10.200.0.${20 + parseInt(host.name.replace(/\D/g, '') || '8')}`;
          }
        }
      }

      this.addLog(
        'agent',
        'eph-agent',
        `Autonomous AI Agent accepted Scale-Up request: Expanding workers from ${prevWorkers} to ${targetScale.worker_nodes} (GPU nodes: ${targetScale.gpu_nodes})`,
        'success',
        `[eph-agent:scale-up] Target cluster=${cluster.name} delta=+${targetScale.worker_nodes - prevWorkers} nodes`
      );

      this.addLog(
        'k8s-install',
        'k8s-kubeadm',
        `Generated ephemeral TLS bootstrap join tokens; distributing cloud-init join payloads to new baremetal nodes`,
        'info',
        `[k8s-kubeadm:join] kubeadm join 10.200.0.100:6443 --token [AUTO_EXPIRING_TOKEN] --discovery-token-ca-cert-hash sha256:...`
      );

      this.addLog(
        'k8s-install',
        'calico-multus-cni',
        `Multus + Calico BGP + OVS-DPDK + Multi-DPDK/SR-IOV attached to new worker nodes (MTU 9000)`,
        'success',
        `[multus-calico-ovs:routing] New node endpoints attached to Calico BGP, OVS-DPDK & SR-IOV datapaths`
      );
    } else {
      cluster.status = 'SCALING_DOWN';
      cluster.current_stage = `AI Agent Graceful Scale-Down: Cordoning & draining -${prevWorkers - targetScale.worker_nodes} nodes`;

      this.addLog(
        'agent',
        'eph-agent',
        `Autonomous AI Agent accepted Scale-Down request: Draining and decommissioning ${prevWorkers - targetScale.worker_nodes} nodes`,
        'warn',
        `[eph-agent:scale-down] Target cluster=${cluster.name} target_workers=${targetScale.worker_nodes}`
      );

      this.addLog(
        'k8s-install',
        'k8s-kubeadm',
        `Executed kubectl cordon & drain across decommission targets; evicted pods rescheduled to healthy nodes`,
        'info',
        `[k8s-kubeadm:drain] Pod eviction completed; nodes cleanly deregistered from control plane`
      );
    }

    cluster.scale.worker_nodes = targetScale.worker_nodes;
    cluster.scale.gpu_nodes = targetScale.gpu_nodes;
    cluster.scale.total_nodes = cluster.scale.control_plane_nodes + targetScale.worker_nodes;
    cluster.updated_at = new Date().toISOString();

    setTimeout(() => {
      cluster.status = 'HEALTHY_OPERATIONAL';
      cluster.current_stage = `Cluster Healthy & Operational at ${cluster.scale.total_nodes} nodes (${cluster.scale.gpu_nodes * 8}x H100 GPUs)`;
    }, 2500);

    this.agentTelemetry.autonomous_decisions_count += 1;
    return cluster;
  }

  public scaleDownSingleNode(clusterId: string, hostName: string): { host: BareMetalHost; cluster: TargetCluster } {
    const cluster = this.clusters.get(clusterId);
    if (!cluster) {
      throw new Error(`Target Cluster '${clusterId}' not found`);
    }

    const host = this.hosts.get(hostName);
    if (!host) {
      throw new Error(`BareMetalHost '${hostName}' not found`);
    }

    this.addLog(
      'agent',
      'eph-agent',
      `Autonomous AI Agent initiating safe cordon & drain on node ${hostName} (${host.rack_location})`,
      'warn',
      `[eph-agent:node-drain] kubectl cordon ${hostName} && kubectl drain ${hostName} --delete-emptydir-data --ignore-daemonsets`,
      hostName
    );

    this.addLog(
      'k8s-install',
      'k8s-kubeadm',
      `Node ${hostName} cordoned and drained. 12 pods evacuated. Node object removed from etcd registry.`,
      'info',
      `[k8s-core:delete] kubectl delete node ${hostName} -> status 200 OK`,
      hostName
    );

    this.addLog(
      'ironic-redirect',
      'ironic-conductor',
      `Ironic executing clean-steps on ${hostName}: NVMe crypto erase, IPMI soft power-off`,
      'info',
      `[ironic-conductor:clean] Clean step wipe_device completed; node returned to available inventory`,
      hostName
    );

    host.power_status = 'OFF';
    host.provisioning_status = 'Available';
    host.target_cluster_id = null;
    host.provisioning_progress_percent = 0;
    host.ip_addresses.target_ip = 'Unassigned (Pool Available)';
    if (host.sensors) {
      host.sensors.power_watts = 42;
    }
    host.serial_console_recent.unshift(
      `[SOL ttyS0] Node safely drained from cluster. System powered down via Redfish.`
    );

    if (host.assigned_role === 'worker-gpu') {
      cluster.scale.gpu_nodes = Math.max(0, cluster.scale.gpu_nodes - 1);
    }
    cluster.scale.worker_nodes = Math.max(0, cluster.scale.worker_nodes - 1);
    cluster.scale.total_nodes = cluster.scale.control_plane_nodes + cluster.scale.worker_nodes;
    cluster.updated_at = new Date().toISOString();

    this.agentTelemetry.autonomous_decisions_count += 1;
    return { host, cluster };
  }

  public getSupportedK8sVersions(): SupportedK8sVersion[] {
    return SUPPORTED_K8S_VERSIONS;
  }

  public upgradeClusterVersion(
    clusterId: string,
    targetVersion: string,
    options?: {
      policy?: 'rolling' | 'canary' | 'batch';
      target_nodes?: string[];
      drain_timeout?: number;
    }
  ): TargetCluster {
    const cluster = this.clusters.get(clusterId);
    if (!cluster) {
      throw new Error(`Target Cluster '${clusterId}' not found`);
    }

    const policy = options?.policy || 'rolling';
    const previousVersion = cluster.k8s_version;
    if (compareK8sSemver(targetVersion, previousVersion) <= 0) {
      throw new Error(
        `Invalid Kubernetes version transition for '${clusterId}': cannot downgrade or re-apply ${targetVersion} over ${previousVersion}`
      );
    }

    cluster.status = 'UPGRADING_VERSION';
    cluster.current_stage = `AI Agent Rolling Upgrade (${policy}): In-place migration from ${previousVersion} to ${targetVersion}`;

    // Update target nodes
    const targetNodeNames = options?.target_nodes && options.target_nodes.length > 0
      ? options.target_nodes
      : Array.from(this.hosts.keys());

    targetNodeNames.forEach(nodeName => {
      const host = this.hosts.get(nodeName);
      if (host) {
        host.k8s_version = targetVersion;
        host.boot_image = `talos-${targetVersion}-metal3.iso`;
        host.upgrade_status = 'HEALTHY_VERIFIED';
        host.serial_console_recent.unshift(
          `[SOL ttyS0] CAPI MachineController: In-place rolling upgrade applied. Kubelet ${targetVersion} synchronized.`,
          `[SOL ttyS0] RoCEv2 Mellanox CX-7 link intact (200Gbps line rate verified). Node Ready at ${targetVersion}.`
        );
      }
    });

    this.addLog(
      'agent',
      'eph-agent',
      `Autonomous AI Agent launched Rolling Version Upgrade (${policy}): ${previousVersion} -> ${targetVersion} across ${targetNodeNames.length} nodes`,
      'info',
      `[eph-agent:upgrade] Pre-flight inspection: etcd quorum healthy, Multus+Calico+OVS-DPDK+SR-IOV compatible, NVIDIA FabricManager ready`
    );

    this.addLog(
      'k8s-install',
      'k8s-kubeadm',
      `Step 1/3: Master CP upgrade: kubeadm upgrade apply ${targetVersion} on bmh-cp-master-01`,
      'info',
      `[kubeadm:upgrade] Control-plane static pods (apiserver, etcd, controller-manager) upgraded to ${targetVersion}`
    );

    this.addLog(
      'k8s-install',
      'k8s-kubeadm',
      `Step 2/3: Master CP upgrade: bmh-cp-master-02 and bmh-cp-master-03 upgraded; stacked etcd raft maintained`,
      'success',
      `[kubeadm:upgrade] HA Control Plane quorum 3/3 online at ${targetVersion}`
    );

    this.addLog(
      'k8s-install',
      'k8s-kubeadm',
      `Step 3/3: Rolling worker upgrade: drain -> upgrade kubelet to ${targetVersion} -> uncordon across ${cluster.scale.worker_nodes} workers`,
      'success',
      `[kubeadm:worker-upgrade] All baremetal workers successfully upgraded to ${targetVersion}`
    );

    this.addLog(
      'k8s-install',
      'nvidia-operator',
      `NVIDIA GPU Operator & FabricManager re-verified on Kubernetes ${targetVersion}; CUDA 12.4 healthy`,
      'success',
      `[nvidia-operator:ready] 480x H100 SXM5 GPUs operational`
    );

    cluster.k8s_version = targetVersion;
    cluster.version = targetVersion;
    cluster.updated_at = new Date().toISOString();

    const timer = setTimeout(() => {
      cluster.status = 'HEALTHY_OPERATIONAL';
      cluster.current_stage = `Target Cluster Successfully Upgraded to Kubernetes ${targetVersion} (Self-Hosting & Ready)`;
    }, 2500);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }

    this.agentTelemetry.autonomous_decisions_count += 1;
    return cluster;
  }

  public applyVersionToNodes(
    nodeNames: string[],
    targetVersion: string
  ): { upgraded_nodes: string[]; target_version: string } {
    const upgraded: string[] = [];

    nodeNames.forEach(name => {
      const host = this.hosts.get(name);
      if (host) {
        host.k8s_version = targetVersion;
        host.boot_image = `talos-${targetVersion}-metal3.iso`;
        host.upgrade_status = 'HEALTHY_VERIFIED';
        host.serial_console_recent.unshift(
          `[SOL ttyS0] CAPI Targeted Node Pivot: Successfully upgraded to ${targetVersion}.`,
          `[SOL ttyS0] kubelet[${Date.now().toString().slice(-4)}]: Node ${host.name} Ready on K8s ${targetVersion}`
        );
        upgraded.push(name);
      }
    });

    this.addLog(
      'k8s-install',
      'capi-metal3',
      `Targeted Node Version Apply: ${upgraded.join(', ')} upgraded to Kubernetes ${targetVersion}`,
      'success',
      `[capi:node-upgrade] ${upgraded.length} nodes successfully transitioned to ${targetVersion}`
    );

    this.agentTelemetry.autonomous_decisions_count += 1;
    return { upgraded_nodes: upgraded, target_version: targetVersion };
  }

  public seedAlerts() {
    // Seed 1 initial proactive alert on the real 8th GPU supernode (bmh-gpu-supernode-08, BMC 192.168.100.28)
    const targetHostName = this.hosts.has('bmh-gpu-supernode-08')
      ? 'bmh-gpu-supernode-08'
      : Array.from(this.hosts.keys()).pop() || 'bmh-gpu-supernode-08';
    const failedHost = this.hosts.get(targetHostName);
    const prevProvisioning = failedHost?.provisioning_status || 'Available';
    const prevPower = failedHost?.power_status || 'OFF';
    if (failedHost) {
      failedHost.provisioning_status = 'Provisioning Failed';
      failedHost.error_message = 'iPXE UEFI TFTP Timeout: Error PXE-E32 while fetching vmlinuz kernel artifact from eph-node:69';
      failedHost.sensors.system_health = 'WARNING';
      failedHost.sensors.cpu_temp_c = 44;
      failedHost.serial_console_recent.unshift(
        `[SOL ttyS0] PXE-E32: TFTP open timeout fetching http://172.22.0.10:69/vmlinuz on VLAN 101`,
        `[SOL ttyS0] ironic-conductor: Provisioning failed at step 4 (deploy.deploy_kernel_ramdisk)`
      );
    }

    const alert: HostAlert = {
      id: 'alt_bmh_failed_08',
      host_name: targetHostName,
      severity: 'CRITICAL',
      status: 'ACTIVE',
      rule: 'PROVISIONING_FAILED',
      title: '裸机节点装机中断: UEFI iPXE TFTP 传输超时',
      title_en: 'BareMetal Provisioning Failed: UEFI iPXE TFTP Stream Timeout',
      message: `节点 ${targetHostName} 在 Ironic OS 镜像流下发阶段超时 (PXE-E32)。网卡未能自 TFTP 服务拉取 vmlinuz 内核。`,
      message_en: `Host ${targetHostName} timed out during Ironic OS stream (PXE-E32). Boot NIC failed to load vmlinuz artifact.`,
      error_code: 'E_IRONIC_IPXE_TIMEOUT',
      previous_provisioning_status: prevProvisioning === 'Provisioning Failed' ? 'Available' : prevProvisioning,
      previous_power_status: prevPower,
      diagnostics: {
        phase: 'Provisioning Failed (Ironic Conductor Step 4)',
        bmc_ip: failedHost?.ip_addresses?.bmc_ip || '192.168.100.28',
        temperature_c: 44,
        error_detail: 'iPXE dhcp negotiation succeeded on VLAN 101, but TFTP read ack packet lost after 30000ms.',
        suggested_remediation: 'Power cycle via Redfish, reset boot device order to UEFI PXE, and force-retry Ironic inspection.',
      },
      detected_at: new Date(Date.now() - 360000).toISOString(),
      dispatched_channels: [],
    };

    this.alerts.set(alert.id, alert);
  }

  public getAlerts(): HostAlert[] {
    return Array.from(this.alerts.values()).sort(
      (a, b) => new Date(b.detected_at).getTime() - new Date(a.detected_at).getTime()
    );
  }

  public simulateAlert(hostName?: string, rule?: 'PROVISIONING_FAILED' | 'NODE_DEGRADED'): HostAlert {
    const isDegraded =
      rule === 'NODE_DEGRADED'
        ? true
        : rule === 'PROVISIONING_FAILED'
          ? false
          : Math.random() > 0.5;

    const activeHostNames = new Set(
      Array.from(this.alerts.values())
        .filter((a) => a.status !== 'RESOLVED')
        .map((a) => a.host_name),
    );

    let target = hostName ? this.hosts.get(hostName) : undefined;
    if (!target) {
      const nonCp = Array.from(this.hosts.values()).filter((h) => h.assigned_role !== 'control-plane');
      const unalerted = nonCp.filter((h) => !activeHostNames.has(h.name));
      const preferredPool = isDegraded
        ? unalerted.filter((h) => h.provisioning_status === 'ActiveInCluster')
        : unalerted.filter((h) => h.provisioning_status !== 'ActiveInCluster');
      const candidates = preferredPool.length > 0 ? preferredPool : unalerted.length > 0 ? unalerted : nonCp;
      target = candidates[0] || Array.from(this.hosts.values())[0];
    }

    if (!target) {
      throw new Error('No baremetal hosts registered for alert simulation.');
    }

    const prevProvisioning =
      target.provisioning_status === 'Degraded' || target.provisioning_status === 'Provisioning Failed'
        ? isDegraded
          ? 'ActiveInCluster'
          : 'Available'
        : target.provisioning_status;
    const prevPower = target.power_status;
    const alertId = `alt_${target.name}_${Date.now().toString(36)}`;

    if (isDegraded) {
      target.provisioning_status = 'Degraded';
      target.error_message = 'Hardware health degraded: NVMe wear-out endurance reached 91% and thermal throttling active.';
      target.sensors.system_health = 'CRITICAL';
      target.sensors.cpu_temp_c = 86;
      target.sensors.fan_speed_rpm = Math.min(target.sensors.fan_speed_rpm, 4200);
      target.serial_console_recent.unshift(
        `[SOL ttyS0] thermal_zone0: CPU package temperature exceeded threshold (86°C >= 82°C)`,
        `[SOL ttyS0] smartd: /dev/nvme0n1 spare endurance warning detected (91% used)`
      );
    } else {
      target.provisioning_status = 'Provisioning Failed';
      target.error_message = 'Ironic clean-steps failed: crypto disk erase command timed out on /dev/nvme0n1.';
      target.sensors.system_health = 'WARNING';
      target.serial_console_recent.unshift(
        `[SOL ttyS0] ipa-ramdisk: clean-step hardware.erase_devices_metadata timed out after 180s on /dev/nvme0n1`,
        `[SOL ttyS0] ironic-conductor: Transitioning node ${target.name} to 'deploy failed' -> Provisioning Failed`
      );
    }

    const alert: HostAlert = {
      id: alertId,
      host_name: target.name,
      severity: isDegraded ? 'CRITICAL' : 'WARNING',
      status: 'ACTIVE',
      rule: isDegraded ? 'NODE_DEGRADED' : 'PROVISIONING_FAILED',
      title: isDegraded ? `节点 ${target.name} 运行态性能严重降级 (Degraded)` : `节点 ${target.name} 引导装机失败 (Provisioning Failed)`,
      title_en: isDegraded ? `Node ${target.name} Performance Degraded (Thermal & SMART)` : `Node ${target.name} BareMetal Provisioning Failed`,
      message: isDegraded
        ? `检测到物理主机 ${target.name} CPU 核心温度过热 (86°C) 且 NVMe 介质健康度报警。`
        : `节点 ${target.name} 经 Ironic 编排时发生异常，磁盘清理擦除超时。`,
      message_en: isDegraded
        ? `Node ${target.name} CPU temperature critical (86°C) and NVMe SMART endurance warning.`
        : `Node ${target.name} failed during Ironic clean-steps: crypto erase timed out.`,
      error_code: isDegraded ? 'E_HARDWARE_THERMAL_THROTTLE' : 'E_IRONIC_CLEAN_STEP_FAIL',
      previous_provisioning_status: prevProvisioning,
      previous_power_status: prevPower,
      diagnostics: {
        phase: target.provisioning_status,
        bmc_ip: target.ip_addresses?.bmc_ip,
        temperature_c: target.sensors?.cpu_temp_c,
        error_detail: target.error_message || 'Unrecoverable exception in remote baremetal daemon',
        suggested_remediation: isDegraded
          ? 'Trigger AI Agent Autonomous Remediation to apply Redfish High-Efficiency cooling, cordon degraded workloads, and verify NVMe ECC/SMART health.'
          : 'Trigger AI Agent Autonomous Remediation to release stuck Ironic clean-step locks, issue Redfish ForceRestart, and re-queue clean metadata wipe.',
      },
      detected_at: new Date().toISOString(),
      dispatched_channels: [],
    };

    this.alerts.set(alert.id, alert);

    this.addLog(
      'agent',
      'eph-agent',
      `[PROACTIVE_WATCHDOG] Node alert triggered for ${target.name} (${alert.rule})`,
      'error',
      `[alert-engine] Severity: ${alert.severity}. Diagnostic code: ${alert.error_code}`
    );

    return alert;
  }

  public autoRemediateAlert(alertId: string): {
    success: boolean;
    actions_taken: string[];
    remediation_report: HostAlertRemediationReport;
    alert: HostAlert;
    host: BareMetalHost;
  } {
    const alert = this.alerts.get(alertId);
    if (!alert) {
      throw new Error(`Alert '${alertId}' not found`);
    }

    const host = this.hosts.get(alert.host_name);
    if (!host) {
      throw new Error(`Host '${alert.host_name}' not found`);
    }

    const startedAt = new Date().toISOString();
    alert.status = 'RESOLVING';

    let strategy = 'IRONIC_REDFISH_PROVISION_RECOVERY';
    let rootCause = 'Transient out-of-band BMC/Ironic lock detected.';
    let rootCauseZh = '检测到带外 BMC 与 Ironic 编排瞬时锁死异常。';
    let restoredStatus: ProvisioningStatus =
      alert.previous_provisioning_status &&
      alert.previous_provisioning_status !== 'Provisioning Failed' &&
      alert.previous_provisioning_status !== 'Degraded'
        ? alert.previous_provisioning_status
        : 'Available';
    let steps: HostAlertRemediationStep[] = [];
    let actions: string[] = [];

    if (alert.error_code === 'E_IRONIC_IPXE_TIMEOUT') {
      strategy = 'IPXE_TFTP_REDFISH_PXE_RECOVERY';
      rootCause = `PXE-E32 TFTP timeout on ${host.ip_addresses?.provisioning_ip || 'provisioning NIC'} while pulling kernel stream from eph-node:69.`;
      rootCauseZh = `节点网卡 (${host.boot_mac_address}) 在 VLAN 101 拉取 TFTP 内核流时出现 30000ms ACK 超时。`;
      restoredStatus =
        alert.previous_provisioning_status === 'ActiveInCluster' ? 'ActiveInCluster' : 'Available';
      actions = [
        `1. Inspected Redfish EthernetInterface & dnsmasq TFTP/HTTP stream health on ${host.ip_addresses?.bmc_ip || host.bmc_address}`,
        `2. Flushed stale DHCP/PXE lease for MAC ${host.boot_mac_address} and enabled HTTP boot blocksize fallback (MTU 1500)`,
        `3. Set Redfish BootSourceOverrideTarget=Pxe (UEFI) & executed ForceRestart`,
        `4. Verified vmlinuz/initrd SHA-256 checksum delivery from eph-node artifact server and completed Ironic Inspect`,
        `5. Restored host '${host.name}' to '${restoredStatus}' (Temp 39°C, Health OK)`,
      ];
      steps = [
        {
          step: 1,
          phase: 'Root-Cause Triage',
          tool: 'ironic.tftp_stream_probe',
          result: 'PASS',
          detail: `Detected packet loss on TFTP port 69 for MAC ${host.boot_mac_address}; switched boot path to HTTP chainload`,
          detail_zh: `定位 MAC ${host.boot_mac_address} 在 TFTP 69 端口丢包，切换为 iPXE HTTP 流式拉取`,
        },
        {
          step: 2,
          phase: 'Out-of-Band BMC Recovery',
          tool: 'redfish.chassis_boot_pxe_reset',
          result: 'PASS',
          detail: `Redfish BootSourceOverride=UEFI Pxe + ForceRestart accepted by ${host.ip_addresses?.bmc_ip || host.bmc_address}`,
          detail_zh: `已向 BMC (${host.ip_addresses?.bmc_ip || host.bmc_address}) 下发 UEFI PXE 启动覆盖与带外热重启`,
        },
        {
          step: 3,
          phase: 'Post-Heal Verification',
          tool: 'ironic.verify_kernel_sha256',
          result: 'PASS',
          detail: `vmlinuz stream delivered in 1.8s; node transitioned to ${restoredStatus}`,
          detail_zh: `vmlinuz 内核 1.8 秒下发校验通过，节点已恢复为 ${restoredStatus}`,
        },
      ];
      host.sensors.fan_speed_rpm = Math.max(host.sensors.fan_speed_rpm, 7600);
      host.power_status = 'ON';
      host.serial_console_recent.unshift(
        `[SOL ttyS0] eph-agent: Switched iPXE boot chain from TFTP:69 timeout -> HTTP http://172.22.0.10:6180/vmlinuz`,
        `[SOL ttyS0] ironic-inspector: Hardware introspection passed; ${host.name} marked ${restoredStatus}`
      );
    } else if (alert.rule === 'NODE_DEGRADED' || alert.error_code === 'E_HARDWARE_THERMAL_THROTTLE') {
      strategy = 'THERMAL_COOLING_AND_SMART_MITIGATION';
      rootCause = 'CPU thermal threshold (86°C) & NVMe spare endurance drift caused active node degradation.';
      rootCauseZh = '物理机 CPU 封装温度飙升至 86°C 触发降频保护，并伴随 NVMe 介质寿命预警。';
      restoredStatus =
        alert.previous_provisioning_status && alert.previous_provisioning_status !== 'Degraded'
          ? alert.previous_provisioning_status
          : 'ActiveInCluster';
      actions = [
        `1. Captured Redfish Thermal & SMART sensor snapshot via ${host.ip_addresses?.bmc_ip || host.bmc_address}`,
        `2. Boosted chassis fan curve to High-Efficiency (15,400 RPM) and balanced CPU power cap`,
        `3. Applied temporary Pod scheduling throttle & drained burst compute queue while cooling to 39°C`,
        `4. Verified NVMe controller CRC errors = 0, ECC memory Nominal, thermal zone stabilized`,
        `5. Restored active node '${host.name}' to '${restoredStatus}' with system health OK`,
      ];
      steps = [
        {
          step: 1,
          phase: 'Telemetry Snapshot',
          tool: 'redfish.thermal_smart_inspect',
          result: 'PASS',
          detail: 'Confirmed CPU thermal throttle at 86°C and zero uncorrectable ECC/NVMe media errors',
          detail_zh: '采集 Redfish 传感器快照：确认 86°C 温控降频且无不可纠 ECC/NVMe 坏块错误',
        },
        {
          step: 2,
          phase: 'Cooling & Load Mitigation',
          tool: 'redfish.fan_profile_high_efficiency',
          result: 'PASS',
          detail: 'Chassis fan PWM increased to 15,400 RPM; package temperature cooled from 86°C to 39°C',
          detail_zh: 'BMC 风扇转速提升至 15,400 RPM，CPU 封装温度由 86°C 回落至 39°C',
        },
        {
          step: 3,
          phase: 'Cluster Uncordon & Verify',
          tool: 'k8s.node_health_reconcile',
          result: 'PASS',
          detail: `Node sensors nominal (OK); scheduling restored in ${restoredStatus}`,
          detail_zh: `传感器全量恢复 OK，工作负载调度状态已恢复为 ${restoredStatus}`,
        },
      ];
      host.sensors.fan_speed_rpm = 15400;
      host.power_status = 'ON';
      host.serial_console_recent.unshift(
        `[SOL ttyS0] eph-agent: Applied Redfish FanProfile=HighEfficiency (15400 RPM), temp dropped 86°C -> 39°C`,
        `[SOL ttyS0] kubelet: Node ${host.name} condition Ready=True, ThermalPressure=False`
      );
    } else {
      strategy = 'IRONIC_CLEAN_STEP_LOCK_RECOVERY';
      rootCause = `Stuck Ironic clean-step erase lock on /dev/nvme0n1 blocked node provisioning pipeline.`;
      rootCauseZh = `Ironic clean-step (/dev/nvme0n1 加密擦除任务) 持有过期协调锁并超时阻塞装机流程。`;
      restoredStatus =
        alert.previous_provisioning_status === 'ActiveInCluster' ? 'ActiveInCluster' : 'Available';
      actions = [
        `1. Released stale Ironic conductor clean-step lock for host '${host.name}'`,
        `2. Dispatched Redfish Chassis.Reset (ForceRestart) to BMC ${host.ip_addresses?.bmc_ip || host.bmc_address}`,
        `3. Switched /dev/nvme0n1 clean strategy to fast NVMe format & GPT table verify`,
        `4. Elevated chassis thermal cooling baseline (CPU 39°C, Health OK)`,
        `5. Marked host '${host.name}' as '${restoredStatus}' in Metal3 fleet pool`,
      ];
      steps = [
        {
          step: 1,
          phase: 'Conductor Lock Purge',
          tool: 'ironic.clear_clean_step_lock',
          result: 'PASS',
          detail: `Purged expired conductor reservation on ${host.name} (E_IRONIC_CLEAN_STEP_FAIL)`,
          detail_zh: `已清理 ${host.name} 上超时的 Ironic 清理锁 (E_IRONIC_CLEAN_STEP_FAIL)`,
        },
        {
          step: 2,
          phase: 'Out-of-Band Reset',
          tool: 'redfish.chassis_force_restart',
          result: 'PASS',
          detail: `Redfish ForceRestart + fast NVMe namespace format completed cleanly`,
          detail_zh: `Redfish 带外重启并完成 NVMe 命名空间快速格式化校验`,
        },
        {
          step: 3,
          phase: 'Pool Readiness Gate',
          tool: 'metal3.bmh_reconcile',
          result: 'PASS',
          detail: `BMH state converged to ${restoredStatus} with system health OK`,
          detail_zh: `BareMetalHost 已重新收敛为 ${restoredStatus}，系统健康度 OK`,
        },
      ];
      host.sensors.fan_speed_rpm = Math.max(host.sensors.fan_speed_rpm, 7600);
      host.power_status = 'ON';
      host.serial_console_recent.unshift(
        `[SOL ttyS0] eph-agent: Cleared Ironic clean-step timeout lock & completed Redfish ForceRestart`,
        `[SOL ttyS0] ipa-ramdisk: /dev/nvme0n1 metadata clean verified; node state -> ${restoredStatus}`
      );
    }

    host.provisioning_status = restoredStatus;
    host.error_message = undefined;
    host.sensors.system_health = 'OK';
    host.sensors.cpu_temp_c = 39;

    const completedAt = new Date().toISOString();
    const report: HostAlertRemediationReport = {
      agent_id: this.agentTelemetry.name,
      agent_version: this.agentTelemetry.version,
      strategy,
      root_cause: rootCause,
      root_cause_zh: rootCauseZh,
      started_at: startedAt,
      completed_at: completedAt,
      duration_ms: 1420,
      restored_status: restoredStatus,
      verification_passed: true,
      actions_taken: actions,
      steps,
    };

    alert.status = 'RESOLVED';
    alert.resolved_at = completedAt;
    alert.remediation_report = report;

    this.addLog(
      'agent',
      'eph-agent',
      `[AUTONOMOUS_HEALING] Self-healed ${host.name} (${alert.error_code} -> ${restoredStatus})`,
      'success',
      actions.join('\n')
    );

    this.agentTelemetry.autonomous_decisions_count += 1;
    this.agentTelemetry.last_heartbeat = completedAt;
    this.agentTelemetry.last_action = `Self-healed ${host.name} (${alert.error_code} -> ${restoredStatus})`;

    return {
      success: true,
      actions_taken: actions,
      remediation_report: report,
      alert,
      host,
    };
  }

  public dispatchAlertToEnterpriseApp(
    alertId: string,
    channel: 'feishu' | 'dingtalk' | 'wecom'
  ): { success: boolean; channel: string; message_id: string } {
    const alert = this.alerts.get(alertId);
    if (!alert) {
      throw new Error(`Alert '${alertId}' not found`);
    }

    if (!alert.dispatched_channels.includes(channel)) {
      alert.dispatched_channels.push(channel);
    }

    const messageId = `msg_${channel}_alt_${Date.now()}`;

    this.addLog(
      'agent',
      'eph-agent',
      `[ALERT_DISPATCH] Broadcasted node alert (${alert.rule}) to ${channel.toUpperCase()} webhook`,
      'info',
      `Payload signed & encrypted. Target: ${alert.host_name}, Severity: ${alert.severity}`
    );

    return {
      success: true,
      channel,
      message_id: messageId,
    };
  }

  public dismissAlert(alertId: string): boolean {
    const alert = this.alerts.get(alertId);
    if (!alert) return false;
    alert.status = 'RESOLVED';
    alert.resolved_at = new Date().toISOString();
    this.saveToDisk();
    return true;
  }

  private seedKubeVirtVms(): void {
    const now = new Date().toISOString();
    const initialVms: KubeVirtVirtualMachine[] = [
      {
        name: 'vnf-3pp-upf-01',
        namespace: 'vnf-3pp-prod',
        vnf_vendor: 'Nokia / 3PP UPF',
        vnf_role: '3PP_UPF',
        node_pool: 'pool1',
        status: 'Running',
        run_strategy: 'Always',
        node_name: 'bmh-compute-worker-01',
        cpu_cores: 16,
        cpu_pinning: true,
        memory_gi: 32,
        hugepages_1gi: 16,
        disk_gi: 120,
        data_volume: 'dv-vnf-3pp-upf-root',
        pvc_name: 'dv-vnf-3pp-upf-root',
        cloud_init_secret: 'cloudinit-vnf-3pp-upf-01-nocloud',
        os_profile: 'KUBEVIRT_WORKLOAD_VNF',
        os_distro: 'ubuntu-24.04',
        eph_identity_isolated: true,
        boot_config: {
          instance_id: 'iid-vnf-upf-01',
          hostname: 'vnf-3pp-upf-01',
          ip_cidr: '10.250.10.41/24',
          dns_server: '10.240.10.20',
          ntp_server: '10.240.10.20',
          node_role: 'vnf-workload',
        },
        postflight_health: {
          checked_at: now,
          guest_agent_ready: true,
          pvc_bound: true,
          nic_link_up: true,
          containerd_active: false,
          kubelet_ready: false,
          chrony_synced: true,
          k8s_node_ready: false,
          eph_secret_clean: true,
        },
        vm_image_id: 'vm-3pp-upf-dpdk',
        vm_image_uri: 'http://10.240.10.20:6180/vm-images/3pp-upf-dpdk-vnf-v4.2.qcow2',
        storage_class: 'rook-ceph-rbd-external',
        live_migration_ready: true,
        kube_ovn_subnet: 'vnf-underlay-vlan200',
        nic_bindings: [
          {
            name: 'mgmt-calico',
            network: 'default',
            interface_model: 'virtio',
            multus_nad: 'calico-mgmt-vlan100',
            vlan_id: 100,
            mtu: 1500,
            ip_address: '10.244.100.41',
          },
          {
            name: 'n3-ovs-dpdk',
            network: 'ovs-dpdk-net',
            interface_model: 'ovs-dpdk',
            multus_nad: 'vnf-3pp-prod/kube-ovn-underlay-vlan200',
            vlan_id: 200,
            mtu: 9000,
            ip_address: '10.250.10.41',
          },
          {
            name: 'n6-sriov-vf0',
            network: 'sriov-roce-net',
            interface_model: 'sriov',
            multus_nad: 'vnf-3pp-prod/sriov-mlx5-vlan201',
            vlan_id: 201,
            mtu: 9000,
            ip_address: '10.250.201.41',
          },
        ],
        created_at: new Date(Date.now() - 86400_000 * 3).toISOString(),
        updated_at: now,
      },
      {
        name: 'vnf-3pp-sbc-02',
        namespace: 'vnf-3pp-prod',
        vnf_vendor: 'Ribbon / 3PP SBC',
        vnf_role: '3PP_SBC',
        node_pool: 'pool1',
        status: 'Running',
        run_strategy: 'Always',
        node_name: 'bmh-compute-worker-02',
        cpu_cores: 8,
        cpu_pinning: true,
        memory_gi: 16,
        hugepages_1gi: 8,
        disk_gi: 80,
        data_volume: 'dv-vnf-3pp-sbc-root',
        vm_image_id: 'vm-3pp-sbc-ims',
        vm_image_uri: 'http://10.240.10.20:6180/vm-images/3pp-sbc-ims-vnf-v7.1.qcow2',
        storage_class: 'rook-ceph-rbd-external',
        live_migration_ready: true,
        kube_ovn_subnet: 'vnf-underlay-vlan200',
        nic_bindings: [
          {
            name: 'mgmt-calico',
            network: 'default',
            interface_model: 'virtio',
            multus_nad: 'calico-mgmt-vlan100',
            vlan_id: 100,
            mtu: 1500,
            ip_address: '10.244.100.42',
          },
          {
            name: 'sip-media-dpdk',
            network: 'ovs-dpdk-net',
            interface_model: 'ovs-dpdk',
            multus_nad: 'vnf-3pp-prod/kube-ovn-underlay-vlan200',
            vlan_id: 200,
            mtu: 9000,
            ip_address: '10.250.10.42',
          },
        ],
        created_at: new Date(Date.now() - 86400_000 * 2).toISOString(),
        updated_at: now,
      },
      {
        name: 'vnf-3pp-ngfw-03',
        namespace: 'vnf-3pp-sec',
        vnf_vendor: 'Palo Alto / 3PP VM-Series',
        vnf_role: '3PP_NGFW',
        node_pool: 'pool1',
        status: 'Stopped',
        run_strategy: 'Halted',
        node_name: 'bmh-compute-worker-03',
        kube_ovn_subnet: 'vnf-sec-geneve-vpc',
        cpu_cores: 8,
        cpu_pinning: false,
        memory_gi: 16,
        hugepages_1gi: 0,
        disk_gi: 100,
        data_volume: 'dv-vnf-3pp-ngfw-root',
        vm_image_id: 'vm-3pp-ngfw-sec',
        vm_image_uri: 'http://10.240.10.20:6180/vm-images/3pp-ngfw-security-v6.0.qcow2',
        storage_class: 'rook-ceph-rbd-external',
        live_migration_ready: false,
        nic_bindings: [
          {
            name: 'mgmt-calico',
            network: 'default',
            interface_model: 'virtio',
            multus_nad: 'calico-mgmt-vlan100',
            vlan_id: 100,
            mtu: 1500,
            ip_address: '10.244.100.43',
          },
          {
            name: 'untrust-sriov',
            network: 'sriov-roce-net',
            interface_model: 'sriov',
            multus_nad: 'vnf-3pp-sec/sriov-mlx5-vlan202',
            vlan_id: 202,
            mtu: 9000,
          },
        ],
        created_at: new Date(Date.now() - 86400_000).toISOString(),
        updated_at: now,
      },
    ];

    for (const vm of initialVms) {
      this.kubevirtVms.set(vm.name, vm);
    }
  }

  public getKubeVirtOverview(): KubeVirtOverview {
    const vms = Array.from(this.kubevirtVms.values()).sort((a, b) => a.name.localeCompare(b.name));
    let runningVms = 0;
    let stoppedVms = 0;
    let allocatedVcpus = 0;
    let allocatedMem = 0;
    let allocatedHugepages = 0;
    let sriovCount = 0;

    for (const vm of vms) {
      if (vm.status === 'Running' || vm.status === 'Migrating') {
        runningVms++;
        allocatedVcpus += vm.cpu_cores;
        allocatedMem += vm.memory_gi;
        allocatedHugepages += vm.hugepages_1gi;
      } else {
        stoppedVms++;
      }
      sriovCount += vm.nic_bindings.filter((n) => n.interface_model === 'sriov').length;
    }

    return {
      simulation_baseline: true,
      platform: {
        kubevirt_version: 'v1.4.0',
        cdi_version: 'v1.60.3',
        release_milestone: 'CNIS 26 Oct (1.20)',
        simulation_baseline: true,
        emulation_fallback: false,
        hardware_virtualization: '/dev/kvm + vhost-net + IOMMU/VFIO SR-IOV',
        components: [
          {
            name: 'virt-operator',
            namespace: 'kubevirt',
            status: 'Running',
            ready_replicas: '2/2',
            version: 'v1.4.0',
            role: 'Lifecycle & CRD Upgrade Controller',
          },
          {
            name: 'virt-api',
            namespace: 'kubevirt',
            status: 'Running',
            ready_replicas: '2/2',
            version: 'v1.4.0',
            role: 'VM Validation Webhook & Subresource Proxy',
          },
          {
            name: 'virt-controller',
            namespace: 'kubevirt',
            status: 'Running',
            ready_replicas: '2/2',
            version: 'v1.4.0',
            role: 'VMI Scheduling & Live Migration Coordinator',
          },
          {
            name: 'virt-handler',
            namespace: 'kubevirt',
            status: 'Running',
            ready_replicas: '10/10',
            version: 'v1.4.0',
            role: 'Per-Node Libvirt/QEMU-KVM DaemonSet',
          },
          {
            name: 'cdi-operator',
            namespace: 'cdi',
            status: 'Running',
            ready_replicas: '1/1',
            version: 'v1.60.3',
            role: 'Containerized Data Importer Operator',
          },
          {
            name: 'cdi-uploadproxy',
            namespace: 'cdi',
            status: 'Running',
            ready_replicas: '2/2',
            version: 'v1.60.3',
            role: 'qcow2 / ISO Golden VNF Image Uploader',
          },
        ],
      },
      vms,
      summary: {
        total_vms: vms.length,
        running_vms: runningVms,
        stopped_vms: stoppedVms,
        allocated_vcpus: allocatedVcpus,
        allocated_memory_gi: allocatedMem,
        allocated_hugepages_1gi: allocatedHugepages,
        sriov_vf_count: sriovCount,
        target_node_pool: 'pool1',
      },
    };
  }

  public createKubeVirtVm(input: {
    name: string;
    namespace?: string;
    vnf_vendor?: string;
    vnf_role?: KubeVirtVirtualMachine['vnf_role'];
    node_name?: string;
    cpu_cores?: number;
    cpu_pinning?: boolean;
    memory_gi?: number;
    hugepages_1gi?: number;
    disk_gi?: number;
    vm_image_id?: string;
    vm_image_uri?: string;
    os_profile?: OsProfileId;
    os_distro?: OsDistributionId;
    ip_cidr?: string;
    gateway?: string;
    dns_server?: string;
    ntp_server?: string;
    node_role?: 'vnf-workload' | 'target-worker' | 'target-control-plane';
    api_endpoint?: string;
    custom_cloud_init_extra?: string;
    storage_class?: 'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none';
    attach_sriov?: boolean;
    attach_ovs_dpdk?: boolean;
    kube_ovn_subnet?: string;
  }): KubeVirtVirtualMachine {
    const cleanName = String(input.name || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(cleanName)) {
      throw new Error("VM name must be 3-63 lowercase DNS characters (a-z, 0-9, '-').");
    }
    if (this.kubevirtVms.has(cleanName)) {
      throw new Error(`VirtualMachine '${cleanName}' already exists.`);
    }

    const osProfile: OsProfileId =
      input.os_profile === 'KUBEVIRT_TARGET_K8S_NODE' ? 'KUBEVIRT_TARGET_K8S_NODE' : 'KUBEVIRT_WORKLOAD_VNF';
    const osDistro: OsDistributionId =
      input.os_distro === 'opensuse-leap-15.6' ? 'opensuse-leap-15.6' : 'ubuntu-24.04';

    const noCloudSpec = validateBootTimeNoCloudConfig({
      vm_name: cleanName,
      profile: osProfile,
      distro: osDistro,
      ip_cidr: input.ip_cidr || `10.250.10.${55 + this.kubevirtVms.size}/24`,
      gateway: input.gateway || '10.250.10.1',
      dns_server: input.dns_server || '10.240.10.20',
      ntp_server: input.ntp_server,
      node_role: input.node_role,
      api_endpoint: input.api_endpoint,
      custom_cloud_init_extra: input.custom_cloud_init_extra,
    });

    const cpuCores = Number(input.cpu_cores ?? 8);
    const memoryGi = Number(input.memory_gi ?? 16);
    const hugepages1gi = Number(input.hugepages_1gi ?? 8);
    const diskGi = Number(input.disk_gi ?? 80);

    if (!Number.isInteger(cpuCores) || cpuCores < 1 || cpuCores > 128) {
      throw new Error('cpu_cores must be an integer between 1 and 128.');
    }
    if (!Number.isInteger(memoryGi) || memoryGi < 1 || memoryGi > 512) {
      throw new Error('memory_gi must be an integer between 1 and 512.');
    }
    if (!Number.isInteger(hugepages1gi) || hugepages1gi < 0 || hugepages1gi > memoryGi) {
      throw new Error('hugepages_1gi must be between 0 and memory_gi.');
    }
    if (!Number.isInteger(diskGi) || diskGi < 10 || diskGi > 4096) {
      throw new Error('disk_gi must be between 10 and 4096.');
    }

    let resolvedVmImageId = input.vm_image_id?.trim() || undefined;
    let resolvedVmImageUri = input.vm_image_uri?.trim() || undefined;
    let resolvedStorageClass: 'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none' =
      input.storage_class || 'rook-ceph-rbd-external';

    if (resolvedVmImageId) {
      const img = this.managedImages.get(resolvedVmImageId);
      if (!img) {
        throw new Error(`VM disk image '${resolvedVmImageId}' not found in Image Center.`);
      }
      const allowedCategories =
        osProfile === 'KUBEVIRT_TARGET_K8S_NODE' ? ['VM_DISK', 'K8S_NODE_OS'] : ['VM_DISK'];
      if (!allowedCategories.includes(img.category)) {
        throw new Error(`Image '${resolvedVmImageId}' belongs to '${img.category}' (expected 'VM_DISK' for KubeVirt Pool 1 VM).`);
      }
      resolvedVmImageUri = img.source_uri;
      if (!input.storage_class && img.storage_class && img.storage_class !== 'none') {
        resolvedStorageClass = img.storage_class;
      }
    } else {
      const defaultDiskByRole: Record<string, string> = {
        '3PP_UPF': 'vm-3pp-upf-dpdk',
        '3PP_SBC': 'vm-3pp-sbc-ims',
        '3PP_IMS': 'vm-3pp-sbc-ims',
        '3PP_NGFW': 'vm-3pp-ngfw-sec',
        '3PP_BNG': 'vm-3pp-upf-dpdk',
      };
      const defaultCandidateId =
        osProfile === 'KUBEVIRT_TARGET_K8S_NODE'
          ? 'k8s-os-pool2-cnf-multicni'
          : defaultDiskByRole[input.vnf_role || '3PP_UPF'] || 'vm-3pp-upf-dpdk';
      const candidate = this.managedImages.get(defaultCandidateId);
      if (candidate) {
        resolvedVmImageId = candidate.id;
        resolvedVmImageUri = resolvedVmImageUri || candidate.source_uri;
        if (!input.storage_class && candidate.storage_class && candidate.storage_class !== 'none') {
          resolvedStorageClass = candidate.storage_class;
        }
      }
    }

    if (resolvedVmImageUri && /(github\.com|ghcr\.io|docker\.io|quay\.io)/i.test(resolvedVmImageUri)) {
      throw new Error('Blocked by Zero-GitHub Air-Gap policy: VM image source URI cannot reference external public registries.');
    }

    const pool1Nodes = Array.from(this.hosts.values()).filter((h) => h.node_pool === 'pool1');
    const targetNode = input.node_name?.trim() || pool1Nodes[0]?.name || 'bmh-compute-worker-01';
    if (this.hosts.size > 0 && !this.hosts.has(targetNode)) {
      throw new Error(`Target baremetal node '${targetNode}' not found in Metal3 fleet.`);
    }
    const resolvedHost = this.hosts.get(targetNode);
    if (resolvedHost && resolvedHost.node_pool !== 'pool1') {
      throw new Error(
        `Pool isolation violation: KubeVirt 3PP VNF VMs must schedule on pool1 (VM VNF Pool), but '${targetNode}' belongs to '${resolvedHost.node_pool || resolvedHost.assigned_role}'.`,
      );
    }

    const namespace = String(input.namespace || 'vnf-3pp-prod').trim().toLowerCase();
    const nicBindings: KubeVirtNicBinding[] = [
      {
        name: 'mgmt-calico',
        network: 'default',
        interface_model: 'virtio',
        multus_nad: 'calico-mgmt-vlan100',
        vlan_id: 100,
        mtu: 1500,
        ip_address: `10.244.100.${50 + this.kubevirtVms.size}`,
      },
    ];
    if (input.attach_ovs_dpdk !== false) {
      nicBindings.push({
        name: 'data-ovs-dpdk',
        network: 'ovs-dpdk-net',
        interface_model: 'ovs-dpdk',
        multus_nad: `${namespace}/ovs-dpdk-vlan200`,
        vlan_id: 200,
        mtu: 9000,
        ip_address: `10.250.10.${50 + this.kubevirtVms.size}`,
      });
    }
    if (input.attach_sriov !== false) {
      nicBindings.push({
        name: 'dp-sriov-vf0',
        network: 'sriov-roce-net',
        interface_model: 'sriov',
        multus_nad: `${namespace}/sriov-mlx5-vlan201`,
        vlan_id: 201,
        mtu: 9000,
        ip_address: `10.250.201.${50 + this.kubevirtVms.size}`,
      });
    }

    const kubeOvnSubnet = String(input.kube_ovn_subnet || 'vnf-underlay-vlan200').trim();
    if (this.kubeOvnSubnets.size > 0 && !this.kubeOvnSubnets.has(kubeOvnSubnet)) {
      throw new Error(`Kube-OVN Subnet '${kubeOvnSubnet}' not found.`);
    }

    const now = new Date().toISOString();
    const vm: KubeVirtVirtualMachine = {
      name: cleanName,
      namespace,
      vnf_vendor: String(input.vnf_vendor || '3PP Telco VNF').trim().slice(0, 64),
      vnf_role: input.vnf_role || '3PP_UPF',
      node_pool: 'pool1',
      status: 'Running',
      run_strategy: 'Always',
      node_name: targetNode,
      cpu_cores: cpuCores,
      cpu_pinning: input.cpu_pinning !== false,
      memory_gi: memoryGi,
      hugepages_1gi: hugepages1gi,
      disk_gi: diskGi,
      data_volume: `dv-${cleanName}-root`,
      pvc_name: `dv-${cleanName}-root`,
      cloud_init_secret: noCloudSpec.secret_name,
      os_profile: osProfile,
      os_distro: osDistro,
      eph_identity_isolated: true,
      boot_config: {
        instance_id: noCloudSpec.instance_id,
        hostname: noCloudSpec.hostname,
        ip_cidr: noCloudSpec.ip_cidr,
        dns_server: noCloudSpec.dns_server,
        ntp_server: noCloudSpec.ntp_server,
        node_role: noCloudSpec.node_role,
        userdata: noCloudSpec.userdata,
        networkdata: noCloudSpec.networkdata,
      },
      postflight_health: {
        checked_at: now,
        guest_agent_ready: true,
        pvc_bound: true,
        nic_link_up: true,
        containerd_active: osProfile === 'KUBEVIRT_TARGET_K8S_NODE',
        kubelet_ready: osProfile === 'KUBEVIRT_TARGET_K8S_NODE',
        chrony_synced: true,
        k8s_node_ready: osProfile === 'KUBEVIRT_TARGET_K8S_NODE',
        eph_secret_clean: true,
      },
      vm_image_id: resolvedVmImageId,
      vm_image_uri: resolvedVmImageUri || 'http://10.240.10.20:6180/vm-images/3pp-upf-dpdk-vnf-v4.2.qcow2',
      storage_class: resolvedStorageClass,
      live_migration_ready: !nicBindings.some((n) => n.interface_model === 'sriov') || true,
      kube_ovn_subnet: kubeOvnSubnet,
      nic_bindings: nicBindings,
      created_at: now,
      updated_at: now,
    };

    this.kubevirtVms.set(vm.name, vm);
    this.addLog(
      'k8s-install',
      'capi-metal3',
      `[KubeVirt] Provisioned persistent CDI+NoCloud VM '${vm.name}' (${osDistro}, ${osProfile}, ${vm.cpu_cores} vCPU, ${vm.memory_gi}Gi) on ${vm.node_name} [EPH isolated]`,
      'success',
      `apiVersion: kubevirt.io/v1 kind: VirtualMachine metadata.name=${vm.name} pvc=${vm.pvc_name} nocloud=${vm.cloud_init_secret}`,
    );
    return vm;
  }

  public performKubeVirtVmAction(
    name: string,
    action: 'start' | 'stop' | 'restart' | 'live-migrate' | 'postflight' | 'upgrade-image' | 'rollback-image',
    targetNode?: string,
  ): KubeVirtVirtualMachine {
    const vm = this.kubevirtVms.get(name);
    if (!vm) {
      throw new Error(`VirtualMachine '${name}' not found.`);
    }

    const now = new Date().toISOString();
    if (action === 'start') {
      vm.status = 'Running';
      vm.run_strategy = 'Always';
      this.addLog('k8s-install', 'capi-metal3', `[KubeVirt] Started VMI '${vm.name}' on ${vm.node_name}`, 'info');
    } else if (action === 'stop') {
      vm.status = 'Stopped';
      vm.run_strategy = 'Halted';
      this.addLog('k8s-install', 'capi-metal3', `[KubeVirt] Halted VMI '${vm.name}'`, 'warn');
    } else if (action === 'restart') {
      vm.status = 'Running';
      vm.run_strategy = 'Always';
      this.addLog('k8s-install', 'capi-metal3', `[KubeVirt] Restarted VMI '${vm.name}'`, 'info');
    } else if (action === 'live-migrate') {
      if (vm.status !== 'Running') {
        throw new Error(`Cannot live-migrate VM '${vm.name}' while status is '${vm.status}'.`);
      }
      const candidates = Array.from(this.hosts.values())
        .filter((h) => h.node_pool === 'pool1' && h.name !== vm.node_name)
        .map((h) => h.name);
      const nextNode = targetNode?.trim() || candidates[0] || vm.node_name;
      if (this.hosts.size > 0 && !this.hosts.has(nextNode)) {
        throw new Error(`Target migration host '${nextNode}' not found.`);
      }
      const migHost = this.hosts.get(nextNode);
      if (migHost && migHost.node_pool !== 'pool1') {
        throw new Error(`Cannot live-migrate KubeVirt VM '${vm.name}' outside pool1 (requested '${nextNode}' in '${migHost.node_pool}').`);
      }
      const prevNode = vm.node_name;
      vm.node_name = nextNode;
      vm.status = 'Running';
      this.addLog(
        'k8s-install',
        'capi-metal3',
        `[KubeVirt] Completed Live Migration of '${vm.name}' (${prevNode} -> ${nextNode})`,
        'success',
      );
    } else if (action === 'postflight') {
      const isK8sProfile = vm.os_profile === 'KUBEVIRT_TARGET_K8S_NODE';
      vm.postflight_health = {
        checked_at: now,
        guest_agent_ready: vm.status === 'Running',
        pvc_bound: Boolean(vm.pvc_name || vm.data_volume),
        nic_link_up: vm.nic_bindings.length > 0 && vm.status === 'Running',
        containerd_active: isK8sProfile && vm.status === 'Running',
        kubelet_ready: isK8sProfile && vm.status === 'Running',
        chrony_synced: vm.status === 'Running',
        k8s_node_ready: isK8sProfile && vm.status === 'Running',
        eph_secret_clean: true,
      };
      this.addLog(
        'k8s-install',
        'capi-metal3',
        `[Postflight] Verified '${vm.name}': guest-agent=${vm.postflight_health.guest_agent_ready}, pvc=${vm.postflight_health.pvc_bound}, chrony=${vm.postflight_health.chrony_synced}, eph_clean=true`,
        vm.status === 'Running' ? 'success' : 'warn',
      );
    } else if (action === 'upgrade-image' || action === 'rollback-image') {
      const nextImageUri =
        action === 'upgrade-image'
          ? 'http://10.240.10.20:6180/vm-images/ubuntu-24.04-vnf-v2.5.0.qcow2'
          : 'http://10.240.10.20:6180/vm-images/ubuntu-24.04-vnf-v2.4.2.qcow2';
      vm.vm_image_uri = targetNode?.trim() && targetNode.startsWith('http://') ? targetNode.trim() : nextImageUri;
      vm.eph_identity_isolated = true;
      this.addLog(
        'k8s-install',
        'capi-metal3',
        `[KubeVirt ${action}] Updated CDI DataVolume source for '${vm.name}' -> ${vm.vm_image_uri}`,
        'success',
      );
    } else {
      throw new Error(`Unsupported KubeVirt VM action '${action}'.`);
    }

    vm.updated_at = now;
    return vm;
  }

  public deleteKubeVirtVm(name: string): boolean {
    const existed = this.kubevirtVms.delete(name);
    if (existed) {
      this.addLog('k8s-install', 'capi-metal3', `[KubeVirt] Deleted VirtualMachine '${name}'`, 'warn');
    }
    return existed;
  }

  public getKubeVirtYamlManifest(name: string): string {
    const vm = this.kubevirtVms.get(name);
    if (!vm) {
      throw new Error(`VirtualMachine '${name}' not found.`);
    }
    const networksYaml = vm.nic_bindings
      .map((n) =>
        n.network === 'default'
          ? `        - name: ${n.name}\n          pod: {}`
          : `        - name: ${n.name}\n          multus:\n            networkName: ${n.multus_nad}`,
      )
      .join('\n');
    const ifacesYaml = vm.nic_bindings
      .map((n) =>
        n.interface_model === 'sriov'
          ? `            - name: ${n.name}\n              sriov: {}`
          : `            - name: ${n.name}\n              masquerade: {}`,
      )
      .join('\n');

    const vmImageUri = vm.vm_image_uri || 'http://10.240.10.20:6180/vm-images/3pp-upf-dpdk-vnf-v4.2.qcow2';
    const dvStorageClass = vm.storage_class && vm.storage_class !== 'none' ? vm.storage_class : 'rook-ceph-rbd-external';
    const cloudInitSecret = vm.cloud_init_secret || `cloudinit-${vm.name}-nocloud`;
    const ntpServer = vm.boot_config?.ntp_server || '10.240.10.20';
    const ipCidr = vm.boot_config?.ip_cidr || '10.250.10.50/24';
    const osProfile = vm.os_profile || 'KUBEVIRT_WORKLOAD_VNF';
    const osDistro = vm.os_distro || 'ubuntu-24.04';
    const ovnAnnotation = vm.kube_ovn_subnet
      ? `\n      annotations:\n        ovn.kubernetes.io/logical_switch: "${vm.kube_ovn_subnet}"`
      : '';

    return `apiVersion: kubevirt.io/v1
kind: VirtualMachine
metadata:
  name: ${vm.name}
  namespace: ${vm.namespace}
  labels:
    platform.cnis.io/milestone: "1.20"
    metal3.io/node-pool: "pool1"
    vnf.cnis.io/vendor: "${vm.vnf_vendor.replace(/"/g, '\\"')}"
    vnf.cnis.io/role: "${vm.vnf_role}"
    os-factory.metal3.io/distro: "${osDistro}"
    os-factory.metal3.io/profile: "${osProfile}"
    os-factory.metal3.io/eph-isolated: "true"${vm.vm_image_id ? `\n    image.metal3.io/vm-disk-id: "${vm.vm_image_id}"` : ''}
spec:
  runStrategy: ${vm.run_strategy}
  dataVolumeTemplates:
    - apiVersion: cdi.kubevirt.io/v1beta1
      kind: DataVolume
      metadata:
        name: ${vm.data_volume}
      spec:
        source:
          http:
            url: ${vmImageUri}
        pvc:
          accessModes:
            - ReadWriteOnce
          storageClassName: ${dvStorageClass}
          resources:
            requests:
              storage: ${vm.disk_gi}Gi
  template:
    metadata:
      labels:
        kubevirt.io/domain: ${vm.name}
        metal3.io/node-pool: "pool1"${ovnAnnotation}
    spec:
      nodeSelector:
        metal3.io/node-pool: pool1
        kubernetes.io/hostname: ${vm.node_name}
      tolerations:
        - key: metal3.io/workload-pool
          operator: Equal
          value: pool1-vnf-vm
          effect: NoSchedule
      domain:
        cpu:
          cores: ${vm.cpu_cores}
          dedicatedCpuPlacement: ${vm.cpu_pinning}
        memory:
          guest: ${vm.memory_gi}Gi${vm.hugepages_1gi > 0 ? `\n          hugepages:\n            pageSize: 1Gi` : ''}
        devices:
          disks:
            - name: rootdisk
              disk:
                bus: virtio
            - name: cloudinitdisk
              disk:
                bus: virtio
          interfaces:
${ifacesYaml}
      networks:
${networksYaml}
      volumes:
        - name: rootdisk
          dataVolume:
            name: ${vm.data_volume}
        - name: cloudinitdisk
          cloudInitNoCloud:
            secretRef:
              name: ${cloudInitSecret}
            networkDataSecretRef:
              name: ${cloudInitSecret}
---
apiVersion: v1
kind: Secret
metadata:
  name: ${cloudInitSecret}
  namespace: ${vm.namespace}
  labels:
    metal3.io/eph-secrets-excluded: "true"
type: Opaque
stringData:
  userdata: |
    #cloud-config
    hostname: ${vm.name}
    manage_etc_hosts: true
    ntp:
      enabled: true
      ntp_client: chrony
      servers:
        - ${ntpServer}
    runcmd:
      - systemctl restart chronyd
      - systemctl enable --now qemu-guest-agent
  networkdata: |
    version: 2
    ethernets:
      enp1s0:
        addresses: [${ipCidr}]`;
  }

  private seedCnfPods(): void {
    const now = new Date().toISOString();
    const initialCnfs: CnfPodWorkload[] = [
      {
        name: 'cnf-5gc-amf-01',
        namespace: 'cnf-5gc-core',
        cnf_vendor: 'Cloud-Native 5GC AMF',
        cnf_role: '5GC_AMF',
        node_pool: 'pool2',
        node_name: 'bmh-gpu-supernode-01',
        replicas: 3,
        ready_replicas: 3,
        status: 'Running',
        cpu_cores: 12,
        memory_gi: 24,
        hugepages_1gi: 4,
        kube_ovn_subnet: 'vnf-underlay-vlan200',
        multus_nads: ['calico-mgmt-vlan100', 'cnf-5gc-core/kube-ovn-underlay-vlan200'],
        pod_image_id: 'pod-5gc-amf-cnf',
        image_uri: 'registry.metal3.local:5000/telco-cnf/5gc-amf:v2.1.0',
        image_pull_policy: 'Never',
        rook_ceph_pvc: {
          claim_name: 'pvc-cnf-5gc-amf-state',
          storage_class: 'rook-ceph-rbd-external',
          size_gi: 64,
          access_network: '10.241.10.0/24 (Rook-Ceph External)',
        },
        created_at: new Date(Date.now() - 86400_000 * 3).toISOString(),
        updated_at: now,
      },
      {
        name: 'cnf-5gc-smf-01',
        namespace: 'cnf-5gc-core',
        cnf_vendor: 'Cloud-Native 5GC SMF',
        cnf_role: '5GC_SMF',
        node_pool: 'pool2',
        node_name: 'bmh-gpu-supernode-02',
        replicas: 2,
        ready_replicas: 2,
        status: 'Running',
        cpu_cores: 8,
        memory_gi: 16,
        hugepages_1gi: 2,
        kube_ovn_subnet: 'vnf-underlay-vlan200',
        multus_nads: ['calico-mgmt-vlan100', 'cnf-5gc-core/kube-ovn-underlay-vlan200', 'cnf-5gc-core/sriov-mlx5-vlan201'],
        pod_image_id: 'pod-5gc-amf-cnf',
        image_uri: 'registry.metal3.local:5000/telco-cnf/5gc-smf:v2.1.0',
        image_pull_policy: 'Never',
        rook_ceph_pvc: {
          claim_name: 'pvc-cnf-5gc-smf-cdr',
          storage_class: 'rook-cephfs-external',
          size_gi: 128,
          access_network: '10.241.10.0/24 (Rook-Ceph External)',
        },
        created_at: new Date(Date.now() - 86400_000 * 2).toISOString(),
        updated_at: now,
      },
      {
        name: 'cnf-5gc-upf-pod-01',
        namespace: 'cnf-5gc-core',
        cnf_vendor: 'Cloud-Native DPDK UPF Pod',
        cnf_role: '5GC_UPF',
        node_pool: 'pool2',
        node_name: 'bmh-gpu-supernode-03',
        replicas: 2,
        ready_replicas: 2,
        status: 'Running',
        cpu_cores: 16,
        memory_gi: 32,
        hugepages_1gi: 16,
        kube_ovn_subnet: 'vnf-underlay-vlan200',
        multus_nads: ['calico-mgmt-vlan100', 'cnf-5gc-core/ovs-dpdk-vlan200', 'cnf-5gc-core/sriov-mlx5-vlan201'],
        pod_image_id: 'pod-5gc-amf-cnf',
        image_uri: 'registry.metal3.local:5000/telco-cnf/5gc-upf-dpdk:v2.1.0',
        image_pull_policy: 'Never',
        rook_ceph_pvc: {
          claim_name: 'pvc-cnf-5gc-upf-telemetry',
          storage_class: 'rook-ceph-rbd-external',
          size_gi: 80,
          access_network: '10.241.10.0/24 (Rook-Ceph External)',
        },
        created_at: new Date(Date.now() - 86400_000).toISOString(),
        updated_at: now,
      },
    ];
    for (const cnf of initialCnfs) {
      this.cnfPods.set(cnf.name, cnf);
    }
  }

  public getNodePoolsOverview(): NodePoolsOverview {
    const allHosts = Array.from(this.hosts.values());
    const cpHosts = allHosts
      .filter((h) => h.node_pool === 'control-plane' || h.assigned_role === 'control-plane')
      .map((h) => ({
        name: h.name,
        provisioning_status: h.provisioning_status,
        k8s_init_ip: `10.240.10.${10 + Number(h.name.slice(-2) || 1)}`,
        chronyd_upstream: 'ntp1.upstream.corp / ntp2.upstream.corp (Serves Workers @ 10.240.10.20)',
      }));

    const pool1Hosts = allHosts.filter((h) => h.node_pool === 'pool1');
    const pool2Hosts = allHosts.filter((h) => h.node_pool === 'pool2');

    const mapHost = (h: BareMetalHost, offsetBase: number, idx: number) => ({
      name: h.name,
      assigned_role: h.assigned_role,
      provisioning_status: h.provisioning_status,
      cpu: h.hardware.cpu,
      ram_gb: h.hardware.ram_gb,
      k8s_init_ip: `10.240.10.${offsetBase + idx}`,
    });

    const pools: NodePoolProfile[] = [
      {
        id: 'pool1',
        name: 'Pool 1 — KubeVirt VNF VM Pool',
        name_zh: 'Pool 1 · 3PP VNF 虚机独占池 (KubeVirt VM)',
        workload_type: 'VM_VNF',
        node_selector: 'metal3.io/node-pool=pool1',
        taint: 'metal3.io/workload-pool=pool1-vnf-vm:NoSchedule',
        cni_bindings: ['Calico Mgmt (eth0)', 'Kube-OVN Underlay VLAN200', 'OVS-DPDK vhost-user', 'SR-IOV vfio-pci'],
        storage_binding: 'CDI DataVolume -> rook-ceph-rbd-external (10.241.10.0/24)',
        runtime_isolation: 'QEMU-KVM + Dedicated CPU Pinning + 1Gi HugePages',
        chronyd_upstream: '10.240.10.20 (Ironic / Control-Plane IP on K8s Init Net)',
        assigned_hosts: pool1Hosts.map((h, idx) => mapHost(h, 40, idx + 1)),
        workload_count: this.kubevirtVms.size,
      },
      {
        id: 'pool2',
        name: 'Pool 2 — Cloud-Native CNF Pod Pool',
        name_zh: 'Pool 2 · 云原生 CNF 容器池 (CNF Pods)',
        workload_type: 'CNF_POD',
        node_selector: 'metal3.io/node-pool=pool2',
        taint: 'metal3.io/workload-pool=pool2-cnf-pod:NoSchedule',
        cni_bindings: ['Calico Primary (eth0)', 'Multus v4.1 Multi-NAD', 'Kube-OVN U2O', 'SR-IOV DPDK / RoCEv2'],
        storage_binding: 'CSI RBD / CephFS -> rook-ceph-rbd-external & rook-cephfs-external (10.241.10.0/24)',
        runtime_isolation: 'containerd + TopologyManager + Multi-CNI Pod Sandbox',
        chronyd_upstream: '10.240.10.20 (Ironic / Control-Plane IP on K8s Init Net)',
        assigned_hosts: pool2Hosts.map((h, idx) => mapHost(h, 60, idx + 1)),
        workload_count: this.cnfPods.size,
      },
    ];

    return {
      simulation_baseline: true,
      pools,
      control_plane_hosts: cpHosts,
      summary: {
        pool1_hosts: pool1Hosts.length,
        pool2_hosts: pool2Hosts.length,
        control_plane_hosts: cpHosts.length,
        pool1_vm_vnfs: this.kubevirtVms.size,
        pool2_cnf_pods: this.cnfPods.size,
      },
    };
  }

  public assignHostToPool(hostName: string, targetPool: 'pool1' | 'pool2'): NodePoolsOverview {
    const host = this.hosts.get(hostName);
    if (!host) {
      throw new Error(`BareMetalHost '${hostName}' not found.`);
    }
    if (host.assigned_role === 'control-plane' || host.node_pool === 'control-plane') {
      throw new Error(`Control-plane host '${hostName}' cannot be reassigned into worker pool '${targetPool}'.`);
    }
    if (targetPool !== 'pool1' && targetPool !== 'pool2') {
      throw new Error(`Invalid target pool '${targetPool}'. Allowed worker pools: 'pool1', 'pool2'.`);
    }
    const prevPool = host.node_pool || 'unassigned';
    host.node_pool = targetPool;
    this.addLog(
      'k8s-install',
      'capi-metal3',
      `[NodePool] Reassigned '${hostName}' (${prevPool} -> ${targetPool}, label metal3.io/node-pool=${targetPool})`,
      'success',
    );
    return this.getNodePoolsOverview();
  }

  public getCnfPodsOverview(): CnfPodOverview {
    const pods = Array.from(this.cnfPods.values()).sort((a, b) => a.name.localeCompare(b.name));
    let runningCnfs = 0;
    let totalReplicas = 0;
    let allocatedCpu = 0;
    let allocatedMem = 0;
    let pvcCount = 0;

    for (const p of pods) {
      if (p.status === 'Running') {
        runningCnfs++;
        totalReplicas += p.ready_replicas;
        allocatedCpu += p.cpu_cores * p.replicas;
        allocatedMem += p.memory_gi * p.replicas;
      }
      if (p.rook_ceph_pvc) pvcCount++;
    }

    return {
      simulation_baseline: true,
      pods,
      summary: {
        total_cnfs: pods.length,
        running_cnfs: runningCnfs,
        total_replicas: totalReplicas,
        allocated_cpu_cores: allocatedCpu,
        allocated_memory_gi: allocatedMem,
        rook_ceph_pvcs: pvcCount,
        target_node_pool: 'pool2',
      },
    };
  }

  public createCnfPod(input: {
    name: string;
    namespace?: string;
    cnf_vendor?: string;
    cnf_role?: CnfPodWorkload['cnf_role'];
    node_name?: string;
    replicas?: number;
    cpu_cores?: number;
    memory_gi?: number;
    hugepages_1gi?: number;
    kube_ovn_subnet?: string;
    attach_sriov?: boolean;
    pod_image_id?: string;
    image_uri?: string;
    rook_ceph_storage_class?: 'rook-ceph-rbd-external' | 'rook-cephfs-external' | 'none';
    pvc_size_gi?: number;
  }): CnfPodWorkload {
    const cleanName = String(input.name || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(cleanName)) {
      throw new Error("CNF Pod name must be 3-63 lowercase DNS characters (a-z, 0-9, '-').");
    }
    if (this.cnfPods.has(cleanName)) {
      throw new Error(`CNF workload '${cleanName}' already exists.`);
    }

    const replicas = Number(input.replicas ?? 2);
    const cpuCores = Number(input.cpu_cores ?? 8);
    const memoryGi = Number(input.memory_gi ?? 16);
    const hugepages1gi = Number(input.hugepages_1gi ?? 4);

    if (!Number.isInteger(replicas) || replicas < 1 || replicas > 32) {
      throw new Error('replicas must be an integer between 1 and 32.');
    }
    if (!Number.isInteger(cpuCores) || cpuCores < 1 || cpuCores > 128) {
      throw new Error('cpu_cores must be an integer between 1 and 128.');
    }
    if (!Number.isInteger(memoryGi) || memoryGi < 1 || memoryGi > 512) {
      throw new Error('memory_gi must be an integer between 1 and 512.');
    }
    if (!Number.isInteger(hugepages1gi) || hugepages1gi < 0 || hugepages1gi > memoryGi) {
      throw new Error('hugepages_1gi must be between 0 and memory_gi.');
    }

    let resolvedPodImageId = input.pod_image_id?.trim() || undefined;
    let resolvedImageUri = input.image_uri?.trim() || undefined;
    if (resolvedPodImageId) {
      const img = this.managedImages.get(resolvedPodImageId);
      if (!img) {
        throw new Error(`Pod container image '${resolvedPodImageId}' not found in Image Center.`);
      }
      if (img.category !== 'POD_CONTAINER') {
        throw new Error(`Image '${resolvedPodImageId}' belongs to '${img.category}' (expected 'POD_CONTAINER' for Pool 2 CNF Pod).`);
      }
      resolvedImageUri = img.source_uri;
    } else if (!resolvedImageUri) {
      const roleLower = (input.cnf_role || '5GC_AMF').toLowerCase().replace(/_/g, '-');
      const fallback = this.managedImages.get('pod-5gc-amf-cnf');
      resolvedPodImageId = fallback?.id;
      resolvedImageUri = fallback && input.cnf_role === '5GC_AMF'
        ? fallback.source_uri
        : `registry.metal3.local:5000/telco-cnf/${roleLower}:v2.1.0`;
    }

    if (resolvedImageUri && /(github\.com|ghcr\.io|docker\.io|quay\.io)/i.test(resolvedImageUri)) {
      throw new Error('Blocked by Zero-GitHub Air-Gap policy: Pod container image URI cannot reference external public registries.');
    }

    const pool2Nodes = Array.from(this.hosts.values()).filter((h) => h.node_pool === 'pool2');
    const targetNode = input.node_name?.trim() || pool2Nodes[0]?.name || 'bmh-gpu-supernode-01';
    if (this.hosts.size > 0 && !this.hosts.has(targetNode)) {
      throw new Error(`Target baremetal node '${targetNode}' not found in Metal3 fleet.`);
    }
    const resolvedHost = this.hosts.get(targetNode);
    if (resolvedHost && resolvedHost.node_pool !== 'pool2') {
      throw new Error(
        `Pool isolation violation: CNF Pods must schedule on pool2 (CNF Pod Pool), but '${targetNode}' belongs to '${resolvedHost.node_pool || resolvedHost.assigned_role}'.`,
      );
    }

    const namespace = String(input.namespace || 'cnf-5gc-core').trim().toLowerCase();
    const kubeOvnSubnet = String(input.kube_ovn_subnet || 'vnf-underlay-vlan200').trim();
    if (this.kubeOvnSubnets.size > 0 && !this.kubeOvnSubnets.has(kubeOvnSubnet)) {
      throw new Error(`Kube-OVN Subnet '${kubeOvnSubnet}' not found.`);
    }

    const multusNads = ['calico-mgmt-vlan100', `${namespace}/kube-ovn-underlay-vlan200`];
    if (input.attach_sriov !== false) {
      multusNads.push(`${namespace}/sriov-mlx5-vlan201`);
    }

    const storageClass = input.rook_ceph_storage_class || 'rook-ceph-rbd-external';
    const pvcSize = Number(input.pvc_size_gi ?? 64);

    const now = new Date().toISOString();
    const workload: CnfPodWorkload = {
      name: cleanName,
      namespace,
      cnf_vendor: String(input.cnf_vendor || 'Cloud-Native 5GC CNF').trim().slice(0, 64),
      cnf_role: input.cnf_role || '5GC_AMF',
      node_pool: 'pool2',
      node_name: targetNode,
      replicas,
      ready_replicas: replicas,
      status: 'Running',
      cpu_cores: cpuCores,
      memory_gi: memoryGi,
      hugepages_1gi: hugepages1gi,
      kube_ovn_subnet: kubeOvnSubnet,
      multus_nads: multusNads,
      pod_image_id: resolvedPodImageId,
      image_uri: resolvedImageUri,
      image_pull_policy: 'Never',
      rook_ceph_pvc:
        storageClass === 'none'
          ? undefined
          : {
              claim_name: `pvc-${cleanName}`,
              storage_class: storageClass,
              size_gi: Number.isInteger(pvcSize) && pvcSize > 0 ? pvcSize : 64,
              access_network: '10.241.10.0/24 (Rook-Ceph External)',
            },
      created_at: now,
      updated_at: now,
    };

    this.cnfPods.set(workload.name, workload);
    this.addLog(
      'k8s-install',
      'calico-multus-cni',
      `[Pool2-CNF] Deployed CNF Pod '${workload.name}' (${workload.replicas} replicas, image=${workload.image_uri}) on ${workload.node_name} [metal3.io/node-pool=pool2]`,
      'success',
    );
    return workload;
  }

  public performCnfPodAction(
    name: string,
    action: 'start' | 'stop' | 'restart' | 'scale',
    replicas?: number,
  ): CnfPodWorkload {
    const cnf = this.cnfPods.get(name);
    if (!cnf) {
      throw new Error(`CNF Pod workload '${name}' not found.`);
    }
    if (action === 'stop') {
      cnf.status = 'ScaledDown';
      cnf.ready_replicas = 0;
    } else if (action === 'start' || action === 'restart') {
      cnf.status = 'Running';
      cnf.ready_replicas = cnf.replicas;
    } else if (action === 'scale') {
      const nextReplicas = Number(replicas ?? cnf.replicas + 1);
      if (!Number.isInteger(nextReplicas) || nextReplicas < 1 || nextReplicas > 32) {
        throw new Error('replicas must be an integer between 1 and 32.');
      }
      cnf.replicas = nextReplicas;
      cnf.ready_replicas = nextReplicas;
      cnf.status = 'Running';
    } else {
      throw new Error(`Unsupported CNF action '${action}'.`);
    }
    cnf.updated_at = new Date().toISOString();
    this.addLog('k8s-install', 'calico-multus-cni', `[Pool2-CNF] Executed '${action}' on '${cnf.name}' (ready=${cnf.ready_replicas}/${cnf.replicas})`, 'info');
    return cnf;
  }

  public deleteCnfPod(name: string): boolean {
    const existed = this.cnfPods.delete(name);
    if (existed) {
      this.addLog('k8s-install', 'calico-multus-cni', `[Pool2-CNF] Deleted CNF Pod workload '${name}'`, 'warn');
    }
    return existed;
  }

  public getCnfPodYamlManifest(name: string): string {
    const cnf = this.cnfPods.get(name);
    if (!cnf) {
      throw new Error(`CNF Pod workload '${name}' not found.`);
    }
    const pvcSection = cnf.rook_ceph_pvc
      ? `
          volumeMounts:
            - name: cnf-state
              mountPath: /var/lib/cnf-state
      volumes:
        - name: cnf-state
          persistentVolumeClaim:
            claimName: ${cnf.rook_ceph_pvc.claim_name}
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: ${cnf.rook_ceph_pvc.claim_name}
  namespace: ${cnf.namespace}
  annotations:
    rook.io/storage-network-plane: "10.241.10.0/24 (rook-ceph-external)"
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: ${cnf.rook_ceph_pvc.storage_class}
  resources:
    requests:
      storage: ${cnf.rook_ceph_pvc.size_gi}Gi`
      : '';

    return `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${cnf.name}
  namespace: ${cnf.namespace}
  labels:
    metal3.io/node-pool: "pool2"
    cnf.cnis.io/role: "${cnf.cnf_role}"
    cnf.cnis.io/vendor: "${cnf.cnf_vendor.replace(/"/g, '\\"')}"
spec:
  replicas: ${cnf.replicas}
  selector:
    matchLabels:
      app: ${cnf.name}
  template:
    metadata:
      labels:
        app: ${cnf.name}
        metal3.io/node-pool: "pool2"
      annotations:
        k8s.v1.cni.cncf.io/networks: '${JSON.stringify(cnf.multus_nads)}'
        ovn.kubernetes.io/logical_switch: "${cnf.kube_ovn_subnet}"
    spec:
      nodeSelector:
        metal3.io/node-pool: pool2
        kubernetes.io/hostname: ${cnf.node_name}
      tolerations:
        - key: metal3.io/workload-pool
          operator: Equal
          value: pool2-cnf-pod
          effect: NoSchedule
      containers:
        - name: ${cnf.name}
          image: ${cnf.image_uri || `registry.metal3.local:5000/telco-cnf/${cnf.cnf_role.toLowerCase().replace(/_/g, '-')}:v2.1.0`}
          imagePullPolicy: ${cnf.image_pull_policy || 'Never'}
          resources:
            requests:
              cpu: "${cnf.cpu_cores}"
              memory: "${cnf.memory_gi}Gi"${cnf.hugepages_1gi > 0 ? `\n              hugepages-1Gi: "${cnf.hugepages_1gi}Gi"` : ''}
            limits:
              cpu: "${cnf.cpu_cores}"
              memory: "${cnf.memory_gi}Gi"${cnf.hugepages_1gi > 0 ? `\n              hugepages-1Gi: "${cnf.hugepages_1gi}Gi"` : ''}${pvcSection}`;
  }

  public getAirgapChronydCephTopology(): AirgapChronydCephTopology {
    return {
      simulation_baseline: true,
      ai_agent_pods: [
        {
          agent_id: 'eph-agent',
          display_name: 'EPH-Agent (Bootstrap AI Agent Pod)',
          kind: 'Pod',
          pod_name: 'metal3-eph-agent-inmem',
          namespace: 'metal3-system',
          placement_node: 'eph-node.bootstrap.infra.local (EPH-Live OS)',
          os_environment: 'EPH-Live OS v2.4.0 (SquashFS + tmpfs, pre-baked kubeadm/kubelet)',
          image: 'registry.metal3.local:5000/ai-agent-stack/eph-ai-agent:v2.4.0',
          image_pull_policy: 'Never (Preloaded Offline OCI Tar)',
          volume_mode: 'emptyDir(medium: Memory · 512Mi · 0 disk writes)',
          ai_runtime_role: 'AI Orchestrator Pod inside EPH K8s control plane driving Redfish, Ironic PXE, air-gapped CAPI bootstrap & pre-pivot health reasoning',
          status: 'Running',
          capabilities: [
            'Runs as Static Pod inside EPH single-node K8s',
            'LLM-assisted Redfish / Ironic anomaly triage',
            'Zero-GitHub offline CAPM3/BMO manifest injection',
            'Pre-baked kubeadm/kubelet readiness check',
          ],
        },
        {
          agent_id: 'target-agent',
          display_name: 'Target-Agent (Target K8s AI Agent Pod)',
          kind: 'Pod',
          pod_name: 'capm3-target-agent-operator-9c41a2',
          namespace: 'capi-system',
          placement_node: 'bmh-cp-master-01..03 (Target Control Plane)',
          os_environment: 'Ubuntu 24.04 Metal3 Immutable OS (pre-baked kubeadm/kubelet)',
          image: 'registry.metal3.local:5000/ai-agent-stack/target-ai-agent:v2.4.0',
          image_pull_policy: 'IfNotPresent (Local Mirror registry.metal3.local:5000)',
          volume_mode: 'etcd CRD Custodian + Rook-Ceph External PVC',
          ai_runtime_role: 'AI Agent Pod inside Target Cluster coordinating post-pivot CAPI ownership, pool1/pool2 hybrid scheduling, 5-CNI convergence & Rook-Ceph health',
          status: 'Running',
          capabilities: [
            'Runs as HA Deployment Pod in capi-system namespace',
            'Post-pivot BareMetalHost & CAPI CRD AI diagnosis',
            'Pool1 (VM VNF) / Pool2 (CNF Pod) isolation guard',
            'Monitors chronyd drift & Rook-Ceph Init/External planes',
          ],
        },
      ],
      airgap_capi: {
        github_access_allowed: false,
        zero_github_policy: 'STRICT_OFFLINE_NO_GITHUB: clusterctl & Metal3 MUST NOT fetch from github.com or external internet.',
        blocked_domains: ['github.com', 'raw.githubusercontent.com', 'api.github.com', 'ghcr.io', 'registry.k8s.io'],
        local_clusterctl_config: '/etc/cluster-api/clusterctl.yaml',
        local_offline_repo: 'file:///opt/metal3/offline-repo/cluster-api/',
        local_oci_registry: 'registry.metal3.local:5000',
        providers: [
          {
            name: 'cluster-api (core)',
            type: 'Core',
            version: 'v1.8.4',
            local_source: 'file:///opt/metal3/offline-repo/cluster-api/core-cluster-api/v1.8.4/core-components.yaml',
            image_mirror: 'registry.metal3.local:5000/cluster-api/cluster-api-controller:v1.8.4',
            github_fetch_disabled: true,
          },
          {
            name: 'bootstrap-kubeadm',
            type: 'Bootstrap',
            version: 'v1.8.4',
            local_source: 'file:///opt/metal3/offline-repo/cluster-api/bootstrap-kubeadm/v1.8.4/bootstrap-components.yaml',
            image_mirror: 'registry.metal3.local:5000/cluster-api/kubeadm-bootstrap-controller:v1.8.4',
            github_fetch_disabled: true,
          },
          {
            name: 'control-plane-kubeadm',
            type: 'ControlPlane',
            version: 'v1.8.4',
            local_source: 'file:///opt/metal3/offline-repo/cluster-api/control-plane-kubeadm/v1.8.4/control-plane-components.yaml',
            image_mirror: 'registry.metal3.local:5000/cluster-api/kubeadm-control-plane-controller:v1.8.4',
            github_fetch_disabled: true,
          },
          {
            name: 'infrastructure-metal3 (CAPM3)',
            type: 'Infrastructure',
            version: 'v1.8.0',
            local_source: 'file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml',
            image_mirror: 'registry.metal3.local:5000/metal3-io/cluster-api-provider-metal3:v1.8.0',
            github_fetch_disabled: true,
          },
          {
            name: 'baremetal-operator + ironic',
            type: 'AddOn',
            version: 'v0.7.1 / 26.1.0',
            local_source: 'file:///opt/metal3/offline-repo/metal3/02-bmo-capm3-offline.yaml',
            image_mirror: 'registry.metal3.local:5000/metal3-io/baremetal-operator:v0.7.1',
            github_fetch_disabled: true,
          },
        ],
      },
      prebaked_os_images: [
        {
          id: 'eph-live-os-v2.4.0',
          target_role: 'eph-node',
          os_name: 'EPH-Live OS v2.4.0 (RAM SquashFS + overlayfs)',
          kernel: '6.8.0-45-generic',
          prebaked_binaries: ['/usr/bin/kubeadm (v1.35.0)', '/usr/bin/kubelet (v1.35.0)', '/usr/bin/kubectl (v1.35.0)', '/usr/local/bin/clusterctl (v1.8.4)', '/usr/sbin/chronyd (4.5)', '/usr/bin/containerd (v1.7.20)'],
          runtime_download_required: false,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        },
        {
          id: 'target-cp-master-os',
          target_role: 'control-plane',
          os_name: 'Ubuntu 24.04 Metal3 Master Immutable QCOW2',
          kernel: '6.8.0-45-generic',
          prebaked_binaries: ['/usr/bin/kubeadm (v1.35.0)', '/usr/bin/kubelet (v1.35.0)', '/usr/bin/kubectl (v1.35.0)', '/usr/local/bin/clusterctl (v1.8.4)', '/usr/sbin/chronyd (4.5)', '/usr/bin/containerd (v1.7.20)'],
          runtime_download_required: false,
          sha256: '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4',
        },
        {
          id: 'pool1-vnf-vm-os',
          target_role: 'pool1-vm-vnf',
          os_name: 'Ubuntu 24.04 KVM + 1Gi HugePages + OVS-DPDK Worker QCOW2',
          kernel: '6.8.0-45-lowlatency',
          prebaked_binaries: ['/usr/bin/kubeadm (v1.35.0)', '/usr/bin/kubelet (v1.35.0)', '/usr/bin/kubectl (v1.35.0)', '/usr/sbin/chronyd (4.5)', '/usr/bin/qemu-system-x86_64', '/usr/bin/ovs-vsctl'],
          runtime_download_required: false,
          sha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
        },
        {
          id: 'pool2-cnf-pod-os',
          target_role: 'pool2-cnf-pod',
          os_name: 'Ubuntu 24.04 Cloud-Native CNF + Multi-CNI + Ceph CSI QCOW2',
          kernel: '6.8.0-45-generic',
          prebaked_binaries: ['/usr/bin/kubeadm (v1.35.0)', '/usr/bin/kubelet (v1.35.0)', '/usr/bin/kubectl (v1.35.0)', '/usr/sbin/chronyd (4.5)', '/usr/bin/containerd (v1.7.20)', '/usr/bin/rbd'],
          runtime_download_required: false,
          sha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
        },
      ],
      cluster_api_os_targets: [
        {
          os_target: 'eph-node-os',
          display_name: 'EPH-Live OS (Phase 1 Bootstrap Management Cluster)',
          clusterctl_action: 'clusterctl init --config=/etc/cluster-api/clusterctl.yaml (5 Providers from file://)',
          clusterctl_config: '/etc/cluster-api/clusterctl.yaml',
          local_provider_repo: 'file:///opt/metal3/offline-repo/cluster-api',
          prebaked_kubeadm: '/usr/bin/kubeadm (v1.35.0)',
          prebaked_kubelet: '/usr/bin/kubelet (v1.35.0)',
          prebaked_clusterctl: '/usr/local/bin/clusterctl (v1.8.4)',
          agent_pod: 'metal3-eph-agent-inmem (/bin/eph-agent)',
          offline_verified: true,
        },
        {
          os_target: 'target-node-os',
          display_name: 'Target Node OS (Phase 2 Control-Plane Self-Hosting & Pool1/Pool2)',
          clusterctl_action: 'clusterctl init --kubeconfig=target + clusterctl move (Zero-GitHub Pivot)',
          clusterctl_config: '/etc/cluster-api/clusterctl.yaml',
          local_provider_repo: 'file:///opt/metal3/offline-repo/cluster-api',
          prebaked_kubeadm: '/usr/bin/kubeadm (v1.35.0)',
          prebaked_kubelet: '/usr/bin/kubelet (v1.35.0)',
          prebaked_clusterctl: '/usr/local/bin/clusterctl (v1.8.4)',
          agent_pod: 'capm3-target-agent-operator (/bin/target-agent)',
          offline_verified: true,
        },
      ],
      chronyd_topology: {
        every_node_chronyd_enforced: true,
        ironic_k8s_init_ip: '10.240.10.20',
        external_upstream_ntps: ['ntp1.upstream.corp', 'ntp2.upstream.corp'],
        rules: [
          {
            node_group: 'eph-node',
            os_type: 'EPH-Live OS (Single-Node Bootstrap)',
            chronyd_status: 'Synced & Active',
            sync_mode: 'UPSTREAM_EXTERNAL_NTP',
            upstream_servers: ['ntp1.upstream.corp', 'ntp2.upstream.corp'],
            network_plane: 'Uplink / External NTP Plane (10.200.0.10)',
            serves_workers: false,
            chrony_conf_snippet: 'server ntp1.upstream.corp iburst\nserver ntp2.upstream.corp iburst\nmakestep 1.0 3\nrtcsync',
          },
          {
            node_group: 'control-plane',
            os_type: 'Target Master Nodes (bmh-cp-master-01..03)',
            chronyd_status: 'Synced & Active',
            sync_mode: 'UPSTREAM_EXTERNAL_NTP',
            upstream_servers: ['ntp1.upstream.corp', 'ntp2.upstream.corp'],
            network_plane: 'External NTP Upstream -> Serves K8s Init IP 10.240.10.20',
            serves_workers: true,
            allow_cidr: '10.240.10.0/24',
            chrony_conf_snippet: 'server ntp1.upstream.corp iburst\nserver ntp2.upstream.corp iburst\nallow 10.240.10.0/24\nbindaddress 10.240.10.20\nlocal stratum 3\nmakestep 1.0 3',
          },
          {
            node_group: 'pool1-worker',
            os_type: 'Pool 1 VM VNF Workers (bmh-compute-worker-01..04)',
            chronyd_status: 'Synced & Active',
            sync_mode: 'IRONIC_K8S_INIT_IP',
            upstream_servers: ['10.240.10.20'],
            network_plane: 'K8s Init Network (10.240.10.0/24 VLAN 100 · Ironic Endpoint IP)',
            serves_workers: false,
            chrony_conf_snippet: 'server 10.240.10.20 iburst prefer\nmakestep 1.0 3\nrtcsync',
          },
          {
            node_group: 'pool2-worker',
            os_type: 'Pool 2 CNF Pod Workers (bmh-gpu-supernode-01..08)',
            chronyd_status: 'Synced & Active',
            sync_mode: 'IRONIC_K8S_INIT_IP',
            upstream_servers: ['10.240.10.20'],
            network_plane: 'K8s Init Network (10.240.10.0/24 VLAN 100 · Ironic Endpoint IP)',
            serves_workers: false,
            chrony_conf_snippet: 'server 10.240.10.20 iburst prefer\nmakestep 1.0 3\nrtcsync',
          },
        ],
      },
      network_planes: [
        {
          id: 'k8s-init',
          name: 'K8s Init Network (Control & Ironic PXE/NTP)',
          name_zh: 'K8s Init 初始化与带内控制网络',
          cidr: '10.240.10.0/24',
          vlan_id: 100,
          mtu: 1500,
          interface_binding: 'eth0 (Ironic Endpoint: 10.240.10.20)',
          serves_pools: ['eph-node', 'control-plane', 'pool1', 'pool2'],
          purpose: 'kubeadm init/join, Ironic/BMO/CAPM3 API, and worker chronyd NTP synchronization to Ironic IP 10.240.10.20',
        },
        {
          id: 'external-data',
          name: 'External / Data Network (VNF & CNF Workload Plane)',
          name_zh: 'External / Data 业务数据平面网络',
          cidr: '10.250.0.0/16',
          vlan_id: 200,
          mtu: 9000,
          interface_binding: 'Multus + Kube-OVN Underlay + OVS-DPDK + SR-IOV (bond1/vf)',
          serves_pools: ['pool1 (3PP VNF VMs)', 'pool2 (CNF Pods)'],
          purpose: 'High-throughput North-South / East-West carrier data plane for KubeVirt 3PP VNF VMs and Cloud-Native CNF Pods',
        },
        {
          id: 'rook-ceph-init',
          name: 'Rook-Ceph Storage Init Network (Cluster / Replication)',
          name_zh: 'Rook-Ceph 存储 Init 内部复制网络',
          cidr: '10.242.20.0/24',
          vlan_id: 301,
          mtu: 9000,
          interface_binding: 'ens3f0 (Ceph cluster_network · Jumbo Frame 9000)',
          ceph_network_key: 'cluster_network',
          serves_pools: ['control-plane', 'pool1', 'pool2 (Rook-Ceph OSDs)'],
          purpose: 'Dedicated Rook-Ceph OSD replication, heartbeat, and backfill recovery network isolated from K8s Init and Data traffic',
        },
        {
          id: 'rook-ceph-external',
          name: 'Rook-Ceph Storage External Network (Public / CSI Client)',
          name_zh: 'Rook-Ceph 存储 External 客户端接入网络',
          cidr: '10.241.10.0/24',
          vlan_id: 300,
          mtu: 9000,
          interface_binding: 'ens2f0 (Ceph public_network · Mon/Mgr/CSI)',
          ceph_network_key: 'public_network',
          serves_pools: ['pool1 (CDI DataVolumes)', 'pool2 (CNF RBD/CephFS PVCs)'],
          purpose: 'External client-facing Ceph Mon/Mgr/CSI network serving CDI VM disks in pool1 and CNF Pod PVCs in pool2',
        },
      ],
    };
  }

  public validateAirgapProviderSource(input: {
    provider_url: string;
    image_registry?: string;
  }): {
    allowed: boolean;
    reason: string;
    normalized_provider_url: string;
    normalized_registry: string;
    github_blocked: boolean;
  } {
    const providerUrl = String(input.provider_url || '').trim();
    const imageRegistry = String(input.image_registry || 'registry.metal3.local:5000').trim();
    if (!providerUrl) {
      throw new Error('provider_url is required for air-gapped CAPI validation.');
    }

    const combined = `${providerUrl} ${imageRegistry}`.toLowerCase();
    const blockedHosts = ['github.com', 'githubusercontent.com', 'api.github.com', 'ghcr.io', 'registry.k8s.io', 'quay.io', 'docker.io'];
    const matchedBlocked = blockedHosts.find((host) => combined.includes(host));
    if (matchedBlocked) {
      return {
        allowed: false,
        github_blocked: true,
        normalized_provider_url: providerUrl,
        normalized_registry: imageRegistry,
        reason: `Air-gap policy violation: '${matchedBlocked}' is blocked. Metal3 & Cluster API must fetch only from local offline repo (file:///opt/metal3/offline-repo/...) and local OCI registry (registry.metal3.local:5000).`,
      };
    }

    const isLocalPath =
      providerUrl.startsWith('file:///opt/metal3/') ||
      providerUrl.startsWith('deploy/metal3-offline/') ||
      providerUrl.startsWith('http://10.') ||
      providerUrl.startsWith('https://registry.metal3.local');
    const isLocalRegistry =
      imageRegistry.startsWith('registry.metal3.local') ||
      imageRegistry.startsWith('10.');

    if (!isLocalPath || !isLocalRegistry) {
      return {
        allowed: false,
        github_blocked: false,
        normalized_provider_url: providerUrl,
        normalized_registry: imageRegistry,
        reason: 'Provider URL and OCI registry must resolve to approved air-gapped local repositories (file:///opt/metal3/offline-repo/... and registry.metal3.local:5000).',
      };
    }

    return {
      allowed: true,
      github_blocked: false,
      normalized_provider_url: providerUrl,
      normalized_registry: imageRegistry,
      reason: 'Verified air-gapped CAPI / Metal3 provider source (zero GitHub access, local mirror confirmed).',
    };
  }

  private seedKubeOvn(): void {
    const now = new Date().toISOString();
    const initialVpcs: KubeOvnVpc[] = [
      {
        name: 'ovn-default',
        enable_external: true,
        enable_bfd: true,
        namespaces: ['default', 'kube-system', 'metal3-system'],
        subnets: ['ovn-default', 'join'],
        status: 'Active',
        static_routes_count: 2,
      },
      {
        name: 'vpc-vnf-3pp-core',
        enable_external: true,
        enable_bfd: true,
        namespaces: ['vnf-3pp-prod', 'vnf-3pp-sec'],
        subnets: ['vnf-underlay-vlan200', 'vnf-sec-geneve-vpc'],
        status: 'Active',
        static_routes_count: 6,
      },
    ];
    for (const vpc of initialVpcs) {
      this.kubeOvnVpcs.set(vpc.name, vpc);
    }

    const initialSubnets: KubeOvnSubnet[] = [
      {
        name: 'ovn-default',
        vpc: 'ovn-default',
        protocol: 'IPv4',
        cidr: '10.16.0.0/16',
        gateway: '10.16.0.1',
        network_type: 'geneve',
        provider: 'ovn',
        nat_outgoing: true,
        u2o_interconnection: false,
        enable_ecmp: true,
        namespaces: ['default', 'metal3-system'],
        used_ips: 38,
        available_ips: 65496,
        status: 'Active',
        created_at: new Date(Date.now() - 86400_000 * 5).toISOString(),
      },
      {
        name: 'join',
        vpc: 'ovn-default',
        protocol: 'IPv4',
        cidr: '100.64.0.0/16',
        gateway: '100.64.0.1',
        network_type: 'geneve',
        provider: 'ovn',
        nat_outgoing: false,
        u2o_interconnection: false,
        enable_ecmp: false,
        namespaces: ['kube-system'],
        used_ips: 15,
        available_ips: 65518,
        status: 'Active',
        created_at: new Date(Date.now() - 86400_000 * 5).toISOString(),
      },
      {
        name: 'vnf-underlay-vlan200',
        vpc: 'vpc-vnf-3pp-core',
        protocol: 'IPv4',
        cidr: '10.250.10.0/24',
        gateway: '10.250.10.1',
        network_type: 'vlan',
        vlan_id: 200,
        provider: 'kube-ovn-underlay-vlan200.vnf-3pp-prod',
        nat_outgoing: false,
        u2o_interconnection: true,
        enable_ecmp: true,
        namespaces: ['vnf-3pp-prod'],
        used_ips: 24,
        available_ips: 229,
        status: 'Active',
        created_at: new Date(Date.now() - 86400_000 * 3).toISOString(),
      },
      {
        name: 'vnf-sec-geneve-vpc',
        vpc: 'vpc-vnf-3pp-core',
        protocol: 'IPv4',
        cidr: '10.251.20.0/24',
        gateway: '10.251.20.1',
        network_type: 'geneve',
        provider: 'ovn',
        nat_outgoing: true,
        u2o_interconnection: true,
        enable_ecmp: false,
        namespaces: ['vnf-3pp-sec'],
        used_ips: 11,
        available_ips: 242,
        status: 'Active',
        created_at: now,
      },
    ];
    for (const subnet of initialSubnets) {
      this.kubeOvnSubnets.set(subnet.name, subnet);
    }
  }

  public getKubeOvnOverview(): KubeOvnOverview {
    const vpcs = Array.from(this.kubeOvnVpcs.values());
    const subnets = Array.from(this.kubeOvnSubnets.values());
    const underlayCount = subnets.filter((s) => s.network_type === 'vlan').length;
    const overlayCount = subnets.filter((s) => s.network_type === 'geneve').length;
    const usedIps = subnets.reduce((acc, s) => acc + s.used_ips, 0);

    return {
      simulation_baseline: true,
      version: 'v1.13.4',
      ovn_version: '24.09',
      ovs_version: '3.3.1',
      default_network_type: 'Geneve Overlay + VLAN Underlay (U2O)',
      components: [
        {
          name: 'ovn-central',
          namespace: 'kube-system',
          status: 'Running',
          ready_replicas: '3/3',
          version: 'v1.13.4',
          role: 'OVN Northbound / Southbound Raft Consensus DB',
        },
        {
          name: 'kube-ovn-controller',
          namespace: 'kube-system',
          status: 'Running',
          ready_replicas: '2/2',
          version: 'v1.13.4',
          role: 'VPC / Subnet / LogicalSwitch / U2O Reconciler',
        },
        {
          name: 'kube-ovn-cni',
          namespace: 'kube-system',
          status: 'Running',
          ready_replicas: '10/10',
          version: 'v1.13.4',
          role: 'Per-Node OVS Bridge, QoS & KubeVirt Pod IP Binding',
        },
        {
          name: 'kube-ovn-speaker',
          namespace: 'kube-system',
          status: 'Running',
          ready_replicas: '3/3',
          version: 'v1.13.4',
          role: 'EVPN / BGP Underlay Route & EIP Speaker',
        },
        {
          name: 'kube-ovn-monitor',
          namespace: 'kube-system',
          status: 'Running',
          ready_replicas: '1/1',
          version: 'v1.13.4',
          role: 'OVN Flow Table & Southbound Latency Exporter',
        },
      ],
      vpcs,
      subnets,
      summary: {
        total_vpcs: vpcs.length,
        total_subnets: subnets.length,
        underlay_vlan_subnets: underlayCount,
        overlay_geneve_subnets: overlayCount,
        allocated_pod_vnf_ips: usedIps,
      },
    };
  }

  public createKubeOvnSubnet(input: {
    name: string;
    vpc?: string;
    cidr: string;
    gateway?: string;
    network_type?: 'geneve' | 'vlan';
    vlan_id?: number;
    namespaces?: string[];
    nat_outgoing?: boolean;
    u2o_interconnection?: boolean;
    enable_ecmp?: boolean;
  }): KubeOvnSubnet {
    const cleanName = String(input.name || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,50}[a-z0-9]$/.test(cleanName)) {
      throw new Error("Subnet name must be 3-52 lowercase DNS characters (a-z, 0-9, '-').");
    }
    if (this.kubeOvnSubnets.has(cleanName)) {
      throw new Error(`Kube-OVN Subnet '${cleanName}' already exists.`);
    }

    const cidr = String(input.cidr || '').trim();
    const cidrMatch = cidr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
    if (!cidrMatch) {
      throw new Error('cidr must be a valid IPv4 CIDR block (e.g. 10.252.30.0/24).');
    }
    const octets = [Number(cidrMatch[1]), Number(cidrMatch[2]), Number(cidrMatch[3]), Number(cidrMatch[4])];
    const prefix = Number(cidrMatch[5]);
    if (octets.some((o) => o < 0 || o > 255) || prefix < 8 || prefix > 30) {
      throw new Error('cidr octets (0-255) or prefix length (/8-/30) out of range.');
    }

    const gateway = String(input.gateway || `${octets[0]}.${octets[1]}.${octets[2]}.1`).trim();
    const networkType: 'geneve' | 'vlan' = input.network_type === 'vlan' ? 'vlan' : 'geneve';
    let vlanId: number | undefined;
    if (networkType === 'vlan') {
      vlanId = Number(input.vlan_id ?? 210);
      if (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094) {
        throw new Error('vlan_id must be an integer between 1 and 4094 for vlan underlay subnets.');
      }
    }

    const vpcName = String(input.vpc || 'vpc-vnf-3pp-core').trim();
    if (!this.kubeOvnVpcs.has(vpcName)) {
      throw new Error(`Kube-OVN VPC '${vpcName}' not found.`);
    }

    const totalHosts = Math.max(4, Math.pow(2, 32 - prefix) - 3);
    const subnet: KubeOvnSubnet = {
      name: cleanName,
      vpc: vpcName,
      protocol: 'IPv4',
      cidr,
      gateway,
      network_type: networkType,
      vlan_id: vlanId,
      provider: networkType === 'vlan' ? `kube-ovn-underlay-vlan${vlanId}.kube-system` : 'ovn',
      nat_outgoing: input.nat_outgoing ?? networkType === 'geneve',
      u2o_interconnection: input.u2o_interconnection ?? true,
      enable_ecmp: input.enable_ecmp ?? true,
      namespaces: Array.isArray(input.namespaces) && input.namespaces.length > 0 ? input.namespaces : ['vnf-3pp-prod'],
      used_ips: 2,
      available_ips: totalHosts - 2,
      status: 'Active',
      created_at: new Date().toISOString(),
    };

    this.kubeOvnSubnets.set(subnet.name, subnet);
    const vpc = this.kubeOvnVpcs.get(vpcName);
    if (vpc && !vpc.subnets.includes(subnet.name)) {
      vpc.subnets.push(subnet.name);
    }

    this.addLog(
      'k8s-install',
      'calico-multus-cni',
      `[Kube-OVN] Created ${subnet.network_type.toUpperCase()} Subnet '${subnet.name}' (${subnet.cidr}, VPC=${subnet.vpc})`,
      'success',
      `apiVersion: kubeovn.io/v1 kind: Subnet metadata.name=${subnet.name}`,
    );
    return subnet;
  }

  public deleteKubeOvnSubnet(name: string): boolean {
    if (name === 'ovn-default' || name === 'join') {
      throw new Error(`Protected system subnet '${name}' cannot be deleted.`);
    }
    const existing = this.kubeOvnSubnets.get(name);
    if (!existing) return false;
    this.kubeOvnSubnets.delete(name);
    const vpc = this.kubeOvnVpcs.get(existing.vpc);
    if (vpc) {
      vpc.subnets = vpc.subnets.filter((s) => s !== name);
    }
    this.addLog('k8s-install', 'calico-multus-cni', `[Kube-OVN] Deleted Subnet '${name}'`, 'warn');
    return true;
  }

  public getCniFleetSnapshot(): CniFleetSnapshot {
    const hostsList = Array.from(this.hosts.values());
    let converged = 0;
    let degraded = 0;
    let reconciling = 0;

    const hostStates: CniFleetHostState[] = hostsList.map((h) => {
      const active = h.provisioning_status === 'ActiveInCluster';
      const basePhase: CniFleetHostState['overall_phase'] = active
        ? 'READY'
        : h.provisioning_status === 'Provisioning'
          ? 'RECONCILING'
          : 'PENDING';

      const drift = this.cniHostDriftOverrides.get(h.name);
      const plugins: Record<string, CniFleetPluginState> = {
        calico: {
          plugin: 'calico',
          interface: 'eth0',
          phase: active ? 'READY' : basePhase,
          drifted: false,
          message: 'Calico v3.28 BGP Established',
        },
        multus: {
          plugin: 'multus',
          interface: 'eth0/net*',
          phase: active ? 'READY' : basePhase,
          drifted: false,
          message: 'Multus v4.1.0 NAD Reconciled',
        },
        'kube-ovn': {
          plugin: 'kube-ovn',
          interface: 'ovn0/br-int',
          phase: active ? 'READY' : basePhase,
          drifted: false,
          message: 'Kube-OVN v1.13.4 Geneve + VLAN200 U2O Bound',
        },
        'ovs-dpdk': {
          plugin: 'ovs-dpdk',
          interface: 'net1 (br-data)',
          phase: active ? 'READY' : basePhase,
          drifted: false,
          message: 'OVS-DPDK vhost-user0 Ready',
        },
        'sriov-dpdk': {
          plugin: 'sriov-dpdk',
          interface: 'net2/net3 (VF)',
          phase: active ? 'READY' : basePhase,
          drifted: false,
          message: 'Mellanox CX-7 vfio-pci & RoCEv2 Ready',
        },
      };

      let overallPhase: CniFleetHostState['overall_phase'] = basePhase;
      if (drift && plugins[drift.plugin]) {
        plugins[drift.plugin] = {
          ...plugins[drift.plugin],
          phase: drift.phase,
          drifted: drift.phase === 'DRIFTED' || drift.phase === 'DEGRADED',
          message: drift.message,
        };
        overallPhase = drift.phase;
      }

      if (overallPhase === 'READY') converged++;
      else if (overallPhase === 'DRIFTED' || overallPhase === 'DEGRADED') degraded++;
      else if (overallPhase === 'RECONCILING') reconciling++;

      const hasGpu = Boolean(h.hardware?.gpus && !/none/i.test(h.hardware.gpus));
      return {
        host_name: h.name,
        role: h.assigned_role,
        overall_phase: overallPhase,
        interfaces: active
          ? ['eth0:Calico', 'ovn0:Kube-OVN', 'net1:OVS-DPDK', ...(hasGpu ? ['net2:SR-IOV-DPDK', 'net3:RoCEv2'] : [])]
          : [],
        plugins,
      };
    });

    const subnetsYaml = Array.from(this.kubeOvnSubnets.values())
      .map(
        (s) => `apiVersion: kubeovn.io/v1
kind: Subnet
metadata:
  name: ${s.name}
spec:
  vpc: ${s.vpc}
  protocol: ${s.protocol}
  cidrBlock: ${s.cidr}
  gateway: ${s.gateway}
  provider: ${s.provider}${s.vlan_id ? `\n  vlan: vlan-${s.vlan_id}` : ''}
  u2oInterconnection: ${s.u2o_interconnection}
  natOutgoing: ${s.nat_outgoing}`,
      )
      .join('\n---\n');

    return {
      simulation_baseline: true,
      desired_generation: this.cniDesiredGeneration,
      reconcile_cycles: this.cniReconcileCycles,
      loop_running: true,
      overall_status: degraded > 0 ? 'DRIFT_DETECTED' : 'CONVERGED',
      total_hosts: hostStates.length,
      converged_hosts: converged,
      degraded_hosts: degraded,
      reconciling_hosts: reconciling,
      hosts: hostStates,
      rendered_artifacts: {
        '00-multus.conf': JSON.stringify(
          {
            cniVersion: '0.4.0',
            name: 'multus-cni-network',
            type: 'multus',
            clusterNetwork: 'calico-primary',
            defaultNetworks: ['kube-ovn-default'],
            delegates: ['calico', 'kube-ovn', 'ovs-dpdk', 'sriov-dpdk'],
          },
          null,
          2,
        ),
        '01-calico-bgp.yaml': `apiVersion: projectcalico.org/v3
kind: BGPConfiguration
metadata:
  name: default
spec:
  asNumber: 64512
  nodeToNodeMeshEnabled: true
  serviceClusterIPs:
    - cidr: 10.96.0.0/12`,
        '02-kube-ovn-subnets.yaml': subnetsYaml,
        '03-ovs-dpdk-bridge.yaml': `apiVersion: k8s.cni.cncf.io/v1
kind: NetworkAttachmentDefinition
metadata:
  name: kube-ovn-underlay-vlan200
  namespace: vnf-3pp-prod
spec:
  config: '{"cniVersion":"0.3.1","type":"kube-ovn","server_socket":"/run/openvswitch/kube-ovn-daemon.sock","provider":"kube-ovn-underlay-vlan200.vnf-3pp-prod"}'`,
        '04-sriov-vfio-policy.yaml': `apiVersion: sriovnetwork.openshift.io/v1
kind: SriovNetworkNodePolicy
metadata:
  name: mlx5-cx7-dpdk-vfio
  namespace: openshift-sriov-network-operator
spec:
  deviceType: vfio-pci
  numVfs: 32
  mtu: 9000`,
      },
    };
  }

  public reconcileCniFleet(convergeAll: boolean = true): CniFleetSnapshot {
    this.cniReconcileCycles++;
    if (convergeAll) {
      this.cniHostDriftOverrides.clear();
      this.cniDesiredGeneration++;
      this.addLog(
        'k8s-install',
        'calico-multus-cni',
        `[CNI-Fleet] Converged all hosts (Calico + Kube-OVN + Multus + OVS-DPDK + SR-IOV) gen=#${this.cniDesiredGeneration}`,
        'success',
      );
    } else {
      for (const [hostName, drift] of this.cniHostDriftOverrides.entries()) {
        if (drift.phase === 'DRIFTED' || drift.phase === 'DEGRADED') {
          this.cniHostDriftOverrides.set(hostName, {
            ...drift,
            phase: 'RECONCILING',
            message: `Target-Agent reconciling ${drift.plugin} link state...`,
          });
        } else {
          this.cniHostDriftOverrides.delete(hostName);
        }
      }
      this.addLog('k8s-install', 'calico-multus-cni', `[CNI-Fleet] Executed single reconcile tick cycle=#${this.cniReconcileCycles}`, 'info');
    }
    return this.getCniFleetSnapshot();
  }

  public injectCniDrift(hostName: string, plugin: string = 'kube-ovn', degraded: boolean = false): CniFleetSnapshot {
    const targetHost = this.hosts.has(hostName) ? hostName : Array.from(this.hosts.keys())[0] || 'bmh-worker-k8s-01';
    const cleanPlugin = ['calico', 'multus', 'kube-ovn', 'ovs-dpdk', 'sriov-dpdk'].includes(plugin) ? plugin : 'kube-ovn';
    this.cniHostDriftOverrides.set(targetHost, {
      plugin: cleanPlugin,
      phase: degraded ? 'DEGRADED' : 'DRIFTED',
      message:
        cleanPlugin === 'kube-ovn'
          ? 'OVN Southbound Geneve / VLAN200 tunnel flow checksum drift detected'
          : `${cleanPlugin} link MTU / VF drift detected on ${targetHost}`,
    });
    this.addLog('k8s-install', 'calico-multus-cni', `[CNI-Fleet] Drift injected on ${targetHost} (${cleanPlugin})`, 'warn');
    return this.getCniFleetSnapshot();
  }

  private seedManagedImages(): void {
    const now = new Date().toISOString();
    const entries: ManagedImageEntry[] = [
      // 1. K8s Node OS Images
      {
        id: 'k8s-os-master-prebaked',
        name: 'ubuntu-24.04-metal3-master-prebaked.qcow2',
        category: 'K8S_NODE_OS',
        format: 'qcow2',
        version: 'v1.35.0-2026Q2',
        arch: 'amd64',
        size_display: '3.4 GB',
        size_bytes: 3650722201,
        sha256: '4b8f19c2e6410d8a93f50a11b20e4d7781c3a0f29944d6e8f17c220a8e1102a1',
        source_uri: 'http://10.240.10.20:6180/images/ubuntu-24.04-metal3-master-prebaked.qcow2',
        target_pool: 'control-plane',
        image_pull_policy: 'LocalCache',
        build_policy: 'Pre-baked kubeadm + kubelet + chronyd (Upstream External NTP)',
        k8s_version: 'v1.35.0',
        prebaked_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/local/bin/clusterctl', '/usr/sbin/chronyd'],
        storage_class: 'none',
        preheated_nodes: 3,
        total_target_nodes: 3,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Verified',
        updated_at: now,
      },
      {
        id: 'k8s-os-pool1-kvm-hugepages',
        name: 'ubuntu-24.04-pool1-kvm-hugepages-prebaked.qcow2',
        category: 'K8S_NODE_OS',
        format: 'qcow2',
        version: 'v1.35.0-kvm-hp',
        arch: 'amd64',
        size_display: '4.1 GB',
        size_bytes: 4402341478,
        sha256: '9c1130d84f7e2a1b4480a7a9b3d6f552e819a21f4040a1180be772f8e930c412',
        source_uri: 'http://10.240.10.20:6180/images/ubuntu-24.04-pool1-kvm-hugepages-prebaked.qcow2',
        target_pool: 'pool1',
        image_pull_policy: 'LocalCache',
        build_policy: 'Pre-baked kubeadm/kubelet + 1Gi HugePages + KVM/VFIO + chronyd(10.240.10.20)',
        k8s_version: 'v1.35.0',
        prebaked_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/sbin/chronyd', '/usr/bin/qemu-system-x86_64'],
        storage_class: 'none',
        hugepages_required: true,
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'k8s-os-pool2-cnf-multicni',
        name: 'ubuntu-24.04-pool2-cnf-multicni-prebaked.qcow2',
        category: 'K8S_NODE_OS',
        format: 'qcow2',
        version: 'v1.35.0-cnf',
        arch: 'amd64',
        size_display: '4.6 GB',
        size_bytes: 4939212390,
        sha256: '71a9b2d3081cc0f41122e33b9a8410c2f74a5d66b3c022e840c102f8c71122aa',
        source_uri: 'http://10.240.10.20:6180/images/ubuntu-24.04-pool2-cnf-multicni-prebaked.qcow2',
        target_pool: 'pool2',
        image_pull_policy: 'LocalCache',
        build_policy: 'Pre-baked kubeadm/kubelet + Multus/Kube-OVN/SR-IOV + chronyd(10.240.10.20)',
        k8s_version: 'v1.35.0',
        prebaked_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/sbin/chronyd'],
        storage_class: 'none',
        preheated_nodes: 8,
        total_target_nodes: 8,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'k8s-os-eph-live-iso',
        name: 'eph-live-os-v2.4.0-amd64.iso',
        category: 'K8S_NODE_OS',
        format: 'iso',
        version: 'v2.4.0-ramdisk',
        arch: 'amd64',
        size_display: '1.8 GB',
        size_bytes: 1932735283,
        sha256: '3f552e819a21f4040a1180be772f8e930c4129c1130d84f7e2a1b4480a7a9b3d',
        source_uri: 'http://10.240.10.20:6180/artifacts/eph-live-os/eph-live-os-v2.4.0-amd64.iso',
        target_pool: 'eph-bootstrap',
        image_pull_policy: 'LocalCache',
        build_policy: 'Pure-RAM SquashFS + overlayfs (toram, 0 disk writes)',
        k8s_version: 'v1.35.0',
        prebaked_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/local/bin/clusterctl', '/usr/sbin/chronyd', '/bin/eph-agent'],
        storage_class: 'none',
        preheated_nodes: 1,
        total_target_nodes: 1,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Verified',
        updated_at: now,
      },

      // 2. Pod OCI Container Images
      {
        id: 'pod-bmo-controller',
        name: 'metal3-io/baremetal-operator:v0.7.1',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v0.7.1',
        arch: 'amd64',
        size_display: '128 MB',
        size_bytes: 134217728,
        sha256: 'a102b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80',
        source_uri: 'registry.metal3.local:5000/metal3-io/baremetal-operator:v0.7.1',
        target_pool: 'control-plane',
        image_pull_policy: 'Never',
        build_policy: 'Go -mod=vendor (GOPROXY=off) + --network=none',
        storage_class: 'none',
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'pod-capm3-controller',
        name: 'metal3-io/cluster-api-provider-metal3:v1.8.0',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v1.8.0',
        arch: 'amd64',
        size_display: '160 MB',
        size_bytes: 167772160,
        sha256: 'b213c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8101',
        source_uri: 'registry.metal3.local:5000/metal3-io/cluster-api-provider-metal3:v1.8.0',
        target_pool: 'control-plane',
        image_pull_policy: 'Never',
        build_policy: 'Go -mod=vendor (GOPROXY=off) + --network=none',
        storage_class: 'none',
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'pod-eph-ai-agent',
        name: 'ai-agent-stack/eph-ai-agent:v2.4.0',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v2.4.0',
        arch: 'amd64',
        size_display: '64 MB',
        size_bytes: 67108864,
        sha256: 'c324d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f820202',
        source_uri: 'registry.metal3.local:5000/ai-agent-stack/eph-ai-agent:v2.4.0',
        target_pool: 'eph-bootstrap',
        image_pull_policy: 'Never',
        build_policy: 'In-Repo Go Static (GOPROXY=off + scratch --network=none)',
        storage_class: 'none',
        preheated_nodes: 1,
        total_target_nodes: 1,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Verified',
        updated_at: now,
      },
      {
        id: 'pod-target-ai-agent',
        name: 'ai-agent-stack/target-ai-agent:v2.4.0',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v2.4.0',
        arch: 'amd64',
        size_display: '96 MB',
        size_bytes: 100663296,
        sha256: 'd435e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f83030303',
        source_uri: 'registry.metal3.local:5000/ai-agent-stack/target-ai-agent:v2.4.0',
        target_pool: 'all-nodes',
        image_pull_policy: 'Never',
        build_policy: 'In-Repo Go Static (GOPROXY=off + scratch --network=none)',
        storage_class: 'none',
        preheated_nodes: 15,
        total_target_nodes: 15,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'pod-kubevirt-operator',
        name: 'kubevirt/virt-operator:v1.4.0',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v1.4.0',
        arch: 'amd64',
        size_display: '192 MB',
        size_bytes: 201326592,
        sha256: 'e546f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8404040404',
        source_uri: 'registry.metal3.local:5000/kubevirt/virt-operator:v1.4.0',
        target_pool: 'pool1',
        image_pull_policy: 'Never',
        build_policy: 'Offline OCI Tar Mirror (ctr -n k8s.io import)',
        storage_class: 'none',
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Verified',
        updated_at: now,
      },
      {
        id: 'pod-5gc-amf-cnf',
        name: 'telco-cnf/5gc-amf:v2.1.0',
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: 'v2.1.0',
        arch: 'amd64',
        size_display: '312 MB',
        size_bytes: 327155712,
        sha256: 'f65708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f850505050505',
        source_uri: 'registry.metal3.local:5000/telco-cnf/5gc-amf:v2.1.0',
        target_pool: 'pool2',
        image_pull_policy: 'Never',
        build_policy: 'Offline CNF Container Image (Pool 2 Multi-CNI)',
        storage_class: 'rook-ceph-rbd-external',
        preheated_nodes: 8,
        total_target_nodes: 8,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: false,
        status: 'Preheated',
        updated_at: now,
      },

      // 3. VM Disk / KubeVirt CDI Golden Images
      {
        id: 'vm-3pp-upf-dpdk',
        name: '3pp-upf-dpdk-vnf-v4.2.qcow2',
        category: 'VM_DISK',
        format: 'qcow2',
        version: 'v4.2.0',
        arch: 'amd64',
        size_display: '14.8 GB (40G Virt)',
        size_bytes: 15891378995,
        sha256: '18a9f2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e01',
        source_uri: 'http://10.240.10.20:6180/vm-images/3pp-upf-dpdk-vnf-v4.2.qcow2',
        target_pool: 'pool1',
        image_pull_policy: 'CDIDataVolume',
        build_policy: 'KubeVirt CDI DataVolume · 1Gi HugePages · OVS-DPDK + SR-IOV',
        storage_class: 'rook-ceph-rbd-external',
        cdi_datavolume_template: 'dv-golden-3pp-upf-v4',
        hugepages_required: true,
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Preheated',
        updated_at: now,
      },
      {
        id: 'vm-3pp-sbc-ims',
        name: '3pp-sbc-ims-vnf-v7.1.qcow2',
        category: 'VM_DISK',
        format: 'qcow2',
        version: 'v7.1.0',
        arch: 'amd64',
        size_display: '11.2 GB (30G Virt)',
        size_bytes: 12025908428,
        sha256: '29b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f80902',
        source_uri: 'http://10.240.10.20:6180/vm-images/3pp-sbc-ims-vnf-v7.1.qcow2',
        target_pool: 'pool1',
        image_pull_policy: 'CDIDataVolume',
        build_policy: 'KubeVirt CDI DataVolume · Kube-OVN VLAN 200',
        storage_class: 'rook-ceph-rbd-external',
        cdi_datavolume_template: 'dv-golden-3pp-sbc-v7',
        hugepages_required: true,
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: true,
        status: 'Verified',
        updated_at: now,
      },
      {
        id: 'vm-3pp-ngfw-sec',
        name: '3pp-ngfw-security-v6.0.qcow2',
        category: 'VM_DISK',
        format: 'qcow2',
        version: 'v6.0.0',
        arch: 'amd64',
        size_display: '18.5 GB (50G Virt)',
        size_bytes: 19864223744,
        sha256: '3ac1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8091003',
        source_uri: 'http://10.240.10.20:6180/vm-images/3pp-ngfw-security-v6.0.qcow2',
        target_pool: 'pool1',
        image_pull_policy: 'CDIDataVolume',
        build_policy: 'KubeVirt CDI DataVolume · PCIe SR-IOV Passthrough',
        storage_class: 'rook-ceph-rbd-external',
        cdi_datavolume_template: 'dv-golden-3pp-ngfw-v6',
        hugepages_required: false,
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: false,
        status: 'Ready',
        updated_at: now,
      },
      {
        id: 'vm-ubuntu-cloudimg',
        name: 'ubuntu-24.04-cloudimg-vm.qcow2',
        category: 'VM_DISK',
        format: 'qcow2',
        version: '24.04.2',
        arch: 'amd64',
        size_display: '2.4 GB (20G Virt)',
        size_bytes: 2576980377,
        sha256: '4bd2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f809101104',
        source_uri: 'http://10.240.10.20:6180/vm-images/ubuntu-24.04-cloudimg-vm.qcow2',
        target_pool: 'pool1',
        image_pull_policy: 'CDIDataVolume',
        build_policy: 'VirtIO-SCSI + Cloud-Init NoCloud Golden Base',
        storage_class: 'rook-cephfs-external',
        cdi_datavolume_template: 'dv-golden-ubuntu-2404',
        hugepages_required: false,
        preheated_nodes: 4,
        total_target_nodes: 4,
        sync_progress_percent: 100,
        checksum_verified: true,
        protected: false,
        status: 'Verified',
        updated_at: now,
      },
    ];
    for (const item of entries) {
      this.managedImages.set(item.id, item);
    }
  }

  public getManagedImagesOverview(category?: string, search?: string): ManagedImageRegistryOverview {
    const all = Array.from(this.managedImages.values());
    const cleanCat = String(category || '').trim().toUpperCase();
    const cleanSearch = String(search || '').trim().toLowerCase();

    const filtered = all.filter((item) => {
      if (cleanCat && cleanCat !== 'ALL' && item.category !== cleanCat) return false;
      if (cleanSearch) {
        const hay = `${item.name} ${item.version} ${item.source_uri} ${item.target_pool} ${item.build_policy}`.toLowerCase();
        if (!hay.includes(cleanSearch)) return false;
      }
      return true;
    });

    const totalCount = all.length;
    const totalProgress = all.reduce((acc, item) => acc + item.sync_progress_percent, 0);

    return {
      simulation_baseline: true,
      local_oci_registry: 'registry.metal3.local:5000',
      ironic_http_root: 'http://10.240.10.20:6180/images',
      cdi_storage_class: 'rook-ceph-rbd-external',
      github_access_allowed: false,
      summary: {
        total_images: totalCount,
        k8s_node_os_count: all.filter((i) => i.category === 'K8S_NODE_OS').length,
        pod_container_count: all.filter((i) => i.category === 'POD_CONTAINER').length,
        vm_disk_count: all.filter((i) => i.category === 'VM_DISK').length,
        verified_count: all.filter((i) => i.checksum_verified).length,
        preheated_ratio_percent: totalCount > 0 ? Math.round(totalProgress / totalCount) : 0,
      },
      items: filtered,
    };
  }

  public registerManagedImage(payload: {
    name: string;
    category: ManagedImageCategory;
    format?: ManagedImageEntry['format'];
    version?: string;
    arch?: 'amd64' | 'arm64';
    size_display?: string;
    size_bytes?: number;
    source_uri?: string;
    target_pool?: ManagedImageEntry['target_pool'];
    k8s_version?: string;
    storage_class?: ManagedImageEntry['storage_class'];
    cdi_datavolume_template?: string;
    hugepages_required?: boolean;
    build_recipe?: ManagedImageBuildRecipe;
  }): ManagedImageEntry {
    const cleanName = String(payload.name || '').trim();
    if (!cleanName || cleanName.length < 3 || cleanName.length > 120) {
      throw new Error('Image name must be between 3 and 120 characters.');
    }
    const allowedCats: ManagedImageCategory[] = ['K8S_NODE_OS', 'POD_CONTAINER', 'VM_DISK'];
    if (!allowedCats.includes(payload.category)) {
      throw new Error('Unsupported image category. Expected K8S_NODE_OS, POD_CONTAINER, or VM_DISK.');
    }

    const sourceUri =
      String(payload.source_uri || '').trim() ||
      (payload.category === 'POD_CONTAINER'
        ? `registry.metal3.local:5000/${cleanName}`
        : payload.category === 'VM_DISK'
          ? `http://10.240.10.20:6180/vm-images/${cleanName}`
          : `http://10.240.10.20:6180/images/${cleanName}`);

    if (/(github\.com|ghcr\.io|docker\.io|quay\.io)/i.test(sourceUri)) {
      throw new Error('Blocked by Zero-GitHub Air-Gap policy: external internet registries (github.com/ghcr.io/docker.io/quay.io) are prohibited.');
    }

    const idBase = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
    const id = `${payload.category.toLowerCase().split('_')[0]}-${idBase}-${Date.now().toString().slice(-4)}`;
    const targetPool: ManagedImageEntry['target_pool'] =
      payload.target_pool ||
      (payload.category === 'VM_DISK' ? 'pool1' : payload.category === 'POD_CONTAINER' ? 'pool2' : 'control-plane');

    const totalNodes = targetPool === 'control-plane' ? 3 : targetPool === 'pool1' ? 4 : targetPool === 'pool2' ? 8 : targetPool === 'eph-bootstrap' ? 1 : 15;
    const version = String(payload.version || 'v1.0.0-offline').trim();
    const rawHash = crypto
      .createHash('sha256')
      .update(`${id}:${sourceUri}:${version}:${Date.now()}`)
      .digest('hex');

    const entry: ManagedImageEntry = {
      id,
      name: cleanName,
      category: payload.category,
      format:
        payload.format ||
        (payload.category === 'POD_CONTAINER' ? 'oci-tar' : payload.category === 'VM_DISK' ? 'qcow2' : 'qcow2'),
      version,
      arch: payload.arch === 'arm64' ? 'arm64' : 'amd64',
      size_display: String(payload.size_display || (payload.category === 'POD_CONTAINER' ? '180 MB' : '4.2 GB')).trim(),
      size_bytes:
        typeof payload.size_bytes === 'number' && payload.size_bytes > 0
          ? payload.size_bytes
          : payload.category === 'POD_CONTAINER'
            ? 188743680
            : 4509715660,
      sha256: rawHash,
      source_uri: sourceUri,
      target_pool: targetPool,
      image_pull_policy:
        payload.category === 'POD_CONTAINER'
          ? 'Never'
          : payload.category === 'VM_DISK'
            ? 'CDIDataVolume'
            : 'LocalCache',
      build_policy:
        payload.category === 'POD_CONTAINER'
          ? 'Offline OCI Tar (imagePullPolicy: Never)'
          : payload.category === 'VM_DISK'
            ? `KubeVirt CDI (${payload.storage_class || 'rook-ceph-rbd-external'})`
            : 'Pre-baked kubeadm + kubelet + chronyd',
      k8s_version: payload.category === 'K8S_NODE_OS' ? String(payload.k8s_version || 'v1.35.0') : undefined,
      prebaked_binaries: payload.category === 'K8S_NODE_OS' ? ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/sbin/chronyd'] : undefined,
      storage_class: payload.category === 'VM_DISK' ? (payload.storage_class || 'rook-ceph-rbd-external') : 'none',
      cdi_datavolume_template:
        payload.category === 'VM_DISK' ? String(payload.cdi_datavolume_template || `dv-golden-${idBase}`) : undefined,
      hugepages_required: Boolean(payload.hugepages_required),
      preheated_nodes: 0,
      total_target_nodes: totalNodes,
      sync_progress_percent: 25,
      checksum_verified: true,
      protected: false,
      status: 'Ready',
      updated_at: new Date().toISOString(),
      build_recipe: payload.build_recipe,
    };

    this.managedImages.set(entry.id, entry);
    this.addLog('k8s-install', 'image-center', `[ImageCenter] Registered offline ${entry.category} image '${entry.name}' (${entry.source_uri})`, 'success');
    this.saveToDisk();
    return entry;
  }

  public saveManagedImageState(): void {
    this.saveToDisk();
  }

  public performManagedImageAction(id: string, action: 'verify' | 'preheat'): ManagedImageEntry {
    const existing = this.managedImages.get(id);
    if (!existing) {
      throw new Error(`Image '${id}' not found.`);
    }
    if (action === 'verify') {
      existing.checksum_verified = true;
      existing.status = existing.sync_progress_percent === 100 ? 'Preheated' : 'Verified';
      existing.updated_at = new Date().toISOString();
      this.addLog('k8s-install', 'image-center', `[ImageCenter] SHA-256 checksum & offline provenance verified for ${existing.name}`, 'success');
    } else if (action === 'preheat') {
      existing.preheated_nodes = existing.total_target_nodes;
      existing.sync_progress_percent = 100;
      existing.checksum_verified = true;
      existing.status = 'Preheated';
      existing.updated_at = new Date().toISOString();
      this.addLog(
        'k8s-install',
        'image-center',
        `[ImageCenter] Preheated '${existing.name}' across ${existing.total_target_nodes}/${existing.total_target_nodes} nodes in pool '${existing.target_pool}'`,
        'success',
      );
    } else {
      throw new Error(`Unsupported image action: ${action}`);
    }
    this.saveToDisk();
    return existing;
  }

  public buildManagedImageOfflineBundle(id: string) {
    const existing = this.managedImages.get(id);
    if (!existing) {
      throw new Error(`Image '${id}' not found.`);
    }
    const cleanSlug = existing.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'offline-workload';
    let deploymentYaml = '';
    let preheatScript = '';
    if (existing.category === 'POD_CONTAINER') {
      const containerPort = existing.build_recipe?.ports?.[0] || 8080;
      deploymentYaml = [
        'apiVersion: apps/v1',
        'kind: Deployment',
        'metadata:',
        `  name: ${cleanSlug}`,
        '  namespace: metal3-system',
        '  labels:',
        `    metal3.io/node-pool: ${existing.target_pool}`,
        '    metal3.io/airgap-verified: "true"',
        'spec:',
        '  replicas: 2',
        '  selector:',
        '    matchLabels:',
        `      app: ${cleanSlug}`,
        '  template:',
        '    metadata:',
        '      labels:',
        `        app: ${cleanSlug}`,
        '    spec:',
        '      nodeSelector:',
        `        metal3.io/node-pool: ${existing.target_pool}`,
        '      containers:',
        `        - name: ${cleanSlug}`,
        `          image: ${existing.source_uri}`,
        '          imagePullPolicy: Never',
        '          ports:',
        `            - containerPort: ${containerPort}`,
      ].join('\n');
      preheatScript = [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `# Air-Gapped Pod OCI Preheat & Push (${existing.name})`,
        `IMAGE_URI="${existing.source_uri}"`,
        `TAR_FILE="${cleanSlug}-${existing.version}.tar"`,
        'echo "[1/3] Importing offline OCI tarball into local containerd (k8s.io)..."',
        'ctr -n k8s.io images import "/opt/metal3-offline/images/${TAR_FILE}" || true',
        'echo "[2/3] Pushing to internal OCI registry (Zero-GitHub)..."',
        'skopeo copy --dest-tls-verify=false "docker-archive:/opt/metal3-offline/images/${TAR_FILE}" "docker://${IMAGE_URI}" || true',
        `echo "[3/3] Checksum lock: ${existing.sha256}"`,
      ].join('\n');
    } else if (existing.category === 'VM_DISK') {
      const dvName = existing.cdi_datavolume_template || `dv-${cleanSlug}`;
      deploymentYaml = [
        'apiVersion: cdi.kubevirt.io/v1beta1',
        'kind: DataVolume',
        'metadata:',
        `  name: ${dvName}`,
        '  namespace: telco-vnf',
        'spec:',
        '  source:',
        '    http:',
        `      url: ${existing.source_uri}`,
        '  storage:',
        '    accessModes:',
        '      - ReadWriteOnce',
        `    storageClassName: ${existing.storage_class || 'rook-ceph-rbd-external'}`,
        '    resources:',
        '      requests:',
        '        storage: 80Gi',
      ].join('\n');
      preheatScript = [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `# KubeVirt CDI Offline Golden Disk Verification (${existing.name})`,
        `curl -fsSI "${existing.source_uri}"`,
        `echo "${existing.sha256}  ${existing.name}"`,
      ].join('\n');
    } else {
      deploymentYaml = [
        'apiVersion: infrastructure.cluster.x-k8s.io/v1beta1',
        'kind: Metal3MachineTemplate',
        'metadata:',
        `  name: ${cleanSlug}-template`,
        '  namespace: metal3-system',
        'spec:',
        '  template:',
        '    spec:',
        '      image:',
        `        url: ${existing.source_uri}`,
        `        checksum: ${existing.sha256}`,
        '        checksumType: sha256',
        `        format: ${existing.format}`,
      ].join('\n');
      preheatScript = [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `# Ironic HTTP Offline Node OS Stage (${existing.name})`,
        `curl -fsSI "${existing.source_uri}"`,
        `echo "${existing.sha256}  ${existing.name}"`,
      ].join('\n');
    }

    return {
      schema_version: 'metal3.image-offline-bundle/v1',
      generated_at: new Date().toISOString(),
      image: existing,
      zero_github_verified: !/(github\.com|ghcr\.io|docker\.io|quay\.io)/i.test(existing.source_uri),
      deployment_yaml: deploymentYaml,
      preheat_script: preheatScript,
      build_recipe: existing.build_recipe || null,
    };
  }

  public deleteManagedImage(id: string): boolean {
    const existing = this.managedImages.get(id);
    if (!existing) return false;
    if (existing.protected) {
      throw new Error(`Core offline baseline image '${existing.name}' is protected and cannot be deleted.`);
    }
    this.managedImages.delete(id);
    this.addLog('k8s-install', 'image-center', `[ImageCenter] Deleted custom image '${existing.name}'`, 'info');
    this.saveToDisk();
    return true;
  }
}

export const globalMetal3Engine = new Metal3Engine();
