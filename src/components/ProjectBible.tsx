import { useEffect, useMemo, useState } from 'react';
import type { ChangeEvent } from 'react';
import { BookOpen, Copy, Download, History, RefreshCw, Save, Sparkles, Upload } from 'lucide-react';
import { api } from '../api';
import type { WorkBibleDoc, WorkBibleSuggestion, WorkBibleVersion, WorkProjectBible } from '../api';
import type { WorkProject } from '../superagent';

type Draft = {
  goal: string;
  rules: string;
  style: string;
  glossary: string;
  references: string;
  decisions: string;
  prohibitions: string;
  verifyCommands: string;
  milestones: string;
  notes: string;
};

const EMPTY_DRAFT: Draft = { goal: '', rules: '', style: '', glossary: '', references: '', decisions: '', prohibitions: '', verifyCommands: '', milestones: '', notes: '' };

const SECTION_LABELS: Record<string, string> = {
  goal: '核心目标', rules: '核心规则', style: '风格与约束', decisions: '设计决策',
  milestones: '里程碑', verifyCommands: '验收命令', prohibitions: '禁止项'
};

const splitLines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
const splitPair = (line: string) => {
  const index = line.search(/[：:]/);
  if (index <= 0) return null;
  const left = line.slice(0, index).trim();
  const right = line.slice(index + 1).trim();
  return left ? [left, right] as const : null;
};

function docToDraft(doc: WorkBibleDoc | null): Draft {
  if (!doc) return EMPTY_DRAFT;
  return {
    goal: doc.goal || '',
    rules: (doc.rules || []).join('\n'),
    style: (doc.style || []).join('\n'),
    glossary: (doc.glossary || []).map(item => `${item.term}：${item.meaning || ''}`).join('\n'),
    references: (doc.references || []).map(item => `${item.title}：${item.note || ''}`).join('\n'),
    decisions: (doc.decisions || []).map(item => item.text).join('\n'),
    prohibitions: (doc.prohibitions || []).join('\n'),
    verifyCommands: (doc.verifyCommands || []).join('\n'),
    milestones: (doc.milestones || []).map(item => `${item.status === 'done' ? '[x]' : item.status === 'doing' ? '[~]' : '[ ]'} ${item.title}`).join('\n'),
    notes: doc.notes || ''
  };
}

function draftToDoc(draft: Draft): WorkBibleDoc {
  return {
    goal: draft.goal,
    rules: splitLines(draft.rules),
    style: splitLines(draft.style),
    glossary: splitLines(draft.glossary).map(splitPair).filter((pair): pair is readonly [string, string] => Boolean(pair)).map(([term, meaning]) => ({ term, meaning })),
    references: splitLines(draft.references).map(splitPair).filter((pair): pair is readonly [string, string] => Boolean(pair)).map(([title, note]) => ({ title, note })),
    decisions: splitLines(draft.decisions).map(text => ({ text })),
    prohibitions: splitLines(draft.prohibitions),
    verifyCommands: splitLines(draft.verifyCommands),
    milestones: splitLines(draft.milestones).map(line => {
      const match = /^\[(x|~| )\]\s*(.+)$/i.exec(line);
      if (!match) return { title: line, status: 'todo' as const };
      const status = match[1].toLowerCase() === 'x' ? 'done' as const : match[1] === '~' ? 'doing' as const : 'todo' as const;
      return { title: match[2].trim(), status };
    }).filter(item => item.title),
    notes: draft.notes
  };
}

