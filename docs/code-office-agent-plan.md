# 代码 / 办公 Agent 分工与定时任务：修改计划

状态：已完成 24 项、已取消 2 项（P0 14/15、P1 5/6、P2 5/5；R2-5 已完成本地 fixture 联调，真实外部站点联调待提供测试环境，未访问外部站点；2026-12-15 用户确认取消 R0-9 与 R1-3，随 2.7.0 提交）
基线：2.5.0，`main` HEAD `a166570`（2026-12-12）；2026-12-15 发布 2.7.0
关联调研：`D:\workspace\knowledge-base\wiki\outputs\Lagent 代码与办公 Agent 分工调研.md`
与决策记忆的关系：`docs/decision-memory-proposal.md` 已完成 P0–P3（20/20，2026-12-15），决策事件、规则与工具统计等同样复用 `entities` 集合，不新增 SQLite 表；两者共用决策事件存储约定（见第 2 节）。
多 Agent 执行链：2026-12-13 并入 R0-10–R0-15（原 20 个单元扩为 26 个）。这 6 个单元与 R0-2 / R0-3 / R0-4 同一条主链，解决「计划里写了 A/B 分工，实际只派 claude-code」的问题。

## 0. 目标与非目标

**目标**：让用户说任务而不是选 Agent；代码与办公各有合适的工作区、工具和交付物；定时任务在电脑和手机上都能管理，但执行不依赖手机；豆包等云端 Agent 按有没有 API 分别接入。

**非目标 / 红线**：

- 不在云端安装或代管用户的 CLI。云端只调度，执行落在用户电脑的节点。
- 不让手机承担定时器。Android / iOS 都不允许可靠的本地 cron。
- 不逆向 Muse、豆包桌面端；没有公开 API 的就不接。
- 不自动发送邮件、上传、发布、付款；这些仍然人工审批。
- 不复制两套代码库，不做两个 App；代码/办公是同一内核上的两套 Workspace Profile。
- 不新造 Agent 框架，不替换现有 `roster` / `task-analyzer` / `agent-planner`，只升级它们。
- 不记录提示词全文、文件内容、密钥；路由日志只存哈希、短标签和结构化字段。

## 1. 现状基线（不要重复实现）

| 已有能力 | 位置 | 本计划怎么用 |
|---|---|---|
| Agent 名册：健康、权限、成本、成功率、`bestFor` | `server/work/roster.js` | 作为路由打分的输入；只补任务域与执行位置，不重建 |
| 任务理解：分类、需求、建议步骤 | `server/work/task-analyzer.js` | 扩充办公/混合分类与交付物，保留旧输出 |
| 规划器：按步骤选执行器 | `server/work/agent-planner.js` | 在它之前加任务级路由，把名册摘要放进提示词 |
| 计划建议：过滤可用执行器 | `server/work/engine.js` 的 `suggestPlan` | 路由结果作为上下文，不改变审批与工单语义 |
| 工作区配置档 | `server/work/profiles.js` | 增加 `workspaceProfile`，不复制配置档 |
| Agent 市场内置包 | `server/work/agent-market.js` | 增加办公包；安装仍是生成本地配置档 |
| 例行任务 | `server/work/routines.js` | 补时区、cron、misfire、幂等、历史、预算 |
| 桌面节点 | `desktop/node-host.mjs`、`desktop/node-agents.mjs`、`server/work/node-hub.js` | 补按工作区/能力选节点与离线策略 |
| 通知与远程审批 | `server/work/im-notify.js` | 增加 routine 事件；手机先走 IM 深链 |
| 受控浏览器 | `server/work/executors/browser.js` | 保持只读单页；可交互模式另立 R2-5 |
| 模型自定义接口 | `server/work/executors/model.js` | 豆包 Ark 直接作为 provider 预设 |
| 云端不加载本地 CLI | `server/app.js` 的 `options.cloud ? [] : ...` | 保持；路由把 `executionLocation` 当硬约束 |
| 受管多 Agent 回合：Lagent 拆解 → 协作方执行 → 汇总 | `server/work/engine.js` 的 `buildManagedSteps` | R0-10 改为按「计划步骤」建工单，而不是按勾选的协作方数量 |
| 编排挑人：硬编码能力表 + 固定偏好 | `server/work/orchestrator/capabilities.js`、`orchestrator/index.js` | R0-11 补全能力画像、改成多样性路由，不再默认 claude-code |
| 编排执行循环：逐步串行 | `server/work/orchestrator/index.js` 的 `executeStep` | R0-13 改成依赖 DAG + 并发上限 |

## 2. 与决策记忆共用一张事件表

本计划需要记录「为什么选它、用户有没有改选、结果如何」。这和管理决策记忆的 `suggested vs final` 是同一类事件，**不能建两张表**。

统一表：`decision_events`

