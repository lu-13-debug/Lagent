import { MobileRoutines, type RoutineExecutor } from './MobileRoutines';
import { MobileRuns } from './MobileTickets';
import { isAgentKind } from './display';
import type { MobileBootstrap, MobilePlanSummary } from './types';
import type { RunsSection } from './mobile-navigation';

export function RunsPage({ token, bootstrap, loading, section, plans, plansError, onRetryPlans, onSectionChange, onOpenTicket, onOpenPlan, onGoHome, onToast }: {
  token: string;
  bootstrap: MobileBootstrap | null;
  loading: boolean;
  section: RunsSection;
  plans?: MobilePlanSummary[] | null;
  plansError?: string;
  onRetryPlans?: () => void;
  onSectionChange: (section: RunsSection) => void;
  onOpenTicket: (id: string) => void;
  onOpenPlan: (id: string) => void;
  onGoHome: () => void;
  onToast: (message: string, error?: boolean) => void;
}) {
  const projects = bootstrap?.projects || [];
  const agents = bootstrap?.agents || [];
  const allowed = bootstrap?.policy?.allowedExecutors || [];
  const executors: RoutineExecutor[] = agents
    .filter(agent => (agent.id === 'model' || isAgentKind(agent.kind)) && (!allowed.length || allowed.includes(agent.id)))
    .map(agent => ({ id: agent.id, name: agent.name }));
  return <section className="mob-page mob-runs-page" aria-label="运行">
    <div className="mob-runs-head">
      <div className="mob-seg mob-runs-seg" role="tablist" aria-label="运行类型">
        <button type="button" role="tab" aria-selected={section === 'tasks'} className={section === 'tasks' ? 'active' : ''} onClick={() => onSectionChange('tasks')}>任务</button>
        <button type="button" role="tab" aria-selected={section === 'routines'} className={section === 'routines' ? 'active' : ''} onClick={() => onSectionChange('routines')}>定时</button>
      </div>
    </div>
    {section === 'tasks'
      ? <MobileRuns
        tickets={bootstrap?.tickets || []}
        plans={plans ?? bootstrap?.plans ?? []}
        plansError={plansError}
        onRetryPlans={onRetryPlans}
        loading={loading}
        onOpen={onOpenTicket}
        onOpenPlan={onOpenPlan}
        onGoHome={onGoHome}
      />
      : <MobileRoutines token={token} projects={projects} executors={executors} onToast={onToast} />}
  </section>;
}
