// 可选 Agent 细节问题评测：npm run eval:details [-- --task <id>] [-- --regrade <产物目录>]
import { runLiveSuite } from '../server/eval/live-suite.js';
import { DETAIL_TASKS } from '../server/eval/detail-tasks.js';

await runLiveSuite({
  title: 'Agent 细节问题专项评测',
  dirName: 'eval-details',
  tasks: DETAIL_TASKS,
  permission: 'workspace',
  maxTurns: 14,
  timeoutMs: 180000,
  detail: true,
});
