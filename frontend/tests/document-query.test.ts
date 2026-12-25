import assert from 'node:assert/strict';
import test from 'node:test';
import { fromConditions, parseNative, nativeText, toConditions, toPipeline, fromPipeline, isWrite } from '../../src/shared/document-query.ts';

test('query syntax preserves scope, BSON values and key order without an implicit limit', () => {
  const query = parseNative('db.getSiblingDB("other").getCollection("1004").find({a:ObjectId("61f4055b0c0b0c6985e898c5"), b:ISODate("2024-01-01"), c:/garden/im, i:{$numberLong:"9223372036854775807"}},{title:1}).sort({z:-1,a:1}).skip(9).limit(1300);', 'main');
  assert.equal(query.database, 'other');
  assert.equal(query.collection, '1004');
  assert.deepEqual(query.command.filter, { a: {$oid:'61f4055b0c0b0c6985e898c5'}, b: {$date:'2024-01-01T00:00:00.000Z'}, c: {$regularExpression:{ pattern:'garden', options:'im'}}, i: {$numberLong:'9223372036854775807'} });
  assert.deepEqual(parseNative(nativeText(query, 'main'), 'main'), query);
  const converted = fromConditions(query, toConditions(query));
  assert.equal(JSON.stringify(converted.command), JSON.stringify(query.command));
  assert.deepEqual(parseNative('db.books.find()', 'main').command, {find:'books', filter:{}});
  assert.equal(parseNative('db.getSiblingDB("test").items.findOne({})', 'main').command.limit, 1);
  assert.deepEqual(parseNative('{"find":"books","limit":5}', 'main').command, {find:'books',limit:5});
  assert.throws(() => toConditions(parseNative('{"find":"a","hint":"idx"}', 'main')));
});
test('only literal single native reads are accepted and write pipelines stay in the dedicated editor', () => {
  const q = parseNative('db.records.aggregate([{$project:{n:1}}])', 'd');
  assert.deepEqual(fromPipeline(q, toPipeline(q)).command, q.command);
  assert.equal(isWrite(fromPipeline(q, '[{"$out":"x"}]')), true);
  for (const input of ['db.c.remove({})','db.c.find(); db.c.find()', 'db.c.find({x: f()})', 'db.c.find({get x(){return 1}})',
    'db.c.find({...args})','db.c.find({x:1,x:2})','db.c.find({x:9999999999999999})','db.c.find().limit(-1)',
    'db.c.aggregate([{$merge:"x"}])','db.c.find({$where:"true"})','db.c.find({a: ObjectId("bad")})',
    'db["c"].find({})','db.c.find().limit(1).limit(2)','{"aggregate":"c","pipeline":[{"$out":"x"}]}']) {
    assert.throws(() => parseNative(input, 'd'), input);
  }
});

test('BUG-021 ISODate validates the local calendar and clock before converting offsets',()=>{
  const parse=(iso:string)=>parseNative('db.books.find({created:ISODate("'+iso+'")})','main').command.filter;
  for (const iso of ['2026-02-29','2026-02-30','2024-04-31','1900-02-29','2026-00-01',
    '2026-13-01','2024-01-00','2024-02-30T10:10-08:00','2024-12-31T24:00Z','2024-01-01T00:00+24:00'])
    assert.throws(()=>parse(iso),/第 1 行.*日期/,iso);
  assert.deepEqual(parse('2024-02-29'),{created:{$date:'2024-02-29T00:00:00.000Z'}});
  assert.deepEqual(parse('2000-02-29T23:01:02.3-02:00'),{created:{$date:'2000-03-01T01:01:02.300Z'}});
  assert.deepEqual(parse('2026-01-01T01:00+08:00'),{created:{$date:'2025-12-31T17:00:00.000Z'}});
});
