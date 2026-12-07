// P1-2 Bot 身份：每个执行器一份可编辑的 SOUL.md 与 MEMORY.md。
// 存在 store 里（id = executorId），注入时作为系统提示的稳定前缀；不写文件、不读外部路径。
const MAX_SOUL = 8 * 1024;
const MAX_MEMORY = 8 * 1024;
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}/i,
  /AKIA[0-9A-Z]{16}/
];

function profileError(message, status = 400, code = 'BOT_PROFILE_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

/** 供记忆笔记等模块复用：一句话里是否疑似包含密钥/令牌/私钥。 */
export function containsSecret(value) {
  const text = typeof value === 'string' ? value : '';
  return SECRET_PATTERNS.some(pattern => pattern.test(text));
}

function clean(value, max, label) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw profileError(`${label}必须是文本`);
  if (value.length > max) throw profileError(`${label}超过 ${max} 字符`);
  const trimmed = value.trim();
  if (containsSecret(trimmed)) throw profileError(`${label}里疑似包含密钥，请移除后再保存`);
  return trimmed;
}

export function createBotProfileService(store, { now = () => new Date().toISOString() } = {}) {
  if (!store?.put || !store?.list) throw new TypeError('Bot 身份需要 Store');

  const get = executorId => {
    const id = String(executorId || '').trim().slice(0, 120);
    if (!id) throw profileError('执行器 id 无效');
    const saved = store.get('bot-profile', id);
    return {
      executorId: id,
      ...(saved?.soul ? { soul: saved.soul } : {}),
      ...(saved?.memory ? { memory: saved.memory } : {}),
      version: Number(saved?.version || 0),
      ...(saved?.updatedAt ? { updatedAt: saved.updatedAt } : {})
    };
  };

  function save(executorId, input = {}) {
    const current = get(executorId);
    const soul = input.soul === undefined ? (current.soul || '') : clean(input.soul, MAX_SOUL, 'SOUL');
    const memory = input.memory === undefined ? (current.memory || '') : clean(input.memory, MAX_MEMORY, 'MEMORY');
    if (!soul && !memory) throw profileError('SOUL 与 MEMORY 不能同时为空');
    const record = {
      id: current.executorId,
      soul,
      memory,
      version: current.version + 1,
      updatedAt: now()
    };
    store.put('bot-profile', record);
    return get(current.executorId);
  }

  // 注入只取稳定前缀；超长内容在保存时已被拒绝，这里再做一次保险截断。
  function block(executorId) {
    let profile;
    try { profile = get(executorId); } catch { return ''; }
    const parts = [];
    if (profile.soul) parts.push(`【身份 · SOUL】\n${profile.soul.slice(0, MAX_SOUL)}`);
    if (profile.memory) parts.push(`【长期记忆 · MEMORY】\n${profile.memory.slice(0, MAX_MEMORY)}`);
    return parts.join('\n\n');
  }

  return { get, save, block };
}
