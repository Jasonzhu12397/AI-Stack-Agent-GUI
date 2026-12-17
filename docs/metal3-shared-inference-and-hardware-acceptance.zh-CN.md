# Metal3 共享模型推理与硬件验收契约

## 架构决策

EPH-Agent 和 Target-Agent 是基础设施执行 Worker，不是独立模型客户端。所有模型推理由共享 Control Plane 负责：

- Control Plane 管理 Provider 路由、Provider API Key、模型凭据、Token 预算、重试、推理策略和审计记录。
- Agent 向 Control Plane 提交观测、证据和任务结果。
- Control Plane 返回经过 Schema 校验、带明确能力和前置条件的类型化指令。
- Agent 只能执行其注册身份和当前有效 Lease 授权的任务。
- Agent 绝不能直接调用模型提供商，也不能获得 Provider API Key/Token。

### Agent 仍需要的凭据

“Agent 不需要模型 API Key”不代表 Agent 可以匿名运行。

| 凭据 | 存放位置 | 用途 |
|---|---|---|
| 模型 Provider API Key | 仅 Control Plane Secret Store | 调用模型提供商 |
| Agent mTLS 证书/私钥 | 每个 EPH/Target Worker | 向 Control Plane 认证 |
| 短期 Work Lease | 当前任务运行时 | 授权 Claim/Renewal/Result |
| Kubernetes ServiceAccount Token | Target Agent Pod 投射挂载 | 受限 Kubernetes API 访问，不用于推理 |
| BMC/Ironic/Registry 凭据 | Secret Manager 或受限运行时挂载 | 仅用于基础设施操作 |

主要传输通过 HTTPS 的 `AGENT_CONTROL_URL`，并使用 `AGENT_TLS_CA_FILE`、`AGENT_TLS_CERT_FILE`、`AGENT_TLS_KEY_FILE`。Python Agent Transport 不得要求模型 Provider API Key。

## Metal3 与 Omni 相互独立

Omni 是可选的独立部署集成，不是 Metal3 的前置条件，也不实现 Metal3 生命周期。

Metal3 目标流程：

1. EPH 从 RAM-backed OS 启动，并 Bootstrap 单节点 Kubernetes 控制面。
2. 根据选定 Release Lock 准备本地离线 clusterctl 仓库。
3. 配置共享 Agent Control Endpoint，验证 EPH/Target mTLS 身份和源 kubeconfig。
4. 安装 CAPI、kubeadm bootstrap/control-plane、CAPM3、IPAM、Ironic、BMO，并等待 Controller 和 CRD Ready。
5. 所有前置条件健康后才启动 Agent。
6. EPH-Agent 盘点/准备 BMH；CAPI/CAPM3 使用预制 Target OS 创建 Target 控制面和 Worker。
7. Target-Agent 获取 CAPI 生成的 Target kubeconfig Secret，并执行受保护的 `clusterctl move`。
8. 验证 Cluster/Metal3Machine/BMH/Node 身份连续性，协调资源所有权，执行 Target postflight；全部 Target 门禁通过后才能清理 EPH。

仅应用 Manifest 不代表部署成功。必须验证 Controller、Agent、Target 控制面/Worker Ready 和 Pivot 后身份检查。

## Agent Bootstrap Secret 契约

Preflight 必须在缺少必需 Secret 时 fail closed，且不得打印 Secret 内容。

| Namespace/Secret | 必需 Key |
|---|---|
| `metal3-system/eph-agent-identity` | `agent_id`、`installation_id` |
| `metal3-system/eph-agent-mtls` | `ca.crt`、`tls.crt`、`tls.key` |
| `metal3-system/eph-agent-kubeconfig` | `eph-admin.conf` |
| `capi-system/target-agent-identity` | `agent_id`、`installation_id`、`cluster_id` |
| `capi-system/target-agent-mtls` | `ca.crt`、`tls.crt`、`tls.key` |
| `capi-system/target-agent-source-kubeconfig` | `eph-admin.conf` |

