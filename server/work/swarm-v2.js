// Swarm 编排 v2（默认关闭）：把主智能体的任务图规划成可审计的步骤依赖图。
// 只做规划、校验与冲突检测，不新造调度器：输出的 planInput 可直接交给现有 startPlan / 工单 / worktree。
export const SWARM_V2_FLAG = 'LAGENT_SWARM_V2';
export const SWARM_LIMITS = Object.freeze({
  maxSteps: 10,
  maxDepth: 4,
  maxParallel: 4,
  maxWallMs: 30 * 60 * 1000,
  maxTokens: 200_000,
  maxReworkRounds: 2
});
export const SWARM_ROLES = Object.freeze(['research', 'implement', 'verify', 'integrate', 'document']);
const COMPLEX_HINT = /同时|并行|多个|模块|前端|后端|重构|迁移|全栈|集成|测试|文档|接口|数据库|大部|系统|平台|全面/;
const WRITE_ROLES = new Set(['implement', 'document']);

const error = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (value, max = 400) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function swarmEnabled(environment = process.env) {
  if (String(environment?.[SWARM_V2_FLAG] ?? '').trim() === '1') return true;
  // Preset「团队」开启 Swarm v2；其它 Preset 保持关闭。
  return String(environment?.LAGENT_PRESET ?? '').trim().toLowerCase() === 'team';
}

export function isSimpleGoal(goal) {
  const value = text(goal, 4000);
  if (value.length <= 60 && !COMPLEX_HINT.test(value)) return true;
  return false;
}

function normalizeScope(value) {
  const list = Array.isArray(value) ? value.map(item => text(item, 120)).filter(Boolean) : [];
  return [...new Set(list)].slice(0, 6);
}

// 路径范围是否重叠：支持 ** 通配、目录前缀与首段目录相等（src/a 与 src/b 视为同一模块，避免并行改同目录）。
export function scopesOverlap(left, right) {
  if (!left.length || !right.length) return true; // 没写范围视为可能碰到任何文件，不能并行。
  const norm = item => item.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const hit = (a, b) => {
    const one = norm(a);
    const two = norm(b);
    if (!one || !two) return true;
    if (one === two) return true;
    if (one.endsWith('/**') && (two === one.slice(0, -3) || two.startsWith(`${one.slice(0, -2)}/`))) return true;
    if (two.endsWith('/**') && (one === two.slice(0, -3) || one.startsWith(`${two.slice(0, -2)}/`))) return true;
    if (one.endsWith('**') && two.startsWith(one.slice(0, -2))) return true;
    if (two.endsWith('**') && one.startsWith(two.slice(0, -2))) return true;
    if (one.startsWith(`${two}/`) || two.startsWith(`${one}/`)) return true;
    return false;
  };
  return left.some(one => right.some(two => hit(one, two)));
}

function normalizeStep(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw error(`第 ${index + 1} 步必须是对象`, 400);
  const title = text(raw.title || raw.text || raw.goal, 300);
  if (!title) throw error(`第 ${index + 1} 步缺少标题`, 400);
  const role = SWARM_ROLES.includes(raw.role) ? raw.role : 'implement';
  const executorId = text(raw.executorId || raw.targetId, 60) || 'model';
  const dependsOn = Array.isArray(raw.dependsOn)
    ? [...new Set(raw.dependsOn.map(Number))].filter(item => Number.isInteger(item) && item >= 0 && item < index).sort((a, b) => a - b)
    : [];
  if (Array.isArray(raw.dependsOn) && raw.dependsOn.some(item => !Number.isInteger(item) || item < 0 || item >= index)) {
    throw error(`第 ${index + 1} 步依赖必须引用更早步骤`, 400);
  }
  const scope = normalizeScope(raw.scope);
  const acceptance = raw.acceptance && typeof raw.acceptance === 'object' && !Array.isArray(raw.acceptance) ? raw.acceptance : {};
  const commands = Array.isArray(acceptance.commands) ? acceptance.commands.map(item => text(item, 200)).filter(Boolean).slice(0, 6) : [];
  const criteria = Array.isArray(acceptance.criteria) ? acceptance.criteria.map(item => text(item, 200)).filter(Boolean).slice(0, 6) : [];
  return {
    index,
    title,
    role,
    executorId,
    dependsOn,
    scope,
    write: raw.write === true || (raw.write !== false && WRITE_ROLES.has(role)),
    acceptance: { commands, criteria },
    budgetTokens: Number.isSafeInteger(raw.budgetTokens) && raw.budgetTokens > 0 ? Math.min(raw.budgetTokens, SWARM_LIMITS.maxTokens) : 0
  };
}

