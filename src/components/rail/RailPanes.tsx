import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export function RailResults({ summary, count, rows, onJump }: {
  summary: string;
  count: number;
  rows: ReactNode;
  onJump: () => void;
}) {
  return <div className="sa-rail-list">
    {summary && <p className="sa-card2-summary">{summary.slice(0, 600)}</p>}
    {count ? rows : <p className="sa-inspector-empty">还没有工作。在对话里描述一个目标开始。</p>}
    <button type="button" className="sa-rail-jump" onClick={onJump}>在主区查看运行<ChevronRight size={12} /></button>
  </div>;
}

export function RailChanges({ files, onJump }: { files: string[]; onJump: () => void }) {
  return <div className="sa-rail-list">
    {files.length
      ? files.map(path => <div className="sa-rail-row" key={path}>
          <span className="sa-rail-row-name" title={path}>{path}</span>
        </div>)
      : <p className="sa-inspector-empty">本轮还没有改动文件。执行器写入或修改文件后会出现在这里。</p>}
    <button type="button" className="sa-rail-jump" onClick={onJump}>在主区查看本轮改动<ChevronRight size={12} /></button>
  </div>;
}

export function RailContext({ title, projectName, agents, draft, sending, onDraftChange, onSend }: {
  title: string;
  projectName: string;
  agents: string;
  draft: string;
  sending: boolean;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => void;
}) {
  return <div className="sa-rail-list">
    <div className="sa-rail-row"><span className="sa-rail-row-name">会话</span><span className="sa-rail-row-name" title={title}>{title}</span></div>
    <div className="sa-rail-row"><span className="sa-rail-row-name">工作文件夹</span><span className="sa-rail-row-name">{projectName}</span></div>
    <div className="sa-rail-row"><span className="sa-rail-row-name">Agent</span><span className="sa-rail-row-name">{agents}</span></div>
    <p className="sa-inspector-empty">追问会追加到当前会话，不会另开对话。</p>
    <textarea className="sa-rail-followup-input" rows={5} maxLength={3000} value={draft} placeholder="例如：把刚才的结论整理成三条，并列出需要我确认的风险。" onChange={event => onDraftChange(event.target.value)} />
    <button type="button" className="sa-button sa-primary" disabled={!draft.trim() || sending} onClick={() => onSend(draft.trim())}>{sending ? '发送中…' : '发送追问'}</button>
  </div>;
}
