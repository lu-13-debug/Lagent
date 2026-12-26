# 更新记录

## 2.8.20 — 2026-12-26

清理已失效的旧分析产品验收脚本，并重写仍适用的验收脚本为当前 Lagent 工作台流程。只发桌面端与云端静态资源，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 清理旧脚本：删除仍指向旧分析产品 UI/接口的 `data-first-check.mjs`、`report-assets-check.mjs`、`report-explorer-check.mjs`、`sharing-check.mjs`、`task-control-check.mjs`、`ui-clarity-check.mjs`、`wallet-sync-check.mjs`。
- 重写验收脚本：`browser-check.mjs`（登录、五入口导航、桌面/手机布局）、`accounts-check.mjs`（创建、切换、退出与重新登录）、`appearance-check.mjs`（本地/云端主题与侧栏折叠）、`commands-check.mjs`（真实命令面板与内置命令）、`model-settings-check.mjs`（模型中心凭据保存与模型检测）、`desktop-check.mjs`（打包桌面端隔离云端夹具完整流程）。
- 文档：`README.md` 验证章节与 `desktop-smoke.mjs` 提示更新为当前脚本。
- 测试：`npm run check:changed` 通过（tests 1757 / pass 1757 / fail 0）；6 个重写验收脚本全部通过，其中桌面脚本对 2.8.19 安装版验证通过。

## 2.8.19 — 2026-12-26

修复 MCP 提示词列表会保留纯空白参数名的问题。只发桌面端与云端静态资源，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- MCP 提示词：`server/work/mcp-client.js` 的 `listPrompts()` 先对参数名去首尾空白再截断，纯空白名称会被过滤，不再出现在提示参数列表里。
- 回归测试：`server/work-mcp-client.test.js` 新增用例覆盖提示词分页列举、提示名与参数名去空白/过滤，以及 `getPrompt()` 返回内容读取。
- 测试：`npm run check:changed` 通过（tests 1757 / pass 1757 / fail 0）。

## 2.8.18 — 2026-12-26

修复 MCP 配置与插件安装/更新时丢失用户设置、计划验收/汇总步骤缺少角色边界、命令安全规则误杀等回归问题。只发桌面端与云端静态资源，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- MCP 配置：托管 MCP 的 cwd 越出工作区时回落到工作区根目录，不再被整条丢弃；项目 `.mcp.json` 越界仍按原规则丢弃。
- 插件市场：首次安装保留已有的手动 MCP 配置且不以同名覆盖；更新插件时保留启用状态、审批模式、工具白名单与网络白名单，仅在命令或参数变化时重置工具白名单并记录变更。
- 计划步骤角色：`engine.js` 的 `startPlan` 将步骤 `role` 传入执行器输入，验收/汇总步骤可据此收紧边界，避免实现步骤返回 `done:false` 被误判为失败。
- 工具参数：`list_files` 省略 `path`（或空串）时按工作区根目录处理并做只读权限检查，不再直接拒绝。
- 安全规则：`disk-format` 规则仅匹配命令位置的格式化命令，不再误杀 `git log --pretty=format`、`npm run format` 等参数；`format`、`format.com`、`Format-Volume`、`mkfs` 仍拦截。
- 测试：新增/补充 MCP 客户端、插件市场、命令安全、计划步骤角色与只读工具单测；e2e 测试服务提供 onboarding 已完成接口，避免首次向导遮罩。
- 测试：`npm run check:changed` 通过（tests 1756 / pass 1756 / fail 0）；Playwright e2e 全量 153 passed / 2 skipped / 0 failed；隔离实例 66 项真实链路（定时任务、多步计划、技能、插件、MCP）全部通过。

## 2.8.17 — 2026-12-24

修复插件升级到移除部分组件的版本后旧技能目录残留、卸载插件也无法清理的问题，并完善更新失败时的回滚。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 旧技能清理：`server/work/market/service.js` 在插件更新时对比新旧 `components.skills`，把新清单不再包含的旧技能目录移出工作区并保留到 `.lagent/skill-backups` 备份，避免卸载插件后遗留无主技能目录。
- 失败回滚：更新中途失败时先恢复已移除的旧技能，再撤销本次写入的新技能并还原被同名覆盖前的备份，最后恢复插件目录、命令与 MCP 配置。
- 编排数据库路径：编排器运行库改为跟随实例数据目录（`<dataDir>/orchestrator.db`），不再依赖进程工作目录下恰好存在 `data/`；修复全新环境（如 CI 或首次安装）调用续跑接口时因无法打开相对路径数据库而返回 500 的问题。
- 代码清理：移除未使用的 `DiffView` 组件与专属样式、`scripts/fix-workspace-path.mjs` 一次性迁移脚本，以及未使用的导入、私有常量与前端属性；收紧 CSS 行数棘轮基线（19319→19227、17781→17681），不改变功能行为。
- 回归测试：`server/work-market.test.js` 新增「更新时移除旧技能组件会清理目录并保留备份」和「更新中途失败会回滚已覆盖的技能、命令、MCP 与插件目录」两条用例。
- 测试：`npm run check:changed` 通过（tests 1751 / pass 1751 / fail 0）；隔离环境完成技能与插件专项接口测试 104/104、真实大模型技能测试 13/13、插件市场单测 11/11。

## 2.8.16 — 2026-12-24

修复 HTTP 全局错误中间件丢失业务错误码的问题，让插件更新确认、技能冲突、续跑产物变化确认等前端流程正常工作。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 公开业务错误码白名单：新增 `server/public-error-codes.js`，列明前端有界面契约的 `MCP_CONFIG_CHANGED`、`skill_exists`、`plugin_skill_exists`、`STALE_ARTIFACTS`、`CONNECTOR_DISABLED`、`APPROVALS_DISABLED` 及附件确认/取消/类型/大小相关码；`server/app.js` 的全局错误中间件按白名单返回 `code`，并透传经脱敏的 `changes`（插件 MCP 配置变化）、`conflict`（技能冲突）与 `stale`（产物变化）字段，仍不透传内部/供应商错误码。
- 编排路由错误码：`server/work/routes.js` 的 `runRoute` 在续跑遇到 `STALE_ARTIFACTS` 时返回 `code` 与 `stale`，不再只返回错误文案。
- 回归测试：`server/work-market.test.js` 的 HTTP 流程补充插件更新 409 `MCP_CONFIG_CHANGED`（含 `changes`）与确认后更新、`plugin_skill_exists` 冲突；`server/work-fresh-user.test.js` 补充技能重复安装 409 `skill_exists`（含 `conflict`）；新增 `server/public-error-codes.test.js` 验证续跑 409 `STALE_ARTIFACTS` 与受影响步骤。
- 文档：`docs/api-contract.md` 同步插件安装/更新错误响应中的 `conflict` 与 `changes` 字段。
- 测试：`npm run check:changed` 通过（tests 1749 / pass 1749 / fail 0）；`npm run build` 成功。

## 2.8.15 — 2026-12-24

修复多 Agent 只读分工步骤被误判失败、以及 Windows 下审批允许的命令未真正执行的问题。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 只读分工步骤误判：`model.js` 增加明确的只读任务识别（只读梳理/检查/交叉验收等），没有文件改动时不再因总结提到后续步骤「尚未执行/尚未完成」而命中拒绝或部分完成正则；真正读取被拒、无权限或 `done:false` 仍判失败。
- 规划角色透传：`engine.js` 的项目上下文输入不再只透传 `coordination/verify/synthesis`，补上 `implement/document`，让计划里的实现步骤能按分工边界收尾。
- 审批允许命令未执行：Windows 下 `cmd.exe` 通过 `execFileSync` 传参时内层引号被转义成反斜杠，`node -e "..."` 被拆坏后以退出码 0 静默结束且没有副作用；改为按 Node shell 的方式包裹命令并设置 `windowsVerbatimArguments`，保留引号与重定向。
- 回归测试：新增 `server/model-command-allow.test.js` 验证审批允许后命令真正落盘；`server/model-implement-role.test.js` 新增只读梳理步骤与真实拒绝两条用例。
- 测试：`npm run check:changed` 通过（tests 1748 / pass 1748 / fail 0）；修复后真实模型复测审批允许路径生成标记文件、7 步多 Agent 库存任务计划 completed（隐藏验收全通过、16 条测试通过，同会话追加需求后 20 条测试通过），单 Agent 多模块任务与 6 并发排队/多轮测试通过。

## 2.8.14 — 2026-12-24

修复单工单自动执行遇到并发上限时永久卡在「排队中」的问题，并让其它启动失败明确落盘。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 排队不再静默卡死：`engine.js` 的 `command()` 在并发满时保留 `queued` 并写入「排队中：并发执行达到策略上限，空闲后自动启动」摘要，不再吞掉启动异常。
- 名额释放自动拉起：新增 `drainQueued()`，在单工单完成、停止、执行器启动失败释放名额以及服务恢复时，按创建时间自动启动没有执行记录的排队工单；计划步骤仍由 `advancePlan` 推进。
- 启动失败写明原因：非并发类启动错误落为 `blocked`/`failed`，带 attention、摘要与报告，用户可重试，不再停留在无提示的排队状态。
- 回归测试：`server/work.test.js` 新增 3 条用例覆盖并发满后完成自动启动、停止后自动接上、重启恢复遗留排队工单及失效执行器处理；`engine.js` 因排队兜底净增 53 行，`config/engine-lines-baseline.txt` 由 4215 调整为 4268。
- 测试：`npm run check:changed` 通过（tests 1745 / pass 1745 / fail 0）；四轮复杂任务测试（多 Agent 业务实现与多轮追加、单 Agent 跨文件重构、审批拒绝/允许边界、插件+技能+定时任务组合）均通过；修复后用真实模型并发发送 4 个任务（并发上限 2），2 个进入排队并在名额释放后自动启动，4 个全部完成。

## 2.8.13 — 2026-12-24

继续修复多 Agent 复杂协作中内置模型实现步骤的边界与收尾判定，并放宽步数预算。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 实现步骤边界提示：`model.js` 为 `implement` 角色补充系统提示，只负责当前分工文件范围，不替队友改测试、文档或其它模块；队友负责的部分未完成不算自己失败，自己改动完成并自检后 `final.done` 写 `true`。
- 步数耗尽收尾提示按角色区分：`implement` 角色收尾时只判断自己负责的部分，已完成即输出 `done:true`，不再因队友文件尚未完成而输出 `done:false`。
- 步数预算：`engine.js` 中建议步骤的 `stepInput` 将 `maxSteps` 从 10 提高到 14，避免多模块任务在读文件、改文件、自检命令之间耗尽步数。
- 步骤提示：`managed-suggested-steps.js` 补充 `done` 语义，负责的部分完成即输出 `done:true`，队友负责的部分未完成不算本步失败。
- 测试：`npm run check:changed` 通过（tests 1742 / pass 1742 / fail 0）；真实大模型复测 7 步多 Agent「图书馆借阅」项目全部完成、计划 completed，同会话追加 `memberSummary` 后独立测试 14/14 通过。

## 2.8.12 — 2026-12-24

修复多 Agent 协作中内置模型的实现步骤被误判失败的问题，并放宽建议步骤的步数预算。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 实现步骤拒绝判定修正：`model.js` 接受 `implement` 角色；分工实现步骤已经写改文件并给出 `done:true` 时，总结里说明「尚未完成（属队友职责）」不再命中「只做了一部分」启发式而判失败；明确 `done:false` 或未写任何文件时仍按失败处理。
- 步数预算：`engine.js` 中建议步骤的 `stepInput` 将 `maxSteps` 从默认 6 提高到 10，避免模型读文件、改文件再跑验证命令就耗尽步数。
- 测试：新增 `server/model-implement-role.test.js`；`npm run check:changed` 通过（tests 1742 / pass 1742 / fail 0）；真实大模型复测多 Agent 协作 5 个步骤全部完成、计划 completed，AI 规划 3 步全部完成，同会话多轮追加 lowStock 通过。

## 2.8.11 — 2026-12-24

修复多 Agent 协作中内置模型的验收步骤丢失协作角色、被误判为拒绝任务的问题。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 透传协作角色：`buildSuggestedManagedSteps` 调用 `stepInput` 时把 `kind`（主步骤）与 `verify`（额外代码验收步骤）作为角色传入，`engine.js` 的 `stepInput` 将 `role` 传给 `managedExecutorInput`，修复内置模型验收步骤因 `input.role` 为空触发“未完成/拒绝”判定而被标记失败、进而导致下游汇总步骤被阻塞的问题。
- 测试：`server/managed-plan-steps.test.js` 新增回归用例，验证 implement 与 verify 步骤分别收到对应角色；`npm run check:changed` 通过（tests 1739 / pass 1739 / fail 0）；修复后真实大模型复测多 Agent 协作 6 个工单全部完成、AI 规划 3 步全部完成。

## 2.8.10 — 2026-12-24

修复模型执行命令失败时丢失 stderr 报错信息的问题。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 保留命令错误输出：`server/work/executors/model.js` 的 `runCommand` 失败分支此前用 `error.stdout || error.stderr` 取输出，空 stdout 是 Buffer（truthy），导致 stderr 里的报错被丢掉，模型只看到「退出码 1」而无法自我纠正，真实多 Agent 任务中因此重试失败、后续验收步骤卡住。改为同时拼接 stdout 与 stderr，均为空时回退到 `error.message`。
- 测试：新增 `server/model-command-failure.test.js` 覆盖 `node --check` 失败时 stderr 报错回到观测结果；`npm run check:changed` 通过（tests 1738 / pass 1738 / fail 0）；用真实大模型重新验证多 Agent 协作、AI 规划、收件箱拒绝与同会话多轮任务全部符合预期。

## 2.8.9 — 2026-12-23

