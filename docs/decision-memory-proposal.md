# 决策记忆与个性化分工：修改建议

状态：草案，暂缓（等更多需求后再启动），暂无已完成项
日期：2026-12-12
最近核查：2026-12-12
进度：0 / 20（P0 0/5，P1 0/7，P2 0/5，P3 0/3）
范围：`D:\lagent\lagent-develop`
关联文档：`AGENTS.md`、`docs/orchestrator.md`、`docs/memory-layers.md`、`docs/api-contract.md`

## 0. 目标与非目标

**目标**：让 Lagent 从用户对计划、执行器和工具的重复修正中学习；对相似任务预填相同决策；置信度足够且风险低时，可在显式开启后自动应用。

**非目标 / 红线**：

- 不改审批语义。`AGENTS.md:49` 仍然有效：审批由人做，自动化只能提出、不能代签。
- 不自动放行高风险工具、网络、密钥、项目外写入、删除操作。
- 不训练或微调模型。先做规则 + 案例检索，训练模型不是第一阶段。
- 不做跨用户共享。云端按账号隔离，本地按 owner 隔离。
- 默认全部关闭。开启后也先走影子 / 建议模式，不直接自动执行。

## 1. 总体设计

```text
decide(type, task, context)
  -> { action, confidence, evidence, ask }

每次决策 -> decision_events
重复修正 -> decision_rules（candidate -> confirmed -> retired）
规则命中 -> 预填；置信度低或风险高 -> 回退问用户
```

核心不是「训练一个 Lagent 模型」，而是给现有分散的决策点加一层共享的**决策记忆 + 策略门控**。

## 2. 现状基线（不要重复实现）

| 已有能力 | 位置 | 说明 |
| --- | --- | --- |
| 项目记忆 digest 与注入 | `server/work/memory-context.js`、`server/work/memory-notes.js` | 已有候选→确认→注入→回滚生命周期 |
| 用户级记忆 CRUD | `server/memory.js`、`server/memory-api.js` | 已有 `preference` / `decision` 类型 |
| 工具注册表 | `server/work/tool-registry.js` | 已有 `enabled` / `risk` / `approvalRequired` |
| 例行任务 suggest / auto | `server/work/routines.js` | 已有显式自动执行先例 |
| 审批中心 | `server/work/approvals.js` | 只支持 `allow_once` / `deny`，`allow_always` 返回 409 |
| 工具调用活动 | `server/work/executors/model.js` 的 `task.activity` | 已记录每次工具调用，可作为偏好原料 |
| MCP 服务 | `server/work/mcp.js` | 已可对外暴露工单、计划、审批等工具 |

## 3. 变更单元总表

每个编号对应一份可独立提交的修改。状态取值：`未开始` / `进行中` / `已完成` / `已取消`。

| 编号 | 变更单元 | 阶段 | 状态 | 依赖 | 提交 |
| --- | --- | --- | --- | --- | --- |
| D0-1 | 决策事件表与读写 | P0 | 未开始 | - | - |
| D0-2 | 建议计划与最终计划关联 | P0 | 未开始 | D0-1 | - |
| D0-3 | 记录用户修正 diff | P0 | 未开始 | D0-2 | - |
| D0-4 | 活动流展示建议依据（只读） | P0 | 未开始 | D0-1 | - |
| D0-5 | 开关、保留期与清理 | P0 | 未开始 | D0-1 | - |
| D1-1 | 任务指纹 | P1 | 未开始 | - | - |
| D1-2 | 决策规则存储与生命周期 | P1 | 未开始 | D0-1 | - |
| D1-3 | 规则归纳 | P1 | 未开始 | D1-1、D1-2、D0-3 | - |
| D1-4 | 规划提示注入决策偏好 | P1 | 未开始 | D1-2 | - |
| D1-5 | 执行器偏好替换硬编码 | P1 | 未开始 | D1-1、D1-2、D1-4 | - |
| D1-6 | 前端「记住这个选择」 | P1 | 未开始 | D1-2、D1-5 | - |
| D1-7 | 影子评估脚本 | P1 | 未开始 | D1-1、D1-2、D1-3 | - |
| D2-1 | 工具使用统计 | P2 | 未开始 | D0-1 | - |
| D2-2 | `rankTools` 偏好加权 | P2 | 未开始 | D2-1 | - |
| D2-3 | 低风险自动决策门控 | P2 | 未开始 | D1-2、D1-5、D1-7 | - |
| D2-4 | 撤销与审计 | P2 | 未开始 | D2-3 | - |
| D2-5 | 评估 gate | P2 | 未开始 | D1-7、D2-3 | - |
| D3-1 | MCP `work_decide` | P3 | 未开始 | D1-2、D1-5 | - |
| D3-2 | MCP `work_decision_feedback` | P3 | 未开始 | D3-1 | - |
| D3-3 | 文档与契约 | P3 | 未开始 | D0-D3 | - |

