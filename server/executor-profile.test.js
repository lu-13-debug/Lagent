import test from 'node:test';
import assert from 'node:assert/strict';
import { createExecutorRegistry } from './work/executors/index.js';
import { buildRoster } from './work/roster.js';

const executor = (id, kind, extra = {}) => ({
  id, name: id, kind, available: true, capabilities: [],
  validateInput: input => input, start: () => ({ status: 'completed', report: { summary: '' }, artifacts: {} }), get: () => null,
  ...extra
});

test('执行器画像：缺字段时按类型给出安全默认值', () => {
  const registry = createExecutorRegistry([
    executor('claude-code', 'cli'),
    executor('model', 'model'),
    executor('browser', 'tool'),
    executor('workbuddy', 'window'),
    executor('terminal', 'tool')
  ]);
  const byId = new Map(registry.list().map(item => [item.id, item]));
  assert.equal(byId.get('claude-code').executionLocation, 'local-node');
  assert.equal(byId.get('claude-code').dataBoundary, 'local-only');
  assert.deepEqual(byId.get('claude-code').domains, ['code']);
  assert.deepEqual(byId.get('claude-code').deliverables, ['patch']);
  assert.equal(byId.get('model').executionLocation, 'cloud');
  assert.equal(byId.get('model').dataBoundary, 'cloud-ok');
  assert.equal(byId.get('browser').executionLocation, 'cloud');
  assert.equal(byId.get('workbuddy').executionLocation, 'local-node');
  assert.equal(byId.get('terminal').executionLocation, 'local-node');
  for (const item of byId.values()) {
    assert.ok(item.costTier >= 0 && item.costTier <= 3);
    assert.ok(item.latencyTier >= 0 && item.latencyTier <= 3);
  }
});

test('执行器画像：显式声明优先，越界值被夹回安全范围', () => {
  const registry = createExecutorRegistry([
    executor('custom', 'cli', {
      domains: ['office', 'code', 'office'],
      deliverables: ['docx', 'xlsx'],
      executionLocation: 'cloud',
      dataBoundary: 'cloud-ok',
      costTier: 9,
      latencyTier: -2
    })
  ]);
  const [item] = registry.list();
  assert.deepEqual(item.domains, ['office', 'code']);
  assert.deepEqual(item.deliverables, ['docx', 'xlsx']);
  assert.equal(item.executionLocation, 'cloud');
  assert.equal(item.dataBoundary, 'cloud-ok');
  assert.equal(item.costTier, 3);
  assert.equal(item.latencyTier, 0);
});

test('名册透传画像字段并保留 bestFor', () => {
  const agents = [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['reads', 'writes'], domains: ['office'], deliverables: ['docx'], executionLocation: 'cloud', dataBoundary: 'cloud-ok', costTier: 2, latencyTier: 1 }
  ];
  const [entry] = buildRoster({ agents, tickets: [], usage: [], policy: { allowedExecutors: [] } });
  assert.deepEqual(entry.domains, ['office']);
  assert.deepEqual(entry.deliverables, ['docx']);
  assert.equal(entry.executionLocation, 'cloud');
  assert.equal(entry.dataBoundary, 'cloud-ok');
  assert.equal(entry.costTier, 2);
  assert.equal(entry.latencyTier, 1);
  assert.ok(entry.bestFor);
});
