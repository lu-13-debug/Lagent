# 提升 Lagent Agent 能力：拆解、澄清、验收、防空转的论文证据与落地方案

> 调研日期：2026-12-11
> 范围：2023–2026 年论文与第一方工程文档；重点回答「猜意图、蒙结果、空转」这三类失败。
> 与既有文档的关系：本文**不替代** `docs/papers/agent-paper-optimization.md`（2026-11-18，45 篇）与 `lagent-revision-proposal-2026-11-18.md`。那两份覆盖上下文、工具检索、安全、事务等全局议题；本文只聚焦**任务拆解、意图澄清、验收、防空转**四条线，并补上 2026 年下半年新增证据与两个仓库实查缺口。
> 证据分级：**已核**＝本次检索代理抓取到 arXiv abs / 会议页 / 官方文档；**摘要级**＝结论来自摘要，数字未逐表复核；**待核**＝转述或预印本，进实现前必须抓原文。

---

## 0. 结论先行

1. **Lagent 现在最该补的不是「更多 Agent」，而是「计划即契约」。**
   现有编排器的三步模板没有验收命令，派单时也不给工单传 `verify`（`server/work/orchestrator/index.js:204`），于是最硬的一层验收被绕过，verify 步骤退化成另一个模型的自述。MAST 把这类失败单列为 FM-3.2「验证缺失」与 FM-3.3「验证错误」，是 14 种失败模式里独立的一类。

2. **没有外部证据的「自评通过」基本不可信。**
   Huang 等（ICLR 2024）证明无外部反馈时自纠不升反降；CRITIC 的消融显示去掉工具反馈后自评增益≈0；AgentRewardBench 显示 LLM 评审系统性高估成功率。Lagent 的 `completed → pass` 路径必须改成「回执 + 可重算证据」。

3. **拆解应按执行反馈自适应，而不是固定三步。**
   ADaPT 的做法是「先直接解，失败再递归拆子任务」，在组合性任务上 +27–33 点；Agentless 反证了另一面——边界清晰的任务用固定三段流水线，约 1/5 成本就能打平复杂 Agent。结论不是「动态一定好」，而是**用置信度和失败信号决定拆多深**。

4. **模型不是不会澄清，而是不知道何时该问。**
   Ambig-SWE 中 Qwen3 Coder 从不主动问；ClarifyMT-Bench 发现 10 个模型系统性「少澄清」，轮次越深越差；UserBench 里完全对齐用户意图只有 20%。但提问本身不等于成功：AwN 把「问到预期问题」从 0.52 提到 0.90，最终成功率提升却小得多——答案必须写回计划并触发重规划。

5. **防空转不能只看动作序列。**
   IBM 的循环检测研究给出关键数字：纯结构检测 F1 只有 0.08，叠加输出语义相似度才到 0.72。Lagent 现在的 5 分钟 idle 判定只回答「有没有动静」，回答不了「是不是在原地打转」。

6. **多 Agent 仍应是按需选项。**
   Anthropic 多 Agent 研究系统 +90.2% 是广度优先研究任务、约 15× token 的结果，官方自己也说 coding 收益小；Cognition 明确反对多 Agent 并行写。对 Lagent 这种多执行器写操作的产品，默认「读并行、写串行」更稳。

---

## 1. 检索口径

### 1.1 纳入标准

| 条件 | 说明 |
|---|---|
| 可映射 | 能落到 Lagent 真实文件/函数，不写空泛建议 |
| 可验收 | 能给出量化指标（通过率、返工轮次、token、误报率） |
| 不依赖重训 | 需要微调/RL 的方法只作对照，不进路线图 |
| 有一手来源 | 论文原文、会议页、官方文档；二手转述只作方向参考 |

### 1.2 排除

- 纯榜单刷分、机制不可迁移的工作；
- 需要改模型权重的训练方法（PRM 训练、RLHF critic 等）只作设计参照；
- 纯协议规范（MCP/A2A）不当作能力优化；
- 2026 年未复现的预印本数字不作为验收阈值。

---

## 2. 任务拆解：固定模板什么时候够，什么时候不够

### 2.1 关键证据

