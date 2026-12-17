> **仓库范围与实现状态说明（2026-12-17）**：本文档位于 `AI-Stack-Agent-GUI` 仓库。这里的当前 Web/API 运行入口是 React/Vite + TypeScript/Express（`server.ts`），另有独立 Go Metal3 服务（`backend-go/`）以及 Python EPH/Target Agents。本文中的 Rust 是独立主产品 `AI-Agent-Stack` 的目标路线，不代表本仓库已经运行 Rust 后端。Django 已废弃，禁止重新引入。文中任何架构目标、模块存在或模拟测试均不等于生产部署完成；真实 ISO/QCOW2 启动、完整 CAPI/Metal3/BMH 生命周期、EPH→Target Pivot 和物理 BMC 验收须以实际证据为准。最新差距见 [当前实现状态](current-implementation-status.md)。

# AI Agent Studio — 完整产品架构与开发实施规范 (V2.0)

- **文档版本**：V2.0
- **项目**：AI-Agent-Stack
- **主代码仓库**：`https://github.com/Jasonzhu12397/AI-Agent-Stack`
- **开发基线**：`main`（直接在 `main` 分支演进，不新建长期分叉分支）
- **目标后端技术路线**：**Rust**（统一控制面与运行网关，彻底移除 Django 且不保留 Django 兼容层）
- **当前原型/联调运行时说明**：本工作区同时包含 TypeScript/Express Web Control Plane（Port 3000 前后端联调运行时）与历史遗留目录，详见文末第 24 节《当前仓库真实实现状态与差距矩阵（IMPLEMENTED / TESTED / VERIFIED / NOT_STARTED）》，绝不将设计目标虚标为“已完成”。
- **产品定位**：通用 AI Agent 平台 + 企业级 Agent 编排与执行平台 + Bare Metal / Kubernetes 自动化运维平台

---

## 1. 项目目标

AI-Agent-Stack 不再只是一个 Metal3 自动化部署工具，而是一个面向通用业务场景与云原生基础设施自动化的统一 **AI Agent Studio**。

平台必须同时具备以下 14 项核心能力：
1. **AI Chat 对话系统**：通用对话、工作任务、流式输出、多轮上下文预算裁剪与中断恢复。
2. **多项目管理与项目上下文隔离**：组织 → 工作区 → 项目三层隔离与持久化 Project Context。
3. **多 Agent 编排与协作**：Cloud Control Agent、EPH-Agent、Target-Agent 标准化协议协同。
4. **External AI 外部 Agent 接入**：与内部 Agent、Model Provider 完全解耦的第三方外部 Agent 网关。
5. **Agent Skills 技能管理**：可版本化、可复用、受工具权限约束的技能包。
6. **Plugins 插件与 MCP 工具管理**：OpenAPI/MCP 自动发现、进程隔离、OAuth 2.0 授权闭环。
7. **Knowledge 知识库与 RAG**：多格式解析、切片、混合检索与项目/角色级 ACL。
8. **Workflow 工作流与 DAG 编排**：Kahn 无环校验、可视化连线画布、断点恢复与审批节点。
9. **多模型供应商管理与智能路由**：统一抽象 Model Provider、Auto Router、故障降级。
10. **多执行环境管理**：`cloud_sandbox`、`eph_agent`、`target_agent`、`local_runner`、`external_ai` 并列管理。
11. **Token 与 API 成本管理**：组织/项目/Agent/任务级原子预算预留、结算与超额拦截。
12. **企业级 RBAC、审计与安全治理**：四方权限交集、Plan-Hash 二次确认、SSRF 与防泄露脱敏。
13. **Metal3 / Ironic / CAPI / Omni 裸金属 Kubernetes 自动化部署**：EPH 引导至 Target-Agent 接管全流程。
14. **集群监控、故障诊断与自动修复**：节点遥测、趋势预测、告警闭环。

> **最终产品原则**：平台必须同时支持**通用编程/问答/企业连接器任务**与**基础设施自动化任务**，绝不能将产品架构限制在 Metal3。

---

## 2. 总体系统架构

