import { useEffect, useState } from 'react';
import { Terminal } from 'lucide-react';
import { api } from '../api';
import type { WorkCommand } from '../superagent';

/** 输入框旁的插件命令选择器：选中后把模板正文填进输入框，发送前仍可修改。 */
export function PluginCommandPicker({ projectId, onPick, disabled, slashEnabled, onOpenSlash }: {
  projectId?: string;
  onPick: (body: string) => void;
  disabled?: boolean;
  // 开关打开时按钮只负责打开统一的斜杠面板，命令数据不再走第二条路径。
  slashEnabled?: boolean;
  onOpenSlash?: () => void;
}) {
  const [commands, setCommands] = useState<WorkCommand[]>([]);
  const load = () => {
    api.workCommands(projectId).then(result => setCommands(result.commands)).catch(() => setCommands([]));
  };
  useEffect(() => {
    if (slashEnabled) return;
    let cancelled = false;
    api.workCommands(projectId).then(result => { if (!cancelled) setCommands(result.commands); }).catch(() => { if (!cancelled) setCommands([]); });
    return () => { cancelled = true; };
  }, [projectId, slashEnabled]);
  if (slashEnabled) return <button type="button" className="sa-chip" title="插入命令（也可以直接输入 /）" disabled={disabled} onClick={onOpenSlash}>
    <Terminal size={12} />
    <span>命令</span>
  </button>;
  if (!commands.length) return null;
  return <label className="sa-chip" title="插入插件命令">
    <Terminal size={12} />
    <span>命令</span>
    <select defaultValue="" disabled={disabled} aria-label="插入插件命令" onFocus={load} onChange={event => {
      const picked = commands.find(item => item.id === event.target.value);
      if (picked) onPick(picked.body);
      event.target.value = '';
    }}>
      <option value="">选择</option>
      {commands.map(command => <option key={command.id} value={command.id}>{command.name}</option>)}
    </select>
  </label>;
}
