export interface PlanGoalSection {
  label: string;
  items: string[];
  list: boolean;
}

export interface ParsedPlanGoal {
  title: string;
  long: boolean;
  sections: PlanGoalSection[];
}

const LABEL_WORDS = [
  '项目路径', '项目目录', '项目', '目标', '需求', '背景', '实现建议', '实现思路', '实现方案', '方案',
  '多 Agent 分工', '多Agent分工', '多 Agent 分工与验收', '分工', '约束条件', '约束', '限制', '边界',
  '验收标准', '验收', '交付物', '交付', '注意事项', '要求', '步骤', '任务', '范围', '说明', '禁止项',
];
const LABEL_ALT = LABEL_WORDS.map(word => word.replace(/\s+/g, '\\s*')).join('|');
const BRACKET_HEAD = /^【([^】\n]{1,24})】\s*([\s\S]*)$/;
const LABEL_HEAD = new RegExp(`^(${LABEL_ALT})\\s*[：:]\\s*([\\s\\S]*)$`);
const BULLET_HEAD = /^(?:[-*•·]\s+|[（(]\d+[）)]\s*|\d+[)）]\s*|\d+[.、]\s+|[①-⑩]\s*|[一二三四五六七八九十]+、\s*|第[一二三四五六七八九十\d]+步[：:、]?\s*)(.+)$/;
const INLINE_MARK = new RegExp(`([。；;！!？?]\\s*|\\s+)((?:【[^】\\n]{1,24}】|(?:${LABEL_ALT})\\s*[：:]))`, 'g');
const ENUM_MARK = /(?:^|[\s。；;])(?:(\d+[)）])|([（(]\d+[）)])|([①-⑩]))\s*/g;

const stripTitleNoise = (value: string) => value
  .replace(/^【[^】]*】\s*/, '')
  .replace(/^[^\s：:]{1,16}[：:]\s*/, '')
  .replace(/\s+/g, ' ')
  .replace(/^[\s\-—·]+|[\s。；;，,]+$/g, '')
  .trim();

const clip = (value: string, max = 56) => value.length > max ? `${value.slice(0, max).trimEnd()}…` : value;

function splitEnum(body: string): string[] {
  const matches = [...body.matchAll(ENUM_MARK)].filter(match => match.index !== undefined && match[1] || match[2] || match[3]);
  if (matches.length < 2) return [];
  const first = matches[0].index ?? 0;
  const prefix = body.slice(0, first).trim();
  return [...(prefix ? [prefix] : []), ...matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : undefined;
    return body.slice(start, end).trim();
  }).filter(Boolean)];
}

function splitSentences(body: string): string[] {
  if (body.length <= 90) return [body];
  return body.split(/(?<=[。；;！!？?])/).map(item => item.trim()).filter(Boolean);
}

function normalizeLines(goal: string) {
  return goal
    .replace(/\r\n?/g, '\n')
    .replace(/([。；;！!？?])\s*(【[^】\n]{1,24}】)/g, '$1\n$2')
    .replace(new RegExp(`([。；;！!？?])\\s*((?:${LABEL_ALT})\\s*[：:])`, 'g'), '$1\n$2')
    .replace(INLINE_MARK, '$1\n$2')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

function pushSection(sections: PlanGoalSection[], label: string, body: string) {
  const text = body.trim();
  if (!text) {
    if (label && !sections.some(section => section.label === label)) sections.push({ label, items: [], list: false });
    return;
  }
  const enumerated = splitEnum(text);
  const items = enumerated.length ? enumerated : splitSentences(text).map(item => item.replace(/^[-*•·]\s+/, '').trim()).filter(Boolean);
  const list = enumerated.length > 0 || items.length > 1 && /[；;]/.test(text);
  const existing = label ? sections.find(section => section.label === label) : null;
  if (existing) {
    existing.items.push(...items);
    existing.list = existing.list || list;
    return;
  }
  sections.push({ label, items, list });
}

export function parsePlanGoal(raw: string): ParsedPlanGoal {
  const goal = String(raw || '').trim();
  if (!goal) return { title: '交付计划', long: false, sections: [] };
  const long = goal.length > 90 || /\n/.test(goal) || /【[^】]{1,24}】/.test(goal);
  if (!long) return { title: goal, long: false, sections: [] };
  const trimmed = goal.split('\n')[0].trim();
  const sections: PlanGoalSection[] = [];
  let current = '';
  for (const line of normalizeLines(goal)) {
    const bracket = line.match(BRACKET_HEAD);
    const label = bracket ? bracket[1].trim() : line.match(LABEL_HEAD)?.[1]?.replace(/\s+/g, ' ').trim();
    if (bracket || label) {
      current = label || '';
      pushSection(sections, current, bracket ? bracket[2] : line.replace(LABEL_HEAD, '$2'));
      continue;
    }
    const bullet = line.match(BULLET_HEAD);
    if (bullet) {
      if (!current && !sections.length) pushSection(sections, '', '');
      const target = sections.length ? sections[sections.length - 1] : null;
      if (target) {
        target.items.push(bullet[1].trim());
        if (target.items.length > 1) target.list = true;
      }
      continue;
    }
    pushSection(sections, current, line);
  }
  const meaningful = sections.find(section => section.items.length && /需求|目标|任务|方案/.test(section.label))
    || sections.find(section => section.items.length && section.label && !/项目|路径|目录/.test(section.label))
    || sections.find(section => section.items.length);
  const candidate = meaningful ? meaningful.items[0] : trimmed;
  const stripped = stripTitleNoise(candidate);
  const title = stripped ? clip(stripped) : clip(stripTitleNoise(trimmed) || '交付计划');
  return { title: title || '交付计划', long: true, sections };
}
