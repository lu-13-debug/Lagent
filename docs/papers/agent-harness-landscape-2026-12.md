# 各家 Agent Harness 怎么搭：国外、国内与论文的横向参考

> 调研日期：2026-12-11。所有链接均为当日实际抓取；产品功能变化快，本文只代表当日可查文档。
> 与既有文档的关系：`agent-capability-research-2026-12.md` 回答「该补什么能力」，本文回答「别人把外壳怎么搭」。两者互补，不替代。
> 证据分级：**文档可验证**＝官方文档/仓库/工程博客有明确描述；**未公开**＝查不到功能级资料；**论文**＝arXiv 编号已逐条核对标题存在。厂商自报数字单独标注。

---

## 0. 一页结论

1. **Harness 不是模型的外壳，而是产品的能力边界。**
   同一 checkpoint 换 harness，单题 token 可差近 3 倍；同一模型跨 5 个 harness，合规率极差 11.5 个百分点，足以让排名翻转。所以「换个更强的模型」不能替代「把外壳做对」。

2. **五条跨家共识已经稳定。**
   ① 计划是只读模式，可编辑、需批准；② 完成必须绑定可运行检查；③ 审批分级，且 deny 在执行层全档生效；④ 上下文按预算管理，压缩可配、尽量追加；⑤ 子 Agent 独立上下文、只回摘要。

3. **国内产品在「目标续跑 + 规格/清单门禁」上更激进。**
   Qwen Code 的 `/goal` 要独立 verifier 接受才停；Trae 的 Spec 产出 `spec.md/tasks.md/checklist.md`；Comate 的 Spec 是 `Doc→Tasks→Changes→Summary`。这正好补 Lagent 最弱的「完成判定」。

4. **国外产品在「权限分层 + hooks 生命周期 + 沙箱」上更成熟。**
   Claude Code 六档权限、Stop hook 可阻断收尾；Codex 审批 × 沙箱两个维度交叉；Gemini CLI 用 TOML 策略引擎做 allow/deny/ask。共同点是：能写进提示词的是「几乎总遵守」，零例外规则必须落到执行层。

5. **Lagent 的底盘比想象中厚，缺口很集中。**
   已有：计划依赖图、检查点、重规划、worktree 隔离、停滞/错误熔断、审批、外部内容护栏、MCP 配置哈希、执行/协调 token 拆分。缺的主要是：**编排器没接硬验收**、**没有 Goal 式独立 verifier**、**没有规格/清单门禁**、**没有自有 hooks 生命周期**、**工具返回没有统一整形**。

6. **不要照搬「组件全开」。**
   32 子集全因子实验显示：全开系统在 HotpotQA/GSM8K 上都输给子集；56.3% 的组件组合违反「加组件必不降」的假设。harness 的竞争力在取舍，不在堆功能。

---

## 1. 方法

- 三路并行检索：国外产品、国内产品、论文/规范；每条结论附来源 URL。
- 产品侧优先官方文档、开源仓库、工程博客；媒体评测只作补充，未采用。
- 产品文档不可达或只有营销页的，标「未公开」，不猜。
- 论文 arXiv 编号已于 2026-12-11 逐条请求 `arxiv.org/abs` 比对标题。
- 厂商自报数字（如「+90.2%」「-57% token」）标注为厂商数据，不等同独立复现。

---

## 2. 国外 harness 对照

