import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 评测外化 + 公开基线 + 信任门禁（LAGENT_EVAL_BASELINE=1 默认关闭；关闭时写/比对/发布门禁 403）。
// 公开基准包含 40 条编码/文档/表格/检索任务与同预算对照协议；不内置任何虚构模型跑分。
export const EVAL_BASELINE_FLAG = 'LAGENT_EVAL_BASELINE';
export const EVAL_BASELINE_SCHEMA = 'lagent.eval-baseline/1';
export const BASELINE_MODES = Object.freeze(['single', 'relay', 'multi']);
export const BASELINE_CATEGORIES = Object.freeze(['code', 'docs', 'sheet', 'retrieval']);
export const BASELINE_BUDGET = Object.freeze({ maxTokens: 60000, maxUsd: 0.6, maxCalls: 12 });
export const evalBaselineEnabled = environment => String(environment?.[EVAL_BASELINE_FLAG] ?? '').trim() === '1';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const fail = (message, status = 400, code = 'EVAL_BASELINE_ERROR') => Object.assign(new Error(message), { status, code });
const task = (id, category, title, prompt, acceptance, budget = {}) => Object.freeze({
  id, category, title, prompt, acceptance: Object.freeze(acceptance), budget: Object.freeze({ ...BASELINE_BUDGET, ...budget })
});