修复多 Agent 协作模式中的规划依赖、步骤分类与交叉验收调度缺陷。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 保留主控工作步骤并修复依赖映射：`buildSuggestedManagedSteps` 不再过滤规划分给内置 `model` 的工作步骤，依赖只映射到当前步骤之前已存在的计划步骤，修复多 Agent 会话报 `第 2 步依赖必须引用更早步骤`。
- 修正步骤类型识别：`normalizeManagedPlanSteps` 在判断验收步骤前先去掉“不要/不改/不修改”等否定分句，避免“不改动测试文件”的实现步骤被误判为验收步骤。
- 防止验收自锁：计划推进时交叉验收不再等待依赖自己的下游工作步骤；新增 `waitsForStep` 依赖链判断，避免实现步骤依赖验收步骤时互相等待导致计划卡死。
- 测试：补充多 Agent 规划步骤与依赖链回归用例；`npm run check:changed` 通过（tests 1737 / pass 1737 / fail 0）；用真实大模型和本机 Claude Code 验证 5 步多 Agent 协作任务（协调/实现/测试/交叉验收/汇总）全部完成且独立测试通过。

## 2.8.8 — 2026-12-23

修复模型执行器在命令审批结束后未清理等待状态的问题，解决拒绝审批后出现幽灵审批与任务反复重启。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 审批状态清理：在 `server/work/executors/model.js` 新增统一的 `askAccess`，所有 `requestAccess` 返回后（允许、拒绝或超时）把任务从 `awaiting_approval` 恢复为 `running`、删除 `accessRequest` 并持久化；修复 `run_command`、递归删除、MCP 逐次确认与外部内容污染确认分支此前未清理状态，导致引擎持续判定任务仍在等确认、审批后继续生成幽灵审批并在批准时重启整个任务的问题。
- 测试：新增 `server/model-access-approval.test.js`，覆盖命令审批允许/拒绝后任务状态恢复、挂起请求清理与命令执行结果；保留既有 1000 行大测试文件的棘轮基线不扩大。`npm run check:changed` 通过（tests 1735 / pass 1735 / fail 0）；`npm run build` 成功；全量 Playwright E2E 153 通过 / 2 跳过。

## 2.8.7 — 2026-12-23

修复「需要你」收件箱审批不生效与失败恢复接口空响应，补齐全功能实测中发现的交互缺陷。只发桌面端，Android 外壳维持 2.8.4；不改业务状态机语义与数据结构。

- 收件箱审批生效：`/api/work/inbox/approvals/:id/resolve` 与批量批准在落审批决议后，复用与桌面审批入口相同的副作用逻辑，按审批类型推进工单（`engine.action`）、权限（`engine.permissionDecision`）或运行编排器（`started.approve`）；幂等重复点击不重复触发副作用，副作用失败时审批置为 `expired`。修复收件箱批准/拒绝后工单停留在 `awaiting_review` 的问题。
- 失败恢复接口：`POST /api/work/inbox/failures/:ticketId/recover` 正确 `await` 异步恢复动作并返回建议/执行结果，不再恒返回 `{}`。
- 项目详情加载态：加载中提示改为「正在读取项目…」，不再误报「这个项目已不在列表里」。
- 测试：补充收件箱审批副作用（单条、幂等、批量、失败过期）与失败恢复路由回归用例；`npm run check:changed` 通过（tests 1734 / pass 1734 / fail 0）；`npm run build` 成功；全量 Playwright E2E 153 通过 / 2 跳过。

## 2.8.6 — 2026-12-23

侧栏导航精简与页面排版整理：左侧一级入口收敛为 5 个，运行、Agent 会话、模型接入、运行诊断与设置收进左下角「更多入口」折叠菜单；计划详情长目标结构化分段；模型接入与 Agents 页按 Magpie 风格重排，支持为检测到的本机 Agent 选择模型。

- 侧栏导航：一级入口保留工作台、需要你、计划、项目、Agents；运行、Agent 会话、模型接入、运行诊断、设置移入左下角折叠菜单（窄屏图标轨同样可用），展开文案与标题同步更新。「需要你」保留警示角标，「运行中」数量在折叠菜单「运行」项内以中性角标显示；运行页签切回运行列表。
- 计划详情长目标：新增 `src/components/plan/plan-goal.ts`，超长目标自动拆出短标题与「计划目标」分段卡片，支持按标签、编号列表、换行与长句分段；卡片多列自适应、段落层次清晰、可收起/展开，短目标保持原样标题兼容旧数据。
- 模型接入页重做：顶部本机 Agent 列表展示图标、名称、类型、版本、状态、命令行、模型下拉与启用开关，可直接为外部 CLI（`cliModels`）与内置 Lagent（`composerModel.profileId`）选择并持久化模型；模型供应商改为简洁列表（品牌图标、Base URL 单行省略、Key 提示、模型数、使用状态）；可用模型汇总凭据与网关模型；网关密钥与接口地址改为宽卡片、URL 整行可读可复制；接入片段、用量与账本同步统一卡片排版，移除内联样式。修复进入模型接入页不触发服务端 provider 探测的问题。
- Agents 页整理：移除重复的本机 Agent 列表与冗长说明，改为图标 + 简洁主从布局，详情新增「默认模型」选择；多 Agent 协作补齐 `cliModels` 回退与团队默认 profile。
- 图标与测试：新增 `src/components/agents/agent-icons.ts`（Agent 品牌图标与供应商图标映射）；新增 `e2e/model-access.spec.ts`、`src/components/plan/plan-goal.test.mjs`，更新 `e2e/shell-nav.spec.ts`、`e2e/superagent-shell.spec.ts`、`e2e/plan-pages.spec.ts`、`e2e/desktop-layout.spec.ts`。`npm run check:changed` 通过（tests 1731 / pass 1731 / fail 0）；`npm run build` 成功；全量 Playwright E2E 153 通过 / 2 跳过。

## 2.8.5 — 2026-12-23

LogTrace 风格视觉层加强：中性石墨深色仪表盘 + 紧凑排版，桌面端与手机版共用同一色板与令牌；不改功能、接口、数据与业务语义。

- 色板与主题：`src/appearance.css` 改为中性石墨灰阶——深色画布 `#111214` / 表面 `#1B1D21` / `#22252A` / `#2B2F35`、近白强调 `#E7E9EC`、低饱和紫辅色 `#A99BF0`，状态色 `#4ADE80` / `#F0B26B` / `#F16D6D`；浅色画布 `#F3F4F6`、炭黑强调 `#1B1D21`、辅色 `#675DC4`、状态色 `#178A4F` / `#A0660B` / `#C23F32`。新用户默认深色，已保存偏好保留；`theme-color` 同步为 `#111214` / `#F3F4F6`，PWA manifest 与 Service Worker 同步新色板。新增圆角/字号/指标字号令牌（`--sa-r-10`、`--sa-fs-11/18/metric`），补 `--sa-text-1` 等旧别名。
- 桌面壳与工作台：侧栏 224px、顶栏 52px 实底、内容区 24px padding；页面统一 `PageHeader` 标题层级（20px/600），移除工作台大标题 hero；工作台为 4 段 `StatStrip` + 2fr/1fr 主列（需要你、进行中计划）与可折叠右列（快捷指令、最近对话、工作区状态）；底部输入坞在落地页收成 56px 紧凑条，聚焦/有建议时展开。
- 计划页：列表/看板/详情统一 12px 圆角与 1px 边框，看板列以顶部 2px 状态线替代整列状态底，卡片 `surface-2`，当前步骤用 accent 边框 + soft 底，已完成步骤折叠为紧凑行。
- 项目/Agents/设置：项目页改为 270px 主列表 + 详情主从布局；Agents 主从布局与设置左侧分类导航统一表面与选中态；移除主按钮未定义的 `--on-accent` 引用，修复深色/浅色下按钮文字不可见。
- 手机版：同步中性石墨亮/暗色板与字体栈（IBM Plex Sans + 系统中文字体），卡片 12px 圆角、去毛玻璃与整卡状态底色、模板去除三色轮换；首页新增 2×2 统计格（待你决定 / 运行中 / 进行中计划 / 今日完成），计划卡与详情改用左侧状态色条。
- 测试与截图：更新 `appearance.test.mjs`、`theme-a.test.mjs`、`concise-theme.test.mjs`、`typography.test.mjs`、`mobile-style-guard.test.mjs` 与桌面/手机 Playwright 用例（默认深色、无 hero、紧凑输入坞聚焦展开、新强调色）；新增 `VISUAL_REFRESH_SHOTS=1` 亮暗对照截图用例，输出到 `docs/screenshots/visual-refresh/{desktop,mobile}/`（桌面 1440×900 / 1280×800 / 1024×768 与手机 360/375/390）。`npm run check:changed` 通过（tests 1728 / pass 1728 / fail 0）；`npm run build` 成功；全量 Playwright E2E 151 通过 / 2 跳过（截图用例仅显式开启时运行）。

## 2.8.4 — 2026-12-22

按《Lagent UI 架构排版优化与计划体系策略》完成第 0–5 批与第一批遗留补齐（设计底座与守卫、桌面壳与工作台、计划列表/详情/编辑器与追加事件、手机计划查看、项目卡/只读 Git 与 Agents/页面整理、会话转交）。

- 第 0 批 · 设计底座与守卫：`src/appearance.css` / `src/ia-theme.css` 统一间距 `--space-1..6`（4/8/12/16/24/32）、单一字号阶梯 `--fs-*`、同心圆角 `--r-*` 与既有语义色；新增 `src/ui-primitives.css` 与 `src/ui/` 复用件（PageHeader、StatStrip、Card、ListRow、StatusPill、FilterBar/Tabs、EmptyState、Drawer/Sheet）；新增桌面样式守卫 `scripts/desktop-style-rules.mjs`、`src/desktop-style-guard.test.mjs` 与基线 `config/desktop-style-baseline.json`，新样式文件零裸色值/裸间距；`scripts/check-ratchets.mjs` 新增 CSS 总行数、超 1000 行 CSS 文件数与 `src/superagent.css` 行数三项棘轮（`css-lines-total` 基线由 19301 上调为 19689，仅因新增 `plan.css` / `workbench.css` / `ui-primitives.css` 页面样式；`superagent.css` 保持 10113 行不再增长）。
- 第 1 批 · 桌面壳与工作台：落地页重做为 `WorkbenchLanding`（PageHeader + 四段 StatStrip + 2/3+1/3 布局），去掉三处重复的「需要你」；右侧 dock 仅在桌面工作台且有当前会话/工单时显示，落地页隐藏，tab 收敛为「结果 / 变更 / 产物 / 上下文」（`results/changes/artifacts/context`，含旧 key 别名与 flag 关闭回退）；顶栏统一全局动作与右坞开关；侧栏按新分组重排为七个一级入口（工作台 / 需要你 / 计划 / 运行 / 项目 / Agent 会话 / Agents）并把模型接入、运行诊断、设置收进「更多」菜单，定时任务并入运行页签，旧深链 `reports/routines/tools/skills/memory` 自动归一化；角标只保留「需要你」待处理数与「运行中」中性数字；布局偏好改用版本化 localStorage key 并保留旧值回退。
- 第 2 批 · 计划列表与详情：新增 `GET /api/work/plans?projectId=&status=&limit=&cursor=`（倒序游标分页、状态白名单校验、不泄露内部字段），非托管计划步数上限由 5 提升到 8（`server/work/engine.js`、`server/work/agent-planner.js`、`server/model-hub.js`、`server/mobile-gateway.js` 与契约同步，托管计划仍为 10）；计划界面从 `SuperAgentShell` 拆到 `src/components/plan/`，新增列表页 `?view=plans`（列表/只读看板切换、筛选、项目筛选、空态/错误重试）、详情页 `?view=plan&plan=<id>`（主列进度与步骤时间线 + 右栏产物与证据/需要你/关联，支持取消二次确认、重规划剩余步骤与导出交接单）以及 `plan-model` 旧计划兼容容错；计划样式进入独立 `src/plan.css`。
- 第 3 批 · 整页计划编辑器：新增 `?view=plan-new` 整页编辑器替换旧 `PlanBuilder` 弹窗，支持 2–8 步、依赖与窗口步骤、就地校验、草稿 localStorage 自动保存/恢复、AI 规划确认替换与撤销（不静默覆盖）、逐步确认文案（`每一步等你确认；权限与预算限制不变`）、创建后跳转详情页；`SuperAgentShell.tsx` 由 4461 行降至 4309 行（-152 行，达到 >150 行目标但未到 -250 行理想值），右坞部分 JSX 提取为 `src/components/rail/RailPanes.tsx`。
- 测试与文档：新增 `server/work-plans.test.js`、`src/components/plan/plan-model.test.mjs`、`src/plan-draft.test.mjs`、`src/desktop-style-guard.test.mjs`、`e2e/plan-pages.spec.ts`、`e2e/desktop-layout.spec.ts`（`DESKTOP_SHOTS=1` 更新基线截图），并更新 `e2e/plans|window-plan|shell-nav|superagent-shell|rail-workbench|rail-preview.spec.ts`、`server/work.test.js`、`src/typography.test.mjs`；同步 `docs/api-contract.md`、`docs/mobile-app.md`（手机端计划页随后在第 4 批补齐）；新增桌面基线截图 `docs/screenshots/desktop-sea-salt/workbench-v2-{1440,1280,1024}.png`、`plans-{list,board}-1440.png`、`plan-{detail,editor}-1440.png`。`npm run check:changed` 通过（tests 1705 / pass 1705 / fail 0）；`npm run gate:arch` 8/8 通过；`npm run build` 成功；相关 Playwright E2E 52/52 通过（计划与布局 21、壳/右坞/运行 11、导航关联回归 20）。
- 计划状态追加事件（N17）与列表校验下沉：新增 `server/work/plan-events.js`（数据目录 `plan-events.jsonl` 追加式 JSONL、八类事件、摘要脱敏、损坏行容错、追加失败内存排队重试、重放读模型），`GET /api/work/plans|:id` 与手机投影优先读模型、旧计划无事件回退原字段；`GET /api/work/plans` 的 status/projectId/cursor 白名单校验下沉 `server/work/plan-query.js` 与 `engine.listPlans`（400 `INVALID_PLAN_STATUS|INVALID_PLAN_PROJECT|INVALID_PLAN_CURSOR`），路由只做适配。
- 第 4 批 · 手机计划查看：`GET /api/mobile/plans`、`GET /api/mobile/plans/:id` 只读白名单投影（2–8 步、`Cache-Control: no-store`、404 `PLAN_NOT_FOUND`，bootstrap plans 不再截断 2 条）；`MobilePlans` 计划卡列表/详情（进度、完成步骤折叠、失败原因与受阻提示、查看工单）、工单「计划步骤」可点跳转计划详情、顶部运行中胶囊与跨端完成/失败/待审批 toast；手机样式守卫继续通过。
- 第 5 批 · 项目卡与只读 Git：新增 `server/work/project-git.js`（`GET /api/work/projects/:id/git` 分支/版本/脏状态/diff 统计，非 Git/远程/不可用留空不造假）与 `server/work/project-metrics.js`（项目列表附带最近 Agent、待审批、授权档、Token/成本/用时聚合）；`ProjectCards` 展示首行 4 指标 chip 与第二行状态 tags、整卡可点进项目（按钮区 stopPropagation，默认落概览）；项目概览新增只读 Git 状态块。
- 第 5 批 · Agents 主从、会话转交与页面整理：Agents 页拆出 `AgentsWorkspace/ToolsTab` 等模块（左 Agent 列表 + 右会话/能力/授权，toolbar 搜索/重新扫描）；新增 `POST /api/work/session-actions/handoff`（默认关闭、预览不落库、确认在目标 Agent 新建会话写入摘要、失败回滚且原会话保留）与桌面「转交给其他 Agent」弹窗；`SuperAgentShell.tsx` 继续瘦身至 4209 行（较 4461 减 252 行）；工作台底部输入条改实底停靠并为最后一张卡预留安全间距（1440×900 与 1280×800 不遮挡）。
- 测试与文档：新增 `server/plan-events.test.js`、`server/work-plans.test.js`、`server/project-git.test.js`、`server/mobile-plans.test.js`、`e2e/project-cards.spec.ts`、`e2e/external-session-handoff.spec.ts`、`e2e/workbench-dock.spec.ts`、`e2e/mobile-plans.spec.ts`；更新手机视觉基线（含 `plan-detail-*`）、桌面 1440×900/1280×800 基线，同步 `docs/api-contract.md`、`docs/mobile-app.md` 与本日志。

