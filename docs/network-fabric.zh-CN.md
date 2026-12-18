# Data Fabric 与网络总体设计（固定网络契约）

- 适用仓库：AI-Stack-Agent-GUI
- 设计基线：2026-12-18
- 状态：产品网络设计约束；代码实现状态以本文末尾的实现边界为准
- 配套英文文档：[Network Fabric](network-fabric.md)

本文是 Data Fabric、Spine-Leaf 交换网络、Kubernetes 网络及 MetalLB 负载均衡的统一设计说明。所有网络必须按用途隔离，不能因为 VLAN、VRF 或接口名称相似就把不同网络合并复用。

## 1. 总体网络分层

| 网络平面 | 主机/设备接口或承载 | 用途 | 是否允许复用 |
|---|---|---|---|
| 管理与控制面专网 | 主机 bond-control；交换机管理口/管理 VRF | 设备管理、Agent 控制通信、控制面 API、运维访问 | 不得与业务数据、DPDK、RoCE 或交换机 Fabric Underlay 混用 |
| 交换机 Fabric Underlay | Spine/Leaf/Border Leaf 之间的独立三层物理链路 | 交换机之间的路由邻接和 iBGP Underlay | 专用地址空间，不得复用任何现有网络 |
| 交换机 Loopback | 每台 Spine/Leaf/Border Leaf 的逻辑 Loopback | 稳定 Router ID 和 iBGP Loopback Peering | 专用地址空间，不得分配给节点、VIP 或业务服务 |
| 普通业务数据 | 主机 bond-data | 普通 OVS、外部业务数据和 DPDK Service 流量 | 不得与 bond-control、bond-dpdk、bond-roce 合并 |
| OVS-DPDK 数据 | 主机 bond-dpdk | DPDK 数据面、VFIO 设备绑定、HugePages/CPU 隔离 | 独占物理网卡，不得承载 Linux 管理 IP、默认路由或普通 OVS |
| RoCEv2 高速网络 | 主机 bond-roce | RDMA/RoCEv2 东西向高速通信 | 独占物理网卡，不得与普通业务或 DPDK 共用 |
| Kubernetes Pod/Service | Calico/CNI 与 Kubernetes Service CIDR | Pod、ClusterIP、集群内部服务通信 | 独立地址池，不得与物理 Underlay、Loopback、MetalLB 地址池重叠 |
| MetalLB LoadBalancer | MetalLB 地址池，经 FRR-K8s/Border Leaf 对外发布 | 对外暴露 Kubernetes LoadBalancer Service | 使用独立可路由地址池，不得从管理、Pod、Service、Fabric Underlay/Loopback、DPDK 或 RoCE 网段分配 |

管理控制面、交换机 Fabric、普通业务数据、DPDK、RoCE、Kubernetes Overlay 和 LoadBalancer 是不同的故障域和安全域。不得通过把它们放入同一 VLAN 或复用同一 CIDR 来简化部署。

## 2. 主机 Bond 与物理网卡绑定（固定契约）

以下接口名称是产品级约定，不是 UI 中可随意互换的标签：

| 功能 | 固定接口 | 绑定要求 |
|---|---|---|
| 管理控制面 | bond-control | 独立管理/控制面链路；不能被数据面接口替代 |
| 普通业务数据 / 普通 OVS | bond-data | 独立物理 NIC 组合；普通 OVS 只使用此接口 |
| OVS-DPDK | bond-dpdk | 独立物理 NIC 组合；用于 DPDK/VFIO |
| RoCEv2 | bond-roce | 独立物理 NIC 组合；使用 RDMA 能力和 mlx5 驱动 |

强制规则：

