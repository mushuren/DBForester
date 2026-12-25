import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { responseFor } from '../../src/shared/confirmation.js';
import { BrowserJourney } from './browser-journey.js';
import { connectionPath, createConnection, directories, Fixtures, HttpClient, port, root, Service, terminal, until } from './harness.js';

const folder = path.join(root, 'artifacts/principal-table', String(Date.now()));
const binaries = await directories();
const fixtures = new Fixtures(path.join(folder, 'mongo'), binaries.mongo);
const service = new Service(path.join(folder, 'instance'), binaries.tools, await port());
let browser: Pick<Browser, 'newPage' | 'close'> | undefined, page: Page | undefined;
try {
  const { client, uri } = await fixtures.standalone();
  const admin = client.db('admin');
  const many = Array.from({ length: 80 }, (_, i) => ({ db: 'reports_' + String(i).padStart(2, '0'), role: 'readWrite' }));
  const long = 'reports_' + 'very_long_'.repeat(10) + 'reader';
  await admin.command({ createRole: long, roles: [], privileges: [] });
  await admin.command({ createRole: 'combined', roles: many.slice(0, 12), privileges: [] });
  async function user(name: string, roles: { db: string; role: string }[]) {
    await admin.command({ createUser: name, pwd: randomBytes(16).toString('hex'), roles });
  }
  await user('empty', []);
  await user('employee', many.slice(0, 1));
  await user('long', [{ db: 'admin', role: long }]);
  await user('many', many);
  await user('twelve', many.slice(0, 12));
  await client.db('$external').command({ createUser: 'CN=External', roles: [] });
  for (let i = 0; i < 7; i++) await user('user_' + i, many.slice(0, 1));
  await service.start();
  const http = new HttpClient(service.url), { password } = await service.setup(http);
  const cid = await createConnection(http, uri, '列表验收');
  await createConnection(http, uri, '只读验收', true);
  const base = connectionPath(cid) + '/principal-groups/plans';
  async function createGroup(name: string, description = '') {
    const group = await http.call('POST', base, { action: 'create', group: { db: 'admin', role: name + '_role' }, display_name: name, description });
    const submitted = await http.call('POST', base + '/' + group.id + '/execute', { confirmation: responseFor(group.requirement, group.requirement.expected) });
    const job = await terminal(http, cid, submitted.id, true);
    assert.equal(job.state, 'verified');
    return job.plan.group;
  }
  const { role: employeeRole } = await createGroup('employee', 'employee users.');
  const adminGroup = await createGroup('admin', '管理员账号');
  await admin.command({ createRole: 'group_reader', roles: [{ db: 'admin', role: adminGroup.role }], privileges: [] });
  const project = await createGroup('project');
  const longGroup = 'reports_'.repeat(12);
  await createGroup(longGroup, '跨部门报表数据查询与统计。'.repeat(8));
  await admin.command({ dropRole: project.role });
  await admin.command({ updateUser: 'employee', roles: [many[0], { db: 'admin', role: employeeRole }] });

  browser = service.desktop?.browser() ?? await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
  const p = page = service.desktop?.page ?? await browser.newPage({ viewport: { width: 1680, height: 1000 } });
  const ui = new BrowserJourney(browser, p, service.url, client, client, { folder, standalone: uri, replica: uri });
  const pane = p.locator('[data-workspace-page="principals"]:visible');
  const table = pane.locator('.principal-table');
  const row = (name: string) => table.getByRole('row').filter({ has: p.getByText(name, { exact: true }) });
  const roleRow = (name: string) => table.getByRole('row').filter({ has: p.locator('.principal-role-name', { hasText: name }) });
  const search = pane.getByLabel('搜索已加载结果');
  const more = row('many').locator('.principal-role-more');
  const list = p.locator('.principal-role-list:visible');
  // Popover briefly scales to zero after it mounts. Focus is transferred
  // by afterOpenChange once it is actually ready to read.
  const openedList = p.locator('.principal-role-list:focus');
  const capture = async (name: string) => {
    await p.screenshot({ path: path.join(folder, name + '.png'), fullPage: true, animations: 'disabled' });
    console.log('PASS', name);
  };
  await ui.login(p, 'acceptance-admin', password);
  await ui.nav('连接管理');
  await p.getByRole('button', { name: '列表验收', exact: true }).click();
  await ui.nav('用户与角色', 'principals');
  await row('employee').getByRole('button', { name: 'employee', exact: true }).waitFor();
  const userActions = ['查看详情', '复制 URI', '重置密码', '管理用户'];
  for (const width of service.desktop ? [1000, 1440, 1680] : [390, 1000, 1440, 1680]) {
    if (service.desktop) await service.desktop.application!.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), width);
    else await p.setViewportSize({ width, height: 900 });
    const tags = row('many').locator('.principal-role-preview .ant-tag');
    if (width <= 1000) await until(async () => await tags.count() === 1);
    if (width === 1680) await until(async () => await tags.count() === 2);
    assert([1, 2].includes(await tags.count()));
    assert.equal(await more.innerText(), '+' + (many.length - await tags.count()));
    const heights = await table.locator('tr.ant-table-row').evaluateAll((rows, expected) => rows.map((tr, index) => {
      const buttons = Array.from(tr.querySelectorAll('.principal-actions button'));
      const names = buttons.map(button => button.textContent?.trim());
      if (names.length !== expected.length || names.some((name, i) => name !== expected[i])) {
        throw new Error(`第 ${index + 1} 行操作项不符，预期为 ${expected.join('、')}，实际为 ${names.join('、')}`);
      }
      const cell = buttons[0].closest('td')!.getBoundingClientRect();
      const actions = buttons.map(button => button.getBoundingClientRect());
      if (actions.some((r, i) => !r.width || !r.height || r.top !== actions[0].top ||
        r.left < cell.left || r.right > cell.right || (i > 0 && r.left < actions[i - 1].right))) {
        throw new Error(`第 ${index + 1} 行操作按钮不可见、换行、重叠或超出操作列`);
      }
      return tr.getBoundingClientRect().height;
    }), userActions);
    assert.equal(heights.length, 10);
    assert.equal(new Set(heights).size, 1, JSON.stringify(heights));
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    console.log(width, heights[0], await more.innerText());
    await table.locator('.ant-table-content').evaluate(el => { el.scrollLeft = 0; });
    await capture('users-' + width);
    await more.click();
    await openedList.waitFor();
    await p.getByText('直接角色（80）', { exact: true }).waitFor();
    assert.equal(await list.locator('.ant-tag').count(), many.length);
    assert(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    await capture('roles-' + width);
    await p.keyboard.press('Escape');
    await list.waitFor({ state: 'hidden' });
  }
  await search.focus();
  await table.screenshot({ path: path.join(folder, 'user-table.png'), animations: 'disabled' });
  await row('empty').getByText('无直接角色').waitFor();
  await row('twelve').getByText('+10', { exact: true }).waitFor();
  const clipped = row('long').locator('.principal-role-preview .ant-typography');
  assert(await clipped.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
  await clipped.hover();
  await p.getByRole('tooltip').getByText('admin / ' + long, { exact: true }).waitFor();
  await more.focus();
  await p.keyboard.press('Enter');
  await openedList.waitFor();
  await until(async () => await list.evaluate(el => el === document.activeElement));
  await p.keyboard.press('End');
  await until(async () => await list.evaluate(el => el.scrollTop > 0));
  const visible = await row('many').innerText();
  const match = many.find(item => !visible.includes(item.db))!;
  await list.getByText(match.db + ' / readWrite', { exact: true }).waitFor();
  await search.click();
  await list.waitFor({ state: 'hidden' });
  await search.fill(match.db);
  await row('many').waitFor();
  await row('empty').waitFor({ state: 'hidden' });
  await search.clear();
  await table.locator('.ant-pagination-item-2').click();
  await row('user_6').waitFor();
  await table.locator('.ant-pagination-item-1').click();
  await row('twelve').getByRole('button', { name: '查看详情' }).click();
  const details = p.getByRole('dialog', { name: '查看详情' });
  await details.getByRole('heading', { name: '直接授权', exact: true }).waitFor();
  assert.equal(await details.locator('section').filter({ has: p.getByRole('heading', { name: '直接授权', exact: true }) }).locator('.ant-tag').count(), 12);
  await p.keyboard.press('Escape');
  await details.waitFor({ state: 'hidden' });
  await row('twelve').getByRole('button', { name: '重置密码' }).click();
  await p.getByRole('dialog', { name: '重置密码' }).getByLabel('新密码').waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  await row('twelve').getByRole('button', { name: '管理用户' }).click();
  await p.getByRole('menuitem', { name: '追加角色' }).waitFor();
  await p.keyboard.press('Escape');
  await pane.getByRole('combobox', { name: '用户查询范围' }).press('ArrowDown');
  await p.locator('.ant-select-dropdown:visible').getByText('当前连接全部用户', { exact: true }).click();
  assert(await row('CN=External').getByRole('button', { name: '复制 URI', exact: true }).isDisabled());
  assert(await row('CN=External').getByRole('button', { name: '重置密码' }).isDisabled());
  await row('employee').getByRole('button', { name: 'employee', exact: true }).click();
  const groupDetails = p.getByRole('dialog', { name: '分组详情' });
  await groupDetails.waitFor();
  await p.keyboard.press('Escape');
  await groupDetails.waitFor({ state: 'hidden' });
  await pane.getByRole('tab', { name: '数据库角色' }).click();
  await search.fill('very_long_');
  const roleName = roleRow(long).locator('.principal-role-name .ant-typography');
  assert(await roleName.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
  await search.fill('dbOwner');
  assert(await roleRow('dbOwner').getByRole('button', { name: '管理角色' }).isDisabled());
  await search.fill('combined');
  await roleRow('combined').getByText('+10', { exact: true }).click();
  await openedList.waitFor();
  assert.equal(await list.locator('.ant-tag').count(), 12);
  await capture('inherited-roles');
  await roleRow('combined').getByRole('button', { name: '管理角色' }).click();
  await p.getByRole('menuitem', { name: '追加继承角色' }).waitFor();
  await list.waitFor({ state: 'hidden' });
  await p.keyboard.press('Escape');
  await pane.getByRole('tab', { name: '用途分组' }).click();
  const groupTable = pane.getByRole('table').filter({ has: p.getByRole('columnheader', { name: '用途分组' }) });
  const employee = groupTable.getByRole('button', { name: 'employee', exact: true });
  await employee.waitFor();
  const metrics = await groupTable.evaluate(el => {
    // Measure the glyph runs, since Ant buttons can center text inside a wider box.
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('th')!);
    const header = range.getBoundingClientRect().left;
    return Array.from(el.querySelectorAll('tr.ant-table-row'), tr => {
      const cell = tr.querySelector('td')!;
      const button = cell.querySelector('button')!;
      const description = cell.querySelector('.principal-group-description');
      const [name, detail] = [button, description].map(node => {
        if (!node) return null;
        range.selectNodeContents(node);
        const css = getComputedStyle(node);
        return { offset: range.getBoundingClientRect().left - header,
          style: [css.fontSize, css.lineHeight, css.fontWeight, css.color] };
      });
      return {
        name: button.innerText, offset: name!.offset, style: name!.style,
        overflow: cell.scrollWidth > cell.clientWidth + 1, height: button.getBoundingClientRect().height,
        description: detail, gap: description && description.getBoundingClientRect().top - button.getBoundingClientRect().bottom,
      };
    });
  });
  await capture('groups');
  // All user-defined roles are listed, including those created by another client.
  assert.deepEqual(metrics.map(row => row.name).sort(), ['employee', 'admin', longGroup, long, 'combined', 'group_reader'].sort());
  assert.equal(await groupTable.getByText('project', { exact: true }).count(), 0);
  for (const m of metrics) {
    assert(Math.abs(m.offset) <= 1, JSON.stringify(m));
    assert.deepEqual(m.style, ['15px', '22px', '600', 'rgb(8, 102, 83)']);
    assert(!m.overflow);
    if (m.name === longGroup) assert(m.height > 22);
    if ([long, 'combined', 'group_reader'].includes(m.name)) assert.equal(m.description, null);
    else {
      assert(m.description && Math.abs(m.description.offset) <= 1);
      assert.deepEqual(m.description.style, ['13px', '20px', '400', 'rgb(96, 114, 107)']);
      assert.equal(m.gap, 4);
    }
  }
  await employee.hover();
  assert.equal(await employee.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
  await employee.press('Enter');
  await groupDetails.waitFor();
  await p.keyboard.press('Escape');
  await groupDetails.waitFor({ state: 'hidden' });
  const groupRow = groupTable.getByRole('row').filter({ has: p.getByRole('button', { name: 'employee', exact: true }) });
  const disabledDelete = groupRow.getByRole('group', { name: '删除空组' });
  const deleteButton = groupRow.getByRole('button', { name: '删除空组' });
  const memberHint = p.getByRole('tooltip').getByText('该分组还有 1 名成员，请先移出全部成员再删除。', { exact: true });
  assert(await deleteButton.isDisabled());
  await disabledDelete.hover();
  assert(!await memberHint.isVisible());
  await memberHint.waitFor();
  await capture('group-delete-member');
  await employee.hover();
  await memberHint.waitFor({ state: 'hidden' });
  await groupRow.getByRole('button', { name: '移出成员' }).press('Tab');
  assert(await disabledDelete.evaluate(el => el === document.activeElement));
  await memberHint.waitFor();
  await p.keyboard.press('Tab');
  await memberHint.waitFor({ state: 'hidden' });
  const referenced = groupTable.getByRole('row').filter({ has: p.getByRole('button', { name: 'admin', exact: true }) });
  await referenced.getByRole('group', { name: '删除空组' }).hover();
  await p.getByRole('tooltip').getByText('该分组仍被 1 个角色引用，请先解除引用再删除。', { exact: true }).waitFor();
  await capture('group-delete-reference');
  for (const action of ['编辑说明', '添加成员', '移出成员']) {
    await groupRow.getByRole('button', { name: action }).click();
    const editor = p.getByRole('dialog', { name: action === '编辑说明' ? '编辑本地说明' : '调整用途分组' });
    await editor.waitFor();
    await p.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
  }
  await employee.click();
  await groupDetails.getByRole('group', { name: '删除空组' }).focus();
  await memberHint.waitFor();
  await capture('group-delete-details');
  await groupDetails.getByRole('row').filter({ has: p.getByRole('cell', { name: 'employee', exact: true }) }).getByRole('button', { name: /^移\s*出$/ }).click();
  await p.getByRole('button', { name: '预览变更' }).click();
  const preview = p.getByRole('dialog', { name: '预览分组变更' });
  await preview.getByRole('button', { name: '确认移出' }).click();
  const result = p.getByRole('dialog', { name: '分组操作结果' });
  await result.getByRole('alert').filter({ hasText: '核对一致' }).waitFor();
  await result.getByRole('button', { name: '关闭' }).click();
  await result.waitFor({ state: 'hidden' });
  await until(() => deleteButton.isEnabled());
  assert.equal(await disabledDelete.count(), 0);
  await deleteButton.click();
  await p.getByRole('button', { name: '预览变更' }).click();
  await preview.getByRole('button', { name: '删除角色' }).waitFor();
  await preview.getByLabel('确认角色名称', { exact: true }).waitFor();
  assert.equal((await admin.command({ rolesInfo: employeeRole })).roles.length, 1);
  await preview.getByRole('button', { name: '关闭' }).click();
  await preview.waitFor({ state: 'hidden' });
  await ui.nav('连接管理');
  await p.getByRole('button', { name: '只读验收', exact: true }).click();
  await ui.nav('用户与角色', 'principals');
  assert(await row('many').getByRole('button', { name: '查看详情' }).isEnabled());
  assert(await row('many').getByRole('button', { name: '复制 URI', exact: true }).isEnabled());
  assert(await row('many').getByRole('button', { name: '管理用户' }).isDisabled());
  assert(await row('many').getByRole('button', { name: '重置密码' }).isDisabled());
  await pane.getByRole('tab', { name: '用途分组' }).click();
  await groupTable.getByRole('group', { name: '删除空组' }).first().hover();
  await p.getByRole('tooltip').getByText('当前连接为只读模式，无法修改分组。', { exact: true }).waitFor();
  await Promise.all(ui.responses);
  assert.deepEqual(ui.pageErrors, []);
  assert.deepEqual(ui.apiErrors, []);
  console.log('PASS 用户与角色列表交互');
} catch (error) {
  await page?.screenshot({ path: path.join(folder, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await service.close();
  await fixtures.close();
  console.log('验收记录', folder);
}
