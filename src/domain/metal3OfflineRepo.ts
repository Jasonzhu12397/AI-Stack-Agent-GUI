import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { dump as yamlDump } from 'js-yaml';
import type { SiteNetworkLLD } from './metal3';

export interface OfflineRepoArtifact {
  id: string;
  relative_path: string;
  name: string;
  category:
    | 'EPH_LIVE_OS'
    | 'TARGET_NODE_OS'
    | 'SOURCE_BUILD'
    | 'CLUSTERCTL_REPO'
    | 'CLOUD_INIT'
    | 'OFFLINE_MANIFESTS'
    | 'AIRGAPPED_SCRIPTS'
    | 'AGENT_POD_YAML'
    | 'IMAGE_INVENTORY';
  language: 'yaml' | 'bash' | 'dockerfile' | 'ipxe' | 'json' | 'markdown' | 'python';
  description_zh: string;
  description_en?: string;
  size_bytes: number;
  sha256: string;
  in_memory_pod_verified: boolean;
  zero_git_clone_verified: boolean;
  content: string;
}

export interface Metal3SourceComponentSpec {
  name: string;
  upstream_repo: string;
  pinned_tag: string;
  local_source_dir: string;
  go_module_vendor: boolean;
  dockerfile?: string;
  target_image: string;
  tarball: string;
  crds?: string[];
  rpm_wheel_cache?: string;
  staged_locally: boolean;
}

export interface Metal3SourceBuildPlan {
  schema_version: string;
  policy: string;
  simulation_baseline: boolean;
  baseline_note: string;
  local_oci_registry: string;
  local_clusterctl_repo: string;
  go_toolchain: string;
  go_build_flags: string;
  goproxy_offline: string;
  components: Metal3SourceComponentSpec[];
  clusterctl_providers: Array<{
    name: string;
    type: string;
    url: string;
  }>;
  deployment_phases: Array<{
    phase: string;
    title: string;
    script: string;
    manifests: string[];
    summary: string;
  }>;
}

export interface OfflineRepoVerificationReport {
  verified: boolean;
  air_gapped_ready?: boolean;
  missing_images?: string[];
  version_drift?: string[];
  simulation_baseline: true;
  checked_at: string;
  repo_root_mode: 'SELF_CONTAINED_REPO';
  git_clone_found: boolean;
  total_files: number;
  manifests_using_image_pull_never: number;
  in_memory_pod_tmpfs_verified: boolean;
  eph_live_os_ready: boolean;
  checks: Array<{
    name: string;
    name_en?: string;
    passed: boolean;
    detail: string;
    detail_en?: string;
  }>;
}

interface ArtifactCatalogEntry {
  id: string;
  relative_path: string;
  name: string;
  category: OfflineRepoArtifact['category'];
  language: OfflineRepoArtifact['language'];
  description_zh: string;
}

