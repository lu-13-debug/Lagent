# GitHub 连接器与 Bot 身份

P1-2 给 Lagent 加了两块能力，且都默认保守：

- **GitHub 连接器**：把 Issue、Issue 评论、PR 行级评审和失败的检查转成 Lagent 工单，完成后回帖摘要与线程链接。
- **Bot 身份**：给每个执行器一份可编辑的 SOUL / MEMORY，作为项目任务提示词的稳定前缀。

连接器默认关闭；Bot 身份保存后立即对下一次派发生效。

## 开关与密钥

| 环境变量 | 作用 |
| --- | --- |
| `LAGENT_GITHUB_CONNECTOR=0` | 关闭连接器。配置与 webhook 路由都返回 `503 CONNECTOR_DISABLED`。 |
| `LAGENT_GITHUB_WEBHOOK_SECRET` | webhook 验签密钥。启用连接器前必须设置，否则保存返回 `409 CONNECTOR_SECRET_MISSING`。 |
| `LAGENT_GITHUB_TOKEN` | 回帖用的 GitHub 令牌。未设置时只建单，不回帖。 |
| `LAGENT_GITHUB_API_BASE` | 可选，GitHub Enterprise 的 API 根地址；默认 `https://api.github.com`。 |
| `LAGENT_PUBLIC_URL` | 回帖里的线程链接前缀；默认 `http://127.0.0.1:${PORT}`。 |

密钥只从环境变量读取，**不落库、不下发、不写日志**。状态接口只返回 `secretConfigured` / `tokenConfigured` 两个布尔值。

## 配置接口

```http
GET /api/work/connectors/github
PUT /api/work/connectors/github
```

`PUT` 请求体（全部可选，未传字段保持原值）：

```json
{
  "enabled": true,
  "repos": { "owner/repo": "<projectId>" },
  "labels": ["lagent"],
  "mention": "@lagent",
  "replyComments": true
}
```

- `repos` 最多 50 项，键必须是 `owner/repo`，值必须是已导入项目的 id；保存时仓库名统一转小写。
- `labels` 最多 20 个，大小写不敏感去重；`mention` 必须是 `@用户名`。
- 未知字段、类型错误、超限都返回 `400 CONNECTOR_INVALID`。
- `enabled: true` 但没配密钥返回 `409 CONNECTOR_SECRET_MISSING`。

状态响应额外包含 `deliveries`（已记录投递数，最多保留 500 条）、`pendingReplies`（等待终态回帖的工单数）与 `lastEvent`。

## Webhook

```http
POST /api/work/connectors/github/webhook
```

- 必须带 `X-Hub-Signature-256`，按原始请求体做 HMAC-SHA256；签名不符返回 `401 INVALID_SIGNATURE`。
- 必须带 `X-GitHub-Delivery`；同一个 delivery 只处理一次，重复返回 `202 {"duplicate":true}`。
- 连接器未启用返回 `503 CONNECTOR_DISABLED`；未配置密钥返回 `503 CONNECTOR_NOT_CONFIGURED`。
- 认不出的事件或不需要建单的事件返回 `202 {"ignored":true}`，不产生工单。

### 会建单的事件

| 事件 | 条件 | 工单内容 |
| --- | --- | --- |
| `issues` | `opened/labeled/edited/reopened`，且命中 `labels` 或正文含 `mention` | Issue 标题、正文摘要、仓库与链接 |
| `issue_comment` | `created`，且评论含 `mention` | Issue 上下文 + 追加指令 |
| `pull_request_review_comment` | `created`，且评论含 `mention` | PR 文件、行号、评论与 diff 片段 |
| `check_run` | `completed` 且结论为 `failure` | 检查名、输出摘要、PR 号与提交 |

以下情况一律忽略：仓库未映射、发送者是 `*[bot]`、事件类型未知、没有命中标签与提及。

### 建单落到哪里

连接器先找项目下第一个可见的项目对话；没有对话时依次尝试内置 Agent（`model`）和策略允许的执行器来创建「GitHub」对话。终端、浏览器这类工具执行器不支持项目对话，不会拿来兜底。全部失败返回 `409 CONNECTOR_NO_EXECUTOR`，提示先手动创建项目对话。

一条 GitHub 事件对应一个工单；`clientRequestId` 用 `gh-<deliveryId>`，即使重放也只会落到同一个工单。

### 回帖

工单进入 `completed`、`failed`、`blocked` 或 `cancelled` 后，若 `replyComments` 开启、配置了令牌且知道公开地址，就在对应 Issue 下回帖一次：

- 成功：`Lagent 已完成这次任务。` + 摘要（最多 400 字）+ 线程链接。
- 失败：`Lagent 未能完成任务（状态）。` + 摘要 + 线程链接。
- 不回帖执行日志、提示词、文件内容或密钥；回帖记录在工单终态时删除，避免重复。
- GitHub 返回 403/429 时静默退避 60 秒；其它失败只写服务端日志。

## Bot 身份

```http
GET /api/work/agents/:id/profile
PUT /api/work/agents/:id/profile
```

```json
{ "soul": "你是 Lagent，回答简洁。", "memory": "用户偏好简体中文。" }
```

- 按执行器 id 分开保存，互不串档；只改一个字段时保留另一个。
- SOUL、MEMORY 各 8KB 上限；非文本、超长、疑似密钥（`sk-`、`ghp_`、私钥、`token: ...` 等）返回 `400 BOT_PROFILE_INVALID`。
- 保存后版本号递增；读取返回 `version` 与 `updatedAt`。
- 注入位置：项目对话任务提示词里，`context → library → SOUL/MEMORY → 任务正文`。非项目的临时命令不注入，避免把长期身份带进一次性测试。
- 清空两段内容会被拒绝；至少保留一段，或保留旧值。

## 云端限制

云端应用目前没有账号级 webhook 路由。`POST /api/work/connectors/github/webhook` 会在鉴权之前返回：

```json
{ "error": "云端暂不支持 GitHub 连接器，请在本地应用中配置", "code": "CONNECTOR_CLOUD_UNSUPPORTED" }
```

这样 GitHub 收到的是明确的「不适用」，而不是一个误导性的 401。连接器配置与 Bot 身份仍只在本地工作区可用。

## 界面

「设置 → GitHub 连接器」卡片提供：

- 连接器启用开关、密钥与令牌配置状态、最近事件。
- @提及、触发标签、是否回帖。
- 仓库到项目的映射行，可增删；没有项目时提示先导入工作文件夹。
- 执行器下拉与 SOUL / MEMORY 编辑，保存后显示版本与时间。

`LAGENT_GITHUB_CONNECTOR=0` 时卡片只显示关闭说明，不渲染编辑控件。

## 测试

```bash
node --test server/github-connector.test.js \
  server/bot-profile.test.js \
  server/connector-routes.test.js
```

覆盖：设置校验、仓库小写归一、签名失败、delivery 幂等、忽略规则、建单、回帖内容与令牌不外泄、8KB/密钥扫描、提示词注入、HTTP 路由错误码与 `LAGENT_GITHUB_CONNECTOR=0`。
