import type { ReactNode } from 'react';
import { AppWindow, Check, GitBranch, Globe, Terminal, Wrench } from 'lucide-react';
import type { WorkTool } from '../../superagent';
import { StatusPill, type PillTone } from '../../ui';

const toolIcon = (id: string, size = 20) => id === 'terminal' ? <Terminal size={size} />
  : id === 'browser' ? <Globe size={size} />
  : id === 'github' ? <GitBranch size={size} />
  : id === 'window' ? <AppWindow size={size} />
  : <Wrench size={size} />;
const toolStatusLabel: Record<string, string> = { available: '可用', connected: '可用', ready: '可用', needs_setup: '需要配置', unavailable: '不可用' };
const toolStatusTone = (status: string): PillTone => status === 'available' || status === 'connected' || status === 'ready' ? 'success' : status === 'needs_setup' ? 'warning' : 'muted';

export function ToolsTab({ tools, enabledExecutors, onAdjust, registry }: {
  tools: WorkTool[];
  enabledExecutors: string[];
  onAdjust: () => void;
  registry?: ReactNode;
}) {
  return <>
    <div className="sa-card-grid">{tools.map(tool => {
      const enabled = enabledExecutors.includes(tool.id);
      return <article className="sa-card" key={tool.id}>
        <div className="sa-card-icon">{toolIcon(tool.id)}</div>
        <div className="sa-card-title"><h2>{tool.name}</h2><StatusPill tone={toolStatusTone(tool.status)}>{toolStatusLabel[tool.status] || tool.status || '未知'}</StatusPill></div>
        <p className="sa-mono">{tool.id === 'terminal' ? '命令执行' : tool.id === 'browser' ? '网页读取' : tool.id === 'github' ? '仓库检索' : '受控工具'}</p>
        <div className="sa-tags">{tool.permissions.map(item => <span key={item}>{item}</span>)}</div>
        {tool.id === 'github' && tool.status === 'needs_setup' && <p className="sa-inline-note">需要配置 GITHUB_TOKEN 并允许外部执行器。</p>}
        {tool.id === 'browser' && tool.status === 'needs_setup' && <p className="sa-inline-note">正在安装或缺少 Chromium。</p>}
        {tool.id === 'terminal'
          ? <span className="sa-tag-ok"><Check size={13} />内置可用</span>
          : <div className="sa-plan-actions-inline"><span className={`sa-tag ${enabled ? 'sa-tag-ok' : ''}`}>{enabled ? '已启用' : tool.status === 'needs_setup' ? '待配置' : '未启用'}</span><button className="sa-link" onClick={onAdjust}>在策略中调整</button></div>}
      </article>;
    })}{!tools.length && <p className="sa-empty">工具状态载入中。</p>}</div>
    {registry}
  </>;
}
