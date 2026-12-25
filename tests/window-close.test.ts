import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {WindowClose,closeQuestion,readCloseBehavior} from '../src/desktop/window-close.js';
import {closeChoices,isDesktopCommand,type CloseBehavior} from '../src/shared/desktop.js';

async function profile(t:TestContext) {
  const root=path.resolve('out/regression');
  await fs.mkdir(root,{recursive:true});
  const folder=await fs.mkdtemp(path.join(root,'close-'));
  t.after(async()=>{
    assert.equal(path.dirname(folder),root);
    assert.match(path.basename(folder),/^close-[A-Za-z0-9]+$/);
    await fs.rm(folder,{recursive:true,force:true});
  });
  return folder;
}

function environment(){
  const calls:string[]=[];
  const reply={response:0,checkboxChecked:false};
  const host={
    tray:()=>true,
    ask:async(options:ReturnType<typeof closeQuestion>)=>{
      calls.push('ask');
      assert.equal(options.defaultId,0);
      assert.equal(options.cancelId,0);
      assert.equal(options.checkboxChecked,false);
      return reply;
    },
    hide:()=>{calls.push('hide');return true;},
    quit:async(save?:()=>Promise<void>)=>{calls.push('check');await save?.();return true;},
    saved:(value:CloseBehavior)=>calls.push(value),
    warning:()=>calls.push('warning'),
  };
  return {host,calls,reply};
}

test('UX-008 missing or damaged user preferences always ask, and menu commands are bounded',async t=>{
  const dir=await profile(t);
  assert.equal(await readCloseBehavior(dir),'ask');
  for(const value of ['broken','{}','null','"closeQuit"','"__proto__"','["tray"]']){
    await fs.writeFile(path.join(dir,'window-close.json'),value);
    assert.equal(await readCloseBehavior(dir),'ask');
  }
  for(const choice of closeChoices)assert.equal(isDesktopCommand(choice.command),true);
  assert.equal(isDesktopCommand('closeAlways'),false);
  assert.equal(isDesktopCommand('closePreference'),false);
});

test('UX-008 only successful actions are remembered and settings survive relaunch',async t=>{
  const dir=await profile(t),{host,calls,reply}=environment();
  const policy=new WindowClose(dir,await readCloseBehavior(dir),host);
  reply.checkboxChecked=true;
  await policy.close();
  assert.deepEqual(calls.splice(0),['ask']);
  reply.response=1;
  reply.checkboxChecked=false;
  await policy.close();
  assert.deepEqual(calls.splice(0),['ask','hide']);
  assert.equal(policy.behavior,'ask');
  reply.checkboxChecked=true;
  await policy.close();
  assert.deepEqual(calls.splice(0),['ask','hide','tray']);
  const again=new WindowClose(dir,await readCloseBehavior(dir),host);
  await again.close();
  assert.deepEqual(calls.splice(0),['hide']);
  await again.set('ask');
  reply.response=2;
  await again.close();
  assert.deepEqual(calls.splice(0),['ask','ask','check','quit']);
  assert.equal(await readCloseBehavior(dir),'quit');
  await again.close();
  assert.deepEqual(calls.splice(0),['check']);
  await again.set('ask');
  assert.equal(await readCloseBehavior(dir),'ask');
  assert.deepEqual(await fs.readdir(dir),['window-close.json']);
});

test('UX-008 repeated window closes share one decision and a cancelled risk check cannot save quit',async t=>{
  const dir=await profile(t),{host,calls,reply}=environment();
  reply.response=2;
  reply.checkboxChecked=true;
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  host.quit=async()=>{calls.push('review');await pending;return false;};
  const policy=new WindowClose(dir,'ask',host);
  const first=policy.close();
  await Promise.all([policy.close(),policy.close(),policy.set('tray')]);
  assert(policy.pending);
  assert.deepEqual(calls,['ask','review']);
  finish();
  await first;
  assert(!policy.pending);
  assert.equal(policy.behavior,'ask');
  assert.deepEqual(await fs.readdir(dir),[]);
});

test('UX-008 missing tray offers only cancel or safe exit, never hides an unreachable window',async t=>{
  const dir=await profile(t),{host,calls,reply}=environment();
  let available=false;
  host.tray=()=>available;
  const ask=host.ask;
  host.ask=async options=>{
    assert.deepEqual(options.buttons,available?['取消','收起到托盘','退出应用']:['取消','退出应用']);
    available=false;
    return ask(options);
  };
  const policy=new WindowClose(dir,'tray',host);
  await policy.close();
  assert.deepEqual(calls.splice(0),['ask']);
  reply.response=1;
  await policy.close();
  assert.deepEqual(calls.splice(0),['ask','check']);
  available=true;
  reply.checkboxChecked=true;
  await new WindowClose(dir,'ask',host).close();
  assert.deepEqual(calls.splice(0),['ask','warning']);
  assert.equal(await readCloseBehavior(dir),'ask');
});

test('UX-008 a failed save warns and keeps the previous selection',async t=>{
  const dir=await profile(t),{host,calls}=environment();
  await fs.mkdir(path.join(dir,'window-close.json'));
  const policy=new WindowClose(dir,'ask',host);
  await policy.set('quit');
  assert.deepEqual(calls,['warning','ask']);
  assert.equal(policy.behavior,'ask');
  assert.deepEqual(await fs.readdir(dir),['window-close.json']);
});
