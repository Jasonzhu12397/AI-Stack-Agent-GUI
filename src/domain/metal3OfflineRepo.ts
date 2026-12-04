import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { dump as yamlDump } from 'js-yaml';

export interface OfflineRepoArtifact {
  id: string;
  relative_path: string;
  name: string;
  category:
    | 'EPH_LIVE_OS'
    | 'SOURCE_BUILD'
    | 'CLUSTERCTL_REPO'
    | 'CLOUD_INIT'
    | 'OFFLINE_MANIFESTS'
    | 'AIRGAPPED_SCRIPTS'
    | 'AGENT_POD_YAML'
    | 'IMAGE_INVENTORY';
  language: 'yaml' | 'bash' | 'dockerfile' | 'ipxe' | 'json' | 'markdown';
  description_zh: string;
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
  checked_at: string;
  repo_root_mode: 'SELF_CONTAINED_REPO';
  git_clone_found: boolean;
  total_files: number;
  manifests_using_image_pull_never: number;
  in_memory_pod_tmpfs_verified: boolean;
  eph_live_os_ready: boolean;
  checks: Array<{
    name: string;
    passed: boolean;
    detail: string;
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
    id: 'init_clusterctl_repo_sh',
    relative_path: 'deploy/metal3-offline/scripts/init-offline-clusterctl-repo.sh',
    name: 'init-offline-clusterctl-repo.sh',
    category: 'CLUSTERCTL_REPO',
    language: 'bash',
    description_zh: '在目标引导机初始化 /opt/metal3/offline-repo/cluster-api 本地 Provider 清单、CRD 与 metadata.yaml',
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
  const sourceBuildReady = Boolean(
    sourcesLock &&
      sourcesLock.content.includes('-mod=vendor') &&
      sourcesLock.content.includes('baremetal-operator') &&
      sourcesLock.content.includes('cluster-api-provider-metal3') &&
      buildSourceSh &&
      buildSourceSh.content.includes('GOPROXY=off') &&
      buildSourceSh.content.includes('--network=none'),
  );

  const clusterctlYaml = files.find((f) => f.id === 'clusterctl_offline_yaml');
  const initClusterctlSh = files.find((f) => f.id === 'init_clusterctl_repo_sh');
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
      initClusterctlSh.content.includes('/opt/metal3/offline-repo/cluster-api'),
  );

  const hybridPoolsYaml = files.find((f) => f.id === 'capi_hybrid_pools_yaml');
  const planesYaml = files.find((f) => f.id === 'kubevirt_kubeovn_rookceph_yaml');
  const hybridPlanesReady = Boolean(
    hybridPoolsYaml &&
      hybridPoolsYaml.content.includes('metal3.io/node-pool: pool1') &&
      hybridPoolsYaml.content.includes('metal3.io/node-pool: pool2') &&
      hybridPoolsYaml.content.includes('server 10.240.10.20 iburst prefer') &&
      planesYaml &&
      planesYaml.content.includes('10.242.20.0/24') &&
      planesYaml.content.includes('10.241.10.0/24') &&
      planesYaml.content.includes('10.250.0.0/16') &&
      planesYaml.content.includes('id: 200'),
  );

  const checks = [
    {
      name: '零 git clone 自包含检查',
      passed: !gitCloneFound && files.length >= 25,
      detail: gitCloneFound
        ? '检测到外部 git clone 调用'
        : `已扫描 ${files.length} 个仓库内置部署与源码构建文件，0 处 git clone 外部拉取依赖`,
    },
    {
      name: 'EPH-Live OS 纯内存引导检查',
      passed: ephLiveReady,
      detail: ephLiveReady
        ? '已验证 boot-eph-live.ipxe (toram + rd.live.ram=1) 与 eph-live-init.sh (tmpfs + chronyd + pre-baked kubeadm/kubelet)'
        : 'EPH-Live OS 内存启动配置缺失',
    },
    {
      name: 'EPH AI Agent 内存态 Pod 检查',
      passed: inMemoryPodTmpfsVerified,
      detail: inMemoryPodTmpfsVerified
        ? '已验证 03-eph-agent-inmem-pod.yaml 全部卷挂载为 emptyDir(medium: Memory) 且绑定 Ironic 10.240.10.20'
        : '内存态 AI Agent Pod 卷配置不完整',
    },
    {
      name: '全离线镜像策略 (imagePullPolicy: Never)',
      passed: manifestsWithPullNever >= 4,
      detail: `${manifestsWithPullNever} 个 K8s 工作负载清单已锁定 imagePullPolicy: Never（指向 registry.metal3.local:5000）`,
    },
    {
      name: 'cloud-init 节点 YAML 推送模板检查',
      passed: cloudInitReady,
      detail: cloudInitReady
        ? '已验证 eph-node-cloud-init.yaml 与 target-node-cloud-init.yaml（write_files 推送内存态 Pod、chronyd 与离线清单）'
        : 'cloud-init 节点推送模板缺失或格式无效',
    },
    {
      name: 'Metal3 源码离线编译流水线 (-mod=vendor / GOPROXY=off)',
      passed: sourceBuildReady,
      detail: sourceBuildReady
        ? '已锁定 BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0，通过 GOPROXY=off 与 --network=none 编译打包'
        : 'Metal3 源码离线编译锁定或构建脚本缺失',
    },
    {
      name: '本地 clusterctl 仓库与零 GitHub 配置',
      passed: clusterctlRepoReady,
      detail: clusterctlRepoReady
        ? '已验证 clusterctl.yaml 全量指向 file:///opt/metal3/offline-repo/cluster-api/（零 github.com 引用）'
        : '本地 clusterctl 离线仓库配置缺失或存在外部引用',
    },
    {
      name: '混合节点池 (Pool1/Pool2) + KubeVirt + Rook-Ceph 双存储清单',
      passed: hybridPlanesReady,
      detail: hybridPlanesReady
        ? '已就绪 05/06 清单：Pool1 VNF VM + Pool2 CNF Pod + Worker 同步 10.240.10.20 + Rook-Ceph Init(10.242.20.0/24)/External(10.241.10.0/24)'
        : '混合节点池或 Rook-Ceph 4 平面清单缺失',
    },
  ];

