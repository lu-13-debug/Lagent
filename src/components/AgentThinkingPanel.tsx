import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ShieldCheck, Sparkles, Terminal, Wrench } from 'lucide-react';
import { STATUS_LABELS } from '../status';
import { ResultMarkdown } from './ResultMarkdown';

// 一轮对话里「谁在想什么」的呈现：主控先规划 → 分发 → 各路并行 → 完成后成回复。
// 多 Agent 时采用 D2：左侧 Agent 名录，右侧显示选中一路的完整回复与可展开的思考过程；
// 窄屏自动退化为逐路堆叠的回复卡。
export type ThinkingStep = { kind: string; text: string; detail?: string; at?: string; requestId?: string; ticketId?: string; decided?: 'allow' | 'deny' };
export type ThinkingBrand = { bg: string; icon?: string; text?: string; mono?: boolean } | null | undefined;
export type ThinkingAgent = {
  id: string;
  ticketId?: string;
  name: string;
  brand?: ThinkingBrand;
  status: string;
  startedAt?: string;
  endedAt?: string;
  steps: ThinkingStep[];
  output?: string;
  note?: string;
};
export type ThinkingDispatchRow = { id: string; name: string; brand?: ThinkingBrand; status: string; startedAt?: string; endedAt?: string; detail?: string };
export type ThinkingOrchestrator = {
  name: string;
  role: string;
  startedAt?: string;
  endedAt?: string;
  steps: ThinkingStep[];
  dispatch: ThinkingDispatchRow[];
  summary?: string;
};

const DONE = ['completed', 'failed', 'blocked', 'cancelled'];

const seconds = (ms: number) => {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m ${total % 60}s`;
};

const elapsedOf = (startedAt?: string, endedAt?: string) => {
  const start = startedAt ? Date.parse(startedAt) : 0;
  if (!start) return '';
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  return seconds(end - start);
};

const clock = (value?: string) => {
  const stamp = value ? Date.parse(value) : 0;
  if (!stamp) return '';
  const date = new Date(stamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
};

// 分发卡右侧：开始 → 结束 · 耗时；还在跑就写「进行中」，还没开始就写「等待开始」。
const spanOf = (row: ThinkingDispatchRow) => {
  const from = clock(row.startedAt);
  if (!from) return DONE.includes(row.status) ? '' : '等待开始';
  const to = clock(row.endedAt);
  const cost = elapsedOf(row.startedAt, row.endedAt);
  if (to) return `${from} → ${to}${cost ? ` · ${cost}` : ''}`;
  return DONE.includes(row.status) ? from : `${from} → 进行中`;
};

export function BrandGlyph({ brand, size = 22 }: { brand?: ThinkingBrand; size?: number }) {
  if (!brand) return <span className="sa-tp-glyph" style={{ width: size, height: size }} aria-hidden="true" />;
  return (
    <span className="sa-tp-glyph" style={{ width: size, height: size, background: brand.bg }} aria-hidden="true">
      {brand.icon ? <img src={`/brands/${brand.icon}`} alt="" /> : <i className="sa-tp-glyph-text">{brand.text || '?'}</i>}
    </span>
  );
}

function StatusGlyph({ status }: { status: string }) {
  if (DONE.includes(status)) return <span className="sa-tp-tick" aria-hidden="true"><Check size={13} strokeWidth={2.6} /></span>;
  if (status === 'working' || status === 'running' || status === 'verifying') return <span className="sa-tp-ring" aria-hidden="true" />;
  return <span className="sa-tp-dot" aria-hidden="true" />;
}

const flatten = (value: string) => value.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();

const statusLabel = (status: string) => STATUS_LABELS[status] || status;

const pendingTextOf = (agent: ThinkingAgent) => {
  if (DONE.includes(agent.status)) return '这一步没有留下过程记录。';
  if (agent.status === 'awaiting_review') return '等待你确认后开始执行。';
  if (agent.status === 'waiting' || agent.status === 'queued') return '排队中，等待开始…';
  return 'Agent 正在思考…';
};

const snippetOf = (agent: ThinkingAgent) => {
  const line = flatten(agent.output || '')
    .replace(/^[#>*\-\s]+/, '')
    .replace(/[*`_]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!line) return '';
  return line.length > 34 ? `${line.slice(0, 34)}…` : line;
};

