# Nova Atlas 微信小程序

这是 `AI-Stack-Agent-GUI` 的原生微信小程序客户端，调用平台已有的 `/api/v1` 接口，不复制一套业务后端。

## 已实现功能

- 账号密码登录：`POST /auth/login`，Bearer Token 本地持久化。
- 智能体列表：`GET /agents`。
- 单个智能体执行：`POST /agents/:id/run`，使用 `execution_mode=auto`，由服务端决定 live 或 sandbox。
- 分层记忆：`GET/POST /agents/:id/memory`、`POST /agents/:id/memory/consolidate`。
- 服务地址配置与 `/health` 检测。
- 退出登录与会话清理。

## 配置

1. 用微信开发者工具导入 `miniprogram/` 目录。
2. 把 `project.config.json` 里的 `appid` 改成真实小程序 AppID。
3. 小程序默认 API 地址已设置为 `https://www.metal3.top/api/v1`；如后端域名变化，在“设置”页修改。
4. 微信后台“开发管理 → 服务器域名”里把 `https://www.metal3.top` 加入 `request` 合法域名（必须 HTTPS，且已备案）。

## 重要说明

- 小程序不能直接使用 `http://127.0.0.1` 作为线上地址，只适合开发者工具本地调试；真机必须 HTTPS。
- 已支持微信一键登录：客户端 `wx.login` 获取 code，服务端 `POST /auth/wechat/login` 用 `WECHAT_MINI_APP_ID` / `WECHAT_MINI_APP_SECRET` 调用微信 `jscode2session` 换取 openid。未配置这两个环境变量时接口返回 503，不会伪造登录。
- 小程序端不执行工具；工具、MCP、审批、Workflow 全部仍由服务端真实执行。客户端只负责发起任务和展示结果。
