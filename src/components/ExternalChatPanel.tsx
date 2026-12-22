import { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Send, Square, X } from 'lucide-react';
import { api } from '../api';
import type { WorkExternalChat, WorkExternalChatEvent, WorkExternalChatMessage } from '../api';

// 外部会话续聊：逐会话显式点击开启常驻进程；关闭或离开会话即杀进程；默认只读（计划）档。
export function ExternalChatPanel({ agent, sessionId, projectPath, title, notify }: {
  agent: string; sessionId: string; projectPath: string; title: string; notify: (text: string, error?: boolean) => void;
}) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [chat, setChat] = useState<WorkExternalChat | null>(null);
  const [messages, setMessages] = useState<WorkExternalChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [streamText, setStreamText] = useState('');
  const [thinking, setThinking] = useState('');
  const [permission, setPermission] = useState<'read-only' | 'edit'>('read-only');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState('');
  const chatIdRef = useRef('');

  useEffect(() => {
    let alive = true;
    void api.workExternalChat().then(result => {
      if (!alive) return;
      const ok = result.enabled && result.agents.some(item => item.id === agent);
      setSupported(ok);
    }).catch(() => { if (alive) setSupported(false); });
    return () => { alive = false; };
  }, [agent]);

  useEffect(() => {
    if (!open) return undefined;
    const source = new EventSource('/api/work/external-chat/stream', { withCredentials: true });
    source.addEventListener('chat', event => {
      let payload: WorkExternalChatEvent;
      try { payload = JSON.parse((event as MessageEvent<string>).data); } catch { return; }
      if (!chatIdRef.current || payload.chatId !== chatIdRef.current) return;
      if (payload.type === 'session') {
        setChat(current => current ? { ...current, sessionId: payload.sessionId || current.sessionId, draftSession: false, ...(payload.model ? { model: payload.model } : {}) } : current);
      } else if (payload.type === 'delta') {
        if (payload.thinking) setThinking(value => `${value}${payload.text || ''}`.slice(-2000));
        else setStreamText(value => `${value}${payload.text || ''}`);
      } else if (payload.type === 'done' || payload.type === 'message') {
        if (payload.type === 'done') { setStreamText(''); setThinking(''); }
        void api.workExternalChatMessages(chatIdRef.current).then(result => setMessages(result.messages)).catch(() => {});
        void api.workExternalChat().then(result => { const current = result.chats.find(item => item.chatId === chatIdRef.current); if (current) setChat(current); }).catch(() => {});
      } else if (payload.type === 'error' || payload.type === 'permission') {
        if (payload.message) notify(payload.message, payload.type === 'error');
        setChat(current => current ? { ...current, status: 'idle', ...(payload.type === 'permission' ? { pendingPermission: payload.message } : { lastError: payload.message }) } : current);
      } else if (payload.type === 'closed' || payload.type === 'exit') {
        setChat(current => current ? { ...current, status: 'exited', ...(payload.type === 'closed' && payload.reason === 'idle-recycle' ? { lastError: '空闲超过 15 分钟，进程已回收' } : payload.message ? { lastError: payload.message } : {}) } : current);
      } else if (payload.type === 'model' && payload.model) {
        setChat(current => current ? { ...current, model: payload.model! } : current);
      } else if (payload.type === 'models' && payload.models) {
        setChat(current => current ? { ...current, models: payload.models } : current);
      }
    });
    return () => source.close();
  }, [open, notify]);

  const openChat = async () => {
    setBusy('open');
    try {
      const result = await api.workExternalChatOpen({ agent, projectPath, ...(sessionId ? { sessionId } : {}), permission, title });
      setChat(result.chat);
      chatIdRef.current = result.chat.chatId;
      const loaded = await api.workExternalChatMessages(result.chat.chatId);
      setMessages(loaded.messages);
      notify(result.reused ? '已连接到该会话的续聊进程' : result.chat.draftSession ? '续聊进程已启动（草稿会话）' : '续聊进程已启动');
    } catch (error) { notify(error instanceof Error ? error.message : '开启续聊失败', true); }
    finally { setBusy(''); }
  };

  const send = async () => {
    if (!chat || !draft.trim() || busy) return;
    const text = draft.trim();
    setBusy('send');
    try {
      await api.workExternalChatSend(chat.chatId, text);
      setDraft('');
      setStreamText('');
      setThinking('');
      setChat(current => current ? { ...current, status: 'running' } : current);
      const loaded = await api.workExternalChatMessages(chat.chatId);
      setMessages(loaded.messages);
    } catch (error) { notify(error instanceof Error ? error.message : '发送失败', true); }
    finally { setBusy(''); }
  };

  const stop = async () => {
    if (!chat) return;
    setBusy('stop');
    try { const result = await api.workExternalChatStop(chat.chatId); setChat(result.chat); }
    catch (error) { notify(error instanceof Error ? error.message : '停止失败', true); }
    finally { setBusy(''); }
  };

  const closeChat = async () => {
    if (!chat) return;
    setBusy('close');
    try {
      await api.workExternalChatClose(chat.chatId);
      setChat(null); chatIdRef.current = ''; setMessages([]); setStreamText(''); setThinking('');
      notify('已关闭续聊进程');
    } catch (error) { notify(error instanceof Error ? error.message : '关闭失败', true); }
    finally { setBusy(''); }
  };

  const applyModel = async () => {
    if (!chat || !model.trim()) return;
    setBusy('model');
    try { const result = await api.workExternalChatModel(chat.chatId, model.trim()); setChat(result.chat); notify(`已切换模型为 ${result.chat.model}`); setModel(''); }
    catch (error) { notify(error instanceof Error ? error.message : '切换模型失败', true); }
    finally { setBusy(''); }
  };

  if (supported === null || !supported) return null;
  if (!open) {
    return (
      <div className="ec-entry">
        <button type="button" className="ec-toggle" onClick={() => setOpen(true)}><MessageSquarePlus size={13} />在 Lagent 续聊</button>
      </div>
    );
  }
  return (
    <section className="ec-panel" aria-label="外部会话续聊">
      <header className="ec-head">
        <strong>在 Lagent 续聊</strong>
        <button type="button" className="ec-icon" aria-label="收起续聊面板" title="收起" onClick={() => setOpen(false)}><X size={13} /></button>
      </header>
      {!chat ? (
        <div className="ec-start">
          <p>将在本机启动该 Agent 的常驻进程并续接这条会话（会话 id：<code>{sessionId || '新草稿'}</code>）。默认只读/计划档；关闭面板或进程空闲 15 分钟会自动结束。</p>
          <label>权限档
            <select value={permission} onChange={event => setPermission(event.target.value as 'read-only' | 'edit')}>
              <option value="read-only">只读 / 计划（推荐）</option>
              <option value="edit">可编辑项目文件（需 Agent 自己确认）</option>
            </select>
          </label>
          <button type="button" className="ec-primary" disabled={busy === 'open'} onClick={() => void openChat()}>{busy === 'open' ? '正在启动…' : '开启续聊进程'}</button>
        </div>
      ) : (
        <>
          <div className="ec-meta">
            <span className={`ec-status ec-status-${chat.status}`}>{chat.status === 'running' ? '生成中' : chat.status === 'exited' ? '已退出' : chat.status === 'starting' ? '启动中' : '空闲'}</span>
            <code>{chat.sessionId.length > 20 ? `${chat.sessionId.slice(0, 20)}…` : chat.sessionId}</code>
            <span>{chat.permission === 'edit' ? '可编辑' : '只读/计划'}</span>
            {chat.model && <span>模型 {chat.model}</span>}
            <button type="button" className="ec-danger" disabled={Boolean(busy)} onClick={() => void closeChat()}>关闭并结束进程</button>
          </div>
          {chat.lastError && <p className="ec-error">{chat.lastError}</p>}
          {chat.pendingPermission && <p className="ec-error">{chat.pendingPermission}</p>}
          <div className="ec-model">
            <input value={model} onChange={event => setModel(event.target.value)} placeholder="切换模型（可选）" list="ec-models" disabled={chat.status === 'exited'} />
            <datalist id="ec-models">{(chat.models || []).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</datalist>
            <button type="button" disabled={Boolean(busy) || !model.trim() || chat.status === 'exited'} onClick={() => void applyModel()}>切换模型</button>
          </div>
          <div className="ec-messages">
            {messages.length === 0 && !streamText && <p className="ec-hint">还没有续聊消息。</p>}
            {messages.map(message => <div key={message.id} className={`ec-msg ec-${message.role}`}><span>{message.role === 'user' ? '你' : 'Agent'}</span><p>{message.text}</p></div>)}
            {streamText && <div className="ec-msg ec-assistant ec-stream"><span>Agent</span><p>{streamText}</p></div>}
            {!streamText && thinking && <details className="ec-thinking"><summary>思考过程</summary><p>{thinking}</p></details>}
          </div>
          <div className="ec-compose">
            <textarea rows={2} value={draft} onChange={event => setDraft(event.target.value)} placeholder="继续和这个 Agent 对话（Ctrl+Enter 发送）" disabled={chat.status === 'exited'}
              onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} />
            {chat.status === 'running'
              ? <button type="button" className="ec-danger" disabled={Boolean(busy)} onClick={() => void stop()}><Square size={12} />停止本轮</button>
              : <button type="button" className="ec-primary" disabled={Boolean(busy) || !draft.trim() || chat.status === 'exited'} onClick={() => void send()}><Send size={12} />发送</button>}
          </div>
        </>
      )}
    </section>
  );
}
