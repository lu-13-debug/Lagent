# 记忆分层 P0（ADR）

状态：已实现，默认关闭。日期：2026-12-07。

## 背景

Lagent 已有两层记忆：

- `project-memory`：每次工单结束自动记录改动、待办与失败反思，注入项目会话。
- 用户记忆 `memory`：候选/确认的用户级事实，由用户手动维护。

这两层解决不了「同一项目的经验规则反复重学」：自动记录是流水账，模型总结不可追溯；失败反思只按执行器聚合，缺少来源事件。P0 增加一层**可追溯的项目经验笔记**：执行结束后只产出候选，人工确认后才注入新会话；注入内容有硬上限；可回滚到任意历史注入快照。

P0 不包含：自动确认、定时 dreaming、多 Agent 一页一写、Wiki/representations。

## 开关

两层开关，默认都关闭：

| 层级 | 配置 | 默认 | 作用 |
| --- | --- | --- | --- |
| 全局 | `LAGENT_MEMORY_LAYERS=1` | 关闭 | 注册记忆路由、启用捕获与注入 |
| 项目 | `memory-setting.enabled` | 关闭 | 只影响指定项目 |

全局关闭时相关 API 返回 404；全局开启但项目未启用时，读取笔记/快照与审批返回 403 `MEMORY_LAYERS_DISABLED`，项目设置接口本身仍可读写，否则用户无法打开开关。

注入上限可调：

- `LAGENT_MEMORY_INJECT_MAX_LINES`，默认 200。
- `LAGENT_MEMORY_INJECT_MAX_BYTES`，默认 8192。
- `LAGENT_MEMORY_INJECT_MIN_CONFIDENCE`，默认 0.5；低于阈值的 confirmed 不注入。
- `LAGENT_MEMORY_DREAM_STALE_LIMIT`，默认 3；连续这么多次找不到来源才转待复核。
- `LAGENT_MEMORY_DREAM_INTERVAL_MS`，默认 0（关闭）；正数时按该间隔对所有已启用记忆的项目跑一次来源复核。
- `LAGENT_MEMORY_DREAM_ON_START=1`，默认关闭；调度器启动时先跑一轮，再进入间隔循环。
- `LAGENT_MEMORY_CAPTURE_V2=1`，默认关闭；候选抽取降噪（只从最终执行阶段取、过滤变更流水与通用标题、只用本次 diff 归因、每会话最多 2 条且 trap 独占名额）。关闭时行为与旧版一致。
- 行数与字节先到者为准；细节只放前 6 条，其余在索引里保留一行规则摘要。

## 数据流

```
工单结束（completed/failed/blocked）
  └─ recordProjectMemory
       └─ memoryCapture.afterRun（setImmediate，异步、不阻塞响应）
            ├─ 只处理项目工单且存在 run-event 段
            ├─ 生成固定形状：规则 / 证据（run + event 段）/ 陷阱
            ├─ 过滤密钥、隐私标识、瞬时状态；命中则跳过
            ├─ content_hash 去重（证据行不参与）
            └─ memory_notes.status = candidate   ← 绝不自动确认

人工审批
  └─ POST /api/work/memory-notes/:noteId/decision
       ├─ approve：candidate/needs_review → confirmed，写 last_approved_at，同内容旧笔记 superseded
       │    └─ 立即编译注入快照
       ├─ retire：confirmed/needs_review → retired，保留来源，不再注入
       └─ reject：candidate → rejected

项目会话启动
  └─ projectExecutorInput
       ├─ 存在可注入笔记：使用 memoryInjection.blockFor，旧 projectMemoryContext 让位
       ├─ 没有可注入笔记：沿用旧 digest/playbook
       └─ 注入块进入执行器 prompt（内置模型与外部 CLI 共用同一条输入组装路径）
```

### 候选提取规则

- 来源必须来自真实 `run-event`：无事件段直接放弃，不落库。
- 标题、正文、陷阱由工单摘要与执行结果确定性生成，不调用模型，P0 无额外 token 成本。
- `kind`：失败/阻塞 → `trap`；完成且有改动文件 → `rule`；其余 → `decision`。
- `confidence`：完成 0.7，失败/阻塞 0.6；确认后不会自动升高。
- 过滤三类内容：
  - 密钥/令牌/密码：复用 `bot-profile.containsSecret`。
  - 隐私标识：`user_id`、`order_id`、订单号、手机号、身份证、银行卡等。
  - 瞬时状态：`cwd=/...`、`pid=123`、`余额：123`、`当前页面：...` 等带具体值的形态；只讨论「余额口径」这类概念不拦截。
- 日志只记录 `{event, projectId, noteId, kind}` 或错误码，不打印笔记正文。

