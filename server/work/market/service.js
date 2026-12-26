import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION } from '../../version.js';
import { workError } from '../domain.js';
import { listMcpConfig, saveMcpConfig } from '../mcp-config.js';
import { installSkillFiles, removeSkillFiles } from '../skills/installer.js';
import { safePluginName, safeVersion, versionAtLeast } from './manifest.js';
import { filesUnder, inspectPackage, sha256, writePackageFiles } from './package.js';
import { createMarketStore } from './store.js';

const KIND = 'work-plugin';
const COMMAND_KIND = 'work-command';
const MAX_INSTALLED = 50;
const MAX_SKILL_BODY = 32 * 1024;
const MAX_COMMAND_BODY = 64 * 1024;


function resolveScope(scope, projectId) {
  return scope === 'global' ? { scope: 'global', projectId: '' } : { scope: 'project', projectId: String(projectId || '').trim() };
}

function backupPath(target, name) {
  const root = path.join(path.dirname(path.dirname(target)), 'plugin-backups');
  mkdirSync(root, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = path.join(root, `${name}-${stamp}-${randomUUID().slice(0, 8)}`);
  renameSync(target, destination);
  return destination;
}

function pickVersion(plugin, requested) {
  const versions = Array.isArray(plugin?.versions) ? plugin.versions : [];
  const want = requested ? safeVersion(requested) : (plugin?.latest || versions[0]?.version);
  const meta = versions.find(item => item.version === want);
  if (!meta) throw workError(`插件版本不存在：${want || '（空）'}`, 404);
  return meta;
}

/**
 * 插件市场服务：目录可来自远端（桌面）或本地共享目录（云端），
 * 安装永远落在当前账号/项目的工作区，注册表写当前 SQLite。
 */
export function createMarketService({
  db,
  projects,
  store,
  home = os.homedir(),
  ownerId = 'local',
  marketDir,
  remoteUrl = '',
  remoteToken = '',
  fetchImpl = globalThis.fetch,
  now = () => new Date().toISOString(),
  env = process.env,
  allowHttp = false,
} = {}) {
  if (!db || !projects) throw new TypeError('市场服务需要数据库与项目服务');
  const marketRoot = path.resolve(marketDir || env.LAGENT_MARKET_DIR || path.join(env.LAGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'market'));
  let localStore = null;
  const local = () => (localStore ||= createMarketStore({ dir: marketRoot, now }));

  function remoteBase() {
    const raw = String(remoteUrl || '').trim();
    if (!raw || /^(off|none|local)$/i.test(raw)) return '';
    let url;
    try { url = new URL(raw); } catch { return ''; }
    if (url.protocol === 'https:') return url.toString().replace(/\/+$/, '');
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    if (url.protocol === 'http:' && (allowHttp || loopback)) return url.toString().replace(/\/+$/, '');
    return '';
  }

  async function remoteJson(pathname) {
    const base = remoteBase();
    if (!base) throw workError('未配置插件市场地址', 409);
    if (typeof fetchImpl !== 'function') throw workError('当前环境不支持访问插件市场', 503);
    let response;
    try {
      response = await fetchImpl(`${base}${pathname}`, {
        headers: { accept: 'application/json', ...(remoteToken ? { authorization: `Bearer ${remoteToken}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw workError(`插件市场连接失败：${error?.message || error}`, 502);
    }
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.json())?.error || ''; } catch { /* 非 JSON 错误体按状态码处理。 */ }
      throw workError(detail || `插件市场返回 ${response.status}`, response.status === 404 ? 404 : 502);
    }
    return response.json();
  }

  async function remotePackage(name, version) {
    const base = remoteBase();
    if (typeof fetchImpl !== 'function') throw workError('当前环境不支持访问插件市场', 503);
    let response;
    try {
      response = await fetchImpl(`${base}/api/market/packages/${encodeURIComponent(name)}/${encodeURIComponent(version)}.zip`, {
        headers: { accept: 'application/zip', ...(remoteToken ? { authorization: `Bearer ${remoteToken}` } : {}) },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw workError(`插件包下载失败：${error?.message || error}`, 502);
    }
    if (!response.ok) throw workError(`插件包下载失败（${response.status}）`, 502);
    return Buffer.from(await response.arrayBuffer());
  }

  async function catalog({ query = '' } = {}) {
    const base = remoteBase();
    if (!base) return { source: 'local', url: '', plugins: local().list({ query }) };
    try {
      const body = await remoteJson(`/api/market/plugins?q=${encodeURIComponent(query)}`);
      return { source: 'remote', url: base, plugins: Array.isArray(body?.plugins) ? body.plugins : [] };
    } catch (error) {
      return { source: 'remote', url: base, plugins: [], error: error?.message || '插件市场读取失败' };
    }
  }

  async function detail(name) {
    const pluginName = safePluginName(name);
    const base = remoteBase();
    if (!base) return { plugin: local().get(pluginName) };
    const body = await remoteJson(`/api/market/plugins/${encodeURIComponent(pluginName)}`);
    if (!body?.plugin) throw workError('插件不存在', 404);
    return { plugin: body.plugin };
  }

  async function readPackage(pluginName, version) {
    return remoteBase() ? remotePackage(pluginName, version) : local().readPackage(pluginName, version);
  }

  const rows = () => db.list(KIND);
  const findRow = id => {
    const value = typeof id === 'string' ? id.trim() : '';
    if (!value) throw workError('插件 id 无效', 400);
    const row = db.get(KIND, value);
    if (!row) throw workError('插件未安装', 404);
    return row;
  };
  const findInstalled = ({ name, scope, projectId }) => rows().find(row => row.name === name
    && row.scope === scope
    && (scope === 'global' || row.projectId === projectId));

  const mcpEnabled = row => {
    if (!store?.config) return new Map();
    return new Map(listMcpConfig(store, ownerId).filter(item => item.pluginId === row.id).map(item => [item.id, item.enabled !== false]));
  };

  const publicPlugin = row => {
    const missing = !existsSync(row.targetPath);
    const mcpState = mcpEnabled(row);
    return {
      id: row.id,
      name: row.name,
      displayName: row.displayName || row.name,
      description: row.description || '',
      version: row.version,
      digest: row.digest,
      scope: row.scope,
      projectId: row.projectId || null,
      enabled: row.enabled !== false,
      missing,
      targetPath: row.targetPath,
      components: {
        skills: (row.components?.skills || []).map(item => ({ name: item.name, description: item.description || '' })),
        commands: (row.components?.commands || []).map(item => ({ id: item.id, name: item.name })),
        mcp: (row.components?.mcp || []).map(item => ({ name: item.name, id: item.id, enabled: mcpState.get(item.id) === true })),
      },
      source: row.source,
      installedAt: row.installedAt,
      updatedAt: row.updatedAt,
    };
  };

  function reconcile(row) {
    const missing = !existsSync(row.targetPath);
    if (missing !== (row.missing === true)) {
      const next = { ...row, ...(missing ? { missing: true } : { missing: undefined }), updatedAt: now() };
      if (!missing) delete next.missing;
      db.put(KIND, next);
      return next;
    }
    return row;
  }

  function listInstalled() {
    return rows()
      .map(reconcile)
      .map(publicPlugin)
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
  }

  function projectPathOf(projectId) {
    const id = String(projectId || '').trim();
    if (!id) throw workError('安装到项目需要先选择项目', 400);
    const project = projects.getProject(id);
    if (!project?.path) throw workError('项目不存在或没有可写目录', 409);
    return project.path;
  }

  function rootsFor(scope, projectId) {
    if (scope === 'global') {
      return {
        plugins: path.join(home, '.lagent', 'plugins'),
        skills: path.join(home, '.claude', 'skills'),
      };
    }
    const projectPath = projectPathOf(projectId);
    return {
      plugins: path.join(projectPath, '.lagent', 'plugins'),
      skills: path.join(projectPath, '.claude', 'skills'),
    };
  }

  async function install({ name, version = '', scope = 'project', projectId = '', onConflict = '', confirmChange = false } = {}) {
    const pluginName = safePluginName(name);
    const resolved = resolveScope(scope, projectId);
    if (resolved.scope === 'project' && !resolved.projectId) throw workError('安装到项目需要先选择项目', 400);
    const existing = findInstalled({ name: pluginName, scope: resolved.scope, projectId: resolved.projectId });
    if (!existing && rows().length >= MAX_INSTALLED) throw workError(`最多安装 ${MAX_INSTALLED} 个插件`, 429);

    const { plugin } = await detail(pluginName);
    const meta = pickVersion(plugin, version);
    if (meta.minLagent && !versionAtLeast(APP_VERSION, meta.minLagent)) throw workError(`这个插件需要 Lagent ${meta.minLagent} 或更高版本`, 409);
    const buffer = await readPackage(pluginName, meta.version);
    if (sha256(buffer) !== meta.digest) throw workError('插件包摘要不一致，可能被篡改或传输损坏', 409);
    const inspected = await inspectPackage(buffer);
    if (inspected.manifest.name !== pluginName || inspected.manifest.version !== meta.version) throw workError('插件包内容与目录记录不一致', 409);
    if (Array.isArray(meta.files) && meta.files.length) {
      const actual = new Map(inspected.files.map(file => [file.path, file.sha256]));
      for (const file of meta.files) {
        if (actual.get(file.path) !== file.sha256) throw workError(`插件文件校验失败：${file.path}`, 409);
      }
    }

    const roots = rootsFor(resolved.scope, resolved.projectId);
    const targetRoot = path.join(roots.plugins, pluginName);
    const pluginId = existing?.id || randomUUID();
    const ownSkillTargets = new Set((existing?.components?.skills || []).map(item => path.resolve(item.targetPath)));
    const skillRows = db.list('work-skill');
    for (const skill of inspected.manifest.components.skills) {
      const target = path.join(roots.skills, skill.name);
      if (!existsSync(target)) continue;
      if (ownSkillTargets.has(path.resolve(target))) continue;
      const foreign = skillRows.find(row => path.resolve(row.targetPath) === path.resolve(target));
      if (onConflict !== 'overwrite') {
        throw Object.assign(workError(`技能「${skill.name}」已经存在；请先卸载它，或选择覆盖安装`, 409), {
          code: 'plugin_skill_exists',
          conflict: { skill: skill.name, target },
        });
      }
      if (foreign?.source?.type !== 'plugin') {
        // 覆盖已有独立技能是用户的明确选择；旧目录会由技能安装器备份。
        void foreign;
      }
    }

    const staging = path.join(roots.plugins, `.${pluginName}.staging-${randomUUID()}`);
    const created = [];
    const mcpBefore = store?.config ? listMcpConfig(store, ownerId) : [];
    const previousPluginMcp = mcpBefore.filter(row => row.pluginId === existing?.id);
    const commandsBefore = db.list(COMMAND_KIND).filter(row => row.pluginId === pluginId);
    // MCP 配置在写文件前先算出来：插件更新若改动了命令/参数，必须由用户显式确认，不能静默替换。
    const warnings = [];
    const mcpRecords = [];
    const mcpChanges = [];
    // 首次安装时只追加插件自己的 MCP，不能把手动配置和其它插件的连接器一起过滤掉。
    const nextMcp = existing ? mcpBefore.filter(row => row.pluginId !== existing.id) : [...mcpBefore];
    for (const server of inspected.manifest.components.mcp) {
      if (nextMcp.length >= 10) {
        warnings.push(`MCP「${server.name}」未安装：最多配置 10 个服务器`);
        continue;
      }
      let id = server.name;
      if (nextMcp.some(row => row.id === id)) id = `${pluginName}-${server.name}`.slice(0, 40);
      let suffix = 2;
      while (nextMcp.some(row => row.id === id)) id = `${pluginName}-${server.name}-${suffix++}`.slice(0, 40);
      const previous = previousPluginMcp.find(item => item.id === id);
      // 更新时保留用户对连接器的开关、确认策略、网络白名单与工具范围，不能静默改回停用。
      const row = {
        id,
        name: id,
        command: server.command,
        args: server.args,
        env: {},
        envKeys: server.envKeys || [],
        enabled: previous ? previous.enabled !== false : false,
        toolsMode: previous?.toolsMode || 'all',
        tools: Array.isArray(previous?.tools) ? previous.tools : [],
        approval: previous?.approval === 'always' ? 'always' : 'never',
        networkAllowlist: previous?.networkAllowlist || [],
        pluginId,
        pluginName,
      };
      // 行里的开关/工具范围都继承自旧配置，这里只有插件清单改了命令或参数才需要确认；直接比较避免旧行缺少 toolsMode 时误报。
      const changed = Boolean(previous)
        && (previous.command !== row.command || JSON.stringify(previous.args || []) !== JSON.stringify(row.args));
      if (changed) {
        // 命令或参数变了，旧工具白名单可能失效，回到允许全部工具。
        row.toolsMode = 'all';
        row.tools = [];
        mcpChanges.push({
          id,
          command: row.command,
          args: row.args,
          previousCommand: previous.command,
          previousArgs: previous.args || [],
        });
      }
      nextMcp.push(row);
      mcpRecords.push({ id, name: id, enabled: row.enabled });
    }
    if (mcpChanges.length && confirmChange !== true) {
      throw Object.assign(workError('插件更新会改变 MCP 服务器配置，请确认后重试', 409), { code: 'MCP_CONFIG_CHANGED', changes: mcpChanges });
    }
    for (const change of mcpChanges) {
      warnings.push(`MCP「${change.id}」命令、参数或工具白名单已变化：${change.previousCommand} ${change.previousArgs.join(' ')} → ${change.command} ${change.args.join(' ')}`);
    }
    let rootInstalled = false;
    let rootBackup = '';
    const removedSkills = [];
    try {
      mkdirSync(roots.plugins, { recursive: true });
      writePackageFiles(staging, inspected.contents);

      for (const skill of inspected.manifest.components.skills) {
        const sourceDir = path.join(staging, ...skill.path.split('/'));
        const sourceFiles = filesUnder(inspected.files, skill.path).map(file => {
          const absolute = path.join(sourceDir, ...file.path.split('/'));
          return { ...file, size: statSync(absolute).size };
        });
        const target = path.join(roots.skills, skill.name);
        const result = installSkillFiles({ sourceDir, files: sourceFiles, target, name: skill.name });
        created.push({ kind: 'skill', target, backup: result.backup || '', files: sourceFiles, skill });
      }

      if (existsSync(targetRoot)) rootBackup = backupPath(targetRoot, pluginName);
      renameSync(staging, targetRoot);
      rootInstalled = true;

      const stamp = now();
      const commandBodies = inspected.manifest.components.commands.map(command => {
        const body = readFileSync(path.join(targetRoot, ...command.file.split('/')), 'utf8');
        if (body.length > MAX_COMMAND_BODY) throw workError(`命令「${command.name}」正文超过 64KB`, 400);
        return { ...command, body };
      });

      for (const row of commandsBefore) db.delete(COMMAND_KIND, row.id);
      const commandRecords = commandBodies.map(command => {
        const record = {
          id: randomUUID(),
          pluginId,
          pluginName,
          name: command.name,
          description: command.description || '',
          body: command.body,
          scope: resolved.scope,
          ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
          ownerId,
          enabled: true,
          createdAt: stamp,
          updatedAt: stamp,
        };
        db.put(COMMAND_KIND, record);
        return { id: record.id, name: record.name };
      });

      // 新版本清单不再包含的旧技能也要从工作区移走（保留备份），
      // 否则它们会变成无主目录：卸载插件时已查不到组件，永远不会被清理。
      const nextSkillTargets = new Set(created.map(item => path.resolve(item.target)));
      const staleSkills = existing
        ? (existing.components?.skills || []).filter(item => item?.targetPath && !nextSkillTargets.has(path.resolve(item.targetPath)))
        : [];
      for (const skill of staleSkills) {
        const result = removeSkillFiles({ target: skill.targetPath, name: skill.name });
        if (result.removed) removedSkills.push({ target: skill.targetPath, backup: result.backup, name: skill.name });
      }

      if (store?.config) saveMcpConfig(store, ownerId, nextMcp);

      const record = {
        id: pluginId,
        pluginId: pluginName,
        name: pluginName,
        displayName: inspected.manifest.displayName,
        description: inspected.manifest.description,
        version: inspected.manifest.version,
        digest: meta.digest,
        scope: resolved.scope,
        ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
        ownerId,
        enabled: existing ? existing.enabled !== false : true,
        targetPath: targetRoot,
        components: {
          skills: created.map(item => ({
            name: item.skill.name,
            description: item.skill.description || '',
            targetPath: item.target,
            files: item.files,
          })),
          commands: commandRecords,
          mcp: mcpRecords,
        },
        source: { type: 'market', url: remoteBase() || 'local' },
        files: inspected.files,
        installedAt: existing?.installedAt || stamp,
        updatedAt: stamp,
        ...(rootBackup ? { backup: rootBackup } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
      delete record.missing;
      db.put(KIND, record);
      try { rmSync(staging, { recursive: true, force: true }); } catch { /* staging 已被 rename。 */ }
      return { plugin: publicPlugin(record), ...(warnings.length ? { warnings } : {}) };
    } catch (error) {
      // 回滚：先恢复被移除的旧技能，再撤销本次写入的技能目录，最后恢复插件目录与命令/MCP。
      for (const item of removedSkills.reverse()) {
        try {
          if (item.backup && !existsSync(item.target) && existsSync(item.backup)) renameSync(item.backup, item.target);
        } catch { /* 尽力恢复，失败时保留下面的错误。 */ }
      }
      for (const item of created.reverse()) {
        try {
          if (item.backup) {
            if (!existsSync(item.backup)) continue;
            if (existsSync(item.target)) rmSync(item.target, { recursive: true, force: true });
            renameSync(item.backup, item.target);
          } else {
            rmSync(item.target, { recursive: true, force: true });
          }
        } catch { /* 尽力恢复，失败时保留下面的错误。 */ }
      }
      if (rootInstalled) {
        try {
          rmSync(targetRoot, { recursive: true, force: true });
          if (rootBackup) renameSync(rootBackup, targetRoot);
        } catch { /* 保留备份路径。 */ }
      }
      try { rmSync(staging, { recursive: true, force: true }); } catch { /* 临时目录清理失败不覆盖原错误。 */ }
      if (store?.config) {
        try { saveMcpConfig(store, ownerId, mcpBefore); } catch { /* 配置恢复失败不覆盖原错误。 */ }
      }
      try {
        for (const row of db.list(COMMAND_KIND).filter(row => row.pluginId === pluginId)) db.delete(COMMAND_KIND, row.id);
        for (const row of commandsBefore) db.put(COMMAND_KIND, row);
      } catch { /* 命令恢复失败不覆盖原错误。 */ }
      throw error;
    }
  }

  function setEnabled(id, enabled) {
    const row = findRow(id);
    const next = { ...row, enabled: Boolean(enabled), updatedAt: now() };
    db.put(KIND, next);
    if (!enabled && store?.config) {
      const nextMcp = listMcpConfig(store, ownerId).map(item => (item.pluginId === row.id ? { ...item, enabled: false } : item));
      saveMcpConfig(store, ownerId, nextMcp);
    }
    return { plugin: publicPlugin(next) };
  }

  function setMcpEnabled(id, enabled) {
    const row = findRow(id);
    if (!store?.config) throw workError('当前环境没有 MCP 配置', 409);
    const nextMcp = listMcpConfig(store, ownerId).map(item => (item.pluginId === row.id ? { ...item, enabled: Boolean(enabled) } : item));
    saveMcpConfig(store, ownerId, nextMcp);
    return { plugin: publicPlugin(row) };
  }

  async function update(id, { confirmChange = false } = {}) {
    const row = findRow(id);
    return install({ name: row.name, scope: row.scope, projectId: row.projectId || '', onConflict: 'overwrite', confirmChange });
  }

  function remove(id) {
    const row = findRow(id);
    for (const skill of row.components?.skills || []) {
      try { removeSkillFiles({ target: skill.targetPath, name: skill.name }); } catch { /* 已缺失时继续清理注册表。 */ }
    }
    for (const command of db.list(COMMAND_KIND).filter(item => item.pluginId === row.id)) db.delete(COMMAND_KIND, command.id);
    if (store?.config) saveMcpConfig(store, ownerId, listMcpConfig(store, ownerId).filter(item => item.pluginId !== row.id));
    let backup = '';
    try { if (existsSync(row.targetPath) && statSync(row.targetPath).isDirectory()) backup = backupPath(row.targetPath, row.name); }
    catch { /* 目录已不可访问时仍删除注册表。 */ }
    db.delete(KIND, row.id);
    return { id: row.id, removed: true, backup };
  }

  function enabledSkillsForProject(projectId) {
    const id = typeof projectId === 'string' ? projectId.trim() : '';
    const picked = new Map();
    for (const row of rows()) {
      if (row.enabled === false || row.missing === true) continue;
      if (row.scope === 'project' && row.projectId !== id) continue;
      for (const skill of row.components?.skills || []) {
        const file = path.join(skill.targetPath, 'SKILL.md');
        if (!existsSync(file)) continue;
        if (!picked.has(skill.name) || row.scope === 'project') {
          picked.set(skill.name, {
            id: `${row.id}:${skill.name}`,
            name: skill.name,
            description: skill.description || '',
            path: file,
            scope: row.scope,
            pluginId: row.id,
            version: row.version,
          });
        }
      }
    }
    return [...picked.values()];
  }

  function commands(projectId) {
    const id = typeof projectId === 'string' ? projectId.trim() : '';
    const plugins = new Map(rows().map(row => [row.id, row]));
    const picked = new Map();
    for (const row of db.list(COMMAND_KIND)) {
      if (row.enabled === false) continue;
      if (row.scope === 'project' && row.projectId !== id) continue;
      const plugin = plugins.get(row.pluginId);
      if (!plugin || plugin.enabled === false || plugin.missing === true) continue;
      const current = picked.get(row.name);
      // 同名命令项目级覆盖全局，避免选择器里出现两个同名项。
      if (!current || (row.scope === 'project' && current.scope !== 'project')) picked.set(row.name, row);
    }
    return [...picked.values()]
      .sort((left, right) => String(left.name).localeCompare(String(right.name)))
      .map(row => ({
        id: row.id,
        name: row.name,
        description: row.description || '',
        body: row.body,
        pluginId: row.pluginId,
        pluginName: row.pluginName || '',
        scope: row.scope,
        projectId: row.projectId || null,
      }));
  }

  function readSkill(projectId, name) {
    const skill = enabledSkillsForProject(projectId).find(item => item.name === name);
    if (!skill) throw workError(`没有找到已启用的技能「${name}」`, 404);
    let realFile;
    let realDir;
    try {
      realFile = realpathSync(skill.path);
      realDir = realpathSync(path.dirname(skill.path));
    } catch {
      throw workError('技能文件已经不存在，请重新安装插件', 409);
    }
    if (path.basename(realFile) !== 'SKILL.md' || !realFile.startsWith(realDir + path.sep)) throw workError('技能路径不合法', 403);
    if (!statSync(realFile).isFile()) throw workError('技能正文不是普通文件', 400);
    const content = readFileSync(realFile, 'utf8');
    const truncated = content.length > MAX_SKILL_BODY;
    return {
      name: skill.name,
      path: skill.path,
      ...(skill.version ? { version: skill.version } : {}),
      content: truncated ? content.slice(0, MAX_SKILL_BODY) : content,
      ...(truncated ? { truncated: true, hint: '技能正文过长，已截断到 32KB。' } : {}),
    };
  }

  async function publish(buffer, { changelog = '' } = {}) {
    if (remoteBase()) throw workError('当前实例从远端读取插件市场，不能在这里发布', 409);
    const inspected = await inspectPackage(buffer);
    const result = await local().publish({
      manifest: inspected.manifest,
      buffer,
      files: inspected.files,
      digest: inspected.digest,
      changelog,
    });
    return { ...result, packageUrl: `/api/market/packages/${encodeURIComponent(inspected.manifest.name)}/${encodeURIComponent(inspected.manifest.version)}.zip` };
  }

  function packageFile(name, version) {
    const pluginName = safePluginName(name);
    const pluginVersion = safeVersion(version);
    const plugin = local().get(pluginName);
    const meta = plugin.versions.find(item => item.version === pluginVersion);
    if (!meta) throw workError('插件版本不存在', 404);
    return { file: local().packagePath(pluginName, pluginVersion), digest: meta.digest, size: meta.size };
  }

  return {
    catalog,
    detail,
    install,
    update,
    remove,
    listInstalled,
    setEnabled,
    setMcpEnabled,
    enabledSkillsForProject,
    commands,
    readSkill,
    publish,
    packageFile,
    marketDir: marketRoot,
    remoteConfigured: () => Boolean(remoteBase()),
  };
}
