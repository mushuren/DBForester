import { EventEmitter } from 'node:events';
import semver from 'semver';
import { desktopUpdateSource, type DesktopUpdateCommand, type DesktopUpdateState } from '../shared/desktop-updates.js';

export function stableUpdateSource(version: string, url: string | undefined, allowLoopback = false) {
  if (!semver.valid(version)) throw new Error('无效的桌面应用版本号。');
  return semver.prerelease(version) ? null : desktopUpdateSource(url, allowLoopback);
}

export interface UpdateRelease { version: string; notes?: string; available?: boolean }
export function desktopUpdateRelease(input: unknown, available: boolean): UpdateRelease {
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(input) || typeof input.version !== 'string') throw new Error('Invalid update manifest');
  const files = input.files ?? [{ url: input.path, sha512: input.sha512 }];
  if (!Array.isArray(files) || !files.length || files.some(file => !object(file)
    || typeof file.url !== 'string' || !file.url.trim() || typeof file.sha512 !== 'string' || !file.sha512.trim()))
    throw new Error('Missing update files or checksums');
  const notes = input.releaseNotes;
  return { version: input.version, available,
    notes: typeof notes === 'string' ? notes : Array.isArray(notes)
      ? notes.filter(object).map(item => typeof item.note === 'string' ? item.note : '').join('\n') : undefined };
}
export interface UpdateBackend {
  check(): Promise<UpdateRelease | null>;
  download(progress: (percent: number) => void, signal: AbortSignal): Promise<void>;
  install(): void;
}
export class DesktopUpdates extends EventEmitter {
  private value: DesktopUpdateState;
  private release?: UpdateRelease;
  private abort?: AbortController;
  private pending?: Promise<void>;
  constructor(private readonly version: string, private readonly backend: UpdateBackend | undefined,
    private readonly restart: (install: () => void) => Promise<boolean>, unavailable?: Pick<DesktopUpdateState, 'status' | 'message'>) {
    super();
    this.value = { revision: 0, status: 'idle', ...unavailable };
  }
  get state(): DesktopUpdateState { return { ...this.value }; }
  get downloading() { return this.value.status === 'downloading'; }
  private set(state: Omit<DesktopUpdateState, 'revision'>) {
    this.value = { ...state, revision: this.value.revision + 1 };
    this.emit('state', this.state);
  }
  private fail(error: unknown, retry: 'check' | 'download' | 'install') {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const message = /SHA512|CHECKSUM|SIGNATURE/i.test(code) ? '更新包校验失败，请重新下载。'
      : retry === 'check' ? '检查更新失败，请检查网络或稍后重试。'
      : retry === 'download' ? '下载更新失败，请检查网络、磁盘空间后重试。' : '无法启动更新安装，请重新打开程序后重试。';
    this.set({ status: 'error', ...this.release, message, retry });
  }
  installerFailed(error: unknown) { if (this.value.status === 'installing') this.fail(error, 'install'); }
  async cancelDownload() {
    if (!this.abort) return;
    this.abort?.abort();
    await this.pending;
  }
  async run(command: DesktopUpdateCommand): Promise<void> {
    if (!this.backend || ['unconfigured', 'unsupported'].includes(this.value.status)) return;
    if (command === 'cancel') { await this.cancelDownload(); return; }
    if (this.pending || this.value.status === 'installing') return;
    if (command === 'check' && ['idle', 'upToDate', 'available', 'error'].includes(this.value.status)) {
      this.pending = this.check();
    } else if (command === 'download' && (this.value.status === 'available' || (this.value.status === 'error' && this.value.retry === 'download'))) {
      this.pending = this.download();
    } else if (command === 'install' && (this.value.status === 'downloaded' || (this.value.status === 'error' && this.value.retry === 'install'))) {
      this.pending = this.install();
    } else return;
    try { await this.pending; } finally { this.pending = undefined; }
  }
  private async check() {
    this.release = undefined;
    this.set({ status: 'checking' });
    try {
      const release = await this.backend!.check();
      if (!release || !semver.valid(release.version) || semver.prerelease(release.version)) throw new Error('Invalid stable release');
      if (!semver.gt(release.version, this.version)) { this.set({ status: 'upToDate' }); return; }
      if (release.available === false) { this.set({ status: 'upToDate', message: '暂无适用于当前系统的新版本' }); return; }
      this.release = { version: release.version, notes: release.notes?.slice(0, 12000) };
      this.set({ status: 'available', ...this.release });
    } catch (error) { this.fail(error, 'check'); }
  }
  private async download() {
    const abort = this.abort = new AbortController();
    this.set({ status: 'downloading', ...this.release, progress: 0 });
    try {
      await this.backend!.download(percent => {
        if (!abort.signal.aborted && Number.isFinite(percent)) this.set({ status: 'downloading', ...this.release, progress: Math.max(0, Math.min(100, percent)) });
      }, abort.signal);
      this.set({ status: abort.signal.aborted ? 'available' : 'downloaded', ...this.release });
    } catch (error) {
      if (abort.signal.aborted) this.set({ status: 'available', ...this.release });
      else this.fail(error, 'download');
    } finally { this.abort = undefined; }
  }
  private async install() {
    this.set({ status: 'installing', ...this.release });
    try {
      if (!await this.restart(() => this.backend!.install())) this.set({ status: 'downloaded', ...this.release });
    } catch (error) { this.fail(error, 'install'); }
  }
}
