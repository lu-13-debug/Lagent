import { workError } from '../domain.js';
import { isAllowedMcpCommand } from '../mcp-client.js';

export const MANIFEST_FILE = 'lagent-plugin.json';
export const PLUGIN_NAME = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const PLUGIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,64})?$/;
const COMPONENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MCP_NAME = /^[A-Za-z0-9_-]{1,40}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,80}$/;

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function safePluginName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!PLUGIN_NAME.test(name)) throw workError('插件名只能是小写字母、数字、点、下划线和短横线，且不能以符号开头', 400);
  return name;
}

export function safeVersion(value) {
  const version = typeof value === 'string' ? value.trim() : '';
  if (!PLUGIN_VERSION.test(version)) throw workError('插件版本必须是 SemVer，例如 1.0.0', 400);
  return version;
}

/** 包内路径只允许普通相对路径；拒绝穿越、盘符、协议与隐藏敏感目录。 */
export function safeRelativePath(value, { max = 200 } = {}) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || raw.length > max || raw.includes('\0')) throw workError('插件包里有非法文件路径', 400);
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) throw workError('插件包路径不能是绝对路径', 400);
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw workError('插件包路径不能包含上级目录', 400);
    if (/^(node_modules|\.git|\.svn|__pycache__)$/i.test(part)) throw workError(`插件包不能包含 ${part} 目录`, 400);
  }
  return parts.join('/');
}

export function compareVersions(left, right) {
  const parse = value => {
    const match = PLUGIN_VERSION.exec(String(value || '').trim());
    if (!match) return null;
    return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: (match[4] || '').split('.').filter(Boolean) };
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1;
  }
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const leftPart = a.pre[index];
    const rightPart = b.pre[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumber = /^\d+$/.test(leftPart);
    const rightNumber = /^\d+$/.test(rightPart);
    if (leftNumber && rightNumber) {
      const diff = Number(leftPart) - Number(rightPart);
      if (diff) return diff > 0 ? 1 : -1;
    } else if (leftNumber !== rightNumber) {
      return leftNumber ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart > rightPart ? 1 : -1;
    }
  }
  return 0;
}

export const versionAtLeast = (current, minimum) => compareVersions(current, minimum) >= 0;

const skillEntry = (raw, index) => {
  const body = typeof raw === 'string' ? { path: raw } : (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null);
  if (!body) throw workError(`第 ${index + 1} 个技能配置无效`, 400);
  const skillPath = safeRelativePath(body.path);
  const fallback = skillPath.split('/').filter(Boolean).pop() || '';
  const name = text(body.name, 64) || fallback;
  if (!COMPONENT_NAME.test(name)) throw workError(`技能名「${name}」不合法`, 400);
  return { name, description: text(body.description, 400), path: skillPath };
};

const commandEntry = (raw, index) => {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) throw workError(`第 ${index + 1} 个命令配置无效`, 400);
  const name = text(body.name, 64);
  if (!COMPONENT_NAME.test(name)) throw workError(`命令名「${name}」不合法`, 400);
  const file = safeRelativePath(body.file);
  if (!/\.md$/i.test(file)) throw workError(`命令「${name}」必须指向 .md 文件`, 400);
  return { name, description: text(body.description, 300), file };
};

const mcpEntry = (raw, index) => {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) throw workError(`第 ${index + 1} 个 MCP 配置无效`, 400);
  const name = text(body.name, 40);
  if (!MCP_NAME.test(name)) throw workError(`MCP 名称「${name}」不合法`, 400);
  const command = text(body.command, 500);
  if (!isAllowedMcpCommand(command)) throw workError(`MCP「${name}」使用了不允许的命令`, 400);
  const args = Array.isArray(body.args) ? body.args.filter(item => typeof item === 'string' && item.length <= 500 && !item.includes('\0')).slice(0, 30) : [];
  const envKeys = Array.isArray(body.envKeys) ? [...new Set(body.envKeys.filter(key => typeof key === 'string' && ENV_KEY.test(key)))].slice(0, 20) : [];
  return { name, description: text(body.description, 300), command, args, envKeys };
};

/** 规范化并校验插件清单；返回值就是市场与安装器共同使用的唯一格式。 */
export function normalizeManifest(raw) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (Number(body.schema) !== 1) throw workError('插件清单 schema 必须为 1', 400);
  const name = safePluginName(body.name);
  const version = safeVersion(body.version);
  const displayName = text(body.displayName, 80) || name;
  const description = text(body.description, 1000);
  const license = text(body.license, 80);
  if (!license) throw workError('插件清单必须声明 license', 400);
  const minLagent = text(body.minLagent, 40) || '';
  if (minLagent && !PLUGIN_VERSION.test(minLagent)) throw workError('minLagent 必须是 SemVer', 400);
  const components = body.components && typeof body.components === 'object' && !Array.isArray(body.components) ? body.components : {};

  const skills = (Array.isArray(components.skills) ? components.skills : []).slice(0, 64).map(skillEntry);
  const commands = (Array.isArray(components.commands) ? components.commands : []).slice(0, 50).map(commandEntry);
  const mcp = (Array.isArray(components.mcp) ? components.mcp : []).slice(0, 10).map(mcpEntry);

  const names = new Set();
  for (const skill of skills) {
    if (names.has(`skill:${skill.name}`)) throw workError(`技能名重复：${skill.name}`, 400);
    names.add(`skill:${skill.name}`);
  }
  for (const command of commands) {
    if (names.has(`command:${command.name}`)) throw workError(`命令名重复：${command.name}`, 400);
    names.add(`command:${command.name}`);
  }
  for (const server of mcp) {
    if (names.has(`mcp:${server.name}`)) throw workError(`MCP 名称重复：${server.name}`, 400);
    names.add(`mcp:${server.name}`);
  }

  return {
    schema: 1,
    name,
    version,
    displayName,
    description,
    author: text(body.author, 80),
    license,
    ...(minLagent ? { minLagent } : {}),
    ...(Array.isArray(body.tags) ? { tags: [...new Set(body.tags.filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim().slice(0, 24)))].slice(0, 8) } : {}),
    components: { skills, commands, mcp },
  };
}
