# Metal3 Kubernetes 版本升级指南

## 目标版本选择

仓库此前记录 Kubernetes **v1.37.4** 为 2026-12-16 观察到的候选版本。这只是有日期的候选值，不是实时最新版本声明，也不代表 v1.37.4 镜像已经构建、暂存或启动验证。每次发布前都必须重新发现上游稳定版本，并验证 Kubernetes/CAPI/Metal3 兼容矩阵。

不得将预发布版本作为生产默认值，也不得在构建脚本或 UI 默认值中硬编码补丁版本。

## 兼容性与统一 Release Lock

Kubernetes、CAPI core、kubeadm bootstrap/control-plane、clusterctl、CAPM3、IPAM、BMO 和 Ironic 必须作为兼容组合选择。Release Manager 是版本发现和候选计划的入口。命令和晋升政策见 [Metal3 Release 管理](metal3-release-management.md)。

唯一权威 Release Lock 必须驱动以下全部制品：

1. EPH Live OS：kubeadm、kubelet、kubectl、containerd/CRI、runc、CNI plugins、crictl、clusterctl。
2. Target 裸金属 OS：使用匹配的 Kubernetes/runtime 二进制。
3. KubeVirt Target Node OS：匹配的 Kubernetes/runtime 二进制，并具备 KVM Host 前置条件。
4. Kubernetes 控制面及附加组件 OCI 镜像。
5. CAPI/CAPM3/IPAM/BMO/Ironic manifests、CRD、Webhook、证书和本地 clusterctl 元数据。

镜像构建必须检查实际暂存的二进制版本，发现与 Lock 不一致立即失败。暂存前验证官方 SHA256 sidecar。Manifest 不能声明一个版本而镜像中实际包含另一个版本。

Provider 升级必须使用真实上游 Release Manifest 和兼容元数据。只修改旧 Provider YAML 中的镜像 tag 不算升级。

## 构建和验证顺序

1. 发现上游稳定版本。
2. 生成兼容候选并记录来源。
3. 暂存 Provider manifests 和二进制制品。
4. 校验 SHA256 和不可变 OCI digest。
5. 使用同一个 Lock 构建 EPH 和 Target OS。
6. 检查镜像内容，将每个二进制版本与 Lock 比对。
7. 执行离线安装、CRD/Webhook 检查、CAPI provisioning、BMH 生命周期和 Pivot/恢复测试。
8. 全部门禁通过后才允许晋升候选版本。

## 当前验收状态

**在提供证据前，硬件验收仍然阻塞。** Image Factory 模拟结果或元数据工作流成功，不代表已经生成可启动 ISO/QCOW2。

必需证据：
- UI/API/Lock/构建流程版本选择一致；
- EPH 和 Target 二进制版本一致；
- 已刷新真实上游 Provider manifests；
- OCI 镜像已镜像并按 digest 固定；
- 真实 ISO/QCOW2 构建、检查和启动测试；
- EPH Bootstrap、Ironic/BMO/CAPM3/BMH 生命周期、CAPI provisioning、EPH→Target Pivot、Target postflight 和恢复测试。

## Fleet 升级限制

Fleet 升级工作流曾描述为先升级控制面、再升级 Worker 的滚动升级。目前其 Handler 包含模拟行为。在真实执行路径完成并测试前，不得声称它已经调用真实 kubeadm、CAPI、Metal3、Ironic 或裸金属操作。
