import { dialog, type BrowserWindow } from 'electron';
import type { DesktopExitState } from '../shared/desktop-exit.js';
import type { DesktopExitController } from './exit-controller.js';
import type { closeQuestion } from './window-close.js';
import { PromptWindow } from './prompt-window.js';

export const leaveQuestion = {
  type: 'warning' as const, title: '离开当前工作区？', message: '未保存的草稿与活动上下文可能丢失。',
  detail: '刷新或离开后不会恢复草稿。活动上下文会在空闲到期后释放，请先提交或回滚事务并关闭订阅。',
  buttons: ['继续编辑', '确认离开'], defaultId: 0, cancelId: 0, noLink: true,
};

export class WindowsConfirmations {
  private readonly prompt: PromptWindow;
  private reloading = false;
  get refreshing() { return this.reloading; }

  constructor(private readonly owner: BrowserWindow, private readonly exit: DesktopExitController) {
    this.prompt = new PromptWindow(owner);
    exit.on('state', this.presentExit);
    owner.once('closed', () => {
      exit.off('state', this.presentExit);
      this.prompt.destroy();
    });
  }

  private presentExit = ({ request }: DesktopExitState) => {
    if (!request) { this.prompt.destroy(); return; }
    if (request.phase === 'stopping') return;
    this.prompt.show({ kind: 'exit', request }, {
      shown: () => this.exit.respond(request.id, 'shown'),
      fallback: () => this.exit.fallback(),
      choose: choice => {
        const accepted = this.exit.respond(request.id, choice.action === 'confirm' ? 'confirm' : 'cancel');
        if (accepted && choice.action === 'review' && !this.owner.isDestroyed() && !this.owner.webContents.isDestroyed()) {
          this.owner.webContents.send('desktop:review-edit', choice.draftId);
        }
      },
    });
  };

  askClose(question: ReturnType<typeof closeQuestion>): Promise<Electron.MessageBoxReturnValue> {
    const native = () => dialog.showMessageBox(this.owner, question);
    if (!this.exit.available) return native();
    return new Promise((resolve, reject) => {
      this.prompt.show({ kind: 'close', question }, {
        fallback: () => native().then(resolve, reject),
        choose: choice => {
          const response = choice.action === 'tray' ? 1 : choice.action === 'confirm' ? question.buttons.length - 1 : 0;
          resolve({ response, checkboxChecked: 'remember' in choice && !!choice.remember });
        },
      });
    });
  }

  async confirmReload() {
    if (this.reloading) return false;
    this.reloading = true;
    try {
      const native = async () => (await dialog.showMessageBox(this.owner, leaveQuestion)).response === 1;
      if (!this.exit.available) return await native();
      return await new Promise<boolean>(resolve => {
        this.prompt.show({ kind: 'reload', question: leaveQuestion }, {
          choose: choice => resolve(choice.action === 'confirm'),
          fallback: () => void native().then(resolve, () => resolve(false)),
        });
      });
    } finally { this.reloading = false; }
  }

  fallback() { this.prompt.fallback(); }
  dismiss() { this.prompt.destroy(); }
}
