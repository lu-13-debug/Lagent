# Agent 模式增强说明

本文记录 2.3.0 之后在 Agent 执行链路上增加的四组能力，以及仍然接受的已知风险。
所有开关默认关闭；关闭时行为与 2.3.0 一致。

## 停滞与错误熔断

- `LAGENT_AGENT_STALL_LIMIT`（默认 3）：连续拿到相同工具结果达到上限后停止本轮，返回 409 `AGENT_STALLED`。
- `LAGENT_AGENT_ERROR_STREAK`（默认 3）：连续工具失败达到上限后停止本轮，返回 409 `AGENT_ERROR_STREAK`。
- 写操作成功后重置相同结果计数；任意一次成功重置错误计数。
- 停止只写活动记录，不自动重试，避免把同一轮失败放大成多轮成本。

## 手动重新规划

- 开关：`LAGENT_PLAN_REPLAN=1`，默认关闭；关闭时引擎与路由都返回 404。
- 入口：`POST /api/work/plans/:id/replan`，请求体 `{ fromStep?, reason? }`。
- 只允许失败或已取消的计划；最多重规划 2 次；已经产生后继计划的旧计划不能再次重规划。
- 生成的是后继计划：原计划标记为 `cancelled`，新计划只包含剩余步骤，并写入
  `replanOf`、`replanFromStep`、`replanCount`；已完成步骤不会重跑。旧计划投影带
  `replannedTo`，计划详情据此提供「查看后继计划」。
- 第二次重规划会沿 `replanOf` 链合并更早计划已完成步骤的摘要，按标题去重并限制条数。
- 并发请求只有一个能落库，落败方创建的计划与工单会被清理，避免孤儿计划；清理成功时写
  `plan/replan-orphan` 审计，`reason` 记录被清理的 planId。
- 新计划默认 `autoRun=false`，由用户确认后再执行。
- 不做自动重规划；规划器只接收已完成步骤、失败原因与剩余约束作为上下文。

## 外部内容护栏

- MCP 输出与网页内容会标记为不可信来源；复制到 `run_command` 等执行参数时请求人工确认。
- 拒绝后动作不会落盘，结论会回写给模型。
- MCP 工具输出按上下文上限截断；只读权限下不加载、不调用 MCP 工具。
- 审批过期与重复决议都会被拒绝。

## 记忆来源信任与 MCP 配置哈希

- `memory_notes.sourceTrust` 取值 `internal` / `external` / `mixed`，只用于审批提示。
- 计算规则：活动记录里出现 `mcp__` 工具调用、Codex 的「MCP 工具」调用，或执行器是
  `browser` / `github`，记为消费过外部内容；同时还有本地工具或文件改动时记为 `mixed`。
  MCP 痕迹会单独查询，不受最近活动条数限制；活动超过 32KB 被截断时，落库的 payload 会带
  `containsMcp: true`，因此较早或靠后的 MCP 调用不会因为预览截断而丢失。
- CLI 执行器的网络访问按命令段判断：剥掉 `sudo` / `env` / `command` / `nohup` / `time` / `xargs` 包装后，
  识别 `curl` / `wget` / `http` / `httpie` / `invoke-webrequest` / `iwr` 的 URL，`ssh` / `scp` / `sftp` /
  `rsync` / `nc` / `telnet` 的远端主机，`git` 的 `clone` / `fetch` / `pull` / `push` / `submodule` /
  `ls-remote`，以及 `npm` / `pnpm` / `yarn` / `pip` / `uv` / `cargo` / `go` / `dotnet` / `docker` / `brew` /
  `apt` / `choco` / `winget` 的安装、发布或拉取子命令。目标只指向 `localhost` / `127.x` / `::1`、
  `git clone` 的本地路径或 `file://`、`npm --offline`，以及 `echo` 文本不算外部内容。
- 审批面板对 `external` / `mixed` 显示「来源含外部内容」；不自动降级、不自动驳回，
  也不改变注入正文与置信度。
- 保存 MCP 服务器时展示命令、参数与来源（手动添加 / 插件）。配置写入时记录配置哈希；
  同名服务器的命令、参数、环境变量、网络白名单或工具范围变化时，必须带 `confirmChange: true`
  重新保存，否则返回 409 `MCP_CONFIG_CHANGED`。升级前的旧配置没有哈希时，会按现有字段补算后再比较。
- 工具范围由显式的 `toolsMode` 决定：`all` 放行服务器发现的所有工具（含以后新增），
  `list` 只放行 `tools` 白名单，`none` 完全不暴露。旧配置没有 `toolsMode`：
  有白名单按 `list`、没有按 `all`，保持升级前语义；新保存总是写入该字段。
- 编辑同名服务器会保留原有工具范围与启停状态；测试连接总是发现全部工具，
  不受已保存白名单影响，勾选后保存当前选择。插件更新改变 MCP 命令、参数或工具范围时，
  更新接口返回 409 `MCP_CONFIG_CHANGED` 并列出变化，确认后才替换；其余变化仍写进 `warnings`。

## 已知风险（本阶段不处理）

- MCP 服务器的网络 allowlist 默认关闭（`LAGENT_MCP_NETWORK_ALLOWLIST=1` 开启）且只是尽力而为：
  开启后按服务器注入代理环境变量并在参数层检查明文 URL，但子进程可以不读代理、直接连 IP
  或自行派生进程绕过，不是安全边界。细节与限制见 `docs/mcp-allowlist.md`。
- 外部内容识别是启发式的：MCP 活动、`browser` / `github` 执行器，以及上面列出的 CLI 命令族是主要信号。
  仍可能漏判：解释器脚本（`node -e`、`python -c`、`bash script.sh`）、shell 函数与别名、变量拼接出来的
  命令与 URL、无 scheme 的裸主机名，以及 `git` 通过配置里的远端子命令。漏判只影响提示，不影响执行。
- `sourceTrust` 是提示字段，不是强制隔离；已确认的记忆仍按原规则注入。
