import { useState } from 'react';
import { MessageSquareWarning } from 'lucide-react';
import { api } from '../api';

/** 失败工单的一键反馈返工：把不满意的点作为返工上下文回派原工单，默认最多 2 轮。 */
export function TaskReworkFeedback({ ticketId, onDone, notify }: { ticketId: string; onDone?: () => void; notify?: (text: string, error?: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const notifyFn = notify || (() => {});
  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const result = await api.workIdeaFeedback({ ticketId, text });
      notifyFn(`已反馈并回派（第 ${result.rounds} 轮，最多还可返工 ${result.remaining} 轮）`);
      setText('');
      setOpen(false);
      onDone?.();
    } catch (err) { notifyFn(err instanceof Error ? err.message : '反馈返工失败', true); }
    finally { setBusy(false); }
  };
  if (!open) {
    return <button type="button" className="sa-button" onClick={() => setOpen(true)}><MessageSquareWarning size={14} />反馈返工</button>;
  }
  return (
    <div className="sa-rework-feedback">
      <textarea rows={2} value={text} maxLength={1200} onChange={event => setText(event.target.value)} placeholder="哪里不对、希望怎么改？会作为返工上下文回派（默认最多 2 轮）" />
      <button type="button" className="sa-button" disabled={busy || !text.trim()} onClick={() => void submit()}>{busy ? '提交中…' : '提交并重跑'}</button>
      <button type="button" className="sa-button" disabled={busy} onClick={() => setOpen(false)}>取消</button>
    </div>
  );
}
