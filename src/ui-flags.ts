import { useSyncExternalStore } from 'react';

// 前端灰度开关：默认打开；回退时可单独关闭，行为回到 1.4.9。
// 支持 URL 覆盖（?ui.railWorkbench=0）与显示设置里的开关，便于回滚和 e2e。
export type UiFlag = 'shellV2' | 'railWorkbench' | 'slashCommands' | 'attachments' | 'iaVisual';

const STORAGE_KEY = 'lagent.ui-flags.v1';
// iaVisual 是 2.0 的暖色视觉层；3.0 控制面默认不叠加它，?ui.iaVisual=1 可回看。
const DEFAULTS: Record<UiFlag, boolean> = { shellV2: true, railWorkbench: true, slashCommands: true, attachments: true, iaVisual: false };
const FLAGS = Object.keys(DEFAULTS) as UiFlag[];
const listeners = new Set<() => void>();
let snapshot: Record<UiFlag, boolean> | null = null;

function readStoredFlags(): Partial<Record<UiFlag, boolean>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Record<string, unknown>;
    const result: Partial<Record<UiFlag, boolean>> = {};
    for (const flag of FLAGS) if (typeof parsed[flag] === 'boolean') result[flag] = parsed[flag] as boolean;
    return result;
  } catch {
    return {};
  }
}

function queryOverride(flag: UiFlag): boolean | undefined {
  if (typeof window === 'undefined') return undefined;
  const raw = new URLSearchParams(window.location.search).get(`ui.${flag}`);
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return undefined;
}

export function getUiFlags(): Record<UiFlag, boolean> {
  if (snapshot) return snapshot;
  const stored = readStoredFlags();
  const next = { ...DEFAULTS };
  for (const flag of FLAGS) {
    const forced = queryOverride(flag);
    if (forced !== undefined) next[flag] = forced;
    else if (stored[flag] !== undefined) next[flag] = stored[flag]!;
  }
  snapshot = next;
  return snapshot;
}

export function setUiFlag(flag: UiFlag, enabled: boolean) {
  snapshot = { ...getUiFlags(), [flag]: enabled };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); } catch { /* 隐私模式仅本次生效。 */ }
  for (const listener of listeners) listener();
}

export function subscribeUiFlags(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUiFlag(flag: UiFlag) {
  return useSyncExternalStore(subscribeUiFlags, () => getUiFlags()[flag], () => DEFAULTS[flag]);
}
