# lagent CLI

`lagent` 是 Lagent 指挥台的命令行入口。它不直接操作数据库、不自己执行任务，只是把本地或云端的 HTTP API 包一层，方便脚本、CI 和其他 Agent 用同一条路径创建工单、看工作区、发批注。

设计约束：

- **零依赖**：只用 Node 内置模块，Node ≥ 22（与主程序一致）。
- **薄封装**：每个命令对应一个已有 API，不新造语义。审批、合并等动作仍要显式确认。
- **机器可读**：`--json` 时 stdout 只有一行 `{"ok":true,"result":...}`，日志和错误都走 stderr。
- **失败可判定**：错误格式固定为 `error: <CODE>: <message>`，退出码非 0，不打印堆栈。

## 安装与运行

仓库内可直接运行：

```bash
node cli/index.mjs status
# Windows 也可以
scripts\lagent.cmd status
```

`package.json` 已声明 `"bin": { "lagent": "cli/index.mjs" }`，全局安装后即可用 `lagent`：

```bash
npm link          # 开发时
npm install -g .  # 或安装当前目录
```

## 连接与认证

地址和凭据的优先级：**显式参数 > 环境变量 > 登录会话 > 默认值**。

| 来源 | 地址 | 凭据 |
| --- | --- | --- |
| 参数 | `--url` | `--token` |
| 环境变量 | `LAGENT_URL` | `LAGENT_TOKEN` |
| 登录会话 | 会话文件里保存的 url | 会话文件里的 Cookie |
| 默认 | `http://127.0.0.1:3001` | 无 |

本地默认不需要登录。云端（例如 `https://lagent.site`）可以用：

```bash
lagent login --url https://lagent.site --username alice
lagent status
lagent logout
```

会话保存到以下位置之一（只存 Cookie 和地址，不存密码）：

1. `LAGENT_CLI_SESSION` 指定的文件；
2. Windows：`%APPDATA%\Lagent\cli-session.json`；
3. 其他系统：`~/.config/lagent/cli-session.json`。

Cookie 只在同一地址下使用：会话记录的是 `https://lagent.site`，又用 `--url http://127.0.0.1:3001` 访问时，不会把云端 Cookie 发给本地服务。

## 命令

### 状态与体检

```bash
lagent status [--json]     # 服务版本、执行器可用数、工单概览
lagent doctor              # 服务、网络延迟、工作台、执行器、Node、Git、磁盘
lagent doctor --bundle [--out <文件>]   # 额外生成诊断包
```

`doctor` 有阻断项时返回非 0；只有警告（例如某个执行器未登录、磁盘不足、Node 低于 22、服务响应超过 1.5 秒）时返回 0，但会把 `!` 项列出来。

诊断包默认写到当前目录的 `lagent-diagnostic-<时间>.json`（权限 0600），只包含版本、平台、检查结果、执行器安装/登录状态与工单状态计数；**不含提示词、命令输出、Cookie、令牌或项目路径**。服务不可达时仍会检查本机环境并生成诊断包，方便排查。

### 项目、执行器、记忆与例程

```bash
lagent projects list
lagent projects get <projectId>
lagent agents list
lagent memory search --project <projectId> --query "结算"
lagent memory save  --text "结算页金额以分为单位" [--type decision|finding|constraint]
lagent memory list  --project <projectId>
lagent routines list
lagent routines run <routineId>
```

`memory search/list` 读的是项目档案的记忆摘要；`memory save` 写入的是当前用户的候选记忆（scope = project，status = candidate），不绑定具体项目，仍需主程序里的正常流程确认，CLI 不绕过这一步。

### 工单

```bash
lagent tickets list [--status <状态>] [--limit 30]
lagent tickets get <ticketId>
lagent tickets create --project <projectId> --command "修复结算页空状态" \
  [--executor codex] [--wait] [--timeout 600] [--interval 1]
lagent tickets approve|reject|stop|retry|resume|skip <ticketId>
lagent tickets action <ticketId> <动作>
```