| Harness | 主循环 | 计划 / 待办 | 上下文 | 验收 / 停止 | 权限 / 沙箱 | 扩展 | 最值得抄 |
|---|---|---|---|---|---|---|---|
| **Claude Code** | 单主循环：评估→工具→回灌，直到纯文本；SDK 可设 `max_turns` / `max_budget_usd` | `/plan` 只读模式，计划可编辑，批准后转执行 | 自动 compact；CLAUDE.md 重注入；子 Agent 只回最终答复 | Stop hook 退出码 2 可阻断收尾（连续 8 次后强制放行）；`/goal` 由独立模型判定 | default / acceptEdits / plan / dontAsk / bypassPermissions / auto；deny 全档生效；OS 沙箱 | skills、plugins、hooks、subagents、MCP | 「提示层 vs 执行层」的分层，以及 Stop hook 这种硬门禁 |
| **Codex CLI / Cloud** | 本地单 Agent；云端每任务独立容器并行 | AGENTS.md 自根向下拼接 | 按 token 阈值自动/后台压缩；PreCompact/PostCompact 钩子 | 跑测试与 lint，产出终端日志引用；云端提交 commit 待审 | 审批 untrusted/on-request/granular/never × 沙箱 read-only/workspace-write/danger-full-access | skills、hooks、MCP、子会话 | 两个维度交叉的权限矩阵；`.git`、`.codex` 强制只读 |
| **OpenAI Agents SDK** | Runner 循环，`max_turns` 可设 | handoff 或 agents-as-tools | 会话 + tracing | guardrail tripwire；人工 eval | 库，无内置沙箱 | handoffs、tracing | 「专家接管」与「Agent 当工具」的取舍 |
| **Gemini CLI** | 单 Agent + 子 Agent 工具 | `/plan` 写 Markdown 计划，可编辑；`write_todos` 工具 | 压缩阈值可配；GEMINI.md；子 Agent 独立上下文 | 策略引擎 + hooks；todo 跟踪 | default/auto_edit/plan/yolo + TOML 策略（priority、allow/deny/ask_user） | extensions、skills、hooks、MCP、subagents | 策略引擎的优先级模型；hooks 生命周期最全 |
| **Google ADK** | Runner 事件循环：事件提交后才恢复 | Sequential/Parallel/Loop → graph/dynamic workflow | Session/State/Artifact；`temp:` 仅单次调用 | 回调 + 评测；LoopAgent 终止条件 | 工具确认回调；无统一沙箱 | 多 Agent、workflow、MCP | 「事件即状态提交点」的可恢复设计 |
| **Jules** | 异步云端任务，VM 内执行 | 计划先呈现，可改 | 全量克隆仓库 | 展示计划/推理/diff，人工改计划 | 云端隔离 VM | GitHub 集成 | 计划先审后跑 |
| **Cursor（现 Grok Build）** | 单 Agent + 云 Agent 群 | Plan Mode 的 `create_plan` | 动态工具 schema、缓存断点、压缩读文件 | Bugbot/Review；云 Agent 自测 | 产品内置（细节未确认） | Rules、Agent SDK、subagents | harness 级 token 工程：系统提示 -66%、工具描述 -60%、MCP -46.9% |
| **Devin / Windsurf** | 协调者 + 并行 managed Devins | Playbooks 迁 Skills | Knowledge 跨会话 | Session Insights 复盘 | CLI 沙箱 fail-closed；网络过滤自认不稳定 | skills、plugins、hooks、MCP、subagents | 子会话完成自动唤醒协调者；独立 VM + ACU 限额 |
| **Amp** | 单 Agent；Oracle/librarian/finder 作为插件子 Agent | Thread 即上下文 | 强调少而准；AGENTS.md | 必须能自证端到端可用；`-x` 用退出码区分状态 | Execute Mode 无人值守 | plugins、skills、MCP | 用产品流程倒逼验收；每次模型升级先删旧脚手架 |
| **Aider** | 单 Agent；architect/editor 双模型 | repo map（tree-sitter 符号） | 按 token 预算注入符号图，按需加文件 | 每次编辑自动 lint；`--auto-test` 非零退出返工 | 无沙箱，git 可回滚 | 配置/脚本 | 编辑格式随模型适配；双模型分工 |
| **OpenHands** | SDK/Agent Server；多 Agent | 任务规划/分解 | `LLMSummarizingCondenser` 摘要旧历史 | 安全分析器 + 评测 | Docker/VM/云沙箱 | skills、plugins、MCP、ACP | 可插拔执行后端；单轮成本最多降 2 倍（厂商数据） |
| **SWE-agent** | thought+action 单循环 | 无独立计划层 | 历史处理器删旧错误 | 测试；ACI 护栏 | 容器 | 自定义工具 | ACI 即产品：编辑失败会让最终修复率从 90.5% 掉到 57.2% |
| **OpenCode** | 单 Agent | 子 Agent 用 Markdown 定义 | 摘要旧对话 + 默认保留约 15k token | 自动恢复一次；压缩有损需手动 | 有序规则 ask/allow/deny，目录级匹配 | agents、MCP | 把「压缩有损」写进产品文案，不假装无损 |
| **Goose** | 工具→执行→回灌→Context Revision | recipes / prompts | AGENTS.md、`.goosehints`、memory extension | 未强调 | 扩展即 MCP server | MCP、recipes | 用「上下文修订」删旧信息，而不是无限追加 |

### 2.1 国外值得单独记的细节

