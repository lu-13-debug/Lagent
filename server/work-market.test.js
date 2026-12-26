import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { Store } from './store.js';
import { createApp } from './app.js';
import { buildPackageFromDirectory, inspectPackage } from './work/market/package.js';
import { normalizeManifest } from './work/market/manifest.js';
import { createMarketService } from './work/market/service.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function writeSkill(dir, description = '演示技能') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: demo\ndescription: ${description}\n---\n\n# Demo\n\n按步骤执行。\n`);
}

function fixture() {
  const root = createTempDir('lagent-market-');
  const home = join(root, 'home');
  const projectPath = join(root, 'project');
  const source = join(root, 'source');
  const marketDir = join(root, 'market');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(projectPath, '.claude'), { recursive: true });
  mkdirSync(join(source, 'skills', 'demo'), { recursive: true });
  mkdirSync(join(source, 'commands'), { recursive: true });
  writeFileSync(join(source, 'lagent-plugin.json'), JSON.stringify({
    schema: 1,
    name: 'demo-pack',
    version: '1.0.0',
    displayName: '演示插件包',
    description: '演示技能、命令与 MCP',
    author: 'lagent',
    license: 'MIT',
    components: {
      skills: [{ name: 'demo', description: '演示技能', path: 'skills/demo' }],
      commands: [{ name: 'demo-command', description: '演示命令', file: 'commands/demo.md' }],
      mcp: [{ name: 'demo-mcp', command: 'npx', args: ['-y', 'demo-mcp'], envKeys: ['DEMO_KEY'] }],
    },
  }, null, 2));
  writeSkill(join(source, 'skills', 'demo'));
  writeFileSync(join(source, 'commands', 'demo.md'), '请先检查项目，再给出结论。\n');
  const db = new Store(join(root, 'data'));
  const projects = { getProject: id => (id === 'p1' ? { id: 'p1', name: 'Demo', path: projectPath } : null) };
  const service = createMarketService({ db, projects, store: db, home, marketDir, now: () => '2026-12-02T00:00:00.000Z', remoteUrl: '' });
  return { root, home, projectPath, source, marketDir, db, service };
}