## 4. 详细建议

### D0-1 决策事件表与读写

- **目标**：让「一次决策」成为一等记录，能按 owner、项目、类型查询。
- **改动点**：
  - `server/store.js` 的 `SCHEMA` 新增 `decision_events` 表。
  - 新建 `server/work/decision-log.js`，集中读写与脱敏。
  - `server/work/routes.js` 增加只读查询路由。
  - 新建 `server/decision-log.test.js`。
- **做法**：
  - 字段：`id / owner / project_id / task_id / type / task_signature / candidates / suggested / final / source / user_action / outcome / created_at`。
  - JSON 字段以文本存储；索引 `(owner, project_id, type, created_at)`。
  - 写入只走 service，不在各模块里直接 `store.put`。
- **验收**：
  - 新建、按项目/类型查询、跨 owner 不可见。
  - 关闭开关时不写入，读取接口返回空而不是报错。
  - 不记录提示词全文、密钥、令牌。
- **开关 / 风险**：`LAGENT_DECISION_LOG=1`，默认关闭；关闭时行为与现在完全一致。
- **依赖**：无。

### D0-2 建议计划与最终计划关联

- **目标**：知道某次最终计划来自哪次建议，为 suggested vs final 提供关联键。
- **改动点**：
  - `server/work/engine.js` 的 `suggestPlan` 返回 `suggestionId`，并落一条 `decision_events`。
  - `server/work/engine.js` 的 `startPlan` 接收 `input.suggestionId`，回填 `final` 与 `user_action`。
  - `src/api.ts`、`src/types.ts` 与计划创建调用处透传 `suggestionId`。
- **做法**：
  - `suggestionId` 用 `randomUUID()`。
  - `startPlan` 校验 owner 与 project 匹配；找不到时新建一条 `source:'user'` 的事件，不报错，兼容老客户端。
  - 计划取消、失败时也回填 `outcome`。
- **验收**：
  - 建议→创建计划能关联到同一条事件。
  - 老客户端不传 `suggestionId` 时计划创建不受影响。
  - 跨项目或跨 owner 的 `suggestionId` 被拒绝。
- **开关 / 风险**：随 D0-1 开关。
- **依赖**：D0-1。

### D0-3 记录用户修正 diff

- **目标**：拿到「Lagent 建议什么、用户最后改成什么」的结构化差异。这是最有价值的训练信号。
- **改动点**：
  - `server/work/decision-log.js` 增加 `diffPlanSteps(suggested, final)`。
  - `startPlan` 写入 `user_action: 'accepted' | 'edited'` 与 `diff`。
- **做法**：
  - diff 维度：步骤增删、执行器变更、步骤顺序、scope 变更、步骤文本摘要变更。
  - 只存结构化摘要，不存整段 prompt 原文。
  - 脱敏复用 `server/work/memory-capture.js` 的密钥 / 隐私标识 / 瞬时状态规则。