```mermaid
flowchart TB
    U[User / Enterprise]
    UI[AI Agent Studio Web UI]

    U --> UI

    UI --> CHAT[Chat Workspace]
    UI --> PM[Project Management]
    UI --> WB[Workbench]
    UI --> WF[Workflow Studio]

    CHAT --> API[Rust API Gateway]
    PM --> API
    WB --> API
    WF --> API

    API --> AUTH[Authentication / RBAC]
    API --> CTX[Project Context Engine]
    API --> ORCH[Agent Orchestrator]

    ORCH --> ROUTER[Model Router]
    ORCH --> INTERNAL[Internal Agent Runtime]
    ORCH --> EXTERNAL[External AI Gateway]
    ORCH --> SKILLS[Skills Runtime]
    ORCH --> PLUGINS[Plugin / MCP Gateway]
    ORCH --> KNOWLEDGE[Knowledge / RAG]

    INTERNAL --> CLOUD[Cloud Control Agent]
    INTERNAL --> EPH[EPH Agent]
    INTERNAL --> TARGET[Target Agent]

    EXTERNAL --> A2A[A2A Agents]
    EXTERNAL --> MCP[MCP Servers]
    EXTERNAL --> REMOTE[External Agent APIs]

    ORCH --> EXEC[Execution Engine]
    EXEC --> SANDBOX[Cloud Sandbox]
    EXEC --> LOCAL[Local Runner]
    EXEC --> EPH
    EXEC --> TARGET
    EXEC --> EXTERNAL

    API --> BUDGET[Token Budget / Billing]
    API --> AUDIT[Audit / Security]
    API --> QUEUE[Task Queue / Scheduler]

    API --> DB[(PostgreSQL)]
    API --> REDIS[(Redis)]
    KNOWLEDGE --> VECTOR[(Vector Database)]
    API --> OBJECT[(Object Storage)]
```

### 2.1 架构核心不变量
1. **Rust 是唯一生产后端路线**：彻底移除 Django 及其兼容层。
2. **明确 API 契约通信**：前后端严格通过 OpenAPI 3.1 + 统一错误结构 + `request_id` / `trace_id` 通信。
3. **Agent Runtime 与 Model Gateway 分离**：推理模型只产出文本/候选动作，不直接持有执行宿主机权限。
4. **External AI 与 Model Provider 独立管理**：模型供应商负责“提供推理”；External AI 负责“接入第三方 Agent 并委派任务”。
5. **Project Context 统一上下文**：所有会话与任务运行均绑定租户与项目边界。
6. **强制权限与预算校验**：任何工具调用、External AI 委派或模型调用必须在服务端通过权限交集与预算预留。
7. **物理基础设施强受控**：涉及 Redfish/BMH/Node 重装的高危变更必须经由 EPH/Target 受控环境及 SHA-256 `plan_hash` 二次确认。
8. **零信任数据边界 (`UNTRUSTED_DATA`)**：LLM 输出、RAG 检索片段、外部 Agent 返回体与插件结果一律视为不可信数据。

---

## 3. Chat Workspace 对话工作区

Chat 是平台首要入口，保持深色双栏布局（左侧统一导航+会话历史，右侧主对话流与底部固定输入栏），且**通用 AI 对话窗口不堆砌后台执行遥测卡片**，保持类似商业 AI 助手的纯净阅读体验；仅在触发 EPH-Agent、Target-Agent、工具调用或高危 `plan_hash` 确认时展示结构化执行步骤与审批面板。

### 3.1 页面布局
- **左侧导航**：`新工作任务`、`新建会话`、`工作台`、`定时任务`、`插件 · 技能 · 伙伴`、`资料库`、`工作流`、`更多`；底部提供项目切换、会话搜索、用户信息与中英双语切换。
- **对话头部**：会话标题、编辑重命名、当前模式（对话 / 工作任务）、当前项目、按需展示的任务详情抽屉入口。
- **消息流**：支持 Markdown、代码块、表格、文件/图片附件、错误诊断卡片（含 `request_id` 与重试），以及回复操作（复制、重新生成、点赞/点踩、编辑重发）。
- **底部输入区**：文件/图片上传、执行环境选择器、项目选择器、Skills 选择器、Plugins 选择器、Knowledge 引用、模型路由器、`Enter 发送 / Shift+Enter 换行`。