- 页面骨架收尾与最终验证：`ExternalSessionsPanel`、`DiagnosticsPage`、`ModelAccessPanel`、`SkillsPanel`、`ReportCenter`、`InboxPanel`、`ProjectsPanel`、`SuperAgentShell`（Agents/运行/报告/定时/记忆/设置）的页头迁移到 `PageHeader`，报告页签/筛选与 Agents/运行/技能页签迁移到 `Tabs`/`FilterBar`（`SuperAgentShell.tsx` 4201 行）；新增专项链路 E2E `e2e/plan-ticket-approval-mobile.spec.ts`（计划详情 → 所属工单 → 审批 → 手机查看）；工作台 1440×900/1280×800 顶部与滚到底截图、项目卡/只读 Git 1440×900 截图写入 `docs/screenshots/desktop-sea-salt/`。最终 `npm run gate:arch` 8/8（engine 4215/4215、CSS 总行数 19313/19689、superagent.css 10079/10113），`npm test` 1723/1723 通过（`check:changed` 中两条无关浏览器/模型超时单测重跑 48/48 通过），全量 Playwright E2E 分 5 批 144/144 通过。

- 第 6 批 · 清理、守卫与发布准备：`InboxPanel` 类型筛选由原生 select 改为 `FilterBar` 按钮组（`aria-pressed`、计数、键盘切换、375px 换行不溢出，新增 `e2e/inbox-filter.spec.ts`）；`WorkOpsPanel`/`ToolRegistryPanel`/`ProjectsPanel` 自定义页签迁移到共用 `Tabs`；`scripts/desktop-style-rules.mjs` 新增 accent 不铺大容器 / 状态色不铺满整卡规则与 `--inventory` 存量清单，`.ui-card.is-accent` 改为边框强调 + 普通表面，`scripts/desktop-style-guard.test.mjs` 补规则用例；`scripts/check-ratchets.mjs` 新增 `desktop-css-lines` 与 `css-files` 棘轮（CSS 总行数基线收紧至 19319、`superagent.css` 收紧至 10079），`plan.css/workbench.css/ui-primitives.css` 均在守卫与统计内；手机 `/api/mobile/plans*` 失败语义明确：401 走既有设备失效回配对页，500/网络错误不登出、保留旧数据或空态并提供重试、无未处理 Promise rejection，旧手机 mock 规格补齐 plans mock，`mobile-runs|mobile-plans` 新增计划卡进详情、空数组、401、500/网络错误用例；新增计划边界与容错测试（空计划、依赖成环/自依赖、取消后重试、手机缺字段降级、损坏/未知事件与旧状态不一致重放/投影降级）；移除 `plan-query.js`/`session-actions.js` 未使用导出；同步 `docs/structure-inventory.md`、`docs/api-contract.md`、`docs/mobile-app.md` 与 `README.md`。验证结果：连续两轮 `npm run check:changed` 均为 tests 1728 / pass 1728 / fail 0（约 2m22s 与 2m19s，本轮无无关超时），`npm run gate:arch` 10/10（`engine.js` 4215/4215、`superagent.css` 10079/10079、CSS 总行数 19319/19319、桌面 CSS 17781/17781、CSS 文件数 25/25），桌面样式守卫 4/4，`npm run build` 成功；全量 Playwright E2E 41 个 spec 分 4 批 151/151 通过（桌面布局/收件箱/项目卡/工作台 29、计划/项目/转交 27、运行/工具/设置 27、手机端 68；第 2 批与第 4 批各修复一处测试选择器与计划 mock 后重跑通过）。

## 2.8.3 — 2026-12-22

- 内置模型网关（「模型接入」页重做）：不再检测 Magpie / cc-switch 等本机工具，改为在 Lagent 内部提供类似 Magpie 的模型入口——复用「模型与 API」里配置的凭据、配置档与 Key 池，对外提供 OpenAI Chat Completions（`/api/model-gateway/v1/chat/completions`）、OpenAI Responses（`/v1/responses`）、Anthropic Messages（`/v1/messages`、`/v1/messages/count_tokens`）与 `/v1/models` 兼容端点；按协议与模型名路由到配置档并替换模型、透传流式响应、Key 池自动故障转移、累计网关用量；用 `lgw_` 网关密钥鉴权（`Authorization: Bearer` 或 `x-api-key`），云端把哈希登记到账号库定位账号工作区，重置后旧密钥立即失效。仍受 `LAGENT_MODEL_ACCESS=1` 开关控制（默认关闭）。页面展示密钥（复制/显示/重置）、接入地址、配置档列表、可直接复制的环境变量/curl 片段与用量统计。
- 云端 Agent 会话（外部会话）可见：桌面端本机节点打开 `LAGENT_EXTERNAL_SESSIONS=1` 后，以 `external-sessions` 能力上报会话摘要（白名单字段、按账号隔离、只存实例内存），云端桌面/手机页面可看到本机 Claude Code / Codex / OpenCode / Copilot 会话列表与状态；消息正文按需通过节点任务从本机读取、不落云端存储，离线或未开启时给出明确错误。
- 测试与文档：新增 `server/model-gateway.test.js`、`server/external-session-bridge.test.js`；同步 `docs/api-contract.md`。

## 2.8.2 — 2026-12-22

- 视觉重做「海盐蓝灰」：从 8 套配色示例中选定方案 7，桌面端与手机版统一改为蓝灰/深蓝墨中性底 + 雾蓝 `--accent`、海盐绿 `--accent-2`、灰紫 `--accent-3` 三强调色，状态使用 `--success/--warning/--danger` 的 soft 底与同色文字；令牌唯一定义在 `src/appearance.css`，同步清理 `concise-theme.css` 与 `appearance-overrides.css` 的重复/打印色值块，图表补齐 chart-4/chart-5。桌面落地侧栏 accent-soft 选中 + 3px accent 左条、按名称轮换三色的工作区头像、tint 工作台提示与指标卡、状态软胶囊、按类型着色的轨迹/时间线、聊天用户气泡 accent-soft、全部图表多色；手机落地工作台 tint 问候区、模板 pill 三色轮换、底部导航 accent-soft 胶囊选中、状态卡与时间线类型色、指标 tint 卡、我的分组卡与离线页同步。`theme-color` 改为 `#F5F7F9` / `#0A1117`，Service Worker 壳缓存升到 `v4`。新增三强调色对比度单测并更新 `appearance.test.mjs`、`theme-a.test.mjs`、`concise-theme.test.mjs` 与 `e2e/mobile-design.spec.ts`。
- 跨 Agent 工作台 R1 观测台（WP0–WP8）：本机 Agent 自动探测（`LAGENT_AGENT_DISCOVERY=1`，覆盖配置目录/PATH/快捷方式/注册表/进程）、Claude Code / Codex / OpenCode / Copilot CLI 外部会话只读聚合与 SSE 进度、统一项目视图与外部项目纳入、统一用量账本与 JSONL 导出、托盘/迷你状态条与手机只读「会话」页。外部会话正文默认不上云、不进离线缓存。
- 跨 Agent 工作台 R2 项目上下文（WP9–WP14）：Project Bible 版本化知识库、参考/示范库、想法收件箱与口语需求编译、Skill 捕获与 Swarm 协作技能、项目内可视化调参面板、全局搜索扩展（外部会话/项目/Bible/参考/技能等来源）；均默认关闭，按 `LAGENT_PROJECT_BIBLE` / `LAGENT_PROJECT_REFERENCES` / `LAGENT_IDEA_INBOX` / `LAGENT_SKILL_CAPTURE` / `LAGENT_TUNES` / `LAGENT_GLOBAL_SEARCH` 开启。
- 跨 Agent 工作台 R3 指挥与交付（WP15–WP21）：外部会话续聊（Claude/Codex/OpenCode/Copilot 常驻进程池）、原生能力透传与中途换 Agent、行式会话终端（逐条走审批）、Swarm 编排 v2（依赖图、worktree 隔离、集成测试步、预算/深度上限）、交接契约与验收引擎（未覆盖约束拦截、返工 ≤2 轮、证据包）、注意力收件箱与审批硬安全（载荷哈希、状态重验、幂等、批量仅低风险）、失败分类与局部恢复、三档 Preset 与首次启动向导、成本硬闸门与缓存工程、领域专家包（office-pack / research-pack）。
- 跨 Agent 工作台 R4 底座与生态（WP22–WP26）：记忆底座（append-only 事件日志 + FTS5/可选向量、改口/过期/删除传播）、OS 沙箱配置预览与远程节点能力上报、移动写入与离线队列、评测外化（40 条基线任务集、三模式同预算对照、发布门禁、LICENSE/SECURITY/README 双语/代码签名说明）、只读计量网关与模型接入页、自管 Git 账本、小组件目录。全部能力默认关闭，关闭时行为不变。
- 手机版 2.0 信息架构完成：底部五个一级入口「工作台 / 需要你 / 运行 / 会话 / 我的」，旧 `?tab=tickets|inbox|settings|agents` 与 `?focus=needs` 自动落到新入口并改写地址栏；移除 `?mobile=0` 旧界面，访问时归一化到新 5 tab 工作台并从 URL 删除 `mobile` 参数。
- 工作台重做：落地页合并日期标题、待处理事项（最多 2 条，可直接提交审批）、内嵌输入区（附件/消息/语音/发送 + 一行「单 Agent · 默认模型 · 默认工作区」摘要，点击打开「本次对话设置」Sheet 调整协作方式、协作 Agent、模型与工作文件夹）、模板与最近对话；离线提示与待同步计数显示在输入区下方；会话抽屉只保留对话、工作文件夹与「我的」；完整对话历史改为独立页面并按工作区分组。
- 需要你统一审批中心：合并 `GET /api/mobile/approvals?status=all` 与工单 `attention`，按 ticket 去重，分待处理/已处理并展示风险与「查看依据」；提交后乐观更新、失败保留卡片提示错误；审批中心关闭时回退任务确认并提示；401 触发设备失效回配对页。
- 运行与会话：运行页集中任务/定时、计划进度、日期分组与筛选，详情提供吸顶主操作条、时间线、产物、审批、停止/重试（重试为主按钮）与已完成/失败工单的交接表单；会话页支持 300ms 防抖搜索、状态/Agent/项目/归档筛选、消息工具组折叠、只看对话与归档/取消归档。
- 新增服务端手机会话归档接口 `POST /api/mobile/agent-sessions/:id/archive`（默认关闭，关闭返回 403 `SESSION_ACTIONS_DISABLED`，开启返回 `{sessionId,archived,archivedAt}`）与列表 `archived=exclude|only|all`、`project` 同时匹配项目路径/名称；开启时附 `archived/archivedTotal/archiveFilter`，关闭时响应形状不变，消息仍不泄露本机路径。
- 我的与离线：Agents 下沉到「我的 → Agents」（`?tab=agents` 归一化到 `?tab=me&page=agents`），只读详情可「用它开始」回到工作台预选；账户与设备/外观/通知与推送/能力与市场/离线速记/更新均改为 hub + 子页，撤销设备与退出登录使用内置确认面板，不再出现浏览器原生弹窗；离线速记支持本机队列查看、立即同步与丢弃。
- 项目与工作区只读页（WP-M10）：新增 `GET /api/mobile/projects` 与 `GET /api/mobile/projects/:id` 白名单投影，返回项目、会话设置（默认执行器/规则同步）、Project Bible 与项目记忆（不下发 markdown 与内部字段）；「我的 → 项目与工作区」支持项目列表与详情深链 `?tab=me&page=projects&project=<id>`，未开启 Bible/会话设置时给出默认提示，手机端不提供编辑。新增 4 条 Playwright E2E 与 3 条服务端测试，云端白名单同步登记。
- 手机视觉系统：统一间距令牌 4/8/12/16/24/32、无衬线正文 + 等宽数字（tabular-nums）、16px 共用左缘；采用海盐蓝灰三强调色与状态 soft 底同色字，修复令牌循环引用导致颜色失效，壳根补回 `.mob-ia` 令牌作用域；附件样式拆到 `mobile-media.css`（`mobile-pages.css` 降至 1000 行内）；重拍 360/375/390 明暗主题视觉基线（海盐蓝灰），设计规则 E2E 视口矩阵补 430×932 与 768×1024。
- PWA 与 Android 外壳：manifest 固定竖屏，背景/主题色改为蓝灰 `#F5F7F9`；Service Worker 壳缓存升级到 `lagent-shell-v4`，离线兜底页同步海盐蓝灰新令牌；Android 外壳通过 `LagentShell.setTheme` 桥接明暗状态栏/导航栏，版本 2.8.2（versionCode 20802），随本次发布提供 `Lagent-android-2.8.2.apk`。
- 桌面端按同一套规则做低风险优化：页面外边距/标题间距回到 4/8/12/16/24/32 刻度，计数、计时、用量、指标与时间统一 tabular-nums 并对计数/用量使用等宽体，选区强调色统一走 `--accent-soft`；本次同步将桌面端切换为海盐蓝灰。
- 测试与文档：新增手机审批、外部会话、设计规则、项目与工作区 E2E 与主界面/会话归档/项目名筛选/项目只读投影服务端测试；同步 `docs/api-contract.md`、`docs/mobile-app.md`；配色巡览页 `docs/screenshots/mobile-palettes/index.html` 已更新为已上线的海盐蓝灰令牌与工作台/需要你/运行/任务详情浅深截图，桌面工作台标准/简洁浅深截图补在 `docs/screenshots/desktop-sea-salt/`；八套配色示例保留在 `docs/screenshots/palette-options/index.html`。`npm run check:changed` 通过（tests 1687 / pass 1687 / fail 0）；全量 Playwright E2E 124/124 通过；`npm run build` 成功。

