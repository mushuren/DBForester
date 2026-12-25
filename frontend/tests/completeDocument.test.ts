import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNative } from '../../src/shared/document-query';
import { currentForCopy, fullReadReason } from '../../src/web/features/documents/completeDocument';
const row={_id:{$oid:'61f4055b0c0b0c6985e898c5'},name:'projected'};
const query=parseNative('db.items.find({},{name:1})','db');

test('UX-016 reads the current document without reusing the projection on a valid find result',async()=>{
  const fresh={...row,name:'changed',extra:1};
  const value=await currentForCopy(query,row,async command=>{
    assert.deepEqual(command,{find:'items',filter:{_id:{$eq:row._id}},collation:{locale:'simple'},limit:2,singleBatch:true});
    return {result:{documents:[fresh],has_more:false}};
  });
  assert.deepEqual(value,fresh);
  assert.deepEqual(Object.keys(row),['_id','name']);
});

test('UX-016 never retrieves a synthetic, hidden, missing or stale identifier',async()=>{
  for(const code of ['db.items.aggregate([])','db.items.find({},{_id:"$name"})','db.items.find({},{_id:0})',
    'db.items.find({},{"_id.part":1})']) {
    const q=parseNative(code,'db');
    assert.ok(fullReadReason(q,row,false));
    await assert.rejects(currentForCopy(q,row,async()=>assert.fail('must not read')),/聚合|_id/);
  }
  assert.ok(fullReadReason(query,{},false));
  assert.ok(fullReadReason(query,row,true));
  assert.equal(fullReadReason(query,row,false,'禁止读取'),'禁止读取');
  for(const documents of [[],[row,row],[{_id:'other'}]])
    await assert.rejects(currentForCopy(query,row,async()=>({result:{documents}})),/未复制/);
  await assert.rejects(currentForCopy(query,row,async()=>({result:{documents:[row]},context_id:'open'})),/未复制/);
});