### 3.2 项目上下文选择器
初始内置三类企业项目模板（生产需全部持久化至 PostgreSQL，支持创建、修改、删除、复制、绑定资源与预算）：
- **`Enterprise Data & AI Connectors`**：Office 365、Teams、企业微信、Google Workspace、地图与天气、Webhook、第三方 REST API。
- **`Infrastructure & SRE Ops`**：Kubernetes、OpenStack、Ceph、Linux、网络自动化、监控诊断、自愈运维。
- **`BareMetal & Cloud Native Infra`**：Metal3、Ironic、BMO、Cluster API、Omni、BMH、SR-IOV、Multus、OVS、Calico、DPDK。

### 3.3 五大独立执行环境（并列选择）

| 执行环境 | 唯一标识 | UI 定位与职责 | 真实可用性校验原则 |
|---|---|---|---|
| **Cloud Sandbox** | `cloud_sandbox` (`cloud-sandbox`) | 云端隔离执行环境；支持通用 AI 对话、代码分析及显式下发的代理指令 | 校验控制面沙箱健康状态与租户配额 |
| **EPH-Agent** | `eph_agent` (`eph-bootstrap`) | 单节点 Bootstrap Kubernetes (`eph-node`) 执行环境 | 校验 `CLUSTER_MANAGE` 权限与 Bootstrap 节点在线健康 |
| **Target-Agent** | `target_agent` (`target-control-plane`) | 目标 Kubernetes 集群控制面与 BMH 接管执行环境 | 校验 `CLUSTER_MANAGE` 权限与目标 API VIP 连通性 |
| **Local Runner** | `local_runner` (`local-desktop`) | 用户本地执行环境代理 | 未配对本地 Daemon 时必须明确返回不可用及原因，禁止伪装成功 |
| **External AI** | `external_ai` (`external-ai`) | **独立外部执行环境**：接入第三方 AI Agent、A2A/MCP/OpenAPI 服务与外部 Agent 平台 | 实时校验外部 Agent 注册状态、认证凭据完备性、SSRF、工具白名单、项目隔离与预算 |

### 3.4 Plan 模式与任务生命周期
1. **Plan 阶段**：解析意图 → 加载 Project Context → 匹配 Agent/Skills/Plugins → 选定执行环境与模型 → 评估 RBAC 与预算 → 生成计划与风险分级。
2. **Execution 阶段**：`PENDING -> PLANNING -> QUEUED -> RUNNING -> WAITING_APPROVAL (如需) -> SUCCEEDED / FAILED / CANCELLED`，支持暂停、继续、取消幂等与断点恢复。

---

## 4. Project Management 项目管理与上下文隔离

- **资源层级**：`Organization -> Workspace -> Project -> { ProjectContext, Agents, Skills, Plugins, Knowledge, Models, ExecutionEnvironments, Workflows, Tasks, Budget, Audit }`。
- **严格跨项目隔离**：授权给项目 A 的插件、Knowledge 集合或 External AI Agent，绝不自动继承至项目 B；服务端鉴权层强制核验项目绑定关系。

---

## 5. Workbench 工作台

- **总览指标**：Agent 总数 / 在线 / 离线、任务成功/失败/待审批数、Token 与费用统计、P95 延迟（全部来自真实 API 聚合）。
- **Agent 与任务管理**：支持草稿编辑、不可变版本发布 (`RunSnapshot`)、启停开关、健康探针与执行日志流。
- **Workflow Studio**：可视化 DAG 画布，支持 `Start / Agent / Model / Skill / Plugin / MCP Tool / Condition / Loop / Parallel / Human Approval / End` 节点，强制执行 **Kahn 算法无环校验**、版本发布与失败恢复。
- **定时任务 (Schedules)**：Cron 表达式、时区配置、暂停/恢复、失败重试与审计。

---

## 6. Internal Agent Architecture 内部 Agent 体系

