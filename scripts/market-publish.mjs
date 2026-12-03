#!/usr/bin/env node
// 发布插件到自建市场：校验清单 → 确定性打包 → 计算摘要 → 上传。
// 用法：node scripts/market-publish.mjs ./my-plugin --server https://lagent.site --token <token>
import path from 'node:path';
import { buildPackageFromDirectory } from '../server/work/market/package.js';

const args = process.argv.slice(2);
const valueOf = name => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : '';
};
const dir = args.find(item => !item.startsWith('--') && item !== valueOf('--server') && item !== valueOf('--token') && item !== valueOf('--changelog')) || '.';
const server = (valueOf('--server') || process.env.LAGENT_PLUGIN_MARKET_URL || 'https://lagent.site').replace(/\/+$/, '');
const token = valueOf('--token') || process.env.LAGENT_MARKET_ADMIN_TOKEN || '';
const changelog = valueOf('--changelog');
const dryRun = args.includes('--dry-run');

if (args.includes('--help') || args.includes('-h')) {
  console.log(`用法：node scripts/market-publish.mjs <插件目录> [选项]

选项：
  --server <url>      市场地址，默认 https://lagent.site
  --token <token>     发布令牌，默认读 LAGENT_MARKET_ADMIN_TOKEN
  --changelog <text>  本次变更说明
  --dry-run           只打包校验，不上传`);
  process.exit(0);
}

try {
  const { manifest, buffer, files, digest } = await buildPackageFromDirectory(path.resolve(dir));
  console.log(`插件：${manifest.displayName}（${manifest.name}@${manifest.version}）`);
  console.log(`文件：${files.length} 个 · 包体 ${Math.ceil(buffer.length / 1024)} KB`);
  console.log(`sha256：${digest}`);
  if (dryRun) {
    console.log('dry-run：校验通过，未上传。');
    process.exit(0);
  }
  if (!token) {
    console.error('缺少发布令牌：传 --token，或设置 LAGENT_MARKET_ADMIN_TOKEN。');
    process.exit(1);
  }
  const response = await fetch(`${server}/api/market/publish`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/zip',
      Authorization: `Bearer ${token}`,
      ...(changelog ? { 'X-Lagent-Changelog': encodeURIComponent(changelog) } : {}),
    },
    body: buffer,
    signal: AbortSignal.timeout(120_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`发布失败（${response.status}）：${body?.error || '服务端返回异常'}`);
    process.exit(1);
  }
  console.log(`${body.created ? '已发布' : '版本已存在'}：${body.plugin?.name || manifest.name}@${body.version?.version || manifest.version}`);
  if (body.packageUrl) console.log(`包地址：${server}${body.packageUrl}`);
} catch (error) {
  console.error(`发布失败：${error?.message || error}`);
  process.exit(1);
}
