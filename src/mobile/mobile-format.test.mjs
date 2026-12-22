import test from 'node:test';
import assert from 'node:assert/strict';

const format = await import('./mobile-format.ts');

test('相对时间在分钟/小时/日期之间切换', () => {
  const now = new Date('2026-12-21T12:00:00+08:00');
  assert.equal(format.relativeTime('2026-12-21T11:59:30+08:00', now), '刚刚');
  assert.equal(format.relativeTime('2026-12-21T11:45:00+08:00', now), '15 分钟前');
  assert.equal(format.relativeTime('2026-12-21T09:00:00+08:00', now), '3 小时前');
  assert.equal(format.relativeTime('', now), '—');
  assert.match(format.relativeTime('2026-12-19T09:00:00+08:00', now), /12\/19/);
});

test('计数与 token 使用千分位和紧凑单位', () => {
  assert.equal(format.formatCount(12345), '12,345');
  assert.equal(format.formatTokens(999), '999');
  assert.equal(format.formatTokens(34567), '34.6k');
  assert.equal(format.formatTokens(2_340_000), '2.3M');
  assert.equal(format.formatTokens(-5), '0');
});

test('日期 kicker 与日分组标签稳定', () => {
  const now = new Date('2026-12-21T12:00:00+08:00');
  assert.equal(format.dateKicker(now), '12 月 21 日 · 周一');
  assert.equal(format.dayLabel('2026-12-21T09:00:00+08:00', now), '今天');
  assert.equal(format.dayLabel('2026-12-20T09:00:00+08:00', now), '昨天');
  assert.equal(format.dayLabel('2026-12-18T09:00:00+08:00', now), '12 月 18 日');
  assert.equal(format.dayLabel('', now), '更早');
});