- **Cloud Control Agent**：负责云端会话理解、上下文组装、跨 Agent 编排、外部连接器协调与预算控制。
- **EPH-Agent**：运行于单节点内存态 Bootstrap Kubernetes（`eph-node`），负责 BMC/Redfish 巡检、Ironic/IPA/iPXE 引导、OS Provisioning 与首次控制面拉起（**严格遵循单节点 Bootstrap 架构，严禁每台裸金属部署一个 EPH 集群**）。
- **Target-Agent**：运行于目标 Kubernetes Control Plane，负责自举完成后的集群接管、BMH 清单迁移校验、Worker 扩缩容、版本平滑升级、chronyd 对时校验与 Multi-CNI 自愈。
- **统一内部协同任务契约**：包含 `task_id`、`trace_id`、`project_id`、`source_agent`、`target_agent`、`execution_environment`、`permissions`、`timeout_ms`、`budget`、`idempotency_key`。

---

## 7. External AI 外部 AI 接入平台（独立核心模块）

External AI 与 Internal Agent Runtime 及 Model Provider 完全分离，用于接入第三方 AI Agent 与远程自动化平台。

### 7.1 支持协议矩阵（严禁虚标）
- **REST API** (`HTTP/HTTPS + JSON`)
- **OpenAPI 3.x**（自动探测 Schema 与操作定义）
- **MCP** (`Model Context Protocol`)
- **A2A** (`Agent-to-Agent` 规范)
- **Webhook**（异步委派与签名回调）
- **OpenAI Compatible**（第三方外部兼容接口服务）

> 协议状态必须标记 `protocol_verified`：仅支持普通 REST 的外部服务不得虚标为完整 A2A 或 MCP。

### 7.2 认证、密钥 Vault 与任务委派闭环
- **认证方式**：`API_KEY`、`BEARER_TOKEN`、`OAUTH2`（Authorization Code + PKCE / Client Credentials / Refresh Token + State 校验）、`MTLS`、`NONE`（仅显式允许的可信节点）。
- **Vault 存储**：`api_key`、`bearer_token`、`oauth_client_secret`、`callback_signing_secret` 仅存服务端受保护凭据库（生产接入 KMS/Vault），任何公开列表/详情接口仅返回 `has_secret` 与掩码。
- **执行流程**：Chat/Orchestrator 提交任务 → 权限与项目边界校验 → 原子预算预留 → External AI Gateway 发起带签名和超时的认证请求 → 接收响应或验证 HMAC-SHA256 回调 → `DataSanitizer` 脱敏并将输出标记为 `UNTRUSTED_DATA` → 预算结算/退还与全链路审计记录。

### 7.3 AI 代理治理与安全防线
- **SSRF 与网络防护**：强制 HTTPS、拒绝私网/回环/链路本地元数据 IP（`127.0.0.1`、`169.254.169.254`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`::1`、`fc00::/7`）、DNS 重绑定防护、限制 HTTP 重定向、响应体字节上限（如 2 MiB）、请求超时强制中止。
- **工具白名单 (`tool_allowlist`)**：外部 Agent 仅可在显式批准的只读或受控工具集合内活动，无法提权触达内部集群或主机。
- **与 Model Provider 严格边界**：Model Provider（OpenAI / Gemini / DeepSeek / Qwen / Doubao / Ollama）仅在 `Model Gateway` 管理；External AI 在独立 `External Agent Registry & Gateway` 管理。

---

## 8. Skills 技能管理
支持技能创建、编辑、不可变版本发布、启停、依赖声明、项目/Agent/Workflow 绑定、受控调试及日志；**任何 Skill 不得绕过四方权限交集控制**。

---

## 9. Plugins、支付网关与 MCP Gateway
- **开箱集成**：GitHub、Jira、企业微信、Teams、Office 365、Google Workspace、高德地图、百度地图、Google Maps、全球天气、MCP Server、Custom OpenAPI/REST。
- **支付与商业连接器 (`Payment Gateway`)**：统一支持 **支付宝 (`alipay_connector`)**、**微信支付 v3 (`wechat_pay_connector`)** 与 **Stripe (`stripe_payment_connector`)**；商户密钥/Webhook 密钥仅存服务端 Vault（列表仅返脱敏掩码），端点强制 HTTPS 且拦截内网/回环目标，金额按整数分解析校验，创建订单支持幂等键防重复扣款，LIVE 交易与所有退款操作均须绑定 SHA-256 `plan_hash` 二次确认且校验可退余额上限，异步回调强制 `HMAC-SHA256` 时间恒定验签 + 300s/Nonce 防重放保护，并提供实时对账账本。
- **自动化发现**：输入 URL 与认证配置 → 自动读取 OpenAPI/MCP 元数据 → 推断输入/输出 Schema → 连接测试 → 发布至 Plugin Registry，禁止要求手工手写海量 JSON Schema。
- **安全与生命周期**：Install / Discover / Configure / Validate / Test / Publish / Enable / Disable / Uninstall，解决卸载竞态、OAuth 闭环与 MCP `stdio` 子进程目录逃逸防护。

