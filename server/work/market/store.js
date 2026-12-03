import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { workError } from '../domain.js';
import { compareVersions, safePluginName, safeVersion } from './manifest.js';

const INDEX_FILE = 'index.json';
const EMPTY_INDEX = () => ({ version: 1, updatedAt: '', plugins: {} });

function normalizeIndex(raw) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const plugins = body.plugins && typeof body.plugins === 'object' && !Array.isArray(body.plugins) ? body.plugins : {};
  return { version: 1, updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : '', plugins };
}

function latestOf(plugin) {
  const versions = Object.keys(plugin?.versions || {});
  return versions.sort(compareVersions).pop() || '';
}

export function createMarketStore({ dir, now = () => new Date().toISOString() } = {}) {
  if (!dir) throw new TypeError('市场存储需要目录');
  const root = path.resolve(dir);
  const indexPath = path.join(root, INDEX_FILE);
  let queue = Promise.resolve();

  const serialize = task => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  function readIndex() {
    try { return normalizeIndex(JSON.parse(readFileSync(indexPath, 'utf8'))); }
    catch { return EMPTY_INDEX(); }
  }

  function writeIndex(index) {
    mkdirSync(root, { recursive: true });
    const next = { version: 1, updatedAt: now(), plugins: index.plugins };
    const temp = path.join(root, `.index-${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(next, null, 2));
    renameSync(temp, indexPath);
    return next;
  }

  function packagePath(name, version) {
    const pluginName = safePluginName(name);
    const pluginVersion = safeVersion(version);
    return path.join(root, 'packages', pluginName, `${pluginVersion}.zip`);
  }

  function summary(plugin) {
    const versions = Object.values(plugin.versions || {}).map(value => ({
      version: value.version,
      digest: value.digest,
      size: value.size,
      fileCount: value.fileCount,
      publishedAt: value.publishedAt,
      ...(value.changelog ? { changelog: value.changelog } : {}),
      ...(value.minLagent ? { minLagent: value.minLagent } : {}),
      components: value.manifest?.components || { skills: [], commands: [], mcp: [] },
    })).sort((left, right) => compareVersions(right.version, left.version));
    return {
      name: plugin.name,
      displayName: plugin.displayName || plugin.name,
      description: plugin.description || '',
      author: plugin.author || '',
      license: plugin.license || '',
      tags: Array.isArray(plugin.tags) ? plugin.tags : [],
      latest: plugin.latest || versions[0]?.version || '',
      versions,
      createdAt: plugin.createdAt || '',
      updatedAt: plugin.updatedAt || '',
    };
  }

  function list({ query = '' } = {}) {
    const needle = String(query || '').trim().toLowerCase().slice(0, 80);
    const values = Object.values(readIndex().plugins)
      .filter(plugin => !needle || [plugin.name, plugin.displayName, plugin.description, plugin.author, ...(plugin.tags || [])]
        .filter(Boolean).join(' ').toLowerCase().includes(needle))
      .map(summary)
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    return values;
  }

  function get(name) {
    const plugin = readIndex().plugins[safePluginName(name)];
    if (!plugin) throw workError('插件不存在', 404);
    return summary(plugin);
  }

  function has(name) {
    return Boolean(readIndex().plugins[name]);
  }

  function readPackage(name, version) {
    const file = packagePath(name, version);
    if (!existsSync(file)) throw workError('插件包不存在', 404);
    return readFileSync(file);
  }

  function publish({ manifest, buffer, files, digest, changelog = '' }) {
    return serialize(() => {
      if (!manifest?.name || !manifest?.version) throw workError('插件清单不完整', 400);
      const index = readIndex();
      const existing = index.plugins[manifest.name];
      const current = existing?.versions?.[manifest.version];
      if (current) {
        if (current.digest === digest) return { created: false, plugin: summary(existing), version: current };
        throw workError('这个版本号已经发布过，内容不同；请升级版本号', 409);
      }
      const file = packagePath(manifest.name, manifest.version);
      mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temp, buffer);
      renameSync(temp, file);
      const stamp = now();
      const versionRecord = {
        version: manifest.version,
        digest,
        size: buffer.length,
        fileCount: files.length,
        publishedAt: stamp,
        ...(changelog ? { changelog: String(changelog).slice(0, 2000) } : {}),
        ...(manifest.minLagent ? { minLagent: manifest.minLagent } : {}),
        manifest,
        files,
      };
      const plugin = existing || {
        name: manifest.name,
        displayName: manifest.displayName,
        description: manifest.description,
        author: manifest.author,
        license: manifest.license,
        tags: manifest.tags || [],
        createdAt: stamp,
        versions: {},
      };
      plugin.displayName = manifest.displayName;
      plugin.description = manifest.description;
      plugin.author = manifest.author;
      plugin.license = manifest.license;
      plugin.tags = manifest.tags || plugin.tags || [];
      plugin.versions = { ...(plugin.versions || {}), [manifest.version]: versionRecord };
      plugin.latest = latestOf(plugin);
      plugin.updatedAt = stamp;
      index.plugins[manifest.name] = plugin;
      const written = writeIndex(index);
      return { created: !existing, plugin: summary(written.plugins[manifest.name]), version: versionRecord };
    });
  }

  function removeVersion(name, version) {
    return serialize(() => {
      const pluginName = safePluginName(name);
      const pluginVersion = safeVersion(version);
      const index = readIndex();
      const plugin = index.plugins[pluginName];
      if (!plugin?.versions?.[pluginVersion]) throw workError('版本不存在', 404);
      delete plugin.versions[pluginVersion];
      try { rmSync(packagePath(pluginName, pluginVersion), { force: true }); } catch { /* 包文件删除失败不阻塞索引。 */ }
      if (!Object.keys(plugin.versions).length) delete index.plugins[pluginName];
      else { plugin.latest = latestOf(plugin); plugin.updatedAt = now(); }
      writeIndex(index);
      return { name: pluginName, version: pluginVersion, removed: true };
    });
  }

  return { dir: root, list, get, has, readPackage, packagePath, publish, removeVersion, _readIndex: readIndex };
}