- **验收**：
  - 原样接受记为 `accepted`；改执行器或步骤记为 `edited`，diff 字段正确。
  - 含敏感值的文本不落库。
  - 步骤数量变化、顺序变化都能识别。
- **开关 / 风险**：随 D0-1 开关。
- **依赖**：D0-2。

### D0-4 活动流展示建议依据（只读）

- **目标**：让用户看到「为什么建议这样」，同时不改变任何执行行为。
- **改动点**：
  - `server/work/engine.js` 的 `detail` 投影增加只读字段。
  - `src/components/AgentThinkingPanel.tsx` 或运行详情组件展示。
  - `src/superagent.ts` 类型补充。
- **做法**：
  - 只显示：建议执行器、建议步骤数、依据类型（规则 / 案例 / 模型）、置信度。
  - 没有依据时显示「模型建议」，不显示空卡片。
- **验收**：
  - 没有 decision 数据时界面与现在一致。
  - 有数据时显示建议依据，不影响现有 e2e。
- **开关 / 风险**：只读，无执行风险。
- **依赖**：D0-1。

### D0-5 开关、保留期与清理

- **目标**：决策数据可控、可清理、可关闭。
- **改动点**：
  - `server/work/cleanup.js` 或现有清理任务增加 `decision_events` / `decision_rules` 清理。
  - 环境变量 `LAGENT_DECISION_RETENTION_DAYS`，默认 90。
  - `docs/api-contract.md` 补开关与保留期。
- **做法**：
  - 按 `created_at` 删除过期事件；已确认规则不自动删，只标记待复核。
  - 清理日志只记数量与类型，不记正文。
- **验收**：
  - 过期事件被清理；规则不被误删。
  - 关闭日志开关后不再新增，历史数据仍可读。
- **开关 / 风险**：默认 90 天；可在设置里改为 0 表示不自动清理。
- **依赖**：D0-1。

### D1-1 任务指纹

- **目标**：把任务转成可比较的 `task_signature`，供规则匹配与案例检索使用。
- **改动点**：
  - 新建 `server/work/task-signature.js`。
  - 复用 `server/work/task-analyzer.js` 的分类、scope、needs 逻辑。
  - 复用 `server/work/tool-ranking.js` 的中文二元组分词。
- **做法**：
  - 字段：`category / verbs / scopes / needs / projectId / risk / size / templateId`。
  - 纯本地计算，不调用模型、不联网。
  - 对同义动词做归一化（如「修 / 修复 / 改 bug」）。
- **验收**：
  - 同类任务签名接近，不同项目可区分。
  - 不依赖项目路径是否存在，远程项目也能生成。
- **开关 / 风险**：纯函数，无副作用。
- **依赖**：无。

### D1-2 决策规则存储与生命周期

- **目标**：规则可创建、确认、退役、查询，并与证据事件关联。
- **改动点**：
  - `server/store.js` 新增 `decision_rules` 表。
  - 新建 `server/work/decision-rules.js`。
  - `server/work/routes.js` 增加 CRUD 与 decision 路由。
  - 新建 `server/decision-rules.test.js`。
- **做法**：
  - 字段：`id / owner / project_id / type / match / action / confidence / support / status / provenance / last_applied_at / created_at / updated_at`。
  - `status`: `candidate` / `confirmed` / `retired`。
  - 同 owner + type + match + action 去重合并，累加 support。
  - 规则只能由用户显式确认，或由高支持低风险候选转 confirmed。
- **验收**：
  - 候选→确认→退役全链路。
  - 跨 owner 编辑/删除被拒绝。
  - 重复归纳不产生重复规则。
- **开关 / 风险**：随 `LAGENT_DECISION_LOG`；规则读取不影响现有执行。
- **依赖**：D0-1。

### D1-3 规则归纳

- **目标**：从重复修正中自动生成候选规则，不自动确认。
- **改动点**：
  - `server/work/decision-rules.js` 增加 `induceRules(events)`。
  - 在工单/计划结束后异步触发，参考 `memory-capture` 的 `setImmediate`。
