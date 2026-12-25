import assert from 'node:assert/strict';
import test from 'node:test';
import { initialResourceSelection, resourceSelection } from '../../src/web/app/resourceSelection';
import { reusableTab, markObsolete, type Tabs } from '../../src/web/features/documents/targetTabs';

test('opening a tree node changes both target fields in one action, even across databases',()=>{
  const next=resourceSelection({...initialResourceSelection,database:'old',collection:'books'},{type:'target',database:'new',collection:'authors'});
  assert.deepEqual(next,{initialized:true,database:'new',collection:'authors'});
  assert.deepEqual(resourceSelection(next,{type:'initialize',names:['old']}),next);
});

test('prefer selected duplicate and never reuse stale revisions for the same namespace',()=>{
  const first={id:'a',database:'db',collection:'library'},second={...first,id:'b'};
  const tabs:Tabs={list:[first,second],selected:'b'};
  assert.equal(reusableTab(tabs,first),second);
  const after=markObsolete(tabs,second)!;
  assert.equal(after.selected,'b');assert.equal(after.list.length,2);
  assert.equal(reusableTab(after,first),first);
  assert.equal(reusableTab(markObsolete(after,first)!,second),undefined);
  assert.equal(markObsolete(tabs,{...first,database:'other'}),tabs);
  assert.equal(reusableTab(after,{...first,database:'other'}),undefined);
});
