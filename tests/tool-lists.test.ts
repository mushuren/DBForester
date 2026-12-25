import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fixture } from './harness.js';
import { randomUUID } from 'node:crypto';
import { metadata } from '../src/core/tool-options.js';

test('tool status requests share bounded probes and never expose executable paths', async t => {
  const { app: { tools } } = await fixture(t);
  const calls: boolean[] = [];
  let active = 0, peak = 0;
  Object.assign(tools, { detect: async (name: string, refresh: boolean) => {
    calls.push(refresh);
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve));
    active--;
    return { available: name !== 'mongodump', executable: 'internal-path' };
  } });
  const [first, second] = await Promise.all([tools.statuses(), tools.statuses()]);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map(tool => tool.name), metadata.map(tool => tool.name));
  assert.equal(first.find(tool => tool.name === 'mongodump')?.available, false);
  assert(!JSON.stringify(first).includes('internal-path'));
  assert(peak <= 2);
  assert.deepEqual(calls, metadata.map(() => false));
  calls.length = 0;
  await Promise.all([tools.statuses(), tools.statuses(true), tools.statuses(true)]);
  assert.deepEqual(calls, [...metadata.map(() => false), ...metadata.map(() => true)]);
  assert(peak <= 2);
});

test('UX-012 more than 1000 jobs, tied timestamps, new insertions, summaries and exact lookup',async t=>{
  const f=await fixture(t),cid=f.connection(),store=f.app.store;
  const add=(id:string)=>store.saveTask({id,connection_id:cid,actor_id:f.admin.user.id,kind:'tool',state:'succeeded',
    created_at:5,updated_at:5,tool:'mongodump',spec:{database:'test'},log:'only-in-details',artifacts:[]});
  store.transaction(()=>{for(let i=0;i<1005;i++)add(String(i).padStart(4,'0'));});
  const read=async(q:string)=>{
    const r=await f.http.inject({method:'GET',url:'/api/connections/test/jobs'+q,headers:f.headers(f.admin)});
    assert.equal(r.statusCode,200);return r.json();
  };
  assert.equal((await read('')).jobs.length,100);
  const first=await read('?paged=true');
  assert.equal(first.jobs.length,20);
  assert(!JSON.stringify(first).includes('only-in-details'));
  add('0000a');
  let ids=first.jobs.map((x:any)=>x.id),cursor=first.next_cursor;
  while(cursor){
    const page=await read('?limit=100&cursor='+cursor);
    ids=ids.concat(page.jobs.map((x:any)=>x.id));cursor=page.next_cursor;
  }
  assert.equal(new Set(ids).size,1005);
  assert.equal(ids.length,1005);assert.equal(ids.at(-1),'0000');
  assert.equal((await read('/0000')).job.log,'only-in-details');
  assert.equal((await read('?job_id=0000a&state=succeeded&from=5&to=6&tool=mongodump')).jobs.length,1);
  assert.equal((await read('?state=running')).jobs.length,0);
});

test('UX-012 file pagination, search, access boundaries, missing files and source masking',async t=>{
  const f=await fixture(t),{files,store}=f.app,cid=f.connection(),other=f.connection("other","Secret source");
  const member=await f.app.auth.add("files","regression-password",false);
  const session=await f.app.auth.login("files","regression-password");
  const original=await files.upload(other,f.admin.user.id,"sample.gz",Readable.from(["test"]));
  const copied=await files.copy(other,original.id,cid,f.admin.user.id);
  const get=(q:string,auth=f.admin)=>f.http.inject({method:"GET",url:"/api/connections/test/files"+q,headers:f.headers(auth)});
  assert.equal((await get('?paged=true',session)).statusCode,404);
  store.run('INSERT INTO grants VALUES(?,?,?)',cid,member.id,'admin');
  const hidden=(await get('/'+copied.id+'/metadata',session)).json().file;
  assert.equal(hidden.restricted,true);
  assert.equal(hidden.origin,undefined);assert.equal(hidden.parent_id,undefined);
  assert.equal((await get('/'+original.id+'/metadata',session)).statusCode,404);
  const job='private-job-id';
  store.run("UPDATE file_sources SET snapshot=json_set(snapshot,'$.job_id',?) WHERE file_id=?",job,copied.id);
  assert.equal((await get('?job_id=private',session)).json().files.length,0);
  assert.equal((await get('?job_id=private')).json().files.length,1);
  store.run('INSERT INTO grants VALUES(?,?,?)',other,member.id,'admin');
  assert.equal((await get('?job_id=private',session)).json().files[0].origin.job_id,job);
  store.transaction(()=>{
    for(let i=0;i<1002;i++){
      const id=randomUUID();
      store.run('INSERT INTO files VALUES(?,?,?,?,?,?,?,?)',id,cid,member.id,'duplicate.gz',id,2,'upload',2);
    }
  });
  const page=(await get('?category=other&search=duplicate&to=3&from=1&limit=50')).json();
  assert.deepEqual(page.total,{count:1003,bytes:2008});
  assert.deepEqual(page.filtered,{count:1002,bytes:2004});
  assert.equal(page.files.length,50);
  assert(page.files.every((file:any)=>file.unavailable));
  const next=(await get('?category=other&search=duplicate&limit=50&cursor='+page.next_cursor)).json();
  assert.equal(new Set([...page.files,...next.files].map(r=>r.id)).size,100);
  const found=(await get('?category=copy&search='+copied.id,session)).json();
  assert.equal(found.can_delete,false);
  assert.equal(found.files[0].size,4);
  assert.equal(found.files[0].unavailable,undefined);
});