- **做法**：
  - 同 type 下，任务指纹相似度 ≥ 阈值且最终选择一致 ≥ 2/3 次，生成 `candidate`。
  - 记录证据 `decision_event` id；冲突选择不生成。
  - 每轮最多生成 2 条，避免刷屏。
- **验收**：
  - 三次相同修正生成一条候选；两次不生成。
  - 选择冲突时不生成；重复归纳不重复建。
  - 归纳失败不影响工单收尾。
- **开关 / 风险**：默认只生成候选，不注入执行。
- **依赖**：D1-1、D1-2、D0-3。

### D1-4 规划提示注入决策偏好

- **目标**：让规划器在拆解时看到已确认的用户偏好。
- **改动点**：
  - `server/work/engine.js` 的 `suggestPlan` 组装 planner 入参时增加 `decisionPreferences`。
  - `server/work/agent-planner.js` 的 SYSTEM 与 prompt 增加「用户偏好」段。
  - `server/work/brain.js` 的 `think` 同样接收。
- **做法**：
  - 只注入 `confirmed`、未过期、项目匹配或全局的规则，最多 5 条。
  - 格式：「当 <match> 时，优先 <action>（置信度 / 依据）」。
  - 没有规则时不加这一段，保持原 prompt 完全不变。
- **验收**：
  - 有规则时 prompt 含偏好；无规则时 prompt 不变。
  - 偏好不改变安全策略、不改变工具白名单。
- **开关 / 风险**：只影响规划建议，不直接执行。
- **依赖**：D1-2。

### D1-5 执行器偏好替换硬编码

- **目标**：让 `pickExecutor` 的 `preferred` 来自学习结果，而不是写死的顺序。
- **改动点**：
  - `server/work/orchestrator/index.js` 当前 `const preferred = ['claude-code', 'codex', 'model']` 改为从规则读取。
  - `server/work/orchestrator/capabilities.js` 保持纯函数，不引入存储。
- **做法**：
  - 按当前任务指纹查 `confirmed` 的 `executor` 规则，生成 preferred 列表。
  - 无规则时回退现有硬编码顺序，行为不变。
  - 执行器不可用时自动跳过。
  - `LAGENT_ORCHESTRATOR=legacy` 路径不受影响。
- **验收**：
  - 有规则时优先选用户偏好；无规则行为与现在完全一致。
  - 规则指向不可用执行器时安全回退。
- **开关 / 风险**：只影响编排器选人，不绕过审批。
- **依赖**：D1-1、D1-2、D1-4。

### D1-6 前端「记住这个选择」

- **目标**：收集高质量显式反馈，而不是只靠审批通过。
- **改动点**：
  - 计划确认/编辑界面（`src/components/WorkOpsPanel.tsx` 或 `ProjectsPanel.tsx`）。
  - `src/api.ts` 增加规则创建调用。
- **做法**：
  - 用户改了执行器或步骤后，出现「记住这个选择」，可选「仅这个项目 / 所有项目」。
  - 同时提供「仅这次」；选「仅这次」不落规则。
  - 显式「记住」直接创建 `confirmed` 规则；隐式归纳仍只生成 `candidate`。
- **验收**：
  - 点「记住」后规则可查、可停用。
  - 点「仅这次」不产生规则。
  - 不影响计划创建与审批流程。
- **开关 / 风险**：前端入口随功能开关显示，默认关闭。
- **依赖**：D1-2、D1-5。

### D1-7 影子评估脚本

- **目标**：在不生效的情况下测量决策引擎与用户的一致率。
- **改动点**：
  - 新建 `scripts/eval-decision.mjs`。
  - `package.json` 增加 `eval:decision`。
- **做法**：
  - 回放 `decision_events`，隐藏 `final`，跑 `decide()`。
  - 统计 top-1 一致率、ask 率、按类型分组、样本数。
  - 输出 JSON 与简短摘要；无数据时明确输出 0 样本。
