import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, Brain, ChevronRight, FolderKanban, RefreshCw, Settings2, ShieldCheck } from 'lucide-react';
import { mobileApi } from './mobile-api';
import { time } from './display';
import { EmptyState, ErrorState, Loading } from './components/MobileUi';
import type { MobileAgent, MobileBible, MobileMemoryEntry, MobileProject, MobileProjectDetail } from './types';

const KIND_LABELS: Record<string, string> = { note: '结论', change: '改动', reflection: '反思' };
const MILESTONE_LABELS: Record<string, string> = { todo: '待开始', doing: '进行中', done: '已完成' };

type Props = {
  token: string;
  projectId: string;
  projects: MobileProject[];
  agents: MobileAgent[];
  online: boolean;
  onOpenProject: (id: string) => void;
  onProjectBack: () => void;
  onBack: () => void;
};

function OnlineBadge({ online }: { online: boolean }) {
  return <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>;
}

export function MobileProjects({ token, projectId, projects: fallbackProjects, agents, online, onOpenProject, onProjectBack, onBack }: Props) {
  if (projectId) {
    return <ProjectDetailPage
      token={token} projectId={projectId} agents={agents} online={online}
      onBack={onProjectBack}
    />;
  }
  return <ProjectListPage token={token} fallbackProjects={fallbackProjects} online={online} onOpenProject={onOpenProject} onBack={onBack} />;
}

function ProjectListPage({ token, fallbackProjects, online, onOpenProject, onBack }: {
  token: string; fallbackProjects: MobileProject[]; online: boolean; onOpenProject: (id: string) => void; onBack: () => void;
}) {
  const [projects, setProjects] = useState<MobileProject[]>(fallbackProjects);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await mobileApi.projects(token);
      setProjects(result.projects || []);
      setError('');
    } catch (cause) {
      setError((cause as Error).message || '读取项目失败，请检查网络后重试');
    } finally { setLoading(false); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  return <section className="mob-page mob-me mob-me-sub mob-projects" aria-label="项目与工作区">
    <div className="mob-me-sub-head">
      <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
      <OnlineBadge online={online} />
    </div>
    <h1>项目与工作区</h1>
    <p className="mob-page-sub">只读查看电脑端项目、Project Bible、项目记忆与会话设置；编辑仍在电脑端进行。</p>
    {loading && !projects.length && <Loading label="正在读取项目…" />}
    {error && !projects.length && <ErrorState title="无法读取项目" message={error} onRetry={() => void load()} retrying={loading} />}
    {error && projects.length > 0 && <p className="mob-hint is-error" role="alert">{error}</p>}
    {projects.length > 0 && <ul className="mob-proj-list">{projects.map(project => <li key={project.id}>
      <button type="button" className="mob-proj-row" onClick={() => onOpenProject(project.id)}>
        <span className="mob-me-icon" aria-hidden="true"><FolderKanban size={20} /></span>
        <span className="mob-proj-main">
          <strong>{project.name || '未命名项目'}</strong>
          <small>{[project.gitBranch, project.path].filter(Boolean).join(' · ') || '工作文件夹'}</small>
        </span>
        <ChevronRight size={18} />
      </button>
    </li>)}</ul>}
    {!loading && !error && !projects.length && <EmptyState
      icon={<FolderKanban size={22} />}
      title="电脑端还没有导入项目"
      description="在电脑端导入工作文件夹后，这里会显示项目 Bible 与项目记忆。"
    />}
  </section>;
}

function ProjectDetailPage({ token, projectId, agents, online, onBack }: {
  token: string; projectId: string; agents: MobileAgent[]; online: boolean; onBack: () => void;
}) {
  const [detail, setDetail] = useState<MobileProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    mobileApi.project(token, projectId)
      .then(result => { if (alive) { setDetail(result); setError(''); } })
      .catch(cause => { if (alive) setError((cause as Error).message || '读取项目详情失败，请稍后重试'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token, projectId, reloadKey]);

  if (!detail && loading) return <section className="mob-page mob-projects" aria-label="项目详情"><Loading label="正在读取项目详情…" /></section>;
  if (!detail && error) return <section className="mob-page mob-projects" aria-label="项目详情">
    <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />全部项目</button>
    <ErrorState title="无法打开项目" message={error} onRetry={() => setReloadKey(key => key + 1)} retrying={loading} />
  </section>;

  const current = detail as MobileProjectDetail;
  const { project, bible, memory, settings } = current;
  const executor = settings.defaultExecutorId
    ? (agents.find(agent => agent.id === settings.defaultExecutorId)?.name || settings.defaultExecutorId)
    : '未设置（跟随全局）';

  return <section className="mob-page mob-me mob-me-sub mob-projects" aria-label="项目详情">
    <div className="mob-me-sub-head">
      <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />全部项目</button>
      <div className="mob-proj-head-actions">
        <OnlineBadge online={online} />
        <button type="button" className="mob-icon" aria-label="刷新项目详情" onClick={() => setReloadKey(key => key + 1)}><RefreshCw size={17} className={loading ? 'mob-spin' : ''} /></button>
      </div>
    </div>
    <div className="mob-proj-head">
      <p className="mob-kicker">项目 · 只读</p>
      <h1>{project.name || '未命名项目'}</h1>
      <p className="mob-proj-path">{project.path || '未记录路径'}{project.gitBranch ? <span className="mob-num"> · {project.gitBranch}</span> : null}</p>
    </div>
    {error && <p className="mob-hint is-error" role="alert">{error}</p>}
    <div className="mob-settings-card">
      <h2><Settings2 size={16} />会话设置</h2>
      <dl className="mob-kv">
        <div><dt>默认执行器</dt><dd>{executor}</dd></div>
        <div><dt>规则文件同步</dt><dd>{settings.rulesSyncEnabled ? '开启' : '关闭'}</dd></div>
      </dl>
      {!settings.enabled && <p className="mob-hint">项目会话设置未开启（LAGENT_SESSION_ACTIONS=1），当前显示默认值。</p>}
      <p className="mob-hint"><ShieldCheck size={14} />只读展示，修改请在电脑端进行。</p>
    </div>
    <BibleCard bible={bible} />
    <MemoryCard memory={memory} />
  </section>;
}

function BibleSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mob-bible-section">
    <h3>{title}</h3>
    {children}
  </section>;
}