- `kind`：`routing | plan | tool | approval`；本计划只写 `routing`。
- 本计划定义的字段是 D0-1 的子集；决策记忆已按同一约定扩展枚举和读取逻辑，不迁移表、不新增 SQLite 表。
- 决策记忆开关默认关闭，不影响路由独立可用性。
- 不存原始提示词：`taskHash` + `taskLabel`（≤80 字）+ 结构化字段；脱敏复用 `server/work/memory-capture.js` 的规则。

## 3. 变更单元总表

状态取值：`未开始` / `进行中` / `已完成` / `已取消`。每个编号对应一次可独立提交的修改。

| 编号 | 变更单元 | 阶段 | 状态 | 依赖 |
|---|---|---|---|---|
| R0-1 | 决策事件表与路由日志 | P0 | 已完成 | - |
| R0-2 | 执行器任务画像 v1 | P0 | 已完成 | - |
| R0-3 | 任务分析升级：代码/办公/混合 + 交付物 + 风险 | P0 | 已完成 | R0-2 |
| R0-4 | 路由 v0：硬约束 + 打分 + 置信度 + 回退 | P0 | 已完成 | R0-1、R0-2、R0-3 |
| R0-5 | 路由卡 UI 与改选 | P0 | 已完成 | R0-4 |
| R0-6 | 办公 Workspace Profile | P0 | 已完成 | R0-2 |
| R0-7 | routines 调度语义：时区 / cron / 幂等 / 历史 / 预算 | P0 | 已完成 | R0-1 |
| R0-8 | 内置联网搜索执行器 | P0 | 已完成 | R0-2 |
| R0-9 | 豆包 Ark provider 预设 | P0 | 已取消 | - |
| R0-10 | 计划步骤落单：multi 模式按计划建工单 | P0 | 已完成 | R0-3、R0-4 |
| R0-11 | 路由覆盖与多样性：补全能力表、禁止默认 claude-code | P0 | 已完成 | R0-2、R0-4 |
| R0-12 | 自动组队与单执行器降级 | P0 | 已完成 | R0-11 |
| R0-13 | 并行 DAG 调度与写范围冲突检测 | P0 | 已完成 | R0-10 |
| R0-14 | 独立验收与命令回执：写的人不验自己 | P0 | 已完成 | R0-1、R0-4 |
| R0-15 | 多 Agent 回归与评测：四档任务固定对照 | P0 | 已完成 | R0-10–R0-14 |
| R1-1 | 节点感知派发：工作区匹配 / 离线策略 / 立即运行 | P1 | 已完成 | R0-7 |
| R1-2 | 手机通知与审批闭环 | P1 | 已完成 | R0-7 |
| R1-3 | Coze Bot 执行器适配 | P1 | 已取消 | R0-2 |
| R1-4 | 路由学习：项目级成功率与置信度校准 | P1 | 已完成 | R0-1、R0-4 |
| R1-5 | 办公交付物验收：渲染 / 页数 / 溢出 | P1 | 已完成 | R0-6 |
| R1-6 | 自定义 CLI 配置 | P1 | 已完成 | R0-2 |
| R2-1 | 混合任务图与断点恢复 | P2 | 已完成 | R0-4、R1-1 |
| R2-2 | Lagent 作为 MCP server | P2 | 已完成 | R0-4 |
| R2-3 | 事件触发：邮件 / 日历 / 文件 | P2 | 已完成 | R1-1 |
| R2-4 | 路由与办公评测集 | P2 | 已完成 | R0-4、R0-6 |
| R2-5 | 可交互浏览器模式 | P2 | 已完成 | R0-8 |

## 4. 详细建议

### R0-1 决策事件表与路由日志

**目标**：每次路由可追溯，但不把用户内容写进日志。

**改动**：

- 新增 `decision_events` 表：`id`、`ownerId`、`projectId`、`conversationId`、`runId`、`kind`、`taskHash`、`taskLabel`、`domain`、`deliverable`、`risk`、`candidates`（JSON）、`chosenExecutor`、`reasonCodes`（JSON）、`confidence`、`overriddenTo`、`overrideReason`、`outcome`、`costUsd`、`durationMs`、`createdAt`。
- 新增 `server/work/decision-log.js`：写入、按项目查询、按保留期清理。
- `taskHash` 用规范化任务文本 + 项目 id 计算；不保存原文。
- 保留期默认 90 天，可配置；清理任务并入现有 cleanup。

**验收**：

- 迁移可重复执行，不产生重复表或重复索引。
- 100 条写入/查询测试；日志中不出现原始提示词、密钥、文件内容。
- `kind` 目前只接受 `routing`，为后续枚举留扩展点。

### R0-2 执行器任务画像 v1

**目标**：把 `roster.js` 的技术能力标签升级成路由可比较的任务画像。

**改动**：

- `server/work/executors/index.js` 的 `metadata()` 增加：`domains`、`deliverables`、`executionLocation`（`local-node | cloud | either`）、`dataBoundary`（`local-only | cloud-ok`）、`costTier`（0–3）、`latencyTier`（0–3）。
- 给现有执行器补默认值：CLI 类 `local-node`，模型/搜索 `cloud`，浏览器 `cloud`，窗口/WorkBuddy `local-node`。
- `server/work/roster.js` 把上述字段透传，并保留现有 `bestFor` 作为兼容字段。
- `src/superagent.ts` 的 `WorkAgent` / `WorkRosterEntry` 增加可选字段；旧前端不传也能工作。

