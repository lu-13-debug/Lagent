// 手机端页面随云端前端一起发布：把构建时的版本和服务端 /api/runtime 对比，
// 发现新版本就让用户刷新；预发布等非常规版本号一律不提示，避免误报。

export function isNewerVersion(remote: string, local: string): boolean {
  const parse = (value: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ? value.split('.').map(Number) : null;
  const next = parse(remote);
  const current = parse(local);
  if (!next || !current) return false;
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== current[index]) return next[index] > current[index];
  }
  return false;
}

export async function checkMobileUpdate(local: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const response = await fetchImpl('/api/runtime', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  const remote = typeof body?.version === 'string' ? body.version : '';
  return isNewerVersion(remote, local) ? remote : null;
}
