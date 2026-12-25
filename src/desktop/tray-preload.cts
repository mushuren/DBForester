import type { TrayBridge } from '../shared/desktop-tray.js' with { 'resolution-mode': 'import' };
const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

const menu: TrayBridge = {
  ready: (width, height) => ipcRenderer.send('tray:ready', width, height),
  choose: action => ipcRenderer.send('tray:choice', action),
};
contextBridge.exposeInMainWorld('dbForesterTray', menu);