function depthOf(steps, index, memo = new Map()) {
  if (memo.has(index)) return memo.get(index);
  const own = steps[index];
  const depth = own.dependsOn.length ? 1 + Math.max(...own.dependsOn.map(dep => depthOf(steps, dep, memo))) : 1;
  memo.set(index, depth);
  return depth;
}

// 同层且互不依赖的步骤才会并行；并行步骤范围重叠时自动串行（把先出现的步骤加为依赖）。
function resolveParallelConflicts(steps, { autoSerialize = true, strict = false } = {}) {
  const conflicts = [];
  for (let later = 0; later < steps.length; later += 1) {
    for (let earlier = 0; earlier < later; earlier += 1) {
      if (steps[later].dependsOn.includes(earlier)) continue;
      if (!scopesOverlap(steps[earlier].scope, steps[later].scope)) continue;
      // 已有传递依赖的步骤本来就串行，不算冲突。
      const reachable = (from, target, seen = new Set()) => {
        if (from === target) return true;
        if (seen.has(from)) return false;
        seen.add(from);
        return steps[from].dependsOn.some(dep => reachable(dep, target, seen));
      };
      if (reachable(later, earlier)) continue;
      conflicts.push({ earlier, later, earlierTitle: steps[earlier].title, laterTitle: steps[later].title, earlierScope: steps[earlier].scope, laterScope: steps[later].scope });
    }
  }
  if (conflicts.length && strict) throw error(`并行步骤范围冲突：${conflicts.map(item => `${item.earlierTitle} ↔ ${item.laterTitle}`).join('；')}`, 409);
  if (autoSerialize) {
    for (const conflict of conflicts) {
      const step = steps[conflict.later];
      if (!step.dependsOn.includes(conflict.earlier)) step.dependsOn = [...step.dependsOn, conflict.earlier].sort((a, b) => a - b);
    }
  }
  return conflicts;
}

function defaultSwarmSteps(goal) {
  return [
    { title: `分析现状与拆分：${goal.slice(0, 80)}`, role: 'research', executorId: 'model', scope: ['docs/**'], dependsOn: [] },
    { title: `实现核心改动：${goal.slice(0, 80)}`, role: 'implement', executorId: 'model', scope: ['src/**', 'app/**'], dependsOn: [0], acceptance: { criteria: ['只改负责范围内的文件', '给出改动摘要与验证方式'] } }
  ];
}

function ensureIntegrationStep(steps, { controllerId = 'model', warning } = {}) {
  const hasIntegration = steps.some(step => step.role === 'integrate' || /^集成/.test(step.title) || /integration/i.test(step.title));
  if (hasIntegration) return { steps, added: false };
  const workIndices = steps.map((_, index) => index);
  const step = {
    index: steps.length,
    title: '集成并运行测试',
    role: 'integrate',
    executorId: controllerId,
    dependsOn: workIndices,
    scope: ['integration'],
    write: true,
    acceptance: { commands: ['npm test'], criteria: ['集成所有子任务结果', '运行测试并汇总失败项'] },
    budgetTokens: 0
  };
  warning.push('主智能体集成与测试步骤缺失，已自动补齐');
  return { steps: [...steps, step], added: true };
}