**验收**：

- 现有执行器测试全过；缺字段时有安全默认值。
- 节点注册上报的 Agent 也带 `executionLocation`，云端能区分「本机装的」与「云端可跑的」。

### R0-3 任务分析升级

**目标**：在调用规划模型之前，先得到「代码 / 办公 / 混合、交付物、风险、所需能力」。

**改动**：

- `server/work/task-analyzer.js` 增加 `office` 分类：文档、幻灯片、表格、会议纪要、调研报告、邮件草稿。
- 输出增加 `deliverable`（`patch | docx | pptx | xlsx | pdf | web | message | plan`）、`risk`（`read-only | write-local | external-send | destructive`）、`requiredCapabilities`、`confidence`。
- 代码 + 办公同时出现时标 `hybrid`，例如「改完接口后写发布说明」。
- 保留现有 `category` / `needs` / `steps` 字段，避免破坏调用方。

**验收**：

- 30 条样例任务（代码 10、办公 10、混合 10）分类结果写入测试；不调用模型、不联网。
- 原有 `analyzeTask` 测试不变。

### R0-4 路由 v0

**目标**：在 `suggestPlan` 之前选出执行器，并给出可解释的置信度。

**改动**：

- 新增 `server/work/router.js`：`routeTask({ goal, analysis, roster, project, policy, nodes })`。
- 硬约束：能力、权限、`executionLocation`、`dataBoundary`、健康状态、策略白名单。
- 打分：`0.30*domainFit + 0.25*deliverableFit + 0.20*projectSuccess + 0.10*userPreference + 0.075*(1-costTier/3) + 0.075*(1-latencyTier/3)`。
- 置信度分档：`>=0.75` 自动；`0.55–0.75` 自动但显示卡片；`<0.55` 询问；`external-send` 以上一律审批。
- 回退：用户点名覆盖硬约束检查；能力不匹配升级一次；节点离线进入 `waiting_node`；前两名分差 `<0.08` 选低成本可回滚项。
- `engine.suggestPlan` 把路由结果作为上下文传给规划器；规划器仍负责拆步骤，但只能在候选集内选。
- 新增 `POST /api/work/route` 只读预览，便于前端和测试。

**验收**：

- 单元测试覆盖 8 个场景：代码、办公、混合、节点离线、权限不足、数据边界、用户点名、低置信度。
- 路由结果写入 `decision_events`；不改变审批与工单状态机。
- 规划器提示词包含名册的成功率与成本，不再只给 `id/name/kind/capabilities`。

### R0-5 路由卡 UI

**目标**：用户不选 Agent，但随时能看懂和推翻。

**改动**：

- 在计划建议、任务启动、定时任务详情三处复用同一个路由卡组件。
- 三行以内：交给谁、任务类型 + 权限 + 预计时长、`[改选] [查看依据]`。
- 「查看依据」展开候选、分数、历史成功率、节点状态；不默认展开。
- 改选只问一个原因标签：太慢 / 工具不对 / 权限不够 / 质量不行 / 就是想用这个。
- 改选结果写 `decision_events` 的 `overriddenTo` 与 `overrideReason`。

**验收**：

- 组件测试覆盖高/中/低置信度三种展示。
- 不新增解释性长文案；沿用现有语义 token，不写死颜色。

### R0-6 办公 Workspace Profile

**目标**：办公任务有独立的工具、交付物和验收，不与代码任务混用。

**改动**：

- 项目/会话增加 `workspaceProfile: code | office | personal | auto`，默认 `auto`。
- 办公工具白名单：`read_office`、`markitdown`（Office/PDF → Markdown）、`docx` 生成、`pptxgenjs` 生成、`exceljs` 表格、LibreOffice headless 预览；不开放 git / 终端 / 任意命令。
- 交付物固定落在项目内 `deliverables/`，生成 `manifest.json`（文件名、类型、页数/工作表数、生成器、时间）。
- 生成后重新打开校验：docx 段落数、pptx 幻灯片数、xlsx 工作表与关键单元格；失败标 `needs_review`。
- `server/work/agent-market.js` 增加办公内置包：周报、汇报 PPT、数据核对、会议纪要。

**验收**：

- 三个样例：docx 周报、12 页 pptx、xlsx 汇总；均能生成、重开、读回关键字段。
- 办公模式无法调用 git / 终端；代码模式不受影响。
- 文件写入范围限制在项目内，越界拒绝。

### R0-7 routines 调度语义

**目标**：定时任务可信、可解释、可恢复。

**改动**：