Target kubeconfig 不是 EPH source kubeconfig。Pivot 时，Target-Agent 从 Cluster Namespace 中读取 CAPI 生成的 `<cluster-name>-kubeconfig` Secret，标准 Data Key 为 `value`。文件必须以 `0600` 权限写入内存临时文件系统。Secret 缺失或无效时必须阻止 Pivot，不能回退到 EPH in-cluster 凭据。

共享推理只允许使用 HTTPS/mTLS 的 `AGENT_CONTROL_URL`。Agent Secret 或 Pod Manifest 中不得加入 Provider Key、模型 Token 或 Provider 环境变量。

## 运行时契约

1. Control Plane 创建部署工作流并调用推理网关。
2. 推理网关使用 Control Plane 凭据选择模型。
3. Control Plane 将计划转换为类型化 EPH/Target 任务，明确能力、前置条件、截止时间和审批要求。
4. EPH-Agent 认证、领取任务、验证 Lease/Capability、执行并报告证据。
5. Control Plane 评估 EPH 证据并安排下一阶段。
6. Target-Agent 使用独立身份认证，执行获授权的 CAPI/Metal3/网络/NTP/存储/KubeVirt 操作。
7. Control Plane 接受独立 postflight 证据后才能标记完成。
8. 重试、回滚、Lease 过期、Leader 变化和交接必须持久化且幂等。

Control Plane 推理不可用时，Agent 不得回退到本地模型推理。应停止领取新任务、保留 Checkpoint，并在可行时报告连接故障。

## 仓库审查说明

当前尚未达到硬件验收。Python mTLS Agent Transport 和相关 Manifest 是目标活动路径；旧 Go Agent/bearer enrollment 路径不得作为活动部署 Agent 打包。安装器就绪检查、Secret Preflight 和 Target kubeconfig 边界测试是重要保护，但不能证明 CAPI provisioning、BMH 生命周期、Pivot、OS 启动或物理验收已经完成。历史审查项是否仍存在，必须以当前代码和 CI 重新确认。

## 强制验收门禁

| 门禁 | 必需证据 |
|---|---|
| 共享推理 | Agent 镜像不含 Provider Secret；Control Plane 推理与任务记录可关联 |
| Agent 身份 | 唯一身份、集群/角色绑定、证书轮换与吊销 |
| 任务协议 | Claim、Lease Renewal、Cancel、Checkpoint、防重放、超时、重复投递和幂等结果测试 |
| EPH Bootstrap | 可启动 Live ISO、RAM-root、预装 kubeadm/kubelet/containerd/CNI、控制面健康 |
| Metal3 控制栈 | Ironic、BMO、CAPM3、IPAM、CRD、Webhook、证书、镜像服务和 BMH reconcile |
| BMH 生命周期 | Discovery、Inspection、Cleaning、镜像部署、Provisioning、Deprovisioning 和恢复 |
| CAPI 生命周期 | Target 创建、控制面/Worker Ready 和版本偏差验证 |
| Pivot | 备份、clusterctl move、资源盘点、所有权转移、EPH 清理和回滚 |
| Target 操作 | NTP、Multus、OVS/Kube-OVN、SR-IOV/DPDK、存储和 KubeVirt Ready |
| Image Factory | 真实 ISO/QCOW2、校验和、SBOM、签名/来源证明和启动测试 |
| 恢复 | 断电、BMC 超时、Registry 故障、部分 Pivot、API 故障、Lease 过期和 Worker 替换 |
| 硬件 | 先 Sushy-tools E2E，再至少一台真实 BMC 裸金属服务器，并保留证据 |

## 版本政策

EPH、Target 裸金属和 KubeVirt Target Node 镜像必须来自唯一权威 Release Lock。Lock 固定 Kubernetes 二进制/runtime、CAPI、CAPM3、IPAM、BMO、Ironic 和所有 OCI digest。只修改版本字符串或 UI 默认值不算升级。Lock、Manifest、镜像、校验和、OS 构建及启动/集成证据全部一致前，流程必须保持 PARTIAL / SIMULATION。

