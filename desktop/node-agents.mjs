import { acpExecutors } from '../server/work/executors/acp.js';
import { claudeCodeExecutor } from '../server/work/executors/claude-code.js';
import { codexExecutor } from '../server/work/executors/codex.js';
import { localAgentExecutors } from '../server/work/executors/local-agent.js';
import { workbuddyExecutor } from '../server/work/executors/workbuddy.js';
import { resolveWorkbuddyExe } from '../server/work/workbuddy-app.js';

// 本机执行节点能上报的 Agent。服务器探测不到用户电脑上的 CLI，
// 所以 ACP 适配器与 WorkBuddy 也要在这里注册，否则它们只出现在「已安装」列表里却无法派活。
export function createNodeAgentExecutors({ store, cwd, environment = process.env, workbuddyExe = resolveWorkbuddyExe(environment) } = {}) {
  if (!store || typeof cwd !== 'string' || !cwd) throw new TypeError('本机执行节点需要 store 与工作目录');
  const executors = [
    claudeCodeExecutor({ store, cwd, environment }),
    codexExecutor({ store, cwd, environment }),
    ...localAgentExecutors({ store, cwd, environment }),
    ...acpExecutors({ store, cwd, environment })
  ];
  // WorkBuddy 没有命令行，只有装了桌面端才注册；否则会多出一个注定失败的执行器。
  if (workbuddyExe) executors.push(workbuddyExecutor({ store, exe: workbuddyExe }));
  return executors;
}