- `normalizeSchedule` 增加 `cron`（5 段）与 `tz`（IANA，默认 `Asia/Shanghai`）；保留现有 interval / daily / manual / webhook / git / file。
- 新增 `routine_runs`：`id`、`routineId`、`scheduledFor`、`startedAt`、`status`、`idempotencyKey`、`nodeId`、`executorId`、`artifactIds`、`costUsd`、`error`、`createdAt`。
- 幂等键 `routineId:scheduledFor` 唯一索引；单 routine 串行。
- misfire：`skip | once | catchup-n`，默认 `once`；日报类建议 `skip`。
- 单次预算 + 每日上限；连续失败 3 次自动暂停。
- 完成/失败/待审批事件接 `im-notify.js`。
- 运行历史保留 90 天。

**验收**：

- 时区、跨 DST、重复触发、服务重启四种测试。
- 同一 `scheduledFor` 重试只产生一条运行记录与一份交付物。
- 预算超限时不启动，记录原因。

### R0-8 内置联网搜索执行器

**目标**：调研类任务不再靠浏览器打开搜索页。

**改动**：

- 新增 `server/work/executors/web-search.js`，接 Tavily / Brave / SearXNG 之一，配置存 credential vault。
- 输入：`query`、`limit`、`recency?`、`domains?`；输出：`title`、`url`、`snippet`、`publishedAt`、`source`。
- 缓存 1 小时；域名白名单；结果数上限；不在日志里出现 Key。
- `task-analyzer` 的调研类任务优先映射到 `web-search`；不可用时退回 `github` 或 `browser`。

**验收**：

- mock provider 的单元测试；超时、429、空结果、非法域名四类错误。
- 连续 10 次查询不泄漏 Key；缓存命中率可观测。

### R0-9 豆包 Ark provider 预设

**状态：已取消（2026-12-15）**。用户确认短期不需要豆包 Ark 的真实联调，取消该方向；保留编号与历史设计记录，不删除条目，已有模型自定义接口能力不受影响。

**目标**：豆包作为模型可直接选，不需要用户手填完整 URL。

**改动**：

- 模型设置增加「豆包（火山方舟）」预设：`baseUrl=https://ark.cn-beijing.volces.com/api/v3`，协议 `chat-completions`。
- `model` 字段提示填推理接入点 ID（`ep-...`）；错误信息明确区分「模型名错」与「接入点错」。
- Key 存 credential vault；配置档只引用 provider id。
- 文档补一条真实联调步骤与常见错误。

**验收**：

- 手工 smoke：一次普通对话 + 一次工具调用。
- 不把 Key 写进配置档、日志、错误信息。

### R0-10 计划步骤落单：multi 模式按计划建工单

**目标**：计划里的「Agent A / Agent B」必须变成两张工单，而不是提示词里的一段文字。

**现状**：

- `server/work/engine.js:2052` 的 `mode === 'multi'` 分支按 `collaborators` 建工单：勾了 1 个协作方就只有 1 张。
- `suggestedSteps` 只在 `mode === 'plan'` 分支使用（`engine.js:2129`）。

**改动**：

- `buildManagedSteps` 的 multi 分支改为：有 `suggestedSteps` 时，每个计划步骤生成一张工单；`executorId`、`scope`、`contract`、`verify` 全部从计划带下来。
- 没有计划时才退回「每个协作方一张工单」，并在工单摘要里写明「未获得计划，按协作方均分」。
- 强制规则：`implement` 与 `verify` 不能是同一个执行器；写步骤 `scope` 重叠时自动加 `dependsOn` 串行。
- 保持现有 1 张拆解 + 1 张汇总，总计最多 10 步的上限不变。

**验收**：

- 单测：1 个协作方 + 2 个计划步骤 → 生成 4 张工单（拆解、步骤 1、步骤 2、汇总），两张步骤工单的 executorId 可以不同。
- 计划里写 A/B 时，不再出现「同时参与的还有：无」和单个执行者补位。
- 现有 `plan` 模式测试不变。

### R0-11 路由覆盖与多样性

**目标**：有多个可用执行器时，不把活默认都给 claude-code。

**现状**：

- `server/work/orchestrator/capabilities.js:4` 的能力表只有 `model / claude-code / codex / analysis / terminal / browser / github / window`；`dsh`、`opencode`、`workbuddy` 等返回全 false，编排器直接过滤掉。
- `server/work/orchestrator/index.js:84` 的 `preferred = ['claude-code','codex','model']` 打分权重过大，claude-code 永远第一。

**改动**：

- 能力表补全本机可发现的 CLI（至少 `dsh`、`opencode`、`workbuddy`，其余按 `metadata()` 的 capabilities 推导），不再用一张写死的表。
- `pickExecutor` 升级为 `pickExecutors`：硬需求 → 任务域匹配 → 成本档位 → 历史成功率 → 负载；同一计划里已用过的执行器降权。
- 删除固定 `preferred` 顺序，改成显式的任务域偏好表（代码 → claude-code/codex，文档 → model/dsh，检索 → github/browser）。
- 兜底顺序：没有匹配时用 model，不用 claude-code。

**验收**：

