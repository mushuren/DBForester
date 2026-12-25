import assert from 'node:assert/strict';
import test from 'node:test';
import { applyShortcut, collectFields, complete, fragment } from '../../src/web/features/documents/queryAssist.js';
import { parseNative } from '../../src/shared/document-query.js';

test('quick queries preserve field paths, BSON values, conflicting predicates and projection intent', () => {
  const q = parseNative('db.records.find({year:{$gte:1990}},{title:1}).sort({z:-1}).limit(200)', 'library');
  const value = {$numberLong:'9223372036854775807'};
  assert.deepEqual(applyShortcut(q,'lt',['year'],value).command.filter,{$and:[q.command.filter,{year:{$lt:value}}]});
  assert.deepEqual(applyShortcut(q,'project',['author','0'],null).command.projection,{title:1,'author.0':1});
  assert.deepEqual(applyShortcut(q,'desc',['metadata','year'],28).command.sort,{'metadata.year':-1});
  assert.deepEqual(fragment('eq',['tag'],{$ne:1}),{tag:{$eq:{$ne:1}}});
  assert.deepEqual(fragment('exists',['title'],undefined),{title:{$exists:true}});
  assert.deepEqual(fragment('eq',['id'],value),{id:value});
  assert.throws(()=>fragment('eq',['$where'],'x'));
  assert.throws(()=>fragment('eq',['a.b'],'x'));
  assert.throws(()=>applyShortcut(parseNative('db.records.find({}, {hidden:0})','library'),'project',['name'],true));
  assert.deepEqual(q.command.sort,{z:-1});
  const agg = parseNative('db.records.aggregate([{$group:{_id:"$year"}}])','library');
  assert.deepEqual((applyShortcut(agg,'ne',['_id'],0).command.pipeline as object[])[1],{$match:{_id:{$ne:0}}});
});
test('field suggestions are bounded, preserve arrays, skip typed internals and distinguish methods from stages', () => {
  const fields=collectFields([{_id:{$oid:'abc'},a:[{b:1},{c:2}],metadata:{year:2024}}]);
  assert.deepEqual(fields,['_id','a','a.b','a.c','metadata','metadata.year']);
  assert.equal(collectFields([Object.fromEntries(Array.from({length:900},(_,i)=>[i,1]))]).length,500);
  assert(complete('db.records.f','','native',fields).some(x=>x.label==='find()'));
  assert(complete('[{ "$m','"','aggregate',fields).some(x=>x.insert==='$match'));
  assert(complete('{ "met','"','filter',fields).some(x=>x.insert==='metadata.year'));
  assert(complete('{ year: { $','','filter',fields).some(x=>x.label==='$in'));
  assert(!complete('{','','sort',fields).some(x=>x.label==='$regex'));
});
