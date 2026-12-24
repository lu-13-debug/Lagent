import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createSkillService } from './work/skills/service.js';
import { createPluginService } from './work/skills/plugins.js';
import { createApp } from './app.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fakeSpawn(calls, respond) {
  return (binary, args, options = {}) => {
    calls.push({ binary, args: [...args], env: options.env || {} });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    queueMicrotask(() => {
      const result = respond(args, options, calls.length) || {};
      if (result.error) { child.emit('error', result.error); return; }
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout));
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr));
      child.emit('close', result.code ?? 0, null);
    });
    return child;
  };
}

function skillFixture(root, { commit = '111111111111', body = '第一版技能正文' } = {}) {
  const state = { commit, body, version: 1, online: true };
  const calls = [];
  const spawnImpl = fakeSpawn(calls, args => {
    if (args[0] === 'clone') {
      if (!state.online) return { code: 128, stderr: 'fatal: unable to access: Connection reset by peer' };
      const dest = args.at(-1);
      const dir = join(dest, 'skills', 'docx');
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dest, '.git'), { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: docx\ndescription: Word 文档处理\n---\n\n${state.body}\n`);
      writeFileSync(join(dir, 'scripts', 'build.py'), `# version ${state.version}\n`);
      return { stdout: '' };
    }
    if (args.includes('rev-parse')) return { stdout: `${state.commit}\n` };
    return { stdout: '' };
  });
  return { state, calls, spawnImpl };
}

