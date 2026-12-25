import { app, BrowserWindow, session, type BrowserWindowConstructorOptions, type IpcMainEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Neither auxiliary window can use the workspace session or its HTTP/IPC bridge.
export function localWindow(kind: 'prompt' | 'tray', options: BrowserWindowConstructorOptions) {
  const directory = path.join(app.getAppPath(), 'dist/desktop');
  const file = path.join(directory, kind === 'prompt' ? 'windows/index.html' : 'windows/tray.html');
  const url = pathToFileURL(file).href;
  const base = pathToFileURL(path.dirname(file) + path.sep).href;
  const partition = session.fromPartition('desktop-' + kind);
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  partition.webRequest.onBeforeRequest((request, answer) => answer({ cancel: !request.url.startsWith(base) }));
  const window = new BrowserWindow({
    ...options, frame: false, show: false, skipTaskbar: true,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    webPreferences: {
      preload: path.join(directory, 'desktop', kind + '-preload.cjs'),
      session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
    },
  });
  const contents = window.webContents;
  const trusted = (event: IpcMainEvent) => !window.isDestroyed() && event.senderFrame === contents.mainFrame
    && event.senderFrame?.url === url;
  const load = async (lost: () => void) => {
    window.setMenu(null);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('render-process-gone', lost);
    contents.on('preload-error', lost);
    contents.on('did-fail-load', lost);
    window.on('unresponsive', lost);
    await window.loadFile(file);
    if (!contents.isDestroyed()) contents.on('did-start-navigation', lost);
  };
  return { window, contents, trusted, load };
}
