// 会话启动时的项目记忆上下文。
// 只有存在可注入的经验笔记时才让位；否则继续用旧 digest，避免一开开关就“记忆丢失”。
export function createProjectMemoryContext({ memory, memoryInjection = null } = {}) {
  return (project, options = {}) => {
    if (memoryInjection?.ready?.(project.id, { agentId: options.executorId || '' })) return '';
    try {
      const digest = memory.digest(project.id, {
        limit: 6,
        ...(options.goal ? { goal: options.goal } : {}),
        ...(options.scopes ? { scopes: options.scopes } : {})
      });
      const lessons = memory.playbookDigest(project.id, {
        executorId: options.executorId,
        goal: options.goal,
        scopes: options.scopes,
        limit: 3
      });
      return [
        digest ? `【项目关键改动 · 之前会话留下的结论与待办】\n${digest}` : '',
        lessons
      ].filter(Boolean).join('\n\n');
    } catch {
      return '';
    }
  };
}
