const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lagentDesktop', {
  setTheme: theme => ipcRenderer.send('appearance:set-theme', theme),
  onSystemThemeChanged: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, dark) => callback(Boolean(dark));
    ipcRenderer.on('appearance:system-theme', listener);
    return () => ipcRenderer.removeListener('appearance:system-theme', listener);
  },
  setTrayState: state => ipcRenderer.invoke('lagent:tray-state', state),
  showWindow: () => ipcRenderer.invoke('lagent:show-window'),
  pickFolder: () => ipcRenderer.invoke('lagent:pick-folder'),
  openPath: target => ipcRenderer.invoke('lagent:open-path', target),
  openTerminal: target => ipcRenderer.invoke('lagent:open-terminal', target),
  checkForUpdates: () => ipcRenderer.invoke('lagent:check-updates'),
  setTaskSummaries: summaries => ipcRenderer.invoke('lagent:tray-summary', summaries),
  onNewAnalysis: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('lagent:tray-new', listener);
    return () => ipcRenderer.removeListener('lagent:tray-new', listener);
  },
  // P0-4：系统通知由主进程发；点击通知或 lagent:// 深链后回到对应线程。
  notify: payload => ipcRenderer.invoke('lagent:notify', payload),
  setAttentionCount: count => ipcRenderer.invoke('lagent:attention-count', count),
  onOpenThread: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, link) => callback(link);
    ipcRenderer.on('lagent:open-thread', listener);
    return () => ipcRenderer.removeListener('lagent:open-thread', listener);
  },
  onTrayOpenSession: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, id) => callback(String(id || ''));
    ipcRenderer.on('lagent:tray-open-session', listener);
    return () => ipcRenderer.removeListener('lagent:tray-open-session', listener);
  },
});
