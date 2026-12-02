# 编排协议：Run / Task / Dispatch / Message / Gate

这一版把「一次执行尝试」变成有稳定身份的记录。以前重试会覆盖现场，旧进程迟到的回报可能结算新任务；现在每个 Dispatch 都是独立对象，只有**当前**尝试能改变任务状态。

默认开启。设置 `LAGENT_ORCH_PROTOCOL=0` 可关闭；关闭时接口返回 `503 ORCH_DISABLED`，旧调度路径完全不变。

## 模型

| 实体 | 职责 | 存储 |
| --- | --- | --- |
| **Run** | 命名空间，复用现有 `run` | `work-run` |
| **Task** | 工作项，可依赖其他 Task | `orch-task` |
| **Dispatch** | 一次执行尝试，生命周期权威 | `orch-dispatch` |
| **Message** | 邮箱：状态、提问、回答、完成、升级 | `orch-message` |
| **Gate** | 阻塞 Task 直到有人决策 | `orch-gate` |

`ticket` 仍是审计真相；Task 只是把它挂进协议，不建第二套执行器。

## 状态

Task：`ready → dispatched → completed / failed`，另有 `blocked`（闸门未决议）与 `cancelled`（闸门被拒）。

Dispatch：

```
starting ──心跳/status live──> live ──worker_done（带退出证明）──> settled
    │                            │
    └──── 心跳超时 ──────────────┴──> unverifiable（失联，不等于退出）
旧尝试收到迟到的 worker_done ─────────> stale（只记录，不改任务）
```

规则：

1. `worker_done` 必须带 `exitCode`（整数）或 `confirmedExit: true`，否则 `409 EXIT_UNCONFIRMED`。
2. 只有 `task.currentDispatchId === dispatchId` 时才能结算；旧尝试的回报记 `stale`。
3. 心跳/启动超时只标 `unverifiable`，Task 退回 `ready`，并写一条 `escalation` 消息；不会把失联当成成功或失败。
4. 重试 = 再建一个 Dispatch；旧 Dispatch 保留在历史里。
5. 有未完成依赖时不能派发（`409 DEPENDENCY_PENDING`）；已完成/已取消的任务不能再次派发。

## 闸门

- 创建 Task 时可带 `gate: true` 或 `gate: "说明"`，也可以 `POST /tasks/:id/gates` 单独创建。
- 闸门打开时 Task 为 `blocked`，派发返回 `409 GATE_OPEN`。
- 第一次决议生效；相同决议幂等返回；不同决议返回 `409 GATE_CONFLICT`。
- `allow` → Task 回到 `ready`；`deny` → Task `cancelled`。

## 邮箱

| kind | 方向 | 作用 |
| --- | --- | --- |
| `status` | worker → 协调者 | 上报 live 等状态，顺带刷新心跳 |
| `question` | worker → 协调者 | 提问，Dispatch 标记 `awaitingQuestion` |
| `answer` | 协调者 → worker | 回答，清除待回答标记 |
| `heartbeat` | worker → 协调者 | 只刷新最后活动时间 |
| `worker_done` | worker → 协调者 | 结算，必须带退出证明 |
| `escalation` | 系统 | 失联、旧尝试迟到等需要人看的事件 |

旧尝试发来的 `status` / `question` / `answer` 会返回 `{ stale: true }`，消息记录保留但不影响当前任务。

## API

```http
GET  /api/work/runs/:id/workers          # 任务 + 每次尝试 + 闸门 + 最近消息
POST /api/work/runs/:id/tasks            # { title, ticketId?, dependsOn?, gate? }
POST /api/work/tasks/:id/dispatch        # { executorId?, workerId?, workspaceId? }
POST /api/work/tasks/:id/gates           # { title }
POST /api/work/gates/:id/resolve         # { decision: allow|deny, by?, note? }
POST /api/work/dispatches/:id/messages   # { kind: status|question|answer|heartbeat, body? }
GET  /api/work/dispatches/:id/messages
POST /api/work/dispatches/:id/heartbeat
POST /api/work/dispatches/:id/worker-done # { outcome: succeeded|failed, exitCode?/confirmedExit?, summary? }
```

## CLI

```bash
lagent workers list --run <runId>
lagent workers task --run <runId> --title "迁移配置" [--gate "确认已备份"] [--depends-on a,b]
lagent workers dispatch <taskId> [--executor codex] [--worker w1] [--workspace ws1]
lagent workers done <dispatchId> --outcome succeeded --exit-code 0 --summary "完成"
lagent workers message <dispatchId> --kind question --body "旧字段保留吗？"
lagent workers message <dispatchId> --kind answer --body "保留"
lagent workers heartbeat <dispatchId>
lagent workers messages <dispatchId>
lagent gates list --run <runId>
lagent gates resolve <gateId> --decision allow --note "已备份"
```

## 界面

运行详情页新增「执行尝试」：

- 每个 Task 列出其 Dispatch：状态、执行器、工作区、最后活动时间；
- `awaitingQuestion` 的 Dispatch 直接给回答输入框；
- 未决议闸门给「允许 / 拒绝」按钮；
- Task 关联工单可一键跳转。

服务端关闭协议时，这块整体不显示，运行详情其余内容不变。

## 兼容与迁移

- 开关默认开启；设为 `0` 后只是不注册旁路记录，旧 ticket 流程照常跑。
- 事件类型为 `orchestration`，旧客户端忽略未知事件。
- 建议先在评测或内测环境打开，确认 worker 回报语义后再用于主线。

## 测试

- `server/orchestration.test.js`：重试后旧回报、提问/回答、失联与退出证明、闸门幂等与冲突、依赖。
- `server/orchestration-routes.test.js`：HTTP 全流程与关闭开关。
- `cli/cli.test.mjs`：CLI 请求体与退出码 0 的处理。