- **Claude Code 的技能预算**：压缩后每个技能只保留前 5,000 token，合计 25k 预算。这是把「技能正文」当上下文资源管理，而不是全量注入。
- **Claude Code 的 Stop hook**：退出码 2 阻断结束，连续 8 次后强制放行。硬门禁 + 防死锁，两个都要有。
- **Codex 的沙箱交叉**：审批模式与沙箱模式是两个维度，不是一条滑杆；`.git`、`.codex` 在可写根里也强制只读。
- **Cursor 的 token 账本**：系统提示裁剪 66%、静态工具描述降 60%、MCP 动态化降 46.9%、显式缓存断点让冷未命中降 20%、读文件只在每 10 行标行号再降 1.6%。它把 harness 当性能工程做。
- **Aider 的 ACI 取舍**：whole/diff/udiff/editor-diff 多种编辑格式，按模型选；architect 双模型明确承认更慢更贵。
- **SWE-agent 的消融**：有 lint 18.0% vs 无 lint 15.0%；但「迭代式搜索」12.0% 反而低于无搜索 15.7%——为人设计的交互不一定适合 Agent。
- **Amp 的自省**：每次模型升级都问「上一代脚手架还有什么可以删」。脚手架会变成负债。

---

## 3. 国内 harness 对照

| 产品 | 形态 | 编排 | 计划 / 规格 | 上下文 / 记忆 | 验收 / 停止 | 权限 | 扩展 | 可验证程度 |
|---|---|---|---|---|---|---|---|---|
| **Qwen Code** | CLI + 桌面 + Web + IDE | 单主循环 + SubAgents + Agent Teams（负责人-成员共享任务表）+ Arena | 计划 + `/goal` 跨轮 | Auto-Memory、`QWEN.md`/`AGENTS.md`、Skills、会话恢复 | **`/goal` 直到独立 verifier 接受，带 token 预算** | Plan/Ask/Auto-Edit/Auto/YOLO 五档；bwrap、worktree | MCP、Hooks、LSP、SDK、ACP | 高（文档+开源） |
| **AgentScope 2.0** | 框架 + Agent Service | ReAct + TeamPipeline 主从；SOP | 任务/计划工具 | 自动压缩、工具结果 offload、长期记忆 | 无内置 verifier | 细粒度工具权限 + HITL；本地/Docker/E2B/K8s | MCP、Skill Hub、RAG | 高（开源） |
| **MS-Agent** | CLI/TUI/WebUI + SDK | 单 Agent Harness | 规划 | 三层上下文 + 可插拔记忆 | 未公开 verifier | 分层审批、凭据加密、MCP 隔离 | 兼容 Claude Code/Codex 插件、ACP/A2A | 高（开源） |
| **Qoder CN（原灵码）** | IDE + 插件 + CLI + 桌面 | 智能体 + 编辑模式 | 未公开 | 记忆、企业知识库 | 未公开 | 企业标准/专属/私有化 | MCP、扩展指令 | 中（正文 JS 渲染） |
| **Trae** | IDE + Agent 窗口 + CLI + Web/移动 | SOLO 单 Agent + Subagent（Markdown 定义） | **Plan（文档确认）/ Spec（spec+tasks+checklist）/ Goal（自评续跑）** | Rule ≤32K、全局/项目记忆 md、压缩 | Spec 清单逐项确认；Goal 自评 | 手动 / 自动（LLM Guardian）/ 完全访问；sandbox-exec、bwrap | MCP、Skills、Hooks、插件市场 | 高（中文文档详尽） |
| **扣子 Coze** | 平台 + Web/桌面/移动 | 低代码多 Agent 画布 + 工作流；「AI 团队」 | 画布编排 | `Memory.md`/`USER.md`/`SOUL.md`，向量召回 | CozeLoop 评测 | Shell 白名单、站点黑名单、云沙箱 | Skill 商店、MCP、插件、API | 高 |
| **CodeBuddy** | 插件 + IDE + CLI | 未公开 | 未公开 | 未公开 | 未公开 | 未公开 | 未公开 | 低 |
| **文心快码 Comate** | 插件 + AI IDE + CLI | 多子智能体协同；Mission Mode | **Spec：Doc→Tasks→Changes→Summary**；CLI Agent/Plan/Goal | `.comate` 项目记忆、Rules、代码索引 | Goal 续跑；命令审批门 30s 超时 | 审批门 + 会话内免询 | Subagent/Skill/Command/Plugin/MCP、AgentHub | 高 |
| **智谱 GLM** | 订阅 + 第三方 harness | 不自带 harness；Managed Agents 有 coordinator | 方法论文档 | 会话 Thread 隔离 | 未公开独立 verifier | always_allow/always_ask；云沙箱 | 内置工具、MCP 隧道、Skills | 高（文档） |
| **Kimi Code CLI** | CLI（TS）+ IDE + Web | 主 Agent + coder/explore/plan 三子 Agent；Tower 多 Agent | coder 维护 todo | 会话、Skill、插件 | **Tower：reviewer 只读审查，只合并通过检查的分支** | Ask When Needed / Never Ask；远程环境 | MCP、Skills、Plugins、Hooks、ACP | 高 |
| **MiniMax Code** | Web/桌面工作台 | 未公开 | 未公开 | 未公开 | 未公开 | 未公开 | Plugins/Skills、Scheduled | 低 |
| **DeepSeek** | 无自有 harness | — | — | — | — | — | 官方列 Claude Code/Codex/OpenCode 等接入 | 中 |
| **蚂蚁 CodeFuse** | 组件库（muAgent、IDE） | muAgent 多 Agent | 未公开 | 未公开 | 未公开 | 未公开 | 组件分散 | 低（2024 后少更新） |
| **华为 CodeArts** | IDE + CLI/TUI + 企业平台 | Agent Team 专家分工 | 规范驱动：需求→设计→任务 | 持久记忆、企业知识库 | 未公开 | 网络沙箱 + 行为检测、零信任、配额 | Skills 市场、MCP、自定义 Agent | 中（官网宣称） |
| **ChatDev 2.0** | 零代码多 Agent 平台 | 配置式 Agent/工作流/任务 | 工作流 | 1.0 有经验共学 | 1.0 有 Reviewer 角色 | 1.0 支持 Docker | 任意场景 | 高（开源） |
| **AgentVerse** | 框架 | 任务求解 + 仿真 | — | 未完善 | 无 | 无 | — | 低（2024 后停更） |

