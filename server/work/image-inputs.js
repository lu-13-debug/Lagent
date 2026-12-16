import path from 'node:path';

// 附件图片输入：只接受视觉模型支持的格式与本地绝对路径，去重后最多 6 张。
export const IMAGE_INPUT_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const MAX_INPUT_IMAGES = 6;
export const cleanImageInputs = value => {
  const seen = new Set();
  const result = [];
  for (const item of Array.isArray(value) ? value : []) {
    const raw = typeof item?.path === 'string' ? item.path.trim() : '';
    const mime = typeof item?.mime === 'string' ? item.mime.trim().toLowerCase() : '';
    if (!raw || raw.length > 600 || !path.isAbsolute(raw) || !IMAGE_INPUT_MIME.has(mime)) continue;
    const absolute = path.resolve(raw);
    if (seen.has(absolute)) continue;
    seen.add(absolute);
    result.push({
      name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : path.basename(absolute),
      mime,
      path: absolute
    });
    if (result.length >= MAX_INPUT_IMAGES) break;
  }
  return result;
};