---

## 10. Knowledge / RAG
支持 PDF、DOCX、XLSX、PPTX、Markdown、TXT 与网页解析、Chunking、Embedding、混合检索、Reranking、文档版本与删除清理；检索结果强制执行租户与项目级 ACL 过滤，防止跨项目/跨租户知识越权泄漏。

---

## 11. Model Gateway
统一纳管 OpenAI、Gemini、DeepSeek、Qwen、Doubao、Ollama 及自定义 OpenAI Compatible 端点。提供 Provider/Model 注册、健康探针、Auto 智能路由、主备自动故障切换、限流、Token 与费用精确计量；**Model Provider 与用户执行宿主机完全隔离**。

---

## 12. Token Budget / Billing
建立 `Organization -> Workspace -> Project -> Agent -> Task -> Model/ExternalAI` 多层预算与原子预留结算机制（不可仅在前端校验）：
- 实时追踪 Prompt/Completion Token、External AI 调用费用与插件调用成本。
- 支持每日/每月限额、并发限制、超额 `429 BUDGET_EXCEEDED` 拦截，以及任务失败或实际消耗低于预留时的差额退款。

---

## 13. Security / RBAC / Audit 与重点安全修复矩阵
- **四方权限交集**：$\text{Effective Grants} = \text{Principal Grants} \cap \text{Agent Whitelist} \cap \text{Connector Grants} \cap \text{Active Policy}$
- **Plan-Hash 二次确认**：涉及高危写入或节点重装时计算不可篡改 SHA-256 `plan_hash`，任何参数变化均作废原审批。
- **13 项重点安全治理清单**：(1) Model Provider SSRF、(2) DNS Rebinding、(3) 响应体上限、(4) OAuth 并发刷新锁、(5) 登录限流原子化、(6) 插件卸载竞态、(7) OAuth 授权闭环、(8) MCP stdio 沙箱、(9) Token Budget 并发竞争、(10) External AI 回调防重放与验签、(11) 跨项目数据越权、(12) Secret Vault 脱敏防泄漏、(13) Agent 工具权限防越权。

---

## 14. Rust 统一后端目标架构与 Django 彻底移除方案

### 14.1 Rust Workspace 目标结构
```text
apps/
  rust-api/               # Axum / Tokio HTTP + SSE + OpenAPI 控制面入口
  agent-runtime/          # Cloud / EPH / Target 协同编排
  model-gateway/          # 多供应商模型路由与失败降级
  external-ai-gateway/    # External AI 认证、SSRF 校验、任务委派与回调同步
  plugin-gateway/         # Plugin & MCP 隔离执行器
  workflow-engine/        # Kahn DAG 调度与状态机恢复
  knowledge-service/      # 文档解析与向量/混合检索
  execution-engine/       # Sandbox / Local / K8s 执行器抽象
  budget-service/         # PostgreSQL + Redis 原子预算预留/结算
  audit-service/          # 异步防泄露脱敏审计写入

crates/
  auth/ rbac/ project-context/ agent-registry/ task-engine/
  model-router/ external-agent/ skills/ plugins/ mcp/ knowledge/
  billing/ security/ observability/ storage/ api-contracts/
```
*注：以上为目标 Rust 模块划分；当前代码库处于 Node/TypeScript 运行原型 + 历史子目录过渡阶段，Rust workspace 待在后续迭代中落地。*

### 14.2 Django 彻底移除规范
- 彻底删除 Django 应用代码、ORM、Migrations、Settings、Middleware、DRF、启动脚本、Django Dockerfile 与 CI 步骤，**严禁保留 Django 兼容转发层**。
- 历史数据迁移须由显式 Rust CLI Migration 工具基于 PostgreSQL Schema 执行并验证回滚，确保零生产数据丢失。
- 同步清理 `docker-compose.yml` 与部署清单中遗留的非目标服务定义。