### 3.1 国内值得单独记的细节

- **Qwen Code `/goal`**：跨轮持续工作，直到独立 verifier 接受，同时有 token 预算。这是国内公开资料里最接近「完成 = 可验证事件」的机制。
- **Trae Spec**：`spec.md / tasks.md / checklist.md` 三件套，且纳入版本控制；完成后逐项勾选。比 todo 更能防「做漏/做偏」。
- **Comate Spec**：`Doc→Tasks→Changes→Summary`，Doc 与 Tasks 需确认后才写码；CLI 审批门 30 秒超时自动取消，子任务命令也弹到主界面。
- **Kimi Tower**：worker 各自分支 + worktree，reviewer 只读审查，tower 只合并通过检查的分支；禁止无限递归派生。
- **Coze 记忆文件化**：`Memory.md`、`USER.md`、`SOUL.md`，用户可读可改，跨渠道共享、用户隔离。
- **国内共同取向**：形态全覆盖（IDE/CLI/桌面/Web/移动/IM）、先文档后代码、Goal 续跑、权限分档 + 分类器、企业化配额与私有化、主动兼容国外 harness。

---

## 4. 跨家模式：12 条已经稳定的设计

| # | 模式 | 代表实现 | 为什么成立 |
|---|---|---|---|
| 1 | 计划是只读权限模式，可编辑、需批准 | Claude Code `/plan`、Gemini `/plan`、Trae Plan、Comate Plan | 把「想清楚」与「动手」分开，审批点天然存在 |
| 2 | 待办/规格外置为可读产物 | Gemini `write_todos`、Trae Spec、Comate Spec、Kimi coder todo | 模型会忘目标；外置清单让断点续跑和验收有载体 |
| 3 | 完成 = 可运行检查 | Qwen `/goal` verifier、Claude `/goal`、Codex 测试、Kimi Tower reviewer、Amp 自证 | 模型自报「完成」不可信；退出码/测试/截图可复核 |
| 4 | 审批分级 + deny 全档生效 | Claude 六档、Codex 审批×沙箱、Gemini 策略引擎、Trae 三档 | 不同风险需要不同打断频率；但禁止项不能被「放行模式」绕过 |
| 5 | 提示层 vs 执行层 | Claude Code（CLAUDE.md vs hook/deny/sandbox） | 提示词只能表达「几乎总遵守」；零例外必须硬编码 |
| 6 | 上下文预算化 | Cursor token 账本、OpenCode 保留 15k、OpenHands condenser、Claude 技能 25k 预算 | 上下文是衰减资源，不是存储 |
| 7 | 工具 schema 按需加载 | Cursor 动态工具、MCP 先行、Claude 技能按需注入 | 静态全量工具描述是最大可控开销之一 |
| 8 | 子 Agent 独立上下文、只回摘要 | Claude 子 Agent、Trae Subagent、Kimi 三子 Agent、Smurfs 论文 | 防止主上下文被过程日志淹没；但要接受「协作税」 |
| 9 | 扩展生命周期化 | Gemini hooks（Session/BeforeAgent/BeforeModel/BeforeTool/AfterTool/PreCompress）、Claude hooks、Codex PreCompact | 扩展点要覆盖会话、轮次、工具前后、压缩前后 |
| 10 | 记忆文件化、用户可编辑 | Trae md、Coze `Memory.md`、Comate `.comate`、AGENTS.md | 国内用户更接受「看得见、改得动」；也便于审计 |
| 11 | 可观测性默认开 | Agents SDK tracing、CozeLoop、Lagent usage 拆分 | 不归因到 skill/subagent/MCP，就不知道哪层在烧钱 |
| 12 | 长任务异步化 | Codex Cloud、Jules、Devin 并行 managed Devins、Trae 跨端 handoff | 长任务不该占住一个人的会话 |