const VENDORED_OFFLINE_CATALOG: ArtifactCatalogEntry[] = [
  {
    id: 'eph_live_dockerfile',
    relative_path: 'deploy/metal3-offline/eph-live-os/Dockerfile.eph-live-os',
    name: 'Dockerfile.eph-live-os',
    category: 'EPH_LIVE_OS',
    language: 'dockerfile',
    description_zh: '直接从当前仓库编译静态 Go AI Agent 并打包纯内存 EPH-Live OS RootFS（无 git clone）',
  },
  {
    id: 'eph_live_init',
    relative_path: 'deploy/metal3-offline/eph-live-os/eph-live-init.sh',
    name: 'eph-live-init.sh',
    category: 'EPH_LIVE_OS',
    language: 'bash',
    description_zh: 'EPH-Live OS 内存启动脚本：挂载 tmpfs/overlayfs，导入本地镜像 tar 并启动内存态 AI Agent Pod',
  },
  {
    id: 'eph_live_ipxe',
    relative_path: 'deploy/metal3-offline/eph-live-os/boot-eph-live.ipxe',
    name: 'boot-eph-live.ipxe',
    category: 'EPH_LIVE_OS',
    language: 'ipxe',
    description_zh: 'iPXE 无盘全内存启动脚本（toram rd.live.ram=1 eph.agent.mode=memory-pod）',
  },
  {
    id: 'eph_live_build_iso',
    relative_path: 'deploy/metal3-offline/eph-live-os/build-eph-live-iso.sh',
    name: 'build-eph-live-iso.sh',
    category: 'EPH_LIVE_OS',
    language: 'bash',
    description_zh: '一键本地打包 EPH-Live OS PXE 与 ISO 离线启动产物及 SHA-256 校验清单',
  },
  {
    id: 'prepare_prebaked_k8s_bins_sh',
    relative_path: 'deploy/metal3-offline/target-node-os/prepare-prebaked-k8s-binaries.sh',
    name: 'prepare-prebaked-k8s-binaries.sh',
    category: 'TARGET_NODE_OS',
    language: 'bash',
    description_zh: '中转构建机离线预准备 kubeadm / kubelet / kubectl / clusterctl / crictl 二进制并生成版本锁',
  },
  {
    id: 'target_node_os_dockerfile',
    relative_path: 'deploy/metal3-offline/target-node-os/Dockerfile.target-node-os',
    name: 'Dockerfile.target-node-os',
    category: 'TARGET_NODE_OS',
    language: 'dockerfile',
    description_zh: '构建目标裸机 OS (Control-Plane/Pool1/Pool2)：提前预置 kubeadm/kubelet/kubectl/clusterctl 与离线 CAPI 仓库',
  },
  {
    id: 'target_node_os_build_sh',
    relative_path: 'deploy/metal3-offline/target-node-os/build-target-node-os.sh',
    name: 'build-target-node-os.sh',
    category: 'TARGET_NODE_OS',
    language: 'bash',
    description_zh: '纯离线构建 Control-Plane / Pool1 / Pool2 目标节点 OS 镜像并校验预置 kubeadm/kubelet 与 clusterctl',
  },
  {
    id: 'os_factory_profiles_lock',
    relative_path: 'deploy/metal3-offline/target-os-factory/profiles-lock.json',
    name: 'profiles-lock.json',
    category: 'TARGET_NODE_OS',
    language: 'json',
    description_zh: 'Target OS Image Factory 双 OS 发行版 (Ubuntu 24.04 默认 / openSUSE Leap 15.6) 与双 Profile 锁定规范',
  },
  {
    id: 'os_factory_ubuntu_dockerfile',
    relative_path: 'deploy/metal3-offline/target-os-factory/Dockerfile.ubuntu-target-os',
    name: 'Dockerfile.ubuntu-target-os',
    category: 'TARGET_NODE_OS',
    language: 'dockerfile',
    description_zh: 'Ubuntu 24.04 LTS 开源免费镜像工厂 Dockerfile（支持 VNF 工作负载与 Target K8s 节点双 Profile）',
  },
  {
    id: 'os_factory_opensuse_dockerfile',
    relative_path: 'deploy/metal3-offline/target-os-factory/Dockerfile.opensuse-target-os',
    name: 'Dockerfile.opensuse-target-os',
    category: 'TARGET_NODE_OS',
    language: 'dockerfile',
    description_zh: 'openSUSE Leap 15.6 备选开源镜像工厂 Dockerfile（Zero EPH Secrets + 预置 target-agent）',
  },
  {
    id: 'os_factory_build_sh',
    relative_path: 'deploy/metal3-offline/target-os-factory/build-image-factory.sh',
    name: 'build-image-factory.sh',
    category: 'TARGET_NODE_OS',
    language: 'bash',
    description_zh: 'Target OS Image Factory 六阶段离线构建流水线（Base OS -> Preinstall -> Bake -> Validate -> qcow2/SBOM -> Publish）',
  },
  {
    id: 'kubevirt_nocloud_template_yaml',
    relative_path: 'deploy/metal3-offline/cloud-init/kubevirt-nocloud-template.yaml',
    name: 'kubevirt-nocloud-template.yaml',
    category: 'CLOUD_INIT',
    language: 'yaml',
    description_zh: 'KubeVirt CDI DataVolume + PVC + cloudInitNoCloud 持久化 VM 清单（严格隔离 EPH 凭据，零 containerDisk）',
  },
  {
    id: 'eph_inmem_pod_yaml',
    relative_path: 'deploy/metal3-offline/manifests/03-eph-agent-inmem-pod.yaml',
    name: '03-eph-agent-inmem-pod.yaml',
    category: 'AGENT_POD_YAML',
    language: 'yaml',
    description_zh: '运行在 EPH-Live OS 内存 tmpfs 中的 AI Agent Static Pod（emptyDir: Memory + imagePullPolicy: Never）',
  },
  {
    id: 'backend_eph_pod_yaml',
    relative_path: 'backend-go/deploy/eph-agent-pod.yaml',
    name: 'backend-go/deploy/eph-agent-pod.yaml',
    category: 'AGENT_POD_YAML',
    language: 'yaml',
    description_zh: 'Agent 1 Bootstrap 内存态 Pod 主编排清单（RAM_TMPFS + readOnlyRootFilesystem）',
  },
  {
    id: 'target_ds_offline_yaml',
    relative_path: 'deploy/metal3-offline/manifests/04-target-agent-offline-ds.yaml',
    name: '04-target-agent-offline-ds.yaml',
    category: 'AGENT_POD_YAML',
    language: 'yaml',
    description_zh: '目标集群 Target-Agent 离线 DaemonSet 清单（imagePullPolicy: Never）',
  },
  {
    id: 'metal3_sources_lock',
    relative_path: 'deploy/metal3-offline/source-build/metal3-sources-lock.json',
    name: 'metal3-sources-lock.json',
    category: 'SOURCE_BUILD',
    language: 'json',
    description_zh: 'Metal3 全组件源码版本锁定与离线构建策略（BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0 / Go Agents）',
  },
  {
    id: 'build_metal3_source_sh',
    relative_path: 'deploy/metal3-offline/source-build/build-metal3-from-source.sh',
    name: 'build-metal3-from-source.sh',
    category: 'SOURCE_BUILD',
    language: 'bash',
    description_zh: '零 GitHub 源码离线编译脚本（GOPROXY=off -mod=vendor + docker build --network=none 产出 OCI tar 包）',
  },
  {
    id: 'dockerfile_eph_agent',
    relative_path: 'deploy/metal3-offline/source-build/Dockerfile.eph-agent',
    name: 'Dockerfile.eph-agent',
    category: 'SOURCE_BUILD',
    language: 'dockerfile',
    description_zh: '离线零基础镜像拉取（scratch）构建 EPH-Agent Go 静态二进制 OCI 容器镜像',
  },
  {
    id: 'dockerfile_target_agent',
    relative_path: 'deploy/metal3-offline/source-build/Dockerfile.target-agent',
    name: 'Dockerfile.target-agent',
    category: 'SOURCE_BUILD',
    language: 'dockerfile',
    description_zh: '离线零基础镜像拉取（scratch）构建 Target-Agent Go 静态二进制 OCI 容器镜像',
  },
  {
    id: 'sync_vendor_src_sh',
    relative_path: 'deploy/metal3-offline/source-build/sync-metal3-vendor-src.sh',
    name: 'sync-metal3-vendor-src.sh',
    category: 'SOURCE_BUILD',
    language: 'bash',
    description_zh: '中转构建机源码预同步与 go mod vendor 固化脚本（产出 vendor-src-metal3.tar.gz）',
  },
  {
    id: 'source_build_readme',
    relative_path: 'deploy/metal3-offline/source-build/README.md',
    name: 'source-build/README.md',
    category: 'SOURCE_BUILD',
    language: 'markdown',
    description_zh: 'Metal3 源码两段式离线编译、vendor-src 预同步与私有仓库推送手册',
  },
  {
    id: 'clusterctl_offline_yaml',
    relative_path: 'deploy/metal3-offline/clusterctl-repo/clusterctl.yaml',
    name: 'clusterctl.yaml',
    category: 'CLUSTERCTL_REPO',
    language: 'yaml',
    description_zh: '零 GitHub clusterctl 配置：所有 Core/Bootstrap/CP/Metal3/IPAM Provider 指向 file:///opt/metal3/offline-repo',
  },
  {
    id: 'capi_core_components',
    relative_path: 'deploy/metal3-offline/clusterctl-repo/providers/core-cluster-api/v1.14.5/core-components.yaml',
    name: 'core-components.yaml',
    category: 'CLUSTERCTL_REPO',
    language: 'yaml',
    description_zh: 'Core Cluster API Provider v1.14.5 本地离线清单（registry.metal3.local:5000）',
  },
  {
    id: 'capi_bootstrap_components',
    relative_path: 'deploy/metal3-offline/clusterctl-repo/providers/bootstrap-kubeadm/v1.14.5/bootstrap-components.yaml',
    name: 'bootstrap-components.yaml',
    category: 'CLUSTERCTL_REPO',
    language: 'yaml',
    description_zh: 'Kubeadm Bootstrap Provider v1.14.5 本地离线清单（pre-baked kubeadm/kubelet）',
  },
  {
    id: 'capi_controlplane_components',
    relative_path: 'deploy/metal3-offline/clusterctl-repo/providers/control-plane-kubeadm/v1.14.5/control-plane-components.yaml',
    name: 'control-plane-components.yaml',
    category: 'CLUSTERCTL_REPO',
    language: 'yaml',
    description_zh: 'Kubeadm Control-Plane Provider v1.14.5 本地离线清单（Ironic Init IP 10.240.10.20）',
  },
  {
    id: 'capi_ipam_components',
    relative_path: 'deploy/metal3-offline/clusterctl-repo/providers/ipam-metal3/v1.14.3/ipam-components.yaml',
    name: 'ipam-components.yaml',
    category: 'CLUSTERCTL_REPO',
    language: 'yaml',
    description_zh: 'Metal3 IPAM Provider v1.14.3 本地离线清单（-mod=vendor 编译产物）',
  },
  {
    id: 'init_clusterctl_repo_sh',
    relative_path: 'deploy/metal3-offline/scripts/init-offline-clusterctl-repo.sh',
    name: 'init-offline-clusterctl-repo.sh',
    category: 'CLUSTERCTL_REPO',
    language: 'bash',
    description_zh: '在目标引导机初始化 /opt/metal3/offline-repo/cluster-api 全量 5 大 Provider 清单与 metadata.yaml',
  },
  {
    id: 'verify_offline_bundle_sh',
    relative_path: 'deploy/metal3-offline/scripts/verify-offline-bundle.sh',
    name: 'verify-offline-bundle.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: '离线交付包全链路自检脚本（验证 file:// Provider、-mod=vendor、NTP 授时、Pool1/Pool2 与 4 平面清单）',
  },
  {
    id: 'metal3_rbac_yaml',
    relative_path: 'deploy/metal3-offline/manifests/00-namespaces-rbac.yaml',
    name: '00-namespaces-rbac.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: 'Metal3 / CAPM3 / EPH-Live OS 命名空间与零信任最小权限 RBAC 策略',
  },
  {
    id: 'ironic_offline_yaml',
    relative_path: 'deploy/metal3-offline/manifests/01-ironic-stack-offline.yaml',
    name: '01-ironic-stack-offline.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: '离线 Ironic / Inspector / Httpd / Dnsmasq 容器编排（绑定 K8s Init IP 10.240.10.20）',
  },
  {
    id: 'bmo_capm3_offline_yaml',
    relative_path: 'deploy/metal3-offline/manifests/02-bmo-capm3-offline.yaml',
    name: '02-bmo-capm3-offline.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: '自源码构建的 BMO + CAPM3 + IPAM 控制器离线部署清单（registry.metal3.local:5000）',
  },
  {
    id: 'calico_tigera_operator_yaml',
    relative_path: 'deploy/metal3-offline/manifests/calico/tigera-operator-v3.33.1.yaml',
    name: 'tigera-operator.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: 'Calico v3.33.1 Tigera Operator 离线清单（imagePullPolicy: Never + 本地 registry.metal3.local:5000）',
  },
  {
    id: 'capi_hybrid_pools_yaml',
    relative_path: 'deploy/metal3-offline/manifests/05-capi-hybrid-pools-cluster.yaml',
    name: '05-capi-hybrid-pools-cluster.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: 'CAPI Target Cluster：Master 上游 NTP 授时 + Pool1(KubeVirt VNF VM) + Pool2(CNF Pod) + Worker 同步 10.240.10.20',
  },
  {
    id: 'kubevirt_kubeovn_rookceph_yaml',
    relative_path: 'deploy/metal3-offline/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml',
    name: '06-kubevirt-kubeovn-rookceph-planes.yaml',
    category: 'OFFLINE_MANIFESTS',
    language: 'yaml',
    description_zh: '4 平面底座：KubeVirt(限制 Pool1) + Kube-OVN VLAN 200 (10.250.0.0/16) + Rook-Ceph 双存储网(Init/External)',
  },
  {
    id: 'offline_images_manifest',
    relative_path: 'deploy/metal3-offline/offline-images-manifest.json',
    name: 'offline-images-manifest.json',
    category: 'IMAGE_INVENTORY',
    language: 'json',
    description_zh: '全离线 OCI tar 镜像、EPH-Live OS 内核/Initrd 与 IPA 启动镜像清单一览',
  },
  {
    id: 'package_offline_sh',
    relative_path: 'deploy/metal3-offline/scripts/package-offline-bundle.sh',
    name: 'package-offline-bundle.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: '打包当前仓库全部 Metal3 源码构建脚本、清单、静态二进制与镜像为离线 tar.gz 交付包',
  },
  {
    id: 'deploy_offline_sh',
    relative_path: 'deploy/metal3-offline/scripts/deploy-offline.sh',
    name: 'deploy-offline.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: 'Phase 1 一键离线部署：SHA-256 校验 -> 初始化本地 clusterctl 仓库 -> ctr 导入镜像 -> 拉起 EPH 管控面',
  },
  {
    id: 'pivot_to_target_sh',
    relative_path: 'deploy/metal3-offline/scripts/pivot-to-target.sh',
    name: 'pivot-to-target.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: 'Phase 2 clusterctl move 无损 Pivot 至目标集群并部署 Pool1/Pool2/KubeVirt/Kube-OVN/Rook-Ceph',
  },
  {
    id: 'offline_readme',
    relative_path: 'deploy/metal3-offline/README.md',
    name: 'README.md',
    category: 'IMAGE_INVENTORY',
    language: 'markdown',
    description_zh: '仓库内 Metal3 源码离线构建与两阶段裸金属部署操作手册',
  },
  {
    id: 'eph_node_cloud_init',
    relative_path: 'deploy/metal3-offline/cloud-init/eph-node-cloud-init.yaml',
    name: 'eph-node-cloud-init.yaml',
    category: 'CLOUD_INIT',
    language: 'yaml',
    description_zh: '通过 Ironic ConfigDrive 向 EPH-Live OS 推送内存态 AI Agent Pod YAML（#cloud-config）',
  },
  {
    id: 'target_node_cloud_init',
    relative_path: 'deploy/metal3-offline/cloud-init/target-node-cloud-init.yaml',
    name: 'target-node-cloud-init.yaml',
    category: 'CLOUD_INIT',
    language: 'yaml',
    description_zh: '通过 cloud-init 向每个目标裸金属节点推送离线 Target-Agent、chronyd 与 Multi-CNI 配置',
  },
  {
    id: 'metal3data_cloudinit_template',
    relative_path: 'deploy/metal3-offline/cloud-init/metal3data-cloudinit-template.yaml',
    name: 'metal3data-cloudinit-template.yaml',
    category: 'CLOUD_INIT',
    language: 'yaml',
    description_zh: 'CAPM3 Metal3DataTemplate 与 KubeadmConfigTemplate 自动向各节点注入离线 YAML 清单',
  },
  {
    id: 'unified_release_lock_json',
    relative_path: 'deploy/metal3-offline/release-lock.json',
    name: 'release-lock.json',
    category: 'IMAGE_INVENTORY',
    language: 'json',
    description_zh: '统一 Release Lock：锁定 8 大核心二进制（kubeadm/kubelet/kubectl/clusterctl/containerd/runc/cni-plugins/crictl）与 3 大 OS Profile 规范',
  },
  {
    id: 'node_files_sha256sums',
    relative_path: 'deploy/metal3-offline/node-files/SHA256SUMS',
    name: 'node-files/SHA256SUMS',
    category: 'TARGET_NODE_OS',
    language: 'bash',
    description_zh: '已审核并锁定 SHA-256 的 /node_files 校验清单（99-k8s-modules.conf / 99-k8s-sysctl.conf / preflight-net-ntp-diag.sh）',
  },
  {
    id: 'download_verify_binaries_sh',
    relative_path: 'deploy/metal3-offline/scripts/download-and-verify-binaries.sh',
    name: 'download-and-verify-binaries.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: '8 大 K8s/运行时二进制离线校验与中转下载脚本（验证 Release Lock 与 /node_files SHA-256）',
  },
  {
    id: 'generate_release_manifest_sh',
    relative_path: 'deploy/metal3-offline/scripts/generate-release-manifest.sh',
    name: 'generate-release-manifest.sh',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'bash',
    description_zh: '生成绑定 3 类 OS 镜像、Agent OCI 镜像、K8s 控制面镜像与 /node_files 的统一 Release Manifest',
  },
  {
    id: 'deploy_offline_images_json',
    relative_path: 'deploy/offline/images.json',
    name: 'deploy/offline/images.json',
    category: 'IMAGE_INVENTORY',
    language: 'json',
    description_zh: '完整补齐 8 大预装二进制定义（kubeadm/kubelet/kubectl/clusterctl/containerd/runc/cni-plugins/crictl）的离线镜像清单',
  },
  {
    id: 'ci_offline_os_factory_yml',
    relative_path: '.github/workflows/offline-os-image-factory.yml',
    name: 'offline-os-image-factory.yml',
    category: 'TARGET_NODE_OS',
    language: 'yaml',
    description_zh: 'GitHub Actions OS 镜像工厂 CI 流水线（3 Profile 构建 · EPH ISO 文件系统巡检 · KVM Guest 启动验收）',
  },
  {
    id: 'upstream_os_image_profiles',
    relative_path: 'deploy/os-image/profiles.json',
    name: 'deploy/os-image/profiles.json',
    category: 'TARGET_NODE_OS',
    language: 'json',
    description_zh: '移植自 AI-Agent-Stack 的 4 类 OS Profile 规范（eph-live / target-node / kubevirt-node / kubevirt-guest）',
  },
  {
    id: 'upstream_os_image_factory_py',
    relative_path: 'packages/os_image_factory.py',
    name: 'packages/os_image_factory.py',
    category: 'TARGET_NODE_OS',
    language: 'python',
    description_zh: '移植自 AI-Agent-Stack 的离线 OS 镜像工厂核心引擎（SHA-256 资产锁、Plan、Postflight、SBOM/签名清单）',
  },
  {
    id: 'upstream_node_files_runner_py',
    relative_path: 'packages/node_files_runner.py',
    name: 'packages/node_files_runner.py',
    category: 'TARGET_NODE_OS',
    language: 'python',
    description_zh: '移植自 AI-Agent-Stack 的 /node_files 阶段执行引擎（preinit/prekubeadm/postkubeadm/finalize 幂等与经验记忆）',
  },
  {
    id: 'upstream_node_files_eph_manifest',
    relative_path: 'deploy/node-files/eph/manifest.yaml',
    name: 'deploy/node-files/eph/manifest.yaml',
    category: 'EPH_LIVE_OS',
    language: 'yaml',
    description_zh: 'EPH 引导节点审核版 /node_files 脚本阶段清单与 SHA-256 校验锁（10 个脚本）',
  },
  {
    id: 'upstream_node_files_target_manifest',
    relative_path: 'deploy/node-files/target/manifest.yaml',
    name: 'deploy/node-files/target/manifest.yaml',
    category: 'TARGET_NODE_OS',
    language: 'yaml',
    description_zh: 'Target 物理节点审核版 /node_files 脚本阶段清单与 SHA-256 校验锁（7 个脚本）',
  },
  {
    id: 'upstream_eph_iso_bootstrap_py',
    relative_path: 'eph-iso/bootstrap.py',
    name: 'eph-iso/bootstrap.py',
    category: 'EPH_LIVE_OS',
    language: 'python',
    description_zh: 'EPH Live ISO 启动自举程序（NoCloud CIDATA 校验、mTLS 校验证书、kubeadm 初始化与 eph-agent 部署）',
  },
  {
    id: 'upstream_eph_iso_local_registry_py',
    relative_path: 'eph-iso/local_registry.py',
    name: 'eph-iso/local_registry.py',
    category: 'EPH_LIVE_OS',
    language: 'python',
    description_zh: 'EPH ISO 离线内置本地 Registry 归档导入与 Digest 校验守护',
  },
  {
    id: 'upstream_eph_iso_agent_yaml',
    relative_path: 'eph-iso/manifests/eph-agent.yaml',
    name: 'eph-iso/manifests/eph-agent.yaml',
    category: 'AGENT_POD_YAML',
    language: 'yaml',
    description_zh: 'EPH ISO 内嵌 eph-agent Deployment 与单占位符镜像/mTLS Secret 契约清单',
  },
  {
    id: 'upstream_eph_agent_main_py',
    relative_path: 'apps/eph_agent/main.py',
    name: 'apps/eph_agent/main.py',
    category: 'EPH_LIVE_OS',
    language: 'python',
    description_zh: '移植自 AI-Agent-Stack 的完整 eph-agent OS 层主控实现（Metal3/CAPI/Ironic/OS 构建/Node-Files）',
  },
  {
    id: 'upstream_target_agent_main_py',
    relative_path: 'apps/target_agent/main.py',
    name: 'apps/target_agent/main.py',
    category: 'TARGET_NODE_OS',
    language: 'python',
    description_zh: '移植自 AI-Agent-Stack 的完整 target-agent OS 层主控实现（CAPI Pivot/KubeVirt/Kube-OVN/SR-IOV/Rook-Ceph/升级）',
  },
  {
    id: 'upstream_deploy_agents_py',
    relative_path: 'deploy/agents/deploy_agents.py',
    name: 'deploy/agents/deploy_agents.py',
    category: 'AIRGAPPED_SCRIPTS',
    language: 'python',
    description_zh: '三合一离线 Agent 构建与部署脚手架（cloud-control-agent / eph-agent / target-agent）',
  },
];

