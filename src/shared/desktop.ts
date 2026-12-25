import type { AppInfo } from './app-info.js';
import type { DesktopExitAction, DesktopExitState } from './desktop-exit.js';
import type { DesktopUpdateCommand, DesktopUpdateState } from './desktop-updates.js';

export const desktopEditCommands = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'] as const;
export type DesktopEditCommand = typeof desktopEditCommands[number];
export const closeChoices = [
  {command:'closeAsk',value:'ask',label:'每次询问'},
  {command:'closeTray',value:'tray',label:'收起到系统托盘'},
  {command:'closeQuit',value:'quit',label:'退出应用'},
] as const;
export type CloseBehavior = typeof closeChoices[number]['value'];
export const desktopCommands = [
  ...closeChoices.map(item => item.command),
  ...desktopEditCommands, 'restore', 'quit', 'resetZoom', 'zoomIn', 'zoomOut', 'minimize', 'toggleFullscreen', 'about',
] as const;
export type DesktopCommand = typeof desktopCommands[number];
export type DesktopNotification = DesktopCommand | 'focusMenu';

export type DesktopAppInfo = AppInfo;
export interface DesktopWindowState {
  closeBehavior?: CloseBehavior;
  trayAvailable?: boolean;
  focused: boolean;
  maximized: boolean;
  fullscreen: boolean;
  zoomFactor: number;
}
export interface DesktopBridge {
  readonly platform: string;
  getInfo(): Promise<DesktopAppInfo>;
  getState(): Promise<DesktopWindowState>;
  runCommand(command: DesktopCommand): Promise<void>;
  copyInfo(): Promise<void>;
  copyPrincipalText(text: string): Promise<boolean>;
  confirmReload?(): Promise<boolean>;
  onReviewEdit?(listener: (id: string) => void): () => void;
  getExitState(): Promise<DesktopExitState>;
  respondToExit(id: string, action: DesktopExitAction): Promise<boolean>;
  onExitState(listener: (state: DesktopExitState) => void): () => void;
  getUpdateState(): Promise<DesktopUpdateState>;
  runUpdateCommand(command: DesktopUpdateCommand): Promise<void>;
  onUpdateState(listener: (state: DesktopUpdateState) => void): () => void;
  onCommand(listener: (command: DesktopNotification) => void): () => void;
  onState(listener: (state: DesktopWindowState) => void): () => void;
}

export function isDesktopCommand(value: unknown): value is DesktopCommand {
  return typeof value === 'string' && (desktopCommands as readonly string[]).includes(value);
}
export function isDesktopEditCommand(value: unknown): value is DesktopEditCommand {
  return typeof value === 'string' && (desktopEditCommands as readonly string[]).includes(value);
}
