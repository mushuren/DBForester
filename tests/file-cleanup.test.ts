import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {Readable} from "node:stream";
import {deferred,fixture} from "./harness.js";
import {responseFor} from "../src/shared/confirmation.js";
import {reconcileRemovals} from "../src/core/file-cleanup.js";

async function setup(t:TestContext) {
  const f=await fixture(t),cid=f.connection(),{files,store}=f.app,actor=f.admin.user.id;
  const add=()=>files.upload(cid,actor,"backup.archive",Readable.from(["synthetic-only"]));
  function call(ids:string[],preview:boolean,confirmation?:unknown,session=f.admin){
    return f.http.inject({method:"POST",url:"/api/connections/test/files/cleanup"+(preview?"-preview":""),
      headers:f.headers(session),payload:{file_ids:ids,confirmation}});
  }
  const review=async(ids:string[])=>{
    const res=await call(ids,true);
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  };
  const confirm=async(ids:string[])=>responseFor((await review(ids)).rule,"Test",true);
  return {f,cid,files,store,actor,add,call,review,confirm};
}
test("UX-012 only a live platform admin may clear the exact reviewed files",async t=>{
  const {f,cid,files,store,add,call,confirm,review}=await setup(t);
  const a=await add(),b=await add(),ids=[a.id];
  const user=await f.app.auth.add("connection-admin","regression-password",false);
  const session=await f.app.auth.login(user.username,"regression-password");
  store.run('INSERT INTO grants VALUES(?,?,?)',cid,user.id,'admin');
  const proof=await confirm(ids);
  for(const preview of [true,false])assert.equal((await call(ids,preview,preview?undefined:proof,session)).statusCode,403);
  assert.equal((await call([b.id],false,proof)).statusCode,409);
  assert.equal((await call(ids,false,{...proof,scope:false})).statusCode,409);
  assert.equal((await call(ids,false)).statusCode,409);
  const c=await add();
  assert.equal((await call(ids,false,proof)).statusCode,409);
  const signed=await confirm(ids);
  const lease=await files.download(cid,a.id,()=>{});
  assert.match((await review(ids)).files[0].blocked,/下载/);
  assert.equal((await call(ids,false,signed)).statusCode,409);
  lease.release();
  const result=await call(ids,false,await confirm(ids));
  assert.deepEqual(result.json().deleted,ids);
  assert.equal(result.json().bytes,a.size);
  assert.equal(files.list(cid).length,2);
  await assert.rejects(fs.stat(path.join(files.root,a.id)),{code:"ENOENT"});
  assert.equal((await files.resolve(cid,c.id)).id,c.id);
  assert.equal((await call(ids,false,signed)).statusCode,409);
  const audit=store.get("SELECT * FROM audit WHERE action='file.delete'")!;
  assert.equal(JSON.parse(audit.file_event).file_id,a.id);
  assert(!JSON.stringify(audit).includes("synthetic-only"));
});
test("UX-012 check every task reference, including older unknown jobs and paired artifacts",async t=>{
  const {cid,store,actor,add,call,review,confirm}=await setup(t);
  const a=await add(),b=await add(),ids=[a.id],proof=await confirm(ids);
  for(let i=0;i<150;i++)store.saveTask({id:"filler"+i,kind:'tool',actor_id:actor,connection_id:cid,created_at:2,state:'succeeded',updated_at:2});
  for(const state of ['queued','running','cancelling','unknown','needs_verification','needs_recovery'] as const){
    for(const key of ['query_file_id','fields_file_id','oplog_file_id','manifest_file_id','input_file_id']){
      store.saveTask({id:'old',kind:'tool',actor_id:actor,connection_id:cid,created_at:1,updated_at:1,state,
        spec:key==='input_file_id'?{input_file_id:a.id}:{options:{[key]:a.id}}});
      assert.match((await review(ids)).files[0].blocked,/任务/);
      assert.equal((await call(ids,false,proof)).statusCode,409);
    }
  }
  store.run("UPDATE tasks SET state='succeeded' WHERE id='old'");
  for(const [i,file] of [a,b].entries()){
    store.run('UPDATE file_sources SET purpose=?,snapshot=? WHERE file_id=?',i?'backup':'manifest',
      JSON.stringify({connection_id:cid,job_id:'old',paired:true}),file.id);
  }
  assert.match((await review(ids)).files[0].blocked,/归档和清单/);
  const pair=[a.id,b.id];
  const res=await call(pair,false,await confirm(pair));
  assert.equal(res.json().deleted.length,2);
});
test("UX-012 a queued cleanup sees newly submitted tasks and revoked permissions",async t=>{
  const {f,cid,files,store,actor,add,call,confirm}=await setup(t);
  const a=await add(),ids=[a.id],proof=await confirm(ids);
  for(const revoke of [false,true]){
    const entered=deferred(),release=deferred();
    const lock=files.withConnections([cid],async()=>{entered.resolve();await release.promise;});
    await entered.promise;
    const pending=call(ids,false,proof).then(r=>r.statusCode);
    await new Promise(resolve=>setTimeout(resolve,30));
    if(revoke)store.run("UPDATE members SET is_admin=0 WHERE id=?",f.admin.user.id);
    else store.saveTask({id:'other',actor_id:actor,connection_id:cid,kind:'tool',created_at:1,updated_at:1,state:'queued',spec:{input_file_id:a.id}});
    release.resolve();await lock;
    assert.equal(await pending,revoke?403:409);
    store.run("DELETE FROM tasks WHERE id='other'");
    assert.equal(files.list(cid).length,1);
  }
});
test("UX-012 partial cleanup, safe retry, restart uncertainty and no replay",async t=>{
  const {cid,files,actor,store,add,call,confirm}=await setup(t);
  const ids=(await Promise.all([add(),add(),add()])).map(a=>a.id).sort();
  const original=fs.unlink;
  const hook=t.mock.method(fs,"unlink",async(file:string)=>{
    if(path.basename(file)===ids[1])throw new Error("synthetic filesystem failure");
    return original(file);
  });
  const result=await call(ids,false,await confirm(ids));
  hook.mock.restore();
  assert.deepEqual(result.json().deleted,[ids[0]]);
  assert.equal(result.json().failed[0].id,ids[1]);
  assert.deepEqual(result.json().remaining,[ids[2]]);
  assert.equal(files.list(cid).length,2);
  for(const id of ids.slice(1))store.run("INSERT OR REPLACE INTO file_removals VALUES(?,?,?,?,?,?,?,?)",id,cid,actor,14,"pending",2,28,"pending");
  await fs.unlink(path.join(files.root,ids[1]));
  await reconcileRemovals(store,files.root);
  await reconcileRemovals(store,files.root);
  assert.equal(files.list(cid).length,1);
  assert.equal((await files.resolve(cid,ids[2])).id,ids[2]);
  assert.equal(store.get("SELECT count(*) n FROM audit WHERE outcome='unknown'")?.n,2);
  assert.equal((await call([ids[2]],false,await confirm([ids[2]]))).json().deleted.length,1);
});

test("UX-012 reject same-size file replacement, display deleted artifacts and retain historical logs",async t=>{
  const {f,cid,files,store,actor,add,call,confirm}=await setup(t);
  const a=await add(),ids=[a.id],old=await confirm(ids);
  const file=path.join(files.root,a.id);
  await fs.writeFile(file,"different-data");
  await fs.utimes(file,20,20);
  assert.equal((await call(ids,false,old)).statusCode,409);
  assert.equal(await fs.readFile(file,'utf8'),"different-data");
  store.saveTask({id:"done",actor_id:actor,connection_id:cid,kind:"tool",state:"succeeded",created_at:1,updated_at:1,
    artifacts:[a],log:"preserve"});
  assert.equal((await call(ids,false,await confirm(ids))).statusCode,200);
  const job=(await f.http.inject({method:'GET',url:'/api/connections/test/jobs/done',headers:f.headers(f.admin)})).json().job;
  assert.equal(job.artifacts[0].removal_status,'deleted');
  assert.equal(job.log,'preserve');
  assert(!store.task(cid,'done').artifacts[0].removal_status);
});
