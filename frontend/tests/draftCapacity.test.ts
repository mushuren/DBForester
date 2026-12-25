import test from 'node:test';
import assert from 'node:assert/strict';
import { DraftStore } from '../../src/web/shared/workspace/drafts';

test('BUG-009 a complete 2.2M character document fits one immutable editor baseline and one draft',()=>{
  const store=new DraftStore();
  const text=JSON.stringify({_id:1,body:'x'.repeat(2_200_000)},null,2);
  assert(store.initialize([{key:'target',value:{collection:'books',replace:true}},{key:'editor',value:text}]));
  assert(store.set('editor',text+' ',undefined));
  assert.equal(store.baseline('editor',''),text);
  assert.equal(store.read('editor',''),text+' ');
});

test('BUG-009 admission is atomic and never evicts a different draft',()=>{
  for(const store of [new DraftStore(1000),new DraftStore(100000,2)]){
    assert(store.set('other','pending',''));
    assert(!store.initialize([{key:'target',value:'books'},{key:'editor',value:'x'.repeat(1500)}]));
    assert.equal(store.read('target',null),null);
    assert.equal(store.read('editor',null),null);
    assert.equal(store.read('other',''),'pending');
    assert(store.dirty);
  }
});

test('BUG-009 unsuccessful reload keeps the previous draft and original snapshot',()=>{
  const store=new DraftStore(1024);
  assert(store.initialize([{key:'editor',value:'original'},{key:'target',value:'items'}]));
  assert(store.set('editor','mine',''));
  assert(!store.initialize([{key:'editor',value:'x'.repeat(1024)},{key:'target',value:'changed'}]));
  assert.equal(store.read('editor',''),'mine');
  assert.equal(store.baseline('editor',''),'original');
  assert.equal(store.read('target',''),'items');
});
