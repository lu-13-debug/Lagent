// 工作流评测：路由黄金集、办公交付物、定时可靠性。
// 全部确定性执行：脚本化执行器/文件生成，不调用真实模型，可离线跑。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeTask } from '../work/task-analyzer.js';
import { routeTask } from '../work/router.js';
import { writeDocx, writePptx, writeXlsx } from '../work/office-files.js';
import { verifyOfficeFile } from '../work/office-verify.js';
import { nextScheduleAt } from '../work/routine-schedule.js';

const agent = (id, domains, deliverables, capabilities, extra = {}) => ({
  id,
  name: id,
  health: 'available',
  permissions: { allowed: true },
  domains,
  deliverables,
  capabilities,
  executionLocation: 'local-node',
  costTier: 1,
  latencyTier: 1,
  reliability: { successRate: 0.8 },
  ...extra
});

// 固定的评测花名册：一个代码专职、一个办公专职、一个通用兜底。
export const DEFAULT_ROSTER = Object.freeze([
  agent('codex', ['code'], ['patch'], ['code', 'reads', 'writes', 'commands'], { executionLocation: 'local-node' }),
  agent('office', ['office'], ['docx', 'pptx', 'xlsx', 'pdf', 'message'], ['office', 'reads', 'writes'], { executionLocation: 'cloud' }),
  agent('model', ['code', 'office'], ['patch', 'docx', 'pptx', 'xlsx', 'pdf', 'message', 'plan'], ['reads', 'writes', 'commands', 'office', 'browser'], { executionLocation: 'cloud', reliability: { successRate: 0.75 } })
]);

const task = (id, goal, domain, deliverable, acceptable) => Object.freeze({ id, goal, domain, deliverable, acceptable });

// 36 条路由黄金集：任务描述 → 期望 domain/deliverable 与可接受执行器。
export const ROUTING_GOLDEN = Object.freeze([
  task('code-fix-bug', '修复登录接口的 500 报错', 'code', 'patch', ['codex', 'model']),
  task('code-add-api', '新增一个用户资料 API 接口', 'code', 'patch', ['codex', 'model']),
  task('code-refactor', '重构支付模块的函数', 'code', 'patch', ['codex', 'model']),
  task('code-component', '开发一个设置页面的组件', 'code', 'patch', ['codex', 'model']),
  task('code-tests', '给订单服务补单测并跑测试', 'code', 'patch', ['codex', 'model']),
  task('code-script', '写一个批量清理临时文件的脚本', 'code', 'patch', ['codex', 'model']),
  task('code-frontend', '改一下前端按钮的样式', 'code', 'patch', ['codex', 'model']),
  task('code-backend', '实现服务端的导出接口', 'code', 'patch', ['codex', 'model']),
  task('code-db', '修复数据库迁移失败的问题', 'code', 'patch', ['codex', 'model']),
  task('code-deploy', '写一个部署脚本并验证构建', 'code', 'patch', ['codex', 'model']),
  task('code-review', '检查代码里的异常处理并修复', 'code', 'patch', ['codex', 'model']),
  task('code-perf', '优化列表接口的响应速度', 'code', 'patch', ['codex', 'model']),
  task('office-weekly', '写一份本周周报文档', 'office', 'docx', ['office', 'model']),
  task('office-minutes', '整理会议纪要文档', 'office', 'docx', ['office', 'model']),
  task('office-readme', '补一份使用说明书文档', 'office', 'docx', ['office', 'model']),
  task('office-spec', '起草需求说明书文档', 'office', 'docx', ['office', 'model']),
  task('office-ppt', '做一份季度汇报 PPT', 'office', 'pptx', ['office', 'model']),
  task('office-slides', '生成产品介绍幻灯片', 'office', 'pptx', ['office', 'model']),
  task('office-deck', '准备评审演示文稿', 'office', 'pptx', ['office', 'model']),
  task('office-xlsx', '整理销售表格并汇总', 'office', 'xlsx', ['office', 'model']),
  task('office-excel', '把数据做成 Excel 表格', 'office', 'xlsx', ['office', 'model']),
  task('office-summary', '生成项目汇总表格', 'office', 'xlsx', ['office', 'model']),
  task('office-email', '起草一封客户通知邮件', 'office', 'message', ['office', 'model']),
  task('office-pdf', '整理一份 PDF 交付文档', 'office', 'pdf', ['office', 'model']),
  task('office-report', '写一份调研报告文档', 'office', 'docx', ['office', 'model']),
  task('mixed-weekly-code', '统计代码提交并写周报文档', 'mixed', 'docx', ['office', 'model']),
  task('mixed-api-doc', '实现导出接口并补说明文档', 'mixed', 'docx', ['office', 'model']),
  task('mixed-data-xlsx', '从埋点代码分析数据并生成表格', 'mixed', 'xlsx', ['office', 'model']),
  task('mixed-deck', '整理测试结果并做汇报 PPT', 'mixed', 'pptx', ['office', 'model']),
  task('mixed-release', '修复发布脚本并更新发布文档', 'mixed', 'docx', ['office', 'model']),
  task('mixed-brief', '从代码仓库整理项目交接说明文档', 'mixed', 'docx', ['office', 'model']),
  task('mixed-metrics', '统计接口指标并生成表格', 'mixed', 'xlsx', ['office', 'model']),
  task('mixed-plan', '调研代码方案并写可行性说明文档', 'mixed', 'docx', ['office', 'model']),
  task('mixed-email', '实现通知逻辑并起草发送邮件', 'mixed', 'message', ['office', 'model']),
  task('mixed-minutes', '梳理线上代码问题并整理会议纪要', 'mixed', 'docx', ['office', 'model']),
  task('mixed-slides', '汇总开发进度并生成演示文稿', 'mixed', 'pptx', ['office', 'model'])
]);

