# 注意力状态与通知

工单状态、审批、执行器进度原本各说各话。这一版把它们折算成一组统一状态，并只在该打扰的时候打扰：**需要你、完成、失败**。执行中与空闲只更新界面，不弹通知。

## 状态

| 状态 | 含义 | 来源 |
| --- | --- | --- |
| `queued` | 已排上，等空位或等依赖 | 工单 `queued` / `waiting` |
| `working` | 正在执行 | 工单 `working` / `verifying` / `retrying` / `resuming` |
| `needs_you` | 等你确认或补充 | 工单 `awaiting_review`，审批 `pending` |
| `done` | 已完成 | 工单 `completed` |
| `failed` | 失败、阻塞或取消 | 工单 `failed` / `blocked` / `cancelled` / `rejected` |
| `idle` | 没有活跃工作 | 其他情况，或审批结束后没有历史状态 |

状态按 **线程** 归并：同一会话里连续完成多个任务，收件箱只留一条最新记录，`count` 记录合并数量。线程 id 依次取 `conversationId` → `projectChatId` → `ticketId`。

审批结束时不会假装任务完成：如果审批前是执行中，恢复为执行中；否则落到空闲。

## 通知规则

- 只有 `needs_you` / `done` / `failed` 会弹通知；`queued` / `working` / `idle` 不弹。
- 去重键是「线程 + 状态 + 事件 id」：同一事件重放（断线补发、刷新）只更新状态，不再弹。
- 同一线程 30 秒内的多次 **完成** 合并成一次通知，`count` 递增；`needs_you` 与 `failed` 每次都提醒，不合并。
- 已读后，同一状态继续到来不会重新变红；新状态才恢复未读。
- 窗口在前台时不出系统通知；界面里的「需要你」列表仍会更新。

## 设置

```http
GET /api/work/attention
POST /api/work/attention/:threadId/ack
POST /api/work/attention/ack-all
PUT  /api/work/attention/settings
```

设置字段：

```json
{
  "enabled": true,
  "mute": { "needs_you": false, "done": false, "failed": false },
  "quietHours": [{ "start": "22:00", "end": "07:00" }],
  "mutedProjects": ["project-id"],
  "generic": false
}
```

- `mute`：按分类停弹窗。
- `quietHours`：最多 5 段，支持跨午夜（`22:00`–`07:00`）。按**服务端本地时区**计算。
- `mutedProjects`：按项目停弹窗，最多 50 个。
- `generic`：通知只显示「任务完成 / 任务失败 / 需要你确认」，不显示任务标题。适合共享屏幕或项目名敏感的场景。

静音、安静时段、项目静音都只影响**弹窗**；收件箱与未读数照常记录。

## 桌面端

- 系统通知由主进程 `Notification` 发出，渲染进程通过 `window.lagentDesktop.notify({ title, body, threadId })` 触发。主进程会再次校验来源、长度与控制字符。
- 点击通知回到对应线程；也支持外部深链：
  - `lagent://thread/<id>`
  - `lagent://ticket/<id>`
  - `lagent://inbox`
- Windows 依赖 `app.setAppUserModelId('com.lagent.desktop')` 才能稳定显示 toast；开发模式可能不显示，以安装包验证为准。
- 托盘提示显示「Lagent · N 个需要你」，菜单最上方有「需要你（N）」，点击回到收件箱。
- 没有系统通知权限或平台不支持时降级为收件箱，不报错。

## 隐私

通知负载只包含：标题、一行正文、线程 id。

- 不包含提示词、命令原文、文件内容或凭据。
- 服务端单独校验并截断（标题 120、正文 200、线程 id 200），控制字符压平。
- 开启 `generic` 后连任务标题也不出本机。

## 开关

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `LAGENT_ATTENTION` | `1` | 设为 `0` 关闭注意力服务；接口返回 `409 ATTENTION_DISABLED`，bootstrap 不再带 `attentionStates`，其余功能不受影响 |

## 手机与 Web Push

手机端继续用现有通知表与收件箱，SSE 中的 `attention` 事件会随 work 事件下发，但目前不触发系统级推送。PWA 的 Web Push（VAPID + Service Worker）在 1.4.0 的 P1-3 单独实现，届时复用同一套状态与去重规则。

## 相关测试

- `server/attention.test.js`：状态折算、通知合并/去重、设置、审批恢复、重启后持久化。
- `server/attention-routes.test.js`：bootstrap 投影、列表/已读/设置接口、关闭开关。
- `desktop/runtime.test.cjs`：深链解析与通知负载校验。
- `desktop/tray.test.cjs`：托盘未读提示与「需要你」入口。
