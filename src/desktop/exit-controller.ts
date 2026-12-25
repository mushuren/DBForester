import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { DesktopExitAction, DesktopExitIntent, DesktopExitRequest, DesktopExitSnapshot, DesktopExitState } from '../shared/desktop-exit.js';

interface Pending {
  request: DesktopExitRequest;
  mode: 'app' | 'native';
  shown: boolean;
  resolve: (confirmed: boolean) => void;
  dispose: () => void;
  timer?: ReturnType<typeof setTimeout>;
  nativeAbort?: AbortController;
}
interface ExitOptions {
  available: () => boolean;
  native: (request: DesktopExitRequest, signal: AbortSignal) => Promise<boolean>;
  acknowledgementMs?: number;
}
/** Owns one decision. Shutdown remains in the main process; UI messages never perform cleanup. */
export class DesktopExitController extends EventEmitter {
  private value: DesktopExitState = { revision: 0, request: null };
  private pending?: Pending;
  private connected = false;
  constructor(private readonly options: ExitOptions) { super(); }
  get state(): DesktopExitState { return structuredClone(this.value); }
  connect() { this.connected = true; return this.state; }
  get available() { return this.connected && this.options.available(); }
  private publish(request: DesktopExitRequest | null) {
    this.value = { revision: this.value.revision + 1, request };
    this.emit('state', this.state);
  }
  clear() { this.publish(null); }
  rendererLost() { this.connected = false; this.fallback(); }
  confirm(intent: DesktopExitIntent, snapshot: DesktopExitSnapshot, signal: AbortSignal, error?: string): Promise<boolean> {
    if (this.pending || signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      const cancel = () => this.cancel();
      const pending: Pending = {
        request: { id: randomUUID(), intent, phase: 'confirm', snapshot: structuredClone(snapshot), error },
        mode: 'app', shown: false, resolve, dispose: () => signal.removeEventListener('abort', cancel),
      };
      this.pending = pending;
      signal.addEventListener('abort', cancel, { once: true });
      if (!this.available) { this.fallback(); return; }
      pending.timer = setTimeout(() => this.fallback(), this.options.acknowledgementMs ?? 2000);
      this.publish(pending.request);
    });
  }
  respond(id: string, action: DesktopExitAction): boolean {
    const pending = this.pending;
    if (!pending || pending.mode !== 'app' || pending.request.id !== id) return false;
    if (action === 'shown') {
      if (pending.shown) return false;
      pending.shown = true;
      clearTimeout(pending.timer);
    } else {
      // A direct user decision also proves the UI is available, even during its opening animation.
      this.finish(pending, action === 'confirm');
    }
    return true;
  }
  cancel() {
    if (this.pending) this.finish(this.pending, false);
  }
  fallback() {
    const pending = this.pending;
    if (!pending || pending.mode !== 'app') return;
    pending.mode = 'native';
    clearTimeout(pending.timer);
    // Invalidate the app request before showing a second surface.
    this.publish(null);
    pending.nativeAbort = new AbortController();
    void this.options.native(pending.request, pending.nativeAbort.signal).then(
      confirmed => { if (this.pending === pending) this.finish(pending, confirmed); },
      () => { if (this.pending === pending) this.finish(pending, false); },
    );
  }
  private finish(pending: Pending, confirmed: boolean) {
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.dispose();
    pending.nativeAbort?.abort();
    this.publish(confirmed && pending.mode === 'app' ? { ...pending.request, phase: 'stopping' } : null);
    pending.resolve(confirmed);
  }
}