export function evaluateRouting({ golden = ROUTING_GOLDEN, roster = DEFAULT_ROSTER, policy = {} } = {}) {
  const results = golden.map(item => {
    let analysis;
    let routing;
    let error = '';
    try {
      analysis = analyzeTask({ goal: item.goal, executors: roster.map(row => row.id) });
      routing = routeTask({ goal: item.goal, analysis, roster, policy });
    } catch (caught) {
      error = String(caught?.message || caught).slice(0, 160);
    }
    const chosen = routing?.chosenExecutor || '';
    const passed = !error && chosen !== '' && item.acceptable.includes(chosen) && analysis.domain === item.domain && analysis.deliverable === item.deliverable;
    return {
      id: item.id,
      passed,
      expected: { domain: item.domain, deliverable: item.deliverable, acceptable: item.acceptable },
      actual: { domain: analysis?.domain || '', deliverable: analysis?.deliverable || '', chosenExecutor: chosen, confidence: routing?.confidence ?? 0, ask: Boolean(routing?.ask) },
      ...(error ? { error } : {})
    };
  });
  const total = results.length || 1;
  const passed = results.filter(row => row.passed).length;
  // 改选与人确认是两件事：路由失败不算用户改选，低置信度提问才算需要人接手。
  const asked = results.filter(row => row.actual.ask).length;
  const autoAccepted = results.filter(row => row.passed && !row.actual.ask).length;
  const missed = results.length - passed;
  return {
    results,
    summary: {
      total: results.length,
      passed,
      passRate: Math.round(passed / total * 1000) / 1000,
      noOverrideRate: Math.round((autoAccepted / total) * 1000) / 1000,
      overrideRate: Math.round((asked / total) * 1000) / 1000,
      askRate: Math.round((asked / total) * 1000) / 1000,
      routingMissRate: Math.round((missed / total) * 1000) / 1000
    }
  };
}

// 10 条办公任务：跨应用、长链条；文件生成后重新打开校验结构，不依赖网络。
const officeTask = (id, name, files, build) => Object.freeze({ id, name, files, build });