- 单测：5 个执行器可用时，「实现 + 文档 + 验证」三步至少落到 2 个不同执行器。
- 单测：只有一个执行器满足硬需求时，允许重复使用，但写 `reasonCodes=['only-capable']`。
- 现有编排测试不改语义，只改挑人结果。

### R0-12 自动组队与单执行器降级

**目标**：用户说任务，Lagent 自己组队；只有一个人可用时老实降级。

**改动**：

- 新增 `server/work/team-builder.js`：输入目标、`task-analyzer` 结果、roster、策略，输出 1–3 个角色 `{ role, executorId, scope, deliverable, verify }`。
- `startManagedTurn` 在 `mode='multi'` 且未手动指定协作方时调用它；UI 增加「自动组队」开关，默认开。
- 可用执行器少于 2 个、或所有角色只能落到同一人时：降级为单 Agent，并在会话里说明「只检测到 1 个可用执行器，多 Agent 未启用」。
- 每个角色附一句「为什么选它」：能力、成本档、近 30 天成功率。

**验收**：

- 单测：代码 + 文档任务自动产出至少 2 个角色；只有 1 个执行器时返回降级标记。
- UI 组件测试：降级提示不出现「已分发给 N 个 Agent」的假象。

### R0-13 并行 DAG 调度与写范围冲突检测

**目标**：互不依赖的步骤真的同时跑；会抢文件的步骤不并跑。

**现状**：`server/work/orchestrator/index.js:346` 用 `for ... await dispatch()` 串行执行，即使两步没有依赖。

**改动**：

- `executeStep` 改成 DAG 调度：计算 ready set，最多 `maxConcurrent`（现有队列上限 3）个步骤同时执行；某步失败只停它的下游。
- 每波启动前检查写步骤 `scope`：重叠则给后者补 `dependsOn`，并记录 `reason='scope-conflict'`。
- 并行步骤的日志按 `stepIndex` 分开，不混在一条 `run-note` 里。
- `startPlan` 现有的零依赖同时启动逻辑保留，补同样的 scope 检查。

**验收**：

- 单测：两个独立写步骤墙钟时间明显小于串行总和（用可控延时执行器）。
- 单测：scope 重叠的两个步骤被串行化，后一步的 `dependsOn` 正确。
- 单测：一步失败不影响无关分支，下游标 `blocked`。

### R0-14 独立验收与命令回执

**目标**：写代码的人不能自己宣布「测试全绿」。

**现状**：第一轮 `task-hard` 里 claude-code 同时实现和验收，`npm test` 被权限拒绝后只能用静态比对收尾；汇总只能写「未被真实运行验证」。

**改动**：

- `implement` 步骤强制带 `verify.command`；没有就标 `unverified`，不能算 `completed`。
- 验收由服务端 `engine.runAcceptance` 或另一个执行器执行，优先服务端；不接受执行器自述。
- 验收回执统一为 `{ command, exitCode, outputDigest, at }`；只有 `exitCode === 0` 才算通过。
- `npm test`、`npm run test|build|lint|typecheck`、`pytest`、`go test`、`cargo test`、`node --test` 走预授权白名单；不在白名单的命令仍逐次审批。
- 命令被权限拒绝时，步骤标 `unverified` 并触发一次人工审批，不直接结束整条运行。

**验收**：

- 单测：执行器声称完成但没有回执 → `unverified`。
- 单测：回执 `exitCode !== 0` → 步骤失败，进入返工。
- 联调：`task-hard` 的 `npm test` 由服务端真实执行，6/6 通过并落盘回执。

### R0-15 多 Agent 回归与评测

**目标**：把 2026-12-12 的四档任务变成固定对照，防止改回去。

**改动**：

- 固定样例：`task-easy`（formatBytes）、`task-medium`（待办删除）、`task-hard`（短链接库）、`task-vague`（记账网页）。
- 指标：不同执行器数、并行墙钟、总 token、验收通过率、自验率（implement 与 verify 同人比例）、回退率（只剩一个执行器）。
- 断言：`task-hard` 至少 2 个不同执行器；implement 与 verify 不同人；`npm test` 有服务端回执。
- 报告写入现有 eval 体系，不新建一套。

**验收**：

- 评测可重复运行；同一提交两次结果一致。
- 失败时能指出是路由、派发、并行还是验收环节退化。
- 不把提示词全文、绝对路径写进报告。

### R1-1 节点感知派发

**目标**：需要本地文件的定时任务落到正确的电脑，离线不静默换机。

**改动**：

- `node-hub.js` 按 `workspace` + `capabilities` + `executionLocation` 选节点。
- 无匹配节点 → `waiting_node`；TTL 默认 2 小时；超时 `skipped` 并通知。
- `POST /api/work/routines/:id/run-now` 立即运行一次，仍走同一幂等与审批逻辑。
- 节点注册时上报 `workspaceProfile` 支持情况；不支持的节点不接办公任务。

**验收**：

