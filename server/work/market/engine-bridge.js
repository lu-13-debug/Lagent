import { createMarketService } from './service.js';

/**
 * 把插件市场接进引擎：服务构造、技能索引合并和对外 API 都放在这里，
 * 避免 engine.js 继续膨胀，也避免市场逻辑散落到路由层。
 */
export function createMarketBridge({ db, projects, store, options = {}, env = process.env, now }) {
  const marketService = options.market || createMarketService({
    db,
    projects,
    store,
    home: options.home,
    ownerId: options.ownerId || 'local',
    marketDir: options.marketDir,
    remoteUrl: options.marketRemoteUrl,
    remoteToken: env.LAGENT_PLUGIN_MARKET_TOKEN || '',
    now,
    env,
    allowHttp: options.marketAllowHttp === true || env.LAGENT_PLUGIN_MARKET_ALLOW_HTTP === '1',
  });

  const methods = {
    marketCatalog: input => marketService.catalog(input),
    marketPlugin: name => marketService.detail(name),
    marketInstalled: () => ({ plugins: marketService.listInstalled() }),
    installMarketPlugin: input => marketService.install(input),
    enableMarketPlugin: id => marketService.setEnabled(id, true),
    disableMarketPlugin: id => marketService.setEnabled(id, false),
    updateMarketPlugin: (id, options) => marketService.update(id, options),
    removeMarketPlugin: id => marketService.remove(id),
    setMarketPluginMcp: (id, enabled) => marketService.setMcpEnabled(id, enabled),
    marketCommands: projectId => ({ commands: marketService.commands(projectId) }),
    publishMarketPlugin: (buffer, publishOptions) => marketService.publish(buffer, publishOptions),
    marketPackage: (name, version) => marketService.packageFile(name, version),
  };

  return { marketService, methods };
}

/** 项目级覆盖全局；同层先到先得，避免同名技能在提示里出现两次。 */
export function mergedSkillIndex(projectId, skillService, marketService) {
  const picked = new Map();
  const candidates = [
    ...skillService.enabledForProject(projectId),
    ...marketService.enabledSkillsForProject(projectId),
  ];
  for (const skill of candidates) {
    const current = picked.get(skill.name);
    if (!current || (skill.scope === 'project' && current.scope !== 'project')) picked.set(skill.name, skill);
  }
  return [...picked.values()];
}

export function enabledSkillNames(projectId, skillService, marketService) {
  return [...new Set(mergedSkillIndex(projectId, skillService, marketService).map(skill => skill.name))];
}

// 斜杠菜单只需要元数据：权限与风险来自安装记录，不读取 SKILL.md 正文。
export function mergedSkillDetails(projectId, skillService, marketService) {
  const rows = skillService.list();
  return mergedSkillIndex(projectId, skillService, marketService).map(skill => {
    const row = rows.find(item => item.name === skill.name && item.scope === skill.scope && ((item.projectId || null) === (skill.projectId || null)))
      || rows.find(item => item.name === skill.name);
    return {
      name: skill.name,
      description: skill.description || '',
      scope: skill.scope,
      permissions: row?.permissions && typeof row.permissions === 'object' ? row.permissions : {},
      risk: row?.review?.risk || 'medium'
    };
  });
}
