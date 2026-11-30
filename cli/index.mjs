#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { boolFlag, parseArgs } from './lib/args.mjs';
import { CliError } from './lib/client.mjs';
import { resolveContext } from './lib/context.mjs';
import { createOutput } from './lib/output.mjs';
import { doctor, login, logout, status } from './commands/meta.mjs';
import { agents, memory, projects, routines } from './commands/resources.mjs';
import { runs, tickets } from './commands/tickets.mjs';
import { workspaces } from './commands/workspaces.mjs';
import { reviews } from './commands/reviews.mjs';
import { gates, workers } from './commands/orchestration.mjs';

const help = `lagent — Lagent 指挥台命令行

用法：
  lagent <命令> [子命令] [参数] [--json]

常用：
  lagent status [--json]                      服务状态、执行器与工单概览
  lagent doctor [--bundle] [--out <文件>]     执行环境检查，可生成诊断包
  lagent projects list                        项目列表
  lagent agents list                          执行器列表
  lagent tickets list [--status <状态>]       工单列表
  lagent tickets create --project <id> --command "目标" [--executor codex] [--wait]
  lagent tickets get|approve|reject|stop <id>
  lagent runs create --goal "目标" [--project <id>]
  lagent runs get|approve|cancel <id>
  lagent workers list --run <runId>         编排任务与执行尝试（需服务端开启协议）
  lagent workers task --run <id> --title "任务" [--gate "确认"] [--depends-on a,b]
  lagent workers dispatch <taskId> [--executor codex]
  lagent workers done <dispatchId> --outcome succeeded --exit-code 0
  lagent workers message <dispatchId> --kind question|answer --body "..."
  lagent gates list --run <runId>
  lagent gates resolve <gateId> --decision allow|deny
  lagent workspaces list --project <id>       工作区
  lagent workspaces create --project <id> --name <名字>
  lagent workspaces diff <id> [--patch]       结构化 diff
  lagent workspaces commit <id> --message "..."
  lagent workspaces merge <id> --confirm      合并回主工作区（需显式确认）
  lagent workspaces delete <id> [--delete-branch]
  lagent reviews list --workspace <id>        行级批注
  lagent reviews add --workspace <id> --file a.ts --line 12 --body "..."
  lagent reviews send --workspace <id> --executor codex
  lagent memory search --project <id> --query "关键词"
  lagent memory save --text "要记住的内容" [--type decision]
  lagent routines list|run <id>
  lagent login --url https://lagent.site --username <用户> [--password <密码>]
  lagent logout

认证与地址：
  默认 http://127.0.0.1:3001；可用 --url、LAGENT_URL 覆盖。
  云端用 lagent login 保存会话 Cookie；脚本可用 LAGENT_TOKEN 走 Bearer。
  --json 输出单行 {"ok":true,"result":...}；失败写 stderr，退出码非 0。
`;

const HANDLERS = { status, doctor, login, logout, projects, agents, tickets, runs, workspaces, reviews, memory, routines, workers, gates };

function version() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version || '';
  } catch { return ''; }
}

export async function main(argv = [], { env = process.env, fetchImpl, stdout = process.stdout, stderr = process.stderr } = {}) {
  const { flags, positionals } = parseArgs(argv);
  const output = createOutput({ json: boolFlag(flags, 'json'), stdout, stderr });
  if (boolFlag(flags, 'version')) { output.line(version()); return 0; }
  if (!positionals.length || boolFlag(flags, 'help')) { output.line(help); return 0; }
  const name = positionals[0];
  const handler = HANDLERS[name];
  if (!handler) {
    output.fail(new CliError(`未知命令：${name}。运行 lagent --help 查看用法`, { code: 'UNKNOWN_COMMAND' }));
    return 1;
  }
  const context = resolveContext({ flags, env, fetchImpl });
  try {
    const outcome = await handler({ ...context, flags, positionals, output, env });
    return Number.isSafeInteger(outcome) ? outcome : 0;
  } catch (error) {
    output.fail(error);
    return 1;
  }
}

const direct = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (direct) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write(`error: CLI_ERROR: ${error?.stack || error}\n`);
    process.exitCode = 1;
  });
}