- 两台节点、工作区不匹配、节点离线、恢复后补跑四类测试。
- 不出现「A 电脑的任务在 B 电脑执行」。

### R1-2 手机通知与审批闭环

**目标**：手机上能建、能停、能批，但任务不依赖手机。

**改动**：

- `im-notify.js` 增加 routine 事件：完成、失败、等待节点、待审批。
- 通知只放任务名、状态、时间、签名链接；不放提示词、文件名清单、成本明细。
- 移动端页面支持：routine 列表、暂停/恢复、立即运行、审批。
- 签名 token 24 小时有效，单次使用；审批结果写回 `decision_events` 的 `kind='approval'`。
- 厂商推送作为后续独立变更，不阻塞本条。

**验收**：

- 链接过期、重复点击、越权访问三类测试。
- 通知内容扫描：不出现密钥、完整提示词、绝对路径。

### R1-3 Coze Bot 执行器

**状态：已取消（2026-12-15）**。用户确认短期不需要 Coze Bot 的真实联调，取消该方向；保留编号、既有 mock 测试与历史设计记录，不删除条目。

**目标**：把已经配好技能与连接器的办公 Bot 当成执行器。

**改动**：

- 新增 `server/work/executors/coze.js`，参考 `workbuddy.js` 的包装方式。
- 输入：`botId`、`conversationId?`、`prompt`、`timeoutMs`；输出：文本 + 可选文件 URL（下载后落 artifacts）。
- token 存 credential vault；请求超时、429、流式中断要可恢复。
- 能力画像：`domains=['office']`、`executionLocation='cloud'`、`dataBoundary='cloud-ok'`。

**验收**：

- mock API 测试：正常、超时、429、空回复、文件产物。
- token 不出现在日志与错误信息。

配置：`LAGENT_COZE_BOT_ID` + `LAGENT_COZE_TOKEN`，或把凭据存进凭据库并用 `LAGENT_COZE_CREDENTIAL_ID` 引用；`LAGENT_COZE_BASE_URL` 可指向其它部署。mock 测试已通过，真实 Bot 调用（含文件下载）尚未联调。

当前状态：9 条 mock/脱敏测试通过（`server/coze-executor.test.js`）；真实 Bot 联调已按用户确认取消（2026-12-15），不再作为待联调项。

### R1-4 路由学习

**目标**：从改选与结果中学习，但不训练模型。

**改动**：

- 从 `decision_events` 聚合项目级 `projectSuccess`（同类任务验收率），30 天衰减。
- 改选原因作为负向信号，但不因一次改选就翻转高风险任务。
- 置信度用真实改选率校准：每 100 条重算一次阈值。
- 前端「记住这个选择」写入项目偏好，作用于后续同类任务。

**验收**：

- 回放 100 条事件，权重变化有界（单次不超过 ±0.05）。
- 关闭开关后完全回到规则路由。

实现备注：`server/work/routing-learn.js` 回放 90 天内事件（30 天半衰期），单个执行器成功率偏移上限 ±0.05；高风险（external-send / destructive）不应用学习。每满 100 条按真实改选率校准提问阈值（0.45–0.7），样本不足保持 0.55。项目偏好存 `project.routingPreferences`，由 `POST /api/work/projects/:id/routing-preference` 写入，路由命中时记 `remembered-choice`。工单结束把结果写回最近 7 天同项目、命中执行器或候选的决策事件。`LAGENT_ROUTING_LEARN=0` 关闭。

### R1-5 办公交付物验收

**目标**：生成成功不等于交付合格。

**改动**：

- LibreOffice headless 渲染 pptx/docx 为 PDF/PNG；检查页数、空白页、文字溢出（按文本框边界估算）。
- xlsx 检查工作表数、关键单元格、公式错误值。
- 渲染失败或校验不通过 → `needs_review`，附截图与原因。
- 截图作为 artifact 存项目内，不进通知。

**验收**：

- 5 份样例：正常、空白页、文字溢出、公式错误、损坏文件。
- 校验结果可复现，不依赖人工目测。

### R1-6 自定义 CLI 配置

**目标**：用户装了清单外的 CLI 也能接。

**改动**：

- 设置页增加「自定义 Agent」：命令、参数模板、输入方式（stdin/arg）、输出解析（text/jsonl）、能力标签、健康检查命令。
- 写入本地配置档，不写代码；节点注册时一并上报。
- 启动前做路径存在性与版本检查；禁止 shell 拼接，参数按数组传。

**验收**：

- 假 CLI 测试：正常输出、非零退出、超时、输出过大。
- 命令注入测试：参数中的 `;`、`|`、`$()` 不被解释。

实现备注：设置 →「执行器与权限」新增「自定义 Agent」。配置写 `<data>/custom-cli.json`（节点用 `LAGENT_CUSTOM_CLI_FILE` 指向同一文件），支持 arg/stdin 输入与 text/jsonl 解析；`{prompt}`、`{workspace}` 占位符；能力标签参与路由。保存后立即注册/注销执行器，健康检查执行 `healthArgs`（默认 `--version`）并只回版本行。启动统一走 `execFile`/`spawn(shell:false)`，参数按数组传递。

