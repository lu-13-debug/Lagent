import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { createProviderRegistry } from './work/providers.js';
import { createTempDir, removeTempDir } from './test-temp.js';
import {
  discoverLocalAgents, expandAgentPath, parseAgentProfiles, parseLnkTargets, parseRegUninstall, parseTasklistCsv
} from './adapter/local-agent-discovery.js';

test('解析 .lnk 原始字节里的可执行文件目标（UTF-16LE 与 ANSI）', () => {
  const unicode = Buffer.from('junk\u0000C:\\Users\\me\\AppData\\Local\\Programs\\Cursor\\Cursor.exe\u0000tail', 'utf16le');
  assert.ok(parseLnkTargets(unicode).some(item => /Cursor\.exe$/i.test(item)));
  const ansi = Buffer.from('\u0001\u0002D:\\Tools\\OpenCode\\opencode.cmd\u0000\u0000', 'latin1');
  assert.ok(parseLnkTargets(ansi).some(item => /opencode\.cmd$/i.test(item)));
  assert.deepEqual(parseLnkTargets(Buffer.alloc(0)), []);
});

test('解析注册表卸载项只保留有效条目', () => {
  const text = [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Trae',
    '    DisplayName    REG_SZ    Trae CN',
    '    InstallLocation    REG_SZ    C:\\Program Files\\Trae CN',
    '    DisplayIcon    REG_SZ    "C:\\Program Files\\Trae CN\\Trae.exe",0',
    '',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Noise',
    '    InstallLocation    REG_SZ    C:\\Noise'
  ].join('\r\n');
  const rows = parseRegUninstall(text);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].displayName, 'Trae CN');
  assert.equal(rows[0].installLocation, 'C:\\Program Files\\Trae CN');
  assert.match(rows[0].displayIcon, /Trae\.exe/);
});

test('解析 tasklist CSV 与用户自定义档案', () => {
  const names = parseTasklistCsv('"claude.exe","1234","Console","1","10 K"\r\n"explorer.exe","56","Console","1","20 K"');
  assert.deepEqual(names, ['claude.exe', 'explorer.exe']);
  const profiles = parseAgentProfiles(JSON.stringify({ agents: [
    { id: 'My Agent!', name: 'My Agent', detectPaths: ['~/agents/my'], instructionFiles: ['AGENTS.md'] },
    { id: 'bad id', name: '' }
  ] }));
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].id, 'profile-my-agent');
  assert.deepEqual(profiles[0].detectPaths, ['~/agents/my']);
  assert.throws(() => parseAgentProfiles('not json'));
});

test('路径展开支持 ~ 与 %VAR%', () => {
  const env = { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' };
  assert.equal(expandAgentPath('~/.claude', { env, home: 'C:\\Users\\me', platform: 'win32' }), 'C:\\Users\\me\\.claude');
  assert.equal(expandAgentPath('%APPDATA%/Cursor', { env, home: 'C:\\Users\\me', platform: 'win32' }), 'C:\\Users\\me\\AppData\\Roaming/Cursor');
  assert.equal(expandAgentPath('%MISSING%/x', { env, home: 'C:\\Users\\me', platform: 'win32' }), '/x');
});

test('本机发现合并配置目录、快捷方式、注册表、数据目录、进程与未知应用', { skip: process.platform !== 'win32' }, async t => {
  const root = createTempDir('agent-discovery-');
  t.after(() => removeTempDir(root));
  const home = join(root, 'home');
  const appdata = join(root, 'AppData', 'Roaming');
  const localappdata = join(root, 'AppData', 'Local');
  const programdata = join(root, 'ProgramData');
  const publicDir = join(root, 'Public');
  const env = { USERPROFILE: home, APPDATA: appdata, LOCALAPPDATA: localappdata, PROGRAMDATA: programdata, PUBLIC: publicDir, PATH: '', PATHEXT: '.EXE;.CMD' };

  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(home, '.windsurf'), { recursive: true });
  const cursorExe = join(root, 'Apps', 'Cursor', 'Cursor.exe');
  mkdirSync(join(cursorExe, '..'), { recursive: true });
  writeFileSync(cursorExe, '');
  const shortcut = join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Cursor.lnk');
  mkdirSync(join(shortcut, '..'), { recursive: true });
  writeFileSync(shortcut, Buffer.from(`\u0000${cursorExe}\u0000`, 'utf16le'));

  const openclawExe = join(localappdata, 'Programs', 'OpenClaw', 'OpenClaw.exe');
  mkdirSync(join(openclawExe, '..'), { recursive: true });
  writeFileSync(openclawExe, '');

  mkdirSync(join(localappdata, 'Doubao'), { recursive: true });

  const profileDir = join(root, 'agents', 'my-agent');
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(join(home, '.lagent'), { recursive: true });
  writeFileSync(join(home, '.lagent', 'agent-profiles.json'), JSON.stringify({ agents: [
    { id: 'my-agent', name: 'My Agent', detectPaths: [profileDir] }
  ] }));

  const regText = [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Trae',
    '    DisplayName    REG_SZ    Trae CN',
    `    InstallLocation    REG_SZ    ${join(root, 'Apps', 'Trae CN')}`,
    ''
  ].join('\r\n');
  const taskText = '"claude.exe","1234","Console","1","10 K"\r\n"explorer.exe","56","Console","1","20 K"';
  const calls = [];
  const runCommand = async (file, args) => {
    calls.push({ file, args });
    if (file === 'reg') return { ok: true, stdout: regText, stderr: '' };
    if (file === 'tasklist') return { ok: true, stdout: taskText, stderr: '' };
    return { ok: false, stdout: '', stderr: 'unsupported' };
  };

  const result = await discoverLocalAgents({ env, platform: 'win32', home, runCommand, now: () => 1234 });
  assert.equal(result.generatedAt, 1234);
  assert.ok(result.entries['claude-code'].evidence.some(item => item.kind === 'config-dir'));
  assert.equal(result.entries['claude-code'].running, true);
  assert.ok(result.entries.windsurf.evidence.some(item => item.kind === 'config-dir'));
  assert.ok(result.entries['cursor-agent'].evidence.some(item => item.kind === 'shortcut' && /Cursor\.exe$/i.test(item.target)));
  assert.ok(result.entries['trae-agent'].evidence.some(item => item.kind === 'registry'));
  assert.ok(result.entries.doubao.evidence.some(item => item.kind === 'data-dir'));
  assert.equal(result.entries['trae-agent'].installPath, join(root, 'Apps', 'Trae CN'));
  const discoveredIds = result.discovered.map(item => item.id);
  assert.ok(discoveredIds.includes('found-openclaw'));
  assert.ok(result.discovered.find(item => item.id === 'found-openclaw').evidence.some(item => item.kind === 'program-dir'));
  assert.ok(discoveredIds.includes('found-my-agent'));
  assert.ok(result.discovered.find(item => item.id === 'found-my-agent').evidence.some(item => item.kind === 'profile'));
  assert.ok(calls.filter(item => item.file === 'reg').length >= 3);
});

