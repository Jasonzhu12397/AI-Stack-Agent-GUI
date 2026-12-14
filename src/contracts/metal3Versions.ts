/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface SupportedK8sVersion {
  id: string;
  version: string;
  major_minor: string;
  display_name: string;
  display_name_zh: string;
  channel: 'PREVIEW' | 'LATEST' | 'STABLE' | 'LTS' | 'MAINTENANCE';
  release_date: string;
  status: string;
  status_zh: string;
  badge_color: string;
  talos_linux: string;
  containerd_version: string;
  roce_optimized: boolean;
  dra_version: string;
  description_en: string;
  description_zh: string;
  features_zh: string[];
  features_en: string[];
  recommended_for: string;
}

export const SUPPORTED_K8S_VERSIONS: SupportedK8sVersion[] = [
  {
    id: 'v1.36.0-dev',
    version: 'v1.36.0-dev',
    major_minor: 'v1.36',
    display_name: 'Kubernetes v1.36 (Bleeding-Edge / 2026 Q4)',
    display_name_zh: 'Kubernetes v1.36 (超前研发预览版 / 2026 Q4)',
    channel: 'PREVIEW',
    release_date: '2026-10-15',
    status: 'Bleeding Edge',
    status_zh: '超前尝鲜',
    badge_color: 'purple',
    talos_linux: 'v1.9.0-alpha',
    containerd_version: 'v2.1.0-beta.1',
    roce_optimized: true,
    dra_version: 'DRA v2 Native Multi-Tenant',
    description_en: 'Cutting-edge AI supercomputing kernel, native hardware RoCEv2 Direct fabric NUMA pinning, zero-overhead in-pod cgroup v2 tiering, and sub-millisecond pod startup.',
    description_zh: '前沿 AI 超算原生架构，深度支持 RoCEv2 Direct 织网 NUMA 感知、动态硬件资源分配 (DRA v2) 与低至微秒级的 Pod 瞬时初始化。',
    features_zh: [
      'DRA v2 原生多租户 GPU 切分与动态隔离',
      'RoCEv2 200Gbps 直通与网卡级 NUMA 亲和调度',
      '全新 Linux 6.12+ eBPF 零开销转发与加密隧道',
      '原生支持大模型推演容器零拷贝内存预热'
    ],
    features_en: [
      'DRA v2 Native Multi-tenant GPU partitioning & dynamic slicing',
      'RoCEv2 200Gbps Direct & NIC-level NUMA affinity scheduler',
      'Linux 6.12+ eBPF zero-overhead dataplane & TLS offload',
      'Zero-copy memory pre-warming for LLM inference containers'
    ],
    recommended_for: 'Next-Gen AI Labs, Multi-Pod H100/B200 Clusters, Autonomous Research'
  },
  {
    id: 'v1.35.0',
    version: 'v1.35.0',
    major_minor: 'v1.35',
    display_name: 'Kubernetes v1.35 (Production Bleeding Edge / 2026 Q2)',
    display_name_zh: 'Kubernetes v1.35 (最新生产级推荐 / 2026 Q2)',
    channel: 'LATEST',
    release_date: '2026-04-18',
    status: 'Production Ready',
    status_zh: '最新生产级',
    badge_color: 'emerald',
    talos_linux: 'v1.8.4',
    containerd_version: 'v2.0.2',
    roce_optimized: true,
    dra_version: 'DRA v2 GA',
    description_en: 'Production-hardened GPU Supernode release with Dynamic Resource Allocation GA, Topology-aware GPU scheduling, and Multi-Subnet Pod IPAM v2.',
    description_zh: '面向生产级智算中心的黄金推荐版本，Dynamic Resource Allocation GA，原生多拓扑 GPU 编排，支持跨机架无损 RoCEv2 互联。',
    features_zh: [
      'Dynamic Resource Allocation (DRA) 正式 GA',
      '拓扑感知 GPU 调度（NVLink 全互联优先对齐）',
      '多网卡 Multus v4.1 与 SR-IOV 硬件直通深度优化',
      'Kubelet 内存 QoS cgroup v2 精准降级保护'
    ],
    features_en: [
      'Dynamic Resource Allocation (DRA) officially GA',
      'Topology-aware GPU scheduling with NVLink full-mesh priority',
      'Deep optimization for Multus v4.1 & SR-IOV hardware passthrough',
      'Kubelet memory QoS cgroup v2 precision eviction guard'
    ],
    recommended_for: 'Production Enterprise GPU Clusters, Multi-Node Distributed Training'
  },
  {
    id: 'v1.34.1',
    version: 'v1.34.1',
    major_minor: 'v1.34',
    display_name: 'Kubernetes v1.34 (Enterprise Stable / 2025 Q4)',
    display_name_zh: 'Kubernetes v1.34 (企业稳定版 / 2025 Q4)',
    channel: 'STABLE',
    release_date: '2025-11-20',
    status: 'Enterprise Stable',
    status_zh: '企业稳定版',
    badge_color: 'cyan',
    talos_linux: 'v1.8.2',
    containerd_version: 'v2.0.0',
    roce_optimized: true,
    dra_version: 'In-Place GPU Resize GA',
    description_en: 'Rock-solid enterprise stability featuring In-Place Pod Resource & GPU Resize GA, Structured Authorization, and VolumeAttributesClass.',
    description_zh: '工业级稳健版本，正式支持 Pod 在线无重启热扩容 (In-Place Resize)、结构化 RBAC 授权与多租户存储规格动态适配。',
    features_zh: [
      'Pod 资源与 GPU 算力在线无重启热扩缩 (In-Place Resize)',
      '结构化鉴权策略引擎（Structured Authorization）',
      'mTLS 1.3 严格控制面双向握手防重放',
      '高密度节点挂载延迟降低 45%'
    ],
    features_en: [
      'In-Place Pod Resource & GPU compute resize without restart',
      'Structured Authorization policy engine for Zero-Trust',
      'mTLS 1.3 strict control plane bi-directional handshake',
      'High-density node mount latency reduced by 45%'
    ],
    recommended_for: 'Financial Cloud, Mission-Critical Enterprise Production'
  },
  {
    id: 'v1.33.2',
    version: 'v1.33.2',
    major_minor: 'v1.33',
    display_name: 'Kubernetes v1.33 (Production LTS / 2025 Q2)',
    display_name_zh: 'Kubernetes v1.33 (长期支持版 LTS / 2025 Q2)',
    channel: 'LTS',
    release_date: '2025-05-10',
    status: 'LTS',
    status_zh: '长期支持',
    badge_color: 'blue',
    talos_linux: 'v1.8.0',
    containerd_version: 'v1.7.20',
    roce_optimized: true,
    dra_version: 'DRA GA (Core)',
    description_en: 'Long Term Support foundation with Native Sidecar Containers GA, Kubelet RoCEv2 NUMA Pinning, and hardened KMS v2 encryption.',
    description_zh: '三年长期支持基准版本，原生 Sidecar 容器生命周期 GA，Kubelet 带外高性能 RoCEv2 内存锁死与 KMS v2 硬件级加密。',
    features_zh: [
      '原生 Sidecar 容器生命周期管理 GA',
      'Kubelet 节点网卡 NUMA 亲和锁死',
      'KMS v2 密钥轮换无缝在线升级',
      '跨地域集群控制面防网络抖动隔离'
    ],
    features_en: [
      'Native Sidecar container lifecycle management GA',
      'Kubelet NIC NUMA affinity pinning',
      'KMS v2 key rotation seamless online upgrade',
      'Cross-region control plane network-jitter isolation'
    ],
    recommended_for: 'Regulated Telecom, Healthcare, Government Private Cloud'
  },
  {
    id: 'v1.32.3',
    version: 'v1.32.3',
    major_minor: 'v1.32',
    display_name: 'Kubernetes v1.32 (Active Maintenance / 2024 Q4)',
    display_name_zh: 'Kubernetes v1.32 (活跃维护版 / 2024 Q4)',
    channel: 'MAINTENANCE',
    release_date: '2024-11-28',
    status: 'Maintenance',
    status_zh: '维护期',
    badge_color: 'slate',
    talos_linux: 'v1.7.6',
    containerd_version: 'v1.7.18',
    roce_optimized: false,
    dra_version: 'CDI GA',
    description_en: 'Container Device Interface (CDI) GA, enhanced swap memory QoS, and deterministic pod lifecycle sleep actions.',
    description_zh: 'Container Device Interface (CDI) GA，增强 Swap 内存 QoS 调优，确定性容器生命周期 Sleep 动作。',
    features_zh: [
      'Container Device Interface (CDI) GA',
      '增强型 Swap 内存 QoS 调优',
      'Pod 生命周期 Hook Sleep 动作'
    ],
    features_en: [
      'Container Device Interface (CDI) GA',
      'Enhanced node Swap memory QoS tuning',
      'Pod lifecycle Hook Sleep action'
    ],
    recommended_for: 'Existing K8s 1.32 Infrastructure Migrations'
  },
  {
    id: 'v1.31.4',
    version: 'v1.31.4',
    major_minor: 'v1.31',
    display_name: 'Kubernetes v1.31 (Current Fleet Baseline / 2024 Q3)',
    display_name_zh: 'Kubernetes v1.31 (当前存量基准 / 2024 Q3)',
    channel: 'MAINTENANCE',
    release_date: '2024-08-14',
    status: 'Baseline',
    status_zh: '当前基线',
    badge_color: 'amber',
    talos_linux: 'v1.7.0',
    containerd_version: 'v1.7.15',
    roce_optimized: false,
    dra_version: 'AppArmor GA',
    description_en: 'Current deployment baseline running across initial bare-metal cluster instances, with nftables kube-proxy and AppArmor GA.',
    description_zh: '当前存量裸金属初始安装的基线版本，集成 AppArmor GA 与 nftables 转发。',
    features_zh: [
      'AppArmor 字段原生一等公民支持',
      'Kube-proxy nftables 模式 GA',
      '持久卷在线弹性扩容'
    ],
    features_en: [
      'AppArmor fields native first-class citizen support',
      'Kube-proxy nftables mode GA',
      'PersistentVolume online elastic expansion'
    ],
    recommended_for: 'Baseline reference, backward compatibility testbeds'
  },
  {
    id: 'v1.30.8',
    version: 'v1.30.8',
    major_minor: 'v1.30',
    display_name: 'Kubernetes v1.30 (Legacy Extended Support)',
    display_name_zh: 'Kubernetes v1.30 (存量拓展支持)',
    channel: 'MAINTENANCE',
    release_date: '2024-04-17',
    status: 'Legacy',
    status_zh: '归档维护',
    badge_color: 'zinc',
    talos_linux: 'v1.6.4',
    containerd_version: 'v1.7.14',
    roce_optimized: false,
    dra_version: 'Structured Parameters (Alpha)',
    description_en: 'Legacy Kubernetes version for backward compatibility validation and older hardware firmware support.',
    description_zh: '归档支持版本，用于旧硬件带外固件的向后兼容与迁移验证。',
    features_zh: [
      'DRA 结构化参数初版测试',
      '节点内存 cgroup v2 换页调优'
    ],
    features_en: [
      'Initial structured parameters for DRA',
      'Node memory cgroup v2 swap tuning'
    ],
    recommended_for: 'Legacy systems deprecation, compatibility audits'
  }
];