## 三个独立数据网络平面与主机侧收敛

Metal3 目标节点的数据网络必须明确拆成三组独立物理网卡绑定，不能把它们合并为一个 external_data：

| 平面 | LLD 标识 | PCI 驱动 | 责任 |
| --- | --- | --- | --- |
| 普通业务数据 | external_data | Linux kernel netdevice | 普通 Pod/业务 IP 流量 |
| OVS-DPDK | ovs_dpdk | vfio-pci | OVS userspace DPDK 转发 |
| RoCEv2 高速专网 | roce_v2 | mlx5_core | RDMA/RoCEv2、PFC、ECN |

三组平面必须分别提供 NIC 名称和 PCI BDF，接口和 BDF 必须一一对应，禁止跨平面重复分配。任何数据平面都不能承载节点默认管理路由。DPDK 设备必须没有 IP 地址，并通过 IOMMU group 隔离校验；若 IOMMU group 同时包含未分配设备，禁止绑定 vfio-pci。

Target Agent 新增 host reconcile action：
- `target.network.host.reconcile` 默认只执行只读计划。
- 执行 DPDK 驱动切换必须提供变更审批编号；先确认管理路由、IP 地址、IOMMU group 和原驱动，再将接口置 DOWN、绑定 vfio-pci，并在失败时恢复原驱动和原链路状态。
- OVS-DPDK 校验 bridge 的 `datapath_type=netdev`、DPDK 初始化状态、DPDK PCI devargs、PMD CPU mask，以及 NIC 所在 NUMA 节点的 1G HugePages 和 CPU locality。
- RoCEv2 校验 mlx5_core、RDMA link ACTIVE、指定 GID 和主机 PFC priority。交换机侧 ECN/PFC 仍必须有独立的交换机验收证据；主机侧检查不能替代交换机配置证明。

目标节点 OS 需要预装 Open vSwitch、DPDK、RDMA 工具和 vfio-pci 内核模块。Target Agent DaemonSet 需要访问宿主机 `/sys`、`/lib/modules` 和 `/run/openvswitch`，并具备受限的主机网络操作权限。若 OVS 服务、工具、NUMA/IOMMU 证据或交换机 QoS 证据缺失，部署门禁必须保持未就绪。

当前代码提供 reconciler 和自动化测试；这不代表已经在真实网卡、交换机或物理节点上完成验收。`deployment_gate_ready` 只有在 OVS-DPDK、RoCEv2 和交换机侧 QoS 证据全部通过后才能置为 true。

### Target Agent 实际调度配置

Express API 通过 Go Agent Control 下发主机网络任务。部署时必须在服务端配置 `AGENT_CONTROL_API_URL`（Go API 根 URL）和 `AGENT_CONTROL_PLATFORM_KEY`；密钥只允许存在于服务端环境，不得写入浏览器配置。UI 的 Plan/Execute 分别创建只读或变更命令，执行结果通过 deployment ID 查询。Execute 还要求 `HOST_MANAGE` 权限、显式确认和变更编号。

Target Agent 镜像必须包含 `iproute2`、`pciutils`、`kmod`、`rdma-core`、`ethtool` 和 OVS 客户端工具；DaemonSet 将宿主机 `/sys`、`/lib/modules`、`/run/openvswitch` 挂载给 Target Agent。宿主机 OS 必须启动 Open vSwitch 服务。缺少 Go Agent Control URL/密钥、主机挂载或 OVSDB socket 时，任务必须失败关闭，不能回退为本地模拟。

使用 Docker Compose 时，将 `.env.example` 复制为 `.env` 并设置 `AGENT_CONTROL_PLATFORM_KEY`，然后运行 `docker compose --profile go up -d agent-studio-backend agent-studio-go-backend`。Compose 会将 Express 的 `AGENT_CONTROL_API_URL` 指向 Go 服务容器。

