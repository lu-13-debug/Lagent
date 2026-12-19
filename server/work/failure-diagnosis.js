// 执行失败的统一诊断：把各执行器、CLI 与上游供应商的原始报错归一成稳定错误码，
// 给出用户能看懂的原因与下一步建议；原始报错只保留脱敏后的短摘录。
const MAX_RAW = 240;
const MAX_MESSAGE = 300;
const MAX_HINT = 200;
const MAX_ACTIVITY = 12;

const clean = (value, limit = MAX_RAW) => String(value ?? '')
  .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/(?:sk-|pk-|rk-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
  .replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]')
  .replace(/((?:api[_-]?key|token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, limit);

const activityText = activity => (Array.isArray(activity) ? activity : [])
  .slice(-MAX_ACTIVITY)
  .map(item => (typeof item === 'string' ? item : `${item?.text || ''} ${item?.detail || ''}`))
  .join(' ');

const RULES = [
  {
    code: 'ACCEPTANCE_FAILED',
    label: '验收未通过',
    pattern: /验收未通过|评审未通过|验收失败/,
    hint: '查看验收输出或评审意见，修复后重新验收。',
    retryable: true
  },
  {
    code: 'TIMEOUT',
    label: '执行超时',
    pattern: /执行超过\s*\d+(?:\.\d+)?\s*分钟被中止|timed?\s*out|timeout/i,
    hint: '先检查已产生的文件，再重试或把任务拆小。',
    retryable: true
  },
  {
    code: 'PERMISSION_DENIED',
    label: '权限受限',
    pattern: /permission[-_ ]?(?:mode|denied|prompt)|not allowed|not permitted|requires? (?:user )?(?:approval|permission)|approval required|denied by (?:policy|permission)|without (?:user )?approval|acceptEdits|权限不足|无权限|拒绝访问|用户拒绝/i,
    hint: '调整任务范围或权限档位后重试；完全权限范围更宽，请先确认风险。',
    retryable: true
  },
  {
    code: 'MAX_TURNS',
    label: '回合或步数用尽',
    pattern: /error_max_turns|maximum number of turns|max(?:imum)?[ _-]?turns|\bnum_turns\b.{0,12}\bmax\b|到达步数上限|步数上限|回合(?:数)?(?:已)?(?:用完|用尽|达到上限)/i,
    hint: '调高 maxTurns/步数上限后重试，或把任务拆成更小的步骤。',
    retryable: true
  },
  {
    code: 'PROVIDER_INPUT_UNSUPPORTED',
    label: '上游不支持该输入格式',
    pattern: /file content parts are not supported|image_url part|unsupported (?:file|content|media) type|invalid_request_error.{0,80}(?:file|image|pdf)/i,
    hint: '把附件转成纯文本或图片，或换用支持该文件类型的模型/执行器后重试。',
    retryable: false
  },
  {
    code: 'AUTH_FAILED',
    label: '凭据或权限校验失败',
    pattern: /\b(?:401|403)\b|unauthori[sz]ed|authentication (?:failed|required)|invalid (?:api )?key|api key.{0,24}(?:invalid|missing|expired)|NO_PERMISSION|INVALID_KEY/i,
    hint: '检查模型供应商的 API Key、登录状态与账号权限后重试。',
    retryable: false
  },
  {
    code: 'RATE_LIMITED',
    label: '被上游限流',
    pattern: /\b429\b|rate[-_ ]?limit|too many requests|RATE_LIMITED/i,
    hint: '稍等片刻后重试，或切换到其他模型供应商。',
    retryable: true
  },
  {
    code: 'PARSE_ERROR',
    label: '输出解析失败',
    pattern: /Unexpected token|SyntaxError|invalid json|JSON(?:Decode)?Error|结构化输出(?:解析失败|无效)|不是合法\s*JSON|JSON parse/i,
    hint: '重试一次；若持续出现，检查 CLI 版本或换用更稳定的执行器。',
    retryable: true
  },
  {
    code: 'NETWORK',
    label: '网络或上游服务异常',
    pattern: /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed|Connection was reset|network (?:error|timeout)|connection (?:reset|refused)|\b50[234]\b/i,
    hint: '检查网络与供应商服务状态后重试。',
    retryable: true
  },
  {
    code: 'PROVIDER_REJECTED',
    label: '上游拒绝了请求',
    pattern: /invalid_request_error|\b400\b|\b422\b|bad request|unprocessable|context length|maximum context|too long/i,
    hint: '检查模型名称、输入大小与格式限制，调整后重试。',
    retryable: false
  },
  {
    code: 'INTERRUPTED',
    label: '执行被中断',
    pattern: /服务已重启|任务已中断|已停止等待|interrupted/i,
    hint: '重试即可重新开始；已经写到项目目录的文件会保留。',
    retryable: true
  },
  {
    code: 'EXECUTOR_UNAVAILABLE',
    label: '执行器不可用',
    pattern: /未配置可用|未找到.{0,20}(?:CLI|Git)|不可用|\bENOENT\b/,
    hint: '在设置中检查该执行器的安装、路径与登录状态后重试。',
    retryable: false
  },
  {
    code: 'EXECUTOR_EXIT',
    label: '执行器异常退出',
    pattern: /CLI 退出码|退出码\s*\d+/,
    hint: '查看时间线里的执行记录定位原因后重试。',
    retryable: true
  }
];

function diagnosis(code, label, message, hint, retryable) {
  return {
    code,
    label,
    message: clean(message, MAX_MESSAGE) || label,
    hint: clean(hint, MAX_HINT),
    retryable: retryable === true
  };
}

/**
 * @param {{error?: unknown, summary?: string, missing?: string[], timedOut?: boolean, artifacts?: any, activity?: any[], status?: string}} input
 */
export function classifyFailure(input = {}) {
  const missing = Array.isArray(input.missing) ? input.missing.filter(Boolean) : [];
  if (missing.length) {
    const listed = missing.slice(0, 6).join('、');
    const suffix = missing.length > 6 ? ` 等 ${missing.length} 个` : '';
    return diagnosis('ARTIFACT_MISSING', '缺少交付文件', `任务已结束，但缺少交付文件：${listed}${suffix}`, '确认文件写到了约定目录和文件名，然后重试。', true);
  }
  const rawSource = input.error || input.artifacts?.cli?.error || input.summary || '';
  const raw = clean(rawSource, MAX_MESSAGE) || '执行器没有返回错误详情';
  const haystack = [rawSource, input.summary, input.artifacts?.cli?.error, activityText(input.activity)]
    .filter(Boolean).join(' ').slice(0, 12000);
  if (input.timedOut === true || input.artifacts?.cli?.timedOut === true) {
    return diagnosis('TIMEOUT', '执行超时', rawSource ? `执行超时被中止：${raw}` : '执行超过时限被中止，产出可能不完整。', '先检查已产生的文件，再重试或把任务拆小。', true);
  }
  for (const rule of RULES) {
    if (rule.pattern.test(haystack)) {
      return diagnosis(rule.code, rule.label, raw, rule.hint, rule.retryable);
    }
  }
  return diagnosis('EXECUTOR_FAILED', '执行失败', raw, '查看执行记录与时间线定位失败步骤，修正后重试。', true);
}

export { RULES as FAILURE_RULES };
