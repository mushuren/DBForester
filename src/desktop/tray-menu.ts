import { screen, type BrowserWindow, type Menu, type Tray } from 'electron';
import { localWindow } from './local-window.js';
import { trayBounds } from './prompt-bounds.js';

// No parent: menu activation must not show or re-enable the hidden workspace.
export function attachTrayMenu(tray: Tray, native: Menu, restore: () => void, quit: () => void) {
  let current: BrowserWindow | undefined;
  const dismiss = () => {
    const window = current;
    current = undefined;
    if (window && !window.isDestroyed()) window.destroy();
  };
  const open = () => {
    dismiss();
    const point = screen.getCursorScreenPoint();
    const fallback = () => {
      dismiss();
      if (tray.isDestroyed()) return;
      tray.off('right-click', open);
      tray.setContextMenu(native);
      tray.popUpContextMenu(native, point);
    };
    try {
      const { window, contents, trusted, load } = localWindow('tray', {
        width: 200, height: 120, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true,
      });
      current = window;
      const lost = () => { if (current === window) fallback(); };
      const timer = setTimeout(lost, 2000);
      let shown = false;
      window.once('closed', () => {
        clearTimeout(timer);
        if (current === window) current = undefined;
      });
      window.on('blur', () => { if (current === window) dismiss(); });
      contents.ipc.on('tray:ready', (event, width, height) => {
        if (!trusted(event) || current !== window || shown) return;
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 400 || height > 300) {
          lost(); return;
        }
        try {
          const area = screen.getDisplayNearestPoint(point).workArea;
          window.setBounds(trayBounds(area, point, { width, height }));
          window.show();
          window.focus();
          if (!window.isVisible()) { lost(); return; }
          shown = true;
          clearTimeout(timer);
        } catch { lost(); }
      });
      contents.ipc.on('tray:choice', (event, command) => {
        if (!trusted(event) || current !== window || !shown) return;
        if (command !== 'restore' && command !== 'quit' && command !== 'dismiss') return;
        dismiss();
        if (command === 'restore') restore();
        if (command === 'quit') quit();
      });
      void load(lost).catch(lost);
    } catch { fallback(); }
  };
  tray.on('right-click', open);
  return () => {
    if (!tray.isDestroyed()) tray.off('right-click', open);
    dismiss();
  };
}
