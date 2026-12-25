import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test,{type TestContext} from 'node:test';
import { BSON,Long,type MongoClient } from 'mongodb';
import { fixture } from './harness.js';
import { canonicalFilter,queryFilename,writeQueryFile } from '../src/core/private-query.js';
import { AppError } from '../src/core/errors.js';
import { id,now,type Task } from '../src/core/store.js';
import { exportReview } from '../src/shared/query-export.js';
import { responseFor,toolReview } from '../src/shared/confirmation.js';

const marker='personal-condition-48152';
const filter={name:marker,due:{$date:{$numberLong:'1700000000000'}},n:{$numberLong:'9007199254740995'}};

async function setup(t:TestContext) {
  const f=await fixture(t);
  f.app.tools.start();
  const headers=f.headers(f.admin), url='/api/connections';
  const connection=(await f.http.inject({method:'POST',url,headers,payload:{name:'test',uri:'mongodb://127.0.0.1:1',read_only:true}})).json().connection;
  const base=url+'/'+connection.id;
  const target=(await f.http.inject({method:'GET',url:base+'/document-target?database=lib&collection=books',headers})).json();
  const input={database:'lib',command:{find:'books',filter,limit:1,projection:{name:1}},range:'original' as const,
    connection_revision:connection.runtime_revision,target_revision:target.revision};
  const proof=responseFor(exportReview(connection,input));
  const send=(changes:object={})=>f.http.inject({method:'POST',url:base+'/jobs/query-export',headers,payload:{...input,confirmation:proof,...changes}});
  const finish=async(jid:string)=>{
    for(let i=0;i<500;i++) {
      const job=f.app.store.task(connection.id,jid);
      assert.ok(!JSON.stringify(job).includes(marker));
      if (!['running','queued','cancelling'].includes(job.state)) return job;
      await delay(30);
    }
    throw new Error('tool task did not finish');
  };
  // Avoid launching an installed tool or opening a network connection in a unit test.
  Object.assign(f.app.tools,{detect:async()=>({available:true,executable:'unreachable-test-tool'})});
  const work=path.join(f.dataDir,'work');
  return {f,connection,base,headers,send,finish,work};
}

test('UX-016 preserves BSON precision and refuses a missing or invalid private query',async t=>{
  const value=BSON.EJSON.parse(canonicalFilter(filter),{relaxed:false});
  assert.ok(value.n.equals(Long.fromString('9007199254740995')));
  assert.equal(value.due.getTime(),1700000000000);
  assert.throws(()=>canonicalFilter({id:{$oid:'not-an-id'}}),/无法无损/);
  const f=await fixture(t);
  await assert.rejects(writeQueryFile(f.dataDir,undefined),/已丢失/);
  await assert.rejects(fs.stat(path.join(f.dataDir,queryFilename)));
});

test('UX-016 requires confirmation of an equivalent query on the same collection revision',async t=>{
  const {f,send,connection}=await setup(t);
  assert.equal((await send({confirmation:undefined})).statusCode,409);
  assert.equal((await send({range:'all'})).statusCode,409);
  assert.equal((await send({command:{find:'books',projection:{'p.a':1}}})).statusCode,422);
  assert.equal((await send({connection_revision:0})).statusCode,409);
  await f.app.targets.run(f.app.store.access(f.admin.user,connection.id).connection,'lib','drop',{drop:'books'},undefined,async()=>true);
  assert.equal((await send()).statusCode,409);
  assert.deepEqual(f.app.store.tasks(connection.id),[]);
});

test('UX-016 CLI and stored jobs never contain an inline predicate, including manual exports',async t=>{
  const {f,send,connection,finish,work,headers,base}=await setup(t);
  const invocations:{args:string[];query:string;job:Task}[]=[];
  Object.assign(f.app.tools,{execute:async(task:Task,args:string[],directory:string)=>{
    const query=await fs.readFile(path.join(directory,queryFilename),'utf8');
    invocations.push({args,query,job:task});
    await fs.writeFile(path.join(directory,'output'),'{}');
  }});
  const response=await send();
  assert.equal(response.statusCode,200,response.body);
  assert.ok(!response.body.includes(marker));
  const spec={tool:'mongoexport',database:'lib',collection:'books',options:{query:filter}};
  const manual=async()=>f.http.inject({method:'POST',url:base+'/jobs',headers,
    payload:{...spec,confirmation:responseFor(toolReview(connection,spec))}});
  for (let i=0;i<2;i++){
    const start=i?await manual():response;
    assert.equal(start.statusCode,200,start.body);
    const done=await finish(start.json().id);
    assert.equal(done.state,'succeeded',done.error);
    assert.equal(done.spec.options.query,undefined);
    const {args,query}=invocations[i];
    assert.ok(args.includes('--queryFile='+path.join(work,done.id,queryFilename)));
    assert.ok(!args.join(' ').includes(marker) && !args.some(arg=>arg.startsWith('--query=')));
    assert.ok(query.includes(marker));
    if (!i) {
      assert.ok(args.includes('--assertExists'));
      assert.ok(args.includes('--jsonFormat=canonical'));
      assert.equal(done.export_scope.limit,1);
    }
    await assert.rejects(fs.stat(path.join(work,done.id,queryFilename)));
  }
  assert.ok(!JSON.stringify(f.app.store.tasks(connection.id)).includes(marker));
});