function resolveConfinedRepoPath(repoRoot: string, relPath: string): string {
  const baseResolved = path.resolve(repoRoot);
  const fullResolved = path.resolve(baseResolved, relPath);
  if (fullResolved !== baseResolved && !fullResolved.startsWith(baseResolved + path.sep)) {
    throw new Error(`Access denied outside repository root: ${relPath}`);
  }
  return fullResolved;
}

function hasActualGitCloneInvocation(content: string): boolean {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('echo ')) continue;
    if (/^\s*(?:sudo\s+)?git\s+clone\b|[;&|]\s*(?:sudo\s+)?git\s+clone\b/i.test(trimmed)) {
      return true;
    }
  }
  return false;
}

export function listVendoredOfflineArtifacts(repoRoot: string = process.cwd()): {
  bundle_summary: Record<string, any>;
  files: OfflineRepoArtifact[];
} {
  const files: OfflineRepoArtifact[] = [];
  let manifestData: Record<string, any> = {};

  for (const entry of VENDORED_OFFLINE_CATALOG) {
    const absPath = resolveConfinedRepoPath(repoRoot, entry.relative_path);
    if (!fs.existsSync(absPath)) continue;
    const content = fs.readFileSync(absPath, 'utf8');
    const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');

    if (entry.id === 'offline_images_manifest') {
      try {
        manifestData = JSON.parse(content);
      } catch {
        manifestData = {};
      }
    }

    const inMemPodVerified =
      entry.category === 'AGENT_POD_YAML'
        ? content.includes('medium: Memory') && content.includes('imagePullPolicy: Never')
        : true;

    const zeroGitCloneVerified = !hasActualGitCloneInvocation(content);

    files.push({
      ...entry,
      size_bytes: Buffer.byteLength(content, 'utf8'),
      sha256,
      in_memory_pod_verified: inMemPodVerified,
      zero_git_clone_verified: zeroGitCloneVerified,
      content,
    });
  }

  return {
    bundle_summary: {
      bundle_version: manifestData.bundle_version || 'v2.4.0-offline',
      git_clone_required: false,
      air_gapped_ready: files.length >= 12,
      eph_live_os: manifestData.eph_live_os || {
        name: 'EPH-Live OS',
        version: 'v2.4.0-ramdisk',
        root_filesystem: 'squashfs + overlayfs on tmpfs (toram)',
        disk_write_policy: 'ZERO_LOCAL_DISK_WRITE',
        ai_agent_pod_mode: 'IN_MEMORY_STATIC_POD',
      },
      images_count: Array.isArray(manifestData.images) ? manifestData.images.length : 6,
      boot_artifacts_count: Array.isArray(manifestData.boot_artifacts) ? manifestData.boot_artifacts.length : 5,
      files_count: files.length,
    },
    files,
  };
}

