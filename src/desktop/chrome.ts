import { app, clipboard, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { closeChoices, type CloseBehavior, isDesktopCommand, isDesktopEditCommand, type DesktopAppInfo, type DesktopCommand, type DesktopNotification, type DesktopWindowState } from '../shared/desktop.js';
import { appTokens, titleColor, windowsBar } from '../shared/appearance.js';
import { readAppInfo } from '../core/app-info.js';
import { formatAppInfo } from '../shared/app-info.js';
import { trustedDesktopCaller } from './metadata.js';
import { isDesktopUpdateCommand } from '../shared/desktop-updates.js';
import type { DesktopUpdates } from './update-controller.js';

import { isDesktopExitAction } from '../shared/desktop-exit.js';
import type { DesktopExitController } from './exit-controller.js';

export function attachDesktopChrome(window: BrowserWindow, options: {
  closeSettings?: () => {closeBehavior:CloseBehavior;trayAvailable:boolean};
  setClose?: (value:CloseBehavior)=>Promise<void>;
  confirmReload?: () => boolean | Promise<boolean>;
  origin: () => string; restore: () => void; quit: () => Promise<unknown>; updates: DesktopUpdates; exit: DesktopExitController }) {
  const info: Promise<DesktopAppInfo> = readAppInfo(path.join(app.getAppPath(), 'dist/desktop/build-info.json'), {
    name: app.getName(), version: app.getVersion(),
  });
  let overlay = '';
  const state = (): DesktopWindowState => {
    const current = { ...options.closeSettings?.(), focused: window.isFocused(), maximized: window.isMaximized(), fullscreen: window.isFullScreen(), zoomFactor: window.webContents.getZoomFactor() };
    if (process.platform === 'win32') {
      const next = `${current.focused}:${current.zoomFactor}`;
      if (overlay !== next) {
        overlay = next;
        window.setTitleBarOverlay({ color: appTokens.colorBgLayout, symbolColor: current.focused ? titleColor : '#74827c', height: Math.round(windowsBar.height * current.zoomFactor) });
      }
    }
    return current;
  };
  const notifyState = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('desktop:state', state());
  };
  const notify = (command: DesktopNotification) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('desktop:command', command);
  };
  const command = async (action: DesktopCommand) => {
    const setting=closeChoices.find(item=>item.command===action);
    if(setting){
      if(!options.setClose||process.platform!=='win32')throw new Error('当前平台不支持关闭偏好设置。');
      await options.setClose(setting.value);
      return;
    }
    if (isDesktopEditCommand(action)) { window.webContents[action](); return; }
    switch (action) {
      case 'restore': options.restore(); break;
      case 'quit': await options.quit(); return;
      case 'minimize': window.minimize(); break;
      case 'toggleFullscreen': window.setFullScreen(!window.isFullScreen()); break;
      case 'resetZoom': window.webContents.setZoomLevel(0); break;
      case 'zoomIn': window.webContents.setZoomLevel(Math.min(5, window.webContents.getZoomLevel() + 1)); break;
      case 'zoomOut': window.webContents.setZoomLevel(Math.max(-3, window.webContents.getZoomLevel() - 1)); break;
      case 'about': options.restore(); notify('about'); break;
    }
    notifyState();
  };
  const authorize = (event: IpcMainInvokeEvent) => {
    if (window.isDestroyed() || !trustedDesktopCaller(event.sender.id, window.webContents.id,
      event.senderFrame === window.webContents.mainFrame, event.senderFrame?.url ?? '', options.origin())) throw new Error('不允许的桌面调用来源。');
  };
  ipcMain.handle('desktop:info', event => { authorize(event); return info; });
  ipcMain.handle('desktop:state', event => { authorize(event); return state(); });
  ipcMain.handle('desktop:command', async (event, action: unknown) => {
    authorize(event);
    if (!isDesktopCommand(action)) throw new Error('不支持的桌面操作。');
    await command(action);
  });
  ipcMain.handle('desktop:copy-info', async event => { authorize(event); await clipboard.writeText(formatAppInfo(await info, '系统')); });
  // Never enable browser clipboard permissions for the entire workspace.
  ipcMain.handle('desktop:copy-principal', async (event, text: unknown) => {
    authorize(event);
    if (!window.isFocused() || typeof text !== 'string' || !text || text.includes('\0')) return false;
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // The native error must not carry the supplied text to the IPC log.
      return false;
    }
  });
  ipcMain.handle('desktop:exit-state', event => { authorize(event); return options.exit.connect(); });
  ipcMain.handle('desktop:exit-response', (event, id: unknown, action: unknown) => {
    authorize(event);
    if (typeof id !== 'string' || !isDesktopExitAction(action)) throw new Error('不支持的退出确认操作。');
    // On Windows only the independent modal's own main frame can answer.
    if (process.platform === 'win32') return false;
    return options.exit.respond(id, action);
  });
  if (options.confirmReload) ipcMain.handle('desktop:confirm-reload', async event => {
    authorize(event);
    const frame = event.senderFrame!;
    const url = frame.url;
    return await options.confirmReload!() && !window.isDestroyed() && !window.webContents.isDestroyed()
      && frame === window.webContents.mainFrame && frame.url === url;
  });
  const notifyExit = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('desktop:exit-state', options.exit.state);
  };
  options.exit.on('state', notifyExit);
  ipcMain.handle('desktop:update-state', event => { authorize(event); return options.updates.state; });
  ipcMain.handle('desktop:update-command', async (event, action: unknown) => {
    authorize(event);
    if (!isDesktopUpdateCommand(action)) throw new Error('不支持的更新操作。');
    await options.updates.run(action);
  });
  const notifyUpdate = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('desktop:update-state', options.updates.state);
  };
  options.updates.on('state', notifyUpdate);
  window.on('focus', notifyState).on('blur', notifyState).on('maximize', notifyState).on('unmaximize', notifyState)
    .on('enter-full-screen', notifyState).on('leave-full-screen', notifyState).on('restore', notifyState);
  window.webContents.on('did-finish-load', notifyState);
  window.webContents.on('zoom-changed', (_event, direction) => { void command(direction === 'in' ? 'zoomIn' : 'zoomOut'); });
  window.webContents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented) return;
    if (process.platform === 'win32' && input.type === 'keyDown' && input.key === 'F10' && !input.control && !input.alt && !input.meta && !input.shift) {
      event.preventDefault(); notify('focusMenu');
    }
  });
  window.once('closed', () => {
    if (options.confirmReload) ipcMain.removeHandler('desktop:confirm-reload');
    options.exit.cancel();
    options.exit.removeListener('state', notifyExit);
    options.updates.removeListener('state', notifyUpdate);
    for (const name of ['desktop:info', 'desktop:state', 'desktop:command', 'desktop:copy-info', 'desktop:copy-principal', 'desktop:exit-state', 'desktop:exit-response', 'desktop:update-state', 'desktop:update-command']) ipcMain.removeHandler(name);
  });
  return { command, notify, notifyState };
}
