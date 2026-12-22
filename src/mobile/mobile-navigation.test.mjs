import test from 'node:test';
import assert from 'node:assert/strict';

const nav = await import('./mobile-navigation.ts');

const parse = query => nav.parseMobileRoute(new URLSearchParams(query));

test('五个一级入口与旧深链映射', () => {
  assert.equal(parse('').tab, 'home');
  assert.equal(parse('tab=needs').tab, 'needs');
  assert.equal(parse('tab=inbox').tab, 'needs');
  assert.equal(parse('focus=needs').tab, 'needs');
  assert.equal(parse('tab=tickets').tab, 'runs');
  assert.equal(parse('tab=settings').tab, 'me');
  assert.equal(parse('tab=sessions').tab, 'sessions');
  assert.deepEqual(parse('tab=agents'), { tab: 'me', mePage: 'agents', projectId: '', runsSection: 'tasks', conversationId: '', ticketId: '', planId: '', historyOpen: false });
  assert.deepEqual(parse('tab=me&page=offline').mePage, 'offline');
  assert.equal(parse('tab=me&page=bad').mePage, '');
  assert.equal(parse('tab=me&page=projects&project=p1').projectId, 'p1');
  assert.equal(parse('tab=me&page=offline&project=p1').projectId, '');
  assert.equal(parse('tab=home&project=p1').projectId, '');
});

test('子路由参数只在对应 tab 生效', () => {
  assert.equal(parse('tab=runs&section=routines').runsSection, 'routines');
  assert.equal(parse('section=routines').runsSection, 'tasks');
  assert.equal(parse('conversation=c1').conversationId, 'c1');
  assert.equal(parse('history=1').historyOpen, true);
  assert.equal(parse('tab=runs&history=1').historyOpen, false);
  assert.equal(parse('ticket=t9').ticketId, 't9');
  assert.equal(parse('mobile=0').tab, 'home');
});

test('URL 同步写回并清理旧参数', () => {
  const route = { tab: 'me', mePage: 'agents', projectId: '', runsSection: 'tasks', conversationId: '', ticketId: 't1', planId: 'plan-1', historyOpen: false };
  const url = new URL(nav.syncMobileUrl('https://example.test/m?ticket=t1&focus=needs&tab=inbox&ui.attachments=1', route));
  assert.equal(url.pathname, '/m');
  assert.equal(url.searchParams.get('tab'), 'me');
  assert.equal(url.searchParams.get('page'), 'agents');
  assert.equal(url.searchParams.get('ticket'), 't1');
  assert.equal(url.searchParams.get('plan'), 'plan-1');
  assert.equal(url.searchParams.get('focus'), null);
  assert.equal(url.searchParams.get('ui.attachments'), '1');
  const home = nav.mobileRouteParams({ tab: 'home', mePage: '', projectId: '', runsSection: 'tasks', conversationId: 'c2', ticketId: '', planId: '', historyOpen: false });
  assert.equal(home.toString(), 'conversation=c2');
  const project = nav.mobileRouteParams({ tab: 'me', mePage: 'projects', projectId: 'p1', runsSection: 'tasks', conversationId: '', ticketId: '', historyOpen: false });
  assert.equal(project.toString(), 'tab=me&page=projects&project=p1');
  assert.equal(nav.parseMobileRoute(project).projectId, 'p1');
});

test('计划详情深链写入并回读 plan 参数', () => {
  const parsed = parse('tab=runs&plan=plan-1');
  assert.equal(parsed.tab, 'runs');
  assert.equal(parsed.planId, 'plan-1');
  const url = new URL(nav.syncMobileUrl('https://example.test/m?plan=old&ticket=t1', parsed));
  assert.equal(url.searchParams.get('plan'), 'plan-1');
  assert.equal(url.searchParams.get('ticket'), null);
  assert.equal(nav.parseMobileRoute(url.searchParams).planId, 'plan-1');
});