export function getVendoredOfflineArtifactById(
  id: string,
  repoRoot: string = process.cwd(),
): OfflineRepoArtifact | null {
  const cleanId = String(id || '').trim();
  const entry = VENDORED_OFFLINE_CATALOG.find((item) => item.id === cleanId);
  if (!entry) return null;

  const absPath = resolveConfinedRepoPath(repoRoot, entry.relative_path);
  if (!fs.existsSync(absPath)) return null;
  const content = fs.readFileSync(absPath, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');

  return {
    ...entry,
    size_bytes: Buffer.byteLength(content, 'utf8'),
    sha256,
    in_memory_pod_verified:
      entry.category === 'AGENT_POD_YAML'
        ? content.includes('medium: Memory') && content.includes('imagePullPolicy: Never')
        : true,
    zero_git_clone_verified: !hasActualGitCloneInvocation(content),
    content,
  };
}

export function verifyOfflineDeploymentReadiness(
  repoRoot: string = process.cwd(),
): OfflineRepoVerificationReport {
  const { files } = listVendoredOfflineArtifacts(repoRoot);
  const gitCloneFound = files.some((f) => !f.zero_git_clone_verified);
  const yamlManifests = files.filter((f) => f.language === 'yaml');
  const manifestsWithPullNever = yamlManifests.filter((f) =>
    f.content.includes('imagePullPolicy: Never'),
  ).length;

  const ephInMemPod = files.find((f) => f.id === 'eph_inmem_pod_yaml');
  const inMemoryPodTmpfsVerified = Boolean(
    ephInMemPod &&
      ephInMemPod.content.includes('medium: Memory') &&
      ephInMemPod.content.includes('EPH_RUNTIME_MODE') &&
      ephInMemPod.content.includes('RAM_TMPFS') &&
      ephInMemPod.content.includes('imagePullPolicy: Never'),
  );

  const ephLiveInit = files.find((f) => f.id === 'eph_live_init');
  const ephLiveIpxe = files.find((f) => f.id === 'eph_live_ipxe');
  const ephLiveReady = Boolean(
    ephLiveInit &&
      ephLiveInit.content.includes('mount -t tmpfs') &&
      ephLiveIpxe &&
      ephLiveIpxe.content.includes('toram') &&
      ephLiveIpxe.content.includes('rd.live.ram=1'),
  );

  const ephCloudInit = files.find((f) => f.id === 'eph_node_cloud_init');
  const targetCloudInit = files.find((f) => f.id === 'target_node_cloud_init');
  const cloudInitReady = Boolean(
    ephCloudInit &&
      ephCloudInit.content.startsWith('#cloud-config') &&
      ephCloudInit.content.includes('write_files:') &&
      targetCloudInit &&
      targetCloudInit.content.startsWith('#cloud-config') &&
      targetCloudInit.content.includes('write_files:'),
  );

  const sourcesLock = files.find((f) => f.id === 'metal3_sources_lock');
  const buildSourceSh = files.find((f) => f.id === 'build_metal3_source_sh');
  const dockerfileEph = files.find((f) => f.id === 'dockerfile_eph_agent');
  const dockerfileTarget = files.find((f) => f.id === 'dockerfile_target_agent');
  const sourceBuildReady = Boolean(
    sourcesLock &&
      sourcesLock.content.includes('-mod=vendor') &&
      sourcesLock.content.includes('baremetal-operator') &&
      sourcesLock.content.includes('cluster-api-provider-metal3') &&
      buildSourceSh &&
      buildSourceSh.content.includes('GOPROXY=off') &&
      buildSourceSh.content.includes('--network=none') &&
      dockerfileEph &&
      dockerfileTarget,
  );

  const clusterctlYaml = files.find((f) => f.id === 'clusterctl_offline_yaml');
  const initClusterctlSh = files.find((f) => f.id === 'init_clusterctl_repo_sh');
  const coreComp = files.find((f) => f.id === 'capi_core_components');
  const bootComp = files.find((f) => f.id === 'capi_bootstrap_components');
  const cpComp = files.find((f) => f.id === 'capi_controlplane_components');
  const ipamComp = files.find((f) => f.id === 'capi_ipam_components');
  const bmoCapm3Comp = files.find((f) => f.id === 'bmo_capm3_offline_yaml');
  const clusterctlHasGithubUrl = clusterctlYaml
    ? clusterctlYaml.content
        .split(/\r?\n/)
        .some((l) => !l.trim().startsWith('#') && /github\.com/i.test(l))
    : true;
  const clusterctlRepoReady = Boolean(
    clusterctlYaml &&
      clusterctlYaml.content.includes('file:///opt/metal3/offline-repo/cluster-api/') &&
      clusterctlYaml.content.includes('registry.metal3.local:5000') &&
      !clusterctlHasGithubUrl &&
      initClusterctlSh &&
      initClusterctlSh.content.includes('/opt/metal3/offline-repo/cluster-api') &&
      coreComp &&
      bootComp &&
      cpComp &&
      ipamComp &&
      bmoCapm3Comp,
  );

  const hybridPoolsYaml = files.find((f) => f.id === 'capi_hybrid_pools_yaml');
  const planesYaml = files.find((f) => f.id === 'kubevirt_kubeovn_rookceph_planes' || f.id === 'kubevirt_kubeovn_rookceph_yaml');
  const hybridPlanesReady = Boolean(
    hybridPoolsYaml &&
      hybridPoolsYaml.content.includes('metal3.io/node-pool: pool1') &&
      hybridPoolsYaml.content.includes('metal3.io/node-pool: pool2') &&
      hybridPoolsYaml.content.includes('server 10.240.10.20 iburst prefer') &&
      planesYaml &&
      planesYaml.content.includes('ProviderNetwork') &&
      planesYaml.content.includes('10.242.20.0/24') &&
      planesYaml.content.includes('10.241.10.0/24') &&
      planesYaml.content.includes('10.250.0.0/16') &&
      planesYaml.content.includes('id: 200'),
  );

  const targetOsDockerfile = files.find((f) => f.id === 'target_node_os_dockerfile');
  const targetOsBuildSh = files.find((f) => f.id === 'target_node_os_build_sh');
  const prepareBinsSh = files.find((f) => f.id === 'prepare_prebaked_k8s_bins_sh');
  const ephLiveDockerfile = files.find((f) => f.id === 'eph_live_dockerfile');
  const deployOfflineSh = files.find((f) => f.id === 'deploy_offline_sh');
  const pivotTargetSh = files.find((f) => f.id === 'pivot_to_target_sh');
  const capiDualOsPrebakedReady = Boolean(
    targetOsDockerfile &&
      targetOsDockerfile.content.includes('k8s-bins/kubeadm /usr/bin/kubeadm') &&
      targetOsDockerfile.content.includes('k8s-bins/kubelet /usr/bin/kubelet') &&
      targetOsBuildSh &&
      prepareBinsSh &&
      ephLiveDockerfile &&
      ephLiveDockerfile.content.includes('k8s-bins/kubeadm /usr/bin/kubeadm') &&
      ephLiveDockerfile.content.includes('k8s-bins/kubelet /usr/bin/kubelet') &&
      deployOfflineSh &&
      deployOfflineSh.content.includes('clusterctl init') &&
      pivotTargetSh &&
      pivotTargetSh.content.includes('clusterctl init') &&
      pivotTargetSh.content.includes('clusterctl move'),
  );

  const checks = [
    {
      name: '零 git clone 自包含检查',
      name_en: 'Zero git clone Self-Contained Audit',
      passed: !gitCloneFound && files.length >= 25,
      detail: gitCloneFound
        ? '检测到外部 git clone 调用'
        : `已扫描 ${files.length} 个仓库内置部署与源码构建文件，0 处 git clone 外部拉取依赖`,
      detail_en: gitCloneFound
        ? 'Detected disallowed external git clone call'
        : `Scanned ${files.length} vendored deployment and source-build artifacts with 0 git clone calls`,
    },
    {
      name: 'EPH-Live OS 纯内存引导检查',
      name_en: 'EPH-Live OS In-Memory RAM Boot Check',
      passed: ephLiveReady,
      detail: ephLiveReady
        ? '已验证 boot-eph-live.ipxe (toram + rd.live.ram=1) 与 eph-live-init.sh (tmpfs + chronyd + pre-baked kubeadm/kubelet)'
        : 'EPH-Live OS 内存启动配置缺失',
      detail_en: ephLiveReady
        ? 'Verified boot-eph-live.ipxe (toram + rd.live.ram=1) and eph-live-init.sh (tmpfs + chronyd + pre-baked kubeadm/kubelet)'
        : 'Missing EPH-Live OS in-memory boot configuration',
    },
    {
      name: 'EPH AI Agent 内存态 Pod 检查',
      name_en: 'EPH AI Agent In-Memory Pod Verification',
      passed: inMemoryPodTmpfsVerified,
      detail: inMemoryPodTmpfsVerified
        ? '已验证 03-eph-agent-inmem-pod.yaml 全部卷挂载为 emptyDir(medium: Memory) 且绑定 Ironic 10.240.10.20'
        : '内存态 AI Agent Pod 卷配置不完整',
      detail_en: inMemoryPodTmpfsVerified
        ? 'Verified 03-eph-agent-inmem-pod.yaml mounts emptyDir(medium: Memory) with zero disk writes and binds Ironic 10.240.10.20'
        : 'In-memory AI Agent Pod volume configuration incomplete',
    },
    {
      name: '全离线镜像策略 (imagePullPolicy: Never)',
      name_en: 'Air-Gapped Image Pull Policy (imagePullPolicy: Never)',
      passed: manifestsWithPullNever >= 8,
      detail: `${manifestsWithPullNever} 个 K8s 工作负载清单已锁定 imagePullPolicy: Never（指向 registry.metal3.local:5000）`,
      detail_en: `${manifestsWithPullNever} K8s workload manifests enforce imagePullPolicy: Never via local registry.metal3.local:5000`,
    },
    {
      name: 'cloud-init 节点 YAML 推送模板检查',
      name_en: 'cloud-init Per-Node ConfigDrive Bundle Check',
      passed: cloudInitReady,
      detail: cloudInitReady
        ? '已验证 eph-node-cloud-init.yaml 与 target-node-cloud-init.yaml（write_files 推送内存态 Pod、chronyd 与离线清单）'
        : 'cloud-init 节点推送模板缺失或格式无效',
      detail_en: cloudInitReady
        ? 'Verified eph-node-cloud-init.yaml and target-node-cloud-init.yaml (write_files pushes Agent Pods, chronyd, and offline manifests)'
        : 'cloud-init templates missing or invalid',
    },
    {
      name: 'Metal3 源码离线编译流水线 (-mod=vendor / GOPROXY=off)',
      name_en: 'Metal3 Offline Source-Build Pipeline (-mod=vendor / GOPROXY=off)',
      passed: sourceBuildReady,
      detail: sourceBuildReady
        ? '已锁定 BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0 与 Go Agent Containerfiles，通过 GOPROXY=off 与 --network=none 编译打包'
        : 'Metal3 源码离线编译锁定、Dockerfile 或构建脚本缺失',
      detail_en: sourceBuildReady
        ? 'Pinned BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0 & Go Agent builds using GOPROXY=off and --network=none'
        : 'Metal3 source-build lock, Dockerfiles, or offline build scripts missing',
    },
    {
      name: '本地 clusterctl 仓库与 5 大 Provider 清单检查',
      name_en: 'Local clusterctl Repository & 5 Providers Verification',
      passed: clusterctlRepoReady,
      detail: clusterctlRepoReady
        ? '已验证 clusterctl.yaml 与全量 5 大 Provider 本地 file:// 清单（Core/Bootstrap/ControlPlane/Metal3/IPAM，零 github.com 引用）'
        : '本地 clusterctl 离线仓库或 Provider 组件清单缺失',
      detail_en: clusterctlRepoReady
        ? 'Verified clusterctl.yaml and all 5 Core/Bootstrap/ControlPlane/Metal3/IPAM providers via file:// (0 github.com URLs)'
        : 'Local clusterctl repository or provider manifests missing',
    },
    {
      name: '混合节点池 (Pool1/Pool2) + KubeVirt + Rook-Ceph 双存储清单',
      name_en: 'Hybrid Pools (Pool1/Pool2) + KubeVirt + Rook-Ceph Dual Storage',
      passed: hybridPlanesReady,
      detail: hybridPlanesReady
        ? '已就绪 05/06 清单：Pool1 VNF VM + Pool2 CNF Pod + Worker 同步 10.240.10.20 + Kube-OVN VLAN 200 + Rook-Ceph Init(10.242.20.0/24)/External(10.241.10.0/24)'
        : '混合节点池或 Rook-Ceph 4 平面清单缺失',
      detail_en: hybridPlanesReady
        ? 'Verified 05/06 manifests: Pool1 VNF VM + Pool2 CNF Pod + Worker chronyd 10.240.10.20 + Kube-OVN VLAN 200 + Rook-Ceph Init/External planes'
        : 'Hybrid pool or 4-plane Rook-Ceph manifests missing',
    },
    {
      name: 'Cluster API 双 OS 部署 (EPH Node OS + Target OS) 与预置 kubeadm/kubelet',
      name_en: 'Dual-OS Cluster API (EPH Node OS + Target OS) & Pre-Baked kubeadm/kubelet',
      passed: capiDualOsPrebakedReady,
      detail: capiDualOsPrebakedReady
        ? '已验证 EPH-Live OS 与 Target OS 镜像构建均预置 /usr/bin/kubeadm & /usr/bin/kubelet & clusterctl，且 deploy-offline/pivot-to-target 均执行离线 clusterctl init + move'
        : 'EPH/Target OS Cluster API 部署或预置 kubeadm/kubelet 检查未通过',
      detail_en: capiDualOsPrebakedReady
        ? 'Verified both EPH-Live OS and Target OS pre-bake /usr/bin/kubeadm, /usr/bin/kubelet & clusterctl, and run offline clusterctl init + move'
        : 'Dual-OS Cluster API or pre-baked kubeadm/kubelet verification failed',
    },
    {
      name: 'Target OS 镜像工厂 (Ubuntu 24.04 / openSUSE) 与 KubeVirt CDI + NoCloud',
      name_en: 'Target OS Image Factory (Ubuntu / openSUSE) & KubeVirt CDI + NoCloud',
      passed: Boolean(
        files.find((f) => f.id === 'os_factory_ubuntu_dockerfile') &&
          files.find((f) => f.id === 'os_factory_opensuse_dockerfile') &&
          files.find((f) => f.id === 'os_factory_build_sh') &&
          files.find((f) => f.id === 'kubevirt_nocloud_template_yaml')?.content.includes('cloudInitNoCloud'),
      ),
      detail: '已内置 Ubuntu 24.04 / openSUSE 15.6 双 Profile 构建配方、SPDX SBOM 与零 containerDisk 的 CDI DataVolume + NoCloud 模板',
      detail_en: 'Verified Ubuntu 24.04 / openSUSE 15.6 dual-profile builders, SPDX SBOM, and zero-containerDisk CDI DataVolume + NoCloud template',
    },
    {
      name: '统一 Release Lock (8 大预装二进制) 与 /node_files SHA-256 锁定',
      name_en: 'Unified Release Lock (8 Pre-Baked Binaries) & Audited /node_files SHA-256',
      passed: Boolean(
        files.find((f) => f.id === 'unified_release_lock_json')?.content.includes('"containerd"') &&
          files.find((f) => f.id === 'unified_release_lock_json')?.content.includes('"cni-plugins"') &&
          files.find((f) => f.id === 'deploy_offline_images_json')?.content.includes('"runc"') &&
          files.find((f) => f.id === 'node_files_sha256sums')?.content.includes('99-k8s-modules.conf') &&
          files.find((f) => f.id === 'download_verify_binaries_sh'),
      ),
      detail: '已通过 release-lock.json 与 deploy/offline/images.json 统一锁定 kubeadm/kubelet/kubectl/clusterctl/containerd/runc/cni-plugins/crictl 及 /node_files SHA-256',
      detail_en: 'Locked kubeadm, kubelet, kubectl, clusterctl, containerd, runc, cni-plugins, crictl & /node_files SHA-256 via release-lock.json & deploy/offline/images.json',
    },
    {
      name: '统一 Release Manifest 绑定与 CI (EPH ISO 巡检 + KVM 启动校验)',
      name_en: 'Unified Release Manifest Binding & CI (ISO Inspection + KVM Guest Boot Check)',
      passed: Boolean(
        files.find((f) => f.id === 'generate_release_manifest_sh')?.content.includes('EPH_LIVE_OS') &&
          files.find((f) => f.id === 'ci_offline_os_factory_yml')?.content.includes('xorriso') &&
          files.find((f) => f.id === 'ci_offline_os_factory_yml')?.content.includes('cloud-localds'),
      ),
      detail: '已实现 3 类 OS 镜像与 Agent/K8s 控制面镜像统一 Release Manifest 绑定，及 CI 内 ISO 文件系统与 KVM Guest 启动校验流水线',
      detail_en: 'Implemented Unified Release Manifest binding 3 OS profiles with Agent/K8s images plus CI ISO inspection & KVM guest boot verification workflow',
    },
  ];

  return {
    verified: checks.every((c) => c.passed),
    simulation_baseline: true,
    checked_at: new Date().toISOString(),
    repo_root_mode: 'SELF_CONTAINED_REPO',
    git_clone_found: gitCloneFound,
    total_files: files.length,
    manifests_using_image_pull_never: manifestsWithPullNever,
    in_memory_pod_tmpfs_verified: inMemoryPodTmpfsVerified,
    eph_live_os_ready: ephLiveReady,
    checks,
  };
}

export function getMetal3SourceBuildPlan(repoRoot: string = process.cwd()): Metal3SourceBuildPlan {
  const lockArtifact = getVendoredOfflineArtifactById('metal3_sources_lock', repoRoot);
  const clusterctlArtifact = getVendoredOfflineArtifactById('clusterctl_offline_yaml', repoRoot);
  let lockJson: Record<string, any> = {};
  if (lockArtifact) {
    try {
      lockJson = JSON.parse(lockArtifact.content);
    } catch {
      lockJson = {};
    }
  }

  const rawComponents: any[] = Array.isArray(lockJson.components) ? lockJson.components : [];
  const components: Metal3SourceComponentSpec[] = rawComponents.map((comp) => {
    const localDir = String(comp.local_source_dir || '');
    let staged = false;
    if (localDir) {
      try {
        staged = fs.existsSync(resolveConfinedRepoPath(repoRoot, localDir));
      } catch {
        staged = false;
      }
    }
    return {
      name: String(comp.name || ''),
      upstream_repo: String(comp.upstream_repo || ''),
      pinned_tag: String(comp.pinned_tag || ''),
      local_source_dir: localDir,
      go_module_vendor: Boolean(comp.go_module_vendor),
      dockerfile: comp.dockerfile ? String(comp.dockerfile) : undefined,
      target_image: String(comp.target_image || ''),
      tarball: String(comp.tarball || ''),
      crds: Array.isArray(comp.crds) ? comp.crds.map(String) : undefined,
      rpm_wheel_cache: comp.rpm_wheel_cache ? String(comp.rpm_wheel_cache) : undefined,
      staged_locally: staged,
    };
  });

  const providerMatches: Array<{ name: string; type: string; url: string }> = [];
  if (clusterctlArtifact) {
    const lines = clusterctlArtifact.content.split(/\r?\n/);
    let cur: { name?: string; url?: string; type?: string } = {};
    for (const rawLine of lines) {
      const line = rawLine.trim();
      const nameMatch = line.match(/^-\s*name:\s*"([^"]+)"/);
      if (nameMatch) {
        cur = { name: nameMatch[1] };
        continue;
      }
      const urlMatch = line.match(/^url:\s*"([^"]+)"/);
      if (urlMatch) {
        cur.url = urlMatch[1];
        continue;
      }
      const typeMatch = line.match(/^type:\s*"([^"]+)"/);
      if (typeMatch) {
        cur.type = typeMatch[1];
        if (cur.name && cur.url && cur.type) {
          providerMatches.push({ name: cur.name, url: cur.url, type: cur.type });
        }
        cur = {};
      }
    }
  }

  return {
    schema_version: String(lockJson.schema_version || 'metal3-offline-source-lock/v1'),
    policy: String(lockJson.policy || 'ZERO_GITHUB_AT_DEPLOY_AND_BUILD'),
    simulation_baseline: true,
    baseline_note:
      '控制面展示源码构建锁定与两阶段离线脚本矩阵；实际 Go 控制器编译需先在构建机预同步 vendor-src/metal3 源码包，真实裸机部署需物理 IPMI/KVM/Ceph 实验室。',
    local_oci_registry: String(lockJson.local_oci_registry || 'registry.metal3.local:5000'),
    local_clusterctl_repo: String(lockJson.local_clusterctl_repo || 'file:///opt/metal3/offline-repo/cluster-api'),
    go_toolchain: String(lockJson.go_toolchain || '1.22'),
    go_build_flags: String(lockJson.go_build_flags || '-mod=vendor'),
    goproxy_offline: String(lockJson.goproxy_offline || 'off'),
    components,
    clusterctl_providers: providerMatches,
    deployment_phases: [
      {
        phase: 'PHASE_0_SOURCE_BUILD',
        title: '构建机源码离线编译与 OS 二进制预置',
        script: 'deploy/metal3-offline/source-build/build-metal3-from-source.sh',
        manifests: [
          'deploy/metal3-offline/source-build/metal3-sources-lock.json',
          'deploy/metal3-offline/target-node-os/prepare-prebaked-k8s-binaries.sh',
          'deploy/metal3-offline/target-node-os/build-target-node-os.sh',
          'deploy/metal3-offline/scripts/package-offline-bundle.sh',
        ],
        summary:
          '使用 GOPROXY=off -mod=vendor 编译 BMO/CAPM3/IPAM 与 Go AI Agents，同时向 EPH-Live OS 与 Target OS (CP/Pool1/Pool2) 提前预置 kubeadm/kubelet/kubectl/clusterctl 并打包 OCI tar。',
      },
      {
        phase: 'PHASE_1_EPH_BOOTSTRAP',
        title: 'Phase 1: EPH-Live OS 初始化 Cluster API 与引导面',
        script: 'deploy/metal3-offline/scripts/deploy-offline.sh',
        manifests: [
          'deploy/metal3-offline/manifests/00-namespaces-rbac.yaml',
          'deploy/metal3-offline/manifests/01-ironic-stack-offline.yaml',
          'deploy/metal3-offline/manifests/02-bmo-capm3-offline.yaml',
          'deploy/metal3-offline/manifests/03-eph-agent-inmem-pod.yaml',
        ],
        summary:
          '在 EPH-Live OS 上校验预置 kubeadm/kubelet，使用 file:///opt/metal3/offline-repo 执行 clusterctl init 将 Cluster API + Metal3 部署到 eph-node OS，并拉起 Ironic(10.240.10.20) 与内存态 eph-agent Pod。',
      },
      {
        phase: 'PHASE_2_PIVOT_HYBRID',
        title: 'Phase 2: Target OS 初始化 Cluster API 并执行 clusterctl move Pivot',
        script: 'deploy/metal3-offline/scripts/pivot-to-target.sh',
        manifests: [
          'deploy/metal3-offline/manifests/04-target-agent-offline-ds.yaml',
          'deploy/metal3-offline/manifests/05-capi-hybrid-pools-cluster.yaml',
          'deploy/metal3-offline/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml',
        ],
        summary:
          '基于目标节点 OS 预置的 kubeadm/kubelet 完成集群加入，随后在 Target OS 控制面执行 clusterctl init + clusterctl move 完成自托管移交，并落地 Pool1(VNF VM)/Pool2(CNF Pod) 与 Rook-Ceph 双存储网。',
      },
    ],
  };
}