export const EVAL_TASKS = Object.freeze([
  // 编码 10 条
  task('code-01', 'code', '修复日期边界导致的测试失败', '仓库里一个按天统计的函数在夏令时切换日少算 1 小时，运行现有测试复现并修复，保持已有接口不变。', ['修复后原有测试全部通过', '补充覆盖夏令时边界的回归测试', '只改与缺陷相关的文件']),
  task('code-02', 'code', '为分页接口补输入校验', '为列表分页参数 page/pageSize 增加边界校验和明确错误信息，pageSize 最大 100，非法输入返回 400。', ['非法参数返回 400 且错误信息面向用户', '新增单元测试覆盖 0、负数、超大值', '不影响已有正常分页结果']),
  task('code-03', 'code', '非 git 文件夹下路径归一化', '用户选择了一个普通文件夹（不是 git 仓库），修复跨平台反斜杠路径在匹配项目时失败的问题。', ['Windows 与 POSIX 路径都能匹配同一项目', '新增覆盖反斜杠与大小写差异的测试', '不引入新的依赖']),
  task('code-04', 'code', '修复重复提交产生重复记录', '前端重复点击保存按钮会创建两条相同记录，加入请求幂等键并补充服务端去重测试。', ['相同幂等键重复提交只产生一条记录', '服务端测试覆盖并发重复提交', '前端按钮在请求中禁用']),
  task('code-05', 'code', '为空状态补充可访问性', '列表页空数据时只有空白，补充空状态文案与 aria-live，并保证键盘可聚焦操作按钮。', ['空状态有清晰中文说明与下一步操作', '屏幕阅读器可感知状态变化', '不改变有数据时的布局']),
  task('code-06', 'code', '重构重复的存储读写逻辑', '把三个模块中重复的 JSON 读写与默认值合并逻辑提取为共享函数，不改变外部行为。', ['现有测试全部保持通过', '新增共享函数的边界测试', '单个源码文件不超过 1000 行']),
  task('code-07', 'code', '修复长轮询断线重连丢事件', '任务事件流断线后重连没有带上游标导致漏事件，修复重连参数并加测试。', ['重连请求携带上次事件序号', '服务端补发缺失事件', '新增断线重连回归测试']),
  task('code-08', 'code', '给导出 CSV 增加公式注入防护', '用户生成的表格导出 CSV 时，以 = + - @ 开头的单元格需要转义，避免在电子表格中当公式执行。', ['危险前缀单元格被安全转义', '普通文本与数字保持原样', '新增针对各类前缀的测试']),
  task('code-09', 'code', '修复异步任务取消后的资源泄漏', '取消正在执行的异步任务后，定时器与监听器仍然存活，修复清理逻辑并验证无泄漏。', ['取消后定时器与监听器全部释放', '重复取消不抛错', '新增测试验证清理行为']),
  task('code-10', 'code', '补全配置缺失时的降级提示', '当可选功能环境变量未开启时，页面仍显示入口但点击报错，改为隐藏入口或显示不可用原因。', ['关闭功能时入口不误导用户', '开启后功能可用', '新增关闭状态行为不变测试']),
  // 文档 10 条
  task('docs-01', 'docs', '把会议纪要整理成行动清单', '给出一段跨部门会议记录，提取负责人、截止时间与待确认项，输出 Markdown 清单。', ['每条行动项有负责人或明确待定', '不编造原文没有的日期与姓名', '区分已决定与待确认事项']),
  task('docs-02', 'docs', '周报生成', '根据本周完成事项、阻塞与下周计划三组素材生成简洁周报，重点突出结果与风险。', ['结构包含本周完成/风险/下周计划', '每条完成事项包含可验证结果', '全文不超过 600 字']),
  task('docs-03', 'docs', '合同风险条款审阅', '审阅一份采购合同摘要，标出付款、违约、知识产权与终止条款的风险等级并给出修改建议。', ['按风险等级标出条款', '每条建议引用对应条款位置', '注明不构成正式法律意见']),
  task('docs-04', 'docs', '产品需求文档补齐验收标准', '给出一段功能描述，补齐用户故事、边界条件与可验证的验收标准。', ['包含至少 5 条可测试的验收标准', '覆盖权限与异常场景', '不添加需求之外的功能']),
  task('docs-05', 'docs', '技术方案对比备忘录', '对两种缓存方案从一致性、成本、运维复杂度三方面对比，给出推荐与适用前提。', ['对比维度清晰且可追溯', '给出明确推荐与不适用场景', '不虚构基准测试数据']),
  task('docs-06', 'docs', '发布公告改写', '把内部技术变更说明改写为面向用户的发布公告，避免术语堆砌并保留升级步骤。', ['非技术用户可读懂主要收益', '保留完整升级/回滚步骤', '不夸大未验证的效果']),
  task('docs-07', 'docs', '故障复盘报告', '根据时间线、影响范围与修复记录生成复盘报告，区分直接原因与根本原因。', ['包含影响范围、时间线、根因、改进项', '改进项有负责人与截止时间或标待定', '不隐瞒未完成步骤']),
  task('docs-08', 'docs', 'API 迁移指南', '为旧接口下线编写迁移指南，列出新旧请求/响应字段映射与迁移检查清单。', ['字段映射逐项列出', '包含可复制的最小示例', '说明不兼容变更与回滚方式']),
  task('docs-09', 'docs', '表格操作说明文档', '把一段表格校验规则整理成业务人员可执行的检查清单，每条附一个示例。', ['每条规则配一个正例或反例', '语言简洁无歧义', '覆盖所有给定规则']),
  task('docs-10', 'docs', '双语说明书摘要', '将中文安装说明书压缩为中文与英文双语摘要，保留前置条件、步骤与常见问题。', ['中英文信息一致', '保留全部前置条件与警告', '英文自然无逐字直译痕迹']),
  // 表格 10 条
  task('sheet-01', 'sheet', '整理销售明细并汇总区域月度', '给出含订单日期、区域、产品、数量、金额的明细表，生成按区域×月份汇总表并保留原始数据。', ['原始明细不被改写', '汇总公式或透视结果可核对', '空值与异常金额单独标注']),
  task('sheet-02', 'sheet', '清洗重复客户记录', '客户表中存在大小写不同的重名与多余空格，输出去重规则、保留哪条的依据及清洗后表。', ['明确说明去重规则', '保留最新有效联系方式', '清洗前后行数差异可解释']),
  task('sheet-03', 'sheet', '库存预警表', '根据库存数量与安全库存阈值，标出需补货商品并按缺口降序排列。', ['低于安全库存的行标红或有状态列', '按缺口从大到小排序', '负数库存单独列出']),
  task('sheet-04', 'sheet', '费用报销汇总校验', '检查报销明细中金额与发票合计是否一致，列出不一致行及差额。', ['所有不一致行被列出并给出差额', '一致的行不被误报', '保留原表格式与公式说明']),
  task('sheet-05', 'sheet', '项目排期甘特数据准备', '根据任务、开始日、工期、前置任务生成排期表，计算最早开始与结束日期并标出冲突。', ['日期计算正确且为工作流可复用格式', '循环依赖或冲突被标出', '说明关键路径']),
  task('sheet-06', 'sheet', '工资发放模板脱敏', '将工资表按规则做脱敏（保留姓氏、隐藏金额末两位）并生成汇总页，不留原始敏感列。', ['敏感列已脱敏或删除', '汇总数字与脱敏前总额一致', '说明脱敏规则便于复核']),
  task('sheet-07', 'sheet', '调查问卷统计交叉表', '给出问卷原始回答，生成性别×满意度的交叉表与百分比，并标出样本量小于 5 的格。', ['行/列合计与原始数据一致', '百分比分母明确', '小样本单元格被标注']),
  task('sheet-08', 'sheet', 'Excel 公式错误排查', '定位工作簿中的 #REF!、#VALUE! 与循环引用，列出出错单元格、原因和修复方式。', ['逐项列出出错单元格与原因', '给出可执行的修复方式', '修复后汇总结果可复算']),
  task('sheet-09', 'sheet', '多工作表合并去重', '合并 12 个月份工作表为一张年度表，添加月份列并删除完全重复行、保留首次出现。', ['每月数据无遗漏', '重复行只保留首次出现', '新增月份列标识来源']),
  task('sheet-10', 'sheet', '预算执行率看板数据', '计算各部门预算执行率与同比差额，输出汇总表与超支 Top3。', ['执行率公式与口径写明', '超支 Top3 与汇总表一致', '无预算部门单独标注']),
  // 检索 10 条
  task('retrieval-01', 'retrieval', '定位配置项默认值来源', '在仓库中检索某个功能开关的默认值与启用位置，列出文件路径与依据。', ['列出准确的文件与行号', '区分默认值与用户配置覆盖', '未找到时明确说明']),
  task('retrieval-02', 'retrieval', '查清接口错误码含义', '根据源码与接口文档查清某 409 错误码的触发条件、返回结构与前端处理位置。', ['引用服务端生成位置与前端处理位置', '说明触发条件', '不编造不存在的错误码']),
  task('retrieval-03', 'retrieval', '对比两份调研笔记的冲突结论', '从两份调研文档中提取同一问题的结论并指出冲突点与各自证据来源。', ['每个结论附来源段落', '明确标出矛盾之处', '证据不足时说明不确定']),
  task('retrieval-04', 'retrieval', '检查依赖许可证', '扫描项目依赖清单，列出许可证类型并标出需要人工确认的条目。', ['如实记录清单中可查到的许可证', '未知项不猜测', '标注核查范围']),
  task('retrieval-05', 'retrieval', '查找某函数的所有调用方', '定位目标函数定义、导出路径与全部调用点，按模块分组列出。', ['调用点列表与搜索结果一致', '区分定义与调用', '漏检时说明检索限制']),
  task('retrieval-06', 'retrieval', '核对接口文档与实现一致性', '检查某接口的文档字段与实际响应字段，列出缺失、多余与类型不一致项。', ['逐字段对照', '问题项给出文件与位置', '不把内部字段列为前端需求']),
  task('retrieval-07', 'retrieval', '从聊天记录提取待办', '从一段团队聊天记录提取明确承诺的待办、负责人和时间，忽略闲聊。', ['只保留有明确承诺的事项', '负责人不明写成待确认', '不推断未提及的截止时间']),
  task('retrieval-08', 'retrieval', '定位表格数据异常原因', '根据表格中的异常值追踪它来自哪个源表/公式，列出追踪路径。', ['给出源表与公式引用路径', '说明异常如何传播', '不猜测缺失的源文件内容']),
  task('retrieval-09', 'retrieval', '检索历史故障的同类修复', '在项目记录中查找与当前报错相似的历史问题、根因与修复提交或说明。', ['按相似度列出历史记录', '引用原记录而非概括', '无结果时明确说明']),
  task('retrieval-10', 'retrieval', '核对合同附件与正文金额', '比对合同正文与附件报价单中的金额、币种和付款节点，列出差异。', ['逐项对比金额/币种/节点', '差异项引用两处原文', '一致项也给出核对结论'])
]);