- **验收**：
  - 固定 fixture 可复跑；不调用外部网络。
  - 不影响现有 `npm run eval:golden`。
- **开关 / 风险**：只读脚本，无运行时风险。
- **依赖**：D1-1、D1-2、D1-3。

### D2-1 工具使用统计

- **目标**：从 `task.activity` 聚合每个项目/用户的常用工具，作为工具偏好原料。
- **改动点**：
  - 新建 `server/work/tool-usage.js`。
  - 工单结束后异步聚合，存 `tool-usage` 实体或写入 `decision_events`。
- **做法**：
  - 只记工具名、调用次数、成功/失败、项目、时间。
  - 不记工具参数；不记文件内容。
  - 按天聚合，保留期与 D0-5 一致。
- **验收**：
  - 调用后计数增加；失败也记录。
  - 不存敏感参数；跨 owner 不可见。
- **开关 / 风险**：默认关闭，随决策日志开关。
- **依赖**：D0-1。

### D2-2 `rankTools` 偏好加权

- **目标**：相似任务优先露出用户常用工具，减少每次重新选工具。
- **改动点**：
  - `server/work/tool-ranking.js` 增加可选 `preferred` / `usage` 参数。
  - `server/work/executors/model.js` 传入偏好。
- **做法**：
  - 在 `scoreTool` 上加小权重，不能压过工具名命中。
  - 只在工具数超过 top-k 时生效；核心工具始终保留。
  - 高风险工具不因偏好绕过审批。
- **验收**：
  - 无偏好时排序结果完全不变。
  - 有偏好时常用工具排名上升，top-k 仍包含核心工具。
- **开关 / 风险**：只影响声明给模型的工具顺序，不改变权限。
- **依赖**：D2-1。

### D2-3 低风险自动决策门控

- **目标**：显式开启后，对低风险决策自动应用；其他情况继续问用户。
- **改动点**：
  - 新建 `server/work/decision-policy.js`。
  - `engine.suggestPlan` 或前端预填处调用。
  - 环境变量 `LAGENT_DECISION_AUTO=0|suggest|auto`，项目级开关。
- **做法**：
  - 只允许 `template` / `executor` / `plan_shape` 三类。
  - 风险上限 `low` / `medium`；同一项目；连续成功次数 ≥ N；每日次数上限。
  - 必须命中 `confirmed` 规则且 `confidence` ≥ 阈值；否则 `ask`。
  - 任何安全审批不受影响。
- **验收**：
  - 关闭时行为完全不变。
  - 高风险、低置信度、跨项目、超限都回退问用户。
  - 每次自动决策写 `decision_event` 与 audit。
- **开关 / 风险**：默认 `0`；开启也先建议，`auto` 需要二次确认。
- **依赖**：D1-2、D1-5、D1-7。

### D2-4 撤销与审计

- **目标**：自动决策可回溯、可撤销。
- **改动点**：
  - `server/work/decision-log.js` 记录 `applied` / `cancelled`。
  - 运行详情加「撤销这次自动选择」。
  - `server/work/routes.js` 增加 action 路由。
- **做法**：
  - 未启动的工单可改回 `awaiting_review`。
  - 已启动的工单明确提示「撤销太晚」，不强行杀进程。
  - 撤销动作写审计，并降低对应规则置信度。
- **验收**：
  - 未启动可撤销；已启动明确拒绝。
  - 审计链完整，不丢历史。
- **开关 / 风险**：只影响选择，不影响已执行结果。
- **依赖**：D2-3。

### D2-5 评估 gate

- **目标**：防止自动模式让任务成功率下降。
- **改动点**：
  - `scripts/eval-decision.mjs` 增加 guardrail 模式。
  - 可挂到 `npm run check:changed` 或 CI 的可选步骤。
- **做法**：
  - 误自动率（自动后改回或失败）阈值。
  - 任务成功率不低于基线。
  - 样本不足时只报告，不 gate。
