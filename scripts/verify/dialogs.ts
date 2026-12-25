import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import type { BrowserJourney } from './browser-journey.js';

async function box(element: Locator) {
  // Ant Design may still be zooming in even after the title accepts pointer input.
  await element.evaluate(async node => {
    const panel = node.closest('.ant-modal, .ant-drawer-content-wrapper') ?? node;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(panel.getAnimations().map(animation => animation.finished));
  });
  const rect = await element.boundingBox();
  assert(rect);
  return rect;
}

async function drag(handle: Locator, dx: number, dy: number, blank = false) {
  await handle.hover();
  const rect = await box(handle);
  const x = rect.x + (blank ? rect.width - 72 : 30);
  const y = rect.y + rect.height / 2;
  await dragFrom(handle, x, y, dx, dy);
}

async function dragFrom(handle: Locator, x: number, y: number, dx: number, dy: number) {
  const mouse = handle.page().mouse;
  await mouse.move(x, y);
  await mouse.down();
  try {
    await mouse.move(x + dx, y + dy, { steps: 5 });
  } finally {
    await mouse.up();
  }
}

async function expectOffset(element: Locator, start: { x: number; y: number }, dx: number, dy: number) {
  const actual = await box(element);
  assert(Math.abs(actual.x - start.x - dx) < 1 && Math.abs(actual.y - start.y - dy) < 1,
    JSON.stringify({ start, dx, dy, actual }));
}

// Start in the padding itself, including a diagonal path across the title text.
async function verifyHeaderEdges(dialog: Locator, title: Locator, body: Locator) {
  const origin = await box(dialog);
  const header = await box(title);
  const middle = header.y + header.height / 2;
  const gap = (header.y + header.height + (await box(body)).y) / 2;
  const points = [
    [header.x + 12, (origin.y + header.y) / 2],
    [origin.x + 5, middle],
    [origin.x + origin.width - 5, middle],
    [header.x + 20, gap],
  ];
  await verifyDragPoints(dialog, points);
}

async function verifyDragPoints(dialog: Locator, points: number[][]) {
  const origin = await box(dialog);
  for (const [index, [x, y]] of points.entries()) {
    const back = index % 2 === 1;
    if (back) await dragFrom(dialog, x + 48, y + 28, -48, -28);
    else await dragFrom(dialog, x, y, 48, 28);
    await expectOffset(dialog, origin, back ? 0 : 48, back ? 0 : 28);
  }
}

async function verifyTouchNearClose(dialog: Locator) {
  const start = await box(dialog);
  const close = await box(dialog.locator('.ant-modal-close'));
  const x = start.x + start.width - 5, y = close.y + close.height / 2;
  assert(x > close.x + close.width);
  const session = await dialog.page().context().newCDPSession(dialog.page());
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const step of [1, 2, 3]) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: x - 12 * step, y: y + 8 * step }],
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expectOffset(dialog, start, -36, 24);
  } finally {
    await session.detach();
  }
}

async function verifyAbout(ui: BrowserJourney) {
  const p = ui.page;
  await p.locator('.sidebar-bottom').getByRole('menuitem', { name: '设置' }).click();
  const about = p.getByRole('dialog', { name: '关于 DBForester' });
  await about.locator('.app-about-commit').waitFor();
  await about.evaluate(node => {
    node.addEventListener('dragstart', () => { node.dataset.nativeDrag = 'true'; }, { once: true });
  });
  const origin = await box(about);
  const title = await box(about.locator('.app-about-title'));
  const description = await box(about.locator('.app-about-description'));
  const version = await box(about.locator('.app-about-version'));
  const divider = await box(about.locator('.app-about-technical'));
  const label = await box(about.locator('dt').first());
  await verifyDragPoints(about, [
    [title.x + 60, origin.y + 8],
    [title.x + 10, title.y + 15],
    [description.x + 8, description.y + 10],
    [description.x + 8, version.y - 6],
    [version.x + 8, version.y + 12],
    [origin.x + 6, version.y + 10],
    [version.x + 12, divider.y - 5],
    [label.x + 8, label.y + 8],
  ]);
  assert.equal(await p.evaluate(() => window.getSelection()?.toString()), '');
  assert.equal(await about.getAttribute('data-native-drag'), null);

  // Actual values must still support selecting text without shifting the panel.
  const value = about.locator('dd').first();
  const rect = await box(value);
  await dragFrom(about, rect.x + 1, rect.y + rect.height / 2, 50, 0);
  const text = await p.evaluate(() => window.getSelection()?.toString());
  assert(text && (await value.innerText()).includes(text));
  await expectOffset(about, origin, 0, 0);
  await about.getByRole('button', { name: /^关\s*闭$/ }).click();
  await about.waitFor({ state: 'hidden' });
}

