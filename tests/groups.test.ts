import { responseFor } from '../src/shared/confirmation.js';
import assert from "node:assert/strict";
import test from "node:test";
import type { Document, MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("ordinary role and user changes never infer ownership from a role name or note", async t => {
  const f = await fixture(t), cid = f.connection();
  const role = { db: "admin", role: "dbForester_group_regression" };
  for (const command of [
    { grantRolesToUser: "alice", roles: [role] },
    { revokeRolesFromUser: "alice", roles: [role] },
    { updateUser: "alice", roles: [] },
    { updateUser: "alice", customData: { description: "账户说明" } },
    { dropUser: "alice" },
    { grantRolesToRole: "other", roles: [role] },
    { updateRole: role.role, roles: [] },
  ]) await f.app.groups.guard(cid, "admin", command);
});

test("external users can be created with initial groups without a database password", async (t) => {
  const f = await fixture(t), cid = f.connection();
  f.app.store.run("UPDATE connections SET secret=? WHERE id=?", f.app.vault.encrypt({ uri: "mongodb://127.0.0.1:27018", options: {} }), cid);
  const role = { db: "library", role: "paper_reader", roles: [], privileges: [], inheritedPrivileges: [] };
  const group = { db: role.db, role: role.role };
  const writes: { database: string; command: Document }[] = [];
  const users: Document[] = [];
  f.app.connections.get = async () => ({ db: (database: string) => ({ command: async (command: Document) => {
    if (command.usersInfo) return { users: command.usersInfo.forAllDBs ? users : users.filter(user => user.db === database && user.user === command.usersInfo.user) };
    if (command.rolesInfo) return { roles: [role] };
    writes.push({ database, command });
    if (command.createUser) users.push({ db: database, user: command.createUser, roles: command.roles, customData: command.customData });
    return { ok: 1 };
  } }) }) as unknown as MongoClient;
  f.app.groups.start();
  for (const database of ["$external", "admin"]) {
    const plan: Document = await f.app.groups.preview(f.admin.user.id, cid, { action: "create_user", database, groups: [group], command: { createUser: "CN=Regression", roles: [group] } });
    if (database === "admin") {
      await assert.rejects(f.app.groups.submit(f.admin.user.id, cid, plan.id, responseFor(plan.requirement, "CN=Regression"), plan.command), { code: "USER_CHANGED" });
      const task = await f.app.groups.submit(f.admin.user.id, cid, plan.id, responseFor(plan.requirement, "CN=Regression"), { ...plan.command, pwd: "password" });
      assert.equal(task.state, "verified");
    } else {
      await assert.rejects(f.app.groups.submit(f.admin.user.id, cid, plan.id, responseFor(plan.requirement, "CN=Regression"), { ...plan.command, pwd: "forbidden" }), { code: "USER_CHANGED" });
      await assert.rejects(f.app.groups.submit(f.admin.user.id, cid, plan.id, responseFor(plan.requirement, "CN=Regression"), { ...plan.command, createUser: "CN=Changed" }), { code: "USER_CHANGED" });
      const task = await f.app.groups.submit(f.admin.user.id, cid, plan.id, responseFor(plan.requirement, "CN=Regression"), plan.command);
      assert.equal(task.state, "verified");
    }
  }
  assert.equal(writes.length, 2);
  assert.equal(writes[0].database, "$external");
  assert.equal(writes[0].command.pwd, undefined);
  assert.deepEqual(writes[0].command.roles, [group]);
  assert.ok(writes.every(item => !("customData" in item.command)));
});
