// 桌面样式守卫规则：新 CSS 必须全部走全局令牌；旧 CSS 的违规数记进基线，只许下降。
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const BASELINE = path.join(ROOT, 'config', 'desktop-style-baseline.json');
const COLOR_FREE_SOURCE = new Set(['src/appearance.css']);

function walkCss(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'mobile') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkCss(full, out);
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

const SPACING_PROPS = /^(?:margin|padding|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block))?$/;
const SPACING_TOKEN = /var\(--(?:space-[1-6]|sa-(?:[1-9]|gutter|colgap|dock|rail|sidebar|topbar|side-edge))\)/g;
const RADIUS_TOKEN = /^var\(--(?:r-(?:xs|sm|md|lg|xl|2xl|full)|sa-r-(?:xs|sm|md|lg|xl|full))\)$/;
const FONT_TOKEN = /^var\(--(?:fs-(?:12|13|14|15|16|20|24|display)|sa-fs-[a-z0-9]+)\)$/;
const RADIUS_PROPS = /^border(?:-[a-z]+)?-radius$/;

function spacingViolation(value) {
  const rest = value
    .replace(SPACING_TOKEN, '')
    .replace(/\b(?:auto|inherit|initial|unset|0)\b/g, '')
    .replace(/\b(?:calc|min|max|clamp|env)\b/g, '')
    .replace(/[+\-*/()\s]/g, '');
  return rest.length > 0;
}

function radiusViolation(value) {
  return value.trim().split(/\s+/).some(part => !RADIUS_TOKEN.test(part) && !['0', '50%', 'inherit', 'initial'].includes(part));
}

function colorViolation(value) {
  return /#[0-9a-fA-F]{3,8}\b/.test(value) || /(?:^|[\s,(])(?:rgba?|hsla?)\(/i.test(value);
}

const CONTAINER_WORDS = new Set(["card", "cards", "panel", "section", "hero", "banner", "surface", "tile", "paper", "board", "shell", "page", "dialog", "modal", "drawer", "box", "container", "pane", "view", "widget", "block"]);
const CONTROL_WORDS = new Set(["button", "btn", "primary", "send", "newchat", "tab", "chip", "pill", "badge", "tag", "node", "dot", "toggle", "filter", "option", "pick", "bubble", "progress", "track", "fill", "line", "count", "switch", "checkbox", "radio", "icon", "avatar", "thumb", "marker", "input", "select", "stepper", "nav", "active", "selected", "pressed", "checked", "current", "open", "on", "focus", "hover"]);
const NOTICE_WORDS = new Set(["notice", "alert", "diagnosis", "callout", "feedback", "validation", "hint", "toast", "empty", "loading", "skeleton", "tooltip", "popover"]);
const ACCENT_SURFACE = /var\(--(?:sa-)?accent(?:-soft)?\s*[,)]/;
const STATUS_SURFACE = /var\(--(?:success|warning|danger|error|info|status-[a-z-]+)(?:-soft|-weak|-bg)?\s*[,)]/;

function classTokens(compound) {
  const tokens = new Set();
  for (const match of compound.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
    for (const part of match[1].replace(/([a-z0-9])([A-Z])/g, "$1-$2").split(/[-_]/)) {
      if (part) tokens.add(part.toLowerCase());
    }
  }
  return tokens;
}

function targetCompounds(selector) {
  return selector.split(",").map(part => part.trim().split(/\s+|>|\+|~/).filter(Boolean).pop() || "");
}