export const CAPABILITY_INVARIANTS = Object.freeze([
  { capability: 'attention-inbox', flag: 'LAGENT_INBOX', testFile: 'server/inbox.test.js', evalCase: 'server/inbox.test.js', invariant: '关闭时行为不变；批量批准只覆盖低风险非命令审批；决策卡绑定载荷哈希；失败恢复需确认' },
  { capability: 'cost-guard', flag: 'LAGENT_COST_GUARD', testFile: 'server/cost-guard.test.js', evalCase: 'server/cost-guard.test.js', invariant: '关闭时动作 403；超预算需显式确认；缓存浪费归因与稳定 prompt 前缀可复算' },
  { capability: 'domain-packs', flag: 'LAGENT_DOMAIN_PACKS', testFile: 'server/domain-packs.test.js', evalCase: 'server/domain-packs.test.js', invariant: '关闭时列表 enabled:false；一次只选一个包；安装复用市场校验；外层只映射不改全局 CLI 配置' },
  { capability: 'memory-ledger', flag: 'LAGENT_MEMORY_LEDGER', testFile: 'server/memory-ledger.test.js', evalCase: 'server/memory-ledger.test.js', invariant: '改口旧规则立即失效；过期/撤回/删除传播到笔记；密钥原文可硬删除；决策默认 suggest 不自动应用' },
  { capability: 'sandbox-profiles', flag: 'LAGENT_SANDBOX_PROFILES', testFile: 'server/sandbox-profiles.test.js', evalCase: 'server/sandbox-profiles.test.js', invariant: '关闭时 403；默认禁网；密钥环境变量不进沙箱；节点缺失能力时回退模型或明示不可用' },
  { capability: 'mobile-offline', flag: 'LAGENT_MOBILE_OFFLINE', testFile: 'server/mobile-offline.test.js', evalCase: 'server/mobile-offline.test.js', invariant: '离线队列仅收无副作用输入；clientId 幂等；审批/命令不离线重放；关闭时 403' },
  { capability: 'eval-baseline', flag: 'LAGENT_EVAL_BASELINE', testFile: 'server/eval-baseline.test.js', evalCase: 'server/eval-baseline.test.js', invariant: '基准 30–100 条任务；三种模式同预算校验；每条新能力有专项测试与评测用例；发布门禁可阻断' }
]);

