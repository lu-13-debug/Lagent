// 项目级会话设置（WP6）：默认执行器与规则文件自动同步开关。
// 默认关闭（LAGENT_SESSION_ACTIONS=1 开启）；关闭时读取返回默认值，写入 403，引擎行为保持原样。
import { PROJECT_CHAT_EXECUTORS } from './projects.js';

export const PROJECT_SETTINGS_FLAG = 'LAGENT_SESSION_ACTIONS';
export const PROJECT_SETTINGS_SCHEMA = 'lagent.project-session-settings/1';
export const PROJECT_SETTINGS_KIND = 'project-session-settings';
// window 执行器绑定窗口句柄，不能作为项目默认执行器。
export const SELECTABLE_EXECUTORS = Object.freeze(PROJECT_CHAT_EXECUTORS.filter(id => id !== 'window'));
export const PROJECT_SETTINGS_DEFAULTS = Object.freeze({ defaultExecutorId: '', rulesSyncEnabled: true });

export const projectSettingsEnabled = environment => String(environment?.[PROJECT_SETTINGS_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'PROJECT_SETTINGS_INVALID') => Object.assign(new Error(message), { status, code });
const iso = now => new Date(now()).toISOString();

export function normalizeProjectSettings(input, base = PROJECT_SETTINGS_DEFAULTS) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const next = { defaultExecutorId: base.defaultExecutorId || '', rulesSyncEnabled: base.rulesSyncEnabled !== false };
  if (source.defaultExecutorId !== undefined) {
    if (source.defaultExecutorId === null || source.defaultExecutorId === '') next.defaultExecutorId = '';
    else if (typeof source.defaultExecutorId !== 'string') throw fail('默认执行器必须是执行器 ID', 400, 'PROJECT_EXECUTOR_INVALID');
    else {
      const id = source.defaultExecutorId.trim();
      if (id && !SELECTABLE_EXECUTORS.includes(id)) throw fail(`不能把「${id}」设为项目默认执行器`, 400, 'PROJECT_EXECUTOR_INVALID');
      next.defaultExecutorId = id;
    }
  }
  if (source.rulesSyncEnabled !== undefined) {
    if (typeof source.rulesSyncEnabled !== 'boolean') throw fail('规则同步开关必须是布尔值', 400, 'RULES_SYNC_INVALID');
    next.rulesSyncEnabled = source.rulesSyncEnabled;
  }
  return next;
}

export function createProjectSessionSettings({ store, environment = process.env, enabled, now = Date.now } = {}) {
  if (!store) throw new TypeError('项目会话设置需要存储');
  const on = enabled === undefined ? projectSettingsEnabled(environment) : Boolean(enabled);

  function rowOf(projectId) {
    const id = typeof projectId === 'string' ? projectId.trim() : '';
    return id ? store.get(PROJECT_SETTINGS_KIND, id) || null : null;
  }

  function read(projectId) {
    const row = on ? rowOf(projectId) : null;
    return {
      enabled: on,
      projectId: typeof projectId === 'string' ? projectId.trim() : '',
      defaultExecutorId: row?.defaultExecutorId || '',
      rulesSyncEnabled: row?.rulesSyncEnabled !== false,
      updatedAt: row?.updatedAt || null,
      defaults: { ...PROJECT_SETTINGS_DEFAULTS },
      schema: PROJECT_SETTINGS_SCHEMA
    };
  }

  function update(projectId, input) {
    if (!on) throw fail('项目会话设置未开启：请在服务端设置 LAGENT_SESSION_ACTIONS=1 后重启', 403, 'SESSION_ACTIONS_DISABLED');
    const id = typeof projectId === 'string' ? projectId.trim() : '';
    if (!id) throw fail('缺少项目 id', 400, 'PROJECT_REQUIRED');
    const prior = rowOf(id);
    const next = normalizeProjectSettings(input, prior || PROJECT_SETTINGS_DEFAULTS);
    const row = { id, projectId: id, ...next, updatedAt: iso(now) };
    store.put(PROJECT_SETTINGS_KIND, row);
    return read(id);
  }

  // 引擎读取：关闭时永远返回默认值（不改变既有行为）。
  function defaultExecutorId(projectId) {
    return on ? rowOf(projectId)?.defaultExecutorId || '' : '';
  }
  function rulesSyncEnabled(projectId) {
    if (!on) return true;
    const row = rowOf(projectId);
    return row ? row.rulesSyncEnabled !== false : true;
  }

  return {
    get enabled() { return on; },
    schema: PROJECT_SETTINGS_SCHEMA,
    options: () => [...SELECTABLE_EXECUTORS],
    read,
    update,
    defaultExecutorId,
    rulesSyncEnabled
  };
}