function Steps({ steps, pending, onPermission }: { steps: ThinkingStep[]; pending: string; onPermission?: (ticketId: string, requestId: string, decision: 'allow' | 'deny') => void }) {
  if (!steps.length) return <p className="sa-tp-pending">{pending}</p>;
  return <div className="sa-tp-steps">{steps.map((step, index) => {
    if (step.kind === 'thought') return <p className="sa-tp-thought" key={`${index}-${step.at || ''}`}>{step.text}</p>;
    if (step.kind === 'error') return <p className="sa-tp-error" key={`${index}-${step.at || ''}`}><AlertTriangle size={12} />{step.text}</p>;
    if (step.kind === 'permission') {
      const decided = step.decided === 'allow' || step.decided === 'deny' ? step.decided : null;
      const canDecide = Boolean(step.requestId && step.ticketId && onPermission);
      const decide = (decision: 'allow' | 'deny') => {
        if (step.requestId && step.ticketId && onPermission) onPermission(step.ticketId, step.requestId, decision);
      };
      return <div className={`sa-tp-permission${decided ? ' is-decided' : ''}`} key={`${index}-${step.at || ''}`}>
        <ShieldCheck size={13} />
        <div className="sa-tp-permission-main">
          <p>{step.text}</p>
          {step.detail ? <span>{step.detail}</span> : null}
        </div>
        {decided
          ? <span className={`sa-tp-permission-state is-${decided}`}>{decided === 'allow' ? '已允许' : '已拒绝'}</span>
          : <span className="sa-tp-permission-actions">
            <button type="button" className="sa-tp-permission-allow" disabled={!canDecide} onClick={() => decide('allow')}>允许一次</button>
            <button type="button" className="sa-tp-permission-deny" disabled={!canDecide} onClick={() => decide('deny')}>拒绝</button>
          </span>}
      </div>;
    }
    if (step.kind === 'tool' || step.kind === 'observation') {
      const Icon = step.kind === 'tool' ? Wrench : Terminal;
      return <div className="sa-tp-tool" key={`${index}-${step.at || ''}`}>
        <Icon size={11} />
        <code>{step.text}</code>
        {step.detail ? <span className="sa-tp-tool-detail">{step.detail}</span> : null}
      </div>;
    }
    return <p className="sa-tp-note" key={`${index}-${step.at || ''}`}>{step.text}</p>;
  })}</div>;
}

function useNarrowAgents() {
  const [narrow, setNarrow] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 760px)').matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(max-width: 760px)');
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return narrow;
}

function AgentActions({ agent, onOpen, onApprove }: {
  agent: ThinkingAgent;
  onOpen?: (ticketId: string) => void;
  onApprove?: (ticketId: string) => void;
}) {
  const ticketId = agent.ticketId || agent.id;
  return <>
    {agent.status === 'awaiting_review' && onApprove
      ? <button type="button" className="sa-button sa-primary sa-agents-action" onClick={() => onApprove(ticketId)}><Check size={12} />确认执行</button>
      : null}
    {onOpen
      ? <button type="button" className="sa-link sa-agents-action-link" onClick={() => onOpen(ticketId)}>详情</button>
      : null}
  </>;
}

function ProcessFooter({ agent, pending, onPermission }: {
  agent: ThinkingAgent;
  pending: string;
  onPermission?: (ticketId: string, requestId: string, decision: 'allow' | 'deny') => void;
}) {
  const [open, setOpen] = useState(false);
  return <div className={`sa-agents-process-wrap${open ? ' is-open' : ''}`}>
    <button type="button" className="sa-agents-process-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <ChevronDown size={14} />
      <span>思考过程</span>
      {agent.steps.length > 0 ? <em>{agent.steps.length} 步</em> : null}
      <small>{open ? '收起' : '展开'}</small>
    </button>
    {open ? <div className="sa-agents-process">
      <Steps steps={agent.steps} pending={pending} onPermission={onPermission} />
    </div> : null}
  </div>;
}

// 右侧详情卡：一份完整回复 + 底部可展开的过程。
function AgentDetail({ agent, onPermission, onOpen, onApprove }: {
  agent: ThinkingAgent;
  onPermission?: (ticketId: string, requestId: string, decision: 'allow' | 'deny') => void;
  onOpen?: (ticketId: string) => void;
  onApprove?: (ticketId: string) => void;
}) {
  const output = agent.output?.trim() || '';
  const pending = pendingTextOf(agent);
  const time = elapsedOf(agent.startedAt, agent.endedAt);
  return <div className="sa-agents-detail" role="tabpanel" aria-label={`${agent.name} 的回复`}>
    <header className="sa-agents-detail-head">
      <BrandGlyph brand={agent.brand} size={28} />
      <div className="sa-agents-detail-title">
        <strong>{agent.name}</strong>
        <span className={`sa-agents-state${DONE.includes(agent.status) ? ' is-done' : ''}`}>
          <StatusGlyph status={agent.status} />
          {statusLabel(agent.status)}{time ? ` · ${time}` : ''}
        </span>
      </div>
      <div className="sa-agents-detail-actions"><AgentActions agent={agent} onOpen={onOpen} onApprove={onApprove} /></div>
    </header>
    <div className="sa-agents-detail-body">
      {output ? <ResultMarkdown text={output} /> : <p className="sa-tp-pending">{pending}</p>}
    </div>
    <ProcessFooter agent={agent} pending={pending} onPermission={onPermission} />
  </div>;
}