const cloneTask = item => ({ ...item, acceptance: [...item.acceptance], budget: { ...item.budget } });
const finiteNonNegative = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw fail(`${label} 必须是非负数字`, 400, 'EVAL_BASELINE_INVALID');
  return number;
};
const normalizeBudget = budget => ({
  maxTokens: finiteNonNegative(budget?.maxTokens, 'budget.maxTokens'),
  maxUsd: finiteNonNegative(budget?.maxUsd, 'budget.maxUsd'),
  maxCalls: finiteNonNegative(budget?.maxCalls, 'budget.maxCalls')
});
const round = (value, digits) => Number(value.toFixed(digits));

export function compareBaselineRuns(runs, { tasks = EVAL_TASKS } = {}) {
  if (!Array.isArray(runs)) throw fail('runs 必须是数组', 400, 'EVAL_BASELINE_INVALID');
  if (runs.length > 2000) throw fail('runs 数量过多', 400, 'EVAL_BASELINE_INVALID');
  const taskMap = new Map(tasks.map(item => [item.id, item]));
  const budgets = new Map();
  const byMode = new Map(BASELINE_MODES.map(mode => [mode, { mode, tasks: 0, passed: 0, firstPass: 0, tokens: 0, cost: 0, humanInterventions: 0, reworkRounds: 0 }]));
  const seen = new Set();
  for (const raw of runs) {
    if (!raw || typeof raw !== 'object') throw fail('对照记录格式无效', 400, 'EVAL_BASELINE_INVALID');
    const mode = String(raw.mode || '');
    if (!BASELINE_MODES.includes(mode)) throw fail(`未知的对照模式：${mode || '空'}`, 400, 'EVAL_BASELINE_MODE_INVALID');
    const known = taskMap.get(raw.taskId);
    if (!known) throw fail(`未知的基准任务：${String(raw.taskId || '').slice(0, 40)}`, 400, 'EVAL_BASELINE_TASK_UNKNOWN');
    const key = `${mode}:${raw.taskId}`;
    if (seen.has(key)) throw fail(`重复的对照记录：${key}`, 400, 'EVAL_BASELINE_DUPLICATE_RUN');
    seen.add(key);
    const budget = normalizeBudget(raw.budget || known.budget);
    const budgetKey = JSON.stringify(budget);
    const previousBudget = budgets.get(raw.taskId);
    if (previousBudget && previousBudget.key !== budgetKey) {
      throw fail(`任务 ${raw.taskId} 在不同模式下的预算不一致，无法做同预算对照`, 400, 'EVAL_BASELINE_BUDGET_MISMATCH');
    }
    if (!previousBudget) budgets.set(raw.taskId, { key: budgetKey, budget });
    const tokens = finiteNonNegative(raw.tokens ?? 0, 'tokens');
    const cost = finiteNonNegative(raw.cost ?? 0, 'cost');
    if (budget.maxTokens > 0 && tokens > budget.maxTokens) throw fail(`任务 ${raw.taskId} 的 ${mode} 模式超出预算 tokens（${tokens}/${budget.maxTokens}）`, 400, 'EVAL_BASELINE_OVER_BUDGET');
    const passed = raw.passed === true;
    const firstPass = raw.firstPass === true;
    const bucket = byMode.get(mode);
    bucket.tasks += 1;
    if (passed) bucket.passed += 1;
    if (firstPass) bucket.firstPass += 1;
    bucket.tokens += tokens;
    bucket.cost += cost;
    bucket.humanInterventions += finiteNonNegative(raw.humanInterventions ?? 0, 'humanInterventions');
    bucket.reworkRounds += finiteNonNegative(raw.reworkRounds ?? 0, 'reworkRounds');
  }
  const table = BASELINE_MODES.map(mode => {
    const bucket = byMode.get(mode);
    const count = bucket.tasks;
    return {
      mode, tasks: count,
      successRate: count ? round(bucket.passed / count, 4) : 0,
      firstPassRate: count ? round(bucket.firstPass / count, 4) : 0,
      avgTokensPerTask: count ? round(bucket.tokens / count, 1) : 0,
      avgCostPerTask: count ? round(bucket.cost / count, 4) : 0,
      avgHumanInterventions: count ? round(bucket.humanInterventions / count, 2) : 0,
      avgReworkRounds: count ? round(bucket.reworkRounds / count, 2) : 0,
      totalTokens: bucket.tokens, totalCost: round(bucket.cost, 4)
    };
  });
  const taskIds = [...new Set(runs.map(run => run.taskId))].sort();
  return {
    schema: EVAL_BASELINE_SCHEMA, modes: [...BASELINE_MODES], table,
    budgetsMatch: true, sameBudgetPerTask: true, taskCount: taskIds.length,
    budgetChecks: [...budgets.entries()].map(([taskId, value]) => ({ taskId, budget: value.budget })),
    comparedTasks: taskIds
  };
}

