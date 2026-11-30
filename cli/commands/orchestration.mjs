import { stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';

// P1-1 编排协议：仅在服务端设置 LAGENT_ORCH_PROTOCOL=1 时可用，关闭时接口返回 503。
export async function workers({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  const runId = stringFlag(flags, 'run', '');
  if (action === 'list') {
    if (!runId) throw new CliError('需要 --run <runId>', { code: 'USAGE' });
    const result = await client.request(`/work/runs/${encodeURIComponent(runId)}/workers`);
    output.ok(result, value => {
      if (!value.tasks?.length) { output.line('这个运行还没有任务。'); return; }
      for (const task of value.tasks) {
        const attempt = task.attempts?.at(-1);
        output.line(`${task.id}\t${task.status}\t${task.title}${attempt ? `\t尝试 ${attempt.id} ${attempt.status}${attempt.awaitingQuestion ? '（待回答）' : ''}` : ''}`);
      }
      for (const gate of value.gates || []) output.line(`闸门 ${gate.id}\t${gate.status}\t${gate.title}`);
    });
    return;
  }
  if (action === 'task') {
    if (!runId) throw new CliError('需要 --run <runId>', { code: 'USAGE' });
    const title = stringFlag(flags, 'title', '') || positionals.slice(2).join(' ').trim();
    if (!title) throw new CliError('需要 --title "任务标题"', { code: 'USAGE' });
    const dependsOn = stringFlag(flags, 'depends-on', '').split(',').map(value => value.trim()).filter(Boolean);
    const gate = stringFlag(flags, 'gate', '');
    const result = await client.request(`/work/runs/${encodeURIComponent(runId)}/tasks`, {
      method: 'POST',
      body: { title, ...(dependsOn.length ? { dependsOn } : {}), ...(gate ? { gate } : {}) }
    });
    output.ok({ task: result.task }, value => output.line(`${value.task.id}\t${value.task.status}\t${value.task.title}`));
    return;
  }
  if (action === 'dispatch') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workers dispatch <taskId>', { code: 'USAGE' });
    const result = await client.request(`/work/tasks/${encodeURIComponent(id)}/dispatch`, {
      method: 'POST',
      body: {
        ...(stringFlag(flags, 'executor', '') ? { executorId: stringFlag(flags, 'executor', '') } : {}),
        ...(stringFlag(flags, 'worker', '') ? { workerId: stringFlag(flags, 'worker', '') } : {}),
        ...(stringFlag(flags, 'workspace', '') ? { workspaceId: stringFlag(flags, 'workspace', '') } : {})
      }
    });
    output.ok({ dispatch: result.dispatch }, value => output.line(`${value.dispatch.id}\t${value.dispatch.status}`));
    return;
  }
  if (action === 'done') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent workers done <dispatchId> --outcome succeeded|failed [--exit-code 0]', { code: 'USAGE' });
    const exitCode = flags['exit-code'] === undefined ? undefined : Number(flags['exit-code']);
    if (exitCode !== undefined && !Number.isSafeInteger(exitCode)) throw new CliError('--exit-code 必须是整数', { code: 'USAGE' });
    const result = await client.request(`/work/dispatches/${encodeURIComponent(id)}/worker-done`, {
      method: 'POST',
      body: {
        outcome: stringFlag(flags, 'outcome', ''),
        ...(exitCode !== undefined ? { exitCode } : { confirmedExit: true }),
        ...(stringFlag(flags, 'summary', '') ? { summary: stringFlag(flags, 'summary', '') } : {})
      }
    });
    if (result.stale) output.ok(result, value => output.line(`旧尝试的回报已忽略；任务 ${value.task?.status || ''}`));
    else output.ok(result, value => output.line(`任务 ${value.task?.status || ''}（${value.dispatch?.outcome || ''}）`));
    return;
  }
  if (action === 'message' || action === 'heartbeat' || action === 'messages') {
    const id = positionals[2];
    if (!id) throw new CliError(`用法：lagent workers ${action} <dispatchId>`, { code: 'USAGE' });
    if (action === 'messages') {
      const result = await client.request(`/work/dispatches/${encodeURIComponent(id)}/messages`);
      output.ok(result, value => {
        if (!value.messages?.length) { output.line('还没有消息。'); return; }
        for (const message of value.messages) output.line(`${message.createdAt}\t${message.from}\t${message.kind}\t${message.body}`);
      });
      return;
    }
    if (action === 'heartbeat') {
      const result = await client.request(`/work/dispatches/${encodeURIComponent(id)}/heartbeat`, { method: 'POST', body: {} });
      output.ok(result, value => output.line(`心跳已更新：${value.dispatch?.lastHeartbeatAt || ''}`));
      return;
    }
    const kind = stringFlag(flags, 'kind', 'question');
    if (!['question', 'answer', 'status'].includes(kind)) throw new CliError('--kind 只能是 question、answer 或 status', { code: 'USAGE' });
    const body = stringFlag(flags, 'body', '') || positionals.slice(3).join(' ').trim();
    if (!body) throw new CliError('需要 --body "内容"', { code: 'USAGE' });
    const result = await client.request(`/work/dispatches/${encodeURIComponent(id)}/messages`, { method: 'POST', body: { kind, body } });
    output.ok(result, value => output.line(value.stale ? '旧尝试的消息已记录，不改变任务。' : `已记录 ${kind}${value.dispatch?.awaitingQuestion ? '（等待回答）' : ''}`));
    return;
  }
  throw new CliError(`未知子命令：workers ${action}`, { code: 'USAGE' });
}

export async function gates({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const runId = stringFlag(flags, 'run', '');
    if (!runId) throw new CliError('需要 --run <runId>', { code: 'USAGE' });
    const result = await client.request(`/work/runs/${encodeURIComponent(runId)}/workers`);
    output.ok({ gates: result.gates || [] }, value => {
      if (!value.gates.length) { output.line('没有闸门。'); return; }
      for (const gate of value.gates) output.line(`${gate.id}\t${gate.status}\t${gate.title}${gate.decision ? `\t${gate.decision}` : ''}`);
    });
    return;
  }
  if (action === 'resolve') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent gates resolve <gateId> --decision allow|deny', { code: 'USAGE' });
    const decision = stringFlag(flags, 'decision', '');
    if (!['allow', 'deny'].includes(decision)) throw new CliError('--decision 只能是 allow 或 deny', { code: 'USAGE' });
    const result = await client.request(`/work/gates/${encodeURIComponent(id)}/resolve`, {
      method: 'POST', body: { decision, note: stringFlag(flags, 'note', '') }
    });
    output.ok({ gate: result.gate }, value => output.line(`闸门 ${value.gate.id}：${value.gate.status} ${value.gate.decision || ''}`));
    return;
  }
  throw new CliError(`未知子命令：gates ${action}`, { code: 'USAGE' });
}
