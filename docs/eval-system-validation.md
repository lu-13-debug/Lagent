# 评测体系验证（2.2）

> 日期：2026-12-07。覆盖确定性黄金集、真实模型任务、同模型 A/B、团队协作与 mini-swe-agent 对照。

## 命令

```bash
# 确定性黄金集：30 条，五类各 6 条，不调用模型
npm run eval:golden

# 真实模型任务：30 条，默认 Claude Code
npm run eval:live

# 先验证链路，不花钱
npm run eval:live:dry

# 单条 / 单分类
node scripts/eval-live.mjs --task live-code-fix
node scripts/eval-live.mjs --category code

# 同模型 A/B：A 单 Agent，B 两段式 relay
node scripts/eval-live.mjs --executor claude-code --out eval-a.json
node scripts/eval-live.mjs --executor claude-code --relay --out eval-b.json
node scripts/eval-ab.mjs eval-a.json eval-b.json

# 团队 A/B：单 Agent 一次写三个文件 vs 两个 Agent 分工
node scripts/eval-live.mjs --task live-release-package --out release-single.json
node scripts/eval-live.mjs --team --task live-release-package --out release-team.json
node scripts/eval-ab.mjs release-single.json release-team.json

# 落盘报告会出现在运行页「评测结果」面板
npm run eval:live
npm run eval:golden -- --save
```

## 任务集

确定性黄金集与真实模型任务各 30 条，都是文档 / 表格 / 幻灯片 / 代码 / 审批五类各 6 条。真实任务按分类：

| 分类 | 任务 |
|---|---|
| docs | README、CHANGELOG、CONTRIBUTING、LICENSE、API 说明、三件套发布包 |
| tables | 三行 CSV、库存、成绩、销售、员工三列、TSV 指标 |
| slides | 三页 HTML、开场与议程、四页收尾、议程列表、内联样式、要点总结 |
| code | sum、修复乘法、FizzBuzz、保序去重、单词计数、计数器类 |
| approval | 报告、签字确认、发布检查清单、决策记录、发布备忘录、风险缓解表 |

判分只看文件内容与验收状态，不看 Agent 自报；每个任务独立临时目录，跑完删除。代码与审批任务由 Lagent 侧执行 `node --test` 验收，真实 Agent 不能自行宣称通过。

## 运行页与 CI

- 运行页新增「评测结果」面板，读取 `<LAGENT_DATA_DIR>/evals/*.json`，展示模式、通过率、token、成本与失败任务，可展开逐条明细。
- `npm run eval:live` 默认保存报告；`npm run eval:golden -- --save` 可保存确定性报告。
- `.github/workflows/ci.yml` 在 push / PR 时跑 `npm run check:changed` 与 `npm run eval:golden`，黄金集失败会让 CI 变红。

## 2026-12-06 实测（7 条子集）

```text
claude-code 单 Agent：6/6 · 165186 tokens · 129955ms
claude-code relay：  6/6 · 300374 tokens · 202064ms
A/B：passRate +0 · tokens 1.82× · duration 1.55×
```

结论：这 6 条任务对单 Agent 已经饱和，多一段复核没有带来通过率提升，只增加成本。要比较真正的多 Agent 分工，需要能拆分交付物的任务。

## 团队 A/B（2026-12-07）

`live-release-package` 要求交付三个文件，团队模式由 `engine.plan` 编排：

1. `claude-code` 写 README.md
2. `opencode` 写 release.csv（与第 1 步并行）
3. `claude-code` 等前两步完成后写 pitch.html，并运行 `node --test package.test.mjs`

```text
单 Agent：1/1 · 29422 tokens · 32380ms
团队：   1/1 · 41607 tokens · 37685ms
A/B：passRate +0 · tokens 1.41× · duration 1.16×
```

结论：简单任务上团队模式没有质量收益，反而更贵；但并行分工、依赖等待、最终验收三条链路已经跑通。

## mini-swe-agent 对照（2026-12-07）

环境：Windows 11 + Git Bash；`mini-swe-agent 2.4.6` 装在 `.cache/miniswe-venv`（不提交仓库），使用 OpenAI 兼容端点，模型 `opencode-go/deepseek-v4.1-flash[1m]`。适配器显式用 Git Bash 执行命令，因为 mini 的提示词按 bash 语法写命令，而 Windows 默认的 `cmd.exe` 会让对照失真。

```bash
# 一次性准备（凭据只在本机进程内使用，不写入报告）
python -m venv .cache/miniswe-venv
.cache/miniswe-venv/Scripts/python -m pip install mini-swe-agent

# 跑 30 条
OPENAI_API_KEY=<key> npm run eval:miniswe -- \
  --model openai/opencode-go/deepseek-v4.1-flash[1m] \
  --api-base http://127.0.0.1:3425/v1 \
  --step-limit 12 --timeout-ms 150000
```

首轮结果：

```text
mini-swe-agent：29/30 · 82882 tokens · 0.020203 USD
  docs 6/6 · tables 6/6 · slides 6/6 · code 5/6 · approval 6/6

claude-code：   29/30 · 822359 tokens · 644466ms
  docs 6/6 · tables 6/6 · slides 5/6 · code 6/6 · approval 6/6

A/B：passRate +0 · tokens 0.10× · duration 1.22×
  mini 唯一失败 code-fix，Lagent 唯一失败 slides-theme
```

两边通过率相同，但失败的题目不同：mini 在 `live-code-fix` 上偶发验收失败（单条重跑通过），Lagent 在 `live-slides-theme` 上连续两次未满足严格的 `<section class="slide">` 断言。mini 的 token 只有 Lagent 的约十分之一，耗时反而多 22%，因为每步都要重新发完整上下文。失败原因与验收输出会写进记录的 `error` 字段；加 `--keep-failed` 可保留现场目录排查。

结论：在这 30 条轻量交付任务上，mini-swe-agent 与 Lagent 的 Claude Code 执行器通过率持平；mini 更省 token、更慢，Lagent 的团队编排、审批闸门与统一验收不在这次对照范围内。两边使用同一套 `expect` / `verify`，报告可直接用 `eval-ab` 对比。

## 边界

- relay 是两个独立 Agent 会话，不是 Lagent 团队协作的并行分工；team 才是 `engine.plan` 编排。
- team 使用 `claude-code + opencode`，两者模型不同；单 Agent 对照是 `claude-code`。
- 当前 `--model` 不传时沿用 CLI 自己的默认模型；A/B 必须显式传同一个 `--model` 才能保证同模型。
- mini-swe 对照的模型与 Lagent 执行器默认模型不同，比较的是端到端评测链路，不是同模型成绩。
- 费用来自订阅额度时 USD 为 0，tokens 仍可用于比较成本。