export const OFFICE_TASKS = Object.freeze([
  officeTask('office-weekly-doc', '周报 docx（标题 + 进展 + 风险）', ['deliverables/weekly.docx'], async dir => writeDocx(path.join(dir, 'deliverables/weekly.docx'), { paragraphs: ['本周进展', '完成登录改造', '完成路由学习', '风险', '节点偶发离线'] })),
  officeTask('office-minutes-doc', '会议纪要 docx（决策与负责人）', ['deliverables/minutes.docx'], async dir => writeDocx(path.join(dir, 'deliverables/minutes.docx'), { paragraphs: ['会议纪要', '决策：本周发布', '负责人：A', '下一步：回归测试'] })),
  officeTask('office-spec-doc', '需求说明 docx（目标与验收）', ['deliverables/spec.docx'], async dir => writeDocx(path.join(dir, 'deliverables/spec.docx'), { paragraphs: ['需求说明', '目标：支持导出', '验收：接口返回 200', '验收：文件可打开'] })),
  officeTask('office-deck-5', '5 页汇报 pptx', ['deliverables/deck.pptx'], async dir => writePptx(path.join(dir, 'deliverables/deck.pptx'), { slides: [{ title: '背景', lines: ['现状'] }, { title: '目标', lines: ['三件事'] }, { title: '进展', lines: ['已完成'] }, { title: '风险', lines: ['依赖'] }, { title: '计划', lines: ['下周'] }] })),
  officeTask('office-deck-3', '3 页产品介绍 pptx', ['deliverables/intro.pptx'], async dir => writePptx(path.join(dir, 'deliverables/intro.pptx'), { slides: [{ title: '产品', lines: ['定位'] }, { title: '价值', lines: ['省时'] }, { title: '案例', lines: ['客户 A'] }] })),
  officeTask('office-summary-xlsx', '双表 xlsx（明细 + 汇总）', ['deliverables/summary.xlsx'], async dir => writeXlsx(path.join(dir, 'deliverables/summary.xlsx'), { sheets: [{ name: '明细', rows: [['name', 'count'], ['a', 2], ['b', 3]] }, { name: '汇总', rows: [['rows', 2], ['total', 5]] }] })),
  officeTask('office-filter-xlsx', '过滤后的单表 xlsx', ['deliverables/filtered.xlsx'], async dir => writeXlsx(path.join(dir, 'deliverables/filtered.xlsx'), { sheets: [{ name: '结果', rows: [['name', 'count'], ['b', 3], ['c', 5]] }] })),
  officeTask('office-csv-to-xlsx', 'CSV 转 xlsx 汇总', ['deliverables/report.xlsx'], async dir => {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data/raw.csv'), 'name,count\na,1\nb,3\n', 'utf8');
    return writeXlsx(path.join(dir, 'deliverables/report.xlsx'), { sheets: [{ name: '汇总', rows: [['rows', 2], ['total', 4]] }] });
  }),
  officeTask('office-xlsx-to-doc', '表格结果写回 docx 报告', ['deliverables/report.docx'], async dir => writeDocx(path.join(dir, 'deliverables/report.docx'), { paragraphs: ['数据分析报告', '样本 2 行', '合计 4', '结论：保持'] })),
  officeTask('office-cross-app', '跨应用：docx + pptx + xlsx 三件套', ['deliverables/brief.docx', 'deliverables/brief.pptx', 'deliverables/brief.xlsx'], async dir => {
    await writeDocx(path.join(dir, 'deliverables/brief.docx'), { paragraphs: ['项目简报', '本周完成'] });
    await writePptx(path.join(dir, 'deliverables/brief.pptx'), { slides: [{ title: '简报', lines: ['完成'] }] });
    return writeXlsx(path.join(dir, 'deliverables/brief.xlsx'), { sheets: [{ name: '数据', rows: [['k', 'v'], ['done', 1]] }] });
  })
]);