## 2.8.1 — 2026-12-20

- 修复定时任务新建表单在默认执行策略下无法使用：新建例行任务、设置「协作与自动化 → 例行任务」改用项目允许的执行器列表（始终包含可用的 Lagent），策略执行器晚到或变更时自动回退到列表第一项，执行器下拉不再为空、创建按钮不再永久禁用。
- 修复插件命令页看不到项目级插件命令：打开「命令」页签时按当前默认项目读取命令，插件安装到项目后其命令立即可见。
- 测试：新增定时任务 Playwright E2E（创建、校验、立即运行、详情、停用/启用、删除）与插件命令页项目级命令回归用例；旧 E2E 用例改用深链或折叠菜单适配侧栏导航。`npm run check:changed` 通过（tests 1521 / pass 1521 / fail 0）；`npm run test:e2e` 106/106 通过；`npm run build` 成功；`npm run gate:arch` 5/5 通过。Android 外壳维持 2.7.8。

## 2.8.0 — 2026-12-19

- 权限中介与执行诊断：CLI 写任务因权限策略被拦截时进入待审批并生成 `permission` 类审批，批准仅将本次执行升级为完全权限，不会改动全局策略；拒绝或重复拦截直接失败并给出诊断。失败/受阻工单的投影与 trace 附带脱敏后的 `diagnosis`（错误码、原因与下一步建议）。
- Claude Code 权限映射统一由权限中介处理：`read` 使用计划模式、`workspace` 使用自动模式并在需人工确认时立即拒绝、`full` 使用完全权限参数，避免空转到回合上限。
- 任务评测：新增细节任务与质量任务集、checkers 校验器及 `eval:details` / `eval:quality` 脚本，更新 criteria 锁定清单；真实评测支持分类通过率与回归对比。
- 新用户或新账号的技能与插件：插件 CLI 子进程的 `HOME`/`USERPROFILE` 指向当前用户/账号 home，避免跨账号共享插件目录；官方技能首次拉取失败时明确提示检查网络或代理、成功拉取后自动缓存离线可用；未安装 Claude Code CLI 时插件与市场页说明原因并提供「重新检测」。
- 稳定性：附件索引写入失败可回滚新增/删除并清理临时文件，恢复后可重试；MCP 客户端在子进程崩溃或启动失败后可重新拉起并清空残留缓冲；MCP 网络代理上游超时返回 504，客户端断开或关闭时同步释放上游连接。
- 界面性能：项目、评测报告、诊断、技能、记忆、自动化、连接器、远程节点与设置弹窗等非首屏面板改为按需加载，`SuperAgentShell` 首屏脚本由 585 KB 降至约 297 KB，构建不再出现超大分块警告。
- 质量：`npm run check:changed` 通过（tests 1521 / pass 1521 / fail 0）；`npm run gate:arch` 5/5 通过；`npm run eval:golden` 30/30 通过；`npm run build` 成功。Android 外壳维持 2.7.8。

## 2.7.9 — 2026-12-18

- 侧边栏精简为四个一级入口：「工作台」「项目」「运行与产物」「定时任务」；「运行」与「产物」合并为「运行与产物」，打开后仍保留运行/产物子页签。
- 「Agents」与「设置」收进左下角折叠菜单：点击账号右侧的折叠按钮展开，选择后自动收起；折叠成 56px 图标轨时由底部「更多入口」按钮打开同一菜单。
- 侧边栏只保留中段一条滚动条：移除工作文件夹列表内部的独立滚动条；「最近对话」移到「工作文件夹」上方。
- 测试与验收：`npm run check:changed` 通过（tests 1488 / pass 1488 / fail 0）；侧栏导航 Playwright E2E 7/7 通过；Android 外壳维持 2.7.8。

## 2.7.8 — 2026-12-17

- 修复内置命令 `/new`：在已有草稿时执行「新建任务」会清空当前输入并提示「已回到新任务」，不再残留命令前的草稿或命令文字。
- 修复右坞工作台刷新后被「需要你」抢占：刷新载入的既有待确认事项只建立基线，不再覆盖按任务记住的 tab；运行中真正新增待确认事项时仍会自动切回「需要你」。
- 测试与验收：同步 E2E 用例到当前界面（5 个右坞 tab、6 个一级导航、C 模式 56px 图标轨、D2 多 Agent 结构、移动端新版「我的」页与技能面板等），全量 Playwright E2E 104/104 通过；`npm run check:changed` 通过（tests 1488 / pass 1488 / fail 0）；`npm run eval:golden` 30/30 通过；Android 外壳同步升至 2.7.8（versionCode 20708）。

## 2.7.7 — 2026-12-17

- 对话页视觉统一：大屏按 3.0 语义 token 重做选中态、按钮、卡片与输入区，宝蓝主操作、浅蓝选中底、统一 12px 圆角；多 Agent 回复改为 D2 方案（左侧 Agent 名录、右侧选中详情，结论与可展开过程在同一处，支持切换工单与确认执行）。
- 对话页响应式：窗口缩到 900px 及以下切换 C 方案，56px 图标侧栏、极简顶栏与「更多」菜单（对话/运行/时间线/本轮改动/工作台）、正文 720px 居中、悬浮输入条，右坞自动收起；760px 及以下多 Agent 退化为堆叠卡片，发送按钮保持自适应宽度。
- 草稿保护：桌面端按群组、会话、工单与项目/新对话分别保存输入草稿，手机端按会话分桶并持久化，切换对话或新建对话不再清空已输入内容。
- 修复 Windows 任务栏图标与桌面图标不一致：清理与 Lagent 共用 AppUserModelID 的旧 Electron 开始菜单快捷方式后，任务栏按 Lagent 品牌图标与名称显示。
- 质量：`npm run check:changed` 通过（tests 1488 / pass 1488 / fail 0）；Android 外壳同步升至 2.7.7（versionCode 20707）。

## 2.7.6 — 2026-12-16

- 多 Agent 团队协作默认自动执行：省略 `autoRun` 时按策略默认自动推进协调、协作、交叉验收和 Lagent 汇总，不再每一步都需人工审批；显式 `autoRun:false` 或策略开启「先批准再执行」时仍逐步等待确认。
- 包含 2.7.5 全部修复：续跑期间不提前汇总、外部 CLI 主进程退出后按退出码结算、多 Agent 协作与交叉验收、重启恢复、报告摘要与只读判定、文案与权限一致。
- 质量：`npm run check:changed` 通过（tests 1486 / pass 1486 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.6（versionCode 20706）。

## 2.7.5 — 2026-12-16

- 修复交叉验收等步骤因服务重启/中断进入自动续跑后，汇总步骤被误判为部分完成而提前放出的竞态；续跑期间下游保持等待，续跑成功后再继续汇总，重试次数用尽后才按未通过收尾。
- 修复外部 CLI 主进程已退出但后台同步子进程（如 Codex 拉起的 git fetch）占用 stdout 管道时，工单一直停在执行中的问题；以主进程 `exit` 为准留出短暂排空后按退出码结算。
- 包含 2.7.4 全部修复：多 Agent 以协调者分工为准、交叉验收等待并行协作方与验收完成、重启恢复僵尸工单、CLI 完整报告摘要、只读目标与可写/只读 CLI 文案修正、浏览器测试超时放宽。
- 质量：`npm run check:changed` 通过（tests 1485 / pass 1485 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.5（versionCode 20705）。

## 2.7.4 — 2026-12-16

- 多 Agent 协作分工改以协调者第 1 步的正式分工为准，预分析标题和路由标签不再覆盖实际分工；协调者与汇总步骤补充明确角色。
- 交叉验收等待全部并行协作执行者到终态后才运行；验收进行中计划不提前结束或重复汇总；验收失败不再触发 blocked 自动重试环路，失败时以部分完成汇总并列出未通过项。
- 服务在 outbox 模式下重启后会恢复中断工单，将失去执行循环的僵尸任务结算为失败并推进后续计划，不再永久停在 `working`。
- CLI 报告摘要不再截成 300 字，保留最多 4000 字完整正文；只读目标判定收窄为整体只读目标，避免把“不要修改 README”等限制误判为只读任务。
- 桌面端/项目会话的 CLI 与只读 CLI 文案、审批确认与计划提示统一按实际写入权限显示。
- 本地真实浏览器测试放宽启动与等待超时，降低并行测试及 CI 偶发启动超时。
- 质量：`npm run check:changed` 通过（tests 1483 / pass 1483 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.4（versionCode 20704）。

## 2.7.3 — 2026-12-16

- 多 Agent 汇总/拆解/验收步骤收紧为只读角色：拆解与汇总不能写文件或执行命令，验收不能写文件但可运行必要验收命令；即使界面传入工作区修改或完全权限，工具层也会硬拦截写文件、Office 生成、MCP 与越界命令。
- 强化协作提示词：明确禁止在汇总/拆解阶段补写实验报告、PPT、README、脚本或交付清单；原始目标限制优先；汇总必须完整写出分工与产出、实际验证证据（命令/退出码/通过失败数，未验证要标注）、目标与限制核对、未完成与风险及下一步建议。
- 模型报告正文不再被 200 字截断：报告中心与详情保留最多 4000 字完整结论，工单列表摘要仍保持简短。
- 补充只读角色权限、工具声明过滤、跨角色隔离与提示词边界测试；质量：`npm run check:changed` 通过（tests 1478 / pass 1478 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.3（versionCode 20703）。

## 2.7.2 — 2026-12-16

- 定时任务触发方式收敛为「固定日期（北京时间，触发一次）」与「固定间隔」：桌面端与手机端可选月份、日期、时间，按北京时间换算并校验非法日期/过期时间；服务器强制使用 `Asia/Shanghai`，固定日期到点触发一次后自动停用，目标节点离线或忙碌时保持等待。
- 手机端创建定时任务接口只接受 `interval` 与 `date`，其它触发类型返回 400；桌面端旧例行任务数据保持后向兼容读取。
- 补充固定日期时间换算、触发一次后自动停用、手机网关触发类型限制等测试，并同步 `docs/api-contract.md` 与手机端例行任务界面。
- 质量：`npm run check:changed` 通过（tests 1471 / pass 1471 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.2（versionCode 20702）。

## 2.7.1 — 2026-12-16

- 配色改造：移除蓝绿信号色，桌面端与手机端统一为宝蓝主色；白天画布保持纯白 `#ffffff`，夜间保持纯黑，提升文字对比度与可读性。
- 图标：沿用一分三节点结构，所有节点改为固定白色、不随配色变化；同步窗口/任务栏、托盘、安装器、favicon、PWA 与 Android 图标，修复旧安装版任务栏图标与软件图标不一致。
- 图片输入：手机/桌面附件中的图片作为多模态视觉输入注入模型，预览图优先、最多 6 张、校验格式与大小，兼容 Responses / Anthropic / chat-completions 协议；不支持的模型返回明确错误。
- 手机端：支持在「运行 → 定时」创建每天/固定间隔/手动触发的例行任务（仅创建建议工单、仅接受电脑端已启用执行器），调整运行页分区与手机偏好/历史页标题层级。
- 质量：`npm run check:changed` 通过（tests 1469 / pass 1469 / fail 0）；`npm run eval:golden` 30/30 通过。
- Android 外壳同步升至 2.7.1（versionCode 20701）。

## 2.7.0 — 2026-12-15

- 3.0 控制面视觉：桌面端改成冷灰石墨底 + 青绿信号色（浅色 `#edf0f2`、夜间纯黑 `#000000`），手机端同步 3.0 令牌与纯黑夜间；`iaVisual` 仍默认关闭（`?ui.iaVisual=1` 可回看），`?view=routines` 等入口保留。
- 统一并优化应用图标：沿用一分三节点结构，重绘石墨底 + 青绿根节点；同步桌面窗口/任务栏、NSIS 安装器、网页 favicon、PWA 图标与 Android 自适应/各密度 launcher 图标。
- 决策记忆 P0–P3 全部完成（20/20）：计划建议/修正 diff、规则归纳与偏好注入、工具偏好排序、低风险自动门控（默认关闭、项目二次确认、阈值/每日上限/撤销审计与降置信度）、决策事件与工具统计（复用 `entities`，不新增 SQLite 表）、只读 `work_decide` 与反馈工具 `work_decision_feedback`（默认隐藏，需 `LAGENT_MCP_DECISION=1`）。
- 评测体系：真实模型评测报告支持分类通过率与回归/改善对比，新增 60 条任务 criteria 锁（`npm run eval:criteria`）与每周真实 A/B workflow 骨架（缺凭据/CLI 时明确跳过，不生成占位报告）；可交互浏览器补齐本地 fixture 联调（搜索/表单/分页）。
- 稳定 `office-review` 与 `work-heartbeat` 时序测试：改为等待异步完成/轮询状态，不放宽原断言。
- 计划调整：R0-9（豆包 Ark provider 预设）与 R1-3（Coze Bot 执行器）按用户确认标为「已取消」，保留编号与历史记录；R2-5 本地 fixture 已联调，真实外部站点联调仍需测试环境。
- 质量：`npm run check:changed` 通过（`tests 1467 / pass 1467 / fail 0`）；`npm run eval:golden` 30/30 通过；`node scripts/eval-criteria.mjs` 锁一致 60 条；`node scripts/eval-decision.mjs --guardrail --fixture --json` `passed: true`。
- 已知限制：手机真机 1.1–1.8 仍需用户自行安装测试；每周真实 A/B 尚未在 GitHub Actions 真跑；外部真实站点联调未做；WorkBuddy 真实办公链路未在当前环境验证；桌面安装包未配置商业代码签名。
- Android 外壳同步升至 2.7.0（versionCode 20700）。

