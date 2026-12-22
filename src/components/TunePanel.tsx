import { useEffect, useMemo, useState } from 'react';
import { Download, History, RefreshCw, RotateCcw, Save, SlidersHorizontal, Undo2 } from 'lucide-react';
import { api } from '../api';
import type { WorkProjectTunes, WorkTuneHistoryEntry, WorkTuneParam } from '../api';
import type { WorkProject } from '../superagent';

const formatTime = (value?: string) => (value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const downloadHtml = (filename: string, html: string) => {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const SAMPLE_SCHEMA = JSON.stringify({
  title: 'My Tune Panel',
  previewUrl: 'http://localhost:5173/',
  params: [
    { name: 'gravity', label: '重力', type: 'slider', file: 'src/config.json', jsonPath: 'physics.gravity', min: 0, max: 50, step: 0.5, default: 9.8 }
  ]
}, null, 2);

export function TunePanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [tunes, setTunes] = useState<WorkProjectTunes | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState('');
  const [previewKey, setPreviewKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<WorkTuneHistoryEntry[]>([]);
  const [schemaText, setSchemaText] = useState('');
  const [editingSchema, setEditingSchema] = useState(false);

  const load = async () => {
    setBusy('load');
    try {
      const result = await api.workProjectTunes(project.id);
      setTunes(result);
      setValues(result.values || {});
      if (!result.enabled) { setHistory([]); setHistoryOpen(false); setEditingSchema(false); }
    } catch (err) { notify(err instanceof Error ? err.message : '读取调参面板失败', true); }
    finally { setBusy(''); }
  };
  useEffect(() => { setHistoryOpen(false); setEditingSchema(false); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [project.id]);

  const dirty = useMemo(() => {
    if (!tunes) return {} as Record<string, unknown>;
    const diff: Record<string, unknown> = {};
    for (const param of tunes.params) {
      if (values[param.name] !== param.value) diff[param.name] = values[param.name];
    }
    return diff;
  }, [tunes, values]);
  const dirtyCount = Object.keys(dirty).length;

  const run = async (key: string, action: () => Promise<void>, fallback: string) => {
    setBusy(key);
    try { await action(); }
    catch (err) { notify(err instanceof Error ? err.message : fallback, true); }
    finally { setBusy(''); }
  };

  const apply = () => run('apply', async () => {
    if (!dirtyCount) { notify('没有改动的参数', true); return; }
    const result = await api.workApplyTuneValues(project.id, dirty);
    setValues(result.values);
    setTunes(current => current ? { ...current, values: result.values, params: current.params.map(param => ({ ...param, value: result.values[param.name] })), historyCount: current.historyCount + 1 } : current);
    setPreviewKey(key => key + 1);
    if (historyOpen) await refreshHistory();
    notify(result.rerunSuggested ? '已写回配置，请重跑项目查看效果' : '已写回配置并刷新预览');
  }, '写回调参失败');

  const refreshHistory = async () => {
    const result = await api.workTuneHistory(project.id);
    setHistory(result.history || []);
  };
  const toggleHistory = () => run('history', async () => {
    if (historyOpen) { setHistoryOpen(false); return; }
    await refreshHistory();
    setHistoryOpen(true);
  }, '读取调参历史失败');

  const undo = (historyId?: string) => run(`undo:${historyId || 'last'}`, async () => {
    const result = await api.workUndoTune(project.id, historyId);
    if (result.values) {
      setValues(result.values);
      setTunes(current => current ? { ...current, values: result.values || current.values, params: current.params.map(param => ({ ...param, value: result.values?.[param.name] })) } : current);
    } else await load();
    setPreviewKey(key => key + 1);
    await refreshHistory();
    notify(`已撤销并恢复 ${result.restored.length} 个文件`);
  }, '撤销调参失败');

  const saveSchema = () => run('schema', async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(schemaText); } catch { notify('声明不是合法 JSON，请检查括号与逗号', true); return; }
    const result = await api.workSaveTuneSchema(project.id, parsed);
    setTunes(result);
    setValues(result.values || {});
    setEditingSchema(false);
    setPreviewKey(key => key + 1);
    notify(`已保存 ${result.schemaPath || 'lagent.tunes.json'}（${result.params.length} 个参数）`);
  }, '保存调参声明失败');

  const exportHtml = () => run('export', async () => {
    const result = await api.workExportTunes(project.id);
    downloadHtml(result.filename, result.html);
    notify(`已导出 ${result.filename}`);
  }, '导出调参面板失败');

  if (!tunes) return <section className="pj-ext-card"><div className="pj-ext-empty">{busy === 'load' ? '正在读取调参面板…' : '调参面板尚未加载'}</div></section>;
  if (!tunes.enabled) {
    return (
      <section className="pj-ext-card">
        <div className="pj-ext-head"><SlidersHorizontal size={14} /><strong>调参面板</strong><span className="pj-ext-tag">未开启</span></div>
        <div className="pj-ext-empty">在服务端设置 <code>LAGENT_TUNES=1</code> 并重启后，可按项目内 <code>lagent.tunes.json</code> 声明渲染滑块/数字/颜色/下拉/开关面板并写回配置；关闭时不影响现有项目。</div>
        <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
      </section>
    );
  }

  const setValue = (name: string, value: unknown) => setValues(current => ({ ...current, [name]: value }));
  const renderControl = (param: WorkTuneParam) => {
    const value = values[param.name];
    if (param.type === 'toggle') {
      return <input type="checkbox" checked={Boolean(value)} onChange={event => setValue(param.name, event.target.checked)} />;
    }
    if (param.type === 'select') {
      return (
        <select value={String(value ?? '')} onChange={event => setValue(param.name, event.target.value)}>
          {(param.options || []).map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      );
    }
    if (param.type === 'color') {
      return (
        <span className="pj-tune-color">
          <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(String(value)) ? String(value) : '#000000'} onChange={event => setValue(param.name, event.target.value)} />
          <input value={String(value ?? '')} onChange={event => setValue(param.name, event.target.value)} />
        </span>
      );
    }
    if (param.type === 'slider') {
      return (
        <span className="pj-tune-slider">
          <input type="range" min={param.min} max={param.max} step={param.step || 1} value={Number(value)} onChange={event => setValue(param.name, Number(event.target.value))} />
          <input type="number" min={param.min} max={param.max} step={param.step || 1} value={Number(value)} onChange={event => setValue(param.name, event.target.value === '' ? '' : Number(event.target.value))} />
        </span>
      );
    }
    return <input type="number" {...(param.min !== undefined ? { min: param.min } : {})} {...(param.max !== undefined ? { max: param.max } : {})} step={param.step || 'any'} value={value === undefined ? '' : String(value)} onChange={event => setValue(param.name, event.target.value === '' ? '' : Number(event.target.value))} />;
  };

  return (
    <section className="pj-ext-card pj-tune">
      <div className="pj-ext-head">
        <SlidersHorizontal size={14} /><strong>{tunes.title || '调参面板'}</strong>
        {tunes.params.length > 0 && <span className="pj-ext-tag">{tunes.params.length} 个参数{dirtyCount ? ` · ${dirtyCount} 项未写回` : ''}</span>}
        <div className="pj-bible-tools">
          {tunes.params.length > 0 && <button className="pj-ext-btn pj-ext-primary" onClick={() => void apply()} disabled={Boolean(busy) || !dirtyCount}><Save size={12} />{busy === 'apply' ? '写回中…' : '写回并刷新'}</button>}
          {tunes.params.length > 0 && <button className="pj-ext-btn" onClick={() => setValues(Object.fromEntries(tunes.params.map(param => [param.name, param.value])))} disabled={Boolean(busy) || !dirtyCount}><RotateCcw size={12} />还原未写回</button>}
          {tunes.params.length > 0 && <button className="pj-ext-btn" onClick={() => void undo()} disabled={Boolean(busy) || !tunes.historyCount}><Undo2 size={12} />撤销上次</button>}
          {tunes.params.length > 0 && <button className="pj-ext-btn" onClick={() => void toggleHistory()} disabled={Boolean(busy)}><History size={12} />历史</button>}
          {tunes.params.length > 0 && <button className="pj-ext-btn" onClick={() => void exportHtml()} disabled={Boolean(busy)}><Download size={12} />导出 HTML</button>}
          <button className="pj-ext-btn" onClick={() => { setSchemaText(JSON.stringify(tunes.params.length ? { title: tunes.title, ...(tunes.previewUrl ? { previewUrl: tunes.previewUrl } : {}), params: tunes.params.map(({ value: _value, ...rest }) => ({ ...rest, jsonPath: rest.key })) } : JSON.parse(SAMPLE_SCHEMA), null, 2)); setEditingSchema(value => !value); }} disabled={Boolean(busy)}>{editingSchema ? '关闭声明编辑' : '编辑声明'}</button>
          <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
        </div>
      </div>

      {editingSchema && (
        <div className="pj-bible-grid">
          <label className="pj-bible-wide"><span>lagent.tunes.json 声明（保存后写入项目目录；只允许写其中声明的项目内文件）</span>
            <textarea rows={10} value={schemaText} onChange={event => setSchemaText(event.target.value)} spellCheck={false} />
          </label>
          <div className="pj-bible-wide">
            <button className="pj-ext-btn pj-ext-primary" onClick={() => void saveSchema()} disabled={Boolean(busy)}><Save size={12} />保存声明</button>
            <span className="pj-ext-tag" style={{ marginLeft: 8 }}>可用类型：slider / number / color / select / toggle；目标文件支持 .json（jsonPath）、.yaml/.yml（顶层键）、.env* 环境变量</span>
          </div>
        </div>
      )}

      {tunes.params.length === 0 && !editingSchema && (
        <div className="pj-ext-empty">项目还没有 <code>lagent.tunes.json</code>。点击「编辑声明」粘贴或编写参数声明后保存，即可在此实时调参。</div>
      )}

      {tunes.params.length > 0 && (
        <div className="pj-bible-grid">
          <div className="pj-tune-controls">
            {tunes.params.map(param => (
              <label key={param.name} className="pj-tune-row">
                <span className="pj-tune-label">
                  <strong>{param.label || param.name}</strong>
                  <small>{param.file}{param.key ? ` · ${param.key}` : ''}{param.description ? ` · ${param.description}` : ''}</small>
                </span>
                <span className="pj-tune-input">
                  {renderControl(param)}
                  {param.unit && <em>{param.unit}</em>}
                  {values[param.name] !== param.value && <span className="pj-ext-tag pj-ext-warn">已改</span>}
                </span>
              </label>
            ))}
          </div>
          {tunes.previewUrl ? (
            <iframe
              key={previewKey}
              className="pj-tune-preview"
              title="调参预览"
              src={tunes.previewUrl}
              sandbox="allow-scripts allow-same-origin allow-forms"
            />
          ) : (
            <div className="pj-ext-empty">未声明 previewUrl：写回后请手动重跑你的项目查看效果（如游戏、CLI 或构建任务）。</div>
          )}
        </div>
      )}

      {historyOpen && (
        <div className="pj-bible-suggestion-list">
          {history.length === 0 && <div className="pj-ext-empty">还没有调参记录</div>}
          {history.map(entry => (
            <div key={entry.id} className="pj-bible-suggestion">
              <span className="pj-bible-reason">{formatTime(entry.at)}</span>
              <span className="pj-bible-value">{entry.changes.map(change => `${change.param}: ${String(change.from)} → ${String(change.to)}`).join('；')}</span>
              {entry.undoneAt
                ? <span className="pj-ext-tag">已撤销</span>
                : <button className="pj-ext-btn" onClick={() => void undo(entry.id)} disabled={Boolean(busy)}><Undo2 size={12} />恢复</button>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
