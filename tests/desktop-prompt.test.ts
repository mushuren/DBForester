import test from 'node:test';
import assert from 'node:assert/strict';
import { promptBounds, trayBounds } from '../src/desktop/prompt-bounds.js';
import { closeQuestion } from '../src/desktop/window-close.js';
import { validChoice, type DesktopPrompt } from '../src/shared/desktop-prompt.js';

test('center only on first show and preserve the dragged origin across a height change', () => {
  const parent = { x: 100, y: 60, width: 1000, height: 700 };
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(promptBounds(area, parent, 200), { x: 340, y: 310, width: 520, height: 200 });
  const left = { x: -1280, y: -200, width: 1280, height: 850 };
  const moved = { x: -841, y: -38, width: 520, height: 200 };
  assert.deepEqual(promptBounds(left, parent, 318.25, moved), { ...moved, height: 319 });
  assert.deepEqual(promptBounds(left, parent, 1200, moved), { ...moved, height: 810, y: -160 });
  assert.deepEqual(promptBounds(area, parent, 320, moved), { x: 0, y: 0, width: 520, height: 320 });
});

test('fully visible prompts can straddle monitors but never fall into a gap or a taskbar', () => {
  const left = { x: -1920, y: 0, width: 1920, height: 1040 };
  const right = { ...left, x: 0 };
  const moved = { x: -140, y: 70, width: 520, height: 190 };
  assert.deepEqual(promptBounds(right, right, 236, moved, [left, right]), { ...moved, height: 236 });
  assert.equal(promptBounds(right, right, 236, moved, [{ ...left, width: 1880 }, right]).x, 0);
  assert.equal(promptBounds(right, right, 236, moved, [{ ...left, height: 300 }, right]).x, 0);
  const above = { ...right, y: -1040 };
  const vertical = { ...moved, x: 25, y: -100 };
  assert.deepEqual(promptBounds(right, right, 190, vertical, [above, right]), vertical);
});

test('tray menus open near the cursor within the work area on all four taskbar edges', () => {
  const work = { x: -1880, y: 40, width: 1840, height: 1000 };
  const size = { width: 202, height: 120 };
  for (const x of [-1919, -1879, -900, -41, -1]) for (const y of [0, 41, 500, 1039, 1079]) {
    const menu = trayBounds(work, { x, y }, size);
    assert(menu.x >= work.x && menu.x + menu.width <= work.x + work.width);
    assert(menu.y >= work.y && menu.y + menu.height <= work.y + work.height);
    const nearestX = Math.min(Math.max(x, work.x), work.x + work.width);
    const nearestY = Math.min(Math.max(y, work.y), work.y + work.height);
    assert(menu.x === nearestX || menu.x + menu.width === nearestX);
    assert(menu.y === nearestY || menu.y + menu.height === nearestY);
  }
});

test('only accept the offered close choices and known draft IDs', () => {
  const close = (tray: boolean): DesktopPrompt => ({ kind: 'close', question: closeQuestion(tray) });
  assert(validChoice(close(true), { action: 'tray', remember: true }));
  assert(!validChoice(close(false), { action: 'tray', remember: true }));
  assert(!validChoice(close(false), { action: 'confirm', remember: 1 }));
  assert(validChoice(close(false), { action: 'confirm', remember: false }));
  const prompt: DesktopPrompt = { kind: 'exit', request: {
    id: 'request', phase: 'confirm', intent: 'quit',
    snapshot: { activity: null, downloads: 0, updateDownloading: false, drafts: [
      { id: 'current', page: 'connections', pageLabel: '连接', label: '新建连接', status: 'pending' },
    ] },
  } };
  assert(validChoice(prompt, { action: 'review', draftId: 'current' }));
  for (const value of [undefined, {}, 'confirm', { action: 'review', draftId: 'expired' }, { action: 'tray' }]) {
    assert(!validChoice(prompt, value));
  }
});
