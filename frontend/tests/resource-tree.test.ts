import test from 'node:test';
import assert from 'node:assert/strict';
import { resourceKey, resourceRows, toggleBranch, visibleWindow, type Branch } from '../../src/web/features/resources/treeModel';

const databases=[{name:'library'},{name:'other'}];
const db=resourceKey('library'),books=resourceKey('library','books');
const indexes=resourceKey('library','books','indexes');
const branch={items:[{name:'books',type:'collection'},{name:'available',type:'view'},{name:'reports',type:'timeseries'}]};
test('resource keys retain dotted and Unicode names, branches open independently of selection',()=>{
  assert.notEqual(resourceKey('a.b','文档'),resourceKey('a','b.文档'));
  const keys=new Set<string>();
  assert(toggleBranch(keys,db).has(db));assert.equal(keys.size,0);
  const data=new Map<string,Branch>([[db,branch],[indexes,{items:[{name:'title_1'}]}]]);
  const rows=()=>resourceRows(databases,keys,data,'',()=>{throw new Error('should not lookup');});
  assert.deepEqual(rows().map(r=>r.name),['library','other']);
  keys.add(db);keys.add(books);keys.add(resourceKey('library','available'));
  assert.equal(rows().filter(r=>r.type==='indexes').length,1);
  assert.equal(rows().find(r=>r.name==='available')?.open,undefined);
  assert.equal(rows().find(r=>r.name==='reports')?.open,false);
  keys.add(indexes);
  assert.equal(rows().find(r=>r.name==='title_1')?.parent,indexes);
  keys.delete(db);assert.equal(rows().length,2);
});

test('search only includes known resources and leaves previously collapsed branches unchanged',()=>{
  const keys=new Set<string>();
  const rows=resourceRows(databases,keys,new Map(),'BOOK',name=>name==='library'?branch.items:undefined);
  assert.deepEqual(rows.map(r=>r.name),['library','books']);
  assert.equal(keys.size,0);
});

test('ten thousand resources use a bounded visible window and mark incomplete listings',()=>{
  const data=new Map([[db,{items:Array.from({length:10000},(_,i)=>({name:String(i),type:'collection'})),message:'未完整显示'}]]);
  const rows=resourceRows(databases,new Set([db]),data,'',()=>undefined);
  assert.equal(rows.length,10003);
  assert.equal(rows.at(-2)?.name,'未完整显示');
  for(const offset of [0,50000,500000]) {
    const {start,end}=visibleWindow(rows.length,480,offset);
    assert(end-start<=26&&end>start);assert(end<=rows.length);
  }
});

test('local search includes already expanded indexes without exposing collapsed groups',()=>{
  const data=new Map<string,Branch>([[db,branch],[indexes,{items:[{name:'title_1'},{name:'other_1'}]}]]);
  const keys=new Set([db,books,indexes]);
  const matches=resourceRows(databases,keys,data,'TITLE',()=>undefined);
  assert.deepEqual(matches.map(item=>item.name),['library','books','索引','title_1']);
  keys.delete(db);
  data.clear();
  const cached=resourceRows(databases,keys,data,'books',name=>name==='library'?branch.items:undefined);
  assert.deepEqual(cached.map(item=>item.name),['library','books']);
  assert.equal(cached[1].open,false);
});
