import { Command, Plug, Sparkles, SquareSlash, Terminal } from 'lucide-react';
import type { WorkCommandPaletteGroup, WorkCommandPaletteItem } from '../../superagent';

const KIND_ICON = {
  builtin: SquareSlash,
  skill: Sparkles,
  plugin: Terminal,
  mcp: Plug,
  project: Command
} as const;

const KIND_LABEL = { builtin: '内置', skill: '技能', plugin: '插件', mcp: '连接', project: '项目' } as const;

export function SlashMenu({ groups, activeIndex, onPick, onHover }: {
  groups: WorkCommandPaletteGroup[];
  activeIndex: number;
  onPick: (item: WorkCommandPaletteItem) => void;
  onHover: (index: number) => void;
}) {
  let flat = -1;
  const empty = groups.every(group => !group.items.length);
  return <div className="sa-slash" role="listbox" id="sa-slash-menu" aria-label="斜杠命令">
    {groups.map(group => {
      if (!group.items.length) return null;
      return <section key={group.id} className="sa-slash-group" aria-label={group.label}>
        <p className="sa-slash-label">{group.label}{group.pending ? <span> · 连接中</span> : null}</p>
        {group.items.map(item => {
          flat += 1;
          const index = flat;
          const Icon = KIND_ICON[item.kind] || SquareSlash;
          return <button key={`${group.id}:${item.id}`} id={`sa-slash-opt-${index}`} type="button" role="option"
            aria-selected={index === activeIndex} className={`sa-slash-item${index === activeIndex ? ' is-active' : ''}`}
            onMouseEnter={() => onHover(index)} onMouseDown={event => event.preventDefault()} onClick={() => onPick(item)}>
            <Icon size={13} className="sa-slash-icon" aria-hidden="true" />
            <span className="sa-slash-command">{item.command}</span>
            <span className="sa-slash-title">{item.title}</span>
            {item.risk === 'high' ? <span className="sa-slash-risk">高风险</span> : null}
            {group.id === 'recent' ? <span className="sa-slash-kind">{KIND_LABEL[item.kind] || item.kind}</span> : null}
            {item.description ? <span className="sa-slash-desc">{item.description}</span> : null}
          </button>;
        })}
      </section>;
    })}
    {empty && <p className="sa-slash-empty">没有匹配的命令。继续输入，或按 Enter 作为普通消息发送。</p>}
    <p className="sa-slash-foot"><kbd>↑</kbd><kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 执行 · <kbd>Tab</kbd> 补全 · <kbd>Esc</kbd> 关闭</p>
  </div>;
}
