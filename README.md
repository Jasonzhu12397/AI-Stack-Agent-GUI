# AI Agent Studio (AI-Agent-Stack V2.0)

> Enterprise AI Agent Studio with Chat Workspace, External AI Gateway, Zero-Trust Execution, Governance Gates, and Metal3/K8s Automation.

严格遵循 **`docs/architecture-v2.md`**（V2.0 完整开发设计规范）、**`docs/architecture-baseline.md`** 与 **`docs/vibe-coding.md`**。

---

## 1. 快速启动与干净环境运行 (Clean Environment Startup)

### 依赖环境
- Node.js >= 22.0.0
- npm >= 10.0.0

### 安装与启动
```bash
# 1. 安装依赖
npm install

# 2. 运行自动化单元测试与 API 契约测试
npm test

# 3. 启动当前控制面与 Web Studio (端口 3000)
npm run dev
```

启动后：
- **Web Studio 控制台**: `http://localhost:3000`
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
6. **生产后端路线**: 生产级统一后端路线为 **Rust + PostgreSQL + Redis**（彻底移除 Django 且不保留兼容层）；当前仓库控制面由 TypeScript/Express 提供可验证联调实现，差距矩阵见 `docs/architecture-v2.md` 第 23 节。

---

## 3. 测试与验证执行命令

```bash
# 执行全部领域逻辑单测与 API 契约测试
npm test

# 分项单测示例
npx tsx --test src/server/chatWorkspace.test.ts     # 对话工作区与执行环境校验
npx tsx --test src/domain/modelRouterAndOAuth.test.ts # 模型路由、OAuth 2.0、External AI 治理
npx tsx --test src/domain/stateMachine.test.ts      # 状态机与不可变终态
npx tsx --test src/domain/policyEngine.test.ts      # 策略引擎与防篡改
npx tsx --test src/server/api.test.ts               # OpenAPI & API 契约
```

---

## 4. 目录结构与规范

```text
AI-Agent-Stack/
├── docs/
│   ├── architecture-v2.md       # V2.0 完整产品架构与开发实施规范 (Rust/External AI/Metal3)
│   ├── architecture-baseline.md # 架构设计基线摘要 V2.0
│   ├── vibe-coding.md           # Vibe Coding 执行手册
│   ├── verification-matrix.md   # 功能与安全验证矩阵
│   └── threat-model.md          # STRIDE 威胁建模与安全边界
├── src/
│   ├── contracts/               # Principal, ToolDefinition, ChatRunDetails, RunState
│   ├── domain/                  # 领域核心: ChatWorkspace, ExternalAiGateway, ModelRouter, PolicyEngine, Metal3
│   ├── server/                  # /api/v1 Express 控制面路由与测试
│   ├── components/              # Web Studio 模块化 React 组件
│   └── App.tsx
├── server.ts                    # 开发/预览全栈服务端 (端口 3000)
└── package.json
```

