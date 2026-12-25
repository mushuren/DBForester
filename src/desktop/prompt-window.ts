import { screen, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { localWindow } from './local-window.js';
import { desktopExitLabels } from '../shared/desktop-exit.js';
import { validChoice, type DesktopPrompt, type PromptChoice } from '../shared/desktop-prompt.js';
import { promptBounds } from './prompt-bounds.js';

interface Presentation {
  shown?: () => void;
  choose: (choice: PromptChoice) => void;
  fallback: () => void;
}

interface Pending extends Presentation {
  id: string;
  prompt: DesktopPrompt;
  timer?: ReturnType<typeof setTimeout>;
}

// The native window belongs to a whole decision flow. Each page within it has its
// own one-shot ID, so a late click cannot confirm the second step of a close.
export class PromptWindow {
  private window?: BrowserWindow;
  private pending?: Pending;
  private height = 0;

  constructor(private readonly owner: BrowserWindow) {}

  show(prompt: DesktopPrompt, handlers: Presentation) {
    if (this.pending) return;
    const pending: Pending = { ...handlers, prompt, id: randomUUID() };
    this.pending = pending;
    pending.timer = setTimeout(() => this.fallback(), 2000);
    void this.present(pending).catch(() => {
      if (this.pending === pending) this.fallback();
    });
  }

  private async present(pending: Pending) {
    const { prompt, id } = pending;
    const title = prompt.kind === 'exit' ? desktopExitLabels(prompt.request.intent).title : prompt.question.title;
    const window = this.window ?? await this.create();
    if (this.pending !== pending || window !== this.window) return;
    window.setTitle(title);
    window.webContents.send('prompt:show', id, prompt);
  }

  private async create() {
    const { window, contents, trusted, load } = localWindow('prompt', {
      parent: this.owner, modal: true, width: 520, height: 240, backgroundColor: '#ffffff',
    });
    this.window = window;
    // Windows disables the parent, but input already routed to its webContents
    // must not dismiss a draft or run a shortcut behind the modal.
    const workspace = this.owner.webContents;
    const blockInput = (event: Electron.Event) => event.preventDefault();
    workspace.prependListener('before-input-event', blockInput);
    workspace.on('before-mouse-event', blockInput);
    const lost = () => { if (this.window === window) this.fallback(); };
    window.on('close', event => {
      event.preventDefault();
      this.choose({ action: 'cancel' });
    });
    window.once('closed', () => {
      workspace.off('before-input-event', blockInput);
      workspace.off('before-mouse-event', blockInput);
      if ((!this.window || this.window === window) && !workspace.isDestroyed() && !workspace.isCrashed()) {
        workspace.send('desktop:prompt-visible', false);
      }
      screen.off('display-metrics-changed', this.fit);
      screen.off('display-removed', this.fit);
      lost();
    });
    window.on('moved', this.fit);
    screen.on('display-metrics-changed', this.fit);
    screen.on('display-removed', this.fit);
    contents.ipc.on('prompt:failed', event => { if (trusted(event)) lost(); });
    contents.ipc.on('prompt:choice', (event, id, choice) => {
      const pending = this.pending;
      if (trusted(event) && pending && id === pending.id && !pending.timer && validChoice(pending.prompt, choice)) {
        this.choose(choice);
      }
    });
    contents.ipc.on('prompt:layout', (event, id, height) => {
      const pending = this.pending;
      if (!trusted(event) || !pending || id !== pending.id || !Number.isFinite(height) || height <= 0) return;
      this.height = height;
      this.fit();
      if (this.pending !== pending || !pending.timer) return;
      try {
        if (!window.isVisible()) window.show();
        if (!window.isVisible()) { lost(); return; }
        clearTimeout(pending.timer);
        pending.timer = undefined;
        pending.shown?.();
      } catch { lost(); }
    });
    workspace.send('desktop:prompt-visible', true);
    await load(lost);
    return window;
  }

  private fit = () => {
    const window = this.window;
    if (!window || window.isDestroyed() || !this.height) return;
    try {
      const parent = this.owner.getBounds();
      const current = window.getBounds();
      const previous = window.isVisible() ? current : undefined;
      const area = screen.getDisplayMatching(previous ?? parent).workArea;
      const areas = screen.getAllDisplays().map(display => display.workArea);
      const next = promptBounds(area, parent, this.height, previous, areas);
      if (current.width !== next.width || current.height !== next.height || current.x !== next.x || current.y !== next.y) {
        window.setBounds(next);
      }
    } catch { this.fallback(); }
  };

  private take() {
    const pending = this.pending;
    this.pending = undefined;
    clearTimeout(pending?.timer);
    return pending;
  }

  private choose(choice: PromptChoice) {
    const pending = this.take();
    if (!pending) return;
    if (choice.action !== 'confirm' || pending.prompt.kind === 'reload') this.destroy();
    pending.choose(choice);
  }

  fallback() {
    const pending = this.take();
    this.destroy();
    pending?.fallback();
  }

  destroy() {
    this.take();
    const window = this.window;
    this.window = undefined;
    this.height = 0;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
