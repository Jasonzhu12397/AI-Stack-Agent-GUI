# ADR 0001：技术栈选型、执行契约与可运行架构骨架

**状态：历史决策（Accepted，2026-11-01；后续实现与架构边界已演进）**

> 本 ADR 记录初始技术选型背景，不覆盖当前仓库事实。当前运行结构请看 [README](../../README.zh-CN.md) 和 [当前实现状态](../current-implementation-status.zh-CN.md)。若与当前代码或后续 ADR 冲突，以更新的决策和实际代码为准。

## 背景

初始目标是建立可运行、可测试、可审计的 AI Agent Studio 骨架，包含 Control Plane API、Agent/Workflow Worker、Web Studio、Fake Provider、不可变发布、租户隔离、审计和安全状态机。

## 历史备选方案

1. **Python FastAPI + Celery/ARQ + React：** Python 生态丰富，但在单容器开发体验中需要处理多进程协调。
2. **Node.js/TypeScript + Express/Vite：** 共享类型、OpenAPI/JSON Schema 契约和快速本地测试较方便。
3. **过早拆分微服务：** 当时认为会增加部署和开发复杂度，因此优先模块化边界。

## 历史选择

当时选择 TypeScript/Express 模块化工程，采用 `/api/v1` 契约、Principal 鉴权、Run 状态机、审计事件和 FakeModel/FakeTool/FakeMCPServer。

该选择解释了当前 GUI 仓库的 TypeScript/Express 应用服务来源，但不能将其误读为所有后端服务都已统一，仓库另有独立 Go Metal3 服务和 Python Agent。

## 当前约束与后续演进

- 当前 GUI 仓库运行时：React/TypeScript/Vite、TypeScript/Express、独立 Go Metal3 服务、Python EPH/Target Agent。
- Rust 是独立主产品的目标后端路线，不代表此 GUI 仓库已经切换到 Rust。
- Django 已废弃，不允许新建 Django 服务、依赖、迁移或兼容层。
- Omni 和 Metal3 是独立部署模式。
- 所有功能状态必须由代码、测试和部署证据支持。

## 安全与数据原则

凭据不得明文持久化；开发态 Fake Provider 不得被描述为生产集成；真实外部写操作必须具备明确环境、凭据、权限和审批。

## 历史验证记录

原 ADR 记录 Node.js 22+、TypeScript 5.8+、`node:test` 和本地健康检查。该记录仅说明当时的验证范围，不代表当前 HEAD 的 CI 状态。

## 未验证的外部依赖

生产 OIDC、真实 Kubernetes CRD、远程 MCP、真实 BMC/裸金属操作仍需独立集成和验收证据。
