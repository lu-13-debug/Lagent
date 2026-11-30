import { boolFlag, intFlag, stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';

export async function workspaces({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const result = await client.request('/work/workspaces', {
      query: { projectId: stringFlag(flags, 'project', ''), status: stringFlag(flags, 'status', 'active') }
    });
    const rows = result.workspaces || [];
    output.ok({ workspaces: rows }, value => {
      if (!value.workspaces.length) { output.line('没有进行中的工作区。'); return; }
      for (const row of value.workspaces) {
        output.line(`${row.id.slice(0, 8)}\t${row.status}\t${row.branch}\t${row.changedFiles || 0} 个文件 +${row.additions || 0} -${row.deletions || 0}\t${row.name || ''}`);
      }
    });
    return;
  }
  if (action === 'create') {
    const projectId = stringFlag(flags, 'project', '');
    if (!projectId) throw new CliError('需要 --project <projectId>', { code: 'USAGE' });
    const result = await client.request('/work/workspaces', {
      method: 'POST',
      body: {
        projectId,
        ...(stringFlag(flags, 'name', '') ? { name: stringFlag(flags, 'name', '') } : {}),
        ...(stringFlag(flags, 'ticket', '') ? { ticketId: stringFlag(flags, 'ticket', '') } : {}),
        ...(stringFlag(flags, 'start-ref', '') ? { startRef: stringFlag(flags, 'start-ref', '') } : {})
      }
    });
    output.ok({ workspace: result.workspace }, value => {
      const workspace = value.workspace;
      output.line(`${workspace.id}\t${workspace.branch}\t${workspace.path}`);
    });
    return;
  }
  if (action === 'diff') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workspaces diff <workspaceId> [--base start|head]', { code: 'USAGE' });
    const result = await client.request(`/work/workspaces/${encodeURIComponent(id)}/diff`, {
      query: { base: stringFlag(flags, 'base', 'start') }
    });
    output.ok(result, value => {
      if (!value.files?.length) { output.line('没有文件改动。'); return; }
      for (const file of value.files) {
        output.line(`${file.status}\t${file.path}\t+${file.additions} -${file.deletions}`);
        if (boolFlag(flags, 'patch')) {
          for (const hunk of file.hunks || []) {
            output.line(hunk.header);
            for (const line of hunk.lines) output.line(`${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`);
          }
        }
      }
    });
    return;
  }
  if (action === 'commit') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workspaces commit <workspaceId> [--message "说明"]', { code: 'USAGE' });
    const result = await client.request(`/work/workspaces/${encodeURIComponent(id)}/commit`, {
      method: 'POST', body: { message: stringFlag(flags, 'message', '') }
    });
    output.ok({ workspace: result.workspace }, value => {
      output.line(`已提交到 ${value.workspace.branch}${value.workspace.committed ? '' : '（没有新改动）'}`);
    });
    return;
  }
  if (action === 'merge') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workspaces merge <workspaceId> --confirm [--strategy squash|no-ff]', { code: 'USAGE' });
    if (!boolFlag(flags, 'confirm')) throw new CliError('合并需要显式 --confirm；这是不可自动撤销的动作', { code: 'CONFIRM_REQUIRED' });
    const result = await client.request(`/work/workspaces/${encodeURIComponent(id)}/merge`, {
      method: 'POST',
      body: { confirm: true, strategy: stringFlag(flags, 'strategy', 'squash'), message: stringFlag(flags, 'message', '') }
    });
    output.ok({ workspace: result.workspace }, value => {
      output.line(`已合并${value.workspace.mergeCommit ? `到 ${String(value.workspace.mergeCommit).slice(0, 8)}` : ''}；没有推送远程。`);
    });
    return;
  }
  if (action === 'delete' || action === 'release') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workspaces delete <workspaceId> [--delete-branch]', { code: 'USAGE' });
    const result = await client.request(`/work/workspaces/${encodeURIComponent(id)}`, {
      method: 'DELETE', query: { deleteBranch: boolFlag(flags, 'delete-branch') ? '1' : '' }
    });
    output.ok(result, value => output.line(`已清理工作区目录，分支 ${value.branch}${value.deleteBranch ? ' 也已删除' : ' 保留'}。`));
    return;
  }
  if (action === 'prune') {
    const result = await client.request('/work/workspaces/prune', {
      method: 'POST', body: { days: intFlag(flags, 'days', 7) }
    });
    output.ok(result, value => output.line(`已清理 ${value.removed || 0} 个工作区。`));
    return;
  }
  throw new CliError(`未知子命令：workspaces ${action}`, { code: 'USAGE' });
}