// 窄屏/单路回复卡：逐路纵向堆叠。
function AgentCard({ agent, onPermission, onOpen, onApprove }: {
  agent: ThinkingAgent;
  onPermission?: (ticketId: string, requestId: string, decision: 'allow' | 'deny') => void;
  onOpen?: (ticketId: string) => void;
  onApprove?: (ticketId: string) => void;
}) {
  const output = agent.output?.trim() || '';
  const pending = pendingTextOf(agent);
  const time = elapsedOf(agent.startedAt, agent.endedAt);
  return <article className={`sa-agents-card${DONE.includes(agent.status) ? ' is-done' : ''}`}>
    <header className="sa-agents-card-head">
      <BrandGlyph brand={agent.brand} size={24} />
      <div className="sa-agents-card-title">
        <strong>{agent.name}</strong>
        <span className={`sa-agents-state${DONE.includes(agent.status) ? ' is-done' : ''}`}>
          <StatusGlyph status={agent.status} />
          {statusLabel(agent.status)}{time ? ` · ${time}` : ''}
        </span>
      </div>
      <div className="sa-agents-detail-actions"><AgentActions agent={agent} onOpen={onOpen} onApprove={onApprove} /></div>
    </header>
    <div className="sa-agents-card-body">
      {output ? <ResultMarkdown text={output} /> : <p className="sa-tp-pending">{pending}</p>}
    </div>
    <ProcessFooter agent={agent} pending={pending} onPermission={onPermission} />
  </article>;
}