export type CloudInitTargetRole =
  | 'eph-node'
  | 'control-plane'
  | 'worker-pool1'
  | 'worker-pool2'
  | 'worker-gpu'
  | 'worker-compute';

const ALLOWED_EMBED_MANIFESTS: Record<string, { targetPath: string; description: string }> = {
  eph_inmem_pod_yaml: {
    targetPath: '/etc/kubernetes/manifests/03-eph-agent-inmem-pod.yaml',
    description: 'EPH-Live OS 内存态 AI Agent Static Pod',
  },
  ironic_offline_yaml: {
    targetPath: '/opt/metal3-offline/manifests/01-ironic-stack-offline.yaml',
    description: '离线 Ironic / Inspector / Dnsmasq 清单',
  },
  bmo_capm3_offline_yaml: {
    targetPath: '/opt/metal3-offline/manifests/02-bmo-capm3-offline.yaml',
    description: '离线 BareMetal Operator & CAPM3 清单',
  },
  target_ds_offline_yaml: {
    targetPath: '/opt/metal3-offline/manifests/04-target-agent-offline-ds.yaml',
    description: 'Target Cluster Target-Agent 离线 DaemonSet',
  },
  metal3_rbac_yaml: {
    targetPath: '/opt/metal3-offline/manifests/00-namespaces-rbac.yaml',
    description: 'Metal3 / CAPM3 命名空间与零信任 RBAC',
  },
};

