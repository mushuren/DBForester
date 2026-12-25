import type { DesktopPrompt, PromptBridge } from '../shared/desktop-prompt.js' with { 'resolution-mode': 'import' };
const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

const prompt: PromptBridge = {
  receive(listener) {
    ipcRenderer.on('prompt:show', (_event, id: string, value: DesktopPrompt) => listener(id, value));
  },
  layout: (id, height) => ipcRenderer.send('prompt:layout', id, height),
  choose: (id, choice) => ipcRenderer.send('prompt:choice', id, choice),
  failed: () => ipcRenderer.send('prompt:failed'),
};
contextBridge.exposeInMainWorld('dbForesterPrompt', prompt);
