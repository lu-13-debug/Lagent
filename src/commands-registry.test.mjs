import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findSlashTrigger,
  parseSlashInput,
  unescapeSlashes,
  commandScore,
  filterCommandGroups,
  findCommand,
  withRecentGroup,
  invocationOf,
  readRecentCommands,
  rememberRecentCommand
} from './commands/registry.ts';

const triggerCases = [
  ['行首 /', '/', null, ''],
  ['行首带查询', '/hel', null, 'hel'],
  ['空格后触发', '做一件事 /hel', null, 'hel'],
  ['换行后触发', '第一行\n/hel', null, 'hel'],
  ['Tab 后触发', 'a\t/hel', null, 'hel'],
  ['两个空格后触发', '  /', null, ''],
  ['协议 URL 不触发', 'https://example.com', null, null],
  ['文本中的 URL 不触发', '看看 https://example.com/a', null, null],
  ['行首绝对路径不触发', '/usr/local/bin', null, null],
  ['空格后绝对路径不触发', '打开 /usr/local/bin', null, null],
  ['Windows 路径不触发', 'C:/Users/me/file', null, null],
  ['反斜杠转义不触发', '\\/help', null, null],
  ['空格后转义不触发', '写 \\/help', null, null],
  ['词中斜杠不触发', 'foo/bar', null, null],
  ['行尾空格结束命令', '/help ', null, null],
  ['管道后不触发', '|/help', null, null],
  ['双斜杠不触发', '//help', null, null],
  ['命令参数中的 URL 不触发', '/fetch https://example.com', null, null],
  ['光标在命令名中间', '/hel xx', 4, 'hel'],
  ['中文技能名', '/技能', null, '技能'],
  ['光标在行尾', '/he', 3, 'he'],
  ['空文本', '', null, null]
];

test('斜杠触发边界：行首/空白后触发，路径与 URL 不触发', () => {
  for (const [name, text, caret, query] of triggerCases) {
    const result = findSlashTrigger(text, caret === null ? text.length : caret);
    if (query === null) assert.equal(result, null, name);
    else {
      assert.ok(result, name);
      assert.equal(result.query, query, name);
    }
  }
});

test('触发区间覆盖整个命令 token，便于替换', () => {
  assert.deepEqual(findSlashTrigger('a /he b', 5), { start: 2, end: 5, query: 'he' });
  assert.deepEqual(findSlashTrigger('/hel', 3), { start: 0, end: 4, query: 'he' });
});

test('发送解析：命令名与参数、普通消息、转义', () => {
  assert.deepEqual(parseSlashInput('/skill a b'), { name: 'skill', args: 'a b', command: '/skill' });
  assert.deepEqual(parseSlashInput('  /ppt 十页'), { name: 'ppt', args: '十页', command: '/ppt' });
  assert.equal(parseSlashInput('hello /skill'), null);
  assert.equal(parseSlashInput('\\/skill'), null);
  assert.equal(parseSlashInput('/a/b'), null);
  assert.equal(unescapeSlashes('路径 \\/usr\\/local'), '路径 /usr/local');
});

const groups = [
  { id: 'builtin', label: '命令', items: [
    { id: 'b1', command: '/new', title: '新建任务', description: '清空输入', kind: 'builtin' },
    { id: 'b2', command: '/review', title: '查看本轮改动', description: '打开改动面板', kind: 'builtin' }
  ] },
  { id: 'skills', label: '技能', items: [
    { id: 's1', command: '/ppt', title: '生成演示文稿', description: '按主题生成 PPT', kind: 'skill' },
    { id: 's2', command: '/review-skill', title: '代码审查', description: '逐行检查改动', kind: 'skill' }
  ] },
  { id: 'mcp', label: '连接', items: [
    { id: 'm1', command: '/notes', title: 'notes', description: '读取笔记', kind: 'mcp', serverId: 'notes', prompt: 'notes' }
  ] }
];

test('模糊过滤：前缀、包含、中文标题与分组顺序', () => {
  const filtered = filterCommandGroups(groups, 'review');
  assert.deepEqual(filtered.map(group => group.id), ['builtin', 'skills']);
  assert.deepEqual(filtered[0].items.map(item => item.command), ['/review']);
  assert.deepEqual(filtered[1].items.map(item => item.command), ['/review-skill']);
  const chinese = filterCommandGroups(groups, '演示');
  assert.equal(chinese.length, 1);
  assert.equal(chinese[0].items[0].command, '/ppt');
  assert.equal(commandScore(groups[0].items[0], 'new'), 0);
  assert.equal(commandScore(groups[0].items[0], 'b'), Number.POSITIVE_INFINITY);
});

test('按命令名精确查找，忽略大小写与首斜杠', () => {
  assert.equal(findCommand(groups, 'ppt')?.id, 's1');
  assert.equal(findCommand(groups, '/PPT')?.id, 's1');
  assert.equal(findCommand(groups, 'missing'), null);
});

test('最近使用置顶且去重', () => {
  const recent = withRecentGroup(groups, ['/notes', '/ppt', '/ppt']);
  assert.equal(recent[0].id, 'recent');
  assert.deepEqual(recent[0].items.map(item => item.command), ['/notes', '/ppt']);
  assert.equal(withRecentGroup(groups, []).length, groups.length);
});

test('技能与连接提示生成发送元数据', () => {
  const skill = invocationOf(groups[1].items[0], '十页');
  assert.deepEqual(skill, { kind: 'skill', name: 'ppt', args: '十页' });
  const mcp = invocationOf(groups[2].items[0], '今天');
  assert.equal(mcp?.kind, 'mcp');
  assert.equal(mcp?.serverId, 'notes');
  assert.equal(mcp?.prompt, 'notes');
  assert.equal(invocationOf(groups[0].items[0]), null);
});

test('最近使用按设备保存，最多 8 条', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  for (let index = 0; index < 10; index += 1) rememberRecentCommand(storage, `/c${index}`);
  const rows = readRecentCommands(storage);
  assert.equal(rows.length, 8);
  assert.equal(rows[0], '/c9');
  rememberRecentCommand(storage, '/c5');
  assert.equal(readRecentCommands(storage)[0], '/c5');
  assert.equal(new Set(readRecentCommands(storage)).size, 8);
});
