import test from 'node:test';
import assert from 'node:assert/strict';
import { appearanceKey, readAppearance, saveAppearance, resolveAppearance } from './appearance.ts';

test('外观按来源和账号隔离，缺省跟随系统且仅保留简洁视图', () => {
  const data = new Map(); const storage = { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v) };
  assert.deepEqual(readAppearance(storage,'https://example.com','u1'), {theme:'system',view:'concise'});
  saveAppearance(storage,'https://example.com','u1',{theme:'dark',view:'concise'});
  assert.deepEqual(readAppearance(storage,'https://example.com','u1'),{theme:'dark',view:'concise'});
  assert.deepEqual(readAppearance(storage,'https://example.com','u2'),{theme:'system',view:'concise'});
  assert.notEqual(appearanceKey('https://example.com','u1'),appearanceKey('https://else.example','u1'));
  assert.notEqual(appearanceKey('https://example.com','u1'),appearanceKey('https://example.com',undefined));
});
test('系统偏好、固定主题和异常配置的回退', () => {
  assert.deepEqual(resolveAppearance({theme:'system',view:'concise'},true), {theme:'system',resolvedTheme:'dark',view:'concise'});
  assert.equal(resolveAppearance({theme:'system',view:'concise'},false).resolvedTheme,'light');
  assert.equal(resolveAppearance({theme:'light',view:'concise'},true).resolvedTheme,'light');
  assert.equal(resolveAppearance({theme:'dark',view:'concise'},false).resolvedTheme,'dark');
  assert.deepEqual(resolveAppearance({theme:'bad',view:'bad'},true),{theme:'light',resolvedTheme:'light',view:'concise'});
  assert.deepEqual(resolveAppearance({theme:'system',view:'standard'},false),{theme:'system',resolvedTheme:'light',view:'concise'});
  const blocked={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};
  assert.deepEqual(readAppearance(blocked,undefined,undefined),{theme:'system',view:'concise'});
  assert.doesNotThrow(()=>saveAppearance(blocked,undefined,undefined,{theme:'dark',view:'concise'}));
});

test('损坏的持久化配置回退浅色和简洁视图', () => {
  assert.deepEqual(readAppearance({getItem:()=>'{bad'}, 'origin', 'u'), {theme:'light',view:'concise'});
});

test('两套主题中的正文与次要文字在主要背景上可读', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const css = postcss.parse(fs.readFileSync(new URL('./appearance.css', import.meta.url), 'utf8'));
  const contrast = (a,b) => { const l = x => {const c=x.slice(1).match(/.{2}/g).map(n=>parseInt(n,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2];}; const x=l(a),y=l(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); };
  for (const selector of [':root, html[data-theme="light"]','html[data-theme="dark"]']) {
    const values={}; css.walkRules(rule=>{if(rule.selector===selector)rule.walkDecls(d=>{values[d.prop]=d.value;});});
    for (const fg of ['--text-1','--text-2','--text-3']) for(const bg of ['--surface-0','--surface-1','--surface-2']) assert.ok(contrast(values[fg],values[bg])>=4.5,`${selector}: ${fg} / ${bg}`);
  }
});

test('首帧脚本读取非敏感显示缓存并同步主题颜色', async () => {
  const fs=await import('node:fs'); const vm=await import('node:vm');
  const code=fs.readFileSync(new URL('../public/appearance-boot.js',import.meta.url),'utf8');
  const meta={setAttribute(k,v){this[k]=v}}, root={dataset:{}};
  const context={document:{documentElement:root,querySelector:()=>meta},localStorage:{getItem:()=>JSON.stringify({theme:'dark',view:'concise'})},matchMedia:()=>({matches:false})};
  vm.runInNewContext(code,context);
  assert.equal(root.dataset.theme,'dark'); assert.equal(root.dataset.view,'concise'); assert.equal(root.dataset.themeFix,''); assert.equal(meta.content,'#0A1117');
});

test('侧栏默认随视图收放，显式选择优先且按账号隔离', async () => {
  const {railKey,readRail,saveRail,resolveRail}=await import('./appearance.ts');
  const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  assert.equal(resolveRail(null,'concise'),true);assert.equal(resolveRail(null,'standard'),false);
  saveRail(storage,'https://host','a',false);assert.equal(readRail(storage,'https://host','a'),false);assert.equal(resolveRail(readRail(storage,'https://host','a'),'concise'),false);
  assert.equal(readRail(storage,'https://host','b'),null);assert.notEqual(railKey('https://host','a'),railKey('https://host','b'));
});

test('海盐蓝灰：主色、画布与三种强调色按方向落地', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const css = postcss.parse(fs.readFileSync(new URL('./appearance.css', import.meta.url), 'utf8'));
  const values = selector => { const result = {}; css.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(d => { result[d.prop] = d.value; }); }); return result; };
  const light = values(':root, html[data-theme="light"]'), dark = values('html[data-theme="dark"]');
  assert.equal(light['--surface-0'], '#f5f7f9');
  assert.equal(light['--primary-bg'], '#2c628a'); assert.equal(light['--primary-text'], '#ffffff');
  assert.equal(light['--primary-bg'], light['--accent']); assert.equal(light['--primary-hover'], light['--accent-hover']);
  assert.equal(dark['--surface-0'], '#0a1117');
  assert.equal(dark['--primary-bg'], '#7db8e0'); assert.equal(dark['--primary-text'], '#0a2538');
  assert.equal(dark['--primary-bg'], dark['--accent']); assert.equal(dark['--primary-hover'], dark['--accent-hover']);
  assert.equal(light['--accent'], '#2c628a'); assert.equal(light['--accent-2'], '#3f6b5c'); assert.equal(light['--accent-3'], '#7a5f86');
  assert.equal(dark['--accent'], '#7db8e0'); assert.equal(dark['--accent-2'], '#8dc7b4'); assert.equal(dark['--accent-3'], '#cbaedc');
  for (const key of ['--tint-1', '--tint-2', '--tint-3', '--tint-neutral', '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5']) {
    assert.ok(light[key], `浅色缺少 ${key}`); assert.ok(dark[key], `深色缺少 ${key}`);
  }
});