test('Agent 发现默认关闭：不调用发现、不新增注册表条目', async () => {
  let called = 0;
  const registry = createProviderRegistry({
    env: { PATH: '', PATHEXT: '.EXE' },
    spawnImpl: () => { throw new Error('不应执行命令探测'); },
    desktopProbe: async () => [],
    discoveryImpl: async () => { called += 1; return { entries: {}, discovered: [] }; }
  });
  const rows = await registry.snapshots({ force: true });
  assert.equal(called, 0);
  assert.equal(rows.some(item => item.id === 'windsurf'), false);
  assert.equal(rows.find(item => item.id === 'claude-code').installed, false);
});

test('Agent 发现开启：配置目录/发现项进入探测结果，未知应用生成 found-*', async t => {
  const dir = createTempDir('agent-discovery-provider-');
  t.after(() => removeTempDir(dir));
  const discoveryImpl = async () => ({
    generatedAt: 1,
    entries: {
      'claude-code': { evidence: [{ kind: 'config-dir', path: join(dir, '.claude') }], running: false },
      windsurf: { evidence: [{ kind: 'shortcut', path: join(dir, 'Windsurf.lnk'), target: join(dir, 'Windsurf.exe') }], running: false }
    },
    discovered: [{ id: 'found-openclaw', name: 'OpenClaw', evidence: [{ kind: 'program-dir', path: join(dir, 'OpenClaw.exe') }], running: false }]
  });
  const registry = createProviderRegistry({
    env: { PATH: '', PATHEXT: '.EXE', LAGENT_AGENT_DISCOVERY: '1' },
    spawnImpl: () => { throw new Error('PATH 为空不应执行命令'); },
    desktopProbe: async () => [],
    discoveryImpl
  });
  const rows = await registry.snapshots({ force: true });
  const claude = rows.find(item => item.id === 'claude-code');
  assert.equal(claude.installed, true);
  assert.equal(claude.status, 'ready');
  assert.match(claude.message, /本机发现/);
  assert.ok(claude.evidence.some(item => item.kind === 'config-dir'));
  const windsurf = rows.find(item => item.id === 'windsurf');
  assert.equal(windsurf.installed, true);
  assert.equal(windsurf.executorId, null);
  assert.equal(windsurf.command, join(dir, 'Windsurf.exe'));
  const found = rows.find(item => item.id === 'found-openclaw');
  assert.equal(found.discovered, true);
  assert.equal(found.installed, true);
  const codex = rows.find(item => item.id === 'codex');
  assert.equal(codex.installed, false);
  assert.equal(codex.status, 'not_installed');
  // 所有快照都带注册表元数据，供后续会话/图标使用。
  assert.equal(claude.category, 'cli');
  assert.equal(claude.sessionSupport.resume, true);
  assert.ok(claude.instructionFiles.includes('CLAUDE.md'));
});
