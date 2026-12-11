# Harness 升级实施计划（2026-12-11）

**Goal:** 把 Lagent 的「完成」从模型自述变成可验证事件，把「计划」从三步模板变成可核对的契约，把「禁止项」从提示词下沉到执行层。

**Architecture:** 不改执行器与工单主干；在编排器与工单之间补一层验收契约，在策略层补规则优先级，在上下文层补预算。所有改动带开关，关闭时行为与 2.4.0 一致。

**Tech Stack:** Node 22、Mastra 工作流、Express、React 19、node:test、Playwright；无新增运行时依赖。

**依据:** `docs/papers/agent-capability-research-2026-12.md`、`docs/papers/agent-harness-landscape-2026-12.md`。

---

## 0. 已确认决定（2026-12-11）

| # | 决定 | 选择 | 对计划的影响 |
|---|---|---|---|
| D1 | 验收命令从哪来 | **C：推断后展示，用户可改可关** | M1 推断结果必须写进计划；批准页展示来源，可编辑或禁用；禁用后回退产物检查 |
| D2 | 这轮做到哪 | **C：四个里程碑全做** | 按 M1 → M2 → M3 → M4 顺序推进，每个里程碑结束做一次评审与灰度，不一次性合并 |
| D3 | Checklist 权限 | **B：批准前可增删改，执行中只读** | M2 批准页支持编辑；运行开始后锁定，变更需走重规划 |
| D4 | 模型 verify | **B：有命令用命令，无命令才用模型** | M1 verify 步骤先走确定性验收；仅调研/分析等无命令模板保留模型兜底 |

**执行约定：**

- 每个里程碑独立开关，默认关；灰度通过后再默认开。
- 每个里程碑结束提交一次「可回滚的完整切片」，不把四个里程碑混在一个 PR。
- M1 与 M2 之间有验收点：用真实项目跑 10 次，确认验收失败能正确阻断，再进 M2。
- M3 与 M4 可在 M2 之后并行，但 M4 的上下文改动不得与 M3 的策略改动共用同一批文件。

---

## 1. 现状基线（已实查）

| 事实 | 位置 |
|---|---|
| 编排器派单不传 `verify` | `server/work/orchestrator/index.js:204` |
| 模板三步只有 prompt，无验收定义 | `server/work/orchestrator/templates.js` |
| verify 步骤按工单 `completed` 判定 | `server/work/orchestrator/index.js:352` |
| 工单级验收已支持白名单命令、退出码、`contains:` | `server/work/verify.js` |
| 自动验收与 critic 联动已存在 | `server/work/engine.js:1246` |
| 产物检查只查点名文件是否存在 | `server/work/artifacts.js:53` |
| 计划支持依赖图、检查点、重规划 | `server/work/schemas.js:51`、`plan-checkpoints.js` |
| 已有停滞/错误熔断 | `docs/agent-patterns.md` |
| 已有执行/协调 token 拆分 | `server/work/usage.js:23` |

**结论：不缺零件，缺接线。** M1 的核心是把已有的 `verify` 与 `acceptance` 接到编排路径上。

---

## 2. 里程碑总览

| 里程碑 | 周期 | 产出 | 开关 |
|---|---|---|---|
| M1 验收闭环 | 4–5 人日 | 编排器每步带验收；verify 步骤读回执；回执含退出码与输出摘要 | `LAGENT_ORCH_ACCEPTANCE=1` |
| M2 计划契约 | 3–4 人日 | 计划步骤带 `acceptance` + `checklist`；批准页可见可编辑；运行结束逐项核对 | `LAGENT_PLAN_CONTRACT=1` |
| M3 规则分层 | 3–4 人日 | 策略规则表（stop/ask/rewrite/llm_check），deny 全档生效 | `LAGENT_POLICY_RULES=1` |
| M4 上下文与工具整形 | 5–7 人日 | 工具返回统一结构、大结果落盘、上下文预算 | `LAGENT_CONTEXT_BUDGET=1` |

---

## 3. M1：验收闭环

### 3.1 任务

**M1-1 验收推断器**
- 新文件 `server/work/orchestrator/acceptance.js`
- 输入：项目根目录、步骤 kind、目标文本
- 输出：
  ```js
  { kind: 'command', command: 'npm test', expect: 'exit=0', source: 'package.json#scripts.test' }
  // 或
  { kind: 'artifacts', files: ['index.html'], source: 'goal' }
  ```