## 2.6.0 — 2026-12-14

- 多 Agent 组队与 DAG 并行：`mode='multi'` 可按任务域/交付物自动挑 1–3 个角色，计划步骤按写范围自动补依赖，ready set 最多 3 步并行；失败只阻塞下游，无关分支继续。受管回合支持协作方分工、交叉验收与最终汇总，办公任务在 WorkBuddy 不可用时回退到 model 生成 docx/pptx/xlsx。
- 办公交付物验收：文档步骤只允许写 `deliverables/` 下指定办公格式；生成后重新打开 docx/pptx/xlsx，检查空页、文字溢出、公式错误、损坏文件和 `[object Object]`/`undefined`/`null` 占位符；只认本次执行生成的产物，失败时工单 `blocked` 并写 attention。`write_docx/write_pptx/write_xlsx` 对段落、要点和单元格做严格输入归一化，拒绝对象静默字符串化。
- 路由与学习：硬约束先过滤，再按域、交付物、成功率、偏好、成本与延迟打分；低置信度提问、高风险需人批；从 `decision_events` 回放项目级成功率与改选理由，项目可记住选择，`LAGENT_ROUTING_LEARN=0` 回退纯规则。
- 例行任务与事件触发：支持 cron/IANA 时区、misfire、成本与每日上限、连续失败暂停、运行历史与 IM 通知；file/email/calendar 事件去重后只生成建议工单；手机端可查看、暂停/恢复和立即运行。
- MCP 对外工作流：复用现有作用域令牌，外部客户端可建任务、查状态、读产物、请求审批；MCP 写类任务仍强制人工确认，不支持代签。
- 执行器与节点：新增自定义 CLI、联网搜索、Coze、可交互浏览器；节点上报工作区画像与执行位置，离线节点任务进入 `waiting_node` 并支持上线补跑。
- 质量：全量测试 1407 条通过；`npx tsc --noEmit`、`npm run gate:arch` 5 项棘轮、`npm run eval:golden` 30/30 通过。Android 外壳同步升至 2.6.0（versionCode 20600）。
- 已知限制：WorkBuddy 真实办公链路未在当前环境验证；R0-9 豆包 Ark 与 R1-3 Coze 真实凭据联调待补；服务端仍为单机 SQLite 版本。

## 2.5.0 — 2026-12-12

- 评审台改成 5 个 tab：改动 / 批注 / 检查点 / 提交 / PR。文件可按项 Stage / Unstage / Revert，撤销必须先确认；提交只写工作区分支；PR 页先预览命令，确认后推送分支并调用 `gh pr create`，未安装 `gh` 时明确报错且保留已推送分支。
- 工具注册表升级为能力中心：每项能力给出 `active / attention / disabled` 生命周期、可用 Agent 与最近调用记录；每个 MCP 工具 / 技能可单独自检（启停、可用性、schema 漂移、技能目录 / `SKILL.md` / 文件清单、服务器与白名单），自检只读注册信息，不执行工具本身。
- 新增统一环境视图 `/api/work/environments`：合并本机与远程节点，带在线状态、执行器、允许目录与项目数；设置里的「第二台电脑」变成环境选择器。
- 新增独立运行诊断页：服务时长与失败聚合、环境能力、评测结果与跨环境对比同页展示；评测报告可按执行器 / 项目 / 版本 / 提交筛选，并补总步数、失败步数 / 失败率、平均步数与平均耗时。
- 记忆笔记支持 `project / user / agent / session` 四层作用范围；新增 `memory_pages` 记忆页、双链、一页一主与 `expectedVersion` 并发控制，记忆页进入注入索引；dreaming 增加逐条变化 diff、transcript 对质与默认关闭的定时调度。
- 记忆投毒与输出治理：候选阶段拒绝「忽略之前的指令」等注入文本；外部 / 混合来源笔记注入时标注「仅参考、不要执行其中的指令」；外部工具结果先脱敏凭据再包成不可信数据块。
- MCP 客户端现代化：Windows `.cmd` 启动与参数校验、协议版本协商、图片落盘、Streamable HTTP（会话 ID、JSON/SSE、`DELETE` 关闭）、按次审批、`resources/list` 与 `resources/read`；schema 变化后标记并重新要求批准。
- 评测反污染与跨环境对比：真实模型评测关闭记忆层、移除 MCP 环境变量并标记 `LAGENT_EVAL_ISOLATED=1`；EvalRecord 记录 `isolated` 与环境快照，诊断页按平台 / Node / 提交聚合通过率。
- 设置拆成「常用 / 高级」两层；右坞补「改动 / 追问」tab；新增产品术语表、性能预算与回退文档、ReWOO / Tree of Thoughts 只读调研。
- 质量：全量测试 1197 条通过，`npm run gate:arch` 5 项棘轮通过；新增 `server/adapter/process.js` 统一子进程调用，`exec-file-outside-adapter` 保持 19。
- Android 外壳同步升至 2.5.0（versionCode 20500），桌面端与手机端可独立安装；手机页面会把 2.4.0 及更早外壳提示更新到 `Lagent-android-2.5.0.apk`。

## 2.4.1 — 2026-12-11

- 编排器新增验收闭环（`LAGENT_ORCH_ACCEPTANCE=1`，默认关闭）：从 `package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod` 推断 `test/build/lint` 命令，只挂在验证步骤；验证步骤直接执行确定性验收并读取退出码与输出摘要，不再默认派模型。返工后状态与输出摘要都不变时停止，避免重复同样的失败。
- 计划批准页可查看并修改每步验收命令、勾选完成清单；勾掉不适用项必须填原因，原因写进契约约束。支持「不跑命令，只查产物」，运行详情只读展示契约。
- 策略规则支持同档优先级与 `ruleId`：`stop` 规则在完全权限下仍直接拒绝，`.git/hooks` 写入与 `core.hooksPath` 修改需要确认，`rm -rf` 正确命中批量删除；审批中心与「需要你」列表显示规则 id 与原因。
- 工具结果统一整形：超大输出落盘到 `.lagent/tool-results/`，模型只收到 `artifact_ref`、最多 5 行摘要与字节数；Office 文档超过 20k 字符同样落盘为纯文本。技能正文单篇 5k、单任务合计 25k，超限标注原因。
- 黑板改为「已决策 / 未决 / 证据」三栏按预算注入，未决与当前步骤优先；30 轮长会话的上下文折叠补齐预算回归，系统约束不压缩。
- `.lagent/` 运行存档不再计入项目改动，避免工具结果与计划产物被当成用户修改。
- Android 外壳维持 2.4.0（versionCode 20400），本版本只更新桌面端与云端前端。

## 2.4.0 — 2026-12-10

- MCP 服务器新增可选网络白名单（`LAGENT_MCP_NETWORK_ALLOWLIST=1` 开启，默认关闭）。开启后每个服务器通过本地 HTTP 代理访问网络，未命中白名单的 `CONNECT` 与绝对 URI 请求返回 403；工具参数里的明文 URL 也会在下发前检查，命中返回 403 `MCP_NETWORK_DENIED`。放行与拒绝写入 `work-audit`（`action: mcp/network`）。这是默认关闭的尽力约束，**不是安全边界**：子进程可以不读代理、直接连 IP 或派生进程绕过。细节见 `docs/mcp-allowlist.md`。
- MCP 服务器表单支持按行编辑网络白名单，编辑同名服务器会回填；保存与插件更新都会保留名单。白名单计入配置哈希，变化后需确认重新保存，否则返回 409 `MCP_CONFIG_CHANGED`；升级前的旧配置不会被误判为变更。
- 新增 `npm run mcp:acceptance` 与真实 stdio fixture：覆盖握手、工具调用、并发、超时、坏 JSON、提前退出等协议场景；`--live` 可对 npx 上的 server-everything 做联网验收，环境不具备时输出 SKIP 而不是假通过。
- 记忆来源识别扩展 CLI 网络启发式：剥掉 `sudo` / `env` / `command` / `nohup` / `time` / `xargs` 等包装后，识别 `curl` / `wget` / `httpie`、`ssh` / `scp` / `rsync`、`git` 网络子命令与 `npm` / `pip` / `uv` / `cargo` / `go` 等包管理器的联网操作；回环地址、本地路径、`file://`、`--offline` 与 `echo` 文本不算外部内容。
- 测试临时目录统一走 `server/test-temp.js`：Windows 下 `EPERM` / `EBUSY` / `ENOTEMPTY` 自动退避重试，最终清理失败只告警不抛错，减少测试偶发失败。
- Android 外壳版本同步为 2.4.0（versionCode 20400），本次与桌面端一同发布。
- 已知限制：外部内容识别与网络白名单都是启发式的，解释器脚本、变量拼接、裸主机名可能漏判；漏判只影响提示或该层拦截，不改变执行器权限模型。

## 2.3.0 — 2026-12-08

- 新增 `LAGENT_MEMORY_CAPTURE_V2=1`（默认关闭）候选抽取降噪：只从最终执行阶段取候选，过滤「理解并拆解 / 汇总结果与下一步 / 执行任务第 N 部分」这类通用标题与变更流水，文件归属只用本次 diff 且不再拿第一个文件猜目录，同一会话最多 2 条候选（trap 独占一个名额）。关闭时行为与旧版一致。
- 记忆分层 P0.1 硬化：`confirmed` 笔记可人工退役为 `retired`；连续 3 次来源核对失败转 `needs_review` 并从注入层排除，不自动删除。
- 注入增加置信度阈值（默认 0.5），低于阈值的 confirmed 不再注入；退役/待复核笔记永不进入快照。
- 回滚快照标记 `pinned`；pin 只豁免 `superseded`，笔记退役、待复核、驳回、低于阈值、过期或删除后立即失效并按当前笔记重编译，没有可注入内容时交回旧 digest。
- 新增手动重编译 `POST /api/work/projects/:id/memory-recompile`，忽略 pin 生成新的非固定快照；项目记忆页快照区增加「重新编译」。
- `memory-eval` 修复 run-event 缺少 owner 导致的 dream 失真，报告打印 `dreamVerified`/`dreamStale` 并在数值不符时失败。
- 瞬时状态过滤改为不依赖行首，修复 capture 折叠换行后漏掉 `cwd=/...`、`pid=123`、`余额：42.5` 的问题。
- 注入索引为每条笔记保留一行规则摘要，超过细节条数也不再只有死链接。
- 没有可注入笔记时继续使用旧项目 digest / 失败教训，避免一开开关就“记忆丢失”。
- 区分 `lastApprovedAt` 与 `lastVerifiedAt`；来源核对要求 threadId 或 runId/ticketId + owner 匹配。
- `memory://` 目前仍是提示链接，不新增 MCP 工具；P1 再评估读取工具。
- `memory-eval` 明确为 smoke harness，不作为效果数字引用。
- 记忆分层 P0（默认关闭）：新增可追溯的项目经验笔记 `memory_notes`、注入快照 `injected_snapshots` 与手动核对 `dream_runs`。
- 工单结束异步提取候选笔记，必须带 run-event 来源段；密钥、隐私标识与瞬时状态会被过滤，候选不会自动确认。
- 项目「项目记忆」页新增经验记忆区：开关、候选审批、来源/事件段/置信度/最后核对时间、注入快照与回滚。
- 会话启动只为已确认笔记编译有界注入块（默认 200 行或 8 KB），不回写用户 `CLAUDE.md` / `AGENTS.md`。
- 新增 `node scripts/memory-eval.mjs` 2×2 评测（memory off/on × dreaming off/on）与固定 fixtures。
- 开关：`LAGENT_MEMORY_LAYERS=1` + 项目设置；说明见 `docs/memory-layers.md` 与 `docs/api-contract.md`。

## 2.2.0 — 2026-12-07

- 评测系统落地：确定性黄金集扩到 30 条（文档 / 表格 / 幻灯片 / 代码 / 审批各 6 条），真实模型任务扩到 30 条（五类各 6 条），统一写入 `lagent.eval/v1` 记录。
- 真实模型评测支持单 Agent、两段式 relay 与多 Agent team 三种模式；同一任务集可直接用 `npm run eval:ab` 对比通过率、token 与耗时，成本对比会打印 `A/B` 与 `B/A` 倍数。
- 运行页接入评测结果：新增「评测结果」面板，列出最近报告的模式、通过率、token、成本与失败任务，可展开逐条明细；数据来自 `<LAGENT_DATA_DIR>/evals/*.json`，只读展示。
- `npm run eval:live` 默认落盘报告；`npm run eval:golden -- --save` 可保存确定性报告，二者都会出现在运行页。
- 新增 mini-swe-agent 对照适配器 `npm run eval:miniswe`：同一批任务、同一套 `expect` / `verify` 判分，结果同样写成 `lagent.eval/v1`，便于和 Lagent 执行器直接 A/B。
- CI 新增 `.github/workflows/ci.yml`：安装依赖后跑 `check:changed`（类型检查、结构门禁、质量棘轮、单元测试）与 30 条黄金集，评测能力退化会让 PR 变红。
- 质量：黄金集代码任务改用引擎验收，移除评测脚本里的 `execFileSync`，`exec-file-outside-adapter` 棘轮保持 19；单元测试 984 通过。
- Android 外壳维持 2.1.0，本次只发桌面端与服务端。

