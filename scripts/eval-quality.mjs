// 可选质量分级评测（真实模型产物 + 分级 rubric）：npm run eval:quality [-- --task <id>]
// 支持 --regrade <产物目录> 重新评分与 --keep-data 保留运行数据。
import { runLiveSuite } from '../server/eval/live-suite.js';
import { QUALITY_TASKS } from '../server/eval/quality-tasks.js';

await runLiveSuite({
  title: '质量分级评测',
  dirName: 'eval-quality',
  tasks: QUALITY_TASKS,
  permission: 'full',
  maxTurns: 20,
  timeoutMs: 300000,
  supportsKeepData: true,
});
