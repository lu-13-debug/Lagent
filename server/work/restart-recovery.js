// 服务重启后的工单恢复：把已经失去执行进程的 working 任务明确结算，
// 避免工单永远停在「执行中」、整条计划跟着卡死。
// 正在等人工审批/确认的工单只做状态同步，不按中断失败处理。
export function recoverInterruptedTickets({ db, store, now, latest, privateTicket, sync, start, settle, executorFor, audit }) {
  const terminal = ['completed', 'failed', 'cancelled'];
  const resting = task => terminal.includes(task.status) || ['awaiting_approval', 'awaiting_review'].includes(task.status);
  const fail = (assignment, error) => {
    try { settle({ ticketId: assignment.ticketId, payload: { assignmentId: assignment.id } }, error, error?.status === 400 ? 'blocked' : 'failed'); }
    catch (inner) { audit(assignment.ticketId, 'recover', 'engine', 'failed', String(inner?.message || inner).slice(0, 200)); }
  };
  for (const ticket of db.list('ticket').filter(item => ['working', 'awaiting_review'].includes(item.status))) {
    const assignment = latest(ticket.id);
    if (!assignment) continue;
    try {
      const active = executorFor(assignment);
      const task = active?.get?.(assignment.sessionId);
      if (!task) {
        // 工单已经进入执行但没有持久任务：照旧重新拉起；执行器不可用时只收尾这一张工单。
        if (ticket.status === 'working') {
          try { start(privateTicket(ticket.id), {}, assignment); }
          catch (error) { fail(assignment, error); }
        }
        continue;
      }
      if (resting(task) || ticket.status === 'awaiting_review') { sync(privateTicket(ticket.id), assignment, task); continue; }
      let resumed;
      try { resumed = active?.resume?.(task); }
      catch (error) { audit(assignment.ticketId, 'recover', assignment.executor || ticket.executor || 'engine', 'failed', String(error?.message || error).slice(0, 200)); }
      // resume 返回 false：执行器确认旧循环已丢失并让路，重新开跑原工单。
      if (resumed === false) {
        try { start(privateTicket(ticket.id), {}, assignment); }
        catch (error) { fail(assignment, error); }
        continue;
      }
      const updated = active?.get?.(assignment.sessionId) || task;
      if (resting(updated)) { sync(privateTicket(ticket.id), assignment, updated); continue; }
      // 记录还是 running，但当前进程里已经没有任何执行循环：按中断失败结算，
      // 让计划推进 / 自动续跑 / 用户重试接管，而不是留下僵尸 working。
      const interrupted = { ...updated, status: 'failed', error: '服务已重启，上次任务已中断', endedAt: now(), updatedAt: now() };
      store.put('task', interrupted);
      sync(privateTicket(ticket.id), assignment, interrupted);
    } catch (error) {
      fail(assignment, error);
    }
  }
}