function BibleCard({ bible }: { bible: MobileBible | null }) {
  const doc = bible?.doc;
  return <div className="mob-settings-card">
    <h2><BookOpen size={16} />Project Bible</h2>
    {!bible ? <p className="mob-hint">当前服务端未提供 Project Bible 数据。</p>
      : !bible.enabled || !doc ? <p className="mob-hint">Project Bible 未开启：在电脑端服务设置 LAGENT_PROJECT_BIBLE=1 后重启即可查看。</p>
        : <>
          <p className="mob-hint">版本 <span className="mob-num">v{bible.version}</span>{bible.updatedAt ? <> · 更新于 <span className="mob-num">{time(bible.updatedAt)}</span></> : null}</p>
          {doc.goal && <BibleSection title="核心目标"><p>{doc.goal}</p></BibleSection>}
          {doc.rules.length > 0 && <BibleSection title="核心规则"><ul className="mob-bible-list">{doc.rules.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></BibleSection>}
          {doc.style.length > 0 && <BibleSection title="风格与约束"><ul className="mob-bible-list">{doc.style.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></BibleSection>}
          {doc.prohibitions.length > 0 && <BibleSection title="禁止项"><ul className="mob-bible-list">{doc.prohibitions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></BibleSection>}
          {doc.verifyCommands.length > 0 && <BibleSection title="验收命令"><ul className="mob-bible-list">{doc.verifyCommands.map((item, index) => <li key={`${index}-${item}`}><code>{item}</code></li>)}</ul></BibleSection>}
          {doc.glossary.length > 0 && <BibleSection title="术语表"><ul className="mob-bible-list">{doc.glossary.map((item, index) => <li key={`${index}-${item.term}`}><strong>{item.term}</strong>{item.meaning ? `：${item.meaning}` : ''}</li>)}</ul></BibleSection>}
          {doc.decisions.length > 0 && <BibleSection title="设计决策"><ul className="mob-bible-list">{doc.decisions.map((item, index) => <li key={`${index}-${item.text}`}>{item.at ? <span className="mob-num">{item.at} · </span> : null}{item.text}</li>)}</ul></BibleSection>}
          {doc.milestones.length > 0 && <BibleSection title="里程碑"><ul className="mob-bible-list">{doc.milestones.map((item, index) => <li key={`${index}-${item.title}`}>{item.title} · {MILESTONE_LABELS[item.status] || item.status}{item.note ? ` · ${item.note}` : ''}</li>)}</ul></BibleSection>}
          {doc.references.length > 0 && <BibleSection title="参考素材索引"><ul className="mob-bible-list">{doc.references.map((item, index) => <li key={`${index}-${item.title}`}><strong>{item.title}</strong>{item.note ? `：${item.note}` : ''}</li>)}</ul></BibleSection>}
          {doc.notes && <BibleSection title="补充说明"><p>{doc.notes}</p></BibleSection>}
          {!doc.goal && !doc.rules.length && !doc.style.length && !doc.prohibitions.length && !doc.verifyCommands.length && !doc.glossary.length && !doc.decisions.length && !doc.milestones.length && !doc.references.length && !doc.notes
            && <p className="mob-hint">Project Bible 还没有内容。</p>}
        </>}
  </div>;
}

function MemoryCard({ memory }: { memory: MobileProjectDetail['memory'] }) {
  const entries = memory.entries || [];
  return <div className="mob-settings-card">
    <h2><Brain size={16} />项目记忆</h2>
    {entries.length > 0 ? <>
      <p className="mob-hint">最近 <span className="mob-num">{entries.length}</span> 条改动与结论，只读展示。</p>
      <ul className="mob-proj-memory-list">{entries.map(entry => <MemoryRow key={entry.id} entry={entry} />)}</ul>
    </> : memory.digest
      ? <p className="mob-proj-digest">{memory.digest}</p>
      : <p className="mob-hint">这个项目还没有可查看的记忆。</p>}
  </div>;
}

function MemoryRow({ entry }: { entry: MobileMemoryEntry }) {
  const meta = [KIND_LABELS[entry.kind] || entry.kind, entry.executorId, entry.scope].filter(Boolean).join(' · ');
  return <li className="mob-proj-memory-item">
    <div className="mob-proj-memory-head">
      <strong>{entry.title || '未命名记忆'}</strong>
      <time className="mob-num">{time(entry.updatedAt || entry.createdAt || undefined)}</time>
    </div>
    {meta && <small>{meta}</small>}
    {entry.summary && <p>{entry.summary}</p>}
    {entry.improvements.length > 0 && <p>改进：{entry.improvements.join('；')}</p>}
    {entry.openQuestions.length > 0 && <p>待办：{entry.openQuestions.join('；')}</p>}
  </li>;
}
