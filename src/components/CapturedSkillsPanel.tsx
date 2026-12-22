import { useEffect, useState } from 'react';
import { History, RefreshCw, Save, Sparkles, Trash2, Upload, Wand2 } from 'lucide-react';
import { api } from '../api';
import type { WorkCapturedSkill, WorkCapturedSkillTemplate, WorkCapturedSkillVersion } from '../api';
import type { WorkProject } from '../superagent';

const STATUS_LABELS: Record<string, string> = { draft: '草稿', enabled: '已启用', disabled: '已停用' };
const formatTime = (value?: string) => (value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

export function CapturedSkillsPanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [skills, setSkills] = useState<WorkCapturedSkill[]>([]);
  const [templates, setTemplates] = useState<WorkCapturedSkillTemplate[]>([]);
  const [busy, setBusy] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [ticketId, setTicketId] = useState('');
  const [captureName, setCaptureName] = useState('');
  const [goal, setGoal] = useState('');
  const [recommended, setRecommended] = useState<WorkCapturedSkill[]>([]);
  const [editing, setEditing] = useState<{ slug: string; scope: 'project' | 'global'; body: string; description: string } | null>(null);
  const [history, setHistory] = useState<{ slug: string; scope: 'project' | 'global'; versions: WorkCapturedSkillVersion[] } | null>(null);

  const load = async () => {
    setBusy('load');
    try {
      const result = await api.workCapturedSkills(project.id);
      setEnabled(result.enabled);
      setSkills(result.skills || []);
      setTemplates(result.templates || []);
      if (!result.enabled) { setHistory(null); setEditing(null); }
    } catch (err) { notify(err instanceof Error ? err.message : '读取技能捕获失败', true); }
    finally { setBusy(''); setLoaded(true); }
  };
  useEffect(() => { setRecommended([]); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [project.id]);

  const run = async (key: string, action: () => Promise<void>, fallback: string) => {
    setBusy(key);
    try { await action(); }
    catch (err) { notify(err instanceof Error ? err.message : fallback, true); }
    finally { setBusy(''); }
  };

  const installTemplate = (template: string) => run(`tpl:${template}`, async () => {
    await api.workInstallCapturedSkillTemplate(project.id, template);
    notify('已安装「Swarm 协作」技能模板');
    await load();
  }, '安装技能模板失败');

  const capture = () => run('capture', async () => {
    if (!ticketId.trim()) { notify('请填写已完成任务的 id', true); return; }
    const result = await api.workCaptureSkill(project.id, { ticketId: ticketId.trim(), ...(captureName.trim() ? { name: captureName.trim() } : {}) });
    setTicketId(''); setCaptureName('');
    notify(`已捕获技能草稿「${result.skill.name}」，确认内容后再启用`);
    await load();
  }, '捕获技能失败');

  const recommend = () => run('recommend', async () => {
    if (!goal.trim()) { notify('请先输入任务目标', true); return; }
    const result = await api.workRecommendCapturedSkills(project.id, goal.trim());
    setRecommended(result.skills || []);
    if (!result.skills?.length) notify('没有匹配的已启用技能');
  }, '推荐技能失败');

  const setStatus = (skill: WorkCapturedSkill, action: 'enable' | 'disable') => run(`${action}:${skill.slug}`, async () => {
    await api.workSetCapturedSkillStatus(project.id, skill.slug, action, skill.scope);
    notify(action === 'enable' ? `已启用技能「${skill.name}」` : `已停用技能「${skill.name}」`);
    await load();
  }, '更新技能状态失败');

  const saveEdit = () => run('save', async () => {
    if (!editing || !editing.body.trim()) { notify('技能正文不能为空', true); return; }
    const result = await api.workSaveCapturedSkill(project.id, editing.slug, { body: editing.body, description: editing.description, scope: editing.scope });
    setEditing(null);
    notify(`已保存为 v${result.skill.version}`);
    await load();
  }, '保存技能失败');

  const toggleHistory = (skill: WorkCapturedSkill) => run(`history:${skill.slug}`, async () => {
    if (history?.slug === skill.slug) { setHistory(null); return; }
    const result = await api.workCapturedSkillHistory(project.id, skill.slug, skill.scope);
    setHistory({ slug: skill.slug, scope: skill.scope, versions: result.versions || [] });
  }, '读取技能历史失败');

  const rollback = (skill: WorkCapturedSkill, versionId: string) => run(`rollback:${skill.slug}`, async () => {
    const result = await api.workRollbackCapturedSkill(project.id, skill.slug, versionId, skill.scope);
    notify(`已恢复旧版本内容为 v${result.skill.version}`);
    setHistory(null);
    await load();
  }, '回滚技能失败');

  const remove = (skill: WorkCapturedSkill) => run(`remove:${skill.slug}`, async () => {
    await api.workDeleteCapturedSkill(project.id, skill.slug, skill.scope);
    notify(`已删除技能「${skill.name}」`);
    await load();
  }, '删除技能失败');

  const syncToRules = () => run('sync', async () => {
    const result = await api.workLibraryApply(project.id, { includeCapturedSkills: true });
    notify(`已把启用技能写入项目规则（更新 ${result.sync.changed} 个文件）`);
  }, '写入项目规则失败');

  if (!loaded) return <section className="pj-ext-card"><div className="pj-ext-empty">正在读取技能捕获…</div></section>;
  if (!enabled) {
    return (
      <section className="pj-ext-card">
        <div className="pj-ext-head"><Sparkles size={14} /><strong>Skill 捕获 · Swarm 协作</strong><span className="pj-ext-tag">未开启</span></div>
        <div className="pj-ext-empty">在服务端设置 <code>LAGENT_SKILL_CAPTURE=1</code> 并重启后，可从成功任务提炼 SKILL.md、安装 Swarm 协作模板并同步到项目规则；关闭时不影响现有技能中心。</div>
        <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
      </section>
    );
  }

  return (
    <section className="pj-ext-card">
      <div className="pj-ext-head">
        <Sparkles size={14} /><strong>Skill 捕获 · Swarm 协作</strong>
        <span className="pj-ext-tag">{skills.length} 个技能</span>
        <div className="pj-bible-tools">
          {templates.map(tpl => (
            <button key={tpl.id} className="pj-ext-btn" onClick={() => void installTemplate(tpl.id)} disabled={Boolean(busy)} title={tpl.description}><Wand2 size={12} />安装「{tpl.name}」模板</button>
          ))}
          <button className="pj-ext-btn" onClick={() => void syncToRules()} disabled={Boolean(busy)}><Upload size={12} />写入项目规则</button>
          <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
        </div>
      </div>

      <div className="pj-bible-grid">
        <label><span>从已完成任务捕获（任务 id）</span><input value={ticketId} onChange={event => setTicketId(event.target.value)} placeholder="填写状态为已完成的任务 id" /></label>
        <label><span>技能名称（可选）</span><input value={captureName} onChange={event => setCaptureName(event.target.value)} placeholder="默认用任务标题" /></label>
        <div className="pj-bible-wide"><button className="pj-ext-btn pj-ext-primary" onClick={() => void capture()} disabled={Boolean(busy)}><Save size={12} />捕获为草稿</button></div>
      </div>

      <div className="pj-bible-grid">
        <label className="pj-bible-wide"><span>按目标推荐已启用技能</span><input value={goal} onChange={event => setGoal(event.target.value)} placeholder="描述接下来要做的事，匹配技能库" /></label>
        <div className="pj-bible-wide"><button className="pj-ext-btn" onClick={() => void recommend()} disabled={Boolean(busy)}><Sparkles size={12} />推荐</button></div>
      </div>
      {recommended.length > 0 && (
        <div className="pj-bible-suggestion-list">
          {recommended.map(item => (
            <div key={`${item.scope}:${item.slug}`} className="pj-bible-suggestion">
              <strong>{item.name}</strong><code>{item.slug}</code><span className="pj-bible-reason">{item.description}</span>
            </div>
          ))}
        </div>
      )}

      {skills.length === 0 && <div className="pj-ext-empty">还没有捕获的技能。可先安装 Swarm 协作模板，或从已完成任务捕获。</div>}
      <div className="pj-bible-suggestion-list">
        {skills.map(skill => (
          <div key={`${skill.scope}:${skill.slug}`} className="pj-bible-suggestion">
            <div className="pj-ext-head" style={{ width: '100%' }}>
              <strong>{skill.name}</strong><code>{skill.slug}</code>
              <span className="pj-ext-tag">{STATUS_LABELS[skill.status] || skill.status}</span>
              <span className="pj-ext-tag">v{skill.version} · {skill.scope === 'global' ? '全局' : '本项目'}{skill.createdBy === 'capture' ? ' · 任务捕获' : skill.createdBy === 'template' ? ' · 模板' : ' · 手写'}</span>
              <div className="pj-bible-tools">
                {skill.status !== 'enabled'
                  ? <button className="pj-ext-btn pj-ext-primary" onClick={() => void setStatus(skill, 'enable')} disabled={Boolean(busy)}>启用</button>
                  : <button className="pj-ext-btn" onClick={() => void setStatus(skill, 'disable')} disabled={Boolean(busy)}>停用</button>}
                <button className="pj-ext-btn" onClick={() => setEditing({ slug: skill.slug, scope: skill.scope, body: skill.body, description: skill.description })} disabled={Boolean(busy)}>编辑</button>
                <button className="pj-ext-btn" onClick={() => void toggleHistory(skill)} disabled={Boolean(busy)}><History size={12} />历史</button>
                <button className="pj-ext-btn" onClick={() => void remove(skill)} disabled={Boolean(busy)}><Trash2 size={12} />删除</button>
              </div>
            </div>
            <span className="pj-bible-reason">{skill.description}{skill.updatedAt ? ` · 更新于 ${formatTime(skill.updatedAt)}` : ''}</span>
            {editing?.slug === skill.slug && editing.scope === skill.scope && (
              <div className="pj-bible-grid" style={{ width: '100%' }}>
                <label className="pj-bible-wide"><span>说明</span><input value={editing.description} onChange={event => setEditing({ ...editing, description: event.target.value })} /></label>
                <label className="pj-bible-wide"><span>SKILL.md 正文</span><textarea rows={10} value={editing.body} onChange={event => setEditing({ ...editing, body: event.target.value })} /></label>
                <div className="pj-bible-wide">
                  <button className="pj-ext-btn pj-ext-primary" onClick={() => void saveEdit()} disabled={Boolean(busy)}><Save size={12} />保存为新版本</button>
                  <button className="pj-ext-btn" onClick={() => setEditing(null)} disabled={Boolean(busy)}>取消</button>
                </div>
              </div>
            )}
            {history?.slug === skill.slug && (
              <div className="pj-bible-suggestion-list" style={{ width: '100%' }}>
                {history.versions.map(row => (
                  <div key={row.id} className="pj-bible-suggestion">
                    <span className="pj-bible-section">v{row.version}</span><span className="pj-bible-value">{STATUS_LABELS[row.status] || row.status}{row.rollbackFrom ? ` · 来自 v${row.rollbackFrom}` : ''}</span>
                    <span className="pj-bible-reason">{formatTime(row.createdAt)}</span>
                    <button className="pj-ext-btn" onClick={() => void rollback(skill, row.id)} disabled={Boolean(busy)}>恢复此版本</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
