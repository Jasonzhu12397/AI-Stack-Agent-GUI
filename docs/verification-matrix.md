# AI Agent Studio 验证与契约矩阵 (Verification Matrix)

更新时间: 2026-11-30 (P0-P8 完整工程闭环与遥测集成阶段)

| 阶段 / 能力项 | 目标规范 | 验证级别 | 验证方式 / 证据 | 状态 | 遗留风险 & 待验证项 |
|---|---|---|---|---|---|
| **P0-1: 基础骨架** | Go 1.22+ / Express 控制面, OpenAPI 契约, 健康检查 | 真实本地执行 | `/api/v1/health` 与 OpenAPI 契约测试通过, `go test` & `node:test` 全绿 | **已完成** | 生产 Docker 容器镜像安全扫描待 CI 接入 |
| **P0-1: Fake 适配器** | FakeModel, FakeTool, FakeMCPServer | 真实本地执行 | 单元测试模拟调用与拒绝行为全部通过 | **已完成** | 真实外部模型需在 P2 配置后实测 |
| **P1-1: 组织身份授权** | RBAC, 租户隔离, Principal 中间件, 角色撤销, 配额治理 | 真实本地执行 + 浏览器交互 | 7项安全测试全过; UI 邀请/撤销/配额/OIDC 生产安全守卫验证闭环 | **已完成** | 生产真实 OIDC IdP 单点登录待对接 |
| **P1-2: 任务与状态机** | PENDING->PLANNING->QUEUED->RUNNING->SUCCEEDED/FAILED | 真实本地执行 | 状态流转原子 CAS 与心跳租约机制测试 | **已完成** | 极限分布式锁与跨节点秒级对账 |
| **P2-1: 模型网关** | 供应商管理, Token 计量, 降级重试 | 模拟验证 | FakeModel 回应, 费用不可篡改 | **已完成** | 真实 OpenAI / Gemini API 价格变动对齐 |
| **P2-2: Agent 编排** | 草稿编辑, 不可变快照发布, 调试运行 | 真实本地执行 | Studio UI + API 运行回放闭环 | **已完成** | 超长 Prompt 截断策略 |
| **P3-1: Workflow 引擎** | DAG 验证, 节点拓扑排序, 分支执行与运行记录 | 真实本地执行 + 浏览器交互 | Kahn DAG 校验 + `POST /api/v1/workflows/:id/run` 闭环测试全过 | **已完成** | 分布式补偿 Saga 模式深度测试 |
| **P4-1: 插件沙箱** | Manifest 校验, 权限交集计算, 隔离执行 | 真实本地执行 | FakeTool 权限交集过滤测试通过 | **已完成** | gRPC/Wasm 沙箱进程隔离 |
| **P4-2: 审批与凭据** | 计划哈希绑定, 审批队列, 凭据脱敏 | 真实本地执行 | 篡改计划导致审批失效测试 (`plan_hash` 强校验) | **已完成** | 双人审批多通道即时推送 |
| **P5-1: MCP 协议栈** | JSON-RPC 2.0 协议交互, 工具发现, 描述提示词注入剥离 | 真实本地执行 + 浏览器交互 | `pkg/mcp` 与 `/api/v1/mcp/servers/*` 测试验证指令注入过滤及高危拦截 | **已完成** | 真实远程 SSE / Stdio 传输性能 |
| **P5-2: Skills 机制** | Skill 版本化目录, 沙箱模式, Agent 动态挂载 | 真实本地执行 + 浏览器交互 | `/api/v1/skills/:id/mount` 幂等挂载与 RBAC 鉴权测试全过 | **已完成** | 动态代码审查 AST 解析器深度 |
| **P5-3: RAG 向量与记忆** | 租户/项目 ACL 过滤, 来源溯源与不可信数据标记 | 真实本地执行 + 浏览器交互 | 跨租户语料（如 `tenant_beta_labs`）检索阻断与来源 URI 验证全过 | **已完成** | 生产百万级向量索引 HNSW 压测 |
| **P6-1: 企业连接器** | GitHub/Jira/Confluence 只读契约校验与写操作拒绝 | 契约验证 + 本地测试 | `POST /api/v1/connectors/enterprise/query` 只读放行、写操作返回 `CONTRACT_VIOLATION` | **未验证生产** | 真实外部企业 OAuth Scopes 与生产 Token 接入 |
| **P7-1: 基础设施 CRD** | K8s/CAPI/Metal3/Ironic 声明式编排、CNI 状态机、版本矩阵 | 真实本地执行 + 浏览器交互 | `pkg/metal3` / `pkg/cni` 状态机、只允许前向升级及 Reconcile 测试全过 | **未验证生产** | 需专用隔离物理机硬件实验室集群实测 |
| **P8-1: 可观测与运维** | 实时集群遥测流, 线性回归容量预测, Trace ID 与 WAL 审计 | 真实本地执行 + 浏览器交互 | `pkg/telemetry` + `/api/v1/metrics` + Dashboard Recharts 可视化及 Go/TS 单元测试全过 | **已完成** | 生产外部 Prometheus/OTel Collector 联调 |
