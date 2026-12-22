import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss from 'postcss';

const read = file => postcss.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
const valuesOf = (css, selector) => {
  const values = {};
  css.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(decl => { values[decl.prop] = decl.value; }); });
  return values;
};
/* 控制台色板可以引用全局 semantic token；断言前先把 var() 链解析到实际色值，
   这样「复用一份色板」和「色值真的相同」都能被检查。 */
const resolveValue = (value, scopes, depth = 0) => {
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (!name || depth > 10) return value;
  for (const scope of scopes) {
    if (scope[name] !== undefined) return resolveValue(scope[name], [scope, ...scopes.filter(item => item !== scope)], depth + 1);
  }
  return value;
};
const resolveAll = (values, ...fallbacks) => Object.fromEntries(
  Object.entries(values).map(([name, value]) => [name, resolveValue(value, [values, ...fallbacks])])
);
const luminance = hex => hex.replace('#', '').match(/../g).map(n => parseInt(n, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, index) => sum + v * [.2126, .7152, .0722][index], 0);
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

const shell = read('./superagent.css');
const appearance = read('./appearance.css');
const concise = read('./concise-theme.css');
const pageLight = valuesOf(appearance, ':root, html[data-theme="light"]');
const pageDark = valuesOf(appearance, 'html[data-theme="dark"]');
const conciseLight = valuesOf(concise, 'html[data-view="concise"][data-theme="light"]');
const conciseDark = valuesOf(concise, 'html[data-view="concise"][data-theme="dark"]');
const shellLight = resolveAll(valuesOf(shell, '.sa-shell'), pageLight, conciseLight);
const shellDark = resolveAll(valuesOf(shell, 'html[data-theme="dark"] .sa-shell'), pageDark, conciseDark);
const paletteKeys = ['--surface-0', '--surface-1', '--text-1', '--accent'];
for (const token of paletteKeys) {
  assert.equal(conciseLight[token], undefined, `简洁视图不应重复定义 ${token}`);
  assert.equal(conciseDark[token], undefined, `简洁视图不应重复定义 ${token}`);
}

test('控制台与组件样式不直接写十六进制色值，统一走语义 token', () => {
  for (const file of ['./superagent.css', './components/model-settings.css', './readability.css', './accounts.css', './sharing.css']) {
    const css = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], file);
  }
});

test('A 夜间 / B 白天：中性石墨 token 落地且文字与语义色可读', () => {
  const light = shellLight;
  const dark = shellDark;
  assert.equal(light['--sa-canvas'], '#F3F4F6');
  assert.equal(light['--sa-accent'], '#1B1D21');
  assert.equal(light['--sa-sidebar'], '244px');
  assert.equal(light['--sa-rail'], '340px');
  assert.equal(light['--sa-r-md'], '4px');
  assert.equal(dark['--sa-canvas'], '#111214');
  assert.equal(dark['--sa-accent'], '#E7E9EC');
  assert.equal(dark['--sa-on-accent'], '#111214');

  for (const [name, tokens] of [['light', light], ['dark', dark]]) {
    for (const fg of ['--sa-text', '--sa-text-2']) {
      for (const bg of ['--sa-canvas', '--sa-surface', '--sa-surface-2', '--sa-surface-3']) {
        assert.ok(contrast(tokens[fg], tokens[bg]) >= 4.5, `${name}: ${fg} / ${bg}`);
      }
    }
    for (const bg of ['--sa-canvas', '--sa-surface', '--sa-surface-2', '--sa-surface-3']) {
      assert.ok(contrast(tokens['--sa-text-3'], tokens[bg]) >= 3, `${name}: --sa-text-3 / ${bg}`);
      for (const fg of ['--sa-success', '--sa-warning', '--sa-danger']) assert.ok(contrast(tokens[fg], tokens[bg]) >= 3.5, `${name}: ${fg} / ${bg}`);
    }
    assert.ok(contrast(tokens['--sa-accent'], tokens['--sa-on-accent']) >= 4.5, `${name}: 主色按钮`);
  }
});

test('控制台与公共页面共用同一套 A/B 色板，避免两处漂移', () => {
  const pairs = [
    [shellLight['--sa-canvas'], pageLight['--surface-0']],
    [shellLight['--sa-surface'], pageLight['--surface-1']],
    [shellLight['--sa-text'], pageLight['--text-1']],
    [shellLight['--sa-accent'], pageLight['--accent']],
    [shellDark['--sa-canvas'], pageDark['--surface-0']],
    [shellDark['--sa-surface'], pageDark['--surface-1']],
    [shellDark['--sa-text'], pageDark['--text-1']],
    [shellDark['--sa-accent'], pageDark['--accent']]
  ];
  for (const [control, page] of pairs) assert.equal(control, page, '控制台与公共页面');
  // 简洁视图直接继承 appearance.css：不覆写任何色板 token（上方已断言），因此与公共页面一致。
});