test('三种强调色在画布、各自淡底与反色文字上达到 4.5:1', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const css = postcss.parse(fs.readFileSync(new URL('./appearance.css', import.meta.url), 'utf8'));
  const values = selector => { const result = {}; css.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(d => { result[d.prop] = d.value; }); }); return result; };
  const lum = hex => hex.slice(1).match(/../g).map(n => parseInt(n, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, index) => sum + v * [.2126, .7152, .0722][index], 0);
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
  const light = values(':root, html[data-theme="light"]'), dark = values('html[data-theme="dark"]');
  for (const [name, tokens] of [['light', light], ['dark', dark]]) {
    for (const [accent, soft, on] of [['--accent', '--accent-soft', '--accent-on'], ['--accent-2', '--accent-2-soft', '--accent-2-on'], ['--accent-3', '--accent-3-soft', '--accent-3-on']]) {
      for (const bg of ['--surface-0', soft, on]) assert.ok(contrast(tokens[accent], tokens[bg]) >= 4.5, `${name}: ${accent} / ${bg}`);
    }
  }
});

test('手机令牌引用全局语义色：深浅主题自动跟随并可读', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const globalCss = postcss.parse(fs.readFileSync(new URL('./appearance.css', import.meta.url), 'utf8'));
  const globalValues = selector => { const result = {}; globalCss.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(d => { result[d.prop] = d.value; }); }); return result; };
  const lightGlobal = globalValues(':root, html[data-theme="light"]'), darkGlobal = globalValues('html[data-theme="dark"]');
  const mobileCss = postcss.parse(fs.readFileSync(new URL('./mobile/styles/mobile-tokens.css', import.meta.url), 'utf8'));
  const aliases = {}; mobileCss.walkRules(rule => { if (rule.selector === '.mob-ia') rule.walkDecls(d => { aliases[d.prop] = d.value; }); });
  const expected = {
    '--sa-bg': '--surface-0', '--sa-surface': '--surface-1', '--sa-surface-2': '--surface-2', '--sa-surface-3': '--surface-3',
    '--sa-ink': '--text-1', '--sa-ink-2': '--text-2', '--sa-muted': '--text-3', '--sa-line': '--line', '--sa-line-strong': '--line-strong',
    '--sa-accent': '--accent', '--sa-accent-2': '--accent-hover', '--sa-accent-soft': '--accent-soft', '--sa-on-accent': '--accent-on',
    '--sa-accent-2nd': '--accent-2', '--sa-accent-2nd-soft': '--accent-2-soft', '--sa-accent-3rd': '--accent-3', '--sa-accent-3rd-soft': '--accent-3-soft',
    '--sa-tint-1': '--tint-1', '--sa-tint-2': '--tint-2', '--sa-tint-3': '--tint-3', '--sa-tint-neutral': '--tint-neutral',
    '--sa-chart-4': '--chart-4', '--sa-chart-5': '--chart-5',
    '--sa-ok': '--success', '--sa-warn': '--warning', '--sa-danger': '--danger', '--sa-chip': '--surface-2'
  };
  for (const [alias, source] of Object.entries(expected)) assert.equal(aliases[alias], `var(${source})`, alias);
  assert.doesNotMatch(fs.readFileSync(new URL('./mobile/styles/mobile-tokens.css', import.meta.url), 'utf8'), /#[0-9a-fA-F]{3,8}\b/);
  const resolve = (name, theme) => theme[name] ?? lightGlobal[name];
  const lum = hex => hex.slice(1).match(/../g).map(n => parseInt(n, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, index) => sum + v * [.2126, .7152, .0722][index], 0);
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
  for (const [name, theme] of [['light', {}], ['dark', darkGlobal]]) {
    const color = alias => resolve(expected[alias], theme);
    assert.equal(color('--sa-bg'), name === 'light' ? '#f5f7f9' : '#0a1117');
    assert.equal(color('--sa-surface'), name === 'light' ? '#ffffff' : '#111a22');
    assert.equal(color('--sa-accent'), name === 'light' ? '#2c628a' : '#7db8e0');
    for (const fg of ['--sa-ink', '--sa-ink-2', '--sa-muted', '--sa-ok', '--sa-warn', '--sa-danger']) {
      for (const bg of ['--sa-bg', '--sa-surface', '--sa-surface-2']) {
        assert.ok(contrast(color(fg), color(bg)) >= 4.5, `${name}: ${fg} / ${bg}`);
      }
    }
    for (const fg of ['--sa-ink', '--sa-ink-2', '--sa-ok', '--sa-warn', '--sa-danger']) {
      assert.ok(contrast(color(fg), color('--sa-surface-3')) >= 4.5, `${name}: ${fg} / --sa-surface-3`);
    }
    assert.ok(contrast(color('--sa-accent'), color('--sa-on-accent')) >= 4.5, `${name}: 手机主色`);
  }
});
