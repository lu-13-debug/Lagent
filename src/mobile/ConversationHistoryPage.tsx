import { ArrowLeft, MessageSquare } from 'lucide-react';
import { conversationTitle, groupConversationsByWorkspace } from './mobile-chat-model';
import { relativeTime } from './mobile-format';
import { EmptyState } from './components/MobileUi';
import type { MobileConversationSummary, MobileProject } from './types';

export function ConversationHistoryPage({ conversations, projects, activeConversationId, onOpenConversation, onBack }: {
  conversations: MobileConversationSummary[];
  projects: MobileProject[];
  activeConversationId: string;
  onOpenConversation: (id: string) => void;
  onBack: () => void;
}) {
  const groups = groupConversationsByWorkspace(conversations, projects);
  return <section className="mob-page" aria-label="全部对话">
    <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
    <h1>全部对话</h1>
    <p className="mob-page-sub">按工作区分组，点开继续查看。</p>
    {groups.length ? groups.map(group => <section className="mob-home-section" key={group.label}>
      <div className="mob-home-section-head">
        <h2>{group.label}</h2>
        <span className="mob-num">{group.items.length}</span>
      </div>
      <div className="mob-conv-list">{group.items.map(item => <button
        type="button" key={item.id}
        className={`mob-conv-row${item.id === activeConversationId ? ' active' : ''}`}
        onClick={() => onOpenConversation(item.id)}
      >
        <span className={`mob-dot mob-dot-${item.status}`} aria-hidden="true" />
        <span className="mob-conv-main">
          <strong className="mob-conv-title">{conversationTitle(item)}</strong>
          <span className="mob-conv-meta">
            <span>{item.turnCount} 轮</span>
            <time className="mob-num">{relativeTime(item.updatedAt)}</time>
          </span>
        </span>
      </button>)}</div>
    </section>) : <EmptyState icon={<MessageSquare size={22} />} title="还没有会话" description="发出第一条消息就会创建。" />}
  </section>;
}