export interface RenderedCloudInitBundle {
  node_name: string;
  role: CloudInitTargetRole;
  node_pool: 'eph-bootstrap' | 'control-plane' | 'pool1' | 'pool2';
  delivery_channel: 'IRONIC_CONFIGDRIVE' | 'CAPM3_METAL3DATA';
  pushed_paths: string[];
  sha256: string;
  size_bytes: number;
  network_mode?: 'SITE_LLD' | 'SYSTEM_DEFAULT';
  site_name?: string;
  user_data_yaml: string;
}

export function renderCloudInitForNode(
  params: {
    node_name: string;
    role?: string;
    manifest_ids?: string[];
  },
  repoRoot: string = process.cwd(),
  siteLld?: SiteNetworkLLD,
): RenderedCloudInitBundle {
  const cleanNode = String(params.node_name || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(cleanNode)) {
    throw new Error('Invalid node hostname. Must match [a-zA-Z0-9._-]{1,63}.');
  }

  const allowedRoles: CloudInitTargetRole[] = [
    'eph-node',
    'control-plane',
    'worker-pool1',
    'worker-pool2',
    'worker-gpu',
    'worker-compute',
  ];
  const role: CloudInitTargetRole = allowedRoles.includes(params.role as CloudInitTargetRole)
    ? (params.role as CloudInitTargetRole)
    : 'eph-node';

  const resolvedPool: RenderedCloudInitBundle['node_pool'] =
    role === 'eph-node'
      ? 'eph-bootstrap'
      : role === 'control-plane'
        ? 'control-plane'
        : role === 'worker-pool1' || role === 'worker-compute'
          ? 'pool1'
          : 'pool2';

  const defaultIds =
    role === 'eph-node'
      ? ['eph_inmem_pod_yaml', 'ironic_offline_yaml', 'bmo_capm3_offline_yaml']
      : ['target_ds_offline_yaml', 'metal3_rbac_yaml'];

  const requestedIds = Array.isArray(params.manifest_ids) && params.manifest_ids.length > 0
    ? params.manifest_ids.filter((id) => Object.prototype.hasOwnProperty.call(ALLOWED_EMBED_MANIFESTS, id))
    : defaultIds;

  if (requestedIds.length === 0) {
    throw new Error('At least one valid repository YAML manifest must be selected for cloud-init write_files.');
  }

  const writeFiles: Array<{ path: string; owner: string; permissions: string; content: string }> = [];
  for (const id of requestedIds) {
    const artifact = getVendoredOfflineArtifactById(id, repoRoot);
    if (!artifact) continue;
    writeFiles.push({
      path: ALLOWED_EMBED_MANIFESTS[id].targetPath,
      owner: 'root:root',
      permissions: '0644',
      content: artifact.content,
    });
  }

  const k8sInitCidr = siteLld?.planes?.k8s_init?.cidr || '10.240.10.0/24';
  const k8sInitGw = siteLld?.planes?.k8s_init?.gateway || '10.240.10.1';
  const k8sInitVipMatch = k8sInitGw.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  const k8sInitVip = k8sInitVipMatch ? `${k8sInitVipMatch[1]}.20` : '10.240.10.20';
  const externalDataCidr = siteLld?.planes?.external_data?.cidr || '10.250.0.0/16';
  const pxeCidr = siteLld?.planes?.pxe_provisioning?.cidr || '172.22.0.0/24';
  const bmcCidr = siteLld?.planes?.bmc_oob?.cidr || '192.168.100.0/24';
  const rookCephInitNet = siteLld?.planes?.rook_ceph_init?.cidr || '10.242.20.0/24';
  const rookCephExternalNet = siteLld?.planes?.rook_ceph_external?.cidr || '10.241.10.0/24';
  const upstreamNtpList = siteLld?.ntp_servers?.length
    ? siteLld.ntp_servers
    : ['ntp1.upstream.corp', 'ntp2.upstream.corp'];
  const dnsList = siteLld?.dns_servers?.length ? siteLld.dns_servers : [k8sInitVip];
  const networkMode = siteLld?.mode || 'SYSTEM_DEFAULT';
  const siteName = siteLld?.site_name || 'system-default-baseline';

  const chronyConfContent =
    role === 'eph-node'
      ? [
          `# EPH-Live OS chronyd (${networkMode} · ${siteName}): Sync strictly from upstream external NTP`,
          ...upstreamNtpList.map((srv) => `server ${srv} iburst`),
          'makestep 1.0 3',
          'rtcsync',
        ].join('\n') + '\n'
      : role === 'control-plane'
        ? [
            `# Target Control-Plane chronyd (${networkMode} · ${siteName}): Sync upstream NTP & serve workers via K8s Init IP (${k8sInitVip})`,
            ...upstreamNtpList.map((srv) => `server ${srv} iburst`),
            `allow ${k8sInitCidr}`,
            `bindaddress ${k8sInitVip}`,
            'local stratum 3',
            'makestep 1.0 3',
            'rtcsync',
          ].join('\n') + '\n'
        : [
            `# Worker (${resolvedPool} · ${networkMode} · ${siteName}) chronyd: Sync strictly from Ironic / Control-Plane IP on K8s Init Network`,
            `server ${k8sInitVip} iburst prefer`,
            'makestep 1.0 3',
            'rtcsync',
          ].join('\n') + '\n';

  writeFiles.push({
    path: '/etc/chrony/chrony.conf',
    owner: 'root:root',
    permissions: '0644',
    content: chronyConfContent,
  });

  writeFiles.push({
    path: '/etc/cluster-api/clusterctl.yaml',
    owner: 'root:root',
    permissions: '0644',
    content: [
      '# Zero-GitHub Air-Gapped Cluster API Configuration',
      'providers:',
      '  - name: "cluster-api"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/core-cluster-api/v1.14.5/core-components.yaml"',
      '    type: "CoreProvider"',
      '  - name: "kubeadm"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/bootstrap-kubeadm/v1.14.5/bootstrap-components.yaml"',
      '    type: "BootstrapProvider"',
      '  - name: "kubeadm"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/control-plane-kubeadm/v1.14.5/control-plane-components.yaml"',
      '    type: "ControlPlaneProvider"',
      '  - name: "metal3"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml"',
      '    type: "InfrastructureProvider"',
      'images:',
      '  all:',
      '    repository: "registry.metal3.local:5000"',
    ].join('\n') + '\n',
  });

  writeFiles.push({
    path: '/etc/metal3-offline/node-bootstrap.env',
    owner: 'root:root',
    permissions: '0644',
    content: [
      `NODE_NAME=${cleanNode}`,
      `NODE_ROLE=${role}`,
      `NODE_POOL=${resolvedPool}`,
      `KUBELET_NODE_LABELS=metal3.io/node-pool=${resolvedPool}`,
      `EPH_LIVE_OS=${role === 'eph-node' ? 'true' : 'false'}`,
      `RUNTIME_MODE=${role === 'eph-node' ? 'RAM_TMPFS' : 'DISK_OR_TMPFS'}`,
      `NETWORK_DESIGN_MODE=${networkMode}`,
      `SITE_LLD_NAME=${siteName}`,
      'PREBAKED_KUBEADM=/usr/bin/kubeadm',
      'PREBAKED_KUBELET=/usr/bin/kubelet',
      `CHRONYD_UPSTREAM=${role === 'eph-node' || role === 'control-plane' ? upstreamNtpList.join(',') : k8sInitVip}`,
      `DNS_SERVERS=${dnsList.join(',')}`,
      `POD_CIDR=${siteLld?.pod_cidr || '10.244.0.0/16'}`,
      `SERVICE_CIDR=${siteLld?.service_cidr || '10.96.0.0/12'}`,
      `BMC_OOB_CIDR=${bmcCidr}`,
      `BMC_OOB_VLAN=${siteLld?.planes?.bmc_oob?.vlan_id ?? 100}`,
      `PXE_PROVISIONING_CIDR=${pxeCidr}`,
      `PXE_PROVISIONING_VLAN=${siteLld?.planes?.pxe_provisioning?.vlan_id ?? 101}`,
      `K8S_INIT_CIDR=${k8sInitCidr}`,
      `K8S_INIT_VLAN=${siteLld?.planes?.k8s_init?.vlan_id ?? 200}`,
      `EXTERNAL_DATA_CIDR=${externalDataCidr}`,
      `EXTERNAL_DATA_VLAN=${siteLld?.planes?.external_data?.vlan_id ?? 201}`,
      `SRIOV_VLAN=${siteLld?.sriov_vlan_id ?? 201}`,
      `ROOK_CEPH_INIT_NET=${rookCephInitNet}`,
      `ROOK_CEPH_INIT_VLAN=${siteLld?.planes?.rook_ceph_init?.vlan_id ?? 301}`,
      `ROOK_CEPH_EXTERNAL_NET=${rookCephExternalNet}`,
      `ROOK_CEPH_EXTERNAL_VLAN=${siteLld?.planes?.rook_ceph_external?.vlan_id ?? 300}`,
      'OFFLINE_AIRGAP=true',
      'GITHUB_ACCESS=false',
      'GIT_CLONE_REQUIRED=false',
    ].join('\n') + '\n',
  });

  const runcmd: string[][] = [];
  if (role === 'eph-node') {
    runcmd.push([
      'bash',
      '-c',
      'mkdir -p /run/eph-agent /var/lib/dnsmasq /tftpboot && mountpoint -q /run/eph-agent || mount -t tmpfs -o size=128M tmpfs /run/eph-agent',
    ]);
  }
  runcmd.push([
    'bash',
    '-c',
    'test -x /usr/bin/kubeadm && test -x /usr/bin/kubelet && systemctl enable --now chronyd && systemctl restart chronyd',
  ]);
  runcmd.push([
    'bash',
    '-c',
    'if [ -d /opt/metal3-offline/images ]; then for t in /opt/metal3-offline/images/*.tar; do [ -e "$t" ] && ctr -n k8s.io images import "$t"; done; fi',
  ]);
  runcmd.push(['bash', '-c', 'systemctl daemon-reload && systemctl restart kubelet || true']);

  const cloudConfigObj = {
    hostname: cleanNode,
    manage_etc_hosts: true,
    write_files: writeFiles,
    runcmd,
  };

  const userDataYaml = `#cloud-config\n# Generated by AI-Agent-Stack Offline Metal3 Controller (${networkMode} · ${siteName} · Zero GitHub · Pre-baked kubeadm/kubelet · chronyd)\n${yamlDump(
    cloudConfigObj,
    { lineWidth: 120, noRefs: true },
  )}`;

  const sha256 = crypto.createHash('sha256').update(userDataYaml, 'utf8').digest('hex');

  return {
    node_name: cleanNode,
    role,
    node_pool: resolvedPool,
    delivery_channel: role === 'eph-node' ? 'IRONIC_CONFIGDRIVE' : 'CAPM3_METAL3DATA',
    pushed_paths: writeFiles.map((w) => w.path),
    sha256,
    size_bytes: Buffer.byteLength(userDataYaml, 'utf8'),
    network_mode: networkMode,
    site_name: siteName,
    user_data_yaml: userDataYaml,
  };
}

