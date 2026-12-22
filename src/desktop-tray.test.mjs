import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = readFileSync(new URL('./desktop-tray.ts', import.meta.url), 'utf8');
const context = { exports: {} };
vm.runInNewContext(ts.transpile(source, { module: ts.ModuleKind.CommonJS }), context);
test('旧版和损坏桥的同步、异步错误及非 Promise 返回不会阻断界面', async () => {
  const { setDesktopState, setDesktopSummaries, subscribeDesktopNew, showDesktopWindow } = context.exports;
  const cases = [undefined, {}, { setTrayState() { throw Error('sync'); }, setTaskSummaries() { throw Error('sync'); }, onNewAnalysis() { throw Error('sync'); }, showWindow() { throw Error('sync'); } }, { setTrayState: () => Promise.reject(Error('async')), setTaskSummaries: () => Promise.reject(Error('async')), onNewAnalysis: () => 123, showWindow: () => Promise.reject(Error('async')) }, { setTrayState: () => 123, setTaskSummaries: () => undefined, onNewAnalysis: () => () => { throw Error('cleanup'); }, showWindow: () => null }, { onNewAnalysis: () => Promise.reject(Error('subscribe')) }, { onNewAnalysis: () => () => Promise.reject(Error('cleanup')) }];
  for (const bridge of cases) {
    assert.doesNotThrow(() => { setDesktopState(bridge, 'login'); setDesktopSummaries(bridge, []); const cleanup = subscribeDesktopNew(bridge, () => {}); cleanup(); showDesktopWindow(bridge); });
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('旧版或损坏桥在注销时仍清除当前账号', async () => {
  const authSource = readFileSync(new URL('./AuthRoot.tsx', import.meta.url), 'utf8');
  for (const bridge of [{}, { setTrayState() { throw Error('sync'); } }, { setTrayState: () => Promise.reject(Error('async')) }, { setTrayState: () => 42 }]) {
    const states = [{ mode: 'cloud' }, { id: 'user' }, false]; let index = 0;
    const react = { useState(initial) { const n = index++; if (!(n in states)) states[n] = initial; return [states[n], value => { states[n] = typeof value === 'function' ? value(states[n]) : value; }]; }, useCallback: fn => fn, useEffect() {}, useRef: value => ({ current: value }) };
    const authContext = { Provider: 'provider' };
    const auth = { exports: {}, window: { lagentDesktop: bridge }, require(name) { if (name === 'react') return react; if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }; if (name === './auth-context') return { AuthContext: authContext }; if (name === './api') return { resetSessionBoundary() {} }; if (name === './desktop-tray') return context.exports; return {}; } };
    vm.runInNewContext(ts.transpileModule(authSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, auth);
    const provider = auth.exports.AuthRoot({ children: null });
    assert.doesNotThrow(() => provider.props.value.endSession('已退出')); assert.equal(states[1], null);
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('托盘摘要整理：待确认优先、外部运行会话、最近完成/失败，旧桥订阅安全降级', async () => {
  const { buildTraySummaries, subscribeDesktopTraySession } = context.exports;
  const tickets = [
    { id: 't1', title: '跑测试', status: 'awaiting_review', updatedAt: '2026-12-21T10:00:00.000Z' },
    { id: 't2', title: '写文档', status: 'running', updatedAt: '2026-12-21T09:59:00.000Z' },
    { id: 't3', title: '旧完成', status: 'completed', updatedAt: '2026-12-20T10:00:00.000Z' },
    { id: 't4', title: '新完成', status: 'completed', updatedAt: '2026-12-21T09:00:00.000Z' },
    { id: 't5', title: '失败任务', status: 'failed', updatedAt: '2026-12-21T08:00:00.000Z' },
    { id: 't6', title: '已取消', status: 'cancelled', updatedAt: '2026-12-21T08:00:00.000Z' }
  ];
  const summaries = buildTraySummaries(tickets, [
    { id: 'codex:abc', title: '重构登录', agentName: 'Codex', status: 'running', updatedAt: '2026-12-21T10:01:00.000Z' },
    { id: 'claude-code:def', title: '空闲会话', agentName: 'Claude Code', status: 'idle' }
  ]);
  assert.deepEqual(Array.from(summaries, item => item.id), ['task:t1', 'task:t2', 'external:codex:abc', 'task:t4', 'task:t3', 'task:t5']);
  assert.equal(summaries[0].status, 'awaiting_approval');
  assert.equal(summaries[2].title, 'Codex · 重构登录');
  assert.equal(summaries[0].title, '跑测试');
  assert.equal(summaries.some(item => item.id === 'task:t6'), false);
  let received = '';
  const bridge = { onTrayOpenSession: callback => { callback('external:codex:abc'); return () => {}; } };
  const cleanup = subscribeDesktopTraySession(bridge, id => { received = id; });
  assert.equal(received, 'external:codex:abc');
  cleanup();
  for (const broken of [undefined, {}, { onTrayOpenSession: () => Promise.reject(Error('x')) }, { onTrayOpenSession: () => 42 }]) {
    assert.doesNotThrow(() => subscribeDesktopTraySession(broken, () => {})());
  }
  await new Promise(resolve => setImmediate(resolve));
});