export function AgentThinkingPanel({ orchestrator, agents, defaultOpen = true, dispatchNote = '并行执行 · 互不共享上下文', onPermission, onOpen, onApprove }: {
  orchestrator?: ThinkingOrchestrator | null;
  agents: ThinkingAgent[];
  defaultOpen?: boolean;
  dispatchNote?: string;
  onPermission?: (ticketId: string, requestId: string, decision: 'allow' | 'deny') => void;
  onOpen?: (ticketId: string) => void;
  onApprove?: (ticketId: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // 主控规划默认压成一行，把正文留给正在思考的 Agent；点箭头再展开分发细节。
  const [orcheOpen, setOrcheOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const narrow = useNarrowAgents();

  const anyPending = agents.some(agent => !DONE.includes(agent.status));
  // 只有还在跑时才需要刷新耗时；每秒一次足够，标签页在后台时停掉。
  useEffect(() => {
    if (!anyPending) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!timer) timer = setInterval(() => setTick(value => value + 1), 1000); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const sync = () => { if (document.visibilityState === 'hidden') stop(); else start(); };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => { stop(); document.removeEventListener('visibilitychange', sync); };
  }, [anyPending]);

  if (!orchestrator && agents.length === 0) return null;

  const multi = agents.length > 1;
  const doneCount = agents.filter(agent => agent.status === 'completed').length;
  // 排队中的算「没结束」；失败、取消、阻断已经结束，不能再显示成「进行中」。
  const pendingCount = agents.filter(agent => !DONE.includes(agent.status)).length;
  // 没手动点过时，跟随第一个正在思考的那一路，让详情始终有东西在动。
  const activeId = picked && agents.some(agent => agent.id === picked)
    ? picked
    : (agents.find(agent => !DONE.includes(agent.status) && agent.status !== 'waiting' && agent.status !== 'queued')?.id ?? agents[0]?.id);
  const active = agents.find(agent => agent.id === activeId) || agents[0] || null;
  const meta = orchestrator && agents.every(agent => agent.status === 'waiting' || agent.status === 'queued')
    ? `${orchestrator.name} 正在规划`
    : agents.length === 0
      ? '等待开始'
      : agents.length === 1
        ? (DONE.includes(agents[0].status) ? statusLabel(agents[0].status) : '进行中')
        : doneCount === agents.length
          ? `${agents.length} 个 Agent 已完成`
          : pendingCount === 0
            ? `${agents.length} 个 Agent 已结束 · ${doneCount} 个完成`
            : `${pendingCount} 路进行中 · ${doneCount}/${agents.length} 已完成`;
  const timer = orchestrator
    ? elapsedOf(orchestrator.startedAt, orchestrator.endedAt)
    : agents.length === 1 ? elapsedOf(agents[0].startedAt, agents[0].endedAt) : '';

  return <section className={`sa-tp sa-agents${open ? '' : ' is-closed'}${multi ? ' is-multi' : ''}${multi && narrow ? ' is-stacked' : ''}`}>
    <header className="sa-tp-head sa-agents-head">
      <span className="sa-tp-title">{multi ? 'Agent 回复' : '回复与过程'}</span>
      <span className="sa-tp-meta">{meta}</span>
      {timer ? <span className="sa-tp-timer">{timer}</span> : null}
      <button type="button" className="sa-tp-icon" aria-expanded={open} aria-label={open ? '收起回复' : '展开回复'} onClick={() => setOpen(value => !value)}>
        <ChevronDown size={15} />
      </button>
    </header>
    {open && <>
      {orchestrator && <div className={`sa-tp-orch${orcheOpen ? '' : ' is-collapsed'}`}>
        <div className="sa-tp-orch-head">
          <BrandGlyph brand={{ bg: 'var(--sa-accent)', text: orchestrator.name.slice(0, 1) || 'L' }} />
          <StatusGlyph status={orchestrator.endedAt ? 'completed' : 'working'} />
          <strong>{orchestrator.name}</strong>
          <span className="sa-tp-role">{orchestrator.role}</span>
          {orchestrator.dispatch.length > 0 && <span className="sa-tp-orch-count">已分发 {orchestrator.dispatch.length} 路</span>}
          <span className="sa-tp-timer">{elapsedOf(orchestrator.startedAt, orchestrator.endedAt)}</span>
          <button type="button" className="sa-tp-icon" aria-expanded={orcheOpen} aria-label={orcheOpen ? '收起规划' : '展开规划'} onClick={() => setOrcheOpen(value => !value)}>
            <ChevronDown size={15} />
          </button>
        </div>
        <div className="sa-tp-orch-body">
          <Steps steps={orchestrator.steps} pending={`${orchestrator.name} 正在读取上下文…`} onPermission={onPermission} />
          {orchestrator.dispatch.length > 0 && <div className="sa-tp-dispatch">
            <div className="sa-tp-dispatch-head">
              <Sparkles size={12} />
              <span>任务已分发 {orchestrator.dispatch.length} 路 · {dispatchNote}</span>
            </div>
            <div className="sa-tp-dispatch-rows">
              {orchestrator.dispatch.map(row => <div className="sa-tp-dispatch-row" key={row.id}>
                <BrandGlyph brand={row.brand} size={16} />
                <span className="sa-tp-dispatch-name">{row.name}</span>
                <span className="sa-tp-dispatch-detail">{row.detail ? `${row.detail} · ` : ''}{spanOf(row)}</span>
                <StatusGlyph status={row.status} />
              </div>)}
            </div>
          </div>}
          {orchestrator.summary ? <p className="sa-tp-thought">{orchestrator.summary}</p> : null}
        </div>
      </div>}
      {agents.length === 0
        ? <p className="sa-agents-empty"><StatusGlyph status="waiting" />{orchestrator ? `${orchestrator.name} 正在准备下一步…` : '等待开始'}</p>
        : multi && narrow
          ? <div className="sa-agents-stack">
            {agents.map(agent => <AgentCard key={agent.id} agent={agent} onPermission={onPermission} onOpen={onOpen} onApprove={onApprove} />)}
          </div>
          : multi
            ? <div className="sa-agents-split">
              <aside className="sa-agents-roster" aria-label="Agent 列表">
                <div className="sa-agents-roster-head"><span>Agent</span><span>{doneCount}/{agents.length} 完成</span></div>
                {agents.map(agent => {
                  const on = agent.id === activeId;
                  const time = elapsedOf(agent.startedAt, agent.endedAt);
                  const snippet = snippetOf(agent);
                  return <button
                    type="button"
                    key={agent.id}
                    className={`sa-agents-row${on ? ' is-on' : ''}`}
                    aria-pressed={on}
                    title={`${agent.name} · ${statusLabel(agent.status)}`}
                    onClick={() => setPicked(agent.id)}
                  >
                    <BrandGlyph brand={agent.brand} size={24} />
                    <span className="sa-agents-row-main">
                      <span className="sa-agents-row-name">
                        <span className="sa-agents-row-label">{agent.name}</span>
                        <StatusGlyph status={agent.status} />
                      </span>
                      <span className="sa-agents-row-sub">{statusLabel(agent.status)}{time ? ` · ${time}` : ''}{snippet ? ` · ${snippet}` : ''}</span>
                    </span>
                  </button>;
                })}
              </aside>
              {active ? <AgentDetail key={active.id} agent={active} onPermission={onPermission} onOpen={onOpen} onApprove={onApprove} /> : null}
            </div>
            : active ? <AgentCard agent={active} onPermission={onPermission} onOpen={onOpen} onApprove={onApprove} /> : null}
    </>}
  </section>;
}