### 注入编译

- 只读取 `status='confirmed'`、未过期且 `confidence >= LAGENT_MEMORY_INJECT_MIN_CONFIDENCE` 的笔记；`needs_review` / `retired` / `superseded` 永不注入。
- 头部是索引与 `memory://note/<id>` 链接，每条索引带一行规则摘要；下面是前若干条细节。
- 内容不含编译时间，因此同内容重复编译会复用快照；时间只存在 `injected_snapshots.compiled_at`。
- 新快照通过 `previous_snapshot_id` 串成链。
- 没有可注入笔记时注入块为空，`memory-context` 继续返回旧 digest / 失败教训；第一条 confirmed 出现后才切换。
- `blockFor` 的复用条件：快照中的笔记当前仍存在且仍可注入，且快照编译时间不早于最近一次用户批准时间。

### 回滚、固定与手动重编译

回滚不删除历史，也不修改旧行：

1. 取目标快照的 `content / note_ids / bytes / hash`。
2. 新建一份「当前快照」，`previous_snapshot_id` 指向回滚前的最新快照，并标记 `pinned=1`。
3. pin 只豁免 `superseded`：快照内笔记被 supersede 后旧注入仍保留。任一条笔记变为 `retired` / `needs_review` / `rejected`、低于置信度阈值、已过期或已删除，pin 立即失效，按当前可注入笔记重编译；没有可注入笔记时返回空，旧 digest 接管。
4. 新笔记被批准（`last_approved_at` 晚于快照编译时间）时 pin 让位，新快照包含新笔记；dreaming 只更新核对时间，不解除 pin。
5. `POST /api/work/projects/:id/memory-recompile` 强制新建一份非 pinned 快照，忽略 pin 与同 hash 复用；没有可注入笔记时返回 `{ snapshot: null }`。

这样审计链完整，回滚可再次回滚。

## 数据库

DDL 在 `server/store.js` 的 `SCHEMA` 中，使用 `CREATE TABLE IF NOT EXISTS`，随 Store 打开幂等执行。

- `memory_notes`：笔记主体，含 `provenance_run_id / provenance_thread_id / provenance_event_from / provenance_event_to / content_hash / status / last_verified_at / last_approved_at / stale_checks / supersedes_id`。
- `injected_snapshots`：每次注入的完整内容、笔记 id、字节数、哈希、前序快照与 `pinned`。
- `dream_runs`：手动核对记录，P0 只写触发方式、输入笔记与结果。

回滚方式：

```bash
node scripts/memory-migrate.mjs --verify   # 检查表与索引
node scripts/memory-migrate.mjs --down     # 删除三张表（先回退代码）
```

## API

