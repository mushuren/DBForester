import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Document, MongoClient } from "mongodb";
import { BSON, MongoNetworkError } from "mongodb";
import { fixture } from "./harness.js";
import { sameRole } from "../src/shared/role-groups.js";
import { responseFor } from '../src/shared/confirmation.js';
import { encode } from "../src/core/serialization.js";
import { runtimeRevision } from "../src/core/store.js";

// Simulate BSON round trips; the platform structuredClone loses BSON prototypes.
const structuredClone = <T>(value: T): T => BSON.EJSON.deserialize(BSON.EJSON.serialize(value, { relaxed: false }), { relaxed: false }) as T;

const oldId = "12345678-1234-4234-8234-123456789abc";
const oldRole = "dbForester_group_" + oldId.replaceAll("-", "");
const ref = (role = oldRole) => ({ db: "admin", role });
const roleDocument = (role = oldRole): Document => ({ db: "admin", role, roles: [], privileges: [], inheritedPrivileges: [] });
const userDocument = (user = "alice"): Document => ({ user, db: "admin", userId: "id-" + user, roles: [ref(), { db: "admin", role: "dbOwner" }], customData: { note: "保留", dbForester: { groupIds: [oldId], extra: "保留" } } });

async function setup(t: TestContext) {
  const f = await fixture(t), cid = f.connection();
  f.app.store.run("UPDATE connections SET secret=? WHERE id=?", f.app.vault.encrypt({ uri: "mongodb://127.0.0.1:27018", options: {} }), cid);
  const users = new Map<string, Document>([["admin/alice", userDocument()]]);
  const roles = new Map<string, Document>([[oldRole, roleDocument()]]);
  const writes: Document[] = [];
  let afterWrite: ((command: Document) => Promise<void> | void) | undefined;
  let failInventory = false;
  let beforeRead: (() => void) | undefined;
  let acknowledge = true;
  const client = { db: (database: string) => ({ command: async (command: Document) => {
    if (command.usersInfo) {
      beforeRead?.();
      if (failInventory && command.usersInfo.forAllDBs) throw new Error("inventory unavailable");
      const target = command.usersInfo;
      return { users: structuredClone(target.forAllDBs ? [...users.values()] : [...users.values()].filter(user => user.db === (target.db ?? database) && user.user === (target.user ?? target))) };
    }
    if (command.rolesInfo) {
      const target = command.rolesInfo;
      const selected = target === 1 ? [...roles.values()].filter(r => r.db === database) :
        target.flatMap((r: Document) => [...roles.values()].filter(row => r.role === row.role && r.db === row.db));
      return { roles: structuredClone(selected) };
    }
    writes.push(structuredClone(command));
    if (command.grantRolesToUser || command.revokeRolesFromUser) {
      const user = users.get(database + "/" + (command.grantRolesToUser ?? command.revokeRolesFromUser))!;
      if (command.grantRolesToUser) user.roles.push(...command.roles);
      else user.roles = user.roles.filter((role: any) => !command.roles.some((remove: any) => sameRole(remove, role)));
    } else if (command.updateUser) {
      const user = users.get(database + "/" + command.updateUser)!;
      if (command.roles) user.roles = structuredClone(command.roles);
      if (command.customData) user.customData = structuredClone(command.customData);
    } else if (command.createUser) {
      users.set(database + "/" + command.createUser, { user: command.createUser, db: database, userId: "new-" + command.createUser, roles: structuredClone(command.roles), customData: structuredClone(command.customData ?? {}) });
    } else if (command.createRole || command.updateRole) {
      const name = command.createRole ?? command.updateRole;
      roles.set(name, { ...roleDocument(name), db: database, roles: structuredClone(command.roles), privileges: structuredClone(command.privileges), inheritedPrivileges: structuredClone(command.privileges) });
    } else if (command.dropRole) roles.delete(command.dropRole);
    else throw new Error("Unexpected write");
    await afterWrite?.(command);
    return acknowledge ? { ok: 1 } : {};
  } }) } as unknown as MongoClient;
  f.app.connections.get = async () => client;
  f.app.groups.start();
  const wait = async (job: Document, connection = cid) => {
    for (let i = 0; i < 1000; i++) {
      const current = f.app.store.task(connection, job.id);
      if (!["queued", "running", "cancelling"].includes(current.state)) return current;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    throw new Error("Group job did not finish");
  };
  const change = async (input: Document, connection = cid) => {
    const plan = await f.app.groups.preview(f.admin.user.id, connection, input as any);
    return wait(await f.app.groups.submit(f.admin.user.id, connection, plan.id, responseFor(plan.requirement, plan.requirement.expected)), connection);
  };
  return {
    ...f, cid, users, roles, writes, change, wait,
    onWrite: (callback: typeof afterWrite) => { afterWrite = callback; },
    onRead: (callback: typeof beforeRead) => { beforeRead = callback; },
    failInventory: () => { failInventory = true; },
    omitAcknowledgment: () => { acknowledge = false; },
  };
}

test("native discovery ignores legacy metadata, preserves the old directory and edits local descriptions only", async t => {
  const f = await setup(t), actor = f.admin.user.id;
  const original = { users: [...f.users.values()], roles: [...f.roles.values()] };
  const before = encode(original);
  f.app.store.run("CREATE TABLE groups(id TEXT,connection_id TEXT,name TEXT,description TEXT,payload TEXT,revision INTEGER,PRIMARY KEY(connection_id,id))");
  f.app.store.run("INSERT INTO groups VALUES (?,?,?,?,?,?)", oldId, f.cid, "历史名称", "", JSON.stringify({ role_name: oldRole }), 1);
  const list = () => f.app.groups.list(actor, f.cid);
  const [group] = await list();
  assert.equal(group.role, oldRole);
  assert.equal(group.display_name, "");
  assert.deepEqual(group.members, [{ database: "admin", user: "alice" }]);
  assert.equal((await f.change({ action: "update", group: ref(), display_name: "文献人员", description: "查阅" })).state, "verified");
  assert.equal((await list())[0].display_name, "文献人员");
  assert.equal(f.app.store.get("SELECT * FROM groups")!.name, "历史名称");
  assert.equal(f.writes.length, 0);
  assert.deepEqual(encode({ users: [...f.users.values()], roles: [...f.roles.values()] }), before);
  f.users.get("admin/alice")!.roles = [];
  assert.equal((await list())[0].member_count, 0);
  const grant = await f.app.groups.preview(actor, f.cid, { action: "members", add: [ref()], targets: [{ database: "admin", user: "alice" }] });
  const edit = await f.app.groups.preview(actor, f.cid, { action: "update", group: ref(), display_name: "旧来源的新说明" });
  f.app.store.run("UPDATE connections SET secret=?,runtime_revision=2 WHERE id=?",
    f.app.vault.encrypt({ uri: "mongodb://127.0.0.1:27019", options: {} }), f.cid);
  assert.equal((await list())[0].display_name, "");
  // The confirmation binds grants to the connection revision. A local edit has no
  // confirmation token and must still be rejected by the target check.
  await assert.rejects(f.app.groups.submit(actor, f.cid, grant.id, responseFor(grant.requirement)), { code: "CONFIRMATION_CHANGED" });
  await assert.rejects(f.app.groups.submit(actor, f.cid, edit.id), { code: "CONNECTION_CHANGED" });
  assert.deepEqual(f.app.store.all("SELECT display_name FROM role_descriptions"), [{ display_name: "文献人员" }]);
  assert.equal(f.writes.length, 0);
});

test("creating a group persists only the chosen native name and supports a local label", async t => {
  const f = await setup(t), group = { db: "library", role: "research_reader" };
  const result = await f.change({ action: "create", group, display_name: "科研人员", privileges: [
    { resource: { db: "library", collection: "papers" }, actions: ["find"] },
  ] });
  assert.equal(result.state, "verified", result.error);
  assert.deepEqual(Object.keys(f.writes[0]), ["createRole", "roles", "privileges", "writeConcern"]);
  assert.equal(f.writes[0].createRole, group.role);
  const [row] = await f.app.groups.list(f.admin.user.id, f.cid, "library");
  assert.equal(row.display_name, "科研人员");
  assert.equal(row.member_count, 0);
  await assert.rejects(f.change({ action: "create", group }), { code: "GROUP_DUPLICATE" });
  await assert.rejects(f.change({ action: "update", group, roles: [] }), { code: "GROUP_DEFINITION" });
});

test("grant, revoke, mixed and no-op changes preserve all other roles and BSON data", async t => {
  const f = await setup(t), alice = f.users.get("admin/alice")!;
  alice.customData.binary = new BSON.Binary(Buffer.from([0, 9, 17]));
  alice.customData.number = BSON.Long.fromString("9223372036854775807");
  const before = encode(alice.customData);
  const other = { db: "library", role: oldRole };
  f.roles.set("library", { ...roleDocument(), db: "library" });
  const targets = [{ database: "admin", user: "alice" }];
  const change = (add: unknown[], remove: unknown[]) => f.change({ action: "members", add, remove, targets });
  await assert.rejects(change([other], [other]), { code: "GROUP_SELECTION" });
  assert.equal((await change([other, other], [])).state, "verified");
  assert.equal(f.writes[0].grantRolesToUser, "alice");
  assert.equal((await change([other], [])).state, "verified");
  assert.equal(f.writes.length, 1);
  assert.equal((await change([], [ref()])).state, "verified");
  assert.equal(f.writes[1].revokeRolesFromUser, "alice");
  assert.equal((await change([ref()], [other])).state, "verified");
  assert.equal(f.writes[2].updateUser, "alice");
  assert.deepEqual(new Set(alice.roles), new Set([ref(), ref("dbOwner")]));
  assert.deepEqual(encode(alice.customData), before);
  assert(f.writes.every(cmd => !("customData" in cmd)));
});

test("members, role references, unavailable inventory and stale previews prevent deletion", async t => {
  const f = await setup(t);
  await assert.rejects(f.change({ action: "delete", group: ref() }), { code: "GROUP_REFERENCED" });
  f.users.clear();
  f.roles.set("dependent", { ...roleDocument("dependent"), roles: [ref()] });
  await assert.rejects(f.change({ action: "delete", group: ref() }), { code: "GROUP_REFERENCED" });
  f.roles.delete("dependent");
  const plan = await f.app.groups.preview(f.admin.user.id, f.cid, { action: "delete", group: ref() });
  f.users.set("admin/alice", userDocument());
  await assert.rejects(f.app.groups.submit(f.admin.user.id, f.cid, plan.id, responseFor(plan.requirement, oldRole)), { code: "GROUP_REFERENCED" });
  f.failInventory();
  await assert.rejects(f.app.groups.list(f.admin.user.id, f.cid), /inventory unavailable/);
  assert.equal(f.writes.length, 0);
});

test("uncertain removal is reconciled read-only and cannot be replayed by resubmitting", async t => {
  const f = await setup(t);
  f.onWrite(() => { throw new MongoNetworkError("simulated response loss"); });
  const job = await f.change({ action: "members", remove: [ref()], targets: [{ database: "admin", user: "alice" }] });
  assert.equal(job.state, "needs_verification");
  f.onWrite(undefined);
  assert.equal((await f.app.groups.reconcile(f.admin.user.id, f.cid, job.id)).state, "verified");
  const original = f.app.store.get("SELECT payload FROM plans WHERE id=?",job.plan_id)!;
  const { groupReview } = await import('../src/core/group-risk.js');
  const rule = groupReview(f.app.groups.access(f.admin.user.id,f.cid),job.plan_id,JSON.parse(original.payload));
  assert.equal((await f.app.groups.submit(f.admin.user.id, f.cid, job.plan_id, responseFor(rule))).id, job.id);
  assert.equal(f.writes.length, 1);
});

test("direct grants prevent role deletion from every entry point, not account deletion", async t => {
  const f = await setup(t);
  for (const command of [{ dropRole: oldRole }, { dropAllRolesFromDatabase: 1 }])
    await assert.rejects(f.app.groups.guard(f.cid, "admin", command), { code: "GROUP_REFERENCED" });
  await f.app.groups.guard(f.cid, "admin", { dropUser: "alice" });
  f.app.store.run("UPDATE connections SET read_only=1 WHERE id=?", f.cid);
  assert.equal((await f.app.groups.list(f.admin.user.id, f.cid)).length, 1);
  await assert.rejects(f.change({ action: "update", group: ref(), display_name: "只读" }), { code: "READ_ONLY" });
  assert.equal(f.writes.length, 0);
});

test("cancellation and revoked access stop remaining users after the first completed removal", async t => {
  for (const mode of ["cancel", "revoke", "user_changed"]) await t.test(mode, async sub => {
    const f = await setup(sub);
    f.users.set("admin/bob", userDocument("bob"));
    f.onWrite(() => {
      if (mode === "cancel") f.app.groups.cancel(f.cid, f.app.store.unfinished("group")[0].id);
      else if (mode === "revoke") f.app.store.run("UPDATE members SET disabled=1 WHERE id=?", f.admin.user.id);
      else f.users.get("admin/bob")!.roles.push(ref("new_grant"));
    });
    const job = await f.change({ action: "members", remove: [ref()], targets: [{ database: "admin", user: "alice" }, { database: "admin", user: "bob" }] });
    assert.equal(job.state, "partial", job.error);
    assert.equal(job.items[0].state, "verified");
    assert.equal(job.items[1].state, "not_run");
    assert.equal(f.writes.length, 1);
    assert(f.users.get("admin/bob")!.roles.some((role: Document) => role.role === oldRole));
  });
});

test("role changes after preview block writes; interrupted uncertain jobs recheck without replay", async t => {
  const f = await setup(t);
  const input = { action: "members" as const, remove: [ref()], targets: [{ database: "admin", user: "alice" }] };
  const plan = await f.app.groups.preview(f.admin.user.id, f.cid, input);
  f.roles.get(oldRole)!.privileges = [{ resource: { db: "test", collection: "" }, actions: ["find"] }];
  await assert.rejects(f.app.groups.submit(f.admin.user.id, f.cid, plan.id, responseFor(plan.requirement)), { code: "GROUP_CHANGED" });
  assert.equal(f.writes.length, 0);
  f.onWrite(() => { throw new MongoNetworkError("simulated response loss"); });
  const job = await f.change(input);
  await f.app.groups.close();
  job.state = "running";
  job.items[0].state = "executing";
  f.app.store.saveTask(job);
  f.app.groups.start();
  assert.equal(f.app.store.task(f.cid, job.id).state, "needs_verification");
  assert.equal((await f.app.groups.reconcile(f.admin.user.id, f.cid, job.id)).state, "verified");
  assert.equal(f.writes.length, 1);
});

test("old unsubmitted previews require a new review", async t => {
  const f = await setup(t);
  const plan = await f.app.groups.preview(f.admin.user.id, f.cid, { action: "update", group: ref(), display_name: "已过期" });
  f.app.store.run("UPDATE plans SET payload=json_set(payload,'$.version',3) WHERE id=?",plan.id);
  await assert.rejects(f.app.groups.submit(f.admin.user.id,f.cid,plan.id,responseFor(plan.requirement)), {code:"PLAN_EXPIRED"});
  assert.equal(f.writes.length,0);
});

test("rechecking a historical job cannot adopt the role or replay its command", async t => {
  const f = await setup(t), actor = f.admin.user.id;
  const revision = runtimeRevision(f.app.groups.access(actor, f.cid));
  const plan = { action: "create", version: 3, revision, groups: [], roles: [], privileges: [],
    group: { role_name: oldRole, id: oldId, name: "历史名称", description: "" } };
  f.app.store.saveTask({
    id: "old-job", connection_id: f.cid, actor_id: actor, kind: "group", state: "needs_verification",
    plan, created_at: 1, updated_at: 1, items: [{ state: "executing", steps: [] }],
  });
  const checked = await f.app.groups.reconcile(actor, f.cid, "old-job");
  assert.equal(checked.state, "verified");
  assert.deepEqual(f.app.store.task(f.cid, "old-job").plan, plan);
  assert.equal(f.app.store.hasLegacyGroups(), false);
  assert.deepEqual(f.app.store.all("SELECT * FROM role_descriptions"), []);
  assert.equal(f.writes.length, 0);
});

test("membership only escalates newly acquired management powers and rejects incomplete grants", async t => {
  const f = await setup(t);
  const privilege = {resource:{db:'report',collection:''},actions:['grantRole']};
  f.roles.get(oldRole)!.inheritedPrivileges = [privilege];
  const user = userDocument('bob');
  user.roles = [ref('existing')]; user.customData = {};
  f.users.set('admin/bob',user);
  const preview = () => f.app.groups.preview(f.admin.user.id,f.cid,{action:'members',add:[ref()],targets:[{database:'admin',user:'bob'}]});
  await assert.rejects(preview(), {code:'INCOMPLETE_PRIVILEGES'});
  user.inheritedPrivileges = [{resource:{db:'',collection:''},actions:['grantRole']}];
  const ordinary = await preview();
  assert.equal(ordinary.requirement.level,'click');
  user.inheritedPrivileges = [];
  await assert.rejects(f.app.groups.submit(f.admin.user.id,f.cid,ordinary.id,responseFor(ordinary.requirement)),{code:'USER_CHANGED'});
  const elevated = await preview();
  assert.equal(elevated.requirement.expected,'bob');
  await assert.rejects(f.app.groups.submit(f.admin.user.id,f.cid,elevated.id,responseFor(elevated.requirement,'Test')),{code:'CONFIRMATION_CHANGED'});
  assert.equal(f.writes.length,0);
});

test("stale local descriptions cannot overwrite later edits or clear a different role's label", async t => {
  const f = await setup(t), actor = f.admin.user.id;
  const label = { action: "update", group: ref(), display_name: "成员组", description_revision: 0 };
  assert.equal((await f.change(label)).state, "verified");
  await assert.rejects(f.change({ ...label, display_name: "旧会话" }), { code: "GROUP_CHANGED" });
  const connection = f.app.groups.access(actor, f.cid);
  const current = async () => (await f.app.groups.list(actor, f.cid))[0];
  for (const [db, command] of [
    ["other", { dropRole: oldRole }], ["admin", { dropRole: "another" }], ["admin", { updateRole: oldRole }],
  ] as const) f.app.groups.roleChanged(connection, db, command);
  assert.equal((await current()).display_name, "成员组");
  f.app.groups.roleChanged(connection, "admin", { dropRole: oldRole });
  assert.equal((await current()).display_name, "");
  assert.equal(f.writes.length, 0);
});

test("cancellation or loss of access during the final membership read prevents dispatch", async t => {
  for (const mode of ["cancel", "revoke"]) await t.test(mode, async sub => {
    const f = await setup(sub);
    f.onRead(() => {
      const task = f.app.store.unfinished("group").find(task => task.state === "running");
      if (!task) return;
      if (mode === "cancel") f.app.groups.cancel(f.cid, task.id);
      else f.app.store.run("UPDATE members SET disabled=1 WHERE id=?", f.admin.user.id);
    });
    const job = await f.change({ action: "members", remove: [ref()], targets: [{ database: "admin", user: "alice" }] });
    assert.equal(job.state, mode === "cancel" ? "cancelled" : "failed");
    assert.equal(job.items[0].state, "not_run");
    assert.equal(f.writes.length, 0);
  });
});

test("a missing acknowledgment remains uncertain until an independent recheck", async t => {
  const f = await setup(t);
  f.omitAcknowledgment();
  const job = await f.change({ action: "members", remove: [ref()], targets: [{ database: "admin", user: "alice" }] });
  assert.equal(job.state, "needs_verification");
  assert.equal((await f.app.groups.reconcile(f.admin.user.id, f.cid, job.id)).state, "verified");
  assert.equal(f.writes.length, 1);
});