export function buildSwarmPlan({
  goal,
  preset = 'team',
  steps: rawSteps,
  budget,
  solo = false,
  isolate,
  strict = false,
  autoSerialize = true,
  controllerId = 'model',
  presetSettings = {}
} = {}) {
  const goalText = text(goal, 4000);
  if (!goalText) throw error('Swarm 规划需要任务目标', 400);
  const warnings = [];
  const totalBudget = Number.isSafeInteger(budget) && budget > 0 ? budget : SWARM_LIMITS.maxTokens;
  if (totalBudget > SWARM_LIMITS.maxTokens) throw error(`团队预算不能超过 ${SWARM_LIMITS.maxTokens} tokens`, 400);
  const provideSteps = Array.isArray(rawSteps) && rawSteps.length > 0;
  const simple = !solo && !provideSteps && isSimpleGoal(goalText);
  if (simple) {
    return {
      enabled: true,
      mode: 'single',
      reason: '任务简单，默认单 Agent，不启用群体协作',
      isolation: 'shared',
      worktreeRequired: false,
      limits: SWARM_LIMITS,
      budget: { totalTokens: Math.min(totalBudget, 60_000), wallMs: SWARM_LIMITS.maxWallMs },
      steps: [{ index: 0, title: goalText.slice(0, 200), role: 'implement', executorId: controllerId, dependsOn: [], scope: [], write: false, acceptance: { commands: [], criteria: [] }, budgetTokens: Math.min(totalBudget, 60_000) }],
      conflicts: [],
      warnings
    };
  }
  if (rawSteps && rawSteps.length > SWARM_LIMITS.maxSteps) throw error(`任务图最多 ${SWARM_LIMITS.maxSteps} 步`, 400);
  let steps = provideSteps ? rawSteps.map((step, index) => normalizeStep(step, index)) : defaultSwarmSteps(goalText).map((step, index) => normalizeStep(step, index));
  if (steps.length > SWARM_LIMITS.maxSteps) throw error(`任务图最多 ${SWARM_LIMITS.maxSteps} 步`, 400);
  const integrated = ensureIntegrationStep(steps, { controllerId, warning: warnings });
  steps = integrated.steps;
  if (steps.length > SWARM_LIMITS.maxSteps) throw error(`加入集成与测试步骤后超过 ${SWARM_LIMITS.maxSteps} 步上限`, 400);
  const memo = new Map();
  const depth = Math.max(...steps.map((_, index) => depthOf(steps, index, memo)));
  if (depth > SWARM_LIMITS.maxDepth) throw error(`任务图深度 ${depth} 超过上限 ${SWARM_LIMITS.maxDepth}`, 400);
  const conflicts = resolveParallelConflicts(steps, { autoSerialize, strict });
  if (conflicts.length) warnings.push(`检测到 ${conflicts.length} 组并行范围重叠，已自动串行（scope 互斥）`);
  const levels = new Map();
  for (let index = 0; index < steps.length; index += 1) {
    const level = depthOf(steps, index, memo);
    levels.set(level, [...(levels.get(level) || []), index]);
  }
  const maxLevelWidth = Math.max(...[...levels.values()].map(list => list.length));
  if (maxLevelWidth > SWARM_LIMITS.maxParallel) throw error(`同级并行步骤 ${maxLevelWidth} 个，超过并发上限 ${SWARM_LIMITS.maxParallel}`, 400);
  const perStep = Math.max(1, Math.floor(totalBudget / Math.max(1, steps.length)));
  steps = steps.map(step => ({ ...step, budgetTokens: step.budgetTokens || perStep }));
  // 写任务默认 worktree/分支隔离；Preset 显式关闭（presetSettings.swarmWorktree === false 或 isolate === false）时共享目录。
  const worktreeSetting = presetSettings.swarmWorktree !== false && isolate !== false;
  const worktreeRequired = steps.some(step => step.write);
  const isolation = worktreeSetting && worktreeRequired ? 'worktree' : 'shared';
  if (isolation === 'shared' && worktreeRequired && presetSettings.swarmWorktree === false) warnings.push('Preset 已关闭 worktree 隔离：写任务将直接在项目目录执行');
  const planInput = {
    goal: goalText,
    autoRun: false,
    steps: steps.map(step => ({
      targetId: step.executorId,
      text: step.acceptance.commands.length || step.acceptance.criteria.length
        ? `${step.title}\n\n【验收】${[...step.acceptance.criteria, ...step.acceptance.commands.map(command => `命令：${command}`)].join('；')}`
        : step.title,
      ...(step.scope.length ? { scope: step.scope } : {}),
      dependsOn: step.dependsOn,
      role: step.role
    }))
  };
  return {
    enabled: true,
    mode: 'swarm',
    reason: '任务包含多个模块/阶段，建议主智能体拆分后并行协作并统一集成测试',
    preset,
    isolation,
    worktreeRequired,
    limits: SWARM_LIMITS,
    budget: { totalTokens: totalBudget, wallMs: SWARM_LIMITS.maxWallMs },
    steps,
    levels: [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([level, indices]) => ({ level, steps: indices })),
    conflicts,
    planInput,
    warnings
  };
}

