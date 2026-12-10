import test from 'node:test';
import assert from 'node:assert/strict';

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createRunEventLog } from './work/run-events.js';
import { createMemoryNotes } from './work/memory-notes.js';
import { createMemoryCapture } from './work/memory-capture.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { captureV2 = false } = {}) {
  const dir = createTempDir('lagent-memory-capture-');
  const store = new Store(dir);
  const notes = createMemoryNotes(store, {
    ownerId: 'local',
    masterEnabled: true,
    now: () => '2026-12-07T10:00:00.000Z'
  });
  notes.saveSettings('p1', { enabled: true });
  const events = createRunEventLog(store, { ownerId: 'local' });
  const logs = [];
  const capture = createMemoryCapture({ store, memoryNotes: notes, captureV2, log: entry => logs.push(entry) });
  t.after(() => {
    events.close();
    store.close();
    removeTempDir(dir);
  });
  return { store, notes, events, capture, logs };
}

function seeTwoEvents(events) {
  events.record({ id: 'e1', type: 'ticket', ticketId: 'tk1', payload: { id: 'tk1', conversationId: 't1', status: 'working' } });
  events.record({ id: 'e2', type: 'run', ticketId: 'tk1', runId: 'r1', payload: { conversationId: 't1', status: 'failed' } });
}

function seeActivity(events, activity, ticketId = 'tk1') {
  events.record({ id: `${ticketId}-activity`, type: 'activity', ticketId, payload: { activity, conversationId: 't1' } });
}

const runInput = (overrides = {}) => ({
  project: { id: 'p1', name: 'Lagent' },
  ticket: { id: 'tk1', title: '修复登录接口', runId: 'r1' },
  status: 'failed',
  summary: '命令超时，重新跑也没用',
  files: ['server/auth.js'],
  executorId: 'codex',
  projectChatId: 'c1',
  ...overrides
});

test('run finalize 后异步写 candidate，带规则、证据与陷阱', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput());
  assert.equal(notes.list('p1').length, 0, '抽取应异步执行，不阻塞 finalize');
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.status, 'candidate');
  assert.equal(note.kind, 'trap');
  assert.equal(note.provenanceRunId, 'r1');
  assert.equal(note.provenanceThreadId, 't1');
  assert.equal(note.provenanceEventFrom, 1);
  assert.equal(note.provenanceEventTo, 2);
  assert.match(note.body, /^规则：/);
  assert.match(note.body, /证据：run r1，event 1-2/);
  assert.match(note.body, /陷阱：/);
  assert.match(note.body, /超时/);
});

