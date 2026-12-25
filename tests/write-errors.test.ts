import assert from 'node:assert/strict';
import test from 'node:test';
import { assertWriteResult } from '../src/core/engine.js';
import { AppError } from '../src/core/errors.js';
import type { Document } from 'mongodb';

function details(indices:number[],n:number,total:number,ordered=true,uncertain=false) {
  const result={n,writeErrors:indices.map(index=>({index,code:11000,errmsg:'secret-value',op:{password:'sensitive'}})),
    ...(uncertain?{writeConcernError:{code:64}}:{})};
  try {assertWriteResult(result,{insert:'books',documents:Array(total),ordered});}
  catch(error) {
    assert(error instanceof AppError);
    assert.doesNotMatch(JSON.stringify(error.details),/secret-value|sensitive/);
    return error.details as Document;
  }
  assert.fail('missing write error');
}

test('BUG-010 ordered insert errors separate completed and unattempted operations and never infer an uncertain success',()=>{
  assert.deepEqual(details([1],1,3).operationCounts,{total:3,succeeded:1,failed:1,unattempted:1});
  assert.deepEqual(details([0],0,1).operationCounts,{total:1,succeeded:0,failed:1,unattempted:0});
  assert.deepEqual(details([0,2],1,3,false).operationCounts,{total:3,succeeded:1,failed:2,unattempted:0});
  assert.equal(details([1],1,3,true,true).operationCounts,undefined);
  assert.equal(details([1],0,3).operationCounts,undefined);
});