### R2-1 混合任务图与断点恢复

**目标**：一个任务里跨代码、检索、文档、幻灯片，失败可续。

**改动**：

- 在现有 plan steps 上增加 artifact 依赖：`dependsOn` 同时表达步骤与产物。
- 每个步骤 checkpoint 保存输入摘要、产物路径、执行器、成本。
- 恢复时只重跑失败步骤及其下游，不重跑已完成步骤。

**验收**：

- 「检索 → 文档 → 幻灯片」三步中断后恢复；产物不重复。
- 上游产物变化时下游标 stale，要求确认。

### R2-2 Lagent 作为 MCP server

**目标**：让 Muse、Claude、豆包等外部入口调用 Lagent 的工作流。

**改动**：

- 复用现有 MCP 服务，暴露：创建工单、查询状态、列产物、请求审批。
- 按 token scope 限制工具；高风险调用仍需按次审批。
- 不暴露任意文件读写与终端。

**验收**：

- 外部 MCP 客户端完成一次「建任务 → 查状态 → 取产物」。
- 越权 token 被拒绝；审批不能代签。

### R2-3 事件触发

**目标**：除了时间，还能按事件触发。

**改动**：

- 新增邮件、日历、文件变化三类触发器；复用 routines 的幂等与审批。
- 事件去重键：来源 + 事件 id；重复事件不重复建单。
- 默认只生成建议工单，不自动执行。

**验收**：

- 重复事件、乱序事件、事件洪峰三类测试。
- 触发器失败不影响主服务。

### R2-4 路由与办公评测集

**目标**：路由和办公能力可量化。

**改动**：

- 路由黄金集 30–50 条：任务描述、期望 domain/deliverable、可接受执行器集合。
- 办公任务集：对齐 OfficeBench 的任务类型（跨应用、长链条），至少 10 条。
- 定时可靠性：时区、DST、节点离线、重复触发、预算熔断。
- 指标：无改选率、改选率、一次验收率、单成功任务成本、按时率、错过率。

**验收**：

- 评测可重复运行；报告写入现有 eval 体系，不新建一套。

### R2-5 可交互浏览器模式

**目标**：从「读一个页面」升级到「按步骤操作」，但可控。

**改动**：

- `browser` 增加 `interactive` 模式：`open / click / fill / extract / screenshot / wait`。
- 域名白名单；会话加密持久化；每次提交前审批。
- 遇到验证码、支付、登录二次验证立即停止，交给人。
- 默认关闭，按项目开启。

**验收**：

- 三个站点脚本：搜索、表单填写、分页读取。
- 提交前必须出现审批；未审批不产生外部副作用。
- 验证码场景正确停止，不尝试绕过。

**完成记录（2026-12-15）**：

- 本地 fixture 站点 `scripts/browser-site-fixture.mjs` 提供 `/search`、`/results`、`/form`、`/submitted`、`/list?page=1..3` 三个场景，只监听 `127.0.0.1` 随机端口。
- 三个站点脚本在 `examples/interactive-browser/`：`search.json`（搜索）、`form.json`（表单填写）、`paginate.json`（分页读取），说明见同目录 `README.md`。
- 真实浏览器联调测试 `server/interactive-browser-local.test.js`：使用本机 Chrome（`executablePath`，缺失时 skip）和注入执行器的 Playwright，在 `LAGENT_INTERACTIVE_BROWSER=1` 下跑通三个脚本；验证提交前无 `/results` 或 `POST /submitted` 外部副作用、批准后才提交并读到结果、分页最终到达第 3 页 `PAGE-3-END`。
- 联调修复：等待审批期间保留浏览器页面会话，批准后在同一页面同一步续跑（保留已填内容且不重复 `goto`）；服务重启导致会话丢失时返回明确错误「浏览器会话已失效，请停止任务后重新运行」，不假装回到原页面。
- 验证：`node --test server/interactive-browser.test.js server/interactive-browser-local.test.js` 8/8 通过；`node --test server/decision-memory.test.js server/decision-log.test.js server/work-routing.test.js` 通过。
- 仍保留的缺口（未伪造）：未访问任意外部网站，真实外部站点需用户提供允许的测试环境与凭据后另行联调。2026-12-15 补记：本项外部真实站点联调仍为未完成/未勾，所需条件为实际测试 URL、允许域名白名单、临时凭据环境变量名；不访问其他外部站点、不绕过验证码/支付/二次验证。

**完成记录补充（2026-12-15，R2-5 两个代码缺口）**：

