import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertTriangle, ArrowLeft, Plus, RefreshCw, Save, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { api } from '../../api';
import { decisionRuleDraft } from '../../superagent';
import type { WorkPlan, WorkRouting, WorkTaskAnalysis } from '../../superagent';
import { RoutingCard } from '../../RoutingCard';
import {
  PLAN_STEP_MAX, buildPlanPayload, checklistOf, clearLatestPlanDraft, clearPlanDraft, draftFromSuggestion,
  dropChecklistItem, emptyPlanStep, readLatestPlanDraft, readPlanDraft, rememberLatestPlanDraft, restoreChecklistItem,
  setDropReason, validatePlanDrafts, writePlanDraft, type PlanStepDraft
} from '../../plan-draft';
import { PageHeader } from '../../ui';
import '../../plan.css';

type AgentChoice = { id: string; name: string; status: string; capabilities?: string[] };
type WindowChoice = { id: string; handle: number; pid: number; process: string; title: string };
type SuggestionResult = {
  steps: { executorId: string; text: string; reason?: string; dependsOn?: number[]; scope?: string[]; executorInput?: { handle?: number; process?: string; title?: string }; verify?: { command: string; cwd?: string; expect?: string; timeoutMs?: number }; contract?: PlanStepDraft['contract'] }[];
  analysis?: WorkTaskAnalysis;
  routing?: WorkRouting;
  suggestionId?: string;
  autoDecision?: { mode?: string; decision?: string; applied?: boolean; ruleId?: string; action?: string; from?: string | null; confidence?: number; reason?: string } | null;
};

type PendingSuggestion = {
  drafts: PlanStepDraft[];
  routing: WorkRouting | null;
  analysis: WorkTaskAnalysis | null;
  suggestionId: string;
  autoDecision: SuggestionResult['autoDecision'];
};

type UndoSnapshot = {
  steps: PlanStepDraft[];
  suggestionId: string;
  suggestedSteps: PlanStepDraft[];
  routing: WorkRouting | null;
  analysis: WorkTaskAnalysis | null;
  autoDecision: SuggestionResult['autoDecision'];
};

const cloneSteps = (steps: PlanStepDraft[]) => steps.map(step => ({ ...step, dependsOn: [...step.dependsOn], scope: [...step.scope], dropped: step.dropped.map(item => ({ ...item })), verify: step.verify ? { ...step.verify } : null, contract: step.contract ? { ...step.contract } : null }));

const executorNameOf = (agents: AgentChoice[], id: string) => agents.find(agent => agent.id === id)?.name || id;