export async function verifyDialogs(ui: BrowserJourney) {
  const p = ui.page;
  const dialog = (name: string) => p.getByRole('dialog', { name, exact: true });
  const close = async (target: Locator) => {
    await p.keyboard.press('Escape');
    await target.waitFor({ state: 'hidden' });
  };

  await verifyAbout(ui);
  await ui.nav('连接管理');
  const create = p.getByRole('button', { name: /新建连接/ });
  await create.click();
  const form = dialog('新建 MongoDB 连接');
  const title = form.locator('.ant-modal-header');
  const input = form.getByLabel('连接名称', { exact: true });
  await input.fill('订单归档示例');
  await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 4));
  await title.hover();
  assert.deepEqual(await title.evaluate(el => {
    const style = getComputedStyle(el.querySelector('.ant-modal-title')!);
    return [style.fontSize, style.fontWeight, style.lineHeight, getComputedStyle(el).marginBottom];
  }), ['16px', '600', '24px', '8px']);
  const before = await box(form);
  await verifyHeaderEdges(form, title, form.locator('.ant-modal-body'));
  await drag(title, 4, 0);
  await expectOffset(form, before, 0, 0);
  await drag(title, 80, 50);
  await expectOffset(form, before, 80, 50);
  await drag(title, -40, -20, true);
  await expectOffset(form, before, 40, 30);
  assert(await input.evaluate(el => document.activeElement === el));
  await p.keyboard.insertText('报表');
  assert.equal(await input.inputValue(), '订单报表示例');
  await drag(title, -2000, -2000);
  const corner = await box(form);
  const area = await box(p.locator('.app-dialog-wrap:visible'));
  assert(Math.abs(corner.x - area.x - 8) < 1 && Math.abs(corner.y - area.y - 8) < 1);
  await close(form);
  await create.click();
  await title.hover();
  await expectOffset(form, before, 0, 0);
  await verifyTouchNearClose(form);
  await form.locator('.ant-modal-close').click();
  await form.waitFor({ state: 'hidden' });

  const row = p.getByRole('row').filter({ hasText: ui.connectionName });
  await row.getByRole('button', { name: '编辑连接' }).click();
  const parent = dialog('编辑连接');
  await parent.getByRole('switch', { name: '只读保护' }).click();
  const parentBox = await box(parent);
  await parent.getByRole('button', { name: '仅保存' }).click();
  const confirm = dialog('保存连接');
  const heading = confirm.locator('.ant-modal-confirm-title');
  await heading.hover();
  const origin = await box(confirm);
  await verifyHeaderEdges(confirm, heading, confirm.locator('.ant-modal-confirm-content'));
  const icon = await box(confirm.locator('.ant-modal-confirm-body > .anticon'));
  await dragFrom(confirm, icon.x + icon.width / 2, icon.y + icon.height / 2, 36, 20);
  await expectOffset(confirm, origin, 36, 20);
  await drag(heading, 24, 20);
  await expectOffset(confirm, origin, 60, 40);
  await expectOffset(parent, parentBox, 0, 0);
  await confirm.getByRole('button', { name: /取\s*消/ }).click();
  await confirm.waitFor({ state: 'hidden' });
  await close(parent);

  await ui.nav('官方工具与任务', 'tools');
  await p.getByRole('button', { name: /新建任务/ }).click();
  const drawer = dialog('新建任务');
  const header = drawer.locator('.ant-drawer-title');
  await header.hover();
  const footer = drawer.locator('.ant-drawer-footer');
  assert.equal(await footer.evaluate(el => getComputedStyle(el).padding), '8px 24px');
  const fixed = await box(drawer);
  await drag(header, -80, 50);
  await expectOffset(drawer, fixed, 0, 0);
  await drawer.getByRole('button', { name: '查找文件' }).click();
  const picker = p.getByRole('dialog', { name: /选择当前连接已有/ });
  const pickerTitle = picker.locator('.ant-modal-header');
  await pickerTitle.hover();
  const picked = await box(picker);
  await drag(pickerTitle, -60, 40);
  await expectOffset(picker, picked, -60, 40);
  await expectOffset(drawer, fixed, 0, 0);
  await close(picker);
  await drawer.locator('.ant-drawer-close').click();
  await drawer.waitFor({ state: 'hidden' });
}

export async function verifyShortConfirm(dialog: Locator) {
  const page = dialog.page();
  const original = page.viewportSize();
  if (!original) return;
  try {
    await page.setViewportSize({ width: 600, height: 512 });
    const body = dialog.locator('.ant-modal-confirm-content');
    const footer = dialog.locator('.ant-modal-confirm-btns');
    const before = await box(footer);
    const rect = await box(body);
    assert.equal(before.y - rect.y - rect.height, 12);
    assert(before.y + before.height <= 512);
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert(await body.evaluate(el => el.scrollTop > 0));
    await expectOffset(footer, before, 0, 0);
  } finally {
    await page.setViewportSize(original);
  }
}
