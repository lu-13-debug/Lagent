import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss from 'postcss';

const files = ['src/styles.css', 'src/readability.css', 'src/accounts.css', 'src/components/model-settings.css'];
const roots = files.map(file => ({ file, root: postcss.parse(fs.readFileSync(file, 'utf8')) }));
const tokens = {};
for (const { root } of roots) root.walkRules(':root', rule => rule.walkDecls(decl => { tokens[decl.prop] = decl.value; }));
// 全局语义 token 的实际色值在 appearance.css；测试只解析 light 主题。
const palette = {};
postcss.parse(fs.readFileSync('src/appearance.css', 'utf8')).walkRules(':root, html[data-theme="light"]', rule => rule.walkDecls(decl => { palette[decl.prop] = decl.value; }));
function resolveColor(name, depth = 0) {
  const value = tokens[name] ?? palette[name];
  if (!value) return '';
  const ref = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return !ref || depth > 10 ? value : resolveColor(ref, depth + 1);
}
const isPrint = node => { for (let p = node.parent; p; p = p.parent) if (p.type === 'atrule' && p.name === 'media' && p.params.includes('print')) return true; return false; };
function contrast(a, b) {
  const l = hex => { let c = hex.replace('#', ''); if (c.length === 3) c = [...c].map(x => x + x).join(''); const s = [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * s[0] + .7152 * s[1] + .0722 * s[2]; };
  const x = l(a), y = l(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
test('muted text meets 4.5:1 and faint text stays legible on both application surfaces', () => {
  for (const fg of ['--muted', '--faint']) for (const bg of ['--bg', '--paper']) {
    const ratio = contrast(resolveColor(fg), resolveColor(bg));
    assert.ok(ratio >= (fg === '--muted' ? 4.5 : 3), `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});
test('shell typography keeps 12px for badges and 13/14 for meta/body', () => {
  const shell = postcss.parse(fs.readFileSync('src/superagent.css', 'utf8'));
  const values = {};
  shell.walkRules('.sa-shell', rule => rule.walkDecls(decl => { values[decl.prop] = decl.value; }));
  assert.equal(values['--sa-fs-badge'], 'var(--fs-12)');
  assert.equal(values['--sa-fs-2xs'], 'var(--fs-13)');
  assert.equal(values['--sa-fs-xs'], 'var(--fs-13)');
  assert.equal(values['--sa-fs-sm'], 'var(--fs-14)');
  assert.equal(values['--sa-fs-base'], 'var(--fs-15)');
  assert.equal(values['--sa-fs-md'], 'var(--fs-15)');
  assert.equal(values['--sa-fs-lg'], 'var(--fs-16)');
  shell.walkDecls('font-size', decl => {
    if (isPrint(decl)) return;
    assert.doesNotMatch(decl.value, /^1[01]px$/, `${decl.parent.selector} 不应使用小字号`);
  });
});

test('screen typography uses tokens without sub-12px information text', () => {
  assert.equal(tokens['--text-xs'], '12px');
  assert.equal(tokens['--text-sm'], '13px');
  assert.equal(tokens['--text-base'], '15px');
  for (const { file, root } of roots) root.walkDecls('font-size', decl => {
    if (isPrint(decl)) return;
    assert.doesNotMatch(decl.value, /^\d+(?:\.\d+)?px$/, `${file}: ${decl.parent.selector}`);
    const token = /^var\((--[\w-]+)\)$/.exec(decl.value)?.[1];
    if (token && /^\d+(?:\.\d+)?px$/.test(tokens[token] || '')) assert.ok(parseFloat(tokens[token]) >= 12, `${file}: ${decl.parent.selector}`);
  });
});

test('移动样式字号令牌化且不低于 12px', async () => {
  const path = await import('node:path');
  const mobileDir = path.resolve(import.meta.dirname, 'mobile');
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.css')) files.push(full);
    }
  };
  walk(mobileDir);
  const sizes = {};
  for (const file of files) {
    const root = postcss.parse(fs.readFileSync(file, 'utf8'));
    root.walkDecls(decl => {
      if (/^--m-fs-/.test(decl.prop)) {
        sizes[decl.prop] = decl.value;
        assert.ok(parseFloat(decl.value) >= 12, `${decl.prop}: ${decl.value}`);
      }
    });
  }
  assert.equal(sizes['--m-fs-xs'], '12px');
  assert.equal(sizes['--m-fs-sm'], '13px');
  assert.equal(sizes['--m-fs-base'], '15px');
  for (const file of files) {
    const root = postcss.parse(fs.readFileSync(file, 'utf8'));
    root.walkDecls('font-size', decl => {
      assert.match(decl.value.trim(), /^var\(--m-fs-(?:xs|sm|base|md|lg|xl|metric|row|stat)\)$/, `${path.basename(file)}: ${decl.parent.selector}`);
      assert.doesNotMatch(decl.value, /\b(?:10|11)px\b/);
    });
  }
});
