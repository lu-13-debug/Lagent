import { stringFlag } from './args.mjs';
import { createClient } from './client.mjs';
import { readSession } from './session.mjs';

// 地址与凭据优先级：显式参数 > 环境变量 > 登录会话 > 本地默认。
export function resolveContext({ flags = {}, env = process.env, fetchImpl } = {}) {
  const session = readSession(env);
  const baseUrl = String(stringFlag(flags, 'url', '') || env.LAGENT_URL || session?.url || 'http://127.0.0.1:3001').replace(/\/+$/, '');
  const token = stringFlag(flags, 'token', '') || env.LAGENT_TOKEN || '';
  // 登录 Cookie 只在同一地址下使用，避免把云端会话发给本地或另一台服务器。
  const cookie = !token && session?.cookie && (!session.url || session.url === baseUrl) ? session.cookie : '';
  return {
    baseUrl,
    token,
    cookie,
    session,
    client: createClient({ baseUrl, cookie, token, fetchImpl })
  };
}
