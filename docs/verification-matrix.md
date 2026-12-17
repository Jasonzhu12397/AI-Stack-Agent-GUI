# AI Agent Studio 验证与契约矩阵 (Verification Matrix)

更新时间: 2026-12-01 (V2.0 架构规范对齐：Unified Rust 后端路线 + External AI Gateway + 诚实基线区分)

> 完整产品架构、目标 Rust 模块目录、PostgreSQL 表设计与 23 节实施规范请见 [`docs/architecture-v2.md`](./architecture-v2.md)。本表区分“当前 Express 原型已测基线”与“生产 Rust / 真实基础设施待验证项”。

| 阶段 / 能力项 | 目标规范 | 验证级别 | 验证方式 / 证据 | 状态 | 遗留风险 & 待验证项 |
|---|---|---|---|---|---|
| **P0-1: 基础骨架** | 目标：Rust (`apps/*` + `crates/*`, PostgreSQL + Redis, 无 Django)；当前：Express/TS 控制面 + OpenAPI | 真实本地执行 (TS) / 目标待建 (Rust) | `/api/v1/health` 与 OpenAPI 契约测试通过 (`node:test` 74/74 全绿) | **原型已测 / Rust 未启动** | 目标 Rust Gateway & Orchestrator Workspace 待搭建 |
| **P0-1: Fake 适配器** | FakeModel, FakeTool, FakeMCPServer | 真实本地执行 | 单元测试模拟调用与拒绝行为全部通过 | **已测 (TESTED)** | 真实外部模型需在 P2 配置密钥后实测 |
| **P1-1: 组织身份授权** | RBAC, 租户隔离, Principal 中间件, 角色撤销, 配额治理 | 真实本地执行 + 浏览器交互 | 安全测试全过; UI 邀请/撤销/配额/OIDC 生产安全守卫验证闭环 | **已测 (TESTED)** | 生产真实 OIDC IdP / MFA 与持久化 RBAC 待对接 |
| **P1-2: 任务与状态机** | PENDING->PLANNING->QUEUED->RUNNING->SUCCEEDED/FAILED | 真实本地执行 | 状态流转原子 CAS 与心跳租约机制测试 | **已测 (TESTED)** | PostgreSQL 持久化与 Redis 分布式锁待实现 |
| **P2-1: 模型网关** | 供应商管理, Token 计量, 降级重试, Auto 路由 | 真实本地执行 | ModelRouter 路由、环境凭据检测与费用核算测试通过 | **已测 (TESTED)** | 真实多供应商配额对账与流式 Token 精确结算 |
| **P2-2: External AI Gateway** | 独立第 5 执行环境；Registry, Vault, SSRF, A2A/MCP, 工具白名单, 预算预扣, HMAC 回调 | 真实本地执行 + 浏览器交互 | `externalAiGateway.test.ts` (SSRF/Vault/项目隔离/白名单/预算/HMAC/RBAC) 全过 | **已测 (TESTED)** | 真实外部 OAuth2 Token Exchange 与 mTLS 双向证书待联调 |
| **P2-3: Agent 编排** | 草稿编辑, 不可变快照发布, 调试运行 | 真实本地执行 | Studio UI + API 运行回放闭环 | **已测 (TESTED)** | 超长 Prompt 截断策略 |
| **P3-1: Workflow 引擎** | DAG 验证, 节点拓扑排序, 分支执行与运行记录 | 真实本地执行 + 浏览器交互 | Kahn DAG 校验 + `POST /api/v1/workflows/:id/run` 闭环测试全过 | **已测 (TESTED)** | 分布式补偿 Saga 模式深度测试 |
| **P4-1: 插件沙箱** | Manifest 校验, 权限交集计算, 隔离执行 | 真实本地执行 | FakeTool 权限交集过滤测试通过 | **已测 (TESTED)** | Wasmtime/容器沙箱进程隔离待迁移 Rust |
| **P4-2: 审批与凭据** | 计划哈希绑定, 审批队列, 凭据脱敏 | 真实本地执行 | 篡改计划导致审批失效测试 (`plan_hash` 强校验) | **已测 (TESTED)** | 双人审批多通道即时推送 |
| **P4-3: 支付网关与交易对账** | 支付宝 / 微信支付 v3 / Stripe Vault 隔离、幂等下单、Plan-Hash 退款、HMAC 回调防重放与对账 | 真实本地执行 + 浏览器交互 | `paymentGateway.test.ts` & `plugins.test.ts` 全过；集成中心支付控制台与 `/tools/:id/test` 二次确认闭环 | **已测 (TESTED)** | 生产需配置真实商户证书与加密 KMS |
| **P5-1: MCP 协议栈** | JSON-RPC 2.0 协议交互, 工具发现, 描述提示词注入剥离 | 真实本地执行 + 浏览器交互 | `/api/v1/mcp/servers/*` 测试验证指令注入过滤及高危拦截 | **已测 (TESTED)** | 真实远程 SSE / Stdio 传输性能 |
| **P5-2: Skills 机制** | Skill 版本化目录, 沙箱模式, Agent 动态挂载 | 真实本地执行 + 浏览器交互 | `/api/v1/skills/:id/mount` 幂等挂载与 RBAC 鉴权测试全过 | **已测 (TESTED)** | 动态代码审查 AST 解析器深度 |
| **P5-3: RAG 向量与记忆** | 租户/项目 ACL 过滤, 来源溯源与不可信数据标记 | 真实本地执行 + 浏览器交互 | 跨租户语料检索阻断与来源 URI 验证全过 | **已测 (TESTED)** | pgvector / Qdrant 生产百万级向量索引压测 |
| **P6-1: 企业连接器** | GitHub/Jira/Confluence 只读契约校验与写操作拒绝 | 契约验证 + 本地测试 | `POST /api/v1/connectors/enterprise/query` 只读放行、写操作返回 `CONTRACT_VIOLATION` | **未验证生产** | 真实外部企业 OAuth Scopes 与生产 Token 接入 |
| **P7-1: 基础设施 CRD、Metal3 源码离线构建、Hybrid Pool1/Pool2、Air-Gap & Rook-Ceph** | Metal3 源码离线编译 (`-mod=vendor`)、本地 `file://` `clusterctl` 仓库、两阶段部署 (`deploy-offline.sh` + `pivot-to-target.sh`)、Pool1(VM VNF)+Pool2(CNF Pod)、内置 kubeadm/kubelet、chronyd 层级同步、Rook-Ceph Init/External 双网 | 模拟基线已测 / 物理硬件未联调 | `/api/v1/metal3/deploy/source-build`、`/offline-repo`、`/verify-offline`（8 项全绿）、`/pools*`、`/cnf-pods*`、`/airgap-chronyd-ceph`、`bash -n` 脚本校验 (`simulation_baseline: true`) 经 `metal3.test.ts` 与 `metal3OfflineRepo.test.ts` 全过 | **模拟基线 (硬件 BLOCKED)** | 需在构建机预同步 `vendor-src/metal3` 源码包并接入物理机 BMC/PXE/Ironic、KVM、OVN 与 Ceph OSD 实验室实测 |
| **P8-1: 可观测与运维** | 实时集群遥测流, 线性回归容量预测, Trace ID 与 WAL 审计 | 真实本地执行 + 浏览器交互 | `/api/v1/metrics` + Dashboard 可视化及单元测试全过 | **原型已测** | 生产外部 Prometheus/OTel Collector 联调 |

## Repository scope and evidence-level clarification (2026-12-17)

This matrix includes simulated and prototype test results. A passing unit/API test validates only the tested code path; it does not prove physical deployment, real image boot, full CAPI/Metal3 reconciliation or hardware acceptance. The current GUI repository runtime is TypeScript/Express plus a separate Go Metal3 service and Python EPH/Target Agents; Rust is not the current runtime here. See [`current-implementation-status.md`](./current-implementation-status.md) for the current readiness baseline and mandatory acceptance evidence.