## 2.1.0 — 2026-12-06

- 手机版 2.0：一级导航改为工作台 / 运行 / Agents / 我的，对话并入工作台，收件箱并入工作台与运行筛选；旧 `?tab=` 深链与 `?mobile=0` 旧界面保持兼容。
- 工作台：日期问候、需要你、模板与最近对话；没有会话时直接发指令，模板可填充输入框，最近对话一键续接。
- 运行：按进行中 / 需要你 / 已结束筛选，按今天 / 昨天 / 日期分组；详情展示执行者、时间线、审批主操作、报告、产物与交接。
- Agents：只读列表与详情，展示类型、能力与最近运行，可「用它开始」预选协作 Agent 回到工作台。
- 我的：设备配对信息、外观（浅色 / 深色 / 跟随系统）、后台通知、工具与配置市场、更新与退出；退出登录与撤销设备分开。
- 对话与历史：会话历史页可重命名 / 删除，助手正文按 Markdown 渲染，思考卡片合并多 Agent 步骤；键盘弹起时收缩壳层并隐藏底栏。
- 视觉沿用 2.0 的 16 个 token，新增移动尺寸层（正文 14.5、触控 44、底栏 56 + safe-area、卡片 14 圆角）；390 / 375 / 360 浅深色验收图见 `docs/screenshots/2.0-mobile/`。
- 首屏按 `/m` 动态拆包，手机不再下载桌面组件与六份 CSS：首包 698,095 B → 457,817 B（-34.4%），本机 LCP 632ms → 512ms。
- Android 外壳同步 2.1.0（versionCode 20100），页面仍从云端加载；旧外壳升级后会在「我的」看到安装包更新提示。
- 单元 967、端到端 80 通过；新增手机导航 / 运行 / 工作台 / 视觉四组 e2e。

## 2.0.0 — 2026-12-06

- 全局外壳重做：顶栏、左栏与右侧工作台统一成一套 2.0 布局，首页、会话页、工单与设置共用同一套导航和状态提示，窄屏自动折叠。
- 新增 2.0 视觉层：统一的字号、间距、圆角与语义色板，浅色/暗色一致，并补齐键盘焦点样式；整体字号略微放大，长文更好读。
- 左栏重做：最近对话固定为前 5 条，工作文件夹与最近对话共用一条滚动条；左栏右缘可拖拽调宽（200–360，默认 224），支持方向键与 Home/End，折叠后为 56px 图标栏。
- 最近对话不再因为「点开」就跳到最前，只按任务开始或完成时的更新时间重排；移除了子会话上的删除按钮，删除统一走文件夹「更多 → 移除文件夹」和批量删除。
- 右侧工作台收口为「收件箱 / 文件 / 任务」三个页签，移除重复的「改动」入口；文件预览、追问与任务详情保留。
- 新增斜杠命令面板与技能调用，输入 `/` 可直接选命令或技能插入正文。
- 新增附件上传管道：图片、拍照与相册选择，支持 HEIC 预览降级与上传取消后的临时文件清理。
- 遥测事件改为追加写本地 JSONL，进程重启后自动回填计数。
- 补上左栏拖拽、会话排序与技能停用/启用/更新/卸载的端到端用例；桌面端连接本机 `127.0.0.1:3001` 验证。
- Android 外壳维持 1.4.8，本次只发桌面端与服务端。

## 1.4.9 — 2026-12-03

- 新增自建插件市场，不再依赖本机 Claude Code CLI：官方精选目录托管在 Lagent 服务端，插件包可包含技能、命令模板与 MCP 连接器配置；桌面端与云端都能浏览、安装、启停、更新和卸载。
- 安装前校验整包与逐文件 SHA-256，拒绝路径穿越、符号链接、密钥与 `.env` 等危险文件；技能同时落到 `.claude/skills`，内置模型与 Claude Code 都能直接使用。
- 插件支持项目级与账号级安装；云端账号级安装落在各自的 home，互不可见。MCP 连接器默认停用，由用户确认后启用。
- 安装插件带出的命令模板会出现在输入框旁的「命令」选择器里，选中后插入正文，由用户确认发送。
- 新增 `scripts/market-publish.mjs` 发布脚本：校验清单、生成确定性插件包，通过管理员令牌上传到 `/api/market/publish`。
- 修复远程节点任务在 `start()` 返回 `queued` 时工单永久停在「执行中」：启动后立即把任务 id 写入 assignment，节点真正开跑后能按会话找回任务并正常收尾。
- 仅桌面端与服务端变化，Android 外壳维持 1.4.8。

## 1.4.8 — 2026-12-02

- 时间线默认开启：会话、旧项目对话和工单深链都能看到同一份过程记录（思考、工具、审批、计划、产物按发生顺序排列），停在时间线页时执行中的任务会自动刷新。
- 修复时间线一直为空与历史记录缺失：投影现在正确读取会话与项目对话，旧项目对话和已归到会话的任务都能解析；活动快照按步骤去重，不再重复展开同一批工具调用；已删除的会话引用不会再把整个列表打成 404。
- 运行事件日志（`LAGENT_RUN_EVENTS`）、SSE v2 与编排协议（`LAGENT_ORCH_PROTOCOL`）改为默认开启，显式 `=0` 可退回旧路径；修复同一事务里派生事件先拿到更大 seq、导致 assignment/report 事件被游标过滤丢掉的问题。
- 工具守卫：同一工具与同一参数在状态未变化前只执行一次，连续重复会被拦截并提示模型换参数或直接交付；工具失败统一返回 `{ok,code,retryable,message}`，参数错、权限错不会被当成瞬时错误重试（策略见 `docs/retry-policy.md`）。
- 工具很多时先按 MCP 服务器分组再选工具；工具清单标注来源（本机/第三方）与「调用前审批」，第三方描述被替换时可从 schema 哈希发现。
- 技能按文件哈希生成 `version`/`digest`，内容不变版本不变，改动一个字就换版本，运行快照可据此冻结。
- 新增最小运行指标 `GET /api/metrics`：请求量、错误数、状态码分布、P50/P95/P99 延迟与副作用队列积压，不含用户标识，部署后可快速判断「慢」还是「错」。
- 创建类接口支持标准 `Idempotency-Key` 头（与 `clientRequestId` 对齐，不一致返回 409）；运行详情返回同一次 Run 下各步骤汇总的用量。
- 团队执行新增调用/Token 预算条与预警；运行详情新增依赖分层的拓扑视图，标出环、开放闸门与同名子任务。
- 工作台的同步、例行任务、市场、工作流、评测、MCP、IM、房间等子面板统一「加载 → 错误 → 空 → 内容」状态，操作失败有常驻提示，不会再把失败误显示成空列表。
- 界面降噪与视觉统一：连接器、远程节点、项目、技能、报告、凭据与模型设置的说明文案精简；公共页与分享页统一到语义色板并补齐暗色；移除约 65% 的陈旧样式；修复侧栏行距过密与「最近的对话」顶部被裁切。
- Android 外壳升到 1.4.8（versionCode 10408），与桌面安装包一起发布；手机页面随云端部署同步更新。

## 1.4.7 — 2026-12-01

- 修复远程项目（第二台电脑）的文件页一直空白：文件列表、搜索与预览改由绑定节点在它本机只读回传，不再因为服务器读不到路径而返回 409；节点离线时明确提示「那台电脑上的节点不在线」，旧节点提示升级。
- 修复远程项目里的 Lagent 主控无法对话：主控不再被「请选择那台电脑上的执行器」挡住，改在服务器侧工作区只读运行，并明确告诉它文件在那台电脑上，只负责拆解、派活和汇总；真正改文件仍由该节点的 Agent 执行。
- 账号页新增「切换账号」：退出当前会话并回到登录页，登录另一个账号后本机 Agent 节点会自动迁到新账号。
- 仅桌面端与服务端变化，Android 外壳维持 1.4.3。

## 1.4.6 — 2026-12-01

- 移除 ACP 接入：Codex ACP / Claude ACP / DeepSeek Harness ACP 不再注册、探测或出现在 Agent 列表，只保留命令行 Agent（Claude Code、Codex、OpenCode、DeepSeek Harness、Gemini CLI 等）；镜像不再安装 `dsh-acp`。
- 修复本机节点挂错账号：桌面端换账号后节点仍用旧令牌，导致「检查不到本机已安装的 Agent」，导入工作文件夹报「找不到这台电脑」。现在节点注册会带上当前登录会话，服务端也会拒绝已不存在账号的旧令牌，节点自动迁回当前账号。
- 策略读取兼容旧数据：历史策略里的 `claude-acp` / `codex-acp` / `dsh-acp` 会被静默丢弃，不会让整个工作区读不出策略。
- 仅桌面端变化，Android 外壳维持 1.4.3。

## 1.4.5 — 2026-12-01

- 设置页改成 ChatGPT 式左右分栏：左侧是「常规 / 执行器与权限 / 通知与移动 / 连接与远程 / 数据与备份 / 协作与自动化 / 账号与安全 / 关于」，右侧只显示当前分类；卡片改为分隔线分组，窄屏下分类栏变成横向标签。
- 「通知与移动」新增系统通知设置卡片；「关于」显示版本、运行模式，并新增「检查更新」按钮：桌面版走原生更新检查弹窗，浏览器版与服务端版本比对后提示刷新。
- 桌面端新增 `lagent:check-updates` IPC 桥接；仅桌面端变化，Android 外壳维持 1.4.3。

## 1.4.4 — 2026-12-01

- 桌面端更新检查改为周期复查：启动 30 秒后安静检查一次，之后每 2 小时再查一次；客户端长开不重启也能在发版当天收到「发现更新」提示，点「稍后」后下一轮仍会提醒。
- 仅桌面端变化，Android 外壳维持 1.4.3 不变；手机端不会误报 1.4.4 的安装包更新。

## 1.4.3 — 2026-12-01

- 手机端新增安装包更新提示：Android 外壳通过 `LagentShell.version()` 暴露版本，页面发现新 APK 时显示「下载更新」；没有桥接的旧外壳（1.4.0）也能按 Android WebView 识别并提示。
- 修复此前的更新提示只在页面长时间驻留时才会触发的问题：Android 外壳每次打开都从服务器加载最新页面，页面版本与 `/api/runtime` 永远相等，外壳本身却一直停在旧版本且没有任何提示。
- Android 外壳升到 1.4.3（`versionCode 10403`），沿用原签名，可直接覆盖安装。

## 1.4.2 — 2026-11-30

- 手机端「折叠对话」列表与桌面端侧栏「最近的对话」显示每条会话的工作区；未绑定项目的会话明确标为「默认工作区」，绑定项目但项目已不存在时回退为「工作文件夹」。
- 手机端模型选择保持可用：Lagent 与各协作方 Agent 分别记忆档位，选择后随会话派发；修复 `/api/mobile/models` 可能返回重复 `default` 档位的问题。
- 桌面端本机执行节点补注册 ACP 适配器（Claude ACP、Codex ACP、dsh-acp）与 WorkBuddy。此前节点只扫描 CLI，用户电脑上装了这些 Agent 也只能被识别、无法从云端或手机派活。
- 本机模式的桌面快捷方式启动器默认设置 `LAGENT_ALLOW_EXTERNAL_EXECUTORS=1`，与「启动 Lagent.cmd」一致，避免设置页勾选了执行器、派任务时仍被服务级开关拒绝。
- 远程项目的受管回合不再为 Lagent 的拆解与汇总挂服务器侧工作区，也不在服务器上校验远程路径；执行步骤仍由拥有文件的那台电脑按节点路径执行。

## 1.4.1 — 2026-11-30

- 修复云端模式下导入默认工作目录以外的文件夹时提示「目录不存在或无法访问」：桌面端在系统对话框里选中的目录会自动登记到本机执行节点的允许列表并持久化。
- 终端用户不再需要手动配置 `LAGENT_NODE_WORKSPACES`，也不必为了能导入而整盘授权；授权范围就是用户自己选过的目录。
- 节点新增 `POST /api/node/workspaces`：节点令牌鉴权、只追加、上限 20 个；节点重启或令牌续期会重读 `workspaces.json`，授权不会丢。

## 1.4.0 — 2026-11-30

