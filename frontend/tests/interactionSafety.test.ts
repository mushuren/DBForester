import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionConfiguration, collectionChanges } from '../../src/web/features/databases/collectionConfiguration.ts';
import { commandReview } from '../../src/shared/confirmation.ts';
const commandImpact = (database:string,command:Record<string,unknown>) =>
  commandReview({id:'1',name:'test'},{database,command});
import { requestConfirmed } from '../../src/web/shared/workspace/commandRequest.ts';

test('editing collection options preserves existing validation and submits only changed fields', () => {
  const current = {validator: {$jsonSchema: {required: ['amount'], bsonType: 'object'}}, validationLevel: 'moderate', validationAction: 'warn', capped: true};
  const before = collectionConfiguration(current);
  assert.deepEqual(collectionChanges(before, before).options, {});
  assert.deepEqual(collectionChanges(before, {validator: {$jsonSchema: {bsonType: 'object', required: ['amount']}}}).options, {});
  assert.deepEqual(collectionChanges(before, {...before, validationAction:'error'}).options, {validationAction:'error'});
  assert.deepEqual(collectionChanges(before, {validator:{}}).rows, [{key:'validator', before:current.validator, after:{}}]);
  assert.throws(() => collectionChanges(before, []));
});

test('full collection deletion is distinguished from a filtered or single deletion', () => {
  assert.equal(commandImpact('shop',{delete:'orders',deletes:[{q:{},limit:0}]}).fullDelete,true);
  assert.equal(commandImpact('shop',{delete:'orders',deletes:[{q:{},limit:{$numberInt:'0'}}]}).fullDelete,true);
  for(const spec of [{q:{_id:1},limit:0},{q:{},limit:1}])
    assert.equal(commandImpact('shop',{delete:'orders',deletes:[spec]}).fullDelete??false,false);
  assert.equal(commandImpact('shop',{dropDatabase:1}).fullDelete,true);
});

test('cancelling an explicit confirmation never invokes the request', async () => {
  let calls=0;
  await assert.rejects(requestConfirmed(async()=>{calls++;return 1;},async()=>{throw new Error('已取消');},true),/已取消/);
  assert.equal(calls,0);
});
test('an uncertain write is never replayed',async()=>{
  let calls=0;
  await assert.rejects(requestConfirmed(async()=>{calls++;throw new Error('timeout');},async()=>({kind:'click'}),true),/timeout/);
  assert.equal(calls,1);
});