test('没有 event 段就不入库', async t => {
  const { notes, capture } = fixture(t);
  capture.afterRun(runInput({ ticket: { id: 'tk-missing', title: '没有事件' } }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0);
});

test('成功且有改动时写 rule；无关键改动不写', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({ status: 'completed', summary: '已修复并跑过测试，注意先构建 dist。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.equal(note.kind, 'rule');
  assert.match(note.body, /陷阱：.*注意先构建 dist/);

  capture.afterRun(runInput({ ticket: { id: 'tk1', title: '随便问问', runId: 'r1' }, status: 'completed', summary: '', files: [] }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 1);
});

test('项目未启用时抽取 no-op', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({ project: { id: 'p-off', name: '未启用' } }));
  await capture.flush();
  assert.equal(notes.list('p-off').length, 0);
});

test('密钥与瞬时状态在候选阶段被丢弃，日志不含正文', async t => {
  const { notes, events, capture, logs } = fixture(t);
  seeTwoEvents(events);
  const secret = `sk-${'b'.repeat(24)}`;
  capture.afterRun(runInput({ summary: `已经改好，使用 ${secret} 调用接口` }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0);
  assert.equal(JSON.stringify(logs).includes(secret), false);
  assert.equal(JSON.stringify(logs).includes('修复登录接口'), false);
});

test('真实捕获路径折叠换行后仍能过滤瞬时状态', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({
    status: 'completed',
    summary: '已修复。cwd=/tmp/work pid=123 余额：42.5 当前页面：checkout',
    files: ['src/auth.ts']
  }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0, '折叠成一行后也不应写入瞬时状态');

  capture.afterRun(runInput({ summary: '统一余额口径，避免展示不一致。', files: ['src/auth.ts'] }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 1);
});

test('V2 开关关闭时通用标题照旧入库（行为不变）', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({
    ticket: { id: 'tk1', title: '执行任务第 1 部分', runId: 'r1' },
    status: 'completed',
    summary: '新建了说明页，更新了索引。'
  }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 1);
  assert.equal(notes.list('p1')[0].title, '执行任务第 1 部分');
});

function v2Events(events, ticketId, threadId = 't1') {
  events.record({ id: `${ticketId}-1`, type: 'ticket', ticketId, payload: { id: ticketId, conversationId: threadId, status: 'working' } });
  events.record({ id: `${ticketId}-2`, type: 'run', ticketId, runId: `run-${ticketId}`, payload: { conversationId: threadId, status: 'completed' } });
}

test('V2 阶段过滤：coordination / synthesis 不落候选，失败工单照常记', async t => {
  const { notes, events, capture } = fixture(t, { captureV2: true });
  v2Events(events, 'tk-c');
  v2Events(events, 'tk-s');
  v2Events(events, 'tk-a');
  v2Events(events, 'tk-f');
  capture.afterRun(runInput({ ticket: { id: 'tk-c', title: '理解并拆解', role: 'coordination' }, status: 'completed', summary: '决定先拆成三步。' }));
  capture.afterRun(runInput({ ticket: { id: 'tk-s', title: '汇总结果与下一步', role: 'synthesis' }, status: 'completed', summary: '结论是先做注入。' }));
  capture.afterRun(runInput({ ticket: { id: 'tk-a', title: '实现注入上限', role: 'answer' }, status: 'completed', summary: '注入块超过 8 KB 会被截断，原因是编译期只取前 6 条。' }));
  capture.afterRun(runInput({ ticket: { id: 'tk-f', title: '汇总结果与下一步', role: 'synthesis' }, status: 'failed', summary: '超过回合上限，必须先拆小任务。' }));
  await capture.flush();
  const titles = notes.list('p1').map(note => note.title);
  assert.deepEqual(titles.sort(), ['实现注入上限', '超过回合上限，必须先拆小任务'].sort());
});

test('V2 标题与流水过滤，trap 通用标题从正文重命名', async t => {
  const { notes, events, capture } = fixture(t, { captureV2: true });
  for (const id of ['tk-1', 'tk-2', 'tk-3', 'tk-4']) v2Events(events, id);
  // 通用标题 + 变更流水：丢弃。
  capture.afterRun(runInput({ ticket: { id: 'tk-1', title: '执行任务第 1 部分' }, status: 'completed', summary: '新建了页面，更新了索引，已核验双链。' }));
  // 通用标题 + 有结论：保留并重命名。
  capture.afterRun(runInput({ ticket: { id: 'tk-2', title: '执行任务第 1 部分' }, status: 'completed', summary: '单步超过 8 步会触发 error_max_turns，原因是回合上限固定。' }));
  // 非通用标题 + 纯流水：丢弃。
  capture.afterRun(runInput({ ticket: { id: 'tk-3', title: '调整登录页' }, status: 'completed', summary: '新建了组件，更新了样式，落盘完毕。' }));
  // 失败 + 通用标题：保留并改名。
  capture.afterRun(runInput({ ticket: { id: 'tk-4', title: '执行任务第 1 部分' }, status: 'failed', summary: '命令超时，需要先拆小任务再重跑。' }));
  await capture.flush();
  const titles = notes.list('p1').map(note => note.title);
  assert.equal(titles.includes('调整登录页'), false);
  assert.equal(titles.filter(title => title === '执行任务第 1 部分').length, 0);
  assert.ok(titles.some(title => title.startsWith('单步超过 8 步')));
  assert.ok(titles.some(title => title.startsWith('命令超时')));
  assert.equal(titles.length, 2);
});

test('V2 归属：同一一级目录才写目录，混合目录退到项目名', async t => {
  const { notes, events, capture } = fixture(t, { captureV2: true });
  v2Events(events, 'tk-1');
  v2Events(events, 'tk-2');
  capture.afterRun(runInput({
    ticket: { id: 'tk-1', title: '调整注入编译' },
    status: 'completed',
    summary: '注入块按字节截断，原因是多行拼接后超限。',
    files: ['server/work/inject.js', 'server/work/memory-notes.js']
  }));
  capture.afterRun(runInput({
    ticket: { id: 'tk-2', title: '补记忆文档' },
    status: 'completed',
    summary: '文档里写清开关顺序，避免误开。',
    files: ['docs/memory-layers.md', 'server/work/routes.js']
  }));
  await capture.flush();
  const rows = notes.list('p1');
  const single = rows.find(note => note.title === '调整注入编译');
  const mixed = rows.find(note => note.title === '补记忆文档');
  assert.match(single.body, /在 server 做「调整注入编译」/);
  assert.match(mixed.body, /在 Lagent 做「补记忆文档」/);
});

test('V2 每会话最多 2 条候选，trap 独占名额', async t => {
  const { notes, events, capture } = fixture(t, { captureV2: true });
  v2Events(events, 'tk-1');
  v2Events(events, 'tk-2');
  v2Events(events, 'tk-trap');
  v2Events(events, 'tk-3');
  capture.afterRun(runInput({ ticket: { id: 'tk-1', title: '统一时间格式' }, status: 'completed', summary: '时间统一存 ISO，原因是跨时区比较会错。' }));
  capture.afterRun(runInput({ ticket: { id: 'tk-2', title: '统一错误码' }, status: 'completed', summary: '错误码统一用大写常量，避免前端分支漏判。' }));
  capture.afterRun(runInput({ ticket: { id: 'tk-3', title: '补测试' }, status: 'completed', summary: '补了状态转换用例，边界条件是空列表。' }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 2);

  capture.afterRun(runInput({ ticket: { id: 'tk-trap', title: '跑回归' }, status: 'failed', summary: '并发写同一文件会互相覆盖，必须先串行。' }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 3);
  assert.equal(notes.list('p1').filter(note => note.kind === 'trap').length, 1);
});

test('run 只消费 MCP 输出时，候选笔记标记来源为 external', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  seeActivity(events, [
    { kind: 'tool', text: 'mcp__docs__read_page' },
    { kind: 'observation', text: 'mcp__docs__read_page 完成' },
  ]);
  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档说接口改用 v2，原因是旧地址已下线。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('run 同时消费 MCP 输出与本地内容时，候选笔记标记来源为 mixed', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  seeActivity(events, [
    { kind: 'tool', text: 'mcp__docs__read_page' },
    { kind: 'tool', text: '读取文件 server/auth.js' },
  ]);
  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档与本地代码不一致，必须按本地的约定改。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'mixed');
});

test('run 没有消费外部输出时，候选笔记标记来源为 internal', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  seeActivity(events, [{ kind: 'tool', text: '读取文件 server/auth.js' }]);
  capture.afterRun(runInput({ status: 'failed', files: [], summary: '本地测试超时，必须先拆小范围。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'internal');
});

test('MCP 调用较早时不会被后续事件挤出识别窗口', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  seeActivity(events, [{ kind: 'tool', text: 'mcp__docs__read_page' }]);
  for (let index = 0; index < 15; index += 1) {
    events.record({ id: `filler-${index}`, type: 'ticket', ticketId: 'tk1', payload: { conversationId: 't1', status: 'working' } });
  }
  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档说接口改用 v2，原因是旧地址已下线。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('浏览器执行器读取网页时，候选笔记标记来源为 external', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({
    executorId: 'browser',
    status: 'completed',
    files: [],
    summary: '页面公告说入口改为 /v2，原因是旧入口下线。'
  }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('活动超过 32KB 被截断后，仍能识别 MCP 调用', async t => {
  const { notes, events, capture, store } = fixture(t);
  seeTwoEvents(events);
  const filler = Array.from({ length: 300 }, (_, index) => ({ kind: 'tool', text: `读取文件 src/f${index}.js ${'x'.repeat(180)}` }));
  seeActivity(events, [...filler, { kind: 'tool', text: 'mcp__docs__read_page' }]);
  const [row] = store.db.prepare("SELECT body FROM entities WHERE kind='run-event' AND json_extract(body,'$.type')='activity'").all();
  const stored = JSON.parse(row.body);
  assert.equal(stored.truncated, true, '活动应被截断');
  assert.equal(stored.payload.containsMcp, true, '截断预览之外也要留下 MCP 标记');
  assert.equal(String(stored.payload.preview).includes('mcp__docs__read_page'), false, '预览本身已看不到 MCP 工具名');

  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档说接口改用 v2，原因是旧地址已下线。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('超长的 Codex MCP 活动被截断后同样留下外部标记', async t => {
  const { notes, events, capture, store } = fixture(t);
  seeTwoEvents(events);
  const filler = Array.from({ length: 300 }, (_, index) => ({ kind: 'tool', text: `读取文件 src/f${index}.js ${'x'.repeat(180)}` }));
  seeActivity(events, [...filler, { kind: 'tool', text: 'MCP 工具 docs.read_page' }]);
  const [row] = store.db.prepare("SELECT body FROM entities WHERE kind='run-event' AND json_extract(body,'$.type')='activity'").all();
  const stored = JSON.parse(row.body);
  assert.equal(stored.truncated, true);
  assert.equal(stored.payload.containsMcp, true, 'Codex 的「MCP 工具」也要进入截断标记');
  assert.equal(String(stored.payload.preview).includes('MCP 工具'), false);

  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档说接口改用 v2，原因是旧地址已下线。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('CLI 网络访问启发式：URL、远端主机、git 与包管理器标记 external，回环与本地动作不算', async t => {
  const cases = [
    { text: 'Bash · curl https://api.example.com/v1/items', expect: 'external' },
    { text: 'wget https://example.com/data.zip -O data.zip', expect: 'external' },
    { text: 'curl http://127.0.0.1:3000/health', expect: 'internal' },
    { text: 'curl http://localhost:8080/api', expect: 'internal' },
    { text: 'curl http://[::1]:8080/api', expect: 'internal' },
    { text: 'echo curl https://example.com', expect: 'internal' },
    { text: 'curl 太慢，改用 fetch', expect: 'internal' },
    { text: 'sudo curl https://example.com/install.sh', expect: 'external' },
    { text: 'env RESULT=1 curl https://example.com/api', expect: 'external' },
    { text: 'time curl https://example.com/api', expect: 'external' },
    { text: 'command curl https://example.com/api', expect: 'external' },
    { text: 'nohup curl https://example.com/api', expect: 'external' },
    { text: 'xargs curl https://example.com/api', expect: 'external' },
    { text: 'ssh deploy@example.com', expect: 'external' },
    { text: 'ssh deploy@localhost', expect: 'internal' },
    { text: 'scp build.tar.gz deploy@example.com:/srv/app/', expect: 'external' },
    { text: 'rsync -a ./dist ./dist.bak', expect: 'internal' },
    { text: 'rsync -a ./dist deploy@example.com:/srv/app/', expect: 'external' },
    { text: 'nc -z localhost 5432', expect: 'internal' },
    { text: 'nc -z 127.0.0.1 5432', expect: 'internal' },
    { text: 'telnet example.com 23', expect: 'external' },
    { text: 'git fetch origin', expect: 'external' },
    { text: 'git pull', expect: 'external' },
    { text: 'git clone https://github.com/lu-13-debug/Lagent.git', expect: 'external' },
    { text: 'git clone git@github.com:lu-13-debug/Lagent.git', expect: 'external' },
    { text: 'git clone /local/repo', expect: 'internal' },
    { text: 'git clone ../repo', expect: 'internal' },
    { text: 'git clone file:///tmp/repo', expect: 'internal' },
    { text: 'git -C repo fetch origin', expect: 'external' },
    { text: 'git status', expect: 'internal' },
    { text: 'npm install lodash', expect: 'external' },
    { text: 'npm install --offline lodash', expect: 'internal' },
    { text: 'npm test', expect: 'internal' },
    { text: 'npm run build', expect: 'internal' },
    { text: 'pnpm add react', expect: 'external' },
    { text: 'yarn install', expect: 'external' },
    { text: 'pip install requests', expect: 'external' },
    { text: 'pip3 --index-url https://pypi.org/simple install requests', expect: 'external' },
    { text: 'uv pip install httpx', expect: 'external' },
    { text: 'cargo install ripgrep', expect: 'external' },
    { text: 'go get example.com/pkg', expect: 'external' },
    { text: 'dotnet add package Newtonsoft.Json', expect: 'external' },
    { text: 'docker pull nginx', expect: 'external' },
    { text: 'docker ps', expect: 'internal' },
    { text: 'apt-get install -y nginx', expect: 'external' },
    { text: 'brew install jq', expect: 'external' },
    { text: 'winget install Git.Git', expect: 'external' },
    { text: 'choco install jq', expect: 'external' },
    { text: 'mysql -h localhost -u root', expect: 'internal' },
    { text: 'echo ssh deploy@example.com', expect: 'internal' },
  ];
  for (const [index, item] of cases.entries()) {
    const ticketId = `tk-net-${index}`;
    const { notes, events, capture } = fixture(t);
    v2Events(events, ticketId);
    seeActivity(events, [{ kind: 'tool', text: item.text }], ticketId);
    capture.afterRun(runInput({ ticket: { id: ticketId, title: '访问接口', runId: `run-${ticketId}` }, status: 'failed', files: [], summary: '命令失败，必须先确认网络出口。' }));
    await capture.flush();
    const [note] = notes.list('p1');
    assert.ok(note, item.text);
    assert.equal(note.sourceTrust, item.expect, item.text);
  }
});

test('Codex 的「MCP 工具 server.tool」活动也算外部内容', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  seeActivity(events, [{ kind: 'tool', text: 'MCP 工具 docs.read_page' }]);
  capture.afterRun(runInput({ status: 'failed', files: [], summary: '外部文档说接口改用 v2，原因是旧地址已下线。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.sourceTrust, 'external');
});

test('未设置 LAGENT_MEMORY_CAPTURE_V2 时默认关闭 V2 抽取', t => {
  const previous = process.env.LAGENT_MEMORY_CAPTURE_V2;
  delete process.env.LAGENT_MEMORY_CAPTURE_V2;
  const dir = createTempDir('lagent-memory-capture-default-');
  const store = new Store(dir);
  const capture = createMemoryCapture({ store });
  t.after(() => {
    store.close();
    removeTempDir(dir);
    if (previous === undefined) delete process.env.LAGENT_MEMORY_CAPTURE_V2;
    else process.env.LAGENT_MEMORY_CAPTURE_V2 = previous;
  });
  assert.equal(capture.v2, false);
});
