import assert from "node:assert/strict";
import test from "node:test";
import type { Document, MongoClient } from "mongodb";
import { fixture } from "./harness.js";
import { checkRoleName, prepareRole } from "../src/core/role-creation.js";
import { describeRole, descriptionFor, forgetDescription, saveDescription } from "../src/core/role-descriptions.js";

const ref = { db: "library", role: "literature_reader" };
const read = { db: "library", role: "read" };
const privilege = { resource: { db: "library", collection: "" }, actions: ["find"] };

test("role names are chosen by the administrator and grant scopes respect the owning database", async () => {
  const client = { db: () => ({ command: async (cmd: Document) => {
    assert.ok(cmd.rolesInfo);
    return { roles: cmd.rolesInfo[0].role === "read"
      ? [{ ...read, isBuiltin: true, roles: [], privileges: [privilege], inheritedPrivileges: [privilege] }] : [] };
  } }) } as unknown as MongoClient;
  for (const role of ["", " ", "bad\0name", "bad\n", " x", "x".repeat(257)])
    assert.throws(() => checkRoleName({ ...ref, role }), { code: "ROLE_NAME" });
  checkRoleName({ ...ref, role: "科研 只读" });
  await assert.rejects(prepareRole(client, read, [], []), { code: "GROUP_DUPLICATE" });
  await assert.rejects(prepareRole(client, ref, [ref], []), { code: "ROLE_INHERITANCE" });
  await assert.rejects(prepareRole(client, ref, [{ ...read, db: "elsewhere" }], []), { code: "ROLE_INHERITANCE" });
  await assert.rejects(prepareRole(client, ref, [{ ...read, role: "gone" }], []), { code: "ROLE_CHANGED" });
  await assert.rejects(prepareRole(client, ref, [], [{ resource: { cluster: true }, actions: ["shutdown"] }]), { code: "PRIVILEGES" });
  const result = await prepareRole(client, ref, [read, read], []);
  assert.deepEqual(result.roles, [read]);
  assert.deepEqual(result.effective_privileges, [privilege]);
  assert.equal(result.dependencies.length, 1);
  assert.deepEqual((await prepareRole(client, { ...ref, db: "admin" }, [read], [privilege])).roles, [read]);
});

test("local role descriptions are optional, versioned, and isolated by connection, source, database and role", async t => {
  const f = await fixture(t), store = f.app.store;
  const first = { connection: f.connection(), source: "A" };
  const second = { connection: f.connection("other"), source: "A" };
  const third = { ...first, source: "B" };
  const admin = { ...ref, db: "admin" };
  const group = describeRole(ref, "文献查阅", " 仅用于查询 ");
  saveDescription(store, first, group);
  assert.deepEqual(descriptionFor(store, first, ref), { display_name: "文献查阅", description: "仅用于查询", revision: 1 });
  assert.throws(() => saveDescription(store, first, group), { code: "GROUP_CHANGED" });
  for (const scope of [second, third]) assert.equal(descriptionFor(store, scope, ref).revision, 0);
  assert.equal(descriptionFor(store, first, admin).revision, 0);
  assert.equal(descriptionFor(store, first, read).revision, 0);
  saveDescription(store, first, describeRole(admin, group.display_name));
  saveDescription(store, first, describeRole(ref, "", "", 1));
  assert.deepEqual(descriptionFor(store, first, ref), { display_name: "", description: "", revision: 2 });
  assert.throws(() => saveDescription(store, first, { ...group, revision: 1 }), { code: "GROUP_CHANGED" });
  forgetDescription(store, first, ref.db, ref.role);
  assert.equal(descriptionFor(store, first, ref).revision, 0);
  assert.equal(descriptionFor(store, first, admin).revision, 1);
  store.run("DELETE FROM connections WHERE id=?", first.connection);
  assert.equal(store.all("SELECT * FROM role_descriptions").length, 0);
});
