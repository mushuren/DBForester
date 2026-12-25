import test from 'node:test';
import assert from 'node:assert/strict';
import { documentDiff } from '../../src/web/features/documents/documentDiff';

test('BUG-002 conflicts distinguish removed fields, new fields, BSON types and array changes',()=>{
  const original={_id:1,'a.b':{$numberInt:'8'},old:null,n:[1,2]};
  const latest={_id:1,'a.b':{$numberLong:'8'},new:'b',n:[1,3]};
  const draft={...original,title:'a'};
  const {rows}=documentDiff(original,latest,draft);
  assert.deepEqual(rows.map(r=>[r.path,...r.changes.slice(1)]),[
    ['$["a.b"]','类型变化',''],['$.old','删除',''],['$.n[1]','修改',''],['$.new','新增',''],['$.title','','新增'],
  ]);
  assert.equal(documentDiff(original,latest,draft,1).truncated,true);
});
