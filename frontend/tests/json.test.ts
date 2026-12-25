import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJson, pretty, rowsFrom, redact, hasPlaceholder, resultOutcome, scalarText, writeErrorRows, mergeWriteErrors, operationErrorDetails, writeConcernRows } from '../../src/web/shared/api/json.ts';

test('BSON canonical Extended JSON survives editing without converting Int64, Decimal128 or dates',()=>{
 const text='{"id":{"$oid":"507f1f77bcf86cd799439011"},"n":{"$numberLong":"9223372036854775807"},"d":{"$numberDecimal":"1.0000000000000000001"},"time":{"$date":{"$numberLong":"1735689600000"}}}';
 assert.deepEqual(parseJson(pretty(parseJson(text))), JSON.parse(text));
});
test('unsafe JSON integer is rejected rather than silently rounded',()=>{
 assert.throws(()=>parseJson('{"items":[9007199254740993]}'),/numberLong/);
 assert.throws(()=>parseJson('{"n":1e999}'),/精度损失/);
 assert.equal(parseJson<{n:number}>('{"n":9007199254740991}').n,9007199254740991);
});
test('malformed JSON explains the field to fix',()=>assert.throws(()=>parseJson('{','筛选条件'),/筛选条件 格式无效/));
test('managed and native cursor pages are extracted without altering BSON values',()=>{
 const docs=[{n:{$numberLong:'9223372036854775807'}}];
 assert.deepEqual(rowsFrom({documents:docs,has_more:true}),docs);
 assert.deepEqual(rowsFrom({cursor:{firstBatch:docs}}),docs);
 assert.deepEqual(rowsFrom({cursor:{nextBatch:docs}}),docs);
 assert.deepEqual(rowsFrom(docs),docs);
 assert.deepEqual(rowsFrom({ok:1}),[]);
});
test('confirmation previews redact secrets recursively without changing the sent document',()=>{
 const body={createUser:'test',pwd:'sensitive',nested:[{uri:'mongodb://secret',token:'abc'}]};
 assert.deepEqual(redact(body),{createUser:'test',pwd:'••••••',nested:[{uri:'••••••',token:'••••••'}]});
 assert.equal(body.pwd,'sensitive');
});
test('required placeholders are caught in both keys and values',()=>{
 assert.equal(hasPlaceholder({find:'__REQUIRED_COLLECTION__'}),true);
 assert.equal(hasPlaceholder({find:'__REQUIRED_collection__'}),true);
 assert.equal(hasPlaceholder({key:{'<分片键>':1}}),true);
 assert.equal(hasPlaceholder({find:'normal',filter:{status:'ready'}}),false);
});

test('bulk mutation outcomes stay distinct from HTTP transport success',()=>{
 assert.equal(resultOutcome({outcome:'partial',result:{documents:[]}}),'partial');
 assert.equal(resultOutcome({result:{outcome:'unknown'}}),'unknown');
 assert.equal(resultOutcome({outcome:'pending'}),'pending');
 assert.equal(resultOutcome({ok:1}),undefined);
});
test('bulk errors preserve real per-operation details and EJSON numeric indices across pages',()=>{
 const first={idx:{$numberInt:'1'},ok:{$numberInt:'0'},code:{$numberInt:'11000'},errmsg:'duplicate key'};
 const second={idx:{$numberLong:'9007199254740993'},ok:0,code:121,errmsg:'validation failed'};
 const page={counts_scope:'returned_cursor_items',documents:[{idx:0,ok:1},first]};
 assert.deepEqual(writeErrorRows(page),[first]);
 const double={...first,ok:{$numberDouble:'0.0'}};
 assert.deepEqual(writeErrorRows({...page,documents:[double,{ok:{$numberDouble:'1.0'}},{ok:''},{}]}),[double]);
 assert.deepEqual(mergeWriteErrors(writeErrorRows(page),[first,second]),[first,second]);
 assert.equal(scalarText(second.idx),'9007199254740993');
 assert.deepEqual(writeErrorRows({documents:[first]}),[]);
});

test('classic batch error envelope retains exact failed indices and error details',()=>{
 const failure={index:{$numberInt:'1'},code:{$numberInt:'11000'},errmsg:'duplicate key',errInfo:{keyPattern:{sku:1}}};
 const second={index:{$numberLong:'9007199254740993'},code:121,errmsg:'validation failed'};
 const body={outcome:'partial',error:{code:'WRITE_ERRORS',message:'Batch contains errors',details:{writeErrors:[failure,second],counts:{n:{$numberInt:'1'}},redacted:true,writeErrorsTruncated:true,writeErrorsTotal:150}}};
 assert.equal(resultOutcome(body),'partial');
 assert.deepEqual(operationErrorDetails(body),body.error.details);
 assert.deepEqual(writeErrorRows(body),[failure,second]);
 assert.deepEqual(mergeWriteErrors([failure],writeErrorRows(body)),[failure,second]);
 assert.equal(scalarText(second.index),'9007199254740993');
 assert.equal(operationErrorDetails({detail:'permission denied'}),undefined);
});
test('write concern failures remain separate from individual failed operations',()=>{
 const concern={code:64,errmsg:'waiting for replication timed out',errInfo:{wtimeout:true}};
 assert.deepEqual(writeConcernRows({writeConcernError:concern}),[concern]);
 assert.deepEqual(writeConcernRows({error:{details:{writeConcernErrors:[concern]}}}),[concern]);
 assert.deepEqual(writeErrorRows({writeConcernError:concern}),[]);
 assert.deepEqual(writeConcernRows({error:{details:{writeErrors:[]}}}),[]);
});

test('BUG-022 duplicate keys are rejected before JSON construction including escapes and nested array objects',()=>{
  assert.throws(()=>parseJson('{"stock":8,"stock":2}'),/第 1 行.*重复.*stock/);
  assert.throws(()=>parseJson('[{"$set":{"a":1,\n"\\u0061":2}}]'),/第 2 行.*重复.*\$set.*a/);
  assert.throws(()=>parseJson('{"a.b":false,"a.b":true}'),/重复/);
  assert.throws(()=>parseJson('{"__proto__":1,"__proto__":2}'),/重复/);
  assert.throws(()=>parseJson('{"a":1,"a":2,}'),/格式无效|重复/);
  assert.deepEqual(parseJson('[{"a":1},{"a":2}]'),[{a:1},{a:2}]);
  assert.deepEqual(parseJson('{"a":"{\\"a\\":3}","nested":{"a":1}}'),{a:'{"a":3}',nested:{a:1}});
  for (const input of ["{'a':1}",'{a:1}','{"a":1,}','/*x*/{}','[NaN]'])
    assert.throws(()=>parseJson(input),/格式无效/);
});
