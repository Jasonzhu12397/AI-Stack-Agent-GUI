# OAuth 连接器配置指南

本应用对 Integrations 面板中的提供商使用服务端 OAuth 2.0。浏览器可以配置公开 Client ID 和 scopes，但绝不能收集或持久化 Client Secret。

## 部署配置

在 `APP_URL` 中设置稳定的公网 HTTPS Origin。服务端生成的回调地址为：

```text
${APP_URL}/auth/callback
```

必须在每个提供商开发者控制台登记完全一致的回调地址，不要登记与生产域名不同的临时 Preview URL。

生成独立加密密钥并存入部署平台 Secret Manager：

```bash
openssl rand -base64 48
```

将结果注入 `OAUTH_TOKEN_ENCRYPTION_KEY`。不得提交到 Git、粘贴到浏览器表单或复用其他签名密钥。服务端使用 AES-256-GCM 加密 OAuth Token Vault 后写入本地 WAL，WAL 文件权限为 `0600`。

持久化部署未配置此密钥时，OAuth 授权和 GitHub PAT 绑定会被阻止。若旧版本曾明文保存凭据，部署此版本后重启：旧 Client Secret 会从 WAL 删除；配置加密密钥时旧 Token 会迁移到加密存储；未配置密钥时旧明文 Token 会丢弃，用户需要重新授权。

## 提供商凭据

以下变量必须作为服务端部署 Secret 注入。Client ID 可以作为非敏感元数据登记在 Integrations 面板，Client Secret 只允许从服务端环境读取。

| 提供商 | Client ID | Client Secret |
|---|---|---|
| GitHub OAuth | `GITHUB_OAUTH_CLIENT_ID` | `GITHUB_OAUTH_CLIENT_SECRET` |
| Feishu / Lark | `FEISHU_OAUTH_CLIENT_ID` | `FEISHU_OAUTH_CLIENT_SECRET` |
| DingTalk | `DINGTALK_OAUTH_CLIENT_ID` | `DINGTALK_OAUTH_CLIENT_SECRET` |
| Slack | `SLACK_OAUTH_CLIENT_ID` | `SLACK_OAUTH_CLIENT_SECRET` |
| Douyin | `DOUYIN_CLIENT_KEY` | `DOUYIN_CLIENT_SECRET` |
| Custom OAuth | `OAUTH_CLIENT_ID` | `OAUTH_CLIENT_SECRET` |

自定义 OAuth 还需按实际协议配置 `OAUTH_PROVIDER_URL`、`OAUTH_TOKEN_URL`，以及可选的 `OAUTH_USERINFO_URL`。自定义端点必须通过服务端 HTTPS/SSRF 校验。

## 提供商说明

- **飞书：** 使用开发者后台的 App ID/App Secret。授权请求使用 `app_id`；服务端获取 app access token 并交换用户授权码。
- **钉钉：** 使用应用 Client ID/Secret。回调兼容 `code`、`authCode`、`auth_code`；Token 交换和刷新遵循钉钉 JSON API。
- **抖音：** 使用 Client Key/Secret，服务端使用专用 `client_key` 字段和 refresh-token 端点。
- **GitHub：** 使用服务端 OAuth 凭据。GitHub PAT 通过独立的服务端 Vault 绑定流程接入，不能作为其他提供商的通用回退方式。
- **Slack：** 在开发者后台登记回调 URL，并仅申请必要 scopes。

## 管理员操作流程

1. 在提供商官方开发者后台创建或选择应用。
2. 登记 Integrations 面板显示的准确 Callback URI。
3. 按上表将 Client ID/Secret 写入部署 Secret Manager。
4. 同时配置 `OAUTH_TOKEN_ENCRYPTION_KEY`。
5. 重启或重新部署服务，使进程加载新 Secret。
6. 如提供商卡片要求元数据登记，在 Integrations 中保存公开 Client ID 和 scopes。
7. 发起 OAuth，确认提供商返回登记的回调地址，连接状态变为 `CONNECTED`。

管理配置 API 会拒绝客户端提交的 `client_secret`，防止 Secret 进入浏览器请求、API 响应或明文客户端配置 WAL 记录。

## 运维安全

- 不得记录授权码、Access/Refresh Token、PAT、Client Secret 或加密密钥。
- 怀疑泄露时，在提供商后台和部署 Secret Manager 同时轮换 Client Secret。
- 授权被撤销或 Refresh Token 失效后，要求用户重新授权。
- 当前进程内刷新锁只能防止单进程重复刷新。多副本部署必须先引入共享分布式锁或事务型 Token Store。
- 严格限制 Secret Manager 和持久化 `.data` 卷的访问权限。
