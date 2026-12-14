import { useState } from 'react';
import type { WorkRouting, WorkTaskAnalysis } from './superagent';
import { candidateRows, overrideReasons, routingHeadline, routingMeta, routingTier } from './routing-card-data';

interface RoutingCardProps {
  routing: WorkRouting | null | undefined;
  analysis?: WorkTaskAnalysis | null;
  agents: Array<{ id: string; name: string; status: string }>;
  onOverride?: (executorId: string, reason: string) => void;
  onRemember?: (executorId: string) => void;
}

const TIER_LABEL = { auto: '自动', card: '建议', ask: '待确认' } as const;

/** 三行以内：交给谁、任务类型与风险、改选 / 查看依据。依据默认收起。 */
export function RoutingCard({ routing, analysis, agents, onOverride, onRemember }: RoutingCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [target, setTarget] = useState('');
  const tier = routingTier(routing?.confidence ?? 0);
  const nameOf = (id: string) => agents.find(agent => agent.id === id)?.name || id;
  const rows = candidateRows(routing, agents);
  const alternatives = rows.filter(row => row.id !== routing?.chosenExecutor);
  return (
    <section className="sa-routing-card" data-tier={tier} aria-label="路由卡">
      <header className="sa-routing-head">
        <span className="sa-routing-who">{routingHeadline(routing, analysis, nameOf)}</span>
        <span className="sa-routing-tier">{TIER_LABEL[tier]}</span>
      </header>
      <p className="sa-routing-meta">{routingMeta(analysis)}{routing?.requiresApproval ? ' · 需要你批准' : ''}</p>
      {routing?.ask && tier === 'ask' ? <p className="sa-routing-ask">{routing.ask}</p> : null}
      <div className="sa-routing-actions">
        <button type="button" onClick={() => setChoosing(value => !value)} aria-expanded={choosing}>改选</button>
        <button type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>查看依据</button>
        {routing?.chosenExecutor && onRemember ? <button type="button" onClick={() => onRemember(routing.chosenExecutor!)}>记住这个选择</button> : null}
      </div>
      {choosing ? (
        <div className="sa-routing-override" role="group" aria-label="改选">
          <select value={target || alternatives[0]?.id || ''} onChange={event => setTarget(event.target.value)} aria-label="改选执行器">
            {alternatives.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          {overrideReasons().map(reason => (
            <button
              key={reason}
              type="button"
              disabled={!alternatives.length}
              onClick={() => {
                const executorId = target || alternatives[0]?.id;
                if (executorId && onOverride) onOverride(executorId, reason);
                setChoosing(false);
              }}
            >{reason}</button>
          ))}
        </div>
      ) : null}
      {expanded ? (
        <ul className="sa-routing-candidates">
          {rows.length ? rows.map(row => (
            <li key={row.id}>
              <span>{row.name}</span>
              <span className="sa-routing-score">{row.score}</span>
              <span className="sa-routing-health">{row.health === 'available' ? '可用' : row.health}</span>
            </li>
          )) : <li>没有候选</li>}
        </ul>
      ) : null}
    </section>
  );
}
