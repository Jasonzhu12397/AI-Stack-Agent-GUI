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
