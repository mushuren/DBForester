import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopExitController } from '../src/desktop/exit-controller.js';
import { desktopExitImpact, desktopExitLabels, isDesktopExitAction, type DesktopExitSnapshot } from '../src/shared/desktop-exit.js';

const edits: NonNullable<DesktopExitSnapshot['drafts']> = [{id:'test',page:'indexes',pageLabel:'索引管理',label:'创建索引',status:'pending'}];
const empty: DesktopExitSnapshot = { drafts: [], activity: { tasks: 0, requests: 0, contexts: 0, transactions: 0, subscriptions: 0 }, downloads: 0, updateDownloading: false };
test('退出影响只列出发生的事项，草稿不会引入写入警告', () => {
  assert.deepEqual(desktopExitImpact(empty), { items: [], note: '', unknown: false });
  assert.deepEqual(desktopExitImpact({ ...empty, drafts: edits }).items, ['1 项待处理编辑将在退出后清空']);
  assert.equal(desktopExitImpact({ ...empty, drafts: edits }).note, '');
  const impact = desktopExitImpact({ drafts: edits, activity: { tasks: 2, requests: 3, contexts: 6, transactions: 1, subscriptions: 2 }, downloads: 4, updateDownloading: true });
  assert.equal(impact.items.length, 8);
  assert(impact.items.includes('3 个会话或游标将关闭'));
  assert(impact.items.includes('1 个未提交事务将回滚'));
  assert(impact.note.includes('已完成的写入不会撤销'));
  assert.equal(desktopExitImpact({ ...empty, activity: { ...empty.activity!, contexts: 1, transactions: 1 } }).items.length, 1);
});
test('活动或草稿读取失败时保留未知状态', () => {
  for (const snapshot of [{ ...empty, activity: null }, { ...empty, drafts: null }]) {
    const impact = desktopExitImpact(snapshot);
    assert(impact.unknown);
    assert.deepEqual(impact.items, ['无法确认当前活动状态']);
  }
  assert.equal(desktopExitLabels('install').cancel, '稍后更新');
  assert.equal(desktopExitLabels('quit').confirm, '退出应用');
  for (const invalid of [null, {}, '', 'quit', 'install', '__proto__']) assert(!isDesktopExitAction(invalid));
});
test('展示回执仅停止展示计时，不会自动确认；过期和重复响应无效', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let native = 0;
  const controller = new DesktopExitController({ available: () => true, native: async () => { native++; return false; } });
  controller.connect();
  const first = controller.confirm('quit', empty, new AbortController().signal);
  const id = controller.state.request!.id;
  assert(!controller.respond('old', 'confirm'));
  assert(!controller.respond('old', 'shown'));
  assert(controller.respond(id, 'shown'));
  assert(!controller.respond(id, 'shown'));
  t.mock.timers.tick(600000);
  assert.equal(native, 0);
  assert.equal(controller.state.request?.phase, 'confirm');
  assert.equal(await controller.confirm('quit', empty, new AbortController().signal), false);
  assert(controller.respond(id, 'cancel'));
  assert.equal(await first, false);
  const second = controller.confirm('install', empty, new AbortController().signal);
  const next = controller.state.request!.id;
  assert.notEqual(next, id);
  assert(!controller.respond(id, 'confirm'));
  controller.respond(next, 'shown');
  assert(controller.respond(next, 'confirm'));
  assert(!controller.respond(next, 'confirm'));
  assert.equal(await second, true);
  assert.equal(controller.state.request?.phase, 'stopping');
  controller.cancel();
  assert.equal(controller.state.request?.phase, 'stopping');
});
test('两秒未展示时退回原生确认并使原弹窗失效', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let decide!: (result: boolean) => void;
  const controller = new DesktopExitController({ available: () => true, native: () => new Promise(resolve => { decide = resolve; }) });
  controller.connect();
  const pending = controller.confirm('quit', empty, new AbortController().signal);
  const id = controller.state.request!.id;
  t.mock.timers.tick(1999);
  assert(controller.state.request);
  t.mock.timers.tick(1);
  assert.equal(controller.state.request, null);
  assert(!controller.respond(id, 'shown'));
  assert(!controller.respond(id, 'confirm'));
  t.mock.timers.tick(600000);
  decide(false);
  assert.equal(await pending, false);
});
test('未就绪或失去响应时原生兜底仍需用户选择，隐藏窗口可以取消', async () => {
  let calls = 0, resolveNative!: (value: boolean) => void;
  let signal!: AbortSignal;
  const controller = new DesktopExitController({ available: () => true, native: (_request, abort) => {
    calls++; signal = abort; return new Promise(resolve => { resolveNative = resolve; });
  } });
  const abort = new AbortController();
  const first = controller.confirm('quit', empty, abort.signal);
  assert.equal(calls, 1);
  abort.abort();
  assert(signal.aborted);
  assert.equal(await first, false);
  controller.connect();
  const second = controller.confirm('quit', empty, new AbortController().signal);
  const id = controller.state.request!.id;
  resolveNative(true); // A cancelled native result must not affect the new request.
  await Promise.resolve();
  assert.equal(controller.state.request?.id, id);
  controller.respond(id, 'shown');
  controller.fallback();
  controller.fallback();
  assert.equal(calls, 2);
  assert(!controller.respond(id, 'confirm'));
  resolveNative(true);
  assert.equal(await second, true);
});
test('原生确认失败默认取消，重试生成独立请求并恢复确认状态', async () => {
  const controller = new DesktopExitController({ available: () => true, native: async () => { throw new Error('unavailable'); } });
  assert.equal(await controller.confirm('quit', empty, new AbortController().signal), false);
  controller.connect();
  const first = controller.confirm('quit', empty, new AbortController().signal);
  const old = controller.state.request!.id;
  controller.respond(old, 'shown'); controller.respond(old, 'confirm');
  assert.equal(await first, true);
  const retry = controller.confirm('quit', empty, new AbortController().signal, '退出准备未完成，请重试。');
  assert.notEqual(controller.state.request?.id, old);
  assert.equal(controller.state.request?.phase, 'confirm');
  assert(controller.state.request?.error);
  assert(!controller.respond(old, 'confirm'));
  controller.cancel();
  assert.equal(await retry, false);
});

