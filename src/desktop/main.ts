import { titleColor, windowsBar } from '../shared/appearance.js';
import { desktopAppId, productName } from '../shared/brand.js';
import { desktopBuildTarget } from './build-target.js';
import { pendingEditDescription, validPendingSummaries } from '../shared/pending-edits.js';
import { app, BrowserWindow, dialog, Menu, nativeImage, session, shell, Tray } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { DesktopService } from "./service.js";
import { documentationLink } from "./metadata.js";
import { desktopExitImpact, desktopExitLabels, type DesktopExitSnapshot } from '../shared/desktop-exit.js';
import { DesktopExitController } from './exit-controller.js';
import { WindowsConfirmations, leaveQuestion } from './windows-confirmations.js';
import { attachTrayMenu } from './tray-menu.js';
import { trayCommands } from '../shared/desktop-tray.js';
import type { Settings } from "../core/config.js";
import { attachDesktopChrome } from './chrome.js';
import { WindowClose, readCloseBehavior } from './window-close.js';
import { closeChoices,type CloseBehavior,type DesktopEditCommand } from '../shared/desktop.js';
import { createStartupPage, desktopBackground } from './startup-page.js';
import { createDesktopUpdates } from './updates.js';
import type { DesktopUpdates } from './update-controller.js';

app.setName(productName);
const home = process.env.DBFORESTER_DESKTOP_HOME
  ? path.resolve(process.env.DBFORESTER_DESKTOP_HOME)
  : path.join(app.getPath("appData"), productName);
app.setPath("userData", home);
if (process.platform === "linux") app.commandLine.appendSwitch("ozone-platform", "x11");
export const service = new DesktopService();
export let tray: Tray | undefined;
let disposeTrayMenu: (() => void) | undefined;
let window: BrowserWindow | undefined;
let closePolicy: WindowClose | undefined;
let confirmations: WindowsConfirmations | undefined;
const hasTray = () => !!tray && !tray.isDestroyed();
let quitting = false;
let allowWindowClose = false;
let deciding = false;
let exitApproved = false;
let quitAbort: AbortController | undefined;
let rendererUnresponsive = false;
let ready = false;
let downloads = 0;
let updates: DesktopUpdates | undefined;
const restore = () => {
  if (quitting || !window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (process.platform === "win32") window.setSkipTaskbar(false);
  window.show(); window.focus();
};

export const exitDialog = new DesktopExitController({
  available: () => !!(ready && window && !window.isDestroyed() && !window.webContents.isDestroyed()
    && !window.webContents.isLoadingMainFrame() && !rendererUnresponsive),
  native: async (request, signal) => {
    restore();
    const labels = desktopExitLabels(request.intent), impact = desktopExitImpact(request.snapshot);
    const options = {
      type: 'warning' as const, title: labels.title, message: labels.title,
      detail: [request.error, ...impact.items, ...(request.snapshot.drafts??[]).map(pendingEditDescription), impact.note, request.snapshot.drafts?.length?'可取消退出后，从顶部“待处理”入口查看编辑。':''].filter(Boolean).join('\n'),
      buttons: [labels.cancel, labels.confirm], defaultId: 0, cancelId: 0, noLink: true, signal,
    };
    const result = window && !window.isDestroyed()
      ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return result.response === 1;
  },
});

async function exitSnapshot(): Promise<DesktopExitSnapshot> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drafts = !ready || !window || window.isDestroyed() || rendererUnresponsive ? Promise.resolve(null)
    : Promise.race([
      window.webContents.executeJavaScript("JSON.parse(document.documentElement.dataset.workspaceDrafts || 'null')") as Promise<unknown>,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
    ]).catch(() => null).finally(() => clearTimeout(timer));
  const [dirty, activity] = await Promise.all([drafts, service.activity().catch(() => null)]);
  return {
    drafts: validPendingSummaries(dirty)?dirty:null, activity: activity && { tasks: activity.tasks, requests: activity.requests,
      executing: activity.executing, queued: activity.queued, background: activity.background,
      ...(process.platform==='win32'?{pendingReview:activity.pendingReview}:{}),
      contexts: activity.contexts, transactions: activity.transactions, subscriptions: activity.subscriptions },
    downloads, updateDownloading: updates?.downloading ?? false,
  };
}