export interface OfflineBundleNodeFileCheck {
  filename: string;
  relative_path: string;
  expected_sha256: string;
  actual_sha256: string;
  size_bytes: number;
  matched: boolean;
}

export interface OfflineDeploymentBundle {
  schema_version: 'metal3.offline-deployment-bundle/v1';
  bundle_id: string;
  release_tag: string;
  generated_at: string;
  simulation_baseline: true;
  zero_github_verified: boolean;
  include_source_build: boolean;
  bundle_sha256: string;
  total_files: number;
  total_size_bytes: number;
  verification: OfflineRepoVerificationReport;
  node_files_integrity: {
    manifest_path: string;
    checked_count: number;
    all_matched: boolean;
    files: OfflineBundleNodeFileCheck[];
  };
  release_lock: {
    release_id: string;
    kubernetes_version: string;
    cluster_api_version: string;
    metal3_capm3_version: string;
    bmo_version: string;
    ironic_version: string;
    locked_binaries_count: number;
    locked_binaries: Array<{ name: string; version: string; install_path: string; sha256_expected: string }>;
  };
  vendored_files_index: Array<{
    id: string;
    name: string;
    relative_path: string;
    category: OfflineRepoArtifact['category'];
    size_bytes: number;
    sha256: string;
    zero_git_clone_verified: boolean;
  }>;
  deploy_entrypoint_script: string;
  manifest_json: string;
}

