// 定时语义：cron（5 段）与每日时间都按 IANA 时区计算；不用服务器本地时区，跨 DST 也落在当地钟点。
import { workError } from './domain.js';

export const DEFAULT_ROUTINE_TZ = 'Asia/Shanghai';
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeTimeZone(value, fallback = DEFAULT_ROUTINE_TZ) {
  const tz = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
  } catch {
    throw workError('时区必须是 IANA 名称，例如 Asia/Shanghai', 400);
  }
  return tz;
}

function parseField(raw, min, max, label) {
  const values = new Set();
  for (const part of String(raw).split(',')) {
    if (!part) throw workError(`cron 的${label}字段格式无效`, 400);
    const [base, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw workError(`cron 的${label}步长必须是正整数`, 400);
    let start;
    let end;
    if (base === '*') { start = min; end = max; }
    else if (base.includes('-')) {
      const [left, right] = base.split('-');
      start = Number(left); end = Number(right);
    } else { start = Number(base); end = start; }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw workError(`cron 的${label}字段必须在 ${min}-${max} 之间`, 400);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((left, right) => left - right);
}

export function parseCron(expression) {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) throw workError('cron 必须是 5 段：分 时 日 月 周', 400);
  const dows = parseField(fields[4], 0, 7, '周').map(value => (value === 7 ? 0 : value));
  return {
    minutes: parseField(fields[0], 0, 59, '分'),
    hours: parseField(fields[1], 0, 23, '时'),
    doms: parseField(fields[2], 1, 31, '日'),
    months: parseField(fields[3], 1, 12, '月'),
    dows: [...new Set(dows)].sort((left, right) => left - right),
    domRestricted: fields[2] !== '*',
    dowRestricted: fields[4] !== '*',
  };
}

function partsAt(ts, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(ts);
  const value = key => Number(parts.find(part => part.type === key)?.value);
  return { year: value('year'), month: value('month'), day: value('day'), hour: value('hour'), minute: value('minute'), second: value('second') };
}

function offsetAt(ts, timeZone) {
  const part = partsAt(ts, timeZone);
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - ts;
}

// 当地墙上时间 → UTC；不存在的时刻（春季拨快）返回 null，重复的时刻取较早一次。
function instantOf(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ts = guess - offsetAt(guess, timeZone);
  ts = guess - offsetAt(ts, timeZone);
  const part = partsAt(ts, timeZone);
  if (part.year !== year || part.month !== month || part.day !== day || part.hour !== hour || part.minute !== minute) return null;
  return ts;
}

function shifts(year, month, day, count) {
  const base = new Date(Date.UTC(year, month - 1, day + count));
  return { year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate(), dow: base.getUTCDay() };
}

export function nextDailyAt(at, timeZone, from) {
  const [hour, minute] = String(at).split(':').map(Number);
  const local = partsAt(from, timeZone);
  for (let offset = 0; offset <= 4; offset++) {
    const day = shifts(local.year, local.month, local.day, offset);
    const ts = instantOf(day.year, day.month, day.day, hour, minute, timeZone);
    if (ts !== null && ts > from) return ts;
  }
  throw workError('无法计算下一次每日时间，请检查时区', 400);
}

export function nextCronAt(expression, timeZone, from) {
  const cron = parseCron(expression);
  const local = partsAt(from, timeZone);
  for (let offset = 0; offset <= 366 * 5; offset++) {
    const day = shifts(local.year, local.month, local.day, offset);
    if (!cron.months.includes(day.month)) continue;
    const domMatch = cron.doms.includes(day.day);
    const dowMatch = cron.dows.includes(day.dow);
    const dayMatch = cron.domRestricted && cron.dowRestricted ? (domMatch || dowMatch) : (domMatch && dowMatch);
    if (!dayMatch) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const ts = instantOf(day.year, day.month, day.day, hour, minute, timeZone);
        if (ts !== null && ts > from) return ts;
      }
    }
  }
  return null;
}

export function localDateTimeToInstant(value, timeZone = DEFAULT_ROUTINE_TZ) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) throw workError('固定日期格式应为 YYYY-MM-DDTHH:mm', 400);
  const ts = instantOf(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]), timeZone);
  if (ts === null) throw workError('固定日期不存在，请检查日期与时间', 400);
  return ts;
}

export function nextDateAt(at, timeZone, from) {
  const ts = localDateTimeToInstant(at, timeZone);
  return ts > from ? ts : null;
}

export function nextScheduleAt(schedule, from) {
  if (!schedule || typeof schedule !== 'object') return null;
  if (schedule.kind === 'interval') return from + schedule.intervalMs;
  if (schedule.kind === 'date') return nextDateAt(schedule.at, schedule.tz || DEFAULT_ROUTINE_TZ, from);
  if (schedule.kind === 'daily') return nextDailyAt(schedule.at, schedule.tz || DEFAULT_ROUTINE_TZ, from);
  if (schedule.kind === 'cron') return nextCronAt(schedule.expression, schedule.tz || DEFAULT_ROUTINE_TZ, from);
  return null;
}

export const ROUTINE_MISFIRE = Object.freeze(['skip', 'once', 'catchup-n']);
export function normalizeMisfire(value, fallback = 'once') {
  const raw = value && typeof value === 'object' ? value.mode : value;
  const mode = typeof raw === 'string' ? raw.trim() : fallback;
  if (mode === 'catchup-n') {
    const count = Number(value?.count ?? 3);
    if (!Number.isInteger(count) || count < 1 || count > 20) throw workError('catchup-n 的次数必须在 1-20 之间', 400);
    return { mode, count };
  }
  if (!ROUTINE_MISFIRE.includes(mode)) throw workError('misfire 仅支持 skip/once/catchup-n', 400);
  return { mode, count: 1 };
}
