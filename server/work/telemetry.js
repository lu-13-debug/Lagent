// 聚合遥测：只累计次数与耗时，不记录用户、项目、任务、附件 ID 或任何原文。
// 传入 dir 时追加写 events-YYYY-MM.jsonl（单文件超过上限滚动），重启后先回放历史再继续计数。
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const COMMAND_KINDS = new Set(['builtin', 'skill', 'plugin', 'mcp', 'project', 'plain', 'other']);
const ATTACHMENT_ACTIONS = new Set(['upload', 'remove', 'preview', 'content']);
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const FILE = /^events-(\d{4}-\d{2})(?:\.(\d+))?\.jsonl$/;

const safeKind = value => COMMAND_KINDS.has(value) ? value : 'other';
const safeAction = value => ATTACHMENT_ACTIONS.has(value) ? value : 'other';
const safeCode = value => typeof value === 'string' && CODE.test(value) ? value : 'UNKNOWN';
const monthOf = iso => String(iso).slice(0, 7);

export function createWorkTelemetry({ now = Date.now, dir = '', maxFileBytes = 20 * 1024 * 1024 } = {}) {
  const startedAt = now();
  const counters = { commands: Object.create(null), attachments: Object.create(null), previews: Object.create(null) };
  const bump = (bucket, key) => {
    const safe = String(key).slice(0, 96);
    bucket[safe] = (bucket[safe] || 0) + 1;
  };
  const replay = event => {
    const props = event?.props;
    if (!props || typeof props !== 'object') return;
    if (event.name === 'command') applyCommand(props.kind, props.ok !== false, props.code);
    else if (event.name === 'attachment') applyAttachment(props.action, props.ok !== false, props.code);
    else if (event.name === 'preview') applyPreview(props.ok !== false, props.code);
  };
  const applyCommand = (kind, ok, code) => bump(counters.commands, `${ok ? 'ok' : 'fail'}:${safeKind(kind)}${ok ? '' : `:${safeCode(code)}`}`);
  const applyAttachment = (action, ok, code) => bump(counters.attachments, `${safeAction(action)}:${ok ? 'ok' : `fail:${safeCode(code)}`}`);
  const applyPreview = (ok, code) => bump(counters.previews, ok ? 'ok' : `fail:${safeCode(code)}`);

  let activeMonth = monthOf(new Date(startedAt).toISOString());
  let activeIndex = 0;
  let activeBytes = 0;
  if (dir) {
    // 启动时同步回放，保证 snapshot 从第一次请求起就包含历史。
    try {
      for (const name of readdirSync(dir)) {
        if (!FILE.test(name)) continue;
        let text = '';
        try { text = readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try { replay(JSON.parse(line)); } catch { /* 损坏的行跳过。 */ }
        }
      }
      const files = readdirSync(dir).map(name => {
        const matched = name.match(FILE);
        return matched ? { name, index: Number(matched[2] || 0), size: statSync(path.join(dir, name)).size } : null;
      }).filter(Boolean).filter(file => file.name.startsWith(`events-${activeMonth}`));
      const usable = files.filter(file => file.size < maxFileBytes).sort((a, b) => a.index - b.index)[0];
      if (usable) { activeIndex = usable.index; activeBytes = usable.size; }
      else if (files.length) { activeIndex = Math.max(...files.map(file => file.index)) + 1; }
    } catch { /* 目录不存在时首次写入再创建。 */ }
  }

  const fileFor = month => {
    const base = `events-${month}.jsonl`;
    if (!activeIndex) return base;
    return base.replace('.jsonl', `.${activeIndex}.jsonl`);
  };

  const append = event => {
    if (!dir) return;
    const line = `${JSON.stringify(event)}\n`;
    const size = Buffer.byteLength(line);
    const month = monthOf(event.ts);
    if (month !== activeMonth) { activeMonth = month; activeIndex = 0; activeBytes = 0; }
    if (activeBytes && activeBytes + size > maxFileBytes) { activeIndex += 1; activeBytes = 0; }
    activeBytes += size;
    // 同步追加：事件量小，保证响应返回时事件已落盘，避免测试/退出时留下未关闭的句柄。
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, fileFor(activeMonth)), line);
    } catch { /* 磁盘不可写时不影响主流程。 */ }
  };

  const record = (name, props) => {
    const ts = new Date(now()).toISOString();
    append({ ts, name, props });
  };

  return {
    command(kind, ok = true, code = '') {
      applyCommand(kind, ok, code);
      record('command', { kind: safeKind(kind), ok: Boolean(ok), ...(ok ? {} : { code: safeCode(code) }) });
    },
    attachment(action, ok = true, code = '') {
      applyAttachment(action, ok, code);
      record('attachment', { action: safeAction(action), ok: Boolean(ok), ...(ok ? {} : { code: safeCode(code) }) });
    },
    preview(ok = true, code = '') {
      applyPreview(ok, code);
      record('preview', { ok: Boolean(ok), ...(ok ? {} : { code: safeCode(code) }) });
    },
    snapshot() {
      return {
        startedAt: new Date(startedAt).toISOString(),
        uptimeMs: Math.max(0, now() - startedAt),
        commands: { ...counters.commands },
        attachments: { ...counters.attachments },
        previews: { ...counters.previews }
      };
    },
    flush() { return Promise.resolve(); },
    files() {
      if (!dir) return [];
      try { return readdirSync(dir).filter(name => FILE.test(name)).sort(); } catch { return []; }
    }
  };
}
