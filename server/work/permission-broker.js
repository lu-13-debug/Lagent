// 权限中介：把统一的 read/workspace/full 档位翻译成外部 CLI 的权限参数，
// 并判断哪些权限拒绝需要交给人工升级批准；不在执行器里各写一套映射。
export const PERMISSION_LEVELS = Object.freeze(['read', 'workspace', 'full']);

// workspace 在非交互 -p 模式下用 auto：安全命令由 CLI 的分类器放行，
// 需要弹窗的动作因为 --permission-prompts none 立即拒绝，而不是默默空转到回合用尽。
export function cliPermissionPlan({ permission, write } = {}) {
  const requested = PERMISSION_LEVELS.includes(permission) ? permission : (write === true ? 'workspace' : 'read');
  if (write !== true || requested === 'read') {
    return { permission: 'read', mode: 'plan', scope: 'read', args: ['--permission-mode', 'plan', '--permission-prompts', 'none'] };
  }
  if (requested === 'full') {
    return { permission: 'full', mode: 'bypassPermissions', scope: 'unrestricted', args: ['--dangerously-skip-permissions'] };
  }
  return { permission: 'workspace', mode: 'auto', scope: 'workspace', args: ['--permission-mode', 'auto', '--permission-prompts', 'none'] };
}

// 只有写任务在 workspace/read 档位被权限策略拦下时，才发起一次人工升级确认；
// 已经升级过或本身就是 full 的不再重复弹窗，避免死循环。
export function permissionEscalation({ diagnosis, ticket, task, activeId, active } = {}) {
  if (diagnosis?.code !== 'PERMISSION_DENIED') return null;
  if (!ticket || ticket.permissionEscalated === true) return null;
  if (!active || active.kind !== 'cli' || active.id === 'model') return null;
  const input = task?.cliInput;
  if (!input || input.write !== true) return null;
  const from = PERMISSION_LEVELS.includes(input.permission) ? input.permission : 'workspace';
  if (from === 'full') return null;
  return {
    version: 1,
    kind: 'permission',
    requestId: `perm-${String(ticket.id || '').slice(0, 80)}`,
    from,
    to: 'full',
    permission: 'full',
    executor: activeId || active.id
  };
}

export function permissionEscalationApproval(snapshot) {
  const from = snapshot?.from || 'workspace';
  return {
    kind: 'permission',
    requestId: snapshot?.requestId,
    risk: 'high',
    input: { from, to: 'full' },
    scope: { from, to: 'full' }
  };
}
