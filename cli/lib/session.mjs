import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// 会话文件只保存地址与 Cookie，不保存密码。
// 路径：LAGENT_CLI_SESSION > %APPDATA%\Lagent\cli-session.json > ~/.config/lagent/cli-session.json
export function sessionPath(env = process.env) {
  if (env.LAGENT_CLI_SESSION) return path.resolve(env.LAGENT_CLI_SESSION);
  if (process.platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'Lagent', 'cli-session.json');
  const config = env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(config, 'lagent', 'cli-session.json');
}

export function readSession(env = process.env) {
  const file = sessionPath(env);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      url: typeof parsed.url === 'string' ? parsed.url.replace(/\/+$/, '') : '',
      cookie: typeof parsed.cookie === 'string' ? parsed.cookie : '',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : ''
    };
  } catch { return null; }
}

export function writeSession({ url, cookie }, env = process.env) {
  const file = sessionPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ url, cookie, savedAt: new Date().toISOString() }, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* Windows 上 chmod 不总是生效。 */ }
  return file;
}

export function clearSession(env = process.env) {
  const file = sessionPath(env);
  try { rmSync(file, { force: true }); return true; } catch { return false; }
}
