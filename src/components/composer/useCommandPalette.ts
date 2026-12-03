import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { WorkCommandPalette, WorkCommandPaletteGroup } from '../../superagent';

const CACHE_TTL_MS = 30_000;
const MCP_RETRY_MS = 1_200;
const MCP_RETRIES = 3;
const cache = new Map<string, { at: number; data: WorkCommandPalette }>();

// 命令面板数据由服务端合并五类来源；这里只做缓存与后台补拉，打开菜单时直接读内存。
export function useCommandPalette({ projectId, enabled }: { projectId?: string; enabled: boolean }) {
  const key = projectId || '';
  const cached = cache.get(key);
  const [groups, setGroups] = useState<WorkCommandPaletteGroup[]>(cached && Date.now() - cached.at < CACHE_TTL_MS ? cached.data.groups : []);
  const [mcpError, setMcpError] = useState('');
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const retries = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); };
  }, []);

  const load = useCallback(async () => {
    if (!enabled) return;
    const id = ++requestId.current;
    setLoading(true);
    try {
      const data = await api.workCommandPalette(projectId);
      if (!alive.current || id !== requestId.current) return;
      cache.set(key, { at: Date.now(), data });
      setGroups(data.groups);
      setMcpError(data.mcpError || '');
      setLoading(false);
      // 第一次打开时 MCP 提示可能还在后台连接；补拉几次，不阻塞首屏。
      if (data.mcpPending && retries.current < MCP_RETRIES) {
        retries.current += 1;
        timer.current = setTimeout(() => { void load(); }, MCP_RETRY_MS);
      }
    } catch {
      if (!alive.current || id !== requestId.current) return;
      setLoading(false);
    }
  }, [enabled, key, projectId]);

  useEffect(() => {
    retries.current = 0;
    const entry = cache.get(key);
    setGroups(entry && Date.now() - entry.at < CACHE_TTL_MS ? entry.data.groups : []);
    void load();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [key, load]);

  return { groups, mcpError, loading, reload: load };
}
