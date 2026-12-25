export const trayCommands = { restore: '显示窗口', quit: '退出' } as const;
export type TrayCommand = keyof typeof trayCommands | 'dismiss';

export interface TrayBridge {
  ready(width: number, height: number): void;
  choose(action: TrayCommand): void;
}