test('UX-016 an export cannot publish a file from a target changed while the worker was running',async t=>{
  const {f,send,connection,finish,work}=await setup(t);
  Object.assign(f.app.tools,{execute:async(_:Task,_args:string[],directory:string)=>{
    await fs.writeFile(path.join(directory,'output'),'{}');
    const row=f.app.store.access(f.admin.user,connection.id).connection;
    await f.app.targets.run(row,'lib','drop',{drop:'books'},undefined,async()=>true);
  }});
  const reply=await send();
  const task=await finish(reply.json().id);
  assert.equal(task.state,'failed');
  assert.match(task.error,/已变更/);
  assert.ok(!task.artifacts.some((a:{name:string})=>a.name==='export.json'));
  await assert.rejects(fs.stat(path.join(work,task.id,queryFilename)));
});

test('UX-016 revoked read access prevents tool launch and removes the private file',async t=>{
  const {f,send,finish,work}=await setup(t);
  f.app.connections.get=async()=>({} as MongoClient);
  f.app.connections.permissions.detect=async()=>({status:'confirmed',detected_at:Date.now(),
    authorization:{users:[],roles:[],privileges:[]}});
  const result=await send();
  assert.equal(result.statusCode,200,result.body);
  const job=await finish(result.json().id);
  assert.equal(job.state,'failed');
  assert.match(job.error,/权限|listCollections/);
  assert.equal(job.execution_started,undefined);
  await assert.rejects(fs.stat(path.join(work,job.id,queryFilename)));
});

test('UX-016 locked work directory does not strand the job or leak a predicate',async t=>{
  const {f,send,finish,work}=await setup(t);
  Object.assign(f.app.tools,{execute:async()=>{throw new AppError(422,'TOOL_EXIT','工具执行失败。');}});
  const remove=fs.rm.bind(fs);
  const locked=t.mock.method(fs,'rm',async (file:string,options:Parameters<typeof fs.rm>[1])=>{
    if(path.dirname(String(file))===work) throw Object.assign(new Error('locked'),{code:'EBUSY'});
    return remove(file,options);
  });
  const reply=await send();
  const task=await finish(reply.json().id);
  locked.mock.restore();
  assert.equal(task.state,'failed');
  await assert.rejects(fs.stat(path.join(work,task.id,queryFilename)));
  await assert.rejects(fs.stat(path.join(work,task.id,'connection.json')));
  // A previous shutdown can leave a locked file requiring another cleanup attempt.
  await f.app.tools.close();
  const file=await writeQueryFile(path.join(work,task.id),canonicalFilter(filter));
  f.app.store.setState('tool_cleanup',[task.id]);
  f.app.tools.start();
  await assert.rejects(fs.stat(file));
  assert.deepEqual(f.app.store.state('tool_cleanup'),[]);
});

test('UX-016 cancellation and restart remove query files without resubmission',async t=>{
  const {f,connection,work,send,finish}=await setup(t);
  let count=0;
  Object.assign(f.app.tools,{execute:async()=>{
    count++;
    throw new AppError(409,'TASK_CANCELLED','任务已取消。');
  }});
  const reply=await send();
  assert.equal(reply.statusCode,200,reply.body);
  const cancelled=await finish(reply.json().id);
  assert.equal(cancelled.state,'cancelled');
  await assert.rejects(fs.stat(path.join(work,cancelled.id,queryFilename)));
  await f.app.tools.close();
  const job={...cancelled,id:id(),state:'running' as const,updated_at:now()};
  f.app.store.saveTask(job);
  const directory=path.join(work,job.id);
  await fs.mkdir(directory,{recursive:true});
  const filename=await writeQueryFile(directory,canonicalFilter(filter));
  f.app.tools.start();
  await assert.rejects(fs.stat(filename));
  const recovered=f.app.store.task(connection.id,job.id);
  assert.equal(recovered.state,'cancelled');
  assert.match(recovered.error,/临时筛选条件已清理/);
  assert.equal(count,1);
});
