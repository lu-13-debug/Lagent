import { useEffect, useState } from 'react';
import { api } from '../api';
import type { WorkCustomCli } from '../superagent';

const EMPTY = { name: '', command: '', args: '{prompt}', inputMode: 'arg' as 'arg' | 'stdin', outputParser: 'text' as 'text' | 'jsonl', capabilities: 'read-only', healthArgs: '--version' };
const lines = (value: string) => value.split(/\r?\n/).map(item => item.trim()).filter(Boolean);

/** 自定义 Agent：只写配置，不写代码；命令按数组启动，不经过 shell。 */
export function CustomCliPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const [items, setItems] = useState<WorkCustomCli[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState('');
  const [health, setHealth] = useState<Record<string, { ok: boolean; text: string }>>({});

  const load = async () => {
    try { setItems((await api.workCustomClis()).items); }
    catch (cause) { notify((cause as Error).message, true); }
  };
  useEffect(() => { void load(); }, []);

  const save = async () => {
    setBusy('save');
    try {
      await api.workSaveCustomCli({
        name: form.name,
        command: form.command,
        args: form.inputMode === 'stdin' ? [] : lines(form.args),
        inputMode: form.inputMode,
        outputParser: form.outputParser,
        capabilities: form.capabilities.split(',').map(item => item.trim()).filter(Boolean),
        healthArgs: lines(form.healthArgs),
      });
      setForm(EMPTY);
      await load();
      notify('已保存自定义 Agent；未安装命令时不会参与路由。');
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const remove = async (id: string) => {
    setBusy(id);
    try { await api.workDeleteCustomCli(id); await load(); }
    catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const check = async (id: string) => {
    setBusy(`health:${id}`);
    try {
      const result = (await api.workCustomCliHealth(id)).health;
      setHealth(current => ({ ...current, [id]: { ok: result.ok, text: result.ok ? result.version || '可执行' : result.message || '健康检查失败' } }));
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  return <article className="sa-card sa-custom-cli">
    <h2>自定义 Agent</h2>
    <p>接入清单外的 CLI：命令与参数按数组启动，不经过 shell；能力标签决定它能接什么任务。配置只写本地文件，重启后保留。</p>
    {items.length ? <ul className="sa-mobile-devices">{items.map(item => <li key={item.id}>
      <div><strong>{item.name}</strong><span><code>{item.command}</code> · {item.inputMode === 'stdin' ? '标准输入' : '参数'} · {item.outputParser === 'jsonl' ? 'JSONL' : '文本'} · {item.capabilities.join(' / ')}</span>{health[item.id] ? <span className={health[item.id].ok ? 'sa-tag-ok' : 'sa-inline-note'}>{health[item.id].text}</span> : null}</div>
      <span><button className="sa-link" disabled={Boolean(busy)} onClick={() => void check(item.id)}>{busy === `health:${item.id}` ? '检查中…' : '健康检查'}</button> <button className="sa-link" disabled={Boolean(busy)} onClick={() => void remove(item.id)}>删除</button></span>
    </li>)}</ul> : <p className="sa-inline-note">还没有自定义 Agent。</p>}
    <div className="sa-code-note">
      <input value={form.name} placeholder="名称，例如：内部代码助手" onChange={event => setForm(previous => ({ ...previous, name: event.target.value }))} />
      <input value={form.command} placeholder="命令，例如：C:\tools\agent.exe 或 agent" onChange={event => setForm(previous => ({ ...previous, command: event.target.value }))} />
      <textarea value={form.args} rows={3} disabled={form.inputMode === 'stdin'} placeholder={form.inputMode === 'stdin' ? '标准输入模式：提示词从 stdin 写入，这里只填其它固定参数' : '参数模板，一行一个；{prompt} 代表提示词，{workspace} 代表项目目录'} onChange={event => setForm(previous => ({ ...previous, args: event.target.value }))} />
      <div className="sa-custom-cli-row">
        <label>输入方式<select value={form.inputMode} onChange={event => setForm(previous => ({ ...previous, inputMode: event.target.value as 'arg' | 'stdin' }))}><option value="arg">参数</option><option value="stdin">标准输入</option></select></label>
        <label>输出解析<select value={form.outputParser} onChange={event => setForm(previous => ({ ...previous, outputParser: event.target.value as 'text' | 'jsonl' }))}><option value="text">纯文本</option><option value="jsonl">JSONL</option></select></label>
        <label>能力标签<input value={form.capabilities} placeholder="read-only, project-write" onChange={event => setForm(previous => ({ ...previous, capabilities: event.target.value }))} /></label>
      </div>
      <textarea value={form.healthArgs} rows={2} placeholder="健康检查参数，一行一个" onChange={event => setForm(previous => ({ ...previous, healthArgs: event.target.value }))} />
      <button className="sa-button sa-primary" disabled={Boolean(busy) || !form.name.trim() || !form.command.trim()} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存自定义 Agent'}</button>
    </div>
  </article>;
}
