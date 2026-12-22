import { useEffect, useState } from 'react';
import { Film, Image as ImageIcon, Link2, ListChecks, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { api } from '../api';
import type { WorkProjectReference } from '../api';
import type { WorkProject } from '../superagent';

const DEFAULT_PURPOSES: Record<string, string> = { art: '美术风格', interaction: '交互', layout: '布局', copy: '文案', data: '数据', demo: '操作示范' };
const KIND_LABEL: Record<string, string> = { image: '图片', video: '视频', url: '链接', demo: '操作示范' };

/** 项目页参考库区块：上传参考图/视频/链接/操作示范，显式生成风格提示词卡；默认关闭。 */
export function ProjectReferencesPanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [purposes, setPurposes] = useState<Record<string, string>>(DEFAULT_PURPOSES);
  const [references, setReferences] = useState<WorkProjectReference[]>([]);
  const [busy, setBusy] = useState('');
  const [purpose, setPurpose] = useState('art');
  const [urlName, setUrlName] = useState('');
  const [urlValue, setUrlValue] = useState('');
  const [demoName, setDemoName] = useState('');
  const [demoSteps, setDemoSteps] = useState('');

  const load = async () => {
    setBusy('load');
    try {
      const result = await api.workProjectReferences(project.id);
      setEnabled(result.enabled);
      if (result.purposes) setPurposes(result.purposes);
      setReferences(result.references || []);
    } catch (err) { notify(err instanceof Error ? err.message : '读取参考库失败', true); }
    finally { setBusy(''); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [project.id]);

  if (enabled === false) {
    return (
      <section className="pj-ext-card pj-refs">
        <div className="pj-ext-head"><ImageIcon size={14} /><strong>参考库 · 参考图与示范</strong><span className="pj-ext-tag">未开启</span></div>
        <div className="pj-ext-empty">在服务端设置 <code>LAGENT_PROJECT_REFERENCES=1</code> 并重启后，可保存参考图、录屏、链接与操作示范，并生成风格提示词卡；默认关闭时只保留原有能力。</div>
        <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
      </section>
    );
  }
  if (enabled === null) {
    return <section className="pj-ext-card pj-refs"><div className="pj-ext-empty">{busy === 'load' ? '正在读取参考库…' : '参考库尚未加载'}</div></section>;
  }

  const uploadFile = async (file: File) => {
    const kind = file.type.startsWith('video/') ? 'video' : 'image';
    setBusy('upload');
    try {
      const result = await api.workUploadProjectReference(project.id, file, { kind, purpose: kind === 'video' && purpose === 'art' ? 'interaction' : purpose });
      setReferences(list => [result.reference, ...list]);
      notify(`已保存参考${KIND_LABEL[kind]}：${result.reference.name}`);
    } catch (err) { notify(err instanceof Error ? err.message : '上传参考失败', true); }
    finally { setBusy(''); }
  };
  const addUrl = async () => {
    if (!urlValue.trim()) { notify('请填写参考链接', true); return; }
    setBusy('url');
    try {
      const result = await api.workAddProjectReference(project.id, { kind: 'url', name: urlName.trim(), url: urlValue.trim(), purpose });
      setReferences(list => [result.reference, ...list]);
      setUrlName(''); setUrlValue('');
      notify('已保存参考链接');
    } catch (err) { notify(err instanceof Error ? err.message : '保存链接失败', true); }
    finally { setBusy(''); }
  };
  const addDemo = async () => {
    const steps = demoSteps.split('\n').map(line => line.trim()).filter(Boolean);
    if (!steps.length) { notify('请至少填写一步操作示范步骤', true); return; }
    setBusy('demo');
    try {
      const result = await api.workAddProjectReference(project.id, { kind: 'demo', name: demoName.trim(), purpose: 'demo', steps });
      setReferences(list => [result.reference, ...list]);
      setDemoName(''); setDemoSteps('');
      notify('已保存操作示范');
    } catch (err) { notify(err instanceof Error ? err.message : '保存操作示范失败', true); }
    finally { setBusy(''); }
  };
  const analyze = async (reference: WorkProjectReference) => {
    setBusy(`analyze:${reference.id}`);
    try {
      const result = await api.workAnalyzeProjectReference(project.id, reference.id);
      setReferences(list => list.map(item => item.id === reference.id ? result.reference : item));
      notify('已生成风格提示词卡');
    } catch (err) { notify(err instanceof Error ? err.message : '生成提示词卡失败', true); }
    finally { setBusy(''); }
  };
  const changePurpose = async (reference: WorkProjectReference, next: string) => {
    try {
      const result = await api.workUpdateProjectReference(project.id, reference.id, { purpose: next });
      setReferences(list => list.map(item => item.id === reference.id ? result.reference : item));
    } catch (err) { notify(err instanceof Error ? err.message : '更新用途失败', true); }
  };
  const changeNote = async (reference: WorkProjectReference, note: string) => {
    if (note === reference.note) return;
    try {
      const result = await api.workUpdateProjectReference(project.id, reference.id, { note });
      setReferences(list => list.map(item => item.id === reference.id ? result.reference : item));
    } catch (err) { notify(err instanceof Error ? err.message : '更新说明失败', true); }
  };
  const remove = async (reference: WorkProjectReference) => {
    setBusy(`remove:${reference.id}`);
    try {
      await api.workDeleteProjectReference(project.id, reference.id);
      setReferences(list => list.filter(item => item.id !== reference.id));
      notify(`已删除参考：${reference.name}`);
    } catch (err) { notify(err instanceof Error ? err.message : '删除参考失败', true); }
    finally { setBusy(''); }
  };
  const copyCard = async (reference: WorkProjectReference) => {
    if (!reference.promptCard?.prompt) return;
    try { await navigator.clipboard.writeText(reference.promptCard.prompt); notify('已复制风格提示词卡'); }
    catch { notify('浏览器不允许访问剪贴板', true); }
  };

  return (
    <section className="pj-ext-card pj-refs">
      <div className="pj-ext-head">
        <ImageIcon size={14} /><strong>参考库 · 参考图与示范</strong>
        <span className="pj-ext-tag">{references.length} 条</span>
        <div className="pj-bible-tools">
          <label className="pj-ext-btn pj-ref-upload"><Upload size={12} />上传图片/视频<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime" hidden disabled={Boolean(busy)} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void uploadFile(file); }} /></label>
          <select className="pj-ref-purpose" value={purpose} onChange={event => setPurpose(event.target.value)} aria-label="新参考的用途">
            {Object.entries(purposes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <button className="pj-ext-btn" onClick={() => void load()} disabled={busy === 'load'}><RefreshCw size={12} />刷新</button>
        </div>
      </div>
      <div className="pj-ref-forms">
        <div className="pj-ref-form"><Link2 size={12} /><input value={urlName} onChange={event => setUrlName(event.target.value)} placeholder="链接名称（选填）" /><input value={urlValue} onChange={event => setUrlValue(event.target.value)} placeholder="https://… 参考链接" /><button className="pj-ext-btn" onClick={() => void addUrl()} disabled={Boolean(busy)}>添加链接</button></div>
        <div className="pj-ref-form pj-ref-demo-form"><ListChecks size={12} /><input value={demoName} onChange={event => setDemoName(event.target.value)} placeholder="示范名称" /><textarea rows={2} value={demoSteps} onChange={event => setDemoSteps(event.target.value)} placeholder="每行一步，例如：打开首页\n点击登录按钮" /><button className="pj-ext-btn" onClick={() => void addDemo()} disabled={Boolean(busy)}>添加示范</button></div>
      </div>
      {references.length === 0 ? <div className="pj-ext-empty">还没有参考素材。上传截图或填写操作步骤后，可生成风格提示词卡，并在对话输入框勾选带入任务。</div> : (
        <ul className="pj-ref-list">
          {references.map(reference => (
            <li key={reference.id} className="pj-ref-item">
              <div className="pj-ref-preview">
                {reference.kind === 'image' && reference.hasFile && <img src={api.workProjectReferenceContentUrl(project.id, reference.id)} alt={reference.name} loading="lazy" />}
                {reference.kind === 'video' && reference.hasFile && <video src={api.workProjectReferenceContentUrl(project.id, reference.id)} controls preload="metadata" />}
                {reference.kind === 'url' && <Link2 size={22} />}
                {reference.kind === 'demo' && <Film size={22} />}
              </div>
              <div className="pj-ref-main">
                <div className="pj-ref-title">
                  <strong title={reference.name}>{reference.name}</strong>
                  <span className="pj-bible-section">{KIND_LABEL[reference.kind] || reference.kind}</span>
                  {reference.kind !== 'demo' && <select value={reference.purpose} onChange={event => void changePurpose(reference, event.target.value)} aria-label="参考用途">{Object.entries(purposes).filter(([key]) => key !== 'demo').map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}
                </div>
                {reference.kind === 'url' && <a href={reference.url} target="_blank" rel="noreferrer noopener">{reference.url}</a>}
                {reference.kind === 'demo' && reference.demo && <ol className="pj-ref-steps">{reference.demo.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
                <input className="pj-ref-note" defaultValue={reference.note} placeholder="说明（例如画风、交互要点）" onBlur={event => void changeNote(reference, event.target.value)} />
                {reference.promptCard ? (
                  <div className="pj-ref-card">
                    <div className="pj-ref-card-head"><span>风格提示词卡{reference.promptCard.model ? ` · ${reference.promptCard.model}` : ''}</span><button className="pj-ext-btn" onClick={() => void copyCard(reference)}>复制</button></div>
                    <pre>{reference.promptCard.prompt}</pre>
                  </div>
                ) : reference.kind === 'image' ? <button className="pj-ext-btn" onClick={() => void analyze(reference)} disabled={Boolean(busy)}><Sparkles size={12} />{busy === `analyze:${reference.id}` ? '分析中…' : '生成风格提示词卡'}</button> : null}
              </div>
              <button className="pj-ext-btn pj-ref-remove" title="删除参考" aria-label={`删除 ${reference.name}`} onClick={() => void remove(reference)} disabled={Boolean(busy)}><Trash2 size={12} /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