---

## 5. 被验证的坑与反模式

| 坑 | 证据 | 对 Lagent 的含义 |
|---|---|---|
| **组件越多越强** | 32 子集全因子实验：全开在 HotpotQA/GSM8K 都输给子集；单工具比全开 HotpotQA F1 高 32%；56.3% 组合违反子模性（2605.05716） | 不要因为「别人有」就加 hooks/subagents/记忆层；每个组件要有独立收益证据 |
| **多 Agent 默认更好** | 等预算下互读一轮内趋同、抹掉多样性（2608.23541）；交叉点约在深度 10（2610.06069）；45k 回合现场研究：委派减少「被发现的失败」，但「再问一次单 Agent」同成本解决更多（2612.09314） | 默认单 Agent；只在可并行、上下文可分片、等预算下 fan-out |
| **靠 compaction 就能长程** | Anthropic 明确说不够，必须外置状态（长程 harness 博客） | 压缩之外要有 `manifest + progress + git` |
| **自由文本进度笔记帮到下一会话** | 45k 回合现场研究未检测到提升（2612.09314） | 只保留结构化清单 + 快照；不要指望模型写日记 |
| **生产 harness 依赖通用 Agent 框架/向量检索** | 11 个生产 harness、约 400 万行代码：0 个引入通用框架、0 个用向量检索做代码检索（2609.00006） | 不要为「架构先进」引入重框架；手写确定性循环更常见 |
| **SWE-bench Verified 分数代表前沿能力** | OpenAI 审计 138 题：59.4% 有实质问题，35.5% 测试过窄、18.8% 过宽 | 验收要审计测试本身，别把「测试通过」当绝对真理 |
| **模型自报完成** | Anthropic 长程 harness 把「过早宣布完工」列为失败模式；τ-bench 用 pass^k 暴露不一致 | 停止条件外部化，done 必须附证据 |
| **hooks 无信任边界** | Gemini CLI 文档：hooks 以用户权限执行任意代码，项目 hooks 变更需重新信任 | 若做 hooks，必须做来源信任与变更告警 |
| **子 Agent 一定更快** | Cursor 官方承认「协作税」，已删除鼓励滥用子 Agent 的提示 | 子 Agent 要有明确分片收益，否则单线程 |
| **为上一代模型写的脚手架** | Amp：每次升级都要问「还能删什么」 | 定期删除，不要只加 |

---

## 6. Lagent 现状对照

| 能力 | Lagent 现状 | 证据 | 差距 |
|---|---|---|---|
| 计划 / 拆解 | 多步计划构建器支持 `dependsOn`；计划检查点；手动重规划（最多 2 次）；编排器 4 模板 × 3 步 | `src/components/SuperAgentShell.tsx` PlanBuilder、`server/work/plan-checkpoints.js`、`docs/agent-patterns.md`、`server/work/orchestrator/templates.js` | 无澄清闸门；无 Spec/checklist 产物；拆解深度固定；关键词路由 |
| 执行隔离 | git worktree、项目子对话、11 种执行器、并发队列 | `server/work/projects.js`、`server/work/engine.js`、`server/work/executors/` | 并行派工只到「能力标记」，编排器实际串行 |
| 验收 | 工单可带 `verify.command`（白名单 + 退出码 + `contains:`）；`artifactGap` 查点名文件；`critic.js` 确定性规则 | `server/work/verify.js`、`server/work/artifacts.js:53`、`server/critic.js` | **编排器派单不传 `verify`**（`orchestrator/index.js:204`）；无 Goal 式独立 verifier；无回执 hash |
| 权限 | 审批中心、命令风险四档、外部内容护栏、MCP 配置哈希 | `server/work/approvals.js`、`application/policy/command-risk.js`、`server/work/untrusted.js` | 无规则优先级与热加载；无「本会话免询」；无自有沙箱（依赖执行器） |
| 上下文 | 项目记忆、用户记忆、记忆分层（默认关闭）、黑板摘要 800 字符 | `server/work/project-memory.js`、`docs/memory-layers.md`、`orchestrator/index.js:76` | 无压缩阈值/保留量配置；无技能/工具 schema 预算；黑板是截断不是分层 |
| 扩展 | 45 条技能、自建插件市场、MCP、外部 Claude Code 插件（含 hooks） | `docs/skills-and-plugins.md`、`server/work/skills/`、`server/work/mcp.js` | 无自有 hooks 生命周期；插件 hooks 依赖 Claude Code |
| 可观测 | 执行/协调 token 拆分、运行黑板、审计、报告中心 | `server/work/usage.js:23`、`server/work/engine.js` 审计 | 无按 skill/subagent/MCP 归因；无轨迹回放 |
| 多 Agent | 团队房间、会话派活、子智能体（洞察/报告最多 3 个） | `server/work/team-runtime.js`、`server/collaborate.test.js`、`server/subagents.js` | 无 fan-out 门槛；无等预算 A/B；无协调开销告警 |

