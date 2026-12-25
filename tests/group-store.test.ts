import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { Store } from "../src/core/store.js";

test("opening old instances leaves the original directory intact and isolates new role descriptions", async t => {
  const root = path.resolve("out/regression");
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "group-store-"));
  let store: Store | undefined;
  t.after(async () => {
    store?.close();
    if (path.dirname(directory) !== root) throw new Error("Invalid test directory");
    await fs.rm(directory, { recursive: true, force: true });
  });
  store = new Store(directory, "instance");
  assert.equal(store.hasLegacyGroups(), false);
  for (const cid of ["first", "second"])
    store.run("INSERT INTO connections(id,name,secret,read_only,created_at,updated_at,position) VALUES (?,?,?,?,?,?,?)", cid, cid, "unused", 0, 1, 1, 0);
  store.close();
  store = undefined;
  const legacy = new Database(path.join(directory, "dbforester.sqlite3"));
  legacy.exec(`ALTER TABLE connections DROP COLUMN runtime_revision;
    DROP TABLE role_descriptions;
    CREATE TABLE groups(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,name TEXT NOT NULL,description TEXT NOT NULL,payload TEXT NOT NULL,revision INTEGER NOT NULL,UNIQUE(connection_id,name));`);
  const original = { id: "same-id", connection_id: "first", name: "旧组", description: "保留说明", payload: '{"role_name":"dbForester_group_sameid"}', revision: 7 };
  legacy.prepare("INSERT INTO groups VALUES (@id,@connection_id,@name,@description,@payload,@revision)").run(original);
  const schema = legacy.prepare("SELECT sql FROM sqlite_master WHERE name='groups'").get();
  legacy.close();

  store = new Store(directory, "instance");
  assert.deepEqual(store.get("SELECT runtime_revision,updated_at FROM connections WHERE id='first'"), {runtime_revision:null,updated_at:1});
  assert.deepEqual(store.get("SELECT * FROM groups"), original);
  assert.equal(store.hasLegacyGroups(), true);
  assert.deepEqual(store.get("SELECT sql FROM sqlite_master WHERE name='groups'"), schema);
  assert.deepEqual(store.all("SELECT * FROM role_descriptions"), []);
  for (const cid of ["first", "second"])
    store.run("INSERT INTO role_descriptions VALUES (?,?,?,?,?,?,?)", cid, "source", "admin", "reader", cid, "", 1);
  assert.throws(() => store!.run("INSERT INTO role_descriptions VALUES (?,?,?,?,?,?,?)",
    "first", "source", "admin", "reader", "重复", "", 2), /UNIQUE/);
  store.close();
  store = new Store(directory, "instance");
  assert.deepEqual(store.all("SELECT * FROM groups"), [original]);
  assert.deepEqual(store.get("SELECT sql FROM sqlite_master WHERE name='groups'"), schema);
  assert.equal(store.all("SELECT * FROM role_descriptions").length, 2);
  store.run("DELETE FROM connections WHERE id=?", "second");
  assert.deepEqual(store.all("SELECT display_name FROM role_descriptions"), [{ display_name: "first" }]);
  assert.deepEqual(store.all("SELECT * FROM groups"), [original]);
});
