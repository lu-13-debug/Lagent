// 聚合遥测：只累计次数与耗时，不记录用户、项目、任务、附件 ID 或任何原文。
const COMMAND_KINDS = new Set(['builtin', 'skill', 'plugin', 'mcp', 'project', 'plain', 'other']);
const ATTACHMENT_ACTIONS = new Set(['upload', 'remove', 'preview', 'content']);
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const safeKind = value => COMMAND_KINDS.has(value) ? value : 'other';
const safeAction = value => ATTACHMENT_ACTIONS.has(value) ? value : 'other';
const safeCode = value => typeof value === 'string' && CODE.test(value) ? value : 'UNKNOWN';

export function createWorkTelemetry({ now = Date.now } = {}) {
  const startedAt = now();
  const counters = { commands: Object.create(null), attachments: Object.create(null), previews: Object.create(null) };
  const bump = (bucket, key) => {
    const safe = String(key).slice(0, 96);
    bucket[safe] = (bucket[safe] || 0) + 1;
  };
  return {
    command(kind, ok = true, code = '') {
      bump(counters.commands, `${ok ? 'ok' : 'fail'}:${safeKind(kind)}${ok ? '' : `:${safeCode(code)}`}`);
    },
    attachment(action, ok = true, code = '') {
      bump(counters.attachments, `${safeAction(action)}:${ok ? 'ok' : `fail:${safeCode(code)}`}`);
    },
    preview(ok = true, code = '') {
      bump(counters.previews, ok ? 'ok' : `fail:${safeCode(code)}`);
    },
    snapshot() {
      return {
        startedAt: new Date(startedAt).toISOString(),
        uptimeMs: Math.max(0, now() - startedAt),
        commands: { ...counters.commands },
        attachments: { ...counters.attachments },
        previews: { ...counters.previews }
      };
    }
  };
}
