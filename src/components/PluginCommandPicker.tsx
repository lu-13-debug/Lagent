import { useEffect, useState } from 'react';
import { Terminal } from 'lucide-react';
import { api } from '../api';
import type { WorkCommand } from '../superagent';

/** 输入框旁的插件命令选择器：选中后把模板正文填进输入框，发送前仍可修改。 */
export function PluginCommandPicker({ projectId, onPick, disabled }: { projectId?: string; onPick: (body: string) => void; disabled?: boolean }) {
  const [commands, setCommands] = useState<WorkCommand[]>([]);
  const load = () => {
    api.workCommands(projectId).then(result => setCommands(result.commands)).catch(() => setCommands([]));
  };
  useEffect(() => {
    let cancelled = false;
    api.workCommands(projectId).then(result => { if (!cancelled) setCommands(result.commands); }).catch(() => { if (!cancelled) setCommands([]); });
    return () => { cancelled = true; };
  }, [projectId]);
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
