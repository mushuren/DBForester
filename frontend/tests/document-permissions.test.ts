import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateRule } from '../../src/shared/aggregate-permissions.ts';
import { blocked, collection, decide, featureDecisions, relatedTargets, type PermissionContext } from '../../src/shared/permissions.ts';

const target={database:'db',collection:'records'};
const ctx:PermissionContext={...target,role:'editor',read_only:false,status:'confirmed',checks:[
  {...target,allowed:['collection/find','collection/update','collection/listIndexes','collection/createIndex']},
  {database:'db',collection:'people',allowed:['collection/find']},
  {database:'db',collection:'private',allowed:[]},
  {database:'dest',collection:'items',allowed:['collection/insert','collection/update']},
]};
test('UX-007 document and index actions stay independent, including update-only grants',()=>{
  const op=featureDecisions(ctx);
  assert.equal(op.find.state,'available');
  assert.equal(op.update.state,'available');
  assert.match(blocked(op.remove)!,/remove/);
  assert.match(blocked(op.insert)!,/insert/);
  assert.equal(op.listIndexes.state,'available');
  assert.match(blocked(op.createIndex)!,/DBForester/);
  const actions=featureDecisions({...ctx,role:'admin'});
  assert.equal(actions.createIndex.state,'available');
  assert.match(blocked(actions.collMod)!,/collMod/);
  assert.match(blocked(actions.indexStats)!,/indexStats/);
  const onlyUpdate={...ctx,checks:[{...target,allowed:['collection/update']}]};
  assert(!blocked(featureDecisions(onlyUpdate).update));
  assert.match(blocked(decide(onlyUpdate,{write:true,needs:[collection('find'),collection('update')]}))!,/find/);
});
test('UX-007 nested pipelines evaluate input, related collections and output separately',()=>{
  const pipeline=[{$lookup:{from:'people',as:'p',pipeline:[{$facet:{a:[{$unionWith:'private'}]}}]}},
    {$merge:{into:{db:'dest',coll:'items'}}}];
  const rule=aggregateRule('db','records',pipeline);
  assert.deepEqual(relatedTargets(target,rule).map(r=>r.database+'.'+r.collection),['db.people','db.private','dest.items','dest.items']);
  assert.match(blocked(decide(ctx,rule))!,/find（db.private）/);
  const merge=aggregateRule('db','records',pipeline.slice(1));
  assert(!blocked(decide(ctx,merge)));
  assert.equal(decide({...ctx,read_only:true},merge).state,'readonly');
  assert.equal(decide({...ctx,role:'reader'},merge).state,'denied');
  assert.match(blocked(decide(ctx,aggregateRule('db','records',[{$out:{db:'dest',coll:'items'}}])))!,/remove（dest.items）/);
  assert.equal(decide(ctx,aggregateRule('db','records',[{$lookup:{from:'unknown'}}])).state,'unknown');
  assert.equal(decide(ctx,aggregateRule('db','records',[{$unknown:{}}])).state,'unknown');
});
test('UX-007 a statistics pipeline does not require reading the documents',()=>{
  const monitor={...ctx,checks:[{...target,allowed:['collection/indexStats','collection/collStats']}]};
  for(const name of ['$indexStats','$collStats']) {
    assert.equal(decide(monitor,aggregateRule('db','records',[{[name]:{}}])).state,'available');
  }
  assert.equal(decide(monitor,aggregateRule('db','records',[])).state,'denied');
});
