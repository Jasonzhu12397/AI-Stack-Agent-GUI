# 工程开发执行手册

本手册将产品需求转化为可审查的工程任务。它是开发流程规范，不代表列出的功能或集成已经实现。

## 1. 本仓库技术事实

对本仓库 `AI-Stack-Agent-GUI`，必须以当前代码和 CI 为事实依据：

- Web UI：React + TypeScript + Vite。
- Web 应用/API 运行时：TypeScript + Express。
- Metal3 服务：`backend-go/` 下独立 Go 服务。
- 基础设施 Worker：Python EPH-Agent 和 Target-Agent。
- Agent Transport：通过 mTLS 连接共享 Control Plane Endpoint。
- 离线镜像与部署工具：Shell/Python、Manifest 和 Release Lock。

Rust 优先后端是另一个主产品仓库的目标路线，不是本 GUI 仓库当前运行时。Django 已废弃，禁止重新引入。历史 ADR 或设计文档被后续决策取代时，必须明确标记为历史文件。

## 2. 每项任务的执行闭环

1. 刷新目标分支，修改前检查当前实现。
2. 明确实际用户行为、API 契约、持久化模型、权限和失败模式。
3. 按任务需要追踪 UI、API、Service、Agent、基础设施和文档的完整调用链。
4. 实现最小但完整的垂直切片；除非任务明确要求模拟器，不得用静态 Mock 数据替代真实行为。
5. 根据风险补充单元、契约、集成、失败和恢复测试。
6. 运行相关 Lint、Typecheck、Test 和 Build，记录准确命令与结果。
7. 同一变更中同步更新中文和英文文档。
8. 汇报修改文件、Commit、验证证据、限制和回滚/恢复方式。

没有实际运行的测试不得声称通过。模拟器、Manifest apply 或 CI 元数据工作流不能证明真实硬件部署成功。

## 3. 实现状态词汇

- **IMPLEMENTED：** 代码路径存在。
- **UNIT TESTED：** 自动化单元测试通过。
- **CONTRACT TESTED：** API/Provider 契约测试通过。
- **INTEGRATION TESTED：** 多个连接组件已联合验证。
- **SIMULATED：** 使用 Fake Adapter 或模拟状态。
- **HARDWARE TESTED：** 已完成真实硬件操作并保留证据。
- **NOT VERIFIED：** 缺少必需证据。

不得把这些状态统一简化为“已完成”。

## 4. Metal3 专项不变量

- Omni 和 Metal3 是独立部署模式。
- EPH-Agent 和 Target-Agent 使用共享 Control Plane 推理 Endpoint；Provider API Key 只保留在 Control Plane。
- Agent 使用唯一 mTLS 身份认证，只能执行 Capability 和有效 Lease 允许的任务。
- Kubernetes、CAPI、CAPM3、IPAM、BMO、Ironic 必须通过唯一 Release Lock 选择兼容组合。
- EPH、Target 裸金属和 KubeVirt Target OS 镜像使用同一批准的 Kubernetes/runtime Lock。
- Target 控制面、Worker、BMH 所有权和 postflight 检查全部通过前，禁止清理 EPH。
- KubeVirt Host 就绪必须验证 Host KVM 模块、CPU 虚拟化和 `/dev/kvm`；Guest 工具不能作为证据。
- Candidate Release 必须通过真实制品校验和、不可变 OCI digest、Provider Manifest 和集成测试后才能激活。

## 5. 安全不变量

- 模型输出、检索内容、插件响应、MCP 元数据和外部回调均视为不可信。
- 服务端强制执行 Tenant/Project 范围；不得信任客户端传入身份或 Tenant ID。
- 最小权限执行，并取 Principal grants、Agent/tool allowlist、Connector grants 和 Active Policy 的交集。
- OAuth Secret/Token 必须服务端存储并加密，不得返回浏览器或写入日志。
- Provider/Plugin URL 必须防御 SSRF、DNS Rebinding 和重定向绕过。
- 限制请求大小、超时、并发、重试和资源消耗。
- 基础设施写操作使用幂等键、Lease fencing 和可审计状态流转。
- 敏感生产操作必须经过审批并验证 Plan Hash。

## 6. 文档规则

每个功能文档必须说明：
- 功能范围和所属服务；
- 当前实现状态；
- 配置和所需 Secret；
- API/Event/Task 契约；
- 失败、重试、回滚和恢复行为；
- 测试与证据；
- 已知缺口及硬件/生产限制。

维护中英文版本，并从统一入口互相链接。行为发生变化时，同一提交更新实现状态和验证矩阵。

## 7. 交付格式

每次工程交付必须包含：
- 实际代码变更摘要；
- 准确文件路径和 Commit SHA；
- 实际运行的测试/Lint/Build 命令及结果；
- 模拟、集成、硬件证据等级；
- 未解决风险和下一验收门禁；
- 涉及持久化状态或基础设施变更时的回滚说明。