Target OS 还必须启用 `dev-hugepages.mount`（1GiB hugetlbfs），并让 `openvswitch-switch.service` 在该挂载之后启动；仅分配 sysfs HugePages 数量而没有 hugetlbfs 挂载，不视为 OVS-DPDK 就绪。

DPDK 还要求 BIOS/UEFI 启用 Intel VT-d 或 AMD-Vi，并在启动参数中启用对应 IOMMU（Intel 使用 `intel_iommu=on iommu=pt`，AMD 使用 `amd_iommu=on iommu=pt`）。Target Agent 会检查 `/sys/kernel/iommu_groups`；未启用 IOMMU 或 group 包含未分配设备时，拒绝 vfio-pci 绑定。

`AGENT_CONTROL_PLATFORM_KEY` 必须使用强随机值（例如 `openssl rand -hex 32`）并同时配置到 Express 与 Go 服务；Go Agent Control 在密钥未配置时会返回 HTTP 503，不能以空密钥开放平台命令接口。

当 `ovs_dpdk.restart_required=true` 时，当前 reconciler 会保持部署门禁关闭，不会擅自重启生产 OVS 服务。变更窗口内由授权运维执行并复核：
```bash
sudo systemctl restart openvswitch-switch
sudo ovs-vsctl get Open_vSwitch . dpdk_initialized
sudo ovs-vsctl get Bridge <bridge-name> datapath_type
sudo ovs-vsctl list-ports <bridge-name>
findmnt /dev/hugepages
grep -E 'HugePages|Hugepagesize' /proc/meminfo
rdma link show
dcb pfc show dev <roce-interface>
```
完成后重新执行只读 Plan；只有 OVS-DPDK、RoCEv2 和交换机侧 QoS 证据齐全，部署门禁才可能放行。

Target OS 的真实 rootfs 构建阶段需要通过 `TARGET_OS_BUILD_NETWORK=default` 或 `host` 下载并安装 Ubuntu apt 包；生成的 OCI image tar 可在断网环境导入和部署。当前尚未实现完全隔离构建所需的本地 apt mirror/`.deb` 依赖仓库，因此不能把“离线部署产物”误称为“完全断网构建”。

GitHub Actions 的 Offline OS Image Factory 在 push/PR 时只验证 staging，不会生成真实 Target OS 磁盘镜像或发布公开 Release。只有手动运行 workflow 并显式设置 `execute_real_disk_build=true` 才会构建真实 rootfs；`publish_release` 默认关闭，只有在真实构建完成并验收后才可显式开启。

OVS-DPDK 物理 PF 由 Host Network Reconciler 通过宿主机 PCI/sysfs 绑定到 `vfio-pci`，不得误生成 `SriovNetworkNodePolicy`；SR-IOV NodePolicy 只处理 `sriov` 角色，避免 SR-IOV Operator 与 OVS-DPDK Host Reconciler 双重争用同一块网卡。

### RoCEv2 交换机侧 QoS 签名证明

