import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createSkillService } from './work/skills/service.js';
import { fetchSkillSource } from './work/skills/sources.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function populateSkill(dest, { name = 'remote-demo', body = '远程技能正文' } = {}) {
  mkdirSync(join(dest, 'scripts'), { recursive: true });
  mkdirSync(join(dest, '.git'), { recursive: true });
  writeFileSync(join(dest, '.git', 'config'), '[core]\n');
  writeFileSync(join(dest, 'SKILL.md'), `---\nname: ${name}\ndescription: 远程演示技能\n---\n\n${body}\n`);
  writeFileSync(join(dest, 'scripts', 'guide.md'), '步骤说明\n');
}

function fakeGit(calls, respond) {
  return (binary, args) => {
    calls.push([binary, ...args]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    queueMicrotask(() => {
      const result = respond(args, calls.length) || {};
      if (result.error) { child.emit('error', result.error); return; }
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout));
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr));
      child.emit('close', result.code ?? 0, null);
    });
    return child;
  };
}

const NETWORK_ERROR = { code: 128, stderr: "fatal: unable to access 'https://github.com/owner/demo.git/': Recv failure: Connection was reset" };

test('远程技能拉取遇网络瞬断会重试成功并写入本地缓存', async () => {
  const root = createTempDir('lagent-skill-retry-');
  const cacheDir = join(root, 'cache');
  try {
    const calls = [];
    const spawnImpl = fakeGit(calls, args => {
      if (args[0] === 'clone') {
        const cloneCount = calls.filter(item => item[1] === 'clone').length;
        if (cloneCount === 1) return NETWORK_ERROR;
        populateSkill(args.at(-1));
        return { stdout: '' };
      }
      if (args.includes('rev-parse')) return { stdout: 'abc123def456\n' };
      return { stdout: '' };
    });
    const first = await fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, retryDelayMs: 0 });
    assert.equal(first.ok, true);
    assert.equal(first.name, 'remote-demo');
    assert.equal(first.commit, 'abc123def456');
    assert.equal(first.files.length, 2);
    assert.equal(calls.filter(item => item[1] === 'clone').length, 2);
    assert.equal(first.cached, undefined);
    const entries = readdirSync(cacheDir);
    assert.equal(entries.length, 1);
    const cachedFiles = readdirSync(join(cacheDir, entries[0], 'files'));
    assert.deepEqual(cachedFiles.sort(), ['SKILL.md', 'scripts']);
    assert.ok(!existsSync(join(cacheDir, entries[0], 'files', '.git')));
    first.cleanup();
    assert.equal(existsSync(first.skillDir), false);
  } finally { removeTempDir(root); }
});

test('网络不可用时回退到最近一次缓存副本，并标记 cached', async () => {
  const root = createTempDir('lagent-skill-offline-');
  const cacheDir = join(root, 'cache');
  try {
    let online = true;
    const calls = [];
    const spawnImpl = fakeGit(calls, args => {
      if (args[0] === 'clone') {
        if (!online) return NETWORK_ERROR;
        populateSkill(args.at(-1));
        return { stdout: '' };
      }
      if (args.includes('rev-parse')) return { stdout: 'deadbeef0011\n' };
      return { stdout: '' };
    });
    const onlineResult = await fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, retryDelayMs: 0 });
    assert.equal(onlineResult.ok, true);
    const digest = onlineResult.digest;
    const onlineCleanup = onlineResult.cleanup;
    onlineCleanup();

    online = false;
    const before = calls.filter(item => item[1] === 'clone').length;
    const offline = await fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, attempts: 2, retryDelayMs: 0 });
    assert.equal(offline.ok, true);
    assert.equal(offline.cached, true);
    assert.equal(offline.name, 'remote-demo');
    assert.equal(offline.commit, 'deadbeef0011');
    assert.equal(offline.digest, digest);
    assert.match(readFileSync(join(offline.skillDir, 'scripts', 'guide.md'), 'utf8'), /步骤说明/);
    assert.equal(calls.filter(item => item[1] === 'clone').length - before, 2);
    offline.cleanup();
  } finally { removeTempDir(root); }
});

