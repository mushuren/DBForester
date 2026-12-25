import assert from 'node:assert/strict';
import test from 'node:test';
import { gridTarget } from '../../src/web/features/gridfs/gridTarget.ts';

test('BUG-012 writes require a successful load for the exact input',()=>{
  const page={data:{files:[]},error:'',loading:false,refreshing:false};
  assert.equal(gridTarget('archive','fs',page).writable,false);
  assert.equal(gridTarget('','',page).writable,false);
  assert.equal(gridTarget('FS','fs',page).writable,false);
  assert.equal(gridTarget('fs','fs',{...page,data:undefined}).writable,false);
  for (const state of [{loading:true},{refreshing:true},{error:'unavailable'}]) {
    assert.equal(gridTarget('fs','fs',{...page,...state}).writable,false);
  }
  assert.equal(gridTarget('archive','archive',page).writable,true);
});
