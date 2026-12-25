import assert from 'node:assert/strict';
import test from 'node:test';
import { truncatedErrors } from '../../src/web/shared/api/json.ts';

test('BUG-011 old and canonical error totals detect missing details without inferring unreported successes',()=>{
  for (const total of [125,{$numberInt:'125'},{$numberLong:'125'}]) {
    assert.deepEqual(truncatedErrors({writeErrorsTotal:total},100),{total:125,received:100,missing:25});
  }
  assert.equal(truncatedErrors({writeErrorsTotal:100,writeErrorsTruncated:false},100),undefined);
  assert.equal(truncatedErrors({writeErrorsTotal:99},99),undefined);
  assert.deepEqual(truncatedErrors({writeErrorsTruncated:true},100),{received:100});
  assert.equal(truncatedErrors({writeErrorsTotal:{$numberLong:'n/a'}},100),undefined);
});
