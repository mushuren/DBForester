import assert from 'node:assert/strict';
import { BSON, Decimal128, Double, Int32, Long, ObjectId, type MongoClient } from 'mongodb';
import { guardedReplacement } from '../../src/shared/document-compare.js';
import { execute, type HttpClient } from './harness.js';

/** Compare a snapshot read by the workbench with concurrent changes from a separate driver. */
export async function verifyComparisons(client: MongoClient, http: HttpClient, cid: string) {
  const collection = await client.db('library').createCollection<{_id:number;[key:string]:unknown}>(
    'compare', {collation:{locale:'en',strength:2}});
  const before = {
    _id:1, title:'Book', qty:new Int32(8), object:{a:1,b:2}, list:[new Double(1),new Long(9)],
    'a.b':[{ '$price':Decimal128.fromString('1.25') }], maybe:null,
    date:new Date('2024-01-02T03:04:05Z'), externalId:new ObjectId(), literal:'$title',
  };
  await collection.insertOne(before);
  const loaded = await execute(http,cid,'library',{find:'compare',filter:{_id:1},limit:1,singleBatch:true});
  const snapshot = loaded.result.documents[0];
  assert.deepEqual(snapshot.list,[{$numberDouble:'1.0'},{$numberLong:'9'}]);
  const command = guardedReplacement('compare',snapshot,{...snapshot,title:'edited'});
  const save = async (n:number) => {
    const write = await execute(http,cid,'library',command);
    assert.equal(Number(BSON.EJSON.deserialize(write.result).n),n);
  };
  await save(1);
  const {maybe, ...missing} = before;
  assert.equal(maybe,null);
  for (const changed of [
    {...before,title:'book'}, {...before,qty:new Long(8)}, {...before,qty:7}, {...before,extra:true}, missing,
    {...before,object:{b:2,a:1}}, {...before,object:{a:2,b:2}}, {...before,object:'changed shape'},
    {...before,list:[1,new Long(9)]}, {...before,list:[new Double(1),new Long(10)]},
    {...before,'a.b':[{ '$price':new Double(1.25) }]}, {...before,externalId:new ObjectId()},
    {...before,date:new Date(0)}, {...before,list:null},
  ]) {
    await collection.replaceOne({_id:1}, changed);
    await save(0);
    assert.equal((await collection.findOne({_id:1}))?.title,changed.title);
  }
  await collection.deleteOne({_id:1});
  await save(0);
  assert.equal(await collection.countDocuments(),0);
}