**两个已确认的硬缺口**：

1. 编排器派单不带 `verify`，最硬的验收层在编排路径上被绕过。
2. 模板步骤只有 prompt，没有 acceptance/checklist，verify 步骤只能读工单状态。

---

## 7. 借鉴清单

优先级按「证据强度 × 改动成本 × 与 Lagent 缺口吻合度」排序。

### P0：两周内可落

| # | 借鉴 | 来源 | 落点 | 验收 |
|---|---|---|---|---|
| 1 | **任务契约 + checklist**：每步必须有 acceptance；计划批准页展示 checklist；完成时逐项勾选 | Trae Spec、Comate Spec、Qwen `/goal` | `orchestrator/templates.js`、计划 schema、`SuperAgentShell` 批准页 | 可执行任务带 acceptance 占比 ≥80%；漏项率下降 |
| 2 | **编排器接 verify + 独立 verifier**：派单传 `verify`；verify 步骤读回执，不读工单状态 | Qwen `/goal`、Claude `/goal`、Kimi Tower | `orchestrator/index.js:204`、`verify.js`、`engine.js:1246` | verify 无回执的 pass = 0 |
| 3 | **规则分层**：提示词只放「几乎总遵守」；禁止项做成硬规则，deny 全档生效 | Claude Code、Codex、Gemini 策略引擎 | `application/policy/command-risk.js`、审批中心 | 危险命令在自动模式下仍 100% 拦截 |
| 4 | **工具返回整形**：统一 `{ok, error_class, retryable, next_hint, truncated, artifact_ref}`；大结果落盘只回摘要 | SWE-agent ACI、Cursor token 工程、Anthropic MCP 代码执行 | 执行器适配层、`server/work/executors/` | 工具输出平铺注入 token 降 ≥30%；失败原因可分类 |

### P1：一个迭代

| # | 借鉴 | 来源 | 落点 | 验收 |
|---|---|---|---|---|
| 5 | **上下文预算化**：压缩阈值/保留量可配；技能正文有 token 预算；工具 schema 按需加载 | Claude 技能 25k、OpenCode 15k、Cursor | `agent-context.js`、`skills/` | 长会话注入 token 不随轮次线性增长 |
| 6 | **审批中间档**：手动 / 分类器自动 / 完全放行三档；保留「本会话免询」 | Trae LLM Guardian、Qwen Auto、Comate 30s | 审批中心 | 长任务打断率下降；误放行 = 0 |
| 7 | **跨会话交接契约**：`manifest.json`（目标、验收项、passes、约束）+ progress + git 快照 | Anthropic 长程 harness | 新 `work/session-contract.js` | 重启后从契约续跑，不重跑已完成步骤 |
| 8 | **子 Agent 契约**：独立上下文、只回「结论 + 证据指针 + 失败原因」；禁止递归派生 | Claude 子 Agent、Kimi、Smurfs | `subagents.js`、`team-runtime.js` | 子 Agent 回传 100% 带证据；多 Agent token 降 ≥30% |
| 9 | **可观测归因**：token/成本按 skill、subagent、MCP 拆分 | Agents SDK tracing、CozeLoop | `usage.js`（已有 execution/coordination，扩维度） | 每类开销可见 |
| 10 | **记忆文件化导出**：项目记忆可导出/编辑为 Markdown，再回灌 | Trae、Coze、Comate | `project-memory.js` | 用户可查看并修正；注入可回滚 |

### P2：架构级或需更多评测