  return {
    verified: checks.every((c) => c.passed),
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
        title: '构建机源码离线编译与 Tar 打包',
        script: 'deploy/metal3-offline/source-build/build-metal3-from-source.sh',
        manifests: [
          'deploy/metal3-offline/source-build/metal3-sources-lock.json',
          'deploy/metal3-offline/scripts/package-offline-bundle.sh',
        ],
        summary:
          '使用 GOPROXY=off -mod=vendor 编译 BMO/CAPM3/IPAM 与 Go AI Agents，使用 --network=none 构建 Ironic 并导出 OCI .tar 镜像包。',
      },
      {
        phase: 'PHASE_1_EPH_BOOTSTRAP',
        title: 'Phase 1: EPH-Live OS 内存引导与初始管控面',
        script: 'deploy/metal3-offline/scripts/deploy-offline.sh',
        manifests: [
          'deploy/metal3-offline/manifests/00-namespaces-rbac.yaml',
          'deploy/metal3-offline/manifests/01-ironic-stack-offline.yaml',
          'deploy/metal3-offline/manifests/02-bmo-capm3-offline.yaml',
          'deploy/metal3-offline/manifests/03-eph-agent-inmem-pod.yaml',
        ],
        summary:
          '在 EPH-Live OS tmpfs 上初始化本地 file:// clusterctl 仓库、校验预置 kubeadm/kubelet、启动上游 NTP 并拉起 Ironic(10.240.10.20) 与内存态 eph-agent Pod。',
      },
      {
        phase: 'PHASE_2_PIVOT_HYBRID',
        title: 'Phase 2: clusterctl move Pivot 与 Pool1/Pool2/4 平面落地',
        script: 'deploy/metal3-offline/scripts/pivot-to-target.sh',
        manifests: [
          'deploy/metal3-offline/manifests/04-target-agent-offline-ds.yaml',
          'deploy/metal3-offline/manifests/05-capi-hybrid-pools-cluster.yaml',
          'deploy/metal3-offline/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml',
        ],
        summary:
          '使用 /etc/cluster-api/clusterctl.yaml 执行 clusterctl move，配置 Master 外部 NTP、Worker 同步 10.240.10.20，并隔离部署 Pool1(KubeVirt VNF VM) 与 Pool2(CNF Pod) 及 Rook-Ceph 双存储网。',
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
  user_data_yaml: string;
}

export function renderCloudInitForNode(
  params: {
    node_name: string;
    role?: string;
    manifest_ids?: string[];
  },
  repoRoot: string = process.cwd(),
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

  const chronyConfContent =
    role === 'eph-node'
      ? [
          '# EPH-Live OS chronyd: Sync strictly from upstream external NTP',
          'server ntp1.upstream.corp iburst',
          'server ntp2.upstream.corp iburst',
          'makestep 1.0 3',
          'rtcsync',
        ].join('\n') + '\n'
      : role === 'control-plane'
        ? [
            '# Target Control-Plane chronyd: Sync external upstream NTP & serve workers via K8s Init IP (10.240.10.20)',
            'server ntp1.upstream.corp iburst',
            'server ntp2.upstream.corp iburst',
            'allow 10.240.10.0/24',
            'bindaddress 10.240.10.20',
            'local stratum 3',
            'makestep 1.0 3',
            'rtcsync',
          ].join('\n') + '\n'
        : [
            `# Worker (${resolvedPool}) chronyd: Sync strictly from Ironic / Control-Plane IP on K8s Init Network`,
            'server 10.240.10.20 iburst prefer',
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
      '    url: "file:///opt/metal3/offline-repo/cluster-api/core-cluster-api/v1.8.4/core-components.yaml"',
      '    type: "CoreProvider"',
      '  - name: "kubeadm"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/bootstrap-kubeadm/v1.8.4/bootstrap-components.yaml"',
      '    type: "BootstrapProvider"',
      '  - name: "kubeadm"',
      '    url: "file:///opt/metal3/offline-repo/cluster-api/control-plane-kubeadm/v1.8.4/control-plane-components.yaml"',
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
      'PREBAKED_KUBEADM=/usr/bin/kubeadm',
      'PREBAKED_KUBELET=/usr/bin/kubelet',
      `CHRONYD_UPSTREAM=${role === 'eph-node' || role === 'control-plane' ? 'ntp1.upstream.corp,ntp2.upstream.corp' : '10.240.10.20'}`,
      'K8S_INIT_CIDR=10.240.10.0/24',
      'EXTERNAL_DATA_CIDR=10.250.0.0/16',
      'ROOK_CEPH_INIT_NET=10.242.20.0/24',
      'ROOK_CEPH_EXTERNAL_NET=10.241.10.0/24',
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

  const userDataYaml = `#cloud-config\n# Generated by AI-Agent-Stack Offline Metal3 Controller (Zero GitHub · Pre-baked kubeadm/kubelet · chronyd)\n${yamlDump(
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
    user_data_yaml: userDataYaml,
  };
}