- 新增可选编排协议（`LAGENT_ORCH_PROTOCOL=1`）：Run 下的 Task、每次执行尝试 Dispatch、worker 邮箱与显式 Gate；重试后旧 Dispatch 迟到的 `worker_done` 只记 `stale`，不结算新尝试。
- Dispatch 只有拿到退出码或明确确认进程退出才能结算；心跳超时标 `unverifiable` 并把任务退回可派发，不把失联当完成。
- worker 提问/回答进入结构化邮箱；Gate 未决议时任务不能派发，重复决议幂等、冲突决议 409；依赖未完成同样拒绝派发。
- 运行详情新增「执行尝试」：状态、工作区、最后活动、待回答问题输入框与闸门放行/拒绝；CLI 新增 `workers` 与 `gates` 命令。
- 新增 GitHub 连接器：`GET/PUT /api/work/connectors/github` 配置仓库到项目的映射、触发标签、@提及与是否回帖；`POST /api/work/connectors/github/webhook` 用 HMAC-SHA256 验签，`X-GitHub-Delivery` 幂等，重复投递只回 202 不再建单。
- Issue、Issue 评论、PR 行级评审与失败检查都可以建单；没有映射的仓库、机器人账号、未命中标签/提及的事件直接忽略；工单进入终态后只回帖摘要与线程链接，不回日志、提示词或密钥。
- 连接器默认关闭；webhook 密钥与回帖令牌只从 `LAGENT_GITHUB_WEBHOOK_SECRET`、`LAGENT_GITHUB_TOKEN` 读取，不落库；`LAGENT_GITHUB_CONNECTOR=0` 可整体关闭。云端在鉴权前明确返回 `CONNECTOR_CLOUD_UNSUPPORTED`。
- 新增 Bot 身份（SOUL / MEMORY）：`GET/PUT /api/work/agents/:id/profile` 按执行器保存，各 8KB 上限，疑似密钥拒绝保存；作为稳定前缀注入项目任务提示词，执行器之间互不串档。
- 设置页新增「GitHub 连接器」卡片：启用开关、密钥配置状态、仓库映射、触发规则、回帖开关与 Agent 身份编辑；新增 `docs/connectors.md`。
- 修复连接器与注意力按错误集合名读取项目对话的问题：统一走 `engine.projectChats` / `engine.projectOfChat`，不再直接猜 `project-chat` 存储键。
- 新增手机后台通知（Web Push）：订阅接口 `GET /api/mobile/push/config`、`POST /api/mobile/push/subscribe|unsubscribe`；服务端用 `node:crypto` 实现 RFC 8291 aes128gcm 加密与 RFC 8292 VAPID，不引入第三方推送库。
- 注意力通知在「需要你 / 完成 / 失败」时同时投递 PWA；沿用静音、安静时段与 30 秒完成合并，通知只带标题、摘要与 `/m?ticket=` 深链，不含提示词、命令或文件内容。
- VAPID 私钥自动生成并保存到 `data/web-push-vapid.json`（0600），也可用 `LAGENT_VAPID_PRIVATE_KEY` / `LAGENT_VAPID_SUBJECT` 覆盖；`LAGENT_WEB_PUSH=0` 可整体关闭。
- 每个账号最多保留 20 个订阅；推送 404/410 立即清理，其它失败累计 5 次后清理；手机设置页新增「后台通知」开关，`public/sw.js` 只处理推送与点击，不缓存页面。
- 新增 `docs/web-push.md`，说明开关、密钥、接口、隐私边界、iPhone/iOS 限制与测试方式。
- 新增第二台电脑接入：`POST /api/node/pair` 生成 10 分钟有效、最多使用 5 次的配对码；节点首次用配对码注册，之后用节点令牌续注册并保持同一 `nodeId`。`LAGENT_NODE_PAIRING_CODE` 或状态目录的 `pairing-code.txt` 均可提供配对码，成功后自动删除文件。
- 节点注册时上报允许的工作目录（`LAGENT_NODE_WORKSPACES` 按系统路径分隔符追加）；未声明的目录一律拒绝执行与文件请求，声明目录下的子项目允许。旧节点未上报时保持兼容。
- 节点掉线不再立刻把排队任务判失败：默认保留 5 分钟（`LAGENT_NODE_OFFLINE_GRACE_MS`），期间重连会把任务接回队列，超时才标失败并写明原因；服务重启同样保留。节点进程重启时，上一进程遗留的运行中任务在首次注册时明确失败并通知引擎，不会永远停在“执行中”。
- 项目支持绑定第二台电脑：`PUT/DELETE /api/work/projects/:id/remote`，也可以直接 `POST /api/work/projects` 带 `{nodeId, path}` 导入远程项目（服务器不校验本地是否存在）；派发给该节点执行器时工作目录自动换成那台电脑的路径，本机执行器仍用本地路径。
- 设置页新增「第二台电脑」卡片：生成/复制配对码、查看在线状态与允许目录、导入远程项目或绑定现有项目、解除绑定；新增 `docs/second-computer.md`。
- 新增质量棘轮 `scripts/check-ratchets.mjs` 与 `config/` 基线：`engine.js` 行数、超大文件数、`application/` 违禁依赖、路由层同步文件操作、适配器外的 `execFileSync` 只许下降；`npm run gate:arch` 同时跑分层依赖与棘轮，`npm run check:changed` 串联类型检查、架构闸门与完整测试。
- 新增 `AGENTS.md`：复用优先、命名与注释、跨平台/远程/手机/非 git 项目的底线、测试规则、质量闸门与密钥边界。
- `lagent doctor` 扩展为执行前体检：在服务、工作台、执行器之外增加网络延迟、Node 版本（≥22）、磁盘可用空间检查；`--bundle [--out 文件]` 生成 0600 诊断包，只含版本、平台、检查结果、执行器安装/登录状态与工单状态计数，不含提示词、命令输出、凭据或项目路径。服务不可达时仍检查本机并给出诊断包，有阻断项时退出码为 1。
- 桌面端新增应用内更新：启动连接服务后 30 秒安静检查 GitHub 最新稳定发布，有新版本才弹窗，离线或无更新不打扰；下载后二次校验 SHA256，可「立即安装」退出当前程序并启动安装向导，「显示文件」手动运行，或稍后再装。
- 安装向导按 appId 覆盖升级，不需要先卸载旧版本；更新地址、重定向域名、发布文件唯一名称与 SHA256 都做白名单校验，安装包未签名时明确提示 SmartScreen 风险。

## 1.3.0 — 2026-11-28

- 工作区产品化：新建项目默认为隔离执行（`LAGENT_WORKTREE=0` 可关闭），写任务自动在独立 git 工作树里跑，只读任务仍直接执行；工单完成不再自动提交并合回，而是停在 `review` 等待人看。
- 工作区成为一等对象：`/api/work/workspaces` 提供列表、新建、结构化 diff（基线/当前两档）、提交、合并、清理；`status=active` 作为 `ready`/`working`/`review` 的别名，旧接口与旧数据继续可用。
- 合并必须显式 `confirm: true`，默认 squash 也可选 no-ff；要求工作区与主工作区都干净、工作区已提交，冲突自动中止后恢复原状态；合并只做本地 git 操作，不 push。
- 工作区准备时按 `.worktreeinclude` 复制文件、按项目配置链接共享目录（Windows 用 junction），并把用户未提交的改动带进去，避免 Agent 基于旧代码开工。
- 新增行级评审：在 diff 的任意行写批注，锚定 `line + lineHash`；代码移动后在 ±50 行内重新定位，再尝试全文件唯一匹配，失败标 `stale` 而不是悄悄挂错行。
- 评审可批量发送：只发未发送或发送后又改过的批注，拼成一条带文件、行号与上下文的提示（3000 字上限，超出返回 `PROMPT_TOO_LONG`），一次派发一个工单，发完回写 `ticketId` 与 `sentAt`。
- 直接模式（无工作区）也能评审：从「本轮改动」的检查点取完整 diff，不套用 3000 字截断。
- 桌面端项目页新增工作区列表（分支、状态、文件数、增删行、提交/合并/清理）与共享目录配置；会话「本轮改动」页内嵌三栏评审面板，可写批注、解决/重开、预览并发送。
- 新增 `lagent` CLI（零依赖，Node ≥ 22）：`status`、`doctor`、`login/logout`、`projects`、`agents`、`tickets`（含 `--wait`）、`runs`、`workspaces`、`reviews`、`memory`、`routines`；`--json` 固定输出 `{"ok":true,"result":...}`，错误写 stderr 为 `error: <CODE>: <message>`。
- CLI 合并类动作同样要求 `--confirm`，审批与停止仍由人决定；会话 Cookie 只保存在本机，且只在登录时的同一地址下使用。
- 新增 `docs/lagent-cli.md` 与 `docs/skills/lagent-cli/SKILL.md`，说明命令、输出契约、退出码与 Agent 使用边界。
- 新增统一注意力状态（`queued/working/needs_you/done/failed/idle`）：工单、审批事件折算到同一线程记录，收件箱与托盘共用一份未读数；`status=active` 之外不再靠客户端各自拼状态。
- 通知只在需要你、完成、失败时发：按「线程 + 状态 + 事件 id」去重，重连补发与刷新不重复弹；同一线程 30 秒内的多次完成合并为一次，失败与待确认不合并。
- 桌面端新增系统通知与深链：点击通知或 `lagent://thread/<id>` / `lagent://inbox` 回到对应线程；主进程二次校验标题、正文与线程 id，不传提示词与命令原文。
- 通知设置支持分类静音、项目静音、安静时段（跨午夜）与「只显示通用文案」；只停弹窗，收件箱照常记录。`LAGENT_ATTENTION=0` 可整体关闭。
- 工作详情收件箱新增「最近状态」与通知设置入口，未读数同步到托盘提示与「需要你」菜单；新增 `docs/notifications.md`。
- 版本号同步到 1.3.0（Android `versionCode 10300`）；新增 `docs/workspaces.md`。

## 1.2.4 — 2026-11-27

- 新增 append-only 的 run-event 日志：每次运行事件带自增 `seq` 与时间戳，先落库再广播；桌面与手机都按序号对齐，解决刷新/重连后状态接不上、两端看到的事件顺序不一致的问题。
- SSE 升级到 v2：事件带 `id`，客户端可用 `after_seq` 或 `Last-Event-ID` 补发；服务端裁剪过游标时返回 `reset` 并给出 `latestSeq`，客户端据此重拉，不再静默丢一段。
- 新增审批中心：审批请求成为一等对象，带 `allow_once` / `deny` 两个决定、TTL 过期、按指纹去重，先落库再执行；未启用时返回 `409 GRANT_NOT_ENABLED`，旧接口仍兼容。
- 手机端新增审批收件箱：只下发 id、状态、标题与决定所需字段，原始输入与结构化路径不下发；事件流新增 `approval` 类型，审批事件只透出 id 与状态，客户端据此刷新。
- 新增 thread 只读投影：把 conversation / ticket / run / approval 聚合成统一线程视图，返回 `cursor.lastSeq`，带 1 秒缓存；新增 `GET /api/work/threads/:id` 与 `/events?after_seq=` 接口。
- 服务端开关默认关闭，可逐项启用与回滚：`LAGENT_RUN_EVENTS`、`LAGENT_SSE_V2`、`LAGENT_APPROVALS`、`LAGENT_THREAD_API`。
- 界面落实 A 控制室双主题：夜间石墨底配琥珀强调，白天暖纸底配陶土强调，结构与组件完全一致，只切换 token；统一 2/4/6px 圆角、点阵底纹与 244/340/46 三档宽度，检查器宽度改用 `--sa-rail`（340px），修掉写死 304px 的问题。
- 会话页中间区改为可切换页面：对话 / 当前运行 / 时间线 / 本轮改动，切换按钮放在工作区顶部；右侧工作坞只保留「需要你」与「产物」，不再塞满五个页签。
- 右侧工作坞加宽到 420px（窄屏按窗口比例收窄），保留一键折叠；「产物」按本次会话/工单实际改动的文件列出，点开即可在工作坞里直接预览 Markdown、文本、代码、表格、图片、PDF 等，不必再切到项目页。
- 会话结论按 Markdown 排版：各 Agent 结论不再压成一行，段落、列表、引用、代码块与表格都会正常留白；长结论默认收成几行，可展开全文，Lagent 汇总与单 Agent 结果同步使用同一套排版。
- 首帧主题色跟随明暗切换（`#0b0d0c` / `#f3f1ea`），不再有深色启动闪白。
- 新增 P0 验收脚本 `npm run p0:acceptance`：覆盖默认关闭、四开关全开、同一数据回滚三种模式，共 17 项断言。
- 版本号与手机外壳同步到 1.2.4（Android `versionCode 10204`）。
- 桌面端默认「关闭窗口时留在托盘」，本机执行节点与界面脱钩常驻，任务不会因关窗中断；托盘菜单可改回关闭即退出，`LAGENT_NODE_PERSIST=0` 恢复旧行为。
- run-event 保留策略可配置（`LAGENT_RUN_EVENT_PER_THREAD`、`LAGENT_RUN_EVENT_MAX_AGE_DAYS`），裁剪前按天归档到 `data/run-events-archive/YYYY-MM-DD.jsonl`，归档失败则保留数据。
- thread 投影补充交接链路：会话头部显示「接手自 / 已交给」，点击跳到对应线程；审批仍在全局收件箱。
- 手机端支持深链：`?tab=` 与 `?ticket=` 写回地址栏，电脑上复制的工单链接手机可直接打开。
- 多步计划编辑器改为按执行器能力（窗口、提示词、ACP、可写项目）筛选，不再按执行器 id 特判。
- 新增执行前检查点：项目工作区在任务开始前已有未提交改动时，把这些文件的原始内容存档；执行结束后可按单文件 / 工作区 / 整条会话三档回滚，回到「这一轮开始前」而不是 HEAD。
- 回滚必须先预览再确认：预览接口列出会受影响的文件、恢复来源与差异片段并返回一次性令牌，回滚请求必须同时带令牌与 `confirm: true`，否则拒绝；只处理检查点记录过的文件与调用方明确列出的文件，不动无关的未跟踪文件。
- 新增 `GET/POST /api/work/checkpoints*` 路由，`LAGENT_CHECKPOINTS=0` 可整体关闭；每个项目保留最近 30 份检查点，超出自动清理。
- 工作详情检查器新增「本轮改动」页签：按会话列出检查点，展开可看到会回滚哪些文件、恢复来源与补丁片段；回滚按钮点第一次只进入确认态，再点一次才执行，避免误触。
- 新增可选的隔离执行（默认关闭）：`LAGENT_WORKTREE=1` 且在项目上开启 `worktree` 模式后，任务在独立 git 工作树里执行，主工作区不动；执行前把用户未提交的改动带进工作树，结束后只把本次新增/再改动的文件提交到独立分支 `lagent/xxxxxxxx`，不合回、不推送，由人决定怎么合并。
- 隔离执行的改动按内容摘要对比基线，Agent 接着改用户改过的同一个文件也会被算进本次改动；非 git 项目不允许开启，准备失败自动退回主工作区执行。
- 新增工作流模板：把 2–5 步计划保存成可重复执行的模板，每次运行生成新计划，复用现有调度、审批与验证；工作流只记步骤，不引入第二套执行器。
- 新增评测快照：把真实工单汇成一张对比表（状态、耗时、调用次数、Token/成本、验证结果、改动文件数），留存最近 100 份；只读现有记录，不重新执行任务。
- 「协作与自动化」新增「工作流」「评测」两个页签：工作流按「执行器 | 说明」逐行编写并运行，评测一键汇总最近 20 个已结束工单。
- 新增 Agent 市场：内置代码审查、发布检查、小步重构、文档整理、数据核对五套配置，安装后在本地生成配置档（执行器 + 权限 + 指令 + 技能），不下载代码、不安装依赖；支持发布自定义配置并在市场里安装或删除。
- 工作区 API 的请求体与查询参数统一由 zod 契约校验（运行、审批、回滚、工作流、评测、市场、工具注册表、线程分页），业务规则仍由各自服务判定，错误信息保持原样。
- 独立服务进程新增 WebSocket 事件流 `/api/work/events/ws`：支持 `after_seq` 补发、保留窗口越界时下发 `reset`、心跳与 `ping/pong`；SSE 保持不变，两条通道可同时使用。
- 新增工具注册表：把内置工具、执行器、MCP 工具与已安装技能汇成统一清单，可逐个启停、调整风险级别并恢复默认；「工具」页新增注册表分区。
- 会话主区改为行模型渲染：一轮拆成提问、思考过程、各 Agent 结论、汇总与跨 Agent 提示，交给行窗口组件处理，只保留视口附近的 DOM，行高实测回填，滚动位置自动补偿。
- Agent 市场支持远程静态清单：`LAGENT_MARKET_URL` 指向一份 HTTPS 市场 JSON 后可直接列出并安装远程配置，安装仍生成本地配置档；「导出我的清单」可生成不含本机信息的可托管 JSON。
- 新增对应测试：zod 契约、工具注册表、WebSocket 事件流补发与 reset、远程市场清单与降级。
- 手机端设置页新增「工具与配置市场」：与电脑端共用工具注册表和 Agent 市场，可直接启停工具、查看远程配置并安装为本地配置档；服务端新增 `/api/mobile/capabilities`、工具状态与市场安装接口，只下发展示字段，不下发指令正文。
- 手机端已加载的长会话按轮次跳过屏外布局与绘制；对话仍按需「加载更早」，不一次拉取全部历史。
- 修复云端手机路由白名单漏登记：会话、模型、报告正文、审批、工具注册表与市场接口此前在 lagent.site 上被统一拦成 404，现在与本地服务一致可用，未登记路径仍返回 404。
- 清理冗余代码（Ponytail 原则：先删不加）：移除无调用方的数据分析工具执行链与 Python 依赖、未使用的服务端导出、前端组件与工具函数，以及约 4,300 行不再匹配任何界面类名的 CSS；`multer` 依赖下线，云端镜像不再安装 pandas/NumPy/SciPy/Matplotlib。现有测试 804 项与构建保持不变。
- 桌面端逐页复核清理结果（指挥台、项目、市场、设置、会话与检查器），把两处「整条规则含仍有用的选择器」的 CSS 文件回退到清理前版本：`appearance-overrides.css` 与 `concise-theme.css`，其余删除规则经 DOM 类比对确认未被任何界面元素使用。

