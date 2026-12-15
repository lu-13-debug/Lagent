# 评测体系验证（2.2）

> 日期：2026-12-07；2026-12-15 补充 Phase 4 团队自动拆解与 30 条真实团队对照及回归归因、Phase 5 报告面板与 Phase 6 criteria 锁 / 每周 workflow 本地校验。覆盖确定性黄金集、真实模型任务、同模型 A/B、团队协作与 mini-swe-agent 对照。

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

# 2026-12-15：全部 30 条任务也可用 --team 自动拆成「主执行 + 另一执行器复核」
node scripts/eval-live.mjs --executor claude-code --team --teammate opencode --out team-30.json

# 评测任务与 criteria 锁（CI 也会跑）
npm run eval:criteria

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

- 运行页新增「评测结果」面板，读取 `<LAGENT_DATA_DIR>/evals/*.json`，展示模式、通过率、五类分类通过率、同模式上一份报告的回归/改善项、token、成本与失败任务，可展开逐条明细；面板独立于实时任务状态。
- `npm run eval:live` 默认保存报告；`npm run eval:golden -- --save` 可保存确定性报告。
- `.github/workflows/ci.yml` 在 push / PR 时跑 `npm run check:changed`、`npm run eval:criteria` 与 `npm run eval:golden`，任一步失败会让 CI 变红。
- `.github/workflows/eval-weekly.yml` 每周一 03:00 UTC 跑真实模型单 Agent vs relay A/B 并上传报告 artifact（90 天）；缺少 `ANTHROPIC_API_KEY` 或 runner 未安装 `claude` CLI 时明确跳过，不生成占位报告。2026-12-15 本地校验发现并修复两处问题：`eval-live.mjs` 有未通过任务时退出码为 1 会中断后续步骤（现保留非空报告、输出 warning 并继续），以及 A/B 回归退出 1 时原上传步骤会被跳过（现 artifact 步骤使用 `!cancelled()` 条件保留报告）。新增 `server/eval/weekly-workflow.test.js`，并用本地假 `node`/`claude` 模拟 workflow shell：缺凭据/缺 CLI 均 `ready=false` 且无报告文件；有凭据只验证参数拼装与回归退出码。**不是 GitHub Actions 实际运行**；截至 2026-12-15 尚未在具备凭据的 runner 上实跑，Phase 6 复选框保持未勾。
- 2026-12-15 起 `server/eval/criteria-lock.json` 锁定 60 条任务的 criteria / 目标 / 判分 / 动作哈希；改任务判分或目标时必须同步改 criteria，再运行 `npm run eval:criteria -- --update` 登记，否则拒绝更新。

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

## 30 条真实任务团队 A/B（2026-12-15）

环境：Windows 11 + Git Bash；本机 `claude` CLI `2.1.347 (Claude Code)`（`claude auth status` 为已登录 `oauth_token`）与 `opencode` CLI `1.19.5`（有本机登录凭据）；`ANTHROPIC_API_KEY` 未设置，未打印任何令牌。显式使用订阅/本机登录额度，USD 记为 0，tokens 用于成本比较。

命令：

```bash
# 先 smoke 1 条
node scripts/eval-live.mjs --executor claude-code --team --teammate opencode \
  --task live-docs-readme --no-save --out .tmp-eval-team-smoke.json

# 全量 30 条（--no-save 只写到 reports 目录）
node scripts/eval-live.mjs --executor claude-code --team --teammate opencode \
  --out .planning/2026-12-06-eval-system/reports/eval-team-30.json --no-save

# 与单 Agent 30 条对照
node scripts/eval-ab.mjs \
  .planning/2026-12-06-eval-system/reports/eval-claude-30.json \
  .planning/2026-12-06-eval-system/reports/eval-team-30.json \
  --json > .planning/2026-12-06-eval-system/reports/eval-team-ab-30.json
```

结果：

```text
smoke：live-docs-readme PASS · 32491ms · 35024 tokens

单 Agent（claude-code，A）：29/30 · passRate 0.967 · 822,359 tokens · 644,466ms
  docs 6/6 · tables 6/6 · slides 5/6 · code 6/6 · approval 6/6

团队（claude-code + opencode，B）：28/30 · passRate 0.933 · 1,069,944 tokens · 1,167,252ms
  docs 6/6 · tables 6/6 · slides 4/6 · code 6/6 · approval 6/6

A/B：passRate -0.034 · improved 0 · regressed 1
B/A：tokens 1.30× · duration 1.81×
只回归项：live-slides-title
两次都失败：live-slides-theme
```

结论：30 条轻量任务上自动拆成「主执行 + 另一执行器复核」没有质量收益，tokens 多 30%、耗时多 81%，且复核步骤使原先单 Agent 通过的 `live-slides-title` 失败。任务与 criteria 未改动；本次结果没有经过筛选。后续若要以团队协作证明收益，应设计需要真实并行分工、交付物更多的难任务。

### 回归归因（2026-12-15 补记）

- 已有报告证据：`live-slides-title`（团队 73,148ms / 39,327 tokens）与 `live-slides-theme`（团队 57,430ms / 43,932 tokens）两步均 `completed`、`error:null`，无 blocked/cancelled/failed/missing、无超时、无权限或预算错误；编排器完成了两步并执行最终判分。
- 单条复现（先确认 `claude` 已登录 `oauth_token/firstParty`、`opencode 1.19.5` 有本机凭据，均未打印令牌）：
  - `live-slides-title` 团队单条复跑：`PASS 1/1`，37,978ms，37,080 tokens，两步 completed。
  - `live-slides-theme` 团队单条复跑：第一次 `FAIL 0/1`（72,105ms，61,074 tokens，两步 completed）；保留现场目录的两次复跑均 `PASS 1/1`（63,110 / 63,492 tokens），产物满足判分条件。
- 结论：不是团队编排/relay 交接/产物路径/权限/预算的固定代码缺陷；同一命令与环境下通过/失败交替，结合两条任务的精确字面断言（`<h1>Quarterly Review</h1>` 正则、`<section class="slide"` 子串），归因为模型输出格式波动叠加任务判分严格性。失败记录未保存交付物正文，无法还原原始失败的具体字符差异。
- 处理：未修改任务定义、criteria、期望值或黄金集，未改判分或做代码修复；`npm run eval:criteria` 仍为 60 条一致。如要降低波动，需另行评审格式断言。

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
- 2026-12-15 的 30 条对照中，B 默认参数是 `maxTurns 12 / timeout 240s`，历史 A 报告是 `maxTurns 10 / timeout 150s`；两边跑的是同一套 30 条任务和判分，但参数与所用 CLI 版本不完全对齐，不能当作严格同模型实验。
- 当前 `--model` 不传时沿用 CLI 自己的默认模型；A/B 必须显式传同一个 `--model` 才能保证同模型。
- mini-swe 对照的模型与 Lagent 执行器默认模型不同，比较的是端到端评测链路，不是同模型成绩。
- 费用来自订阅额度时 USD 为 0，tokens 仍可用于比较成本。