---

## 15. Metal3 / Ironic / CAPI / Omni 裸金属与集群自动化

```mermaid
flowchart TD
    A[Cloud Control Agent] --> B[EPH Bootstrap K8s]
    B --> C[BMH Discovery]
    C --> D[Redfish / Ironic]
    D --> E[Provision Control Plane]
    E --> F[Target K8s Ready]
    F --> G[Target Agent Takeover]
    G --> H[Transfer BMH Registration]
    H --> I[Provision Workers]
    I --> J[Cleanup EPH]
```

- **强制收敛规则**：Target Control Plane 健康就绪并经 `Target-Agent` 完成 BMH 接管核验后，方可清理临时 EPH Bootstrap；Worker 节点的 `chronyd` 内网对时与控制/数据平面网络分离须纳入前置核验；无真实物理机实验室时，前端与 API 返回均须明确标注模拟/基线数据边界（`simulation_baseline: true`）。
- **AI Agent Pods 与离线 zero-GitHub 基线**：`EPH-Agent`（`metal3-eph-agent-inmem`）以内存态 Static Pod 运行在单节点 `eph-live OS` K8s 之上，`Target-Agent`（`capm3-target-agent-operator-9c41a2`）以 Pod 运行在目标控制面集群。**Metal3 与 Cluster API (`clusterctl`) 禁止访问 `github.com` 与外部互联网**，全部 provider 清单与镜像来自本地离线源（`file:///opt/metal3/offline-repo/cluster-api/` + `registry.metal3.local:5000`）；`eph-live OS` 及目标 Master/Worker 镜像均内置 `/usr/bin/kubeadm`、`/usr/bin/kubelet` 与 `/usr/sbin/chronyd`，零运行期拉包。
- **全节点 `chronyd` 时钟与四平面网络（含 Rook-Ceph 双网）**：
  - `eph-live OS` 与目标控制面 `master` 同步**外部上游 NTP**；`control-plane` 同时经 **K8s Init 网络** Ironic Endpoint IP（`10.240.10.20`）向全部 Worker 授时；`Pool 1` 与 `Pool 2` Worker 严格仅同步 `10.240.10.20`。
  - 四平面严格隔离：**K8s Init**（`10.240.10.0/24` VLAN 100）、**External / Data**（`10.250.0.0/16` VLAN 200 MTU 9000：Multus + Kube-OVN + OVS-DPDK + SR-IOV）、**Rook-Ceph Storage Init**（`10.242.20.0/24` VLAN 301 `cluster_network` OSD 复制）、**Rook-Ceph Storage External**（`10.241.10.0/24` VLAN 300 `public_network` Mon/Mgr/CSI 接入）。
- **混合节点池（`Pool 1` VM + `Pool 2` CNF Pod）与 KubeVirt / Kube-OVN**：
  - **`Pool 1`（VNF VM 池 · `metal3.io/node-pool=pool1`）**：专用于运行 KubeVirt `v1.4.0` + CDI `v1.60.3` 第三方电信 VNF 虚机（`3PP_UPF`/`SBC`/`NGFW`），支持 Dedicated CPU Pinning、1Gi HugePages、`ovn.kubernetes.io/logical_switch` 固定 IP 热迁移与 CDI Rook-Ceph RBD 卷。
  - **`Pool 2`（CNF Pod 池 · `metal3.io/node-pool=pool2`）**：专用于云原生 CNF Pod（`5GC_AMF`/`SMF`/`UPF` 等），绑定 Multus + Kube-OVN `v1.13.4` + SR-IOV + `rook-ceph-rbd-external` / `rook-cephfs-external` PVC；**当前运行态明确标注 `simulation_baseline: true`（受控模拟编排，未直连物理 KVM/Ceph 实验室宿主机）**。

---