async function publishPackage(service, source, overrides = {}) {
  if (Object.keys(overrides).length) {
    const file = join(source, 'lagent-plugin.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...manifest, ...overrides }, null, 2));
  }
  const built = await buildPackageFromDirectory(source);
  await service.publish(built.buffer, { changelog: overrides.version ? `升级到 ${overrides.version}` : '' });
  return built;
}

test('清单拒绝非法名称、路径穿越与不允许的 MCP 命令', () => {
  const base = { schema: 1, name: 'demo-pack', version: '1.0.0', license: 'MIT' };
  assert.throws(() => normalizeManifest({ ...base, name: 'Demo Pack' }), /插件名/);
  assert.throws(() => normalizeManifest({ ...base, version: 'v1' }), /SemVer/);
  assert.throws(() => normalizeManifest({ ...base, license: '' }), /license/);
  assert.throws(() => normalizeManifest({ ...base, components: { skills: [{ name: 'x', path: '../secret' }] } }), /上级目录/);
  assert.throws(() => normalizeManifest({ ...base, components: { mcp: [{ name: 'x', command: 'bash', args: [] }] } }), /不允许的命令/);
});

test('打包是确定性的，并能拒绝穿越路径的 zip', async () => {
  const { root, source, db } = fixture();
  try {
    const first = await buildPackageFromDirectory(source);
    const second = await buildPackageFromDirectory(source);
    assert.equal(first.digest, second.digest);
    assert.ok(first.files.some(file => file.path === 'skills/demo/SKILL.md'));

    const zip = new JSZip();
    zip.file('.env', 'SECRET=1');
    zip.file('lagent-plugin.json', JSON.stringify({ schema: 1, name: 'bad-pack', version: '1.0.0', license: 'MIT' }));
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });
    await assert.rejects(() => inspectPackage(buffer), /不允许的文件/);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('发布后可浏览、安装到项目、读取技能与命令、卸载', async () => {
  const { root, projectPath, source, db, service } = fixture();
  try {
    const built = await publishPackage(service, source);
    const catalog = await service.catalog({});
    assert.equal(catalog.source, 'local');
    assert.equal(catalog.plugins.length, 1);
    assert.equal(catalog.plugins[0].latest, '1.0.0');
    assert.equal(catalog.plugins[0].versions[0].digest, built.digest);

    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    assert.equal(installed.plugin.version, '1.0.0');
    assert.equal(installed.plugin.scope, 'project');
    assert.equal(existsSync(join(projectPath, '.lagent', 'plugins', 'demo-pack', 'lagent-plugin.json')), true);
    assert.equal(existsSync(join(projectPath, '.claude', 'skills', 'demo', 'SKILL.md')), true);
    assert.deepEqual(service.enabledSkillsForProject('p1').map(skill => skill.name), ['demo']);
    assert.match(service.readSkill('p1', 'demo').content, /演示技能/);
    assert.deepEqual(service.commands('p1').map(command => command.name), ['demo-command']);
    assert.equal(service.commands('p1')[0].body.includes('检查项目'), true);

    const mcpRows = db.config('mcp-servers-v1:local');
    assert.equal(mcpRows.length, 1);
    assert.equal(mcpRows[0].pluginId, installed.plugin.id);
    assert.equal(mcpRows[0].enabled, false, 'MCP 连接器默认停用');
    assert.equal(service.listInstalled()[0].components.mcp[0].enabled, false);

    service.setMcpEnabled(installed.plugin.id, true);
    assert.equal(db.config('mcp-servers-v1:local')[0].enabled, true);

    service.setEnabled(installed.plugin.id, false);
    assert.deepEqual(service.enabledSkillsForProject('p1'), []);
    assert.equal(db.config('mcp-servers-v1:local')[0].enabled, false);

    service.setEnabled(installed.plugin.id, true);
    const removed = service.remove(installed.plugin.id);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(join(projectPath, '.lagent', 'plugins', 'demo-pack')), false);
    assert.equal(existsSync(join(projectPath, '.claude', 'skills', 'demo')), false);
    assert.equal(db.config('mcp-servers-v1:local').length, 0);
    assert.deepEqual(service.commands('p1'), []);
    assert.equal(service.listInstalled().length, 0);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('更新到新版本并保留旧目录备份', async () => {
  const { root, projectPath, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });

    writeSkill(join(source, 'skills', 'demo'), '升级后的技能');
    writeFileSync(join(source, 'commands', 'demo.md'), '新的命令正文。\n');
    await publishPackage(service, source, { version: '1.0.1' });

    const updated = await service.update(installed.plugin.id);
    assert.equal(updated.plugin.version, '1.0.1');
    assert.match(readFileSync(join(projectPath, '.claude', 'skills', 'demo', 'SKILL.md'), 'utf8'), /升级后的技能/);
    assert.equal(service.commands('p1')[0].body, '新的命令正文。\n');
    assert.equal(db.config('mcp-servers-v1:local').length, 1, '更新时替换旧 MCP，而不是重复添加');
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('更新时移除旧技能组件会清理目录并保留备份', async () => {
  const { root, projectPath, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    const oldSkill = join(projectPath, '.claude', 'skills', 'demo');
    assert.equal(existsSync(join(oldSkill, 'SKILL.md')), true);

    mkdirSync(join(source, 'skills', 'next'), { recursive: true });
    writeFileSync(join(source, 'skills', 'next', 'SKILL.md'), '---\nname: next\ndescription: 新版技能\n---\n\n# Next\n');
    await publishPackage(service, source, {
      version: '1.0.1',
      components: {
        skills: [{ name: 'next', description: '新版技能', path: 'skills/next' }],
        commands: [],
        mcp: [],
      },
    });

    const updated = await service.update(installed.plugin.id);
    assert.equal(updated.plugin.version, '1.0.1');
    assert.deepEqual(updated.plugin.components.skills.map(skill => skill.name), ['next']);
    assert.equal(existsSync(oldSkill), false, '新清单移除的技能目录不能继续残留');
    assert.equal(existsSync(join(projectPath, '.claude', 'skills', 'next', 'SKILL.md')), true);
    const backupRoot = join(projectPath, '.lagent', 'skill-backups');
    const backups = existsSync(backupRoot) ? readdirSync(backupRoot).filter(name => name.startsWith('demo-')) : [];
    assert.ok(backups.length >= 1, '移除的技能应进入备份目录');
    assert.match(readFileSync(join(backupRoot, backups[0], 'SKILL.md'), 'utf8'), /演示技能/);
    assert.deepEqual(service.commands('p1'), []);
    assert.equal(db.config('mcp-servers-v1:local').length, 0);

    const removed = service.remove(installed.plugin.id);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(join(projectPath, '.claude', 'skills', 'next')), false);
    assert.equal(existsSync(oldSkill), false);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('更新中途失败会回滚已覆盖的技能、命令、MCP 与插件目录', async () => {
  const { root, projectPath, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    const skillFile = join(projectPath, '.claude', 'skills', 'demo', 'SKILL.md');
    assert.match(readFileSync(skillFile, 'utf8'), /演示技能/);

    writeSkill(join(source, 'skills', 'demo'), '升级后的技能');
    writeFileSync(join(source, 'commands', 'demo.md'), 'x'.repeat(70 * 1024));
    const manifest = JSON.parse(readFileSync(join(source, 'lagent-plugin.json'), 'utf8'));
    await publishPackage(service, source, {
      version: '1.0.1',
      components: {
        ...manifest.components,
        mcp: [{ name: 'demo-mcp', command: 'npx', args: ['-y', 'demo-mcp', '--changed'], envKeys: ['DEMO_KEY'] }],
      },
    });

    await assert.rejects(() => service.update(installed.plugin.id, { confirmChange: true }), /64KB/);
    assert.equal(service.listInstalled()[0].version, '1.0.0');
    assert.match(readFileSync(skillFile, 'utf8'), /演示技能/, '失败后技能应恢复旧版本');
    assert.doesNotMatch(readFileSync(skillFile, 'utf8'), /升级后的技能/);
    assert.equal(service.commands('p1')[0].body, '请先检查项目，再给出结论。\n');
    assert.deepEqual(db.config('mcp-servers-v1:local')[0].args, ['-y', 'demo-mcp']);
    assert.equal(JSON.parse(readFileSync(join(projectPath, '.lagent', 'plugins', 'demo-pack', 'lagent-plugin.json'), 'utf8')).version, '1.0.0');
    assert.match(readFileSync(join(projectPath, '.lagent', 'plugins', 'demo-pack', 'commands', 'demo.md'), 'utf8'), /检查项目/);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('插件更新改变 MCP 命令时先要求确认，确认后列出变化', async () => {
  const { root, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    const manifest = JSON.parse(readFileSync(join(source, 'lagent-plugin.json'), 'utf8'));
    await publishPackage(service, source, {
      version: '1.0.1',
      components: {
        ...manifest.components,
        mcp: [{ name: 'demo-mcp', command: 'npx', args: ['-y', 'demo-mcp', '--changed'], envKeys: ['DEMO_KEY'] }],
      },
    });

    await assert.rejects(
      () => service.update(installed.plugin.id),
      error => error.status === 409 && error.code === 'MCP_CONFIG_CHANGED'
        && error.changes?.[0]?.id === 'demo-mcp'
        && error.changes[0].args.includes('--changed')
    );
    assert.equal(service.listInstalled()[0].version, '1.0.0', '未确认时不能替换已安装版本');
    assert.deepEqual(db.config('mcp-servers-v1:local').find(item => item.name === 'demo-mcp').args, ['-y', 'demo-mcp']);

    const updated = await service.update(installed.plugin.id, { confirmChange: true });
    assert.equal(updated.plugin.version, '1.0.1');
    assert.ok(updated.warnings?.some(warning => /MCP「demo-mcp」.*已变化/.test(warning)), '更新结果要显式列出 MCP 配置变化');
    assert.match(updated.warnings.join(' '), /--changed/);
    const row = db.config('mcp-servers-v1:local').find(item => item.name === 'demo-mcp');
    assert.deepEqual(row.args, ['-y', 'demo-mcp', '--changed']);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('首次安装插件不会清空手动配置的 MCP，也不覆盖同名手动行', async () => {
  const { root, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    db.config('mcp-servers-v1:local', [
      { id: 'manual', name: 'manual', command: 'npx', args: ['-y', 'manual-mcp'], enabled: true },
      { id: 'demo-mcp', name: 'demo-mcp', command: 'npx', args: ['-y', 'my-demo'], enabled: true },
    ]);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    const rows = db.config('mcp-servers-v1:local');
    assert.ok(rows.some(row => row.id === 'manual' && row.enabled === true), '手动 MCP 必须保留');
    const manualSameName = rows.find(row => row.id === 'demo-mcp');
    assert.deepEqual(manualSameName.args, ['-y', 'my-demo'], '同名手动行不能被插件覆盖');
    const pluginRow = rows.find(row => row.pluginId === installed.plugin.id);
    assert.equal(pluginRow.id, 'demo-pack-demo-mcp');
    assert.equal(pluginRow.enabled, false, '新装的插件 MCP 默认停用');
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('插件更新保留用户对 MCP 的启用、审批、网络白名单与工具范围设置', async () => {
  const { root, source, db, service } = fixture();
  try {
    await publishPackage(service, source);
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    const rows = db.config('mcp-servers-v1:local');
    const row = rows.find(item => item.pluginId === installed.plugin.id);
    Object.assign(row, { enabled: true, toolsMode: 'list', tools: ['search'], approval: 'always', networkAllowlist: ['api.example.com'] });
    db.config('mcp-servers-v1:local', rows);
    const manifest = JSON.parse(readFileSync(join(source, 'lagent-plugin.json'), 'utf8'));

    await publishPackage(service, source, { version: '1.0.1' });
    const updated = await service.update(installed.plugin.id);
    assert.equal(updated.plugin.version, '1.0.1');
    assert.ok(!updated.warnings?.length, '未改 MCP 命令时不应要求确认或给出警告');
    let saved = db.config('mcp-servers-v1:local').find(item => item.id === row.id);
    assert.equal(saved.enabled, true);
    assert.equal(saved.toolsMode, 'list');
    assert.deepEqual(saved.tools, ['search']);
    assert.equal(saved.approval, 'always');
    assert.deepEqual(saved.networkAllowlist, ['api.example.com']);
    assert.equal(updated.plugin.components.mcp.find(item => item.id === row.id).enabled, true);

    await publishPackage(service, source, {
      version: '1.0.2',
      components: {
        ...manifest.components,
        mcp: [{ name: 'demo-mcp', command: 'npx', args: ['-y', 'demo-mcp', '--next'], envKeys: ['DEMO_KEY'] }],
      },
    });
    await assert.rejects(() => service.update(installed.plugin.id), error => error.code === 'MCP_CONFIG_CHANGED');
    const changed = await service.update(installed.plugin.id, { confirmChange: true });
    assert.equal(changed.plugin.version, '1.0.2');
    saved = db.config('mcp-servers-v1:local').find(item => item.id === row.id);
    assert.deepEqual(saved.args, ['-y', 'demo-mcp', '--next']);
    assert.equal(saved.enabled, true, '确认命令变化不应把用户启用的连接器改回停用');
    assert.equal(saved.approval, 'always');
    assert.equal(saved.toolsMode, 'all', '命令变化后旧工具白名单失效');
    assert.deepEqual(saved.tools, []);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('全局安装、同名技能冲突与显式覆盖', async () => {
  const { root, home, projectPath, source, db, service } = fixture();
  try {
    writeSkill(join(projectPath, '.claude', 'skills', 'demo'), '已有的独立技能');
    await publishPackage(service, source);
    await assert.rejects(
      () => service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' }),
      error => error.code === 'plugin_skill_exists',
    );
    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1', onConflict: 'overwrite' });
    assert.equal(installed.plugin.version, '1.0.0');
    assert.match(readFileSync(join(projectPath, '.claude', 'skills', 'demo', 'SKILL.md'), 'utf8'), /演示技能/);

    const global = await service.install({ name: 'demo-pack', scope: 'global' });
    assert.equal(global.plugin.scope, 'global');
    assert.equal(existsSync(join(home, '.lagent', 'plugins', 'demo-pack', 'lagent-plugin.json')), true);
    assert.equal(existsSync(join(home, '.claude', 'skills', 'demo', 'SKILL.md')), true);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('远端市场：目录、详情与包下载代理，安装仍落在工作区', async () => {
  const { root, projectPath, source, db } = fixture();
  try {
    const built = await buildPackageFromDirectory(source);
    const plugin = {
      name: 'demo-pack', displayName: '演示插件包', description: '远端插件', author: 'lagent', license: 'MIT', tags: [],
      latest: '1.0.0', createdAt: '', updatedAt: '',
      versions: [{
        version: '1.0.0', digest: built.digest, size: built.buffer.length, fileCount: built.files.length,
        publishedAt: '2026-12-02T00:00:00.000Z', components: built.manifest.components, files: built.files,
      }],
    };
    const requests = [];
    const fetchImpl = async url => {
      requests.push(String(url));
      if (String(url).includes('/api/market/packages/')) return new Response(built.buffer, { status: 200 });
      if (String(url).includes('/api/market/plugins/demo-pack')) return Response.json({ plugin });
      if (String(url).includes('/api/market/plugins')) return Response.json({ plugins: [plugin] });
      return new Response('not found', { status: 404 });
    };
    const projects = { getProject: id => (id === 'p1' ? { id: 'p1', name: 'Demo', path: projectPath } : null) };
    const service = createMarketService({ db, projects, store: db, home: join(root, 'home'), marketDir: join(root, 'remote-market'), remoteUrl: 'https://market.example', fetchImpl, now: () => '2026-12-02T00:00:00.000Z' });
    const catalog = await service.catalog({});
    assert.equal(catalog.source, 'remote');
    assert.equal(catalog.url, 'https://market.example');
    assert.equal(catalog.plugins[0].name, 'demo-pack');

    const installed = await service.install({ name: 'demo-pack', scope: 'project', projectId: 'p1' });
    assert.equal(installed.plugin.version, '1.0.0');
    assert.equal(existsSync(join(projectPath, '.lagent', 'plugins', 'demo-pack', 'lagent-plugin.json')), true);
    assert.ok(requests.some(url => url.includes('/api/market/packages/demo-pack/1.0.0.zip')));
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('minLagent 过高时拒绝安装', async () => {
  const { root, source, db, service } = fixture();
  try {
    await publishPackage(service, source, { minLagent: '99.0.0' });
    await assert.rejects(() => service.install({ name: 'demo-pack', scope: 'global' }), /需要 Lagent 99\.0\.0/);
  } finally {
    db.close();
    removeTempDir(root);
  }
});

test('HTTP 路由：发布鉴权、目录、下载、安装与卸载', async t => {
  const { root, projectPath, source } = fixture();
  const dataDir = join(root, 'app-data');
  const adminToken = 'market-test-token';
  process.env.LAGENT_MARKET_ADMIN_TOKEN = adminToken;
  const app = createApp({ dataDir, workEnabled: true, cloud: false, home: join(root, 'home'), marketDir: join(root, 'http-market'), pluginMarketUrl: '' });
  let server;
  const base = await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.close();
    delete process.env.LAGENT_MARKET_ADMIN_TOKEN;
    // Windows 上杀毒/索引偶尔会短暂占用临时目录；清理失败不影响用例结论。
    try { removeTempDir(root); }
    catch (error) { if (error?.code !== 'EPERM') throw error; }
  });
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(base + path, { method, headers, ...(body ? { body } : {}) });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, data, headers: response.headers };
  };

  const imported = await call('/api/work/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: projectPath }) });
  assert.equal(imported.status, 201);
  const projectId = imported.data.project.id;

  const built = await buildPackageFromDirectory(source);
  const denied = await call('/api/market/publish', { method: 'POST', headers: { 'content-type': 'application/zip', authorization: 'Bearer wrong' }, body: built.buffer });
  assert.equal(denied.status, 403);
  const published = await call('/api/market/publish', { method: 'POST', headers: { 'content-type': 'application/zip', authorization: `Bearer ${adminToken}`, 'x-lagent-changelog': encodeURIComponent('首版') }, body: built.buffer });
  assert.equal(published.status, 201);
  assert.equal(published.data.version.digest, built.digest);

  const catalog = await call('/api/market/plugins');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.data.plugins[0].name, 'demo-pack');

  const downloaded = await call('/api/market/packages/demo-pack/1.0.0.zip');
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('x-lagent-digest'), built.digest);
  assert.ok(Buffer.from(downloaded.data).length > 0);

  const installed = await call('/api/work/market/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'demo-pack', scope: 'project', projectId }) });
  assert.equal(installed.status, 201);
  assert.equal(installed.data.plugin.version, '1.0.0');
  assert.equal(installed.data.plugin.components.mcp[0].enabled, false);

  const listed = await call('/api/work/market/installed');
  assert.equal(listed.data.plugins.length, 1);
  const commands = await call(`/api/work/commands?projectId=${encodeURIComponent(projectId)}`);
  assert.deepEqual(commands.data.commands.map(command => command.name), ['demo-command']);

  const manifest = JSON.parse(readFileSync(join(source, 'lagent-plugin.json'), 'utf8'));
  writeFileSync(join(source, 'lagent-plugin.json'), JSON.stringify({
    ...manifest,
    version: '1.0.1',
    components: {
      ...manifest.components,
      mcp: [{ name: 'demo-mcp', command: 'npx', args: ['-y', 'demo-mcp', '--changed'], envKeys: ['DEMO_KEY'] }]
    }
  }, null, 2));
  const next = await buildPackageFromDirectory(source);
  const publishedNext = await call('/api/market/publish', { method: 'POST', headers: { 'content-type': 'application/zip', authorization: `Bearer ${adminToken}` }, body: next.buffer });
  assert.equal(publishedNext.status, 201);

  const pluginId = encodeURIComponent(installed.data.plugin.id);
  const unconfirmed = await call(`/api/work/market/${pluginId}/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.data.code, 'MCP_CONFIG_CHANGED');
  assert.equal(unconfirmed.data.changes?.[0]?.id, 'demo-mcp');
  assert.match(JSON.stringify(unconfirmed.data.changes?.[0]), /--changed/);
  assert.equal((await call('/api/work/market/installed')).data.plugins[0].version, '1.0.0');

  const confirmed = await call(`/api/work/market/${pluginId}/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmChange: true }) });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.plugin.version, '1.0.1');
  assert.match(confirmed.data.warnings.join(' '), /--changed/);

  const removed = await call(`/api/work/market/${pluginId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removed, true);

  const foreignSkill = join(projectPath, '.claude', 'skills', 'demo');
  mkdirSync(foreignSkill, { recursive: true });
  writeSkill(foreignSkill, '已有独立技能');
  const conflict = await call('/api/work/market/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'demo-pack', scope: 'project', projectId }) });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'plugin_skill_exists');
  assert.equal(conflict.data.conflict?.skill, 'demo');
});
