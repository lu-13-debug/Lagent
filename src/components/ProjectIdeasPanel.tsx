import { useEffect, useState } from 'react';
import { Lightbulb, Merge, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { WorkIdeaDraft, WorkProjectIdea } from '../api';
import type { WorkProject } from '../superagent';

const STATUS_LABEL: Record<string, string> = { inbox: '待编译', draft: '草稿', confirmed: '已确认', dispatched: '已派单', merged: '已合并' };
type DraftText = { goal: string; constraints: string; prohibitions: string; verifyCommands: string; priority: string; notes: string };

function draftToText(draft: WorkIdeaDraft | null): DraftText {
  if (!draft) return { goal: '', constraints: '', prohibitions: '', verifyCommands: '', priority: 'normal', notes: '' };
  return {
    goal: draft.goal || '', constraints: (draft.constraints || []).join('\n'), prohibitions: (draft.prohibitions || []).join('\n'),
    verifyCommands: (draft.verifyCommands || []).join('\n'), priority: draft.priority || 'normal', notes: draft.notes || ''
  };
}
const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
const textToDraft = (value: DraftText): WorkIdeaDraft => ({
  goal: value.goal.trim(), constraints: lines(value.constraints), prohibitions: lines(value.prohibitions),
  verifyCommands: lines(value.verifyCommands), priority: ['low', 'normal', 'high'].includes(value.priority) ? value.priority as WorkIdeaDraft['priority'] : 'normal', notes: value.notes.trim()
});

/** 项目页想法收件箱：零散想法 → 结构化任务草稿 → 确认建任务；支持合并去重。 */
export function ProjectIdeasPanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [ideas, setIdeas] = useState<WorkProjectIdea[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, DraftText>>({});

  const syncDrafts = (list: WorkProjectIdea[]) => {
    setDrafts(previous => {
      const next: Record<string, DraftText> = {};
      for (const idea of list) next[idea.id] = previous[idea.id] || draftToText(idea.draft);
      return next;
    });
  };
  const load = async () => {
    setBusy('load');
    try {
      const result = await api.workProjectIdeas(project.id);
      setEnabled(result.enabled);
      setIdeas(result.ideas || []);
      syncDrafts(result.ideas || []);
    } catch (err) { notify(err instanceof Error ? err.message : '读取想法收件箱失败', true); }
    finally { setBusy(''); }
  };
  useEffect(() => { setSelected(new Set()); setDrafts({}); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [project.id]);

  if (enabled === false) {
    return (
      <section className="pj-ext-card pj-ideas">
        <div className="pj-ext-head"><Lightbulb size={14} /><strong>想法收件箱</strong><span className="pj-ext-tag">未开启</span></div>
        <div className="pj-ext-empty">在服务端设置 <code>LAGENT_IDEA_INBOX=1</code> 并重启后，可把零散想法/口语化需求编译成带目标、约束、禁止项与验收命令的任务草稿；默认关闭时只保留原有能力。</div>
        <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
      </section>
    );
  }
  if (enabled === null) return <section className="pj-ext-card pj-ideas"><div className="pj-ext-empty">{busy === 'load' ? '正在读取想法收件箱…' : '想法收件箱尚未加载'}</div></section>;

  const add = async () => {
    if (!text.trim()) return;
    setBusy('add');
    try {
      const result = await api.workAddProjectIdea(project.id, { text });
      setIdeas(list => [result.idea, ...list]);
      setDrafts(previous => ({ ...previous, [result.idea.id]: draftToText(null) }));
      setText('');
      notify('想法已收进收件箱');
    } catch (err) { notify(err instanceof Error ? err.message : '保存想法失败', true); }
    finally { setBusy(''); }
  };
  const compile = async (idea: WorkProjectIdea) => {
    setBusy(`compile:${idea.id}`);
    try {
      const result = await api.workCompileProjectIdea(project.id, idea.id);
      setIdeas(list => list.map(item => item.id === idea.id ? result.idea : item));
      setDrafts(previous => ({ ...previous, [idea.id]: draftToText(result.idea.draft) }));
      notify(result.idea.compiledBy === 'model' ? '已用模型编译为任务草稿，请确认后建任务' : '已编译为任务草稿（本地规则），请确认后建任务');
    } catch (err) { notify(err instanceof Error ? err.message : '编译想法失败', true); }
    finally { setBusy(''); }
  };
  const confirm = async (idea: WorkProjectIdea) => {
    setBusy(`confirm:${idea.id}`);
    try {
      const draft = textToDraft(drafts[idea.id] || draftToText(idea.draft));
      const result = await api.workConfirmProjectIdea(project.id, idea.id, draft);
      setIdeas(list => list.map(item => item.id === idea.id ? result.idea : item));
      notify(result.ticket?.id ? `已建任务并派发（${result.ticket.id.slice(0, 8)}）` : '已确认草稿');
    } catch (err) { notify(err instanceof Error ? err.message : '确认建任务失败', true); }
    finally { setBusy(''); }
  };
  const remove = async (idea: WorkProjectIdea) => {
    setBusy(`remove:${idea.id}`);
    try {
      await api.workDeleteProjectIdea(project.id, idea.id);
      setIdeas(list => list.filter(item => item.id !== idea.id));
      setSelected(current => { const next = new Set(current); next.delete(idea.id); return next; });
    } catch (err) { notify(err instanceof Error ? err.message : '删除想法失败', true); }
    finally { setBusy(''); }
  };
  const merge = async () => {
    if (selected.size < 2) return;
    setBusy('merge');
    try {
      const result = await api.workMergeProjectIdeas(project.id, [...selected]);
      notify(`已合并 ${result.merged.length} 条想法并去重`);
      setSelected(new Set());
      await load();
    } catch (err) { notify(err instanceof Error ? err.message : '合并想法失败', true); }
    finally { setBusy(''); }
  };
  const toggle = (id: string) => setSelected(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const patchDraft = (ideaId: string, key: keyof DraftText, value: string) => setDrafts(previous => ({ ...previous, [ideaId]: { ...(previous[ideaId] || draftToText(null)), [key]: value } }));

  return (
    <section className="pj-ext-card pj-ideas">
      <div className="pj-ext-head">
        <Lightbulb size={14} /><strong>想法收件箱</strong><span className="pj-ext-tag">{ideas.length} 条</span>
        <div className="pj-bible-tools">
          <button className="pj-ext-btn" onClick={() => void merge()} disabled={selected.size < 2 || Boolean(busy)}><Merge size={12} />合并所选（{selected.size}）</button>
          <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
        </div>
      </div>
      <div className="pj-ref-form pj-idea-add">
        <textarea rows={2} value={text} maxLength={3000} onChange={event => setText(event.target.value)} placeholder="随时记下想法或吐槽，例如：登录页要快，必须支持手机号，不要改后端" />
        <button className="pj-ext-btn" onClick={() => void add()} disabled={busy === 'add' || !text.trim()}>收进收件箱</button>
      </div>
      {ideas.length === 0 ? <div className="pj-ext-empty">还没有想法。记下口语化需求后点「编译」，会生成含目标、约束、禁止项与验收命令的草稿，确认后才会建任务。</div> : (
        <ul className="pj-ref-list">
          {ideas.map(idea => {
            const draft = drafts[idea.id] || draftToText(idea.draft);
            const merged = idea.status === 'merged';
            return (
              <li key={idea.id} className="pj-ref-item pj-idea-item">
                <input type="checkbox" className="pj-idea-check" disabled={merged} checked={selected.has(idea.id)} onChange={() => toggle(idea.id)} aria-label="选择要合并的想法" />
                <div className="pj-ref-main">
                  <div className="pj-ref-title">
                    <span className="pj-bible-section">{STATUS_LABEL[idea.status] || idea.status}</span>
                    <span className="pj-bible-reason">{idea.source === 'voice' ? '语音转写' : idea.source === 'external' ? '外部摘录' : '文字'}</span>
                    {idea.ticketId && <span className="pj-bible-reason">工单 {idea.ticketId.slice(0, 8)}</span>}
                  </div>
                  {merged ? <p className="pj-idea-text">{idea.text}</p> : (
                    <>
                      <p className="pj-idea-text">{idea.text}</p>
                      {!idea.draft && idea.status === 'inbox' && <div><button className="pj-ext-btn pj-ext-primary" onClick={() => void compile(idea)} disabled={Boolean(busy)}><Sparkles size={12} />{busy === `compile:${idea.id}` ? '编译中…' : '编译为任务草稿'}</button></div>}
                      {idea.draft && idea.status !== 'dispatched' && (
                        <div className="pj-idea-draft">
                          <label className="pj-bible-wide"><span>目标</span><input value={draft.goal} onChange={event => patchDraft(idea.id, 'goal', event.target.value)} /></label>
                          <label><span>约束（每行一条）</span><textarea rows={2} value={draft.constraints} onChange={event => patchDraft(idea.id, 'constraints', event.target.value)} /></label>
                          <label><span>禁止项（每行一条）</span><textarea rows={2} value={draft.prohibitions} onChange={event => patchDraft(idea.id, 'prohibitions', event.target.value)} /></label>
                          <label><span>验收命令（每行一条）</span><textarea rows={2} value={draft.verifyCommands} onChange={event => patchDraft(idea.id, 'verifyCommands', event.target.value)} /></label>
                          <label><span>优先级</span><select value={draft.priority} onChange={event => patchDraft(idea.id, 'priority', event.target.value)}><option value="low">低</option><option value="normal">普通</option><option value="high">高</option></select></label>
                          <div className="pj-idea-actions">
                            <button className="pj-ext-btn pj-ext-primary" onClick={() => void confirm(idea)} disabled={Boolean(busy) || !draft.goal.trim()}>{busy === `confirm:${idea.id}` ? '派发中…' : '确认并建任务'}</button>
                            <button className="pj-ext-btn" onClick={() => void compile(idea)} disabled={Boolean(busy) || busy === `compile:${idea.id}`}><Sparkles size={12} />重新编译</button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
                <button className="pj-ext-btn pj-ref-remove" title="删除想法" aria-label="删除想法" onClick={() => void remove(idea)} disabled={Boolean(busy)}><Trash2 size={12} /></button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