## 16. 核心数据模型（PostgreSQL 目标表清单）
`organizations`, `workspaces`, `projects`, `project_contexts`, `project_members`, `users`, `roles`, `permissions`, `agents`, `agent_versions`, `agent_capabilities`, `agent_registrations`, `external_agents`, `external_agent_credentials`, `external_agent_capabilities`, `external_agent_executions`, `skills`, `skill_versions`, `skill_bindings`, `plugins`, `plugin_versions`, `plugin_credentials`, `plugin_tools`, `plugin_installations`, `payment_gateways`, `payment_orders`, `payment_refunds`, `knowledge_bases`, `knowledge_documents`, `knowledge_chunks`, `knowledge_permissions`, `model_providers`, `models`, `model_credentials`, `model_usage`, `workflows`, `workflow_versions`, `workflow_nodes`, `workflow_edges`, `tasks`, `task_steps`, `task_executions`, `execution_environments`, `execution_logs`, `budgets`, `budget_reservations`, `billing_records`, `audit_events`, `approvals`, `oauth_connections`, `scheduled_tasks`, `kubevirt_virtual_machines`, `kube_ovn_vpcs`, `kube_ovn_subnets`。
统一规范：UUID 主键、租户/项目外键约束、事务一致性、敏感字段加密及可回滚 SQL Migration。

---

## 17. 统一 REST API 设计
- 身份与组织：`/api/v1/auth/*`、`/api/v1/organizations/*`、`/api/v1/workspaces/*`、`/api/v1/projects/*`、`/api/v1/project-contexts/*`
- 对话与任务：`/api/v1/chat/*`（`/conversations/*`、`/runs/:id/events`）、`/api/v1/tasks/*`、`/api/v1/agents/*`、`/api/v1/execution-targets`
- **External AI 独立网关**：`/api/v1/external-agents`、`/api/v1/external-agents/:id/test`、`/api/v1/external-agents/:id/capabilities`、`/api/v1/external-agents/:id/delegate`、`/api/v1/external-agents/executions/:execId/callback`、`/api/v1/external-agents/executions`
- 扩展生态与支付：`/api/v1/skills/*`、`/api/v1/plugins/*`、`/api/v1/payments/*`（`gateways`、`orders`、`refunds`、`reconcile`、`webhooks/:provider/notify`）、`/api/v1/mcp/*`、`/api/v1/knowledge/*`、`/api/v1/models/*`、`/api/v1/providers/*`
- 编排与治理：`/api/v1/workflows/*`、`/api/v1/executions/*`、`/api/v1/environments/*`、`/api/v1/budgets/*`、`/api/v1/billing/*`、`/api/v1/audit/*`
- 基础设施与虚拟化：`/api/v1/metal3/*`（含 `/api/v1/metal3/pools*`、`/api/v1/metal3/cnf-pods*`、`/api/v1/metal3/airgap-chronyd-ceph`、`/api/v1/metal3/airgap/validate`、`/api/v1/metal3/kubevirt*`、`/api/v1/metal3/kube-ovn*` 及 `/api/v1/metal3/cni/*`）、`/api/v1/cluster/*`、`/api/v1/bmh/*`

---

## 18. 前端模块化架构与 UI 原则
- 复用并演进现有 `src/components/*`（Chat 组件位于 `src/components/chat/*`，控制台、External AI、OAuth、MCP/RAG、Workflow、Metal3、Docs 各模块清晰解耦）。
- **核心 UI 约束**：保持深色 AI Agent Studio 视觉体系；通用对话保持极简交互气泡，避免在聊天窗内堆砌冗余追踪卡片；所有状态、预算与在线健康全部直连真实 API，禁止静态假成功。

---

## 19. Observability 可观测性
统一采集并关联 `trace_id` / `request_id`：API/Model/Tool 延迟（P95）、队列积压、Token 与 External AI 消费成本、错误率及 Agent/External AI/Plugin 健康度。

---

## 20. 测试与验收标准
覆盖 Chat、Project 隔离、External AI（注册、API Key/OAuth 2.0 隔离、连接测试、能力发现、任务委派、回调验签、超时、SSRF 阻断、预算预留拦截与退还、审计）、Agent 并发恢复、Token Budget 并发竞争，以及 Metal3 EPH→Target 流程（标注硬件模拟边界）。

---

## 21. 开发实施优先级
- **P0**：Django 彻底移除、Rust 控制面骨架、认证/RBAC、Project Context、原子预算、SSRF/OAuth 安全加固。
- **P1**：Chat Workspace 完整化、五类执行环境切换、项目上下文持久化、Skills/Plugins/Knowledge 选择。
- **P2**：Internal Agents 协议标准化与 **External AI Gateway** 完整闭环。
- **P3**：Workbench 总览、Workflow DAG 可视化编排、定时任务与全链路追踪。
- **P4**：企业多租户计费、SSO/OIDC 生产对接、插件/技能市场、高级 RAG。
- **P5**：Metal3/Ironic/CAPI/Omni 真实物理实验室联调与自愈闭环。

