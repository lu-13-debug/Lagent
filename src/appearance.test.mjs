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
  assert.equal(root.dataset.theme,'dark'); assert.equal(root.dataset.view,'concise'); assert.equal(root.dataset.themeFix,''); assert.equal(meta.content,'#000000');
});

test('侧栏默认随视图收放，显式选择优先且按账号隔离', async () => {
  const {railKey,readRail,saveRail,resolveRail}=await import('./appearance.ts');
  const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  assert.equal(resolveRail(null,'concise'),true);assert.equal(resolveRail(null,'standard'),false);
  saveRail(storage,'https://host','a',false);assert.equal(readRail(storage,'https://host','a'),false);assert.equal(resolveRail(readRail(storage,'https://host','a'),'concise'),false);
  assert.equal(readRail(storage,'https://host','b'),null);assert.notEqual(railKey('https://host','a'),railKey('https://host','b'));
});

test('3.0 冷灰石墨与青绿信号色：主色与画布按方向落地', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const css = postcss.parse(fs.readFileSync(new URL('./appearance.css', import.meta.url), 'utf8'));
  const values = selector => { const result = {}; css.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(d => { result[d.prop] = d.value; }); }); return result; };
  const light = values(':root, html[data-theme="light"]'), dark = values('html[data-theme="dark"]');
  assert.equal(light['--surface-0'], '#edf0f2');
  assert.equal(light['--primary-bg'], '#12171b'); assert.equal(light['--primary-text'], '#ffffff');
  assert.equal(dark['--surface-0'], '#000000');
  assert.equal(dark['--primary-bg'], '#e9eef1'); assert.equal(dark['--primary-text'], '#0b0f12');
  assert.equal(light['--accent'], '#0f766e');
  assert.equal(dark['--accent'], '#2dd4bf');
});

test('手机 3.0 令牌与桌面同源：纯黑夜间与 4.5:1 对比度', async () => {
  const fs = await import('node:fs'); const postcss = (await import('postcss')).default;
  const css = postcss.parse(fs.readFileSync(new URL('./mobile/mobile-ia.css', import.meta.url), 'utf8'));
  const tokens = selector => { const result = {}; css.walkRules(rule => { if (rule.selector === selector) rule.walkDecls(d => { result[d.prop] = d.value; }); }); return result; };
  const light = tokens('.mob-ia'), dark = tokens('html[data-theme="dark"] .mob-ia');
  assert.equal(light['--sa-bg'], '#edf0f2');
  assert.equal(light['--sa-surface'], '#ffffff');
  assert.equal(light['--sa-accent'], '#0f766e');
  assert.equal(dark['--sa-bg'], '#000000');
  assert.equal(dark['--sa-surface'], '#0b0e11');
  assert.equal(dark['--sa-accent'], '#2dd4bf');
  const lum = hex => hex.slice(1).match(/../g).map(n => parseInt(n, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, index) => sum + v * [.2126, .7152, .0722][index], 0);
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
  for (const [name, t] of [['light', light], ['dark', dark]]) {
    for (const fg of ['--sa-ink', '--sa-ink-2', '--sa-muted', '--sa-ok', '--sa-warn', '--sa-danger']) {
      for (const bg of ['--sa-bg', '--sa-surface', '--sa-surface-2', '--sa-surface-3']) {
        assert.ok(contrast(t[fg], t[bg]) >= 4.5, `${name}: ${fg} / ${bg}`);
      }
    }
    assert.ok(contrast(t['--sa-accent'], t['--sa-on-accent']) >= 4.5, `${name}: 手机主色`);
  }
});