1. bond-control、bond-data、bond-dpdk、bond-roce 是四个不同的逻辑 Bond，底层物理 NIC/PCI BDF 不得重复。
2. external_data.interface 必须是 bond-data。
3. ovs_dpdk.interface 必须是 bond-dpdk。
4. ovs_dpdk.service_interface 必须是 bond-data。
5. roce_v2.interface 必须是 bond-roce。
6. 普通 OVS 走 bond-data，不要求启用 DPDK，也不得因为部署普通 OVS 而绑定 VFIO。
7. bond-dpdk 由 DPDK 数据面独占；不配置普通 Linux IP、默认网关或普通业务服务地址。
8. bond-roce 独立承载 RoCEv2/RDMA；按站点设计配置 MTU、PFC、ECN、GID 和 QoS，不得把 RoCE 流量回退到 bond-data。
9. 禁用 DPDK 时，ovs_dpdk 可关闭；不要求配置 DPDK Service 接口，但普通业务仍使用 bond-data。
10. NIC、PCI BDF、Bond 和 Fabric plane 必须做唯一性校验；发现重复绑定时拒绝生成部署计划。

## 3. Spine-Leaf / Border Leaf Fabric 固定地址规划

### 3.1 产品保留地址空间

| 用途 | 固定 CIDR | 地址分配 | 修改权限 |
|---|---|---|---|
| Switch Underlay | 10.254.0.0/16 | Spine-Leaf、Spine-Border Leaf 等每条三层点到点链路使用一个 /31 | 产品固定，不允许 UI 修改 |
| Switch Loopback | 10.255.0.0/16 | 每台交换机分配唯一 /32 | 产品固定，不允许 UI 修改 |

以上两个网段专门保留给交换机 Fabric。它们不能被分配给现有管理网络、bond-control、Kubernetes Node/Pod/Service、Calico、MetalLB、普通业务、DPDK、RoCE、存储网络或任何租户网络。不得通过自动回退或静默改号解决地址冲突；冲突必须阻断部署并给出明确错误。

### 3.2 地址分配规则

- Underlay 每条物理三层链路必须使用 /31 点到点地址，不允许多个链路共用同一个 /31。
- Underlay 地址分配必须由 Fabric IPAM 统一管理；对端设备、链路两端接口和 /31 必须形成唯一映射。
- Loopback 每台交换机必须分配唯一 /32；该地址作为稳定 Router ID 和 iBGP Peer 地址。
- iBGP 邻居必须使用对端 Loopback /32，不能使用 Underlay 物理接口地址作为长期 Peer 地址。
- 设备删除或拓扑变更不能导致地址静默重新分配；地址释放必须有审计记录和显式确认。
- 创建拓扑前必须校验 CIDR 冲突、地址重复、链路端点重复、设备角色和 ASN 关系。

### 3.3 iBGP 拓扑和路由反射

- Spine 是 iBGP Route Reflector。
- Leaf 和 Border Leaf 是 Route Reflector Client。
- Spine 与 Leaf/Border Leaf 的 Underlay 物理链路承载 IP 可达性；iBGP Peer 使用 Loopback 地址。
- 每台设备配置唯一 Router ID、ASN/角色和 Loopback。
- 多 Spine 场景必须定义 RR 冗余和客户端到 RR 的完整邻接矩阵；不能因为存在两台 Spine 就默认冗余已经成立。
- BGP Group/Peer、邻居策略、Prefix List、Route Map、最大前缀数、BFD 和会话状态都必须纳入配置模型和部署前校验。

## 4. 路由域隔离

以下路由域必须分别管理 ASN、Router ID、Peer、Prefix Policy 和地址池，不能把一个域的 Peer 或策略复制到另一个域：

1. Switch Fabric iBGP：Spine/Leaf/Border Leaf，使用专用 Underlay 与 Loopback 地址空间。
2. Calico iBGP：Kubernetes 节点路由域；控制平面节点和 Worker 的参与关系由 Calico 配置定义。
3. Workload eBGP：MetalLB/FRR-K8s Worker 与 Border Leaf 之间的业务路由发布域。
4. Customer/DC Edge eBGP：仅在 Border Leaf 与外部 DC/客户边界之间建立。
5. Tenant/CNI Routing：Pod、租户网络及其策略域。

跨域路由必须通过明确的边界设备和 Prefix Policy；默认不导入、不重分发。ASN 冲突、错误的 Peer 角色、未经批准的路由重分发和超出前缀白名单的路由必须 fail closed。