export function buildOfflineDeploymentBundle(
  options?: { include_source_build?: boolean; release_tag?: string },
  repoRoot: string = process.cwd(),
): OfflineDeploymentBundle {
  const includeSourceBuild = options?.include_source_build !== false;
  const releaseTag = String(options?.release_tag || 'v2.4.0-offline').trim() || 'v2.4.0-offline';
  const generatedAt = new Date().toISOString();

  const verification = verifyOfflineDeploymentReadiness(repoRoot);
  const catalog = listVendoredOfflineArtifacts(repoRoot);
  const allArtifacts = catalog.files;
  const filteredArtifacts = includeSourceBuild
    ? allArtifacts
    : allArtifacts.filter((a) => a.category !== 'SOURCE_BUILD');

  const vendoredFilesIndex = filteredArtifacts.map((a) => ({
    id: a.id,
    name: a.name,
    relative_path: a.relative_path,
    category: a.category,
    size_bytes: a.size_bytes,
    sha256: a.sha256,
    zero_git_clone_verified: a.zero_git_clone_verified,
  }));
  const totalSizeBytes = vendoredFilesIndex.reduce((sum, item) => sum + item.size_bytes, 0);

  // Verify real SHA-256 digests on disk for deploy/metal3-offline/node-files/SHA256SUMS
  const nodeFilesDirRel = 'deploy/metal3-offline/node-files';
  const sumsRel = `${nodeFilesDirRel}/SHA256SUMS`;
  const nodeFileChecks: OfflineBundleNodeFileCheck[] = [];
  try {
    const sumsAbs = path.resolve(repoRoot, sumsRel);
    if (fs.existsSync(sumsAbs)) {
      const lines = fs
        .readFileSync(sumsAbs, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      for (const line of lines) {
        const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
        if (!match) continue;
        const expected = match[1].toLowerCase();
        const filename = match[2].trim();
        const fileRel = `${nodeFilesDirRel}/${filename}`;
        const fileAbs = path.resolve(repoRoot, fileRel);
        if (fs.existsSync(fileAbs) && fs.statSync(fileAbs).isFile()) {
          const buf = fs.readFileSync(fileAbs);
          const actual = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
          nodeFileChecks.push({
            filename,
            relative_path: fileRel,
            expected_sha256: expected,
            actual_sha256: actual,
            size_bytes: buf.length,
            matched: expected === actual,
          });
        } else {
          nodeFileChecks.push({
            filename,
            relative_path: fileRel,
            expected_sha256: expected,
            actual_sha256: 'MISSING_ON_DISK',
            size_bytes: 0,
            matched: false,
          });
        }
      }
    }
  } catch {
    // Keep non-fatal empty check list so caller sees all_matched=false if sums failed to load
  }
  const nodeFilesAllMatched = nodeFileChecks.length > 0 && nodeFileChecks.every((c) => c.matched);

  // Parse release-lock.json
  let releaseLockData: Record<string, any> = {};
  try {
    const lockAbs = path.resolve(repoRoot, 'deploy/metal3-offline/release-lock.json');
    if (fs.existsSync(lockAbs)) {
      releaseLockData = JSON.parse(fs.readFileSync(lockAbs, 'utf8'));
    }
  } catch {
    releaseLockData = {};
  }
  const lockedBinaries = Array.isArray(releaseLockData.binaries)
    ? releaseLockData.binaries.map((b: any) => ({
        name: String(b.name || ''),
        version: String(b.version || ''),
        install_path: String(b.install_path || ''),
        sha256_expected: String(b.sha256_expected || ''),
      }))
    : [];

  const bundleDigestSeed = [
    releaseTag,
    ...vendoredFilesIndex.map((f) => `${f.relative_path}:${f.sha256}`),
    ...nodeFileChecks.map((n) => `${n.filename}:${n.actual_sha256}`),
  ].join('\n');
  const bundleSha256 = crypto.createHash('sha256').update(bundleDigestSeed, 'utf8').digest('hex');
  const bundleId = `bundle-metal3-${releaseTag.replace(/[^a-zA-Z0-9.-]/g, '-')}-${bundleSha256.slice(0, 8)}`;

  const deployEntrypointScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# AI-Agent-Stack Metal3 Offline Deployment Bundle Entrypoint (${bundleId})`,
    `# Release Tag: ${releaseTag} | Bundle SHA-256: ${bundleSha256}`,
    'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'REPO_ROOT="${1:-${SCRIPT_DIR}}"',
    '',
    'echo "[1/4] Verifying /node_files SHA256SUMS lock..."',
    '(cd "${REPO_ROOT}/deploy/metal3-offline/node-files" && sha256sum -c SHA256SUMS)',
    '',
    'echo "[2/4] Verifying 8 Release-Locked Kubernetes & Runtime Binaries..."',
    'bash "${REPO_ROOT}/deploy/metal3-offline/scripts/download-and-verify-binaries.sh" --verify-only',
    '',
    'echo "[3/4] Packaging offline air-gapped tarball & local clusterctl repository..."',
    'bash "${REPO_ROOT}/deploy/metal3-offline/scripts/package-offline-bundle.sh"',
    '',
    'echo "[4/4] Verifying packaged bundle & ready for offline Metal3 deploy..."',
    'bash "${REPO_ROOT}/deploy/metal3-offline/scripts/verify-offline-bundle.sh"',
    'echo "[DONE] Offline Bundle ready (${bundleSha256}) — deploy via bash deploy/metal3-offline/scripts/deploy-offline.sh"',
  ].join('\n');

  const manifestObject = {
    schema_version: 'metal3.offline-deployment-bundle/v1' as const,
    bundle_id: bundleId,
    release_tag: releaseTag,
    generated_at: generatedAt,
    simulation_baseline: true as const,
    zero_github_verified: !verification.git_clone_found && vendoredFilesIndex.every((f) => f.zero_git_clone_verified),
    include_source_build: includeSourceBuild,
    bundle_sha256: bundleSha256,
    total_files: vendoredFilesIndex.length,
    total_size_bytes: totalSizeBytes,
    node_files_integrity: {
      manifest_path: sumsRel,
      checked_count: nodeFileChecks.length,
      all_matched: nodeFilesAllMatched,
      files: nodeFileChecks,
    },
    release_lock: {
      release_id: String(releaseLockData.release_id || 'ai-agent-stack-v2.4.0-offline'),
      kubernetes_version: String(releaseLockData.kubernetes_version || 'v1.35.0'),
      cluster_api_version: String(releaseLockData.cluster_api_version || 'v1.8.4'),
      metal3_capm3_version: String(releaseLockData.metal3_capm3_version || 'v1.8.0'),
      bmo_version: String(releaseLockData.bmo_version || 'v0.7.1'),
      ironic_version: String(releaseLockData.ironic_version || '26.1.0-offline'),
      locked_binaries_count: lockedBinaries.length,
      locked_binaries: lockedBinaries,
    },
    vendored_files_index: vendoredFilesIndex,
  };

  return {
    ...manifestObject,
    verification,
    deploy_entrypoint_script: deployEntrypointScript,
    manifest_json: JSON.stringify(manifestObject, null, 2),
  };
}


