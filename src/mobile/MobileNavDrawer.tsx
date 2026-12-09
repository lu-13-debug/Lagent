import { Bot, Check, ChevronRight, ListChecks, Plus, Settings2, UserRound, X } from 'lucide-react';
import { conversationTitle, recentConversationsByWorkspace } from './mobile-chat-model';
import { time } from './display';
import type { MobileConversationSummary, MobileDevice, MobileProject } from './types';

export function MobileNavDrawer({ open, device, online, conversations, projects, activeConversationId, activeProjectId, onClose, onNewConversation, onOpenConversation, onChooseWorkspace, onViewAll, onRuns, onAgents, onSettings, onMe }: {
  open: boolean;
  device: MobileDevice;
  online: boolean;
  conversations: MobileConversationSummary[];
  projects: MobileProject[];
  activeConversationId: string;
  activeProjectId: string;
  onClose: () => void;
  onNewConversation: () => void;
  onOpenConversation: (id: string) => void;
  onChooseWorkspace: (projectId: string) => void;
  onViewAll: () => void;
  onRuns: () => void;
  onAgents: () => void;
  onSettings: () => void;
  onMe: () => void;
}) {
  if (!open) return null;
  const groups = recentConversationsByWorkspace(conversations, projects);
  return <div className="mob-drawer-layer" role="dialog" aria-modal="true" aria-label="导航菜单">
    <button type="button" className="mob-drawer-backdrop" aria-label="关闭导航" onClick={onClose} />
    <aside className="mob-drawer mob-nav-drawer">
      <header className="mob-nav-drawer-head">
        <button type="button" className="mob-drawer-account" onClick={onMe}>
          <span className="mob-drawer-avatar" aria-hidden="true"><UserRound size={18} /></span>
          <span className="mob-drawer-account-main">
            <strong>{device.name || '我的手机'}</strong>
            <span className={online ? 'is-online' : ''}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
          </span>
          <ChevronRight size={16} />
        </button>
        <button type="button" className="mob-icon" aria-label="关闭导航" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="mob-drawer-body">
        <button type="button" className="mob-primary mob-drawer-new" onClick={onNewConversation}><Plus size={15} />新对话</button>

        <section className="mob-nav-drawer-section" aria-label="对话">
          <p className="mob-drawer-group">对话</p>
          {groups.map(group => <div key={group.label}>
            <p className="mob-drawer-workspace-label">{group.label}</p>
            {group.items.map(item => <button
              type="button" key={item.id}
              className={`mob-nav-drawer-row mob-nav-conversation${item.id === activeConversationId ? ' active' : ''}`}
              onClick={() => onOpenConversation(item.id)}
            >
              <span className={`mob-dot mob-dot-${item.status}`} aria-hidden="true" />
              <span className="mob-drawer-main">
                <span className="mob-drawer-title">{conversationTitle(item)}</span>
                <span className="mob-drawer-meta"><time>{time(item.updatedAt)}</time></span>
              </span>
            </button>)}
          </div>)}
          {!conversations.length && <p className="mob-hint">还没有会话。发出第一条消息就会创建。</p>}
          <button type="button" className="mob-link mob-nav-drawer-all" onClick={onViewAll}>查看全部<ChevronRight size={14} /></button>
        </section>

        <section className="mob-nav-drawer-section" aria-label="工作文件夹">
          <p className="mob-drawer-group">工作文件夹</p>
          <button type="button" className={`mob-nav-drawer-row${activeProjectId ? '' : ' active'}`} onClick={() => onChooseWorkspace('')}>
            <span className="mob-nav-drawer-label">默认工作区</span>
            {!activeProjectId && <Check size={16} className="mob-nav-drawer-check" aria-label="当前工作区" />}
          </button>
          {projects.map(project => <button type="button" key={project.id} className={`mob-nav-drawer-row${activeProjectId === project.id ? ' active' : ''}`} onClick={() => onChooseWorkspace(project.id)}>
            <span className="mob-nav-drawer-label">{project.name}</span>
            {activeProjectId === project.id && <Check size={16} className="mob-nav-drawer-check" aria-label="当前工作区" />}
          </button>)}
        </section>

        <nav className="mob-nav-drawer-section" aria-label="功能">
          <button type="button" className="mob-nav-drawer-row" onClick={onRuns}><ListChecks size={18} /><span>运行</span></button>
          <button type="button" className="mob-nav-drawer-row" onClick={onAgents}><Bot size={18} /><span>Agents</span></button>
          <button type="button" className="mob-nav-drawer-row" onClick={onSettings}><Settings2 size={18} /><span>设置</span></button>
        </nav>
      </div>
      <footer className="mob-nav-drawer-foot">
        <button type="button" className="mob-nav-drawer-row" onClick={onMe}><UserRound size={18} /><span>我的</span></button>
      </footer>
    </aside>
  </div>;
}