- **验收**：
  - 固定数据下指标稳定。
  - gate 模式失败时退出码非 0。
- **开关 / 风险**：只读评估，不影响运行时。
- **依赖**：D1-7、D2-3。

### D3-1 MCP `work_decide`

- **目标**：其他 Agent 可以问 Lagent「这个任务建议怎么分工 / 用哪个执行器」。
- **改动点**：
  - `server/work/mcp.js` 增加 `work_decide` 工具。
  - `docs/api-contract.md` 补契约。
- **做法**：
  - 输入：`type / task / projectId / candidates`。
  - 输出：`action / confidence / evidence / ask`。
  - 只读，不执行；遵守 owner 与工具 allowlist。
- **验收**：
  - 工具列表可见；只读；跨 owner 拒绝。
  - 无规则时返回 `ask:true` 而不是瞎猜。
- **开关 / 风险**：默认关闭，需显式开启 MCP 工具。
- **依赖**：D1-2、D1-5。

### D3-2 MCP `work_decision_feedback`

- **目标**：外部 Agent 回报结果，形成闭环。
- **改动点**：
  - `server/work/mcp.js` 增加 `work_decision_feedback`。
  - 写入 `decision_events.outcome` 或 `feedback` 字段。
- **做法**：
  - 只接受 `decisionId + outcome + 可选 note`。
  - 不接收任意 prompt 原文；限流。
- **验收**：
  - 反馈能调整规则置信度；非法 id 返回 404；不越权。
- **开关 / 风险**：默认关闭；只改置信度，不自动改规则内容。
- **依赖**：D3-1。

### D3-3 文档与契约

- **目标**：接口、开关、回退方式可查。
- **改动点**：
  - `docs/api-contract.md`、`README.md` 的开关段、本文件。
- **做法**：
  - 列 API、环境变量、默认关闭、回退方式、数据保留期。
  - 示例不含密钥、令牌、真实用户数据。
- **验收**：
  - 文档与实现一致；无敏感示例。
- **开关 / 风险**：文档改动，无运行时风险。
- **依赖**：D0-D3 各阶段。

## 5. 建议实施顺序

1. **P0 全做**：先拿到 `suggested vs final` 的真实数据，否则后面都是猜。
2. **D1-1 → D1-2 → D1-3 → D1-4 → D1-5 → D1-6 → D1-7**：先把执行器偏好跑通。
3. **P2 只做 D2-1 → D2-2 → D2-3 → D2-4 → D2-5**：工具偏好和低风险自动。
4. **P3 可选**：对外决策服务，等 P1/P2 有稳定数据再做。

## 6. 修改简要

2026-12-12 核查结论：仓库中还没有 `decision_events` / `decision_rules` 表，也没有 `decision-log.js`、`decision-rules.js`、`task-signature.js`、`tool-usage.js`、`decision-policy.js`；`suggestPlan` 尚未返回 `suggestionId`。因此 20 个变更单元全部为「未开始」，没有可删除的已完成项。

每完成一项，在这里补一行一句话总结。状态以第 3 节总表为准。

| 编号 | 一句话总结 | 完成日期 | 提交 |
| --- | --- | --- | --- |
| （暂无已完成项） | - | - | - |

## 7. 完成记录

| 日期 | 编号 | 结果 | 提交 | 备注 |
| --- | --- | --- | --- | --- |
| - | - | - | - | - |

## 8. 维护约定

- 每完成一个变更单元，把总表里的状态改为 `已完成`，在第 6 节「修改简要」补一行总结，并在第 7 节补日期、提交号与备注。
- 如果实现方式与建议不一致，先改本文件再写代码，避免文档与代码漂移。
- 如果某个建议确认不再需要，标 `已取消` 并写原因；确认无需保留时删除该条，只在第 6 节「修改简要」与第 7 节保留摘要。
- 每次只推进一个变更单元，完成后跑 `npm run check:changed`。
- 新增变更单元时沿用 `D<阶段>-<序号>` 编号，不重排已有编号。