const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 项目页 Project Bible 区块：结构化知识库编辑、候选采纳、版本历史、导出与写入项目规则。 */
export function ProjectBiblePanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [bible, setBible] = useState<WorkProjectBible | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [suggestions, setSuggestions] = useState<WorkBibleSuggestion[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [versions, setVersions] = useState<WorkBibleVersion[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const dirty = useMemo(() => {
    if (!bible?.doc) return false;
    const base = docToDraft(bible.doc);
    return Object.keys(base).some(key => base[key as keyof Draft] !== draft[key as keyof Draft]);
  }, [bible, draft]);

  const loadSuggestions = async () => {
    try {
      const result = await api.workProjectBibleSuggestions(project.id);
      setSuggestions(result.suggestions || []);
    } catch { setSuggestions([]); }
  };
  const loadHistory = async () => {
    try {
      const result = await api.workProjectBibleHistory(project.id);
      setVersions(result.versions || []);
    } catch { setVersions([]); }
  };
  const load = async () => {
    setBusy('load');
    setError('');
    try {
      const result = await api.workProjectBible(project.id);
      setBible(result.bible);
      setDraft(docToDraft(result.bible.doc));
      if (result.bible.enabled) { await loadSuggestions(); if (historyOpen) await loadHistory(); }
      else { setSuggestions([]); setVersions([]); }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 Project Bible 失败');
    } finally { setBusy(''); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [project.id]);

  const applySaved = async (result: WorkProjectBible, message: string) => {
    setBible(result);
    setDraft(docToDraft(result.doc));
    setSelected(new Set());
    notify(message);
    await loadSuggestions();
    if (historyOpen) await loadHistory();
  };

  const save = async () => {
    if (!bible?.enabled) return;
    setBusy('save');
    try {
      const result = await api.workSaveProjectBible(project.id, draftToDoc(draft));
      await applySaved(result.bible, `Project Bible 已保存为 v${result.bible.version}`);
    } catch (err) { notify(err instanceof Error ? err.message : '保存 Project Bible 失败', true); }
    finally { setBusy(''); }
  };

  const exportMarkdown = async () => {
    setBusy('export');
    try {
      const result = await api.workProjectBibleMarkdown(project.id);
      downloadText(result.filename, result.markdown);
      notify(`已导出 ${result.filename}`);
    } catch (err) { notify(err instanceof Error ? err.message : '导出 Project Bible 失败', true); }
    finally { setBusy(''); }
  };

  const copySummary = async () => {
    if (!bible?.markdown) return;
    try {
      await navigator.clipboard.writeText(bible.markdown);
      notify('已复制 Project Bible Markdown');
    } catch { notify('浏览器不允许访问剪贴板，请用「导出 Markdown」', true); }
  };

  const writeToRules = async () => {
    setBusy('rules');
    try {
      const result = await api.workLibraryApply(project.id, { includeBible: true });
      const files = result.sync.changedFiles || [];
      notify(files.length ? `已把 Bible 摘要写入：${files.join('、')}` : '项目规则里的 Bible 摘要已是最新，无变化');
    } catch (err) { notify(err instanceof Error ? err.message : '写入项目规则失败', true); }
    finally { setBusy(''); }
  };

  const acceptSuggestions = async () => {
    if (!selected.size) return;
    setBusy('accept');
    try {
      const result = await api.workAcceptProjectBibleSuggestions(project.id, [...selected]);
      await applySaved(result.bible, `已采纳 ${result.bible.accepted} 条候选，保存为 v${result.bible.version}`);
    } catch (err) { notify(err instanceof Error ? err.message : '采纳候选失败', true); }
    finally { setBusy(''); }
  };

  const restore = async (versionId: string) => {
    setBusy(`restore:${versionId}`);
    try {
      const result = await api.workRestoreProjectBible(project.id, versionId);
      await applySaved(result.bible, `已恢复为 v${result.bible.version}（基于 v${versions.find(v => v.id === versionId)?.version ?? '?'}）`);
    } catch (err) { notify(err instanceof Error ? err.message : '恢复版本失败', true); }
    finally { setBusy(''); }
  };

  const toggleHistory = async () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) await loadHistory();
  };

  const setField = (key: keyof Draft) => (event: ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(current => ({ ...current, [key]: event.target.value }));
  };
  const toggleSuggestion = (id: string) => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  if (!bible && error) {
    return <section className="pj-ext-card pj-bible"><div className="pj-ext-empty">{error}</div></section>;
  }
  if (!bible) {
    return <section className="pj-ext-card pj-bible"><div className="pj-ext-empty">{busy === 'load' ? '正在读取 Project Bible…' : 'Project Bible 尚未加载'}</div></section>;
  }
  if (!bible.enabled) {
    return (
      <section className="pj-ext-card pj-bible">
        <div className="pj-ext-head">
          <BookOpen size={14} /><strong>Project Bible · 项目知识库</strong><span className="pj-ext-tag">未开启</span>
        </div>
        <div className="pj-ext-empty">在服务端设置 <code>LAGENT_PROJECT_BIBLE=1</code> 并重启后，可在这里维护项目目标、规则、禁止项、验收命令与里程碑；关闭时不影响现有项目与 Agent 行为。</div>
        <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
      </section>
    );
  }

  return (
    <section className="pj-ext-card pj-bible">
      <div className="pj-ext-head">
        <BookOpen size={14} /><strong>Project Bible · 项目知识库</strong>
        <span className="pj-ext-tag">v{bible.version}{bible.updatedAt ? ` · ${formatTime(bible.updatedAt)}` : ' · 尚未保存'}</span>
        {dirty && <span className="pj-ext-tag pj-ext-warn">有未保存修改</span>}
        <div className="pj-bible-tools">
          <button className="pj-ext-btn" onClick={() => setPreview(value => !value)} disabled={!bible.version}>{preview ? '编辑' : '预览'}</button>
          <button className="pj-ext-btn" onClick={() => void copySummary()} disabled={!bible.markdown}><Copy size={12} />复制摘要</button>
          <button className="pj-ext-btn" onClick={() => void exportMarkdown()} disabled={!bible.version || Boolean(busy)}><Download size={12} />导出 Markdown</button>
          <button className="pj-ext-btn" onClick={() => void writeToRules()} disabled={Boolean(busy)} title="把 Bible 摘要写入 CLAUDE.md / AGENTS.md / Cursor 规则托管块"><Upload size={12} />写入项目规则</button>
          <button className="pj-ext-btn" onClick={() => void toggleHistory()}><History size={12} />历史（{historyOpen ? versions.length : '…'}）</button>
          <button className="pj-ext-btn pj-ext-primary" onClick={() => void save()} disabled={Boolean(busy) || !dirty}><Save size={12} />{busy === 'save' ? '保存中…' : '保存为新版本'}</button>
        </div>
      </div>

      {preview ? (
        <pre className="pj-bible-md">{bible.markdown || '（暂无内容）'}</pre>
      ) : (
        <div className="pj-bible-grid">
          <label className="pj-bible-wide"><span>核心目标</span><textarea rows={2} value={draft.goal} onChange={setField('goal')} placeholder="这个项目要解决什么问题、给谁用" /></label>
          <label><span>核心规则 / 玩法 / 业务规则（每行一条）</span><textarea rows={4} value={draft.rules} onChange={setField('rules')} placeholder="先读 Bible 再动手" /></label>
          <label><span>风格与约束（每行一条）</span><textarea rows={4} value={draft.style} onChange={setField('style')} placeholder="界面克制，不引入新状态库" /></label>
          <label><span>禁止项（每行一条）</span><textarea rows={3} value={draft.prohibitions} onChange={setField('prohibitions')} placeholder="不修改用户全局 CLI 配置" /></label>
          <label><span>验收命令（每行一条）</span><textarea rows={3} value={draft.verifyCommands} onChange={setField('verifyCommands')} placeholder="npm run check:changed" /></label>
          <label><span>术语表（每行「术语：释义」）</span><textarea rows={3} value={draft.glossary} onChange={setField('glossary')} placeholder="Bible：项目知识库" /></label>
          <label><span>设计决策（每行一条）</span><textarea rows={3} value={draft.decisions} onChange={setField('decisions')} placeholder="默认关闭，需要显式开关" /></label>
          <label><span>里程碑（每行 `[x] 标题` / `[~] 标题` / `[ ] 标题`）</span><textarea rows={3} value={draft.milestones} onChange={setField('milestones')} placeholder="[x] R1 观测台" /></label>
          <label><span>参考素材索引（每行「标题：说明」）</span><textarea rows={2} value={draft.references} onChange={setField('references')} placeholder="首页截图：参考信息层级" /></label>
          <label className="pj-bible-wide"><span>补充说明</span><textarea rows={2} value={draft.notes} onChange={setField('notes')} /></label>
        </div>
      )}

      {suggestions.length > 0 && (
        <div className="pj-bible-suggestions">
          <div className="pj-bible-subhead"><Sparkles size={12} /><strong>候选条目</strong><span>来自项目简报与最近变更，确认后才会入库</span>
            <button className="pj-ext-btn pj-ext-primary" onClick={() => void acceptSuggestions()} disabled={!selected.size || Boolean(busy)}>采纳所选（{selected.size}）</button>
          </div>
          <div className="pj-bible-suggestion-list">
            {suggestions.map(item => (
              <label key={item.id} className="pj-bible-suggestion">
                <input type="checkbox" checked={selected.has(item.id)} onChange={() => toggleSuggestion(item.id)} />
                <span className="pj-bible-section">{SECTION_LABELS[item.section] || item.section}</span>
                <span className="pj-bible-value">{item.value}</span>
                <span className="pj-bible-reason">{item.reason}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {historyOpen && (
        <div className="pj-bible-history">
          <div className="pj-bible-subhead"><History size={12} /><strong>版本历史</strong><span>恢复旧版本会追加为新版本，不覆盖现有历史</span></div>
          {versions.length === 0 ? <div className="pj-ext-empty">还没有保存过版本。</div> : versions.map(row => (
            <div key={row.id} className="pj-bible-version">
              <span className="pj-bible-section">v{row.version}</span>
              <span>{formatTime(row.createdAt)}</span>
              <span className="pj-bible-reason">{row.source === 'restore' ? `恢复自 v${versions.find(v => v.id === row.restoredFrom)?.version ?? '旧版'}` : row.source === 'suggestion' ? (row.note || '采纳候选') : (row.note || '手动保存')}</span>
              <button className="pj-ext-btn" onClick={() => void restore(row.id)} disabled={Boolean(busy)}>恢复</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
