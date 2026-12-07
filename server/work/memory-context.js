// 会话启动时的项目记忆上下文。
// 记忆层开启时由独立的注入块负责，这里返回空串，避免和旧 digest 双写。
export function createProjectMemoryContext({ memory, memoryInjection = null } = {}) {
  return (project, options = {}) => {
    if (memoryInjection?.enabledFor?.(project.id)) return '';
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