## 1.2.3 — 2026-11-25

- 手机端 `/m` 改为对话式指挥台：打开即进入对话，可新建/切换/重命名/删除会话，消息流按轮次展示用户提问、各 Agent 思考过程（thought/tool/observation/error/权限确认）与 Lagent 汇总的结论；原「指挥」页移入会话抽屉的「工具指令」。
- 手机端可切换单 Agent（仅 Lagent）与多 Agent（手动勾选最多 3 个协作 Agent）；每个被选中的 Agent 都能单独选择思考强度，模型档位与 Lagent 强度也可在手机上切换。
- 手机端可选择工作文件夹，候选只来自电脑端已导入的项目；项目、会话、模型档位与各 Agent 强度随消息一起提交，服务端按 Agent 白名单校验，仍然拒绝凭据、策略与权限修改。
- 报告正文上限提高：会话内先展示 20,000 字预览，超出时提供「展开全文」按需拉取最多 200,000 字；正文提取顺序统一为 ACP 文本 → CLI 摘要 → 窗口文本 → 报告摘要。
- 轮次支持 `clientRequestId` 幂等：弱网或重复点击发送时返回已有轮次与工单，不会重复派活。
- 手机端任务详情新增「交接」回归覆盖；修正过期 e2e 数据里 Codex 的 `kind`（应为 `cli`）。
- 手机端任务详情新增「文件」区块：列出这次工单实际产出/改动过的文件，点开即可预览 Markdown、文本、代码、Word、PowerPoint、Excel/CSV、图片、HTML 与 PDF（PDF 在手机里用 pdf.js 渲染），旧版 `.doc`/`.ppt` 提示下载后用 Office 打开。
- 手机端桌面图标与电脑端统一为同一套「墨色底 + 纸白分叉轨迹」，补齐各密度图标和 Android 8+ 自适应图标，启动器圆形/方形裁切下都保持同一图形。
- 手机端文件下载改为 10 分钟有效的签名 URL，只授权到当前工单的单个文件，设备 token 不再出现在下载地址或系统下载器里；Android 外壳接入系统 `DownloadManager` 并桥接真实文件名，下载完成后可在手机「下载」目录打开。
- 服务端移动接口只暴露工单变更记录中的文件，并复用项目文件服务的路径校验、敏感文件拦截与大小限制；未关联项目的工单返回空清单而不是扫描整个磁盘。
- 云端项目通常放在用户电脑上，服务器读不到。本机执行节点新增文件回传通道：手机预览/下载时，云端按「项目路径 → 实际执行过该目录的节点」派发 describe/preview/read 请求，节点用同一套项目文件服务读取并回传原始字节；Agent 长任务与文件请求各走一条长轮询，互不阻塞。旧版节点未声明 `files` 能力时不会被派发文件请求。
- 下载临时文件在响应结束后立即清理；签名链接、节点令牌和文件请求都只能读取当前工单记录过的单个文件。
- 云端项目的文件预览/下载改走本机执行节点回传后，补齐云端移动路由白名单与签名下载的账号解析：系统下载器不带设备 token 也能取到当前工单授权的文件，未登记的手机接口仍返回 404。
- 把前 DataAgent 的数据分析能力从运行链路彻底摘除：删除数据集、分析执行器、报告流水线、任务监控、报告分享创建接口与前端上传/数据集/报告页，工单不再要求选择数据集，也不再继承演示数据集；`/api/runtime`、`/api/bootstrap`、MCP 工具与移动端契约同步下线 `datasetId`/`useAI`。服务端测试从 DataAgent 时期的 128 个失败降到全绿。
- 修正执行器分类：窗口 Agent 的 `kind` 从 `tool` 改为 `window`，内置 Lagent 从 `cli` 改为 `model`，「团队」页与手机端据此把它们归为 Agent；受控终端、浏览器、GitHub 仍归为工具。项目对话、计划拆解与审批文案同步识别 `model`/`window`，不再把内置 Agent 当成外部 CLI 或拒绝项目会话。
- 「团队」页只留 Agent 与团队模板，工具统一到「工具」页：窗口 Agent 不再出现在工具列表里，避免同一个执行器在两页重复出现；工具页副标题改为「命令执行 / 网页读取 / 仓库检索」，不再显示裸 `kind`。
- 清理界面与服务端残留的数据分析文案、类型和死代码：`Report`/`Task`/`Dataset` 等前端类型、桌面托盘的任务摘要、任务理解器对已下线分析执行器的引用，以及旧分享快照模块。
- 旧分享链接仍可只读查看，但不再提供新建、列出或撤销报告分享的接口。

## 1.2.2 — 2026-11-24

- 修复云端「团队」页把本机 Agent 标成「未安装」的问题：探测清单是在服务器上跑 PATH 得到的，看不到用户电脑装的 CLI；现在把本机执行节点上报的 Agent 并入探测结果，显示为「通过本机执行节点接入」且开关可用。
- 修复桌面端登录后本机执行节点仍显示「未登录」的问题：节点在页面加载时就已拉起，之前只在连接时同步一次登录 cookie，用户在页面里登录后节点拿不到新 cookie，会一直 401、识别不到本机 Agent。现在会话 cookie 一变化就立刻同步给节点，退出登录也会同步清空。
- 桌面端改为在本机探测已安装的 Agent 产品（WorkBuddy、桌面版 Agent 等）并随节点注册上报：「团队」页能认出这些产品，但只有真能调起来的才给执行开关，其余标为「仅识别」。
- 云端容器补装 `git`：之前 terminal 执行器在云端跑 `git` 会直接 `git: not found`。
- 受控终端放行 `git -C <工作区内相对路径>`：项目在子目录里时也能查询 `status` / `log`，绝对路径和 `..` 仍然拒绝。
- 注册关闭时登录页不再显示「创建账号」，避免点了才提示「当前服务未开放注册」；服务端在 `/api/runtime` 返回 `registrationOpen`，页脚文案同步改为指挥台说法。

## 1.2.1 — 2026-11-23

- 登录页左侧介绍改为多 Agent 指挥台的说法，去掉「500 试用额度」「换电脑继续分析」等数据分析版遗留文案。
- 桌面端连接云端后自动启动「本机执行节点」：扫描本机安装的 CLI Agent（Claude Code、Codex、OpenCode、DSH、Gemini 等）注册到账号下，任务在本机执行、过程与结果回传云端，断开后这些 Agent 自动消失。
- 新增 Android 手机端外壳 `mobile/android`：WebView 加载 `/m`，用配对码连接云端账号。
- 新增 `deploy/set-domain.sh`：备案域名一条命令切换，自动备份、停用临时配置并申请证书。
- 安装包默认服务地址改为 `https://lagent.site`，首次启动直接进入登录页。

## 1.2.0 — 2026-11-20

- 界面改为「极简黑白」：近白纸面与纯黑强调、全方角、发丝线，移除衬线与蓝色残留；应用图标、桌面连接页、PWA 与首帧主题色同步。
- 指挥台首页改为任务看板（待规划 / 运行中 / 待你确认 / 已完成），卡片直接打开工单或审批；会话页改为图标轨 + 会话栏 + 工作坞 + 状态栏的四段布局。
- 每个对话强制由内置 Lagent 主控：Lagent 负责拆分、分发与汇总，外部 Agent 只能作为协作 Agent（自动模式 1 个、复核模式最多 3 个）；未配置模型时直接阻断并给出设置入口。
- 项目文件夹对话在打开时惰性并入统一会话线程，原有 CLI session 与窗口绑定保留在隐藏执行对话；旧 `?view=chat` 链接继续可用。
- 「报告」页改为真实报告中心：按会话或工单聚合最近结论与产物，支持搜索、项目/类型筛选、预览与 Markdown 导出；工单页继续负责执行记录与审批。
- 简单任务选择协作 Agent 时，用本地规则即时建议「仅用 Lagent 完成」，不额外调用模型、不阻断发送。
- 旁路收紧：外部 CLI 直接调用 `/api/work/command` 需带会话或项目对话上下文，否则返回 `409 LAGENT_REQUIRED`；移动端命令自动转入受管会话，Web 端移除单工单回退。
- 新增「技能与插件」页：从推荐清单或 GitHub 仓库预览、安装、更新、启停 Skill，并通过本机 Claude Code CLI 接入插件市场；高风险技能默认停用。
- 移除旧数据分析网页界面与回退分支：前端只保留指挥台，只读分享页保留；数据分析工作流、报告与额度接口继续在服务端提供。
- `LAGENT_WORK_ENABLED` 改为默认启用，显式设为 0 才会关闭 `/api/work/*`。
- 产品描述统一为「面向个人与小团队的多 Agent 指挥台」。
- 云端「账号与安全」入口迁入指挥台设置页。
- 项目页新增「文件」页签：左侧文件树（搜索、展开、刷新）+ 右侧预览，支持 Markdown、PDF、Word、PowerPoint、HTML、CSV/Excel、图片与代码；路径限制在项目目录内，隐藏目录与敏感文件不返回内容，HTML 在沙箱 iframe 中打开。
- 项目「产物」页改为左侧聚合列表 + 右侧预览：点开即可查看 Markdown、PDF、Word、PPT、HTML、表格、图片或代码，并可下载；与「文件」页共用同一套预览渲染。
- 修复桌面端 PDF 预览空白：内置 PDF 查看器的扩展页面被子框架导航拦截，现仅放行该查看器自身地址。

- 新增工作操作面板：集中管理例行任务、团队房间、项目库同步、MCP 连接与用量。
- 例行任务支持间隔、每日、手动、Webhook、Git 提交和文件变化触发；文件路径限制在项目目录内，越界或敏感路径直接拒绝。
- 新增窗口实时观察：只保留内存中的最近一帧，检测到支付、密码、验证码等敏感窗口标题立即暂停采集。
- 新增 IM 通知与远程审批：Webhook 地址只存不回显，审批链接带签名、有效期且只能使用一次。
- 新增模型供应商池与故障转移、会话用量与预算告警、项目数据备份。
- 新增 WorkBuddy 桌面端执行器：通过调试端口派发任务、等待消息帧完成并接收回复，未运行时自动拉起。
- 版本号统一从 `package.json` 读取，运行时接口、对外 User-Agent 与备份元数据保持一致。

## 1.1.0 — 2026-10-24

- 新增云端统一注册、登录、退出与修改密码，按账号隔离数据、报告、模型配置与试用额度。
- 桌面客户端支持连接云端服务，默认地址可预置，支持切换服务。
- 提供单实例 Docker Compose/Caddy HTTPS 部署、持久化和备份说明。
- 保留原单用户本地开发入口。此版本交付可部署代码，不代表已有公网账号服务上线；真实支付尚未接入。

## 1.0.0 — 2026-10-24

首次正式版本，面向游戏研发与运营团队。

- 提供 Windows 10/11 x64 桌面程序与可选择目录的 EXE 安装包，内置运行时。
- 提供协作模式和自动模式，展示 8 个分析节点的真实状态和执行记录。
- 支持 CSV/XLSX 数据导入、质量检查，以及活跃、新增、留存、收入与付费指标计算。
- 支持用户自带兼容 Chat Completions 的 API Key，结合聚合指标生成 AI 解读。
- 提供分析报告、Markdown 导出与打印/保存 PDF。
- 在本机持久化数据、任务、报告与额度流水；取消、失败或重启中断会释放冻结额度。

本版为本地单用户软件，使用试用额度账本，未接入真实支付。API Key 仅保留在当前运行内存中，重启后需重新填写。安装包未配置代码签名。其他行业领域和第三方 Skill 导入尚未开放。
