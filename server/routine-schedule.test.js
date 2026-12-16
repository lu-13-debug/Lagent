import test from 'node:test';
import assert from 'node:assert/strict';
import { nextCronAt, nextDailyAt, nextScheduleAt, localDateTimeToInstant, normalizeTimeZone, parseCron } from './work/routine-schedule.js';

const iso = ms => new Date(ms).toISOString();

test('cron 只接受 5 段，并展开列表、范围与步长', () => {
  const parsed = parseCron('*/15 9-10 * * 1-5');
  assert.deepEqual(parsed.minutes, [0, 15, 30, 45]);
  assert.deepEqual(parsed.hours, [9, 10]);
  assert.deepEqual(parsed.dows, [1, 2, 3, 4, 5]);
  assert.throws(() => parseCron('0 0 9 * * *'), { status: 400 });
  assert.throws(() => parseCron('61 * * * *'), { status: 400 });
  assert.throws(() => parseCron('* * *'), { status: 400 });
});

test('默认时区 Asia/Shanghai，非法 IANA 直接拒绝', () => {
  assert.equal(normalizeTimeZone(''), 'Asia/Shanghai');
  assert.equal(normalizeTimeZone('America/New_York'), 'America/New_York');
  assert.throws(() => normalizeTimeZone('Mars/Olympus'), { status: 400 });
});

test('cron 按指定时区计算下一次，不受服务器本地时区影响', () => {
  const from = Date.parse('2026-01-01T00:00:00.000Z'); // 上海 08:00
  assert.equal(iso(nextCronAt('0 9 * * *', 'Asia/Shanghai', from)), '2026-01-01T01:00:00.000Z');
  assert.equal(iso(nextCronAt('*/15 9 * * *', 'Asia/Shanghai', from)), '2026-01-01T01:00:00.000Z');
});

test('每日时间跨 DST 仍落在当地 09:00', () => {
  const before = Date.parse('2026-03-07T12:00:00.000Z'); // 纽约 07:00 EST
  const first = nextDailyAt('09:00', 'America/New_York', before);
  assert.equal(iso(first), '2026-03-07T14:00:00.000Z'); // 09:00 EST
  const second = nextDailyAt('09:00', 'America/New_York', first);
  assert.equal(iso(second), '2026-03-08T13:00:00.000Z'); // 09:00 EDT，偏移少 1 小时
});

test('固定日期按北京时间计算，只返回将来的时间', () => {
  const from = Date.parse('2026-12-16T01:00:00.000Z'); // 上海 2026-12-16 09:00
  assert.equal(iso(nextScheduleAt({ kind: 'date', at: '2026-12-16T09:30' }, from)), '2026-12-16T01:30:00.000Z');
  assert.equal(iso(localDateTimeToInstant('2026-12-16T09:30')), '2026-12-16T01:30:00.000Z');
  // 已经过去的固定日期不再安排下一次。
  assert.equal(nextScheduleAt({ kind: 'date', at: '2026-12-16T08:59' }, from), null);
  assert.equal(nextScheduleAt({ kind: 'date', at: '2026-12-16T09:00' }, from), null);
  assert.throws(() => localDateTimeToInstant('2026-02-30T09:00'), { status: 400 });
  assert.throws(() => localDateTimeToInstant('2026-12-16 09:30'), { status: 400 });
});