export async function evaluateOffice({ tasks = OFFICE_TASKS, rootFactory = null } = {}) {
  const results = [];
  for (const item of tasks) {
    const dir = rootFactory ? rootFactory(item) : fs.mkdtempSync(path.join(os.tmpdir(), 'lagent-eval-office-'));
    try {
      await item.build(dir);
      const checks = [];
      for (const file of item.files) {
        const target = path.join(dir, file);
        const inspected = await verifyOfficeFile(target, { root: dir, soffice: '' });
        checks.push({ file, status: inspected.status, reasons: inspected.reasons || [] });
      }
      const passed = checks.every(check => check.status === 'ready');
      results.push({ id: item.id, name: item.name, passed, checks, ...(passed ? {} : { error: checks.flatMap(check => check.reasons).slice(0, 3).join('; ') }) });
    } catch (error) {
      results.push({ id: item.id, name: item.name, passed: false, error: String(error?.message || error).slice(0, 160) });
    } finally {
      if (!rootFactory) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const passed = results.filter(row => row.passed).length;
  return { results, summary: { total: results.length, passed, passRate: results.length ? Math.round(passed / results.length * 1000) / 1000 : 0, firstPassRate: results.length ? Math.round(passed / results.length * 1000) / 1000 : 0 } };
}

// 定时可靠性：用固定时钟检查时区与 DST 下本地钟点是否稳定，统计按时/错过。
function localStamp(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(timestamp));
  const get = type => parts.find(part => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

const SCHEDULE_CASES = Object.freeze([
  { id: 'daily-shanghai', schedule: { kind: 'daily', at: '09:00', tz: 'Asia/Shanghai' }, from: Date.parse('2026-03-06T00:30:00.000Z'), days: 4, expect: '09:00' },
  { id: 'daily-new-york-dst', schedule: { kind: 'daily', at: '09:00', tz: 'America/New_York' }, from: Date.parse('2026-03-06T12:00:00.000Z'), days: 4, expect: '09:00' },
  // 秋季回拨同样要落在当地 09:00，而不是被 UTC 偏移带偏一小时。
  { id: 'daily-new-york-fall', schedule: { kind: 'daily', at: '09:00', tz: 'America/New_York' }, from: Date.parse('2026-10-30T12:00:00.000Z'), days: 4, expect: '09:00' },
  { id: 'cron-shanghai', schedule: { kind: 'cron', expression: '0 9 * * *', tz: 'Asia/Shanghai' }, from: Date.parse('2026-03-06T00:00:00.000Z'), days: 4, expect: '09:00' },
  { id: 'interval-30m', schedule: { kind: 'interval', intervalMs: 30 * 60 * 1000 }, from: Date.parse('2026-03-06T00:00:00.000Z'), days: 2, expect: ':00|:30' }
]);

export function evaluateSchedules({ cases = SCHEDULE_CASES } = {}) {
  const results = [];
  for (const item of cases) {
    const horizon = item.from + item.days * 24 * 60 * 60 * 1000;
    let cursor = item.from;
    let slots = 0;
    let onTime = 0;
    let missed = 0;
    const seen = new Set();
    for (let guard = 0; guard < 400; guard++) {
      const next = nextScheduleAt(item.schedule, cursor);
      if (next === null || next <= cursor || next > horizon) break;
      slots++;
      const stamp = localStamp(next, item.schedule.tz || 'UTC');
      const minute = stamp.slice(11);
      const ok = item.expect === '09:00' ? minute === '09:00' : /:(00|30)$/.test(minute);
      if (ok) onTime++;
      if (seen.has(next)) missed++;
      seen.add(next);
      cursor = next;
    }
    if (slots < item.days) missed += item.days - slots;
    const total = slots + Math.max(0, item.days - slots);
    results.push({
      id: item.id,
      passed: missed === 0 && onTime === slots && slots >= item.days,
      slots,
      onTime,
      missed,
      onTimeRate: total ? Math.round(onTime / total * 1000) / 1000 : 0
    });
  }
  const slots = results.reduce((sum, row) => sum + row.slots, 0);
  const onTime = results.reduce((sum, row) => sum + row.onTime, 0);
  const missed = results.reduce((sum, row) => sum + row.missed, 0);
  const expected = slots + missed;
  return {
    results,
    summary: {
      total: results.length,
      passed: results.filter(row => row.passed).length,
      onTimeRate: expected ? Math.round(onTime / expected * 1000) / 1000 : 0,
      missedRate: expected ? Math.round(missed / expected * 1000) / 1000 : 0
    }
  };
}

export async function runWorkflowEval({ roster = DEFAULT_ROSTER, officeTasks = OFFICE_TASKS } = {}) {
  const routing = evaluateRouting({ roster });
  const office = await evaluateOffice({ tasks: officeTasks });
  const schedules = evaluateSchedules();
  const total = routing.summary.total + office.summary.total + schedules.summary.total;
  const passed = routing.summary.passed + office.summary.passed + schedules.summary.passed;
  return {
    results: [
      ...routing.results.map(row => ({ ...row, category: 'routing' })),
      ...office.results.map(row => ({ ...row, category: 'office' })),
      ...schedules.results.map(row => ({ ...row, category: 'schedule' }))
    ],
    summary: {
      total,
      passed,
      failed: total - passed,
      passRate: total ? Math.round(passed / total * 1000) / 1000 : 0,
      routing: routing.summary,
      office: office.summary,
      schedule: schedules.summary,
      metrics: {
        noOverrideRate: routing.summary.noOverrideRate,
        overrideRate: routing.summary.overrideRate,
        firstPassAcceptanceRate: office.summary.firstPassRate,
        costPerSuccessUsd: 0,
        onTimeRate: schedules.summary.onTimeRate,
        missedRate: schedules.summary.missedRate
      }
    },
    report: {
      generatedAt: new Date().toISOString(),
      mode: 'workflow',
      routing: routing.results,
      office: office.results,
      schedule: schedules.results,
      summary: { total, passed, failed: total - passed }
    }
  };
}
