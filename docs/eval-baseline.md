# 公开评测基线与发布门禁

公开基线随 `server/work/eval-baseline.js` 提供，可通过 `LAGENT_EVAL_BASELINE=1` 开启 HTTP 接口，或直接运行脚本：

```powershell
# 查看 40 条任务（编码 / 文档 / 表格 / 检索）
node scripts/eval-baseline.mjs

# 用真实运行结果生成三模式同预算对照表（Markdown）
node scripts/eval-baseline.mjs --runs runs.json --out docs/eval-baseline-report.md
```

## 任务集

- 共 40 条真实工作任务：`code`、`docs`、`sheet`、`retrieval` 各 10 条。
- 每条任务包含 `id`、`category`、`title`、`prompt`、`acceptance`（可验证验收标准）与默认预算
  `{ maxTokens: 60000, maxUsd: 0.6, maxCalls: 12 }`。
- 任务集只定义题目、验收标准与预算协议，**不内置任何虚构的模型跑分**；基线结果必须由实际运行产生并附运行环境说明。

## 对照协议

三种模式在同一批任务、同一预算下比较：

| 模式 | 说明 |
| --- | --- |
| `single` | 单 Agent 直接完成 |
| `relay` | 接力/交接单个执行器 |
| `multi` | 多 Agent 协作 |

每条运行记录（`runs.json` 数组元素）：

```json
{
  "mode": "single",
  "taskId": "code-01",
  "passed": true,
  "firstPass": true,
  "tokens": 4200,
  "cost": 0.03,
  "humanInterventions": 0,
  "reworkRounds": 0,
  "budget": { "maxTokens": 60000, "maxUsd": 0.6, "maxCalls": 12 }
}
```

对照表列：成功率、一次验收通过率、平均 Token/任务、平均成本/任务、人工介入次数、返工轮数。
同一任务在不同模式下预算不一致时，服务端返回 400 `EVAL_BASELINE_BUDGET_MISMATCH`；超出预算 token 上限返回 400 `EVAL_BASELINE_OVER_BUDGET`。

## 新能力不变量

`CAPABILITY_INVARIANTS` 为每项新能力登记了开关、专项测试文件与不变量，包括：
注意力收件箱、成本闸门、领域专家包、记忆底座、沙箱与节点能力、移动离线队列、评测基线本身。
`POST /api/work/eval-baseline/release-gate` 与 `npm run gate:release` 会检查专项测试文件存在、信任文件齐全以及发布检查项。

## 发布门禁

- 仓库静态检查（`npm run gate:release`）：任务集 30–100 条、每条新能力有不变量测试/评测文件、`LICENSE`、`SECURITY.md`、`README.en.md`、README CI 徽章、签名说明文档。
- 完整发布门禁（`POST /api/work/eval-baseline/release-gate`）：额外要求 `typecheck`、`architecture`、`tests`、`evalCriteria`、`evalGolden`、`baseline`、`codeSigning` 全部为 `true`，且无未签名产物。任何阻塞项都会返回在 `blockers` 中。
