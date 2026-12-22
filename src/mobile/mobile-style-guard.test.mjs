import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MOBILE = path.join(ROOT, 'src/mobile');

function walk(dir, ext, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

const cssFiles = walk(MOBILE, '.css');
const rel = file => path.relative(ROOT, file).replaceAll('\\', '/');
const roots = cssFiles.map(file => ({ file: rel(file), root: postcss.parse(fs.readFileSync(file, 'utf8')) }));

test('移动样式与移动脚本覆盖到新目录', () => {
  assert.ok(cssFiles.length >= 4, '至少包含 tokens/base/shell/pages 四个样式文件');
  assert.ok(cssFiles.some(file => file.endsWith('mobile-tokens.css')));
  assert.ok(cssFiles.some(file => file.endsWith('mobile-base.css')));
  assert.ok(cssFiles.some(file => file.endsWith('mobile-shell.css')));
  assert.ok(cssFiles.some(file => file.endsWith('mobile-pages.css')));
});

test('样式不使用裸 hex、rgb() 或 hsl()', () => {
  const violations = [];
  for (const { file, root } of roots) root.walkDecls(decl => {
    const value = decl.value;
    if (/#[0-9a-fA-F]{3,8}\b/.test(value)) violations.push(`${file}: ${decl.parent.selector} { ${decl.prop}: ${value} }`);
    if (/(?:^|[\s,(])(?:rgba?|hsla?)\(/i.test(value)) violations.push(`${file}: ${decl.parent.selector} { ${decl.prop}: ${value} }`);
  });
  assert.deepEqual(violations, [], `发现裸色值：\n${violations.join('\n')}`);
});

const spacingProps = /^(?:margin|padding|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block))?$/;

function literalSpacing(value) {
  return value
    .replace(/var\(--m-(?:space-[1-6]|safe-(?:top|bottom)|nav|topbar|touch|touch-lg|row)\)/g, '')
    .replace(/\b(?:auto|calc|max|min|clamp)\b/g, '')
    .replace(/[0-9.\s*+\-/()]/g, '');
}

test('margin / padding / gap 只使用 4/8/12/16/24/32 刻度', () => {
  const violations = [];
  for (const { file, root } of roots) root.walkDecls(decl => {
    if (!spacingProps.test(decl.prop)) return;
    if (literalSpacing(decl.value)) violations.push(`${file}: ${decl.parent.selector} { ${decl.prop}: ${decl.value} }`);
  });
  assert.deepEqual(violations, [], `发现刻度外间距：\n${violations.join('\n')}`);
});

test('border-radius 只使用 --m-r-* 令牌', () => {
  const violations = [];
  for (const { file, root } of roots) root.walkDecls(decl => {
    if (!/^border(?:-[a-z]+)?-radius$/.test(decl.prop)) return;
    const parts = decl.value.trim().split(/\s+/);
    for (const part of parts) {
      if (!/^var\(--m-r-(?:xs|sm|md|lg|xl|2xl|pill)\)$/.test(part) && !['0', '50%', 'inherit'].includes(part)) {
        violations.push(`${file}: ${decl.parent.selector} { ${decl.prop}: ${decl.value} }`);
      }
    }
  });
  assert.deepEqual(violations, [], `发现非令牌圆角：\n${violations.join('\n')}`);
});

test('间距与圆角令牌取值与四条规则一致', () => {
  const tokens = roots.find(item => item.file.endsWith('mobile-tokens.css'))?.root;
  assert.ok(tokens, '缺少 mobile-tokens.css');
  const values = {};
  tokens.walkDecls(decl => { if (decl.prop.startsWith('--m-')) values[decl.prop] = decl.value; });
  assert.deepEqual(
    ['1', '2', '3', '4', '5', '6'].map(index => values[`--m-space-${index}`]),
    ['4px', '8px', '12px', '16px', '24px', '32px']
  );
  assert.equal(values['--m-r-xs'], '4px');
  assert.equal(values['--m-r-sm'], '8px');
  assert.equal(values['--m-r-md'], '12px');
  assert.equal(values['--m-r-lg'], '16px');
  assert.equal(values['--m-r-xl'], '20px');
  assert.equal(values['--m-r-2xl'], '24px');
  assert.equal(values['--m-r-pill'], '999px');
  assert.match(values['--m-font-mono'], /IBM Plex Mono/);
  assert.match(values['--m-font-sans'], /system-ui/);
});

test('数字统一使用等宽 .mob-num 并启用 tabular-nums', () => {
  const tokens = roots.find(item => item.file.endsWith('mobile-tokens.css'))?.root;
  let found = null;
  tokens?.walkRules(rule => {
    if (rule.selector === '.mob-num') found = rule;
  });
  assert.ok(found, '缺少 .mob-num');
  const decls = {};
  found.walkDecls(decl => { decls[decl.prop] = decl.value; });
  assert.equal(decls['font-family'], 'var(--m-font-mono)');
  assert.equal(decls['font-variant-numeric'], 'tabular-nums');
});

test('字号全部走 --m-fs-* 令牌且不低于 12px', () => {
  const tokens = roots.find(item => item.file.endsWith('mobile-tokens.css'))?.root;
  const sizes = {};
  tokens?.walkDecls(decl => { if (/^--m-fs-/.test(decl.prop)) sizes[decl.prop] = decl.value; });
  for (const [name, value] of Object.entries(sizes)) {
    const match = /^(\d+(?:\.\d+)?)px$/.exec(value);
    assert.ok(match, `${name} 应为像素值: ${value}`);
    assert.ok(Number(match[1]) >= 12, `${name} 不应低于 12px: ${value}`);
  }
  const violations = [];
  for (const { file, root } of roots) root.walkDecls('font-size', decl => {
    if (!/^var\(--m-fs-(?:xs|sm|base|md|lg|xl|metric|row|stat)\)$/.test(decl.value.trim())) {
      violations.push(`${file}: ${decl.parent.selector} { font-size: ${decl.value} }`);
    }
  });
  assert.deepEqual(violations, [], `发现未令牌化或过小字号：\n${violations.join('\n')}`);
});

test('移动端不再使用 window.prompt / window.confirm', () => {
  const files = [...walk(MOBILE, '.tsx'), ...walk(MOBILE, '.ts')];
  const violations = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (/\bwindow\.(?:prompt|confirm)\s*\(/.test(text)) violations.push(rel(file));
  }
  assert.deepEqual(violations, [], `发现浏览器原生弹窗：${violations.join(', ')}`);
});

test('令牌改为引用全局语义色，不再在移动端复制色板', () => {
  const tokens = roots.find(item => item.file.endsWith('mobile-tokens.css'))?.root;
  const aliases = {};
  tokens?.walkRules(rule => {
    if (rule.selector === '.mob-ia') rule.walkDecls(decl => { aliases[decl.prop] = decl.value; });
  });
  assert.equal(aliases['--sa-bg'], 'var(--surface-0)');
  assert.equal(aliases['--sa-surface'], 'var(--surface-1)');
  assert.equal(aliases['--sa-ink'], 'var(--text-1)');
  assert.equal(aliases['--sa-accent'], 'var(--accent)');
  assert.equal(aliases['--sa-on-accent'], 'var(--accent-on)');
  assert.equal(aliases['--sa-ok'], 'var(--success)');
  assert.equal(aliases['--sa-warn'], 'var(--warning)');
  assert.equal(aliases['--sa-danger'], 'var(--danger)');
});
