// 右坞的纯状态：宽度边界、tab 合法性、按任务持久化。组件与单测共用这一份规则。
export const RAIL_WIDTH_MIN = 300;
export const RAIL_WIDTH_DEFAULT = 300;
export const RAIL_WIDTH_WIDE = 480;
export const RAIL_WIDTH_MAX = 720;
export const CHAT_MIN_WIDTH = 520;

// 工作台只保留 结果 / 变更 / 产物 / 上下文；「上下文」里的追问追加到同一条会话。
export const RAIL_TABS = ['results', 'changes', 'artifacts', 'context'] as const;
export type RailTab = (typeof RAIL_TABS)[number];

export interface RailState {
  tab: RailTab;
  width: number;
  previewPath: string | null;
}

export const RAIL_STATE_DEFAULT: RailState = { tab: 'results', width: RAIL_WIDTH_DEFAULT, previewPath: null };

const RAIL_STORAGE_PREFIX = 'lagent.rail.v1.';

// 旧版 tab 名迁移到新的四个 tab，刷新后仍能落到对应位置。
const RAIL_TAB_ALIASES: Record<string, RailTab> = {
  inbox: 'results',
  tasks: 'results',
  files: 'artifacts',
  changes: 'changes',
  followup: 'context'
};

export function railStorageKey(taskKey: string) {
  return `${RAIL_STORAGE_PREFIX}${encodeURIComponent(taskKey || 'default')}`;
}

// 宽度同时受上下限与「对话区不少于 520」约束；可用空间不够时退回最小宽度。
export function clampRailWidth(width: number, availableMax = RAIL_WIDTH_MAX) {
  const upper = Math.max(RAIL_WIDTH_MIN, Math.min(RAIL_WIDTH_MAX, Math.floor(availableMax)));
  const value = Number.isFinite(width) ? Math.round(width) : RAIL_WIDTH_DEFAULT;
  return Math.max(RAIL_WIDTH_MIN, Math.min(upper, value));
}

export function railWidthLimit(shellWidth: number, sidebarWidth: number, edgeWidth = 48) {
  return Math.min(RAIL_WIDTH_MAX, Math.floor(shellWidth - sidebarWidth - edgeWidth - CHAT_MIN_WIDTH));
}

function isRailTab(value: unknown): value is RailTab {
  return typeof value === 'string' && (RAIL_TABS as readonly string[]).includes(value);
}

function normalizeRailTab(value: unknown): RailTab {
  if (isRailTab(value)) return value;
  if (typeof value === 'string' && RAIL_TAB_ALIASES[value]) return RAIL_TAB_ALIASES[value];
  return RAIL_STATE_DEFAULT.tab;
}

export function readRailState(storage: Pick<Storage, 'getItem'>, taskKey: string): RailState {
  try {
    const raw = storage.getItem(railStorageKey(taskKey));
    if (!raw) return { ...RAIL_STATE_DEFAULT };
    const parsed = JSON.parse(raw) as Partial<RailState> | null;
    if (!parsed || typeof parsed !== 'object') return { ...RAIL_STATE_DEFAULT };
    return {
      tab: normalizeRailTab(parsed.tab),
      width: clampRailWidth(Number(parsed.width)),
      previewPath: typeof parsed.previewPath === 'string' && parsed.previewPath ? parsed.previewPath : null
    };
  } catch {
    return { ...RAIL_STATE_DEFAULT };
  }
}

export function writeRailState(storage: Pick<Storage, 'setItem'>, taskKey: string, state: RailState) {
  try {
    storage.setItem(railStorageKey(taskKey), JSON.stringify({
      tab: isRailTab(state.tab) ? state.tab : RAIL_STATE_DEFAULT.tab,
      width: clampRailWidth(state.width),
      previewPath: state.previewPath || null
    }));
  } catch {
    // 隐私模式下只保留本次会话，不阻塞交互。
  }
}