// accent 只能做交互态、指示器或小面积点缀，不能铺在卡片/面板等大容器上；状态色不能铺满整卡背景。
export function surfaceViolation(selector, prop, value) {
  if (!/^background(?:-color|-image)?$/i.test(prop)) return null;
  const container = targetCompounds(selector).some(target => {
    const tokens = classTokens(target);
    if (![...tokens].some(token => CONTAINER_WORDS.has(token))) return false;
    return ![...tokens].some(token => CONTROL_WORDS.has(token) || NOTICE_WORDS.has(token));
  });
  if (!container) return null;
  const isImage = prop.toLowerCase() === "background-image";
  if (ACCENT_SURFACE.test(value) && (!isImage || /gradient\(/i.test(value))) return "accentBlock";
  if (STATUS_SURFACE.test(value) && (!isImage || /gradient\(/i.test(value))) return "statusCard";
  return null;
}

export function scanDesktopCssSource(relative, source) {
  const rules = { color: 0, spacing: 0, radius: 0, fontSize: 0, accentBlock: 0, statusCard: 0 };
  const root = postcss.parse(source);
  root.walkDecls(decl => {
    const prop = decl.prop.toLowerCase();
    const value = decl.value.trim();
    if (!COLOR_FREE_SOURCE.has(relative) && colorViolation(value)) rules.color += 1;
    if (SPACING_PROPS.test(prop) && spacingViolation(value)) rules.spacing += 1;
    if (RADIUS_PROPS.test(prop) && radiusViolation(value)) rules.radius += 1;
    if (prop === "font-size" && !FONT_TOKEN.test(value)) rules.fontSize += 1;
    const selector = decl.parent?.type === "rule" ? decl.parent.selector : "";
    const surface = selector ? surfaceViolation(selector, prop, value) : null;
    if (surface) rules[surface] += 1;
  });
  return rules;
}

export function scanDesktopStyles() {
  const files = walkCss(SRC).map(file => path.relative(ROOT, file).replaceAll('\\', '/')).sort();
  const counts = {};
  for (const relative of files) {
    const rules = scanDesktopCssSource(relative, readFileSync(path.join(ROOT, relative), 'utf8'));
    if (Object.values(rules).some(Boolean)) counts[relative] = rules;
  }
  return { files, counts };
}

export function readDesktopStyleBaseline() {
  if (!existsSync(BASELINE)) return { files: {} };
  return JSON.parse(readFileSync(BASELINE, 'utf8'));
}

export function checkDesktopStyles() {
  const { files, counts } = scanDesktopStyles();
  const baseline = readDesktopStyleBaseline().files || {};
  const violations = [];
  for (const relative of files) {
    const current = counts[relative] || { color: 0, spacing: 0, radius: 0, fontSize: 0, accentBlock: 0, statusCard: 0 };
    const allowed = baseline[relative];
    if (!allowed) {
      // 不在基线里的文件视为新建样式：四项都必须为 0。
      for (const [rule, value] of Object.entries(current)) {
        if (value > 0) violations.push(`${relative}: 新样式存在 ${rule} 违规 ${value} 处`);
      }
      continue;
    }
    for (const [rule, value] of Object.entries(current)) {
      if (value > (allowed[rule] || 0)) violations.push(`${relative}: ${rule} 违规 ${value} 超过基线 ${allowed[rule] || 0}`);
    }
  }
  return { files, counts, baseline, violations };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { files, counts } = scanDesktopStyles();
  if (process.argv.includes('--inventory') || process.argv.includes('--list')) {
    // 存量清单：按文件列出仍存在的违规项，迁移页面时逐批清理。
    let total = 0;
    for (const relative of Object.keys(counts).sort()) {
      const rules = counts[relative];
      const parts = Object.entries(rules).filter(([, value]) => value > 0).map(([rule, value]) => `${rule}=${value}`);
      total += parts.length;
      console.log(`${relative}: ${parts.join(', ')}`);
    }
    console.log(`存量违规文件 ${Object.keys(counts).length} 个`);
    process.exit(0);
  }
  if (process.argv.includes('--write')) {
    writeFileSync(BASELINE, `${JSON.stringify({ files: counts }, null, 2)}\n`);
    console.log(`已写入桌面样式基线：${Object.keys(counts).length}/${files.length} 个旧文件`);
  } else {
    const { violations } = checkDesktopStyles();
    for (const line of violations) console.error(`x ${line}`);
    console.log(violations.length ? `桌面样式守卫失败：${violations.length} 项` : `桌面样式守卫通过（${files.length} 个文件）`);
    process.exit(violations.length ? 1 : 0);
  }
}
