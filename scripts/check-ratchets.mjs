// 质量棘轮：这些数字只许下降，不许上升。
// 变差时修改代码或说明理由并下调基线；`--update` 只用于记录已经发生的改善。
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const configDir = path.join(root, 'config');
const SOURCE_ROOTS = ['server', 'src', 'cli', 'desktop', 'scripts'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'backups', '.smoke']);
const SOURCE_EXT = /\.(?:js|mjs|cjs|ts|tsx)$/;
const update = process.argv.includes('--update');

function walk(directory, files = []) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch { return files; }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.smoke-')) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(target, files);
    else if (SOURCE_EXT.test(entry.name)) files.push(target);
  }
  return files;
}

function walkCss(directory, files = []) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch { return files; }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.smoke-')) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) walkCss(target, files);
    else if (entry.name.endsWith('.css')) files.push(target);
  }
  return files;
}

const sourceFiles = SOURCE_ROOTS.flatMap(name => walk(path.join(root, name)));
const cssFiles = walkCss(path.join(root, 'src'));
const relative = file => path.relative(root, file).replaceAll('\\', '/');
const desktopCssFiles = cssFiles.filter(file => !relative(file).startsWith('src/mobile/'));
const read = file => readFileSync(file, 'utf8');
// 与 `wc -l` 一致：末行没有换行符也算一行。
const lineCount = file => {
  const text = read(file);
  if (!text) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
};
const countLines = (files, pattern) => files.reduce((sum, file) => {
  const lines = read(file).split('\n').filter(line => !/^\s*(?:\/\/|\*)/.test(line));
  return sum + lines.filter(line => pattern.test(line)).length;
}, 0);

const SYNC_FS = /\b(?:readFileSync|writeFileSync|appendFileSync|existsSync|statSync|lstatSync|mkdirSync|readdirSync|rmSync|rmdirSync|unlinkSync|copyFileSync|renameSync|openSync|readSync|writeSync|chmodSync|accessSync)\b/;
const ROUTE_LAYER = sourceFiles.filter(file => /(?:^|\/)server\/(?:work\/)?routes?\.js$/.test(relative(file)));

const ratchets = [
  {
    name: 'engine-lines',
    description: 'server/work/engine.js 行数',
    baseline: Number(readBaseline('engine-lines-baseline.txt')),
    measure: () => lineCount(path.join(root, 'server', 'work', 'engine.js'))
  },
  {
    name: 'files-over-1000',
    description: '超过 1000 行的源码文件数',
    baseline: Number(readBaseline('files-over-1000-baseline.txt')),
    measure: () => sourceFiles.filter(file => lineCount(file) > 1000).length
  },
  {
    name: 'application-framework-imports',
    description: 'application/ 内的框架/数据库/子进程/文件系统引用数',
    baseline: Number(readBaseline('application-framework-imports-baseline.txt')),
    measure: () => countLines(
      sourceFiles.filter(file => relative(file).startsWith('server/application/')),
      /from\s+['"](?:express|node:sqlite|sqlite3?|node:child_process|child_process|node:fs(?:\/promises)?|fs(?:\/promises)?|node:https?|https?|node:(?:net|tls|dgram))['"]|require\(['"](?:express|node:sqlite|sqlite3?|child_process|fs)['"]\)/
    )
  },
  {
    name: 'sync-fs-in-routes',
    description: 'HTTP 路由层里的同步文件操作数',
    baseline: Number(readBaseline('sync-fs-in-routes-baseline.txt')),
    measure: () => countLines(ROUTE_LAYER, SYNC_FS)
  },
  {
    name: 'css-lines-total',
    description: 'src 下 CSS 总行数',
    baseline: Number(readBaseline('css-lines-total-baseline.txt')),
    measure: () => cssFiles.reduce((sum, file) => sum + lineCount(file), 0)
  },
  {
    name: 'files-over-1000-css',
    description: '超过 1000 行的 CSS 文件数',
    baseline: Number(readBaseline('files-over-1000-css-baseline.txt')),
    measure: () => cssFiles.filter(file => lineCount(file) > 1000).length
  },
  {
    name: 'superagent-css-lines',
    description: 'src/superagent.css 行数（新样式应拆到独立文件，不再增长）',
    baseline: Number(readBaseline('superagent-css-lines-baseline.txt')),
    measure: () => lineCount(path.join(root, 'src', 'superagent.css'))
  },
  {
    name: 'desktop-css-lines',
    description: 'src 下桌面 CSS 总行数（不含 src/mobile）',
    baseline: Number(readBaseline('desktop-css-lines-baseline.txt')),
    measure: () => desktopCssFiles.reduce((sum, file) => sum + lineCount(file), 0)
  },
  {
    name: 'css-files',
    description: 'src 下 CSS 文件数（不再新增杂物 CSS 文件）',
    baseline: Number(readBaseline('css-files-baseline.txt')),
    measure: () => cssFiles.length
  },
  {
    name: 'exec-file-outside-adapter',
    description: 'server/adapter/ 之外的 execFileSync 使用数（含 import）',
    baseline: Number(readBaseline('exec-file-outside-adapter-baseline.txt')),
    measure: () => countLines(
      sourceFiles.filter(file => !/\.test\./.test(file) && !relative(file).startsWith('server/adapter/')),
      /execFileSync\s*\(|import\s*\{[^}]*\bexecFileSync\b/
    )
  }
];

function readBaseline(name) {
  const file = path.join(configDir, name);
  if (!existsSync(file)) {
    console.error(`缺少棘轮基线：config/${name}`);
    process.exit(1);
  }
  return read(file).trim();
}

let failed = 0;
for (const ratchet of ratchets) {
  const current = ratchet.measure();
  const baseline = ratchet.baseline;
  let state = 'ok';
  if (!Number.isFinite(baseline)) state = 'baseline-invalid';
  else if (current > baseline) state = 'worse';
  else if (update) {
    writeFileSync(path.join(configDir, `${ratchet.name}-baseline.txt`), `${current}\n`);
    state = 'updated';
  } else if (current < baseline) state = 'improved';
  if (state === 'worse' || state === 'baseline-invalid') failed++;
  const detail = state === 'improved'
    ? `（低于基线 ${baseline}，可以运行 npm run gate:arch -- --update 收紧）`
    : state === 'updated' ? `（基线已更新为 ${current}）` : '';
  console.log(`${state === 'worse' ? 'x' : '✓'} ${ratchet.name}: ${current}/${baseline}${detail}`);
  if (state === 'worse') console.error(`  ${ratchet.description} 变差了：${current} > ${baseline}`);
}

if (failed) {
  console.error(`\n${failed} 项质量棘轮变差。请先改代码，或说明理由后下调 config/ 中的基线。`);
  process.exit(1);
}
console.log(`\nratchets-ok：${ratchets.length} 项检查通过（${root}）`);
