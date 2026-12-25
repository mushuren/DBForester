import test from 'node:test';
import assert from 'node:assert/strict';
import { countCommand, matchedCount } from '../../src/web/features/documents/countModel';

test('UX-009 counts the exact predicate and its options, independent of display and limit',()=>{
  const filter={id:{$numberLong:'9007199254740995'},name:'test'}, collation={locale:'en',strength:1}, variables={a:'$name'};
  const command={find:'articles',filter,sort:{name:1},projection:{name:1},limit:1,skip:5,collation,let:variables};
  assert.deepEqual(countCommand('articles',command),{
    aggregate:'articles',pipeline:[{$match:filter},{$count:'matched'}],cursor:{},collation,let:variables,
  });
  assert.deepEqual(countCommand('articles',{})?.pipeline[0],{$match:{}});
  for (const op of ['$where','$near','$nearSphere'])
    assert.equal(countCommand('articles',{filter:{$and:[{point:{[op]:[1,1]}}]}}),undefined);
  assert.equal(countCommand('articles',{...command,hint:'sparse'}),undefined);
});

test('UX-009 only a complete count can report zero and BSON long counts stay exact',()=>{
  const result=(documents:unknown[])=>({result:{documents,has_more:false}});
  assert.equal(matchedCount(result([])),0n);
  for (const matched of [237,{$numberInt:'237'},{$numberLong:'237'}])
    assert.equal(matchedCount(result([{matched}])),237n);
  assert.equal(matchedCount(result([{matched:{$numberLong:'9007199254740995'}}])),9007199254740995n);
  for (const response of [{},{result:{documents:[]}},{...result([]),context_id:'cursor'},
    result([{}]),result([{matched:-1}]),result([{matched:'0'}]),result([{matched:0},{matched:1}])])
    assert.equal(matchedCount(response),undefined);
});