| # | 借鉴 | 来源 | 说明 |
|---|---|---|---|
| 11 | 自有 hooks 生命周期（会话/轮次/工具前后/压缩前后） | Gemini CLI、Claude Code | 先做「只读通知」钩子，再做可阻断钩子；必须做来源信任 |
| 12 | 云端/异步执行 + 并行会话 | Codex Cloud、Jules、Devin | 桌面端可先做「后台会话」，不急着上云 |
| 13 | A2A/ACP 互操作 | MS-Agent、OpenHands、Kimi | Lagent 已能把 Claude Code/Codex 当执行器，补齐发现与委派语义即可 |
| 14 | 实例自适应 harness | Turbo Harness（2609.40330）、Amp 自省 | 需要 ≥30–50 条评测样本，否则过拟合 |
| 15 | 编辑格式随执行器适配 | Aider | 不同 CLI 执行器对 diff/整文件/udiff 的偏好不同，按 executor 配置 |

---

## 8. 不建议照搬

| 事项 | 原因 |
|---|---|
| 六档权限全抄 | 复杂度高；Lagent 三档 + 硬 deny 就够，关键是 deny 不可绕过 |
| 组件全开（hooks + 记忆层 + 多 Agent + skills 全上） | 全因子实验显示全开最差；每个组件要有独立收益证据 |
| 默认多 Agent / 子 Agent 泛滥 | 协作税、上下文碎片化；Cursor 已主动删掉鼓励滥用子 Agent 的提示 |
| 让模型写自由文本进度笔记 | 45k 回合现场研究未检测到提升；要结构化清单 + 快照 |
| 用向量检索做代码检索 | 11 个生产 harness 里 0 个这么做；tree-sitter/ripgrep/符号图更常见 |
| 在 5 条评测样本上做自动工作流搜索 | 必然过拟合；先扩 eval |
| 把厂商自报提升当验收阈值 | 「+90.2%」「-57% token」多为特定任务/厂商数据，不可直接复用 |
| hooks 无信任边界 | 项目 hooks 可执行任意代码；必须先做来源指纹与变更告警 |

---

## 9. 参考来源

### 国外产品（官方文档 / 仓库 / 工程博客）

- Claude Code：https://code.claude.com/docs/en/agent-sdk/agent-loop 、/best-practices 、/permission-modes 、/hooks 、/skills
- Codex：https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs 、https://openai.com/index/introducing-codex/
- OpenAI Agents SDK：https://github.com/openai/openai-agents-python/tree/main/docs
- Gemini CLI：https://github.com/google-gemini/gemini-cli/tree/main/docs （plan-mode、sandbox、policy-engine、hooks、subagents）
- Google ADK：https://adk.dev/runtime/event-loop/
- Jules：https://blog.google/technology/google-labs/jules/
- Cursor：https://cursor.com/blog/improved-token-efficiency 、https://cursor.com/bugbot
- Devin：https://docs.devin.ai/cli/sandbox.md 、/product-guides/using-playbooks
- Amp：https://ampcode.com/docs/using-amp/how-we-work 、/docs/cli/execute-mode
- Aider：https://aider.chat/docs/more/edit-formats.html 、/usage/modes.html 、/repomap.html
- OpenHands：https://docs.openhands.dev/sdk/ 、/sdk/guides/context-condenser
- OpenCode：https://opencode.ai/docs/compaction/ 、/permissions/ 、/agents/
- Goose：https://goose-docs.ai/docs/goose-architecture/

### 国内产品（官方文档 / 仓库）

- Qwen Code：https://github.com/QwenLM/qwen-code 、https://qwenlm.github.io/qwen-code-docs
- AgentScope：https://github.com/agentscope-ai/agentscope
- MS-Agent：https://github.com/modelscope/ms-agent
- 通义灵码 / Qoder：https://help.aliyun.com/zh/lingma
- Trae：https://docs.trae.cn
- 扣子 Coze：https://docs.coze.cn
- 文心快码 Comate：https://cloud.baidu.com/doc/COMATE
- 智谱：https://docs.bigmodel.cn 、https://docs.z.ai
- Kimi Code：https://moonshotai.github.io/kimi-code
- MiniMax：https://code.minimax.io
- DeepSeek：https://api-docs.deepseek.com
- CodeFuse：https://github.com/codefuse-ai/CodeFuse
- 华为 CodeArts：https://codearts.huaweicloud.com
- ChatDev：https://github.com/OpenBMB/ChatDev
- AgentVerse：https://github.com/OpenBMB/AgentVerse

### 论文 / 规范

