import type { DesktopBridge, DesktopNotification, DesktopWindowState } from '../shared/desktop.js' with { 'resolution-mode': 'import' };
import type { DesktopUpdateState } from '../shared/desktop-updates.js' with { 'resolution-mode': 'import' };
import type { DesktopExitState } from '../shared/desktop-exit.js' with { 'resolution-mode': 'import' };
const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

// Browser-dispatched input can already be queued in the renderer when the
// native parent becomes disabled. Don't move focus or blur an active editor.
if (process.platform === 'win32') {
  const events = ['keydown', 'keyup', 'keypress', 'beforeinput', 'pointerdown', 'pointerup',
    'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'touchstart'];
  const block = (event: Event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  ipcRenderer.on('desktop:prompt-visible', (_event, active: boolean) => {
    for (const event of events) {
      if (active) window.addEventListener(event, block, { capture: true, passive: false });
      else window.removeEventListener(event, block, true);
    }
  });
}

const bridge: DesktopBridge = {
  platform: process.platform,
  ...(process.platform === 'win32' ? {
    confirmReload: () => ipcRenderer.invoke('desktop:confirm-reload'),
    onReviewEdit: (listener: (id: string) => void) => {
      const receive = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
      ipcRenderer.on('desktop:review-edit', receive);
      return () => { ipcRenderer.off('desktop:review-edit', receive); };
    },
  } : {}),
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  getState: () => ipcRenderer.invoke('desktop:state'),
  runCommand: command => ipcRenderer.invoke('desktop:command', command),
  copyInfo: () => ipcRenderer.invoke('desktop:copy-info'),
  copyPrincipalText: text => ipcRenderer.invoke('desktop:copy-principal', text),
  getExitState: () => ipcRenderer.invoke('desktop:exit-state'),
  respondToExit: (id, action) => ipcRenderer.invoke('desktop:exit-response', id, action),
  onExitState: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: DesktopExitState) => listener(state);
    ipcRenderer.on('desktop:exit-state', receive);
    return () => { ipcRenderer.removeListener('desktop:exit-state', receive); };
  },
  getUpdateState: () => ipcRenderer.invoke('desktop:update-state'),
  runUpdateCommand: command => ipcRenderer.invoke('desktop:update-command', command),
  onUpdateState: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: DesktopUpdateState) => listener(state);
    ipcRenderer.on('desktop:update-state', receive);
    return () => { ipcRenderer.removeListener('desktop:update-state', receive); };
  },
  onCommand: listener => {
    const receive = (_event: Electron.IpcRendererEvent, command: DesktopNotification) => listener(command);
    ipcRenderer.on('desktop:command', receive);
    return () => { ipcRenderer.removeListener('desktop:command', receive); };
  },
  onState: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: DesktopWindowState) => listener(state);
    ipcRenderer.on('desktop:state', receive);
    return () => { ipcRenderer.removeListener('desktop:state', receive); };
  },
};
contextBridge.exposeInMainWorld('dbForesterDesktop', bridge);