export function evaluateReleaseGate({ checks = {}, tasks = EVAL_TASKS, root = REPO_ROOT } = {}) {
  const state = checks && typeof checks === 'object' ? checks : {};
  const exists = relative => existsSync(path.join(root, relative));
  const read = relative => { try { return exists(relative) ? readFileSync(path.join(root, relative), 'utf8') : ''; } catch { return ''; } };
  const readme = read('README.md');
  const checksList = [
    { id: 'taskSet', label: '公开基准 30–100 条真实任务', static: true, ok: tasks.length >= 30 && tasks.length <= 100 },
    { id: 'invariants', label: '每条新能力配专项测试与评测用例', static: true, ok: CAPABILITY_INVARIANTS.every(item => item.testFile && item.evalCase && exists(item.testFile) && exists(item.evalCase)) },
    { id: 'license', label: '根目录 LICENSE', static: true, ok: exists('LICENSE') },
    { id: 'securityPolicy', label: 'SECURITY.md 安全披露说明', static: true, ok: exists('SECURITY.md') },
    { id: 'readmeBilingual', label: 'README 中英双语入口', static: true, ok: exists('README.en.md') && /README\.en\.md/.test(readme) },
    { id: 'ciBadge', label: 'README CI 徽章', static: true, ok: /actions\/workflows\/ci\.yml\/badge\.svg/.test(readme) },
    { id: 'codeSigningDocs', label: '代码签名配置与验证说明', static: true, ok: exists('docs/code-signing.md') },
    { id: 'typecheck', label: 'TypeScript 类型检查通过', claim: true, ok: state.typecheck === true },
    { id: 'architecture', label: '架构门禁通过', claim: true, ok: state.architecture === true },
    { id: 'tests', label: '单元测试通过', claim: true, ok: state.tests === true },
    { id: 'evalCriteria', label: '黄金评测 criteria 锁通过', claim: true, ok: state.evalCriteria === true },
    { id: 'evalGolden', label: '确定性黄金集通过', claim: true, ok: state.evalGolden === true },
    { id: 'baseline', label: '公开基线三模式同预算对照', claim: true, ok: state.baseline === true },
    { id: 'codeSigning', label: '发布包代码签名完成', claim: true, ok: state.codeSigning === true && !(Array.isArray(state.unsignedArtifacts) && state.unsignedArtifacts.length) }
  ];
  const blockers = checksList.filter(item => !item.ok).map(item => item.id);
  return { schema: EVAL_BASELINE_SCHEMA, passed: blockers.length === 0, checks: checksList, blockers, taskCount: tasks.length, invariantCount: CAPABILITY_INVARIANTS.length };
}

