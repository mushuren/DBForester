import { removalInventory, removeConnectionFiles } from "../src/core/file-cleanup.js";
import { removeReview } from "../src/shared/admin-confirmation.js";
import { responseFor } from "../src/shared/confirmation.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { deferred, fixture } from "./harness.js";

test("deleting a connection removes its uploads and artifacts while preserving other connections", async (t) => {
  const f = await fixture(t), cid = f.connection(), other = f.connection("other");
  const own = await f.app.files.upload(cid, f.admin.user.id, "upload.json", Readable.from(['private data']));
  const artifact = await f.app.files.upload(cid, f.admin.user.id, "export.json", Readable.from(['export data']), "artifact");
  const retained = await f.app.files.upload(other, f.admin.user.id, "keep.json", Readable.from(['keep']));
  const result = await f.http.inject({ method: "DELETE", url: `/api/connections/${cid}`, headers: f.headers(f.admin),
    payload: { confirmation: responseFor(removeReview(f.app.store.access(f.admin.user, cid).connection,(await removalInventory(f.app,cid)).summary), "Test",true) } });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(f.app.store.get("SELECT id FROM connections WHERE id=?", cid), undefined);
  assert.equal(f.app.files.list(cid).length, 0);
  for (const file of [own, artifact]) await assert.rejects(fs.stat(path.join(f.app.files.root, file.id)), { code: "ENOENT" });
  assert.equal(await fs.readFile((await f.app.files.resolve(other, retained.id)).path, "utf8"), "keep");
});

test("deletion waits for uploads and rejects uploads queued behind it", async (t) => {
  const f = await fixture(t), cid = f.connection(), started = deferred(), release = deferred();
  const upload = f.app.files.upload(cid, f.admin.user.id, "slow", Readable.from((async function* () {
    started.resolve(); yield 'part'; await release.promise; yield 'end';
  })()));
  await started.promise;
  const removed = removeConnectionFiles(f.app,cid,()=>f.admin.user,async()=>{}, () => { f.app.store.run("DELETE FROM connections WHERE id=?", cid); });
  const late = assert.rejects(f.app.files.upload(cid, f.admin.user.id, "late", Readable.from(['late'])), { code: "CONNECTION_NOT_FOUND" });
  release.resolve();
  const file = await upload;
  await removed; await late;
  await assert.rejects(fs.stat(path.join(f.app.files.root, file.id)), { code: "ENOENT" });
  assert.deepEqual(await fs.readdir(f.app.files.root), []);
});

test("filesystem failure retains the connection and file records for a safe retry", async (t) => {
  const f = await fixture(t), cid = f.connection(), fid = randomUUID();
  const target = path.join(f.app.files.root, fid);
  await fs.mkdir(target); // unlink must reject a directory on every supported platform.
  f.app.store.run("INSERT INTO files VALUES (?,?,?,?,?,?,?,?)", fid, cid, f.admin.user.id, "blocked", fid, 0, "upload", 1);
  const remove = async () => f.http.inject({ method: "DELETE", url: `/api/connections/${cid}`, headers: f.headers(f.admin),
    payload: { confirmation: responseFor(removeReview(f.app.store.access(f.admin.user, cid).connection,(await removalInventory(f.app,cid)).summary), "Test",true) } });
  const failed = await remove();
  assert.equal(failed.statusCode, 409, failed.body);
  assert.equal(failed.json().error.code, "FILE_DELETE");
  assert.ok(f.app.store.get("SELECT id FROM connections WHERE id=?", cid));
  assert.equal(f.app.files.list(cid).length, 1);
  await fs.rmdir(target);
  assert.equal((await remove()).statusCode, 200); // missing files are also retryable.
});

test("deletion rechecks active tasks after waiting for a file operation", async (t) => {
  const f = await fixture(t), cid = f.connection(), entered = deferred(), release = deferred();
  const held = f.app.files.withConnections([cid], async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  let removed = false;
  const pending = removeConnectionFiles(f.app,cid,()=>{f.app.store.assertIdle(cid);return f.admin.user;},async()=>{},()=>{removed=true;});
  const denied = assert.rejects(pending, { code: "TASK_BUSY" });
  f.app.store.saveTask({ id: randomUUID(), connection_id: cid, actor_id: f.admin.user.id, kind: "tool", state: "queued", created_at: 1, updated_at: 1 });
  release.resolve(); await held; await denied;
  assert.equal(removed, false);
});

test("invalid managed paths never remove unrelated files", async (t) => {
  const f = await fixture(t), cid = f.connection(), fid = randomUUID();
  const retained = path.join(f.dataDir, "retained.txt");
  await fs.writeFile(retained, "keep");
  f.app.store.run("INSERT INTO files VALUES (?,?,?,?,?,?,?,?)", fid, cid, f.admin.user.id, "invalid", "../retained.txt", 4, "upload", 1);
  await assert.rejects(removeConnectionFiles(f.app,cid,()=>f.admin.user,async()=>{}, () => assert.fail("must not remove connection")), { code: "FILE_PATH" });
  assert.equal(await fs.readFile(retained, "utf8"), "keep");
});


test("UX-012 connection removal requires extra consent and detects a replacement with equal count and bytes",async t=>{
  const f=await fixture(t),cid=f.connection(),{files,store}=f.app;
  const headers=f.headers(f.admin),url="/api/connections/"+cid;
  const c=store.access(f.admin.user,cid).connection;
  const add=()=>files.upload(cid,f.admin.user.id,"same.archive",Readable.from(["test"]));
  const remove=(confirmation:unknown)=>f.http.inject({method:"DELETE",url,headers,payload:{confirmation}});
  const inventory=async()=>(await f.http.inject({method:"GET",url:url+"/removal-review",headers})).json().inventory;
  const a=await add(),before=await inventory();
  assert.equal(before.count,1);assert.equal(before.bytes,4);
  assert.equal((await remove(responseFor(removeReview(c),c.name))).statusCode,409);
  const old=removeReview(c,before);
  assert.equal((await remove(responseFor(old,c.name,false))).statusCode,409);
  const lease=await files.download(cid,a.id,()=>{});
  assert.equal((await remove(responseFor(old,c.name,true))).json().error.code,"FILE_BUSY");
  lease.release();
  await fs.unlink(path.join(files.root,a.id));store.run("DELETE FROM files WHERE id=?",a.id);
  const b=await add(),after=await inventory();
  assert.equal(after.count,before.count);assert.equal(after.bytes,before.bytes);
  assert.notEqual(after.digest,before.digest);
  assert.equal((await remove(responseFor(old,c.name,true))).json().error.code,"CONFIRMATION_CHANGED");
  assert.equal((await files.resolve(cid,b.id)).id,b.id);
  const samePath=path.join(files.root,b.id);
  await fs.writeFile(samePath,"next");
  await fs.utimes(samePath,1,1);
  assert.equal((await remove(responseFor(removeReview(c,after),c.name,true))).json().error.code,"CONFIRMATION_CHANGED");
  assert.equal(await fs.readFile(samePath,"utf8"),"next");
  const result=await remove(responseFor(removeReview(c,await inventory()),c.name,true));
  assert.equal(result.statusCode,200,result.body);
  assert.equal(store.get("SELECT COUNT(*) n FROM audit WHERE action='file.delete'")?.n,1);
  assert.equal(store.get("SELECT COUNT(*) n FROM audit WHERE action='connection.delete'")?.n,1);
});
