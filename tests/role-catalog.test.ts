import assert from "node:assert/strict";
import test from "node:test";
import { MongoServerError, type Document, type MongoClient } from "mongodb";
import { assertEmpty, listRoleGroups, refs, roleLinks, roleRows, roleSignature, snapshot } from "../src/core/role-catalog.js";
import { roleCategories, roleKey } from "../src/shared/role-groups.js";

const ref = { db: "library", role: "reader" };
const row = { ...ref, roles: [], privileges: [], inheritedPrivileges: [] };
const fake = (run: (db: string, cmd: Document) => Document) => ({
  db: (db: string) => ({ command: async (cmd: Document) => run(db, cmd) }),
}) as unknown as MongoClient;

test("native groups use direct grants across authentication databases and check inheritance from admin", async () => {
  const seen: string[] = [];
  const client = fake((db, cmd) => {
    seen.push(db);
    if (cmd.usersInfo) {
      assert.deepEqual(cmd.usersInfo, { forAllDBs: true });
      assert.equal(cmd.showCustomData, false);
      assert.equal(cmd.showCredentials, false);
      return { users: [
        { db: "$external", user: "external", userId: "id", roles: [ref] },
        { db: "library", user: "external", roles: [{ ...ref, db: "other" }], inheritedRoles: [ref] },
      ] };
    }
    assert.equal(cmd.rolesInfo, 1);
    assert.equal(cmd.showBuiltinRoles, false);
    if (db === "admin") return { roles: [{ ...row, db, role: "parent", roles: [ref] }] };
    return { roles: [row, { ...row, role: "read", isBuiltin: true }] };
  });
  const rows = await roleRows(client, ref.db);
  assert.deepEqual(rows, [row]);
  const lookup = await roleLinks(client, ref.db, rows);
  assert.deepEqual(seen, ["library", "admin", "admin"]);
  const links = lookup(ref);
  assert.equal(links.member_count, 1);
  assert.equal(links.members[0].database, "$external");
  assert.deepEqual(links.references, [{ db: "admin", role: "parent" }]);
  assert.throws(() => assertEmpty(links), { code: "GROUP_REFERENCED" });
  assertEmpty(lookup({ ...ref, role: "empty" }));
});

test("dropping all roles checks database-wide references, including built-in grants without custom roles", async () => {
  const builtin = { db: "library", role: "read" };
  const client = fake((db, cmd) => cmd.usersInfo ? { users: [
    { db: "admin", user: "reader", roles: [builtin, { ...builtin, role: "readWrite" }] },
    { db: "admin", user: "other", roles: [{ ...builtin, db: "elsewhere" }] },
  ] } : { roles: [{ ...row, db, role: "parent", roles: [builtin] }] });
  const lookup = await roleLinks(client, ref.db, []);
  assertEmpty(lookup(ref));
  const all = lookup("all");
  assert.deepEqual(all.members, [{ database: "admin", user: "reader" }]);
  assert.deepEqual(all.references, [{ db: "admin", role: "parent" }]);
  assert.throws(() => assertEmpty(all, true), { code: "GROUP_REFERENCED" });
});

test("missing access cannot appear as a confirmed empty group", async () => {
  const client = fake(() => { throw new MongoServerError({ code: 13, errmsg: "no access" }); });
  const lookup = await roleLinks(client, ref.db, [row]);
  const links = lookup(ref);
  assert.equal(links.member_count, null);
  assert.equal(links.references_complete, false);
  assert.throws(() => assertEmpty(links), { code: "GROUP_INVENTORY" });
  await assert.rejects(roleRows(client, "admin"), { code: 13 });
  await assert.rejects(roleLinks(fake(() => ({ users: [{}] })), ref.db, [row]), { code: "GROUP_INVENTORY" });
  await assert.rejects(roleRows(fake(() => ({ roles: [row] })), "another"), { code: "GROUP_INVENTORY" });
});

test("role identity includes the database and the definition protects inherited grants and restrictions", () => {
  assert.notEqual(roleKey(ref), roleKey({ ...ref, db: "other" }));
  assert.deepEqual(refs(["reader", ref, { ...ref, db: "admin" }], "library"), [{ db: "admin", role: "reader" }, ref]);
  for (const bad of [[null], [""], [{ ...ref, role: "a\0b" }], [1]]) {
    assert.throws(() => refs(bad), { code: "ROLE_REF" });
  }
  for (const change of [{ db: "admin" }, { inheritedRoles: [ref] }, { authenticationRestrictions: [{ clientSource: ["::1"] }] },
    { inheritedAuthenticationRestrictions: [[{ clientSource: ["::1"] }]] }])
    assert.notEqual(roleSignature(row), roleSignature({ ...row, ...change }));
});

test("capability labels reflect resolved privileges without interpreting role names", () => {
  const categories = (...actions: string[]) => roleCategories(snapshot({
    ...row, inheritedPrivileges: [{ resource: { db: ref.db, collection: "" }, actions }],
  }));
  assert.deepEqual(categories("find", "listIndexes", "killCursors"), ["只读"]);
  assert.deepEqual(categories("find", "insert", "dropIndex", "grantRole"), ["数据写入", "结构管理", "用户管理"]);
  assert.deepEqual(categories("find", "unrecognizedAction"), ["权限信息不足"]);
  assert.deepEqual(roleCategories(snapshot({ ...row, inheritedPrivileges: [
    { resource: { cluster: true }, actions: ["unrecognizedAction"] },
  ] })), ["权限信息不足"]);
  assert.deepEqual(roleCategories(snapshot({ ...row, inheritedPrivileges: undefined })), ["权限信息不足"]);
  assert.deepEqual(roleCategories(snapshot(row)), ["无授权"]);
  assert.deepEqual(roleCategories(snapshot({ ...row, inheritedPrivileges: [
    { resource: { cluster: true }, actions: ["replSetConfigure"] },
  ] })), ["集群管理"]);
});

test("a fresh directory shows every custom role without changing the server or matching user metadata", async () => {
  const legacy = { ...row, role: "dbForester_group_12345678123456781234567812345678" };
  const client = fake((db, command) => {
    if (command.rolesInfo) return { roles: db === ref.db ? [row, legacy] : [] };
    assert.ok(command.usersInfo);
    return { users: [{ db: "auth", user: "reader", roles: [ref], customData: { unrelated: "x" } }] };
  });
  const groups = await listRoleGroups(client, ref.db, () => ({ display_name: "", description: "", revision: 0 }));
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find(group => group.role === ref.role)?.members, [{ database: "auth", user: "reader" }]);
  assert.equal(groups.find(group => group.role === legacy.role)?.member_count, 0);
});
