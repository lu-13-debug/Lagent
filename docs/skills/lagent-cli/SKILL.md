---
name: lagent-cli
description: 用 lagent 命令行操作 Lagent 指挥台：查状态、建工单、看工作区 diff、发批注、合并。需要从终端或脚本驱动 Lagent、而不是点界面时使用。
---

# 用 lagent CLI 驱动 Lagent

CLI 和桌面端共用同一套 API 与状态机。你在这里做的操作，用户打开界面就能看到。

## 先确认连接

```bash
lagent doctor --json
```

- `checks` 里出现 `level: "error"` 的项先别往下做，把 `detail` 报给用户。
- `warn` 项（例如执行器未登录）不阻断，但要在结果里提一句。

本地默认 `http://127.0.0.1:3001`，不用登录。云端先 `lagent login --url <地址> --username <用户>`；脚本场景用 `LAGENT_URL` + `LAGENT_TOKEN`。

## 输出契约

- 加 `--json` 时 stdout 只有一行：`{"ok":true,"result":...}`。不要假设它有多行，也不要往 stdout 混别的东西。
- 失败时 stderr 是 `error: <CODE>: <message>`，退出码 1。按 `CODE` 分支处理，不要匹配中文文本。
- 不加 `--json` 时是人类可读格式，只适合直接给用户看，不适合解析。

## 做什么用什么命令

| 目的 | 命令 |
| --- | --- |
| 总览 | `lagent status --json` |
| 找项目 | `lagent projects list` |
| 建写任务 | `lagent tickets create --project <id> --command "..." --executor codex` |
| 等结果 | 加 `--wait --timeout 600` |
| 看待评审改动 | `lagent workspaces diff <workspaceId> --json` |
| 给行级意见 | `lagent reviews add --workspace <id> --file <路径> --line <新行号> --body "..."` |
| 把意见发回执行器 | `lagent reviews send --workspace <id> --executor codex` |
| 合并 | `lagent workspaces merge <id> --confirm` |

## 不能替你做的事

这些动作即使命令能跑通，也必须先拿到用户明确同意：

- `workspaces merge ... --confirm`：会改动主工作区。
- `tickets approve/reject`、`runs approve`：审批是产品核心，不能代签。
- `workspaces delete --delete-branch`：会删分支。
- `tickets stop`：会中断正在跑的 Agent。

用户没说“合并/批准/删除”，就停在“给出 diff 和批注”这一步。

## 工作区与评审的注意事项

- 写任务完成后工单进入 `awaiting_review`，工作区停在 `review`。**不会自动合并**，这是设计。
- `reviews send` 只发未发送或发送后又改过的批注；返回的 `ticketId` 是新派发的工单，不是原工单。
- 批注锚定可能失效：`status: "stale"` 的批注发不出去。先 `reviews list --status stale` 看看，再决定重新 `add` 还是 `resolve`。
- 提示词上限 3000 字。批注多时 `send` 报 `PROMPT_TOO_LONG`，分批发送。
- `--wait` 超时不等于失败：看 `timedOut` 字段和工单实际状态，不要自行断言“已完成”。

## 典型流程

```bash
# 1. 建任务并等待
lagent tickets create --project p1 --command "给结算页加空状态" --wait --json
# result.ticket.status 可能是 completed / awaiting_review / failed

# 2. completed 或 awaiting_review 时看改动
lagent workspaces list --project p1 --json
lagent workspaces diff <workspaceId> --json

# 3. 有意见就写批注，发回给执行器
lagent reviews add --workspace <workspaceId> --file src/pay.tsx --line 42 --body "空数组时也要显示文案"
lagent reviews send --workspace <workspaceId>
# 4. 等新一轮完成后复查；确认无误再问用户是否合并
```

更多细节见 `docs/lagent-cli.md`。