Target Agent 不会仅凭主机 NIC 上的 PFC 状态就宣称 RoCEv2 无损网络已就绪。它还要求交换机控制器提供短时有效的 HMAC-SHA256 attestation。先在 \`capi-system\` 命名空间创建共享密钥（同一密钥必须安全配置到交换机控制器）：

\`\`\`bash
kubectl -n capi-system create secret generic target-network-secrets \\
  --from-literal=roce-switch-qos-attestation-hmac-key="$(openssl rand -hex 32)"
\`\`\`

Target Agent DaemonSet 从该 Secret 读取 \`ROCE_SWITCH_QOS_ATTESTATION_HMAC_KEY\`。UI 的 Switch QoS Attestation 输入框接受交换机控制器签名的 JSON，API 原样转发，Target Agent 在本机验证。Attestation 必须包含 \`schema_version=1\`、\`fabric=roce-v2\`、排序后的 \`interfaces\`、\`pfc_enabled=true\`、与 LLD 一致的 \`pfc_priority\`、\`ecn_enabled=true\`、\`switch_id\`、带时区的 \`verified_at\`/\`expires_at\` 和 64 位小写十六进制 \`signature\`。签名是对除 \`signature\` 外所有字段按 JSON key 排序、无空格序列化后计算的 HMAC-SHA256。有效期不得超过 24 小时。缺失密钥、签名错误、接口/优先级不匹配或过期都会保持部署门禁关闭；不要在仓库中提交共享密钥。

## Target 主机网络执行保护

离线 Python Target Agent 在其已启用 privileged 的 DaemonSet 中以 UID 0 运行，因为 PCI 驱动绑定需要写入宿主机 sysfs。DaemonSet 挂载宿主机 `/sys`、`/lib/modules` 和 `/run/openvswitch`。这是高权限组件，必须严格限制 ServiceAccount、mTLS 身份、命令 Lease、节点调度范围和网络策略。

`target.network.host.reconcile` 默认只执行只读检查。只有同时满足以下条件才允许修改宿主机：

- 命令明确设置 `execution_mode: execute`。
- Target Agent 进程 UID 为 0。
- 部署 ConfigMap 显式设置 `TARGET_HOST_NETWORK_MUTATIONS_ENABLED=true`（默认关闭）。
- 命令携带由 Control Plane 工作流接受的非空 `change_approval_id`。
- 整个执行期间当前命令 Lease 持续有效。

主机命令 Runner 不调用 Shell，只允许 Reconciler 所需的指定 `ip link`、`modprobe vfio-pci`、`ovs-vsctl`、`rdma link show` 和 `dcb pfc show` 操作。未知命令和任意 Shell 字符串一律拒绝。驱动绑定和 OVS 修改会被记录为副作用；操作失败时会尝试恢复原 PCI 驱动和网卡链路状态。

RoCE 的交换机侧 QoS 门禁独立于主机检查。可在 `capi-system` Namespace 创建可选 Secret `target-agent-network-attestation`，其中 Key 为 `hmac_key`，值至少 32 字节随机数据，用于注入 `ROCE_SWITCH_QOS_ATTESTATION_HMAC_KEY`。同一 Key 必须通过各自的 Secret Store 同时提供给可信 Control Plane/网络自动化签名端和 Target Agent Secret；严禁通过任务 Payload 传输。Secret 或 Key 缺失时，交换机 QoS 证据保持未验证，`deployment_gate_ready` 必须为 false。

Control Plane 必须传入 `switch_qos_attestation`，包含签名字段：`schema_version`（1）、`fabric`（`roce-v2`）、排序后的 `interfaces`、排序后的 `pci_addresses`、将接口映射到物理交换机端口的 `switch_ports`、`pfc_enabled`（`true`）、`pfc_priority`、`ecn_enabled`（`true`）、`switch_id`、`verified_at` 和 `expires_at`。`signature` 是对除 `signature` 外全部字段进行规范化 UTF-8 JSON（Key 排序，分隔符 `(",", ":")`）后计算的 HMAC-SHA256 小写十六进制值。证明必须在有效期内，且从验证时间到过期时间不能超过 24 小时。HMAC Key 不能放进任务 Payload 或 Git。

对于 OVS-DPDK，LLD 中的 VLAN ID 会作为 OVS Port 的 `tag` 应用，MTU 会作为 DPDK Interface 的 `mtu_request` 应用。DPDK PF 不会被渲染为 Linux/nmstate L3 接口，因此该平面的 CIDR 和 Gateway 字段在 UI 中禁用；普通业务数据平面和 RoCEv2 则继续使用各自独立网卡上的内核 L3 接口。

Execute 成功本身不代表部署验收通过。部署门禁还要求普通业务网卡和 RoCE 网卡均为 UP 且 MTU 匹配、DPDK 驱动切换已完成、OVS-DPDK 已初始化并通过检查，以及交换机侧 PFC/ECN 签名证据有效。真实交换机行为和吞吐量仍需通过硬件验收。