## 5. Kubernetes、Calico 与 MetalLB

### 5.1 Kubernetes / Calico

- Kubernetes Node 地址使用站点分配的节点网络，不得使用 Switch Underlay 或 Loopback 地址池。
- Pod CIDR、Service CIDR、Node CIDR 和 Calico BGP 地址必须分开建模并做重叠校验。
- Calico iBGP 是独立路由域，不得与交换机 Fabric iBGP 混成同一个 BGP Group。
- Calico 的 ASN、Node-to-Node Mesh/Route Reflector 模式、Peer、Prefix 和节点角色必须由集群网络配置统一管理。
- CNI/Pod 路由不能意外占用 MetalLB LoadBalancer 地址池。

### 5.2 MetalLB LoadBalancer 与 FRR-K8s

- MetalLB 是 Kubernetes Service 的 LoadBalancer 地址分配与发布组件，不是交换机 Fabric Underlay，也不是 Calico Pod 地址池。
- MetalLB IPAddressPool 必须来自站点明确预留、可由 Border Leaf 到达的独立业务 VIP 地址段。
- MetalLB 地址池不得使用 10.254.0.0/16 或 10.255.0.0/16，也不得与管理、Node、Pod、Service、DPDK、RoCE、存储或租户网段重叠。
- BGP 模式下由 FRR-K8s/MetalLB 向指定 Border Leaf 发布获准的 VIP 前缀；Peer、ASN、源地址、Allowed Prefixes、Community、Local Preference 和最大前缀数均需显式配置。
- 只允许发布来自 MetalLB 地址池的 VIP 前缀；禁止将 Pod CIDR、Node CIDR、Service CIDR 或默认路由意外发布到外部 Fabric。
- L2 Advertisement 与 BGP Advertisement 必须作为明确的发布模式选择，不能在未配置时自动混用。
- VIP 地址池 CIDR、网关和 VLAN 由站点 LLD 提供；在没有经过批准的站点地址规划前，不得写入虚构的固定 CIDR。

## 6. GUI 管理要求（参考 Extreme EFA / XCO 的管理模型）

Data Fabric GUI 不应只是静态拓扑图或 YAML 编辑器。它必须提供可审计、可验证的 Fabric 生命周期管理：

**UI 职责边界：**

- Spine–Leaf Switch Fabric、Fabric iBGP、Calico iBGP、Workload eBGP、Customer/DC Edge eBGP 及 MetalLB BGP 发布统一放在独立的「Network Fabric Management Center」中；不得在 Metal3 双网络 / Multi-CNI 页面重复嵌入 Switch Fabric 管理面板。
- Metal3 Site Network LLD 只负责主机网络平面参数。采用单一紧凑矩阵展示 BMC OOB、PXE Provisioning、K8s Init、普通业务数据、OVS-DPDK、RoCEv2、Ceph External、Ceph Init。
- 普通业务、OVS-DPDK、RoCEv2 是三个独立数据平面，必须分别配置 NIC 与 PCI BDF；它们在 Site LLD 中各占一行，不再提供第二套独立的重复编辑面板。
- OVS-DPDK 作为独立 L2 平面，不配置 Linux CIDR/Gateway；其 Kubernetes Service 流量固定使用 bond-data。普通业务走 kernel netdevice，RoCEv2 使用独立 RDMA NIC。
- 同一物理 NIC 或 PCI BDF 只能归属一个平面；前端即时提示，后端保存和部署前再次强校验。



