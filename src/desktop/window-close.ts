import { productName } from '../shared/brand.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closeChoices, type CloseBehavior } from '../shared/desktop.js';

export async function readCloseBehavior(directory: string): Promise<CloseBehavior> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(path.join(directory, 'window-close.json'), 'utf8'));
    return closeChoices.find(choice => choice.value === value)?.value ?? 'ask';
  } catch { return 'ask'; }
}

export async function writeCloseBehavior(directory:string, value:CloseBehavior) {
  const temporary = path.join(directory, 'window-close-' + randomUUID() + '.tmp');
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally { await file.close(); }
    await fs.rename(temporary, path.join(directory,'window-close.json'));
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

export function closeQuestion(tray: boolean) {
  return {
    type: 'question' as const, title: `关闭 ${productName}`, message: '希望如何关闭窗口？',
    detail: tray
      ? `收起到系统托盘后，应用和后台任务将继续运行。可双击任务栏右下角的 ${productName} 图标重新打开。`
      : '系统托盘不可用。可以继续使用当前窗口，或退出应用。',
    buttons: tray ? ['取消', '收起到托盘', '退出应用'] : ['取消', '退出应用'],
    defaultId: 0, cancelId: 0, noLink: true, checkboxLabel: '记住本次选择', checkboxChecked: false,
  };
}

interface Host {
  tray: () => boolean;
  ask: (options:ReturnType<typeof closeQuestion>) => Promise<{response:number; checkboxChecked:boolean}>;
  hide: () => boolean;
  quit: (onApproved?:()=>Promise<void>) => Promise<boolean>;
  saved: (value:CloseBehavior) => void;
  warning: (message:string) => void;
}

// Main-process only. Credentials, the workspace port and renderer state never
// participate in the Windows user preference.
export class WindowClose {
  private working=false;
  get pending(){return this.working;}
  get behavior(){return this.preference;}
  constructor(private directory:string, private preference:CloseBehavior, private host:Host) {}

  private async remember(value:CloseBehavior) {
    try {
      await writeCloseBehavior(this.directory,value);
      this.preference=value;
    } catch {
      this.host.warning('未能保存关闭偏好。请检查应用配置目录的写入权限，之前的设置仍然有效。');
    }
    this.host.saved(this.preference);
  }

  async set(value:CloseBehavior) {
    if(this.working)return;
    this.working=true;
    try{
      if(value==='tray'&&!this.host.tray()){
        this.host.warning('系统托盘不可用，无法设置为收起到托盘。');
        this.host.saved(this.preference);
        return;
      }
      await this.remember(value);
    } finally {this.working=false;}
  }

  async close() {
    if(this.working)return;
    this.working=true;
    try {
      const tray=this.host.tray();
      let selection=this.preference;
      let save=false;
      if(selection==='ask'||(selection==='tray'&&!tray)){
        const reply=await this.host.ask(closeQuestion(tray));
        if(reply.response===1&&tray)selection='tray';
        else if(reply.response===(tray?2:1))selection='quit';
        else return;
        save=reply.checkboxChecked;
      }
      if(selection==='tray'){
        if(!this.host.tray()||!this.host.hide()){
          this.host.warning('无法收起到系统托盘，窗口已保留。');
          return;
        }
        if(save)await this.remember('tray');
      }else{
        // The exit risk dialog may still be cancelled. Only the host knows
        // when preparation has succeeded and the real exit can proceed.
        await this.host.quit(save?()=>this.remember('quit'):undefined);
      }
    } finally {this.working=false;}
  }
}