test('新用户首次使用：官方技能可安装到新 home、启用读取、更新并卸载', async () => {
  const root = createTempDir('lagent-fresh-skill-');
  const home = join(root, 'home');
  const projectPath = join(root, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(projectPath, { recursive: true });
  const db = new Store(join(root, 'data'));
  try {
    const git = skillFixture(root);
    const projects = { getProject: id => (id === 'p1' ? { id: 'p1', name: 'Demo', path: projectPath } : null) };
    const service = createSkillService(db, {
      projects, home,
      now: () => '2026-12-19T10:00:00.000Z',
      sourceOptions: { spawnImpl: git.spawnImpl, attempts: 1, retryDelayMs: 0 },
    });
    assert.equal(service.list().length, 0);
    assert.ok(service.catalog().some(entry => entry.id === 'docx'));

    const preview = await service.preview({ catalogId: 'docx' });
    assert.equal(preview.name, 'docx');
    assert.equal(preview.catalog, true);
    assert.match(preview.description, /\.docx/);
    assert.ok(preview.files.some(file => file.path === 'scripts/build.py'));
    assert.ok(preview.token);
    const installed = service.install({ token: preview.token, scope: 'global', digest: preview.digest, confirmed: true });
    assert.equal(installed.skill.name, 'docx');
    assert.equal(installed.skill.scope, 'global');
    const globalTarget = join(home, '.claude', 'skills', 'docx');
    assert.equal(existsSync(join(globalTarget, 'SKILL.md')), true);
    assert.match(readFileSync(join(globalTarget, 'scripts', 'build.py'), 'utf8'), /version 1/);
    assert.equal(service.list().length, 1);
    assert.deepEqual(service.enabledForProject('p1').map(skill => skill.name), ['docx']);
    assert.match(service.read('p1', 'docx').content, /第一版技能正文/);

    service.disable(installed.skill.id);
    assert.deepEqual(service.enabledForProject('p1'), []);
    service.enable(installed.skill.id);
    assert.deepEqual(service.enabledForProject('p1').map(skill => skill.name), ['docx']);

    git.state.commit = '222222222222';
    git.state.body = '第二版技能正文';
    git.state.version = 2;
    const updated = await service.update(installed.skill.id);
    assert.equal(updated.skill.source.commit, '222222222222');
    assert.match(readFileSync(join(globalTarget, 'scripts', 'build.py'), 'utf8'), /version 2/);
    assert.match(updated.skill.description, /\.docx/);
    assert.ok(updated.backup && existsSync(updated.backup));

    const removed = service.remove(installed.skill.id);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(globalTarget), false);
    assert.ok(removed.backup && existsSync(join(removed.backup, 'SKILL.md')));
    assert.equal(service.list().length, 0);
    assert.deepEqual(service.enabledForProject('p1'), []);

    const projectPreview = await service.preview({ catalogId: 'docx' });
    const projectInstalled = service.install({ token: projectPreview.token, scope: 'project', projectId: 'p1', digest: projectPreview.digest, confirmed: true });
    const projectTarget = join(projectPath, '.claude', 'skills', 'docx');
    assert.equal(existsSync(join(projectTarget, 'SKILL.md')), true);
    assert.deepEqual(service.enabledForProject('p1').map(skill => skill.name), ['docx']);
    service.remove(projectInstalled.skill.id);
    assert.equal(existsSync(projectTarget), false);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('新用户首次使用：插件按用户 home 隔离，可安装/停用/启用/更新/卸载，CLI 缺失时明确降级', async () => {
  const root = createTempDir('lagent-fresh-plugin-');
  const home = join(root, 'home');
  const bin = join(root, 'bin', 'claude.exe');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(bin, '');
  try {
    const state = {
      installed: [],
      catalog: [{ pluginId: 'demo@market', name: 'demo', description: 'Demo plugin', marketplaceName: 'market', installCount: 3 }],
      marketplaces: [{ name: 'market', repo: 'owner/market' }],
    };
    const calls = [];
    const spawnImpl = fakeSpawn(calls, args => {
      const joined = args.join(' ');
      if (joined === 'plugin list --json') return { stdout: JSON.stringify(state.installed) };
      if (joined === 'plugin list --json --available') return { stdout: JSON.stringify(state.catalog) };
      if (joined === 'plugin marketplace list --json') return { stdout: JSON.stringify(state.marketplaces) };
      if (args[0] === 'plugin' && args[1] === 'install') {
        const target = String(args[2] || '');
        const [name, marketplaceName] = target.split('@');
        const plugin = { pluginId: target, name, marketplaceName, description: 'Demo plugin' };
        state.installed = state.installed.filter(item => item.pluginId !== target).concat(plugin);
        return { stdout: JSON.stringify(plugin) };
      }
      if (args[0] === 'plugin' && args[1] === 'uninstall') {
        state.installed = state.installed.filter(item => item.pluginId !== args[2] && item.name !== args[2]);
        return { stdout: JSON.stringify({ id: args[2] }) };
      }
      if (args[0] === 'plugin' && ['enable', 'disable', 'update'].includes(args[1])) {
        return { stdout: JSON.stringify({ id: args[2], action: args[1] }) };
      }
      if (args[0] === 'plugin' && args[1] === 'details') return { stdout: '插件详情文本' };
      return { stdout: '' };
    });
    const env = { ...process.env, LAGENT_CLAUDE_CLI: bin };
    const service = createPluginService({ environment: env, home, spawnImpl, now: () => 1000 });
    assert.equal(service.available(), true);
    const listed = await service.list({ refresh: true });
    assert.equal(listed.available, true);
    assert.equal(listed.catalog[0].name, 'demo');
    assert.equal(listed.marketplaces[0].name, 'market');
    assert.ok(calls.length >= 3);
    for (const call of calls) {
      assert.equal(call.env.HOME, home);
      assert.equal(call.env.USERPROFILE, home);
      assert.equal(call.env.LAGENT_CLAUDE_CLI, bin);
    }

    const installed = await service.install('demo', { marketplace: 'market', scope: 'user' });
    assert.equal(installed.plugin.pluginId, 'demo@market');
    const installCall = calls.find(call => call.args[1] === 'install');
    assert.deepEqual(installCall.args, ['plugin', 'install', 'demo@market', '--scope', 'user', '--json', '-y']);
    assert.equal((await service.list({ refresh: true })).installed.length, 1);

    await service.disable('demo');
    assert.ok(calls.some(call => call.args.join(' ') === 'plugin disable demo --json --scope user'));
    await service.enable('demo');
    assert.ok(calls.some(call => call.args.join(' ') === 'plugin enable demo --json --scope user'));
    await service.update('demo');
    assert.ok(calls.some(call => call.args.join(' ') === 'plugin update demo --json'));
    assert.match((await service.details('demo')).text, /插件详情/);

    const removed = await service.uninstall('demo');
    assert.equal(removed.ok, true);
    assert.equal((await service.list({ refresh: true })).installed.length, 0);

    const missing = createPluginService({ environment: { PATH: '', LAGENT_CLAUDE_CLI: '' }, home });
    assert.equal(missing.available(), false);
    const unavailable = await missing.list({ refresh: true });
    assert.equal(unavailable.available, false);
    assert.match(unavailable.reason, /Claude Code CLI/);
  } finally {
    removeTempDir(root);
  }
});

test('工作引擎构造的插件服务把账号 home 传给真实插件子进程环境', async () => {
  const root = createTempDir('lagent-fresh-engine-plugin-');
  const home = join(root, 'account-home');
  const store = new Store(join(root, 'data'));
  mkdirSync(home, { recursive: true });
  const probe = join(root, 'probe.cjs');
  const record = join(root, 'probe.jsonl');
  writeFileSync(probe, "require('node:fs').appendFileSync(process.env.LAGENT_PLUGIN_ENV_PROBE, JSON.stringify({ home: process.env.HOME, userprofile: process.env.USERPROFILE }) + '\\n'); process.exit(0);\n");
  try {
    const env = {
      ...process.env,
      LAGENT_CLAUDE_CLI: process.execPath,
      LAGENT_PLUGIN_ENV_PROBE: record,
      NODE_OPTIONS: `--require=${probe.replace(/\\/g, '/')}`,
    };
    const engine = createWorkEngine(store, createExecutorRegistry([{ id: 'dummy', name: 'Dummy', kind: 'cli', available: false, capabilities: ['cli'] }]), () => {}, { env, home });
    const listed = await engine.listPlugins({ refresh: true });
    assert.equal(listed.available, true);
    const seen = readFileSync(record, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.ok(seen.length >= 3, `期望插件 CLI 至少被调用 3 次，实际 ${seen.length} 次`);
    for (const item of seen) {
      assert.equal(item.home, home);
      assert.equal(item.userprofile, home);
    }
  } finally {
    store.close();
    removeTempDir(root);
  }
});

test('新用户下载后 HTTP 路由：技能发现、安装到新 home、列出并卸载', async t => {
  const root = createTempDir('lagent-fresh-http-');
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  const projectPath = join(root, 'project');
  const sourcePath = join(root, 'source');
  mkdirSync(home, { recursive: true });
  mkdirSync(projectPath, { recursive: true });
  mkdirSync(sourcePath, { recursive: true });
  writeFileSync(join(sourcePath, 'SKILL.md'), '---\nname: fresh-skill\ndescription: 新用户技能\n---\n\n# Fresh\n');
  process.env.LAGENT_SKILL_ALLOW_LOCAL = '1';
  const app = createApp({
    dataDir, home, workEnabled: true, serveStatic: false,
    marketDir: join(root, 'market'), pluginMarketUrl: '',
  });
  const server = await new Promise(resolve => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.close();
    delete process.env.LAGENT_SKILL_ALLOW_LOCAL;
    removeTempDir(root);
  });
  const call = async (route, { method = 'GET', body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };
  const preview = await call('/api/work/skills/preview', { method: 'POST', body: { source: { localPath: sourcePath } } });
  assert.equal(preview.status, 200, preview.data?.error);
  assert.equal(preview.data.name, 'fresh-skill');
  const installed = await call('/api/work/skills/install', {
    method: 'POST',
    body: { token: preview.data.token, scope: 'global', digest: preview.data.digest, confirmed: true },
  });
  assert.equal(installed.status, 200, installed.data?.error);
  assert.equal(installed.data.skill.scope, 'global');
  assert.equal(existsSync(join(home, '.claude', 'skills', 'fresh-skill', 'SKILL.md')), true);
  const again = await call('/api/work/skills/preview', { method: 'POST', body: { source: { localPath: sourcePath } } });
  assert.equal(again.status, 200, again.data?.error);
  const duplicate = await call('/api/work/skills/install', {
    method: 'POST',
    body: { token: again.data.token, scope: 'global', digest: again.data.digest, confirmed: true },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.code, 'skill_exists');
  assert.equal(duplicate.data.conflict?.name, 'fresh-skill');
  assert.equal(duplicate.data.conflict?.scope, 'global');
  const listed = await call('/api/work/skills');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.skills.map(skill => skill.name), ['fresh-skill']);
  assert.ok(readdirSync(home).includes('.claude'));
  const removed = await call(`/api/work/skills/${encodeURIComponent(installed.data.skill.id)}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, removed.data?.error);
  assert.equal(removed.data.removed, true);
  assert.equal((await call('/api/work/skills')).data.skills.length, 0);
});
