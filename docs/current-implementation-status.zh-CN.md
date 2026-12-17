# 当前实现状态与验收差距

更新时间：2026-12-17  
仓库：`Jasonzhu12397/AI-Stack-Agent-GUI`  
分支：`main`

本文仅描述本 GUI 仓库，不描述独立的 Rust 主产品仓库。

## 状态定义

- **已实现（IMPLEMENTED）**：代码存在，不代表生产可用。
- **单元测试通过（UNIT TESTED）**：相关自动化测试在指定环境通过。
- **模拟（SIMULATED）**：使用模拟适配器或模拟状态，不是真实基础设施操作。
- **部分实现（PARTIAL）**：部分模块存在，但端到端闭环不完整。
- **未验证（NOT VERIFIED）**：尚无所需验证证据。
- **硬件验收阻塞（HARDWARE BLOCKED）**：尚未完成真实硬件验收。

## 当前运行基线

| 组件 | 当前实现 | 状态说明 |
|---|---|---|
| Web 控制台 | React、TypeScript、Vite | 以当前前端 CI 验证 |
| Web 应用/API | TypeScript/Express，入口 `server.ts` | 当前应用原型运行路径，不是 Rust 服务 |
| Metal3 服务 | `backend-go/` 下 Go 服务 | 独立服务，按提交验证 Go 构建和测试 |
| EPH-Agent | `apps/eph_agent/` Python | 模块存在；真实启动与 Bootstrap 尚未硬件验收 |
| Target-Agent | `apps/target_agent/` Python | 模块存在；完整 Pivot 和 Worker 验收未完成 |
| Agent Transport | `packages/agent_transport/` Python | mTLS、任务与 Lease 代码存在；分布式竞态和恢复仍需验证 |
| 离线镜像工厂 | Shell/Python 与镜像工作流 | 存在模拟/元数据路径；必须提供真实镜像和启动证据 |
| Rust 后端 | 非本仓库当前运行时 | 属于独立主产品目标架构 |
| Django | 已废弃 | 禁止重新引入 |

## 已知差距与关闭条件

1. 离线镜像 CI 通过不等于真实磁盘镜像构建成功。必须记录执行模式、镜像文件、校验和及启动证据。
2. Release Manager 选定的 CAPI/CAPM3/IPAM/BMO/Ironic 版本必须一致传递到 API、UI、Provider manifests、OCI digest、二进制校验和及 Image Factory。
3. UI 与 Go Release Planner 的 CAPI 字段映射必须一致，并通过 API 级测试验证用户选择的版本确实进入最终计划。
4. 只有所有制品和验证门禁通过后才能激活 Release Lock；Candidate 与 Active lock 不得和 Image Center/部署实际消费的 lock 分离。
5. Release Manager 测试必须在 CI 中加载真实仓库 catalog；路径错误不得通过 Skip 隐藏。
6. 异步集群部署应返回脱离后台 goroutine 的状态快照，并同步状态更新；增加 race 检测测试。
7. Python Agent package/contracts CI 与前端 typecheck/test/build 的失败必须阻断发布，直到最新工作流明确通过。
8. Release Lock 中任何未解析或占位 digest 都不能作为真实制品验证。必须核验上游 SHA256 和本地实际制品。
9. KVM/KubeVirt 就绪需验证 Host 内核模块、CPU 虚拟化能力、`/dev/kvm` 和节点 Ready 条件；Guest 的 `qemu-guest-agent` 不代表 Host 支持 KVM。
10. EPH→Target 必须验证完整顺序：Bootstrap、Pivot、BMH ownership reconcile、Worker provisioning、Target postflight，最后才清理 EPH；每个阶段都要覆盖重试、回滚和失败恢复。
11. Agent 任务协议需要覆盖重复领取、Lease 过期 fencing、取消、幂等结果提交、进程重启和 Agent capability/version 校验。
12. Ironic 生产连接必须启用证书校验和明确的 CA 信任策略；生产环境不能默认接受 HTTP。

以上是审查发现与验收要求。后续提交可能已经修复部分项目，更新状态前必须重新检查当前代码和 CI，不得把历史问题直接当成当前事实。

## Metal3 端到端验收门禁

| 门禁 | 必需证据 | 当前状态 |
|---|---|---|
| 共享模型推理 | EPH/Target 通过 HTTPS/mTLS 调用控制面推理；Agent Secret/镜像不含 Provider API Key | 部分实现，需追踪并测试完整调用链 |
| Agent 身份 | EPH/Target 独立身份、集群绑定、证书轮换与吊销 | 未完全验证 |
| 任务协议 | Claim、Lease renewal、Cancel、Checkpoint、防重放、幂等结果和恢复测试 | 部分实现 |
| EPH Bootstrap | 可启动 Live ISO、RAM-root、预装 kubeadm/kubelet/containerd/CNI、控制面健康 | 未通过硬件验证 |
| Metal3 控制栈 | Ironic、BMO、CAPM3、IPAM、CRD、Webhook、证书与 BMH reconcile | 未端到端验证 |
| CAPI 生命周期 | Target 集群创建、控制面就绪、Worker provisioning 和版本偏差验证 | 未端到端验证 |
| Pivot 与所有权 | 备份、clusterctl move、资源盘点、BMH ownership 转移和回滚 | 未端到端验证 |
| Target OS/KubeVirt | 预装 Kubernetes 二进制、KVM Host 模块、`/dev/kvm`、KubeVirt Ready | 未硬件验证 |
| 离线制品 | 真实二进制、SHA256、Provider manifests、OCI digest、SBOM/provenance 和镜像内容 | 部分实现，需统一 Release Lock |
| 物理验收 | 先 Sushy-tools 集成，再至少一台真实 BMC 裸金属服务器；保存日志和制品 | **HARDWARE BLOCKED** |

## 版本管理原则

- Kubernetes、CAPI core/bootstrap/control-plane、CAPM3、IPAM、BMO、Ironic 必须由兼容性目录和统一 Release Plan 管理。
- 严格区分最新上游版本、社区支持版本、兼容版本、已暂存版本、已构建版本和已测试版本。
- Candidate Lock 只有在制品和校验完成后才能晋升。
- 不得在构建逻辑中硬编码过时 Provider 版本。
- EPH、Target 裸金属和 KubeVirt Target Node 镜像应使用同一批准的 Kubernetes/runtime lock，除非有明确兼容性例外。

## 状态更新要求

每次更新必须记录 commit SHA、修改路径、准确测试命令和结果、制品标识及校验和，以及证据属于模拟/单测/集成/硬件测试中的哪一级。
