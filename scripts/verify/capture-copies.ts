import type { ElectronApplication, Page } from 'playwright';
import { until } from './harness.js';

// The desktop copy handler accepts requests only from the focused native window.
async function focusCopyWindow(page: Page, application: ElectronApplication) {
  const owner = await application.browserWindow(page);
  try {
    await owner.evaluate(win => {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      if (!win.isFocused()) win.focus();
    });
    await until(() => owner.evaluate(win => win.isFocused()), 5000).catch(() => {
      throw new Error('桌面验收窗口未获得焦点，无法验证复制操作。');
    });
  } finally {
    await owner.dispose();
  }
}

// Stop at the OS boundary. Never place test credentials on the system
// clipboard or inspect any clipboard content belonging to the operator.
export async function captureCopies(page: Page, application?: ElectronApplication) {
  if (application) {
    await focusCopyWindow(page, application);
    const native = await application.evaluateHandle(({ clipboard }) => {
      const original = clipboard.writeText;
      const capture = {
        values: [] as string[],
        refused: false,
        async write(text: string) {
          if (capture.refused) throw new Error('Clipboard unavailable');
          capture.values.push(text);
        },
        restore() { clipboard.writeText = original; },
      };
      clipboard.writeText = capture.write;
      if (clipboard.writeText !== capture.write) throw new Error('Cannot isolate the test clipboard');
      return capture;
    });
    return {
      take: () => native.evaluate(state => state.values.splice(0)),
      refuse: (value: boolean) => native.evaluate((state, next) => { state.refused = next; }, value),
      close: async () => { await native.evaluate(state => state.restore()); await native.dispose(); },
    };
  }
  const web = await page.evaluateHandle(() => {
    const capture = {
      values: [] as string[],
      refused: false,
      async writeText(text: string) {
        if (capture.refused) throw new DOMException('Clipboard unavailable', 'NotAllowedError');
        capture.values.push(text);
      },
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: capture });
    return capture;
  });
  return {
    take: () => web.evaluate(state => state.values.splice(0)),
    refuse: (value: boolean) => web.evaluate((state, next) => { state.refused = next; }, value),
    close: async () => { await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard')); await web.dispose(); },
  };
}
