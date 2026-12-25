import test from 'node:test';
import assert from 'node:assert/strict';
import { exportScopeLabel } from '../../src/web/features/tools/toolStatus';
import { parseNative } from '../../src/shared/document-query';
import { matches,responseFor } from '../../src/shared/confirmation';
import { exportReview,planExport } from '../../src/shared/query-export';

test('UX-016 task summary uses only scope metadata, never predicate contents',()=>{
  const scope={range:'original' as const,filtered:true,field_count:3,skip:5,limit:10,filter:{name:'private'}};
  assert.equal(exportScopeLabel(scope),'保留原查询范围 · 已筛选 · 3 个字段 · 跳过 5 条 · 上限 10 条');
  assert.equal(exportScopeLabel({range:'all',filtered:false,field_count:null,skip:0,limit:0}),
    '全部匹配结果 · 无筛选条件 · 全部字段 · 跳过 0 条 · 无上限');
});

test('UX-016 original and all keep the same typed predicate, included fields and compound sort',()=>{
  const q=parseNative('db.items.find({id:ObjectId("61f4055b0c0b0c6985e898c5"),created:ISODate("2025-02-15"),n:{$numberLong:"9007199254740995"}},{name:1}).sort({z:-1,a:1}).skip(2).limit(3)','db');
  const original=planExport({...q,range:'original'}),all=planExport({...q,range:'all'});
  assert.ok(!('reason' in original) && !('reason' in all));
  assert.deepEqual(original.fields,['_id','name']);
  assert.deepEqual(original.filter,q.command.filter);
  assert.deepEqual(original.sort,{z:-1,a:1});
  assert.equal(original.spec.options?.skip,2);
  assert.equal(original.spec.options?.limit,3);
  assert.deepEqual(all.spec.options,{type:'json',native_options:{jsonFormat:'canonical',assertExists:true},fields:['_id','name'],sort:{z:-1,a:1}});
  assert.equal(all.filter,original.filter);
  assert.ok(!JSON.stringify(original.spec).includes('9007199254740995'));
});

test('UX-016 ambiguous fields, changed comparison rules and computed results cannot widen scope',()=>{
  for (const command of [{aggregate:'items',pipeline:[]},{find:'items',collation:{locale:'fr'}},
    {find:'items',hint:'index'},{find:'items',sort:{name:{$meta:'textScore'}}},
    ...[{'profile.name':1},{'name,secret':1},{_id:0,name:1},{name:'$value'},{secret:0}].map(projection=>({find:'items',projection}))])
    for(const range of ['all','original'] as const)
      assert.ok('reason' in planExport({database:'db',command,range}));
});

test('UX-016 range, target, predicate and revision changes invalidate manual confirmation',()=>{
  const connection={id:'cid',name:'test',runtime_revision:1};
  const input={database:'db',command:{find:'items',filter:{n:3}},range:'original' as const,connection_revision:1,target_revision:'target'};
  const proof=responseFor(exportReview(connection,input));
  for (const override of [{range:'all' as const},{database:'other'},{command:{find:'items',filter:{n:4}}},{connection_revision:2},{target_revision:'other'}])
    assert.equal(matches(exportReview(connection,{...input,...override}),proof),false);
});
