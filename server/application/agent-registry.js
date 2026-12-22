// 本机 Agent 注册表：识别用的静态元数据（配置位置、命令、指令文件、会话能力）。
// 只描述业务事实，不碰文件系统与进程；探测在 adapter/local-agent-discovery.js 完成。
// 与 Log Trace 的 detection.rs 思路一致：注册表覆盖 + 本地痕迹发现 + 未知应用兜底。

const SESSION_NONE = Object.freeze({ list: false, messages: false, resume: false, usage: false });
const SESSION_READ = Object.freeze({ list: true, messages: true, resume: false, usage: true });
const SESSION_FULL = Object.freeze({ list: true, messages: true, resume: true, usage: true });
const SESSION_USAGE = Object.freeze({ list: false, messages: false, resume: false, usage: true });

const entry = (value) => Object.freeze({
  vendor: '',
  region: 'global',
  category: 'cli',
  description: '',
  configPaths: Object.freeze([]),
  commands: Object.freeze([]),
  instructionFiles: Object.freeze([]),
  sessionSupport: SESSION_NONE,
  nameHints: Object.freeze([]),
  ...value
});

// 顺序影响界面展示；已有 provider 的 id 必须保持不变。
export const AGENT_CATALOG = Object.freeze([
  entry({ id: 'claude-code', name: 'Claude Code CLI', vendor: 'Anthropic', category: 'cli', configPaths: ['~/.claude'], commands: ['claude'], instructionFiles: ['CLAUDE.md'], sessionSupport: SESSION_FULL, nameHints: ['claude', 'claude code', 'anthropic'] }),
  entry({ id: 'codex', name: 'Codex CLI', vendor: 'OpenAI', category: 'cli', configPaths: ['~/.codex'], commands: ['codex'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_FULL, nameHints: ['codex', 'openai codex'] }),
  entry({ id: 'codex-desktop', name: 'Codex 桌面版', vendor: 'OpenAI', category: 'desktop', configPaths: ['%LOCALAPPDATA%/Programs/Codex', '%LOCALAPPDATA%/OpenAI/Codex'], instructionFiles: ['AGENTS.md'], nameHints: ['codex'] }),
  entry({ id: 'opencode', name: 'OpenCode', vendor: 'OpenCode', category: 'cli', configPaths: ['~/.config/opencode', '~/.opencode', '%LOCALAPPDATA%/opencode'], commands: ['opencode'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_FULL, nameHints: ['opencode'] }),
  entry({ id: 'dsh', name: 'DeepSeek Harness CLI', vendor: 'DeepSeek', region: 'cn', category: 'cli', configPaths: ['~/.dsh'], commands: ['dsh', 'deepseek'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_USAGE, nameHints: ['deepseek harness', 'deepseekharness', 'harness', 'dsh'] }),
  entry({ id: 'gemini', name: 'Gemini CLI', vendor: 'Google', category: 'cli', configPaths: ['~/.gemini'], commands: ['gemini'], instructionFiles: ['GEMINI.md'], nameHints: ['gemini', 'googlegemini'] }),
  entry({ id: 'cursor-agent', name: 'Cursor Agent', vendor: 'Anysphere', category: 'ide', configPaths: ['~/.cursor', '%APPDATA%/Cursor', '%LOCALAPPDATA%/Programs/cursor', '%LOCALAPPDATA%/Programs/Cursor'], commands: ['cursor-agent', 'cursor'], instructionFiles: ['.cursor/rules/agent-ledger.mdc'], sessionSupport: SESSION_READ, nameHints: ['cursor', 'cursor-agent'] }),
  entry({ id: 'qwen', name: 'Qwen Code', vendor: 'Alibaba', region: 'cn', category: 'cli', configPaths: ['~/.qwen', '%LOCALAPPDATA%/Qianwen'], commands: ['qwen'], instructionFiles: ['QWEN.md'], nameHints: ['qwen', 'qianwen', '千问', '通义千问'] }),
  entry({ id: 'aider', name: 'Aider', vendor: 'Aider', category: 'cli', configPaths: ['~/.aider.conf.yml', '~/.aider'], commands: ['aider'], instructionFiles: ['CONVENTIONS.md'], nameHints: ['aider'] }),
  entry({ id: 'amp', name: 'Amp', vendor: 'Sourcegraph', category: 'cli', configPaths: ['~/.config/amp', '~/.amp'], commands: ['amp'], instructionFiles: ['AGENTS.md'], nameHints: ['ampcode', 'amp cli'] }),
  entry({ id: 'codebuddy', name: 'CodeBuddy Code（腾讯）', vendor: 'Tencent', region: 'cn', category: 'cli', configPaths: ['~/.codebuddy', '%APPDATA%/CodeBuddy', '%LOCALAPPDATA%/CodeBuddy'], commands: ['codebuddy', 'codebuddy-code'], instructionFiles: ['CODEBUDDY.md', 'AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['codebuddy', 'code buddy'] }),
  entry({ id: 'qoder', name: 'Qoder CLI（阿里）', vendor: 'Alibaba', region: 'cn', category: 'cli', configPaths: ['~/.qoder', '%APPDATA%/Qoder', '%LOCALAPPDATA%/Programs/Qoder'], commands: ['qoder', 'qodercli'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['qoder'] }),
  entry({ id: 'iflow', name: 'iFlow CLI（心流）', vendor: 'iFlow', region: 'cn', category: 'cli', configPaths: ['~/.iflow'], commands: ['iflow'], instructionFiles: ['IFLOW.md'], nameHints: ['iflow', '心流'] }),
  entry({ id: 'kimi', name: 'Kimi CLI（月之暗面）', vendor: 'Moonshot', region: 'cn', category: 'cli', configPaths: ['~/.kimi', '%LOCALAPPDATA%/kimi-desktop', '%LOCALAPPDATA%/Moonshot'], commands: ['kimi'], instructionFiles: ['AGENTS.md'], nameHints: ['kimi', 'moonshot', '月之暗面'] }),
  entry({ id: 'trae-agent', name: 'Trae Agent（字节）', vendor: 'ByteDance', region: 'cn', category: 'cli', configPaths: ['~/.trae', '%APPDATA%/Trae', '%APPDATA%/Trae CN', '%LOCALAPPDATA%/Programs/Trae', '%LOCALAPPDATA%/Programs/Trae CN'], commands: ['trae-agent', 'trae'], instructionFiles: ['.trae/rules/project_rules.md', 'AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['trae', 'trae cn', 'trae-agent'] }),
  entry({ id: 'comate', name: '文心快码 Comate（百度）', vendor: 'Baidu', region: 'cn', category: 'cli', configPaths: ['~/.comate'], commands: ['comate', 'comate-cli'], instructionFiles: ['AGENTS.md'], nameHints: ['comate', '文心快码', 'baidu'] }),
  entry({ id: 'lingma', name: '通义灵码（阿里）', vendor: 'Alibaba', region: 'cn', category: 'cli', configPaths: ['~/.lingma'], commands: ['lingma', 'lingma-cli'], instructionFiles: ['AGENTS.md'], nameHints: ['lingma', '通义灵码'] }),
  entry({ id: 'codegeex', name: 'CodeGeeX（智谱）', vendor: 'Zhipu', region: 'cn', category: 'cli', configPaths: ['~/.codegeex'], commands: ['codegeex'], instructionFiles: ['AGENTS.md'], nameHints: ['codegeex'] }),
  entry({ id: 'workbuddy', name: 'WorkBuddy', vendor: 'Tencent', region: 'cn', category: 'desktop', configPaths: ['~/.workbuddy', '%APPDATA%/WorkBuddy', '%LOCALAPPDATA%/WorkBuddy', '~/.workbuddy-ai'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['workbuddy', 'work buddy'] }),
  entry({ id: 'windsurf', name: 'Windsurf', vendor: 'Codeium', category: 'ide', configPaths: ['~/.codeium/windsurf', '~/.windsurf', '%APPDATA%/WindSurf', '%LOCALAPPDATA%/Programs/Windsurf'], commands: ['windsurf'], instructionFiles: ['.windsurfrules'], nameHints: ['windsurf', 'codeium'] }),
  entry({ id: 'cline', name: 'Cline', vendor: 'Cline', category: 'extension', configPaths: ['~/.cline', '%APPDATA%/Code/User/globalStorage/saoudrizwan.claude-dev'], instructionFiles: ['.clinerules'], nameHints: ['cline'] }),
  entry({ id: 'roo-code', name: 'Roo Code', vendor: 'Roo', category: 'extension', configPaths: ['~/.roo', '%APPDATA%/Code/User/globalStorage/rooveterinaryinc.roo-cline'], instructionFiles: ['.roorules'], nameHints: ['roo code', 'roo-code', 'roocode'] }),
  entry({ id: 'kilo-code', name: 'Kilo Code', vendor: 'Kilo', category: 'extension', configPaths: ['~/.kilocode', '%APPDATA%/Code/User/globalStorage/kilocode.kilo-code'], instructionFiles: ['AGENTS.md'], nameHints: ['kilo code', 'kilo-code', 'kilocode'] }),
  entry({ id: 'continue-dev', name: 'Continue', vendor: 'Continue', category: 'extension', configPaths: ['~/.continue', '%APPDATA%/Code/User/globalStorage/continue.continue'], instructionFiles: ['.continue/rules'], nameHints: ['continue.dev', 'continue ide'] }),
  entry({ id: 'copilot-cli', name: 'GitHub Copilot CLI', vendor: 'GitHub', category: 'cli', configPaths: ['~/.copilot', '%LOCALAPPDATA%/Programs/GitHub Copilot'], commands: ['copilot'], instructionFiles: ['.github/copilot-instructions.md'], sessionSupport: SESSION_FULL, nameHints: ['github copilot', 'copilot-cli', 'copilot cli'] }),
  entry({ id: 'goose', name: 'Goose', vendor: 'Block', category: 'cli', configPaths: ['~/.config/goose'], commands: ['goose'], instructionFiles: ['.goosehints'], nameHints: ['goose'] }),
  entry({ id: 'kiro', name: 'Kiro', vendor: 'AWS', category: 'ide', configPaths: ['~/.kiro', '%APPDATA%/Kiro'], instructionFiles: ['.kiro/steering'], nameHints: ['kiro'] }),
  entry({ id: 'junie', name: 'Junie', vendor: 'JetBrains', category: 'cli', configPaths: ['~/.junie', '%APPDATA%/JetBrains/Junie'], commands: ['junie'], instructionFiles: ['.junie/guidelines.md'], nameHints: ['junie'] }),
  entry({ id: 'doubao', name: '豆包（字节）', vendor: 'ByteDance', region: 'cn', category: 'desktop', configPaths: ['~/Doubao', '%LOCALAPPDATA%/Doubao', '%APPDATA%/Doubao'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['doubao', '豆包', 'bytedance'] }),
  entry({ id: 'yuanbao', name: '腾讯元宝', vendor: 'Tencent', region: 'cn', category: 'desktop', configPaths: ['%LOCALAPPDATA%/com.tencent.yuanbao', '%APPDATA%/Yuanbao'], instructionFiles: ['AGENTS.md'], nameHints: ['yuanbao', '元宝'] }),
  entry({ id: 'minimax-code', name: 'MiniMax Code', vendor: 'MiniMax', region: 'cn', category: 'cli', configPaths: ['~/.minimax', '%APPDATA%/MiniMax', '%LOCALAPPDATA%/Programs/MiniMax'], commands: ['minimax', 'mmx'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_USAGE, nameHints: ['minimax'] }),
  entry({ id: 'mimo-code', name: 'MiMo Code（小米）', vendor: 'Xiaomi', region: 'cn', category: 'cli', configPaths: ['~/.mimo', '%LOCALAPPDATA%/Programs/MiMo'], commands: ['mimo'], instructionFiles: ['AGENTS.md'], nameHints: ['mimo', 'xiaomi'] }),
  entry({ id: 'antigravity', name: 'Antigravity', vendor: 'Google', category: 'ide', configPaths: ['~/.antigravity', '%APPDATA%/Antigravity', '%LOCALAPPDATA%/Programs/Antigravity'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_READ, nameHints: ['antigravity'] }),
  entry({ id: 'zcode', name: 'ZCode', vendor: 'ZCode', category: 'cli', configPaths: ['~/.zcode', '%LOCALAPPDATA%/zcode', '%LOCALAPPDATA%/Programs/ZCode'], commands: ['zcode'], instructionFiles: ['AGENTS.md'], sessionSupport: SESSION_USAGE, nameHints: ['zcode'] }),
  entry({ id: 'mistral-vibe', name: 'Mistral Vibe', vendor: 'Mistral', category: 'cli', configPaths: ['~/.vibe', '~/.config/vibe'], commands: ['vibe'], instructionFiles: ['AGENTS.md'], nameHints: ['mistral', 'mistral vibe'] }),
  entry({ id: 'marscode', name: 'MarsCode（字节）', vendor: 'ByteDance', region: 'cn', category: 'ide', configPaths: ['~/.marscode', '%LOCALAPPDATA%/Programs/Marscode'], instructionFiles: ['AGENTS.md'], nameHints: ['marscode'] }),
  entry({ id: 'deveco-code', name: 'DevEco Code（华为）', vendor: 'Huawei', region: 'cn', category: 'ide', configPaths: ['~/.deveco', '%LOCALAPPDATA%/Programs/DevEco'], instructionFiles: ['AGENTS.md'], nameHints: ['deveco', 'huawei'] }),
  entry({ id: 'warp', name: 'Warp', vendor: 'Warp', category: 'cli', configPaths: ['~/.warp', '%LOCALAPPDATA%/Programs/Warp'], commands: ['warp'], instructionFiles: ['AGENTS.md'], nameHints: ['warp'] }),
  entry({ id: 'zed', name: 'Zed', vendor: 'Zed', category: 'ide', configPaths: ['~/.config/zed', '%APPDATA%/Zed'], commands: ['zed'], instructionFiles: ['.rules'], nameHints: ['zed'] })
]);

const BY_ID = new Map(AGENT_CATALOG.map(item => [item.id, item]));
export const AGENT_IDS = Object.freeze(AGENT_CATALOG.map(item => item.id));

export function agentMeta(id) {
  return BY_ID.get(String(id || '').toLowerCase()) || null;
}

// 未知应用名是否像 Agent：用于本地发现里生成 found-* 条目。宁可少报，不把普通软件当 Agent。
const AGENT_HINTS = Object.freeze([
  'claude', 'codex', 'cursor', 'windsurf', 'cline', 'roo', 'kilo', 'copilot', 'aider', 'opencode',
  'goose', 'kiro', 'junie', 'trae', 'qoder', 'codebuddy', 'iflow', 'kimi', 'minimax', 'mimo',
  'antigravity', 'zcode', 'lingma', 'comate', 'codegeex', 'qwen', 'doubao', 'yuanbao', 'workbuddy',
  'work buddy', 'deepseek', 'dsh', 'gemini', 'marscode', 'deveco', 'mistral', 'openclaw',
  'claude code', 'cody', 'droid', 'factory', 'continue.dev', '通义', '灵码', '豆包', '元宝', '心流'
]);
const NOISE_HINTS = Object.freeze([
  'update', 'updater', 'uninstall', 'crash', 'crashpad', 'reporter', 'helper', 'service',
  'telemetry', 'installer', 'setup', 'unins', 'webview', 'runtime', 'daemon', 'recovery',
  'elevation', 'notification', 'squirrel', 'benchmark', 'screenshot', 'worker'
]);

const normalizeName = value => String(value || '').toLowerCase().replace(/[\s._\-()（）[\]]+/g, ' ').trim();

export function looksLikeAgentName(name) {
  const text = normalizeName(name);
  if (!text) return false;
  return AGENT_HINTS.some(hint => text.includes(normalizeName(hint)));
}

export function isNoiseName(name) {
  const text = normalizeName(name);
  if (!text) return true;
  return NOISE_HINTS.some(hint => text.includes(hint));
}

// 在注册表里按名称找 Agent；优先更长的 hint，避免 'codex' 抢先匹配 'codex desktop' 之外的情况。
export function matchAgentByName(name) {
  const raw = String(name || '');
  const text = normalizeName(raw);
  if (!text) return null;
  let best = null;
  for (const meta of AGENT_CATALOG) {
    const hints = [meta.id, meta.name, ...(meta.nameHints || [])].map(normalizeName).filter(item => item.length >= 3);
    for (const hint of hints) {
      if (!text.includes(hint)) continue;
      if (!best || hint.length > best.hintLength) best = { id: meta.id, hintLength: hint.length };
    }
  }
  return best?.id || null;
}

export function slugifyDiscovered(name, fallbackHash = '') {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  if (slug) return slug;
  const hash = String(fallbackHash || '').replace(/[^a-f0-9]/gi, '').slice(0, 8).toLowerCase();
  return hash ? `app-${hash}` : 'app';
}
