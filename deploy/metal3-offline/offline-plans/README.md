# Agent 离线部署计划（不依赖 AI / 控制面）

`eph-agent` 和 `target-agent` 在正常模式下由 Cloud Control Plane 下发命令。控制面或 AI 不可用时，两个 Agent 仍可直接在宿主机执行一份本地部署计划。此模式没有推理和自动修复能力，但保留完整的安装、配置、验证和分步恢复能力。

## 启动

```bash
python -m apps.eph_agent.main --offline-plan /path/to/eph-plan.json
python -m apps.target_agent.main --offline-plan /path/to/target-plan.json
```

也可以设置 `AGENT_OFFLINE_PLAN=/path/to/plan.json`，Agent 启动后直接执行计划，不读取控制面 URL。

## 计划格式

```json
{
  "schema_version": "agent.offline-plan/v1",
  "deployment_id": "site-a-2026-12-17",
  "roles": ["eph"],
  "steps": [
    {
      "action": "eph.preflight",
      "payload": {},
      "next_phase": "PREFLIGHT_OK"
    },
    {
      "action": "eph.bootstrap.render",
      "payload": {},
      "checkpoint_phase": "PREFLIGHT_OK",
      "next_phase": "BOOTSTRAP_RENDERED"
    }
  ]
}
```

- `deployment_id` 必须稳定；状态文件按它校验，防止误用其他部署的进度。
- `action` 与在线命令同名，payload 与在线命令一致。
- `checkpoint_phase` 是执行该步骤时提供给 Agent 的部署阶段；需要前序阶段的动作必须显式填写。
- `next_phase` 在步骤成功后写入本地状态。
- 状态文件默认是与计划同目录的 `<plan>.state.json`，可用 `AGENT_OFFLINE_STATE` 指定。
- 重跑同一计划会跳过已完成步骤，不会重复已经产生副作用的操作。

## 失败分类

失败时输出一行 JSON，包含 `error_category`、`error_code`、`detail`、`manual_action`、`ai_required=false`，并按类别返回退出码：

| 类别 | 退出码 | 典型问题 |
|---|---:|---|
| `NETWORK` | 3 | DNS、连接超时、TLS、端口不可达、HTTP 错误 |
| `CONFIG` | 4 | 计划字段错误、缺少 kubeconfig/kubectl、版本或 Lock 不匹配 |
| `HARDWARE` | 5 | BMC/Redfish、IPMI、PXE、磁盘、KVM、IOMMU |
| `PERMISSION` | 6 | RBAC、证书身份、凭据、Token |
| `EXECUTION` | 7 | 其他已返回的 action 错误 |

失败即停止，不继续执行后续步骤。人工修复环境或计划后，重跑同一命令即可从失败步骤继续。