`--wait` 会轮询到终态（`completed` / `failed` / `blocked` / `cancelled` / `rejected` / `awaiting_review`）。超时不会被当成成功：`--json` 输出里 `timedOut: true`，工单状态照原样返回。写任务会像 UI 一样自动进入隔离工作区。

### 编排运行

```bash
lagent runs list [--limit 20]
lagent runs create --goal "把周报导出为 PDF" [--project <projectId>]
lagent runs get <runId>
lagent runs approve <runId> [--decision approve|deny]
lagent runs cancel <runId>
```

### 工作区

```bash
lagent workspaces list [--project <id>] [--status active|ready|working|review|failed|merged]
lagent workspaces create --project <id> [--name "说明"] [--ticket <ticketId>] [--start-ref <ref>]
lagent workspaces diff <workspaceId> [--base start|head] [--patch]
lagent workspaces commit <workspaceId> [--message "说明"]
lagent workspaces merge <workspaceId> --confirm [--strategy squash|no-ff] [--message "说明"]
lagent workspaces delete <workspaceId> [--delete-branch]
lagent workspaces prune [--days 7]
```

- `status=active` 是 `ready`/`working`/`review` 的别名，与旧 UI 兼容。
- `merge` 必须带 `--confirm`，否则本地就返回 `CONFIRM_REQUIRED`，一个请求都不发。合并只做本地 git 操作，**不 push**。
- `merge` 要求工作区和主工作区都干净，并且工作区已提交；冲突会自动中止，原状态保留。
- `prune` 只清理超过 `--days` 天且不在 live 状态的工作区。

### 行级评审

```bash
lagent reviews list   --workspace <workspaceId> [--status open|resolved|stale]
lagent reviews prompt --workspace <workspaceId>
lagent reviews send   --workspace <workspaceId> [--executor codex]
lagent reviews add    --workspace <workspaceId> --file src/a.ts --line 12 --body "这里要判空"
lagent reviews resolve|reopen|delete <reviewId>
```

也可以把 `--workspace` 换成 `--thread <threadId>`，用于直接模式（没有工作区，走检查点 diff）。

- 批注锚定在 `line + lineHash`；代码移动后服务端会尝试在 ±50 行、再全文件里重新定位，定位不到就标 `stale`。
- `send` 只发送未发送或发送后又改过的批注，一次派发一个工单。
- 提示词有长度上限（3000 字），超了返回 `PROMPT_TOO_LONG`，需要分批发送。

## 脚本用法

```bash
# 1. 新建工单并等到终态，取工单号
id=$(lagent tickets create --project p1 --command "补一个导出按钮" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).result.ticket.id))")

# 2. 有工作区就出 diff
lagent workspaces diff "$id" --json

# 3. 合并必须显式确认
lagent workspaces merge "$id" --confirm
```

退出码：

| 码 | 含义 |
| --- | --- |
| 0 | 成功（含 `doctor` 只有警告） |
| 1 | 用法错误、连接失败、接口报错、`doctor` 有阻断项 |

## 与桌面端的关系

CLI 与桌面端共用同一套路由和状态机，因此：

- 桌面端能看到 CLI 建的工单和工作区，反过来也一样；
- CLI 不会改变隔离策略、审批规则或执行器白名单，这些仍由 `work-policy` 和服务端配置决定；
- `--json` 的 `result` 直接来自 API 响应，字段含义以 `docs/api-contract.md` 和 `src/superagent.ts` 的类型为准。

## 已知限制

- 只支持 Node ≥ 22，因为服务端用了 `node:sqlite`，CLI 与它保持同一运行时。
- 没有交互式 TUI，所有确认都靠参数（`--confirm`）。
- 不支持流式输出：`tickets create --wait` 是轮询，不是订阅事件。
