const { app, BrowserWindow, Menu, dialog, shell, ipcMain, session, screen, Tray, Notification, clipboard, nativeTheme } = require('electron');

// 旧版本的环境变量前缀是 DATAAGENT_，这里先搬到 LAGENT_ 上，保住用户已有的配置。
for (const key of Object.keys(process.env)) {
  if (!key.startsWith('DATAAGENT_')) continue;
  const current = 'LAGENT_' + key.slice('DATAAGENT_'.length);
  if (process.env[current] === undefined || process.env[current] === '') process.env[current] = process.env[key];
}
const path = require('node:path');
const { trustedSender, validateSummaries, createTrayController } = require('./tray.cjs');
const { createNotificationPolicy } = require('./permissions.cjs');
const { createAppearancePolicy } = require('./appearance.cjs');
const { downloadFilters } = require('./downloads.cjs');
const { createUpdater } = require('./updater.cjs');
const { runUpdate } = require('./update-ui.cjs');
const { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync, renameSync, openSync, statSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { desktopPaths, allowedNavigation, isPdfViewerUrl, safeExternalUrl, buildSupportDiagnostic, loadServerUrl, isConnectionSender, probeCloudServer, saveCloudConnection, isLocalServerUrl, probeLocalServer, saveLocalConnection, parseDeepLink, normalizeNotificationPayload } = require('./runtime.cjs');

app.setName('Lagent');
app.setAppUserModelId('com.lagent.desktop');
// P0-4：注册 lagent:// 深链；开发模式带上入口脚本，打包后直接用可执行文件。
try {
  if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient('lagent', process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient('lagent');
} catch { /* 注册失败不影响主流程，应用内点击仍可用。 */ }
let pendingDeepLink = null;
app.on('open-url', (event, url) => {
  event.preventDefault();
  const link = parseDeepLink(url);
  if (!link) return;
  if (app.isReady() && window) focusDeepLink(link);
  else pendingDeepLink = link;
});
const smoke = process.argv.includes('--smoke-test');
const customData = process.argv.find(arg => arg.startsWith('--lagent-user-data='));
if (customData) app.setPath('userData', path.resolve(customData.slice('--lagent-user-data='.length)));
// 路径适配：装过旧版本的机器上，数据目录还叫 DataAgent。
// 新目录不存在、旧目录存在时整体搬一次，免得升级后连不上原来的服务器、丢掉窗口设置。
if (!customData) {
  const appData = app.getPath('appData');
  const legacyData = path.join(appData, 'DataAgent');
  const currentData = path.join(appData, 'Lagent');
  if (!existsSync(currentData) && existsSync(legacyData)) {
    try { renameSync(legacyData, currentData); } catch { /* 搬不动就按新目录继续，用户重连一次即可 */ }
  }
}
const windowIcon = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const paths = desktopPaths(app.getPath('userData'));
const connectionFile = path.join(app.getPath('userData'), 'connection.json');
const traySettingsFile = path.join(app.getPath('userData'), 'desktop-settings.json');
const windowStateFile = path.join(app.getPath('userData'), 'window-state.json');
const connectionUrl = pathToFileURL(path.join(__dirname, 'connection.html')).href;
mkdirSync(paths.logs, { recursive: true });
const log = message => appendFileSync(path.join(paths.logs, 'desktop.log'), `${new Date().toISOString()} ${message}\n`);
let trayController;
let updater;
let window, connectionWindow, appearanceWindow, cloudOrigin, lastServerUrl = '', clearingSession, switching = false, quitting = false, updating = false, autoUpdateTimer = null, autoUpdateChecked = false;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv = []) => {
    if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
    const link = deepLinkFromArgv(argv);
    if (link) focusDeepLink(link);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    // 节点默认常驻：退出界面后任务继续跑完；LAGENT_NODE_PERSIST=0 恢复旧行为。
    if (nodeHostPersists()) detachNodeHost(); else stopNodeHost();
    trayController?.destroy();
  });
  app.whenReady().then(start).catch(fail);
}

