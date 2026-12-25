import assert from 'node:assert/strict';
import test from 'node:test';
import { singleWriteStatus, readCurrentDocument } from '../../src/web/features/documents/documentEdit';

test('BUG-003 a successful command alone never acknowledges a single document edit or delete', () => {
  for (const n of [0, {$numberLong:'0'}, {$numberInt:'0'}]) {
    assert.equal(singleWriteStatus({ok:1,n,nModified:0},'replace'),'missing');
    assert.equal(singleWriteStatus({ok:1,n},'delete'),'missing');
  }
  assert.equal(singleWriteStatus({n:1,nModified:{$numberInt:'0'}},'replace'),'unchanged');
  assert.equal(singleWriteStatus({n:{$numberLong:'1'},nModified:{$numberInt:'1'}},'replace'),'saved');
  assert.equal(singleWriteStatus({n:1},'delete'),'saved');
  for (const row of [{ok:1},{n:2},{n:1},{n:'1',nModified:1},{n:1,nModified:null},{n:1,nModified:2}])
    assert.equal(singleWriteStatus(row,'replace'),'unknown');
});

test('BUG-003 zero matches are distinct from a failed recheck or another document', async () => {
  const read=(result:unknown)=>readCurrentDocument('books',{_id:2},async command=>{
    assert.deepEqual(command.filter,{_id:2});
    return {result};
  });
  assert.equal(await read({documents:[]}),undefined);
  assert.deepEqual(await read({documents:[{_id:2,t:'new'}]}),{_id:2,t:'new'});
  await assert.rejects(read({ok:1}));
  await assert.rejects(read({documents:[{_id:3}]}));
});
