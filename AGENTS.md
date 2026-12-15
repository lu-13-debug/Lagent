# AGENTS.md

给在本仓库工作的 Agent 的工程规则。优先遵守本文件；与其它说明冲突时，以更保守、更小的改动为准。

## 先理解，再动手

- **先复用再重写**。新增实现前，先搜同名能力、现有模块与 `server/application/`、`server/adapter/` 的分层；不建平行实现。
- **先读再改**。改动 `git`、审批、凭据、路径解析、执行器、远程节点时，先读对应文档与测试：`docs/orchestrator.md`、`docs/second-computer.md`、`docs/connectors.md`、`docs/api-contract.md`、`server/work/*.test.js`。
- **保持小步**。一次只做一件事；能用一个函数解决就不要引入新层。不要顺手重构无关代码。

## 代码风格

- 文件名描述内容，禁止 `helpers.js`、`utils.js`、`common.js`、`misc.js`。
- 注释只在代码说不清时写，尽量一行；不写复述代码的注释，也不留大段被注释掉的代码。
- 错误信息面向用户，写清“发生了什么、怎么办”；内部错误用 `code` 区分，不把堆栈或密钥返回给前端。
- 服务端使用 ESM、`node:` 前缀导入；前端沿用现有 React + TypeScript 风格，不新增状态管理库。
- 新增依赖前先证明标准库或现有依赖做不到；CLI 保持零依赖。

## 一等公民

所有改动都要考虑这些场景，不能只在“Windows + git 仓库 + 本机执行器”下成立：

- Windows / macOS / Linux：路径分隔符、大小写、盘符、UNC、编码（Windows 命令输出可能是 GBK）。
- 远程节点：项目可能不在服务器上，远程路径只在该节点执行；不要假设 `fs` 能读到文件。
- 手机 / PWA：窄屏、触摸、无悬停、系统通知权限。
- 非 git 文件夹：git 操作失败要降级，不要让整个项目不可用。
- 云端模式：Webhook、连接器等能力在云端可能明确不可用，返回结构化错误而不是 500。

## 质量闸门

- 提交前运行 `npm run check:changed`（类型 + 架构 + 棘轮 + 测试）；不用 `--no-verify` 绕过。
- `npm run gate:arch` 包含两层：
  - `scripts/check-architecture.mjs`：`server/application/` 不得依赖框架、数据库、子进程、文件系统或网络。
  - `scripts/check-ratchets.mjs`：行数、超大文件数、同步文件操作、越界 `execFileSync` 等只能变好。
- 棘轮不是禁止，而是“不许变差”。确实需要放宽时，在同一处改动里下调 `config/*-baseline.txt` 并在提交说明里写理由。
- 新路由要有契约与测试；改接口时同步 `docs/api-contract.md` 与前端类型。

## 测试规则

- 一个不变量胜过十个例子：测状态转换、安全边界、持久化与并发，而不是按钮文案和类名。
- 测试必须调用真实代码；不要复制实现到测试里再断言副本。
- 期望值硬编码；修复回退时必须让测试失败。
- 新增能力默认关闭或保守默认，并补一条“关闭时行为不变”的测试。
- 涉及路径、审批、凭据的修复，至少覆盖 Windows 路径与越界输入。

## 安全与提交

- 不提交密钥、`.env`、凭据文件、`data/` 下的运行数据；日志与错误信息里不能出现令牌、Cookie、提示词全文。
- 审批仍然是人做的决定；自动化只能提出、不能代签。
- 没有明确要求不要 `commit` / `push`；不要改写他人历史。
- 提交信息写清用户可见的变化与风险；需要时附上 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## 决策记忆：P0-P3 全部完成（20/20）

- **当前状态：P0（D0-1 至 D0-5）、P1（D1-1 至 D1-7）、P2（D2-1 至 D2-5）与 P3（D3-1 至 D3-3）全部完成（20/20）。** 后续改动不要破坏默认关闭、人工审批与保留期约定。
- 修改建议、状态与完成摘要见 `docs/decision-memory-proposal.md`。
- 默认关闭：`LAGENT_DECISION_LOG=1` 才会写计划建议/最终计划事件、工具使用统计与调用决策规则；继续开启 `LAGENT_DECISION_AUTO=0|suggest|auto`（默认 `0`）才启用低风险自动决策门控。自动模式仍要求同项目已确认规则、置信度≥0.75、连续成功≥2、每日≤5、风险 low/medium、类型仅 `template/executor/plan_shape`，且必须打开项目级二次确认开关（`decision-setting` 集合，`GET/PUT /api/work/decision-policy`）；否则回退 `ask`。审批仍由人决定、自动化不得代签；不自动放行高风险工具/网络/密钥/项目外写入与删除。自动选择可在未启动工单上撤销（已启动提示撤销太晚且不杀进程），撤销写审计并降低规则置信度。
- 保留期由 `LAGENT_DECISION_RETENTION_DAYS` 控制（默认 90，0 不清理），`tool-usage` 与决策事件共用保留期，均复用 `entities` 集合、不新增 SQLite 表。`npm run eval:decision:guardrail` 只读评估，样本不足只报告不 gate，不挂入 `npm run check:changed`；如挂 CI 只能作为可选步骤。
- MCP 决策工具默认隐藏，需 `LAGENT_MCP_DECISION=1` 才在 `tools/list` 暴露：`work_decide` 只读返回 `action/confidence/evidence/ask`（无规则 `ask:true`）；`work_decision_feedback` 只接受 `decisionId/outcome/note`，非法 id 404、跨 owner/项目 403、只读令牌 403、默认每 owner 每分钟 20 次（`LAGENT_DECISION_FEEDBACK_LIMIT` 可调），只调整规则置信度不改规则内容；反馈需 `LAGENT_DECISION_LOG=1`，关闭返回 503。
- 完成一个变更单元要更新总表状态，在「修改简要」补一行总结，并在「完成记录」补日期与提交号；确认不再需要的条目可删除，但摘要要保留。
- 未完成的编号不要提前实现；一次只推进一个编号。