- 检测顺序：`package.json` scripts（`test` → `build` → `lint`）→ `pyproject.toml`/`pytest.ini` → `Cargo.toml` → `go.mod` → 产物检查 → 无
- 只返回 `normalizeVerify` 允许的命令；推断不出就返回 `null`，不猜。
- **D1=C 的要求**：推断结果写进计划步骤的 `acceptance`，并在批准页展示 `source`（例如 `package.json#scripts.test`）；用户可以改成白名单内其他命令，也可以一键禁用，禁用后回退产物检查。
- 单测：六类项目各一条；非法命令回退 `null`；无项目根回退 `null`；禁用后不产生 `verify`。

**M1-2 引擎暴露一次性验收**
- `server/work/engine.js` 新增 `runAcceptance({ verify, projectPath })`
- 内部复用 `runVerify` + `reviewAcceptance`，返回与工单 acceptance 同构的对象。
- 只读、无副作用、不写工单状态。
- 单测：通过/失败/命令非法/超时。

**M1-3 派单接 verify**
- `server/work/orchestrator/index.js` 的 `dispatch`：
  ```js
  const verify = step.acceptance?.kind === 'command' ? step.acceptance : undefined;
  const ticket = engine.command({ ..., ...(verify ? { verify } : {}) });
  ```
- 工单完成但 acceptance 失败 → 步骤直接标 `failed`，摘要带失败命令与退出码。
- 保留 `artifactGap` 作为第二层：文件没出现也算失败。
- 集成测试：verify 通过 / verify 失败 / verify 超时 / 无 verify 回退旧行为。

**M1-4 verify 步骤改读回执**
- `verifyStep` 不再默认派模型：
  - 有 `acceptance.command` → 调 `engine.runAcceptance`，写回 `run.steps[i].acceptance`；
  - 无命令 → 保留模型兜底（D4 的 B）。
- 回执结构固定：
  ```js
  { status: 'passed'|'failed', command, expect, exitCode, outputDigest, outputTail, at }
  ```
  `outputDigest` 为输出 sha256，`outputTail` 截尾 300 字；不存全量。
- 返工循环沿用现有逻辑，但「结论相同」判据改为 `status + outputDigest`。
- 测试：返工两轮仍失败即停；返工后 digest 不变即停。

**M1-5 开关与兼容**
- `LAGENT_ORCH_ACCEPTANCE=0` 时：不推断、不传 verify、verify 步骤走旧逻辑。
- 回归：现有 `work-orchestrator.test.js` 全绿。

### 3.2 验收指标

- 可执行任务的编排工单带 `verify` 占比 ≥80%（人工抽查 20 次运行）。
- verify 步骤「无回执却判通过」= 0。
- 失败运行的摘要必须包含命令或产物缺口。
- `npm run check:changed` 全绿。

### 3.3 风险

| 风险 | 缓解 |
|---|---|
| 推断错测试命令，跑半天才发现 | 批准页展示推断来源；用户可改；无把握就不推断 |
| 白名单拒绝项目命令（pnpm/vitest 参数） | 先扩 `SAFE_NPM_SCRIPTS` 与 `SAFE_PROGRAMS`，不加任意 shell |
| 直接验收改变运行语义 | 开关默认关；先内测再默认开 |
| Windows 路径/引号 | 复用 `normalizeVerify` 的解析，不自己拼命令 |

### 3.4 实施状态（2026-12-11）

- 已完成 M1-1/2/3/4/5 的后端闭环：`acceptance.js` 推断、`engine.runAcceptance`、派单携带
  `verify + verifyDeferred`、verify 步骤直接读回执、回执带 `outputDigest/outputTail`、返工按摘要停滞即停。
- 与计划的一处偏差：命令只挂在 verify 步骤，实现步骤只核对目标点名产物，避免同一次运行把测试跑两遍。
- 新增回归：`server/work-acceptance.test.js`、`server/work-engine-acceptance.test.js`、
  `server/work-orchestrator-acceptance.test.js`，共 23 条；开关关闭时行为不变的用例已覆盖。
- 未完成：D1=C 的「批准页展示来源、可编辑/禁用」没有落地——深度编排目前没有前端创建/审批入口，
  只有 `POST /api/work/runs` 与 approve 接口。需要先决定补入口，还是把编辑能力挪到 M2 的计划批准页。

---

## 4. M2：计划契约与 checklist

### 4.1 任务

**M2-1 计划 schema**
- `server/work/schemas.js`：步骤增加可选字段
  ```js
  acceptance: { kind: 'command'|'artifacts', command?, expect?, files?, source? }
  checklist: [{ id, text, done }]
  ```
- 旧计划没有这两个字段时按空处理，保证兼容。
- 单测：合法/非法/超长/旧计划。

**M2-2 模板带清单**
- `templates.js` 每步加 2–4 条 checklist，例如改代码：
  - 摸清现状：列出相关文件 / 说明影响面 / 未修改文件
  - 动手实现：改动的文件都在工作区 / 每处改动有理由 / 未顺带重构
  - 跑起来验证：验收命令退出码 0 / 失败原因已写清