async function quit(install?: () => void, closing?: { approved?: () => Promise<void> }): Promise<boolean> {
  if (quitting || deciding || confirmations?.refreshing || (closePolicy?.pending && !closing)) return false;
  deciding = true;
  const abort = quitAbort = new AbortController();
  let error: string | undefined;
  try {
    while (!abort.signal.aborted) {
      const snapshot = await exitSnapshot();
      if (abort.signal.aborted) return false;
      if (desktopExitImpact(snapshot).items.length || error) {
        restore();
        if (!await exitDialog.confirm(install ? 'install' : 'quit', snapshot, abort.signal, error)) return false;
      }
      exitApproved = true;
      try {
        await session.fromPartition("persist:workspace").cookies.flushStore();
        await updates?.cancelDownload();
      } catch {
        exitApproved = false;
        error = '退出准备未完成，请重试。你也可以继续使用应用。';
        continue;
      }
      quitting = true;
      window?.webContents.stop();
      try { await service.stop(); }
      catch (error) {
        confirmations?.dismiss();
        dialog.showErrorBox("退出时需要核对", error instanceof Error ? error.message : "请在重新打开后核对任务。");
        allowWindowClose = true;
        app.quit(); return false;
      }
      confirmations?.dismiss();
      await closing?.approved?.();
      allowWindowClose = true;
      if (install) install();
      else app.quit();
      return true;
    }
    return false;
  } finally {
    deciding = false;
    quitAbort = undefined;
    if (!quitting) { exitApproved = false; exitDialog.clear(); }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", restore);
  app.on("activate", restore);
  app.on("before-quit", event => {
    if (allowWindowClose) return;
    event.preventDefault();
    if (!quitting) void quit();
  });
  app.on("will-quit", () => {
    disposeTrayMenu?.();
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = undefined;
  });
  void app.whenReady().then(async () => {
    app.setAppUserModelId(desktopAppId);
    await fs.mkdir(path.join(home, "data"), { recursive: true });
    const root = app.getAppPath();
    const brand = path.join(root, "dist/web/brand");
    const windowsIcon = process.platform === "win32" ? path.join(brand, "icon.ico") : undefined;
    const tools = app.isPackaged
      ? path.join(process.resourcesPath, "database-tools", "bin")
      : path.join(root, ".runtime/desktop", desktopBuildTarget().directory, "database-tools/bin");
    const workspace = session.fromPartition("persist:workspace");
    workspace.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    workspace.setPermissionCheckHandler(() => false);
    workspace.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url;
      const allowed = (!ready && url.startsWith("data:text/html,")) || url === "about:blank"
        || (ready && (url.startsWith(service.url + "/") || url.startsWith("blob:" + service.url + "/")));
      callback({ cancel: !allowed });
    });
    workspace.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...details.responseHeaders };
      headers["Content-Security-Policy"] = ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'"];
      callback({ responseHeaders: headers });
    });
    const preload = path.join(root, 'dist/desktop/desktop/preload.cjs');
    await fs.access(preload);
    window = new BrowserWindow({ width: 1440, height: 1000, minWidth: 1000, minHeight: 700, title: productName, show: false, backgroundColor: desktopBackground,
      ...(windowsIcon ? { icon: windowsIcon, titleBarStyle: 'hidden' as const, titleBarOverlay: { color: desktopBackground, symbolColor: titleColor, height: windowsBar.height }, autoHideMenuBar: false } : {}),
      webPreferences: { preload, session: workspace, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false } });
    updates = await createDesktopUpdates(install => quit(install), () => {
      dialog.showErrorBox('无法启动更新', '更新安装未能启动，将重新打开当前程序，请稍后重试。');
      app.relaunch(); app.quit();
    });
    const savePreference = async (value:CloseBehavior) => {
      if (!deciding && !quitting && !confirmations?.refreshing) await closePolicy?.set(value);
    };
    const chrome = attachDesktopChrome(window, {
      origin: () => ready ? service.url : '', restore, quit, updates, exit: exitDialog,
      ...(process.platform==='win32' ? {
        closeSettings:()=>({closeBehavior:closePolicy?.behavior??'ask',trayAvailable:hasTray()}),
        setClose:savePreference,
        confirmReload: () => deciding || quitting || closePolicy?.pending ? false : confirmations?.confirmReload() ?? false,
      } : {}),
    });
    if(process.platform==='win32'){
      confirmations = new WindowsConfirmations(window, exitDialog);
      closePolicy=new WindowClose(home,await readCloseBehavior(home),{
        tray:hasTray,
        ask: options => confirmations!.askClose(options),
        hide:()=>{
          if(!window||window.isDestroyed()||!hasTray())return false;
          window.setSkipTaskbar(true);
          window.hide();
          if(!window.isVisible()&&hasTray())return true;
          restore();
          return false;
        },
        quit:approved=>quit(undefined,{approved}),
        saved:value=>{
          const selected=Menu.getApplicationMenu()?.getMenuItemById('close-'+value);
          if(selected)selected.checked=true;
          chrome.notifyState();
        },
        warning:message=>dialog.showErrorBox('关闭窗口',message),
      });
    }
    window.on("close", event => {
      if (allowWindowClose) return;
      event.preventDefault();
      if (quitting) return;
      if (closePolicy) {
        if (deciding || closePolicy.pending || confirmations?.refreshing) return;
        void closePolicy.close().catch(() => {
          restore();
          dialog.showErrorBox('关闭窗口','无法完成关闭操作，窗口已保留。');
        }).finally(() => confirmations?.dismiss());
        return;
      }
      if (!hasTray()) { void quit(); return; }
      if (!exitApproved) quitAbort?.abort();
      window!.hide();
    });
    const workspaceLost = () => { exitDialog.rendererLost(); confirmations?.fallback(); };
    window.on('unresponsive', () => { rendererUnresponsive = true; exitDialog.fallback(); confirmations?.fallback(); });
    window.on('responsive', () => { rendererUnresponsive = false; });
    window.webContents.on('render-process-gone', workspaceLost);
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) workspaceLost();
    });
    // Later navigations must not reopen a window the user hid during startup.
    window.once("ready-to-show", () => window?.show());
    window.webContents.on("will-navigate", (event, url) => { if (!ready || !url.startsWith(service.url + "/")) event.preventDefault(); });
    window.webContents.on("will-prevent-unload", event => {
      if (quitting) { event.preventDefault(); return; }
      // Browser-initiated navigations without a trusted reload event cannot be replayed safely.
      if (confirmations && (confirmations.refreshing || deciding || closePolicy?.pending)) return;
      const choice = dialog.showMessageBoxSync(window!, leaveQuestion);
      if (choice === 1) event.preventDefault();
    });
    window.webContents.on("will-attach-webview", event => event.preventDefault());
    window.webContents.setWindowOpenHandler(({ url }) => {
      const link = ready && documentationLink(url);
      if (link) void shell.openExternal(link).catch(() => {
        dialog.showErrorBox("无法打开文档", "请检查系统默认浏览器设置。");
      });
      return { action: "deny" };
    });
    workspace.on("will-download", (_event, item) => {
      downloads++;
      item.setSaveDialogOptions({ title: "保存文件", defaultPath: path.join(app.getPath("downloads"), path.basename(item.getFilename())) });
      item.once("done", (_done, state) => {
        downloads--;
        if (state === "interrupted" && !quitting) dialog.showErrorBox("下载未完成", "文件未完整保存，请检查目标目录后重新下载。");
      });
    });
    const editMenu = ([['undo', '撤销', 'CmdOrCtrl+Z'], ['redo', '重做', 'CmdOrCtrl+Shift+Z'],
      ['cut', '剪切', 'CmdOrCtrl+X'], ['copy', '复制', 'CmdOrCtrl+C'], ['paste', '粘贴', 'CmdOrCtrl+V'], ['selectAll', '全选', 'CmdOrCtrl+A']] as const)
      .map(([role, label, accelerator]) => process.platform === 'win32'
        ? { label, accelerator, registerAccelerator: false, click: () => chrome.notify(role as DesktopEditCommand) }
        : { role, label });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "应用", submenu: [
        { label:"显示窗口",click:restore },
        ...(closePolicy ? [{ label:"关闭窗口时",submenu:closeChoices.map(({label,value})=>({
          id:'close-'+value,type:'radio' as const,label,checked:closePolicy?.behavior===value,click:()=>void savePreference(value),
        })) }] : []),
        { type:"separator" }, { label:"退出", accelerator:"CmdOrCtrl+Q", click:()=>void quit() },
      ] },
      { label: "编辑", submenu: [...editMenu.slice(0, 2), { type: 'separator' }, ...editMenu.slice(2)] },
      { label: "窗口", submenu: [
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => void chrome.command('resetZoom') },
        { label: '放大', accelerator: 'CmdOrCtrl+Plus', click: () => void chrome.command('zoomIn') },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => void chrome.command('zoomOut') },
        { role: 'minimize', label: '最小化' }, { label: '全屏', accelerator: process.platform === 'darwin' ? 'Ctrl+Command+F' : 'F11', click: () => void chrome.command('toggleFullscreen') },
      ] },
      { label: '关于', submenu: [{ label: `关于 ${productName}`, click: () => void chrome.command('about') }] },
    ]));
    if (process.platform === 'win32') window.setMenuBarVisibility(false);
    try {
      const trayImage = nativeImage.createFromPath(windowsIcon ?? path.join(brand, "icon.png"));
      if (trayImage.isEmpty()) throw new Error("无法加载系统托盘图标，请重新安装应用。");
      const traySize = process.platform === "darwin" ? 18 : 32;
      // Keep the ICO intact so Windows can select the small artwork for its current DPI.
      tray = new Tray(windowsIcon ? trayImage : trayImage.resize({ width: traySize, height: traySize }));
      tray.setToolTip(productName);
      const quitFromTray = () => void quit();
      const menu = Menu.buildFromTemplate([
        { label: trayCommands.restore, click: restore },
        { type: "separator" },
        { label: trayCommands.quit, click: quitFromTray },
      ]);
      if (process.platform === 'win32') disposeTrayMenu = attachTrayMenu(tray, menu, restore, quitFromTray);
      else tray.setContextMenu(menu);
      tray.on("double-click", restore);
      if (process.platform === "linux") tray.on("click", restore);
    } catch(error) {
      if(process.platform!=='win32')throw error;
      if(tray&&!tray.isDestroyed())tray.destroy();
      tray=undefined;
      const item=Menu.getApplicationMenu()?.getMenuItemById('close-tray');
      if(item)item.enabled=false;
    }
    const [startupIcon, titlebarIcon] = await Promise.all([
      fs.readFile(path.join(brand, "icon.svg")),
      windowsIcon ? fs.readFile(path.join(brand, "icon-16.svg")) : undefined,
    ]);
    await window.loadURL("data:text/html," + encodeURIComponent(createStartupPage(startupIcon, titlebarIcon)));
    service.onFailure = message => { ready = false; workspaceLost(); restore(); dialog.showErrorBox("本机服务已停止", message); };
    const settings: Settings = { root, configPath: "", dataDir: path.join(home, "data"), host: "127.0.0.1", port: 0,
      toolsDir: tools, frontendDir: path.join(root, "dist/web"), cookieSecure: false, sessionSeconds: 28800, maxUploadBytes: 256 * 1024 * 1024 };
    const started = await service.start(settings);
    ready = true;
    await window.loadURL(started.url + (started.setupToken ? "/#setup_token=" + started.setupToken : "/"));
  }).catch(async error => {
    dialog.showErrorBox(`${productName} 无法启动`, error instanceof Error ? error.message : "启动失败，请检查安装资源和数据目录。");
    quitting = true;
    await service.stop().catch(() => {});
    allowWindowClose = true;
    app.quit();
  });
}
