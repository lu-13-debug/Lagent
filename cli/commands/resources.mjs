import { stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';

export async function projects({ client, positionals, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const result = await client.request('/work/projects');
    const projects = result.projects || [];
    output.ok({ projects }, value => {
      if (!value.projects.length) { output.line('还没有项目。先在界面里导入一个文件夹。'); return; }
      for (const project of value.projects) {
        output.line(`${project.id.slice(0, 8)}  ${project.name}  ${project.path}${project.isolation === 'worktree' ? '  [隔离]' : ''}`);
      }
    });
    return;
  }
  if (action === 'get') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent projects get <projectId>', { code: 'USAGE' });
    const result = await client.request(`/work/projects/${encodeURIComponent(id)}`);
    output.ok({ project: result.project }, value => {
      const project = value.project;
      output.line(`${project.name} · ${project.path}`);
      output.line(`分支 ${project.gitBranch || '—'} · 对话 ${project.chats?.length || 0} 个 · ${project.isolation === 'worktree' ? '隔离执行' : '直接执行'}`);
    });
    return;
  }
  throw new CliError(`未知子命令：projects ${action}`, { code: 'USAGE' });
}

export async function agents({ client, output }) {
  const bootstrap = await client.request('/work/bootstrap');
  const agents = bootstrap.agents || [];
  output.ok({ agents }, value => {
    for (const agent of value.agents) output.line(`${agent.id}\t${agent.status}\t${agent.name}${agent.kind ? ` (${agent.kind})` : ''}`);
  });
}

export async function memory({ client, positionals, flags, output }) {
  const action = positionals[1] || 'search';
  const projectId = stringFlag(flags, 'project', '');
  if (action === 'search' || action === 'list') {
    if (!projectId) throw new CliError('需要 --project <projectId>', { code: 'USAGE' });
    const result = await client.request(`/work/projects/${encodeURIComponent(projectId)}/memory`, {
      query: { query: stringFlag(flags, 'query', ''), scope: stringFlag(flags, 'scope', ''), limit: stringFlag(flags, 'limit', '') }
    });
    const entries = result.entries || [];
    output.ok({ projectId, digest: result.digest || '', entries }, value => {
      if (value.digest) output.line(value.digest);
      for (const entry of value.entries) output.line(`- [${entry.type || entry.scope || 'memory'}] ${entry.key ? `${entry.key}：` : ''}${entry.value || entry.text || ''}`);
      if (!value.digest && !value.entries.length) output.line('没有匹配的项目记忆。');
    });
    return;
  }
  if (action === 'save') {
    const text = stringFlag(flags, 'text', positionals.slice(2).join(' '));
    if (!text) throw new CliError('需要 --text "要记住的内容"', { code: 'USAGE' });
    const key = stringFlag(flags, 'key', text.split(/\r?\n/)[0].slice(0, 60));
    const result = await client.request('/memory', {
      method: 'POST',
      body: { scope: 'project', type: stringFlag(flags, 'type', 'decision'), key, value: text.slice(0, 2000), status: 'candidate' }
    });
    output.ok({ memory: result.memory }, value => {
      output.line(`已保存候选记忆「${value.memory.key}」；在界面确认后才会长期生效。`);
    });
    return;
  }
  throw new CliError(`未知子命令：memory ${action}`, { code: 'USAGE' });
}

export async function routines({ client, positionals, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const result = await client.request('/work/routines');
    const routines = result.routines || [];
    output.ok({ routines }, value => {
      if (!value.routines.length) { output.line('还没有例行任务。'); return; }
      for (const routine of value.routines) output.line(`${routine.id.slice(0, 8)}\t${routine.enabled === false ? '停用' : '启用'}\t${routine.name}\t${routine.kind}`);
    });
    return;
  }
  if (action === 'run') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent routines run <routineId>', { code: 'USAGE' });
    const result = await client.request(`/work/routines/${encodeURIComponent(id)}/run`, { method: 'POST', body: {} });
    output.ok(result, value => {
      output.line(`已触发：${value.tickets?.length || 0} 个工单${value.autoApproved ? '（自动批准）' : ''}`);
      for (const ticket of value.tickets || []) output.line(`${ticket.id}\t${ticket.status}\t${ticket.title}`);
    });
    return;
  }
  throw new CliError(`未知子命令：routines ${action}`, { code: 'USAGE' });
}