- 动作补齐：`interactive-browser.js` 的 `ACTIONS` 增加 `extract` 与 `screenshot`。`extract` 只读提取 `selector` 或整页文本，按 `maxChars` 截断后写入 `artifacts.interactive.extracts[]`；`screenshot` 用 `page.screenshot` 保存 PNG 到项目 `.lagent/artifacts/interactive/<taskId>/`（无项目路径时落到数据目录下 `interactive-artifacts/<taskId>/`），产物只记录相对路径、字节数和当前 URL。提交前审批、未审批无外部副作用、验证码/支付/二次验证立即停、`task.allowedDomains` 域名白名单、默认关闭按项目开启均保持不变。
- 会话加密持久化：暂停等待审批时用仓库主密钥（`app.js` 复用 `configuredMasterKey`，AES-256-GCM + 随机 nonce + AAD 绑定任务 id）把 `context.storageState()` 加密写入 `config` 的 `interactive-browser-session-v1:<taskId>`，不落明文 cookie/密码，密钥不写日志；任务完成、失败、取消时清理。进程重启后凭密文恢复浏览器上下文与暂停 URL；无密文或解密失败仍明确失败「浏览器会话已失效，请停止任务后重新运行」。不新增依赖，复用 Node 标准库。
- 测试：`server/interactive-browser.test.js` 补 `extract/screenshot` 输入校验与产物断言、暂停时密文不含明文 cookie、重启恢复 `storageState` 后只执行待审批步骤、无密文明确失败，共 10/10 通过；`server/interactive-browser-local.test.js` 增本地 fixture 脚本 `examples/interactive-browser/extract-screenshot.json`，真实浏览器跑通提取与截图落盘且结果不含本机绝对路径；本地 fixture 与真实浏览器联调 1/1 通过，不访问外网。
- 文档同步：`docs/api-contract.md` 更新可交互浏览器步骤、产物与加密会话存储说明。

## 5. 建议实施顺序

1. **R0-2 → R0-3 → R0-1 → R0-4 → R0-11**：先把「画像 → 理解 → 日志 → 路由 → 多执行器覆盖」跑通。
2. **R0-10 → R0-12 → R0-13 → R0-14 → R0-15**：计划落单、自动组队、并行调度、独立验收、四档回归；这条链做完才算真正多 Agent。
3. **R0-5 → R0-8 → R0-6 → R0-7 → R0-9**：路由卡、搜索、办公 Profile、routines、豆包预设。
4. **R1-1 → R1-2 → R1-3 → R1-4 → R1-5 → R1-6**：节点、手机、Coze、学习、验收、自定义 CLI。
5. **P2 按需**：R2-1 混合任务图优先，R2-2 对外 MCP 次之；R2-5 可交互浏览器最后做。

每个单元完成后跑 `npm run check:changed`；不通过不进入下一个单元。

## 6. 验收与门禁

- 每个单元必须有单元测试；涉及 UI 的补组件测试；涉及调度的补时区/DST/重复触发测试。
- 不新增超过 1000 行的文件；架构棘轮保持通过。
- UI 只用语义 token，不写死颜色；主题测试保持通过。
- 日志与错误信息不含 Key、Cookie、提示词全文、绝对路径。
- 审批语义不变：自动化只能提出，不能代签。

## 7. 风险

- **错配写入**：默认只读；写工作区需要 `workspace` 权限；push/发送/发布审批。
- **路由日志变成隐私漏洞**：只存哈希、短标签、结构化字段；保留期与清理必须一起做。
- **办公文档提示词注入**：文档正文是不可信输入，不能提升权限或触发外部发送。
- **定时任务成本失控**：单次预算 + 每日上限 + 连续失败熔断。
- **重复运行**：幂等键 + 单 routine 串行；多实例需要数据库租约。
- **节点离线误派**：`waiting_node`，不静默换机。
- **移动推送合规**：先 IM 深链；厂商推送单独评估，不承诺准点必达。

## 8. 维护约定

- 每完成一个变更单元，把第 3 节状态改为 `已完成`，在下方「修改简要」补一行，并记录日期与提交号。
- 实现方式与本文不一致时，先改本文再写代码，避免文档与代码漂移。
- 新增单元沿用 `R<阶段>-<序号>`，不重排已有编号。
- 确认不再需要的单元标 `已取消` 并写原因，不直接删除编号。

## 9. 修改简要

计划变更：2026-12-13 并入 R0-10–R0-15（多 Agent 执行链），总数 20 → 26；决策记忆后于 2026-12-15 完成 P0–P3（20/20）并与本计划共用 `entities` 存储，不新增 SQLite 表。2026-12-15 按用户确认将 R0-9（豆包 Ark）与 R1-3（Coze Bot）标为「已取消」，保留编号与历史记录。

| 编号 | 一句话总结 | 完成日期 | 提交 |
|---|---|---|---|
| 24 个已完成单元（详见第 3 节与各单元完成记录） | 2026-12-15 核对：R2-5 本地 fixture 联调两个代码缺口已补齐；随 2.7.0 发布提交 | 2026-12-15 | 2.7.0 发布提交 |
| R0-9 / R1-3 | 用户确认取消豆包 Ark 与 Coze Bot 真实联调方向，状态改为「已取消」，保留编号与历史记录 | 2026-12-15 | 2.7.0 发布提交 |