- 模板只给默认值，用户批准前可改（D3 的 B）。

**M2-3 批准页**
- `src/components/SuperAgentShell.tsx` 的计划批准弹窗：
  - 显示每步的验收方式与 checklist；
  - 验收命令可编辑（仅白名单内），可一键禁用（禁用后只做产物检查）；
  - 可勾掉不适用项，但需填原因；
  - 显示「预计 token / 风险步骤」。
- **D3=B 的要求**：编辑只在批准前有效；计划一旦开始执行，checklist 与验收命令锁定，要改必须走重规划。
- 不改 API 形状，复用现有计划创建接口。

**M2-4 运行结束核对**
- `run.digest` 增加：
  ```
  验收：3/3 通过
  清单：8/9 完成；未完成：xxx（原因）
  ```
- 未完成项不阻断，但必须显式列出；验收未通过则运行失败。

### 4.2 验收指标

- 计划批准页 100% 展示验收方式与 checklist。
- 运行结束清单勾选率可统计；「做漏」类返工下降 ≥30%（对比 20 次基线）。
- 旧计划创建/执行不回归。

### 4.3 实施状态（2026-12-11）

- 计划创建页已接住规划器返回的 `scope / verify / contract`，并展示每步验收命令、完成清单与必须落盘的
  文件；验收命令可在白名单内修改，也可一键禁用（只查产物）。勾掉不适用清单项必须填原因，原因写进
  `contract.constraints`，不再静默删除。
- 计划一旦开始执行，详情页只读展示契约与验收，修改需要走重规划；D1=C 的编辑能力因此落在创建（批准前）
  这一步，深度编排运行仍没有前端创建入口。
- 四套模板每步补了 2–3 条完成清单；派单时附在提示词末尾，返工步骤同样带清单。
- 运行 digest 增加「验收 X/Y 通过」。清单逐项完成情况没有可靠的执行器回执，暂不自动判定，digest 明确
  写「需人工核对」，避免把「已下发」冒充成「已完成」。
- 新增回归：`src/plan-draft.test.mjs`、`server/work-templates.test.js`，以及派单清单下发的集成用例。

---

## 5. M3：规则分层

### 5.1 任务

**M3-1 规则表**
- 新文件 `server/application/policy/rules.js`
  ```js
  { id, on: 'action', match, when, enforce: 'stop'|'ask'|'rewrite'|'llm_check', priority }
  ```
- 先手写 10 条：工作区外删除、`rm -rf`、改 `.git/hooks`、读凭据文件、外网下载后执行、`git push --force` 等。
- `command-risk.js` 保持 `classifyCommand()` 返回契约，内部改为查规则表；无命中回退现有四档。

**M3-2 优先级与 deny**
- 求值顺序：`stop` 优先于 `ask` 优先于 `rewrite` 优先于默认档；同优先级按 `priority` 数值。
- `stop` 在任何审批模式下都生效，包括自动/完全放行。
- 单测：每条规则正反例；「自动模式下 deny 仍拦截」；误报样本。

**M3-3 审计与展示**
- 拦截时记录 `ruleId`、命令摘要、判定耗时。
- 审批中心展示规则 id 与原因，不只显示「危险」。

### 5.2 验收指标

- 危险命令在自动模式下拦截率 100%（20 条样本）。
- 正常命令误报 <5%。
- 单次判定 <5ms（本机均值）。

### 5.3 实施状态（2026-12-11）

- 规则表原本已在 `server/application/policy/rules.js` 落地并被模型执行器调用；本轮补齐同档规则
  `priority` 求值、`.git/hooks` 写入与 `core.hooksPath` 修改规则，以及 `rm -rf` 的批量删除匹配。
- `stop` 在完全权限下仍先于权限分支执行；新增模型执行器回归：写 `.env` 被拒绝且不落盘，拦截活动里
  带 `ruleId`、命令摘要与判定耗时。
- 需要确认的命令把 `ruleId / ruleReason` 写进 `accessRequest`，审批记录与「需要你」列表都会显示规则 id
  和原因，不再只有一句「危险」。
- 新增回归：同档优先级、hooks 正反例、完全权限 stop、审批携带规则 id。

---

## 6. M4：上下文与工具整形

### 6.1 任务

**M4-1 工具返回统一结构**
- 新文件 `server/work/tool-result.js`
  ```js
  { ok, error_class, retryable, next_hint, truncated, artifact_ref, summary }
  ```
- 先接 terminal / MCP / CLI 三类输出；大结果落盘到工单 artifacts，只回 `artifact_ref` 与 3–5 行摘要。
- `error_class`: `network` / `permission` / `not_found` / `timeout` / `syntax` / `unknown`。
- 单测：成功、失败、超大输出、二进制输出。