// 合并前冲突检测：多个工作区改动同一文件时暂停并列出；无冲突返回空数组。
export function detectMergeConflicts(workspaces = []) {
  const rows = (Array.isArray(workspaces) ? workspaces : [])
    .filter(item => item && typeof item === 'object' && Array.isArray(item.files))
    .map(item => ({ id: text(item.id, 80) || 'workspace', files: [...new Set(item.files.map(file => text(file, 300)).filter(Boolean))] }));
  const conflicts = [];
  for (let left = 0; left < rows.length; left += 1) {
    for (let right = left + 1; right < rows.length; right += 1) {
      const shared = rows[left].files.filter(file => rows[right].files.includes(file));
      if (shared.length) conflicts.push({ a: rows[left].id, b: rows[right].id, files: shared.slice(0, 50) });
    }
  }
  return { conflicts, pause: conflicts.length > 0, message: conflicts.length ? `检测到 ${conflicts.length} 组工作区改动同一文件，合并已暂停，请先人工解决冲突` : '未检测到合并冲突' };
}

// 失败降级为草稿：明示未完成，不伪造成功报告。
export function degradeSwarmResult({ goal = '', steps = [], failedStep = null, reason = '' } = {}) {
  const list = Array.isArray(steps) ? steps : [];
  const done = list.filter(step => step && step.status === 'completed').length;
  return {
    status: 'draft',
    degraded: true,
    goal: text(goal, 400),
    completedSteps: done,
    totalSteps: list.length,
    failedStep: failedStep && typeof failedStep === 'object' ? { index: failedStep.index, title: text(failedStep.title, 200) } : null,
    reason: text(reason, 400) || '团队编排未完成，已降级为草稿',
    notice: `团队编排未全部完成（${done}/${list.length}），已降级为草稿；已完成步骤的产物保留，请人工检查后再继续。`,
    acceptance: { passed: false }
  };
}

export function createSwarmService({
  projects,
  environment = process.env,
  enabled = swarmEnabled(environment),
  now = () => new Date().toISOString()
} = {}) {
  if (!projects || typeof projects.getProject !== 'function') throw new TypeError('Swarm 服务需要项目查询');
  function requireEnabled() {
    if (!enabled) throw error('Swarm 编排 v2 未开启（设置 LAGENT_SWARM_V2=1 或 Preset 团队）', 403);
  }
  function projectOf(projectId) {
    const project = projects.getProject(projectId);
    if (!project) throw error('项目不存在', 404);
    return project;
  }
  return {
    status() {
      return { enabled, flag: SWARM_V2_FLAG, preset: text(environment?.LAGENT_PRESET, 40) || null, limits: SWARM_LIMITS, roles: SWARM_ROLES };
    },
    analyze(projectId, input = {}) {
      requireEnabled();
      projectOf(projectId);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('Swarm 规划参数必须为对象', 400);
      const result = buildSwarmPlan({
        goal: input.goal,
        preset: text(input.preset, 40) || 'team',
        steps: input.steps,
        budget: input.budget,
        solo: input.solo === true,
        isolate: input.isolate,
        strict: input.strict === true,
        autoSerialize: input.autoSerialize !== false,
        controllerId: text(input.controllerId, 60) || 'model',
        presetSettings: input.presetSettings && typeof input.presetSettings === 'object' ? input.presetSettings : {}
      });
      return { ...result, projectId, analyzedAt: now() };
    },
    conflicts(input = {}) {
      requireEnabled();
      return detectMergeConflicts(input?.workspaces);
    },
    degrade(input = {}) {
      requireEnabled();
      return degradeSwarmResult(input || {});
    }
  };
}
