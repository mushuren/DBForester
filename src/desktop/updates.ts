import { app } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import electronUpdater, { type ProgressInfo } from 'electron-updater';
import { DesktopUpdates, desktopUpdateRelease, stableUpdateSource, type UpdateBackend } from './update-controller.js';

export async function createDesktopUpdates(restart: (install: () => void) => Promise<boolean>, installFailed: () => void) {
  const unavailable = (status: 'unconfigured' | 'unsupported', message: string) => new DesktopUpdates(app.getVersion(), undefined, restart, { status, message });
  if (process.platform !== 'win32') return unavailable('unsupported', '当前平台暂不支持应用内更新');
  if (!app.isPackaged) return unavailable('unsupported', '请在安装后的桌面程序中检查更新');
  let source;
  try {
    const input: unknown = JSON.parse(await fs.readFile(path.join(app.getAppPath(), 'dist/desktop/update-source.json'), 'utf8'));
    source = input && typeof input === 'object' && 'url' in input && typeof input.url === 'string'
      ? stableUpdateSource(app.getVersion(), input.url, true) : null;
  } catch { return unavailable('unconfigured', '更新服务尚未配置'); }
  if (!source) return unavailable('unconfigured', '更新服务尚未配置');
  const { NsisUpdater, CancellationToken } = electronUpdater;
  const updater = new NsisUpdater({ ...source, timeout: 30000 });
  // /D lets the installer distinguish the active copy when an older machine
  // install and a per-user install coexist. The installer verifies this path.
  updater.installDirectory = path.dirname(app.getPath('exe'));
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.channel = 'latest';
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;
  const backend: UpdateBackend = {
    async check() {
      const result = await updater.checkForUpdates();
      if (!result) return null;
      return desktopUpdateRelease(result.updateInfo, result.isUpdateAvailable);
    },
    async download(progress, signal) {
      const cancellation = new CancellationToken();
      const cancel = () => cancellation.cancel();
      const report = (info: ProgressInfo) => progress(info.percent);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      updater.on('download-progress', report);
      try { await updater.downloadUpdate(cancellation); }
      finally { signal.removeEventListener('abort', cancel); updater.removeListener('download-progress', report); }
    },
    install() { updater.quitAndInstall(true, true); },
  };
  const updates = new DesktopUpdates(app.getVersion(), backend, restart);
  updater.on('error', error => {
    if (updates.state.status === 'installing') { updates.installerFailed(error); installFailed(); }
  });
  return updates;
}
