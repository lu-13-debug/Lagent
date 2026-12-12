// 记忆巩固的定时触发器：只做来源复核，不自动确认笔记、不产生新笔记。
// 默认关闭；LAGENT_MEMORY_DREAM_INTERVAL_MS 为正数时才启动。
export function createMemoryDreamScheduler({
  engine,
  notes,
  intervalMs = 0,
  runOnStart = false,
  log = () => {}
} = {}) {
  if (!engine || typeof engine.listProjects !== 'function') throw new TypeError('定时 dreaming 需要 WorkEngine');
  if (!notes || typeof notes.dreamOnce !== 'function') throw new TypeError('定时 dreaming 需要记忆笔记服务');

  const everyMs = Number.isFinite(intervalMs) && intervalMs > 0 ? Math.floor(intervalMs) : 0;
  let timer = null;
  let running = false;

  function tick() {
    if (running) return { skipped: 'running', projects: 0, dreams: 0, errors: [] };
    running = true;
    const errors = [];
    let projects = 0;
    let dreams = 0;
    try {
      for (const project of engine.listProjects()) {
        const projectId = typeof project?.id === 'string' ? project.id : '';
        if (!projectId) continue;
        try {
          if (!notes.enabledFor(projectId)) continue;
          projects += 1;
          notes.dreamOnce(projectId, { trigger: 'scheduled' });
          dreams += 1;
        } catch (error) {
          const message = String(error?.message || error).slice(0, 300);
          errors.push({ projectId, message });
          // 单个项目失败不阻断其它项目；也不把笔记正文写进日志。
          try { log({ projectId, error: message }); } catch { /* 日志失败不影响调度。 */ }
        }
      }
    } catch (error) {
      // 项目列表本身失败时不能让定时器把进程带崩。
      const message = String(error?.message || error).slice(0, 300);
      errors.push({ projectId: '', message });
      try { log({ projectId: '', error: message }); } catch { /* 日志失败不影响调度。 */ }
    } finally {
      running = false;
    }
    return { skipped: '', projects, dreams, errors };
  }

  function start() {
    if (timer || everyMs <= 0) return false;
    if (runOnStart) tick();
    timer = setInterval(tick, everyMs);
    if (typeof timer.unref === 'function') timer.unref();
    return true;
  }

  function stop() {
    if (!timer) return false;
    clearInterval(timer);
    timer = null;
    return true;
  }

  return {
    start,
    stop,
    tick,
    get running() { return running; },
    get intervalMs() { return everyMs; },
    get started() { return Boolean(timer); }
  };
}
