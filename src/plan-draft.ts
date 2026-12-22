import type { WorkTaskContract, WorkVerifySpec } from './superagent';

/** 计划创建前的本地草稿：保留规划器给出的契约与验收，批准后再锁定。 */
export type PlanStepDraft = {
  executorId: string;
  text: string;
  dependsOn: number[];
  windowHandle: string;
  scope: string[];
  verify: WorkVerifySpec | null;
  verifyOff: boolean;
  contract: WorkTaskContract | null;
  dropped: { text: string; reason: string; at: number }[];
};

type WindowChoice = { id: string; process?: string; title?: string };
type BuildOptions = {
  goal: string;
  wantsPrompt: (executorId: string) => boolean;
  isWindowAgent: (executorId: string) => boolean;
  windows: WindowChoice[];
};

function texts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
    : [];
}

function contractOf(value: unknown): WorkTaskContract | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as WorkTaskContract;
  return {
    ...(typeof raw.objective === 'string' ? { objective: raw.objective } : {}),
    inputs: texts(raw.inputs),
    constraints: texts(raw.constraints),
    acceptance: texts(raw.acceptance),
    deliverables: texts(raw.deliverables),
    tools: texts(raw.tools)
  };
}

export function emptyPlanStep(executorId = ''): PlanStepDraft {
  return {
    executorId,
    text: '',
    dependsOn: [],
    windowHandle: '',
    scope: [],
    verify: null,
    verifyOff: false,
    contract: null,
    dropped: []
  };
}

/** 把 AI 规划结果转成草稿；范围、契约、验收命令都原样保留。 */
export function draftFromSuggestion(
  step: {
    executorId?: unknown;
    text?: unknown;
    dependsOn?: unknown;
    scope?: unknown;
    verify?: unknown;
    contract?: unknown;
    executorInput?: { handle?: unknown } | null;
  },
  options: { defaultExecutor: string; isWindowAgent: (id: string) => boolean; windows: WindowChoice[] }
): PlanStepDraft {
  const executorId = typeof step.executorId === 'string' && step.executorId.trim() ? step.executorId : options.defaultExecutor;
  const dependsOn = Array.isArray(step.dependsOn)
    ? step.dependsOn.filter(index => Number.isInteger(index) && index >= 0) as number[]
    : [];
  const handle = step.executorInput?.handle;
  const windowAgent = options.isWindowAgent(executorId);
  const verify = step.verify && typeof step.verify === 'object' && typeof (step.verify as WorkVerifySpec).command === 'string'
    ? step.verify as WorkVerifySpec
    : null;
  return {
    executorId,
    text: typeof step.text === 'string' ? step.text : '',
    dependsOn,
    windowHandle: windowAgent ? String(handle ?? options.windows[0]?.id ?? '') : '',
    scope: texts(step.scope),
    verify,
    verifyOff: false,
    contract: contractOf(step.contract),
    dropped: []
  };
}

export function checklistOf(draft: PlanStepDraft): string[] {
  return draft.contract?.acceptance || [];
}

/** 勾掉一条不适用项；原因稍后必填，提交时写进 constraint，避免静默删除。 */
export function dropChecklistItem(draft: PlanStepDraft, index: number): PlanStepDraft {
  const items = checklistOf(draft);
  const text = items[index];
  if (!text || !draft.contract) return draft;
  return {
    ...draft,
    contract: { ...draft.contract, acceptance: items.filter((_, current) => current !== index) },
    dropped: [...draft.dropped.filter(item => item.text !== text), { text, reason: '', at: index }]
  };
}

export function restoreChecklistItem(draft: PlanStepDraft, text: string): PlanStepDraft {
  if (!draft.contract) return draft;
  const acceptance = checklistOf(draft);
  const removed = draft.dropped.find(item => item.text === text);
  const restored = acceptance.includes(text) ? acceptance : [...acceptance];
  if (!acceptance.includes(text)) restored.splice(Math.min(removed?.at ?? restored.length, restored.length), 0, text);
  return {
    ...draft,
    contract: { ...draft.contract, acceptance: restored },
    dropped: draft.dropped.filter(item => item.text !== text)
  };
}

export function setDropReason(draft: PlanStepDraft, text: string, reason: string): PlanStepDraft {
  return { ...draft, dropped: draft.dropped.map(item => item.text === text ? { ...item, reason } : item) };
}

