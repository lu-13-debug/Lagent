import { useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';
export const BOOT_APPEARANCE_KEY = 'lagent:appearance:boot:v1';

export function resolveTheme(mode: ThemeMode, prefersDark = false): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return prefersDark ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode): 'light' | 'dark' {
  const prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = resolveTheme(mode, prefersDark);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeFix = '';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#111214' : '#F3F4F6');
  try { localStorage.setItem(BOOT_APPEARANCE_KEY, JSON.stringify({ theme: mode, view: 'concise' })); } catch { /* 忽略。 */ }
  try { window.LagentShell?.setTheme?.(theme); } catch { /* 旧外壳没有主题桥接。 */ }
  return theme;
}

export function readThemeMode(storage: Pick<Storage, 'getItem'> = localStorage): ThemeMode {
  try {
    const stored = JSON.parse(storage.getItem(BOOT_APPEARANCE_KEY) || 'null') as { theme?: string } | null;
    if (stored?.theme === 'system' || stored?.theme === 'dark' || stored?.theme === 'light') return stored.theme;
  } catch { /* 读不到时使用默认深色。 */ }
  return 'dark';
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => readThemeMode());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const setMode = (next: ThemeMode) => { setModeState(next); setTheme(applyTheme(next)); };
  useEffect(() => {
    if (mode !== 'system' || typeof matchMedia !== 'function') return;
    const media = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setTheme(applyTheme('system'));
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [mode]);
  const toggle = () => setMode(theme === 'dark' ? 'light' : 'dark');
  return { theme, mode, setMode, toggle };
}
