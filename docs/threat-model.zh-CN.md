# AI Agent Studio 威胁模型与安全要求

## 资产与信任边界

1. **浏览器/客户端 → Control Plane API**
   - 威胁：请求伪造、伪造 `tenant_id`、Token 窃取、跨租户越权。
   - 控制：服务端验证身份并生成只读 Principal；所有存储查询必须在服务端按 tenant/project 范围过滤。
2. **Control Plane → 模型网关/提供商**
   - 威胁：Prompt Injection、越狱和伪造工具指令。
   - 控制：模型输出视为不可信数据；由代码定义 Schema 验证结构化输出；只有策略授权后才能执行工具。
3. **Worker → 工具/插件/MCP**
   - 威胁：SSRF、访问私网、探测云元数据服务和凭据泄露。
   - 控制：限制网络出口、校验 DNS/IP、阻断元数据地址、不挂载宽泛集群凭据，只发放短期最小权限凭据。
4. **审批系统 → 生产执行**
   - 威胁：审批完成后参数被篡改，产生 TOCTOU 竞争。
   - 控制：审批绑定 SHA-256 Plan Hash；执行前重新校验 Hash 和当前有效权限。

## STRIDE 控制矩阵

| 威胁 | 必须具备的控制 |
|---|---|
| 假冒（Spoofing） | 服务端校验 Principal，绝不信任客户端身份字段 |
| 篡改（Tampering） | Published 版本不可变；事务更新和并发控制 |
| 抵赖（Repudiation） | 安全事件可审计，包含 Trace ID 并受保护留存 |
| 信息泄露（Information Disclosure） | 日志、Trace、审计和错误信息脱敏；不暴露明文 Secret |
| 拒绝服务（Denial of Service） | Run 步数限制、超时、循环保护、限流和租户配额 |
| 权限提升（Elevation of Privilege） | Principal grants、Agent allowlist、Connector grants、Active Policy 取交集 |

```text
有效权限 =
  Principal Grants
  INTERSECT Agent/Workflow Allowlist
  INTERSECT Connector Grants
  INTERSECT Active Policy
```

## 其他强制控制

- Provider URL 校验必须防御 SSRF、DNS Rebinding 和重定向绕过。连接时解析并固定允许的地址；除非策略明确允许，否则拒绝私网、Loopback、Link-local 和 Metadata 地址段。
- 限制请求/响应大小、连接超时、重定向次数和解压膨胀比例。
- OAuth Refresh 必须支持跨副本并发安全；单进程 Mutex 不足以保护多副本部署。
- 登录、Token Exchange 和高成本插件操作必须使用原子限流。
- MCP stdio 和插件执行器必须最小权限运行，并具备资源限制、文件系统隔离和明确网络策略。
- Agent mTLS 身份必须唯一，并绑定 installation/cluster/role，支持轮换和吊销；Work Lease 必须具备过期 fencing 和幂等结果处理。
- Ironic/BMC 生产端点必须使用经过验证的 TLS 和可信 CA 策略。
- Secret 必须保存在 Secret Manager 或加密 Vault，不能进入源码、浏览器状态、公开 Manifest 或日志。
- 生产写操作必须经过审批、Plan Hash 绑定、幂等控制和结果审计。

本文是安全基线，不代表所有控制都已实现。实际实现和测试证据以 [当前实现状态](current-implementation-status.md) 和 [验证矩阵](verification-matrix.md) 为准。
