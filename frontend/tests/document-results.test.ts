import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesQuery, appendBatch, display, emptyWindow, editableSource, typeOf, cellValue, visibleColumns } from '../../src/web/features/documents/resultModel.ts';
import { parseNative } from '../../src/shared/document-query.ts';

test('page offsets survive irregular batches, bounded retention and new columns', () => {
  let data = appendBatch(emptyWindow, [{ b: 1 },{ _id: 2 }], true);
  assert.deepEqual(data.columns, ['_id','b']);
  for(let i=0;i<12;i++) data = appendBatch(data, Array.from({length:100},(_,n)=>({ seq:i*100+n })), true, 2+i*100);
  assert.equal(data.first,202);
  assert.equal(data.loaded,1202);
  assert.equal(data.documents[0].seq,200);
  assert.equal(data.documents.at(-1)?.seq,1199);
  assert.deepEqual(data.columns, ['_id','b','seq']);
});
test('BSON values retain distinct display and aggregate and computed identifiers cannot be edited', () => {
  assert.equal(display({$numberLong:'9223372036854775807'}),'9223372036854775807');
  assert.equal(typeOf({$oid:'id'}),'ObjectId');
  assert.deepEqual([cellValue({},'constructor'),null,'',false].map(display),['缺失','null','""','false']);
  assert(!editableSource(parseNative('db.c.find({},{_id:"$alias"})','x')));
  assert(!editableSource(parseNative('db.c.aggregate([])','x')));
  assert(editableSource(parseNative('db.c.find({},{name:1})','x')));
});
test('wide documents retain total width while only nearby columns mount', () => {
  const keys=Array.from({length:2000},(_,i)=>'key'+i);
  for(const left of [0,14000,199100,400000]) {
    const view=visibleColumns(keys,()=>100,left,900);
    assert(view.keys.length<=20);
    assert.equal(view.before+view.keys.length*100+view.after,200000);
    assert(view.keys.includes(keys[Math.min(1999,left/100)]));
  }
});

test('BUG-007 result identity includes namespace, command, projection, ordering, page inputs and parse errors',()=>{
  const q=parseNative('db.books.find({x:1}).sort({x:-1}).limit(3)','library');
  assert(matchesQuery(q,()=>({...q,mode:'query'})));
  assert(!matchesQuery(q,()=>({...q,collection:'other'})));
  assert(!matchesQuery(q,()=>({...q,database:'other'})));
  for(const change of [{filter:{x:2}},{sort:{x:1}},{projection:{x:1}},{limit:5},{skip:1}])
    assert(!matchesQuery(q,()=>({...q,command:{...q.command,...change}})));
  assert(!matchesQuery(q,()=>{throw new Error('syntax');}));
});
