# Nova Atlas (AI-Agent-Stack V2.0)

> Nova Atlas Enterprise Control Plane with Chat Workspace, External AI Gateway, Zero-Trust Execution, Governance Gates, and Metal3/K8s Automation.

严格遵循 **`docs/architecture-v2.md`**、**`docs/architecture-baseline.md`** 与 **`docs/vibe-coding.md`**。

---

## 1. 快速启动与干净环境运行 (Clean Environment Startup)

### 依赖环境
- Node.js >= 22.0.0
- npm >= 10.0.0
- Python >= 3.12 (用于离线 Agent 与 OS Image Factory 工具链)
- Go >= 1.22 (可选，用于编译原生 Go 控制面服务 `backend-go/`)

### 安装与启动
```bash
# 1. 安装依赖
npm install

# 2. 运行自动化单元测试与 API 契约测试
npm test

# 3. 启动 Nova Atlas 控制面与控制台 (端口 3000)
npm run dev
```

启动后：
- **Nova Atlas 控制台**: `http://localhost:3000`
- **健康检查 (Health Check)**: `http://localhost:3000/api/v1/health`
- **OpenAPI 3.1 契约规范**: `http://localhost:3000/api/v1/openapi.json`

---

## 2. 核心架构与工程不变量 (Architectural Invariants)

1. **不可信数据边界 (Zero-Trust Data)**: 模型输出、检索文本、Skill 指令、MCP 描述、External AI 回调响应和插件返回值均视为 `UNTRUSTED_DATA`；权限由服务端策略引擎决定。
2. **External AI 与 Model Provider 严格解耦**: Model Provider 仅提供推理；External AI 作为与 Cloud / EPH / Target / Local 并列的独立执行环境，提供第三方 Agent 接入、SSRF 防护、秘密 Vault 隔离与原子预算控制。
3. **四方权限交集 (Four-Way Permission Intersection)**:
   $$\text{Effective Grants} = \text{Principal Grants} \cap \text{Agent Whitelist} \cap \text{Connector Grants} \cap \text{Active Policy}$$
4. **不可变发布快照与计划哈希绑定**: Published 生成带有 SHA 哈希的不可变快照；高危基础设施写操作强制绑定参数 SHA-256 `plan_hash`。
5. **零凭据泄露 (Zero Secret Leaks)**: 密钥仅存服务端 Vault / 环境变量；所有日志与回调均通过 `DataSanitizer` 递归脱敏。

---

## 3. 测试与验证执行命令

```bash
# TypeScript 类型检查 + 全量前端/API/Go 单测
npm run lint && npm test

# Python Agent 与镜像工厂静态检查及单测
python3 -m apps.dev_agent.cli --root apps --fail-on error
python3 -m pytest -q tests/python
```

---

## 4. 标准化目录结构

```text
nova-atlas/
├── apps/
│   ├── cloud_control_agent/     # Cloud Control Agent (调度、租约与状态观测)
│   ├── dev_agent/               # 离线 AST 审查、性能分析与构建门禁
│   ├── eph_agent/               # EPH 单节点冷启动、Ironic 与目标引导封装
│   └── target_agent/            # 目标集群接管、CAPI Pivot、Multi-CNI 与清理
├── packages/
│   ├── agent_contracts/         # 统一 Agent 契约、Pod OCI 构建与策略校验
│   ├── agent_transport/         # 统一安全传输、mTLS 与有界 HTTP 客户端
│   └── os_image_factory.py      # 离线 Debian/Ubuntu EPH & Target 镜像工厂
├── backend-go/
│   ├── cmd/server/              # Go 控制面主入口 (./cmd/server)
│   └── pkg/                     # Go API、Metal3、CNI、DAG 与 WAL 存储模块
├── backend-python/              # Python FastAPI 独立微服务引擎
├── deploy/                      # 离线部署清单、Agent 容器构建与发布脚本
├── docs/                        # 架构基线、验证矩阵与威胁建模文档
├── eph-iso/                     # EPH 启动镜像配置文件与引导契约
├── src/
│   ├── contracts/               # TypeScript 领域契约与类型定义
│   ├── domain/                  # 核心领域服务 (Chat, External AI, Metal3, Policy)
│   ├── server/                  # Express /api/v1 控制面路由、持久化与测试
│   └── components/              # Nova Atlas React 控制面 UI 组件
├── tests/python/                # Python Agent 契约与安全单元测试
├── tools/                       # 离线构建、部署编排与校验 CLI 工具
├── server.ts                    # 全栈控制面与静态托管入口 (端口 3000)
└── package.json
```