- Fabric Inventory：Site、Fabric、Spine、Leaf、Border Leaf、设备型号、管理地址、角色、ASN、Router ID、软件版本和健康状态。
- Topology：Spine-Leaf 物理连接图、Underlay /31、Loopback /32、链路状态、速率、MTU 和邻居发现结果。
- BGP Groups：按 Fabric/路由域创建和管理 Group，配置 ASN、Peer 类型、RR/Client 角色、定时器、BFD、认证引用和策略模板。
- BGP Peers：按设备查看 Peer 地址、Remote ASN、状态、收发前缀、Last Error、BFD 状态和配置漂移。
- Policy：Prefix List、Route Map、Community、Import/Export Policy、最大前缀数和变更差异预览。
- Address Management：Underlay /31 和 Loopback /32 固定地址池分配、占用查询、冲突检测和审计。
- Configuration Preview：下发前展示每台设备的完整配置、Diff、影响范围、校验结果和 Plan Hash。
- Deployment：支持审批、分批下发、并发控制、超时、幂等、重试、设备回读验证和失败停止。
- Day-2 Operations：配置漂移检测、Peer flap、链路异常、前缀异常、设备健康、审计和回滚。
- Load Balancer：管理 MetalLB Address Pool、Advertisement、FRR-K8s Peer 和 Border Leaf 发布状态；提供 VIP 到 Service 的映射及路由可达性检查。

所有写操作必须经过 RBAC、审计和 Plan Hash 确认。配置生成成功不能显示为设备下发成功；必须有设备执行结果和回读证据。

## 7. API 与执行闭环

统一 API 至少需要覆盖：

- Fabric/Device/Link/Topology 的 CRUD 和拓扑校验。
- Address Pool、Underlay Link Allocation、Loopback Allocation。
- BGP Group、BGP Peer、Prefix List、Route Map 和 Policy。
- Config Render、Diff、Plan Hash、Approve、Deploy、Verify、Rollback。
- MetalLB IPAddressPool、L2/BGP Advertisement、FRR-K8s Peer 和发布状态。
- 设备凭据引用只能关联服务端 Secret Vault；API 和 UI 不得回传明文凭据。

执行闭环必须按以下阶段持久化状态：

1. Inventory/Topology Validation。
2. Address Allocation Validation。
3. BGP/Policy Validation。
4. Render Config + Config Diff + Plan Hash。
5. Approval。
6. Device Apply（SSH/NETCONF/API Adapter）。
7. Device Read-back（running config、BGP summary、interface/link state）。
8. Postflight（邻居、路由、前缀、VIP 可达性）。
9. Commit Success 或进入 Rollback。

每台设备的任务状态独立持久化；部分成功不能伪装为全局成功。设备执行器不可用时必须返回明确的 NOT_IMPLEMENTED/EXECUTOR_UNAVAILABLE 状态。

## 8. 地址规划中尚未指定的站点参数

以下 CIDR/参数不能从产品固定地址推断，必须由 Site LLD 或管理员提供并通过冲突校验：

- bond-control 管理/控制面 IPv4/IPv6 子网、网关、VLAN、MTU。
- bond-data 业务网段、VLAN、网关、MTU。
- Kubernetes Node、Pod、Service CIDR 及 Calico ASN/Peer 规划。
- MetalLB LoadBalancer VIP 地址池和 Border Leaf 对等参数。
- RoCEv2 VLAN、PFC/ECN、MTU、GID 和 QoS。
- DPDK 设备 PCI BDF、NUMA、HugePages、CPU Core 与应用数据面地址规划（如应用确实需要）。

站点参数必须与产品保留的 Switch Underlay/Loopback 地址空间做全量冲突检测。不得为了让校验通过而自动更换产品固定网段。

## 9. 当前代码实现边界（不得虚报）

当前仓库已有网络规划/校验、Go Fabric routing/deployment 代码、Python Agent 网络契约以及 Switch Fabric GUI 组件。当前文档和代码仍明确存在以下差距：

- Switch 配置可渲染并生成任务，但真实 SSH/NETCONF 下发和设备 running-config 回读尚未形成完整生产闭环。
- Calico 执行适配器存在，但已有测试使用 Fake Runner；不能据此宣称真实集群已完成协调。
- Workload eBGP/MetalLB 在 Worker 到 Border Leaf 的真实下发与回读仍需完成。
- BGP Group/Peer、策略、配置 Diff、设备状态与拓扑 GUI 需要逐项核实是否已接通真实 API，不能仅凭页面存在视为完成。
- 尚无真实交换机或物理网络硬件端到端验收证据。

本设计是目标契约；功能状态以当前实现状态文档、测试结果和设备侧证据为准。
