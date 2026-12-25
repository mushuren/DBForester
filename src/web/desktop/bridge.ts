import type { DesktopBridge } from '../../shared/desktop';
declare global { interface Window { dbForesterDesktop?: DesktopBridge } }
export const desktop = typeof window === 'undefined' ? undefined : window.dbForesterDesktop;
