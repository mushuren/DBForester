import test from 'node:test';
import assert from 'node:assert/strict';
import { groupBySource, restoreConditions, type Entry } from '../../src/web/features/documents/querySources';

const query: Entry['query']={mode:'query',database:'db',collection:'books',command:{find:'books',filter:{n:1}}};
const source={id:'aaa',name:'office',target_address:'host',identity_changed:true,environment:null,saved_at:17};
const entry={id:'r1',updated_at:20,query,source};
test('UX-011 same address, renamed and legacy origins remain distinguishable',()=>{
  const groups=groupBySource([entry,{...entry,source:{...source,id:'bbb'}},
    {...entry,source:null},{...entry,source:{...source,name:'before'}}]);
  assert.deepEqual(groups.map(g=>g.entries.length),[2,1,1]);
  assert.notEqual(groups[0].label,groups[1].label);
  assert.equal(groups[2].label,'来源未记录');
});
test('UX-011 restore rebuilds read-only conditions without result, execution or write state',()=>{
  const row={...entry,result:[1],cursor:'cursor',query:{...query,execute:'run',bulk:true}};
  assert.deepEqual(restoreConditions(row),query);
  for(const command of [{delete:'books'},{find:'other'},{aggregate:'books',pipeline:[{$merge:'dest'}]}])
    assert.throws(()=>restoreConditions({...entry,query:{...query,command}}));
});