---

## 22. 开发执行规则与完成定义 (DoD)
状态分级枚举：`NOT_STARTED` / `IN_PROGRESS` / `IMPLEMENTED` / `TESTED` / `VERIFIED` / `BLOCKED`。
仅当代码实现、单元/集成测试与端到端验证全部通过后方可标为 `VERIFIED`。

---

## 23. 当前仓库真实实现状态与差距矩阵 (Honest Baseline)

| 模块 / 能力 | 状态 | 当前真实实现与验证依据 | 后续生产/Rust 演进差距 |
|---|---|---|---|
| **Chat Workspace 与五执行环境选择器** | `VERIFIED` | `External AI` / `Cloud Sandbox` / `EPH-Agent` / `Target-Agent` / `Local Runner` 已实现并经 `chatWorkspace.test.ts` 与浏览器 E2E 验证 | 通用会话上下文待从内存迁移至 PostgreSQL + Redis |
| **External AI Registry / Vault / Gateway (Node 控制面)** | `IMPLEMENTED` / `TESTED` | `/api/v1/external-agents*` 支持注册、密钥 Vault 脱敏、SSRF 拦截、工具白名单、原子预算预留/退还、委派与 HMAC 回调；已接入集成中心界面 | 生产需迁入 Rust `external-ai-gateway` 并对接 KMS / 外部真实 A2A 服务 |
| **Model Gateway & Auto Router** | `VERIFIED` | 支持 Gemini 4 直连流式输出与失败透明降级、OpenAI/Qwen/DeepSeek/Doubao 接口定义与重试逻辑 | 需补充计费账单对账及 Ollama 本地端点探测 |
| **Zero-Trust RBAC, OAuth 2.0 & Plan-Hash** | `VERIFIED` | 四方权限交集、PKCE OAuth 2.0 闭环、Plan-Hash 防篡改均通过 `node:test` 验证 | 生产需接通真实企业 IdP (OIDC) |
| **Workflow DAG & MCP / RAG 治理** | `VERIFIED` | Kahn 无环校验、`MCP` 注入过滤与租户 ACL RAG 已通过 `p5_p8.test.ts` | 生产需对接独立向量库与进程级 Wasm/Container 沙箱 |
| **Metal3 / 源码离线构建 / 混合节点池 / 零 GitHub / chronyd / Rook-Ceph** | `PARTIAL` (模拟环境) | Metal3 源码离线编译流水线（`BMO v0.14.3`/`CAPM3 v1.14.3`/`IPAM v1.14.3`/`Ironic v39.0.1`，源码 commit SHA 锁定、`GOPROXY=off -mod=vendor`）、本地 `file://` `clusterctl` 仓库、两阶段部署（`deploy-offline.sh` + `pivot-to-target.sh`）、Pool1 VNF VM + Pool2 CNF Pod、Kube-OVN VLAN 200、Pod 形态 EPH/Target AI Agent、OS 预置 kubeadm/kubelet、chronyd 层级同步及 Rook-Ceph 双存储网（`simulation_baseline: true`）均已实现并通过 API 测试 | 需在构建机预同步 `vendor-src/metal3` 源码归档并接通物理 IPMI/KVM/OVN/Ceph 实验室进行真实硬件联调 |
| **支付网关（支付宝/微信/Stripe）与插件测试闭环** | `VERIFIED` | Vault 密钥隔离、幂等下单、`plan_hash` 退款守卫、HMAC-SHA256 回调防重放及对账账本已通过 `paymentGateway.test.ts` 与 `plugins.test.ts` | 生产需接入企业加密 KMS 与真实支付商户证书 |
| **Rust 统一后端与 PostgreSQL Migration** | `NOT_STARTED` | 当前运行控制面为 Express/TypeScript（另有历史 `backend-go` 与 `backend-python` 参考目录） | 需按第 14 节创建 `apps/*` / `crates/*` 并清理过渡后端目录 |
