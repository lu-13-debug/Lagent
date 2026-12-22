import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDesktopStyles, scanDesktopCssSource, scanDesktopStyles } from '../scripts/desktop-style-rules.mjs';

test('桌面样式守卫：新样式无裸色值、刻度外间距、非令牌圆角与字号', () => {
  const { violations } = checkDesktopStyles();
  assert.deepEqual(violations, [], `桌面样式违规：\n${violations.join('\n')}`);
});

test('桌面样式守卫：共用 UI 件与计划样式已纳入扫描且保持令牌化', () => {
  const { files, counts } = scanDesktopStyles();
  assert.ok(files.includes('src/ui-primitives.css'), '应扫描 src/ui-primitives.css');
  assert.equal(counts['src/ui-primitives.css'] || null, null, 'ui-primitives.css 不应有任何违规');
  assert.ok(files.includes('src/plan.css'), '应扫描 src/plan.css');
  assert.ok(files.includes('src/workbench.css'), '应扫描 src/workbench.css');
  assert.equal(counts['src/plan.css'] || null, null, 'plan.css 不应有任何违规');
  assert.equal(counts['src/workbench.css'] || null, null, 'workbench.css 不应有任何违规');
  assert.ok(files.includes('src/appearance.css'), '应扫描全局令牌文件');
});

test('桌面样式守卫：accent 不铺大容器、状态色不铺满整卡，按钮/胶囊/提示条/指示器允许', () => {
  const blocked = scanDesktopCssSource('src/demo.css', `
    .demo-card { background: var(--accent); color: var(--accent-on); }
    .demo-panel.is-busy { background: var(--accent-soft); }
    .demo-section { background: linear-gradient(90deg, var(--accent), transparent); }
    .demo-card.is-failed { background: var(--danger-soft); }
    .demo-panel.is-warning { background-color: var(--warning-soft); }
  `);
  assert.equal(blocked.accentBlock, 3, '普通容器上的 accent/accent-soft 背景应被拦截');
  assert.equal(blocked.statusCard, 2, '卡片/面板上的状态色背景应被拦截');

  const allowed = scanDesktopCssSource('src/demo.css', `
    .demo-button.primary { background: var(--accent); color: var(--accent-on); }
    .demo-card .demo-action { background: var(--accent); }
    .demo-card .demo-dot[data-status="working"] { background: var(--accent); }
    .demo-pill.is-success { background: var(--success-soft); color: var(--success); }
    .demo-diagnosis { background: var(--warning-soft); }
    .demo-card .demo-progress-track i { background: var(--accent); }
    .demo-list-row.is-selected { background: var(--accent-soft); }
    .demo-card.is-active { background: var(--accent-soft); }
  `);
  assert.equal(allowed.accentBlock, 0);
  assert.equal(allowed.statusCard, 0);
});

test('桌面样式守卫：共用件、计划与工作台样式在 accent/状态色规则下也是零违规', () => {
  const { counts } = scanDesktopStyles();
  for (const file of ['src/ui-primitives.css', 'src/plan.css', 'src/workbench.css']) {
    const rules = counts[file] || {};
    assert.equal(rules.accentBlock || 0, 0, `${file} 不应有 accentBlock 违规`);
    assert.equal(rules.statusCard || 0, 0, `${file} 不应有 statusCard 违规`);
  }
});
