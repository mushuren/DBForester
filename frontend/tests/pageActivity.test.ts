import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageActivity, hasCredentialDraft, workspaceIdentity } from '../../src/web/shared/workspace/pageActivity.ts';

test('leaving is synchronous, idempotent, invalidates old continuations, and disposal ends lifetime',()=>{
  const page=new PageActivity();let leaves=0,updates=0;
  const off=page.onLeave(()=>leaves++);page.subscribe(()=>updates++);const revision=page.revision;
  page.setActive(false);page.setActive(false);assert.equal(leaves,1);assert.equal(updates,1);
  page.setActive(true);assert.notEqual(page.revision,revision);assert.equal(page.alive,true);
  page.dispose();assert.equal(leaves,2);assert.equal(page.alive,false);off();
});

test('credentials are detected using the existing keys, even nested, escaped or unfinished JSON',()=>{
  for(const key of ['pwd','PASSWORD','uri','connectionString','secret','token'])assert.equal(hasCredentialDraft('{"outer":[{"'+key+'": "unfinished'),true,key);
  assert.equal(hasCredentialDraft(String.raw`{"pass\u0077ord":"secret"}`),true);
  for(const value of ['{"passwordHint":"keep"}','{"filter":{"name":"pwd"}}','[1,2]','{"description":"password: example"}'])assert.equal(hasCredentialDraft(value),false);
});

test('each security or resource dimension changes workspace identity; connection display fields do not',()=>{
  const user={id:'u',is_admin:true},connection={id:'c',updated_at:1,role:'admin',read_only:false};
  const base=workspaceIdentity(user,connection,'db','items');
  for(const changed of [{...connection,id:'another'},{...connection,updated_at:2},{...connection,role:'reader'},{...connection,read_only:true}])assert.notEqual(workspaceIdentity(user,changed,'db','items'),base);
  assert.notEqual(workspaceIdentity({...user,id:'another'},connection,'db','items'),base);
  assert.notEqual(workspaceIdentity({...user,is_admin:false},connection,'db','items'),base);
  assert.notEqual(workspaceIdentity(user,connection,'other','items'),base);
  assert.notEqual(workspaceIdentity(user,connection,'db','other'),base);
  assert.equal(workspaceIdentity(user,{...connection},'db','items'),base);
  assert.equal(workspaceIdentity(user,{...connection,updated_at:2,runtime_revision:1},'db','items'),base);
  assert.notEqual(workspaceIdentity(user,{...connection,runtime_revision:2},'db','items'),base);
});
