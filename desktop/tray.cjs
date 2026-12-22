const { allowedNavigation } = require('./runtime.cjs');
function trustedSender(event, contents, origin) {
  return Boolean(origin && contents && event.sender === contents && event.senderFrame === contents.mainFrame && allowedNavigation(event.senderFrame?.url, origin));
}
function validateSummaries(value) {
  if (!Array.isArray(value) || value.length > 20) return null;
  const result = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'id,status,title' || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 128 || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120 || !['running', 'awaiting_approval', 'completed', 'failed'].includes(item.status)) return null;
    result.push({ id: item.id, title: item.title, status: item.status });
  }
  return result;
}
function createTrayController({ create, buildMenu, show, newAnalysis, attention, quit, save, openSummary, initialCloseToTray = false }) {
  let tray = null, closeToTray = initialCloseToTray, summaries = [], state = 'unsupported', unread = 0;
  const labelText = item => `${item.title.replace(/[\r\n\t]/g, ' ')}`;
  function summaryLabel(item) {
    if (item.status === 'running') return `${item.id.startsWith('external:') ? '外部 Agent 运行中' : '运行中'}：${labelText(item)}`;
    if (item.status === 'awaiting_approval') return `待确认：${labelText(item)}`;
    if (item.status === 'completed') return `最近完成：${labelText(item)}`;
    return `最近失败：${labelText(item)}`;
  }
  function refresh() {
    if (!tray) return;
    const items = summaries.map(item => ({ label: summaryLabel(item), click: () => { openSummary?.(item.id); } }));
    const running = summaries.filter(item => item.status === 'running').length;
    const waiting = summaries.filter(item => item.status === 'awaiting_approval').length;
    const counts = summaries.length ? [{ label: `运行中 ${running} · 待确认 ${waiting}`, enabled: false }] : [];
    const label = state === 'login' ? '请先登录工作台' : state === 'ready' ? '暂无运行或待确认任务' : '当前服务版本不支持托盘任务，请更新服务';
    // 「需要你」放在最前面，点一下回到收件箱；计数只用于提示，不影响状态。
    const badge = state === 'ready' && unread > 0 ? [{ label: `需要你（${unread}）`, click: () => attention?.() }] : [];
    tray.setToolTip(unread > 0 ? `Lagent · ${unread} 个需要你` : 'Lagent');
    tray.setContextMenu(buildMenu([{ label: '显示窗口', click: show }, { label: '新建分析', enabled: state === 'ready', click: () => { if (state === 'ready') newAnalysis?.(); } }, ...badge, { type: 'separator' }, ...(state === 'ready' && items.length ? [...counts, ...items] : [{ label, enabled: false }]), { type: 'separator' }, { label: '关闭窗口时最小化到托盘', type: 'checkbox', checked: closeToTray, click: item => { try { save(item.checked); closeToTray = item.checked; } catch {} safeRefresh(); } }, { label: '退出 Lagent', click: quit }]));
  }
  function failed() {
    try { tray?.destroy(); } catch {} tray = null;
    try { show?.(); } catch {} // A hidden window must remain reachable if the tray disappears.
  }
  function safeRefresh() { try { refresh(); } catch { failed(); } }
  return {
    start() { try { tray = create(); tray.setToolTip('Lagent'); tray.on('click', show); refresh(); return true; } catch { failed(); return false; } },
    update(value) { if (state !== 'ready') return; summaries = value; safeRefresh(); },
    setAttention(value) { unread = Number.isSafeInteger(value) ? Math.max(0, Math.min(999, value)) : 0; safeRefresh(); },
    setState(value) { state = value; if (value !== 'ready') { summaries = []; unread = 0; } safeRefresh(); },
    clear() { summaries = []; unread = 0; state = 'unsupported'; safeRefresh(); },
    shouldHide() { return Boolean(tray && closeToTray); },
    destroy() { try { tray?.destroy(); } catch {} tray = null; summaries = []; unread = 0; },
  };
}
module.exports = { trustedSender, validateSummaries, createTrayController };