test('展示动画期间可以确认或取消，已结束请求不能再次确认', async () => {
  const controller = new DesktopExitController({ available: () => true, native: async () => false });
  controller.connect();
  const pending = controller.confirm('quit', empty, new AbortController().signal);
  const id = controller.state.request!.id;
  assert(controller.respond(id, 'cancel'));
  assert.equal(await pending, false);
  assert(!controller.respond(id, 'confirm'));
  const next = controller.confirm('quit', empty, new AbortController().signal);
  assert(controller.respond(controller.state.request!.id, 'confirm'));
  assert.equal(await next, true);
});
test("BUG-027 desktop exit distinguishes queued and running operations from interrupted HTTP requests", () => {
  const impact = desktopExitImpact({ drafts: [], downloads: 0, updateDownloading: false,
    activity: { requests: 1, tasks: 0, executing: 1, queued: 1, background: 1, transactions: 0, contexts: 0, subscriptions: 0 } });
  assert.equal(impact.items.length, 2);
  assert.match(impact.items[0], /数据库操作完成后退出/);
  assert.match(impact.items[1], /排队操作将取消/);
  assert.match(impact.note, /操作记录/);
});

test('UX-008 pending review is retained on exit and does not imply active work',()=>{
  const impact=desktopExitImpact({...empty,activity:{...empty.activity!,pendingReview:3}});
  assert.deepEqual(impact.items,['3 项操作或任务仍待核对，重新打开后可继续处理']);
  assert.equal(impact.unknown,false);
});