test('缓存被篡改时拒绝回退，且非瞬断错误不重试也不使用旧缓存', async () => {
  const root = createTempDir('lagent-skill-cache-guard-');
  const cacheDir = join(root, 'cache');
  try {
    let mode = 'online';
    const calls = [];
    const spawnImpl = fakeGit(calls, args => {
      if (args[0] === 'clone') {
        if (mode === 'online') { populateSkill(args.at(-1)); return { stdout: '' }; }
        if (mode === 'notfound') return { code: 128, stderr: 'remote: Repository not found.' };
        return NETWORK_ERROR;
      }
      if (args.includes('rev-parse')) return { stdout: 'cafebabe\n' };
      return { stdout: '' };
    });
    const first = await fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, retryDelayMs: 0 });
    first.cleanup();
    const cacheRoot = join(cacheDir, readdirSync(cacheDir)[0]);

    mode = 'notfound';
    const before = calls.filter(item => item[1] === 'clone').length;
    await assert.rejects(() => fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, attempts: 2, retryDelayMs: 0 }), /Repository not found/);
    assert.equal(calls.filter(item => item[1] === 'clone').length - before, 1, '仓库不存在属于确定性错误，不应重试');

    writeFileSync(join(cacheRoot, 'files', 'SKILL.md'), '被篡改的内容');
    mode = 'offline';
    await assert.rejects(() => fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, attempts: 1, retryDelayMs: 0 }), error => {
      assert.match(error.message, /Connection was reset/);
      assert.match(error.message, /首次获取 GitHub 技能需要联网/);
      assert.equal(error.status, 502);
      return true;
    });
  } finally { removeTempDir(root); }
});

test('从未缓存过且网络不可达时，首次技能拉取给出联网与缓存指引', async () => {
  const root = createTempDir('lagent-skill-fresh-network-');
  const cacheDir = join(root, 'cache');
  try {
    const spawnImpl = fakeGit([], () => NETWORK_ERROR);
    await assert.rejects(() => fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, attempts: 2, retryDelayMs: 0 }), error => {
      assert.match(error.message, /首次获取 GitHub 技能需要联网/);
      assert.match(error.message, /检查网络或代理后重试/);
      assert.match(error.message, /自动缓存供离线使用/);
      assert.equal(error.status, 502);
      return true;
    });
    assert.equal(existsSync(cacheDir), false);
  } finally { removeTempDir(root); }
});

test('未缓存时的非瞬断错误原样返回，不追加联网指引', async () => {
  const root = createTempDir('lagent-skill-fresh-notfound-');
  const cacheDir = join(root, 'cache');
  try {
    const spawnImpl = fakeGit([], () => ({ code: 128, stderr: 'remote: Repository not found.' }));
    await assert.rejects(() => fetchSkillSource({ repo: 'owner/demo' }, { cacheDir, spawnImpl, attempts: 2, retryDelayMs: 0 }), error => {
      assert.match(error.message, /Repository not found/);
      assert.doesNotMatch(error.message, /首次获取 GitHub 技能需要联网/);
      return true;
    });
  } finally { removeTempDir(root); }
});

test('技能服务离线回退可预览并安装缓存版本', async () => {
  const root = createTempDir('lagent-skill-service-offline-');
  const home = join(root, 'home');
  const projectPath = join(root, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(projectPath, { recursive: true });
  const db = new Store(join(root, 'data'));
  try {
    let online = true;
    const calls = [];
    const spawnImpl = fakeGit(calls, args => {
      if (args[0] === 'clone') {
        if (!online) return NETWORK_ERROR;
        populateSkill(args.at(-1));
        return { stdout: '' };
      }
      if (args.includes('rev-parse')) return { stdout: '1234abcd5678\n' };
      return { stdout: '' };
    });
    const projects = { getProject: id => (id === 'p1' ? { id: 'p1', name: 'Demo', path: projectPath } : null) };
    const service = createSkillService(db, { projects, home, sourceOptions: { spawnImpl, retryDelayMs: 0 } });
    const first = await service.preview({ repo: 'owner/demo' });
    assert.equal(first.name, 'remote-demo');
    assert.equal(first.cached, undefined);
    const installed = service.install({ token: first.token, scope: 'global', digest: first.digest, confirmed: true });
    assert.equal(installed.skill.name, 'remote-demo');
    service.remove(installed.skill.id);

    online = false;
    const offline = await service.preview({ repo: 'owner/demo' });
    assert.equal(offline.cached, true);
    assert.equal(offline.digest, first.digest);
    const cachedInstall = service.install({ token: offline.token, scope: 'global', digest: offline.digest, confirmed: true });
    assert.equal(cachedInstall.skill.name, 'remote-demo');
    assert.match(service.read('p1', 'remote-demo').content, /远程技能正文/);
  } finally {
    db.close();
    removeTempDir(root);
  }
});
