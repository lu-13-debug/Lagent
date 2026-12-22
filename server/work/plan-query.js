import { workError } from './domain.js';

// GET /api/work/plans 的领域参数校验：路由只做 HTTP 适配，非法值统一在这里拒绝。
const PLAN_LIST_STATUSES = Object.freeze(['active', 'completed', 'partial', 'failed', 'cancelled']);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function normalizePlanListOptions(options, { maxLimit = 100, defaultLimit = 20 } = {}) {
  if (typeof options === 'number') options = { limit: options };
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  let status = '';
  if (opts.status !== undefined && opts.status !== null) {
    if (typeof opts.status !== 'string') throw Object.assign(workError(`计划状态筛选无效，可选：${PLAN_LIST_STATUSES.join('、')}`, 400), { code: 'INVALID_PLAN_STATUS' });
    status = opts.status.trim();
    if (status && !PLAN_LIST_STATUSES.includes(status)) throw Object.assign(workError(`计划状态筛选无效，可选：${PLAN_LIST_STATUSES.join('、')}`, 400), { code: 'INVALID_PLAN_STATUS' });
  }
  let projectId = '';
  if (opts.projectId !== undefined && opts.projectId !== null) {
    if (typeof opts.projectId !== 'string') throw Object.assign(workError('项目筛选参数无效', 400), { code: 'INVALID_PLAN_PROJECT' });
    projectId = opts.projectId.trim();
    if (projectId && !SAFE_ID.test(projectId)) throw Object.assign(workError('项目筛选参数无效', 400), { code: 'INVALID_PLAN_PROJECT' });
  }
  let cursor = '';
  if (opts.cursor !== undefined && opts.cursor !== null) {
    if (typeof opts.cursor !== 'string') throw Object.assign(workError('分页游标无效', 400), { code: 'INVALID_PLAN_CURSOR' });
    cursor = opts.cursor.trim();
    if (cursor && !SAFE_ID.test(cursor)) throw Object.assign(workError('分页游标无效', 400), { code: 'INVALID_PLAN_CURSOR' });
  }
  const limit = Number.isSafeInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, maxLimit) : defaultLimit;
  return { status, projectId, cursor, limit };
}