**M4-2 上下文预算**
- `server/work/agent-context.js` 增加预算对象：
  - system 永不压缩；
  - working：最近 3 张工单摘要；
  - recall：记忆/技能按条数与 token 上限。
- 技能正文上限（参考 Claude Code：单技能 5k、合计 25k），超限截断并标注。
- 黑板从 800 字符硬截断改为三栏（已决策/未决/证据），按当前步骤切片注入。
- 单测：超预算顺序、关键约束保留、token 不随轮次线性增长。

### 6.2 验收指标

- 工具输出平铺注入 token 降 ≥30%（同一组 10 个任务对比）。
- 30 轮长会话注入 token 稳定在阈值内。
- 关键约束（禁止项、验收命令）在压缩后仍可被检索到（人工抽检 10 次）。

### 6.3 实施状态（2026-12-11）

- 新增 `server/work/tool-result.js`：成功结果统一 `{ok,tool,...}`；超过 6k 字符的输出落盘到
  `<workspace>/.lagent/tool-results/<任务id>/`，模型只收到 `artifact_ref`、最多 5 行摘要与字节数，
  完整文件记入 `artifacts.cli.toolArtifacts`；落盘失败时退回内联截断。Office 文档超过 20k 字符时
  落盘为 `.txt`，只回摘要与引用。二进制只报字节数；错误统一 `error_class / retryable / next_hint`，
  并保留原 `code` 与 `details`。已接到内置模型执行器的成功/失败两条路径，新增 12 条单测。
- 技能正文预算：单篇 5k、单任务合计 25k（可用 `LAGENT_SKILL_TEXT_LIMIT` /
  `LAGENT_SKILL_TOTAL_LIMIT` 调整），超限截断并标注原因，新增执行器级回归。
- 黑板改为三栏切片：`board-brief.js` 输出「已决策 / 未决 / 证据」，未决优先占预算，超限先砍较早
  证据；派发时带上当前步骤。新增 4 条纯函数测试，编排器集成用例同步改为断言新格式。
- 30 轮上下文：补齐 30 轮工具结果的预算回归，确认 system 不压缩、最近 8 条保持原样、注入体积
  不超过 `CONTEXT_BUDGET_BYTES`（60KB）；已有的确定性折叠不再依赖模型摘要。
- `.lagent/` 不再算进项目改动：工具结果、计划产物与附件都是运行存档，`git status` 解析时统一过滤，
  避免把 `tool-results` 冒领成用户改的文件。
- 未做：单独的记忆/技能 token 计量对象。现有字符预算与折叠已覆盖验收指标，等有真实长会话样本
  再改成结构化 token 预算，避免先改注入格式。

---

## 7. 测试与发布

| 阶段 | 命令 | 通过标准 |
|---|---|---|
| 每个任务 | `node --test <新增测试>` | 新增用例全绿 |
| 每个里程碑 | `npm run check:changed` | tsc + arch gate + 全量单测全绿 |
| M1/M2 | `npm run test:e2e -- e2e/plan-*` | 计划批准与验收流程通过 |
| 发布前 | `npm run build` + 手工跑一次真实项目 | 验收失败时运行确实标失败 |

**灰度**：四个开关默认关；先在本地与一个真实项目各跑 10 次，再默认开。开关状态写进运行记录，便于对照。

---

## 8. 明确不做

- 不引入通用 Agent 框架（11 个生产 harness 中 0 个这么做）。
- 不默认多 Agent；不因为「别人有」就加 hooks/记忆层。
- 不做自动工作流搜索（评测样本不足，会过拟合）。
- 不抄六档权限；三档 + 硬 deny 足够。
- 不做向量检索式代码检索；继续用文件树/ripgrep/符号。
- 不改执行器内部 prompt 风格；本轮只动契约与验收。

---

## 9. 排期建议

```
第 1 周：M1（验收闭环）       → 交付后你验一次真实运行
第 2 周：M2（计划契约）       → 交付后你验一次批准页与 checklist
第 3 周：M3（规则分层）       → 与 M1/M2 独立，可并行
第 4 周：M4（上下文整形）     → 放最后，避免和验收改动互相干扰
```

如果只先做一件：**M1**。它不改产品形态，只把已有验收接上，收益最直接、回滚最容易。

---

## 10. 交付物

- 代码：按里程碑提交，每个里程碑一个 PR/分支。
- 测试：每条约定的单测 + 集成测试。
- 文档：更新 `docs/orchestrator.md` 的验收章节；新增 `docs/harness-upgrade-validation.md` 记录灰度数据。
- 回滚：开关置 0 即回旧行为；数据字段全部可选，旧记录可读。
