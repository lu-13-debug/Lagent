// 定时任务的固定日期统一按北京时间（Asia/Shanghai，UTC+8）选择与展示，跟随电脑时钟。
export const ROUTINE_TIME_ZONE = 'Asia/Shanghai';
const OFFSET_MS = 8 * 60 * 60 * 1000;

export type BeijingTimeParts = { year: number; month: number; day: number; hour: number; minute: number };

export function beijingNow(input: Date | number = new Date()): BeijingTimeParts {
  const date = new Date((typeof input === 'number' ? input : input.getTime()) + OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

export function formatWallClock(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value || '');
  if (!match) return value || '';
  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日 ${match[4]}:${match[5]}（北京时间）`;
}

function instantOf(year: number, month: number, day: number, hour: number, minute: number) {
  const ms = Date.UTC(year, month - 1, day, hour, minute) - OFFSET_MS;
  const check = new Date(ms + OFFSET_MS);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  return ms;
}

function pad(value: number) { return String(value).padStart(2, '0'); }

export function defaultRoutineDate(now = Date.now(), leadMs = 5 * 60 * 1000) {
  const parts = beijingNow(now + leadMs);
  return { month: parts.month, day: parts.day, time: `${pad(parts.hour)}:${pad(parts.minute)}` };
}

export function buildBeijingDateSchedule(month: number, day: number, time: string, now = Date.now()): { ok: true; at: string; tz: string } | { ok: false; error: string } {
  if (!Number.isInteger(month) || month < 1 || month > 12) return { ok: false, error: '请选择 1-12 月' };
  if (!Number.isInteger(day) || day < 1 || day > 31) return { ok: false, error: '请选择 1-31 日' };
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time || '');
  if (!match) return { ok: false, error: '请选择时间（时:分）' };
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const currentYear = beijingNow(now).year;
  for (let year = currentYear; year <= currentYear + 4; year++) {
    const instant = instantOf(year, month, day, hour, minute);
    if (instant === null || instant <= now) continue;
    return { ok: true, at: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`, tz: ROUTINE_TIME_ZONE };
  }
  return { ok: false, error: '所选日期不存在，请检查月份和日期' };
}