export function createEvalBaselineService({ environment = {}, enabled, now = () => new Date().toISOString(), root = REPO_ROOT } = {}) {
  const on = enabled === undefined ? evalBaselineEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('公开评测基线未启用（LAGENT_EVAL_BASELINE=1）', 403, 'EVAL_BASELINE_DISABLED'); };
  const categoryCounts = () => Object.fromEntries(BASELINE_CATEGORIES.map(category => [category, EVAL_TASKS.filter(item => item.category === category).length]));
  return {
    enabled: on,
    status() {
      return { enabled: on, flag: EVAL_BASELINE_FLAG, schema: EVAL_BASELINE_SCHEMA, taskCount: EVAL_TASKS.length, categories: categoryCounts(), modes: [...BASELINE_MODES], defaultBudget: { ...BASELINE_BUDGET }, invariantCount: CAPABILITY_INVARIANTS.length };
    },
    tasks() {
      return { enabled: on, schema: EVAL_BASELINE_SCHEMA, tasks: EVAL_TASKS.map(cloneTask), total: EVAL_TASKS.length, categories: categoryCounts() };
    },
    compare(input = {}) {
      requireOn();
      return { enabled: true, ...compareBaselineRuns(input.runs, { tasks: EVAL_TASKS }), generatedAt: now() };
    },
    invariants() {
      return { enabled: on, schema: EVAL_BASELINE_SCHEMA, items: CAPABILITY_INVARIANTS.map(item => ({ ...item })), total: CAPABILITY_INVARIANTS.length };
    },
    releaseGate(input = {}) {
      requireOn();
      return { enabled: true, ...evaluateReleaseGate({ checks: input.checks || {}, tasks: EVAL_TASKS, root }), checkedAt: now() };
    }
  };
}
