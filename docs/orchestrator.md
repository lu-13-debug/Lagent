# 任务编排器（orchestrator）

一次「深度编排」把一句话目标变成一条可追踪的执行链：

```
分析任务 → 拆解步骤 → 等你批准 → 逐步分发给合适的 Agent → 验证结果 →（不过就返工，最多 2 轮）→ 汇总
```

## 边界原则

**工单是执行与审计的唯一真相，编排器只决定「下一步做什么」。** 编排器不保存执行输出、不做审批、
不自己写文件——它建工单、等工单到终态、把结果写进自己的运行记录。这样：

- 审批、权限、改动快照、执行记录都沿用既有那套，没有第二份状态；
- 关掉编排器（`LAGENT_ORCHESTRATOR=legacy`）时，旧流程完全不受影响；
- 运行记录丢了也不影响项目历史，反过来也不会有「编排器说成功、工单说失败」的分裂。

## 模块

| 文件 | 职责 |
| --- | --- |
| `server/work/orchestrator/index.js` | Mastra 工作流、分发、等待工单、返工循环、汇总 |
| `server/work/orchestrator/templates.js` | 四套任务模板与关键词识别、返工步骤 |
| `server/work/orchestrator/capabilities.js` | 每个执行器能做什么，据此分配步骤 |
| `server/work/orchestrator/acceptance.js` | 从项目现状推断可执行的验收命令或产物清单 |
| `server/work/orchestrator/runs.js` | 运行记录的读写（kind `work-run`） |

Mastra 只负责「步骤顺序 + 挂起/恢复」，状态落在自己的 SQLite（`data/orchestrator.db`，可用
`LAGENT_RUN_DB` 改），不写 Mastra 的 memory，也不依赖它的 agent。

## 状态机

```
drafting ──→ awaiting_approval ──→ running ──→ verifying ──→ completed
                    │                   ↑           │
                    │                   └── repairing ┘
                    ├──→ cancelled       （验证不过，最多 2 轮）
                    └──→ failed / interrupted
```

`interrupted` 只出现在进程重启后：没人会继续推进那些运行，启动时统一标掉，由人决定重跑。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/work/orchestrator` | `{ enabled }`，前端据此决定是否显示开关 |
| GET | `/api/work/runs?limit=20` | 最近的运行（含步骤与黑板） |
| POST | `/api/work/runs` | `{ goal, projectId?, chatId?, templateId? }` → 起一次运行 |
| GET | `/api/work/runs/:id` | 单次运行 |
| POST | `/api/work/runs/:id/approve` | `{ decision: 'approve' \| 'reject' }` |
| POST | `/api/work/runs/:id/cancel` | 取消（已经派出去的工单不回收） |

目标长度 1–300 字；`projectId` 给了就在该项目的目录里干活，每个执行器各有一条子对话。

`templateId` 可选：给了就按这套模板拆（`code-change` / `data-analysis` / `research` / `ops`），不再按
关键词猜；给了不存在的模板直接 400，不会悄悄退回自动识别。运行记录里 `templateChoice` 记下这次是手选
还是自动识别。

## 能力路由

每个执行器声明 `reads / writes / commands / browser / github / summarize / parallelSafe / weight`，
模板步骤用 `need` 声明要求，`pickExecutor` 先按 `need` 过滤，再按偏好序与权重挑一个。挑不到就退回
`model`（内置 Agent）；连它都不可用时该步骤失败并如实记录，不会假装成功。

## 验收

默认关闭；`LAGENT_ORCH_ACCEPTANCE=1` 时，规划阶段会从项目里推断一条可执行的验收命令，写进验证步骤：

- `package.json` 的 `scripts` 按 `test → build → lint → typecheck → check` 取第一个存在的，命令固定为
  `npm test` / `npm run <name>`，不执行脚本内容里拼出来的任意命令；
- 没有 npm 脚本时按 `pyproject.toml` / `pytest.ini` / `tox.ini` → `python -m pytest`，`Cargo.toml` →
  `cargo test`，`go.mod` → `go test`；
- 命令只挂在验证步骤。实现步骤只核对目标里点名的文件是否真的出现，避免同一次运行把测试跑两遍。

派单时命令随工单下发（`verify` + `verifyDeferred`），但自动验收推迟到编排器拿到回执之后：工单的
`completed` 只代表执行器说完了，验证步骤仍会真正跑一遍命令，以退出码为准。没通过就进入返工循环；
拿不到可执行命令时退回模型验收，行为与关闭时一致。

每步还带 2–3 条完成清单（模板默认值），派单时附在提示词末尾。运行结束的 digest 会统计「验收 X/Y
通过」；清单只保证已随步骤下发，逐项完成情况仍需人工核对，不冒充自动结论。

## 黑板

运行期间的关键决策（模板判定、分配理由、验证结论）写进 `run.board`（上限 200 条），前端只显示最近
3 条。成功结束时 `run.digest` 是这次运行的总结；项目记忆仍由 `project-memory` 在执行完成后写入，
两者不重复。

派发每一步时，会把黑板切成「已决策 / 未决 / 证据」三栏，按当前步骤与字符预算拼在**提示词末尾**：
未决优先（失败的验收、当前步骤），其次已决策（模板判定、执行人分配、已完成结果），最后是证据
（步骤记录与通过的检查）。预算不够时先砍较早的证据，不把失败项挤掉。摘要放在末尾是为了工单标题
仍取这一步的任务本身——标题走 `command({ title })`，不从整段提示词里截。

## 返工

验证不过就插一条「修掉问题」步骤重跑验证，最多 2 轮。如果返工后回执的状态、退出码与输出摘要都和
上一轮一样，说明这条路走不通，直接停下并记「返工后结果没有变化」，不做重复的失败。

## 打开与关闭

- 默认开启。
- `LAGENT_ORCHESTRATOR=legacy` → 关闭（`POST /api/work/runs` 返回 503，前端隐藏「深度编排」开关）。
- 前端开关状态存在 `localStorage['lagent.orchestrate.v1']`，按人而不是按对话。