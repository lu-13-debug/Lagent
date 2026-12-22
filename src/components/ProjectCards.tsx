import { FolderGit2 } from 'lucide-react';
import type { WorkProject } from '../superagent';
import type { WorkProjectGitStatus } from '../work-platform-types';
import { EXECUTOR_LABELS } from '../executor-label';

export function formatTokens(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatCost(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '';
  return value >= 1 ? `$${value.toFixed(2)}` : `$${value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
}

export function formatDurationMs(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}`;
}

export function projectAuthTag(project: WorkProject) {
  if (project.isolation === 'worktree') return '守卫：隔离执行';
  if (project.authorization === 'full') return '授权：完全权限';
  if (project.authorization === 'workspace') return '授权：工作区';
  if (project.authorization === 'read') return '授权：只读';
  return '授权：跟随全局';
}

export function ProjectCards({ projects, gitById, onOpen, activeId = null }: {
  projects: WorkProject[];
  gitById: Record<string, WorkProjectGitStatus | null>;
  onOpen: (id: string) => void;
  activeId?: string | null;
}) {
  return <div className="pj-cards" aria-label="项目列表">
    {projects.map(item => {
      const git = gitById[item.id];
      const agent = item.recentAgent ? (EXECUTOR_LABELS[item.recentAgent] || item.recentAgent) : '';
      const branch = git?.branch || item.gitBranch || '';
      const head = git?.head ? git.head.slice(0, 7) : '';
      const usage = item.usage;
      const token = usage && usage.totalTokens > 0 ? formatTokens(usage.totalTokens) : '';
      const cost = usage ? formatCost(usage.costEstimate) : '';
      const tokenCost = cost || (token ? `${token} Token` : '');
      const duration = usage ? formatDurationMs(usage.durationMs) : '';
      const changed = git?.changedFiles;
      const pending = item.pendingApprovals || 0;
      const enter = () => onOpen(item.id);
      return <article
        key={item.id}
        className={`pj-card${activeId === item.id ? ' is-active' : ''}`}
        role="button"
        tabIndex={0}
        aria-current={activeId === item.id ? 'true' : undefined}
        aria-label={`进入项目 ${item.name}`}
        onClick={enter}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); enter(); } }}
      >
        <div className="pj-card-head">
          <span className="pj-card-icon"><FolderGit2 size={18} /></span>
          <div className="pj-card-title"><strong>{item.name}</strong><span className="pj-card-path" title={item.path}>{item.path}</span></div>
          <button type="button" className="pj-btn pj-small" onClick={event => { event.stopPropagation(); enter(); }}>进入项目</button>
        </div>
        <div className="pj-card-metrics">
          <span className="pj-chip"><small>最近 Agent</small><strong>{agent || '—'}</strong></span>
          <span className="pj-chip"><small>分支 / 版本</small><strong>{branch ? `${branch}${head ? ` @${head}` : ''}` : '—'}</strong></span>
          <span className="pj-chip"><small>Token / 成本</small><strong>{tokenCost || '—'}</strong></span>
          <span className="pj-chip"><small>用时</small><strong>{duration || '—'}</strong></span>
        </div>
        <div className="pj-card-tags">
          {git?.isGit === false && <span className="pj-status-tag">非 Git</span>}
          {item.remote && <span className="pj-status-tag">远程项目</span>}
          {git?.dirty === true && <span className="pj-status-tag is-warn">Git 未提交{changed !== null && changed !== undefined ? ` ${changed}` : ''}</span>}
          <span className="pj-status-tag">{projectAuthTag(item)}</span>
          {pending > 0 && <span className="pj-status-tag is-warn">待审批 {pending}</span>}
        </div>
      </article>;
    })}
  </div>;
}
