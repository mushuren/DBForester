import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectionContexts, type ContextTransport } from '../../src/web/shared/workspace/connectionContexts';
import { DraftStore } from '../../src/web/shared/workspace/drafts';
import type { ContextStatus, Execution } from '../../src/web/shared/types';
const status:ContextStatus={id:'owned',kind:'transaction',origin_database:'origin',database:'other',cursor_open:false,transaction_active:true,expires_at:123};
function transport(overrides:Partial<ContextTransport>={}) {
 const calls:string[]=[];
 return {calls,transport:{create:async()=>({context_id:'owned'}),action:async(id:string,action:string)=>{calls.push(id+':'+action);return {result:{ok:1}};},status:async()=>({contexts:[status]}),...overrides} satisfies ContextTransport};
}
test('connection contexts survive page-independent operations and release only workbench-owned IDs',async()=>{
 const fixture=transport();const manager=new ConnectionContexts(fixture.transport);
 await manager.create({kind:'transaction',database:'origin'});await manager.refresh();
 assert.equal(manager.contexts[0].database,'other');assert.equal(manager.contexts[0].origin_database,'origin');
 assert.equal(manager.hasLive,true);assert.deepEqual(fixture.calls,[]);
 await manager.action('borrowed','refresh');
 await manager.release();
 assert.deepEqual(fixture.calls,['borrowed:refresh','owned:close']);assert.equal(manager.hasLive,false);
});
test('a late creation is closed when connection disposal wins the race',async()=>{
 let resolve!:(value:Execution)=>void;const created=new Promise<Execution>(r=>resolve=r);
 const fixture=transport({create:()=>created});const manager=new ConnectionContexts(fixture.transport);
 const request=manager.create({kind:'session',database:'db'});
 manager.dispose();resolve({context_id:'late'});await request;
 assert.deepEqual(fixture.calls,['late:close']);assert.equal(manager.contexts.length,0);
});
test('status failures remain unknown and missing or expired contexts never replay writes',async()=>{
 let fail=false,missing=false;
 const fixture=transport({status:async()=>{if(fail)throw Error('offline');return {contexts:missing?[]:[status]};}});
 const manager=new ConnectionContexts(fixture.transport);await manager.create({kind:'transaction',database:'origin'});await manager.refresh();
 fail=true;await manager.refresh();assert.equal(manager.contexts[0].state,'unknown');assert.equal(manager.hasLive,true);
 fail=false;missing=true;await manager.refresh();assert.equal(manager.contexts[0].state,'expired');assert.equal(manager.hasLive,false);
 assert.deepEqual(fixture.calls,[]);
});
test('failed release retains the context so cancelling or retrying cannot silently orphan it',async()=>{
 let fail=true;const fixture=transport({action:async()=>{if(fail)throw Error('network');return {};}});
 const manager=new ConnectionContexts(fixture.transport);await manager.create({kind:'transaction',database:'origin'});
 await assert.rejects(manager.release());assert.equal(manager.hasLive,true);
 fail=false;await manager.release();assert.equal(manager.hasLive,false);
});
function scope(connection='a',revision=1,role='admin',database='db',collection='one') {
 return JSON.stringify(['user',true,connection,revision,role,false,database,collection]);
}
test('drafts restore across resource switches but remain isolated by identity, resource and login lifetime',()=>{
 const drafts=new DraftStore(),a=scope()+'\u001fdocuments\u001ffilter',b=scope('a',1,'admin','db','two')+'\u001fdocuments\u001ffilter';
 assert(drafts.set(a,'{"a":1}','{}'));assert.equal(drafts.read(b,'{}'),'{}');assert.equal(drafts.read(a,'{}'),'{"a":1}');
 assert.equal(drafts.dirty,true);assert.equal(new DraftStore().read(a,'{}'),'{}');
 drafts.prune(new Set([JSON.stringify(JSON.parse(scope('a',2)).slice(0,6))]));
 assert.equal(drafts.read(a,'{}'),'{}');assert.equal(drafts.dirty,false);
 drafts.set(b,'x','');drafts.clear();assert.equal(drafts.read(b,''),'');
});
test('bounded draft memory rejects growth without evicting unsaved edits and marks accepted saves clean',()=>{
 const drafts=new DraftStore(200,2);
 assert(drafts.set('one','draft',''));assert.equal(drafts.set('two','x'.repeat(200),''),false);
 assert.equal(drafts.read('one',''),'draft');assert.equal(drafts.dirty,true);
 assert(drafts.set('one','draft','',true));assert.equal(drafts.dirty,false);
});

test('context selection and explicit execution database belong to the connection lifetime',async()=>{
 const fixture=transport();const manager=new ConnectionContexts(fixture.transport);
 await manager.create({kind:'transaction',database:'origin'});await manager.refresh();
 manager.select('owned','unrelated-toolbar-database');assert.equal(manager.targetDatabase,'other');
 manager.setTarget('explicit-cross-database');await manager.refresh();
 assert.equal(manager.selected,'owned');assert.equal(manager.targetDatabase,'explicit-cross-database');
 manager.select('owned','changed-toolbar-database');assert.equal(manager.targetDatabase,'explicit-cross-database');
 await manager.release();assert.equal(manager.selected,'');assert.equal(manager.targetDatabase,'');
});

test('BUG-001 inactive and uncertain transactions cannot become active on refresh', async () => {
 const fixture=transport({status:async()=>({contexts:[{...status,transaction_active:false}]})});
 const manager=new ConnectionContexts(fixture.transport);
 await manager.create({kind:'transaction',database:'db'});await manager.refresh();
 assert.equal(manager.contexts[0].state,'expired');
 const other=new ConnectionContexts(transport({status:async()=>({contexts:[{...status,transaction_active:false,transaction_state:'unknown' as const}]})}).transport);
 await other.create({kind:'transaction',database:'db'});await other.refresh();
 assert.equal(other.contexts[0].state,'unknown');
 await other.refresh();
 assert.equal(other.contexts[0].state,'unknown');
});

test('BUG-001 a late status response cannot reopen an uncertain commit', async () => {
 let respond!:(value:{contexts:ContextStatus[]})=>void;
 const fixture=transport({status:()=>new Promise(r=>{respond=r;}),action:async()=>{throw Error('offline');}});
 const manager=new ConnectionContexts(fixture.transport);
 await manager.create({kind:'transaction',database:'db'});
 const stale=manager.refresh();
 await assert.rejects(manager.action('owned','commit'));
 respond({contexts:[status]});await stale;
 assert.equal(manager.contexts[0].state,'unknown');
 assert.equal(manager.canRun('owned'),false);
});
