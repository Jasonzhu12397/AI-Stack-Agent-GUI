# AI Agent Studio 架构设计与需求基线 (Architecture Baseline) V2.0

> 完整产品架构、External AI 外部 Agent 网关规范、Rust 统一后端迁移路线与现状差距矩阵已升级至 **`docs/architecture-v2.md`**，本文件保留作为架构基线摘要与不变量索引。

## 1. 核心定位与四大架构原则
1. **统一企业级 AI Agent Studio**：同时覆盖通用 AI 对话、企业与支付连接器自动化、External AI 外部 Agent 委派与 Metal3/Ironic/CAPI/Omni + KubeVirt (3PP VNFs) 基础设施运维。
2. **概念严格解耦**：**Model Provider**（推理能力）与 **External AI**（外部 Agent 任务委派与执行环境）独立管理；**Internal Agent**（Cloud / EPH / Target）通过统一受控协议协作。
3. **零信任数据边界与最小特权**：所有外部模型输出、RAG 文本、MCP 描述及 External AI 回调返回均视为 `UNTRUSTED_DATA`；高危变更强制绑定 SHA-256 `plan_hash`。
4. **唯一后端演进方向**：生产目标架构统一为 **Rust + PostgreSQL + Redis**，彻底移除 Django（不保留兼容层），并坚持在 `main` 分支演进与诚实标记实现状态。

## 2. 执行环境并列矩阵
- `cloud_sandbox` (`cloud-sandbox`): 云端控制面沙箱
- `eph_agent` (`eph-bootstrap`): EPH 单节点 Bootstrap K8s
- `target_agent` (`target-control-plane`): Target Kubernetes 集群控制面
- `local_runner` (`local-desktop`): 本地代理执行环境（实时探测在线状态，未配对明确拒绝）
- `external_ai` (`external-ai`): **External AI 外部 Agent 网关**（REST / OpenAPI / MCP / A2A / Webhook / OpenAI Compatible）

## 3. 状态机与核心不变量
- Run 生命周期：`PENDING -> PLANNING -> QUEUED -> RUNNING -> WAITING_CONFIRMATION / WAITING_APPROVAL -> SUCCEEDED | FAILED | CANCELLED`
- 权限公式：$\text{Effective Grants} = \text{Principal Grants} \cap \text{Agent Whitelist} \cap \text{Connector/External Tool Allowlist} \cap \text{Active Policy}$
- 原子预算：组织 / 工作区 / 项目 / Agent / 任务 / 模型与 External AI 成本独立计量，服务端原子预留与失败退款。

详见：**`docs/architecture-v2.md`** 与 **`docs/verification-matrix.md`**。

## 仓库实现范围说明（2026-12-17）

本文件描述产品目标架构，不应被理解为本 GUI 仓库已完成该目标。当前仓库运行结构为 React/Vite + TypeScript/Express Web 应用、独立 Go Metal3 服务和 Python EPH/Target Agents。Rust 是独立主产品的目标后端路线，不是本仓库当前运行时。Django 已废弃。具体实现和验收状态请参见 [`current-implementation-status.md`](./current-implementation-status.md)。