export function validatePlanDrafts(drafts: PlanStepDraft[]): string {
  if (drafts.some(draft => draft.dropped.some(item => !item.reason.trim()))) return '勾掉清单项要填原因';
  return '';
}

/** 组装提交给 POST /api/work/plans 的步骤；契约是唯一清单来源，不再另造一份。 */
export function contractForPayload(draft: PlanStepDraft): WorkTaskContract | null {
  if (!draft.contract) return null;
  const contract: WorkTaskContract = {
    ...(draft.contract.objective ? { objective: draft.contract.objective } : {}),
    inputs: [...(draft.contract.inputs || [])],
    constraints: [
      ...(draft.contract.constraints || []),
      ...draft.dropped.filter(item => item.reason.trim()).map(item => `不适用：${item.text}（${item.reason.trim()}）`)
    ],
    acceptance: [...(draft.contract.acceptance || [])],
    deliverables: [...(draft.contract.deliverables || [])],
    tools: [...(draft.contract.tools || [])],
    ...(draft.contract.budget ? { budget: draft.contract.budget } : {}),
    ...(draft.contract.deadlineMs ? { deadlineMs: draft.contract.deadlineMs } : {}),
    ...(draft.contract.report ? { report: draft.contract.report } : {})
  };
  const empty = !contract.objective && !contract.inputs?.length && !contract.constraints?.length
    && !contract.acceptance?.length && !contract.deliverables?.length && !contract.tools?.length
    && !contract.budget && !contract.deadlineMs && !contract.report;
  return empty ? null : contract;
}

export const PLAN_DRAFT_VERSION = 1;
export const PLAN_DRAFT_KEY_PREFIX = `lagent.plan.draft.v${PLAN_DRAFT_VERSION}.`;
export const PLAN_STEP_MAX = 8;

export type StoredPlanDraft = {
  version: number;
  id: string;
  projectId: string;
  goal: string;
  autoRun: boolean;
  suggestionId: string;
  steps: PlanStepDraft[];
  savedAt: string;
};

export type PlanDraftInput = {
  id?: string;
  projectId?: string;
  goal: string;
  autoRun: boolean;
  suggestionId?: string;
  steps: PlanStepDraft[];
  savedAt?: string;
};

export function planDraftStorageKey(projectId: string | undefined, id: string) {
  return `${PLAN_DRAFT_KEY_PREFIX}${encodeURIComponent(projectId || 'default')}.${encodeURIComponent(id)}`;
}

/** 写入 localStorage 的字符串：带版本号，只保留可恢复的字段。 */
export function draftToStorage(draft: PlanDraftInput): string {
  const payload: StoredPlanDraft = {
    version: PLAN_DRAFT_VERSION,
    id: draft.id || `draft-${Date.now()}`,
    projectId: draft.projectId || '',
    goal: draft.goal || '',
    autoRun: draft.autoRun !== false,
    suggestionId: draft.suggestionId || '',
    steps: (Array.isArray(draft.steps) ? draft.steps : []).slice(0, PLAN_STEP_MAX).map(sanitizeStepDraft),
    savedAt: draft.savedAt || new Date().toISOString()
  };
  return JSON.stringify(payload);
}

function stringList(value: unknown, max = 30): string[] {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()).slice(0, max).map(item => item.trim()) : [];
}

function sanitizeStepDraft(value: unknown): PlanStepDraft {
  const raw = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Partial<PlanStepDraft>;
  const base = emptyPlanStep(typeof raw.executorId === 'string' ? raw.executorId : '');
  const contract = contractOf(raw.contract);
  const verify = raw.verify && typeof raw.verify === 'object' && typeof (raw.verify as WorkVerifySpec).command === 'string'
    ? raw.verify as WorkVerifySpec
    : null;
  const dropped = Array.isArray(raw.dropped)
    ? raw.dropped
      .filter(item => item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string')
      .slice(0, 20)
      .map(item => ({ text: String((item as { text: string }).text), reason: typeof (item as { reason?: unknown }).reason === 'string' ? String((item as { reason: string }).reason) : '', at: Number.isFinite((item as { at?: unknown }).at) ? Number((item as { at: number }).at) : 0 }))
    : [];
  return {
    ...base,
    text: typeof raw.text === 'string' ? raw.text : '',
    dependsOn: Array.isArray(raw.dependsOn) ? [...new Set(raw.dependsOn.filter(item => Number.isInteger(item) && item >= 0))] as number[] : [],
    windowHandle: typeof raw.windowHandle === 'string' ? raw.windowHandle : '',
    scope: stringList(raw.scope),
    verify,
    verifyOff: raw.verifyOff === true,
    contract,
    dropped
  };
}

/** 读取并校验草稿；版本不符、JSON 损坏或结构不对返回 null，不让坏数据卡死编辑器。 */
export function draftFromStorage(raw: string | null | undefined): StoredPlanDraft | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPlanDraft> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== PLAN_DRAFT_VERSION) return null;
    if (!Array.isArray(parsed.steps) || !parsed.steps.length) return null;
    return {
      version: PLAN_DRAFT_VERSION,
      id: typeof parsed.id === 'string' && parsed.id ? parsed.id : `draft-${Date.now()}`,
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
      goal: typeof parsed.goal === 'string' ? parsed.goal : '',
      autoRun: parsed.autoRun !== false,
      suggestionId: typeof parsed.suggestionId === 'string' ? parsed.suggestionId : '',
      steps: parsed.steps.slice(0, PLAN_STEP_MAX).map(sanitizeStepDraft),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : ''
    };
  } catch {
    return null;
  }
}

