import type { ReactNode } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ChevronRight, ListChecks, MessageSquare } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { WorkConversationSummary, WorkTicket } from '../superagent';
import { STATUS_LABELS } from '../status';
import type { PillTone } from '../ui';
import { StatStrip, StatusPill } from '../ui';

export type LandingPlan = { id: string; goal: string; meta: string; phaseLabel: string; tone: PillTone };
export type LandingTemplate = { icon: LucideIcon; label: string; prompt: string };

export function WorkbenchLanding({ attentionCount, runningTickets, activePlans, completedToday, attentionCards, recentTickets, conversations, templates, availableAgents, ticketCount, projectCount, onOpenInbox, onOpenPlans, onOpenPlan, onOpenRuns, onOpenTicket, onOpenConversation, onPickTemplate }: {
  attentionCount: number;
  runningTickets: number;
  activePlans: LandingPlan[];
  completedToday: number;
  attentionCards: ReactNode;
  recentTickets: WorkTicket[];
  conversations: WorkConversationSummary[];
  templates: LandingTemplate[];
  availableAgents: number;
  ticketCount: number;
  projectCount: number;
  onOpenInbox: () => void;
  onOpenPlans: () => void;
  onOpenPlan: (id: string) => void;
  onOpenRuns: () => void;
  onOpenTicket: (ticket: WorkTicket) => void;
  onOpenConversation: (id: string) => void;
  onPickTemplate: (prompt: string) => void;
}) {
  return <div className="sa-board-main sa-landing-v2 wb-landing">
    <StatStrip label="工作台概览" items={[
      { label: '待你决定', value: attentionCount, note: '需要你拍板', tone: attentionCount ? 'warning' : 'neutral', icon: <AlertTriangle size={14} /> },
      { label: '运行中', value: runningTickets, note: '正在执行', tone: runningTickets ? 'accent' : 'neutral', icon: <Activity size={14} /> },
      { label: '进行中计划', value: activePlans.length, note: '多步计划', icon: <ListChecks size={14} /> },
      { label: '今日完成', value: completedToday, note: '已结束任务', tone: completedToday ? 'success' : 'neutral', icon: <CheckCircle2 size={14} /> }
    ]} />
    <div className="wb-grid">
      <div className="wb-main">
        {attentionCount > 0 && <section className="sa-landing-needs wb-section" aria-label="需要你">
          <div className="wb-section-head"><h2>需要你</h2><span>批准后才会执行</span><button type="button" className="sa-link" onClick={onOpenInbox}>全部需要你</button></div>
          {attentionCards}
        </section>}
        {activePlans.length > 0 && <section className="wb-section wb-plans" aria-label="进行中的计划">
          <div className="wb-section-head"><h2>进行中的计划</h2><span>{activePlans.length} 个</span><button type="button" className="sa-link" onClick={onOpenPlans}>全部计划</button></div>
          <div className="wb-plan-list">
            {activePlans.map(plan => <button type="button" key={plan.id} className="wb-plan-row" onClick={() => onOpenPlan(plan.id)}>
              <span className="wb-plan-row-body">
                <span className="wb-plan-row-goal">{plan.goal}</span>
                <span className="wb-plan-row-meta ui-num">{plan.meta}</span>
              </span>
              <StatusPill tone={plan.tone}>{plan.phaseLabel}</StatusPill>
              <ChevronRight size={14} />
            </button>)}
          </div>
        </section>}
      </div>
      <aside className="wb-side" aria-label="工作台侧栏">
        <details className="wb-section wb-panel sa-landing-templates" aria-label="快捷任务" open>
          <summary className="wb-section-head"><h2>快捷指令</h2><span>填入输入框</span><ChevronRight size={14} className="wb-panel-arrow" /></summary>
          <div className="wb-panel-body">
            {templates.map(item => <button type="button" key={item.label} className="sa-starter" onClick={() => onPickTemplate(item.prompt)}>
              <span className="sa-starter-icon"><item.icon size={14} /></span>
              <span className="sa-starter-text"><strong>{item.label}</strong></span>
            </button>)}
          </div>
        </details>
        <details className="wb-section wb-panel" aria-label="最近对话" open>
          <summary className="wb-section-head"><h2>最近对话</h2><span>{Math.min(conversations.length, 5)} 条</span><ChevronRight size={14} className="wb-panel-arrow" /></summary>
          <div className="wb-panel-body">
            {conversations.length ? <div className="wb-conv-list">
              {conversations.slice(0, 5).map(item => <button type="button" key={item.id} className="wb-conv-item" onClick={() => onOpenConversation(item.id)}>
                <MessageSquare size={14} /><span>{item.title}</span>
              </button>)}
            </div> : <p className="sa-inspector-empty">还没有对话。描述一个目标，Lagent 会在这里建第一条。</p>}
          </div>
        </details>
        <details className="wb-section wb-panel" aria-label="工作区状态">
          <summary className="wb-section-head"><h2>工作区状态</h2><ChevronRight size={14} className="wb-panel-arrow" /></summary>
          <div className="wb-panel-body">
            <div className="wb-mini-stats">
              <span><strong className="ui-num">{availableAgents}</strong> Agent 可用</span>
              <span><strong className="ui-num">{ticketCount}</strong> 工单</span>
              <span><strong className="ui-num">{projectCount}</strong> 工作文件夹</span>
            </div>
            <button type="button" className="sa-link" onClick={onOpenRuns}>查看运行与用量<ChevronRight size={13} /></button>
          </div>
        </details>
        {recentTickets.length > 0 && <section className="sa-landing-recent wb-section wb-timeline" aria-label="最近活动">
          <div className="wb-section-head"><h2>最近活动</h2><span>{recentTickets.length} 条</span><button type="button" className="sa-link" onClick={onOpenRuns}>全部运行</button></div>
          <div className="sa-recent-list">
            {recentTickets.map(ticket => <button type="button" key={ticket.id} className="sa-recent-item" onClick={() => onOpenTicket(ticket)}>
              <span className="sa-recent-dot" data-status={ticket.status} />
              <span className="sa-recent-title">{ticket.title}</span>
              <StatusPill tone="neutral">{STATUS_LABELS[ticket.status] || ticket.status}</StatusPill>
              <span className="sa-recent-time ui-num">{new Date(ticket.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
            </button>)}
          </div>
        </section>}
      </aside>
    </div>
  </div>;
}
