import assert from 'node:assert/strict';
import test from 'node:test';
import { accessGroups, accessSummary, operationLabels, permissionModel, permissionPath } from '../../src/web/shared/workspace/permissionModel.ts';
import { featureDecisions, type PermissionReport } from '../../src/shared/permissions.ts';
import { ReadCache } from '../../src/web/shared/api/readCache.ts';
const connection={id:'x',name:'X',role:'admin' as const,read_only:false,runtime_revision:1};
const target={database:'a',collection:'x'};
const context={...connection,...target,status:'confirmed' as const,checks:[{...target,allowed:['collection/find']}]};
const data:PermissionReport={...context,connection_id:'x',node:'',operations:featureDecisions(context),detected_at:20};
test('UX-007 stale, pending and mismatched permissions cannot authorize or leak identity',()=>{
  const model=permissionModel(connection,target,data,false,'');
  assert.equal(model.operations.find.state,'available');
  assert.equal(accessSummary(model.context,model.operations).state,'partial');
  assert.deepEqual(accessGroups.flatMap(g=>g.keys).sort(),Object.keys(operationLabels).sort());
  for(const change of [{node:'other'},{database:'b'},{collection:'y'},{runtime_revision:2},{connection_id:'y'}]){
    const result=permissionModel(connection,target,{...data,...change},false,'');
    assert.equal(result.report,undefined);
    assert.equal(result.operations.find.state,'failed');
  }
  const pending=permissionModel(connection,target,data,true,'');
  assert.equal(pending.operations.find.state,'checking');
  const error=permissionModel(connection,target,data,false,'offline');
  assert.equal(error.previousAt,20);
  assert.equal(error.operations.find.state,'failed');
  assert(!error.report);
});
test('UX-007 requests share scoped results and an explicit refresh updates the canonical key',async()=>{
  const path=permissionPath('x',{...target,related:[target,{database:'b',collection:'y'},{database:'b',collection:'y'}]});
  assert.equal(new URL(path,'http://localhost').searchParams.get('targets'),'[["b","y"]]');
  let now=0;
  const calls:string[]=[], cache=new ReadCache(async url=>{calls.push(url);return calls.length;},()=>now);
  await Promise.all([cache.ensure('scope',path),cache.ensure('scope',path)]);
  now=59999;
  await cache.ensure('scope',path);
  assert.equal(calls.length,1);
  now++;
  await cache.ensure('scope',path);
  await cache.ensure('scope',path,0,path+'&refresh=true');
  assert.deepEqual(calls,[path,path,path+'&refresh=true']);
  assert.equal(cache.snapshot('scope',path).data,3);
  assert.equal(cache.snapshot('other-login',path).data,undefined);
});
