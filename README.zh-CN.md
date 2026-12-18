# Nova Atlas — AI Agent Studio 与 Metal3 控制面

**语言 / Language:** [简体中文](README.zh-CN.md) | [English](README.en.md) | [双语入口](README.md)

Nova Atlas 是通用 AI Agent Studio 与基础设施自动化控制平台。本仓库包含 Web 控制台、TypeScript/Express 应用服务、Go Metal3 服务、Python EPH/Target Agent，以及离线镜像和部署工具链。

> **实现状态原则：** 文档严格区分代码已存在、自动化测试通过、模拟执行和真实硬件验收。模拟流程成功或 CI 工作流通过，不代表已经生成可启动镜像，也不代表真实裸金属部署成功。

## 文档导航

- [当前实现状态与未完成项](docs/current-implementation-status.md)
- [完整产品架构与需求规范](docs/architecture-v2.md)
- [架构基线](docs/architecture-baseline.md)
- [Data Fabric 与网络总体设计（中文）](docs/network-fabric.zh-CN.md) · [English](docs/network-fabric.md)
- [Metal3 版本管理](docs/metal3-release-management.md)
- [Kubernetes/CAPI/Metal3 版本升级](docs/kubernetes-version-upgrades.md)
- [共享模型推理与硬件验收](docs/metal3-shared-inference-and-hardware-acceptance.md)
- [验证矩阵](docs/verification-matrix.md)
- [安全威胁模型](docs/threat-model.md)
- [Metal3 全离线部署指南](deploy/metal3-offline/README.md)
- [开发规范](docs/vibe-coding.md)

## 当前仓库技术结构

| 模块 | 当前实现 |
|---|---|
| Web UI | React + TypeScript + Vite |
| Web 应用/API 原型 | TypeScript + Express，通过 `npm run dev` 启动 |
| Metal3 服务 | `backend-go/` 下的 Go 服务，可独立构建和启动 |
| 基础设施 Agent | Python EPH-Agent、Target-Agent |
| Agent 通信 | 共享 mTLS 传输、任务领取与 Lease 协议 |
| 离线工具链 | Shell/Python 构建、制品暂存和校验工具 |
| Rust 后端 | 独立主产品的目标架构方向；不是本 GUI 仓库当前运行时 |
| Django | 已废弃；禁止重新引入依赖、服务、迁移文件或兼容层 |

## 快速启动

环境要求：Node.js 22+、npm 10+；运行 Go 服务或 Go 测试需要 Go 1.22+；Agent 与镜像工具需要 Python 3.12+。

```bash
npm ci
npm run lint
npm test
npm run dev
```

Web 控制台默认地址：`http://localhost:3000`。

独立构建并启动 Go 服务：

```bash
npm run build:go
npm run dev:backend
```

Web 开发服务器与 Go 服务是不同的启动入口。集成前请以当前配置和路由为准，不要假定二者监听同一个端口。

## Metal3 部署模式

Metal3 是独立部署模式；Omni 是另一种部署模式，不能用 Omni 代替 Metal3 的实现。Metal3 目标生命周期为：

1. EPH 单节点 Bootstrap Kubernetes。
2. 部署并验证 CAPI、CAPM3、IPAM、BMO、Ironic 控制栈。
3. 在目标集群就绪后执行 CAPI Pivot。
4. 校验并迁移 BMH 资源所有权。
5. 由 Target-Agent 在目标集群中部署和扩展 Worker。
6. 确认 Target 控制面、Worker 和关键服务健康后，才允许清理 EPH。

每一步都必须有持久化状态、幂等保护、失败恢复和可审计的 Postflight 证据。不能仅凭模块文件存在就宣称完整闭环已实现。

## 版本管理原则

Kubernetes、CAPI、CAPM3、IPAM、BMO、Ironic 必须通过兼容性目录和 Release Lock 统一管理。版本选择必须同时落实到真实 Provider manifests、OCI 镜像 digest、Kubernetes 二进制 SHA256、EPH/Target OS 镜像和部署清单。只修改 UI 默认版本或版本字符串不算完成升级。

## 当前验收限制

**当前不能宣称已通过真实硬件验收。** 真实 ISO/QCOW2 构建、启动测试、Provider 控制器完整协调、物理 BMC 裸金属部署、完整 EPH→Target Pivot 和故障恢复测试仍是必须完成的验收门禁。

## 开发约束

- 以仓库实际代码为准，行为变化必须同步更新文档。
- 密钥不得进入源码、公开清单、日志或浏览器响应。
- 模型输出、插件数据、MCP 元数据和外部回调一律视为不可信输入。
- 执行最小权限、mTLS 身份、请求大小限制、幂等键和审计状态流转。
- 源代码和代码注释统一使用英文。
- 不得重新引入 Django，不得把模拟实现描述为生产就绪。

## 文档中心

- [完整文档索引（中文）](docs/README.md) · [English index](docs/README.en.md)
- [当前实现状态](docs/current-implementation-status.zh-CN.md) · [Current implementation status](docs/current-implementation-status.en.md)
- [Metal3 Release 管理（中文）](docs/metal3-release-management.zh-CN.md) · [English](docs/metal3-release-management.en.md)
- [共享推理与硬件验收（中文）](docs/metal3-shared-inference-and-hardware-acceptance.zh-CN.md) · [English](docs/metal3-shared-inference-and-hardware-acceptance.en.md)
- [OAuth 配置（中文）](docs/integrations/oauth-setup.zh-CN.md) · [English](docs/integrations/oauth-setup.en.md)
- [安全威胁模型（中文）](docs/threat-model.zh-CN.md) · [English](docs/threat-model.en.md)
