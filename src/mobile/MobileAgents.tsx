import { useState } from 'react';
import { ArrowLeft, Bot, ChevronRight, Play, TimerReset } from 'lucide-react';
import { isAgentKind, statusNames, time } from './display';
import type { MobileAgent, MobileTicket } from './types';

function kindLabel(agent: MobileAgent) {
  if (agent.kind === 'cli') return 'CLI';
  if (agent.kind === 'model') return '内置';
  if (agent.kind === 'window') return '窗口';
  if (agent.kind === 'terminal') return '终端';
  return '内置';
}

function recentRuns(agent: MobileAgent, tickets: MobileTicket[]) {
  return tickets
    .filter(ticket => ticket.executor === agent.id)
    .slice()
    .sort((left, right) => new Date(right.updatedAt || right.createdAt || 0).getTime() - new Date(left.updatedAt || left.createdAt || 0).getTime());
}

/** Agents 一级页：列表与只读详情，数据全部来自 bootstrap。 */
export function MobileAgents({ agents, allowed, tickets, online = false, onOpenTicket, onStart, onBack }: {
  agents: MobileAgent[]; allowed: string[]; tickets: MobileTicket[]; online?: boolean;
  onOpenTicket: (id: string) => void; onStart: (agentId: string) => void; onBack: () => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const list = agents.filter(agent => agent.id !== 'model' && isAgentKind(agent.kind) && (!allowed.length || allowed.includes(agent.id)));
  const selected = list.find(agent => agent.id === selectedId);

  if (selected) return <AgentDetail
    agent={selected} tickets={tickets} online={online} onBack={() => setSelectedId('')}
    onOpenTicket={onOpenTicket} onStart={() => onStart(selected.id)}
  />;

  return <section className="mob-page">
    <div className="mob-me-sub-head">
      <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
      <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
    </div>
    <h1>Agents</h1>
    <p className="mob-lead">电脑端已启用的执行者。</p>
    {list.length ? <ul className="mob-agent-list">{list.map(agent => {
      const recent = recentRuns(agent, tickets)[0];
      const available = agent.status === 'available';
      return <li key={agent.id} className={`mob-card mob-agent-card ${available ? '' : 'is-off'}`}>
        <button type="button" className="mob-agent-open" onClick={() => setSelectedId(agent.id)}>
          <span className="mob-agent-avatar" aria-hidden="true">{agent.name.slice(0, 1)}</span>
          <span className="mob-agent-info">
            <strong>{agent.name}</strong>
            <span className="mob-agent-meta">{kindLabel(agent)} · <span className={`mob-status mob-status-${available ? 'available' : 'unavailable'}`}>{available ? '可用' : '不可用'}</span></span>
            <small>{recent ? <>最近运行 <time className="mob-num">{time(recent.updatedAt || recent.createdAt)}</time></> : '还没有运行'}</small>
          </span>
          <ChevronRight size={16} />
        </button>
      </li>;
    })}</ul> : <div className="mob-empty"><Bot size={22} /><h2>电脑端还没有启用外部 Agent</h2><p>先在电脑端连接 Claude Code 或 Codex，再回来查看。</p></div>}
  </section>;
}

function AgentDetail({ agent, tickets, online = false, onBack, onOpenTicket, onStart }: {
  agent: MobileAgent; tickets: MobileTicket[]; online?: boolean; onBack: () => void;
  onOpenTicket: (id: string) => void; onStart: () => void;
}) {
  const available = agent.status === 'available';
  const runs = recentRuns(agent, tickets).slice(0, 3);
  return <section className="mob-page mob-agent-detail">
    <div className="mob-me-sub-head">
      <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
      <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
    </div>
    <div className="mob-agent-detail-head">
      <span className="mob-agent-avatar" aria-hidden="true">{agent.name.slice(0, 1)}</span>
      <div>
        <h1>{agent.name}</h1>
        <p className="mob-agent-meta">{kindLabel(agent)} · <span className={`mob-status mob-status-${available ? 'available' : 'unavailable'}`}>{available ? '可用' : '不可用'}</span></p>
      </div>
    </div>
    {!available && <div className="mob-callout mob-agent-offline"><TimerReset size={16} /><div><strong>当前不可用</strong><p>请在电脑端检查这个 Agent 的连接与凭据；手机端不改配置。</p></div></div>}

    <dl className="mob-meta">
      <div><dt>类型</dt><dd>{kindLabel(agent)}</dd></div>
      <div><dt>状态</dt><dd>{available ? '可用' : '不可用'}</dd></div>
      <div><dt>能力</dt><dd>{agent.capabilities?.length || 0} 项</dd></div>
      <div><dt>最近运行</dt><dd className="mob-num">{runs[0] ? time(runs[0].updatedAt || runs[0].createdAt) : '—'}</dd></div>
    </dl>

    <h2 className="mob-section-title">能力</h2>
    {agent.capabilities?.length ? <div className="mob-agent-caps">{agent.capabilities.map(capability => <span key={capability}>{capability}</span>)}</div> : <p className="mob-hint">这个 Agent 没有声明能力；思考强度标为「未验证」。</p>}

    <h2 className="mob-section-title">最近 3 次运行</h2>
    {runs.length ? <ul className="mob-agent-runs">{runs.map(ticket => <li key={ticket.id}>
      <button type="button" onClick={() => onOpenTicket(ticket.id)}>
        <span className="mob-agent-run-main"><strong>{ticket.title || '未命名任务'}</strong><small className="mob-num">{time(ticket.updatedAt || ticket.createdAt)}</small></span>
        <span className={`mob-status mob-status-${ticket.status}`}>{statusNames[ticket.status] || ticket.status}</span>
        <ChevronRight size={15} />
      </button>
    </li>)}</ul> : <p className="mob-hint">还没有这个 Agent 的运行记录。</p>}

    <p className="mob-note">手机端只读；凭据、权限与工具开关在电脑端管理。</p>
    <button type="button" className="mob-primary mob-agent-start" disabled={!available} onClick={onStart}><Play size={15} />用它开始</button>
  </section>;
}
