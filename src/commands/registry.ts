import type { WorkCommandPaletteGroup, WorkCommandPaletteItem, WorkCommandInvocation } from '../superagent';

export interface SlashTrigger {
  start: number;
  end: number;
  query: string;
}

export interface SlashInput {
  name: string;
  args: string;
  command: string;
}

export const SLASH_RECENT_KEY = 'lagent.slash.recent.v1';
const RECENT_LIMIT = 8;

const isSpace = (value: string) => /\s/.test(value);

// 只在行首或空白后的 token 上触发；URL/路径里的 `/`、`\/` 转义都返回 null。
export function findSlashTrigger(text: string, caret = text.length): SlashTrigger | null {
  if (typeof text !== 'string' || !text) return null;
  const index = Math.max(0, Math.min(Number.isFinite(caret) ? Math.floor(caret) : text.length, text.length));
  // 已经用空格结束命令名时，菜单不再跟着光标走。
  if (index > 0 && isSpace(text[index - 1])) return null;
  const before = text.slice(0, index);
  const tokenStart = before.search(/\S+$/);
  if (tokenStart < 0 || text[tokenStart] !== '/') return null;
  if (tokenStart > 0 && !isSpace(text[tokenStart - 1])) return null;
  // 路径/URL 的第二段斜杠不进入命令查询；绝对路径与 `//` 都按普通文本处理。
  const query = text.slice(tokenStart + 1, index);
  if (query.includes('/') || query.includes('\\')) return null;
  let end = index;
  while (end < text.length && !isSpace(text[end])) end += 1;
  return { start: tokenStart, end, query };
}

// 发送前判断是不是 `/命令`；`\/` 与普通文本不算命令。
export function parseSlashInput(text: string): SlashInput | null {
  const value = String(text || '').trimStart();
  if (!value.startsWith('/') || value.startsWith('\\/')) return null;
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(value);
  if (!match) return null;
  const name = match[1];
  if (!name || name.includes('/') || name.includes('\\')) return null;
  return { name, args: match[2] || '', command: `/${name}` };
}

// 用户用 `\/` 明确写出一个字面斜杠；发送时还原，避免把转义符带进消息。
export function unescapeSlashes(text: string): string {
  return String(text || '').replace(/\\\//g, '/');
}

const lower = (value: unknown) => String(value || '').toLowerCase();

function subsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index >= needle.length) return true;
  }
  return needle.length === 0;
}

export function commandScore(item: WorkCommandPaletteItem, query: string): number {
  const q = lower(query).trim();
  if (!q) return 0;
  const command = lower(item.command).replace(/^\//, '');
  const title = lower(item.title);
  const description = lower(item.description);
  if (command === q) return 0;
  if (command.startsWith(q)) return 1;
  if (command.includes(q)) return 2;
  if (title.includes(q) || description.includes(q)) return 3;
  if (subsequence(q, command)) return 4;
  if (subsequence(q, title)) return 5;
  return Number.POSITIVE_INFINITY;
}

export function filterCommandGroups(groups: WorkCommandPaletteGroup[], query: string): WorkCommandPaletteGroup[] {
  const q = String(query || '').trim();
  const result: WorkCommandPaletteGroup[] = [];
  for (const group of groups) {
    if (!q) {
      if (group.items.length) result.push(group);
      continue;
    }
    const rows = group.items
      .map((item, index) => ({ item, index, score: commandScore(item, q) }))
      .filter(row => Number.isFinite(row.score))
      .sort((left, right) => left.score - right.score || left.index - right.index)
      .map(row => row.item);
    if (rows.length) result.push({ ...group, items: rows });
  }
  return result;
}

export function flattenCommandGroups(groups: WorkCommandPaletteGroup[]): WorkCommandPaletteItem[] {
  return groups.flatMap(group => group.items);
}

export function findCommand(groups: WorkCommandPaletteGroup[], name: string): WorkCommandPaletteItem | null {
  const wanted = lower(name).replace(/^\//, '');
  return flattenCommandGroups(groups).find(item => lower(item.command).replace(/^\//, '') === wanted) || null;
}

export function withRecentGroup(groups: WorkCommandPaletteGroup[], recent: string[]): WorkCommandPaletteGroup[] {
  if (!recent.length) return groups;
  const byCommand = new Map(flattenCommandGroups(groups).map(item => [lower(item.command), item]));
  const items: WorkCommandPaletteItem[] = [];
  for (const command of recent) {
    const item = byCommand.get(lower(command));
    if (item && !items.includes(item)) items.push(item);
  }
  return items.length ? [{ id: 'recent', label: '最近', items }, ...groups] : groups;
}

export function invocationOf(item: WorkCommandPaletteItem, args = ''): WorkCommandInvocation | null {
  const commandName = item.command.replace(/^\//, '');
  const value = String(args || '').trim();
  if (item.kind === 'skill') {
    return { kind: 'skill', name: commandName, ...(value ? { args: value } : {}) };
  }
  if (item.kind === 'mcp') {
    return {
      kind: 'mcp',
      name: commandName,
      serverId: item.serverId,
      prompt: item.prompt || item.title,
      ...(value ? { args: value } : {}),
      ...(item.arguments ? { arguments: item.arguments } : {})
    };
  }
  return null;
}

type RecentStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export function readRecentCommands(storage: RecentStorage): string[] {
  try {
    const parsed = JSON.parse(storage.getItem(SLASH_RECENT_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(value => typeof value === 'string' && value.startsWith('/')).slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function rememberRecentCommand(storage: RecentStorage, command: string): string[] {
  const value = String(command || '').trim();
  if (!value.startsWith('/')) return readRecentCommands(storage);
  const next = [value, ...readRecentCommands(storage).filter(item => item !== value)].slice(0, RECENT_LIMIT);
  try { storage.setItem(SLASH_RECENT_KEY, JSON.stringify(next)); } catch { /* 隐私模式只影响本机记忆。 */ }
  return next;
}
