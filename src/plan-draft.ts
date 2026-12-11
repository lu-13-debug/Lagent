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
