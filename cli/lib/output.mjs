// 输出契约：成功时默认人类可读；--json 时写单行 {"ok":true,"result":...}。
// 失败一律写 stderr，格式 `error: <code>: <message>`，退出码非 0。
export function createOutput({ json = false, stdout = process.stdout, stderr = process.stderr } = {}) {
  return {
    json,
    ok(result, printer) {
      if (json) {
        stdout.write(`${JSON.stringify({ ok: true, result })}\n`);
        return;
      }
      if (typeof printer === 'function') printer(result);
      else stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    },
    line(text = '') {
      if (!json) stdout.write(`${text}\n`);
    },
    fail(error) {
      const code = error?.code || 'CLI_ERROR';
      const message = error?.message || String(error);
      stderr.write(`error: ${code}: ${message}\n`);
    }
  };
}
