import assert from "node:assert/strict";
import path from "node:path";
import type { MongoClient } from "mongodb";
import type { Page } from "playwright";
import { randomPassword } from "./permission-fixtures.js";

export async function verifyGroupChoices(p: Page, client: MongoClient, directory: string,
  check: (name: string, action: () => Promise<void>) => Promise<void>,
  complete: (title: string, button: string) => Promise<void>, switchConnection: (name: string) => Promise<void>) {
  const pane = p.locator('[data-workspace-page="principals"]:not([hidden])');
  const row = (label: string) => pane.getByRole("row").filter({ has: p.getByRole("button", { name: label, exact: true }) });
  const grants = async (user: string, db = "accounts") => {
    const result = await client.db(db).command({ usersInfo: user });
    return result.users[0].roles.map((r: { db: string; role: string }) => r.db + "/" + r.role).sort();
  };
  const roles = ["readers", "analysts", "editors", "reviewers", "archivists"].map(role => ({ db: "catalog", role }));
  const [readers, analysts, editors, reviewers] = roles;
  const accountDb = client.db("accounts");
  const accountRow = (user: string) => pane.getByRole("row").filter({ has: p.getByRole("cell", { name: user, exact: true }) });
  const editor = p.getByRole("dialog", { name: "调整用途分组", exact: true });
  const picker = (name: string) => editor.getByRole("combobox", { name, exact: true });
  const previewChanges = editor.getByRole("button", { name: "预览变更", exact: true });
  const options = p.locator(".ant-select-dropdown:visible .ant-select-item-option-content");
  const tags = editor.locator(".ant-select-selection-item");
  const capture = (key: string) => p.screenshot({ path: path.join(directory, "choices-" + key + ".png"), animations: "disabled" });
  const selectDb = async (name: string, db: string) => {
    const input = (name === "成员调整角色所属库" ? editor : pane).getByRole("combobox", { name, exact: true });
    await input.fill(db);
    await input.press("Tab");
  };
  const openEditor = async (name: string) => {
    await accountRow(name).getByRole("button", { name: "管理用户" }).click();
    await p.getByRole("menuitem", { name: "调整用途分组", exact: true }).click();
    await editor.waitFor();
  };
  const closeEditor = async (discard = false) => {
    await editor.getByRole("button", { name: "关闭", exact: true }).click();
    if (discard) await p.getByRole("button", { name: "放弃更改", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
  };
  const counts = async (add: number, remove: number) => {
    await editor.getByText("加入分组（" + add + "）", { exact: true }).waitFor();
    await editor.getByText("移出分组（" + remove + "）", { exact: true }).waitFor();
  };
  const dropdown = async (input: string) => {
    await picker(input).click();
    // Wait until the animated popup has settled before reading the virtual list.
    await options.first().click({ trial: true });
    return options.allTextContents();
  };
  const blur = async () => {
    await editor.getByText("调整用途分组", { exact: true }).click();
    await p.locator(".ant-select-dropdown:visible").first().waitFor({ state: "hidden" });
  };
  const cancel = (label: string) => tags.filter({ hasText: label }).locator(".ant-select-selection-item-remove").click();
  const add = "加入用途分组", remove = "移出用途分组", members = "分组成员账号";
  await check("单个账号按直接角色筛选，搜索限定候选，选完仍可取消，跨库同名角色互不影响", async () => {
    for (const ref of roles) await client.db(ref.db).command({
      createRole: ref.role, roles: ref === editors ? [analysts] : [], privileges: [],
    });
    await client.db("library").command({ createRole: readers.role, roles: [], privileges: [] });
    for (const [user, grants] of Object.entries({ alice: [readers], bob: [readers, editors], chris: [readers], all_groups: roles, no_groups: [] }))
      await accountDb.command({ createUser: user, pwd: randomPassword(), roles: grants });
    await client.db("other").command({ createUser: "alice", pwd: randomPassword(), roles: [] });
    await selectDb("列表数据库范围", "accounts");
    await accountRow("alice").waitFor();
    await selectDb("用户列表分组所属库", "catalog");
    await accountRow("alice").getByRole("button", { name: "readers", exact: true }).waitFor();
    await openEditor("alice");
    await counts(4, 1);
    assert(await previewChanges.isDisabled());
    assert.deepEqual((await dropdown(add)).sort(), roles.slice(1).map(r => "catalog / " + r.role).sort());
    await capture("single-add");
    await picker(add).fill("readers");
    await p.getByText("未找到匹配的分组", { exact: true }).waitFor();
    await blur();
    assert.deepEqual(await dropdown(remove), ["catalog / readers"]);
    await capture("single-remove");
    await options.first().click();
    await counts(4, 0);
    await editor.getByText("已选择全部可用分组", { exact: true }).waitFor();
    await selectDb("成员调整角色所属库", "library");
    await counts(1, 0);
    assert.deepEqual(await dropdown(add), ["library / readers"]);
    await options.first().click();
    await counts(0, 0);
    await tags.filter({ hasText: "catalog / readers" }).waitFor();
    await tags.filter({ hasText: "library / readers" }).waitFor();
    await capture("cross-db");
    await cancel("library / readers");
    await counts(1, 0);
    await selectDb("成员调整角色所属库", "empty_catalog");
    await editor.getByText("本库暂无用途分组", { exact: true }).first().waitFor();
    await cancel("catalog / readers");
    assert(await previewChanges.isDisabled());
    assert(await picker(add).isDisabled() && await picker(remove).isDisabled());
    await capture("empty-catalog");
    await selectDb("成员调整角色所属库", "catalog");
    await counts(4, 1);
    await closeEditor();
  });
  await check("已全部加入和从未加入的账号看到准确提示，详情入口不误计继承角色", async () => {
    await openEditor("all_groups");
    await counts(0, 5);
    await editor.getByText("已加入本库全部分组", { exact: true }).waitFor();
    assert(await picker(add).isDisabled());
    await capture("all");
    await closeEditor();
    await openEditor("no_groups");
    await counts(5, 0);
    await editor.getByText("本库没有可移出的分组", { exact: true }).waitFor();
    assert(await picker(remove).isDisabled());
    await capture("none");
    await closeEditor();
    await accountRow("bob").getByRole("button", { name: "查看详情", exact: true }).click();
    await p.getByRole("button", { name: "调整用途分组", exact: true }).click();
    await p.locator(".principal-drawer:visible").first().waitFor({ state: "hidden" });
    await counts(3, 2);
    assert((await dropdown(add)).includes("catalog / analysts"));
    await blur();
    await closeEditor();
  });
  await check("分组入口只列出可操作账号，区分同名用户，更改已选账号时清除失效操作", async () => {
    await pane.getByRole("tab", { name: "用途分组", exact: true }).click();
    await row("readers").getByRole("button", { name: "添加成员", exact: true }).click();
    await editor.getByText("可选择不同认证库中的账号", { exact: true }).waitFor();
    await dropdown(members);
    await picker(members).fill("/ alice");
    await options.filter({ hasText: "other / alice" }).click({ trial: true });
    assert.deepEqual(await options.allTextContents(), ["other / alice"]);
    await blur();
    await closeEditor();
    await row("readers").getByRole("button", { name: "移出成员", exact: true }).click();
    await editor.getByText("可选择不同认证库中的账号", { exact: true }).waitFor();
    assert.deepEqual((await dropdown(members)).sort(), ["alice", "all_groups", "bob", "chris"].map(u => "accounts / " + u));
    await capture("members");
    for (const user of ["alice", "bob"]) await options.filter({ hasText: "accounts / " + user }).click();
    await blur();
    await counts(4, 1);
    await dropdown(remove);
    await options.filter({ hasText: "catalog / editors" }).click();
    await blur();
    await cancel("accounts / bob");
    await editor.getByText(/已取消不再适用的分组选择/).waitFor();
    assert.equal(await tags.filter({ hasText: "editors" }).count(), 0);
    await capture("members-changed");
    await closeEditor(true);
    await pane.getByRole("tab", { name: "数据库用户", exact: true }).click();
  });
  await check("批量调整按方向显示实际影响人数，同一角色互斥，提交前按账号核对差异", async () => {
    const users = ["alice", "bob", "chris"];
    for (const user of users) await accountRow(user).getByRole("checkbox").click();
    await pane.getByRole("button", { name: "批量调整分组（3）", exact: true }).click();
    await counts(4, 2);
    assert.deepEqual((await dropdown(remove)).sort(), ["catalog / editors可移出 1 人", "catalog / readers可移出 3 人"]);
    await capture("bulk-remove");
    await blur();
    const available = await dropdown(add);
    assert(available.includes("catalog / editors可加入 2 人"));
    assert(available.includes("catalog / analysts可加入 3 人"));
    await capture("bulk-add");
    await options.filter({ hasText: "catalog / editors" }).click();
    await blur();
    await counts(3, 1);
    assert.deepEqual(await dropdown(remove), ["catalog / readers可移出 3 人"]);
    await blur();
    await previewChanges.click();
    const preview = p.getByRole("dialog", { name: "预览分组变更", exact: true });
    await preview.getByText("已符合预期，无需写入", { exact: true }).waitFor();
    assert.deepEqual(await grants("alice"), ["catalog/readers"]);
    await capture("bulk-preview");
    await complete("预览分组变更", "确认加入");
    for (const user of users)
      assert.deepEqual(await grants(user), ["catalog/editors", "catalog/readers"]);
    assert.deepEqual(await grants("alice", "other"), []);
  });
  await check("外部授权已完成时重新核对并清除无效选择，不再提交重复写入", async () => {
    await openEditor("alice");
    await counts(3, 2);
    await dropdown(add);
    await options.filter({ hasText: "catalog / reviewers" }).click();
    await blur();
    await accountDb.command({ grantRolesToUser: "alice", roles: [reviewers] });
    await previewChanges.click();
    await editor.getByText("账号的直接授权已符合预期，无需提交。", { exact: true }).waitFor();
    await counts(2, 3);
    assert.equal(await tags.count(), 0);
    assert(await previewChanges.isDisabled());
    await capture("refreshed");
    await closeEditor();
  });
  await check("恢复草稿重新读取目标账号，移除离开期间已经完成的授权", async () => {
    await openEditor("no_groups");
    await counts(5, 0);
    await dropdown(add);
    await options.filter({ hasText: "catalog / analysts" }).click();
    await blur();
    // Exercise the workspace leave hook without discarding the modal editor.
    await p.getByRole("menuitem", { name: "实例概览" }).dispatchEvent("click");
    await editor.waitFor({ state: "hidden" });
    await accountDb.command({ grantRolesToUser: "no_groups", roles: [analysts] });
    await p.getByRole("menuitem", { name: "用户与角色" }).click();
    await pane.getByRole("tab", { name: "用途分组", exact: true }).click();
    await pane.getByRole("button", { name: "继续编辑", exact: true }).click();
    await editor.getByText(/已取消不再适用的分组选择/).waitFor();
    await counts(4, 1);
    assert(await previewChanges.isDisabled());
    await closeEditor();
    await pane.getByRole("tab", { name: "数据库用户", exact: true }).click();
    await selectDb("用户列表分组所属库", "admin");
    await selectDb("列表数据库范围", "admin");
    await accountRow("recovery-alice").waitFor();
  });
  await check("仅能查看目标库时仍可按账号调整，核对失败时阻止预览，恢复后重新计算", async () => {
    await client.db("recovery").command({ createRole: "local_review", privileges: [], roles: [] });
    await switchConnection("仅文献库");
    await selectDb("列表数据库范围", "recovery");
    await selectDb("用户列表分组所属库", "recovery");
    await pane.getByRole("tab", { name: "用途分组", exact: true }).click();
    await row("local_review").getByText("无法核对", { exact: true }).waitFor();
    assert(await row("local_review").getByRole("button", { name: "移出成员", exact: true }).isDisabled());
    await pane.getByRole("tab", { name: "数据库用户", exact: true }).click();
    await openEditor("researcher");
    await counts(1, 0);
    await dropdown(add);
    await options.filter({ hasText: "recovery / local_review" }).click();
    await previewChanges.click();
    const preview = p.getByRole("dialog", { name: "预览分组变更", exact: true });
    await preview.getByText("recovery / local_review", { exact: true }).first().waitFor();
    // Force an incomplete response for this read only. Never treat missing roles as empty grants.
    let requested: unknown;
    await p.route("**/execute", async route => {
      const usersInfo = route.request().postDataJSON()?.command?.usersInfo;
      requested = usersInfo;
      await route.fulfill({ json: { result: { users: usersInfo } } });
    }, { times: 1 });
    await preview.getByRole("button", { name: "返回修改", exact: true }).click();
    await editor.getByText("无法核对分组归属，请刷新后重试", { exact: true }).first().waitFor();
    assert.deepEqual(requested, [{ user: "researcher", db: "recovery" }]);
    assert(await previewChanges.isDisabled());
    await editor.getByRole("alert").filter({ hasText: "未取得完整的账号授权信息" }).waitFor();
    await capture("incomplete");
    await editor.getByRole("button", { name: "重新加载", exact: true }).click();
    await counts(0, 0);
    await editor.getByText("已选择全部可用分组", { exact: true }).waitFor();
    await previewChanges.click();
    await complete("预览分组变更", "确认加入");
    assert.deepEqual(await grants("researcher", "recovery"), ["recovery/local_review"]);
    await openEditor("researcher");
    await counts(0, 1);
    await closeEditor();
    await switchConnection("office");
  });
}
