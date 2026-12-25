import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkPageCount, bulkResult } from '../../src/web/features/documents/bulkScope';
import { emptyWindow, type Snapshot } from '../../src/web/features/documents/resultModel';
import { commandReview, matches, responseFor } from '../../src/shared/confirmation';

test('UX-009 only reports page size for the reviewed target and current predicate',()=>{
  const target={database:'lib',collection:'books'},filter={status:'expired'};
  const data:Snapshot={...emptyWindow,query:{mode:'query',...target,command:{find:'books',filter,limit:1}},
    first:0,documents:[{_id:1}],loaded:1,offset:0,executedAt:1,duration:0,response:{}};
  assert.equal(bulkPageCount(data,25,target,filter,false),1);
  assert.equal(bulkPageCount(data,25,target,filter,true),undefined);
  assert.equal(bulkPageCount(data,25,target,{},false),undefined);
  assert.equal(bulkPageCount(data,25,{...target,collection:'new'},filter,false),undefined);
  assert.equal(bulkPageCount({...data,first:100,offset:100,loaded:101},25,target,filter,false),1);
});

test('UX-009 observed affected counts do not come from a preview or include unchanged rows',()=>{
  assert.equal(bulkResult({n:{$numberInt:'238'},nModified:{$numberLong:'236'}},false),'实际匹配 238 条，修改 236 条');
  assert.equal(bulkResult({n:0},true),'实际删除 0 条');
  assert.equal(bulkResult({matched:237},true),undefined);
  assert.equal(bulkResult(undefined,false),undefined);
});

test('UX-009 preview never replaces the destructive confirmation or binds a different filter',()=>{
  const c={id:'a',name:'office'};
  const review=(q:object)=>commandReview(c,{database:'library',command:{delete:'books',deletes:[{q,limit:0}]}});
  const all=review({}),some=review({a:1});
  assert.equal(some.action,'批量删除文档');
  assert.ok(!matches(all,responseFor(all,'books',false)));
  assert.ok(!matches(some,responseFor(all,'books',true)));
  assert.ok(matches(some,responseFor(some,'books')));
  const update=commandReview(c,{database:'library',command:{update:'books',updates:[{q:{a:1},multi:true,u:{$set:{b:1}}}]}});
  assert.equal(update.level,'text');
  assert.match(update.detail!,/跳过条数、返回上限和分页/);
});
