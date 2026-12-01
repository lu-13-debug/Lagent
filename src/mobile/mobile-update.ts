// 手机端页面随云端前端一起发布：把构建时的版本和服务端 /api/runtime 对比，
// 发现新版本就让用户刷新；预发布等非常规版本号一律不提示，避免误报。
// Android 外壳也是从服务器加载本页，页面会自己变成新版本，所以 APK 需要单独提示：
// 新外壳通过 LagentShell.version() 暴露版本；没有桥接的 Android WebView 视为旧外壳。

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isNewerVersion(remote: string, local: string): boolean {
  const parse = (value: string) => semver.test(value) ? value.split('.').map(Number) : null;
  const next = parse(remote);
  const current = parse(local);
  if (!next || !current) return false;
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== current[index]) return next[index] > current[index];
  }
  return false;
}

export function shellVersion(bridge: { version?: () => unknown } | null | undefined): string | null {
  if (!bridge || typeof bridge.version !== 'function') return null;
  try {
    const value = bridge.version();
    return typeof value === 'string' && semver.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function isAndroidShell(userAgent: string, bridge?: unknown): boolean {
  if (bridge) return true;
  return /Android/i.test(userAgent) && /;\s*wv\)/i.test(userAgent);
}

export function checkShellUpdate(local: string | null, remote: string, apk: string): { version: string; apk: string } | null {
  if (!semver.test(remote) || !/^https:\/\//.test(apk)) return null;
  // 读不到版本说明是加桥接前的旧外壳，按 0.0.0 处理，确保旧手机也能收到提示。
  return isNewerVersion(remote, local ?? '0.0.0') ? { version: remote, apk } : null;
}

export async function checkMobileUpdate(local: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const response = await fetchImpl('/api/runtime', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  const remote = typeof body?.version === 'string' ? body.version : '';
  return isNewerVersion(remote, local) ? remote : null;
}
