// 前端按错误码决定是否弹确认、切换冲突或给出设置入口；只公开有界面契约的业务码。
export const PUBLIC_API_ERROR_CODES = new Set([
  'MCP_CONFIG_CHANGED',
  'skill_exists',
  'plugin_skill_exists',
  'CONNECTOR_DISABLED',
  'STALE_ARTIFACTS',
  'APPROVALS_DISABLED',
  'ATTACHMENT_EXECUTABLE_CONFIRM',
  'ATTACHMENT_ABORTED',
  'ATTACHMENT_TYPE_MISMATCH',
  'ATTACHMENT_TOO_LARGE',
  'ATTACHMENT_QUOTA_EXCEEDED',
  'PHONE_CODE_REQUIRED'
]);

const PUBLIC_FIELDS = {
  MCP_CONFIG_CHANGED: ['changes'],
  skill_exists: ['conflict'],
  plugin_skill_exists: ['conflict'],
  STALE_ARTIFACTS: ['stale']
};

export const isPublicApiErrorCode = value => PUBLIC_API_ERROR_CODES.has(value);

export const publicApiErrorFields = (code, error) => {
  const fields = {};
  for (const key of PUBLIC_FIELDS[code] || []) {
    const value = error?.[key];
    if (value && typeof value === 'object') fields[key] = value;
  }
  return fields;
};