所有路由在全局开关打开时注册。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/work/projects/:id/memory-settings` | `{projectId,enabled,updatedAt}` |
| PUT | `/api/work/projects/:id/memory-settings` | `{enabled:boolean}`，项目未启用也可写 |
| GET | `/api/work/projects/:id/memory-notes?status=&limit=` | `{notes,stats}`，默认按候选优先排序 |
| POST | `/api/work/memory-notes/:noteId/decision` | `{decision:'approve'\|'reject'}`；批准后返回 `{note,snapshot}` |
| GET | `/api/work/projects/:id/injected-snapshots?limit=` | 不含 `content` |
| GET | `/api/work/projects/:id/injected-snapshots/:snapshotId` | 含 `content` |
| POST | `/api/work/projects/:id/injected-snapshots/:snapshotId/rollback` | `{snapshot}` |
| POST | `/api/work/projects/:id/memory-dream` | 手动来源复核，`{dream:{checked,verified,stale}}` |

错误码：

- `MEMORY_LAYERS_DISABLED`（403）：项目未启用。
- `MEMORY_NOTE_NOT_FOUND` / `MEMORY_SNAPSHOT_NOT_FOUND`（404）。
- `MEMORY_NOTE_NOT_CANDIDATE`（409）：重复审批或非候选。
- `INVALID_ARGUMENT`（400）：请求形状不合法。

## 手动 dreaming（P0）

`dreamOnce` 对每条已确认笔记检查其来源是否仍能命中 `run-event`：

- 有 `provenance_thread_id`：匹配 `threadId + seq 区间 + owner`。
- 没有 `provenance_thread_id`：匹配 `runId/ticketId + seq 区间 + owner`，不允许只凭全局序号命中。
- 命中：更新 `last_verified_at`，清零连续 stale 次数。
- 未命中：置信度 -0.2；连续 `LAGENT_MEMORY_DREAM_STALE_LIMIT`（默认 3）次后转 `needs_review`，从注入层移除，但保留行与来源。

`dream_runs` 只记录本次核对，不产生新的笔记。批准动作只写 `last_approved_at`，不写 `last_verified_at`；UI 分别显示「批准于」和「最后核对」。

## 定时 dreaming（P1）

`server/work/memory-dream-scheduler.js` 只负责触发已有 `dreamOnce`，不自动确认、不生成新笔记。

- 默认关闭；`LAGENT_MEMORY_DREAM_INTERVAL_MS` 为正数时启动，`LAGENT_MEMORY_DREAM_ON_START=1` 可先跑一轮。
- 每轮遍历 `engine.listProjects()`，只处理 `memory-setting.enabled=true` 的项目。
- 单个项目失败只写一条 `work-audit`（`memory/dream-scheduled`），不阻断其它项目，也不把笔记正文写进日志。
- 调度器随 WorkEngine 关闭一起停止；定时触发只把 `dream_runs.trigger` 写成 `scheduled`。

## 退役

- `confirmed` / `needs_review` 可由用户手动退役为 `retired`：写 `valid_to`，保留来源与审计，不再注入。
- `needs_review` 可以重新确认回 `confirmed`，同时清零连续 stale 次数；也可以直接退役。
- 不自动删除任何笔记；删除只发生在删除整个项目时。

## 作用范围

`memory_notes.scope` 支持四层，`scope_key` 记录绑定对象：

| scope | 可见范围 | scope_key |
| --- | --- | --- |
| `project` | 当前项目 | 空 |
| `user` | 同一 owner 的所有项目 | 空 |
| `agent` | 当前项目内指定执行器 | 执行器 ID，例如 `codex` |
| `session` | 当前项目内指定会话 | 会话 ID |

- 注入时始终包含 `project` 与 `user`；只有调用方给出 `agentId` / `sessionId` 时才包含对应 `agent` / `session` 笔记。
- 项目公共快照不写入 agent / session 笔记；存在匹配的绑定笔记时按当前上下文即时编译，避免别的 Agent 看到。
- 已确认笔记可在项目记忆页调整范围；`scopeKey` 只允许字母、数字与 `_ : . @ -`。
- 同一内容在不同范围各自去重，不会因为提升范围被误判为重复。

## 记忆页

- 表 `memory_pages`：标题、正文、双链、关联笔记、writer、version 与内容哈希。
- 一页一主：首次写入的 `writer` 之后不能换人；不同 writer 覆盖同一标题返回 409 `MEMORY_PAGE_WRITER_MISMATCH`。
- 并发写：更新时带 `expectedVersion`，版本不一致返回 409 `MEMORY_PAGE_CONFLICT`。
- 双链：正文里的 `[[标题]]` 解析成 `links`；`GET /memory-pages` 同时返回 `backlinks` 与 `dangling`。
- 注入：记忆页只进索引与双链，不把整页正文塞进每次 prompt；快照的 `page_ids` 记录本次实际引用的页。
- 页面变化会强制重编译注入快照；删除只允许该页 writer 执行。

## 评测

`node scripts/memory-eval.mjs` 独立于 `server/eval`，使用固定 fixture：

- `scripts/fixtures/memory-eval/tasks.json`：3 个可复现任务，其中 2 条有帮助的新鲜笔记、1 条已失去来源的错误笔记。
- 四组：memory off/on × dreaming off/on。
- 指标：成功率、步数、估算 tokens、人工介入、仍被信任的过期笔记、错误笔记事故、注入字节。
- 输出控制台表格与 `artifacts/memory-eval.json`（`artifacts/` 已被 gitignore）。

预期形态：memory on 但未 dreaming 时，错误笔记会被信任并造成事故；dreaming 后将过期笔记降到阈值以下，事故归零、步数下降。memory off 时 dreaming 不执行，两列相同。

## 风险与边界

- 确定性提取没有语义理解，只能抓住「有事件段、可复用」的短规则；更复杂的整理留给 P1/P2。
- 注入仍以文本块进入 prompt，外部 CLI 与内置模型的实际遵守程度依赖执行器；评测只覆盖固定仿真，不能拿这些数字做产品决策。
- 回滚固定的是注入内容，不恢复笔记状态；若需要同时回退笔记，走审批/替换/退役流程。
- `needs_review` 需要人工处理，不会自动恢复；连续 stale 的判定依赖来源事件仍被保留（run-event 有保留期）。
- P0 不修改用户的 `CLAUDE.md` / `AGENTS.md`，也不写外部 CLI 配置文件；所有注入只发生在 Lagent 的会话输入里。
- 上线前仍需用真实任务做 A/B；当前 2×2 脚本只是链路 smoke harness。
