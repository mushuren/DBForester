import assert from 'node:assert/strict';
import test from 'node:test';
import { assertWriteResult } from '../src/core/engine.js';
import { AppError } from '../src/core/errors.js';
import type { Document } from 'mongodb';

test('BUG-011 response identifies capped write errors without exposing documents',()=>{
  for (const count of [99,100,101,125]) {
    const result={n:1,writeErrors:Array.from({length:count},(_,i)=>({index:i+1,code:11000,op:{private:'original'},errmsg:'original'}))};
    assert.throws(()=>assertWriteResult(result,{insert:'items',documents:Array(count+1),ordered:false}),(error:unknown)=>{
      assert(error instanceof AppError);
      const info=error.details as Document;
      assert.equal(info.writeErrorsTruncated,count>100);
      assert.equal(info.writeErrorsTotal,count);
      assert.equal(info.writeErrors.length,Math.min(count,100));
      assert.equal(info.counts.n,1);
      assert.doesNotMatch(JSON.stringify(info),/original/);
      return true;
    });
  }
});