1. SWE-agent: ACI. https://arxiv.org/abs/2405.15793
2. ReAct. https://arxiv.org/abs/2210.03629
3. CodeAct. https://arxiv.org/abs/2402.01030
4. ReWOO. https://arxiv.org/abs/2305.18323
5. Plan-and-Solve. https://arxiv.org/abs/2305.04091
6. LLMCompiler. https://arxiv.org/abs/2312.04511
7. ADaPT. https://arxiv.org/abs/2311.05772
8. Agentless. https://arxiv.org/abs/2407.01489
9. AFlow. https://arxiv.org/abs/2410.10762
10. MemGPT. https://arxiv.org/abs/2310.08560
11. ACE. https://arxiv.org/abs/2510.04618
12. Lost in the Middle. https://arxiv.org/abs/2307.03172
13. Terminal-Bench. https://arxiv.org/abs/2601.11868
14. τ-bench. https://arxiv.org/abs/2406.12045
15. AgentBench. https://arxiv.org/abs/2308.03688
16. TheAgentCompany. https://arxiv.org/abs/2412.14161
17. TRAIL. https://arxiv.org/abs/2505.08638
18. MAST. https://arxiv.org/abs/2503.13657
19. Harness Engineering（11 个生产 harness 源码研究）. https://arxiv.org/abs/2609.00006
20. MiniMax Code（harness 效率）. https://arxiv.org/abs/2612.13801
21. More Is Not Always Better（组件干扰）. https://arxiv.org/abs/2605.05716
22. Residency Is Not Enough（前缀缓存）. https://arxiv.org/abs/2612.11419
23. Runtime Governance（循环外治理）. https://arxiv.org/abs/2604.07833
24. Attention Tax, Handoff Tax. https://arxiv.org/abs/2610.06069
25. Do AI Agent Teams Earn Their Keep? https://arxiv.org/abs/2612.09314
26. DCAS（跨 scaffold 规划）. https://arxiv.org/abs/2608.06113
27. Contract-Centered Architecture. https://arxiv.org/abs/2608.27086
28. The Interaction Tax. https://arxiv.org/abs/2608.23541
29. Harness Engineering for Agentic AI Coding Tools. https://arxiv.org/abs/2602.14690
30. Turbo Harness. https://arxiv.org/abs/2609.40330
31. HarnessWorld. https://arxiv.org/abs/2612.15249
32. The Harness Is the Model（银行合规行为）. https://arxiv.org/abs/2611.06116
33. Externalization in LLM Agents（综述）. https://arxiv.org/abs/2604.08224
34. MCP 规范：https://modelcontextprotocol.io/specification
35. A2A：https://a2aproject.github.io/A2A
36. 12-Factor Agents：https://github.com/humanlayer/12-factor-agents
37. Anthropic 上下文工程：https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
38. Anthropic 长程 harness：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
39. Anthropic 多 Agent 研究系统：https://www.anthropic.com/engineering/multi-agent-research-system
40. Cognition《Don't Build Multi-Agents》：https://cognition.ai/blog/dont-build-multi-agents
41. OpenAI 对 SWE-bench Verified 的审计：https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/

---

## 10. 证据强度

| 结论 | 来源 | 状态 |
|---|---|---|
| 同一模型跨 harness 银行合规行为极差 11.5 点、排名可翻转 | 2611.06116 | 摘要级，待核原文 |
| 同一 checkpoint 跨 harness 单题 token 差近 3 倍 | 2612.13801 | 摘要级 |
| 组件全开最差；56.3% 组合违反子模性 | 2605.05716 | 摘要级，建议本地小规模复现 |
| 11 个生产 harness 中 0 个用通用框架/向量检索 | 2609.00006 | 摘要级，仓库样本有限 |
| 45k 回合现场研究：自由文本笔记无提升 | 2612.09314 | 摘要级，场景为软件工作 |
| OpenAI 审计：59.4% 题目有实质问题 | OpenAI 2026 工程研究 | 页面级，数字待逐题核对 |
| Cursor token 优化数字 | Cursor 工程博客 | 厂商数据 |
| Anthropic 多 Agent +90.2%、约 15× token | Anthropic 工程博客 | 厂商数据 |
| Qwen `/goal` 独立 verifier | Qwen Code 文档 | 文档可验证 |
| Trae Spec 三件套 | Trae 文档 | 文档可验证 |
| Kimi Tower reviewer/合并门禁 | Kimi Code 文档 | 文档可验证 |
| CodeBuddy/MiniMax/CodeArts 细节 | 官方页面 | 未公开/仅宣称 |

> 产品功能以当日文档为准；引用前建议再抓一次官方页面确认。厂商自报数字不作为 Lagent 的验收阈值。
