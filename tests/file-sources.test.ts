import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { Store, type Task } from "../src/core/store.js";
import { fixture } from "./harness.js";

test("UX-012 task origin is captured at submission, preserved across copies and excludes credentials", async t=>{
  const f=await fixture(t), {store,files,vault}=f.app;
  const actor=f.admin.user.id,cid=f.connection(),other=f.connection("other");
  store.run("UPDATE connections SET environment_name='测试',environment_color='green',secret=? WHERE id=?",
    vault.encrypt({uri:"mongodb://dbuser:private123@127.0.0.1:39999/demo?authSource=authdb",options:{}}),cid);
  const task:Task={id:"job",connection_id:cid,actor_id:actor,kind:"tool",state:"running",
    spec:{tool:"mongodump",database:"books",options:{query:"private-query"}},recovery:{kind:"sharded"},created_at:1,updated_at:1};
  store.saveTask(task);
  files.sources.capture(task,store.access(f.admin.user,cid).connection);
  store.run("UPDATE connections SET name='changed',updated_at=2 WHERE id=?",cid);
  const target=path.join(f.dataDir,"synthetic");
  await fs.writeFile(target,"archive");
  const artifact=await files.register(task,"backup","backup.archive",target);
  const copy=await files.copy(cid,artifact.id,other,actor);
  const source=store.get("SELECT * FROM file_sources WHERE file_id=?",artifact.id)!;
  const copied=store.get("SELECT * FROM file_sources WHERE file_id=?",copy.id)!;
  assert.equal(copied.snapshot,source.snapshot);
  assert.equal(copied.parent_id,artifact.id);
  assert.equal(copied.generated_at,source.generated_at);
  assert.equal(copied.purpose,"backup");
  const info=JSON.parse(copied.snapshot);
  assert.equal(info.job_id,"job");
  assert.equal(info.name,"Test");
  assert.equal(info.environment.name,"测试");
  assert.equal(info.database,"books");
  assert.equal(info.paired,true);
  assert.equal(info.target_address,"127.0.0.1:39999");
  assert.ok(info.source_id);
  assert.doesNotMatch(source.snapshot,/dbuser|private|authdb/);
  const upload=await files.upload(cid,actor,"backup.archive",Readable.from(["data"]));
  assert.equal(files.sources.copy(cid,upload.id).purpose,"upload");
});

test("UX-012 legacy migration links exact unambiguous tool artifacts only and is idempotent",async t=>{
  const f=await fixture(t), {store,files}=f.app;
  const cid=f.connection(),other=f.connection("other"), actor=f.admin.user.id;
  const items=await Promise.all(['a','b','c','d','e'].map(x=>files.upload(cid,actor,"backup.archive",Readable.from([x]),"artifact")));
  const job:Task={id:"oldjob",connection_id:cid,actor_id:actor,kind:"tool",state:"succeeded",created_at:1,updated_at:1,
    spec:{tool:"mongodump",database:"old"},artifacts:[items[0],items[1].id,{file_id:items[2].id},items[3]]};
  store.saveTask(job);
  store.saveTask({...job,id:"conflict",artifacts:[items[3]]});
  store.saveTask({...job,id:"unrelated",connection_id:other,artifacts:[items[4]]});
  store.db.exec("DROP TABLE file_sources; DROP TABLE task_sources; DELETE FROM state WHERE key='file_origins_migrated'");
  for(let i=0;i<2;i++)new Store(f.dataDir,f.app.instance.id).close();
  assert.equal(store.get("SELECT COUNT(*) n FROM file_sources")?.n,5);
  for(const [i,item] of items.entries()){
    const meta=files.sources.copy(cid,item.id);
    assert.equal(meta.origin?.job_id,i<3?"oldjob":undefined);
    assert.equal(meta.purpose,"other");
    assert.equal(meta.origin?.name,undefined);
  }
});
