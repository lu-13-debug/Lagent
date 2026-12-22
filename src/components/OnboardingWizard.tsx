import { useEffect, useState } from 'react';
import { api } from '../api';
import type { WorkInboxPreset, WorkOnboarding } from '../api';

const AGENT_OPTIONS = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'qwen', label: 'Qwen' },
  { id: 'cursor-agent', label: 'Cursor Agent' }
];
const PERMISSION_LABELS: Record<string, string> = { read: '仅查看（只读）', workspace: '工作区内可修改', full: '完全权限（谨慎）' };

export function OnboardingWizard() {
  const [state, setState] = useState<WorkOnboarding | null>(null);
  const [presets, setPresets] = useState<WorkInboxPreset[]>([]);
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem('lagent-onboarding-dismissed') === '1'; } catch { return false; }
  });
  const [presetId, setPresetId] = useState('personal');
  const [providerId, setProviderId] = useState('deepseek');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('default');
  const [agents, setAgents] = useState<string[]>(['claude-code', 'codex']);
  const [permission, setPermission] = useState('workspace');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void Promise.all([api.workOnboarding(), api.workInboxPresets().catch(() => ({ enabled: false, presets: [] as WorkInboxPreset[] }))])
      .then(([nextState, nextPresets]) => {
        if (!alive) return;
        setState(nextState);
        setPresets(nextPresets.presets || []);
      })
      .catch(() => { /* 未启用或服务不可达时不打扰首次界面。 */ });
    return () => { alive = false; };
  }, []);

  if (!state?.enabled || state.completed || dismissed) return null;
  const step = state.currentStep;
  if (!step) return null;
  const stepIndex = state.steps.findIndex(item => item.id === step);

  const dismiss = () => {
    setDismissed(true);
    try { sessionStorage.setItem('lagent-onboarding-dismissed', '1'); } catch { /* 隐私模式忽略。 */ }
  };

  const toggleAgent = (id: string) => setAgents(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);

  const next = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const projectId = new URLSearchParams(window.location.search).get('project') || undefined;
      const data = step === 'preset' ? { presetId, ...(projectId ? { projectId } : {}) }
        : step === 'model' ? { providerId: providerId.trim(), model: model.trim(), ...(effort.trim() && effort.trim() !== 'default' ? { effort: effort.trim() } : {}) }
          : { agents, permission };
      const updated = await api.workOnboardingStep({ step, data });
      setState(updated);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return <div className="sa-onboard-backdrop" role="dialog" aria-modal="true" aria-label="首次启动设置向导">
    <div className="sa-onboard-card">
      <div className="sa-onboard-steps" aria-label="向导进度">
        {state.steps.map((item, index) => <span key={item.id} className={`sa-onboard-dot${item.done ? ' is-done' : ''}${item.id === step ? ' is-current' : ''}`} title={item.title}>{index + 1}. {item.title}</span>)}
      </div>
      <p className="sa-eyebrow">首次启动 · 第 {stepIndex + 1} / {state.steps.length} 步</p>
      <h2>{state.steps[stepIndex]?.title || '快速设置'}</h2>
      <p className="sa-onboard-desc">{state.steps[stepIndex]?.description}</p>

      {step === 'preset' && <div className="sa-onboard-options" role="radiogroup" aria-label="使用方式">
        {presets.map(preset => <label key={preset.id} className={`sa-onboard-option${presetId === preset.id ? ' is-selected' : ''}`}>
          <input type="radio" name="onboarding-preset" checked={presetId === preset.id} onChange={() => setPresetId(preset.id)} />
          <span><strong>{preset.name}</strong><small>{preset.description}</small></span>
        </label>)}
        {!presets.length && <p className="sa-inline-note">暂时读不到预设列表，可先选择「个人」继续。</p>}
      </div>}

      {step === 'model' && <div className="sa-onboard-fields">
        <p className="sa-inline-note">这里只记录供应商与模型名称；API Key 请在设置页填写，不会被写进引导状态。</p>
        <label className="sa-field"><span>模型供应商</span><input value={providerId} onChange={event => setProviderId(event.target.value)} placeholder="例如 deepseek" /></label>
        <label className="sa-field"><span>模型名称（可稍后在设置里选）</span><input value={model} onChange={event => setModel(event.target.value)} placeholder="例如 deepseek-v4" /></label>
        <label className="sa-field"><span>思考强度</span><select value={effort} onChange={event => setEffort(event.target.value)}><option value="default">默认</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></label>
      </div>}

      {step === 'agents' && <div className="sa-onboard-fields">
        <p className="sa-inline-note">只勾选允许 Lagent 调度的本机 Agent；未安装的可以稍后再连。</p>
        <div className="sa-onboard-agents">{AGENT_OPTIONS.map(option => <label key={option.id} className="sa-onboard-agent"><input type="checkbox" checked={agents.includes(option.id)} onChange={() => toggleAgent(option.id)} /><span>{option.label}</span></label>)}</div>
        <label className="sa-field"><span>默认权限档</span><select value={permission} onChange={event => setPermission(event.target.value)}>{Object.entries(PERMISSION_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      </div>}

      {error && <p className="sa-error-text" role="alert">{error}</p>}
      <div className="sa-onboard-actions">
        <button type="button" className="sa-link" onClick={dismiss}>稍后设置</button>
        <button type="button" className="sa-button sa-primary" disabled={busy} onClick={() => void next()}>{busy ? '处理中…' : step === 'agents' ? '完成设置' : '下一步'}</button>
      </div>
    </div>
  </div>;
}