export function PlanEditor({ agents, allowedExecutors, windows, projects = [], initialGoal = '', initialProjectId = '', initialDraftId = '', notify, onCancel, onCreated }: {
  agents: AgentChoice[];
  allowedExecutors: string[];
  windows: WindowChoice[];
  projects?: { id: string; name: string }[];
  initialGoal?: string;
  initialProjectId?: string;
  initialDraftId?: string;
  notify: (text: string, error?: boolean) => void;
  onCancel: () => void;
  onCreated: (plan: WorkPlan) => void;
}) {
  const can = (id: string, capability: string) => Boolean(agents.find(agent => agent.id === id)?.capabilities?.includes(capability));
  const isWindowAgent = (id: string) => can(id, 'window');
  const wantsPrompt = (id: string) => can(id, 'stream-json') || can(id, 'jsonl');
  const targets = agents.filter(agent => allowedExecutors.includes(agent.id) && agent.status === 'available'
    && (can(agent.id, 'project-write') || can(agent.id, 'window'))
    && (!isWindowAgent(agent.id) || windows.length > 0));
  const defaultExecutor = targets.find(agent => can(agent.id, 'project-write'))?.id || targets[0]?.id || '';

  const [projectId, setProjectId] = useState(initialProjectId || '');
  const restoredRef = useRef<boolean>(false);
  const [draftId, setDraftId] = useState(() => {
    if (typeof window === 'undefined') return `draft-${Date.now().toString(36)}`;
    const storage = window.localStorage;
    const stored = initialDraftId ? readPlanDraft(storage, initialProjectId || '', initialDraftId) : readLatestPlanDraft(storage, initialProjectId || '');
    if (stored) restoredRef.current = true;
    return stored?.id || initialDraftId || `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  });
  const restored = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const storage = window.localStorage;
    return initialDraftId ? readPlanDraft(storage, initialProjectId || '', initialDraftId) : readLatestPlanDraft(storage, initialProjectId || '');
    // 只在首次渲染恢复草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [goal, setGoal] = useState(() => restored ? restored.goal : initialGoal);
  const [steps, setSteps] = useState<PlanStepDraft[]>(() => restored?.steps?.length ? restored.steps : [
    { ...emptyPlanStep(defaultExecutor), text: initialGoal },
    { ...emptyPlanStep(defaultExecutor), dependsOn: [0] }
  ]);
  const [autoRun, setAutoRun] = useState(() => restored ? restored.autoRun : true);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState('');
  const [stepErrors, setStepErrors] = useState<Record<number, string>>({});
  const [routing, setRouting] = useState<WorkRouting | null>(null);
  const [analysis, setAnalysis] = useState<WorkTaskAnalysis | null>(null);
  const [suggestionId, setSuggestionId] = useState(() => restored?.suggestionId || '');
  const [autoDecision, setAutoDecision] = useState<SuggestionResult['autoDecision']>(null);
  const [suggestedSteps, setSuggestedSteps] = useState<PlanStepDraft[]>([]);
  const [pendingSuggestion, setPendingSuggestion] = useState<PendingSuggestion | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  const [rulesEnabled, setRulesEnabled] = useState(false);
  const [rememberState, setRememberState] = useState<'idle' | 'saved' | 'dismissed'>('idle');
  const [savedAt, setSavedAt] = useState(() => restored?.savedAt || '');
  const [draftRestored] = useState(() => Boolean(restored));
  const latestDraft = useRef({ goal, steps, autoRun, suggestionId, projectId, draftId });
  latestDraft.current = { goal, steps, autoRun, suggestionId, projectId, draftId };

  useEffect(() => {
    let alive = true;
    void api.workDecisionRules(projectId || undefined).then(result => { if (alive) setRulesEnabled(result.enabled === true); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  const persist = (manual = false) => {
    try {
      const current = latestDraft.current;
      if (!current.goal.trim() && !current.steps.some(step => step.text.trim())) return;
      writePlanDraft(window.localStorage, {
        id: current.draftId, projectId: current.projectId, goal: current.goal, autoRun: current.autoRun,
        suggestionId: current.suggestionId, steps: current.steps
      });
      rememberLatestPlanDraft(window.localStorage, current.projectId, current.draftId);
      setSavedAt(new Date().toISOString());
      if (manual) notify('草稿已保存');
    } catch { /* 隐私模式忽略。 */ }
  };

  useEffect(() => {
    if (!goal.trim() && !steps.some(step => step.text.trim())) return;
    const timer = setTimeout(() => persist(false), 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal, steps, autoRun, suggestionId, projectId]);

  const changedExecutor = suggestedSteps.length ? steps.find((step, index) => suggestedSteps[index] && step.executorId !== suggestedSteps[index].executorId)?.executorId || '' : '';
  const changedFromSuggestion = suggestedSteps.length > 0 && (steps.length !== suggestedSteps.length || steps.some((step, index) => !suggestedSteps[index] || step.executorId !== suggestedSteps[index].executorId || step.text !== suggestedSteps[index].text || step.dependsOn.join(',') !== suggestedSteps[index].dependsOn.join(',')));
  const rememberAction = changedExecutor || steps[0]?.executorId || '';
  const rememberChoice = async (scope: 'project' | 'all' | 'none') => {
    const draft = decisionRuleDraft({ goal, action: rememberAction, scope, projectId: projectId || undefined });
    if (scope === 'none' || !draft) { setRememberState('dismissed'); return; }
    try {
      await api.workCreateDecisionRule(draft);
      setRememberState('saved');
    } catch (cause) { setError((cause as Error).message); }
  };

  const update = (index: number, patch: Partial<PlanStepDraft>) => {
    setSteps(previous => previous.map((step, current) => current === index ? { ...step, ...patch } : step));
    setStepErrors(previous => { if (!previous[index]) return previous; const next = { ...previous }; delete next[index]; return next; });
  };
  const apply = (index: number, change: (step: PlanStepDraft) => PlanStepDraft) => {
    setSteps(previous => previous.map((step, current) => current === index ? change(step) : step));
    setStepErrors(previous => { if (!previous[index]) return previous; const next = { ...previous }; delete next[index]; return next; });
  };

  const applySuggestion = (pending: PendingSuggestion) => {
    setUndoSnapshot({
      steps: cloneSteps(steps), suggestionId, suggestedSteps: cloneSteps(suggestedSteps),
      routing, analysis, autoDecision: autoDecision || null
    });
    setSteps(cloneSteps(pending.drafts));
    setSuggestedSteps(cloneSteps(pending.drafts));
    setSuggestionId(pending.suggestionId);
    setRouting(pending.routing);
    setAnalysis(pending.analysis);
    setAutoDecision(pending.autoDecision || null);
    setPendingSuggestion(null);
    setRememberState('idle');
    setStepErrors({});
    setError('');
  };

  const suggest = async () => {
    const value = goal.trim();
    if (!value || suggesting) return;
    if (!targets.length) { setError('没有可用的执行器，先到 Agents 页启用一个支持项目写入的 Agent。'); return; }
    setSuggesting(true); setError('');
    try {
      const result = await api.suggestWorkPlan(value, targets.map(target => target.id), undefined, projectId || undefined) as SuggestionResult;
      const drafts = result.steps.map(step => draftFromSuggestion(step, { defaultExecutor, isWindowAgent, windows }));
      const pending: PendingSuggestion = {
        drafts, routing: result.routing || null, analysis: result.analysis || null,
        suggestionId: result.suggestionId || '', autoDecision: result.autoDecision || null
      };
      if (steps.some(step => step.text.trim() || step.contract || step.verify)) setPendingSuggestion(pending);
      else applySuggestion(pending);
    } catch (cause) { setError((cause as Error).message); }
    finally { setSuggesting(false); }
  };

  const undoPlanning = () => {
    if (!undoSnapshot) return;
    setSteps(cloneSteps(undoSnapshot.steps));
    setSuggestionId(undoSnapshot.suggestionId);
    setSuggestedSteps(cloneSteps(undoSnapshot.suggestedSteps));
    setRouting(undoSnapshot.routing);
    setAnalysis(undoSnapshot.analysis);
    setAutoDecision(undoSnapshot.autoDecision || null);
    setUndoSnapshot(null);
    setRememberState('idle');
    notify('已撤销到规划前');
  };

  const validate = () => {
    const nextStepErrors: Record<number, string> = {};
    const top: string[] = [];
    if (!goal.trim()) top.push('请填写计划目标。');
    if (steps.length < 2) top.push('至少需要 2 个步骤。');
    if (steps.length > PLAN_STEP_MAX) top.push(`最多 ${PLAN_STEP_MAX} 步。`);
    steps.forEach((step, index) => {
      const issues: string[] = [];
      if (!step.executorId) issues.push('请选择执行器。');
      else if (isWindowAgent(step.executorId) && !step.windowHandle) issues.push('请选择目标窗口。');
      if (!step.text.trim()) issues.push('请填写这一步要做什么。');
      if (step.dependsOn.some(item => !Number.isInteger(item) || item < 0 || item >= index)) issues.push('依赖只能指向更早的步骤。');
      if (validatePlanDrafts([step])) issues.push(validatePlanDrafts([step]));
      if (issues.length) nextStepErrors[index] = issues.join(' ');
    });
    const stepCount = Object.keys(nextStepErrors).length;
    if (stepCount) top.push(`底部有 ${stepCount} 个步骤需要修正。`);
    setStepErrors(nextStepErrors);
    return { top: top.join(' '), perStep: nextStepErrors };
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const checked = validate();
    if (checked.top) { setError(checked.top); return; }
    setBusy(true); setError('');
    try {
      const payload = buildPlanPayload(steps, { goal: goal.trim(), wantsPrompt, isWindowAgent, windows });
      const result = await api.createWorkPlan(goal.trim(), payload, `plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, autoRun, undefined, suggestionId || undefined, projectId || undefined);
      try { clearPlanDraft(window.localStorage, projectId, draftId); clearLatestPlanDraft(window.localStorage, projectId); } catch { /* 忽略 */ }
      notify('计划已创建');
      onCreated(result.plan);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };

  const removeStep = (index: number) => {
    if (steps.length <= 2) return;
    setSteps(previous => previous.filter((_, current) => current !== index).map(step => ({
      ...step,
      dependsOn: step.dependsOn.filter(item => item !== index).map(item => item > index ? item - 1 : item)
    })));
    setStepErrors({});
  };
  const addStep = () => {
    if (steps.length >= PLAN_STEP_MAX) return;
    setSteps(previous => [...previous, { ...emptyPlanStep(defaultExecutor), dependsOn: previous.length ? [previous.length - 1] : [] }]);
  };
  const toggleDependency = (index: number, dep: number) => {
    const step = steps[index];
    if (!step) return;
    if (step.dependsOn.includes(dep)) update(index, { dependsOn: step.dependsOn.filter(item => item !== dep) });
    else if (step.dependsOn.length < 3) update(index, { dependsOn: [...step.dependsOn, dep].sort((a, b) => a - b) });
  };

  return <section className="sa-page plan-page plan-editor-page">
    <button type="button" className="sa-link plan-back" onClick={onCancel}><ArrowLeft size={14} />返回计划列表</button>
    <PageHeader
      eyebrow="交付计划"
      title="新建计划"
      description={`把一个多步目标拆成可验收的步骤（${PLAN_STEP_MAX} 步以内），按依赖推进；创建前不会执行任何步骤。`}
    />
    <form className="plan-editor" onSubmit={submit} noValidate>
      {draftRestored && <p className="plan-editor-note" role="status">已恢复上次保存的草稿（{savedAt ? new Date(savedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '刚刚'}）。</p>}
      <section className="ui-card plan-goal-card" aria-label="目标与项目">
        <label className="sa-field plan-goal-field">
          <span>计划目标</span>
          <textarea value={goal} onChange={event => { setGoal(event.target.value); setError(''); }} rows={3} maxLength={4000} placeholder="例如：检查 CI、修复失败项并验证" autoFocus />
        </label>
        <div className="plan-goal-actions">
          {projects.length > 1 && <label className="plan-select-label">
            <span>工作文件夹</span>
            <select value={projectId} aria-label="计划所属工作文件夹" onChange={event => setProjectId(event.target.value)}>
              <option value="">不绑定项目</option>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>}
          <button type="button" className="sa-button" disabled={!goal.trim() || suggesting || !targets.length} onClick={() => void suggest()}><Sparkles size={14} />{suggesting ? '规划中…' : 'AI 帮我规划'}</button>
        </div>
        {pendingSuggestion && <div className="plan-suggest-confirm" role="alertdialog" aria-label="AI 规划结果确认">
          <p>AI 已给出 {pendingSuggestion.drafts.length} 个步骤，但你已经填写了步骤。要替换现有步骤，还是保留你的？</p>
          <div className="plan-suggest-actions">
            <button type="button" className="sa-button sa-primary" onClick={() => applySuggestion(pendingSuggestion)}>替换为 AI 规划</button>
            <button type="button" className="sa-button" onClick={() => { setPendingSuggestion(null); notify('已保留你填写的步骤'); }}>保留我的</button>
          </div>
        </div>}
        {undoSnapshot && <div className="plan-undo-bar" role="status">
          <span>已用 AI 规划替换步骤。</span>
          <button type="button" className="sa-button" onClick={undoPlanning}><Undo2 size={14} />撤销到规划前</button>
        </div>}
      </section>
      <RoutingCard routing={routing} analysis={analysis} agents={agents} onOverride={async (executorId, reason) => {
        if (!routing?.id) return;
        try {
          await api.workDecisionOverride(routing.id, { executorId, reason });
          setRouting({ ...routing, chosenExecutor: executorId });
        } catch (cause) { setError((cause as Error).message); }
      }} onRemember={async executorId => {
        if (!projectId) { setError('先选择工作文件夹，才能记住这次选择。'); return; }
        try { await api.workRememberRouting(projectId, { domain: analysis?.domain || 'general', deliverable: analysis?.deliverable, executorId }); }
        catch (cause) { setError((cause as Error).message); }
      }} />
      {autoDecision?.decision === 'apply' && autoDecision.action && <p className="sa-inline-note" aria-label="自动选择">已按已确认规则自动选择 {executorNameOf(agents, autoDecision.action)}{typeof autoDecision.confidence === 'number' ? `（置信度 ${Math.round(autoDecision.confidence * 100)}%）` : ''}，可继续修改步骤或创建后在运行详情撤销。</p>}
      {autoDecision?.decision === 'suggest' && autoDecision.action && <p className="sa-inline-note" aria-label="决策建议">规则建议优先 {executorNameOf(agents, autoDecision.action)}（仅建议，未改动步骤）。</p>}

      <div className="plan-editor-steps">{steps.map((step, index) => {
        const checklist = checklistOf(step);
        const deliverables = step.contract?.deliverables || [];
        const stepError = stepErrors[index];
        const hasAcceptance = Boolean(step.verify || checklist.length || deliverables.length || step.dropped.length || step.contract?.objective);
        return <article className={`ui-card plan-editor-step${stepError ? ' has-error' : ''}`} key={index} data-step={index + 1}>
          <header className="plan-editor-step-head">
            <span className="plan-editor-step-index ui-num">{index + 1}</span>
            <input className="plan-editor-step-title" value={step.text} onChange={event => update(index, { text: event.target.value })} placeholder={index === 0 ? '第一步做什么' : '下一步做什么'} aria-label={`第${index + 1} 步说明`} />
            {steps.length > 2 && <button type="button" className="sa-icon" aria-label={`删除第${index + 1} 步`} title="删除这一步" onClick={() => removeStep(index)}><Trash2 size={15} /></button>}
          </header>
          <div className="plan-editor-step-row">
            <label className="plan-step-field">
              <span>执行器</span>
              <select value={step.executorId} onChange={event => update(index, { executorId: event.target.value })} aria-label={`第${index + 1} 步执行器`}>
                {!targets.some(agent => agent.id === step.executorId) && <option value={step.executorId}>{step.executorId || '没有可用执行器'}</option>}
                {targets.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
            </label>
            {isWindowAgent(step.executorId) && <label className="plan-step-field">
              <span>目标窗口</span>
              <select value={step.windowHandle} onChange={event => update(index, { windowHandle: event.target.value })} aria-label={`第${index + 1} 步窗口`}>
                <option value="">选择窗口</option>
                {windows.map(item => <option key={item.id} value={item.id}>{item.process} · {item.title}</option>)}
              </select>
            </label>}
            {index > 0 && <div className="plan-step-field plan-deps-field" role="group" aria-label={`第${index + 1} 步依赖`}>
              <span>依赖</span>
              <div className="plan-dep-chips">
                {step.dependsOn.length ? step.dependsOn.map(dep => <button type="button" key={dep} className="plan-dep-chip" aria-label={`移除依赖第 ${dep + 1} 步`} onClick={() => toggleDependency(index, dep)}>
                  第 {dep + 1} 步<X size={12} />
                </button>) : <span className="plan-dep-empty">无依赖（可并行）</span>}
                {Array.from({ length: index }, (_, value) => value).some(value => !step.dependsOn.includes(value)) && <select className="plan-dep-add" value="" aria-label={`第${index + 1} 步添加依赖`} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value)) toggleDependency(index, value); }}>
                  <option value="">添加依赖</option>
                  {Array.from({ length: index }, (_, value) => value).filter(value => !step.dependsOn.includes(value)).map(value => <option key={value} value={value}>第 {value + 1} 步 · {steps[value]?.text.trim() || '未填写'}</option>)}
                </select>}
              </div>
            </div>}
          </div>
          <details className="plan-acceptance" open={hasAcceptance || undefined}>
            <summary>验收与交付</summary>
            <div className="plan-acceptance-body">
              {step.verify ? <div className="plan-verify-row">
                <label className="sa-field"><span>验收命令</span><input value={step.verify.command} disabled={step.verifyOff} onChange={event => update(index, { verify: { ...step.verify!, command: event.target.value } })} aria-label={`第${index + 1} 步验收命令`} /></label>
                <label className="sa-plan-auto"><input type="checkbox" checked={step.verifyOff} onChange={event => update(index, { verifyOff: event.target.checked })} /><span>不跑命令，只查产物</span></label>
              </div> : <button type="button" className="sa-link" onClick={() => update(index, { verify: { command: 'npm test', expect: 'exit=0' } })}>+ 添加验收命令</button>}
              {step.contract?.objective ? <p className="sa-inline-note">交付目标：{step.contract.objective}</p> : null}
              {checklist.length > 0 && <div className="plan-acceptance-block">
                <span className="plan-acceptance-title">完成清单</span>
                <ul className="plan-checklist">{checklist.map((item, itemIndex) => <li key={item}><label><input type="checkbox" checked onChange={() => apply(index, draft => dropChecklistItem(draft, itemIndex))} /><span>{item}</span></label></li>)}</ul>
              </div>}
              {step.dropped.map(item => <div className="plan-drop-reason" key={item.text}>
                <span>「{item.text}」不适用</span>
                <input value={item.reason} onChange={event => apply(index, draft => setDropReason(draft, item.text, event.target.value))} placeholder="必填原因，会写进约束" aria-label={`${item.text} 不适用的原因`} />
                <button type="button" className="sa-link" onClick={() => apply(index, draft => restoreChecklistItem(draft, item.text))}>恢复</button>
              </div>)}
              {deliverables.length > 0 && <div className="plan-acceptance-block">
                <span className="plan-acceptance-title">必须落盘</span>
                <ul className="plan-deliverables">{deliverables.map(item => <li key={item}><code>{item}</code></li>)}</ul>
              </div>}
              {!hasAcceptance && <p className="sa-inline-note">这一步没有验收清单或产物要求；可以补充验收命令或在说明里写清完成标准。</p>}
            </div>
          </details>
          {stepError && <p className="plan-step-error" role="alert">{stepError}</p>}
        </article>;
      })}</div>

      <div className="plan-editor-add">
        <button type="button" className="sa-button" disabled={steps.length >= PLAN_STEP_MAX} onClick={addStep}><Plus size={14} />添加一步</button>
        <span className="sa-inline-note">最多 {PLAN_STEP_MAX} 步（已填 {steps.length} 步）；无依赖步骤可并行，依赖满足后自动开始。</span>
      </div>

      {rulesEnabled && changedFromSuggestion && rememberAction && rememberState === 'idle' && <div className="sa-inline-note plan-remember" aria-label="记住这个选择">
        <span>已调整计划的执行器或步骤，要记住这个选择吗？</span>
        {projectId && <button type="button" className="sa-link" onClick={() => void rememberChoice('project')}>仅这个项目</button>}
        <button type="button" className="sa-link" onClick={() => void rememberChoice('all')}>所有项目</button>
        <button type="button" className="sa-link" onClick={() => void rememberChoice('none')}>仅这次</button>
      </div>}
      {rememberState === 'saved' && <p className="sa-inline-note">已记住这个选择，下次规划会优先参考 {rememberAction}。</p>}

      <div className="plan-editor-bar">
        <div className="plan-editor-bar-main">
          <div className="plan-mode-toggle" role="group" aria-label="执行方式">
            <button type="button" className={autoRun ? 'is-active' : ''} aria-pressed={autoRun} onClick={() => setAutoRun(true)}>自动执行</button>
            <button type="button" className={!autoRun ? 'is-active' : ''} aria-pressed={!autoRun} onClick={() => setAutoRun(false)}>逐步确认</button>
          </div>
          <span className="sa-inline-note">{autoRun ? '默认一路跑完；需要逐步确认时切到逐步确认。' : '每一步等你确认；权限与预算限制不变'}</span>
        </div>
        <div className="plan-editor-bar-actions">
          <button type="button" className="sa-button" onClick={() => persist(true)}><Save size={14} />保存草稿</button>
          <button type="button" className="sa-button" disabled={busy} onClick={onCancel}>取消</button>
          <button type="submit" className="sa-button sa-primary" disabled={busy || !targets.length}>{busy ? '创建中…' : autoRun ? '创建并执行' : '创建计划'}</button>
        </div>
      </div>
      {error && <div className="plan-editor-error" role="alert"><AlertTriangle size={15} /><span>{error}</span></div>}
      {!targets.length && <p className="sa-error-text" role="alert">没有可用执行器：请先在 Agents 页启用一个支持项目写入的 Agent，或打开一个可用窗口。</p>}
      {savedAt && <p className="plan-editor-saved" role="status">草稿已自动保存 <span className="ui-num">{new Date(savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span></p>}
    </form>
  </section>;
}
