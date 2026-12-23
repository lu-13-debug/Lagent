import { baseExecutorId } from '../../executor-label';

// 本机 Agent 与供应商的品牌图标；不认识的用调用方给的兜底图形。
export const AGENT_ICONS: Record<string, string> = {
  model: '/favicon.svg',
  'claude-code': '/brands/anthropic.svg',
  codex: '/brands/openai.svg',
  opencode: '/brands/opencode.svg',
  'copilot-cli': '/brands/githubcopilot.svg',
  gemini: '/brands/gemini.svg',
  qwen: '/brands/qwen.svg',
  kimi: '/brands/kimi.svg',
  'cursor-agent': '/brands/cursor.svg',
  codebuddy: '/brands/codebuddy.svg',
  workbuddy: '/brands/workbuddy.svg',
};

export function agentIconSrc(...ids: (string | null | undefined)[]) {
  for (const id of ids) {
    const key = id ? baseExecutorId(id) : '';
    if (AGENT_ICONS[key]) return AGENT_ICONS[key];
  }
  return '';
}

const PROVIDER_BRANDS: [RegExp, string][] = [
  [/deepseek/i, '/brands/deepseek.svg'],
  [/qwen|dashscope|通义|aliyun|alibaba/i, '/brands/qwen.svg'],
  [/kimi|moonshot/i, '/brands/kimi.svg'],
  [/minimax/i, '/brands/minimax.svg'],
  [/openai|chatgpt/i, '/brands/openai.svg'],
  [/anthropic|claude/i, '/brands/anthropic.svg'],
  [/gemini|generativelanguage|google/i, '/brands/gemini.svg'],
  [/mistral/i, '/brands/mistral.svg'],
  [/bytedance|volces|doubao|豆包/i, '/brands/bytedance.svg'],
  [/opencode/i, '/brands/opencode.svg'],
];

export function providerIconSrc(name = '', baseUrl = '') {
  const text = `${name} ${baseUrl}`;
  return PROVIDER_BRANDS.find(([pattern]) => pattern.test(text))?.[1] || '';
}
