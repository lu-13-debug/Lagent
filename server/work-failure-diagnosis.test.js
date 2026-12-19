import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { classifyFailure } from './work/failure-diagnosis.js';
import { createTempDir, removeTempDir } from './test-temp.js';

test('失败分类把常见上游、权限、超时与交付问题归一为稳定错误码', () => {
  const cases = [
    [{ error: 'HTTP 400 OpenCode Go: Upstream request failed: [invalid_request_error] .messages[10]: file content parts are not supported here; send the image as an image_url part' }, 'PROVIDER_INPUT_UNSUPPORTED', false],
    [{ error: 'Claude Code error_max_turns' }, 'MAX_TURNS', true],
    [{ artifacts: { cli: { timedOut: true } }, error: '执行超过 5 分钟被中止' }, 'TIMEOUT', true],
    [{ error: 'Bash tool requires approval in acceptEdits mode' }, 'PERMISSION_DENIED', true],
    [{ error: 'Claude Code error_max_turns', activity: [{ kind: 'tool', text: 'Bash 被拒绝：requires approval' }] }, 'PERMISSION_DENIED', true],
    [{ error: '401 Unauthorized: invalid api key' }, 'AUTH_FAILED', false],
    [{ error: '429 Too Many Requests' }, 'RATE_LIMITED', true],
    [{ error: 'Unexpected token < in JSON at position 0' }, 'PARSE_ERROR', true],
    [{ error: 'fetch failed: ECONNRESET' }, 'NETWORK', true],
    [{ error: 'HTTP 400 invalid_request_error: context length exceeded' }, 'PROVIDER_REJECTED', false],
    [{ error: '服务已重启，上次任务已中断' }, 'INTERRUPTED', true],
    [{ missing: ['deliverables/report.docx', 'deliverables/data.xlsx'] }, 'ARTIFACT_MISSING', true],
    [{ summary: '验收未通过：npm test' }, 'ACCEPTANCE_FAILED', true],
    [{ error: '无法归类的未知故障' }, 'EXECUTOR_FAILED', true]
  ];
  for (const [input, code, retryable] of cases) {
    const result = classifyFailure(input);
    assert.equal(result.code, code, JSON.stringify(input));
    assert.equal(result.retryable, retryable, code);
    assert.ok(result.label && result.message && result.hint, `${code} 需要可读诊断`);
    assert.ok(result.message.length <= 300, `${code} 诊断摘要不能过长`);
  }
});

test('失败分类的公开摘要不泄露密钥形态文本', () => {
  const secret = 'sk-' + '1234567890abcdef';
  const result = classifyFailure({ error: `provider failed api_key=${secret} Bearer abc.def.ghi` });
  assert.equal(result.code, 'EXECUTOR_FAILED');
  assert.ok(!result.message.includes(secret));
  assert.ok(!result.message.includes('abc.def.ghi'));
  assert.match(result.message, /REDACTED/);
});

test('引擎把失败诊断写入工单、报告与时间线，重试成功后清除', t => {
  const dir = createTempDir('lagent-diagnosis-');
  const store = new Store(dir);
  let calls = 0;
  const executor = {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment) {
      calls += 1;
      if (calls === 1) {
        return {
          id: assignment.id, ticketId: ticket.id, status: 'failed',
          error: 'HTTP 400 invalid_request_error: file content parts are not supported here; send the image as an image_url part',
          artifacts: { cli: { error: 'HTTP 400 invalid_request_error: file content parts are not supported here; send the image as an image_url part' } }
        };
      }
      return { id: assignment.id, ticketId: ticket.id, status: 'completed', report: { summary: '重试成功' }, artifacts: {} };
    },
    get: () => null
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: dir,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    policy: { allowedExecutors: ['codex'], requireApproval: false, permission: 'workspace' }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const ticket = engine.command({ text: '分析附件', executorId: 'codex' });
  assert.equal(ticket.status, 'failed');
  assert.equal(ticket.diagnosis?.code, 'PROVIDER_INPUT_UNSUPPORTED');
  assert.equal(ticket.diagnosis.retryable, false);
  assert.match(ticket.diagnosis.hint, /纯文本|图片/);

  const detail = engine.detail(ticket.id);
  const failedReport = detail.reports.find(report => report.kind === 'failed');
  assert.equal(failedReport.diagnosis?.code, 'PROVIDER_INPUT_UNSUPPORTED');
  const trace = engine.ticketTrace(ticket.id);
  const reportSpan = trace.spans.find(span => span.kind === 'report' && span.diagnosis);
  assert.equal(reportSpan.diagnosis.code, 'PROVIDER_INPUT_UNSUPPORTED');

  const retried = engine.action(ticket.id, 'retry');
  assert.equal(retried.status, 'completed');
  assert.equal(retried.diagnosis, null);
  const after = engine.detail(ticket.id);
  assert.equal(after.ticket.diagnosis, null);
  assert.ok(after.reports.filter(report => report.kind === 'ready').every(report => !report.diagnosis));
});
