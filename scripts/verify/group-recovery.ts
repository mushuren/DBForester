import { responseFor } from '../../src/shared/confirmation.js';
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { BSON, Long, type Document } from "mongodb";
import { chromium, type Browser, type Page } from "playwright";
import { directories, Fixtures, Service, HttpClient, execute, createConnection, connectionPath, terminal, port, root } from "./harness.js";
import { createAccount, randomPassword } from "./permission-fixtures.js";
import { BrowserJourney } from "./browser-journey.js";
import { verifyGroupChoices } from "./group-choices.js";

const directory = path.join(root, "artifacts/group-recovery", new Date().toISOString().replace(/[:.]/g, "-") + (process.env.DESKTOP_EXECUTABLE ? "-desktop" : "-web"));
await fs.mkdir(directory, { recursive: true });
const binaries = await directories();
const fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo);
const service = new Service(path.join(directory, "instance"), binaries.tools, await port());
const records: { name: string; status: string; error?: string }[] = [];
const expectedApiErrors: { path: string; status: number; code: string }[] = [];
let browser: Pick<Browser, "newPage" | "close"> | undefined, page: Page | undefined, journey: BrowserJourney | undefined;
const check = async (name: string, action: () => Promise<void>) => {
  try { await action(); records.push({ name, status: "passed" }); console.log("PASS " + name); }
  catch (error) { records.push({ name, status: "failed", error: error instanceof Error ? error.message : String(error) }); throw error; }
};
const canonical = (value: Document) => {
  const result = BSON.EJSON.serialize(value, { relaxed: false });
  // MongoDB does not guarantee the order of authorization sets. Custom data stays untouched.
  for (const field of ["roles", "inheritedRoles", "privileges", "inheritedPrivileges", "authenticationRestrictions", "inheritedAuthenticationRestrictions"])
    if (Array.isArray(result[field])) result[field] = result[field].map((row: Document) =>
      row.actions ? { ...row, actions: [...row.actions].sort() } : row,
    ).sort((a: Document, b: Document) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return result;
};

try {
  const mongo = await fixtures.standalone();
  await service.start();
  const http = new HttpClient(service.url);
  let credentials = await service.setup(http);
  const name = "office";
  let cid = await createConnection(http, mongo.uri, name);
  const group = async (body: Document, connection = cid) => {
    const base = connectionPath(connection) + "/principal-groups";
    const plan = await http.call("POST", base + "/plans", body);
    const submitted = await http.call("POST", base + "/plans/" + plan.id + "/execute", { confirmation:responseFor(plan.requirement,plan.requirement.expected) });
    const job = await terminal(http, connection, submitted.id, true);
    assert.equal(job.state, "verified", JSON.stringify(job));
    return job;
  };
  const base = (id = cid) => connectionPath(id) + "/principal-groups";
  const catalog = async (db = "admin", id = cid): Promise<Document[]> => {
    const result = await http.call("GET", base(id) + (db === "admin" ? "" : "?role_db=" + encodeURIComponent(db)));
    assert.equal(result.role_db, db);
    return result.groups;
  };
  const meta = mongo.client.db("admin");
  const nativeUser = async (user: string, db = "admin") =>
    (await mongo.client.db(db).command({ usersInfo: user, showPrivileges: true })).users[0];
  const nativeRole = async (role: string, db = "admin") =>
    (await mongo.client.db(db).command({ rolesInfo: role, showPrivileges: true, showAuthenticationRestrictions: true })).roles[0];
  const oldId = "00112233-4455-4677-8899-aabbccddeeff";
  const old = { db: "admin", role: "dbForester_group_" + oldId.replaceAll("-", "") };
  const direct = { db: "admin", role: "research_reader" };
  const empty = { db: "admin", role: "paper_approval" };
  const customData = { note: "保留独立资料", precise: Long.fromString("9007199254740993"),
    dbForester: { groupIds: [oldId], extra: "保留扩展字段" } };
  // Simulate an older installation and a role created outside this instance.
  await meta.command({ createRole: old.role, roles: [], privileges: [
    { resource: { db: "recovery", collection: "" }, actions: ["update", "find"] },
  ], authenticationRestrictions: [{ clientSource: ["127.0.0.1"] }] });
  await meta.command({ createRole: direct.role, roles: [{ db: "recovery", role: "read" }], privileges: [] });
  await group({ action: "create", group: empty, display_name: "本机审核组", description: "仅本地可见" });
  for (const [user, target] of [["recovery-alice", old], ["recovery-bob", direct]] as const)
    await meta.command({ createUser: user, pwd: randomPassword(), roles: [{ db: "admin", role: "dbOwner" }, target], customData });
  const beforeUser = canonical(await nativeUser("recovery-alice")), beforeRole = canonical(await nativeRole(old.role));
  await check("重置后从所有自定义角色恢复直接成员，忽略旧资料且刷新不改写远端", async () => {
    const challenge = await http.call("GET", "/api/auth/reset-challenge");
    await http.call("POST", "/api/auth/reset", { challenge: challenge.challenge, confirmation: "RESET DBForester" });
    credentials = await service.setup(http);
    cid = await createConnection(http, mongo.uri, name);
    const groups = await catalog();
    assert.deepEqual(groups.map(g => g.role).sort(), [old.role, direct.role, empty.role].sort());
    assert(groups.every(row => !row.display_name && !row.description && row.db === "admin"));
    assert.deepEqual(groups.find(g => g.role === old.role)!.members, [{ database: "admin", user: "recovery-alice" }]);
    assert.deepEqual(groups.find(g => g.role === direct.role)!.members, [{ database: "admin", user: "recovery-bob" }]);
    assert.deepEqual(await catalog(), groups);
    assert.deepEqual(canonical(await nativeUser("recovery-alice")), beforeUser);
    assert.deepEqual(canonical(await nativeRole(old.role)), beforeRole);
  });
  const admin = { db: "admin", role: "paper_readers" };
  const previewGroup = (body: Document, id = cid, status = 200) => http.call("POST", base(id) + "/plans", body, status);
  await group({ action: "create", group: admin, display_name: "论文阅读组",
    privileges: [{ resource: { db: "recovery", collection: "" }, actions: ["find"] }] });
  await group({ action: "members", add: [admin], targets: [{ database: "admin", user: "recovery-alice" }] });
  const updatedUser = canonical(await nativeUser("recovery-alice"));
  await check("同一原生角色在两个连接的本地说明独立，角色页删除后不沿用旧说明", async () => {
    const second = await createConnection(http, mongo.uri, "第二恢复连接");
    const found = async (connection = cid) => (await catalog("admin", connection)).find(g => g.role === empty.role);
    await group({ action: "update", group: empty, display_name: "第一连接目录" });
    await group({ action: "update", group: empty, display_name: "第二连接目录" }, second);
    assert.equal((await found())!.display_name, "第一连接目录");
    assert.equal((await found(second))!.display_name, "第二连接目录");
    await execute(http, cid, empty.db, { dropRole: empty.role });
    assert.equal(await found(), undefined);
    assert.equal(await found(second), undefined);
    await execute(http, cid, empty.db, { createRole: empty.role, roles: [], privileges: [] });
    assert.equal((await found())!.display_name, "");
  });
  const paper = { db: "recovery", role: admin.role };
  await check("跨库同名角色、外库账号及通过 admin 继承的角色分别核对", async () => {
    const holder = { db: "admin", role: "paper_supervisor" };
    await group({ action: "create", group: paper, roles: [{ db: paper.db, role: "read" }], display_name: "文献库阅读组" });
    assert.equal((await previewGroup({ action: "create", group: paper }, cid, 409)).error.code, "GROUP_DUPLICATE");
    const { privileges, roles } = await nativeRole(paper.role, paper.db);
    assert.deepEqual(privileges, []);
    assert.deepEqual(roles, [{ db: paper.db, role: "read" }]);
    await meta.command({ createRole: holder.role, roles: [paper], privileges: [] });
    await mongo.client.db("external_accounts").command({ createUser: "recovery-bob", roles: [holder], pwd: randomPassword() });
    const [listed] = await catalog(paper.db);
    assert.equal(listed.display_name, "文献库阅读组");
    assert.deepEqual(listed.references, [holder]);
    assert.equal(listed.member_count, 0);
    assert(listed.effective_privileges.some((p: Document) => p.actions.includes("find")));
    const indirect = await nativeUser("recovery-bob", "external_accounts");
    assert(indirect.inheritedRoles.some((r: Document) => r.db === paper.db && r.role === paper.role));
    assert.equal((await previewGroup({ action: "delete", group: paper }, cid, 409)).error.code, "GROUP_REFERENCED");
    for (const command of [{ dropRole: paper.role }, { dropAllRolesFromDatabase: 1 }])
      assert.equal((await execute(http, cid, paper.db, command, {}, 409)).error.code, "GROUP_REFERENCED");
    await meta.command({ revokeRolesFromRole: holder.role, roles: [paper] });
    const pending = await previewGroup({ action: "delete", group: paper });
    const target = { database: "external_accounts", user: "recovery-bob" };
    await group({ action: "members", add: [paper], targets: [target] });
    const current = (await catalog(paper.db))[0];
    assert.deepEqual(current.members, [target]);
    assert.deepEqual(current.references, []);
    const refused = await http.call("POST", base() + "/plans/" + pending.id + "/execute",
      { confirmation: responseFor(pending.requirement, paper.role) }, 409);
    assert.equal(refused.error.code, "GROUP_REFERENCED");
    assert.equal((await execute(http, cid, paper.db, { dropRole: paper.role }, {}, 409)).error.code, "GROUP_REFERENCED");
    const switchGroup = await group({ action: "members", remove: [paper], add: [admin], targets: [target] });
    assert.equal(switchGroup.items[0].steps[0].name, "updateUser");
    assert.deepEqual(canonical(await nativeUser(target.user, target.database)).roles, canonical({ roles: [admin, holder] }).roles);
    assert.deepEqual(canonical(await nativeUser(target.user)).roles, canonical({ roles: [direct, { db: "admin", role: "dbOwner" }] }).roles);
    await group({ action: "members", remove: [admin], targets: [target] });
    assert.deepEqual((await nativeUser(target.user, target.database)).roles, [holder]);
    assert.deepEqual((await catalog()).find(g => g.role === admin.role)!.members, [{ database: "admin", user: "recovery-alice" }]);
  });
  await check("仅库内授权可增减直接成员，无需修改资料，无法核对全部引用时阻止删除", async () => {
    const local = mongo.client.db(paper.db);
    await local.command({ createUser: "researcher", pwd: randomPassword(), roles: [], customData });
    await meta.command({ createRole: "limited_groups", roles: [], privileges: [
      { resource: { db: paper.db, collection: "" }, actions: ["viewRole", "viewUser", "grantRole", "revokeRole", "dropRole"] },
    ] });
    const raw = await createAccount(mongo.client, mongo.uri, "limited-manager", [{ db: "admin", role: "limited_groups" }]);
    const localId = await createConnection(http, raw, "仅文献库");
    const [listed] = await catalog(paper.db, localId);
    assert.equal(listed.member_count, null);
    assert.equal(listed.references_complete, false);
    assert.equal((await previewGroup({ action: "delete", group: paper }, localId, 409)).error.code, "GROUP_INVENTORY");
    const targets = [{ database: paper.db, user: "researcher" }];
    await group({ action: "members", add: [paper], targets }, localId);
    assert.deepEqual((await nativeUser("researcher", paper.db)).roles, [paper]);
    await group({ action: "members", remove: [paper], targets }, localId);
    const researcher = await nativeUser("researcher", paper.db);
    assert.deepEqual(researcher.roles, []);
    assert.deepEqual(researcher.customData, customData);
    assert.equal((await catalog(paper.db))[0].member_count, 0);
    assert.equal((await execute(http, cid, paper.db, { dropAllRolesFromDatabase: 1 }, {}, 409)).error.code, "GROUP_REFERENCED");
    await execute(http, cid, paper.db, { dropRole: paper.role });
    assert.equal(await nativeRole(paper.role, paper.db), undefined);
    const builtin = { db: paper.db, role: "read" };
    await meta.command({ createUser: "builtin-only", pwd: randomPassword(), roles: [builtin] });
    assert.equal((await execute(http, cid, paper.db, { dropAllRolesFromDatabase: 1 }, {}, 409)).error.code, "GROUP_REFERENCED");
    assert.deepEqual((await nativeUser("builtin-only")).roles, [builtin]);
    assert.deepEqual((await nativeRole(direct.role)).roles, [builtin]);
    const unused = { db: "unreferenced", role: paper.role };
    await group({ action: "create", group: unused, display_name: "独立空组" });
    await execute(http, cid, unused.db, { dropAllRolesFromDatabase: 1 });
    assert.equal(await nativeRole(unused.role, unused.db), undefined);
    assert.equal((await nativeRole(admin.role)).role, admin.role);
  });
  const username = 'admin_literature', longName = '账号核验_' + 'Literature_中文_'.repeat(7);
  for (const user of [username, longName])
    await mongo.client.db('admin').command({createUser:user,pwd:randomPassword(),roles:user === username ? [admin] : []});
  if (service.desktop) { browser = service.desktop.browser(); page = service.desktop.page!; }
  else { browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined, headless: true }); page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); }
  const p = page;
  journey = new BrowserJourney(browser, p, service.url, mongo.client, mongo.client, { folder: directory, standalone: mongo.uri, replica: mongo.uri });
  const ui = journey;
  const pane = p.locator('[data-workspace-page="principals"]:not([hidden])');
  const row = (label: string) => pane.getByRole("row").filter({ has: p.getByRole("button", { name: label, exact: true }) });
  const complete = async (title: string, button = "确认移出", message = "核对一致") => {
    const dialog = p.getByRole("dialog", { name: title, exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.locator('.confirm-target').count(), 0);
    await dialog.getByRole("button", { name: button, exact: true }).click();
    const result = p.getByRole("dialog", { name: "分组操作结果", exact: true });
    await result.getByRole("alert").filter({ hasText: message }).waitFor();
    await result.getByRole("button", { name: "关闭", exact: true }).click();
    await result.waitFor({ state: "hidden" });
  };
  await p.goto(service.url);
  await check('整体重置拒绝一次填入，逐字输入后回车不提交，取消后清空',async()=>{
    await p.getByTestId('reset-open').click();
    const input=p.getByTestId('reset-confirmation'), submit=p.getByTestId('reset-submit');
    const fixed='RESET DBForester';
    await input.fill(fixed);
    assert(await submit.isDisabled());
    await input.pressSequentially(fixed);
    assert(await submit.isEnabled());
    await input.press('Enter');
    await p.getByTestId('reset-cancel').click();
    await p.getByTestId('reset-dialog').waitFor({state:'hidden'});
    await p.getByTestId('reset-open').click();
    assert.equal(await input.inputValue(),'');
    await p.getByTestId('reset-cancel').click();
    await p.getByTestId('reset-dialog').waitFor({state:'hidden'});
  });
  const saveNote = async () => {
    await p.getByRole("button", { name: "保存本地说明", exact: true }).click();
    const result = p.getByRole("dialog", { name: "分组操作结果", exact: true });
    await result.getByRole("alert").filter({ hasText: "本地说明已保存" }).waitFor();
    await result.getByRole("button", { name: "关闭", exact: true }).click();
    await result.waitFor({ state: "hidden" });
  };
  await check("原生角色按库发现，用户筛选只依据直接授权，本地说明不改变远端角色", async () => {
    await ui.login(p, "acceptance-admin", credentials.password);
    await ui.nav("连接管理");
    await p.getByRole("button", { name, exact: true }).click();
    await ui.nav("用户与角色", "principals");
    await pane.getByRole("combobox", { name: "用途分组筛选", exact: true }).press("ArrowDown");
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option-content').filter({ hasText: old.role }).click();
    await pane.getByRole("cell", { name: "recovery-alice", exact: true }).waitFor();
    assert.equal(await pane.getByRole("cell", { name: "recovery-bob", exact: true }).count(), 0);
    await pane.getByRole("button", { name: old.role, exact: true }).click();
    const details = p.getByRole("dialog", { name: "分组详情", exact: true });
    await details.getByText("admin / " + old.role, { exact: true }).waitFor();
    await details.getByText("recovery-alice", { exact: true }).waitFor();
    await p.screenshot({ path: path.join(directory, "01-discovered.png"), animations: "disabled" });
    await details.getByRole("button", { name: "编辑说明", exact: true }).click();
    await p.getByRole("textbox", { name: "分组显示名称", exact: true }).fill("本地阅读组");
    await saveNote();
    assert.deepEqual(canonical(await nativeUser("recovery-alice")), updatedUser);
    await pane.getByRole("tab", { name: "数据库用户", exact: true }).click();
    await pane.getByRole("cell", { name: "recovery-alice", exact: true }).waitFor();
    await pane.getByRole("button", { name: "本地阅读组", exact: true }).waitFor();
    await pane.getByRole("tab", { name: "用途分组", exact: true }).click();
    await row("本地阅读组").getByRole("button", { name: "编辑说明", exact: true }).click();
    await p.getByRole("textbox", { name: "分组显示名称", exact: true }).fill("科研阅读组");
    await saveNote();
    await row("科研阅读组").waitFor();
    assert.deepEqual(canonical(await nativeRole(old.role)), beforeRole);
    assert.deepEqual(canonical(await nativeUser("recovery-alice")), updatedUser);
    await p.locator(".group-drawer:visible").first().waitFor({ state: "hidden" });
    await p.screenshot({ path: path.join(directory, "02-local-details.png"), animations: "disabled" });
  });
  await check("界面跨库创建同名角色并核对所选库，执行前出现新成员时停止删除", async () => {
    await pane.getByRole("button", { name: "创建分组", exact: true }).click();
    const editor = p.getByRole("dialog", { name: "创建用途分组", exact: true });
    const db = editor.getByRole("combobox", { name: "分组角色所属数据库", exact: true });
    await db.fill(paper.db);
    await db.press("Tab");
    await editor.getByRole("textbox", { name: "角色名称", exact: true }).fill(paper.role);
    await editor.getByRole("textbox", { name: "分组显示名称", exact: true }).fill("本库阅读");
    await editor.getByRole("textbox", { name: "分组用途说明", exact: true }).fill("仅允许读取本库文献");
    await editor.getByRole("combobox", { name: "选择角色", exact: true }).fill("read");
    await p.locator(".ant-select-dropdown:visible .ant-select-item-option-content")
      .filter({ hasText: /^recovery \/ read(?: · |$)/ }).click();
    await editor.getByRole("button", { name: "添加角色", exact: true }).click();
    await editor.getByText("recovery / read", { exact: true }).waitFor();
    await p.screenshot({ path: path.join(directory, "create-role.png"), animations: "disabled" });
    await editor.getByRole("button", { name: "预览变更", exact: true }).click();
    await complete("确认创建分组", "确认创建分组", "分组已创建");
    await row("本库阅读").waitFor();
    assert.equal(await row("论文阅读组").count(), 0);
    const created = await nativeRole(paper.role, paper.db);
    assert.equal(created.role, paper.role);
    assert.deepEqual(created.roles, [{ db: paper.db, role: "read" }]);
    assert.deepEqual(created.privileges, []);
    assert.equal((await catalog(paper.db))[0].description, "仅允许读取本库文献");
    await row("本库阅读").getByRole("button", { name: "删除空组", exact: true }).click();
    await p.getByRole("button", { name: "预览变更", exact: true }).click();
    const preview = p.getByRole("dialog", { name: "预览分组变更", exact: true });
    await preview.getByRole("textbox", { name: "确认角色名称", exact: true }).fill(paper.role);
    await meta.command({ createUser: "recovery-stale", pwd: randomPassword(), roles: [paper] });
    const [response] = await Promise.all([
      p.waitForResponse(r => r.url().includes("/principal-groups/plans/") && r.url().endsWith("/execute")),
      preview.getByRole("button", { name: "删除角色", exact: true }).click(),
    ]);
    assert.equal(response.status(), 409);
    assert.equal((await response.json()).error.code, "GROUP_REFERENCED");
    expectedApiErrors.push({ path: new URL(response.url()).pathname, status: 409, code: "GROUP_REFERENCED" });
    const failed = p.getByRole("dialog", { name: "删除空分组", exact: true });
    await failed.getByRole("alert").filter({ hasText: "角色仍被引用" }).waitFor();
    await p.screenshot({ path: path.join(directory, "concurrent-grant.png"), animations: "disabled" });
    await failed.getByRole("button", { name: "关闭", exact: true }).click();
    await failed.waitFor({ state: "hidden" });
    assert.deepEqual((await nativeUser("recovery-stale")).roles, [paper]);
    await meta.command({ dropUser: "recovery-stale" });
    await group({ action: "delete", group: paper });
    assert.equal(await nativeRole(paper.role, paper.db), undefined);
    assert.equal((await nativeRole(admin.role)).role, admin.role);
    const picker = pane.getByRole("combobox", { name: "分组所属库", exact: true });
    await picker.fill("admin");
    await picker.press("Tab");
    await row("论文阅读组").waitFor();
  });
  const removeAndDelete = async (label: string, role: string, user: string) => {
    await row(label).getByRole("button", { name: label, exact: true }).click();
    const details = p.getByRole("dialog", { name: "分组详情", exact: true });
    await details.getByRole("row").filter({ hasText: user }).getByRole("button", { name: /^移\s*出$/ }).click();
    await p.getByRole("button", { name: "预览变更", exact: true }).click();
    const preview = p.getByRole("dialog", { name: "预览分组变更", exact: true });
    await preview.getByText("admin / " + role, { exact: true }).first().waitFor();
    await p.screenshot({ path: path.join(directory, "remove-" + user + ".png"), animations: "disabled" });
    await complete("预览分组变更");
    await row(label).getByRole("button", { name: "删除空组", exact: true }).click();
    await p.getByRole("button", { name: "预览变更", exact: true }).click();
    const input = preview.getByRole("textbox", { name: "确认角色名称" });
    const remove = preview.getByRole("button", { name: "删除角色", exact: true });
    assert(await remove.isDisabled());
    if (label !== role) {
      await input.fill(label);
      assert(await remove.isDisabled());
    }
    await input.fill(role);
    await remove.click();
    const result = p.getByRole("dialog", { name: "分组操作结果", exact: true });
    await result.getByRole("alert").filter({ hasText: "核对一致" }).waitFor();
    await result.getByRole("button", { name: "关闭", exact: true }).click();
    await result.waitFor({ state: "hidden" });
    await row(label).waitFor({ state: "hidden" });
  };
  await check("移出外部创建的角色后，仅删除明确确认的空角色", async () => {
    await removeAndDelete(direct.role, direct.role, "recovery-bob");
    const user = await nativeUser("recovery-bob");
    assert.deepEqual(user.roles, [{ db: "admin", role: "dbOwner" }]);
    assert.deepEqual(user.customData, customData);
    assert.equal(await nativeRole(direct.role), undefined);
  });
  await check("移出带编号的历史角色，保留其他授权和所有 BSON 自定义资料", async () => {
    await removeAndDelete("科研阅读组", old.role, "recovery-alice");
    const user = await nativeUser("recovery-alice");
    assert.deepEqual(user.customData, customData);
    assert.equal(user.customData.precise.toString(), "9007199254740993");
    assert(user.roles.some((role: Document) => role.db === "admin" && role.role === "dbOwner"));
    assert(user.roles.some((role: Document) => role.role === admin.role));
    assert(!user.roles.some((role: Document) => role.role === old.role));
    assert(!user.inheritedPrivileges.some((p: Document) => p.resource.db === "recovery" && p.actions.includes("update")));
    assert.equal(await nativeRole(old.role), undefined);
    await pane.getByRole("tab", { name: "数据库用户", exact: true }).click();
    await pane.locator('.ant-select-selection-item[title="全部用途分组"]').waitFor();
    await pane.getByRole("cell", { name: "recovery-alice", exact: true }).waitFor();
    await p.screenshot({ path: path.join(directory, "03-native-users.png"), animations: "disabled" });
  });
  await verifyGroupChoices(p, mongo.client, directory, check, complete, async connection => {
    await ui.nav("连接管理");
    await p.getByRole("button", { name: connection, exact: true }).click();
    await ui.nav("用户与角色", "principals");
  });
  const openDeletion = async (user: string) => {
    await pane.getByRole('row').filter({has:p.getByRole('cell',{name:user,exact:true})})
      .getByRole('button',{name:'管理用户'}).click();
    await p.getByRole('menuitem',{name:'删除用户',exact:true}).click();
    await p.getByRole('dialog',{name:'删除用户',exact:true}).getByRole('button',{name:'预览变更'}).click();
    const preview = p.getByRole('dialog',{name:'预览变更',exact:true});
    assert.equal(await preview.locator('.confirm-token').textContent(), user);
    return {preview, input:preview.getByRole('textbox',{name:'确认用户名'}), submit:preview.getByRole('button',{name:'删除账号'})};
  };
  await check('删除账号核验用户名，返回清空、不接受连接名称、回车不提交、连续点击仅写一次',async()=>{
    const {preview,input,submit}=await openDeletion(username);
    await preview.getByText("admin / " + admin.role, { exact: true }).first().waitFor();
    let writes=0;
    p.on('request',r=>{if(r.url().endsWith('/execute') && r.postDataJSON()?.command?.dropUser===username)writes++;});
    assert(await submit.isDisabled());
    for (const [value,tip] of [[name,'第 1 位'],['Admin_literature','大小写'],[username+' ','末尾'],['admin_','已匹配']]) {
      await input.fill(value);
      await preview.getByRole('status').filter({hasText:tip}).waitFor();
      assert(await submit.isDisabled());
    }
    await input.fill(username);
    await input.press('Enter');
    await preview.getByRole('button',{name:'返回修改'}).click();
    await p.getByRole('dialog',{name:'删除用户',exact:true}).getByRole('button',{name:'预览变更'}).click();
    assert.equal(await input.inputValue(),'');
    assert.equal(writes,0);
    await input.fill(username);
    await preview.getByRole('status').filter({hasText:'用户名匹配'}).waitFor();
    assert(await submit.isEnabled());
    await submit.evaluate(async button=>{await Promise.all(button.getAnimations().map(a=>a.finished));});
    await p.screenshot({path:path.join(directory,'04-account-confirmation.png')});
    await submit.evaluate((button:HTMLElement)=>{button.click();button.click();});
    const result=p.getByRole('dialog',{name:'操作结果',exact:true});
    await result.getByRole('alert').filter({hasText:'核对一致'}).waitFor();
    assert.equal(writes,1);
    assert.equal(await nativeUser(username),undefined);
    await result.getByRole('button',{name:'关闭'}).click();
    await result.waitFor({state:'hidden'});
  });
  await check('长中文账号在窄屏与 125% 缩放下完整换行，取消不会删除',async()=>{
    const {preview,input,submit}=await openDeletion(longName);
    if(service.desktop) await service.desktop.application!.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0]; win.setSize(1000,700); win.webContents.setZoomFactor(1.25);
    });
    else {
      await p.setViewportSize({width:500,height:820});
      await p.evaluate(()=>{document.documentElement.style.zoom='1.25';});
    }
    await input.focus();
    await p.keyboard.insertText(longName);
    await preview.getByRole('status').filter({hasText:'用户名匹配'}).waitFor();
    assert(await submit.isEnabled());
    const token=preview.locator('.confirm-token');
    await token.evaluate(el=>el.scrollIntoView({block:'center'}));
    await submit.evaluate(async button=>{await Promise.all(button.getAnimations().map(a=>a.finished));});
    const bounds=await token.evaluate(e=>({width:e.clientWidth,content:e.scrollWidth,height:e.clientHeight,
      left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,viewport:innerWidth}));
    assert(bounds.content<=bounds.width+1 && bounds.height>40 && bounds.left>=0 && bounds.right<=bounds.viewport,JSON.stringify(bounds));
    const evidence=path.join(directory,'05-long-name-125.png');
    if(service.desktop) {
      // Capture the native window to include the full content at Electron zoom.
      const png=await service.desktop.application!.evaluate(async ({BrowserWindow})=>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      await fs.writeFile(evidence,Buffer.from(png,'base64'));
    } else await p.screenshot({path:evidence});
    await preview.getByRole('button',{name:'返回修改'}).click();
    assert(await nativeUser(longName));
  });
  await check('间接继承管理权限时按真实角色名、用户名及批量连接名分别核验，移出仅点击',async()=>{
    const database='admin', prefix=connectionPath(cid)+'/principal-groups/plans';
    const preview=(body:Document)=>http.call('POST',prefix,body);
    await mongo.client.db(database).command({createRole:'indirect',roles:[{role:'userAdmin',db:'recovery'}],privileges:[]});
    const management = { db: database, role: 'research_management' };
    const create={action:'create', group: management, display_name:'普通显示名', roles:[{role:'indirect',db:database}]};
    const initial=await preview(create);
    assert.equal(initial.requirement.expected,management.role);
    const rejected=await http.call('POST',prefix+'/'+initial.id+'/execute',{confirmation:{kind:'click',target:initial.requirement.target}},409);
    assert.equal(rejected.error.code,'CONFIRMATION_CHANGED');
    await group(create);
    const single={action:'members',add:[management],targets:[{database,user:longName}]};
    assert.equal((await preview(single)).requirement.expected,longName);
    const batch=await preview({...single,targets:[...single.targets,{database,user:'recovery-alice'}]});
    assert.equal(batch.requirement.expected,name);
    assert(batch.items.find((item:Document)=>item.user===longName).elevated);
    await group(single);
    const remove={action:'members',remove:[management],targets:single.targets};
    assert.equal((await preview(remove)).requirement.level,'click');
    await group(remove);
  });
  await Promise.all(ui.responses);
  assert.deepEqual(ui.pageErrors, []);
  assert.deepEqual(ui.apiErrors, expectedApiErrors);
} catch (error) {
  process.exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(directory, "failure.png"), fullPage: true }).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  await service.close().catch(error => { process.exitCode = 1; console.error(error); });
  await fixtures.close();
  await fs.writeFile(path.join(directory, "results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed", platform: process.platform + "-" + process.arch, runtime: service.desktop ? "Electron" : "Web", records, page_errors: journey?.pageErrors ?? [], api_errors: journey?.apiErrors.filter(error => !expectedApiErrors.some(expected => JSON.stringify(expected) === JSON.stringify(error))) ?? [], expected_api_errors: expectedApiErrors }, null, 2));
  console.log("验收记录：" + directory);
}
