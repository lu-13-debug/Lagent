import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, SquareTerminal, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { WorkSessionTerminal } from '../api';
import type { WorkProject } from '../superagent';

// 会话终端（LAGENT_SESSION_TERMINAL=1）：行式命令视图，非 PTY；只读白名单命令直接执行，其余命令逐条走审批中心。
export function TerminalPanel({ project, notify }: { project: WorkProject; notify: (text: string, error?: boolean) => void }) {
  const [panel, setPanel] = useState<WorkSessionTerminal | null>(null);
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try { setPanel(await api.workProjectTerminalSession(project.id, panel?.sessionId || 'default')); }
    catch { /* 轮询失败保留最后一次画面。 */ }
  }, [project.id, panel?.sessionId]);

  useEffect(() => {
    let alive = true;
    void api.workProjectTerminal(project.id).then(result => { if (alive) setPanel(result); }).catch(error => { if (alive) notify((error as Error).message, true); });
    return () => { alive = false; };
  }, [project.id, notify]);

  useEffect(() => {
    if (!panel?.enabled || !panel.pending.length) return undefined;
    const timer = setInterval(() => { void refresh(); }, 1500);
    return () => clearInterval(timer);
  }, [panel?.enabled, panel?.pending.length, refresh]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [panel?.entries.length]);

  const run = async () => {
    const command = line.trim();
    if (!command || busy || !panel?.enabled) return;
    setBusy(true);
    try {
      const result = await api.workProjectTerminalExec(project.id, { line: command, sessionId: panel.sessionId });
      setLine('');
      setPanel(current => current ? { ...current, entries: result.entries } : current);
      setPanel(await api.workProjectTerminalSession(project.id, result.sessionId));
      if (result.result.status === 'rejected' && result.result.error) notify(result.result.error, true);
      else if (result.result.status === 'pending') notify('命令已提交审批，在审批中心允许或拒绝后这里会自动继续。');
      else if (result.result.status === 'failed' && result.result.error) notify(result.result.error, true);
    } catch (error) { notify((error as Error).message, true); }
    finally { setBusy(false); }
  };

  const reset = async () => {
    if (!panel?.enabled || loading) return;
    setLoading(true);
    try { setPanel(await api.workProjectTerminalReset(project.id, panel.sessionId)); }
    catch (error) { notify((error as Error).message, true); }
    finally { setLoading(false); }
  };

  if (!panel) return null;
  if (!panel.enabled) {
    return <section className="pj-card pj-terminal"><h3><SquareTerminal size={15} />会话终端</h3><p className="pj-terminal-hint">未开启：设置 <code>LAGENT_SESSION_TERMINAL=1</code> 后重启服务。未开启时不执行任何命令。</p></section>;
  }
  return <section className="pj-card pj-terminal">
    <div className="pj-head"><h3><SquareTerminal size={15} />会话终端</h3><div className="pj-head-actions">
      <button type="button" className="pj-btn" disabled={loading || busy} onClick={() => void refresh()}><RefreshCw size={14} />刷新</button>
      <button type="button" className="pj-btn" disabled={loading || busy} onClick={() => void reset()}><Trash2 size={14} />清屏</button>
    </div></div>
    <pre aria-live="polite">
      {panel.entries.length === 0 ? <span className="pj-terminal-line note">暂无输出。只读白名单：git status/diff/log、npm test/lint/build、ls、pwd；其它命令逐条审批。</span> : panel.entries.map((entry, index) => <span key={`${entry.at}-${index}`} className={`pj-terminal-line ${entry.kind}`}>{entry.kind === 'input' ? `$ ${entry.text}` : entry.text}</span>)}
      <div ref={endRef} />
    </pre>
    {panel.pending.length > 0 && <p className="pj-terminal-hint">等待审批：{panel.pending.map(item => item.line).join('；')}（在审批中心处理后自动执行）</p>}
    <form className="pj-terminal-form" onSubmit={event => { event.preventDefault(); void run(); }}>
      <input value={line} onChange={event => setLine(event.target.value)} placeholder="输入命令，例如 git status --short" aria-label="终端命令" maxLength={2000} disabled={busy} />
      <button type="submit" className="pj-btn pj-primary" disabled={busy || !line.trim()}>{busy ? '执行中…' : '执行'}</button>
    </form>
    <p className="pj-terminal-hint">行式会话终端（非 PTY）：不支持管道、重定向或变量展开；本地项目在项目目录执行，远程项目不能在本机执行。</p>
  </section>;
}
