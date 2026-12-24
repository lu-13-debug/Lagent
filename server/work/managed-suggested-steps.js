// 手动指定协作方时，计划步骤仍要保留角色、写范围和验收命令，不能退化成无差别的 step。
import { inferAcceptance } from './orchestrator/acceptance.js';
import { normalizeManagedPlanSteps } from './plan-steps.js';
import { officeArtifactsOf } from './office-acceptance.js';

const LAGENT_ID = 'model';
const WRITE_KINDS = new Set(['write', 'implement', 'patch', 'edit']);

export function buildSuggestedManagedSteps({
  goal,
  suggestedSteps = [],
  officeWork = false,
  workspaceProfile = '',
  analysisDeliverable = '',
  projectRoot = '',
  collaborators = [],
  team = [],
  availableIds = [],
  offlineProject = false,
  coordinatorInput = () => null,
  stepInput = () => null,
  synthesisInput = () => null
} = {}) {
  // 规划器可能把部分工作分给 Lagent（model）：这些是真实工作步骤，不能丢掉，
  // 否则后续步骤的依赖会指向已被过滤掉的步骤。
  const body = normalizeManagedPlanSteps(suggestedSteps
    .filter(step => step && step.executorId)
    .slice(0, 5));
  if (!body.length) return [];
  const candidates = [...new Set([...collaborators, ...(Array.isArray(team) ? team.map(item => item.executorId) : [])])];
  const steps = [{
    executorId: LAGENT_ID,
    text: `理解并拆解：${goal}`,
    role: 'coordination',
    executorInput: coordinatorInput(body.map(step => step.executorId))
  }];
  const built = [];
  const extraVerifies = [];
  body.forEach((step, index) => {
    const planIndex = steps.length;
    const dependsOn = Array.isArray(step.dependsOn) && step.dependsOn.length
      ? [...new Set([0, ...step.dependsOn.map(item => Number(item) + 1).filter(item => item > 0 && item < planIndex)])]
      : [0];
    // 自验收必须排在写入之后：依赖里补上同一执行器的写步骤。
    if (step.kind === 'verify') {
      body.slice(0, index).forEach((item, position) => {
        if (item.executorId === step.executorId && WRITE_KINDS.has(item.kind)) dependsOn.push(position + 1);
      });
    }
    const text = typeof step.text === 'string' ? step.text : `执行任务第 ${index + 1} 部分`;
    const artifacts = officeArtifactsOf({ goal, texts: [text, step.deliverable], deliverable: step.deliverable, analysisDeliverable, workspaceProfile });
    const docish = /(文档|说明书|readme|会议纪要|周报|报告|演示|幻灯片|表格)/i.test(text);
    const declared = ['document', 'verify', 'implement'].includes(step.role) ? step.role : '';
    const kind = step.kind === 'verify' || declared === 'verify' ? 'verify'
      : step.kind === 'document' || declared === 'document' || (step.kind === 'write' && (docish || artifacts.length > 0)) ? 'document'
        : 'implement';
    const officeDoc = kind === 'document' && (workspaceProfile === 'office' || artifacts.length > 0);
    const scope = officeDoc ? ['deliverables/**'] : Array.isArray(step.scope) ? step.scope.filter(Boolean) : [];
    if (kind === 'document' && !officeDoc && !scope.length) scope.push('docs/**');
    // 验收人与被验收的写步骤同人时，优先换一个没参与写入的执行器；换不了就靠依赖串行，避免自证。
    const writeExecutors = new Set(dependsOn.map(item => body[item - 1]?.executorId).filter(Boolean));
    const alternative = kind === 'verify' && writeExecutors.has(step.executorId)
      ? candidates.find(id => id && id !== LAGENT_ID && !writeExecutors.has(id) && availableIds.includes(id))
      : '';
    const executorId = alternative || step.executorId;
    const targets = dependsOn.map(item => built[item - 1]).filter(Boolean);
    // verify 依赖文档目标时，验收要检查文档产物，而不是被项目里的 npm test 顶替。
    const targetArtifacts = kind === 'verify'
      ? [...new Set(targets
        .filter(item => item.kind === 'document' && (item.officeDoc || item.scope.includes('deliverables/**')))
        .flatMap(item => item.artifacts.length ? item.artifacts : officeArtifactsOf({ goal, workspaceProfile, analysisDeliverable })))]
      : [];
    const officeTarget = kind === 'verify' && targetArtifacts.length > 0;
    const codeTargets = kind === 'verify'
      ? targets.filter(item => item.kind === 'implement').map(item => item.planIndex)
      : [];
    const inferred = kind === 'verify' && !officeTarget && projectRoot ? inferAcceptance({ root: projectRoot, goal, stepKind: 'verify' }) : null;
    steps.push({
      executorId,
      text,
      role: kind,
      ...(inferred?.kind === 'command' ? { verify: { command: inferred.command, timeoutMs: inferred.timeoutMs } } : {}),
      dependsOn: [...new Set(dependsOn)].slice(0, 3),
      ...(scope.length ? { scope } : {}),
      ...(officeTarget ? { officeArtifacts: targetArtifacts } : officeDoc && artifacts.length ? { officeArtifacts: artifacts } : {}),
      executorInput: stepInput(executorId, [
        `整个任务：${goal}`,
        `你负责的部分：${text}`,
        ...(officeDoc ? [`用可用的写文档工具（write_docx/write_pptx/write_xlsx）直接生成 ${artifacts.join('/') || '办公文档'} 文件，不要只交 Markdown。`] : []),
        '只做你这一部分，不要替别人改他要负责的文件。只判断你负责的部分：你负责的部分完成即输出 done:true，队友负责的部分未完成不算你这一步失败。做完用几句话说清改了哪些文件、怎么验证的、还有什么没做完。'
      ].join('\n\n'), kind)
    });
    built.push({ kind, officeDoc, scope, artifacts, planIndex });
    // 同一个 verify 同时覆盖代码和文档时拆出独立代码验收，避免文档产物验收吞掉测试命令。
    if (officeTarget && codeTargets.length) {
      const codeInferred = projectRoot ? inferAcceptance({ root: projectRoot, goal, stepKind: 'verify' }) : null;
      extraVerifies.push({
        executorId,
        text: `代码验收：${text}`,
        role: 'verify',
        dependsOn: [0, ...codeTargets].slice(0, 3),
        ...(codeInferred?.kind === 'command' ? { verify: { command: codeInferred.command, timeoutMs: codeInferred.timeoutMs } } : {}),
        executorInput: stepInput(executorId, [
          `整个任务：${goal}`,
          `你负责代码验收：${text}`,
          '运行项目适用的测试或构建命令，核对代码产出；不要只看文档。',
          '给出明确结论：通过、有条件通过或不通过。'
        ].join('\n\n'), 'verify')
      });
    }
  });
  const extraIndices = [];
  extraVerifies.forEach(step => { extraIndices.push(steps.length); steps.push(step); });
  const bodyIndices = body.map((_, index) => index + 1);
  const verifyDeps = [...bodyIndices.filter(index => steps[index]?.role === 'verify'), ...extraIndices];
  steps.push({
    executorId: LAGENT_ID,
    text: '汇总结果与下一步',
    role: 'synthesis',
    // DAG 单步最多 3 个依赖：有验收就等验收，没有验收就等最后几个工作步骤。
    dependsOn: (verifyDeps.length ? verifyDeps : bodyIndices).slice(-3),
    executorInput: synthesisInput(body.map(step => step.executorId))
  });
  return steps;
}