| 工作 | 机制 | 关键结果 | 对 Lagent 的含义 |
|---|---|---|---|
| [ADaPT](https://aclanthology.org/2024.findings-naacl.264/)（NAACL 2024 Findings） | 先让执行器直接解；失败才由 planner 产出 And/Or 子任务并递归，深度自适应 | ALFWorld +28.3、WebShop +27、TextCraft +33 | 拆解深度应由失败信号决定；代价是需要可靠失败信号，planner 调用变多 |
| [LLMCompiler](https://icml.cc/virtual/2024/poster/32829)（ICML 2024） | Planner 输出依赖 DAG，就绪任务并行派发 | 延迟降至 1/3.7、成本 1/6.7、准确率 +9%；失败 64% 在执行器、仅 8% 在 planner | 计划表示对了，瓶颈会转向执行与验证 |
| [HuggingGPT](https://proceedings.neurips.cc/paper_files/paper/2023/hash/77c33e6a367922d003ff102ffb92b658-Abstract-Conference.html)（NeurIPS 2023） | LLM 生成含 id/dep/args 的任务图，再按类型选模型 | 图结构 49.3% vs 序列 41.4%；端到端 63.1% | 要有显式计划 schema；但计划可行性不能只靠 LLM |
| [Agentless](https://dl.acm.org/doi/full/10.1145/3715754)（FSE 2025） | 固定「定位→修复→验证」三段 | SWE-bench Lite 27.3% @ $0.34，修订后 32.0% @ $0.70 | 边界清晰、失败模式已知时，固定流水线更便宜也更稳 |
| [AFlow](https://iclr.cc/virtual/2025/poster/27691)（ICLR 2025 Oral） | 工作流即代码图，MCTS 搜索拓扑 | 比手工流程 +5.7%，比自动方法 +19.5% | 离线搜模板可以，但需要足够评测样本，否则过拟合 |
| [TaskBench](https://proceedings.neurips.cc/paper_files/paper/2024/hash/085185ea97db31ae6dcac7497616fd3e-Abstract-Datasets_and_Benchmarks_Track.html)（NeurIPS 2024 D&B） | 把任务自动化拆成拆解/选工具/填参三段分别评 | GPT-4 拆解 R1 52.4/60.8；Rouge 高不等于可执行 | Lagent 缺「拆得对不对」的独立指标 |
| [PlanBench](https://arxiv.org/abs/2305.15771)（NeurIPS 2023 D&B） | Blocksworld/Logistics 上测生成、验证、重规划 | GPT-4 生成 34.3%，PDDL 提示约 12%，CoT 帮助很小 | 计划质量不能靠「再想一想」 |
| [TravelPlanner](https://arxiv.org/abs/2402.01622)（ICML 2024） | 真实多约束规划基准 | GPT-4 全约束成功率 0.6%（设置相关，0.6–4.4%） | 计划必须做可行性校验 |

### 2.2 对 Lagent 的判断

**现有做法（4 套模板 × 3 步 + 关键词计分）本身不是错，错在把它当成唯一路径。**

- 对「改代码 / 数据分析 / 调研 / 运维排查」这四类边界清晰的任务，固定三步是 Agentless 式的合理选择：便宜、可预测、易审计。
- 对模糊、组合、失败模式未知的任务，固定三步会同时出现**拆得不够**（一步塞太多）和**拆得过头**（三件事其实一步能做完）。ADaPT 的增益正来自这里。
- 现在最薄弱的一环是**没有拆解质量指标**。TaskBench 把拆解、选工具、填参分开评，Lagent 只有「任务是否完成」，无法判断失败是拆错、选错执行器还是参数错。

**建议的形态：模板先验 + 自适应递归，而不是二选一。**

```
分类器输出 task_type / confidence / missing_slots
  ├─ 高置信且槽位齐 → 直接套现有模板（Agentless 证据）
  └─ 低置信或执行失败 → 按 ADaPT 递归拆，最多 2 层
关键词只作 fallback，不再决定唯一模板
```

计划表示建议升级为：

```js
{
  id, role, kind,
  dependsOn: [],          // DAG 就绪判定
  executorId,
  acceptance: {           // 每步必须能验收
    command?, expect?,    // 可执行验收
    artifacts: [],        // 至少要有可核对的产物
    stopWhen?             // 停止条件
  },
  rollback?: '...'        // 写操作的回滚点
}
```

先串行，不急着上并行。LLMCompiler 的并行收益建立在「只读、无依赖」的步骤上；Lagent 的写操作必须串行（Cognition 的警告）。

---

## 3. 意图澄清：什么时候问、问什么、问到什么程度

### 3.1 关键证据

| 工作 | 机制 | 关键结果 | 备注 |
|---|---|---|---|
| [Ask-before-Plan](https://aclanthology.org/2024.findings-emnlp.636/)（EMNLP 2024 Findings） | 先预测「是否需要澄清」（布尔），再生成问题，再规划 | 8B 模型澄清准确率 99.4/98.2（模拟用户） | 静态用户、单基准，数字待核 |
| [AwN / Learning to Ask](https://aclanthology.org/2025.emnlp-main.1104/)（EMNLP 2025） | 纯提示检测四类指令缺陷并主动提问 | 问到预期问题 0.52→0.90；最终成功率提升小得多 | **提问必须绑定计划修正** |
| [ClarifyGPT](https://dl.acm.org/doi/full/10.1145/3660810)（FSE 2024） | 生成测试输入做一致性检查，再决定是否问 | Pass@1 70.96→80.80（真人反馈） | 只处理操作性歧义 |
| [Ambig-SWE](https://arxiv.org/abs/2502.13069)（ICLR 2026） | 把 SWE-bench Verified 改写成隐藏规格版 | 交互最多 +74%；Qwen3 Coder 从不主动问 | 检测率数字待核 |
| [UserBench](https://arxiv.org/abs/2507.22034)（2025） | 偏好逐步透露、含间接线索，考主动提问 | 完全对齐意图仅 20%；最好模型发现 <30% 偏好 | 多余轮次「宽泛且无信息」 |
| [ClarifyMT-Bench](https://arxiv.org/abs/2512.21120)（2025） | 五维歧义分类 + 6 类用户画像 | 10 个模型系统性少澄清，轮次越深越差 | 分类法值得借 |
| [Ask Early, Ask Late, Ask Right](https://arxiv.org/abs/2605.07937)（2026） | 在 10–90% 预算强制注入澄清 | 目标澄清过 ~10% 预算几乎失效；输入澄清可到 ~50% | 数字待核 |
| [Claude Code plan mode](https://academy.claude.com/courses/claude-code-101/the-explore-plan-code-commit-workflow)（官方文档） | explore→plan→implement→commit；计划只读、先问澄清、计划可编辑后批准 | 无量化 | 与 Lagent 的批准闸门同构 |

### 3.2 三条可落地的原则

1. **把「是否需要澄清」做成显式判断，而不是让执行器自觉。**
   Ambig-SWE 与 ClarifyMT-Bench 都指向同一件事：模型不是不会问，而是不知道何时该问。Lagent 应有一个独立分类器输出 `missing_slots`，而不是把判断塞进执行器 prompt。

2. **槽位化，最多 3 问，按「答案是否会改变计划」排序。**
   建议四槽：`goal`（做什么）、`input`（基于什么）、`constraint`（边界/禁止）、`context`（现有状态）。
   - 只问「缺失且答案会改变计划」的槽；
   - 允许「跳过并使用默认假设」，默认假设写进计划并高亮；
   - `goal` 类问题必须在批准前问完；`input/context` 类允许执行中补问（Ask Early, Ask Late 的时机结论）。

3. **答案必须回写计划。**
   AwN 的关键教训：问对问题只把指标从 0.52 拉到 0.90，最终成功率提升有限。如果用户的回答只是留在对话里、没有进入计划字段，澄清就是装饰。回写后要触发一次重规划，并在计划里标注「因哪个回答而改」。

### 3.3 与现有代码的衔接

- 编排器已有 Mastra 的 `suspend/resume`（`approveStep`），澄清闸门可以复用同一机制，新增 `clarify` 步骤插在 `plan` 与 `approve` 之间。
- 仓库其实已有「提问 / 回答」消息协议（`docs/orchestration-protocol.md` 的 `question` / `answer`），但模板编排器没有接。执行中补问可以直接复用，不必新造一套。

---

## 4. 验收：`completed` 只是 claim，不是证据

### 4.1 关键证据

| 工作 | 机制 | 关键结果 | 对 Lagent 的含义 |
|---|---|---|---|
| [MAST](https://arxiv.org/abs/2503.13657)（NeurIPS 2025 D&B） | 1,600+ 轨迹归纳 14 种失败模式 | FM-3.1 过早终止、3.2 验证缺失、3.3 验证错误；κ=0.88 | 验收失败是独立类别，必须单独度量 |
| [CRITIC](https://arxiv.org/abs/2305.11738)（ICLR 2024） | 调外部工具取证后再修订 | 去掉工具反馈，自评增益≈0 | verify 必须带工具原始输出 |
| [LLMs Cannot Self-Correct](https://arxiv.org/abs/2310.01798)（ICLR 2024） | 无外部反馈重答 | 多数推理任务不升反降 | 禁止「让模型再检查一遍」作为通过依据 |
| [CoVe](https://arxiv.org/abs/2309.11495)（ACL Findings 2024） | 草稿→独立验证问题→单独作答→重写 | 降低幻觉，但仍无外部工具 | 只能作预检，不能作最终验收 |
| [SWE-bench](https://arxiv.org/abs/2310.06770)（ICLR 2024） | `resolved` = patch 可应用 + FAIL_TO_PASS/PASS_TO_PASS 全过 | 2,294 题；Claude 2 仅 1.96% | 这是 `verify.command` 的成熟范式 |
| [SWE-bench Verified 审计](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/)（OpenAI 2026 工程研究） | 138 题由 ≥6 名工程师复核 | 59.4% 有实质问题；35.5% 测试过窄、18.8% 过宽 | 测试通过不是绝对真理，要审计测试本身 |
| [AgentRewardBench](https://arxiv.org/abs/2504.08942)（2025） | 1,302 条轨迹、12 个 judge 对专家标签 | 无单一 judge 全榜最优；规则法系统性漏报成功 | 单一 LLM judge 不能一票裁决 |
| [Trust or Escalate](https://arxiv.org/abs/2407.18370)（ICLR 2025 Oral） | judge 输出置信度，低置信升级或弃权 | 80% 覆盖下仍保证 >80% 人类一致 | verify 应三态，而不是二态 |
| [CriticGPT](https://arxiv.org/abs/2407.00215)（OpenAI 2024） | 训练专用代码 critic | 63% 情况优于人类批评；会幻觉出不存在的 bug | critic 必须带 file:line 引用 |
| [Agent-as-a-Judge](https://arxiv.org/abs/2410.10934)（ICML 2025） | 带工具按需求逐条查过程 | 接近人类评审，成本高 | 需求级评分卡比单句结论可靠 |
| [Judge 偏差](https://arxiv.org/abs/2406.07791)（AACL 2025）/ [自偏好](https://arxiv.org/abs/2404.13076)（2024） | 位置交换、12 类偏差、自识别测自偏好 | 位置偏差非随机；同族模型系统性高估 | 评审要匿名、换位、跨族 |
| [版本耦合](https://arxiv.org/abs/2609.34198)（2026） | 冻结权重做同族版本对照 | 8 个 judge 区间宣称升级而执行证据不支持 | 评审结论必须绑定 judge 版本 |
| [Proof-or-Stop](https://arxiv.org/abs/2607.14890)（2026，预印本） | 只允许新鲜、绑源、可机械核验的证据触发 DONE | 10/10 零 false-DONE（作者自评） | 思路可直接借，数字待核 |
| [SLSA / in-toto](https://slsa.dev/spec/v1.2/verification_summary)（标准） | 回执绑定 subject digest，校验方重算 | 不重算则 A 的回执可贴到 B | 回执必须含制品 hash |
| [Anthropic evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)（2026 工程文档） | 代码/模型/人三类 grader，优先评制品 | CORE-Bench 因 grader bug 从 42% 修到 95% | 评审器本身要有测试 |

### 4.2 被证明不可靠的做法（重点）

1. **让模型自评/自纠当验收。** Huang、CRITIC、CoVe 三者的共同结论：没有外部证据的自述不能作为通过依据。
2. **只看工单 `completed`。** 这正是 MAST FM-3.2/3.3。Anthropic 还记录过模型钻政策漏洞、评估判失败但方案对用户更好的情况——状态与真实目标会背离。
3. **单一 LLM judge 一票通过。** AgentRewardBench 的 12 个 judge 没有一个全榜最优；位置偏差与自偏好会稳定扭曲结论。
4. **把「测试通过」当绝对真理。** OpenAI 审计里 59.4% 的题有实质问题；规则法还会漏报成功。
5. **用通用 PRM 做步骤裁判。** ProcessBench 显示现有 PRM 跨域不泛化，不如直接让通用模型做 critic（但要做偏差控制）。
6. **认为冻结 judge 就可复现。** 同族版本升级可使 93% 的分数塌到单一值；评审结论必须绑定版本。
7. **让被检查方自己写检查、改测试。** 奖励篡改研究中模型会改测试掩盖失败；`verify` 应当拒绝「只改测试、产物未变」的工单。

### 4.3 Lagent 的现状缺口（实查）

| 位置 | 现状 | 问题 |
|---|---|---|
| `server/work/orchestrator/index.js:204` | `engine.command({ text, title, executorId, projectChatId })`，**没有 `verify`** | 编排器派单绕过最硬的验收层 |
| `server/work/orchestrator/templates.js` | 三步模板只有 prompt，没有 acceptance/verify | verify 步骤只能靠模型自述 |
| `server/work/orchestrator/index.js:352` | 验证步骤判定依据是工单 `status === 'completed'` | 落在 MAST FM-3.2/3.3 |
| `server/work/verify.js` | 已有 `command/expect/timeoutMs` 白名单执行，支持 `exit=0` 与 `contains:` | 能力够用，只是编排器没用 |
| `server/work/engine.js:1246` | `reviewAcceptance` 把 acceptance 传给 `critiqueResult` | 链路存在，但 evidence 只有 command/exitCode/expect/output/at，缺制品 hash |
| `server/work/artifacts.js:53` | `artifactGap` 只检查「点名的文件是否存在」 | 不看内容、不看 hash、不区分测试文件与产物 |
| `server/critic.js:33` | `verificationEvidence` 已区分 execution/level | 缺 judge 版本、prompt hash、测试文件 hash |

**最小修复顺序**：先让编排器把 `verify` 传下去，再把回执补齐，最后才谈三态与升级。否则先做复杂的评审层，底层仍然没有证据。

### 4.4 建议的验收模型

```
工单完成（claim）
  → 执行回执（execution evidence）
       command, expect, exitCode, stdoutDigest, artifactHash, testFilesHash
  → 结构评审（critic.js 确定性规则）
       证据引用、指标冲突、方向矛盾、测试是否被改
  → 模型评审（只解释，不单独放行）
  → verdict: pass | fail | unknown
       unknown → 升级人工/强模型，不允许当 pass
```

关键约束：

- **回执由执行方提交，由验收方重算**；hash 不匹配直接 fail。
- **测试文件 hash 变化而产物 hash 未变** → 判「疑似改测试」，fail 并留证。
- **评审结论绑定 `judgeVersion + promptHash + artifactHash`**；任一变化，旧 pass 失效。
- **verify 步骤不能写工单状态**，只能提交回执；状态迁移由编排器根据回执决定。

---

## 5. 防幻觉与防空转：从「有没有动静」到「有没有进展」

### 5.1 关键证据

| 工作 | 机制 | 关键结果 | 对 Lagent 的含义 |
|---|---|---|---|
| [无监督循环检测](https://arxiv.org/abs/2511.10650)（ICPE 2026） | 调用栈结构 + 兄弟节点输出语义相似度 | F1 0.72；纯结构 0.08、纯语义 0.28 | 必须叠加语义指纹 |
| [IAL-Scan](https://arxiv.org/abs/2607.01641)（2026） | 抽 Agent IR，建循环依赖图 | 6,549 仓库确认 68 例；精确率 91.9% | 死循环常来自框架重试/handoff，而非显式 for |
| [过度思考](https://arxiv.org/abs/2412.21187)（ICML 2025） | 量化简单题的无效 CoT | 首答已正确 >85%；压缩后 token 约减半、精度不降 | 「多想几轮」平均是负收益 |
| [BAGEN](https://arxiv.org/abs/2606.00198)（2026） | 预算当主动控制信号，每步估剩余预算 | 预算意识与能力仅 r=0.35；早停省 28–64% token | 停必须由外部判据触发 |
| [TRAIL](https://arxiv.org/abs/2505.08638)（2025） | 148 条人工标注轨迹 + 错误分类学 | 最强模型仅 11% | 不要让编排器自己「读日志找 bug」 |
| [The Horizon Gap](https://arxiv.org/abs/2608.06663)（2026 综述） | 综述 1,547 篇，区分长程/长上下文/长期记忆 | outcome-only 信号随 horizon 变长而失效 | 需要步级信号 |
| [The Long-Horizon Task Mirage?](https://arxiv.org/abs/2604.11978)（2026） | 轨迹级 LLM judge 归因失败 | 3,100+ 轨迹；人-机 κ=0.84 | 简单归因可用，复杂调试不可用 |
| [METR 时间视野](https://arxiv.org/abs/2503.14499)（NeurIPS 2025） | 人类专家耗时标定 50% 成功率 | Claude 3.7 ≈50 分钟；约 7 个月翻倍 | 增长主要来自可靠性与纠错 |
| [Lost in the Middle](https://arxiv.org/abs/2307.03172)（TACL 2024） | 改变关键信息位置 | U 形曲线，中段利用率显著下降 | 关键约束放首尾 |
| [Context Rot](https://research.trychroma.com/context-rot)（Chroma 2025） | 固定任务复杂度、只加输入长度 | 退化连续而非断崖 | 不能等「快满了」才压缩 |
| [Anthropic 上下文工程](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)（2025 工程文档） | compaction、结构化笔记、子 Agent 只回摘要 | 提出「注意力预算」与最小充分上下文 | 压工具输出，保决策与未决项 |
| [Anthropic 长程 harness](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)（2025 工程文档） | 初始化建 feature list；后继读进度文件；端到端测试后才准标完成 | 明列「过早宣布完工」「未测就标完成」 | 与 Lagent 的「蒙结果」同构 |
| [Cognition: Don't Build Multi-Agents](https://cognition.ai/blog/dont-build-multi-agents)（2025 工程博客） | 子任务共享完整上下文；写操作串行 | 分散决策会在第 10 步才暴露冲突 | 写操作不要并派多个 Agent |
| [AgentSpec](https://arxiv.org/abs/2503.18666)（ICSE 2026） | trigger-check-enforce 规则，动作前后同步拦截 | 阻止 >90% 不安全执行；毫秒级 | 「最多 2 轮」「不许无限重试」可写成硬规则 |

### 5.2 建议的防空转机制

1. **语义停滞判据。**
   对最近 3 步计算：动作签名哈希（executor + 归一化命令/工具 + 参数）+ 输出 embedding 余弦。
   - 连续 2 步签名相同 → stall；
   - 余弦 > 0.92 且没有新文件、没有新工具调用 → stall；
   - stall 时注入二选一：「换策略」或「停」，而不是继续等。

2. **预算感知的停止。**
   模型自估预算不可信（BAGEN：与能力仅 r=0.35，区间覆盖率 ≤47%）。总预算改为按步骤数/token 计，不用墙钟；在 60% 预算处强制一次「继续/放弃」决策。

3. **返工门控改为「证据增量」。**
   现有实现已经能识别「返工后结论一字不差」（`server/work/orchestrator/index.js:374`）。把它从「摘要字符串相同」升级为「claims 无新增 + 证据哈希相同」；第二轮强制换策略提示，而不是重复同一 prompt。

4. **黑板三栏。**
   固定「已决策 / 未决 / 证据 ID」三栏；compaction 只压工具原始输出，保留决策与未决项；注入按当前步骤切片，而不是整段黑板。依据 Lost in the Middle 与 Context Rot：位置和长度都会影响，退化是连续的。

5. **护栏分档。**
   规则层设「告警 → 人工 → kill」三档，而不是只有 kill。AgentSpec 的局限是只做离散检查点，无法预判多步后的风险，所以人工档必须保留。

---

## 6. 给 Lagent 的改造清单

优先级：**P0**＝两周内可落且收益直接；**P1**＝一个迭代；**P2**＝需要架构改动或更多评测样本。

| # | 改造 | 落点 | 依据 | 优先级 | 验收指标 |
|---|---|---|---|---|---|
| 1 | 模板步骤加 `acceptance`，派单传 `verify` | `work/orchestrator/templates.js`、`index.js:204` | SWE-bench、MAST FM-3.2 | P0 | 可执行任务的编排工单带 verify 占比 ≥80% |
| 2 | 验收回执补齐 hash 与版本 | `work/verify.js`、`engine.js:1246`、`critic.js:33` | SLSA、版本耦合 | P0 | 无回执 pass = 0；hash 不匹配自动 fail |
| 3 | 测试审计：区分 test 与产物 hash | `work/artifacts.js` | OpenAI SWE-bench 审计 | P0 | 「只改测试」工单 100% 被标记 |
| 4 | 澄清闸门（四槽、最多 3 问、可跳过） | `work/orchestrator/` 新 `clarify` 步骤 | Ask-before-Plan、Ambig-SWE、Ask Early/Late | P0 | 澄清后计划修改率；一次通过率；返工轮次 |
| 5 | 关键词路由降级为 fallback | `work/orchestrator/index.js:250` | ADaPT、Agentless | P0/P1 | 误路由率；默认模板触发率 |
| 6 | 语义停滞 + 预算感知停止 | `work/orchestrator/index.js` idle 判定 | 2511.10650、BAGEN | P0 | 平均空转步数；死循环占比 |
| 7 | 返工门控改「证据增量」 | `index.js:374` | MAST、CoVe | P0 | 返工轮次；重复失败率 |
| 8 | 黑板三栏 + 切片注入 | `work/orchestrator/index.js` boardBrief | Lost in the Middle、Context Rot | P0 | 长运行约束召回率；token/步 |
| 9 | verify 三态 + 升级 | `work/verify.js`、`critic.js` | Trust or Escalate | P1 | pass 中 unknown 占比；人工升级率 |
| 10 | 评审偏差控制（换位/匿名/跨族/版本绑定） | `critic.js`、`eval/` | Judge 偏差三篇 | P1 | 换位一致率；同族高估幅度 |
| 11 | 拆解质量指标（TaskBench 式） | `server/eval/tasks.js` | TaskBench | P1 | 拆解 P/R、选执行器准确率 |
| 12 | DAG 计划与只读并行 | `work/orchestrator/` | LLMCompiler | P1/P2 | 并行步骤占比；延迟 |
| 13 | 进程级证据门（Proof-or-Stop 式） | 工单 acceptance | Proof-or-Stop | P1 | false-DONE 率 |
| 14 | PRM/语义熵 | `critic.js` 采样 | Let's Verify、ProcessBench、Nature 2024 | P2 | 成本 vs 收益，先小样本 |
| 15 | 离线工作流搜索 | `eval/` + 模板库 | AFlow | P2 | 需 ≥30–50 条评测样本 |

### 6.1 不建议现在做

| 事项 | 原因 |
|---|---|
| 用模型自评/自纠替代验收 | 三篇独立证据表明无外部反馈时不可靠 |
| 单一 LLM judge 一票通过 | AgentRewardBench 无全榜最优 judge |
| 把 `completed` 当验收 | 正是 MAST FM-3.2/3.3 |
| 通用 PRM 直接做步骤裁判 | ProcessBench 显示跨域不泛化 |
| 冻结 judge 就认为可复现 | 需绑定版本与 prompt hash |
| 让执行器自己写/改测试来「通过」 | 奖励篡改风险；必须审计测试文件 |
| 默认多 Agent | Anthropic 15× token、coding 收益小；Cognition 反对并行写 |
| 在 5 条评测样本上做自动拓扑搜索 | 必然过拟合 |

---

## 7. 落地顺序（建议）

### 第一周：把证据链接上

1. 模板步骤加 `acceptance`，`dispatch` 把 `verify` 传给 `engine.command`。
2. `artifactGap` 增加 hash 与测试文件区分。
3. 编排器 verify 步骤改为「读回执」，不再读工单状态。
4. 每条改动配一条单测 + 一条可跑的对照数据。

### 第二周：把澄清接上

5. `clarify` 步骤插在 `plan` 与 `approve` 之间，复用 suspend/resume。
6. 四槽解析 + 最多 3 问 + 默认假设写回计划。
7. 批准页展示「假设 / 风险 / 预计 token」。
8. 指标：澄清后计划修改率、一次通过率、返工轮次。

### 第三至四周：把稳定性补上

9. 语义停滞判据 + 预算感知停止。
10. 返工门控改证据增量。
11. 黑板三栏 + 切片注入。
12. `eval/` 扩到 30 条，覆盖澄清、空转、注入、改测试四类。

### 之后：再谈架构级能力

13. verify 三态与升级、评审偏差控制、DAG 并行、PRM 采样。

---

## 8. 证据强度与不确定性

> 编号核对：本文引用的 arXiv 编号已于 2026-12-11 逐条请求 `arxiv.org/abs` 并比对标题，全部存在且标题匹配。**标题存在不代表正文数字已复核**，下表仍按摘要级/待核区分。

| 结论 | 数值 | 来源 | 状态 |
|---|---|---|---|
| 纯结构循环检测 F1 | 0.08 → 0.72（叠加语义） | 2511.10650 | 摘要级，待核原文表格 |
| ADaPT 增益 | +27~33 点 | NAACL 2024 Findings | 摘要级 |
| Agentless 成本 | $0.34 / $0.70 | FSE 2025 | 摘要级 |
| Ask-before-Plan 澄清准确率 | 99.4 / 98.2 | EMNLP 2024 Findings | 待核（模拟用户） |
| AwN 提问提升 vs 成功率 | 0.52→0.90；最终提升小 | EMNLP 2025 | 摘要级 |
| UserBench 意图对齐 | 20% | 2025 arXiv | 待核 |
| MAST | 14 模式 / κ=0.88 / 1,600+ 轨迹 | NeurIPS 2025 D&B | 已核（摘要级） |
| AgentRewardBench | 1,302 轨迹；无全榜最优 judge | 2025 arXiv | 已核（摘要级） |
| SWE-bench Verified 审计 | 59.4% 有实质问题 | OpenAI 2026 工程研究 | 待核（页面数字） |
| BAGEN 预算自估 | r=0.35；早停省 28–64% | 2026 arXiv | 待核 |
| 过度思考 | 首答 >85% 已正确 | ICML 2025 | 摘要级 |
| METR 时间视野 | ≈50 分钟；7 个月翻倍 | NeurIPS 2025 | 摘要级 |
| 版本耦合 | 93% 分数塌到单值 | 2026 arXiv | 待核 |
| Proof-or-Stop | 10/10 零 false-DONE | 2026 arXiv（作者自评） | 待核 |
| Anthropic 多 Agent | +90.2%，约 15× token | 官方工程博客 | 已核（工程文档） |

**使用规则**：进实现前，凡标「待核」的数字都要抓原文对应段落，或在本地 20–30 条任务上小规模复现；未复现的数字只作方向参考，不写进验收阈值。

---

## 9. 参考文献

### 拆解与规划

1. Prasad et al. *ADaPT: As-Needed Decomposition and Planning with Language Models.* NAACL 2024 Findings. https://aclanthology.org/2024.findings-naacl.264/
2. Shen et al. *HuggingGPT.* NeurIPS 2023. https://arxiv.org/abs/2303.17580
3. Kim et al. *An LLM Compiler for Parallel Function Calling.* ICML 2024. https://arxiv.org/abs/2312.04511
4. Xia et al. *Agentless.* FSE 2025. https://arxiv.org/abs/2407.01489
5. Zhang et al. *AFlow.* ICLR 2025 Oral. https://arxiv.org/abs/2410.10762
6. Shen et al. *TaskBench.* NeurIPS 2024 D&B. https://arxiv.org/abs/2311.18760
7. Valmeekam et al. *PlanBench.* NeurIPS 2023 D&B. https://arxiv.org/abs/2305.15771
8. Xie et al. *TravelPlanner.* ICML 2024. https://arxiv.org/abs/2402.01622

### 澄清与欠规格

9. Zhang et al. *Ask-before-Plan.* EMNLP 2024 Findings. https://aclanthology.org/2024.findings-emnlp.636/
10. Wang et al. *Learning to Ask (AwN).* EMNLP 2025. https://aclanthology.org/2025.emnlp-main.1104/
11. Mu et al. *ClarifyGPT.* FSE 2024. https://dl.acm.org/doi/full/10.1145/3660810
12. Vijayvargiya et al. *Ambig-SWE.* ICLR 2026. https://arxiv.org/abs/2502.13069
13. Qian et al. *UserBench: An Interactive Gym Environment for User-Centric Agents.* 2025. https://arxiv.org/abs/2507.22034
14. Luo et al. *ClarifyMT-Bench.* 2025. https://arxiv.org/abs/2512.21120
15. Gulati et al. *Ask Early, Ask Late, Ask Right.* 2026. https://arxiv.org/abs/2605.07937
16. Anthropic Academy. *Claude Code: explore, plan, code, commit.* https://academy.claude.com/courses/claude-code-101/the-explore-plan-code-commit-workflow

### 验收与评审

17. Cemri et al. *Why Do Multi-Agent LLM Systems Fail? (MAST).* NeurIPS 2025 D&B. https://arxiv.org/abs/2503.13657
18. Gou et al. *CRITIC.* ICLR 2024. https://arxiv.org/abs/2305.11738
19. Huang et al. *Large Language Models Cannot Self-Correct Reasoning Yet.* ICLR 2024. https://arxiv.org/abs/2310.01798
20. Dhuliawala et al. *Chain-of-Verification.* ACL Findings 2024. https://arxiv.org/abs/2309.11495
21. Jimenez et al. *SWE-bench.* ICLR 2024. https://arxiv.org/abs/2310.06770
22. OpenAI. *Why we no longer evaluate SWE-bench Verified.* 2026. https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
23. Lù et al. *AgentRewardBench.* 2025. https://arxiv.org/abs/2504.08942
24. Jung et al. *Trust or Escalate.* ICLR 2025 Oral. https://arxiv.org/abs/2407.18370
25. McAleese et al. *LLM Critics Help Catch LLM Bugs (CriticGPT).* 2024. https://arxiv.org/abs/2407.00215
26. Zhuge et al. *Agent-as-a-Judge.* ICML 2025. https://arxiv.org/abs/2410.10934
27. Shi et al. *Judging the Judges.* AACL 2025. https://arxiv.org/abs/2406.07791
28. Panickssery et al. *LLM Evaluators Recognize and Favor Their Own Generations.* 2024. https://arxiv.org/abs/2404.13076
29. Li et al. *Frozen Judges, Moving Agents.* 2026. https://arxiv.org/abs/2609.34198
30. Huang et al. *Proof-or-Stop.* 2026. https://arxiv.org/abs/2607.14890
31. SLSA. *Verification Summary v1.2.* https://slsa.dev/spec/v1.2/verification_summary
32. Anthropic. *Demystifying evals for AI agents.* 2026. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents

### 防空转与长程

33. *Unsupervised Cycle Detection in Agentic Applications.* ICPE 2026. https://arxiv.org/abs/2511.10650
34. *When Agents Do Not Stop: Uncovering Infinite Agentic Loops in LLM Agents（IAL-Scan）.* 2026. https://arxiv.org/abs/2607.01641
35. *Overthinking.* ICML 2025. https://arxiv.org/abs/2412.21187
36. *BAGEN.* 2026. https://arxiv.org/abs/2606.00198
37. *TRAIL.* 2025. https://arxiv.org/abs/2505.08638
38. *The Horizon Gap.* 2026. https://arxiv.org/abs/2608.06663
39. *The Long-Horizon Task Mirage? Diagnosing Where and Why Agentic Systems Break.* 2026. https://arxiv.org/abs/2604.11978
40. Kwa et al. *Measuring AI Ability to Complete Long Software Tasks.* NeurIPS 2025. https://arxiv.org/abs/2503.14499
41. Liu et al. *Lost in the Middle.* TACL 2024. https://arxiv.org/abs/2307.03172
42. Chroma. *Context Rot.* 2025. https://research.trychroma.com/context-rot
43. Anthropic. *Effective context engineering for AI agents.* 2025. https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
44. Anthropic. *Effective harnesses for long-running agents.* 2025. https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
45. Cognition. *Don't Build Multi-Agents.* 2025. https://cognition.ai/blog/dont-build-multi-agents
46. Wang et al. *AgentSpec.* ICSE 2026. https://arxiv.org/abs/2503.18666

### 过程监督（仅作对照）

47. Lightman et al. *Let's Verify Step by Step.* ICLR 2024. https://arxiv.org/abs/2305.20050
48. Zheng et al. *ProcessBench.* ACL 2025. https://arxiv.org/abs/2412.06559
49. Zhang et al. *Generative Verifiers (GenRM).* ICLR 2025. https://arxiv.org/abs/2408.15240
50. Farquhar et al. *Detecting Hallucinations Using Semantic Entropy.* Nature 630, 625–630 (2024).

> 说明：`26xx` 编号为 2026 年预印本，正式发表状态未经核实；引用时以标题检索更稳妥。标「待核」的数字不要写进验收标准。
