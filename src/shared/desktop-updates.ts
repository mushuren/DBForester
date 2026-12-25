export const desktopUpdateCommands = ['check', 'download', 'cancel', 'install'] as const;
export type DesktopUpdateCommand = typeof desktopUpdateCommands[number];
export type DesktopUpdateStatus = 'unconfigured' | 'unsupported' | 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';
export interface DesktopUpdateState {
  revision: number;
  status: DesktopUpdateStatus;
  version?: string;
  notes?: string;
  progress?: number;
  message?: string;
  retry?: 'check' | 'download' | 'install';
}
export function isDesktopUpdateCommand(value: unknown): value is DesktopUpdateCommand {
  return typeof value === 'string' && (desktopUpdateCommands as readonly string[]).includes(value);
}
export interface DesktopUpdateSource { provider: 'generic'; url: string }
export function desktopUpdateSource(value: string | undefined, allowLoopback = false): DesktopUpdateSource | null {
  if (!value?.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('DESKTOP_UPDATE_URL 必须是有效的 HTTPS 地址。'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(allowLoopback && loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error('更新地址须使用 HTTPS，且不能包含账号、查询参数或片段；回环 HTTP 仅用于隔离验收。');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return { provider: 'generic', url: url.href };
}