async function start() {
  log(`启动云端客户端 ${app.getVersion()} / Electron ${process.versions.electron}`);
  pendingDeepLink = deepLinkFromArgv(process.argv) || pendingDeepLink;
  updater = makeUpdater();
  try { await updater.initialize(); } catch (error) { log(`清理旧更新文件失败：${error.message}`); }
  // WP5/WP6：仅本机直连模式允许打开目录/终端；云端窗口不能借桌面桥操作本机文件。
  const openLocalTarget = async (value, kind) => {
    if (!cloudOrigin || !isLocalServerUrl(cloudOrigin)) return { ok: false, error: '仅本机直连模式可以打开本机目录或终端' };
    const target = typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value) ? path.resolve(value.trim()) : '';
    if (!target || !path.isAbsolute(target)) return { ok: false, error: '目录路径无效' };
    try { if (!statSync(target).isDirectory()) return { ok: false, error: '目录不存在或不是文件夹' }; }
    catch { return { ok: false, error: '目录不存在或已被移动' }; }
    if (kind === 'terminal') {
      try {
        const child = process.platform === 'win32'
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/K', 'cd', '/d', target], { cwd: target, detached: true, stdio: 'ignore' })
          : process.platform === 'darwin'
            ? spawn('open', ['-a', 'Terminal', target], { detached: true, stdio: 'ignore' })
            : spawn(process.env.TERMINAL || 'x-terminal-emulator', [], { cwd: target, detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
        return { ok: true };
      } catch (error) { return { ok: false, error: `无法打开终端：${error.message}` }; }
    }
    const failure = await shell.openPath(target);
    return failure ? { ok: false, error: `无法打开目录：${failure}` } : { ok: true };
  };
  ipcMain.handle('lagent:open-path', async (event, value) => trustedSender(event, window?.webContents, cloudOrigin) ? openLocalTarget(value, 'directory') : { ok: false, error: '请求来源无效。' });
  ipcMain.handle('lagent:open-terminal', async (event, value) => trustedSender(event, window?.webContents, cloudOrigin) ? openLocalTarget(value, 'terminal') : { ok: false, error: '请求来源无效。' });
  ipcMain.handle('lagent:connect', async (event, value) => {
    if (!isConnectionSender(event, connectionWindow?.webContents, connectionUrl)) throw new Error('连接请求来源无效。');
    if (switching) return { ok: false, error: '正在连接，请稍候。' };
    switching = true;
    try {
      const target = isLocalServerUrl(value) ? await saveLocalConnection(connectionFile, value) : await saveCloudConnection(connectionFile, value);
      setImmediate(() => connectToServer(target).catch(fail).finally(() => { switching = false; }));
      return { ok: true };
    } catch (error) { switching = false; return { ok: false, error: friendlyError(error) }; }
  });
  ipcMain.handle('lagent:pick-folder', async event => {
    if (!trustedSender(event, window?.webContents, cloudOrigin)) throw new Error('选择文件夹的请求来源无效。');
    const result = await dialog.showOpenDialog(window, { title: '选择要导入的项目文件夹', buttonLabel: '导入项目', properties: ['openDirectory'] });
    const picked = result.canceled || !result.filePaths?.[0] ? null : result.filePaths[0];
    if (picked) await approveNodeWorkspace(picked);
    return picked;
  });
  ipcMain.handle('lagent:tray-summary', handleTraySummary);
  ipcMain.handle('lagent:tray-state', handleTrayState);
  ipcMain.handle('lagent:show-window', event => { if (!trustedSender(event, window?.webContents, cloudOrigin)) return false; showMainWindow(); return true; });
  // 设置页「检查更新」按钮：走和帮助菜单相同的流程，结果由对话框告知用户。
  ipcMain.handle('lagent:check-updates', async event => {
    if (!trustedSender(event, window?.webContents, cloudOrigin)) return { ok: false, error: '请求来源无效。' };
    if (!app.isPackaged) return { ok: false, error: '开发模式不检查更新，请使用打包后的客户端。' };
    if (updating) return { ok: false, error: '更新操作正在进行，请稍候。' };
    await checkForUpdates();
    return { ok: true };
  });
  // 系统通知只接受标题、正文与线程 id；点击后跳回对应线程，不自带任何命令原文。
  ipcMain.handle('lagent:notify', (event, value) => {
    if (!trustedSender(event, window?.webContents, cloudOrigin)) return false;
    const payload = normalizeNotificationPayload(value);
    if (!payload || !Notification.isSupported()) return false;
    try {
      const notification = new Notification({ title: payload.title, body: payload.body });
      notification.on('click', () => focusDeepLink(payload.threadId ? { type: 'thread', id: payload.threadId } : { type: 'inbox' }));
      notification.show();
      return true;
    } catch (error) { log(`系统通知失败：${error.message}`); return false; }
  });
  ipcMain.handle('lagent:attention-count', (event, count) => {
    if (!trustedSender(event, window?.webContents, cloudOrigin)) return false;
    trayController?.setAttention(Number.isSafeInteger(count) ? count : 0);
    return true;
  });
  const appearance = createAppearancePolicy({ nativeTheme, getWindow: () => appearanceWindow || window, getOrigin: () => cloudOrigin });
  ipcMain.on('appearance:set-theme', (event, theme) => appearance.set(event, theme));
  nativeTheme.on('updated', appearance.update);
  startTray();
  installMenu();
  try {
    const target = await loadServerUrl({ environmentUrl: process.env.LAGENT_SERVER_URL, connectionFile, bundledFile: path.join(__dirname, '..', 'build', 'cloud-config.json') });
    if (target) await connectToServer(target);
    else await showConnection();
  } catch (error) { if (smoke) throw error; await showConnection({ error: friendlyError(error) }); }
}
function showMainWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show(); window.focus();
}
// 深链可能早于页面加载，先存下，等 did-finish-load 再投递。
function focusDeepLink(link) {
  if (!link) return;
  showMainWindow();
  const contents = window?.webContents;
  if (!contents || contents.isDestroyed() || !trustedSender({ sender: contents, senderFrame: contents.mainFrame }, contents, cloudOrigin)) {
    pendingDeepLink = link;
    return;
  }
  try { contents.send('lagent:open-thread', link); }
  catch { pendingDeepLink = link; }
}
function flushDeepLink() {
  if (!pendingDeepLink) return;
  const link = pendingDeepLink;
  pendingDeepLink = null;
  focusDeepLink(link);
}
function deepLinkFromArgv(argv) {
  for (const arg of argv || []) {
    const link = parseDeepLink(arg);
    if (link) return link;
  }
  return null;
}
function handleTraySummary(event, value) {
  if (!trustedSender(event, window?.webContents, cloudOrigin)) return false;
  const summaries = validateSummaries(value);
  if (!summaries) return false;
  trayController?.update(summaries);
  return true;
}
function handleTrayState(event, state) {
  if (!trustedSender(event, window?.webContents, cloudOrigin) || !['login', 'ready'].includes(state)) return false;
  trayController?.setState(state);
  return true;
}
function startTray() {
  // 默认关闭窗口时留在托盘：任务不随窗口消失，托盘菜单可改回「关闭即退出」。
  let closeToTray = true;
  try {
    const saved = JSON.parse(readFileSync(traySettingsFile, 'utf8'));
    if (typeof saved?.closeToTray === 'boolean') closeToTray = saved.closeToTray;
  } catch {}
  trayController = createTrayController({
    create: () => new Tray(path.join(__dirname, '..', 'build', 'tray.png')),
    buildMenu: value => Menu.buildFromTemplate(value), show: showMainWindow,
    newAnalysis: () => {
      showMainWindow();
      const contents = window?.webContents;
      if (contents && trustedSender({ sender: contents, senderFrame: contents.mainFrame }, contents, cloudOrigin)) contents.send('lagent:tray-new');
    },
    attention: () => focusDeepLink({ type: 'inbox' }),
    openSummary: id => {
      if (typeof id !== 'string' || !id || id.length > 200) return;
      showMainWindow();
      const contents = window?.webContents;
      if (contents && trustedSender({ sender: contents, senderFrame: contents.mainFrame }, contents, cloudOrigin)) contents.send('lagent:tray-open-session', id);
    },
    quit: () => app.quit(),
    save: value => writeFileSync(traySettingsFile, JSON.stringify({ closeToTray: value }), 'utf8'),
    initialCloseToTray: closeToTray,
  });
  if (!trayController.start()) log('系统托盘不可用，关闭窗口将退出。');
}
function validWindowBounds(bounds) {
  return bounds && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(bounds[key])) && bounds.width >= 320 && bounds.height >= 240;
}
function restoreWindowState() {
  try {
    const state = JSON.parse(readFileSync(windowStateFile, 'utf8'));
    if (!validWindowBounds(state?.bounds) || typeof state.maximized !== 'boolean') return null;
    const areas = screen.getAllDisplays().map(display => display.workArea).filter(area => area && area.width > 0 && area.height > 0);
    if (!areas.length) return null;
    const b = state.bounds;
    const overlap = area => Math.max(0, Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x)) * Math.max(0, Math.min(b.y + b.height, area.y + area.height) - Math.max(b.y, area.y));
    const area = areas.reduce((best, candidate) => overlap(candidate) > overlap(best) ? candidate : best);
    const width = Math.min(b.width, area.width), height = Math.min(b.height, area.height);
    return { bounds: { x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)), y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)), width, height }, maximized: state.maximized };
  } catch { return null; }
}
function trackWindowState(win, restored) {
  let normalBounds = restored?.bounds || null;
  try { if (!normalBounds && validWindowBounds(win.getNormalBounds())) normalBounds = win.getNormalBounds(); } catch {}
  const save = () => {
    try {
      if (!win.isMaximized() && !win.isMinimized() && !(win.isFullScreen?.())) {
        const bounds = win.getNormalBounds();
        if (validWindowBounds(bounds)) normalBounds = bounds;
      }
      if (normalBounds) writeFileSync(windowStateFile, JSON.stringify({ bounds: normalBounds, maximized: win.isMaximized() }), 'utf8');
    } catch { /* Window state is optional; never interrupt the application. */ }
  };
  for (const event of ['move', 'resize', 'maximize', 'unmaximize', 'close']) win.on(event, save);
}
function makeWindow(local) {
  const state = local ? null : restoreWindowState();
  const win = new BrowserWindow({
    title: local ? '连接 Lagent 服务' : 'Lagent · Agent 工作台',
    width: local ? 760 : 1500, height: local ? 760 : 960, minWidth: local ? 520 : 1000, minHeight: local ? 620 : 700,
    ...(state ? { ...state.bounds, minWidth: Math.min(1000, state.bounds.width), minHeight: Math.min(700, state.bounds.height) } : {}),
    backgroundColor: local ? '#ffffff' : '#0b0a09', show: false, autoHideMenuBar: true, icon: windowIcon,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false, preload: path.join(__dirname, local ? 'connection-preload.cjs' : 'desktop-preload.cjs') },
  });
  // Windows 任务栏有时仍显示 Electron 默认图标；显式再设置一次 ICO 让大/小图标都落到品牌图标。
  if (process.platform === 'win32') { try { win.setIcon(windowIcon); } catch { /* 图标设置失败不影响窗口。 */ } }
  if (!local) {
    trackWindowState(win, state);
    win.webContents.on('did-finish-load', flushDeepLink);
    win.on('close', event => { if (!quitting && window === win && trayController?.shouldHide()) { event.preventDefault(); win.hide(); } });
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace && window === win) trayController?.clear(); });
    if (state?.maximized) win.maximize();
  }
  const notificationPolicy = createNotificationPolicy({
    getOrigin: () => local ? null : cloudOrigin,
    getContents: () => win.webContents,
    confirm: async () => (await dialog.showMessageBox(win, { type: 'question', buttons: ['允许任务通知', '暂不开启'], defaultId: 1, cancelId: 1, title: '任务完成通知', message: '允许 Lagent 发送任务完成或失败通知？', detail: '只对当前连接的服务生效，其他设备权限继续保持关闭。' })).response === 0,
  });
  win.webContents.session.setPermissionRequestHandler(notificationPolicy.request);
  win.webContents.session.setPermissionCheckHandler(notificationPolicy.check);
  win.webContents.setWindowOpenHandler(({ url }) => { const safe = safeExternalUrl(url); if (safe) void shell.openExternal(safe); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (local ? url !== connectionUrl : !allowedNavigation(url, cloudOrigin)) { event.preventDefault(); const safe = safeExternalUrl(url); if (safe) void shell.openExternal(safe); }
  });
  win.webContents.on('will-redirect', (event, url) => { if (local || !allowedNavigation(url, cloudOrigin)) event.preventDefault(); });
  win.webContents.on('will-frame-navigate', event => {
    if (event.isMainFrame || isPdfViewerUrl(event.url)) return;
    if (local ? event.url !== connectionUrl : !allowedNavigation(event.url, cloudOrigin)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('render-process-gone', (_event, details) => {
    log(`界面进程退出：${details.reason}`);
    if (local && connectionWindow === win) connectionWindow = null;
    if (!quitting) void showConnection({ serverUrl: lastServerUrl, error: '界面意外退出，请重新连接服务。' }).catch(fail);
  });
  return win;
}
async function showConnection({ serverUrl = lastServerUrl, error = '' } = {}) {
  if (quitting) return;
  await clearCloudSession();
  if (!connectionWindow || connectionWindow.isDestroyed()) {
    connectionWindow = makeWindow(true);
    const local = connectionWindow;
    local.on('closed', () => { if (connectionWindow === local) connectionWindow = null; });
    await local.loadURL(connectionUrl);
  }
  const local = connectionWindow;
  if (local.webContents.getURL() !== connectionUrl) await local.loadURL(connectionUrl);
  await local.webContents.executeJavaScript(`document.getElementById('server-url').value = ${JSON.stringify(serverUrl)}; document.getElementById('status').textContent = ${JSON.stringify(error)}; document.getElementById('status').dataset.ok = 'false';`);
  const previous = window; window = local;
  local.show(); local.focus();
  if (previous && previous !== local && !previous.isDestroyed()) previous.destroy();
}
// ── 本机执行节点 ───────────────────────────────────────────────
// 连云端时，把用户自己电脑上的 CLI Agent 注册到账号下；本地模式已经有这些执行器，不需要节点。
let nodeHost = null;
let nodeCookieWatch = null;
const nodeStateDir = () => path.join(app.getPath('userData'), 'node');

async function syncNodeCookie() {
  if (!cloudOrigin || isLocalServerUrl(cloudOrigin)) return;
  try {
    const cookies = await session.defaultSession.cookies.get({ url: cloudOrigin });
    const header = cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
    mkdirSync(nodeStateDir(), { recursive: true });
    writeFileSync(path.join(nodeStateDir(), 'session-cookie.txt'), header, { mode: 0o600 });
  } catch { /* 还没登录，节点会自己重试 */ }
}

// 用户是在页面加载之后才登录的：会话 cookie 一出现就得立刻写给节点，
// 否则节点会拿着启动时那份空 cookie 一直 401，看起来就像「识别不到本机 Agent」。
function watchNodeCookie() {
  stopNodeCookieWatch();
  try {
    nodeCookieWatch = (_event, cookie) => { if (cookie?.name === 'da_session') void syncNodeCookie(); };
    session.defaultSession.cookies.on('changed', nodeCookieWatch);
  } catch { nodeCookieWatch = null; }
}

function stopNodeCookieWatch() {
  if (!nodeCookieWatch) return;
  try { session.defaultSession.cookies.removeListener('changed', nodeCookieWatch); } catch { /* 会话已销毁。 */ }
  nodeCookieWatch = null;
}

function stopNodeHost() {
  stopNodeCookieWatch();
  if (!nodeHost) return;
  try { nodeHost.kill(); } catch { /* 已经退出 */ }
  nodeHost = null;
}

// 窗口退出时不杀节点，让它把手上任务跑完；下次启动由 pid 锁复用同一个进程。
const nodeHostPersists = () => process.env.LAGENT_NODE_PERSIST !== '0';

function detachNodeHost() {
  stopNodeCookieWatch();
  nodeHost = null;
}

// 云端看不到本机盘：用户通过系统对话框选中的目录要登记到本机节点的允许列表，
// 否则服务端只能回「目录不存在」。先落盘再通知服务端，节点重新注册时也会带上这份列表。
async function approveNodeWorkspace(folder) {
  if (!cloudOrigin || isLocalServerUrl(cloudOrigin)) return;
  const dir = nodeStateDir();
  const file = path.join(dir, 'workspaces.json');
  try {
    let rows = [];
    try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { /* 还没有登记过 */ }
    if (!Array.isArray(rows)) rows = [];
    if (!rows.includes(folder)) rows.push(folder);
    writeFileSync(file, JSON.stringify(rows, null, 2), { mode: 0o600 });
  } catch (error) {
    log(`保存本机工作目录失败：${error.message}`);
    return;
  }
  try {
    const token = JSON.parse(readFileSync(path.join(dir, 'node-state.json'), 'utf8'))?.token;
    if (!token) return;
    const response = await fetch(`${cloudOrigin}/api/node/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ workspaces: [folder] }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    log(`登记本机工作目录失败：${error.message}`);
  }
}

async function startNodeHost() {
  stopNodeHost();
  if (!cloudOrigin || isLocalServerUrl(cloudOrigin)) return;
  await syncNodeCookie();
  watchNodeCookie();
  const dir = nodeStateDir();
  mkdirSync(dir, { recursive: true });
  let out;
  try { out = openSync(path.join(dir, 'node.log'), 'a'); } catch { out = 'ignore'; }
  try {
    nodeHost = spawn(process.execPath, [path.join(__dirname, 'node-host.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LAGENT_NODE_URL: cloudOrigin, LAGENT_NODE_STATE: dir },
      stdio: ['ignore', out, out],
      windowsHide: true,
      // 与界面脱钩：窗口退出后进程继续存活，由节点自己的 pid 锁避免重复实例。
      detached: true
    });
    nodeHost.unref();
    nodeHost.on('exit', code => { log(`本机执行节点退出（${code}）`); nodeHost = null; });
    log('本机执行节点已启动。');
  } catch (error) {
    log(`本机执行节点启动失败：${error.message}`);
  }
}

async function connectToServer(target) {
  lastServerUrl = target;
  await clearCloudSession();
  let serverMode = 'cloud';
  try {
    if (isLocalServerUrl(target)) serverMode = (await probeLocalServer(target)).mode;
    else await probeCloudServer(target);
  }
  catch (error) { if (smoke) throw error; await showConnection({ serverUrl: target, error: friendlyError(error) }); return; }
  cloudOrigin = target;
  const remote = makeWindow(false);
  appearanceWindow = remote;
  let loaded = false;
  remote.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (loaded && mainFrame && code !== -3 && !quitting) void showConnection({ serverUrl: target, error: '服务暂时无法访问，请重试或更换地址。' }).catch(fail);
  });
  try { await remote.loadURL(target); }
  catch (error) { appearanceWindow = null; if (smoke) { remote.destroy(); throw error; } await showConnection({ serverUrl: target, error: friendlyError(error) }); remote.destroy(); return; }
  loaded = true;
  const previous = window; window = remote;
  appearanceWindow = null;
  if (!smoke) remote.show();
  if (previous && previous !== remote && !previous.isDestroyed()) previous.destroy();
  log('已连接 Lagent 服务。');
  // 登录状态会变，每次页面加载后刷新一次凭据，节点据此注册或续期。
  remote.webContents.on('did-finish-load', () => { void syncNodeCookie(); });
  if (!smoke) void startNodeHost();
  if (!smoke) scheduleUpdateCheck();
  if (smoke) await smokeTest(remote, target, serverMode);
}
async function switchServer() {
  if (switching) return;
  switching = true;
  try {
    await showConnection();
  } catch (error) { await showConnection({ error: friendlyError(error) }); }
  finally { switching = false; }
}
async function clearCloudSession() {
  stopNodeHost();
  trayController?.clear();
  if (clearingSession) return clearingSession;
  if (!cloudOrigin) return;
  const previousOrigin = cloudOrigin;
  clearingSession = (async () => {
    if (window && window !== connectionWindow && !window.isDestroyed()) {
      window.webContents.stop();
      try { await window.loadURL('about:blank'); }
      catch (error) { log(`停止旧服务页面：${error.message}`); }
    }
    await session.defaultSession.clearStorageData({ origin: previousOrigin });
    await session.defaultSession.clearAuthCache();
    await session.defaultSession.closeAllConnections();
    cloudOrigin = null;
    log('已清理原服务的本机会话。');
  })();
  try { await clearingSession; }
  finally { clearingSession = null; }
}
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [{ label: '切换服务器…', click: () => void switchServer().catch(fail) }, { type: 'separator' }, { label: '退出 Lagent', role: 'quit' }] },
    { label: '编辑', submenu: [{ label: '撤销', role: 'undo' }, { label: '重做', role: 'redo' }, { type: 'separator' }, { label: '剪切', role: 'cut' }, { label: '复制', role: 'copy' }, { label: '粘贴', role: 'paste' }, { label: '全选', role: 'selectAll' }] },
    { label: '视图', submenu: [{ label: '重新载入', role: 'reload' }, { label: '实际大小', role: 'resetZoom' }, { label: '放大', role: 'zoomIn' }, { label: '缩小', role: 'zoomOut' }, { label: '全屏', role: 'togglefullscreen' }] },
    { label: '帮助', submenu: [{ id: 'check-updates', label: '检查更新…', click: () => void checkForUpdates() }, { label: '问题反馈…', click: openFeedback }, { label: '复制诊断信息', click: copySupportDiagnostic }, { label: '打开日志目录', click: () => void shell.openPath(paths.logs) }, { label: '关于 Lagent', click: () => void dialog.showMessageBox(window, { type: 'info', title: '关于 Lagent', message: 'Lagent', detail: `版本 ${app.getVersion()}\n多 Agent 指挥台\n云端账号客户端 · 数据保存在所连接的服务` }) }] },
  ]));
  session.defaultSession.on('will-download', (_event, item) => { item.setSaveDialogOptions({ title: '保存分析报告', defaultPath: path.join(app.getPath('downloads'), item.getFilename()), filters: downloadFilters(item.getFilename()) }); });
}
const feedbackUrl = 'https://github.com/lu-13-debug/Lagent/issues';
async function openFeedback() {
  try { await shell.openExternal(feedbackUrl); }
  catch { await dialog.showMessageBox({ type: 'error', title: '无法打开反馈页面', message: '无法打开反馈页面', detail: `请联网后在浏览器中访问以下地址，可复制地址使用：\n${feedbackUrl}` }); }
}
function copySupportDiagnostic() {
  try { clipboard.writeText(buildSupportDiagnostic({ version: app.getVersion(), origin: cloudOrigin, logs: paths.logs })); }
  catch { void dialog.showMessageBox({ type: 'error', title: '复制失败', message: '诊断信息复制失败', detail: '请检查剪贴板是否可用后重试。' }); return; }
  void dialog.showMessageBox({ type: 'info', title: '诊断信息已复制', message: '诊断信息已复制到剪贴板', detail: '包含客户端版本、当前服务地址和日志目录，不会自动发送。提交反馈前请检查内容。' });
}
function makeUpdater() {
  return createUpdater({ userData: app.getPath('userData'), currentVersion: app.getVersion(), showFile: file => shell.showItemInFolder(file) });
}
async function checkForUpdates({ auto = false } = {}) {
  if (updating) return;
  updating = true;
  const show = options => window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  try {
    await runUpdate({
      updater,
      show,
      auto,
      open: url => shell.openExternal(url),
      quit: () => setTimeout(() => app.quit(), 600),
      status: label => { const item = Menu.getApplicationMenu()?.getMenuItemById('check-updates'); if (item) { item.label = label; item.enabled = label === '检查更新…'; } }
    });
  } finally { updating = false; }
}

// 启动后安静检查一次：只有存在新版本才打扰用户，离线或无更新不弹窗。
// 之后每 2 小时复查一次，长开的客户端也能在发版当天收到提示；用户点「稍后」后下轮再提醒。
const AUTO_UPDATE_INTERVAL = 2 * 60 * 60 * 1000;
function scheduleUpdateCheck() {
  if (!app.isPackaged || smoke || autoUpdateTimer) return;
  autoUpdateTimer = setTimeout(() => {
    autoUpdateTimer = null;
    autoUpdateChecked = true;
    void checkForUpdates({ auto: true }).finally(() => scheduleUpdateCheck());
  }, autoUpdateChecked ? AUTO_UPDATE_INTERVAL : 30000);
}
async function smokeTest(remote, origin, mode = 'cloud') {
  const deadline = Date.now() + 25000;
  const nodeIsolated = await remote.webContents.executeJavaScript("typeof window.require === 'undefined' && typeof window.process === 'undefined' && typeof window.lagentConnection === 'undefined'");
  let loginPage = false;
  let appReady = false;
  if (mode === 'cloud') {
    while (Date.now() < deadline) {
      loginPage = await remote.webContents.executeJavaScript("Boolean(document.querySelector('input[type=password]'))");
      if (loginPage) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } else {
    while (Date.now() < deadline) {
      appReady = await remote.webContents.executeJavaScript("Boolean(document.querySelector('.sa-shell, .app-shell, #root > *'))");
      if (appReady) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  const bootstrapStatus = await remote.webContents.executeJavaScript("fetch('/api/bootstrap').then(response => response.status)");
  if (!nodeIsolated) throw new Error('打包验收失败：远程页面隔离异常。');
  if (mode === 'cloud' && (!loginPage || bootstrapStatus !== 401)) throw new Error('打包验收失败：账号登录页或未登录保护异常。');
  if (mode === 'local' && (!appReady || bootstrapStatus !== 200)) throw new Error('打包验收失败：本机工作台未加载或接口不可用。');
  const result = { ok: true, mode, appVersion: app.getVersion(), electron: process.versions.electron, node: process.versions.node, serverUrl: origin, loginPage, appReady, bootstrapStatus, nodeIsolated, packaged: app.isPackaged };
  writeFileSync(path.join(app.getPath('userData'), 'desktop-smoke-result.json'), JSON.stringify(result, null, 2));
  log(mode === 'local' ? '本机桌面启动验收通过。' : '云端桌面启动验收通过。'); app.quit();
}
function friendlyError(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return '服务连接超时，请检查地址和网络后重试。';
  if (error.message === 'fetch failed' || error.code?.startsWith('ERR_')) return '无法连接该服务，请检查地址、HTTPS 证书和网络后重试。';
  return error.message || '连接失败，请检查地址并重试。';
}
function fail(error) {
  log(`连接失败：${error?.stack || error}`);
  if (smoke) { writeFileSync(path.join(app.getPath('userData'), 'desktop-smoke-result.json'), JSON.stringify({ ok: false, error: friendlyError(error) })); app.exit(1); }
  else void showConnection({ error: friendlyError(error) }).catch(fatal => { log(`连接页面无法打开：${fatal.stack || fatal}`); dialog.showErrorBox('Lagent 无法打开', `请检查安装文件并查看日志：\n${paths.logs}`); app.exit(1); });
}