test('UX-012 copy rechecks both connection grants when a waiting operation resumes',async t=>{
  const f=await fixture(t),{store,files}=f.app,from=f.connection('from'),to=f.connection('to');
  const user=await f.app.auth.add('copy','regression-password',false);
  const session=await f.app.auth.login('copy','regression-password');
  const file=await files.upload(from,f.admin.user.id,'sample',Readable.from(['safe']));
  for(const key of [from,to])store.run('INSERT INTO grants VALUES(?,?,?)',key,user.id,'admin');
  const original=files.resolve.bind(files);
  files.resolve=async(cid,id)=>{
    const entry=await original(cid,id);
    store.run('DELETE FROM grants WHERE connection_id=? AND user_id=?',from,user.id);
    return entry;
  };
  const result=await f.http.inject({method:'POST',url:'/api/connections/to/files/copy',headers:f.headers(session),
    payload:{source_connection_id:from,file_id:file.id}});
  assert.equal(result.statusCode,404);
  assert.equal(files.list(to).length,0);
});

test('UX-012 cleanup counts include off-page downloads, task inputs and pending artifacts without scanning file contents',async t=>{
  const f=await fixture(t),{files,store}=f.app,cid=f.connection(),actor=f.admin.user.id;
  const ids:string[]=[];
  for(let i=0;i<24;i++){
    const file=await files.upload(cid,actor,'sample.json',Readable.from(['x']));
    ids.push(file.id);
    store.run("UPDATE files SET created_at=? WHERE id=?",i+1,file.id);
  }
  const lease=await files.download(cid,ids[1],()=>{});
  t.after(lease.release);
  store.saveTask({id:'pending',kind:'tool',state:'unknown',connection_id:cid,actor_id:actor,
    created_at:1,updated_at:1,spec:{input_file_id:ids[0],options:{fields_file_id:ids[1]}}});
  store.run("UPDATE file_sources SET snapshot=? WHERE file_id=?",JSON.stringify({connection_id:cid,job_id:'pending'}),ids[2]);
  const read=async(query:string)=>{
    const res=await f.http.inject({method:'GET',url:'/api/connections/'+cid+'/files?paged=true'+query,headers:f.headers(f.admin)});
    assert.equal(res.statusCode,200);return res.json();
  };
  const inspect=t.mock.method(files,'resolve');
  const page=await read('&category=upload&candidates=true');
  assert.equal(inspect.mock.callCount(),20);
  assert.equal(page.files.length,20);
  assert(page.files.every((file:any)=>!file.blocked));
  assert.deepEqual(page.candidates,{in_use:3,selectable:21});
  assert.deepEqual((await read('&candidates=true&to=3')).candidates,{in_use:2,selectable:0});
  assert.deepEqual((await read('&candidates=true&category=none')).candidates,{in_use:0,selectable:0});
  assert.equal((await read('')).candidates,undefined);
  store.run("UPDATE tasks SET state='succeeded' WHERE id='pending'");
  assert.deepEqual((await read('&candidates=true')).candidates,{in_use:1,selectable:23});
  lease.release();
  assert.deepEqual((await read('&candidates=true')).candidates,{in_use:0,selectable:24});
});
