import test from 'node:test';
import assert from 'node:assert/strict';
import { blankConditions, nativeText, parseNative } from '../../src/shared/document-query';
import { planExport } from '../../src/shared/query-export';
import { conditionReader, visualForm } from '../../src/web/features/documents/filterDraft';
import { emptyCondition, ConditionError } from '../../src/web/features/documents/visualFilter';
import { bulkCommand, captureScope, checkScope } from '../../src/web/features/documents/bulkScope';
import { countCommand } from '../../src/web/features/documents/countModel';
import { matchesQuery } from '../../src/web/features/documents/resultModel';

const connection={id:'one',runtime_revision:4};
const target={database:'library',collection:'books'};
const draft={...blankConditions,filter:visualForm('{x:{$numberLong:"9223372036854775807"},price:{$gt:{$numberDecimal:"1.050"}}}'),
  projection:'{x:1}',sort:'{x:-1}',limit:1,skip:2};
const read=conditionReader(target,draft);

test('one resolved filter is used in find, plan, count, update, deletion, native and export',()=>{
  const query=read(),scope=captureScope(query,connection,'r');
  assert.equal(read(),query);
  const count=countCommand(target.collection,query.command);
  assert.deepEqual(count?.pipeline,[{$match:scope.filter},{$count:'matched'}]);
  assert.equal(query.command.filter,scope.filter);
  assert.equal(({explain:read().command}).explain.filter,scope.filter);
  assert.deepEqual(bulkCommand(scope,{remove:true}),{delete:'books',deletes:[{q:scope.filter,limit:0}]});
  const update={$set:{changed:true}};
  assert.deepEqual(bulkCommand(scope,{remove:false,update}),{update:'books',updates:[{q:scope.filter,u:update,multi:true}]});
  assert.deepEqual(parseNative(nativeText(query),target.database).command,query.command);
  for (const range of ['original','all'] as const) {
    const plan=planExport({...query,range});
    assert.ok(!('reason' in plan));
    assert.deepEqual(plan.filter,scope.filter);
    assert.deepEqual(plan.fields,['_id','x']);
    assert.deepEqual(plan.sort,{x:-1});
    assert.equal(plan.limit,range==='all'?0:1);
    assert.equal(plan.skip,range==='all'?0:2);
  }
});
test('a new draft cannot borrow a prior successful filter and an incomplete row cannot be submitted',()=>{
  const submitted=read(),before=JSON.stringify(submitted);
  const broken=conditionReader(target,{...draft,filter:{...draft.filter,rows:[...draft.filter.rows,emptyCondition()]}});
  assert.throws(broken,ConditionError);
  assert.throws(()=>captureScope(broken(),connection,'r'),ConditionError);
  assert.equal(matchesQuery(submitted,broken),false);
  assert.equal(JSON.stringify(read()),before);
  const changed=conditionReader(target,{...draft,filter:'{x:"9223372036854775807"}'});
  assert.equal(matchesQuery(submitted,changed),false);
  assert.throws(()=>checkScope(captureScope(read(),connection,'r'),captureScope(changed(),connection,'r')),/未发送/);
});
test('batch confirmation is bound to a specific connection, runtime, target and typed filter',()=>{
  const q=read(),scope=captureScope(q,connection,'r');
  checkScope(scope,structuredClone(scope));
  for(const change of [{connection:'other'},{config:5},{revision:'new'},{database:'other'},{collection:'other'},{filter:{}}]){
    assert.throws(()=>checkScope(scope,{...scope,...change}),/未发送/);
  }
  assert.throws(()=>captureScope(q,connection));
  assert.throws(()=>captureScope({...q,mode:'native'},connection,'r'));
  assert.throws(()=>captureScope({...q,command:{find:'books'}},connection,'r'));
  const empty=conditionReader(target,blankConditions)();
  assert.deepEqual(captureScope(empty,connection,'r').filter,{});
  assert.throws(()=>conditionReader(target,{...blankConditions,filter:'{x:{$where:""}}'})());
});