export function readPlanDraft(storage: Pick<Storage, 'getItem'>, projectId: string | undefined, id: string): StoredPlanDraft | null {
  try { return draftFromStorage(storage.getItem(planDraftStorageKey(projectId, id))); }
  catch { return null; }
}

export function writePlanDraft(storage: Pick<Storage, 'setItem'>, draft: PlanDraftInput) {
  try {
    const id = draft.id || `draft-${Date.now()}`;
    storage.setItem(planDraftStorageKey(draft.projectId, id), draftToStorage({ ...draft, id }));
    return id;
  } catch {
    return draft.id || '';
  }
}

export function clearPlanDraft(storage: Pick<Storage, 'removeItem'>, projectId: string | undefined, id: string) {
  try { storage.removeItem(planDraftStorageKey(projectId, id)); } catch { /* 隐私模式忽略。 */ }
}

export function planDraftLatestKey(projectId: string | undefined) {
  return `${PLAN_DRAFT_KEY_PREFIX}${encodeURIComponent(projectId || 'default')}.latest`;
}

/** 记住这个项目最近一次编辑的草稿 id，刷新或重新进入编辑器时可以恢复。 */
export function rememberLatestPlanDraft(storage: Pick<Storage, 'setItem'>, projectId: string | undefined, id: string) {
  try { storage.setItem(planDraftLatestKey(projectId), id); } catch { /* 隐私模式忽略。 */ }
}

export function readLatestPlanDraft(storage: Pick<Storage, 'getItem'>, projectId: string | undefined): StoredPlanDraft | null {
  try {
    const id = storage.getItem(planDraftLatestKey(projectId));
    if (!id) return null;
    return readPlanDraft(storage, projectId, id);
  } catch { return null; }
}

export function clearLatestPlanDraft(storage: Pick<Storage, 'removeItem'>, projectId: string | undefined) {
  try { storage.removeItem(planDraftLatestKey(projectId)); } catch { /* 隐私模式忽略。 */ }
}

export function buildPlanPayload(steps: PlanStepDraft[], options: BuildOptions): {
  executorId: string;
  text: string;
  executorInput?: unknown;
  dependsOn?: number[];
  scope?: string[];
  verify?: WorkVerifySpec;
  contract?: WorkTaskContract;
}[] {
  const goal = options.goal.trim();
  return steps.map(step => {
    const text = step.text.trim() || goal;
    const window = options.isWindowAgent(step.executorId);
    const handle = Number(step.windowHandle);
    const windowChoice = options.windows.find(item => item.id === step.windowHandle);
    const executorInput = window
      ? {
          handle,
          text,
          submit: true,
          ...(windowChoice?.process ? { process: windowChoice.process } : {}),
          ...(windowChoice?.title ? { title: windowChoice.title } : {})
        }
      : options.wantsPrompt(step.executorId)
        ? { prompt: text }
        : null;
    const verify = step.verify && !step.verifyOff && step.verify.command.trim() ? step.verify : null;
    const contract = contractForPayload(step);
    return {
      executorId: step.executorId,
      text,
      ...(executorInput ? { executorInput } : {}),
      ...(step.dependsOn.length ? { dependsOn: step.dependsOn } : {}),
      ...(step.scope.length ? { scope: step.scope } : {}),
      ...(verify ? { verify } : {}),
      ...(contract ? { contract } : {})
    };
  });
}
